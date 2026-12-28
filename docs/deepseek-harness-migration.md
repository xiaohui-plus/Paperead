# 科研助手合并与 DeepSeek Harness 原生工作区迁移

## 本轮可用的改动

- 桌面端研究、综述合并成「科研助手」，旧 review URL 兼容。项目数据库的 kind、项目 ID、session ID、文件及历史没有迁移或删除；统一列表保留两类项目。新建项目默认 research，综述通过统一入口的快捷任务、既有技能和模板完成。移动端仍专注阅读。
- 采用已随 Agent 分发的 DSH 0.1.0-rc.6 官方 MIT theme，限定作用域为科研工作区；对话 16/28px，欢迎标题 26/32px，输入框 15/24px，并采用原版的 748px 正文宽度及 780px 输入框宽度设计。Paperead 的全局缩放不变。
- 已生成文件的预览和下载分开，下载不强制打开窗口，仍由已有项目路径边界/API 返回原文件。既有设置、模型选择和沙箱权限机制保持完整。
- Agent 仍是官方 dsh-base + Paperead 科研插件 (MIT 上游；本项目许可独立)。无替换模型、无新账号密钥要求。

## 原生 Web 集成隔离验证

agent/test/native-web-boot.mjs 是开发验证入口，不属于生产启动流程。它读取官方 rc.6 的 web-app 配置中客户端与网关组件的 roster，复用同一 dsh-base 实例和原科研插件，刻意不应用会关掉既有 research tools 的官方 agent-preset overlay。只使用临时 DSH_HOME、localhost、假模型和合成项目。

已用旧 /v1 会话请求产生真实 DSH JSONL，随后官方 session.list/history 直接读取该会话、官方 ZIP 导出同一个日志。重启测试通过官方 WorkspaceEntity.attachSession 绑定相同 cwd 的旧会话；没有复制或重写会话。官方原版 UI 可通过浏览器加载。

下一阶段要将项目及工作区映射、模型配置桥接、官方下载和权限交互接入产品的受控 IPC/API 后再启用原生前端。不能把 rc.6 未认证的 loopback /api 直接暴露给所有本地网页，也不能由两个界面重复发起同一会话。原版界面不是本轮生产默认入口，原设置/审批和科研能力仍走现有受保护通道。

## 测试

- 使用独立 Python 数据目录和 headless Edge：先构建 web，再设置 PAPEREAD_TEST_WEB_DIST 指向构建产物，运行 scripts/test-unified-research-workspace.py。可选 PAPEREAD_TEST_NATIVE_URL 指向隔离原版 UI 测试实例；不要指向日常用户工作区。
- tests/test_research_store.py、tests/test_research_side_chat.py、tests/test_research_explorer.py、tests/test_research_review_standard.py 覆盖原有后端契约。
