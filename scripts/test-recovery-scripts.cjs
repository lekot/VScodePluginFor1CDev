'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT_DIRECTORY = __dirname;
const EXTRACT_SCRIPT = path.join(SCRIPT_DIRECTORY, 'recovery-extract.ps1');
const APPLY_SCRIPT = path.join(SCRIPT_DIRECTORY, 'recovery-apply.ps1');
const POWERSHELL = process.env.PWSH_EXE || 'pwsh';
const TARGET = 'src/recovery-fixture.txt';
const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), '1cviewer-recovery-script-tests-'));
const OWNED_WORKSPACES = new Set();

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: TEST_ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
    ...options,
  });
  if (result.error) throw result.error;
  return result;
}

function psQuote(value) {
  return `'${String(value).replace(/'/gu, "''")}'`;
}

function runPowerShellCommand(command) {
  return run(POWERSHELL, ['-NoProfile', '-Command', command]);
}

function assertCommandSucceeded(result, description) {
  assert.equal(result.status, 0, `${description} failed:\n${result.stdout || ''}\n${result.stderr || ''}`);
}

function createFixture(name) {
  const directory = path.join(TEST_ROOT, name);
  const repo = path.join(directory, 'repo');
  const logs = path.join(directory, 'logs');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(logs, { recursive: true });

  const targetPath = path.join(repo, TARGET.replaceAll('/', path.sep));
  fs.writeFileSync(targetPath, 'before\n');
  const unrelatedDirectory = path.join(repo, 'caller-owned');
  fs.mkdirSync(unrelatedDirectory);
  fs.writeFileSync(path.join(unrelatedDirectory, 'keep.txt'), 'keep me\n');

  assertCommandSucceeded(run('git', ['init', '-q', repo]), `git init (${name})`);
  assertCommandSucceeded(run('git', ['-C', repo, 'config', 'user.name', 'Recovery Fixture']), `git config name (${name})`);
  assertCommandSucceeded(run('git', ['-C', repo, 'config', 'user.email', 'recovery-fixture@example.invalid']), `git config email (${name})`);
  assertCommandSucceeded(run('git', ['-C', repo, 'add', TARGET, 'caller-owned/keep.txt']), `git add (${name})`);
  assertCommandSucceeded(run('git', ['-C', repo, 'commit', '-qm', 'fixture baseline']), `git commit (${name})`);

  const sessionRecord = {
    payload: {
      item: {
        changes: {
          [`/synthetic/session/${TARGET}`]: {
            content: 'after\n',
            unified_diff: '@@ -1 +1 @@\n-before\n+after\n',
          },
        },
      },
    },
  };
  fs.writeFileSync(path.join(logs, 'session.jsonl'), `${JSON.stringify(sessionRecord)}\n`);

  const preexistingDirectory = path.join(directory, 'preexisting-output');
  fs.mkdirSync(preexistingDirectory);
  fs.writeFileSync(path.join(preexistingDirectory, 'leave-alone.txt'), 'unrelated\n');

  return { directory, repo, logs, targetPath, unrelatedDirectory, preexistingDirectory };
}

function createLegacyFixture(name) {
  const fixture = createFixture(name);
  fixture.baselineCommit = run('git', ['-C', fixture.repo, 'rev-parse', 'HEAD']).stdout.trim();
  fixture.baselineDirectory = path.join(fixture.repo, 'recovery-baseline-1234');
  fs.mkdirSync(path.join(fixture.baselineDirectory, 'src'), { recursive: true });
  fs.mkdirSync(path.join(fixture.baselineDirectory, 'caller-owned'), { recursive: true });
  fs.writeFileSync(path.join(fixture.baselineDirectory, TARGET.replaceAll('/', path.sep)), 'before\n');
  fs.writeFileSync(path.join(fixture.baselineDirectory, 'caller-owned', 'keep.txt'), 'keep me\n');

  fixture.wipDirectory = path.join(fixture.repo, 'recovery-wip-1234');
  fs.mkdirSync(fixture.wipDirectory);
  fs.writeFileSync(path.join(fixture.wipDirectory, 'notes.txt'), 'recovered WIP source\n');
  fixture.wipArchive = path.join(fixture.repo, `recovery-wip-source-${name}.zip`);
  const zipCommand = [
    '[System.IO.Compression.ZipFile]::CreateFromDirectory(',
    psQuote(fixture.wipDirectory),
    ', ',
    psQuote(fixture.wipArchive),
    ', [System.IO.Compression.CompressionLevel]::Optimal, $false)',
  ].join('');
  assertCommandSucceeded(runPowerShellCommand(zipCommand), `create WIP source ZIP (${name})`);

  fs.writeFileSync(fixture.targetPath, 'after\n');
  assertCommandSucceeded(run('git', ['-C', fixture.repo, 'add', TARGET]), `stage completed recovery (${name})`);
  assertCommandSucceeded(run('git', ['-C', fixture.repo, 'commit', '-qm', 'completed recovery']), `commit completed recovery (${name})`);
  fixture.completedCommit = run('git', ['-C', fixture.repo, 'rev-parse', 'HEAD']).stdout.trim();
  return fixture;
}

function runExtract(fixture, outputDirectory) {
  const args = [
    '-NoProfile',
    '-File',
    EXTRACT_SCRIPT,
    '-RepositoryPath',
    fixture.repo,
    '-SessionLogDirectory',
    fixture.logs,
    '-Targets',
    TARGET,
  ];
  if (outputDirectory) args.push('-OutputDirectory', outputDirectory);
  const result = run(POWERSHELL, args);
  assertCommandSucceeded(result, 'recovery extraction');
  const match = result.stdout.match(/WORKSPACE=(.+)\r?\n/u);
  assert.ok(match, `Extractor did not return its workspace path:\n${result.stdout}`);
  const workspace = match[1].trim();
  OWNED_WORKSPACES.add(workspace);
  return workspace;
}

function runApply(fixture, workspace, validationScript) {
  const command = [
    '&',
    psQuote(APPLY_SCRIPT),
    '-RepositoryPath',
    psQuote(fixture.repo),
    '-WorkspaceDirectory',
    psQuote(workspace),
    '-Targets',
    psQuote(TARGET),
  ];
  if (validationScript) {
    command.push('-ValidationCommand', `{ & ${psQuote(validationScript)} }`);
  }
  return runPowerShellCommand(command.join(' '));
}

function runLegacyFinalize(fixture, validationScript) {
  const command = [
    '&',
    psQuote(APPLY_SCRIPT),
    '-FinalizeLegacy',
    '-RepositoryPath',
    psQuote(fixture.repo),
    '-BaselineCommit',
    psQuote(fixture.baselineCommit),
    '-BaselineDirectory',
    psQuote(fixture.baselineDirectory),
    '-WipArchive',
    psQuote(fixture.wipArchive),
    '-WipDirectory',
    psQuote(fixture.wipDirectory),
    '-CompletedCommit',
    psQuote(fixture.completedCommit),
    '-Targets',
    psQuote(TARGET),
    '-ValidationCommand',
    `{ & ${psQuote(validationScript)} }`,
  ];
  return runPowerShellCommand(command.join(' '));
}

function writeValidationScript(directory, content) {
  const scriptPath = path.join(directory, 'validate.ps1');
  fs.writeFileSync(scriptPath, content);
  return scriptPath;
}

function listApplyScratch(workspace) {
  return fs.readdirSync(workspace).filter((name) => name.startsWith('.recovery-apply-') && name.endsWith('.patch'));
}

function readReport(workspace) {
  return JSON.parse(fs.readFileSync(path.join(workspace, 'recovery-apply-report.json'), 'utf8'));
}

function testValidatedSuccessRemovesOnlyOwnedStaging() {
  const fixture = createFixture('validated-success');
  const workspace = runExtract(fixture);
  assert.ok(
    fs.existsSync(path.join(workspace, 'unified-diffs', 'src__recovery-fixture.txt.1.patch')),
    `Expected extracted patch in ${workspace}.`
  );
  const validator = writeValidationScript(
    fixture.directory,
    `if ((Get-Content -LiteralPath ${psQuote(fixture.targetPath)} -Raw).Trim() -cne 'after') { throw 'fixture content validation failed' }\n`
  );

  const result = runApply(fixture, workspace, validator);
  assertCommandSucceeded(result, 'validated recovery apply');
  assert.ok(!fs.existsSync(workspace), 'A validated success must remove its own temporary workspace.');
  assert.equal(fs.readFileSync(fixture.targetPath, 'utf8'), 'after\n');
  assert.deepEqual(run('git', ['-C', fixture.repo, 'diff', '--name-only']).stdout.trim().split(/\r?\n/u), [TARGET]);
  assert.equal(fs.readFileSync(path.join(fixture.unrelatedDirectory, 'keep.txt'), 'utf8'), 'keep me\n');
  assert.equal(fs.readFileSync(path.join(fixture.preexistingDirectory, 'leave-alone.txt'), 'utf8'), 'unrelated\n');
}

function testApplyFailureRemovesScratchAndPreservesCheckpoint() {
  const fixture = createFixture('apply-failure');
  const workspace = runExtract(fixture);
  fs.writeFileSync(fixture.targetPath, 'divergent\n');

  const result = runApply(fixture, workspace);
  assert.notEqual(result.status, 0, `A non-applicable patch should fail:\n${result.stdout}\n${result.stderr}`);
  assert.ok(fs.existsSync(workspace), 'An apply failure must preserve its recovery checkpoint.');
  assert.deepEqual(listApplyScratch(workspace), [], 'Transient patch files must be removed after apply failure.');
  assert.equal(readReport(workspace).status, 'apply-failed');
  assert.equal(fs.readFileSync(fixture.targetPath, 'utf8'), 'divergent\n');
  assert.equal(fs.readFileSync(path.join(fixture.preexistingDirectory, 'leave-alone.txt'), 'utf8'), 'unrelated\n');
}

function testValidationFailureRemovesScratchAndPreservesCheckpoint() {
  const fixture = createFixture('validation-failure');
  const workspace = runExtract(fixture);
  const validator = writeValidationScript(fixture.directory, "throw 'intentional validation failure'\n");

  const result = runApply(fixture, workspace, validator);
  assert.notEqual(result.status, 0, `A failed validator should fail the apply lifecycle:\n${result.stdout}\n${result.stderr}`);
  assert.ok(fs.existsSync(workspace), 'A validation failure must preserve its recovery checkpoint.');
  assert.deepEqual(listApplyScratch(workspace), [], 'Transient patch files must be removed after validation failure.');
  assert.equal(readReport(workspace).status, 'validation-failed');
  assert.equal(fs.readFileSync(fixture.targetPath, 'utf8'), 'after\n');
}

function testSuccessfulApplyWithoutValidationKeepsCheckpoint() {
  const fixture = createFixture('unvalidated-success');
  const workspace = runExtract(fixture);

  const result = runApply(fixture, workspace);
  assertCommandSucceeded(result, 'unvalidated recovery apply');
  assert.ok(fs.existsSync(workspace), 'An apply without validation must keep its checkpoint.');
  assert.deepEqual(listApplyScratch(workspace), [], 'Transient patch files must be removed after apply.');
  assert.equal(readReport(workspace).status, 'applied-unvalidated');
  assert.equal(fs.readFileSync(fixture.targetPath, 'utf8'), 'after\n');
}

function testUnmarkedWorkspaceIsNeverAdopted() {
  const fixture = createFixture('unmarked-workspace');
  const workspace = path.join(fixture.directory, 'preexisting-workspace');
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, 'keep.txt'), 'caller-owned workspace\n');

  const result = runApply(fixture, workspace);
  assert.notEqual(result.status, 0, 'An unmarked caller-owned directory must not be adopted.');
  assert.equal(fs.readFileSync(path.join(workspace, 'keep.txt'), 'utf8'), 'caller-owned workspace\n');
  assert.equal(fs.readFileSync(fixture.targetPath, 'utf8'), 'before\n');
}

function testExplicitPersistentOutputIsNeverRemoved() {
  const fixture = createFixture('persistent-output');
  const outputDirectory = path.join(fixture.directory, 'persistent-recovery-output');
  const workspace = runExtract(fixture, outputDirectory);
  const validator = writeValidationScript(
    fixture.directory,
    `if ((Get-Content -LiteralPath ${psQuote(fixture.targetPath)} -Raw).Trim() -cne 'after') { throw 'fixture content validation failed' }\n`
  );

  const result = runApply(fixture, workspace, validator);
  assertCommandSucceeded(result, 'persistent recovery apply');
  assert.ok(fs.existsSync(workspace), 'Explicit persistent output must remain after validated apply.');
  assert.deepEqual(listApplyScratch(workspace), [], 'Transient patch files must still be removed from persistent output.');
  assert.equal(readReport(workspace).status, 'validated');
  assert.equal(fs.readFileSync(fixture.targetPath, 'utf8'), 'after\n');
}

function testReparsePointPreventsOwnedWorkspaceCleanup() {
  const fixture = createFixture('workspace-reparse-point');
  const workspace = runExtract(fixture);
  const outsideDirectory = path.join(fixture.directory, 'outside-target');
  const outsideSentinel = path.join(outsideDirectory, 'keep.txt');
  const linkPath = path.join(workspace, 'caller-added-link');
  fs.mkdirSync(outsideDirectory);
  fs.writeFileSync(outsideSentinel, 'outside data must remain\n');

  const linkType = process.platform === 'win32' ? 'Junction' : 'SymbolicLink';
  const validator = writeValidationScript(
    fixture.directory,
    `$null = New-Item -ItemType ${linkType} -Path ${psQuote(linkPath)} -Target ${psQuote(outsideDirectory)} -ErrorAction Stop\nWrite-Output 'TEST_LINK_CREATED'\n`
  );
  const result = runApply(fixture, workspace, validator);
  if (!result.stdout.includes('TEST_LINK_CREATED')) {
    if (/access is denied|privilege|not supported|parameter set cannot be resolved/iu.test(result.stderr)) {
      process.stdout.write('SKIP: PowerShell could not create a directory reparse point in this environment.\n');
      return false;
    }
    assert.fail(`Validation did not create the reparse point:\n${result.stdout}\n${result.stderr}`);
  }

  assert.notEqual(result.status, 0, `A workspace reparse point must block recursive cleanup:\n${result.stdout}`);
  assert.ok(fs.existsSync(workspace), 'The workspace checkpoint must remain after reparse-point detection.');
  assert.deepEqual(listApplyScratch(workspace), [], 'The transient patch must be removed without following the added link.');
  assert.equal(fs.readFileSync(outsideSentinel, 'utf8'), 'outside data must remain\n');
  assert.match(result.stderr, /reparse point/iu);
  return true;
}

function testLegacyFinalizeProvesAndRemovesOnlyTwoDirectories() {
  const fixture = createLegacyFixture('legacy-success');
  const validator = writeValidationScript(fixture.directory, "Write-Output 'fixture validation passed'\n");

  const result = runLegacyFinalize(fixture, validator);
  assertCommandSucceeded(result, 'verified legacy finalization');
  assert.ok(!fs.existsSync(fixture.baselineDirectory), 'Verified baseline output must be removed.');
  assert.ok(!fs.existsSync(fixture.wipDirectory), 'Verified WIP output must be removed.');
  assert.ok(fs.existsSync(fixture.wipArchive), 'The source WIP ZIP must be preserved.');
  assert.ok(fs.existsSync(path.join(fixture.repo, '.git')), 'The baseline Git source must be preserved.');
  assert.equal(fs.readFileSync(fixture.targetPath, 'utf8'), 'after\n');
  const receiptMatch = result.stdout.match(/RECEIPT=(.+)\r?\n/u);
  assert.ok(receiptMatch, `Finalizer did not return its receipt path:\n${result.stdout}`);
  const receipt = JSON.parse(fs.readFileSync(receiptMatch[1].trim(), 'utf8'));
  assert.equal(receipt.verified, true);
  assert.equal(receipt.cleanup.baselineDirectory.status, 'removed');
  assert.equal(receipt.cleanup.wipDirectory.status, 'removed');
}

function testLegacyFinalizeRejectsUnknownEmptyDirectory() {
  const fixture = createLegacyFixture('legacy-extra-directory');
  fs.mkdirSync(path.join(fixture.baselineDirectory, 'user-added-empty'));
  const validator = writeValidationScript(fixture.directory, "Write-Output 'fixture validation passed'\n");

  const result = runLegacyFinalize(fixture, validator);
  assert.notEqual(result.status, 0, 'An extra empty directory must fail full-tree provenance proof.');
  assert.ok(fs.existsSync(path.join(fixture.baselineDirectory, 'user-added-empty')));
  assert.ok(fs.existsSync(fixture.wipDirectory));
}

function testLegacyFinalizeRejectsChangedWipFile() {
  const fixture = createLegacyFixture('legacy-changed-wip');
  fs.writeFileSync(path.join(fixture.wipDirectory, 'notes.txt'), 'user changed this file\n');
  const validator = writeValidationScript(fixture.directory, "Write-Output 'fixture validation passed'\n");

  const result = runLegacyFinalize(fixture, validator);
  assert.notEqual(result.status, 0, 'A changed WIP file must fail source ZIP provenance proof.');
  assert.equal(fs.readFileSync(path.join(fixture.wipDirectory, 'notes.txt'), 'utf8'), 'user changed this file\n');
  assert.ok(fs.existsSync(fixture.baselineDirectory));
}

function testLegacyFinalizeValidationFailurePreservesInputs() {
  const fixture = createLegacyFixture('legacy-validation-failure');
  const validator = writeValidationScript(fixture.directory, "throw 'intentional legacy validation failure'\n");

  const result = runLegacyFinalize(fixture, validator);
  assert.notEqual(result.status, 0, 'A failed trusted validation command must stop finalization.');
  assert.ok(fs.existsSync(fixture.baselineDirectory));
  assert.ok(fs.existsSync(fixture.wipDirectory));
  assert.ok(fs.existsSync(fixture.wipArchive));
}

function testLegacyFinalizeReceiptFailurePreservesInputs() {
  const fixture = createLegacyFixture('legacy-receipt-failure');
  fs.writeFileSync(path.join(fixture.repo, 'suite-reports'), 'block receipt directory creation\n');
  const validator = writeValidationScript(fixture.directory, "Write-Output 'fixture validation passed'\n");

  const result = runLegacyFinalize(fixture, validator);
  assert.notEqual(result.status, 0, 'A receipt write failure must stop finalization before deletion.');
  assert.ok(fs.existsSync(fixture.baselineDirectory));
  assert.ok(fs.existsSync(fixture.wipDirectory));
  assert.ok(fs.existsSync(fixture.wipArchive));
  assert.equal(fs.readFileSync(path.join(fixture.repo, 'suite-reports'), 'utf8'), 'block receipt directory creation\n');
}

function main() {
  const probe = spawnSync(POWERSHELL, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (probe.error && probe.error.code === 'ENOENT') {
    process.stdout.write(`SKIP: PowerShell 7 executable not found (${POWERSHELL}).\n`);
    return;
  }
  if (probe.error) throw probe.error;
  if (probe.status !== 0 || Number.parseInt(probe.stdout.trim(), 10) < 7) {
    process.stdout.write('SKIP: recovery script tests require PowerShell 7 or newer.\n');
    return;
  }

  testValidatedSuccessRemovesOnlyOwnedStaging();
  process.stdout.write('PASS: validated success removes owned staging only.\n');
  testApplyFailureRemovesScratchAndPreservesCheckpoint();
  process.stdout.write('PASS: apply failure removes scratch and preserves checkpoint.\n');
  testValidationFailureRemovesScratchAndPreservesCheckpoint();
  process.stdout.write('PASS: validation failure removes scratch and preserves checkpoint.\n');
  testSuccessfulApplyWithoutValidationKeepsCheckpoint();
  process.stdout.write('PASS: successful unvalidated apply keeps its checkpoint.\n');
  testUnmarkedWorkspaceIsNeverAdopted();
  process.stdout.write('PASS: unmarked caller workspace is not adopted.\n');
  testExplicitPersistentOutputIsNeverRemoved();
  process.stdout.write('PASS: explicit persistent output is retained.\n');
  if (testReparsePointPreventsOwnedWorkspaceCleanup()) {
    process.stdout.write('PASS: reparse point blocks owned workspace cleanup.\n');
  }
  testLegacyFinalizeProvesAndRemovesOnlyTwoDirectories();
  process.stdout.write('PASS: legacy finalization removes only two proven directories.\n');
  testLegacyFinalizeRejectsUnknownEmptyDirectory();
  process.stdout.write('PASS: legacy finalization rejects an extra empty directory.\n');
  testLegacyFinalizeRejectsChangedWipFile();
  process.stdout.write('PASS: legacy finalization rejects changed WIP contents.\n');
  testLegacyFinalizeValidationFailurePreservesInputs();
  process.stdout.write('PASS: legacy validation failure preserves recovery inputs.\n');
  testLegacyFinalizeReceiptFailurePreservesInputs();
  process.stdout.write('PASS: receipt failure preserves recovery inputs.\n');
}

try {
  main();
} finally {
  for (const workspace of OWNED_WORKSPACES) {
    try {
      const markerPath = path.join(workspace, '.1cviewer-recovery-workspace.json');
      if (!fs.existsSync(markerPath)) continue;
      const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
      const tempRoot = path.resolve(os.tmpdir());
      const parent = path.resolve(workspace, '..');
      const expectedName = `1cviewer-recovery-${marker.workspaceId}`;
      if (
        marker.producer === 'scripts/recovery-extract.ps1'
        && marker.persistent === false
        && marker.workspacePath.toLowerCase() === path.resolve(workspace).toLowerCase()
        && path.basename(workspace).toLowerCase() === expectedName.toLowerCase()
        && parent.toLowerCase() === tempRoot.toLowerCase()
      ) {
        fs.rmSync(workspace, { recursive: true, force: true });
      }
    } catch {
      // Keep failed test artifacts if their ownership cannot be verified.
    }
  }
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
}
