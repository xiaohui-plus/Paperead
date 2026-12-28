param()
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$cleanup = Join-Path $root 'src-tauri\windows\stop-installed-agent.ps1'
$node = (Get-Command node.exe -ErrorAction Stop).Source
$pwsh = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$testRoot = Join-Path $root ('.tmp\installer-agent-test-' + [guid]::NewGuid().ToString('N'))
$install = Join-Path $testRoot 'install'
$privateNode = Join-Path $install 'resources\agent\node.exe'
$lockPath = Join-Path $install 'resources\agent\node_modules\@img\sharp-win32-x64\lib\libvips-42.dll'
$target = $null
$other = $null
$lock = $null
try {
    New-Item -ItemType Directory -Force (Split-Path $privateNode -Parent), (Split-Path $lockPath -Parent) | Out-Null
    & $pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $cleanup -InstallDir (Join-Path $testRoot 'fresh')
    if ($LASTEXITCODE -ne 0) { throw 'Fresh installation must not fail' }
    Copy-Item -LiteralPath $node -Destination $privateNode
    $target = Start-Process -FilePath $privateNode -ArgumentList '-e','"setInterval(()=>{},1000)"' -WindowStyle Hidden -PassThru
    $other = Start-Process -FilePath $node -ArgumentList '-e','"setInterval(()=>{},1000)"' -WindowStyle Hidden -PassThru
    Start-Sleep -Seconds 1
    if ($target.HasExited -or $other.HasExited) { throw 'Test processes failed to start' }
    & $pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $cleanup -InstallDir $install
    if ($LASTEXITCODE -ne 0) { throw 'Scoped cleanup failed' }
    $target.Refresh(); $other.Refresh()
    if (!$target.HasExited -or $other.HasExited) { throw 'Scoped cleanup killed an unrelated process or left target alive' }
    Write-Output 'PASS exact installed Node stopped; independent Node still running'
    [IO.File]::WriteAllBytes($lockPath,[byte[]](0,1,2))
    $lock = [IO.File]::Open($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
    & $pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $cleanup -InstallDir $install
    if ($LASTEXITCODE -eq 0) { throw 'Locked library must block installation' }
    Write-Output 'PASS residual DLL lock blocks installation'
    $lock.Dispose(); $lock=$null
    & $pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $cleanup -InstallDir $install
    if ($LASTEXITCODE -ne 0) { throw 'Retry after release failed' }
    Write-Output 'PASS retry after lock release'
} finally {
    if ($lock) { $lock.Dispose() }
    foreach($p in @($target,$other)) {
        if ($p) { $p.Refresh(); if (!$p.HasExited) { $p.Kill(); $p.WaitForExit() } }
    }
    if (Test-Path -LiteralPath $testRoot) {
        $resolved = (Resolve-Path -LiteralPath $testRoot).Path
        $allowed = (Resolve-Path -LiteralPath (Join-Path $root '.tmp')).Path + '\'
        if ($resolved.StartsWith($allowed,[StringComparison]::OrdinalIgnoreCase) -and (Split-Path $resolved -Leaf) -like 'installer-agent-test-*') {
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    }
}
