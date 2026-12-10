'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const iconv = require('iconv-lite');

const { verifyLegacyRecovery } = require('./recovery-legacy-proof.cjs');

function runGit(repositoryRoot, args, options = {}) {
  return execFileSync('git', ['-C', repositoryRoot, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  }).trim();
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let value = 0; value < table.length; value++) {
    let crc = value;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
    }
    table[value] = crc >>> 0;
  }
  return table;
})();

function crc32(contents) {
  let crc = 0xffffffff;
  for (const byte of contents) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function writeZipEntries(archivePath, entries) {
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const contents = entry.isDirectory ? Buffer.alloc(0) : Buffer.from(entry.contents);
    const checksum = crc32(contents);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(contents.length, 18);
    local.writeUInt32LE(contents.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, contents);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(contents.length, 20);
    central.writeUInt32LE(contents.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(entry.isDirectory ? 0x10 : 0, 38);
    central.writeUInt32LE(localOffset, 42);
    centralParts.push(central, name);
    localOffset += local.length + name.length + contents.length;
  }

  const centralOffset = localOffset;
  const centralSize = centralParts.reduce((size, part) => size + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralOffset, 16);
  end.writeUInt16LE(0, 20);
  fs.writeFileSync(archivePath, Buffer.concat([...localParts, ...centralParts, end]));
}

function createZipFromDirectory(sourceDirectory, archivePath) {
  const entries = [];
  function visit(directory, relative = '') {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        entries.push({ name: `${childRelative}/`, isDirectory: true });
        visit(fullPath, childRelative);
      } else {
        entries.push({ name: childRelative, contents: fs.readFileSync(fullPath) });
      }
    }
  }
  visit(sourceDirectory);
  writeZipEntries(archivePath, entries);
}

function createZipWithEntries(archivePath, names) {
  writeZipEntries(archivePath, names.map((name) => ({ name, contents: Buffer.from([1, 2, 3]) })));
}

function writeFile(root, relativePath, contents) {
  const destination = path.join(root, ...relativePath.split('/'));
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, contents);
}

function copyTree(source, destination) {
  fs.cpSync(source, destination, { recursive: true, dereference: false });
}

function makeFixture(scratchRoot, suffix, options = {}) {
  const repositoryRoot = path.join(scratchRoot, `repo-${suffix}`);
  const gitSource = path.join(scratchRoot, `git-source-${suffix}`);
  const baselineDirectory = path.join(repositoryRoot, `recovery-baseline-${suffix}`);
  const wipDirectory = path.join(repositoryRoot, `recovery-wip-${suffix}`);
  const archiveDirectory = path.join(repositoryRoot, 'suite-reports');
  const wipArchive = path.join(archiveDirectory, `wip-${suffix}.zip`);

  fs.mkdirSync(repositoryRoot, { recursive: true });
  fs.mkdirSync(gitSource, { recursive: true });
  runGit(repositoryRoot, ['init', '--quiet']);
  runGit(repositoryRoot, ['config', 'user.email', 'fixture@example.invalid']);
  runGit(repositoryRoot, ['config', 'user.name', 'Recovery Proof Fixture']);

  const baselineFiles = options.baselineFiles || {
    'alpha.txt': 'alpha contents\n',
    'duplicate-alpha.txt': 'alpha contents\n',
    'nested/beta.txt': 'beta contents\n',
  };
  for (const [relativePath, contents] of Object.entries(baselineFiles)) {
    writeFile(gitSource, relativePath, contents);
  }
  copyTree(gitSource, repositoryRoot);
  runGit(repositoryRoot, ['add', '--all']);
  runGit(repositoryRoot, ['commit', '--quiet', '-m', 'proof baseline']);
  const baselineCommit = runGit(repositoryRoot, ['rev-parse', 'HEAD']);

  copyTree(gitSource, baselineDirectory);
  const wipFiles = options.wipFiles || {
    'docs/status.txt': 'work in progress\n',
    'src/item.js': 'module.exports = 1;\n',
    'текст.txt': 'unicode ZIP name\n',
  };
  for (const [relativePath, contents] of Object.entries(wipFiles)) {
    writeFile(wipDirectory, relativePath, contents);
  }
  fs.mkdirSync(archiveDirectory, { recursive: true });
  createZipFromDirectory(wipDirectory, wipArchive);

  return { repositoryRoot, baselineCommit, baselineDirectory, wipArchive, wipDirectory, gitSource };
}

function proofOptions(fixture) {
  return {
    repositoryRoot: fixture.repositoryRoot,
    baselineCommit: fixture.baselineCommit,
    baselineDirectory: fixture.baselineDirectory,
    wipArchive: fixture.wipArchive,
    wipDirectory: fixture.wipDirectory,
  };
}

function fileTreeDigest(root) {
  const entries = [];
  function visit(directory, relative = '') {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        entries.push(`D\0${childRelative}`);
        visit(fullPath, childRelative);
      } else {
        const contents = fs.readFileSync(fullPath);
        entries.push(`F\0${childRelative}\0${crypto.createHash('sha256').update(contents).digest('hex')}`);
      }
    }
  }
  visit(root);
  return crypto.createHash('sha256').update(entries.sort().join('\n')).digest('hex');
}

async function expectRejected(promise, match) {
  await assert.rejects(promise, match);
}

async function main() {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'recovery-legacy-proof-'));
  const resolvedTemporaryRoot = path.resolve(temporaryRoot);
  assert.ok(resolvedTemporaryRoot.toLowerCase().startsWith(path.resolve(os.tmpdir()).toLowerCase()),
    'Test cleanup path must remain inside the operating system temporary directory.');

  try {
    const fixture = makeFixture(temporaryRoot, '101');
    const before = {
      baseline: fileTreeDigest(fixture.baselineDirectory),
      wip: fileTreeDigest(fixture.wipDirectory),
      archive: crypto.createHash('sha256').update(fs.readFileSync(fixture.wipArchive)).digest('hex'),
    };
    const receipt = await verifyLegacyRecovery(proofOptions(fixture));
    assert.equal(receipt.verified, true);
    assert.equal(receipt.targets.baselineDirectory, fs.realpathSync.native(fixture.baselineDirectory));
    assert.equal(receipt.targets.wipDirectory, fs.realpathSync.native(fixture.wipDirectory));
    assert.equal(receipt.baseline.fileCount, 3);
    assert.equal(receipt.baseline.totalBytes,
      Buffer.byteLength('alpha contents\n') * 2 + Buffer.byteLength('beta contents\n'));
    assert.equal(receipt.baseline.filenamesEncoding, 'utf8-identity');
    assert.equal(receipt.wip.fileCount, 3);
    assert.equal(receipt.wip.archiveSha256, before.archive);
    assert.equal(fileTreeDigest(fixture.baselineDirectory), before.baseline, 'Verifier changed the baseline input.');
    assert.equal(fileTreeDigest(fixture.wipDirectory), before.wip, 'Verifier changed the WIP input.');
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(fixture.wipArchive)).digest('hex'), before.archive,
      'Verifier changed the source ZIP.');

    const baselineChangedPath = path.join(fixture.baselineDirectory, 'alpha.txt');
    const originalBaselineContents = fs.readFileSync(baselineChangedPath);
    fs.writeFileSync(baselineChangedPath, 'ALPHA contents\n');
    await expectRejected(verifyLegacyRecovery(proofOptions(fixture)), /Baseline file contents differ/i);
    fs.writeFileSync(baselineChangedPath, originalBaselineContents);

    const baselineExtraPath = path.join(fixture.baselineDirectory, 'extra.txt');
    fs.writeFileSync(baselineExtraPath, 'extra');
    await expectRejected(verifyLegacyRecovery(proofOptions(fixture)), /file set|paths and directories/i);
    fs.rmSync(baselineExtraPath);

    const baselineMissingPath = path.join(fixture.baselineDirectory, 'nested', 'beta.txt');
    const savedBaselineMissingContents = fs.readFileSync(baselineMissingPath);
    fs.rmSync(baselineMissingPath);
    await expectRejected(verifyLegacyRecovery(proofOptions(fixture)), /file set|paths and directories/i);
    fs.writeFileSync(baselineMissingPath, savedBaselineMissingContents);

    const extraPath = path.join(fixture.wipDirectory, 'extra.txt');
    fs.writeFileSync(extraPath, 'extra');
    await expectRejected(verifyLegacyRecovery(proofOptions(fixture)), /extra|file set|directory set/i);
    fs.rmSync(extraPath);

    const changedPath = path.join(fixture.wipDirectory, 'docs', 'status.txt');
    const originalChangedContents = fs.readFileSync(changedPath);
    fs.writeFileSync(changedPath, 'altered work in progress\n');
    await expectRejected(verifyLegacyRecovery(proofOptions(fixture)), /size|hash|content|manifest/i);
    fs.writeFileSync(changedPath, originalChangedContents);

    const missingPath = path.join(fixture.wipDirectory, 'src', 'item.js');
    const savedMissingContents = fs.readFileSync(missingPath);
    fs.rmSync(missingPath);
    await expectRejected(verifyLegacyRecovery(proofOptions(fixture)), /missing|file set/i);
    fs.writeFileSync(missingPath, savedMissingContents);

    const emptyDirectory = path.join(fixture.baselineDirectory, 'empty-extra');
    fs.mkdirSync(emptyDirectory);
    await expectRejected(verifyLegacyRecovery(proofOptions(fixture)), /directory|extra/i);
    fs.rmSync(emptyDirectory, { recursive: true });

    const wipEmptyDirectory = path.join(fixture.wipDirectory, 'unlisted-empty');
    fs.mkdirSync(wipEmptyDirectory);
    await expectRejected(verifyLegacyRecovery(proofOptions(fixture)), /directory set/i);
    fs.rmSync(wipEmptyDirectory, { recursive: true });

    const wrongName = { ...proofOptions(fixture), baselineDirectory: path.join(fixture.repositoryRoot, 'baseline-101') };
    fs.mkdirSync(wrongName.baselineDirectory);
    await expectRejected(verifyLegacyRecovery(wrongName), /direct child|name|recovery-baseline/i);

    const outsideBaseline = path.join(temporaryRoot, 'recovery-baseline-102');
    copyTree(fixture.baselineDirectory, outsideBaseline);
    await expectRejected(verifyLegacyRecovery({ ...proofOptions(fixture), baselineDirectory: outsideBaseline }), /inside|direct child|repository/i);

    const orphanCommit = runGit(fixture.repositoryRoot, [
      'commit-tree', runGit(fixture.repositoryRoot, ['rev-parse', 'HEAD^{tree}']), '-m', 'unrelated commit',
    ]);
    await expectRejected(verifyLegacyRecovery({ ...proofOptions(fixture), baselineCommit: orphanCommit }), /ancestor|commit/i);

    const malformedZip = path.join(fixture.repositoryRoot, 'suite-reports', 'unsafe.zip');
    createZipWithEntries(malformedZip, ['../escape.txt']);
    await expectRejected(verifyLegacyRecovery({ ...proofOptions(fixture), wipArchive: malformedZip }), /unsafe|path|travers/i);

    const collidingZip = path.join(fixture.repositoryRoot, 'suite-reports', 'collision.zip');
    createZipWithEntries(collidingZip, ['item.txt', 'ITEM.txt']);
    await expectRejected(verifyLegacyRecovery({ ...proofOptions(fixture), wipArchive: collidingZip }), /collision|duplicate/i);

    const cp866Fixture = makeFixture(temporaryRoot, '103', {
      baselineFiles: { 'папка/путь.txt': 'unicode path contents\n' },
      wipFiles: { 'wip.txt': 'wip\n' },
    });
    const cp866Relative = iconv.decode(Buffer.from('папка/путь.txt', 'utf8'), 'cp866');
    const cp866Baseline = path.join(cp866Fixture.repositoryRoot, 'recovery-baseline-103');
    fs.rmSync(cp866Baseline, { recursive: true });
    writeFile(cp866Baseline, cp866Relative, 'unicode path contents\n');
    const cp866Receipt = await verifyLegacyRecovery(proofOptions(cp866Fixture));
    assert.equal(cp866Receipt.baseline.filenamesEncoding, 'cp866-transcoded');

    const mixedFixture = makeFixture(temporaryRoot, '105', {
      baselineFiles: { 'первый.txt': 'first\n', 'второй.txt': 'second\n' },
      wipFiles: { 'wip.txt': 'wip\n' },
    });
    fs.rmSync(mixedFixture.baselineDirectory, { recursive: true });
    writeFile(mixedFixture.baselineDirectory,
      iconv.decode(Buffer.from('первый.txt', 'utf8'), 'cp866'), 'first\n');
    writeFile(mixedFixture.baselineDirectory, 'второй.txt', 'second\n');
    await expectRejected(verifyLegacyRecovery(proofOptions(mixedFixture)), /whole-tree|paths and directories/i);

    const linkedFixture = makeFixture(temporaryRoot, '104');
    const linkPath = path.join(linkedFixture.baselineDirectory, 'linked-dir');
    const outsideDirectory = path.join(temporaryRoot, 'linked-outside');
    fs.mkdirSync(outsideDirectory);
    writeFile(outsideDirectory, 'outside.txt', 'outside');
    let linkCreated = false;
    try {
      fs.symlinkSync(outsideDirectory, linkPath, 'junction');
      linkCreated = true;
    } catch (error) {
      if (!['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) {
        throw error;
      }
    }
    if (linkCreated) {
      await expectRejected(verifyLegacyRecovery(proofOptions(linkedFixture)), /reparse|symbolic|link/i);
    }

    const cliArgs = [
      'scripts/recovery-legacy-proof.cjs',
      '--repositoryRoot', fixture.repositoryRoot,
      '--baselineCommit', fixture.baselineCommit,
      '--baselineDirectory', fixture.baselineDirectory,
      '--wipArchive', fixture.wipArchive,
      '--wipDirectory', fixture.wipDirectory,
    ];
    const cli = spawnSync(process.execPath, cliArgs, { encoding: 'utf8', cwd: path.resolve(__dirname, '..') });
    assert.equal(cli.status, 0, cli.stderr || cli.stdout);
    assert.equal(JSON.parse(cli.stdout).verified, true);

    process.stdout.write('recovery-legacy-proof: all runtime checks passed\n');
  } finally {
    fs.rmSync(resolvedTemporaryRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
