# Paperead 项目理解

基于 [Gitee 仓库](https://gitee.com/deng_xiaohui/paperead) 的 `master` 分支，版本 `0.2.47`，提交 `f8f8d3e`（2026-12-22）。许可证为 [AGPL-3.0-only](../LICENSE)。

## 一分钟读懂

Paperead 是一个以本地文献库为中心的论文阅读与研究工作台。理解它的关键是看**同一段原文怎样被重复使用**。上传 PDF 后，程序保留原文件，同时提取按阅读顺序排列的内容块。阅读器用这些块展示译文、记录批注，问答用它们组织上下文，研究项目则可以检索它们、按页取证并把结果写进综述。

| 使用场景 | 用户能做什么 | 系统记住什么 |
| --- | --- | --- |
| 找论文 | 学术检索、导入开放获取 PDF、从 Zotero 导入或同步 | 论文 ID、题录、文件夹、PDF |
| 读一篇 | 原版与重排阅读、按需翻译、标注、问答、追查引文 | 内容块、原文位置、译文、阅读进度、对话 |
| 比较多篇 | 建研究或综述项目、搜全文、核对证据、撰写和导出 | 项目、会话事件、引用来源、工作文件和产物 |

例如，想比较三篇论文的实验条件，可以先在文献库导入论文，逐篇阅读方法部分，再在综述项目里要求按“数据集、对照组、指标、出处页码”整理。研究工具可以直接回读原文页。核对数字和实验条件时，应回到对应页面，尤其要检查表格、脚注和跨页内容。

## 系统怎样协作

```mermaid
flowchart TB
    UI["React 阅读器与项目页"] -->|"HTTP / SSE"| API["FastAPI 本地服务"]
    Ext["浏览器扩展与用户脚本"] -->|"配对后访问"| API
    API --> Core["Python 解析、翻译、问答与检索"]
    API --> Store["本地 PDF、JSON、SQLite 和项目文件"]
    API -->|"整篇翻译任务"| Babel["BabelDOC 独立引擎"]
    API -->|"项目消息"| Agent["Node 研究助手 · DeepSeek Harness"]
    Agent -->|"工具调用与会话事件"| API
    Core -->|"按功能调用"| Remote["模型服务与学术数据源"]
    API -->|"研究模型代理"| Remote
```

Windows 桌面版用 [Tauri 2](../src-tauri/src/desktop.rs) 管理窗口、托盘、Python 服务和 Node 研究进程。源码模式可以直接启动 Python 服务，用浏览器访问相同的 Web 界面。[Android 端](../web/src/lib/mobile.ts)主要通过配对或导入同步包阅读和缓存论文，研究与综述入口在电脑端。

从 [App.tsx](../web/src/App.tsx) 可以找到各个页面。文献检索界面提供 arXiv、PubMed、OpenAlex、Europe PMC、Semantic Scholar 和 CORE，另有经 Europe PMC 检索预印本的入口。CORE 需要密钥。[检索服务](../paperead/scholar/search.py)负责查题录和寻找可获取的全文，导入 PDF 后才进入下面的解析流程。

### 1. 从 PDF 到可以定位的段落

1. [文献库](../web/src/components/LibraryPage.tsx)提交 `POST /api/papers/upload`。[后端](../server/main.py)的 `upload_papers` 在同一文件夹内按 PDF 内容去重，保存论文后安排后台解析。上传返回成功时，正文可能还在解析。
2. `_parse_task` 调用 [`parse_pdf`](../paperead/layout.py)。PyMuPDF 提取文字行，程序逐页判断分栏、重建阅读顺序、合并段落，并处理图表和公式。配置识图模型后还可以识别公式。纯扫描件缺少文本层，解析结果为空时状态变为 `failed`。
3. [`LibraryStore`](../server/store.py) 写入内容块并将论文标为 `ready`。[阅读器](../web/src/components/ReaderView.tsx)通过 `GET /api/papers/{id}/blocks` 读取正文、页面尺寸和上次进度。

核心对象是 [`Block`](../paperead/layout.py)。`id` 和 `order` 标识段落与顺序，`page`、`bbox`、`bboxes`、`text_rects` 记录页面位置，`kind` 区分标题、正文、表格等，`text` 和 `translated` 存放原文与译文。重排文字批注使用块 ID 和字符偏移，PDF 批注使用页码、归一化矩形或笔迹。修改分段算法时要一起检查定位和批注，重新解析可能改变块 ID 和偏移。

### 2. 按需翻译与整篇翻译

| | 阅读时按需翻译 | 整篇翻译与译文 PDF |
| --- | --- | --- |
| 请求 | `POST /api/papers/{id}/translate/stream` | `POST /api/papers/{id}/translation/jobs` |
| 执行 | [前端](../web/src/lib/translationPriority.ts)优先选择屏幕内的块，再预取后续内容。[翻译模块](../paperead/translate.py)保护引用、公式等文本并调用模型 | [BabelDOC](../server/babeldoc_engine.py) 在独立进程中生成译文 PDF，并按版面坐标把译文映射回内容块 |
| 进度 | 通过 SSE 逐块返回并保存，重连时可读取已完成的译文 | 返回任务 ID，前端轮询进度。服务重启后，运行中或排队中的任务转为暂停，可续跑 |
| 排查 | 看模型配置、可翻译块和流式事件 | 还要检查引擎是否就绪。缺少引擎时会返回 `engine_missing` |

两条路径共享正文块里的当前译文。**切换目标语言并发起新翻译**会清空旧的块译文、术语表和自动重点。整篇任务运行期间，同篇同语种的按页请求会返回 HTTP 409，避免互相覆盖。

### 3. 单篇问答与跨论文研究

**单篇问答**走 `/api/papers/{id}/ask/stream`。默认由 Python 的 [论文档案模块](../paperead/tutor/dossier.py)整理章节、摘要、段落和图表。正文超出上下文预算时，先保留段落概览，再用 BM25 展开相关段落。后端结合会话记忆、用户选区和可选的联网补充生成回答。排查单篇问答时，先看 `ask_stream` 和 [`qa.py`](../paperead/tutor/qa.py)。

**研究和综述**共用项目与会话机制，项目类型分别为 `research` 和 `review`。

1. [项目页](../web/src/research/ProjectPage.tsx)发送消息。[研究 API](../server/research/api.py)先保存用户消息，再向 Node 研究助手投递任务。后台持续接收事件并写入 SQLite，页面可按事件序号恢复显示。
2. [研究工具](../agent/bundle/lib/tools.js)通过本机内部接口访问文献库。`library_search` 在 [SQLite FTS5 索引](../server/research/search.py)里分别检索题录与段落，合并排名并返回命中页。`paper_read` 再按页读原文。两者复用上传时产生的内容块。
3. 综述可以按大纲、证据、分节草稿、引用核验推进。[引用审计](../server/research/citations.py)检查来源标识、页码、章节覆盖和词语重合度。它能发现不存在的页码，论断是否得到原文支持仍需人工判断。

## 数据保存在哪

源码运行时，[数据目录选择逻辑](../server/runtime.py)优先使用 `PAPEREAD_DATA`，其次考虑用户已配置的位置，未配置时默认使用仓库下的 `data/`。下表中的路径均相对此目录。

| 路径 | 内容 |
| --- | --- |
| `library.json`、`folders.json` | 题录、解析状态、阅读进度和文件夹 |
| `papers/{id}.pdf`、`{id}.blocks.json`、`{id}_assets/` | 原件、结构化正文与译文、裁图，均在 `papers/` 下 |
| `papers/{id}.annotations.json`、`papers/{id}.highlights.json` | 用户标注、自动提取的阅读重点 |
| `papers/{id}_translated/{lang}/` | 对应语言的翻译任务状态、报告和引擎产物 |
| `memory/papers/{id}.chat.json` | 单篇论文问答历史 |
| `research/research.db`、`research/search.db` | 项目及会话事件、文献全文检索索引 |
| `research/projects/{project_id}/` | 项目默认目录，含文件与产物。绑定外部工作目录时还要单独备份该目录 |
| `notes/` | 论文笔记和独立检索索引，与文献库分开 |
| `model-settings.json`、`app-settings.json` | 模型配置和应用偏好 |

**共享数据前要检查模型密钥。** README 提到服务端不保存密钥，但当前版本的[设置同步](../web/src/lib/settingsSync.ts)会把模型设置发送给本地服务，[`put_model_settings`](../server/main.py) 将其写入 `model-settings.json`，其中可能含明文 API Key。避免直接分享完整数据目录。模型请求可能发送文本或图片，论文解析后也可能按 DOI 或标题联网[补全摘要](../server/research/abstracts.py)。

**本地源码版的 DeepSeek 配置**使用 `deepseek-flash`。为避免把现有密钥复制到设置里，本地后端增加了对 `env:DEEPSEEK_API_KEY` 的支持。设置中的这段文字是引用，Python 服务会读取启动进程继承的 `DEEPSEEK_API_KEY`，只对 DeepSeek 官方地址使用它。更新 Windows 用户环境变量后需从新终端重启服务。独立安装的桌面版和手机离线直连不会自动获得此改动。

## 从源码启动和继续开发

以下为 Windows PowerShell 命令，在仓库根目录执行。需要 Python 3.10+，构建 Web 前端还需 Node.js 和 npm。全新克隆不含 `web/dist`，本次已在本机完成构建。[启动脚本](../start.bat)负责 Python 环境与后端，前端需单独构建。

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e ".[server,dev]"
npm.cmd --prefix web ci
npm.cmd --prefix web run build
.\.venv\Scripts\python.exe -m server.main
```

- 打开 [文献库](http://127.0.0.1:8010/) 或 [示例论文](http://127.0.0.1:8010/?p=demo)。[健康检查](http://127.0.0.1:8010/api/health)会显示版本、实际数据目录和 `web` 状态。端口由 `PAPEREAD_PORT` 控制。
- 首次打开页面时，[依赖检查](../server/deps_install.py)可能启动 Pandoc、Node、BabelDOC 和 TeX 的自动下载。若只想验证基础排版，可以直接用下方的 CLI 命令。
- 开发界面时，在另一个终端运行 `npm.cmd --prefix web run dev -- --host 127.0.0.1`。[Vite](../web/vite.config.ts) 默认把 `/api` 转到 8010。如果更改后端端口，需同步调整代理。
- 只想提取论文结构时，安装 Python 依赖后直接运行 `.\.venv\Scripts\python.exe -m paperead.cli .\paper.pdf -o .\output`。当前 [CLI 参数](../paperead/cli.py)支持解析和可选公式识别，文件开头示例中的 `--translate` 尚未注册。
- 要运行研究助手，先执行 `pnpm --dir agent install`，然后重启 Python 服务。[启动器](../server/agent_launcher.py)会尝试拉起 Node 进程。项目能创建但发送消息报 `AGENT_UNAVAILABLE` 时，检查 `agent/node_modules` 和数据目录下的 `logs/agent.log`。
- 基础解析不需要模型密钥。真实翻译和问答需配置模型，整篇翻译还需要 BabelDOC。DOCX 或 LaTeX 导出涉及 Pandoc，编译 PDF 还需 TeX 引擎。

## 按改动目标找代码

| 想改什么 | 先看哪里 | 对应验证 |
| --- | --- | --- |
| 双栏顺序、标题、公式与表格 | [layout.py](../paperead/layout.py) 中的 `parse_pdf`、[regions.py](../paperead/regions.py) | `tests/test_layout_*.py` |
| 阅读器布局、选区和批注 | [ReaderView.tsx](../web/src/components/ReaderView.tsx)、[DualReader.tsx](../web/src/components/DualReader.tsx)、[Annotations.tsx](../web/src/components/Annotations.tsx) | [批注与进度测试](../tests/test_annotations_progress.py) |
| 翻译调度、任务恢复 | [library.ts](../web/src/lib/library.ts)、[translation_task.py](../paperead/translation_task.py)、[server/main.py](../server/main.py) | `tests/test_translation_*.py`、[前端优先级测试](../tests/translation_priority.test.cjs) |
| 增加检索源 | [scholar.ts](../web/src/lib/scholar.ts)、[search.py](../paperead/scholar/search.py)、[sources.py](../paperead/scholar/sources.py) | `tests/test_scholar_*.py` |
| 研究工具与综述产出 | [tools.js](../agent/bundle/lib/tools.js)、[tools_api.py](../server/research/tools_api.py)、[综述技能](../agent/skills/write-review/SKILL.md) | `tests/test_research_*.py`、[Agent 回归说明](../agent/README.md) |

## 本次验证范围

在 Windows、Python 3.14.10、Node.js 24.13.0 环境下验证，使用临时文献库。

- Web 的 TypeScript 检查和 Vite 生产构建成功，存在大于 500 kB 的分包提示。`node --test tests/translation_priority.test.cjs` 的 3 项测试均通过。
- Python 测试分两批共 **880 项通过、18 项跳过、0 项失败**。其中一项 Pandoc 探测测试在 Windows 下阻塞，关闭该进程的系统错误弹窗后单独重跑通过。
- 跳过的 18 项中，9 项涉及 MathJax。直接运行 [公式转换脚本](../paperead/vendor/mathjax/tex2svg_server.js)确认找不到 `mathjax-full/js/output/svg.js`，该路径匹配 [`.gitignore`](../.gitignore) 的 `output/` 规则。[后端公式渲染](../paperead/mathrender.py)会尝试改用 matplotlib，复杂公式仍可能只能显示裁图。另有 8 项依赖 Pandoc 或 TeX，1 项缺少 PDF 模板样本。
- 用 FastAPI 测试客户端上传自制的两页双栏 PDF，得到 28 个正文块，每页先左栏再右栏。重复上传复用同一论文，全文检索命中 1 篇，按第 2 页读取返回 14 块。模拟模型只翻译指定的 `b0014`，收到 `start → block → done`。重新连接后读回第 2 页、65.5% 的进度、批注及综述项目会话。
- 本次未调用真实模型，也未运行完整 Node 研究任务、真实 BabelDOC 翻译、Zotero 同步或桌面与手机安装包。以上功能说明依据代码与仓库文档。
