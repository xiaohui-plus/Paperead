$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$config = Get-Content "src-tauri\tauri.conf.json" -Raw | ConvertFrom-Json
$version = $config.version
$installer = Join-Path $root "release\Paperead_${version}_x64-setup.exe"
$apk = Get-ChildItem (Join-Path $root "release\Paperead_${version}_android-*.apk") -ErrorAction SilentlyContinue | Select-Object -First 1
$androidJson = Join-Path $root "release\android.json"
$sums = Join-Path $root "release\SHA256SUMS.txt"

$errors = @()
# 版本号分散在多个来源：桌面壳、前端、Python 包。任一处落后都会让设置页的
# 「检查更新」与实际安装版本不一致（旧 sidecar 会一直显示有新版本，点立即更新却失败）。
$versionSources = @(
    @{ Path = "package.json"; Json = $true },
    @{ Path = "web\package.json"; Json = $true },
    @{ Path = "src-tauri\Cargo.toml"; Regex = '(?m)^version\s*=\s*"([^"]+)"' },
    @{ Path = "pyproject.toml"; Regex = '(?m)^version\s*=\s*"([^"]+)"' },
    @{ Path = "paperead\__init__.py"; Regex = '(?m)^__version__\s*=\s*"([^"]+)"' }
)
foreach ($source in $versionSources) {
    $path = Join-Path $root $source.Path
    if (-not (Test-Path $path)) { $errors += "缺少版本源：$($source.Path)"; continue }
    if ($source.Json) {
        $value = (Get-Content $path -Raw | ConvertFrom-Json).version
    } elseif ((Get-Content $path -Raw) -match $source.Regex) {
        $value = $Matches[1]
    } else {
        $value = $null
    }
    if (-not $value) { $errors += "无法读取版本：$($source.Path)" }
    elseif ($value -ne $version) { $errors += "$($source.Path) 版本 $value != $version" }
}

if (-not (Test-Path $installer)) { $errors += "缺少安装包：$installer" }
if (-not (Test-Path "$installer.sig")) { $errors += "缺少更新签名：$installer.sig" }
# 默认只发 Windows；只有本轮产出 APK 时才要求并校验 Android 更新清单
if ($apk) {
    # Candidate APKs may have been copied from a separate build worker.
    # Recheck the actual DEX, ELF and ZIP layout at the release gate.
    & (Join-Path $root ".venv-build\Scripts\python.exe") "scripts/verify_android_jni.py" $apk.FullName
    if ($LASTEXITCODE -ne 0) { $errors += "APK JNI/native alignment audit failed" }
    if (-not (Test-Path $androidJson)) {
        $errors += "缺少 Android 更新清单：$androidJson"
    } else {
        $manifest = Get-Content $androidJson -Raw | ConvertFrom-Json
        if ($manifest.version -ne $version) { $errors += "android.json 版本 $($manifest.version) != $version" }
        $hash = (Get-FileHash $apk.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($manifest.sha256 -ne $hash) { $errors += "android.json 中 APK SHA256 不匹配" }
        if ($manifest.size -ne (Get-Item $apk.FullName).Length) { $errors += "android.json 中 APK 大小不匹配" }
    }
} else {
    Write-Host "未发现 $version 的 APK，按仅 Windows 发布校验" -ForegroundColor Yellow
}
if (-not (Test-Path "src-tauri\resources\paperead-server\paperead-server.exe")) {
    $errors += "缺少已 stage 的 sidecar"
}
if (-not (Test-Path "src-tauri\resources\agent\src\bin.mjs")) {
    $errors += "缺少已 stage 的 agent 资源"
}
# node 运行时不再内置（约 86MB），首次启动由 Python 侧后台下载、桌面壳等待就绪。
# 这里只确认 stage 阶段没有把 node.exe 又打回安装包，避免包体悄悄反弹。
if (Test-Path "src-tauri\resources\agent\node.exe") {
    $errors += "agent 仍内置 node.exe：安装包会重新逼近 100MB 上限，请运行 scripts\stage-agent.ps1"
}
if (-not (Test-Path "src-tauri\resources\browser-extension\chrome-mv3\manifest.json")) {
    $errors += "缺少内置浏览器扩展（先运行 scripts\stage-extension.ps1）"
}
if (-not (Test-Path "src-tauri\resources\browser-extension\firefox-mv2\manifest.json")) {
    $errors += "缺少 Firefox 扩展产物（先运行 scripts\stage-extension.ps1）"
}

if (Test-Path $installer) {
    $actual = (Get-Item $installer).VersionInfo.FileVersion
    if ($actual -ne $version) { $errors += "安装包版本 $actual != $version" }
    $sizeMb = [math]::Round((Get-Item $installer).Length / 1MB, 2)
    Write-Host "安装包体积：$sizeMb MB"
    if ((Get-Item $installer).Length -gt 104857600) {
        $errors += "安装包超过 Gitee 100MB 单附件上限（$sizeMb MB）"
    }

    # 签名只做提示不做拦截：SignPath 获批前本地包必然是未签名的
    $auth = Get-AuthenticodeSignature -LiteralPath $installer
    if ($auth.Status -eq "Valid") {
        Write-Host "安装包签名有效：$($auth.SignerCertificate.Subject)"
    } else {
        Write-Host "提示：安装包未做 Authenticode 签名（$($auth.Status)），用户下载时可能出现未知发布者提示" -ForegroundColor Yellow
    }
}

if (Test-Path $sums) {
    foreach ($line in Get-Content $sums) {
        if ($line -match '^([0-9A-Fa-f]{64})\s+(.+)$') {
            $expected = $Matches[1].ToUpperInvariant()
            $file = Join-Path $root ("release\" + $Matches[2].Trim())
            if (-not (Test-Path $file)) { $errors += "校验文件不存在：$file"; continue }
            $actual = (Get-FileHash $file -Algorithm SHA256).Hash
            if ($actual -ne $expected) { $errors += "SHA256 不匹配：$($Matches[2])" }
        }
    }
}

& (Join-Path $root ".venv-build\Scripts\python.exe") -m pytest -q
if ($LASTEXITCODE -ne 0) { $errors += "pytest 失败" }

# 校验已构建的 sidecar 能真正启动（health/首页/上传解析）。单测不调用 main()，
# 启动期 API 不兼容只会在用户端暴露（0.2.14 sidecar 启动即 AttributeError）。
$sidecarExe = Join-Path $root "dist-sidecar\paperead-server\paperead-server.exe"
if (Test-Path $sidecarExe) {
    try {
        & (Join-Path $PSScriptRoot "smoke-sidecar.ps1")
    } catch {
        $errors += "sidecar 启动冒烟失败：$($_.Exception.Message)"
    }
} else {
    $errors += "缺少 sidecar 产物：$sidecarExe"
}

if ($errors.Count -gt 0) {
    $errors | ForEach-Object { Write-Host "FAIL: $_" }
    exit 1
}
Write-Host "RELEASE OK: $version"
