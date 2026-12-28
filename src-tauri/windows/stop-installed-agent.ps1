param(
    [Parameter(Mandatory = $true)]
    [string] $InstallDir
)
$ErrorActionPreference = 'Stop'

# Never kill "node.exe" by name alone. Only the exact private executable
# belonging to the Paperead installation being upgraded is eligible.
$root = [IO.Path]::GetFullPath($InstallDir)
$node = [IO.Path]::GetFullPath((Join-Path $root 'resources\agent\node.exe'))
$dll = Join-Path $root 'resources\agent\node_modules\@img\sharp-win32-x64\lib\libvips-42.dll'
if (-not (Test-Path -LiteralPath $node -PathType Leaf)) { exit 0 }

function Get-InstalledAgent {
    $all = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'")
    foreach ($p in $all) {
        if ($p.ExecutablePath -and [string]::Equals(
            $p.ExecutablePath, $node, [StringComparison]::OrdinalIgnoreCase)) {
            $p
        }
    }
}

function Test-ExclusiveReadable([string] $file) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { return $true }
    try {
        $stream = [IO.File]::Open($file, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)
        $stream.Dispose()
        return $true
    } catch { return $false }
}

try {
    # Retry for processes still exiting, including a late orphan from the
    # previous release. Compare creation time again just before terminating.
    $deadline = [DateTime]::UtcNow.AddSeconds(12)
    do {
        foreach ($p in @(Get-InstalledAgent)) {
            $now = Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ProcessId)"
            if ($now -and $now.CreationDate -eq $p.CreationDate -and
                [string]::Equals($now.ExecutablePath, $node, [StringComparison]::OrdinalIgnoreCase)) {
                try {
                    Stop-Process -Id ([int]$p.ProcessId) -ErrorAction Stop
                    Write-Output "Stopped Paperead background process $($p.ProcessId)"
                } catch {
                    # It may already have exited. Check again below.
                }
            }
        }
        if (@(Get-InstalledAgent).Count -eq 0 -and
            (Test-ExclusiveReadable $node) -and (Test-ExclusiveReadable $dll)) {
            exit 0
        }
        Start-Sleep -Milliseconds 400
    } while ([DateTime]::UtcNow -lt $deadline)
    Write-Error 'Paperead agent files remain locked; close Paperead and retry.'
    exit 1
} catch {
    Write-Output "Paperead agent cleanup failed: $($_.Exception.Message)"
    exit 1
}
