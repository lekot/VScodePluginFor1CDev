#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createNativeFileSupport } = require('./configuration-root-properties-native-files.cjs');
const { createNativeFinalizationSupport } = require('./configuration-root-properties-native-finalization.cjs');
const { verifyExportedRestoration } = require('./test-configuration-root-properties-native.cjs');

const REPOSITORY_ROOT = path.resolve(__dirname, '..');
const SUITE_REPORTS = path.join(REPOSITORY_ROOT, 'suite-reports');
const TEMP_PREFIX = '.tmp-root-properties-native-';
const OWNERSHIP_MARKER_NAME = '.codex-root-properties-native-owned.json';
const MAX_SCRATCH_FILES = 768;
const MAX_SCRATCH_BYTES = 256 * 1024 * 1024;
const MAX_EXPORT_FILES = 64;
const MAX_EXPORT_BYTES = 64 * 1024 * 1024;
const MAX_REPORT_BYTES = 1024 * 1024;

function makeFileSupport(fsApi, ownedRef) {
  return createNativeFileSupport({
    fs: fsApi,
    crypto,
    path,
    repositoryRoot: REPOSITORY_ROOT,
    suiteReports: SUITE_REPORTS,
    tempPrefix: TEMP_PREFIX,
    ownershipMarkerName: OWNERSHIP_MARKER_NAME,
    maxExportFiles: MAX_EXPORT_FILES,
    maxExportBytes: MAX_EXPORT_BYTES,
    maxScratchFiles: MAX_SCRATCH_FILES,
    maxScratchBytes: MAX_SCRATCH_BYTES,
    getOwnedScratch: () => ownedRef.value,
    errorMessage: (error) => error instanceof Error ? error.message : String(error),
  });
}

function makeFinalizer(fsApi, files, verificationCalls) {
  return createNativeFinalizationSupport({
    fs: fsApi,
    crypto,
    path,
    suiteReports: SUITE_REPORTS,
    tempPrefix: TEMP_PREFIX,
    ownershipMarkerName: OWNERSHIP_MARKER_NAME,
    maxReportBytes: MAX_REPORT_BYTES,
    files,
    errorMessage: (error) => error instanceof Error ? error.message : String(error),
    verifyRestoration(roots, allowedNames) {
      verificationCalls.count += 1;
      return verifyExportedRestoration({ ...roots, allowedNames });
    },
  });
}

function createFixture(options = {}) {
  const ownedRef = { value: undefined };
  const files = makeFileSupport(fs, ownedRef);
  ownedRef.value = files.createOwnedScratch();
  const owned = ownedRef.value;
  const runRoot = path.join(owned.path, 'root-properties-run');
  fs.mkdirSync(runRoot);

  const roots = {
    originalCfRoot: path.join(runRoot, 'original-cf'),
    restoredCfRoot: path.join(runRoot, 'restored-cf'),
    originalCfeRoot: path.join(runRoot, 'original-cfe'),
    restoredCfeRoot: path.join(runRoot, 'restored-cfe'),
  };
  for (const [key, metadataName] of [
    ['originalCfRoot', 'Configuration.TestCF'],
    ['restoredCfRoot', 'Configuration.TestCF'],
    ['originalCfeRoot', 'Configuration.TestCFE'],
    ['restoredCfeRoot', 'Configuration.TestCFE'],
  ]) {
    fs.mkdirSync(roots[key]);
    const altered = options.alterRestoredExport === key;
    const id = altered ? 'changed-id' : 'same-id';
    const version = key.startsWith('restored') ? 'restored-version' : 'original-version';
    fs.writeFileSync(path.join(roots[key], 'ConfigDumpInfo.xml'),
      '<Root><Metadata name="' + metadataName + '" id="' + id + '" configVersion="' + version + '"/></Root>\n',
      'utf8');
  }

  const nonce = owned.marker.nonce;
  const reportPath = path.join(SUITE_REPORTS, 'configuration-root-properties-native-finalization-test-' + nonce + '.json');
  const commandTargets = new Map([
    ['Restore original current CF export', roots.originalCfRoot],
    ['Restore original current CFE export', roots.originalCfeRoot],
    ['Set restored CFE active', undefined],
    ['Check restored CF configuration', undefined],
    ['Check restored CFE configuration', undefined],
    ['Apply restored CF configuration', undefined],
    ['Apply restored CFE configuration', undefined],
    ['Reassert restored CFE active', undefined],
    ['Verify restored active extension inventory', undefined],
    ['Export restored original CF', roots.restoredCfRoot],
    ['Export restored original CFE', roots.restoredCfeRoot],
  ]);
  const commands = [...commandTargets].map(([description, target]) => ({
    description,
    command: 'recorded-command.exe',
    args: target ? ['--export-or-import', target] : ['--recorded-restoration-step'],
    status: description === options.failedCommand ? 1 : 0,
    signal: null,
    timedOut: false,
    error: undefined,
  }));
  const report = {
    schemaVersion: 1,
    objective: 'configuration-root-properties-native-acceptance',
    status: 'failed',
    stage: 'finished',
    scratch: {
      path: owned.path,
      ownerMarker: owned.marker,
      canonicalReportsRoot: owned.reportsRoot,
    },
    baselineRootMetadataNames: {
      cf: ['Configuration.TestCF'],
      cfe: ['Configuration.TestCFE'],
    },
    restoration: { status: 'failed', error: 'Earlier acceptance assertion failed after restoration.' },
    commands,
  };
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  return { owned, ownedRef, files, roots, report, reportPath, reportBytes: fs.readFileSync(reportPath) };
}

function removeFixture(fixture, extraPaths = []) {
  for (const extraPath of extraPaths) {
    if (!extraPath || !fs.existsSync(extraPath)) {
      continue;
    }
    const stat = fs.lstatSync(extraPath);
    if (stat.isSymbolicLink()) {
      if (process.platform === 'win32') {
        fs.rmdirSync(extraPath);
      } else {
        fs.unlinkSync(extraPath);
      }
    } else if (stat.isDirectory()) {
      fs.rmSync(extraPath, { recursive: true, force: false });
    } else {
      fs.rmSync(extraPath, { force: false });
    }
  }
  const receiptPath = path.join(SUITE_REPORTS,
    'configuration-root-properties-native-finalization-' + fixture.owned.marker.nonce + '.json');
  if (fs.existsSync(fixture.owned.path)) {
    fs.writeFileSync(path.join(fixture.owned.path, OWNERSHIP_MARKER_NAME),
      JSON.stringify(fixture.owned.marker, null, 2) + '\n', 'utf8');
    fixture.files.cleanupOwnedScratch(fixture.owned);
  }
  for (const filePath of [fixture.reportPath, receiptPath]) {
    if (fs.existsSync(filePath)) {
      fs.rmSync(filePath, { force: false });
    }
  }
}

function runSuccessfulFinalizeAndRetry() {
  const fixture = createFixture();
  const verificationCalls = { count: 0 };
  const receiptPath = path.join(SUITE_REPORTS,
    'configuration-root-properties-native-finalization-' + fixture.owned.marker.nonce + '.json');
  const unownedSibling = path.join(SUITE_REPORTS, TEMP_PREFIX + crypto.randomUUID());
  fs.mkdirSync(unownedSibling);
  fs.writeFileSync(path.join(unownedSibling, 'keep.txt'), 'leave this sibling');
  const finalizer = makeFinalizer(fs, fixture.files, verificationCalls);
  try {
    const result = finalizer.finalize(fixture.reportPath);
    assert.equal(result.status, 'finalized');
    assert.equal(fs.existsSync(fixture.owned.path), false, 'The verified owned scratch should be removed.');
    assert.equal(fs.existsSync(unownedSibling), true, 'An unrelated sibling with the temp prefix must remain.');
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    assert.equal(receipt.originalAttemptStatus, 'failed', 'Primary acceptance failure should stay in the receipt.');
    assert.equal(receipt.originalRestorationStatus, 'failed', 'Original restoration status should stay separate.');
    assert.equal(receipt.verification.status, 'passed');
    assert.equal(receipt.cleanup.status, 'removed');
    assert.equal(verificationCalls.count, 1);
    assert.deepEqual(fs.readFileSync(fixture.reportPath), fixture.reportBytes,
      'Finalization must leave the original attempt report byte-for-byte unchanged.');

    const retry = finalizer.finalize(fixture.reportPath);
    assert.equal(retry.status, 'already-finalized');
    assert.equal(verificationCalls.count, 1, 'A matching proof receipt should make a missing-scratch retry idempotent.');
  } finally {
    removeFixture(fixture, [unownedSibling]);
  }
  return { successfulFinalize: true, idempotentRetry: true, siblingPreserved: true };
}

function runCliFinalizeAndRetry() {
  const fixture = createFixture();
  const receiptPath = path.join(SUITE_REPORTS,
    'configuration-root-properties-native-finalization-' + fixture.owned.marker.nonce + '.json');
  const scriptPath = path.join(__dirname, 'test-configuration-root-properties-native.cjs');
  const runCli = (reportArgument = fixture.reportPath) => spawnSync(process.execPath,
    [scriptPath, '--finalize-restoration', reportArgument],
    { cwd: REPOSITORY_ROOT, encoding: 'utf8', windowsHide: true, shell: false, timeout: 60000 });
  try {
    const result = runCli(path.basename(fixture.reportPath));
    assert.equal(result.error, undefined, 'The finalization CLI should complete without a process error.');
    assert.equal(result.status, 0, result.stderr || 'The finalization CLI should exit successfully.');
    const output = JSON.parse(result.stdout);
    assert.equal(output.status, 'finalized');
    assert.equal(output.verification, 'passed');
    assert.equal(output.cleanup, 'removed');
    assert.equal(fs.existsSync(fixture.owned.path), false);

    const retry = runCli();
    assert.equal(retry.error, undefined, 'The idempotent finalization CLI should complete without a process error.');
    assert.equal(retry.status, 0, retry.stderr || 'The idempotent finalization CLI should exit successfully.');
    assert.equal(JSON.parse(retry.stdout).status, 'already-finalized');
  } finally {
    removeFixture(fixture);
  }
  return { cliFinalize: true, cliRetry: true };
}

function runIsolatedCliFailurePreservesReports() {
  const isolatedRootInput = path.join(os.tmpdir(), 'native-finalization-cli-isolated-' + crypto.randomUUID());
  fs.mkdirSync(isolatedRootInput, { recursive: false });
  const isolatedRoot = fs.realpathSync.native(isolatedRootInput);
  const scriptsRoot = path.join(isolatedRoot, 'scripts');
  const isolatedReports = path.join(isolatedRoot, 'suite-reports');
  const isolatedOwnedRef = { value: undefined };
  fs.mkdirSync(scriptsRoot, { recursive: true });
  fs.mkdirSync(isolatedReports, { recursive: false });
  const copiedScripts = [
    'configuration-root-properties-native-finalization.cjs',
    'configuration-root-properties-native-files.cjs',
    'configuration-root-properties-native-restoration.cjs',
    'configuration-root-properties-native-xml.cjs',
    'test-configuration-root-properties-native.cjs',
  ];
  for (const name of copiedScripts) {
    fs.copyFileSync(path.join(__dirname, name), path.join(scriptsRoot, name), fs.constants.COPYFILE_EXCL);
  }

  const isolatedFiles = createNativeFileSupport({
    fs,
    crypto,
    path,
    repositoryRoot: isolatedRoot,
    suiteReports: isolatedReports,
    tempPrefix: TEMP_PREFIX,
    ownershipMarkerName: OWNERSHIP_MARKER_NAME,
    maxExportFiles: MAX_EXPORT_FILES,
    maxExportBytes: MAX_EXPORT_BYTES,
    maxScratchFiles: MAX_SCRATCH_FILES,
    maxScratchBytes: MAX_SCRATCH_BYTES,
    getOwnedScratch: () => isolatedOwnedRef.value,
    errorMessage: (error) => error instanceof Error ? error.message : String(error),
  });
  isolatedOwnedRef.value = isolatedFiles.createOwnedScratch();
  const attemptReportPath = path.join(isolatedReports, 'isolated-attempt.json');
  const attemptReport = {
    schemaVersion: 1,
    objective: 'configuration-root-properties-native-acceptance',
    status: 'failed',
    stage: 'finished',
    scratch: {
      path: isolatedOwnedRef.value.path,
      ownerMarker: {
        ...isolatedOwnedRef.value.marker,
        createdAt: '2026-12-10T00:00:00.000Z',
      },
      canonicalReportsRoot: isolatedOwnedRef.value.reportsRoot,
    },
    restoration: { status: 'failed' },
  };
  fs.writeFileSync(attemptReportPath, JSON.stringify(attemptReport, null, 2) + '\n', { flag: 'wx' });
  const reportPath = path.join(isolatedReports, 'configuration-root-properties-native-last.json');
  const sentinel = Buffer.from('isolated native-last sentinel\n', 'utf8');
  fs.writeFileSync(reportPath, sentinel, { flag: 'wx' });
  const attemptBytes = fs.readFileSync(attemptReportPath);
  const scriptPath = path.join(scriptsRoot, 'test-configuration-root-properties-native.cjs');
  try {
    const result = spawnSync(process.execPath,
      [scriptPath, '--finalize-restoration', attemptReportPath],
      { cwd: isolatedRoot, encoding: 'utf8', windowsHide: true, shell: false, timeout: 30000 });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1, 'Invalid marker should fail the isolated finalization CLI.');
    assert.match(result.stderr, /marker changed/iu);
    assert.deepEqual(fs.readFileSync(reportPath), sentinel,
      'A finalization failure must never overwrite the generic last-attempt report.');
    assert.deepEqual(fs.readFileSync(attemptReportPath), attemptBytes,
      'A finalization failure must leave the selected attempt report unchanged.');
    assert.equal(fs.existsSync(isolatedOwnedRef.value.path), true,
      'An invalid marker must preserve the isolated backup scratch.');
  } finally {
    fs.rmSync(isolatedRoot, { recursive: true, force: false });
  }
  return { isolatedCliFailurePreservesReports: true };
}

function runFailedProofPreservesBackup() {
  const fixture = createFixture({ alterRestoredExport: 'restoredCfRoot' });
  const verificationCalls = { count: 0 };
  const finalizer = makeFinalizer(fs, fixture.files, verificationCalls);
  try {
    assert.throws(() => finalizer.finalize(fixture.reportPath), /changed|fingerprint|ConfigDumpInfo/iu);
    assert.equal(fs.existsSync(fixture.owned.path), true, 'An export mismatch must preserve the owned backup.');
    assert.equal(verificationCalls.count, 1);
  } finally {
    removeFixture(fixture);
  }
  return { changedExportPreserved: true };
}

function runFailedRestoreCommandPreservesBackup() {
  const fixture = createFixture({ failedCommand: 'Apply restored CF configuration' });
  const verificationCalls = { count: 0 };
  const finalizer = makeFinalizer(fs, fixture.files, verificationCalls);
  try {
    assert.throws(() => finalizer.finalize(fixture.reportPath), /restoration command|Apply restored CF/iu);
    assert.equal(fs.existsSync(fixture.owned.path), true, 'A failed restoration command must preserve the backup.');
    assert.equal(verificationCalls.count, 0, 'Recorded command failures must stop before production verification.');
  } finally {
    removeFixture(fixture);
  }
  return { failedRestorePreserved: true };
}

function runMarkerAndReparseRefusals() {
  const markerFixture = createFixture();
  const markerPath = path.join(markerFixture.owned.path, OWNERSHIP_MARKER_NAME);
  const verificationCalls = { count: 0 };
  const finalizer = makeFinalizer(fs, markerFixture.files, verificationCalls);
  try {
    fs.writeFileSync(markerPath, JSON.stringify({ ...markerFixture.owned.marker, nonce: crypto.randomUUID() }), 'utf8');
    assert.throws(() => finalizer.finalize(markerFixture.reportPath), /marker changed/iu);
    assert.equal(fs.existsSync(markerFixture.owned.path), true);
    assert.equal(verificationCalls.count, 0);
  } finally {
    removeFixture(markerFixture);
  }

  const reparseFixture = createFixture();
  const junctionPath = path.join(reparseFixture.owned.path, 'finalization-test-junction');
  const reparseCalls = { count: 0 };
  const reparseFinalizer = makeFinalizer(fs, reparseFixture.files, reparseCalls);
  try {
    fs.symlinkSync(reparseFixture.roots.originalCfRoot, junctionPath, 'junction');
    assert.throws(() => reparseFinalizer.finalize(reparseFixture.reportPath), /reparse|symlink/iu);
    assert.equal(fs.existsSync(reparseFixture.owned.path), true);
    assert.equal(reparseCalls.count, 0);
  } finally {
    removeFixture(reparseFixture, [junctionPath]);
  }
  return { markerMismatchRefused: true, reparseItemRefused: true };
}

function runOutsidePathRefusal() {
  const outsidePath = path.join(os.tmpdir(), 'configuration-root-properties-native-outside-' + crypto.randomUUID() + '.json');
  fs.writeFileSync(outsidePath, '{}\n', { flag: 'wx' });
  const verificationCalls = { count: 0 };
  const files = makeFileSupport(fs, { value: undefined });
  const finalizer = makeFinalizer(fs, files, verificationCalls);
  try {
    assert.throws(() => finalizer.finalize(outsidePath), /suite-reports|outside/iu);
    assert.equal(verificationCalls.count, 0);
  } finally {
    fs.rmSync(outsidePath, { force: false });
  }
  return { outsideReportRefused: true };
}

function runReceiptWriteFailurePreservesBackup() {
  const fixture = createFixture();
  const verificationCalls = { count: 0 };
  const failingFs = Object.create(fs);
  failingFs.writeFileSync = (filePath, ...args) => {
    if (path.basename(String(filePath)).startsWith('.configuration-root-properties-native-finalization-')) {
      throw Object.assign(new Error('simulated receipt write failure'), { code: 'EACCES' });
    }
    return fs.writeFileSync(filePath, ...args);
  };
  const finalizer = makeFinalizer(failingFs, fixture.files, verificationCalls);
  try {
    assert.throws(() => finalizer.finalize(fixture.reportPath), /receipt|write|EACCES/iu);
    assert.equal(fs.existsSync(fixture.owned.path), true, 'Receipt persistence must succeed before cleanup.');
    assert.equal(verificationCalls.count, 1);
  } finally {
    removeFixture(fixture);
  }
  return { receiptWriteFailurePreserved: true };
}

function runForeignReceiptRefusal() {
  const fixture = createFixture();
  const verificationCalls = { count: 0 };
  const receiptPath = path.join(SUITE_REPORTS,
    'configuration-root-properties-native-finalization-' + fixture.owned.marker.nonce + '.json');
  const foreignReceipt = '{"owner":"someone else"}\n';
  fs.writeFileSync(receiptPath, foreignReceipt, { flag: 'wx' });
  const finalizer = makeFinalizer(fs, fixture.files, verificationCalls);
  try {
    assert.throws(() => finalizer.finalize(fixture.reportPath), /receipt|foreign|matching/iu);
    assert.equal(fs.existsSync(fixture.owned.path), true);
    assert.equal(verificationCalls.count, 0,
      'A foreign receipt must be rejected before verification or cleanup.');
    assert.equal(fs.readFileSync(receiptPath, 'utf8'), foreignReceipt,
      'Finalization must never overwrite a foreign receipt file.');
  } finally {
    removeFixture(fixture);
  }
  return { foreignReceiptPreserved: true };
}

function run() {
  const results = [
    runSuccessfulFinalizeAndRetry(),
    runCliFinalizeAndRetry(),
    runIsolatedCliFailurePreservesReports(),
    runFailedProofPreservesBackup(),
    runFailedRestoreCommandPreservesBackup(),
    runMarkerAndReparseRefusals(),
    runOutsidePathRefusal(),
    runReceiptWriteFailurePreservesBackup(),
    runForeignReceiptRefusal(),
  ];
  process.stdout.write(JSON.stringify({ status: 'passed', checks: results }, null, 2) + '\n');
}

run();
