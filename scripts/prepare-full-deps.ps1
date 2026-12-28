# Prepare isolated, verified full-installer inputs. Run only on a build worker.
param(
    [Parameter(Mandatory=$true)][string]$NoticesDir,
    [string]$Python = "python",
    [string]$BuildId = (Get-Date -Format 'yyyyMMdd-HHmmss')
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
if ($BuildId -notmatch '^[0-9A-Za-z_-]+$') { throw "Invalid BuildId" }
$notices = (Resolve-Path -LiteralPath $NoticesDir).Path
if (-not (Test-Path -LiteralPath (Join-Path $notices "REDISTRIBUTION.md") -PathType Leaf)) { throw "Reviewed redistribution notices required." }
# Reject junctions before any recursive copies, including legal input.
if ((Get-Item -LiteralPath $notices).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Notices input is a link." }
$linked = Get-ChildItem -LiteralPath $notices -Force -Recurse | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint } | Select-Object -First 1
if ($linked) { throw "Unexpected symlink/junction in notices input: $($linked.FullName)" }
if (-not (Get-Command uv -ErrorAction SilentlyContinue)) { throw "Missing uv (build-only prerequisite)." }
$sourceDir = Join-Path $root ".tmp\full-deps-input-$BuildId"
$work = Join-Path $root ".tmp\full-deps-build-$BuildId"
if ((Test-Path -LiteralPath $sourceDir) -or (Test-Path -LiteralPath $work)) { throw "BuildId exists; choose another." }
New-Item -Path $sourceDir,$work -ItemType Directory | Out-Null
$env:TEMP=$work; $env:TMP=$work; $env:PYTHONUTF8="1"; $env:PYTHONDONTWRITEBYTECODE="1"
function Copy-Checked([string]$Source,[string]$Destination) {
    if (-not (Test-Path -LiteralPath $Source -PathType Leaf)) { throw "Missing $Source" }
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Destination) | Out-Null
    Copy-Item -LiteralPath $Source -Destination $Destination
}
function Download([string]$Url,[string]$Destination) {
    & curl.exe --fail --location --retry 3 --connect-timeout 30 --max-time 1200 --output $Destination $Url
    if ($LASTEXITCODE -ne 0) { throw "Failed downloading $Url" }
}
function Check-Sha([string]$Path,[string]$Expected) {
    if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Expected) { throw "SHA256 mismatch: $Path" }
}
# Pandoc: official pinned archive
$pandocName="pandoc-2.19.2-windows-x86_64.zip"
$pandocZip=Join-Path $work $pandocName
Download "https://github.com/jgm/pandoc/releases/download/2.19.2/$pandocName" $pandocZip
Check-Sha $pandocZip "E7A0C92B4AF6CAD31D9899A8B92A3992E18634320349BBF56B729BBBCF71BB99"
$pandocExtract=Join-Path $work "pandoc"
Expand-Archive -LiteralPath $pandocZip -DestinationPath $pandocExtract
$pandocExe=@(Get-ChildItem -LiteralPath $pandocExtract -Recurse -File -Filter "pandoc.exe")
if ($pandocExe.Count -ne 1) { throw "Unexpected Pandoc archive layout" }
Copy-Checked $pandocExe[0].FullName (Join-Path $sourceDir "tools\pandoc\pandoc.exe")
# Node: official executable + published SHA256
$nodeExe=Join-Path $work "node.exe"; $nodeSha=Join-Path $work "SHASUMS256.txt"
Download "https://nodejs.org/dist/v24.22.3/SHASUMS256.txt" $nodeSha
$entry=@(Get-Content -LiteralPath $nodeSha | Where-Object { $_ -match '^([a-fA-F0-9]{64})\s+\*?win-x64/node\.exe$' })
if ($entry.Count -ne 1) { throw "Missing official Node digest" }
Download "https://nodejs.org/dist/v24.22.3/win-x64/node.exe" $nodeExe
Check-Sha $nodeExe (($entry[0] -split '\s+')[0])
Check-Sha $nodeExe "86FC4785327DB5F5C7558DC6156C543B433C313E813A222E088086222AB4AFA6"
if ((Get-AuthenticodeSignature -FilePath $nodeExe).Status -ne "Valid") { throw "Node signature invalid" }
Copy-Checked $nodeExe (Join-Path $sourceDir "engines\node\24.22.3\node.exe")
# Use clean portable Python and exact BabelDOC version. Never copy a user's engine.
$pyCache=Join-Path $work "engine-python"
& uv python install 3.13 --install-dir $pyCache
if ($LASTEXITCODE -ne 0) { throw "uv portable Python installation failed" }
$py=@(Get-ChildItem -LiteralPath $pyCache -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName "python.exe") })
if ($py.Count -ne 1) { throw "Expected one clean Python root" }
$engine=Join-Path $sourceDir "engines\babeldoc\0.7.1"; $enginePython=Join-Path $engine "python"
New-Item -ItemType Directory -Path $engine -Force | Out-Null
& robocopy.exe $py[0].FullName $enginePython /E /XJ /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "Portable Python copy failed" }
$pythonExe=Join-Path $enginePython "python.exe"
& uv pip install --python $pythonExe --break-system-packages "babeldoc==0.7.1"
if ($LASTEXITCODE -ne 0) { throw "BabelDOC install failed" }
@("import sys","from babeldoc.main import cli","if __name__ == '__main__':","    sys.exit(cli())") | Set-Content -LiteralPath (Join-Path $engine "run_babeldoc.py") -Encoding utf8
# Fresh home for offline BabelDOC resources, no model key needed.
$buildHome=Join-Path $work "home"
New-Item -ItemType Directory -Force -Path $buildHome | Out-Null
$env:USERPROFILE=$buildHome; $env:HOME=$buildHome
$env:APPDATA=Join-Path $buildHome "Roaming"; $env:LOCALAPPDATA=Join-Path $buildHome "Local"
New-Item -ItemType Directory -Path $env:APPDATA,$env:LOCALAPPDATA -Force | Out-Null
$offlineZipDir=Join-Path $work "offline-assets"
& $pythonExe -u (Join-Path $PSScriptRoot "prepare-babeldoc-assets.py") $offlineZipDir --parallelism 2
if ($LASTEXITCODE -ne 0) { throw "BabelDOC offline asset generation failed" }
$zip=@(Get-ChildItem -LiteralPath $offlineZipDir -Filter "offline_assets_*.zip" -File)
if ($zip.Count -ne 1) { throw "Expected one verified official offline asset archive" }
Expand-Archive -LiteralPath $zip[0].FullName -DestinationPath (Join-Path $sourceDir "engines\babeldoc\assets")
# Fresh portable MiKTeX. Call the existing setup pipeline directly to bypass host detection.
$env:PAPEREAD_DATA=$sourceDir; $env:PAPEREAD_CONFIG_DIR=Join-Path $work "config"
$env:PAPEREAD_DEPENDENCY_ROOTS=""; $env:PAPEREAD_BUNDLED_DEPS=""
& $Python -c "from server import tex_setup; tex_setup._run(); s=tex_setup.status(); assert s['status']=='done' and not s['warning'] and s['installed'], s"
if ($LASTEXITCODE -ne 0) { throw "Portable MiKTeX preparation failed" }
$texBin=Join-Path $sourceDir "engines\miktex\portable\texmfs\install\miktex\bin\x64"
# Ensure OS-independent Fandol fonts, even on non-Chinese Windows installations.
& (Join-Path $texBin "miktex.exe") packages install fandol
if ($LASTEXITCODE -ne 0) { throw "Fandol font package preparation failed" }
# Basic and ctex dependencies are installed by the setup utility. Validate the
# default report template in the next stage (real compilation with auto-install OFF).
Copy-Item -LiteralPath $notices -Destination (Join-Path $sourceDir "notices") -Recurse
Write-Host "Prepared clean full dependency source: $sourceDir"
Write-Host "Run build-full-installer.ps1 -DependencySource '$sourceDir' -StageOnly before the app build."

