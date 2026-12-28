# Harness 0.4.0-rc.1 候选升级

**当前分支为预发布开发验证，不是可公开分发的安装包；不要直接切换主分支或发布 tag。**

2026-12-26 的官方发布：
https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-rc.1

## 来源及已完成

- npm 官方 latest/next 均为 0.4.0-rc.1。原锁定列表 187 个 DSH 包里 168 个存在此精确版，19 个没有此版（部分移除或者改名）。使用官方 dsh/base/web-app 精确版本及完整 pnpm 锁，移除旧覆盖表，避免混装 rc.6 的内部包。
- 官方已将 DeepSeek adapter 改为 Messages 协议。Paperead 还支持不同 OpenAI 兼容模型，候选先由官方 pi-ai OpenAI Completions adapter 走原来的本机 API Key 代理，并保留旧 provider id；不让研究 Agent 直接接触用户私密供应商 Key。实际旧会话的模型配置/不同厂商必须进一步验证。
- 0.4 默认 HTTP 路由要求认证。现有 Paperead 内部 /v1 仍需原非空进程 token，未授权拒绝；仅健康检查可匿名。没有公开未认证的官方 API。
- 改用原生 Agent 注册表及子 Agent listDescendants；适配官方 agent/assistant-stream 实时帧和单工具消息 toolCallId，不改旧前端 SSE 协议、不丢工具结果 meta。
- 官方 Node 24.22.3 x64 签名和 SHA256 已核实，隔离 npm 环境和 pnpm 11.29.0 冻结锁环境都完成完整 fake-LLM 回归，Zotero、文件/终端、计划、标题、流式输出、工具及重启恢复均通过。使用 rc.6 合成 JSONL 副本在 0.4 实际恢复至第 2 轮。
- 官方 0.4 原生 Web UI 使用 token 登录；通过 agent/test/native-web-boot-0.4.mjs 纯合成隔离实例，真实浏览器已打开挂接的 rc.6 旧会话与原版设置（新版设置在左下「更多」菜单）。隔离配置尚未接入 profileContext/config-editor，所以原版会话默认权限控件显示不可用；此项需要正式集成。正式前端尚未换为原版 Web。主 Agent 已抽取官方 Web 组件组合，实验开关 PAPEREAD_AGENT_NATIVE_WEB=1 复用同一监听器；仅内部鉴权路由绑定已有 Paperead 会话，原版浏览器登录使用官方 Cookie，不输出登录 token。该开关暂不面向正式用户。

## 开发验证

安装 Node 24.22.3 或满足官方 engines 的版本，使用 pnpm 11.29.0。在 agent/ 执行 pnpm install --frozen-lockfile，再运行 npm run test:full。不用 npm install 替换生产锁。测试不允许使用已有用户 DSH_HOME 或真实 API Key。

运行开发版时请明确 PAPEREAD_NODE 指向已验证的合适版本；本分支在 Agent 启动前明确校验新的 Node 最低要求。

## 发布门槛（尚未完成）

- Node 24.22.3 已迁移精简包及完整包分发脚本，固定官方 exe SHA256，验证后原子替换；旧 Node 不被选中。小灰真实签名验证、34.5 MB 精简包离线安装和 Agent 启动通过。正式完整安装包及依赖仓库资产发布仍需单独验证。
- 验证多个真实供应商、所有审批/权限状态、图片/文件、长上下文、模型切换、SQLite 搜索和官方 Settings。确认旧会话恢复之外的所有操作，且严禁直接将用户实际旧 DSH_HOME 用于未批准的预发布测试。
- 0.4 原版客户端为 React 19；应先集成官方认证的工作区/设置/下载及文件预览，并保持 Paperead 科研插件、项目与文献库的 ID 映射；移除临时自研 UI 前需回归。
- Windows/Android 打包和签名另行实测。此分支不能直接发给普通用户。


## 适配回归（小灰）

- 两套 Agent 主入口（默认和原版 Web 实验模式）均在冻结依赖下实际运行，修复 0.4 commands.execute 新增附件参数导致权限命令失败，read-only / workspace-write 通过。
- 官方 SQLite 全文检索接入科研助手侧栏，检索中文标题、用户问题、最终回答，不索引思考和工具日志用于展示；按 Paperead 有效项目的会话 ID 限定，离线可检索标题。实际官方索引命中中文问题，空 ID 列表不返回会话。
- 原版 Web 认证入口绑定既有会话并签发浏览器 Cookie；不向稳定版暴露试验入口。原生 Web 新建会话需要完整双向 Paperead 项目目录映射，原生审批容器和 profileContext/config-editor 尚需完成，再启用为正式默认界面。
