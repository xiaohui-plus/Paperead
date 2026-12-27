"""Local DOCX conversion for the library; keep only the resulting PDF."""
from __future__ import annotations

import io
import os
import re
import shutil
import subprocess
import tempfile
import threading
import zipfile
from pathlib import Path
from xml.etree import ElementTree

import pymupdf

from server.winproc import run_hidden

MAX_DOCX_BYTES = 50 * 1024 * 1024
MAX_EXPANDED_BYTES = 200 * 1024 * 1024
_CONVERT_LOCK = threading.Lock()


class DocxImportError(ValueError):
    pass


def validate_docx(data: bytes) -> None:
    if not data or len(data) > MAX_DOCX_BYTES:
        raise DocxImportError("DOCX 文件为空或超过 50 MB")
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            entries = archive.infolist()
            names = [entry.filename for entry in entries]
            if len(entries) > 10000 or sum(e.file_size for e in entries) > MAX_EXPANDED_BYTES:
                raise DocxImportError("DOCX 解压后的内容过大")
            if len(set(names)) != len(names) or "[Content_Types].xml" not in names or "word/document.xml" not in names:
                raise DocxImportError("不是有效的 DOCX 文档")
            for entry in entries:
                name = entry.filename.lower()
                if "\\" in name or name.startswith("/") or ".." in name.split("/") or entry.flag_bits & 1:
                    raise DocxImportError("DOCX 包含不支持的加密或异常文件")
                if any(part in name for part in ("vbaproject", "/activex/", "/embeddings/")):
                    raise DocxImportError("DOCX 含宏、ActiveX 或嵌入对象，请先另存为普通 DOCX")
                if not name.endswith((".xml", ".rels")):
                    continue
                xml = archive.read(entry)
                if b"<!DOCTYPE" in xml.upper() or b"<!ENTITY" in xml.upper():
                    raise DocxImportError("DOCX 包含不支持的 XML 声明")
                root = ElementTree.fromstring(xml)
                field_parts = []
                for node in root.iter():
                    tag = node.tag.rsplit("}", 1)[-1]
                    if tag == "altChunk":
                        raise DocxImportError("DOCX 包含嵌入式 HTML 内容，请先在 Word 中另存为普通 DOCX")
                    if tag == "Relationship" and node.get("TargetMode", "").lower() == "external":
                        if not node.get("Type", "").endswith("/hyperlink"):
                            raise DocxImportError("DOCX 包含外部链接资源，请先将资源嵌入文档")
                        if not re.match(r"^(https?://|mailto:|#)", node.get("Target", ""), re.I):
                            raise DocxImportError("DOCX 包含不支持的外部链接")
                    if tag == "instrText":
                        field_parts.append(node.text or "")
                    if tag == "fldSimple":
                        field_parts.extend(v for k, v in node.attrib.items() if k.rsplit("}",1)[-1] == "instr")
                if re.search(r"\b(?:DDE(?:AUTO)?|INCLUDETEXT|INCLUDEPICTURE|LINK|DATABASE|IMPORT|RD)\b",
                             "".join(field_parts), re.I):
                    raise DocxImportError("DOCX 含外部数据字段，请先转换为普通文本")
    except (zipfile.BadZipFile, ElementTree.ParseError, RuntimeError, OSError, NotImplementedError) as exc:
        raise DocxImportError("无法读取 DOCX 文件，文档可能已损坏或被加密") from exc


def _libreoffice() -> str | None:
    configured = os.environ.get("PAPEREAD_LIBREOFFICE")
    candidates = [configured, shutil.which("soffice"), shutil.which("libreoffice")]
    if os.name == "nt":
        for key in ("ProgramFiles", "ProgramFiles(x86)"):
            if os.environ.get(key):
                candidates.append(str(Path(os.environ[key]) / "LibreOffice/program/soffice.exe"))
    return next((str(path) for path in candidates if path and Path(path).is_file()), None)


# Use an independent, noninteractive Word automation instance. The original
# document is never opened directly or modified; the input is a temporary copy.
_WORD_SCRIPT = r"""
$ErrorActionPreference = 'Stop'
$word = $null
$document = $null
$oldUpdate = $null
try {
    $word = New-Object -ComObject Word.Application
    $word.Visible = $false
    $word.DisplayAlerts = 0
    $word.AutomationSecurity = 3
    $oldUpdate = $word.Options.UpdateLinksAtOpen
    $word.Options.UpdateLinksAtOpen = $false
    $document = $word.Documents.Open($env:PAPEREAD_DOCX_INPUT, $false, $true, $false)
    $document.ExportAsFixedFormat($env:PAPEREAD_DOCX_OUTPUT, 17, $false)
} finally {
    if ($null -ne $document) {
        try { $document.Close(0) } catch {}
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($document)
    }
    if ($null -ne $word) {
        if ($null -ne $oldUpdate) { try { $word.Options.UpdateLinksAtOpen = $oldUpdate } catch {} }
        try { $word.Quit(0) } catch {}
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($word)
    }
}
"""


def _run_converter(input_path: Path, output_path: Path) -> None:
    office = _libreoffice()
    if office:
        profile = (input_path.parent / "office-profile").as_uri()
        # Isolated profile avoids intercepting a user's open LibreOffice session.
        command = [office, f"-env:UserInstallation={profile}", "--headless", "--nologo",
                   "--nodefault", "--norestore", "--convert-to", "pdf:writer_pdf_Export",
                   "--outdir", str(output_path.parent), str(input_path)]
        env = None
    elif os.name == "nt":
        powershell = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"
        command = [str(powershell), "-NoProfile", "-NonInteractive", "-Command", _WORD_SCRIPT]
        env = {**os.environ, "PAPEREAD_DOCX_INPUT": str(input_path),
               "PAPEREAD_DOCX_OUTPUT": str(output_path)}
    else:
        raise DocxImportError("未检测到 DOCX 转换工具，请在运行 Paperead 的电脑安装 LibreOffice")
    try:
        result = run_hidden(command, env=env, capture_output=True, timeout=90, check=False)
    except subprocess.TimeoutExpired as exc:
        raise DocxImportError("DOCX 转换超时，请关闭文档后重试") from exc
    except OSError as exc:
        raise DocxImportError("无法启动 DOCX 转换工具，请安装 LibreOffice 或 Microsoft Word") from exc
    if result.returncode or not output_path.is_file():
        raise DocxImportError("DOCX 转换失败，请确认电脑已安装可用的 Microsoft Word 或 LibreOffice，文档未加密")


def convert_docx(data: bytes) -> bytes:
    validate_docx(data)
    # Limit Office processes and avoid simultaneous automation of Word.
    with _CONVERT_LOCK, tempfile.TemporaryDirectory(prefix="paperead-docx-", ignore_cleanup_errors=True) as directory:
        source = Path(directory) / "document.docx"
        target = source.with_suffix(".pdf")
        source.write_bytes(data)
        _run_converter(source, target)
        try:
            if target.stat().st_size > MAX_EXPANDED_BYTES:
                raise DocxImportError("转换后的 PDF 过大")
            pdf = target.read_bytes()
            with pymupdf.open(stream=pdf, filetype="pdf") as document:
                if not document.is_pdf or document.is_encrypted or document.page_count < 1:
                    raise DocxImportError("转换结果不是有效的 PDF")
            return pdf
        except (OSError, RuntimeError, ValueError) as exc:
            if isinstance(exc, DocxImportError):
                raise
            raise DocxImportError("无法读取转换后的 PDF") from exc
