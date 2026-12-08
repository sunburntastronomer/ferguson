# Encrypts the newest local database dump and copies it to an off-site folder (a synced cloud folder, a NAS, a USB drive).
# Called by backup.ps1 when FERGUSON_OFFSITE_DIR is set. The file is encrypted here (GnuPG, AES-256) before it
# reaches the off-site folder, so that folder only ever holds ciphertext.
#
# Settings (environment variables):
#   FERGUSON_OFFSITE_DIR   folder that receives the encrypted copies (required)
#   FERGUSON_PASSFILE      text file holding the passphrase (default: secrets\backup-passphrase.txt beside this script)
#   FERGUSON_GPG           path to gpg.exe (default: the one that comes with Git for Windows)
#
# To restore on any computer with GnuPG and Docker:
#   gpg --decrypt --output hapi.dump hapi-YYYY-MM-DD_HHmm.dump.gpg      (asks for the passphrase)
#   docker cp hapi.dump health-fhir-db:/tmp/r.dump
#   docker exec health-fhir-db pg_restore -U hapi -d hapi --clean /tmp/r.dump
# Keep a copy of the passphrase somewhere other than this computer: without it the off-site copies cannot be opened.
param([string]$DumpPath, [string]$LocalDir = (Join-Path $PSScriptRoot "backups"), [int]$KeepDaily = 30)
$ErrorActionPreference = "Stop"
$OffDir   = $env:FERGUSON_OFFSITE_DIR
$PassFile = if ($env:FERGUSON_PASSFILE) { $env:FERGUSON_PASSFILE } else { Join-Path $PSScriptRoot "secrets\backup-passphrase.txt" }
$Gpg      = if ($env:FERGUSON_GPG) { $env:FERGUSON_GPG } else { "C:\Program Files\Git\usr\bin\gpg.exe" }
$log      = Join-Path $LocalDir "backup.log"
function Write-Log($msg) { "$(Get-Date -Format s)  $msg" | Out-File -FilePath $log -Append -Encoding utf8 }

function Protect-File($source, $dest) {
    $tmp = "$dest.partial"
    if (Test-Path $tmp) { Remove-Item $tmp -Force }
    & $Gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-file $PassFile `
        --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512 --s2k-count 65011712 `
        --output $tmp $source
    if ($LASTEXITCODE -ne 0) { throw "gpg failed on $source (exit $LASTEXITCODE)" }
    Move-Item $tmp $dest -Force
}

try {
    if (-not $OffDir) { throw "FERGUSON_OFFSITE_DIR is not set" }
    foreach ($p in $Gpg, $PassFile, $OffDir) { if (-not (Test-Path $p)) { throw "missing: $p" } }
    if (-not $DumpPath) {
        $DumpPath = (Get-ChildItem $LocalDir -Filter "hapi-*.dump" | Sort-Object LastWriteTime -Descending | Select-Object -First 1).FullName
    }
    if (-not $DumpPath -or -not (Test-Path $DumpPath)) { throw "no local dump to encrypt" }

    $dest = Join-Path $OffDir ((Split-Path $DumpPath -Leaf) + ".gpg")
    Protect-File $DumpPath $dest

    # Prove the encrypted copy decrypts back to the same bytes before trusting it
    $check = Join-Path $env:TEMP "hapi-verify.dump"
    & $Gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-file $PassFile --decrypt --output $check $dest
    if ($LASTEXITCODE -ne 0) { throw "verification decrypt failed" }
    $same = (Get-FileHash $check -Algorithm SHA256).Hash -eq (Get-FileHash $DumpPath -Algorithm SHA256).Hash
    Remove-Item $check -Force
    if (-not $same) { throw "decrypted copy differs from the local dump" }

    Get-ChildItem $OffDir -Filter "hapi-*.dump.gpg" | Sort-Object LastWriteTime -Descending |
        Select-Object -Skip $KeepDaily | Remove-Item -Force

    $mb = [math]::Round((Get-Item $dest).Length / 1MB, 2)
    Write-Log "OK-OFFSITE  $(Split-Path $dest -Leaf)  $mb MB  verified"
}
catch {
    Write-Log "FAILED-OFFSITE  $($_.Exception.Message)"
    exit 1
}
