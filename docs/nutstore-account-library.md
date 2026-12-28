# 坚果云独立账号文献库

默认的坚果云连接不需要 Paperead 设备配对。手机和电脑分别输入同一坚果云账号及各自的第三方应用密码，即可浏览同一 WebDAV 文件树。无需让另一设备在线；可预览 PDF/Markdown，再按需保存到本地文献库。

- 选择“上传文献”并明确勾选要上传的本地原件。应用直接向官方 HTTPS WebDAV `dav.jianguoyun.com` 的 `Paperead Library/` 专用目录创建普通 PDF 或 Markdown（初版 PDF 32 MiB、Markdown 10 MiB）。目录只在明确上传时创建。不自动上传全部文献、批注、进度或 Markdown 附件。
- 原件以文献标题和内容哈希后缀命名，云端界面隐藏哈希后缀。写入固定使用 `If-None-Match: *`：同名已存在时校验内容是否相同；相同则不重复上传，不同则保留已有文件并提示冲突。不会重写用户其他目录或删除文件。断开连接仅删除本机连接凭据。
- **账号直连不是端到端加密**：普通云端原件由用户自己的坚果云账号管理，可由该账号读取。密码由设备本地保管，使用官方 HTTPS；桌面由本机回环后端代理请求，原生手机由本机 Tauri WebDAV 桥接，均不经过 Paperead 公网服务器。不同设备应用密码不用于共享加密钥匙。
- 旧版配对加密库仍可选（`Paperead-v1/`）。现有加密文件不删除、不自动迁移；只有明确选择旧版模式并具备匹配配对组才可按既有机制读取。账号直连下，批注及进度保留在本机；不宣称同账号自动共享全部个人批注或进度。
- 坚果云正式图标：来自官网公开 favicon `https://www.jianguoyun.com/favicon.ico`，无损转换为 32×32 PNG (`web/src/assets/nutstore.png`) SHA-256 `42e5d42ed515fb9e7cce9a68fe68a5d6d5521edf395ec23a9e107dbf50c2f6c`。用于识别用户选择连接的第三方服务，不表示官方合作或背书。

测试：`pytest tests/test_nutstore.py tests/test_nutstore_browser.py tests/test_nutstore_account.py`、`python scripts/test-nutstore-account.py`（本地 Mock DAV 与隔离 Edge，`PAPEREAD_TEST_WEB_DIST` 指向生产构建）；`python scripts/test-nutstore-cloud.py` 为旧配对加密 vault 的独立回归。

## 文件详情与预览

单击云文献，只使用目录列表返回的真实文件名、类型、大小、修改时间及路径显示详情，不读取原件。桌面为右侧详情栏，手机为底部面板；“预览 PDF”才读取云端原件并使用矢量预览。已明确加载的 PDF 若自带标题、作者、页数，显示解析出的实际字段；无对应字段时省略，不将文件名伪装为论文元数据。

显式保存可复用当前预览的临时原件，切换文件/账号时清理。保存后的本机引用按账号、模式、路径、强 ETag 和字节数隔离；再次打开时只校验本机文献是否存在，不访问云端原件。无强 ETag 时不跨重启推断同名文件仍是同一原件。
