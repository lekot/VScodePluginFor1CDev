'use strict';

const assert = require('node:assert/strict');

const REPORT_OBJECTIVE = 'configuration-root-properties-native-acceptance';
const RECEIPT_OBJECTIVE = 'configuration-root-properties-native-restoration-finalization';
const REQUIRED_RESTORATION_COMMANDS = [
  { description: 'Restore original current CF export', target: 'originalCfRoot' },
  { description: 'Restore original current CFE export', target: 'originalCfeRoot' },
  { description: 'Set restored CFE active' },
  { description: 'Check restored CF configuration' },
  { description: 'Check restored CFE configuration' },
  { description: 'Apply restored CF configuration' },
  { description: 'Apply restored CFE configuration' },
  { description: 'Reassert restored CFE active' },
  { description: 'Verify restored active extension inventory' },
  { description: 'Export restored original CF', target: 'restoredCfRoot' },
  { description: 'Export restored original CFE', target: 'restoredCfeRoot' },
];
const MARKER_KEYS = ['canonicalReportsRoot', 'createdAt', 'nonce', 'purpose', 'schemaVersion'];

function createNativeFinalizationSupport(options) {
  const fs = options.fs;
  const crypto = options.crypto;
  const path = options.path;
  const files = options.files;
  const suiteReports = options.suiteReports;
  const tempPrefix = options.tempPrefix;
  const ownershipMarkerName = options.ownershipMarkerName;
  const maxReportBytes = options.maxReportBytes;
  const errorMessage = options.errorMessage;

  function sha256(value) {
    return crypto.createHash('sha256').update(value).digest('hex');
  }

  function canonicalExistingPath(candidate, label) {
    assert.equal(typeof candidate, 'string', label + ' path is required.');
    assert.ok(candidate.trim(), label + ' path is empty.');
    const absolute = path.resolve(candidate);
    files.assertNoReparseAncestors(absolute);
    const canonical = fs.realpathSync.native(absolute);
    assert.equal(files.normalizePath(canonical), files.normalizePath(absolute),
      label + ' path is not canonical (8.3 or reparse alias): ' + candidate);
    return canonical;
  }

  function canonicalReportsRoot() {
    return files.assertDirectory(suiteReports, 'suite-reports');
  }

  function validateDirectReportsChild(candidate, reportsRoot, label, extension) {
    assert.equal(typeof candidate, 'string', label + ' path is required.');
    assert.ok(path.isAbsolute(candidate), label + ' path must be absolute.');
    const absolute = path.resolve(candidate);
    files.assertNoReparseAncestors(absolute);
    assert.equal(files.normalizePath(path.dirname(absolute)), files.normalizePath(reportsRoot),
      label + ' must be a direct child of suite-reports.');
    assert.equal(path.extname(absolute).toLocaleLowerCase('en-US'), extension,
      label + ' must use the ' + extension + ' extension.');
    files.assertWithin(reportsRoot, absolute, label);
    if (fs.existsSync(absolute)) {
      const canonical = canonicalExistingPath(absolute, label);
      assert.equal(files.normalizePath(path.dirname(canonical)), files.normalizePath(reportsRoot),
        label + ' resolved outside the direct suite-reports directory.');
      assert.equal(files.normalizePath(canonical), files.normalizePath(absolute),
        label + ' path is not canonical (8.3 alias).');
      return canonical;
    }
    return absolute;
  }

  function readBoundedJson(filePath, label, maxBytes) {
    files.assertRegularFile(filePath, label);
    const stat = fs.statSync(filePath);
    assert.ok(stat.size <= maxBytes, label + ' exceeds the bounded size.');
    const bytes = fs.readFileSync(filePath);
    assert.ok(bytes.length <= maxBytes, label + ' exceeds the bounded size.');
    try {
      return { value: JSON.parse(bytes.toString('utf8')), bytes };
    } catch (error) {
      throw new Error(label + ' is not valid JSON: ' + errorMessage(error));
    }
  }

  function validateMarker(marker, nonce, reportsRoot) {
    assert.ok(marker && typeof marker === 'object' && !Array.isArray(marker),
      'Scratch ownership marker record is required.');
    assert.deepEqual(Object.keys(marker).sort(), MARKER_KEYS,
      'Scratch ownership marker has an unsupported shape.');
    assert.equal(marker.schemaVersion, 1, 'Unsupported scratch ownership marker schema.');
    assert.equal(marker.purpose, REPORT_OBJECTIVE, 'Scratch marker purpose does not match this workflow.');
    assert.equal(marker.nonce, nonce, 'Scratch nonce differs from its recorded owner marker.');
    assert.equal(typeof marker.createdAt, 'string');
    assert.ok(Number.isFinite(Date.parse(marker.createdAt)), 'Scratch marker creation time is invalid.');
    assert.equal(typeof marker.canonicalReportsRoot, 'string');
    assert.equal(files.normalizePath(marker.canonicalReportsRoot), files.normalizePath(reportsRoot),
      'Scratch marker reports root differs from the current canonical suite-reports directory.');
  }

  function reconstructOwnedScratch(report, reportsRoot) {
    assert.ok(report.scratch && typeof report.scratch === 'object' && !Array.isArray(report.scratch),
      'Attempt report has no owned scratch record.');
    assert.deepEqual(Object.keys(report.scratch).sort(), ['canonicalReportsRoot', 'ownerMarker', 'path'],
      'Attempt report scratch record has an unsupported shape.');
    assert.equal(typeof report.scratch.canonicalReportsRoot, 'string');
    assert.equal(files.normalizePath(report.scratch.canonicalReportsRoot), files.normalizePath(reportsRoot),
      'Attempt scratch record points outside the current canonical suite-reports directory.');

    const marker = report.scratch.ownerMarker;
    assert.ok(marker && typeof marker === 'object' && !Array.isArray(marker),
      'Attempt report has no ownership marker record.');
    const nonce = marker.nonce;
    assert.match(nonce, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu,
      'Scratch nonce is not a canonical random UUID.');
    validateMarker(marker, nonce, reportsRoot);

    const scratchPath = report.scratch.path;
    assert.equal(typeof scratchPath, 'string', 'Attempt scratch path is required.');
    assert.ok(path.isAbsolute(scratchPath), 'Attempt scratch path must be absolute.');
    const absoluteScratchPath = path.resolve(scratchPath);
    files.assertNoReparseAncestors(absoluteScratchPath);
    assert.equal(files.normalizePath(path.dirname(absoluteScratchPath)), files.normalizePath(reportsRoot),
      'Scratch path is not a direct child of suite-reports.');
    assert.equal(path.basename(absoluteScratchPath), tempPrefix + nonce,
      'Scratch directory basename does not match its owner nonce.');
    files.assertWithin(reportsRoot, absoluteScratchPath, 'Owned scratch path');

    const owned = { path: absoluteScratchPath, marker, reportsRoot };
    if (fs.existsSync(absoluteScratchPath)) {
      const canonicalScratch = canonicalExistingPath(absoluteScratchPath, 'Owned scratch');
      assert.equal(files.normalizePath(canonicalScratch), files.normalizePath(absoluteScratchPath),
        'Scratch canonical path differs from its report path (8.3 alias).');
      files.validateOwnedScratch(owned);
    } else {
      try {
        fs.lstatSync(absoluteScratchPath);
        assert.fail('Owned scratch path exists but cannot be resolved.');
      } catch (error) {
        if (error.code !== 'ENOENT') {
          throw error;
        }
      }
    }
    return owned;
  }

  function deriveExportRoots(owned) {
    const runRoot = path.join(owned.path, 'root-properties-run');
    files.assertWithin(owned.path, runRoot, 'Native run root');
    return {
      originalCfRoot: path.join(runRoot, 'original-cf'),
      restoredCfRoot: path.join(runRoot, 'restored-cf'),
      originalCfeRoot: path.join(runRoot, 'original-cfe'),
      restoredCfeRoot: path.join(runRoot, 'restored-cfe'),
    };
  }

  function validateAllowedNames(report) {
    const names = report.baselineRootMetadataNames;
    assert.ok(names && typeof names === 'object' && !Array.isArray(names),
      'Attempt report has no captured root metadata names.');
    const output = {};
    for (const kind of ['cf', 'cfe']) {
      const values = names[kind];
      assert.ok(Array.isArray(values) && values.length > 0 && values.length <= 64,
        'Attempt report has no bounded ' + kind.toUpperCase() + ' root metadata names.');
      assert.ok(values.every((value) => typeof value === 'string' && value.trim() && value.length <= 512),
        'Attempt report contains an invalid ' + kind.toUpperCase() + ' root metadata name.');
      assert.equal(new Set(values).size, values.length,
        'Attempt report contains duplicate ' + kind.toUpperCase() + ' root metadata names.');
      output[kind] = new Set(values);
    }
    return output;
  }

  function validateRestorationCommands(report, roots) {
    assert.ok(Array.isArray(report.commands), 'Attempt report has no command history.');
    for (const required of REQUIRED_RESTORATION_COMMANDS) {
      const matches = report.commands.filter((entry) => entry && entry.description === required.description);
      assert.equal(matches.length, 1, 'Attempt report must record exactly one ' + required.description + ' command.');
      const record = matches[0];
      assert.equal(record.status, 0, 'Recorded restoration command failed: ' + required.description);
      assert.ok(record.signal === undefined || record.signal === null,
        'Recorded restoration command was interrupted: ' + required.description);
      assert.notEqual(record.timedOut, true, 'Recorded restoration command timed out: ' + required.description);
      assert.ok(record.error === undefined || record.error === null || record.error === '',
        'Recorded restoration command has an execution error: ' + required.description);
      if (required.target) {
        assert.ok(Array.isArray(record.args) && record.args.length > 0,
          'Recorded restoration command has no export path: ' + required.description);
        const recordedTarget = path.resolve(record.args[record.args.length - 1]);
        assert.equal(files.normalizePath(recordedTarget), files.normalizePath(roots[required.target]),
          'Recorded restoration command path does not match its derived owned export: ' + required.description);
      }
    }
  }

  function receiptPathFor(reportsRoot, nonce) {
    return path.join(reportsRoot, 'configuration-root-properties-native-finalization-' + nonce + '.json');
  }

  function readExistingReceipt(receiptPath, reportsRoot, context) {
    if (!fs.existsSync(receiptPath)) {
      return undefined;
    }
    const canonical = validateDirectReportsChild(receiptPath, reportsRoot, 'Finalization receipt', '.json');
    assert.equal(files.normalizePath(canonical), files.normalizePath(receiptPath),
      'Finalization receipt path is not canonical.');
    const { value, bytes } = readBoundedJson(canonical, 'Existing finalization receipt', maxReportBytes);
    validateMatchingReceipt(value, context);
    return { value, bytes };
  }

  function validateMatchingReceipt(receipt, context) {
    assert.ok(receipt && typeof receipt === 'object' && !Array.isArray(receipt),
      'Existing receipt is not a matching native finalization receipt.');
    assert.equal(receipt.schemaVersion, 1, 'Existing receipt has an unsupported schema.');
    assert.equal(receipt.objective, RECEIPT_OBJECTIVE, 'Existing receipt belongs to another workflow.');
    assert.equal(receipt.attemptReportPath, context.reportPath,
      'Existing receipt belongs to another attempt report.');
    assert.equal(receipt.attemptReportSha256, context.reportSha256,
      'Existing receipt report hash does not match the current attempt report.');
    assert.equal(receipt.nonce, context.owned.marker.nonce, 'Existing receipt nonce does not match the owned scratch.');
    assert.equal(receipt.scratchPath, context.owned.path, 'Existing receipt scratch path does not match the owner marker.');
    assert.equal(receipt.originalAttemptStatus, context.report.status,
      'Existing receipt original attempt status differs from the report.');
    assert.equal(receipt.originalRestorationStatus, context.report.restoration.status,
      'Existing receipt original restoration status differs from the report.');
    assert.ok(receipt.verification && receipt.verification.status === 'passed',
      'Existing receipt has no successful restoration verification proof.');
    assert.ok(receipt.verification.cf && receipt.verification.cfe,
      'Existing receipt is missing CF/CFE verification proofs.');
    assert.ok(receipt.cleanup && ['pending', 'removed', 'already-absent-after-verification', 'failed']
      .includes(receipt.cleanup.status), 'Existing receipt has no supported cleanup outcome.');
  }

  function atomicWriteReceipt(receiptPath, reportsRoot, receipt, existingReceipt) {
    files.assertNoReparseAncestors(receiptPath);
    files.assertWithin(reportsRoot, receiptPath, 'Finalization receipt path');
    const serialized = JSON.stringify(receipt, null, 2) + '\n';
    assert.ok(Buffer.byteLength(serialized, 'utf8') <= maxReportBytes,
      'Finalization receipt exceeds the bounded size.');
    const tempPath = path.join(reportsRoot,
      '.configuration-root-properties-native-finalization-' + receipt.nonce + '-' + crypto.randomUUID() + '.tmp');
    files.assertNoReparseAncestors(tempPath);
    let tempExists = false;
    try {
      fs.writeFileSync(tempPath, serialized, { encoding: 'utf8', flag: 'wx' });
      tempExists = true;
      files.assertRegularFile(tempPath, 'Temporary finalization receipt');
      if (existingReceipt) {
        const current = readBoundedJson(receiptPath, 'Existing finalization receipt', maxReportBytes);
        assert.equal(sha256(current.bytes), sha256(existingReceipt.bytes),
          'Finalization receipt changed before its atomic update.');
        const currentValue = current.value;
        validateMatchingReceipt(currentValue, {
          reportPath: receipt.attemptReportPath,
          reportSha256: receipt.attemptReportSha256,
          owned: { marker: { nonce: receipt.nonce }, path: receipt.scratchPath },
          report: {
            status: receipt.originalAttemptStatus,
            restoration: { status: receipt.originalRestorationStatus },
          },
        });
        fs.renameSync(tempPath, receiptPath);
        tempExists = false;
      } else {
        fs.linkSync(tempPath, receiptPath);
        fs.unlinkSync(tempPath);
        tempExists = false;
      }
    } finally {
      if (tempExists && fs.existsSync(tempPath)) {
        fs.rmSync(tempPath, { force: false });
      }
    }
  }

  function loadAttempt(reportPathInput, reportsRoot) {
    const reportPath = validateDirectReportsChild(reportPathInput, reportsRoot, 'Attempt report', '.json');
    files.assertRegularFile(reportPath, 'Native acceptance attempt report');
    const { value: report, bytes } = readBoundedJson(reportPath, 'Native acceptance attempt report', maxReportBytes);
    assert.ok(report && typeof report === 'object' && !Array.isArray(report), 'Native acceptance report must be a JSON object.');
    assert.equal(report.schemaVersion, 1, 'Unsupported native acceptance report schema.');
    assert.equal(report.objective, REPORT_OBJECTIVE, 'Report is not a native root-properties acceptance attempt.');
    assert.ok(['passed', 'failed', 'blocked'].includes(report.status), 'Attempt report is not in a final status.');
    assert.equal(report.stage, 'finished', 'Attempt report is not finalized.');
    assert.ok(report.restoration && typeof report.restoration.status === 'string',
      'Attempt report has no recorded restoration outcome.');
    return { reportPath, report, bytes, reportSha256: sha256(bytes) };
  }

  function finalize(attemptReportPath) {
    const reportsRoot = canonicalReportsRoot();
    const attempt = loadAttempt(attemptReportPath, reportsRoot);
    const owned = reconstructOwnedScratch(attempt.report, reportsRoot);
    const roots = deriveExportRoots(owned);
    const allowedNames = validateAllowedNames(attempt.report);
    validateRestorationCommands(attempt.report, roots);

    const receiptPath = receiptPathFor(reportsRoot, owned.marker.nonce);
    const context = { ...attempt, owned };
    const existingReceipt = readExistingReceipt(receiptPath, reportsRoot, context);

    if (!fs.existsSync(owned.path)) {
      assert.ok(existingReceipt, 'Owned scratch is missing and no matching verification receipt exists.');
      const receipt = existingReceipt.value;
      if (receipt.cleanup.status !== 'removed' && receipt.cleanup.status !== 'already-absent-after-verification') {
        receipt.cleanup = {
          status: 'already-absent-after-verification',
          completedAt: new Date().toISOString(),
          path: owned.path,
          note: 'Matching verification receipt proves restoration before the scratch was absent.',
        };
        atomicWriteReceipt(receiptPath, reportsRoot, receipt, existingReceipt);
      }
      return { status: 'already-finalized', receiptPath, receipt };
    }

    files.validateOwnedScratch(owned);
    validateRestorationCommands(attempt.report, roots);
    const verification = options.verifyRestoration(roots, allowedNames);
    assert.ok(verification && verification.status === 'passed',
      'Fresh production restoration verification did not pass.');
    assert.ok(verification.cf && verification.cfe,
      'Fresh production restoration verification must prove both CF and CFE exports.');
    files.assertNoReparseAncestors(attempt.reportPath);
    files.assertRegularFile(attempt.reportPath, 'Native acceptance attempt report');
    const currentReportBytes = fs.readFileSync(attempt.reportPath);
    assert.equal(sha256(currentReportBytes), attempt.reportSha256,
      'Attempt report changed during restoration verification.');
    files.validateOwnedScratch(owned);

    const receipt = {
      schemaVersion: 1,
      objective: RECEIPT_OBJECTIVE,
      attemptReportPath: attempt.reportPath,
      attemptReportSha256: attempt.reportSha256,
      nonce: owned.marker.nonce,
      scratchPath: owned.path,
      originalAttemptStatus: attempt.report.status,
      originalRestorationStatus: attempt.report.restoration.status,
      verification: {
        status: 'passed',
        verifiedAt: new Date().toISOString(),
        rootMetadataNames: {
          cf: [...allowedNames.cf],
          cfe: [...allowedNames.cfe],
        },
        cf: verification.cf,
        cfe: verification.cfe,
      },
      cleanup: {
        status: 'pending',
        plannedAt: new Date().toISOString(),
        path: owned.path,
      },
    };
    validateMatchingReceipt(receipt, context);
    atomicWriteReceipt(receiptPath, reportsRoot, receipt, existingReceipt);

    try {
      files.cleanupOwnedScratch(owned);
    } catch (error) {
      receipt.cleanup = {
        status: 'failed',
        failedAt: new Date().toISOString(),
        path: owned.path,
        scratchExists: fs.existsSync(owned.path),
        partialRemovalPossible: true,
        error: errorMessage(error),
      };
      try {
        const currentReceipt = readExistingReceipt(receiptPath, reportsRoot, context);
        atomicWriteReceipt(receiptPath, reportsRoot, receipt, currentReceipt);
      } catch (receiptError) {
        if (error && typeof error === 'object') {
          error.receiptError = errorMessage(receiptError);
        }
      }
      throw error;
    }

    receipt.cleanup = {
      status: 'removed',
      completedAt: new Date().toISOString(),
      path: owned.path,
      ownershipMarkerVerified: true,
    };
    const currentReceipt = readExistingReceipt(receiptPath, reportsRoot, context);
    atomicWriteReceipt(receiptPath, reportsRoot, receipt, currentReceipt);
    return { status: 'finalized', receiptPath, receipt };
  }

  return { finalize };
}

module.exports = { createNativeFinalizationSupport };
