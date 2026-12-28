# 官网稳定分发与独立测试渠道

此变动只接入正式客户端下载来源，不发布、不部署任何候选 APK/EXE，也不改变旧客户端固定 Gitee 清单。官网生产端应提供以下固定 HTTPS 路径：

| 内容 | 公开路径 |
| --- | --- |
| Windows Tauri 清单 | https://paperead.cn/updates/stable/latest.json |
| Android 清单 | https://paperead.cn/updates/stable/android.json |
| 不可变版本物料 | https://paperead.cn/updates/stable/artifacts/vX.Y.Z/Paperead_X.Y.Z_x64-setup.exe 及相应 .sig、APK、校验值 |
| 网站下载入口 | 现有 /download/windows 和 /download/android；仅在已验收的正式物料就绪后指向稳定版本 |

## 发布与回退规则

1. 候选安装包保留在独立测试渠道，使用单独路径、访问限制及人工验收。稳定客户端从不发现候选路径；测试目录不得被自动同步到 stable。
2. 正式 Windows 安装包必须由既有 Tauri 私钥签名，**签名可信注释须包含版本号**（新 CLI 的 app-version 签名支持）。官网 Windows 清单保留原 Tauri JSON 结构及签名值，只把 URL 指向同一已签名二进制的版本化官网路径。私钥不得上传服务器，更不能嵌入客户端。
3. Android 正式包必须使用现有正式证书签名、正确包名与递增 versionCode。manifest 继续使用 version、url、sha256、size、fallback_urls 等字段。官网稳定 APK 与其他可信镜像必须逐字节一致、SHA256 相同。
4. 分发方先上传版本化物料，在发布机核对 SHA256、签名、版本、安装/升级测试和访问状态；最后原子替换两个稳定清单。旧物料继续可供老客户端读取。正式文件不可覆盖；如撤回，用明确 HTTP 503 安全闸并停止指向该版本，不能把测试文件当补位。
5. 官网清单 404 或网络不可达才允许 Gitee 既有可信备用清单；空/错误 JSON、403/503 或不可信 URL 直接失败，不以其他镜像绕过安全闸。Android 已知不安全的 0.2.50 禁止分发，最低安全版本 0.2.51。
6. 安装仍由用户显式触发/确认。Windows 下载与缓存启动前均使用 Tauri updater 原签名验证；冷盘缓存只有从当前可信清单重新获得的版本和验签都通过才能复用。Android 安装时重新查询稳定清单，下载必须严格匹配 SHA256、字节数、APK 包名、签名证书、版本名及递增 versionCode，然后才调起系统安装器。
7. 旧 Gitee 客户端原清单继续保持，逐步迁移官网优先的新版本。不向已安装旧程序强行注入新端点，也不因为官网有门禁而下发旧 .50。

本次只在独立代码分支和合成数据验证；正式清单和安装包仍必须经过真实升级验收后才允许公开。

兼容说明：现网 Gitee Windows latest.json 曾将签名安装包指向同一项目的 GitHub Releases，因此备用清单允许固定项目的 GitHub 或 Gitee 版本化直链（Gitee 历史 latest 文件名也必须和公告版本相同），而非任意仓库或任意 URL。无论来源，仍使用原 Tauri 验签，官网稳定源不允许转为测试或其他仓库。
