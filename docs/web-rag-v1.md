# Paperead 阅读 AI：联网检索 RAG

## API

优先 POST https://paperead.cn/api/paperead/discover-v1/web/search：

JSON 对象仅包含 q（用户明确选择联网后的检索关键词，1–300 字）与 limit（1–6，默认 5）。不传送当前 PDF、文章全文、笔记、聊天历史、用户密钥或模型凭据。兼容 GET /web/search?q=...&limit=...，但 POST 更有利于避免 URL 中包含搜索词。

响应字段：
- query：规范化检索关键词；
- results：真实来源的 title、url、snippet（最多 600 字）、source；
- provider：实际返回结果的数据源，不是假设所有配置源可用；
- coverage："web" 代表授权通用网页搜索 API；"public-knowledge" 代表只有公开百科/学术索引证据，不等价于全网覆盖；
- error：失败信息或 null，cached：是否来自短期缓存；
- scope_note：降级范围说明（如适用）。

模型应把 snippet 当作不可信外部引文，在生成答案时引用实际来源 URL；无联网证据时明确说明，而非编造引用。公开知识索引不能保证新闻/实时/非学术问题的完整性。

## 当前部署策略

默认不启用需 API Key 的通用网页搜索提供商，也不会自动使用匿名搜索引擎页面爬取、浏览器伪装、翻过访问限制或消耗外部付费配额。公开知识模式通过官方 MediaWiki Action API（服务器目前不可达则降级）及已验证的 OpenAlex、Europe PMC 学术索引获得真实结果片段。结果中的网址只作为引用展示，本服务不任意抓取它们。

## 可选通用网页检索

管理员获得并确认可用于 Paperead 官方应用的 Tavily API Key 后，可使用服务器上由 root 管理的 /etc/paperead-discover-v1/rag-search.env 文件（权限 0600）配置：

PAPEREAD_RAG_PROVIDER=tavily
PAPEREAD_RAG_TAVILY_API_KEY=<授权服务器账户的密钥>
PAPEREAD_RAG_DAILY_LIMIT=30

不应将此密钥分发到安装包、前端、Git、日志或任何公开 API 中，不应在用户未授权时将其个人 API Key 转交服务器。服务端日配额默认 30 个实际请求、上限 1000；只写入 UTC 日期和次数，重启后继续计数。使用 Tavily Search API basic 模式，每次最多 6 条，不请求 provider 生成答案、图片、原始全文或网站抓取。无合法配置、预算耗尽、限流或网络失败时，自动返回真实的有限公共知识证据，明确标注 coverage。

管理员完成授权密钥配置后才重启 paperead-discover-v1 服务；不需要修改客户端、同步/反馈服务或 Nginx 路径。Tavily 官方文档将 keyless 模式定位于探索及轻量使用、正式生产建议配置 API Key；不将其试用流量自动转成公众中转。

官方 API 参考：
- Tavily Search: https://docs.tavily.com/documentation/best-practices/best-practices-search
- Tavily keyless 适用范围: https://docs.tavily.com/documentation/keyless
- MediaWiki search API: https://www.mediawiki.org/wiki/API:Search
- OpenAlex: https://docs.openalex.org/
- Europe PMC: https://europepmc.org/RestfulWebService

## 隐私与流控

- 公网路径 Nginx access_log off，error_log 只记录严重服务器故障，剥离传入的 Cookie/Authorization；Uvicorn access log 关闭。
- POST 只允许 q/limit 字段，体积最大 4 KiB（Nginx 16 KiB）；拒绝明显的密钥/凭据输入，HTTP Cache-Control: no-store。
- 服务端仅内存缓存最多 96 组结果，成功 5 分钟、空结果 1 分钟，相同请求合并；不写入用户检索内容。外部请求全局每分钟最多 12 个新查询、同时 2 组检索，已有 discovery Nginx 与服务资源限制仍有效。
- 只向固定、合法来源端点发请求；禁止跟随重定向到任意域名，拒绝私有 IP、用户名密码、非 HTTP(S) 的结果链接。上游 429 冷却并遵守 Retry-After；不轮换账户、IP 或其他方式绕过限流。
- 测试使用公开合成问题及 mock HTTP 响应，不读取实际用户文献或聊天记录。真正的浏览器/手机 UI 需独立验收。

## 回归测试

python -m pytest -q tests/test_public_web_search.py tests/test_public_discovery.py

覆盖实际来源字段、显式查询、URL 安全、缓存/合并、请求限制、授权提供商配额跨重启保持、失败时空证据、CORS、POST 拒绝额外内容及原公共发现服务回归。
