# 产出 MathJax 用的 node 运行时精简包，供应用首次启动后台下载。
#
# 为什么只带 node.exe：完整 node 发行包约 30MB（解压后 90MB+，含 npm/corepack），
# 而公式渲染只需要一个可执行文件；打包后约 30MB，仍在 Gitee 单附件 100MB 以内。
#
# 用法：powershell -ExecutionPolicy Bypass -File scripts/stage-node.ps1
# 产物：release\node-<version>-win-x64-lite.zip（打印压缩包 SHA256；客户端校验内部官方 node.exe 的固定 SHA256）
param(
    [string]$NodeVersion = "24.22.3"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

# 系统 %TEMP% 在部分机器上不可写，统一用项目内临时目录。
$env:TEMP = Join-Path $root ".tmp"
$env:TMP = $env:TEMP
$cache = Join-Path $env:TEMP "tools"
$release = Join-Path $root "release"
New-Item -ItemType Directory -Force $cache | Out-Null
New-Item -ItemType Directory -Force $release | Out-Null

$publish = Join-Path $release "node-$NodeVersion-win-x64-lite.zip"
if ($NodeVersion -ne "24.22.3") { throw "Unsupported Node version; update pinned digest first." }
$exe = Join-Path $cache "node-$NodeVersion.exe"
if (-not (Test-Path -LiteralPath $exe)) {
    $url = "https://nodejs.org/dist/v$NodeVersion/win-x64/node.exe"
    & curl.exe --fail --location --retry 2 --output $exe $url
    if ($LASTEXITCODE -ne 0) { throw "Node download failed" }
}
if ((Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash -ne "86FC4785327DB5F5C7558DC6156C543B433C313E813A222E088086222AB4AFA6") { throw "Official Node SHA256 mismatch" }
if ((Get-AuthenticodeSignature -FilePath $exe).Status -ne "Valid") { throw "Node signature invalid" }
$version = & $exe --version
if ($LASTEXITCODE -ne 0 -or "$version".Trim() -ne "v$NodeVersion") { throw "Node version mismatch" }
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = Join-Path $cache ("node-" + [Guid]::NewGuid().ToString("N") + ".zip")
$archive = [IO.Compression.ZipFile]::Open($zip, [IO.Compression.ZipArchiveMode]::Create)
try {
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $exe, "node.exe", [IO.Compression.CompressionLevel]::Optimal) | Out-Null
} finally { $archive.Dispose() }
Move-Item -LiteralPath $zip -Destination $publish -Force
$size = (Get-Item -LiteralPath $publish).Length
$hash = (Get-FileHash -LiteralPath $publish -Algorithm SHA256).Hash
Write-Host "STAGED $publish ($([math]::Round($size / 1MB, 1)) MB)"
Write-Host "SHA256 $hash"
