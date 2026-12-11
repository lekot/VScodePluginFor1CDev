<#
.SYNOPSIS
Extracts recovery content and unified diffs from JSONL session logs.

.DESCRIPTION
The default output is a fresh, owned workspace under the operating system's
temporary directory. Pass that workspace to recovery-apply.ps1. An explicit
-OutputDirectory creates persistent output which is never removed automatically.

Keep baseline archives and other recovery copies inside this workspace so a
verified apply and validation can remove them with the rest of the staging.

.EXAMPLE
$workspace = (& .\scripts\recovery-extract.ps1 -RepositoryPath . -SessionLogDirectory $logDirectory) -replace '^WORKSPACE=', ''
& .\scripts\recovery-apply.ps1 -RepositoryPath . -WorkspaceDirectory $workspace -ValidationCommand { npm run compile }
#>
[CmdletBinding()]
param(
    [string]$RepositoryPath = (Split-Path -Parent $PSScriptRoot),
    [Parameter(Mandatory = $true)]
    [string]$SessionLogDirectory,
    [string[]]$Targets = @(
        'src/compareMerge/configurationRootPropertiesMaterializer.ts',
        'src/compareMerge/configurationRootPropertiesProjection.ts',
        'src/compareMerge/linkedDesignerMaterializer.ts',
        'src/compareMerge/extensions/extensionRootPropertiesProjection.ts',
        'src/compareMerge/extensions/extensionRootPropertiesMaterializer.ts',
        'src/compareMerge/extensions/extensionSemanticProjection.ts',
        'src/compareMerge/extensions/extensionMaterializer.ts',
        'src/compareMerge/extensions/extensionCompare.ts',
        'test/suite/compareMerge/configurationCompareService.test.ts'
    ),
    [string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$markerName = '.1cviewer-recovery-workspace.json'
$defaultRepositoryPath = [IO.Path]::GetFullPath($RepositoryPath)
$sessionDirectory = [IO.Path]::GetFullPath($SessionLogDirectory)

function Get-SafeWorkspacePath {
    param(
        [Parameter(Mandatory = $true)][string]$Workspace,
        [Parameter(Mandatory = $true)][string]$RelativePath
    )

    $normalizedPath = $RelativePath.Replace('\', '/')
    if ([IO.Path]::IsPathRooted($RelativePath) -or $normalizedPath.Split('/') -contains '..') {
        throw "Recovery target must be a repository-relative path: $RelativePath"
    }
    $fullPath = [IO.Path]::GetFullPath((Join-Path $Workspace $normalizedPath.Replace('/', [IO.Path]::DirectorySeparatorChar)))
    $root = [IO.Path]::GetFullPath($Workspace).TrimEnd([char[]]@([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar))
    $prefix = $root + [IO.Path]::DirectorySeparatorChar
    if (-not $fullPath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Recovery target escaped its workspace: $RelativePath"
    }
    return $fullPath
}

if (-not (Test-Path -LiteralPath $defaultRepositoryPath -PathType Container)) {
    throw "Repository directory does not exist: $defaultRepositoryPath"
}
if (-not (Test-Path -LiteralPath $sessionDirectory -PathType Container)) {
    throw "Session log directory does not exist: $sessionDirectory"
}

$latest = @{}
$diffs = @{}
$logFiles = @(Get-ChildItem -LiteralPath $sessionDirectory -Filter '*.jsonl' -File | Sort-Object FullName)
if ($logFiles.Count -eq 0) {
    throw "No JSONL session logs found in: $sessionDirectory"
}

foreach ($logFile in $logFiles) {
    $stream = [IO.File]::Open($logFile.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
    $reader = [IO.StreamReader]::new($stream)
    try {
        while (($line = $reader.ReadLine()) -ne $null) {
            try {
                $record = $line | ConvertFrom-Json -ErrorAction Stop
            } catch {
                continue
            }

            $changes = $record.payload.item.changes
            if ($null -eq $changes) {
                continue
            }

            foreach ($property in $changes.PSObject.Properties) {
                $normalized = $property.Name.Replace('\', '/')
                foreach ($target in $Targets) {
                    if ($normalized.EndsWith('/' + $target, [StringComparison]::OrdinalIgnoreCase)) {
                        if ($property.Value.content) {
                            $latest[$target] = $property.Value.content
                        }
                        if ($property.Value.unified_diff) {
                            if ($diffs.ContainsKey($target)) {
                                $diffs[$target] = @($diffs[$target]) + $property.Value.unified_diff
                            } else {
                                $diffs[$target] = @($property.Value.unified_diff)
                            }
                        }
                    }
                }
            }
        }
    } finally {
        $reader.Dispose()
        $stream.Dispose()
    }
}

$workspaceId = [Guid]::NewGuid().ToString('N')
$isPersistent = -not [string]::IsNullOrWhiteSpace($OutputDirectory)
if ($isPersistent) {
    $workspace = [IO.Path]::GetFullPath($OutputDirectory)
    if (Test-Path -LiteralPath $workspace) {
        throw "Output directory already exists; refusing to adopt it: $workspace"
    }
} else {
    $workspace = Join-Path ([IO.Path]::GetTempPath()) ("1cviewer-recovery-$workspaceId")
}

$workspaceCreated = $false
try {
    New-Item -ItemType Directory -Path $workspace -ErrorAction Stop | Out-Null
    $workspaceCreated = $true
    $marker = [ordered]@{
        schemaVersion = 1
        workspaceId = $workspaceId
        workspacePath = $workspace
        repositoryPath = $defaultRepositoryPath
        producer = 'scripts/recovery-extract.ps1'
        persistent = $isPersistent
        createdAt = [DateTime]::UtcNow.ToString('o')
    }
    [IO.File]::WriteAllText(
        (Join-Path $workspace $markerName),
        ($marker | ConvertTo-Json -Depth 4),
        [Text.UTF8Encoding]::new($false)
    )

    foreach ($target in $Targets) {
        if ($latest.ContainsKey($target)) {
            $destination = Get-SafeWorkspacePath -Workspace $workspace -RelativePath $target
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
            [IO.File]::WriteAllText($destination, $latest[$target], [Text.UTF8Encoding]::new($false))
            Write-Host "$target $($latest[$target].Length)"
        }
    }

    $diffDirectory = Join-Path $workspace 'unified-diffs'
    foreach ($target in $Targets) {
        if (-not $diffs.ContainsKey($target)) {
            continue
        }
        $safeTarget = $target.Replace('/', '__').Replace('\', '__')
        $index = 0
        foreach ($diff in $diffs[$target]) {
            $index++
            $destination = Join-Path $diffDirectory ($safeTarget + ".$index.patch")
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
            [IO.File]::WriteAllText($destination, $diff, [Text.UTF8Encoding]::new($false))
        }
    }

    Write-Output "WORKSPACE=$workspace"
} catch {
    if ($workspaceCreated -and -not $isPersistent) {
        try {
            $expectedWorkspace = Join-Path ([IO.Path]::GetTempPath()) ("1cviewer-recovery-$workspaceId")
            if ([IO.Path]::GetFullPath($workspace) -eq [IO.Path]::GetFullPath($expectedWorkspace)) {
                Remove-Item -LiteralPath $workspace -Recurse -Force
            }
        } catch {
            Write-Warning "Could not remove failed extraction workspace '$workspace': $($_.Exception.Message)"
        }
    }
    throw
}
