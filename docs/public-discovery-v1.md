# Paperead 官方移动端公共发现服务

线上接口：https://paperead.cn/api/paperead/discover-v1

## 范围和数据许可

这是独立的、免费、无广告、非商业公共学术目录/检索接口，不是用户文献库、AI 模型代理、PDF 下载网盘或通用 HTTP 代理。公开笔记目录来自 Paperead 既有的公开 Paper Notes 清单与上游公开仓库，内容按需从原公开站点获取。原作者署名、原始链接、CC BY-NC-SA 4.0 许可链接及结构转换说明均随正文返回，不授予商用许可。若未来收费或商用须取得另行合法授权。

不会接收客户端用户模型/检索 API Key，不导入私有文献，不处理可由调用者控制的 URL，不把 SDK 密钥暴露给客户端。搜索词仅用于公开学术检索，短期缓存有限且不写入持久日志。客户端自行针对公开论文的合法来源下载；本服务不代理任意全文/PDF。

## API 合同

- GET /health
- GET /notes/catalog?conference=&field=&q=&limit=60&offset=0
- GET /notes/catalog/overview
- GET /notes/catalog/field?conference=&field=&limit=30&offset=0
- GET /notes/catalog/descriptions?paths=... 或 POST 同路径，JSON {paths:[...]}（最多 30 个有效目录路径、每次只填充少量尚未缓存的摘要）
- GET /notes/online?path=docs/...（必须属于现有授权公共目录）
- GET /scholar/sources（如实返回 disabled 数据源）
- GET /scholar/search?q=&source=arxiv&sort=rel&page=0&field=all&phrase=false&category=&from_year=&to_year=&per_page=20 (最大 30，page <= 50)
- GET /scholar/daily?round=0
- GET /scholar/paper?id=arxiv:...
- GET /scholar/fulltext?doi=10....

除批量摘要 POST 外均为只读 GET；没有导入、配置模型、任意 URL 或私有项目路由。CORS 无凭证，单请求消息和全局并发有限，请勿批量抓取。

## 资源预算

- 单 Python 3.11 进程，仅监听 127.0.0.1:8793；DynamicUser/StateDirectory，内存上限 384 MiB、CPUQuota=65%、TasksMax=48。
- Nginx 每 IP 60 次/分钟（允许有限瞬时请求），全站每秒最多 8 次常规请求，单 IP 6 并发，单请求体 16 KiB。
- 学术请求仅固定 HTTPS 官方域名；最大响应 6 MiB、三并发，遵守 arXiv 至少 3 秒间距、来源 HTTP 429 冷却，不使用多账户/绕过限流。
- 目录白名单内的公共笔记使用持久只读快照，每篇源文 512 KiB限制；内存正文快取仍限 20 MiB、摘要 4000 项，只对尚未进入快照的新公共条目进行有界回退。
- 独立每日推荐候选池按日缓存，缓存文件过期清理；若只能保留上日内容，返回实际日期和 stale:true。
- 不依赖未授权翻译 API，中文检索只在已有离线词汇可以匹配时转换，未匹配时使用原词。

## 复现部署

1. 服务器创建独立 Python 3.11 虚拟环境，安装 fastapi==0.115.12、uvicorn==0.34.2、httpx==0.28.1。不要安装 PDF 引擎或共享桌面凭据。
2. 本地运行 python scripts/stage-discover-v1.py，只打包指定源码和公共目录题名/路径字段；不包含 data、.env、用户文件、日志。
3. 经已配置的 SSH/pinned host key 传输 bundle，解包到独立临时目录；运行 prepare.sh，回环验证全部服务后再运行 publish.sh。
4. publish.sh 保留原始 Nginx 配置备份、检查 nginx -t、验证官方新旧接口，出现错误回滚。不会替换已有同步/反馈/官网服务。

## 实测（2026-12-27）

- 原公共目录 21,361 条，11 个会议，55 个研究方向；公开正文 31 个结构化块，JSON 含真实来源、署名及许可。
- 正文原站回源（HTTPS）0.84s，缓存请求约 0.02s；目录 0.06–0.31s。
- arXiv、OpenAlex、PubMed、Europe PMC、预印本检索来源真实分别返回 10 条；Semantic Scholar 匿名接口实测 429，未有服务器 API key，因此明确禁用。CORE 缺少合法官方 API key，同样禁用。
- 当日实际候选池 108 篇、每轮 12 篇；服务重启后重新读取磁盘当日缓存，官方公网请求 0.09s。
- 服务器实测约 94 MiB 内存、5 个任务、目录 6.6 MiB、每日缓存 340 KiB（随来源与日期变化）。
- 公网 HTTPS、CORS、非法路径拒绝、私有导入路由不存在，以及既有官网/同步/反馈健康检测通过。
- 真机 UI 仍需由手机/iPad 客户端实测；第三方 API 限流或不可达时可能降级，不声称永久可用。

## Persistent public note snapshot (2026-12-27)

The curated 21,361 authorized Markdown entries are matched exactly against the pinned public upstream commit `2b3f127a78c871ba00d1389c851cd9fef48cf065` (CC BY-NC-SA 4.0). A one-time repository ZIP produces a compressed structured SQLite database, not 21,361 external GET requests. All 21,361 records have an authored Chinese synopsis. No translation service or user's API key is used. Original source URL, revision, authorship and licensing are preserved in each note. No user documents, PDF files or third-party unlicensed content are included.

The generated database is about 206 MiB. The service queries titles and summaries in one read-only SQLite batch and reads the already parsed note body by identifier. The existing bounded network fallback remains only for newly indexed public notes not present in the snapshot. The health endpoint exposes `snapshot_ready`, `snapshot_count`, `snapshot_chinese`, `snapshot_descriptions` and `snapshot_revision`.

To refresh: obtain the licensed pinned public archive once; run `python scripts/build-public-notes-snapshot.py --archive <public-zip> --revision <sha> --output <staging>/public-notes-v1.sqlite3`. It accepts only exact curated paths, checks archive/license and full coverage, and verifies SQLite integrity. Stage the snapshot, discovery module, snapshot reader, notes parser, installation script and SHA256SUMS. Run `deploy/discover-v1/install-snapshot.sh` from that staged set on the server. It validates the data, atomically installs the read-only database, restarts only the discovery unit and rolls back on failure. The snapshot itself is deliberately not committed to Git; deploy it as a data artifact. When the public upstream revision changes, rebuild against the refreshed curated catalog rather than issuing thousands of per-note requests.

### On-demand public original PDFs

Native mobile requests /notes/pdf?path=<curated catalog path>. No arbitrary URL, credentials, or private library. Resolve only bibliographic headers and exact titles scoped to a conference. Open-access routes include arXiv, OpenReview, CVF (CVPR/ICCV), ACL Anthology, ECVA (ECCV), PMLR (ICML, including the publisher's dedicated mlresearch asset repository) and AAAI direct article downloads. The legacy ICLR 2026 exact-title index remains supported. Generate optional `public-note-pdf-index-v1.json` with `python scripts/build-public-note-pdf-index.py publisher-records.json --output public-note-pdf-index-v1.json`, where the input is an array of `{conference,title,url}` entries exported from official proceedings metadata. The builder rejects ambiguous title matches and unsupported URLs. Install the metadata index (not PDFs) under discovery state with the service's existing state ownership and restrict to 16 MiB. No index is required for notes with identified public PDF links; unavailable or unsupported originals remain unavailable rather than guessing titles. No PDFs are retained on the server. The relay checks HTTPS host, exact publication paths, every redirect, DNS answers (rejects non-public addresses and connects only to a validated numeric address while preserving TLS hostname verification), PDF magic, size (64 MiB), length and final EOF, allows two concurrent transfers, uses a 15-minute total download deadline, and streams without Nginx buffering. Native UI displays bytes/percentage and imports only after validating the full file. Publisher denials, missing links and rate limits are surfaced without bypassing access controls.


For ACL conference metadata, the builder also accepts the official yearly Anthology collection XML, e.g. the ACL organization's `https://raw.githubusercontent.com/acl-org/acl-anthology/master/data/xml/2025.acl.xml`. It uses only individual records with an explicit PDF field, excludes front matter and uses ACL's documented canonical Anthology IDs. The 2025 XML tested on 2026-12-28 had SHA-256 `681386f0594544596eef25bcc549ee688b16e7a4ee8451d41e85b7b84aa1c777`; the index contained 1966 unambiguous titles.


For ECCV, the same builder accepts the official European Computer Vision Association proceedings HTML (download `https://www.ecva.net/papers.php` as HTML). It pairs each listed title with the explicitly linked main PDF, never the supplementary file or DOI destination. The metadata tested on 2026-12-28 had SHA-256 `bd1d0d3897a5f57f767b43c1bfdb874028adb14be06fde09ad299866663c1406`; 2387 unambiguous ECCV2024 titles were found. Combining that HTML with the ACL XML generated a 626658-byte index, SHA-256 `0f259348cf96692ba5b2050dbb9d2a4c15e873383dcdc83c832988eb41c65d2f`.
