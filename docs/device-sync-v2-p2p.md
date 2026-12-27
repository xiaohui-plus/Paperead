# Paperead 同步 V2：异网直连

## 自动选路

- 同一网络优先使用既有 LAN 传输，文件不经过公网。
- 不在同一网络时，通过原有 HTTPS 同步服务交换加密文献目录、传输请求与 WebRTC SDP；接收方按传输 ID 发起独立有序 DataChannel，避免双端同时发 Offer 的冲突。
- 首选 ICE 直连。客户端仅向已配对、签名认证的 /ice 获取临时 ICE 配置；无配置时尝试第一方 STUN。若服务器提供 TURN，则应只返回短时凭据，且无需把 TURN 长期密钥置入安装包。
- ICE 无法建立、连接中断、发送缓冲堆积超时、密文无法验证时，自动使用原有 AES-GCM HTTPS 分块中转；正常情况下不经过文件云盘。已写入 IndexedDB 的分块可用于续传。
- 已建立的 WebRTC 通道在短暂中转信令故障期间仍可传送文献；重新连网后恢复目录、标注同步。

## 数据安全与流控

- 传输请求、SDP 和 ICE 候选作为现有 AES-GCM 加密事件；SDP 回应只接受与当前设备、来源设备、传输 ID 及短期有效期一致的回应。
- DataChannel 只承载现有 AES-GCM 密文分块，AAD 绑定同步组、文献 ID、原件哈希与分块序号；DTLS 之上仍复用应用层加密。正式写入文献库前核对完整文献哈希。
- 分块上限 4 MiB（外加 28 字节加密开销），每个 WebRTC 消息不超过 16 KiB，约 0.5 MiB 发送缓冲软上限；每条传输连接同时只保留一个待确认的分块。
- 接收方完成 AES 解密、校验长度及 IndexedDB 持久化后才确认。ACK 丢失允许重复传输同一个分块，但不影响最终内容。失败的通道不被当作成功，HTTPS 按缺失分块续传。
- 网络配对服务仅存储加密信封、短期中转密文和必要认证元数据；直接传输正文不写入中转存储。STUN/TURN 运维侧仍会看到建立连接所需的 IP/端口等网络元数据。

## 验证

- node --test tests/sync_v2_p2p.test.cjs tests/sync_v2_protocol.test.cjs：加密、限定帧、背压、持久化确认、传输中断续传、非法帧拒绝、独立并发传输、ICE 配置有效期。
- python scripts/test-sync-v2-p2p-edge.py：同一电脑上两套隔离 Edge 进程，真实 WebRTC 主机候选直连，传送合成 4 MiB AES-GCM 内容，验证 IndexedDB 重新读取哈希一致；断开后明确拒绝后续分块。
- 在生产构建完成后：
  - python scripts/test-device-sync-v2.py 默认测试 LAN。
  - python scripts/test-device-sync-v2.py --p2p 使用真实同步应用与 HTTPS 信令，但文件要走真实 WebRTC（通过实际 DataChannel 帧、ACK 和中转 HTTP 文件请求计数验证）。
  - python scripts/test-device-sync-v2.py --relay-fallback 在隔离测试浏览器中禁止 ICE 连接，要求实际 HTTPS 分块上传/下载并完成文件导入；测试合成组结束后清理。
- 同一电脑的隔离浏览器测试不代表真实异网 NAT、Android/iOS 真机热点、系统休眠后台及长期网络切换已通过。最终发布前应使用两个独立网络及 Android/iOS 真机验证；系统或运营商封锁 UDP、对称 NAT、CGNAT、设备休眠均可能促使自动回退。
