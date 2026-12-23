"""Safe, bounded, read-only previews for files browsers cannot render directly.

Every call receives an already-authorized file path from the research router.
No file is executed, extracted, modified, uploaded or fetched from the network.
"""
from __future__ import annotations

import base64
import html
import io
import os
import shutil
import threading
import re
import subprocess
import tarfile
import zipfile
from email import policy
from email.parser import BytesParser
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote
from typing import Any
from xml.etree import ElementTree as ET

from fastapi import HTTPException
from fastapi.responses import JSONResponse, Response

MIB = 1024 * 1024
RICH_LIMIT = 20 * MIB
BOOK_LIMIT = 60 * MIB
ARCHIVE_LIMIT = 200 * MIB
MAX_ENTRIES = 5000
MAX_PAGES = 10000
RI = {".tif", ".tiff", ".psd", ".heic", ".heif"}
BOOK = {".epub", ".fb2", ".mobi", ".xps", ".oxps", ".cbz"}
RICH = {".html", ".htm", ".xhtml", ".odt", ".ott", ".rtf", ".odp", ".otp", ".eml"}
ZIP_SUFFIXES = {".zip", ".jar", ".apk"}

def _size(path: Path, limit: int) -> None:
    if path.stat().st_size > limit:
        raise ValueError("文件超出此预览器的大小上限，请下载原文件。")

def _bounded_zip(path: Path) -> None:
    with zipfile.ZipFile(path) as z:
        items = z.infolist()
        if len(items) > MAX_ENTRIES or sum(x.file_size for x in items) > 200*MIB or any(x.file_size > 40*MIB for x in items):
            raise ValueError("压缩文档展开后过大，已停止预览。")

def _decode(data: bytes) -> str:
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16", errors="replace")
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        try:
            return data.decode("gb18030")
        except UnicodeDecodeError:
            return data.decode("cp1252", errors="replace")

class _SafeHTML(HTMLParser):
    """Only emit known structural HTML. All remote URLs, handlers and scripts
    are discarded. Data raster images are allowed with a conservative bound."""
    tags = set("h1 h2 h3 h4 h5 h6 p div span main section article header footer blockquote ul ol li dl dt dd table thead tbody tfoot tr th td caption pre code kbd samp strong b i em u s del sub sup mark br hr img figure figcaption details summary".split())
    void = {"br", "hr", "img"}
    blocked = {"script", "style", "iframe", "object", "applet", "template", "svg", "math", "noscript", "head"}
    image = re.compile(r"^data:image/(?:png|jpeg|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]+$", re.I)

    def __init__(self, images: dict[str,str] | None = None):
        super().__init__(convert_charrefs=True)
        self.images = images or {}
        self.parts: list[str] = []
        self.skip: list[str] = []

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag in self.blocked:
            self.skip.append(tag)
            return
        if self.skip or tag not in self.tags:
            return
        values = dict(attrs)
        out = ""
        if tag == "img":
            src = values.get("src") or ""
            src = self.images.get(unquote(src).removeprefix("./"), src)
            alt = values.get("alt") or ""
            if len(src) <= 4*MIB and self.image.fullmatch(src):
                out = ' src="' + html.escape(src, quote=True) + '" alt="' + html.escape(alt, quote=True) + '"'
            else:
                if alt:
                    self.parts.append(html.escape("[图片：" + alt + "]"))
                return
        elif tag in {"td", "th"}:
            for key in ("colspan", "rowspan"):
                val = values.get(key) or ""
                if val.isdecimal() and 1 <= int(val) <= 100:
                    out += ' ' + key + '="' + val + '"'
        self.parts.append("<" + tag + out + ">")

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        self.handle_endtag(tag)

    def handle_endtag(self, tag):
        tag = tag.lower()
        if self.skip:
            if tag == self.skip[-1]:
                self.skip.pop()
            return
        if tag in self.tags and tag not in self.void:
            self.parts.append("</" + tag + ">")

    def handle_data(self, data):
        if not self.skip:
            self.parts.append(html.escape(data))

def sanitize_html(value: str, images: dict[str,str] | None = None) -> str:
    parser = _SafeHTML(images)
    parser.feed(value)
    parser.close()
    result = "".join(parser.parts)
    if len(result.encode("utf-8")) > 16*MIB:
        raise ValueError("格式化预览内容超出大小限制，请下载原文件。")
    return result

def _pandoc_html(path: Path, fmt: str) -> str:
    from server.research.latex import find_pandoc
    exe = find_pandoc()
    if not exe:
        raise ValueError("此格式需要项目已有的 Pandoc 文档组件。请在依赖设置中配置后重试。")
    if fmt == "odt":
        _bounded_zip(path)
    args = [exe, "--from=" + fmt, "--to=html", "--sandbox"]
    # stdin only; no filters, extensions, URL/file arguments or output files.
    result = subprocess.run(args, input=path.read_bytes(), capture_output=True, timeout=20,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if result.returncode:
        raise ValueError("文件无法转换为文档预览；可能已加密、损坏或格式不受支持。")
    if len(result.stdout) > 16*MIB:
        raise ValueError("格式化预览内容过大。")
    return result.stdout.decode("utf-8", errors="replace")

def _odp_html(path: Path) -> str:
    _bounded_zip(path)
    namespaces = {
        "draw": "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0",
        "text": "urn:oasis:names:tc:opendocument:xmlns:text:1.0",
        "xlink": "http://www.w3.org/1999/xlink",
    }
    with zipfile.ZipFile(path) as z:
        info = z.getinfo("content.xml")
        if info.file_size > 12*MIB:
            raise ValueError("演示文稿内容过大。")
        root = ET.fromstring(z.read(info))
        parts = []
        total = 0
        for i, slide in enumerate(root.findall(".//draw:page", namespaces)):
            if i >= 300:
                parts.append("<p>预览仅显示前 300 张幻灯片。</p>")
                break
            parts.append(f"<section><h2>幻灯片 {i+1}</h2>")
            for elem in slide.iter():
                if elem.tag in {"{" + namespaces["text"] + "}p", "{" + namespaces["text"] + "}h"}:
                    text = "".join(elem.itertext()).strip()
                    if text:
                        tag = "h3" if elem.tag.endswith("}h") else "p"
                        parts.append("<"+tag+">"+html.escape(text)+"</"+tag+">")
                if elem.tag == "{" + namespaces["draw"] + "}image":
                    name = elem.get("{" + namespaces["xlink"] + "}href", "").lstrip("./")
                    if not name or name not in z.namelist():
                        continue
                    ext = Path(name).suffix.lower()
                    mime = {".png":"png",".jpg":"jpeg",".jpeg":"jpeg",".gif":"gif",".webp":"webp"}.get(ext)
                    meta = z.getinfo(name)
                    if mime and meta.file_size <= 2*MIB and total + meta.file_size <= 8*MIB:
                        total += meta.file_size
                        parts.append('<img src="data:image/'+mime+';base64,'+base64.b64encode(z.read(meta)).decode("ascii")+'" alt="幻灯片图片">')
            parts.append("</section><hr>")
        return "".join(parts) or "<p>未找到幻灯片内容。</p>"

def _email_html(path: Path) -> str:
    msg = BytesParser(policy=policy.default).parsebytes(path.read_bytes())
    parts = ["<h2>"+html.escape(str(msg.get("Subject") or "无主题"))+"</h2>"]
    for key, label in (("From","发件人"),("To","收件人"),("Date","时间")):
        if msg.get(key):
            parts.append("<p><strong>"+label+"：</strong>"+html.escape(str(msg[key]))+"</p>")
    body = msg.get_body(preferencelist=("plain", "html")) if msg.is_multipart() else msg
    if body:
        content = body.get_content()
        if isinstance(content, str):
            parts.append(content if body.get_content_type()=="text/html" else "<pre>"+html.escape(content)+"</pre>")
    names = [str(part.get_filename() or "附件") for part in msg.iter_attachments()]
    if names:
        parts.append("<h3>附件</h3><ul>"+"".join("<li>"+html.escape(n)+"</li>" for n in names[:1000])+"</ul>")
    return "".join(parts)

def _odt_images(path: Path) -> dict[str,str]:
    """Resolve only embedded raster entries in the ODT ZIP, never external
    image links, local filesystem paths, scripts, or SVG."""
    result = {}
    total = 0
    with zipfile.ZipFile(path) as z:
        for item in z.infolist():
            if not item.filename.startswith("Pictures/") or item.is_dir():
                continue
            ext = Path(item.filename).suffix.lower()
            mime = {".png":"png",".jpg":"jpeg",".jpeg":"jpeg",".gif":"gif",".webp":"webp",".bmp":"bmp"}.get(ext)
            if not mime or item.file_size>2*MIB or total+item.file_size>8*MIB:
                continue
            total += item.file_size
            result[item.filename] = "data:image/"+mime+";base64,"+base64.b64encode(z.read(item)).decode("ascii")
    return result

def _rich(path: Path) -> dict[str, str]:
    _size(path, RICH_LIMIT)
    suffix = path.suffix.lower()
    if suffix not in RICH:
        raise ValueError("此文件不支持富文档预览。")
    note = "本地只读文档预览，外部链接、脚本及远程资源已隔离。"
    embedded_images = None
    if suffix in {".html", ".htm", ".xhtml"}:
        value = _decode(path.read_bytes())
    elif suffix in {".odt", ".ott", ".rtf"}:
        value = _pandoc_html(path, "rtf" if suffix == ".rtf" else "odt")
        if suffix != ".rtf":
            embedded_images = _odt_images(path)
        note = "文档内容预览，原始分页和复杂排版可能与办公软件不同。"
    elif suffix in {".odp", ".otp"}:
        value = _odp_html(path)
        note = "演示文稿内容预览：按幻灯片展示文字和内嵌图片，不复刻原始动画和布局。"
    else:
        value = _email_html(path)
        note = "邮件只读预览，外部图片和跟踪内容不会加载。"
    return {"html": sanitize_html(value, embedded_images), "note": note}

def _native_archive_listing(path: Path) -> tuple[list[dict[str, Any]], bool]:
    """Windows ships read-only libarchive listing (tar.exe). Never extract.
    Stop input/output/time abuse using bounded reads and a strict deadline."""
    _size(path, 60*MIB)
    win_tool = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "tar.exe"
    exe = str(win_tool) if os.name == "nt" and win_tool.is_file() else shutil.which("bsdtar")
    if not exe:
        raise ValueError("RAR/7z 目录预览需要系统 libarchive 工具，请下载后解压查看。")
    proc = subprocess.Popen([exe,"-tf",str(path.resolve())],stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL,
                            creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    lines: list[bytes] = []
    state={"truncated":False}
    def read():
        total=0
        assert proc.stdout is not None
        try:
            while True:
                line=proc.stdout.readline(65537)
                if not line:
                    break
                total+=len(line)
                if len(lines)>=MAX_ENTRIES or total>4*MIB or len(line)>65536:
                    state["truncated"]=True
                    proc.terminate()
                    break
                lines.append(line)
        except OSError:
            pass
    thread=threading.Thread(target=read,daemon=True)
    thread.start()
    try:
        proc.wait(timeout=12)
    except subprocess.TimeoutExpired:
        proc.kill();proc.wait()
        raise ValueError("压缩包目录读取超时，请下载后打开。")
    finally:
        thread.join(timeout=2)
        if proc.stdout is not None:proc.stdout.close()
    if proc.returncode and not state["truncated"]:
        raise ValueError("无法读取此压缩包，可能加密、损坏或格式不受支持。")
    entries=[{"name":_decode(line).rstrip("\r\n"),"size":None,"directory":line.rstrip().endswith(b"/")} for line in lines]
    return entries,state["truncated"]

def _archive(path: Path) -> dict[str, Any]:
    _size(path, ARCHIVE_LIMIT)
    suffix = path.suffix.lower()
    entries: list[dict[str, Any]] = []
    truncated = False
    if suffix in {".rar", ".7z"}:
        entries,truncated=_native_archive_listing(path)
    elif suffix in ZIP_SUFFIXES or zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as z:
            infos = z.infolist()
            truncated = len(infos) > MAX_ENTRIES
            for info in infos[:MAX_ENTRIES]:
                entries.append({"name":info.filename, "size":info.file_size, "compressed":info.compress_size,
                                "directory":info.is_dir(), "encrypted":bool(info.flag_bits & 1)})
    else:
        name = path.name.lower()
        if not (name.endswith((".tar",".tgz",".tar.gz",".tar.bz2",".tbz2",".tar.xz",".txz"))):
            raise ValueError("此压缩格式不支持目录读取，请下载后用解压工具打开。")
        total = 0
        with tarfile.open(path, mode="r|*") as tar:
            for info in tar:
                if len(entries)>=MAX_ENTRIES or total+max(info.size,0)>200*MIB:
                    truncated=True
                    break
                total += max(info.size,0)
                entries.append({"name": info.name, "size":info.size, "directory":info.isdir(),
                                "link":info.issym() or info.islnk()})
    return {"entries":entries,"truncated":truncated}

def _raster(path: Path, page: int | None = None) -> dict[str,Any] | bytes:
    from PIL import Image
    _size(path, 100*MIB)
    if path.suffix.lower() not in RI:
        raise ValueError("此文件不支持转换图片预览。")
    with Image.open(path) as image:
        count = min(getattr(image,"n_frames",1), MAX_PAGES)
        if page is None:
            return {"pages":count, "width":image.width, "height":image.height}
        if page<0 or page>=count:
            raise ValueError("页码超出范围。")
        image.seek(page)
        if image.width * image.height > 65_000_000:
            raise ValueError("图片像素过大，已停止预览。")
        image.thumbnail((2200,2200))
        image = image.convert("RGBA" if "A" in image.getbands() else "RGB")
        out = io.BytesIO()
        image.save(out, format="PNG")
        return out.getvalue()

def _book(path: Path, page: int | None = None) -> dict[str,Any] | bytes:
    import fitz
    _size(path, BOOK_LIMIT)
    suffix = path.suffix.lower()
    if suffix not in BOOK:
        raise ValueError("此文件不支持电子书预览。")
    if suffix in {".epub",".cbz",".xps",".oxps"}:
        _bounded_zip(path)
    with fitz.open(str(path)) as doc:
        if doc.needs_pass:
            raise ValueError("文件已加密，请解密后打开。")
        if doc.is_reflowable:
            doc.layout(width=600,height=800,fontsize=12)
        count = min(len(doc),MAX_PAGES)
        if page is None:
            return {"pages":count}
        if page < 0 or page >= count:
            raise ValueError("页码超出范围。")
        item = doc.load_page(page)
        rect = item.rect
        scale = min(2.0, 1800/max(rect.width,1), 2200/max(rect.height,1))
        pix = item.get_pixmap(matrix=fitz.Matrix(scale,scale),alpha=False)
        return pix.tobytes("png")

def preview_response(path: Path, preview: str, page: int = 0):
    """Return a response only for explicit preview modes; raw download unchanged."""
    if not preview:
        return None
    headers={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}
    try:
        if preview=="rich":
            return JSONResponse(_rich(path),headers=headers)
        if preview=="archive":
            return JSONResponse(_archive(path),headers=headers)
        if preview in {"raster-info","book-info","raster-page","book-page"}:
            fn = _raster if preview.startswith("raster") else _book
            if preview.endswith("-info"):
                return JSONResponse(fn(path),headers=headers)
            return Response(fn(path,page), media_type="image/png",headers=headers)
        raise HTTPException(400, "不支持的预览模式。")
    except HTTPException:
        raise
    except (ValueError, subprocess.TimeoutExpired) as error:
        raise HTTPException(422, str(error) if isinstance(error,ValueError) else "文档转换超时，请下载原文件。") from error
    except Exception as error:
        raise HTTPException(422, "无法解析文件。它可能损坏、已加密、缺少解码器或格式不受支持。") from error
