# Harness 0.4 原版工作台（本地开发预览）

Paperead 保持现有研究 / 综述合并后的前端作为默认入口。原版 Harness Web 仅供本地验证，不发布、不对外监听、不替代现有移动端。

- 仅在桌面开发环境中给 **Python 服务和 Node Agent** 设置 `PAPEREAD_AGENT_NATIVE_WEB=1`，二者使用同一应用私有 `DSH_HOME`、内部认证及本机端口。不要将端口映射到公网或局域网。
- 本地项目页 URL 附加 `nativeHarness=1`；项目会话右键菜单会显示「原版工作台（预览）」；默认 URL 看不到额外入口。
- 后端校验本机来源、同源 Origin、自定义请求头和已存在的 Paperead 会话，才签发同一 Agent 进程的原版登录地址；不会向浏览器返回 Paperead 内部 API token。
- 原版配置编辑器使用独立且可写的 profile preference 层；模型代理、默认模型和应用管理的 profile 列表不可被覆盖。原版模型/账号管理、插件安装入口关闭。
- 原版根会话只允许登记到工作路径完全相同且没有歧义的项目。真实原版 `session-UUID`、历史 Paperead `s_...` 及早期实验无连字符 UUID 均保留原 ID。子代理不产生额外项目根会话。系统提醒不是用户消息，不镜像到聊天历史。
- 原版 UI 与原 Paperead UI 共用 Agent 和会话日志，不另建第二份 Agent。原版用户消息、助手、工具和标题事件进入已有项目数据库，先持久化本地 spool，服务恢复后按批重试；确认会话已删除时停止投递。原版发起的审批仍由原版交互处理，Paperead 发起的审批保留现有处理链。
- 合成回归：`node agent/test/native-bridge.mjs`；`PAPEREAD_AGENT_NATIVE_WEB=1 node agent/test/full-regression.mjs`；`pytest tests/test_native_research_bridge.py`；在已安装依赖和 Edge 的 Windows 开发环境运行 `python scripts/test-native-harness-workspace.py`。所有验证仅使用隔离数据和 mock 模型，不消耗真实 API 额度。

当前仅支持本地实验、尚不默认启用。跨 UI 并发操作、会话删除后的原版索引刷新和正式 WebView2 安装版的原版入口行为仍需发布前验证。
