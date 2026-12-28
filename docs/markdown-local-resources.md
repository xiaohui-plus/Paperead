# 本地 Markdown 资料包

文献库的“添加文章 / 导入”支持 UTF-8 `.md`、`.markdown` 和 `.zip`。普通 Markdown 仍按原文件字节保存。ZIP 资料包应只包含一篇 Markdown 文档，及与其位于同一目录或子目录的本地资源，例如：

```
资料包.zip
└─ 讲义/
   ├─ 讲义.md
   ├─ 图片/示意图.png
   └─ 附录/数据.csv
```

文档中的 `![示意图](图片/示意图.png)` 会离线显示，`[数据](附录/数据.csv)` 下载已导入的附件。相对路径、中文及 URL 编码的空格均受支持。不读取未选择的相邻文件。远程图片不会自动访问，缺失资源保持文字占位，显式点击外部链接才会打开浏览器。

- 图片：PNG、JPEG、GIF、WebP，校验文件签名；附件：PDF、TXT、CSV、DOCX、XLSX、PPTX（仅下载），不渲染 HTML、SVG 或主动执行内容。
- ZIP 上限 40 MiB，最多 256 条目，仅 1 篇 Markdown，Markdown 上限 10 MiB，资源单文件上限 20 MiB，实际提取总量上限 50 MiB。拒绝绝对路径、反斜杠、父目录遍历和不安全路径，不将 ZIP 条目解压到文件系统。
- 阅读的“下载”仍拿到逐字节原始 Markdown；存在已导入附件时额外提供 ZIP 按钮，可带原始 Markdown 与已导入附件一起导出并在另一设备手动导入。
- **同步边界**：设备同步 v2 与坚果云既有原件格式不变，Markdown 附件仅保存在当前设备，不暗中上传、不改变旧客户端的原始 Markdown 同步。需要将附件带到另一设备，显式导出 ZIP 再导入。桌面原生拖放只取 PDF/DOCX 路径；Markdown/ZIP 使用文件选择器，以免自动读取相邻磁盘文件。

回归：`node --test tests/markdown_package.test.cjs`、`python scripts/test-markdown-package.py`、`python scripts/test-markdown-library.py`。
