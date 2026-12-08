# Nightly backup of the FHIR server database (PostgreSQL custom-format dump).
# Schedule it with Windows Task Scheduler. Settings: -BackupDir (default: backups beside this script), -Keep (days kept).
# Restore example: docker cp <file> health-fhir-db:/tmp/r.dump ; docker exec health-fhir-db pg_restore -U hapi -d hapi --clean /tmp/r.dump
param([string]$BackupDir = (Join-Path $PSScriptRoot "backups"), [int]$Keep = 14)
$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force $BackupDir | Out-Null
$log = Join-Path $BackupDir "backup.log"
function Write-Log($msg) { "$(Get-Date -Format s)  $msg" | Out-File -FilePath $log -Append -Encoding utf8 }

try {
    $state = docker inspect -f "{{.State.Running}}" health-fhir-db 2>$null
    if ($state -ne "true") { throw "health-fhir-db is not running (is Docker Desktop started?)" }

    $name = "hapi-$(Get-Date -Format 'yyyy-MM-dd_HHmm').dump"
    $dest = Join-Path $BackupDir $name

    docker exec health-fhir-db pg_dump -U hapi -d hapi -Fc -f /tmp/hapi.dump
    if ($LASTEXITCODE -ne 0) { throw "pg_dump failed (exit $LASTEXITCODE)" }

    $tables = (docker exec health-fhir-db pg_restore --list /tmp/hapi.dump | Select-String "TABLE DATA").Count
    if ($LASTEXITCODE -ne 0 -or $tables -lt 1) { throw "pg_restore --list verification failed (table data entries: $tables)" }

    docker cp health-fhir-db:/tmp/hapi.dump $dest | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "docker cp failed (exit $LASTEXITCODE)" }
    docker exec health-fhir-db rm -f /tmp/hapi.dump | Out-Null

    $size = (Get-Item $dest).Length
    if ($size -le 0) { throw "copied dump is empty" }

    Get-ChildItem $BackupDir -Filter "hapi-*.dump" | Sort-Object LastWriteTime -Descending |
        Select-Object -Skip $Keep | Remove-Item -Force

    Write-Log "OK  $name  $([math]::Round($size/1MB,2)) MB  $tables table-data entries"

    # Encrypted off-site copy, if FERGUSON_OFFSITE_DIR is set (logs its own OK-OFFSITE / FAILED-OFFSITE line)
    if ($env:FERGUSON_OFFSITE_DIR) {
        & (Join-Path $PSScriptRoot "backup-offsite.ps1") -DumpPath $dest -LocalDir $BackupDir
        if ($LASTEXITCODE -ne 0) { exit 1 }
    }
}
catch {
    Write-Log "FAILED  $($_.Exception.Message)"
    exit 1
}
