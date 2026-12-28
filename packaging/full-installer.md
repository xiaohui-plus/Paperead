# Paperead Windows x64 完整安装包（独立构建）

普通安装包保持轻量版；完整版内置 Pandoc、Node、BabelDOC 的独立 Python 与全部布局模型/字体/分词/CMap、MiKTeX 便携版与默认中英文报告模板需要的宏包，以及 WebView2 离线安装器。模型 API 配置和在线 LLM 请求仍需要用户自己的账号/网络，并不意味着模型推理本地化。自定义 TeX 宏包可能仍需另装。

## 从洁净构建目录准备依赖

推荐由 Windows 构建机执行准备脚本（先将实际许可、源代码位置及版权声明审核后放在 packaging/full-notices/）：

    powershell -NoProfile -ExecutionPolicy Bypass -File scripts/prepare-full-deps.ps1 -NoticesDir packaging/full-notices -Python D:\path\to\build-python.exe -BuildId 20261226

它只产生新的 .tmp/full-deps-input-20261226 和 .tmp/full-deps-build-20261226，不触碰用户已安装的数据目录；随后进行 StageOnly 和真正安装包构建。GitHub Actions 的 full-windows-test-build.yml 只手动触发、无发布权限、仅保留测试安装包与 SHA256；缺少审核材料时提前失败。

准备一个新 `.tmp/full-deps-input-<build-id>` 文件夹，结构严格如下（不要指向用户数据、已安装过的个人库、凭据或缓存）：

    tools/pandoc/pandoc.exe
    engines/node/24.22.3/node.exe
    engines/babeldoc/0.7.1/python/python.exe
    engines/babeldoc/0.7.1/python/... (完整独立 Python)
    engines/babeldoc/0.7.1/run_babeldoc.py
    engines/babeldoc/assets/fonts/...
    engines/babeldoc/assets/models/...
    engines/babeldoc/assets/tiktoken/...
    engines/babeldoc/assets/cmap/...
    engines/miktex/portable/texmfs/install/miktex/bin/x64/xelatex.exe
    engines/miktex/portable/... (完整便携安装)
    notices/REDISTRIBUTION.md
    notices/... (所有依赖实际许可、版权声明、相应源代码下载位置)

- Pandoc 2.19.2 取自官方 Windows ZIP，核对 `server/research/pandoc_setup.py` 的固定 SHA256。Node 24.22.3 从 nodejs.org 官方发布取 x64 可执行文件，校验官方 SHASUMS256，保留许可原文。
- BabelDOC 使用 `scripts/build-engine.ps1 -Version 0.7.1 -OutDir .tmp/full-engine-dist` 在洁净环境中构建（需 uv）；解压其 engine ZIP 到上述版本目录。将子进程 USERPROFILE/HOME/APPDATA/LOCALAPPDATA 指向新空临时目录，用该引擎执行 `python/python.exe -u run_babeldoc.py --generate-offline-assets <新临时文件夹>`，命令不需要论文/API key。只将生成的 offline_assets ZIP 解压到 assets 目录。脚本会按引擎内部官方 SHA3-256 列表验证并逐个复制，不纳入翻译缓存数据库。
- 使用官方 MiKTeX Setup Utility 在隔离目录创建 portable 安装，装 basic + ctex、默认模板使用的宏包与 Fandol 字体。可参考 `server/tex_setup.py` 的 --portable 安装过程。不要把 D:\MiKTeX 之类系统安装复制进来。在目标迁移后的目录做 xelatex --disable-installer 实际编译，确保不依赖系统 PATH 或在线补包。
- `notices` 必须是独立准备的完整第三方许可证/源代码合规材料。尤其 Pandoc/AGPL/GPL、BabelDOC/DocLayout-YOLO 权重、Python 依赖、OFL 字体和 MiKTeX 各组件均应明确许可。Microsoft WebView2 离线安装器由 Tauri 官方安装器集成。不得直接假定所有缓存文件都可再分发。

构建机需 Rust MSVC、Windows SDK/C++ Build Tools、Node/npm、agent/node_modules（按 agent 锁文件安装）、web/node_modules 与根目录 npm ci、.venv-build 中 Python 3.12 + requirements.txt + requirements-build.txt。使用独立构建机，不覆盖用户安装。

    powershell -ExecutionPolicy Bypass -File scripts/build-full-installer.ps1 -DependencySource .tmp/full-deps-input-<build-id> -StageOnly
    powershell -ExecutionPolicy Bypass -File scripts/build-full-installer.ps1 -ReuseStaged

StageOnly 逐文件校验 SHA3、拒绝 junction/符号链接，真实运行 Node/Pandoc/BabelDOC 版本检查，TeX 在断补包模式中实际编译默认 ctex 模板；生成逐文件 SHA256 manifest。失败不宣称成功。第二条构建独立 full setup，关闭 updater artifact 生成（与轻量版同 ID，后续使用常规更新或重装完整版）。它输出 `release/Paperead_<version>_x64-full-setup.exe`、大小、SHA256；与原版放在不同目录/文件，不自动发布。

## 发行验收

在不安装 Python/Node/Pandoc/TeX 的干净 Win10/11 x64 虚拟机（禁用外网）安装完整版，验证 WebView2 启动、工具链 bootstrap ready、Agent 启动、公式渲染、中文 LaTeX PDF 导出、BabelDOC 缓存种子以及本地 mock 模型翻译。禁止用现有用户数据目录掩盖缺失组件。任一失败不得标记为完整离线运行包。服务端建议在官网提供轻量版和完整版独立 HTTPS 下载、版本、大小、SHA256 和许可说明，不上传大包到 Git 源码仓库。


## 服务器发布/回滚（通过干净虚拟机验收以后）

将 EXE、同名 .sha256、版本及许可证说明上传官网独立版本目录，例如 /downloads/windows/v<version>/full/，保留轻量版原地址与 existing latest.json；先验证下载文件哈希和响应码，再切换官网完整版链接。保留上一版本完整目录，若回归失败只切回旧完整版链接，不动轻量版自动更新通道。安装包本身不负责自动发布。

## 本机核验记录（2026-12-26）

旧版 bootstrap 的 BabelDOC ready 只是引擎可找到，不等于所有离线资源都齐全或安装损坏。本机已安装的 0.7.1 按引擎官方元数据只读验 SHA3-256：字体 34/34、布局模型 1/1 正确；分词 0/1、CMap 0/146，缺项不得用现有用户缓存直接打入所谓完整版。完整包准备脚本通过官方生成器下载并验证 4 个类别，staging 对缺项、校验失败、缺少合法材料硬失败。全量首次启动的清空数据目录模拟测试中 bootstrap 四项 ready/done，未启动下载任务；实际干净虚拟机验收仍需 Windows full EXE。旧轻量版和完整版同一应用 ID，常规薄包更新后可能需要重新获取完整资源；发布完整包更新前应在干净虚拟机验证该升级路径。

现有本机公开运行时目录粗略体积（并非已生成的安装包体积）：BabelDOC 引擎 ~659 MB、字体/布局模型已验证 ~341 MB、Node ~90 MB、Pandoc ~122 MB、系统 MiKTeX 安装 ~1,049 MB（便携包实际大小需构建后测量）、server sidecar ~197 MB、agent ~208 MB。完整资源远超普通轻量包，应从官网服务器独立提供 HTTPS 下载。

资源准备脚本使用受限并发的官方 BabelDOC 0.7.1 下载与归档逻辑（默认最多 2 个字体或 CMap 文件同时下载），避免代理连接数不足造成 503 / PoolTimeout；仍以官方逐文件哈希及完整离线 ZIP 为验收条件。
