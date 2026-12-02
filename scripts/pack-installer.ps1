# 生成安装包压缩包（zip）：浏览器与安全软件经常直接拦截 exe 下载，
# 发版时同时提供 zip 作为备用下载。zip 内只放安装包本体，保持最小。
# 用法：powershell -File scripts\pack-installer.ps1 [-Version 0.2.40] [-Force]
# 不传版本时取 src-tauri\tauri.conf.json，安装包从 release\ 读取。

param(
    [string]$Version = "",
    [switch]$Force
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not $Version) {
    $Version = (Get-Content "src-tauri\tauri.conf.json" -Raw | ConvertFrom-Json).version
}

$releaseDir = Join-Path $root "release"
$installer = Join-Path $releaseDir "Paperead_${Version}_x64-setup.exe"
$zip = Join-Path $releaseDir "Paperead_${Version}_x64-setup.zip"

if (-not (Test-Path $installer)) {
    throw "缺少安装包，先构建并归档到 release\：$installer"
}

# 同一版本号可能重建过安装包：zip 比 exe 旧就重新压，避免发出旧包。
$needZip = $Force -or (-not (Test-Path $zip)) -or
    ((Get-Item $zip).LastWriteTime -lt (Get-Item $installer).LastWriteTime)
if ($needZip) {
    $stage = Join-Path $root ".tmp\installer-zip"
    if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
    New-Item -ItemType Directory -Force $stage | Out-Null
    Copy-Item $installer $stage -Force
    Compress-Archive -Path (Join-Path $stage "*.exe") -DestinationPath $zip -CompressionLevel Optimal -Force
    Remove-Item $stage -Recurse -Force
    $mb = [math]::Round((Get-Item $zip).Length / 1MB, 2)
    Write-Host "已生成 $(Split-Path -Leaf $zip)（$mb MB）"
} else {
    Write-Host "安装包压缩包已是最新：$(Split-Path -Leaf $zip)"
}
# 显式成功退出：作为子脚本被 release-publish.ps1 调用时，若不自带退出码会残留
# 上一条外部命令的 $LASTEXITCODE，被误判成“生成安装包压缩包失败”。
exit 0