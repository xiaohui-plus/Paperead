# Android 系统分享 PDF

Android 手机和平板支持来自微信、QQ、文件管理器等应用的系统「分享 / 用其他应用打开」，前提是发送方提供系统授予临时只读权限的 PDF content URI。系统菜单选 Paperead，确认后放入本机文献库。未确认、损坏或需要密码的文件不建立文献记录。不会扫描第三方应用的私有目录，也不会因为这个动作发送内容给 Paperead 服务器。

- 入口：Android ACTION_SEND、ACTION_SEND_MULTIPLE、ACTION_VIEW，PDF / octet-stream MIME；实际读取时再次验证 PDF 文件头，再由 PDF.js 检查文档结构。每个文件不超过 200 MiB，等待队列最多 8 个 / 256 MiB。无授权、外部文件路径、URL、应用自有 provider 均拒绝。
- 冷启和热启均可接收：暂存至应用私有 cache，持有的只是本次系统临时授权；不请求存储权限，不保存原 content URI，不申请持久权限。缓存 24 小时或取消、成功导入后清理。
- Native ID 是实际内容 SHA-256，同一文件通过分享重复导入不会创建副本。失败时暂存保持可重试；成功提交 IndexedDB 后才清理暂存，因此崩溃或清理失败后重复确认也不会重复写入。旧版本通过文件选择器手动导入的随机 ID 不进行全库内容扫描去重。
- WebView bridge 仅允许 list/read/discard/clearErrors；read 只接受确定的 SHA-256 标识、偏移和 <=256 KiB 分块，不接受任意路径或 URI。
- 官方参考：[Android Intent API](https://developer.android.com/reference/android/content/Intent)、[Sharing a file securely](https://developer.android.com/training/secure-file-sharing/share-file).

## 测试

- `node --test tests/android_share.test.cjs`：桥接入参、正确分块、重复、失败持久化边界。
- `tests/android_shared_pdf_policy_test.kt`：JVM 上的名字清洗与 PDF magic 校验。
- 构建前端后，`python scripts/test-android-share-edge.py`：独立 Edge 手机/平板、模拟 native inbox 但实际 PDF.js 解析、IndexedDB 入库，不接触真实账户。可用 PAPEREAD_TEST_WEB_DIST 指向构建目录。
- 真机：用文件管理器选择合成 PDF，分享 / 打开方式 → Paperead；验证确认、文件入库、重复同文件、应用运行时再次分享、多选与取消。微信/QQ 需要实际安装和发送方支持系统分享，不能假定所有版本提供该功能。未授权 URI 不允许导入。
