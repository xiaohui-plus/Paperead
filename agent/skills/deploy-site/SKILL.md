---
name: deploy-site
description: 把项目构建产物发布到远端 Linux 服务器：本地构建 → 打包 → 上传 → 备份 → 原子替换 → 重启服务 → HTTP 自检，失败自动回滚；也支持只替换线上单个静态资源（换一张图/一个 CSS）的秒级热更。用户说“部署 / 发布 / 上线 / 更新官网 / 把这张图换到服务器”时使用。
whenToUse: 已有本地站点或构建产物，需要更新到正在运行的远端站点；或只需替换线上单个静态资源时。
---

# 发布站点

目标：一次把「本地构建 → 远端替换 → 服务重启 → HTTP 自检」跑完，每一步都有可验证的输出；涉及生产写入先说明影响范围，任何一步失败都能回到上一版。

## 能力前提

- SSH 只支持密钥 / ssh-agent（BatchMode）。没有密钥就先请用户配置 `ssh-copy-id` 或 `~/.ssh/config` 别名，**不要索取密码**，也不要把密码写进命令、脚本或日志。
- 发布会写远端，属于写入操作：当前权限必须是「工作区写入」或「完全权限」，只读模式会被拒绝。
- 本地构建目录、以及 `ssh_transfer` 的本地路径，都必须落在当前会话工作区内。

## 先找部署描述，不要猜

按顺序找：项目根目录的 `deploy.site.json` → 用户本次消息里给的参数。两处都没有时，向用户确认四个值：主机（别名）、远端目录、systemd 服务名、健康检查 URL。确认后写入 `deploy.site.json`，下次直接复用：

```json
{
  "host": "site-prod",
  "remoteDir": "/opt/example-site",
  "service": "example-site",
  "build": "npm run build",
  "outputDir": ".output",
  "staticDir": "public",
  "healthUrl": "https://example.com/"
}
```

- `host` 用 `~/.ssh/config` 里的别名，不写 IP + 密码。
- `service` 只写本次需要重启的那一个 unit。
- `healthUrl` 必须是能反映真实页面状态的地址（首页或一个固定接口），不能是任意路径。

## 完整发布

### 1. 预检（只读，不需要用户确认）

用一条 `ssh_exec` 问清远端现状，任一不符合就停下来报告，不要“顺手创建”：

```bash
systemctl is-active <service>; systemctl show -p FragmentPath --value <service>; ls -ld <remoteDir>; df -h <remoteDir>
```

服务不存在、目录不存在、磁盘余量不足时，先说明情况让用户决定。如果目标不是 systemd（docker compose、pm2、supervisor 等），把后面的 `systemctl restart` 换成对应的一条重启命令，其余流程不变。

### 2. 本地构建

在工作区执行 `deploy.site.json` 里的 `build`。构建失败直接把真实报错贴出来，不继续后续步骤。构建通常需要在项目根目录跑，注意命令里带上的环境变量（如 `NITRO_PRESET=node-server`）要按项目自身配置来，不要自己改。

### 3. 打包

只打发布真正需要的产物，不要把整个仓库塞进去：

```bash
tar -czf release.tgz -C <outputDir> nitro.json public server
```

包落在工作区，文件名带时间戳，避免与上一次混淆。

### 4. 上传

用 `ssh_transfer`（upload）传到远端临时目录，例如 `/tmp/<name>-<时间戳>.tgz`。大包加 `background=true`，再用 `remote_transfers` 查结果；校验 `ok=false` 就停下查路径，不要带病继续。

### 5. 远端替换（备份 + 原子切换 + 失败回滚）

先在工作区写 `deploy/remote-deploy.sh`，再上传执行。脚本内容用下面这份，参数依次是：包路径、目标目录、服务名、健康检查 URL。

```bash
#!/usr/bin/env bash
set -euo pipefail
pkg=$1; dir=$2; svc=$3; url=$4
stamp=$(date +%Y%m%d%H%M%S)
tmp="${dir}.new-${stamp}"
bak="${dir}.bak-${stamp}"
sudo_cmd=""
if [ "$(id -u)" -ne 0 ]; then sudo_cmd="sudo -n"; fi

mkdir -p "$tmp"
tar -xzf "$pkg" -C "$tmp"
if [ -z "$(ls -A "$tmp")" ]; then echo "package empty"; exit 1; fi

if [ -d "$dir" ]; then
  mv "$dir" "$bak" || { echo "backup failed"; exit 1; }
fi
if ! mv "$tmp" "$dir"; then
  echo "swap failed"
  if [ -d "${bak:-/nonexistent}" ]; then mv "$bak" "$dir"; fi
  exit 1
fi

if ! $sudo_cmd systemctl restart "$svc"; then
  echo "restart failed"
  rm -rf "$dir"
  if [ -d "${bak:-/nonexistent}" ]; then mv "$bak" "$dir"; fi
  exit 1
fi

code=$(curl -fsSL -o /dev/null -w '%{http_code}' --max-time 20 "$url" || true)
if [ "$code" != "200" ]; then
  echo "health=$code, rolling back"
  rm -rf "$dir"
  if [ -d "${bak:-/nonexistent}" ]; then mv "$bak" "$dir"; fi
  $sudo_cmd systemctl restart "$svc" || true
  exit 2
fi

echo "deployed $stamp health=$code backup=${bak:-none}"
ls -dt "${dir}".bak-* 2>/dev/null | tail -n +4 | xargs -r rm -rf
```

执行（顺手清掉 Windows 写出的 CRLF）：

```bash
bash -c 'sed -i "s/\r$//" /tmp/remote-deploy.sh && bash /tmp/remote-deploy.sh /tmp/<包名>.tgz <remoteDir> <service> <healthUrl>'
```

脚本返回 0 才算替换成功；返回 1/2 时它已经自行回滚，把输出原样贴给用户。

### 6. 验收

- 从本地再 `curl` 一次公网地址，确认状态码 200；
- 如果这次改了前端资源，确认页面引用的是新文件名（`grep` 页面 HTML 或看 `curl -I` 的资源 URL）；
- 回报实际使用的备份路径（`<remoteDir>.bak-<stamp>`），方便用户手动回退。

## 只换静态资源（秒级热更）

服务直接读 `public` 目录时，不需要重新构建，也不需要重启：

1. 先压到合适尺寸（长边 1600 左右即可），再 `ssh_transfer` 单文件上传到 `<remoteDir>/<staticDir>/...`；
2. 文件名加版本后缀（如 `shot-pdf-translate-v2.jpg`），并确保页面引用同步指向新名字——换 URL 就等于破掉浏览器和 CDN 的旧缓存，不用清 nginx 缓存、不用等 TTL；
3. `curl -I` 确认新 URL 返回 200。

如果换图的同时还要改页面里的引用路径，就必须重新构建并走完整发布，保证「代码引用」和「服务器文件」一致。

## 回滚

最近一次失败或误发：

```bash
mv <remoteDir> <remoteDir>.failed-$(date +%s) && mv <remoteDir>.bak-<stamp> <remoteDir> && sudo -n systemctl restart <service>
```

之后再 `curl` 自检一次。不要依赖 `.new-*` 临时目录当备份。

## 约束

- 生产写入前先用一句话说明「要替换的目录、会重启的服务、健康检查地址」，得到用户确认再执行；预检、看日志、`curl` 这类只读操作不必逐个确认。
- 不要在命令、脚本、日志、产物里写密码、私钥或 token。需要 sudo 时请用户在服务器上给部署账号配 NOPASSWD 白名单（只允许 `systemctl restart <service>`），不要用 `echo 密码 | sudo -S`。
- 不要用 `rm -rf` 目标目录当“清理”手段；不要在没备份的情况下覆盖；不要直接改远端源码，改动一律回到本地仓库再发布。
- 没通过自检就不算发布成功，不要说“应该好了”。`curl` 不是 200 时如实报告状态码和已回滚到哪一版。
- 主机、目录、服务名、健康地址以 `deploy.site.json` 或用户明确说明为准，不要凭经验假设。
