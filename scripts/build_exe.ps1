# Build the standalone Velocity Rush Windows app.
#
#   pwsh -File scripts/build_exe.ps1            (or: powershell -ExecutionPolicy Bypass -File scripts/build_exe.ps1)
#
# Output: dist\VelocityRush\VelocityRush.exe (+ _internal\ folder — ship the whole folder).
# Requires the project virtualenv with requirements-build.txt installed.
param(
    [switch]$SkipIcon,
    [switch]$Clean
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
    $py = Join-Path $root ".venv\Scripts\python.exe"
    if (-not (Test-Path $py)) { $py = "python" }

    if (-not $SkipIcon) {
        Write-Host "[build] generating assets\velocity-rush.ico"
        & $py scripts\make_icon.py
        if ($LASTEXITCODE -ne 0) { throw "icon generation failed" }
    }

    $args = @("-m", "PyInstaller", "--noconfirm")
    if ($Clean) { $args += "--clean" }
    $args += "VelocityRush.spec"

    Write-Host "[build] running PyInstaller (this takes a few minutes)..."
    & $py @args
    if ($LASTEXITCODE -ne 0) { throw "PyInstaller failed with exit code $LASTEXITCODE" }

    $exe = Join-Path $root "dist\VelocityRush\VelocityRush.exe"
    if (-not (Test-Path $exe)) { throw "expected output not found: $exe" }
    $size = [math]::Round((Get-ChildItem (Join-Path $root "dist\VelocityRush") -Recurse -File | Measure-Object Length -Sum).Sum / 1MB, 1)
    Write-Host "[build] OK -> $exe  (folder size: $size MB)"
}
finally {
    Pop-Location
}
