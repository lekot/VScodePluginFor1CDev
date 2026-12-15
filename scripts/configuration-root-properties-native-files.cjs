'use strict';

const assert = require('node:assert/strict');

function createNativeFileSupport(options) {
  const fs = options.fs;
  const crypto = options.crypto;
  const path = options.path;
  const suiteReports = options.suiteReports;
  const TEMP_PREFIX = options.tempPrefix;
  const OWNERSHIP_MARKER_NAME = options.ownershipMarkerName;
  const MAX_EXPORT_FILES = options.maxExportFiles;
  const MAX_EXPORT_BYTES = options.maxExportBytes;
  const MAX_SCRATCH_FILES = options.maxScratchFiles;
  const MAX_SCRATCH_BYTES = options.maxScratchBytes;
  const getOwnedScratch = options.getOwnedScratch;
  const errorMessage = options.errorMessage;
  function assertDirectory(directoryPath, label) {
    const stat = fs.lstatSync(directoryPath);
    assert.ok(stat.isDirectory(), label + ' is not a directory: ' + directoryPath);
    assert.ok(!stat.isSymbolicLink(), label + ' is a symlink/reparse point: ' + directoryPath);
    const canonical = fs.realpathSync.native(directoryPath);
    assert.equal(normalizePath(canonical), normalizePath(path.resolve(directoryPath)), label + ' canonical path changed.');
    return canonical;
  }

  function assertRegularFile(filePath, label) {
    const stat = fs.lstatSync(filePath);
    assert.ok(stat.isFile(), label + ' is not a regular file: ' + filePath);
    assert.ok(!stat.isSymbolicLink(), label + ' is a symlink/reparse point: ' + filePath);
    const canonical = fs.realpathSync.native(filePath);
    assert.equal(normalizePath(canonical), normalizePath(path.resolve(filePath)), label + ' canonical path changed.');
    return canonical;
  }

  function assertNoReparseAncestors(filePath) {
    const absolute = path.resolve(filePath);
    const parsed = path.parse(absolute);
    let current = parsed.root;
    const remainder = absolute.slice(parsed.root.length).split(path.sep).filter(Boolean);
    for (const component of remainder) {
      current = path.join(current, component);
      if (!fs.existsSync(current)) {
        continue;
      }
      const stat = fs.lstatSync(current);
      assert.ok(!stat.isSymbolicLink(), 'Refusing symlink/reparse path component: ' + current);
    }
  }

  function normalizePath(value) {
    return path.resolve(value).replace(/[\\/]+/gu, '\\').toLocaleLowerCase('en-US');
  }

  function assertWithin(rootPath, candidatePath, label) {
    const relative = path.relative(rootPath, candidatePath);
    assert.ok(
      relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative),
      label + ' escaped its owned root: ' + candidatePath
    );
  }


  function readJson(filePath, label) {
    assertRegularFile(filePath, label);
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) {
      throw new Error(label + ' is not valid JSON: ' + errorMessage(error));
    }
  }

  function fileSha256(filePath) {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  }

  function treeManifest(rootPath) {
    const canonicalRoot = fs.realpathSync.native(rootPath);
    assertDirectory(canonicalRoot, 'Manifest root');
    const files = [];
    let totalBytes = 0;
    const visit = (directoryPath, relativeDirectory) => {
      for (const entry of fs.readdirSync(directoryPath, { withFileTypes: true }).sort((left, right) =>
        compareCodeUnits(left.name, right.name))) {
        const childPath = path.join(directoryPath, entry.name);
        const relativePath = relativeDirectory ? path.join(relativeDirectory, entry.name) : entry.name;
        const normalizedRelative = relativePath.replace(/\\/gu, '/');
        const stat = fs.lstatSync(childPath);
        assert.ok(!stat.isSymbolicLink(), 'Refusing symlink/reparse item in export: ' + normalizedRelative);
        assert.ok(!isForbiddenExportPath(normalizedRelative), 'Refusing heap/UH/runtime artifact in export: ' + normalizedRelative);
        assertWithin(canonicalRoot, childPath, 'Manifest item');
        if (stat.isDirectory()) {
          visit(childPath, relativePath);
        } else if (stat.isFile()) {
          totalBytes += stat.size;
          files.push({ path: normalizedRelative, size: stat.size, sha256: fileSha256(childPath) });
          assert.ok(files.length <= MAX_EXPORT_FILES, 'Export exceeds the bounded file count.');
          assert.ok(totalBytes <= MAX_EXPORT_BYTES, 'Export exceeds the bounded byte count.');
        } else {
          throw new Error('Refusing non-file export item: ' + normalizedRelative);
        }
      }
    };
    visit(canonicalRoot, '');
    files.sort((left, right) => compareCodeUnits(left.path, right.path));
    return { fileCount: files.length, totalBytes, files, treeSha256: hashManifest(files) };
  }

  function isForbiddenExportPath(relativePath) {
    const segments = relativePath.split('/');
    if (segments.some((segment) => /^(?:uh|heapdump|heapdumps|node_modules|out)$/iu.test(segment))) {
      return true;
    }
    return /\.(?:dmp|mdmp|hprof|heapdump)$/iu.test(relativePath);
  }

  function hashManifest(files) {
    const hash = crypto.createHash('sha256');
    for (const entry of files) {
      hash.update(entry.path).update('\0').update(String(entry.size)).update('\0').update(entry.sha256).update('\0');
    }
    return hash.digest('hex');
  }

  function compareCodeUnits(left, right) {
    return left < right ? -1 : left > right ? 1 : 0;
  }

  function createOwnedScratch() {
    const reportsRoot = assertDirectory(suiteReports, 'suite-reports');
    const nonce = crypto.randomUUID();
    const scratchPath = path.join(reportsRoot, TEMP_PREFIX + nonce);
    fs.mkdirSync(scratchPath, { recursive: false });
    const marker = {
      schemaVersion: 1,
      purpose: 'configuration-root-properties-native-acceptance',
      nonce,
      canonicalReportsRoot: reportsRoot,
      createdAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(scratchPath, OWNERSHIP_MARKER_NAME), JSON.stringify(marker, null, 2) + '\n', {
      encoding: 'utf8',
      flag: 'wx',
    });
    const owned = { path: scratchPath, marker, reportsRoot };
    validateOwnedScratch(owned);
    return owned;
  }

  function validateOwnedScratch(owned) {
    const scratchStat = fs.lstatSync(owned.path);
    assert.ok(scratchStat.isDirectory() && !scratchStat.isSymbolicLink(), 'Owned scratch is not a real directory.');
    const canonicalScratch = fs.realpathSync.native(owned.path);
    assert.equal(path.dirname(canonicalScratch).toLocaleLowerCase('en-US'),
      owned.reportsRoot.toLocaleLowerCase('en-US'), 'Scratch is not a direct child of suite-reports.');
    assert.ok(path.basename(canonicalScratch).startsWith(TEMP_PREFIX), 'Scratch name is outside the expected prefix.');
    assert.equal(normalizePath(canonicalScratch), normalizePath(owned.path), 'Scratch canonical path changed.');
    const markerPath = path.join(canonicalScratch, OWNERSHIP_MARKER_NAME);
    assertRegularFile(markerPath, 'Scratch ownership marker');
    const marker = readJson(markerPath, 'Scratch ownership marker');
    assert.deepEqual(marker, owned.marker, 'Scratch ownership marker changed.');
    assertNoReparseTree(canonicalScratch);
    return canonicalScratch;
  }

  function assertNoReparseTree(rootPath) {
    let fileCount = 0;
    let totalBytes = 0;
    const visit = (directoryPath) => {
      for (const entry of fs.readdirSync(directoryPath, { withFileTypes: true })) {
        const childPath = path.join(directoryPath, entry.name);
        const stat = fs.lstatSync(childPath);
        assert.ok(!stat.isSymbolicLink(), 'Refusing reparse item under owned scratch: ' + childPath);
        if (stat.isDirectory()) {
          visit(childPath);
        } else {
          assert.ok(stat.isFile(), 'Refusing non-file item under owned scratch: ' + childPath);
          fileCount += 1;
          totalBytes += stat.size;
          assert.ok(fileCount <= MAX_SCRATCH_FILES, 'Owned scratch exceeds its bounded file count.');
          assert.ok(totalBytes <= MAX_SCRATCH_BYTES, 'Owned scratch exceeds its bounded byte count.');
        }
      }
    };
    visit(rootPath);
    return { fileCount, totalBytes };
  }

  function cleanupOwnedScratch(owned) {
    const canonicalScratch = validateOwnedScratch(owned);
    assert.equal(path.dirname(canonicalScratch).toLocaleLowerCase('en-US'),
      owned.reportsRoot.toLocaleLowerCase('en-US'), 'Refusing cleanup outside suite-reports.');
    assertWithin(owned.reportsRoot, canonicalScratch, 'Scratch cleanup target');
    assert.equal(normalizePath(canonicalScratch), normalizePath(owned.path), 'Refusing cleanup after path change.');
    fs.rmSync(canonicalScratch, { recursive: true, force: false, maxRetries: 5, retryDelay: 100 });
  }

  function makeRunPath(name) {
    const ownedScratch = getOwnedScratch();
    assert.ok(ownedScratch, 'Owned scratch is not initialized.');
    const runRoot = path.join(ownedScratch.path, 'root-properties-run');
    if (!fs.existsSync(runRoot)) {
      fs.mkdirSync(runRoot);
    }
    assertDirectory(runRoot, 'Native run directory');
    assertWithin(ownedScratch.path, path.join(runRoot, name), 'Run output');
    return path.join(runRoot, name);
  }

  function createOwnedDirectory(directoryPath) {
    const ownedScratch = getOwnedScratch();
    const canonicalScratch = validateOwnedScratch(ownedScratch);
    assertWithin(canonicalScratch, directoryPath, 'Owned scratch directory');
    if (!fs.existsSync(directoryPath)) {
      fs.mkdirSync(directoryPath);
    }
    assertDirectory(directoryPath, 'Owned scratch directory');
    return directoryPath;
  }

  function copyTreeManual(sourceRoot, destinationRoot) {
    const ownedScratch = getOwnedScratch();
    const canonicalSource = fs.realpathSync.native(sourceRoot);
    assertDirectory(canonicalSource, 'Export copy source');
    assert.ok(!fs.existsSync(destinationRoot), 'Copy destination already exists: ' + destinationRoot);
    const canonicalScratch = validateOwnedScratch(ownedScratch);
    assertWithin(canonicalScratch, destinationRoot, 'Copy destination');
    const sourceManifest = treeManifest(canonicalSource);
    fs.mkdirSync(destinationRoot);
    const copyDirectory = (sourceDirectory, destinationDirectory, relativeDirectory) => {
      for (const entry of fs.readdirSync(sourceDirectory, { withFileTypes: true }).sort((left, right) =>
        compareCodeUnits(left.name, right.name))) {
        const fromPath = path.join(sourceDirectory, entry.name);
        const toPath = path.join(destinationDirectory, entry.name);
        const relativePath = relativeDirectory ? path.join(relativeDirectory, entry.name) : entry.name;
        const stat = fs.lstatSync(fromPath);
        assert.ok(!stat.isSymbolicLink(), 'Refusing symlink/reparse source item: ' + relativePath);
        assert.ok(!isForbiddenExportPath(relativePath.replace(/\\/gu, '/')),
          'Refusing heap/UH/runtime artifact copy: ' + relativePath);
        assertWithin(canonicalSource, fromPath, 'Copy source item');
        assertWithin(canonicalScratch, toPath, 'Copy destination item');
        if (stat.isDirectory()) {
          fs.mkdirSync(toPath);
          copyDirectory(fromPath, toPath, relativePath);
        } else if (stat.isFile()) {
          fs.copyFileSync(fromPath, toPath, fs.constants.COPYFILE_EXCL);
        } else {
          throw new Error('Refusing non-file copy source: ' + relativePath);
        }
      }
    };
    copyDirectory(canonicalSource, destinationRoot, '');
    const copiedManifest = treeManifest(destinationRoot);
    assert.deepEqual(copiedManifest.files, sourceManifest.files, 'Manual fork copy changed file contents.');
    return copiedManifest;
  }



  return {
    assertDirectory,
    assertRegularFile,
    assertNoReparseAncestors,
    normalizePath,
    assertWithin,
    readJson,
    fileSha256,
    treeManifest,
    isForbiddenExportPath,
    hashManifest,
    compareCodeUnits,
    createOwnedScratch,
    validateOwnedScratch,
    assertNoReparseTree,
    cleanupOwnedScratch,
    makeRunPath,
    createOwnedDirectory,
    copyTreeManual,
  };
}

module.exports = { createNativeFileSupport };
