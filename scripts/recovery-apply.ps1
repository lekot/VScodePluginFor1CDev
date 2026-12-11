<#
.SYNOPSIS
Applies extracted recovery patches and finalizes their owned workspace.

.DESCRIPTION
Transient patch files are always removed in finally. The extractor's temporary
workspace is removed only after all patches apply and a caller-supplied validation
script block succeeds. Without validation, or after any failure, a report and the
recovery inputs remain as a checkpoint. Extractor output created with
-OutputDirectory is persistent and is never removed automatically. The separate
-FinalizeLegacy mode proves the original Git archive and WIP ZIP against their
sources, records a receipt, then removes only those two proven output directories.

Pass validation as trusted PowerShell supplied by the caller, never as data from
a session log or workspace manifest. Keep baseline archives and other recovery
copies inside the unique owned workspace so successful finalization can remove them.

.EXAMPLE
$workspace = (& .\scripts\recovery-extract.ps1 -RepositoryPath . -SessionLogDirectory $logDirectory) -replace '^WORKSPACE=', ''
& .\scripts\recovery-apply.ps1 -RepositoryPath . -WorkspaceDirectory $workspace -ValidationCommand { npm run compile }

& .\scripts\recovery-apply.ps1 -FinalizeLegacy -RepositoryPath . -BaselineCommit $baselineCommit `
  -BaselineDirectory .\recovery-baseline-2318 -WipArchive .\suite-reports\recovery-wip.zip `
  -WipDirectory .\recovery-wip-2318 -CompletedCommit $completedCommit -Targets $targets `
  -ValidationCommand { npm run compile }
#>
[CmdletBinding(DefaultParameterSetName = 'Apply')]
param(
    [Parameter(ParameterSetName = 'Apply')]
    [Parameter(Mandatory = $true, ParameterSetName = 'FinalizeLegacy')]
    [string]$RepositoryPath = (Split-Path -Parent $PSScriptRoot),
    [Parameter(Mandatory = $true, ParameterSetName = 'Apply')]
    [string]$WorkspaceDirectory,
    [Parameter(ParameterSetName = 'Apply')]
    [Parameter(Mandatory = $true, ParameterSetName = 'FinalizeLegacy')]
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
    [Parameter(ParameterSetName = 'Apply')]
    [ValidateRange(0, [int]::MaxValue)]
    [int]$Skip = 0,
    [Parameter(ParameterSetName = 'Apply')]
    [Parameter(Mandatory = $true, ParameterSetName = 'FinalizeLegacy')]
    [switch]$FinalizeLegacy,
    [Parameter(Mandatory = $true, ParameterSetName = 'FinalizeLegacy')]
    [string]$BaselineCommit,
    [Parameter(Mandatory = $true, ParameterSetName = 'FinalizeLegacy')]
    [string]$BaselineDirectory,
    [Parameter(Mandatory = $true, ParameterSetName = 'FinalizeLegacy')]
    [string]$WipArchive,
    [Parameter(Mandatory = $true, ParameterSetName = 'FinalizeLegacy')]
    [string]$WipDirectory,
    [Parameter(Mandatory = $true, ParameterSetName = 'FinalizeLegacy')]
    [string]$CompletedCommit,
    [Parameter(ParameterSetName = 'Apply')]
    [Parameter(Mandatory = $true, ParameterSetName = 'FinalizeLegacy')]
    [scriptblock]$ValidationCommand
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$markerName = '.1cviewer-recovery-workspace.json'
$reportName = 'recovery-apply-report.json'
$repository = [IO.Path]::GetFullPath($RepositoryPath)

function Test-PathEquals {
    param([string]$Left, [string]$Right)
    return [string]::Equals([IO.Path]::GetFullPath($Left), [IO.Path]::GetFullPath($Right), [StringComparison]::OrdinalIgnoreCase)
}

function Get-SafeRepositoryTarget {
    param(
        [Parameter(Mandatory = $true)][string]$Root,
        [Parameter(Mandatory = $true)][string]$RelativePath
    )

    $normalizedPath = $RelativePath.Replace('\', '/')
    if ([IO.Path]::IsPathRooted($RelativePath) -or $normalizedPath.Split('/') -contains '..') {
        throw "Recovery target must be a repository-relative path: $RelativePath"
    }
    $fullPath = [IO.Path]::GetFullPath((Join-Path $Root $normalizedPath.Replace('/', [IO.Path]::DirectorySeparatorChar)))
    $rootPath = [IO.Path]::GetFullPath($Root).TrimEnd([char[]]@([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar))
    $prefix = $rootPath + [IO.Path]::DirectorySeparatorChar
    if (-not $fullPath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Recovery target escaped the repository: $RelativePath"
    }
    return $fullPath
}

function Write-ApplyReport {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][hashtable]$Report
    )

    [IO.File]::WriteAllText(
        (Join-Path $Path $reportName),
        ($Report | ConvertTo-Json -Depth 6),
        [Text.UTF8Encoding]::new($false)
    )
}

function Assert-LegacyTargetsClean {
    param([Parameter(Mandatory = $true)][string[]]$TrackedTargets)

    $seenTargets = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($target in $TrackedTargets) {
        [void](Get-SafeRepositoryTarget -Root $repository -RelativePath $target)
        if (-not $seenTargets.Add($target)) {
            throw "Legacy finalization target is duplicated: $target"
        }
        & git -C $repository ls-files --error-unmatch -- $target 2>$null | Out-Null
        if ($LASTEXITCODE -ne 0) {
            throw "Legacy finalization target is not tracked: $target"
        }
        & git -C $repository diff --quiet -- $target
        if ($LASTEXITCODE -ne 0) {
            throw "Legacy finalization target has uncommitted worktree changes: $target"
        }
        & git -C $repository diff --cached --quiet -- $target
        if ($LASTEXITCODE -ne 0) {
            throw "Legacy finalization target has staged changes: $target"
        }
    }
}

function Assert-LegacyDirectorySafeForCleanup {
    param(
        [Parameter(Mandatory = $true)][string]$RepositoryRoot,
        [Parameter(Mandatory = $true)][string]$Candidate,
        [Parameter(Mandatory = $true)][string]$VerifiedPath,
        [Parameter(Mandatory = $true)][string]$ExpectedNamePattern
    )

    $path = [IO.Path]::GetFullPath($Candidate)
    if (-not (Test-Path -LiteralPath $path -PathType Container) -or
        -not (Test-PathEquals $path $VerifiedPath) -or
        -not (Test-PathEquals (Split-Path -Parent $path) $RepositoryRoot) -or
        (Split-Path -Leaf $path) -notmatch $ExpectedNamePattern) {
        throw "Legacy cleanup target no longer matches its verified direct child: $path"
    }

    $current = [IO.Path]::GetPathRoot($path)
    $relative = $path.Substring($current.Length)
    foreach ($component in $relative.Split([char[]]@([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar), [StringSplitOptions]::RemoveEmptyEntries)) {
        $current = Join-Path $current $component
        if ((Get-Item -Force -LiteralPath $current).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Legacy cleanup target path traverses a reparse point: $current"
        }
    }

    $pendingDirectories = [Collections.Generic.Stack[string]]::new()
    $pendingDirectories.Push($path)
    while ($pendingDirectories.Count -gt 0) {
        $directory = $pendingDirectories.Pop()
        foreach ($entry in [IO.Directory]::EnumerateFileSystemEntries($directory)) {
            $attributes = [IO.File]::GetAttributes($entry)
            if ($attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "Legacy cleanup target contains a reparse point: $entry"
            }
            if ($attributes -band [IO.FileAttributes]::Directory) {
                $pendingDirectories.Push($entry)
            }
        }
    }
}

function Assert-OwnedWorkspaceEnvelope {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)]$ExpectedMarker,
        [Parameter(Mandatory = $true)][string]$ExpectedRepository,
        [Parameter(Mandatory = $true)][bool]$PersistentOutput
    )

    if (-not (Test-Path -LiteralPath $Path -PathType Container) -or
        (Get-Item -Force -LiteralPath $Path).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Owned recovery workspace is missing or became a reparse point: $Path"
    }
    $current = [IO.Path]::GetPathRoot([IO.Path]::GetFullPath($Path))
    $relative = [IO.Path]::GetFullPath($Path).Substring($current.Length)
    foreach ($component in $relative.Split([char[]]@([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar), [StringSplitOptions]::RemoveEmptyEntries)) {
        $current = Join-Path $current $component
        if ((Get-Item -Force -LiteralPath $current).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Recovery workspace path traverses a reparse point: $current"
        }
    }

    $markerPath = Join-Path $Path $markerName
    if (-not (Test-Path -LiteralPath $markerPath -PathType Leaf) -or
        (Get-Item -Force -LiteralPath $markerPath).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Recovery workspace marker is missing or unsafe: $markerPath"
    }
    $currentMarker = Get-Content -LiteralPath $markerPath -Raw | ConvertFrom-Json -ErrorAction Stop
    if ($currentMarker.schemaVersion -ne 1 -or
        $currentMarker.producer -ne 'scripts/recovery-extract.ps1' -or
        $currentMarker.workspaceId -ne $ExpectedMarker.workspaceId -or
        -not (Test-PathEquals $currentMarker.workspacePath $Path) -or
        -not (Test-PathEquals $currentMarker.repositoryPath $ExpectedRepository) -or
        [bool]$currentMarker.persistent -ne $PersistentOutput) {
        throw "Recovery workspace ownership changed: $Path"
    }
    if (-not $PersistentOutput) {
        $expectedName = "1cviewer-recovery-$($ExpectedMarker.workspaceId)"
        $expectedParent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([char[]]@([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar))
        if (-not [string]::Equals((Split-Path -Leaf $Path), $expectedName, [StringComparison]::OrdinalIgnoreCase) -or
            -not (Test-PathEquals (Split-Path -Parent $Path) $expectedParent)) {
            throw "Temporary recovery workspace path no longer matches its ownership marker: $Path"
        }
    }
    $reportPath = Join-Path $Path $reportName
    if (Test-Path -LiteralPath $reportPath) {
        if (-not (Test-Path -LiteralPath $reportPath -PathType Leaf) -or
            (Get-Item -Force -LiteralPath $reportPath).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Recovery workspace report path is unsafe: $reportPath"
        }
    }
}

function Assert-OwnedWorkspaceTreeSafe {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)]$ExpectedMarker,
        [Parameter(Mandatory = $true)][string]$ExpectedRepository,
        [Parameter(Mandatory = $true)][bool]$PersistentOutput
    )

    Assert-OwnedWorkspaceEnvelope -Path $Path -ExpectedMarker $ExpectedMarker -ExpectedRepository $ExpectedRepository -PersistentOutput $PersistentOutput
    $pendingDirectories = [Collections.Generic.Stack[string]]::new()
    $pendingDirectories.Push($Path)
    $entryCount = 0
    while ($pendingDirectories.Count -gt 0) {
        $directory = $pendingDirectories.Pop()
        foreach ($entry in [IO.Directory]::EnumerateFileSystemEntries($directory)) {
            $entryCount++
            if ($entryCount -gt 10000) {
                throw "Recovery workspace exceeds the bounded cleanup scan limit: $Path"
            }
            $attributes = [IO.File]::GetAttributes($entry)
            if ($attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "Recovery workspace contains a reparse point; preserving the checkpoint: $entry"
            }
            if ($attributes -band [IO.FileAttributes]::Directory) {
                $pendingDirectories.Push($entry)
            }
        }
    }
}

function Write-LegacyFinalizationReceipt {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][System.Collections.IDictionary]$Receipt,
        [switch]$Replace
    )

    $directory = Split-Path -Parent $Path
    $temporaryPath = Join-Path $directory ('.recovery-finalization-' + [Guid]::NewGuid().ToString('N') + '.tmp')
    $temporaryCreated = $false
    try {
        $stream = [IO.File]::Open($temporaryPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        $temporaryCreated = $true
        $bytes = [Text.UTF8Encoding]::new($false).GetBytes(($Receipt | ConvertTo-Json -Depth 12))
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush($true)
        $stream.Dispose()
        if ($Replace) {
            if (-not (Test-Path -LiteralPath $Path -PathType Leaf) -or
                (Get-Item -Force -LiteralPath $Path).Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "The owned legacy finalization receipt cannot be updated: $Path"
            }
            $existingReceipt = Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json -ErrorAction Stop
            if ($existingReceipt.receiptId -ne $Receipt.receiptId) {
                throw "Refusing to overwrite a different legacy finalization receipt: $Path"
            }
            [IO.File]::Move($temporaryPath, $Path, $true)
        } else {
            [IO.File]::Move($temporaryPath, $Path)
        }
    } finally {
        if ($null -ne $stream) { $stream.Dispose() }
        if ($temporaryCreated -and (Test-Path -LiteralPath $temporaryPath -PathType Leaf) -and
            -not ((Get-Item -Force -LiteralPath $temporaryPath).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            Remove-Item -LiteralPath $temporaryPath -Force
        }
    }
}

function Invoke-LegacyFinalization {
    param(
        [Parameter(Mandatory = $true)][string]$BaselineCommit,
        [Parameter(Mandatory = $true)][string]$BaselineDirectory,
        [Parameter(Mandatory = $true)][string]$SourceWipArchive,
        [Parameter(Mandatory = $true)][string]$WipDirectory,
        [Parameter(Mandatory = $true)][string]$CompletedCommit,
        [Parameter(Mandatory = $true)][string[]]$TrackedTargets,
        [Parameter(Mandatory = $true)][scriptblock]$TrustedValidationCommand
    )

    $head = (& git -C $repository rev-parse --verify --quiet --end-of-options 'HEAD^{commit}' 2>$null)
    if ($LASTEXITCODE -ne 0 -or $CompletedCommit -notmatch '^(?:[0-9a-f]{40}|[0-9a-f]{64})$') {
        throw 'CompletedCommit and HEAD must be full Git commit identifiers.'
    }
    if (-not [string]::Equals($head.Trim(), $CompletedCommit, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Current HEAD '$($head.Trim())' does not match CompletedCommit '$CompletedCommit'."
    }
    if (-not (Test-Path -LiteralPath $BaselineDirectory -PathType Container) -or
        -not (Test-Path -LiteralPath $WipDirectory -PathType Container)) {
        throw 'Legacy recovery outputs are missing; they may already be finalized. No cleanup was attempted.'
    }

    Assert-LegacyTargetsClean -TrackedTargets $TrackedTargets
    $previousLastExitCodeVariable = Get-Variable -Name LASTEXITCODE -Scope Global -ErrorAction SilentlyContinue
    $hadPreviousLastExitCode = $null -ne $previousLastExitCodeVariable
    if ($hadPreviousLastExitCode) { $previousLastExitCode = $previousLastExitCodeVariable.Value }
    $global:LASTEXITCODE = 0
    try {
        & $TrustedValidationCommand
        $validationCommandSucceeded = $?
        if (-not $validationCommandSucceeded -or $global:LASTEXITCODE -ne 0) {
            throw 'Trusted validation command failed; legacy outputs were preserved.'
        }
    } finally {
        if ($hadPreviousLastExitCode) {
            $global:LASTEXITCODE = $previousLastExitCode
        } else {
            Remove-Variable -Name LASTEXITCODE -Scope Global -ErrorAction SilentlyContinue
        }
    }

    Assert-LegacyTargetsClean -TrackedTargets $TrackedTargets
    $headAfterValidation = (& git -C $repository rev-parse --verify --quiet --end-of-options 'HEAD^{commit}' 2>$null)
    if ($LASTEXITCODE -ne 0 -or -not [string]::Equals($headAfterValidation.Trim(), $CompletedCommit, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Trusted validation changed HEAD; legacy outputs were preserved.'
    }
    $verifierPath = Join-Path $PSScriptRoot 'recovery-legacy-proof.cjs'
    if (-not (Test-Path -LiteralPath $verifierPath -PathType Leaf)) {
        throw "Legacy recovery verifier is missing: $verifierPath"
    }
    $proofOutput = & node $verifierPath `
        '--repositoryRoot' $repository `
        '--baselineCommit' $BaselineCommit `
        '--baselineDirectory' $BaselineDirectory `
        '--wipArchive' $SourceWipArchive `
        '--wipDirectory' $WipDirectory
    if ($LASTEXITCODE -ne 0) {
        throw "Legacy recovery provenance proof failed: $($proofOutput -join ' ')"
    }
    try {
        $proof = ($proofOutput -join "`n") | ConvertFrom-Json -ErrorAction Stop
    } catch {
        throw "Legacy recovery verifier did not return a JSON receipt: $($_.Exception.Message)"
    }
    if ($proof.verified -ne $true -or
        -not (Test-PathEquals $proof.targets.repositoryRoot $repository) -or
        -not [string]::Equals($proof.targets.baselineCommit, $BaselineCommit, [StringComparison]::OrdinalIgnoreCase) -or
        -not (Test-PathEquals $proof.targets.baselineDirectory $BaselineDirectory) -or
        -not (Test-PathEquals $proof.targets.wipArchive $SourceWipArchive) -or
        -not (Test-PathEquals $proof.targets.wipDirectory $WipDirectory)) {
        throw 'Legacy recovery verifier receipt does not prove the exact requested source paths.'
    }

    $runId = [Guid]::NewGuid().ToString('N')
    $reportsDirectory = Join-Path $repository 'suite-reports'
    if (Test-Path -LiteralPath $reportsDirectory -PathType Leaf) {
        throw "Cannot create legacy finalization receipt because suite-reports is a file: $reportsDirectory"
    }
    if (-not (Test-Path -LiteralPath $reportsDirectory -PathType Container)) {
        New-Item -ItemType Directory -Path $reportsDirectory -ErrorAction Stop | Out-Null
    }
    if ((Get-Item -Force -LiteralPath $reportsDirectory).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Legacy finalization receipt directory cannot be a reparse point: $reportsDirectory"
    }
    $receiptPath = Join-Path $reportsDirectory "recovery-finalization-$CompletedCommit-$runId.json"
    $receipt = [ordered]@{
        schemaVersion = 1
        receiptId = $runId
        status = 'verified-pending-cleanup'
        verified = $true
        completedCommit = $CompletedCommit
        targets = @($TrackedTargets)
        validation = @{ status = 'passed' }
        proof = $proof
        cleanup = [ordered]@{
            baselineDirectory = @{ path = $proof.targets.baselineDirectory; status = 'pending' }
            wipDirectory = @{ path = $proof.targets.wipDirectory; status = 'pending' }
        }
        createdAt = [DateTime]::UtcNow.ToString('o')
    }
    Write-LegacyFinalizationReceipt -Path $receiptPath -Receipt $receipt

    $cleanupTargets = @(
        @{ Name = 'baselineDirectory'; Path = $proof.targets.baselineDirectory; Candidate = $BaselineDirectory; Pattern = '^recovery-baseline-\d+$' },
        @{ Name = 'wipDirectory'; Path = $proof.targets.wipDirectory; Candidate = $WipDirectory; Pattern = '^recovery-wip-\d+$' }
    )
    foreach ($cleanupTarget in $cleanupTargets) {
        $deletionStarted = $false
        try {
            Assert-LegacyDirectorySafeForCleanup `
                -RepositoryRoot $repository `
                -Candidate $cleanupTarget.Candidate `
                -VerifiedPath $cleanupTarget.Path `
                -ExpectedNamePattern $cleanupTarget.Pattern
            $deletionStarted = $true
            Remove-Item -LiteralPath $cleanupTarget.Path -Recurse -Force -ErrorAction Stop
            if (Test-Path -LiteralPath $cleanupTarget.Path) {
                throw "Verified legacy directory remains after cleanup: $($cleanupTarget.Path)"
            }
            $receipt.cleanup[$cleanupTarget.Name].status = 'removed'
            $receipt.status = 'partial'
            Write-LegacyFinalizationReceipt -Path $receiptPath -Receipt $receipt -Replace
        } catch {
            if (-not $deletionStarted) {
                $receipt.cleanup[$cleanupTarget.Name].status = 'preserved'
            } elseif (Test-Path -LiteralPath $cleanupTarget.Path) {
                $receipt.cleanup[$cleanupTarget.Name].status = 'partial-or-present'
            } else {
                $receipt.cleanup[$cleanupTarget.Name].status = 'removed'
            }
            $receipt.status = 'partial-failure'
            $receipt.error = $_.Exception.Message
            try {
                Write-LegacyFinalizationReceipt -Path $receiptPath -Receipt $receipt -Replace
            } catch {
                $receipt.error += " Receipt update failed: $($_.Exception.Message)"
            }
            throw "Legacy finalization stopped: $($receipt.error). Receipt: $receiptPath"
        }
    }

    $receipt.status = 'complete'
    Write-LegacyFinalizationReceipt -Path $receiptPath -Receipt $receipt -Replace
    Write-Output "RECEIPT=$receiptPath"
}

if ($PSCmdlet.ParameterSetName -eq 'FinalizeLegacy') {
    $requiredLegacyParameters = @(
        'RepositoryPath', 'BaselineCommit', 'BaselineDirectory', 'WipArchive', 'WipDirectory',
        'CompletedCommit', 'Targets', 'ValidationCommand'
    )
    $missingLegacyParameters = @($requiredLegacyParameters | Where-Object { -not $PSBoundParameters.ContainsKey($_) })
    if ($missingLegacyParameters.Count -gt 0) {
        throw "FinalizeLegacy requires explicit parameters: $($missingLegacyParameters -join ', ')"
    }
    if (-not (Test-Path -LiteralPath $repository -PathType Container)) {
        throw "Repository directory does not exist: $repository"
    }
    $repositoryRoot = (& git -C $repository rev-parse --show-toplevel 2>$null)
    if ($LASTEXITCODE -ne 0 -or -not (Test-PathEquals $repositoryRoot.Trim() $repository)) {
        throw "RepositoryPath must be the root of a Git repository: $repository"
    }
    Invoke-LegacyFinalization `
        -BaselineCommit $BaselineCommit `
        -BaselineDirectory $BaselineDirectory `
        -SourceWipArchive $WipArchive `
        -WipDirectory $WipDirectory `
        -CompletedCommit $CompletedCommit `
        -TrackedTargets $Targets `
        -TrustedValidationCommand $ValidationCommand
    return
}

if (-not (Test-Path -LiteralPath $repository -PathType Container)) {
    throw "Repository directory does not exist: $repository"
}
$workspace = [IO.Path]::GetFullPath($WorkspaceDirectory)
if (-not (Test-Path -LiteralPath $workspace -PathType Container)) {
    throw "Recovery workspace does not exist: $workspace"
}
if ((Get-Item -Force -LiteralPath $workspace).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw "Recovery workspace cannot be a reparse point: $workspace"
}

$markerPath = Join-Path $workspace $markerName
if (-not (Test-Path -LiteralPath $markerPath -PathType Leaf)) {
    throw "Recovery workspace is not owned by recovery-extract.ps1: $workspace"
}
if ((Get-Item -Force -LiteralPath $markerPath).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw "Recovery workspace marker cannot be a reparse point: $markerPath"
}
$marker = Get-Content -LiteralPath $markerPath -Raw | ConvertFrom-Json -ErrorAction Stop
if ($marker.schemaVersion -ne 1 -or $marker.producer -ne 'scripts/recovery-extract.ps1') {
    throw "Unsupported recovery workspace marker: $markerPath"
}
if ($marker.workspaceId -notmatch '^[0-9a-f]{32}$' -or -not (Test-PathEquals $marker.workspacePath $workspace)) {
    throw "Recovery workspace marker does not match its directory: $workspace"
}
if (-not (Test-PathEquals $marker.repositoryPath $repository)) {
    throw "Recovery workspace belongs to a different repository: $($marker.repositoryPath)"
}

$persistent = [bool]$marker.persistent
if (-not $persistent) {
    $expectedName = "1cviewer-recovery-$($marker.workspaceId)"
    $expectedParent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([char[]]@([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar))
    if (-not [string]::Equals((Split-Path -Leaf $workspace), $expectedName, [StringComparison]::OrdinalIgnoreCase) -or
        -not (Test-PathEquals (Split-Path -Parent $workspace) $expectedParent)) {
        throw "Temporary recovery workspace path does not match its ownership marker: $workspace"
    }
}

$repositoryRoot = (& git -C $repository rev-parse --show-toplevel 2>$null)
if ($LASTEXITCODE -ne 0 -or -not (Test-PathEquals $repositoryRoot.Trim() $repository)) {
    throw "RepositoryPath must be the root of a Git repository: $repository"
}

$diffDirectory = Join-Path $workspace 'unified-diffs'
if (-not (Test-Path -LiteralPath $diffDirectory -PathType Container)) {
    throw "Recovery workspace has no unified-diffs directory: $diffDirectory"
}

$scratchPaths = [Collections.Generic.List[string]]::new()
$appliedPatchCount = 0
$applySucceeded = $false
$validationSucceeded = $false
$failure = $null
$cleanupFailures = [Collections.Generic.List[string]]::new()
$startTime = [DateTime]::UtcNow

try {
    foreach ($target in $Targets) {
        [void](Get-SafeRepositoryTarget -Root $repository -RelativePath $target)
        $safeTarget = $target.Replace('/', '__').Replace('\', '__')
        $escapedTarget = [regex]::Escape($safeTarget)
        $numberedPatches = @(
            Get-ChildItem -LiteralPath $diffDirectory -File | ForEach-Object {
                $match = [regex]::Match($_.Name, ('^' + $escapedTarget + '\.(\d+)\.patch$'))
                if ($match.Success) {
                    [pscustomobject]@{ File = $_; Index = [int]$match.Groups[1].Value }
                }
            } | Sort-Object Index
        )

        foreach ($entry in $numberedPatches) {
            if ($entry.Index -le $Skip -or $entry.File.Length -eq 0) {
                continue
            }

            $diff = Get-Content -LiteralPath $entry.File.FullName -Raw
            $wrapped = "diff --git a/$target b/$target`n--- a/$target`n+++ b/$target`n$diff"
            $scratch = Join-Path $workspace ('.recovery-apply-' + [Guid]::NewGuid().ToString('N') + '.patch')
            $scratchPaths.Add($scratch)
            [IO.File]::WriteAllText($scratch, $wrapped, [Text.UTF8Encoding]::new($false))

            & git -C $repository apply --whitespace=nowarn --recount $scratch
            if ($LASTEXITCODE -ne 0) {
                throw "Failed to apply recovery patch $($entry.File.Name) (git exit $LASTEXITCODE)."
            }
            $appliedPatchCount++
        }
    }

    if ($appliedPatchCount -eq 0) {
        throw 'No non-empty recovery patches matched the requested targets and skip count.'
    }
    $applySucceeded = $true

    if ($null -ne $ValidationCommand) {
        $lastExitCodeVariable = Get-Variable -Name LASTEXITCODE -Scope Global -ErrorAction SilentlyContinue
        $hadPreviousLastExitCode = $null -ne $lastExitCodeVariable
        if ($hadPreviousLastExitCode) {
            $previousLastExitCode = $lastExitCodeVariable.Value
        }
        $global:LASTEXITCODE = 0
        try {
            & $ValidationCommand
            $validationCommandSucceeded = $?
            if (-not $validationCommandSucceeded) {
                throw 'Recovery validation command failed.'
            }
            if ($global:LASTEXITCODE -ne 0) {
                throw "Recovery validation command exited with code $global:LASTEXITCODE."
            }
            $validationSucceeded = $true
        } finally {
            if ($hadPreviousLastExitCode) {
                $global:LASTEXITCODE = $previousLastExitCode
            } else {
                Remove-Variable -Name LASTEXITCODE -Scope Global -ErrorAction SilentlyContinue
            }
        }
    }
} catch {
    $failure = $_
} finally {
    $workspaceEnvelopeSafe = $false
    $workspaceTreeSafe = $false
    try {
        Assert-OwnedWorkspaceEnvelope -Path $workspace -ExpectedMarker $marker -ExpectedRepository $repository -PersistentOutput $persistent
        $workspaceEnvelopeSafe = $true
    } catch {
        $cleanupFailures.Add("workspace ownership :: $($_.Exception.Message)")
    }

    foreach ($scratch in $scratchPaths) {
        try {
            if (-not $workspaceEnvelopeSafe -or -not (Test-PathEquals (Split-Path -Parent $scratch) $workspace)) {
                throw 'Workspace ownership could not be revalidated; transient patch was left in the preserved checkpoint.'
            }
            if (Test-Path -LiteralPath $scratch -PathType Leaf) {
                if ((Get-Item -Force -LiteralPath $scratch).Attributes -band [IO.FileAttributes]::ReparsePoint) {
                    throw "Transient patch became a reparse point: $scratch"
                }
                Remove-Item -LiteralPath $scratch -Force
            }
        } catch {
            $cleanupFailures.Add("$scratch :: $($_.Exception.Message)")
        }
    }

    try {
        Assert-OwnedWorkspaceTreeSafe -Path $workspace -ExpectedMarker $marker -ExpectedRepository $repository -PersistentOutput $persistent
        $workspaceTreeSafe = $true
    } catch {
        $cleanupFailures.Add("workspace tree :: $($_.Exception.Message)")
    }

    if ($cleanupFailures.Count -eq 0 -and $applySucceeded -and $validationSucceeded -and -not $persistent) {
        try {
            Assert-OwnedWorkspaceTreeSafe -Path $workspace -ExpectedMarker $marker -ExpectedRepository $repository -PersistentOutput $persistent
            Remove-Item -LiteralPath $workspace -Recurse -Force
            $workspaceTreeSafe = $false
        } catch {
            $cleanupFailures.Add("workspace :: $($_.Exception.Message)")
        }
    }

    $reportStatus = if ($failure) {
        if ($applySucceeded) { 'validation-failed' } else { 'apply-failed' }
    } elseif ($cleanupFailures.Count -gt 0) {
        'cleanup-failed'
    } elseif ($validationSucceeded) {
        'validated'
    } else {
        'applied-unvalidated'
    }

    $report = @{
        schemaVersion = 1
        status = $reportStatus
        repositoryPath = $repository
        workspacePath = $workspace
        appliedPatchCount = $appliedPatchCount
        validationProvided = ($null -ne $ValidationCommand)
        validationSucceeded = $validationSucceeded
        persistentOutput = $persistent
        temporaryPatchFilesRemoved = ($cleanupFailures.Count -eq 0)
        cleanupFailures = @($cleanupFailures)
        error = if ($failure) { $failure.Exception.Message } else { $null }
        startedAt = $startTime.ToString('o')
        finishedAt = [DateTime]::UtcNow.ToString('o')
    }

    if ($persistent -or -not $validationSucceeded -or $failure -or $cleanupFailures.Count -gt 0) {
        if ($workspaceTreeSafe) {
            try {
                Assert-OwnedWorkspaceEnvelope -Path $workspace -ExpectedMarker $marker -ExpectedRepository $repository -PersistentOutput $persistent
                Write-ApplyReport -Path $workspace -Report $report
            } catch {
                $cleanupFailures.Add("report :: $($_.Exception.Message)")
                if (-not $failure) {
                    $failure = $_
                }
            }
        } else {
            [Console]::Error.WriteLine("Workspace report was not written because ownership/path integrity could not be revalidated: $workspace")
        }
    }
}

if ($failure -or $cleanupFailures.Count -gt 0) {
    $messages = @()
    if ($failure) { $messages += $failure.Exception.Message }
    if ($cleanupFailures.Count -gt 0) { $messages += $cleanupFailures }
    $checkpointState = if (Test-Path -LiteralPath $workspace -PathType Container) { "checkpoint at '$workspace'" } else { 'workspace no longer exists' }
    [Console]::Error.WriteLine("Recovery apply failed; $checkpointState. " + ($messages -join ' | '))
    exit 1
}

if ($persistent) {
    Write-Output "PERSISTENT_OUTPUT=$workspace"
} elseif ($validationSucceeded) {
    Write-Output "CLEANED_WORKSPACE=$workspace"
} else {
    Write-Output "CHECKPOINT=$workspace"
    Write-Warning 'Patches applied, but no validation command was supplied; checkpoint was retained.'
}
