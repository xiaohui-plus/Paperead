# Word 文档导入

文献库支持选择或拖入 .docx，在本地服务中转换为可搜索的 PDF，再沿用已有的解析、阅读和论文下载流程。临时转换不会改动原始 DOCX，也不会将其作为文献原件长期保存。电脑端同一文件夹内相同 DOCX 内容去重。

## 转换环境

- 优先检测已安装的 LibreOffice（PATH 或 Windows 标准安装目录）；可通过环境变量 PAPEREAD_LIBREOFFICE 指定 soffice 可执行文件的绝对路径。
- Windows 没有 LibreOffice 时，用已安装且可用的 Microsoft Word 后台导出固定版式 PDF。
- 无可用转换器时，明确提示安装上述工具；不会写入伪 PDF。正式完整安装包可考虑预置 LibreOffice，当前源代码开发不自动下载安装软件。
- 手机和平板本机导入 DOCX 时需要连接电脑，用户确认后临时转换，PDF 返回并保存在设备；离线 PDF/Markdown 导入不受影响。转换文件不发送至公共转换网站。
- DOCX 上限 50 MB。加密文档、宏、嵌入对象、外链资源等不进入转换；普通 HTTP/HTTPS 超链接可保留。复杂文档的实际版式取决于转换工具、字体和 Office 兼容程度。
- 运行测试：python -m pytest -q tests/test_docx_import.py tests/test_library_folders.py；安装了 Word 或 LibreOffice 时可设置 PAPEREAD_TEST_REAL_DOCX=1 执行真实转换；python scripts/test-mobile-edition.py --docx-import-only 验证隔离 Edge 的文件选择和本机 PDF 保存。
