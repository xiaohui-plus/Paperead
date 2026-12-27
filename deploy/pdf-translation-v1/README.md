# 独立 BYOK PDF 翻译节点
独立计算节点使用 translate.paperead.cn；原 paperead.cn 协调服务不接收文档或模型密钥。
- Linux x86_64 / Python 3.11 运行独立虚拟环境，BabelDOC 0.7.1、FastAPI、Uvicorn、httpx。
- 用 BabelDOC 嵌入的 `generate_all_assets_file_list` 校验所有静态模型/字体/CMap/tiktoken 的 SHA3-256，4 个子目录放进 root-owned 只读 assets，成功后才创建 `.verified` 标记。禁止把翻译缓存数据库放进静态资产。
- 独立无登录权限用户 paperead-pdf，配置 `/etc/paperead-pdf-worker.env` 权限 0600，服务只监听 127.0.0.1:18761。使用提供的 unit 和 cgroup 脚本。若采用 cgroup v2，需改为对应 MemoryMax/MemorySwapMax，不能照搬 v1 脚本。
- 2GB 主机初始只允许单任务、20 页、15 MiB，900 MiB RAM + 900 MiB swap 上限，CPUQuota=80%，低 I/O 优先级。仅在所有者许可下添加交换文件；保持主机 vm.swappiness 不变。
- DNS A 指向计算节点，HTTP ACME challenge 验证后由现有 Certbot 签发证书；仅新增虚拟主机。Nginx 模板将内部 relay token 覆盖写入上游请求、禁用请求与响应磁盘缓冲、禁用访问日志、限制请求。Worker 对每个任务还验证独立随机 capability，限制每 IP/小时和全天计算量。
- 客户端只在用户点开始并明确看到同文档及其真实自身模型 key 将临时传到独立 HTTPS 域名后上传。状态轮询不传 key。密钥不写入磁盘或进程 OS argv；解析/模型输出临时目录在完成、取消和失败时删除，成品取回或 TTL 后清理。
- 先用无个人内容的合成 PDF + loopback mock API 验证真实输出和资源上限，生产路由在验收前必须 503；严禁为了测试使用真实用户 API Key 或文献。
