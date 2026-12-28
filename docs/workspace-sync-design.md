# Paperead 工作目录与跨设备同步设计（下一阶段）

## 当前开销与本次修复

2026-12-26，Windows 上使用独立合成项目（1500 个 Markdown 文件、20 个子目录、800 条项目资料记录），只测本机 API，不访问私人文献：

| 操作 | 优化前 | 优化后 |
|---|---:|---:|
| 绑定目录 PATCH | 约 11–15 ms | 约 10–19 ms |
| 目录列表（1520 条） | 997 ms / 352 KB | 全量兼容接口 175 ms / 352 KB |
| 文件树首屏（160 条） | 997 ms / 352 KB | 20 ms / 37 KB |
| 800 条项目资料元数据 | 1899 ms | 36 ms |

实际时间受磁盘、缓存与文件数量影响。这不是公网传输测速。当前绑定目录本身只是写入一个本地路径，不复制文件。本次减少普通文件逐项 resolve、重复 SQLite 连接及工作目录切换后的冗余列表刷新；默认先拉 160 条元数据，展开子目录、继续分页或筛选才读取对应目录元数据；取消过期请求，目录变化时不继续使用旧分页游标。读取原文件仍经原有路径校验。

## 同步与打开目录必须解耦

- **项目 ID**：全局稳定，不随设备文件夹改变。
- **工作区 ID**：全局稳定 UUID，用来绑定一组文件/目录；本地绝对路径仅属于设备（Windows D: 与手机容器不同），不作为同步 ID，也不上传。
- **设备绑定**：deviceId + workspaceId -> localRoot。重新选择工作目录只更新设备绑定；绝不隐式上传全部目录、搬走旧文件或删除旧文件。需要把另一文件夹关联到已有云端工作区时明确展示差异，用户确认后同步。
- **文件记录**：fileId、workspaceId、规范化相对路径、类型、大小、修改时间提示、内容 SHA-256、服务器 revision、删除 tombstone。项目历史、阅读进度、批注等用稳定 ID 及独立元数据记录；不把工作区绝对路径写进云端模型。
- **会话工作目录**：DSH 会话当前会以 cwd 保存历史；下一阶段需为每个会话保留明确 workspaceId，并在用户切换目录时安全处理旧会话或开启新会话。不可直接改动已有 DSH 持久化日志的 cwd，也不可让仍在运行的 Agent 切换到别的根目录。

## 联网同步建议：元数据优先 + 内容寻址

1. 登录后由用户明确开启某个工作区的云同步；先展示预计文件数、总大小和排除规则。默认忽略 .git、node_modules、缓存、临时编译产物、密钥与 .env 等敏感配置；不要默认同步整个磁盘。
2. 客户端文件变更监听形成小队列，定时低频扫描做遗漏补偿。仅对新增/修改的文件流式算 SHA-256；大小和 mtime 仅用于快速判断是否需要重新哈希，不是跨设备唯一标识。合并连续事件，后台限速。
3. 服务端保留项目/工作区/文件的版本表和每次变化序号，按 cursor 返回增量变更；不反复返回全量列表。文件内容存私有对象存储，按用户权限校验已授权的内容哈希，复用同内容对象；大文件分块、断点续传、校验后原子提交。
4. 先同步目录树和预览所需小元数据。移动端只在用户打开文件时下载，支持离线缓存和 Wi-Fi 下手动下载整个项目。PDF 原文件、文本块、批注和翻译结果分开保存，已有页面 PNG 等派生缓存按需要重建，不必像当前离线包那样预生成并传输每页图像。
5. 双端修改同一文件时用 baseRevision 比较，不覆盖对方版本；保留冲突副本并让用户选择。删除先同步 tombstone，保留回收期；大规模删除或根目录变化不能被解释成自动清理云端文件。
6. 服务端可使用现有 paperead.cn 基础设施，账户鉴权、HTTPS、独立私有工作区和短期授权的对象传输地址。云端不存桌面 API 密钥或私钥，不允许手机直接设置服务器机器的绝对目录。不要直接暴露 8010 或任意路径读写接口到公网。

### 建议实施顺序

A. 本次：目录指针与文件列表的性能优化。
B. 数据模型：稳定工作区/文件 ID、按设备绑定，完善当前相对路径产物/项目资料的根目录定位兼容，防止同名文件误关联；引入本地变更日志和同步状态 UI。
C. 账户及私有同步 API：清单版本、按需上传下载、断点续传、冲突和删除处理。
D. 移动端：只同步结构/摘要，点击下载文件，离线修改/批注队列、断网续传。

本次未创建联网账户、未在服务器部署同步服务，也未上传或移动用户的项目文件。

## Local manifest foundation v1 (2026-12-28)

Implemented an opt-in **local-only** metadata layer in `server/research/workspace_manifest.py` and `workspace_manifest_api.py`. Existing project file operations and all DS Harness conversation logs remain unchanged. No existing project is scanned or registered on startup; the separate `workspace-manifests.db` is created only on a confirmed bind.

- Local project ID is associated with its own random workspace ID, a persistent local device ID and a device-only absolute root. A deliberate rebind after moving the folder retires the old manifest rather than interpreting all missing files as deletions; the new workspace has its own ID/cursor. No files are copied or moved.
- An explicit selection of 1–100 relative file paths is hashed in bounded chunks (200 MiB/file, 500 MiB/batch). No recursive scan, network upload or automatic sync starts. Hidden, credential, cache, build and dependency paths, symlinks and Windows reparse points are rejected. Path case/Unicode collisions are rejected so cross-platform exchange cannot silently alias two files.
- A versioned local delta log contains file IDs, relative paths, SHA-256, size, per-file revision, tombstone and monotonically increasing workspace cursor. Unchanged content is not emitted. A new scan or explicit metadata rename/tombstone requires the current cursor, and rename/tombstone require the exact file revision. Rebinding or a missing file never creates an implicit tombstone. Rename validates the selected target hash and preserves the file ID. Tombstones change metadata only and never remove the source file.
- Local read-only conflict preflight checks a base revision against current metadata; a stale base is a conflict, not an overwrite. Nothing applies foreign content to disk.

Local developer API prefix: `/api/research/projects/{project_id}/workspace-manifest`, loopback + explicit `X-Paperead-Local-Action: workspace-manifest` required, cross-origin requests rejected. GET status is harmless before binding. POST `/bind` requires `confirmed:true` (optional `replace:<old workspace id>` for changed roots); POST `/scan` requires workspace_id/cursor/paths; POST `/rename` and `/tombstone` require workspace_id/cursor/file_id/revision/confirmed (rename also requires target). GET `/changes?workspace_id=...&after=...&limit=...` pages at a snapshot cursor. No absolute root is returned in change records. This API is a foundation for a later user-facing project sync UI, not a mobile or cloud sync endpoint.

Verify with `python -m pytest tests/test_workspace_manifest.py tests/test_workspace_pagination.py` (synthetic temporary files only). Cross-device encrypted transport, shared workspace-ID adoption, content exchange, user-facing workspace sync controls, mobile offline queue, remote conflict resolution and DSH session-workspace association remain unimplemented. No user files, model keys, or production server were accessed.

### Explicit paired-device portable transfer v1

The work-directory tree now offers a compact **加密传输** dialog (directory actions or file context menu). Select files to export, or choose a received `.paperead-workspace` package, preview the planned additions/conflict copies, and separately confirm import into the currently bound project. It never initiates background sync or server upload.

The local export adapter reads only explicitly requested, allowlisted common document/code/image types (12 MiB total, up to 100 items), checks original byte SHA-256 and rechecks the file after reading. The browser wraps the JSON payload in AES-GCM using the existing paired-device group encryption key and separate authenticated-data domain `workspace-transfer-v1:<group>:<random-id>`. Only encrypted bytes are downloaded, not the JSON, model keys, absolute paths, or secret. All devices sharing the group key can decrypt the manually shared package; it is not recipient-specific and does not retroactively revoke already shared group keys. Never select a file containing credentials even if its extension is allowlisted.

The receiving adapter validates bounded request sizes, schema, relative paths, file type and complete byte hashes, previews without creating files, then imports upon explicit confirmation. Files are staged privately in the chosen local destination directory and atomically exposed using a no-overwrite hard link. If the filesystem cannot provide this no-clobber operation, it fails rather than overwriting. A differing local file is retained, with received content saved as a separately named revision/conflict copy. No physical file is overwritten or deleted. Local manifest and upstream per-file revision records suppress duplicate/older replay; a same revision with different metadata is rejected. Explicit imported tombstones only advance metadata and keep the recipient file (and changed local metadata). A filesystem/DB failure midway through a batch may leave successfully created copies; no rollback removes those files, and retry checks their exact hashes before reusing them.

`/transfer/export`, `/transfer/preview`, and `/transfer/import` are local-only manifest API actions; the portable file is transferred manually outside the app, e.g. USB or a user-selected file sharing method. No production relay changes, automatic cross-device workspace discovery, remote notification, mobile project editor, or background project-file synchronization are claimed. Tombstone export is available in the local adapter; the current visual sender supports ordinary selected files only.

Tests: `tests/test_workspace_transfer.py` exercises synthetic independent device manifests and real local REST; `tests/workspace_transfer_crypto.test.cjs` exercises paired AES-GCM interoperability, distinct nonces, encrypted filenames/text, wrong keys/groups, tampered headers/data and size checks.

Browser validation: `python scripts/test-workspace-transfer-edge.py` passed two isolated real Edge profiles with a synthetic pairing key and loopback fixture API. The sender generated encrypted bytes; the receiver preview created nothing, then explicit confirmation produced an exact conflict copy while keeping the original and excluding unselected files. The Vite reverse proxy preserves browser Host so the strict same-origin API guard remains active. No real pairing or server data used.

### Targeted paired relay and opt-in selected-file updates

The workspace transfer dialog also supports direct delivery to a previously paired compatible desktop. A desktop advertises `workspaceTransfer:1` in its existing encrypted heartbeat. Legacy clients and mobile clients do not advertise support or receive project data. The sender selects a specific device and exact files; the recipient sees an encrypted offer automatically through the existing v2 event stream, chooses the destination project, previews the planned files, then confirms. There is no automatic overwrite or import.

- No production relay protocol, endpoint, or deployment change is needed. The same fixed HTTPS Paperead relay accepts recipient-specific `/chunks/<target>/<transfer>/<part>` and opaque encrypted events. The package is encrypted before upload; every <=4 MiB chunk is additionally authenticated using purpose-separated AES-GCM AAD binding group, source, target, transfer, hash and index. The short-lived offer carries encrypted size/hash/target/source/expiry only, and expires after 23 hours. Server existing 24-hour ciphertext TTL, 200 MiB group cap/2 GiB global cap and authenticated target-only reads still apply.
- A recipient verifies each chunk, full package SHA-256 and inner package authentication, writes the **encrypted** package to durable local IndexedDB, then acknowledges/removes relay chunks. A failed ACK leaves ciphertext subject to server expiry. Packages remain locally available for preview/import until accepted or offer expiry. No private file content is stored unencrypted on the relay. The recipient never applies files from an incoming event without choosing a bound project and confirming.
- The optional “自动发送所选文件的更新” checkbox grants a particular local project/workspace, one chosen peer and an exact list of relative files only. There is one explicitly configured watch per paired device/group; it can be stopped in the dialog. After the first deliberate send, the foreground desktop sync worker checks at most every two minutes; a five-minute minimum send interval suppresses rehashing during cooldown, and unchanged package hashes are not uploaded. A changed workspace binding, revoked/unsupported peer, missing or rejected file pauses the watch without scanning other paths or interpreting absent files as deletions. Stopping, pausing or changing pairings prevents new chunks/announcements after the in-flight operation boundary. No default watch or whole-directory scan exists.
- Delivery requires an existing reachable cloud pairing; LAN-only manual transfer still works through the encrypted file package. The metadata inbox holds at most 32 active offers; receipt is explicit. An offline target can receive a pending offer within its TTL when it has previously advertised compatible support. This is bounded selected-file update delivery, not unrestricted automatic directory mirroring, roaming workspace-ID adoption or mobile project editor/background-original sync.

Validation: `tests/workspace_transfer_relay.test.cjs` starts a real isolated loopback v2 Relay, creates synthetic paired devices, exports a package from the source manifest, transports authenticated encrypted multi-part bytes, denies a third paired device's chunk read, rejects tampering, verifies exact package and recipient conflict-copy hashes in a different local manifest, and verifies relay chunk ACK cleanup after durable storage. No official relay was contacted. `tests/workspace_auto_watch.test.cjs` verifies the unchanged/no-send path, exact original file set and peer, cooldown, binding change stops before reading anything, and cancellation prevents transmission.
