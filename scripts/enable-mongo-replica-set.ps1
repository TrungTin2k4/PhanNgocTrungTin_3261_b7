[CmdletBinding()]
param(
    [string]$ServiceName = 'MongoDB',
    [string]$ConfigPath = 'C:\Program Files\MongoDB\Server\8.0\bin\mongod.cfg',
    [string]$ReplSetName = 'rs0',
    [string]$MemberHost = '127.0.0.1:27017'
)

$ErrorActionPreference = 'Stop'

function Test-Administrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Set-ReplicationBlock {
    param(
        [string]$Content,
        [string]$Name
    )

    if ($Content -match '(?m)^\s*replication:\s*$') {
        if ($Content -match '(?m)^\s*replSetName:\s*') {
            return [regex]::Replace($Content, '(?m)^(\s*replSetName:\s*).+$', "`$1$Name")
        }

        return [regex]::Replace($Content, '(?m)^\s*replication:\s*$', "replication:`r`n  replSetName: $Name")
    }

    if ($Content -match '(?m)^\s*#replication:\s*$') {
        return [regex]::Replace($Content, '(?m)^\s*#replication:\s*$', "replication:`r`n  replSetName: $Name")
    }

    return $Content.TrimEnd() + "`r`n`r`nreplication:`r`n  replSetName: $Name`r`n"
}

if (-not (Test-Administrator)) {
    throw 'Hay mo PowerShell voi quyen Administrator roi chay lai script nay.'
}

if (-not (Test-Path $ConfigPath)) {
    throw "Khong tim thay mongod.cfg tai $ConfigPath"
}

$helperScript = Join-Path $PSScriptRoot 'initiate-mongo-replica-set.js'
if (-not (Test-Path $helperScript)) {
    throw "Khong tim thay helper script tai $helperScript"
}

$configContent = Get-Content $ConfigPath -Raw
$updatedContent = Set-ReplicationBlock -Content $configContent -Name $ReplSetName

$backupPath = "$ConfigPath.bak"
if (-not (Test-Path $backupPath)) {
    Copy-Item $ConfigPath $backupPath
}

Set-Content -Path $ConfigPath -Value $updatedContent -Encoding ASCII
Restart-Service -Name $ServiceName -Force
Start-Sleep -Seconds 3

node $helperScript $ReplSetName $MemberHost

Write-Host "MongoDB local da duoc cau hinh replica set '$ReplSetName'."
