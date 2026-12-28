# 云账户连接：手机、平板、电脑

## 实际可用的官方授权方式

- [Zotero OAuth 1.0a 文档](https://www.zotero.org/support/dev/web_api/v3/oauth) 和 [Web API v3](https://www.zotero.org/support/dev/web_api/v3/basics)：OAuth 必须先注册应用并配置 Client Key / Secret 与回调。现有桌面 sidecar 保留其既有浏览器授权；移动端没有独立登记的回调与 OAuth 客户端，不将桌面 secret 打包进 APK，也不假冒 OAuth。移动端通过 [官方专用 API Key 页面](https://www.zotero.org/settings/keys/new) 创建授权，用户在系统浏览器登录并复制 Key。个人库只读权限可浏览选择下载，写权限才能选择上传。仅 Zotero 自身文件存储的 PDF 可直接下载；不承诺 WebDAV-only 或链接文件。
- [坚果云 WebDAV 第三方应用授权](https://help.jianguoyun.com/?p=2064)：使用注册邮箱和第三方应用密码；Android 坚果云 App 的设置 → 第三方应用管理也可创建。 [官方登录](https://www.jianguoyun.com/d/login) 与 [官方手机身份验证说明](https://help.jianguoyun.com/?p=1251) 属于官网登录/验证流程，不等于第三方 SMS/OAuth API。未找到面向本应用的公开手机号/验证码授权接口，不收集官网登录密码或验证码，不调用非公开接口。原件使用官方 WebDAV HTTPS 直连。
- Android/iOS 由已有 native Tauri 桥向 provider 发请求，授权信息设备本地加密保存；不经过 Paperead 公网 relay 或另一台电脑。同账号两端分别连接即可选择浏览、下载、上传原件，不要求扫码配对。文献批注、目录和进度是另一个独立的可选设备同步，不承诺与任意第三方云库自动双向同步。
- 靠岸学术现有集成读取本机桌面程序数据库；Android/iOS 云同步设置不显示这项，不尝试读取其他 App 沙盒。桌面功能保留；移动端可使用 PDF 文件导入。

## 界面

统一内容尺寸授权卡片、真实服务品牌图标、浏览器入口与专用凭证表单；连接验证成功后进入对应云文献库。云文献页的设置直接进入文件连接而非手机服务器地址。账号管理保留断开/验证；断开不会删除本机或云端文件。

Android/iOS 使用同一锁定的官方 Tauri opener 插件，其 mobile capability 只允许明确的 Zotero Key 管理/创建页、坚果云官网登录/帮助页，且不接管其他网页链接。用户在系统默认浏览器完成官网登录、验证码及授权，Paperead 调用不包含密码或验证码。真实 OAuth/验证码授权取决于 provider 官方支持，未创建任何外部 app 注册或变更生产服务。

回归：`scripts/test-cloud-account-edge.py` 使用隔离 Edge 和模拟 native 调用；禁止全部 HTTPS 外网访问。覆盖手机、横向平板及桌面真实设置入口、紧凑尺寸、官方跳转 URL、凭证失败和成功、移动侧无靠岸学术数据库探测。旧云文献选择上传/下载用 `test-zotero-cloud-edge.py` 和 `test-nutstore-account.py`。模拟凭证不代表真实账号授权已测试，原生构建/设备系统浏览器仍须通过正式验证。
