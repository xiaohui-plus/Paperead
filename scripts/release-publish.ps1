# 发版收尾脚本：GitHub draft 转正 + Gitee 双发行版（版本版 + latest 固定版）+ 下载自检。
# 用法：
#   $env:GITEE_TOKEN = "私人令牌（需要 releases 权限）"
#   npm run release:publish -- -Version 0.1.7
# 版本号默认取 src-tauri\tauri.conf.json；物料从 release\ 读取。

param(
    [string]$Version = "",
    [string]$GiteeToken = $env:GITEE_TOKEN,
    [string]$GithubRepo = "xiaohui-plus/Paperead",
    [string]$GiteeRepo = "deng_xiaohui/paperead",
    [string]$Notes = "",
    [switch]$SkipGithub,
    [switch]$SkipGitee,
    [switch]$RequireAndroid,
    # 依赖（引擎/node/pandoc）已迁到独立仓库时跳过主仓库上传，释放配额。
    # 迁移期先保持 false：新依赖仓库发布完成后再用它，避免旧客户端断供。
    [switch]$SkipDeps
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not $Version) {
    $Version = (Get-Content "src-tauri\tauri.conf.json" -Raw | ConvertFrom-Json).version
}
$tag = "v$Version"

$installer    = Join-Path $root "release\Paperead_${Version}_x64-setup.exe"
# exe 直链常被浏览器/安全软件当成风险文件拦截，zip 作为同一版本的备用下载随发版一起发。
$installerZip = Join-Path $root "release\Paperead_${Version}_x64-setup.zip"
$android      = Get-ChildItem (Join-Path $root "release\Paperead_${Version}_android-*.apk") -ErrorAction SilentlyContinue | Select-Object -First 1
$latestJson   = Join-Path $root "release\latest.json"
$androidJson  = Join-Path $root "release\android.json"
$sums         = Join-Path $root "release\SHA256SUMS.txt"

# 首启后台下载的运行时与引擎都跟 App 版本解耦：
# - BabelDOC 引擎（server/babeldoc_setup.py）
# - node 运行时（server/node_setup.py，MathJax 完整引擎依赖）
# - pandoc（server/research/pandoc_setup.py）
# 已迁到独立依赖仓库（scripts/publish-deps.ps1）时用 -SkipDeps 跳过上传；
# 迁移期默认仍挂到主仓库 latest 固定发行版，避免已装旧版客户端断供。
# 没有构建对应产物时自动跳过。
$engineFiles = @()
if (-not $SkipDeps) {
    $engineFiles = @(
        Get-ChildItem (Join-Path $root "release") -File -ErrorAction SilentlyContinue |
            Where-Object {
                $_.Name -match '^babeldoc-engine-.*\.json$' -or
                $_.Name -match '^babeldoc-engine-.*\.zip\.part\d+$' -or
                $_.Name -match '^node-.*-lite\.zip$' -or
                $_.Name -match '^pandoc-.*-windows-x86_64\.zip$'
            }
    )
}

# 本地引擎物料必须齐全：缺卷或与清单不符时不允许发版，避免把残缺分卷补到
# latest（客户端回退源会因此永远拼不出完整包）。
if ($engineFiles.Count -gt 0) {
    $engineManifest = $engineFiles | Where-Object { $_.Name -match '^babeldoc-engine-.*\.json$' } | Select-Object -First 1
    if ($engineManifest) {
        $m = Get-Content $engineManifest.FullName -Raw | ConvertFrom-Json
        foreach ($p in @($m.parts)) {
            $name = [string]$p
            $partPath = Join-Path (Join-Path $root "release") $name
            if (-not (Test-Path $partPath)) { throw "release 缺少引擎分卷：$name" }
            $item = $null
            if ($m.part_meta) { $item = $m.part_meta.$name }
            if ($item -and [int64]$item.size -gt 0 -and (Get-Item $partPath).Length -ne [int64]$item.size) {
                throw "release 分卷 $name 大小与清单不一致"
            }
        }
        Write-Host "引擎清单校验通过：$($engineManifest.Name)（$(@($m.parts).Count) 个分卷）"
    }
}

# ---------- 前置检查 ----------
$missing = @()
foreach ($f in @($installer, ($installer + ".sig"), $latestJson, $sums)) {
    if (-not (Test-Path $f)) { $missing += $f }
}
if ($missing.Count -gt 0) {
    throw "缺少发布物料：`n  " + ($missing -join "`n  ")
}

# ---------- 安装包压缩包 ----------
# 安装包直链经常被浏览器/下载器/安全软件拦截，发版时同时上传同版本 zip。
# 同一版本号重建过安装包时，pack-installer.ps1 会按时间戳重新压，不会发旧包。
& (Join-Path $PSScriptRoot "pack-installer.ps1") -Version $Version
# pack-installer 是纯 cmdlet 脚本，$LASTEXITCODE 不可靠；以产物是否生成为准。
if (-not (Test-Path $installerZip)) {
    throw "生成安装包压缩包失败（scripts\pack-installer.ps1）"
}
# Gitee 单附件 100MB 上限：超限时只在 GitHub 提供 zip，避免发布中断。
$zipOverGiteeLimit = (Get-Item $installerZip).Length -gt 104857600
if ($zipOverGiteeLimit) {
    Write-Host "WARN: 安装包压缩包超过 Gitee 100MB 上限，本次只在 GitHub 提供" -ForegroundColor Yellow
}

# 默认只发 Windows 安装包；存在本版本 APK 时才一并发布 Android 更新。
$hasAndroid = $null -ne $android -and (Test-Path $android.FullName)
if (-not $hasAndroid) {
    if ($RequireAndroid) { throw "本次明确要求 Android 正式包，但缺少 $tag APK" }
    Write-Host "未发现 $tag 的 APK，本次按仅 Windows 发布（不更新 android.json）" -ForegroundColor Yellow
}
if ($hasAndroid -and $android.Length -gt 104857600) { throw "Android APK exceeds Gitee attachment limit" }

$manifest = Get-Content $latestJson -Raw | ConvertFrom-Json
if ($manifest.version -ne $Version) {
    throw "latest.json 版本 $($manifest.version) != $Version，先用 make_latest_json.py 重新生成"
}
if ((Get-Content -LiteralPath ($installer + ".sig") -Raw).Trim() -ne $manifest.platforms.'windows-x86_64'.signature) { throw "latest.json 安装包签名不匹配" }
if ((Get-Item -LiteralPath $installer).Length -gt 104857600) { throw "Windows installer exceeds Gitee attachment limit" }
if ("$($manifest.platforms.'windows-x86_64'.url)" -notmatch "gitee\.com") {
    Write-Host "WARN: latest.json 的下载 url 未指向 Gitee，国内用户更新会走慢通道" -ForegroundColor Yellow
}

# Android 自动更新清单：只有本轮确实产出 APK 时才生成并发布。
$apkName = if ($hasAndroid) { Split-Path -Leaf $android.FullName } else { "" }
$python = Join-Path $root ".venv-build\Scripts\python.exe"
if (-not (Test-Path $python)) { $python = "python" }
if ($hasAndroid) {
    $androidNotes = if ($Notes) { $Notes } else { "Paperead $tag" }
    $androidUrl = "https://gitee.com/$GiteeRepo/releases/download/$tag/$apkName"
    $fallbackUrl = "https://github.com/$GithubRepo/releases/download/$tag/$apkName"
    $apkHash = (Get-FileHash -LiteralPath $android.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $current = $null
    if (Test-Path -LiteralPath $androidJson) {
        try { $current = Get-Content -LiteralPath $androidJson -Raw | ConvertFrom-Json } catch {}
    }
    if (-not $current -or $current.version -ne $Version -or $current.sha256 -ne $apkHash -or $current.size -ne $android.Length -or $current.url -ne $androidUrl -or $current.fallback_urls -notcontains $fallbackUrl) {
        $notesFile = Join-Path $root "release\\android-notes.txt"
        Set-Content -LiteralPath $notesFile -Value $androidNotes -Encoding UTF8
        & $python "scripts\\make_android_json.py" `
            --version $Version `
            --apk $android.FullName `
            --url $androidUrl `
            --fallback-url $fallbackUrl `
            --notes-file $notesFile `
            --out $androidJson
        $manifestExit = $LASTEXITCODE
        Remove-Item -LiteralPath $notesFile -ErrorAction SilentlyContinue
        if ($manifestExit -ne 0 -or -not (Test-Path $androidJson)) { throw "生成 android.json 失败" }
    }
}
# Final checksums must cover the same actual binaries and manifests on BOTH
# release platforms; the Windows-only CI checksum predates the Android APK.
$finalReleaseFiles = @($installer, ($installer + ".sig"), $installerZip, $latestJson)
if ($hasAndroid) { $finalReleaseFiles += @($android.FullName, $androidJson) }
$finalReleaseFiles | ForEach-Object { "$((Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash)  $(Split-Path -Leaf $_)" } | Set-Content -LiteralPath $sums -Encoding UTF8

Write-Host "发版版本：$tag"

# ---------- GitHub：draft 转正 ----------
$ghBody = ""
if (-not $SkipGithub) {
    function Get-GithubToken {
        if ($env:GH_TOKEN) { return $env:GH_TOKEN }
        $raw = "protocol=https`nhost=github.com`n" | git credential fill
        $m = $raw | Select-String "^password=(.+)$"
        if (-not $m) { throw "拿不到 GitHub token：先 gh auth login，或设置 GH_TOKEN" }
        return $m.Matches[0].Groups[1].Value
    }
    $tok = Get-GithubToken
    $gh = @{ Headers = @{ Authorization = "Bearer $tok"; Accept = "application/vnd.github+json" } }
    try {
        $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$GithubRepo/releases/tags/$tag" @gh
    } catch {
        # draft（未发布）不会出现在 tags 端点，只能从列表里翻
        $list = Invoke-RestMethod -Uri "https://api.github.com/repos/$GithubRepo/releases?per_page=20" @gh
        $rel = @($list) | Where-Object { $_.tag_name -eq $tag } | Select-Object -First 1
        if (-not $rel) {
            throw "GitHub 上找不到 $tag（先推 tag 并等 CI 构建完）。$($_.Exception.Message)"
        }
    }
    # 本机才有的物料（校验和、安装包压缩包、有 APK 时的安装包与清单）CI 手里没有。
    # draft 与非 draft 都按「缺什么补什么」上传，正式 release 也能补齐 zip。
    $extras = @($sums, $installerZip)
    if ($hasAndroid) { $extras += @($android.FullName, $androidJson) }
    $extras += @($engineFiles | ForEach-Object { $_.FullName })
    $upload = "$($rel.upload_url)" -replace '\{.*\}$', ''
    $uploaded = @()
    foreach ($extra in $extras) {
        $name = Split-Path -Leaf $extra
        $existing = @($rel.assets) | Where-Object { $_.name -eq $name } | Select-Object -First 1
        if ($existing) {
            $localHash = (Get-FileHash -LiteralPath $extra -Algorithm SHA256).Hash.ToLowerInvariant()
            $same = [int64]$existing.size -eq (Get-Item -LiteralPath $extra).Length -and ($existing.digest -eq "sha256:$localHash")
            if ($same) { Write-Host "GitHub: $name 已校验一致，跳过"; continue }
            if ($rel.draft -and $name -in @("SHA256SUMS.txt", "android.json")) {
                # Only regenerate metadata on an unpublished draft; never
                # overwrite an already distributed installer or public version.
                Invoke-RestMethod -Method Delete -Uri "https://api.github.com/repos/$GithubRepo/releases/assets/$($existing.id)" @gh | Out-Null
            } elseif (-not $existing.digest -and [int64]$existing.size -eq (Get-Item -LiteralPath $extra).Length) {
                Write-Host "GitHub: $name 已存在且大小一致（该附件无远端摘要），跳过"; continue
            } else { throw "GitHub 现有附件 $name 与待发布物料冲突，不自动覆盖" }
        }
        # 注意：必须用 ${upload}，否则 PowerShell 会把 "?name" 当成变量名的一部分
        $uri = "${upload}?name=$([uri]::EscapeDataString($name))"
        Invoke-RestMethod -Method Post -Uri $uri `
            -Headers @{ Authorization = "Bearer $tok"; Accept = "application/vnd.github+json" } `
            -ContentType "application/octet-stream" -InFile $extra | Out-Null
        $uploaded += $name
        Write-Host "GitHub: 已补传 $name"
    }
    if ($rel.draft) {
        Invoke-RestMethod -Method Patch -Uri "https://api.github.com/repos/$GithubRepo/releases/$($rel.id)" @gh `
            -ContentType "application/json" -Body '{"draft":false,"prerelease":false,"make_latest":"true"}'
        Write-Host "GitHub: $tag 已转正并设为 latest"
    } elseif ($uploaded.Count -gt 0) {
        Write-Host "GitHub: $tag 已是正式版，已补传 $($uploaded.Count) 个附件"
    } else {
        Write-Host "GitHub: $tag 已是正式版，附件齐全，跳过"
    }
    $ghBody = $rel.body   # Gitee 描述直接复用，保证两边更新说明一字不差
}

# ---------- Gitee：版本发行版 + latest 固定发行版 ----------
if (-not $SkipGitee) {
    if (-not $GiteeToken) { throw "缺 GITEE_TOKEN（Gitee 私人令牌，需要 releases 权限）" }
    $giteeApi = "https://gitee.com/api/v5/repos/$GiteeRepo"

    function Get-GiteeRelease([string]$TagName) {
        try {
            $res = Invoke-RestMethod -Uri "$giteeApi/releases/tags/$TagName"
            # Gitee 有时把单个发行版也包成数组；不摊平会让后面 $Release.id 变成数组
            if ($res -is [System.Array]) { $res = @($res) | Select-Object -First 1 }
            # Gitee 对不存在的 tag 有时返回空数组而不是 404，没有 id 一律当作不存在
            if (-not $res -or -not $res.id) { return $null }
            return $res
        } catch {
            $code = 0
            try { $code = [int]$_.Exception.Response.StatusCode } catch {}
            if ($code -eq 404) { return $null }
            throw "查询 Gitee 发行版 $TagName 失败（tag 推了吗？）：$($_.Exception.Message)"
        }
    }

    function New-GiteeRelease([string]$TagName, [string]$Name, [string]$Body, [string]$Commitish) {
        # Gitee 建发行版必须给 target_commitish，否则报 "target_commitish is missing"
        # ContentType 必须带 charset=utf-8：PowerShell 5.1 不带 charset 时按 ASCII 发，中文全变 "?"
        Invoke-RestMethod -Method Post `
            -Uri "$giteeApi/releases?access_token=$GiteeToken" `
            -ContentType "application/json; charset=utf-8" `
            -Body (@{ tag_name = $TagName; name = $Name; body = $Body; target_commitish = $Commitish } | ConvertTo-Json)
    }

    function Add-GiteeFile([int]$ReleaseId, [string]$Path) {
        # PowerShell 5.1 没有 -Form，手工拼 multipart；字段名固定是 file
        $fileName = Split-Path -Leaf $Path
        $bytes = [IO.File]::ReadAllBytes($Path)
        $boundary = "----paperead" + [guid]::NewGuid().ToString("N")
        $crlf = "`r`n"
        $head = [Text.Encoding]::UTF8.GetBytes(
            "--$boundary$crlf" +
            "Content-Disposition: form-data; name=`"file`"; filename=`"$fileName`"$crlf" +
            "Content-Type: application/octet-stream$crlf$crlf")
        $tail = [Text.Encoding]::UTF8.GetBytes("$crlf--$boundary--$crlf")
        $body = New-Object byte[] ($head.Length + $bytes.Length + $tail.Length)
        [Array]::Copy($head, 0, $body, 0, $head.Length)
        [Array]::Copy($bytes, 0, $body, $head.Length, $bytes.Length)
        [Array]::Copy($tail, 0, $body, $head.Length + $bytes.Length, $tail.Length)
        Invoke-RestMethod -Method Post `
            -Uri "$giteeApi/releases/$ReleaseId/attach_files?access_token=$GiteeToken" `
            -ContentType "multipart/form-data; boundary=$boundary" -Body $body
    }

    function Remove-GiteeFile([int]$ReleaseId, [int]$AttachId) {
        Invoke-RestMethod -Method Delete `
            -Uri "$giteeApi/releases/$ReleaseId/attach_files/$AttachId`?access_token=$GiteeToken"
    }

    function Get-GiteeAttachments([int]$ReleaseId) {
        # 发行版详情里的 assets 只有名字没有 id，附件列表接口才带 id / size
        try {
            return @(Invoke-RestMethod -Uri "$giteeApi/releases/$ReleaseId/attach_files?access_token=$GiteeToken" -TimeoutSec 60)
        } catch {
            return @()
        }
    }

    function Publish-GiteeFile($Release, [string]$Path, [switch]$KeepExisting) {
        # Gitee 偶发把 release id / 附件字段包成数组；统一取第一个标量再转换，
        # 否则 [int64]$old.size 会抛 "Cannot convert System.Object[] to System.Int64"。
        $releaseId = [int64](@($Release.id)[0])
        $name = Split-Path -Leaf $Path
        if ((Get-Item $Path).Length -gt 104857600) {
            # Gitee 单附件 100MB 封顶：超限附件直接跳过，不中断整轮发布。
            Write-Host "  跳过超过 Gitee 100MB 上限的附件 $name" -ForegroundColor Yellow
            return
        }
        $old = $null
        foreach ($item in @(Get-GiteeAttachments $releaseId)) {
            if ($item.name -eq $name) {
                $old = $item
                break
            }
        }
        if ($old) {
            # 引擎分卷按版本命名，同名同大小可直接复用，避免每次发版重传 200MB+
            if ($KeepExisting -and [int64](@($old.size)[0]) -eq (Get-Item $Path).Length) {
                Write-Host "  已存在且大小一致，跳过 $name"
                return
            }
            # 大小相同不代表内容相同（android.json 只改版本号时大小可能完全一致），
            # 同名附件一律以本地文件为准，避免 latest 固定发行版残留旧版本。
            Write-Host "  替换同名附件 $name"
            Remove-GiteeFile -ReleaseId $releaseId -AttachId ([int64](@($old.id)[0]))
        }
        Add-GiteeFile -ReleaseId $releaseId -Path $Path | Out-Null
        Write-Host "  已上传 $name"
    }

    $body = if ($ghBody) { $ghBody } elseif ($Notes) { $Notes } else { "Paperead $tag" }

    $rel = Get-GiteeRelease $tag
    if (-not $rel) {
        Write-Host "Gitee: 创建发行版 $tag"
        $targetSha = (git rev-parse "$tag^{commit}")
        if (-not $targetSha) { $targetSha = (git rev-parse HEAD) }
        $rel = New-GiteeRelease -TagName $tag -Name $tag -Body $body -Commitish $targetSha
    } else {
        Write-Host "Gitee: 发行版 $tag 已存在，补齐附件（描述如需修改请手动编辑）"
    }

    # 默认只发 Windows 安装包；本轮有 APK 时再带上 Android 物料
    # 更新签名 .sig 必须随安装包一起发：latest.json 内嵌签名不能替代发行版里的签名附件
    $files = @($installer, ($installer + ".sig"), $sums, $latestJson)
    if (-not $zipOverGiteeLimit) { $files += @($installerZip) }
    if ($hasAndroid) { $files += @($android.FullName, $androidJson) }

    Write-Host "Gitee: 上传 $tag 附件"
    foreach ($f in $files) { Publish-GiteeFile $rel $f }

    # latest 固定发行版：应用更新检查的第一位端点，漏更新会导致已装用户检查不到新版本
    $latest = Get-GiteeRelease "latest"
    if (-not $latest) {
        Write-Host "Gitee: 首次创建 latest 固定发行版"
        $latest = New-GiteeRelease -TagName "latest" -Name "最新版本" -Commitish (git rev-parse HEAD) `
            -Body "固定发行版：始终存放最新版的 latest.json（以及有 Android 包时的 android.json），应用自动更新从这里检查。"
    }
    Write-Host "Gitee: 更新 latest 固定发行版的 latest.json"
    Publish-GiteeFile $latest $latestJson
    if ($hasAndroid) { Publish-GiteeFile $latest $androidJson }
if ($engineFiles.Count -gt 0) {
    Write-Host "Gitee: 上传 BabelDOC 引擎附件（$($engineFiles.Count) 个）"
    foreach ($f in $engineFiles) { Publish-GiteeFile $latest $f.FullName -KeepExisting }

    # 回读 latest 附件集合：缺卷、大小不符或残留旧版本分卷都要在这里暴露，
    # 否则客户端换源回退到 latest 时会一直拼不出完整引擎包。
    $engineManifest = $engineFiles | Where-Object { $_.Name -match '^babeldoc-engine-.*\.json$' } | Select-Object -First 1
    if ($engineManifest) {
        $m = Get-Content $engineManifest.FullName -Raw | ConvertFrom-Json
        $want = @($m.parts | ForEach-Object { [string]$_ })
        $prefix = $engineManifest.BaseName
        $pattern = "^" + [regex]::Escape($prefix) + "-windows-x86_64\.zip\.part\d+$"
        $releaseId = [int64](@($latest.id)[0])
        $latestAttach = @(Get-GiteeAttachments $releaseId)
        foreach ($a in @($latestAttach | Where-Object { $_.name -match $pattern })) {
            if ($want -notcontains [string]$a.name) {
                Write-Host "Gitee: latest 残留旧引擎分卷 $($a.name)，删除"
                Remove-GiteeFile -ReleaseId $releaseId -AttachId ([int64](@($a.id)[0]))
            }
        }
        $latestAttach = @(Get-GiteeAttachments $releaseId)
        foreach ($name in $want) {
            $a = $latestAttach | Where-Object { $_.name -eq $name } | Select-Object -First 1
            if (-not $a) { throw "Gitee latest 缺少引擎分卷：$name" }
            $item = $null
            if ($m.part_meta) { $item = $m.part_meta.$name }
            if ($item -and [int64]$item.size -gt 0 -and [int64](@($a.size)[0]) -ne [int64]$item.size) {
                throw "Gitee latest 引擎分卷 $name 大小异常（期望 $($item.size)，实际 $($a.size)）"
            }
        }
        Write-Host "Gitee: latest 引擎分卷核对通过（$($want.Count) 个）"
    }
}
}

# ---------- 下载自检 ----------
Write-Host ""
Write-Host "==== 下载自检 ===="
$installerUrl = "https://gitee.com/$GiteeRepo/releases/download/$tag/$(Split-Path -Leaf $installer)"
$installerZipUrl = "https://gitee.com/$GiteeRepo/releases/download/$tag/$(Split-Path -Leaf $installerZip)"
$latestUrl = "https://gitee.com/$GiteeRepo/releases/download/latest/latest.json"
$androidUrl = "https://gitee.com/$GiteeRepo/releases/download/latest/android.json"
$checks = @($installerUrl, $latestUrl)
if (-not $SkipGitee -and -not $zipOverGiteeLimit) { $checks += @($installerZipUrl) }
if ($hasAndroid) {
    $checks += @(
        "https://gitee.com/$GiteeRepo/releases/download/$tag/$(Split-Path -Leaf $android.FullName)",
        $androidUrl
    )
}
$failed = 0
foreach ($u in $checks) {
    try {
        $res = Invoke-WebRequest -Uri $u -Method Head -UseBasicParsing
        if ($res.StatusCode -eq 200) { Write-Host "OK   $u" }
        else { Write-Host "FAIL $u （HTTP $($res.StatusCode)）" -ForegroundColor Red; $failed++ }
    } catch {
        Write-Host "FAIL $u （$($_.Exception.Message)）" -ForegroundColor Red
        $failed++
    }
}

try {
    $checkJson = Invoke-RestMethod -Uri $latestUrl
    if ($checkJson.version -ne $Version) {
        Write-Host "FAIL latest.json 内容版本 $($checkJson.version) != $Version" -ForegroundColor Red
        $failed++
    } else {
        Write-Host "OK   latest.json 版本 = $Version"
    }
} catch {
    Write-Host "FAIL latest.json 解析失败（$($_.Exception.Message)）" -ForegroundColor Red
    $failed++
}

if ($hasAndroid) {
    try {
        $checkAndroid = Invoke-RestMethod -Uri $androidUrl
        if ($checkAndroid.version -ne $Version) {
            Write-Host "FAIL android.json 内容版本 $($checkAndroid.version) != $Version" -ForegroundColor Red
            $failed++
        } elseif ("$($checkAndroid.url)" -notmatch "gitee\.com") {
            Write-Host "FAIL android.json 下载 url 未指向 Gitee：$($checkAndroid.url)" -ForegroundColor Red
            $failed++
        } else {
            Write-Host "OK   android.json 版本 = $Version"
        }
    } catch {
        Write-Host "FAIL android.json 解析失败（$($_.Exception.Message)）" -ForegroundColor Red
        $failed++
    }
}

if ($failed -gt 0) { exit 1 }
Write-Host ""
Write-Host "PUBLISH OK: $tag 已同步 GitHub + Gitee（版本版 + latest）"
