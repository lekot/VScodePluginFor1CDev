'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const yauzl = require('yauzl');
const iconv = require('iconv-lite');

const MAX_FILES = 3000;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 12000;
const ENCODINGS = [
  { name: 'utf8-identity', decode: (name) => new TextDecoder('utf-8', { fatal: true }).decode(name) },
  { name: 'cp866-transcoded', decode: (name) => iconv.decode(name, 'cp866') },
];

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

function fail(message) {
  throw new Error(message);
}

function normalizePathKey(value) {
  const normalized = path.normalize(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function assertNoReparseAncestors(target, label) {
  const absolute = path.resolve(target);
  const parsed = path.parse(absolute);
  let current = parsed.root;
  const rest = absolute.slice(parsed.root.length).split(/[\\/]+/).filter(Boolean);
  for (const component of rest) {
    current = path.join(current, component);
    let stats;
    try {
      stats = fs.lstatSync(current);
    } catch (error) {
      fail(`${label} has an unreadable path component '${current}': ${error.message}`);
    }
    if (stats.isSymbolicLink()) {
      fail(`${label} traverses a symbolic link or reparse point: ${current}`);
    }
  }
}

function canonicalExisting(target, label, kind) {
  if (typeof target !== 'string' || target.trim() === '') fail(`${label} is required.`);
  const absolute = path.resolve(target);
  assertNoReparseAncestors(absolute, label);
  let stats;
  let canonical;
  try {
    stats = fs.lstatSync(absolute);
    canonical = fs.realpathSync.native(absolute);
  } catch (error) {
    fail(`${label} does not exist or cannot be resolved: ${error.message}`);
  }
  if (stats.isSymbolicLink()) fail(`${label} cannot be a symbolic link or reparse point.`);
  if (kind === 'directory' && !stats.isDirectory()) fail(`${label} must be a directory.`);
  if (kind === 'file' && !stats.isFile()) fail(`${label} must be a regular file.`);
  return canonical;
}

function isWithin(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

function assertPathWithin(root, target, label) {
  if (!isWithin(root, target)) fail(`${label} must remain inside the repository root.`);
}

function assertDirectChild(root, target, label, pattern) {
  if (normalizePathKey(path.dirname(target)) !== normalizePathKey(root)) {
    fail(`${label} must be a direct child of the repository root.`);
  }
  if (!pattern.test(path.basename(target))) {
    fail(`${label} name must match ${pattern.source}.`);
  }
}

function validateRelativePath(value, label) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) {
    fail(`${label} has an empty or overlong relative path.`);
  }
  if (value.startsWith('/') || value.includes('\\') || value.includes('\0') || value.includes(':')) {
    fail(`${label} contains an unsafe path: ${JSON.stringify(value)}.`);
  }
  const parts = value.split('/');
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..' || part.endsWith('.') || part.endsWith(' ')) {
      fail(`${label} contains an unsafe path segment: ${JSON.stringify(value)}.`);
    }
    if (/[<>"|?*]/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) {
      fail(`${label} contains a path that cannot be represented safely on Windows: ${JSON.stringify(value)}.`);
    }
    if (part.toLowerCase() === '.git') fail(`${label} cannot include a .git entry.`);
  }
  return value;
}

function addUniquePath(map, relativePath, kind, label) {
  const key = relativePath.toLowerCase();
  const previous = map.get(key);
  if (previous) {
    fail(`${label} has a duplicate or case-colliding ${kind} path '${relativePath}' (conflicts with '${previous.path}').`);
  }
  map.set(key, { path: relativePath, kind });
}

function directoryClosure(filePaths) {
  const directories = new Set();
  for (const filePath of filePaths) {
    const parts = filePath.split('/');
    for (let index = 1; index < parts.length; index++) {
      directories.add(parts.slice(0, index).join('/'));
    }
  }
  return directories;
}

function comparePathSets(expected, actual, label) {
  const expectedSorted = [...expected].sort();
  const actualSorted = [...actual].sort();
  if (expectedSorted.length !== actualSorted.length) return false;
  for (let index = 0; index < expectedSorted.length; index++) {
    if (expectedSorted[index] !== actualSorted[index]) return false;
  }
  return true;
}

async function walkTree(root, label) {
  const files = new Map();
  const directories = new Map();
  const allPaths = new Map();

  async function visit(directory, relativeParent) {
    const names = await fs.promises.readdir(directory);
    names.sort();
    for (const name of names) {
      const relativePath = validateRelativePath(relativeParent ? `${relativeParent}/${name}` : name, label);
      const fullPath = path.join(directory, name);
      const stats = await fs.promises.lstat(fullPath);
      if (stats.isSymbolicLink()) fail(`${label} contains a symbolic link or reparse point: ${relativePath}.`);
      if (stats.isDirectory()) {
        addUniquePath(allPaths, relativePath, 'directory', label);
        directories.set(relativePath, fullPath);
        await visit(fullPath, relativePath);
      } else if (stats.isFile()) {
        addUniquePath(allPaths, relativePath, 'file', label);
        if (files.size >= MAX_FILES) fail(`${label} exceeds the ${MAX_FILES}-file limit.`);
        files.set(relativePath, { path: relativePath, fullPath, size: stats.size });
      } else {
        fail(`${label} contains a non-regular filesystem entry: ${relativePath}.`);
      }
    }
  }

  await visit(root, '');
  let totalBytes = 0;
  for (const file of files.values()) {
    totalBytes += file.size;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > MAX_TOTAL_BYTES) {
      fail(`${label} exceeds the ${MAX_TOTAL_BYTES}-byte limit.`);
    }
  }
  return { files, directories, totalBytes };
}

function gitOutput(repositoryRoot, args, options = {}) {
  try {
    return execFileSync('git', ['-C', repositoryRoot, ...args], {
      encoding: null,
      maxBuffer: MAX_TOTAL_BYTES + 16 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...options,
    });
  } catch (error) {
    const stderr = error.stderr ? Buffer.from(error.stderr).toString('utf8').trim() : '';
    fail(`Git ${args[0]} failed${stderr ? `: ${stderr}` : `: ${error.message}`}.`);
  }
}

function gitText(repositoryRoot, args) {
  return gitOutput(repositoryRoot, args).toString('utf8').trim();
}

function parseGitTree(repositoryRoot, commit, objectFormat) {
  const output = gitOutput(repositoryRoot, ['ls-tree', '-r', '-z', '--full-tree', commit]);
  const records = output.toString('binary').split('\0').filter(Boolean);
  if (records.length === 0 || records.length > MAX_FILES) {
    fail(`Baseline commit must contain between 1 and ${MAX_FILES} tracked files.`);
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const entries = [];
  const casePaths = new Map();
  for (const record of records) {
    const tab = record.indexOf('\t');
    if (tab < 0) fail('Git returned a malformed tree entry.');
    const metadata = record.slice(0, tab).split(' ');
    const rawPath = Buffer.from(record.slice(tab + 1), 'binary');
    if (metadata.length !== 3 || !['100644', '100755'].includes(metadata[0]) || metadata[1] !== 'blob') {
      fail('Baseline commit contains a symlink, submodule, or unsupported Git entry type.');
    }
    const oid = metadata[2];
    if (!new RegExp(`^[0-9a-f]{${objectFormat === 'sha256' ? 64 : 40}}$`).test(oid)) {
      fail('Git returned an invalid blob object identifier.');
    }
    let utf8Path;
    try {
      utf8Path = decoder.decode(rawPath);
    } catch {
      fail('Baseline commit contains a filename that is not valid UTF-8.');
    }
    const pathKey = utf8Path.toLowerCase();
    if (casePaths.has(pathKey)) {
      fail(`Baseline commit has a case-colliding path '${utf8Path}'.`);
    }
    casePaths.set(pathKey, utf8Path);
    entries.push({ rawPath, utf8Path, oid, size: null });
  }

  const objectIds = [...new Set(entries.map((entry) => entry.oid))];
  const checked = gitOutput(repositoryRoot, ['cat-file', '--batch-check'], {
    input: Buffer.from(`${objectIds.join('\n')}\n`, 'ascii'),
  }).toString('ascii').trimEnd().split('\n');
  if (checked.length !== objectIds.length) fail('Git returned an incomplete batch of baseline blob metadata.');
  const sizes = new Map();
  for (let index = 0; index < checked.length; index++) {
    const parts = checked[index].split(' ');
    if (parts.length !== 3 || parts[0] !== objectIds[index] || parts[1] !== 'blob' || !/^\d+$/.test(parts[2])) {
      fail(`Baseline Git object '${objectIds[index]}' is not a regular blob.`);
    }
    const size = Number(parts[2]);
    if (!Number.isSafeInteger(size)) fail('Baseline Git blob has an unsupported size.');
    sizes.set(objectIds[index], size);
  }
  let totalBytes = 0;
  for (const entry of entries) {
    entry.size = sizes.get(entry.oid);
    totalBytes += entry.size;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > MAX_TOTAL_BYTES) {
      fail(`Baseline commit exceeds the ${MAX_TOTAL_BYTES}-byte limit.`);
    }
  }
  return { entries, totalBytes };
}

function mapGitEntries(entries, encoding) {
  const files = new Map();
  const allPaths = new Map();
  try {
    for (const entry of entries) {
      const relativePath = validateRelativePath(encoding.decode(entry.rawPath), 'Baseline Git tree');
      addUniquePath(allPaths, relativePath, 'file', 'Baseline Git tree');
      files.set(relativePath, { ...entry, path: relativePath });
    }
    const directories = directoryClosure(files.keys());
    for (const directory of directories) {
      const key = directory.toLowerCase();
      const previous = allPaths.get(key);
      if (previous && (previous.kind !== 'directory' || previous.path !== directory)) {
        fail(`Git path conflicts with or case-collides with directory '${directory}'.`);
      }
      if (!previous) allPaths.set(key, { path: directory, kind: 'directory' });
    }
    return { valid: true, files, directories };
  } catch (error) {
    return { valid: false, error };
  }
}

function gitTreeHashAlgorithm(repositoryRoot) {
  const format = gitText(repositoryRoot, ['rev-parse', '--show-object-format']);
  if (format === 'sha1' || format === 'sha256') return format;
  fail(`Unsupported Git object format '${format}'.`);
}

async function hashGitBlob(file, entry, algorithm) {
  if (file.size !== entry.size) fail(`Baseline file size differs from Git: ${entry.path}.`);
  const hash = crypto.createHash(algorithm);
  hash.update(Buffer.from(`blob ${entry.size}\0`, 'ascii'));
  let byteCount = 0;
  for await (const chunk of fs.createReadStream(file.fullPath)) {
    byteCount += chunk.length;
    if (byteCount > entry.size) fail(`Baseline file grew while being verified: ${entry.path}.`);
    hash.update(chunk);
  }
  if (byteCount !== entry.size || hash.digest('hex') !== entry.oid) {
    fail(`Baseline file contents differ from Git: ${entry.path}.`);
  }
}

function updateCrc(crc, chunk) {
  let value = crc;
  for (const byte of chunk) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return value >>> 0;
}

function decodeZipName(entry) {
  const rawName = Buffer.isBuffer(entry.fileNameRaw) ? entry.fileNameRaw : entry.fileName;
  if (!Buffer.isBuffer(rawName)) fail('ZIP reader did not provide the raw filename bytes.');
  if (entry.generalPurposeBitFlag & 0x0800) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(rawName);
    } catch {
      fail('ZIP contains a filename flagged as UTF-8 that is not valid UTF-8.');
    }
  }
  return iconv.decode(rawName, 'cp437');
}

function readZipEntries(archivePath) {
  return new Promise((resolve, reject) => {
    yauzl.open(archivePath, {
      lazyEntries: true,
      autoClose: true,
      decodeStrings: false,
      validateEntrySizes: true,
    }, (openError, zipFile) => {
      if (openError) return reject(new Error(`Cannot read source ZIP: ${openError.message}`));
      if (zipFile.entryCount > MAX_ZIP_ENTRIES) {
        zipFile.close();
        return reject(new Error(`Source ZIP exceeds the ${MAX_ZIP_ENTRIES}-entry limit.`));
      }

      const entries = [];
      let fileCount = 0;
      let totalBytes = 0;
      let settled = false;
      const rejectZip = (error) => {
        if (settled) return;
        settled = true;
        try { zipFile.close(); } catch { /* The stream may already be closed. */ }
        reject(error);
      };
      zipFile.on('error', rejectZip);
      zipFile.on('end', () => {
        if (settled) return;
        settled = true;
        resolve({ entries, fileCount, totalBytes });
      });
      zipFile.on('entry', (entry) => {
        let name;
        try {
          name = decodeZipName(entry);
          const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
          if (mode === 0xa000) fail(`Source ZIP contains a symbolic link: ${name}.`);
          const attributeDirectory = (entry.externalFileAttributes & 0x10) !== 0 || mode === 0x4000;
          const trailingSlash = name.endsWith('/');
          const isDirectory = trailingSlash || attributeDirectory;
          if (trailingSlash !== attributeDirectory && mode !== 0) {
            fail(`Source ZIP has a directory entry with inconsistent attributes: ${name}.`);
          }
          if (isDirectory) {
            if (!trailingSlash) fail(`Source ZIP directory entry must end with '/': ${name}.`);
            if (entry.uncompressedSize !== 0) fail(`Source ZIP directory entry contains data: ${name}.`);
            const relativePath = validateRelativePath(name.slice(0, -1), 'Source ZIP');
            entries.push({ path: relativePath, isDirectory: true, size: 0 });
            zipFile.readEntry();
            return;
          }

          const relativePath = validateRelativePath(name, 'Source ZIP');
          if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0 ||
              entry.uncompressedSize > MAX_TOTAL_BYTES || totalBytes + entry.uncompressedSize > MAX_TOTAL_BYTES) {
            fail(`Source ZIP exceeds the ${MAX_TOTAL_BYTES}-byte expanded size limit.`);
          }
          if (++fileCount > MAX_FILES) fail(`Source ZIP exceeds the ${MAX_FILES}-file limit.`);
          zipFile.openReadStream(entry, (streamError, stream) => {
            if (streamError) return rejectZip(new Error(`Cannot read ZIP entry '${relativePath}': ${streamError.message}`));
            const hash = crypto.createHash('sha256');
            let actualSize = 0;
            let crc = 0xffffffff;
            stream.on('data', (chunk) => {
              actualSize += chunk.length;
              if (actualSize > entry.uncompressedSize || totalBytes + actualSize > MAX_TOTAL_BYTES) {
                stream.destroy(new Error(`ZIP entry exceeded its declared or bounded size: ${relativePath}.`));
                return;
              }
              hash.update(chunk);
              crc = updateCrc(crc, chunk);
            });
            stream.on('error', (error) => rejectZip(new Error(`Cannot verify ZIP entry '${relativePath}': ${error.message}`)));
            stream.on('end', () => {
              if (actualSize !== entry.uncompressedSize || ((crc ^ 0xffffffff) >>> 0) !== entry.crc32) {
                return rejectZip(new Error(`Source ZIP entry size or CRC is invalid: ${relativePath}.`));
              }
              totalBytes += actualSize;
              entries.push({ path: relativePath, isDirectory: false, size: actualSize, sha256: hash.digest('hex') });
              zipFile.readEntry();
            });
          });
        } catch (error) {
          rejectZip(error);
        }
      });
      zipFile.readEntry();
    });
  });
}

async function hashFileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  for await (const chunk of fs.createReadStream(filePath)) {
    bytes += chunk.length;
    if (bytes > MAX_ARCHIVE_BYTES) fail(`Source ZIP exceeds the ${MAX_ARCHIVE_BYTES}-byte archive limit.`);
    hash.update(chunk);
  }
  return { bytes, sha256: hash.digest('hex') };
}

function manifestSha256(files) {
  const hash = crypto.createHash('sha256');
  const sorted = [...files].sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  for (const file of sorted) {
    hash.update(file.path, 'utf8');
    hash.update('\0', 'utf8');
    hash.update(String(file.size), 'ascii');
    hash.update('\0', 'utf8');
    hash.update(file.contentSha256 || file.oid, 'ascii');
    hash.update('\n', 'utf8');
  }
  return hash.digest('hex');
}

function ensureNoCollisions(entries, label) {
  const paths = new Map();
  for (const entry of entries) addUniquePath(paths, entry.path, entry.isDirectory ? 'directory' : 'file', label);
  for (const entry of entries) {
    const parts = entry.path.split('/');
    for (let index = 1; index < parts.length; index++) {
      const parent = parts.slice(0, index).join('/');
      const key = parent.toLowerCase();
      const previous = paths.get(key);
      if (previous && (previous.kind !== 'directory' || previous.path !== parent)) {
        fail(`${label} path '${previous.path}' conflicts with nested path '${entry.path}'.`);
      }
      if (!previous) paths.set(key, { path: parent, kind: 'directory' });
    }
  }
  return paths;
}

function compareFileMaps(expected, actual, label) {
  const expectedPaths = new Set(expected.keys());
  const actualPaths = new Set(actual.keys());
  if (!comparePathSets(expectedPaths, actualPaths, label)) {
    const missing = [...expectedPaths].filter((filePath) => !actualPaths.has(filePath));
    const extra = [...actualPaths].filter((filePath) => !expectedPaths.has(filePath));
    fail(`${label} file set differs (missing: ${missing.slice(0, 5).join(', ') || 'none'}; extra: ${extra.slice(0, 5).join(', ') || 'none'}).`);
  }
}

function parseCommit(commit) {
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(commit)) {
    fail('baselineCommit must be a full 40- or 64-character Git object identifier.');
  }
}

async function verifyLegacyRecovery(options) {
  if (!options || typeof options !== 'object') fail('Verifier options are required.');
  const repositoryRoot = canonicalExisting(options.repositoryRoot, 'repositoryRoot', 'directory');
  const gitRoot = gitText(repositoryRoot, ['rev-parse', '--show-toplevel']);
  const canonicalGitRoot = canonicalExisting(gitRoot, 'Git repository root', 'directory');
  if (normalizePathKey(repositoryRoot) !== normalizePathKey(canonicalGitRoot)) {
    fail('repositoryRoot must be the root directory of the Git repository.');
  }

  const baselineDirectory = canonicalExisting(options.baselineDirectory, 'baselineDirectory', 'directory');
  const wipDirectory = canonicalExisting(options.wipDirectory, 'wipDirectory', 'directory');
  const wipArchive = canonicalExisting(options.wipArchive, 'wipArchive', 'file');
  assertDirectChild(repositoryRoot, baselineDirectory, 'baselineDirectory', /^recovery-baseline-\d+$/);
  assertDirectChild(repositoryRoot, wipDirectory, 'wipDirectory', /^recovery-wip-\d+$/);
  assertPathWithin(repositoryRoot, baselineDirectory, 'baselineDirectory');
  assertPathWithin(repositoryRoot, wipDirectory, 'wipDirectory');
  assertPathWithin(repositoryRoot, wipArchive, 'wipArchive');
  if (isWithin(baselineDirectory, wipArchive) || isWithin(wipDirectory, wipArchive)) {
    fail('wipArchive must be outside the baseline and WIP directories.');
  }

  parseCommit(options.baselineCommit);
  const objectFormat = gitTreeHashAlgorithm(repositoryRoot);
  if (options.baselineCommit.length !== (objectFormat === 'sha256' ? 64 : 40)) {
    fail(`baselineCommit length does not match the repository's ${objectFormat} object format.`);
  }
  const resolvedCommit = gitText(repositoryRoot, [
    'rev-parse', '--verify', '--quiet', '--end-of-options', `${options.baselineCommit}^{commit}`,
  ]);
  if (resolvedCommit.toLowerCase() !== options.baselineCommit.toLowerCase()) {
    fail('baselineCommit did not resolve to the supplied full commit identifier.');
  }
  try {
    execFileSync('git', ['-C', repositoryRoot, 'merge-base', '--is-ancestor', resolvedCommit, 'HEAD'], {
      stdio: 'ignore',
    });
  } catch {
    fail('baselineCommit must be an ancestor of the repository HEAD.');
  }

  const baselineTree = parseGitTree(repositoryRoot, resolvedCommit, objectFormat);
  const actualBaseline = await walkTree(baselineDirectory, 'baselineDirectory');
  const mappings = ENCODINGS.map((encoding) => ({
    encoding,
    ...mapGitEntries(baselineTree.entries, encoding),
  })).filter((mapping) => mapping.valid);
  const matchedMappings = mappings.filter((mapping) =>
    comparePathSets(mapping.files.keys(), actualBaseline.files.keys(), 'baseline file paths') &&
    comparePathSets(mapping.directories, actualBaseline.directories.keys(), 'baseline directory paths'));
  if (matchedMappings.length === 0) {
    fail('baselineDirectory paths and directories do not match the Git tree under one whole-tree UTF-8 or CP866 mapping.');
  }
  if (matchedMappings.length > 1) {
    const signature = (mapping) => [...mapping.files.values()]
      .map((entry) => `${entry.path}\0${entry.oid}`).sort().join('\n');
    const first = signature(matchedMappings[0]);
    const second = signature(matchedMappings[1]);
    if (first !== second) fail('baselineDirectory matches multiple distinct filename encodings.');
  }
  const selectedMapping = matchedMappings.find((mapping) => mapping.encoding.name === 'utf8-identity') || matchedMappings[0];
  for (const [relativePath, entry] of selectedMapping.files) {
    await hashGitBlob(actualBaseline.files.get(relativePath), entry, objectFormat);
  }
  const baselineManifestSha256 = manifestSha256([...selectedMapping.files.values()].map((entry) => ({
    path: entry.path,
    size: entry.size,
    oid: entry.oid,
  })));

  const archiveStats = fs.statSync(wipArchive);
  if (archiveStats.size > MAX_ARCHIVE_BYTES) fail(`wipArchive exceeds the ${MAX_ARCHIVE_BYTES}-byte archive limit.`);
  const archiveHashBefore = await hashFileSha256(wipArchive);
  const zipManifest = await readZipEntries(wipArchive);
  if (zipManifest.fileCount === 0) fail('wipArchive must contain at least one file.');
  ensureNoCollisions(zipManifest.entries, 'Source ZIP');
  const zipFiles = new Map(zipManifest.entries.filter((entry) => !entry.isDirectory).map((entry) => [entry.path, entry]));
  const zipDirectories = new Set(zipManifest.entries.filter((entry) => entry.isDirectory).map((entry) => entry.path));
  const actualWip = await walkTree(wipDirectory, 'wipDirectory');
  compareFileMaps(zipFiles, actualWip.files, 'wipDirectory and source ZIP');
  const expectedWipDirectories = new Set([
    ...directoryClosure(zipFiles.keys()),
    ...directoryClosure(zipDirectories),
    ...zipDirectories,
  ]);
  if (!comparePathSets(expectedWipDirectories, actualWip.directories.keys(), 'wipDirectory directory paths')) {
    fail('wipDirectory directory set differs from the closure of source ZIP paths and explicit ZIP directories.');
  }
  const wipFilesForManifest = [];
  for (const [relativePath, zipEntry] of zipFiles) {
    const actual = actualWip.files.get(relativePath);
    if (actual.size !== zipEntry.size) fail(`WIP file size differs from source ZIP: ${relativePath}.`);
    const actualHash = crypto.createHash('sha256');
    let actualSize = 0;
    for await (const chunk of fs.createReadStream(actual.fullPath)) {
      actualSize += chunk.length;
      if (actualSize > zipEntry.size || actualSize > MAX_TOTAL_BYTES) {
        fail(`WIP file grew while being verified: ${relativePath}.`);
      }
      actualHash.update(chunk);
    }
    const contentSha256 = actualHash.digest('hex');
    if (actualSize !== zipEntry.size || contentSha256 !== zipEntry.sha256) {
      fail(`WIP file contents differ from source ZIP: ${relativePath}.`);
    }
    wipFilesForManifest.push({ path: relativePath, size: zipEntry.size, contentSha256: zipEntry.sha256 });
  }

  const archiveHash = await hashFileSha256(wipArchive);
  if (archiveHashBefore.bytes !== archiveStats.size || archiveHash.bytes !== archiveStats.size ||
      archiveHash.sha256 !== archiveHashBefore.sha256) {
    fail('wipArchive changed while being verified.');
  }
  return {
    schemaVersion: 1,
    verified: true,
    targets: {
      repositoryRoot,
      baselineCommit: resolvedCommit,
      baselineDirectory,
      wipArchive,
      wipDirectory,
    },
    baseline: {
      sourceCommit: resolvedCommit,
      filenamesEncoding: selectedMapping.encoding.name,
      fileCount: selectedMapping.files.size,
      totalBytes: baselineTree.totalBytes,
      manifestSha256: baselineManifestSha256,
    },
    wip: {
      archiveSha256: archiveHash.sha256,
      fileCount: zipManifest.fileCount,
      totalBytes: zipManifest.totalBytes,
      manifestSha256: manifestSha256(wipFilesForManifest),
    },
  };
}

function parseArguments(argv) {
  const options = {};
  const supported = new Set([
    'repositoryRoot', 'baselineCommit', 'baselineDirectory', 'wipArchive', 'wipDirectory',
  ]);
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (!argument.startsWith('--')) fail(`Unexpected argument '${argument}'.`);
    const name = argument.slice(2);
    if (!supported.has(name)) fail(`Unknown option '${argument}'.`);
    if (Object.prototype.hasOwnProperty.call(options, name)) fail(`Option '${argument}' was supplied more than once.`);
    if (index + 1 >= argv.length || argv[index + 1].startsWith('--')) fail(`Option '${argument}' requires a value.`);
    options[name] = argv[++index];
  }
  for (const name of supported) if (!options[name]) fail(`Missing required option --${name}.`);
  return options;
}

if (require.main === module) {
  Promise.resolve().then(() => verifyLegacyRecovery(parseArguments(process.argv.slice(2))))
    .then((receipt) => process.stdout.write(`${JSON.stringify(receipt)}\n`))
    .catch((error) => {
      process.stderr.write(`recovery-legacy-proof: ${error.message}\n`);
      process.exitCode = 1;
    });
}

module.exports = { verifyLegacyRecovery };
