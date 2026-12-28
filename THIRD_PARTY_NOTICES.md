# 第三方组件与许可

Paperead 以 AGPL-3.0 发布。桌面安装包内含以下第三方组件，特此声明。

| 组件 | 用途 | 许可证 | 链接 |
|---|---|---|---|
| PyMuPDF / MuPDF | PDF 解析、渲染、表格识别 | AGPL-3.0（或商业授权） | https://pymupdf.readthedocs.io/ |
| Python | 运行时 | PSF-2.0 | https://www.python.org/ |
| FastAPI | 本地 HTTP 服务 | MIT | https://fastapi.tiangolo.com/ |
| Starlette / uvicorn | ASGI 服务 | BSD-3-Clause | https://www.uvicorn.org/ |
| pydantic | 请求模型 | MIT | https://docs.pydantic.dev/ |
| httpx | HTTP 客户端 | BSD-3-Clause | https://www.python-httpx.org/ |
| OpenAI Python SDK | 兼容模型接口 | Apache-2.0 | https://github.com/openai/openai-python |
| python-multipart | 文件上传解析 | Apache-2.0 | https://github.com/Kludex/python-multipart |
| Tauri | 桌面壳 | MIT / Apache-2.0 | https://tauri.app/ |
| React / React DOM | 前端 | MIT | https://react.dev/ |
| Vite | 前端构建 | MIT | https://vitejs.dev/ |
| KaTeX | 公式渲染 | MIT | https://katex.org/ |
| MathJax 3.2.1 | 服务端 TeX → SVG/PDF 矢量公式渲染 | Apache-2.0 | https://github.com/mathjax/Mathjax-src |
| pdf-lib 1.17.1 / @pdf-lib/standard-fonts 1.0.0 / @pdf-lib/upng 1.0.1 | 原文矢量笔迹 PDF 副本导出 | MIT | https://pdf-lib.js.org/ |
| tslib 1.14.1 / pako 1.0.11 | pdf-lib 运行时辅助、压缩 | 0BSD / MIT、Zlib | https://github.com/microsoft/tslib / https://github.com/nodeca/pako |
| Perfect Freehand 1.2.3 | 手写压感笔迹轮廓与平滑 | MIT | https://github.com/steveruizok/perfect-freehand |
| Material Icon Theme | 文件格式图标 | MIT | https://github.com/material-extensions/vscode-material-icon-theme |

文件格式图标取自 Material Icon Theme 5.18.0，许可证原文见
`web/src/assets/file-icons/LICENSE.txt`。

## AGPL 说明

PyMuPDF 采用 AGPL-3.0 与商业授权双许可。本项目按 AGPL-3.0 开源分发，源码与构建
脚本见仓库根目录及对应 Release 的源码 tag。

如果你希望以闭源方式分发包含 PyMuPDF 的版本，需要向 Artifex 购买商业授权，或替换
PDF 引擎。详细条款以各组件官方许可证原文为准。

Perfect Freehand 的 MIT 版权与许可原文随产品分发，见 `web/public/licenses/perfect-freehand.txt`。

### DeepSeek Harness research-workspace theme

Paperead incorporates the MIT-licensed DeepSeek Harness 0.1.0-rc.6 theme CSS in web/src/research/vendor/dsh-theme (scope selectors adapted). The original MIT license is included in that directory. See https://github.com/deepseek-ai/deepseek-harness.

pdf-lib 导出新增依赖的完整许可证原文随应用分发于 web/public/licenses/pdf-lib-*.txt 与 web/public/licenses/pako-1.0.11.txt。
