# 安全的问题反馈通道

- 官方代提交：客户端只向 `https://paperead.cn/api/paperead/feedback/submit` 发送用户明确填写的标题、描述与截图；独立 Node 服务在官网服务器用服务端环境变量 `PAPEREAD_FEEDBACK_RELAY_TOKEN` 提交至固定公开仓库 `deng_xiaohui/paperead_issue`。访问令牌不进入 UI、前端、客户端 sidecar、安装包、便携包或 Git。未配置则返回不可用，不会换用个人账号。
- 个人账号：用户可以登录 Gitee 网页自行提交；也可在连接的本地/配对 Paperead 后端中设置自己的访问令牌，直连 Gitee 创建 Issue。普通账号可能没有附件仓库写权限，因此截图可通过网页版手工附上。官方服务不接受、保存或转发个人令牌。
- 防滥用：固定目标和操作，无客户端控制仓库、URL、权限或令牌；每 IP 10 分钟 3 次，全球每小时 30 次、24 小时 100 次，3 个并发请求；6 张、单张 8MB、合计 12MB 的图片上限和 MIME/文件头校验；不回显上游错误或记录内容。限流在独立单进程服务内生效；服务重启后内存限额复位，若扩大规模需使用共享持久化限流。Nginx 只有精确状态与提交路径，代理覆盖 X-Real-IP 并移除 Cookie/Authorization。**不能把限流当认证**，公开反馈仍可能遭到滥用；使用只对反馈仓库有必要权限的专用账号，保留紧急关闭通道能力。公开 Issue 与截图由用户主动提交。

## 旧令牌安全处理（必须）
旧版 Windows 壳将 AES 密文与解密密钥共同分发，不能视为秘密。立即在 Gitee 个人访问令牌页面吊销旧令牌；如果已发过便携包，旧资源文件也可能包含凭据。不要把旧令牌复用到新服务。以前分发的安装包无法远程收回，吊销是必要的。使用专用低权限反馈账号，明确仅反馈仓库写入权限，创建 Issue 和上传截图所需权限；个人账号开发用 PAT 请勿复用。

## 服务器配置
运行时 Node 22+，仅监听 `127.0.0.1:8791`。部署文件在 `deploy/feedback-relay/`，源码 `scripts/feedback-relay.mjs`。通过 HTTPS 反代，并仅让 Nginx 将真实源 IP 传入服务。令牌文件由 root 以 0600 保存在 `/etc/paperead/feedback-relay.env`，不在代码目录。在已配置服务器 SSH 的 Windows 电脑上运行 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/configure-official-feedback.ps1`，在服务器的隐藏输入提示内粘贴新令牌，可先检查 Gitee 账号有效性再写入；也可以在 SSH 终端使用编辑器输入新令牌（不要在聊天、命令参数、Git、日志中粘贴）。文件单行格式 `PAPEREAD_FEEDBACK_RELAY_TOKEN=<新令牌>`；用 systemd 重启服务。状态 GET 只有 available 和公开仓库及大小限制，没有凭据；不代表已完成真实 Issue 提交。删除/清空令牌并重启即可停用代提交。

## 构建与验证
新构建不再调用旧的 pack-feedback-token 脚本；旧脚本现在直接拒绝执行。Rust 不再嵌入、解密或注入官方令牌，Python 也忽略旧环境变量。便携构建只复制明确的运行资源目录。请从最新源码全量重建壳、sidecar、前端及安装包，不复用旧 EXE/资源。禁止将 `/etc/paperead/feedback-relay.env` 或个人 `feedback-settings.json` 分发。隔离测试：`node --test scripts/test-feedback-relay.mjs`、`python -m pytest tests/test_feedback.py`；测试不接触真实 Gitee、不会提交 Issue。

## 邮件提醒与可靠反馈队列（双通道）
官方服务在两个服务端凭据均完成配置后开放提交。POST 立即持久化反馈并返回 HTTP 202、feedback_id；这代表服务器已收件，不代表邮件或 Issue 已送达。客户端使用同一草稿的 request_id 防止超时重试重复入队。服务端独立处理 QQ SMTP TLS 465 通知与 Gitee Issue；邮件不包括截图、正文、令牌或用户电子邮件，只含标题、编号、时间、截图数和固定仓库链接。
持久化目录由 systemd StateDirectory 分配，0700，记录 0600，写入文件并 fsync 后原子替换。上限 5000 份记录 / 512 MiB（接近上限拒绝新提交，绝不静默删除）。已成功发布 Issue 后释放本地截图副本，保留反馈记录。明确拒绝/限流的可重试错误退避重试；不确定外部操作是否成功、进程在发送时崩溃、永久错误则标记 review，需管理员比较反馈编号后处理，避免重复邮件/Issue。无需公开管理接口。
管理员把审核后的收件地址写入 root-only /etc/paperead/feedback-recipient，绝不提交 Git。运行 scripts/configure-feedback-mail.ps1，输入 QQ 发件邮箱（默认收件邮箱）与 SMTP 授权码；验证 TLS 登录后存 root-only /etc/paperead/feedback-mail.env。与 Gitee 新令牌分别安全配置，均无需在聊天填写。配置过程只验证登录、不实际发送邮件/Issue。
升级既有站点使用 deploy/feedback-relay/upgrade-outbox.sh，参数为临时 staging 目录及已审核的固定收件邮箱；不改 nginx 或覆盖已有凭据。公开 status 仅表示两个配置存在，不证明实际投递成功。首次真实提交后，管理员应查收件邮箱与 Gitee。仅在服务器 root 权限下检查 /var/lib/paperead-feedback-relay 的记录状态，避免打印完整反馈正文和图片。
