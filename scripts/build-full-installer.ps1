# Build a distinct full Windows installer from validated clean dependency inputs.
# Not used by the normal thin release pipeline; never publishes or signs an updater manifest.
param(
    [string]$DependencySource = "",
    [string]$Python = "python",
    [switch]$ReuseStaged,
    [switch]$StageOnly
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root

if ($ReuseStaged) {
    & $Python "scripts/stage-full-deps.py" --verify
} else {
    if (-not $DependencySource) { throw "Set -DependencySource to a clean .tmp/full-deps-input-* folder (see packaging/full-installer.md)" }
    & $Python "scripts/stage-full-deps.py" --source $DependencySource
}
if ($LASTEXITCODE -ne 0) { throw "Full dependency stage/validation failed; installer not built." }
if ($StageOnly) { exit 0 }

foreach ($path in @(".venv-build\Scripts\python.exe", "node_modules\@tauri-apps\cli", "agent\node_modules", "web\node_modules")) {
    if (-not (Test-Path -LiteralPath $path)) { throw "Build prerequisite missing: $path (see packaging/full-installer.md)." }
}
if (Test-Path "$env:USERPROFILE\.cargo\bin\cargo.exe") {
    $env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
}
if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) { throw "Rust Cargo is missing." }

# All expensive outputs isolated; leave the thin installer and other assets alone.
$env:CARGO_TARGET_DIR = Join-Path $root ".tmp\full-installer-target"
$env:TEMP = Join-Path $root ".tmp"
$env:TMP = $env:TEMP
$env:npm_config_cache = Join-Path $root ".npm-cache"
foreach ($script in @("build-sidecar.ps1", "stage-agent.ps1", "stage-extension.ps1")) {
    # Child shell: existing stage scripts use exit 0.
    & powershell.exe -ExecutionPolicy Bypass -NoProfile -File (Join-Path $PSScriptRoot $script)
    if ($LASTEXITCODE -ne 0) { throw "$script failed" }
}
& npm.cmd run tauri -- build --config "src-tauri/tauri.full.conf.json" --target x86_64-pc-windows-msvc --bundles nsis
if ($LASTEXITCODE -ne 0) { throw "Tauri full installer build failed" }

$config = Get-Content -LiteralPath (Join-Path $root "src-tauri\tauri.conf.json") -Raw | ConvertFrom-Json
$bundle = Join-Path $env:CARGO_TARGET_DIR "x86_64-pc-windows-msvc\release\bundle\nsis"
$installerFiles = @(Get-ChildItem -LiteralPath $bundle -Filter "*.exe" | Where-Object { $_.Name -like "*$($config.version)*x64*setup.exe" })
if ($installerFiles.Count -ne 1) { throw "Expected exactly one full installer with current version in $bundle" }
$release = Join-Path $root "release"
New-Item -ItemType Directory -Path $release -Force | Out-Null
$output = Join-Path $release "Paperead_$($config.version)_x64-full-setup.exe"
if (Test-Path -LiteralPath $output) { throw "Refusing to overwrite existing full installer $output" }
Copy-Item -LiteralPath $installerFiles[0].FullName -Destination $output
Get-Item -LiteralPath $output | Select-Object FullName,Length
Get-FileHash -LiteralPath $output -Algorithm SHA256

