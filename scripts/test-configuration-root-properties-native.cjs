#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createNativeXmlSupport } = require('./configuration-root-properties-native-xml.cjs');
const { createNativeFileSupport } = require('./configuration-root-properties-native-files.cjs');
const { createNativeFinalizationSupport } = require('./configuration-root-properties-native-finalization.cjs');
const {
  createNativeRestorationSteps,
  runNativeRestorationSteps,
  safeNativeLog,
} = require('./configuration-root-properties-native-restoration.cjs');
const { TextDecoder } = require('node:util');

const REPOSITORY_ROOT = path.resolve(__dirname, '..');
const OUT_ROOT = path.join(REPOSITORY_ROOT, 'out');
const SUITE_REPORTS = path.join(REPOSITORY_ROOT, 'suite-reports');
const REPORT_PATH = path.join(SUITE_REPORTS, 'configuration-root-properties-native-last.json');
const BASELINE_REPORT_PATH = path.join(SUITE_REPORTS, 'cfe-public-merge-native-supplemental.json');
const EXPECTED_IB_ROOT = 'C:\\Users\\Максим\\AppData\\Local\\Temp\\cfe-property-state-native-165a1502e2f946379cf5cc595e784d18';
const EXPECTED_EXTENSION_NAME = 'CDT336B';
const EXPECTED_EXTENSION_UUID = '4f648ba0-ffa9-4dc0-8555-b6a4fd5ebb6a';
const CFE_SPEC_PATH = 'C:\\reps\\cc-1c-skills\\docs\\1c-extension-spec.md';
const SOURCE_FIXTURE_ROOT = path.join(REPOSITORY_ROOT, 'test', 'fixtures', 'compareMerge', 'extensions', 'native-2.20', 'base');
const OWNERSHIP_MARKER_NAME = '.codex-root-properties-native-owned.json';
const TEMP_PREFIX = '.tmp-root-properties-native-';
const COMMAND_TIMEOUT_MS = 180000;
const MAX_COMMAND_LOG_CHARS = 3000;
const MAX_EXPORT_FILES = 64;
const MAX_EXPORT_BYTES = 64 * 1024 * 1024;
const MAX_SCRATCH_FILES = 768;
const MAX_SCRATCH_BYTES = 256 * 1024 * 1024;
const MAX_REPORT_BYTES = 1024 * 1024;
const MAX_RUNTIME_FILES = 2048;
class NativeCommandFailure extends Error {
  constructor(description, record, blocked = false) {
    super(description + ' failed (status=' + String(record.status) + ').');
    this.name = 'NativeCommandFailure';
    this.description = description;
    this.record = record;
    this.blocked = blocked;
  }
}

const report = {
  schemaVersion: 1,
  objective: 'configuration-root-properties-native-acceptance',
  status: 'running',
  startedAt: new Date().toISOString(),
  stage: 'cli-preflight',
  knownBaseline: {},
  commands: [],
  exports: {},
  cfe217Candidate: { status: 'not-prepared' },
  compare: {},
  native: {},
  restoration: { status: 'not-required' },
  cleanup: { status: 'not-started' },
};

let dom;
let xmlSupport;
let compareService;
let rootPropertiesFacade;
let mutationSupport;
let ownedScratch;
let canonicalIbRoot;
let ibcmdPath;
let dbPath;
let dataPath;
let originalCfRoot;
let originalCfeRoot;
let originalCfIdentity;
let originalCfeIdentity;
let nativeImportAttempted = false;
let runtimeFiles = new Map();
let primaryError;
let restorationError;
let restorationPassed = false;

const fileSupport = createNativeFileSupport({
  fs,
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
  getOwnedScratch: () => ownedScratch,
  errorMessage,
});
const finalizationSupport = createNativeFinalizationSupport({
  fs,
  crypto,
  path,
  suiteReports: SUITE_REPORTS,
  tempPrefix: TEMP_PREFIX,
  ownershipMarkerName: OWNERSHIP_MARKER_NAME,
  maxReportBytes: MAX_REPORT_BYTES,
  files: fileSupport,
  errorMessage,
  verifyRestoration(roots, allowedNames) {
    return verifyExportedRestoration({ ...roots, allowedNames });
  },
});
const {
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
} = fileSupport;

function parseCli(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--help' || token === '-h') {
      return { help: true };
    }
    if (typeof token !== 'string' || !token.startsWith('--')) {
      throw new Error('Unexpected argument: ' + String(token));
    }
    const separator = token.indexOf('=');
    const name = separator < 0 ? token : token.slice(0, separator);
    const inlineValue = separator < 0 ? undefined : token.slice(separator + 1);
    if (name !== '--ib-root' && name !== '--ibcmd') {
      throw new Error('Unsupported option: ' + name);
    }
    if (values.has(name)) {
      throw new Error('Duplicate option: ' + name);
    }
    const value = inlineValue === undefined ? argv[++index] : inlineValue;
    if (typeof value !== 'string' || value.trim() === '' || value.startsWith('--')) {
      throw new Error('Missing value for ' + name);
    }
    values.set(name, value.trim());
  }
  if (!values.has('--ib-root') || !values.has('--ibcmd')) {
    throw new Error('Both --ib-root and --ibcmd are required for this owned-infobase acceptance run.');
  }
  return { ibRoot: values.get('--ib-root'), ibcmd: values.get('--ibcmd') };
}

function usage() {
  return [
    'Usage:',
    '  node scripts/test-configuration-root-properties-native.cjs --ib-root <known-existing-root> --ibcmd <ibcmd.exe>',
    '  node scripts/test-configuration-root-properties-native.cjs --finalize-restoration <attempt-report.json>',
    '',
    'This script accepts only the existing owned infobase and never creates or deletes an infobase.',
    'The finalization command never invokes ibcmd; it verifies restored exports before removing owned scratch.',
    'A relative attempt-report path is resolved from suite-reports; absolute paths must point directly there.',
  ].join('\n');
}

function preflight(cli) {
  assertDirectory(SUITE_REPORTS, 'suite-reports');
  assertNoReparseAncestors(cli.ibRoot);
  assertNoReparseAncestors(cli.ibcmd);

  const suppliedRoot = fs.realpathSync.native(path.resolve(cli.ibRoot));
  const knownRoot = fs.realpathSync.native(EXPECTED_IB_ROOT);
  assert.equal(normalizePath(suppliedRoot), normalizePath(knownRoot), 'Refusing an infobase outside the known baseline.');
  canonicalIbRoot = suppliedRoot;

  dbPath = path.join(canonicalIbRoot, 'db');
  dataPath = path.join(canonicalIbRoot, 'data');
  assertDirectory(dbPath, 'Existing infobase db');
  assertDirectory(dataPath, 'Existing infobase data');
  assertRegularFile(path.join(dbPath, '1Cv8.1CD'), 'Existing file infobase database');

  ibcmdPath = fs.realpathSync.native(path.resolve(cli.ibcmd));
  assertRegularFile(ibcmdPath, 'ibcmd');

  const currentUser = os.userInfo().username;
  const currentMachine = os.hostname();
  const ownerReport = readJson(BASELINE_REPORT_PATH, 'Known native baseline report');
  const reportDatabase = fs.realpathSync.native(ownerReport.reusedDatabase);
  const reportOwner = String(ownerReport.ibOwner || '');
  const expectedCurrentOwner = currentMachine + '\\' + currentUser;
  assert.equal(normalizePath(reportDatabase), normalizePath(canonicalIbRoot), 'Baseline report belongs to a different infobase.');
  assert.equal(ownerReport.extension, EXPECTED_EXTENSION_NAME, 'Baseline report names a different extension.');
  assert.equal(reportOwner.toLocaleLowerCase('en-US'), expectedCurrentOwner.toLocaleLowerCase('en-US'),
    'Baseline report owner does not match the current Windows identity.');
  assert.equal(ownerReport.status, 'native-output-passed-semantic-restore-verified',
    'Known native baseline report does not contain a verified restore result.');

  assertRegularFile(CFE_SPEC_PATH, 'Local CFE 2.17 specification');
  assertDirectory(SOURCE_FIXTURE_ROOT, 'Read-only source fixture');
  for (const runtimePath of requiredRuntimePaths()) {
    assertRegularFile(runtimePath, 'Required compiled runtime');
  }

  report.knownBaseline = {
    suppliedIbRoot: cli.ibRoot,
    canonicalIbRoot,
    dbPath,
    dataPath,
    ibcmdPath,
    ibOwner: reportOwner,
    currentWindowsIdentity: expectedCurrentOwner,
    extensionName: EXPECTED_EXTENSION_NAME,
    baselineReportSha256: fileSha256(BASELINE_REPORT_PATH),
    cfe217SpecPath: CFE_SPEC_PATH,
    cfe217SpecSha256: fileSha256(CFE_SPEC_PATH),
    sourceFixturePath: path.relative(REPOSITORY_ROOT, SOURCE_FIXTURE_ROOT).replace(/\\/gu, '/'),
  };
  report.sourceFixtureSha256Before = treeManifest(SOURCE_FIXTURE_ROOT).treeSha256;
}

function requiredRuntimePaths() {
  return [
    path.join(OUT_ROOT, 'test', 'helpers', 'vscodeStubRegister.js'),
    path.join(OUT_ROOT, 'test', 'suite', 'compareMerge', 'mergeMutationTestSupport.js'),
    path.join(OUT_ROOT, 'src', 'compareMerge', 'configurationCompareService.js'),
    path.join(OUT_ROOT, 'src', 'compareMerge', 'configurationRootProperties.js'),
    path.join(OUT_ROOT, 'src', 'compareMerge', 'xml', 'xmlDom.js'),
    path.join(OUT_ROOT, 'src', 'constants', 'propertyLabels.js'),
  ];
}

function decodeOutput(value) {
  if (!Buffer.isBuffer(value)) {
    return String(value ?? '');
  }
  const utf8 = value.toString('utf8');
  if (!utf8.includes('\uFFFD')) {
    return utf8;
  }
  try {
    return new TextDecoder('ibm866').decode(value);
  } catch {
    return new TextDecoder('windows-1251').decode(value);
  }
}

function truncateLog(value) {
  const text = String(value ?? '');
  return text.length > MAX_COMMAND_LOG_CHARS
    ? text.slice(0, MAX_COMMAND_LOG_CHARS) + '…[truncated]'
    : text;
}

function ibArgs() {
  return ['--db-path=' + dbPath, '--data=' + dataPath];
}

function runIbcmd(description, args, options = {}) {
  safeNativeLog(
    options.writeCommandLog || ((message) => process.stdout.write(message)),
    '[ibcmd] ' + description + '\n',
    options.onCommandLogError,
  );
  const record = {
    description,
    command: ibcmdPath,
    args,
    status: 'running',
    startedAt: new Date().toISOString(),
    stdout: '',
    stderr: '',
  };
  report.commands.push(record);
  report.currentCommand = { description, command: ibcmdPath, args, startedAt: record.startedAt };
  if (!options.suppressReporting) {
    writeReport();
  }
  const result = spawnSync(ibcmdPath, args, {
    cwd: REPOSITORY_ROOT,
    windowsHide: true,
    shell: false,
    timeout: COMMAND_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
    encoding: 'buffer',
  });
  record.status = result.status;
  record.signal = result.signal;
  record.timedOut = Boolean(result.error && result.error.code === 'ETIMEDOUT');
  record.error = result.error ? truncateLog(result.error.message) : undefined;
  record.finishedAt = new Date().toISOString();
  record.stdout = truncateLog(decodeOutput(result.stdout));
  record.stderr = truncateLog(decodeOutput(result.stderr));
  delete report.currentCommand;
  if (!options.suppressReporting) {
    writeReport();
  }
  if (result.error || result.status !== 0) {
    throw new NativeCommandFailure(description, record, options.blockedOnFailure === true);
  }
  return record;
}

function progress(stage, message) {
  report.stage = stage;
  report.updatedAt = new Date().toISOString();
  process.stdout.write('[' + stage + '] ' + message + '\n');
  writeReport();
}

function writeReport() {
  if (!fs.existsSync(SUITE_REPORTS)) {
    return;
  }
  const reportsStat = fs.lstatSync(SUITE_REPORTS);
  if (!reportsStat.isDirectory() || reportsStat.isSymbolicLink()) {
    throw new Error('Refusing to write report outside the real suite-reports directory.');
  }
  assertNoReparseAncestors(REPORT_PATH);
  assertWithin(SUITE_REPORTS, REPORT_PATH, 'Acceptance report');
  if (fs.existsSync(REPORT_PATH)) {
    assertRegularFile(REPORT_PATH, 'Previous native acceptance report');
  }
  const serialized = JSON.stringify(report, null, 2) + '\n';
  if (Buffer.byteLength(serialized, 'utf8') > MAX_REPORT_BYTES) {
    report.status = 'failed';
    report.reportBoundExceeded = true;
    report.commands = report.commands.slice(-24).map((entry) => ({
      ...entry,
      stdout: truncateLog(entry.stdout),
      stderr: truncateLog(entry.stderr),
    }));
    const bounded = JSON.stringify(report, null, 2) + '\n';
    if (Buffer.byteLength(bounded, 'utf8') > MAX_REPORT_BYTES) {
      throw new Error('Native acceptance report exceeds its bounded size.');
    }
    fs.writeFileSync(REPORT_PATH, bounded, 'utf8');
    throw new Error('Native acceptance report exceeded its bounded size; wrote a bounded failed report.');
  }
  fs.writeFileSync(REPORT_PATH, serialized, 'utf8');
}

function sha256Text(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function loadRuntime() {
  process.env.NODE_PATH = path.join(REPOSITORY_ROOT, 'node_modules');
  require('node:module').Module._initPaths();
  require(path.join(OUT_ROOT, 'test', 'helpers', 'vscodeStubRegister.js'));
  dom = require(path.join(OUT_ROOT, 'src', 'compareMerge', 'xml', 'xmlDom.js'));
  xmlSupport = createNativeXmlSupport({ dom, fs, path, report, truncateLog, errorMessage, findManifestPath });
  rootPropertiesFacade = require(path.join(OUT_ROOT, 'src', 'compareMerge', 'configurationRootProperties.js'));
  compareService = require(path.join(OUT_ROOT, 'src', 'compareMerge', 'configurationCompareService.js'));
  mutationSupport = require(path.join(OUT_ROOT, 'test', 'suite', 'compareMerge', 'mergeMutationTestSupport.js'));

  assert.equal(typeof dom.parseXmlDocument, 'function');
  assert.equal(typeof dom.serializeXmlDocument, 'function');
  assert.equal(typeof dom.elementChildren, 'function');
  assert.equal(typeof dom.textContent, 'function');
  assert.equal(typeof compareService.buildConfigurationCompare, 'function');
  assert.equal(typeof mutationSupport.createMergeMutationTestRuntime, 'function');
  assert.equal(typeof rootPropertiesFacade.CONFIGURATION_ROOT_PROPERTIES_GROUP_ID, 'string',
    'Compiled root-properties facade lacks its public group ID.');
  assert.equal(typeof rootPropertiesFacade.CONFIGURATION_ROOT_PROPERTIES_NODE_ID_PREFIX, 'string',
    'Compiled root-properties facade lacks its public node prefix.');
  assert.equal(rootPropertiesFacade.CONFIGURATION_ROOT_PROPERTIES_NODE_ID_PREFIX, 'configurationRootProperties:');
  assert.ok(rootPropertiesFacade.CONFIGURATION_ROOT_PROPERTIES_GROUP_ID.startsWith('configurationRootProperties'));
  extendFrozenRuntime();
}

function extendFrozenRuntime() {
  const outPrefix = normalizePath(OUT_ROOT) + '\\';
  const currentFiles = Object.keys(require.cache)
    .filter((filePath) => normalizePath(filePath).startsWith(outPrefix) && filePath.toLocaleLowerCase('en-US').endsWith('.js'))
    .sort((left, right) => compareCodeUnits(left, right));
  const staticRuntimeFiles = relevantStaticRuntimePaths();
  const relevantFiles = [...new Set([...currentFiles, ...staticRuntimeFiles])].sort(compareCodeUnits);
  assert.ok(relevantFiles.length <= MAX_RUNTIME_FILES, 'Relevant compiled runtime exceeds the bounded module count.');
  for (const filePath of relevantFiles) {
    const key = normalizePath(filePath);
    const currentHash = fileSha256(filePath);
    const frozenHash = runtimeFiles.get(key);
    if (frozenHash !== undefined) {
      assert.equal(currentHash, frozenHash, 'A compiled out runtime file changed during acceptance: ' + path.relative(OUT_ROOT, filePath));
    } else {
      runtimeFiles.set(key, currentHash);
    }
  }
  const ordered = [...runtimeFiles.entries()].sort((left, right) => compareCodeUnits(left[0], right[0]));
  report.runtime = {
    loadedFileCount: ordered.length,
    loadedManifestSha256: sha256Text(ordered.map((entry) => entry[0] + '\0' + entry[1]).join('\0')),
    entrypoints: Object.fromEntries(requiredRuntimePaths().map((filePath) => [
      path.relative(REPOSITORY_ROOT, filePath).replace(/\\/gu, '/'),
      fileSha256(filePath),
    ])),
  };
}

function relevantStaticRuntimePaths() {
  const output = [];
  const addTree = (rootPath) => {
    if (!fs.existsSync(rootPath)) {
      return;
    }
    assertDirectory(rootPath, 'Relevant compiled runtime directory');
    const visit = (directoryPath) => {
      for (const entry of fs.readdirSync(directoryPath, { withFileTypes: true }).sort((left, right) =>
        compareCodeUnits(left.name, right.name))) {
        const childPath = path.join(directoryPath, entry.name);
        const stat = fs.lstatSync(childPath);
        assert.ok(!stat.isSymbolicLink(), 'Refusing reparse point in compiled runtime: ' + childPath);
        if (stat.isDirectory()) {
          visit(childPath);
        } else if (stat.isFile() && childPath.toLocaleLowerCase('en-US').endsWith('.js')) {
          output.push(childPath);
        }
      }
    };
    visit(rootPath);
  };
  addTree(path.join(OUT_ROOT, 'src', 'compareMerge'));
  for (const relativePath of [
    'src/parsers/xmlParser.js',
    'test/helpers/vscodeStubRegister.js',
    'test/helpers/vscodeModuleStub.js',
    'test/suite/compareMerge/mergeMutationTestSupport.js',
  ]) {
    const filePath = path.join(OUT_ROOT, ...relativePath.split('/'));
    if (fs.existsSync(filePath)) {
      assertRegularFile(filePath, 'Relevant compiled runtime');
      output.push(filePath);
    }
  }
  return output;
}

function verifyFrozenRuntime() {
  extendFrozenRuntime();
  for (const [key, expectedHash] of runtimeFiles) {
    const absolutePath = key;
    assert.equal(fileSha256(absolutePath), expectedHash,
      'Compiled out runtime changed during the native acceptance run: ' + path.relative(OUT_ROOT, absolutePath));
  }
}

function findManifestPath(rootPath, relativePath) {
  const manifest = treeManifest(rootPath);
  const expected = relativePath.toLocaleLowerCase('en-US');
  const entry = manifest.files.find((item) => item.path.toLocaleLowerCase('en-US') === expected);
  return entry ? path.join(rootPath, ...entry.path.split('/')) : undefined;
}

function flattenTree(root) {
  const result = [];
  const pending = [{ node: root, ancestors: [] }];
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || !current.node) {
      continue;
    }
    result.push(current);
    const children = Array.isArray(current.node.children) ? current.node.children : [];
    for (let index = children.length - 1; index >= 0; index -= 1) {
      pending.push({ node: children[index], ancestors: [...current.ancestors, current.node] });
    }
  }
  return result;
}

function labelValueMatches(value, token) {
  return String(value ?? '').toLocaleLowerCase('en-US').includes(token.toLocaleLowerCase('en-US'));
}

function resolveRootPropertySelection(workspace, fieldName, options = {}) {
  const groupId = rootPropertiesFacade.CONFIGURATION_ROOT_PROPERTIES_GROUP_ID;
  const prefix = rootPropertiesFacade.CONFIGURATION_ROOT_PROPERTIES_NODE_ID_PREFIX;
  const tree = workspace.payload && workspace.payload.root;
  assert.ok(tree, 'Compare workspace has no public tree payload.');
  const allNodes = flattenTree(tree);
  const groupEntries = allNodes.filter((entry) => entry.node.id === groupId);
  assert.equal(groupEntries.length, 1, 'Expected one stable Configuration root-properties group in the compare tree.');
  const groupEntry = groupEntries[0];
  assert.equal(groupEntry.node.kind, 'configurationRootProperties',
    'Root-properties group kind changed; refusing an ambiguous selection query.');
  assert.equal(groupEntry.node.label, 'Свойства конфигурации',
    'Root-properties group label changed; refusing an ambiguous selection query.');

  const groupSubtree = [groupEntry, ...flattenTree(groupEntry.node).slice(1).map((entry) => ({
    node: entry.node,
    ancestors: [...groupEntry.ancestors, groupEntry.node, ...entry.ancestors],
  }))];
  const expectedLabel = xmlSupport.ROOT_FIELD_LABELS[fieldName];
  assert.ok(expectedLabel, 'No accepted Russian UI label is registered for root field ' + fieldName + '.');
  const expectedPayloadRef = 'configurationRootProperty:' + fieldName;
  const inRootGroup = groupSubtree.filter((entry) =>
    entry.node.kind === 'configurationRootProperty' &&
    entry.node.payloadRef === expectedPayloadRef &&
    entry.node.label === expectedLabel);
  assert.equal(inRootGroup.length, 1,
    'Expected one root-group field node for ' + fieldName + '; found ' + inRootGroup.length + '.');
  const anchor = inRootGroup[0];
  const mergeable = new Set(workspace.listMergeableNodeIds());
  const anchorSubtree = [anchor, ...flattenTree(anchor.node).slice(1).map((entry) => ({
    node: entry.node,
    ancestors: [...anchor.ancestors, anchor.node, ...entry.ancestors],
  }))];
  const candidates = anchorSubtree.filter((entry) =>
    entry.node.id.startsWith(prefix + fieldName + ':') && mergeable.has(entry.node.id));
  let eligible = candidates;
  if (options.language) {
    eligible = candidates.filter((entry) => labelValueMatches(entry.node.label, options.language));
  }
  if (options.valueToken) {
    eligible = eligible.filter((entry) => [
      entry.node.label,
      entry.node.leftValue,
      entry.node.rightValue,
      entry.node.id,
    ].some((value) => labelValueMatches(value, options.valueToken)));
  }
  if (eligible.length === 0 && !options.language && !options.valueToken && mergeable.has(anchor.node.id)) {
    eligible = [anchor];
  }
  assert.equal(eligible.length, 1,
    'Expected one mergeable child under Configuration root field ' + fieldName +
      (options.language ? ' for language ' + options.language : '') +
      (options.valueToken ? ' for value ' + options.valueToken : '') +
      '; candidates=' + JSON.stringify(candidates.map((entry) => ({
        id: entry.node.id, label: entry.node.label, kind: entry.node.kind,
      }))));
  const selected = eligible[0].node;
  assert.notEqual(selected.kind, 'configurationRootProperties',
    'A group node cannot be selected as a root-property action.');
  assert.equal(selected.mergeable, true, 'Selected root-property action is not marked mergeable.');
  assert.notEqual(selected.destructive, true, 'Native acceptance must not select an explicit destructive root item.');
  return {
    field: fieldName,
    nodeId: selected.id,
    label: selected.label,
    kind: selected.kind,
    destructive: selected.destructive === true,
    groupId,
    fieldPayloadRef: expectedPayloadRef,
  };
}

function findRootCandidateIds(workspace, fields) {
  const selections = fields.map((field) => resolveRootPropertySelection(workspace, field.name, field.options));
  assert.equal(new Set(selections.map((entry) => entry.nodeId)).size, selections.length,
    'Two requested root fields resolved to the same mergeable node ID.');
  const mergeable = new Set(workspace.listMergeableNodeIds());
  for (const selection of selections) {
    assert.ok(mergeable.has(selection.nodeId), 'Root field query returned a non-mergeable node.');
  }
  return selections;
}

async function publicCompareAndMerge(input) {
  const comparison = await compareService.buildConfigurationCompare({
    leftRootPath: input.targetRoot,
    rightRootPath: input.sourceRoot,
    backupRootPath: input.backupRoot,
    mutationEngine: input.runtime.engine,
    configurationId: input.runtime.configurationId,
  });
  const workspace = comparison.workspace;
  try {
    const selections = findRootCandidateIds(workspace, input.fields);
    const nodeIds = selections.map((selection) => selection.nodeId);
    input.report.selection = selections;
    const previewResult = await workspace.createPreviewForNodeIds(nodeIds);
    assert.ok(previewResult.ok,
      'Public root-properties preview failed: ' + JSON.stringify(previewResult.diagnostics));
    const preview = previewResult.preview;
    assert.equal(preview.operationCount, 1,
      'Expected one captured Configuration.xml preview operation for the selected root properties.');
    assert.equal(preview.items.length, 1,
      'Expected one preview item for the captured Configuration.xml root output.');
    const previewPath = String(preview.items[0].previewPath || '').replace(/\\/gu, '/');
    assert.ok(previewPath.endsWith('Configuration.xml'),
      'The public root-properties preview did not target Configuration.xml: ' + previewPath);
    assert.equal(preview.items[0].previewEffect, 'replace',
      'Expected the captured root Configuration.xml file replacement.');
    assert.ok(Number.isInteger(preview.destructiveCount) && preview.destructiveCount >= 0,
      'Preview destructiveCount is missing or invalid.');
    input.report.preview = {
      groupId: rootPropertiesFacade.CONFIGURATION_ROOT_PROPERTIES_GROUP_ID,
      operationCount: preview.operationCount,
      destructiveCount: preview.destructiveCount,
      itemCount: preview.items.length,
      singleConfigurationXmlWrite: preview.items.length === 1,
      capturedConfigurationXmlReplacement: preview.items[0].previewEffect === 'replace',
      outputPath: previewPath,
      items: preview.items.map((item) => ({
        nodeId: item.nodeId,
        label: item.label,
        kind: item.kind,
        previewPath: item.previewPath,
        previewEffect: item.previewEffect,
      })),
    };
    const approval = workspace.approvePreview(preview.previewId);
    assert.ok(approval.ok,
      'Public root-properties preview approval failed: ' + JSON.stringify(approval.diagnostics));
    input.report.approved = true;
    verifyFrozenRuntime();
    const execution = await workspace.executeApprovedPreview(preview.previewId, { destructiveConfirmed: true });
    assert.ok(execution.ok,
      'Public root-properties preview execution failed: ' + JSON.stringify(execution.diagnostics));
    const planRunnerCalls = input.runtime.planRunnerCalls();
    assert.equal(planRunnerCalls, 1, 'Root-only merge must use exactly one captured write plan.');
    input.report.execution = {
      succeeded: true,
      planRunnerCalls,
      resultPresent: execution.result !== undefined && execution.result !== null,
    };
    verifyFrozenRuntime();
    return selections;
  } finally {
    workspace.dispose();
  }
}

function assertManifestEqual(before, after, label) {
  assert.deepEqual(after.files, before.files, label + ' file manifest changed.');
}

function changedManifestPaths(before, after) {
  const oldFiles = new Map(before.files.map((entry) => [entry.path.toLocaleLowerCase('en-US'), entry]));
  const newFiles = new Map(after.files.map((entry) => [entry.path.toLocaleLowerCase('en-US'), entry]));
  const keys = [...new Set([...oldFiles.keys(), ...newFiles.keys()])].sort(compareCodeUnits);
  return keys.filter((key) => JSON.stringify(oldFiles.get(key)) !== JSON.stringify(newFiles.get(key)))
    .map((key) => ({
      path: (newFiles.get(key) || oldFiles.get(key)).path,
      before: oldFiles.get(key) || null,
      after: newFiles.get(key) || null,
    }));
}

function assertOnlyConfigurationXmlChanged(before, after, label) {
  const changes = changedManifestPaths(before, after);
  assert.deepEqual(changes.map((entry) => entry.path), ['Configuration.xml'],
    label + ' changed files outside its single Configuration.xml output: ' + JSON.stringify(changes.map((entry) => entry.path)));
  return changes;
}

function assertExpectedRootValues(rootPath, expected, label, expectedFormat) {
  const xml = fs.readFileSync(path.join(rootPath, 'Configuration.xml'), 'utf8');
  const descriptor = xmlSupport.rootDescriptor(xml, label);
  if (expectedFormat) {
    assert.equal(descriptor.identity.formatVersion, expectedFormat, label + ' native root format changed unexpectedly.');
  }
  for (const fieldName of ['Comment', 'Vendor', 'Version', 'ScriptVariant']) {
    assert.equal(xmlSupport.directText(descriptor.properties, fieldName, label + ' Properties'), expected[fieldName],
      label + ' native value mismatch for ' + fieldName + '.');
  }
  const synonym = xmlSupport.readLocalString(xmlSupport.exactlyOneDirect(descriptor.properties, 'Synonym', label + ' Properties'),
    label + ' Properties.Synonym');
  assert.deepEqual(Object.fromEntries(synonym), expected.Synonym, label + ' native Synonym values changed.');
  if (expected.DefaultRoles) {
    assert.deepEqual(xmlSupport.readDefaultRoles(descriptor.properties, label), expected.DefaultRoles,
      label + ' native DefaultRoles union changed.');
  }
  if (expected.UsePurposes) {
    const purposes = xmlSupport.readUsePurposes(descriptor.properties, label);
    assert.deepEqual(new Set(purposes), new Set(expected.UsePurposes), label + ' native UsePurposes union changed.');
  }
  return descriptor;
}

function assertNativeTargetOutput(input) {
  const targetAfter = treeManifest(input.targetRoot);
  const changes = assertOnlyConfigurationXmlChanged(input.targetBefore, targetAfter, input.label);
  assertManifestEqual(input.sourceBefore, treeManifest(input.sourceRoot), input.label + ' source fork');
  const outputXml = fs.readFileSync(path.join(input.targetRoot, 'Configuration.xml'), 'utf8');
  xmlSupport.assertTargetRootPreserved(input.targetConfigurationXmlBefore, outputXml, input.selectedFields,
    input.targetIdentity.formatVersion, input.label);
  const output = assertExpectedRootValues(input.targetRoot, input.expected, input.label, input.targetIdentity.formatVersion);
  input.report.publicOutput = {
    targetTreeSha256Before: input.targetBefore.treeSha256,
    targetTreeSha256After: targetAfter.treeSha256,
    sourceTreeSha256: input.sourceBefore.treeSha256,
    changedFiles: changes.map((entry) => entry.path),
    outputConfigurationXmlSha256: fileSha256(path.join(input.targetRoot, 'Configuration.xml')),
    rootIdentity: output.identity,
    selectedValues: input.expected,
    exactlyOneConfigurationXmlWrite: true,
    sourceUnchanged: true,
  };
  return output;
}

function getMetadataEntries(xml, label) {
  const document = dom.parseXmlDocument(xml);
  const metadata = [];
  const visit = (element) => {
    if (element.localName === 'Metadata') {
      metadata.push(element);
    }
    for (const child of xmlSupport.elementChildren(element)) {
      visit(child);
    }
  };
  visit(document.root);
  const byName = new Map();
  for (const entry of metadata) {
    const name = xmlSupport.getAttribute(entry, 'name');
    assert.ok(name, label + ' has Metadata entry without name.');
    assert.ok(!byName.has(name), label + ' has duplicate Metadata name ' + name + '.');
    byName.set(name, entry);
  }
  return { document, entries: byName };
}

function configDumpInfoFingerprint(xml, allowedRootNames, label, configVersionNames = allowedRootNames) {
  return xmlSupport.dumpInfoFingerprint(xml, allowedRootNames, label, { configVersionNames });
  /* legacy implementation retained below only as review context; the shared validator is authoritative.
  const parsed = getMetadataEntries(xml, label);
  const rootConfigDeltas = [];
  for (const rootName of allowedRootNames) {
    const entry = parsed.entries.get(rootName);
    assert.ok(entry, label + ' is missing allowed root Metadata entry ' + rootName + '.');
    const version = xmlSupport.attr(entry, 'configVersion');
    assert.ok(version, label + ' root Metadata entry has no configVersion: ' + rootName);
    rootConfigDeltas.push({ name: rootName, value: version.value });
  }
  const fingerprintNode = xmlSupport.canonicalXmlNode(parsed.document.root);
  const normalize = (node) => {
    if (node.kind === 'element') {
      const isRootMetadata = node.name === 'Metadata' && node.attributes.some((entry) =>
        entry[0] === 'name' && allowedRootNames.has(entry[1]));
      if (isRootMetadata) {
        for (const attribute of node.attributes) {
          if (attribute[0] === 'configVersion') {
            attribute[1] = '<allowed-root-configVersion>';
          }
        }
      }
      for (const child of node.children) {
        normalize(child);
      }
    }
  };
  normalize(fingerprintNode);
  return { fingerprint: fingerprintNode, rootConfigVersions: rootConfigDeltas }; */
}

function compareConfigDumpInfo(originalRoot, restoredRoot, allowedRootNames, label) {
  const originalPath = path.join(originalRoot, 'ConfigDumpInfo.xml');
  const restoredPath = path.join(restoredRoot, 'ConfigDumpInfo.xml');
  assertRegularFile(originalPath, label + ' original ConfigDumpInfo.xml');
  assertRegularFile(restoredPath, label + ' restored ConfigDumpInfo.xml');
  const originalXml = fs.readFileSync(originalPath, 'utf8');
  const restoredXml = fs.readFileSync(restoredPath, 'utf8');
  const originalEntries = getMetadataEntries(originalXml, label + ' original dump info').entries;
  for (const rootName of allowedRootNames) {
    assert.ok(originalEntries.has(rootName), label + ' original dump info is missing captured root Metadata entry ' + rootName + '.');
  }
  const exactMetadataNames = new Set(originalEntries.keys());
  const originalConfigVersionNames = new Set([...originalEntries]
    .filter(([, entry]) => Boolean(xmlSupport.attr(entry, 'configVersion')))
    .map(([name]) => name));
  const original = configDumpInfoFingerprint(originalXml, exactMetadataNames, label + ' original dump info', originalConfigVersionNames);
  const restored = configDumpInfoFingerprint(restoredXml, exactMetadataNames, label + ' restored dump info', originalConfigVersionNames);
  assert.deepEqual(restored.fingerprint, original.fingerprint,
    label + ' ConfigDumpInfo changed outside exact root configVersion attributes.');
  const restoredVersions = new Map(restored.rootConfigVersions.map((entry) => [entry.name, entry.value]));
  const deltas = original.rootConfigVersions
    .filter((entry) => restoredVersions.get(entry.name) !== entry.value)
    .map((entry) => ({
      name: entry.name,
      before: entry.value,
      after: restoredVersions.get(entry.name),
    }));
  return {
    allowedRootNames: [...allowedRootNames],
    exactMetadataNames: [...exactMetadataNames],
    originalConfigVersionNames: [...originalConfigVersionNames],
    configVersionDeltas: deltas,
    changedConfigVersionEntries: deltas.map((entry) => entry.name),
  };
}

function assertRestoredTree(originalRoot, restoredRoot, allowedRootNames, label) {
  const before = treeManifest(originalRoot);
  const after = treeManifest(restoredRoot);
  assert.deepEqual(after.files.map((entry) => entry.path), before.files.map((entry) => entry.path),
    label + ' restored file paths differ from the original export.');
  const dumpPath = 'ConfigDumpInfo.xml';
  const differences = changedManifestPaths(before, after);
  const unexpected = differences.filter((entry) => entry.path.toLocaleLowerCase('en-US') !== dumpPath.toLocaleLowerCase('en-US'));
  assert.deepEqual(unexpected, [], label + ' changed file contents outside ConfigDumpInfo.xml.');
  const dumpProof = compareConfigDumpInfo(originalRoot, restoredRoot, allowedRootNames, label);
  return {
    originalTreeSha256: before.treeSha256,
    restoredTreeSha256: after.treeSha256,
    fileCount: before.fileCount,
    exactExceptRootConfigVersion: true,
    changedPaths: differences.map((entry) => entry.path),
    ...dumpProof,
  };
}

function exportArgs(extension, destination) {
  const args = ['infobase', 'config', 'export', ...ibArgs()];
  if (extension) {
    args.push('--extension=' + EXPECTED_EXTENSION_NAME);
  }
  args.push(destination);
  return args;
}

function importArgs(extension, sourceRoot) {
  const args = ['infobase', 'config', 'import', ...ibArgs()];
  if (extension) {
    args.push('--extension=' + EXPECTED_EXTENSION_NAME);
  }
  args.push(sourceRoot);
  return args;
}

function configCommandArgs(action, extension) {
  const args = ['infobase', 'config', action, ...ibArgs()];
  if (extension) {
    args.push('--extension=' + EXPECTED_EXTENSION_NAME);
  }
  return args;
}

function runExport(label, extension, destination) {
  assert.ok(!fs.existsSync(destination), 'Export destination already exists: ' + destination);
  runIbcmd(label, exportArgs(extension, destination));
  assertDirectory(destination, label + ' output');
  const manifest = treeManifest(destination);
  assert.ok(manifest.fileCount > 0, label + ' produced an empty export.');
  return manifest;
}

function parseExtensionInventory(record) {
  const lines = record.stdout.split(/\r?\n/u);
  const nameLines = lines.filter((line) => /^\s*name\s*:/iu.test(line));
  assert.equal(nameLines.length, 1, 'Expected exactly one installed extension in the native infobase.');
  assert.match(nameLines[0], /^\s*name\s*:\s*"CDT336B"\s*$/iu, 'Unexpected installed extension name.');
  const activeLines = lines.filter((line) => /^\s*active\s*:/iu.test(line));
  assert.equal(activeLines.length, 1, 'Expected exactly one active state for the installed extension.');
  assert.match(activeLines[0], /^\s*active\s*:\s*yes\s*$/iu, 'CDT336B must be active.');
  const hashLine = lines.find((line) => /^\s*hash-sum\s*:/iu.test(line));
  const hashMatch = hashLine && hashLine.match(/"([^"]+)"/u);
  return { name: EXPECTED_EXTENSION_NAME, active: 'yes', hashSum: hashMatch ? hashMatch[1] : null };
}

function verifyExtensionInventory(label) {
  const record = runIbcmd(label, ['extension', 'list', ...ibArgs()]);
  const inventory = parseExtensionInventory(record);
  report.native.extensionInventoryLast = inventory;
  return inventory;
}

function runCheckApply(action, extension, blockedOnFailure = false) {
  const label = action === 'check' ? 'Check ' : 'Apply ';
  return runIbcmd(label + (extension ? 'CFE ' : 'CF ') + 'configuration', configCommandArgs(action, extension),
    { blockedOnFailure });
}

function readRootFromExport(rootPath, label) {
  return xmlSupport.rootDescriptor(fs.readFileSync(path.join(rootPath, 'Configuration.xml'), 'utf8'), label);
}

function assertBaselineMetadata(originalCfRoot) {
  const configuration = readRootFromExport(originalCfRoot, 'Current exported CF');
  assert.ok(['2.20', '2.21'].includes(configuration.identity.formatVersion),
    'Current owned CF export must use the actual reviewed same-version 2.20 or 2.21 pair.');
  const childObjects = xmlSupport.exactlyOneDirect(configuration.configuration, 'ChildObjects', 'Current exported CF');
  const childRoleNames = xmlSupport.directChildren(childObjects, 'Role').map((item) => dom.textContent(item));
  assert.ok(childRoleNames.includes('РольИзРасширения'),
    'Current exported CF ChildObjects lacks the required existing role.');
  assert.ok(findManifestPath(originalCfRoot, 'Roles/РольИзРасширения.xml'),
    'Current exported CF tree lacks Roles/РольИзРасширения.xml.');
  const languages = xmlSupport.directChildren(childObjects, 'Language').map((item) => dom.textContent(item));
  assert.ok(languages.includes('Русский'), 'Current exported CF ChildObjects lacks Language.Русский.');
  assert.ok(findManifestPath(originalCfRoot, 'Languages/Русский.xml'),
    'Current exported CF tree lacks Languages/Русский.xml.');
  const roles = xmlSupport.readDefaultRoles(configuration.properties, 'Current exported CF');
  assert.equal(roles.length, 0, 'Expected the known current CF root DefaultRoles list to be empty.');
  report.exports.originalCfBaseRoleAndLanguage = {
    language: 'Language.Русский',
    role: 'Role.РольИзРасширения',
    DefaultRolesBeforeTest: roles,
  };
  return configuration.identity;
}

async function executePublicAcceptance(kind, targetRoot, sourceRoot, seed, runtime) {
  const targetConfigurationXmlBefore = fs.readFileSync(path.join(targetRoot, 'Configuration.xml'), 'utf8');
  const targetBefore = treeManifest(targetRoot);
  const sourceBefore = treeManifest(sourceRoot);
  const targetDescriptor = xmlSupport.rootDescriptor(targetConfigurationXmlBefore, kind.toUpperCase() + ' target before compare');
  const compareReport = {};
  const reportKey = kind === 'cf' ? 'cf' : 'cfe';
  report.compare[reportKey] = compareReport;

  const fieldSelection = kind === 'cf'
    ? [
        { name: 'Comment' },
        { name: 'Vendor' },
        { name: 'Version' },
        { name: 'ScriptVariant' },
        { name: 'Synonym', options: { language: 'ru' } },
        { name: 'DefaultRoles', options: { valueToken: 'Role.РольИзРасширения' } },
        { name: 'UsePurposes', options: { valueToken: 'MobilePlatformApplication' } },
      ]
    : [
        { name: 'Comment' },
        { name: 'Vendor' },
        { name: 'Version' },
        { name: 'ScriptVariant' },
        { name: 'Synonym', options: { language: 'ru' } },
      ];
  const selections = await publicCompareAndMerge({
    kind,
    targetRoot,
    sourceRoot,
    backupRoot: createOwnedDirectory(makeRunPath(kind + '-backups')),
    runtime,
    fields: fieldSelection,
    report: compareReport,
  });
  const selectedFields = [...new Set(selections.map((entry) => entry.field))];
  compareReport.selectedFields = selectedFields;
  const expectedFormat = targetDescriptor.identity.formatVersion;
  const expectedPublicOutput = assertNativeTargetOutput({
    kind,
    label: kind.toUpperCase() + ' public merge output',
    targetRoot,
    sourceRoot,
    targetBefore,
    sourceBefore,
    targetConfigurationXmlBefore,
    targetIdentity: targetDescriptor.identity,
    selectedFields,
    expected: seed.expected,
    report: compareReport,
  });
  compareReport.preImportTargetTreeSha256 = treeManifest(targetRoot).treeSha256;
  return {
    targetRoot,
    sourceRoot,
    expected: seed.expected,
    expectedFormat,
    targetIdentity: targetDescriptor.identity,
    selectedFields,
    publicOutputXml: fs.readFileSync(path.join(targetRoot, 'Configuration.xml'), 'utf8'),
    publicOutput: expectedPublicOutput.identity,
    report: compareReport,
  };
}

function nativeImportAcceptance(kind, prepared) {
  const isCfe = kind === 'cfe';
  verifyFrozenRuntime();
  nativeImportAttempted = true;
  report.native[kind] = report.native[kind] || {};
  report.native[kind].importAttempted = true;
  report.native[kind].importStartedAt = new Date().toISOString();
  progress('native-' + kind + '-import', 'Импортирую выбранный root-properties результат ' + kind.toUpperCase() + '.');
  runIbcmd('Import public root-properties ' + kind.toUpperCase() + ' output',
    importArgs(isCfe, prepared.targetRoot), { blockedOnFailure: isCfe });
  if (isCfe) {
    runIbcmd('Set active CFE after root-properties import',
      ['extension', 'update', ...ibArgs(), '--name=' + EXPECTED_EXTENSION_NAME, '--active=yes']);
  }
  runCheckApply('check', isCfe, isCfe);
  runCheckApply('apply', isCfe, isCfe);
  if (isCfe) {
    runIbcmd('Reassert active CFE after apply',
      ['extension', 'update', ...ibArgs(), '--name=' + EXPECTED_EXTENSION_NAME, '--active=yes']);
  }
  const inventory = verifyExtensionInventory('Read active extension inventory after ' + kind.toUpperCase() + ' apply');
  const nativeExportPath = makeRunPath(kind + '-native-reexport');
  const manifest = runExport('Re-export applied ' + kind.toUpperCase() + ' root-properties output', isCfe, nativeExportPath);
  const nativeXml = fs.readFileSync(path.join(nativeExportPath, 'Configuration.xml'), 'utf8');
  xmlSupport.assertNativeRootPropertiesPreserved(prepared.publicOutputXml, nativeXml, prepared.selectedFields,
    kind.toUpperCase() + ' native import');
  const nativeRoot = assertExpectedRootValues(nativeExportPath, prepared.expected,
    'Native re-export after ' + kind.toUpperCase() + ' apply', isCfe ? null : prepared.expectedFormat);
  verifyFrozenRuntime();
  assert.equal(nativeRoot.identity.name, prepared.targetIdentity.name,
    'Native re-export changed the target root name.');
  assert.equal(nativeRoot.identity.uuid, prepared.targetIdentity.uuid,
    'Native re-export changed the target root UUID.');
  if (isCfe) {
    assert.equal(nativeRoot.identity.objectBelonging, prepared.targetIdentity.objectBelonging,
      'Native CFE re-export changed ObjectBelonging.');
    report.cfe217Candidate.nativeProof = 'import-check-apply-reexport-passed';
    report.cfe217Candidate.reexportFormatVersion = nativeRoot.identity.formatVersion;
    report.cfe217Candidate.versionNormalizedByNative =
      nativeRoot.identity.formatVersion !== prepared.expectedFormat;
    report.cfe217Candidate.retainedConfigurationExtensionCompatibilityMode =
      xmlSupport.directText(nativeRoot.properties, 'ConfigurationExtensionCompatibilityMode', 'CFE native re-export Properties');
  }
  report.native[kind] = {
    ...report.native[kind],
    importCheckApplyReexport: true,
    extensionInventory: inventory,
    reexport: {
      path: nativeExportPath,
      treeSha256: manifest.treeSha256,
      fileCount: manifest.fileCount,
      totalBytes: manifest.totalBytes,
      configurationXmlSha256: fileSha256(path.join(nativeExportPath, 'Configuration.xml')),
      unselectedRootPropertiesPreserved: true,
      rootIdentity: nativeRoot.identity,
      actualSelectedValues: prepared.expected,
    },
  };
  return { path: nativeExportPath, manifest, root: nativeRoot };
}

function validateNativeInitialState() {
  const version = runIbcmd('Read ibcmd version', ['--version']);
  const versionText = version.stdout.trim();
  assert.match(versionText, /^8\.3\.27\.1859(?:\s|$)/u, 'Expected ibcmd 8.3.27.1859, got ' + versionText);
  report.native.ibcmdVersion = versionText;

  const inventory = verifyExtensionInventory('Read initial active extension inventory');
  assert.equal(inventory.name, EXPECTED_EXTENSION_NAME);
  assert.equal(inventory.active, 'yes');
  const baseCheck = runIbcmd('Check current CF configuration', configCommandArgs('check', false));
  const cfeCheck = runIbcmd('Check current active CFE configuration',
    configCommandArgs('check', true));
  assert.match(baseCheck.stdout + '\n' + baseCheck.stderr, /успешно завершена/iu,
    'Current CF configuration check did not report success.');
  assert.match(cfeCheck.stdout + '\n' + cfeCheck.stderr, /успешно завершена/iu,
    'Current CFE configuration check did not report success.');
}

function createExportsAndForks() {
  progress('baseline-export', 'Экспортирую текущие CF и активное CFE в собственный scratch.');
  originalCfRoot = makeRunPath('original-cf');
  originalCfeRoot = makeRunPath('original-cfe');
  const cfManifest = runExport('Export current owned CF backup', false, originalCfRoot);
  const cfeManifest = runExport('Export current active CFE backup', true, originalCfeRoot);
  const cfDescriptor = readRootFromExport(originalCfRoot, 'Original current CF export');
  const cfeDescriptor = readRootFromExport(originalCfeRoot, 'Original current CFE export');
  assert.equal(cfeDescriptor.identity.name, EXPECTED_EXTENSION_NAME, 'Current CFE export name changed.');
  assert.equal(cfeDescriptor.identity.uuid, EXPECTED_EXTENSION_UUID, 'Current CFE root UUID does not match the known baseline.');
  assert.equal(cfeDescriptor.identity.objectBelonging, 'Adopted', 'Current CFE ObjectBelonging is not Adopted.');
  assert.equal(cfeDescriptor.identity.formatVersion, '2.20', 'Known active CFE export no longer uses format 2.20.');
  originalCfIdentity = assertBaselineMetadata(originalCfRoot);
  originalCfeIdentity = cfeDescriptor.identity;
  report.exports.originalCf = {
    path: originalCfRoot,
    fileCount: cfManifest.fileCount,
    totalBytes: cfManifest.totalBytes,
    treeSha256: cfManifest.treeSha256,
    files: cfManifest.files,
    rootIdentity: cfDescriptor.identity,
  };
  report.exports.originalCfe = {
    path: originalCfeRoot,
    fileCount: cfeManifest.fileCount,
    totalBytes: cfeManifest.totalBytes,
    treeSha256: cfeManifest.treeSha256,
    files: cfeManifest.files,
    rootIdentity: cfeDescriptor.identity,
  };

  const cfTargetRoot = makeRunPath('cf-target');
  const cfSourceRoot = makeRunPath('cf-source');
  const cfeTargetRoot = makeRunPath('cfe-target');
  const cfeSourceRoot = makeRunPath('cfe-source');
  copyTreeManual(originalCfRoot, cfTargetRoot);
  copyTreeManual(originalCfRoot, cfSourceRoot);
  copyTreeManual(originalCfeRoot, cfeTargetRoot);
  copyTreeManual(originalCfeRoot, cfeSourceRoot);

  const liveCfeVersion = originalCfeIdentity.formatVersion;
  xmlSupport.prepareCfe217Fork(cfeTargetRoot, liveCfeVersion, 'CFE target');
  xmlSupport.prepareCfe217Fork(cfeSourceRoot, liveCfeVersion, 'CFE source');
  report.exports.candidateCfeBeforeSeed = {
    targetTreeSha256: treeManifest(cfeTargetRoot).treeSha256,
    sourceTreeSha256: treeManifest(cfeSourceRoot).treeSha256,
  };

  const cfSeed = xmlSupport.seedCfFork(cfTargetRoot, cfSourceRoot);
  const cfeSeed = xmlSupport.seedCfeFork(cfeTargetRoot, cfeSourceRoot);
  report.exports.forks = {
    cfTargetSeededSha256: treeManifest(cfTargetRoot).treeSha256,
    cfSourceSeededSha256: treeManifest(cfSourceRoot).treeSha256,
    cfeTargetSeededSha256: treeManifest(cfeTargetRoot).treeSha256,
    cfeSourceSeededSha256: treeManifest(cfeSourceRoot).treeSha256,
  };
  report.sourceFixtureSha256UsedAsInput = false;
  return {
    cfTargetRoot,
    cfSourceRoot,
    cfeTargetRoot,
    cfeSourceRoot,
    cfSeed,
    cfeSeed,
  };
}

function buildAllowedRootConfigNames(cfIdentity, cfeIdentity) {
  return {
    cf: new Set(['Configuration.' + cfIdentity.name]),
    cfe: new Set(['Configuration.' + cfeIdentity.name]),
  };
}

function restoreOriginalNativeState(allowedNames) {
  report.restoration.status = 'running';
  report.restoration.startedAt = new Date().toISOString();
  const steps = createNativeRestorationSteps({
    cfImportArgs: importArgs(false, originalCfRoot),
    cfeImportArgs: importArgs(true, originalCfeRoot),
    activateCfeArgs: ['extension', 'update', ...ibArgs(), '--name=' + EXPECTED_EXTENSION_NAME, '--active=yes'],
    checkCfArgs: configCommandArgs('check', false),
    checkCfeArgs: configCommandArgs('check', true),
    applyCfArgs: configCommandArgs('apply', false),
    applyCfeArgs: configCommandArgs('apply', true),
  });
  const stepLabels = new Map([
    ['restore-cf', 'Restore original current CF export'],
    ['restore-cfe', 'Restore original current CFE export'],
    ['activate-cfe', 'Set restored CFE active'],
    ['check-cf', 'Check restored CF configuration'],
    ['check-cfe', 'Check restored CFE configuration'],
    ['apply-cf', 'Apply restored CF configuration'],
    ['apply-cfe', 'Apply restored CFE configuration'],
    ['reactivate-cfe', 'Reassert restored CFE active'],
  ]);
  const writeRecoveryReport = () => writeReport();
  const failedRecoverySteps = new Set();
  const recoveryLogErrors = [];
  const recovery = runNativeRestorationSteps({
    steps,
    onProgress(step) {
      progress('restoration', 'Восстанавливаю: ' + step.description + '.');
    },
    writeReport: writeRecoveryReport,
    executeCommand(step) {
      const dependency = step.id === 'apply-cf'
        ? ['restore-cf', 'check-cf']
        : step.id === 'apply-cfe'
          ? ['restore-cfe', 'check-cfe']
          : [];
      const blockedBy = dependency.find((id) => failedRecoverySteps.has(id));
      if (blockedBy) {
        throw new Error(step.id + ' was not run because ' + blockedBy + ' failed; stale configuration was not applied.');
      }
      try {
        return runIbcmd(stepLabels.get(step.id) || step.description, step.args, {
          suppressReporting: true,
          blockedOnFailure: false,
          onCommandLogError(error) {
            recoveryLogErrors.push({ error: truncateLog(errorMessage(error)), step: step.id });
          },
        });
      } catch (error) {
        failedRecoverySteps.add(step.id);
        throw error;
      }
    },
    onReportError(entry) {
      report.restoration.reportingErrors = report.restoration.reportingErrors || [];
      report.restoration.reportingErrors.push({
        id: entry.id,
        phase: entry.phase,
        error: truncateLog(errorMessage(entry.error)),
      });
    },
    safeStderr(error) {
      process.stderr.write('[restoration-report] ' + truncateLog(errorMessage(error)) + '\n');
    },
  });
  report.restoration.recoverySteps = recovery.outcomes;
  report.restoration.commandFailures = recovery.commandFailures.map((entry) => ({
    id: entry.id,
    description: entry.description,
    error: truncateLog(errorMessage(entry.error)),
  }));
  report.restoration.reportingErrors = [
    ...(report.restoration.reportingErrors || []),
    ...recovery.reportingErrors.map((entry) => ({
      id: entry.id,
      phase: entry.phase,
      error: truncateLog(errorMessage(entry.error)),
    })),
  ];
  report.restoration.commandLogErrors = recoveryLogErrors;
  if (recovery.commandFailures.length > 0) {
    const failure = new Error('Native restoration commands failed: ' +
      recovery.commandFailures.map((entry) => entry.id).join(', '));
    failure.recovery = recovery;
    throw failure;
  }
  verifyFrozenRuntime();
  const finalInventory = verifyExtensionInventory('Verify restored active extension inventory');
  assert.equal(finalInventory.name, EXPECTED_EXTENSION_NAME);
  assert.equal(finalInventory.active, 'yes');

  const restoredCfRoot = makeRunPath('restored-cf');
  const restoredCfeRoot = makeRunPath('restored-cfe');
  const restoredCfManifest = runExport('Export restored original CF', false, restoredCfRoot);
  const restoredCfeManifest = runExport('Export restored original CFE', true, restoredCfeRoot);
  const restoredCfIdentity = readRootFromExport(restoredCfRoot, 'Restored CF export').identity;
  const restoredCfeIdentity = readRootFromExport(restoredCfeRoot, 'Restored CFE export').identity;
  assert.deepEqual(restoredCfIdentity, originalCfIdentity, 'Restored CF root identity differs from original.');
  assert.deepEqual(restoredCfeIdentity, originalCfeIdentity, 'Restored CFE root identity/version differs from original.');
  const cfProof = assertRestoredTree(originalCfRoot, restoredCfRoot, allowedNames.cf, 'Restored CF');
  const cfeProof = assertRestoredTree(originalCfeRoot, restoredCfeRoot, allowedNames.cfe, 'Restored CFE');
  verifyFrozenRuntime();
  report.restoration = {
    status: 'passed',
    extensionActive: finalInventory.active,
    extensionName: finalInventory.name,
    extensionHashSumBeforeRestore: report.native.initialExtensionInventory?.hashSum || null,
    extensionHashSumAfterRestore: finalInventory.hashSum,
    hashSumExact: report.native.initialExtensionInventory?.hashSum === finalInventory.hashSum,
    cf: { ...cfProof, restoredTreeSha256: restoredCfManifest.treeSha256 },
    cfe: { ...cfeProof, restoredTreeSha256: restoredCfeManifest.treeSha256 },
    rootConfigurationFilesExact: true,
    sourceFixtureUnchanged: true,
  };
  restorationPassed = true;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === '--finalize-restoration') {
    if (argv.length !== 2 || typeof argv[1] !== 'string' || argv[1].trim() === '') {
      throw new Error('Usage: --finalize-restoration <attempt-report.json>');
    }
    const reportArgument = argv[1].trim();
    const attemptReportPath = path.isAbsolute(reportArgument)
      ? reportArgument
      : path.resolve(SUITE_REPORTS, reportArgument);
    const result = finalizeExportedRestoration(attemptReportPath);
    process.stdout.write(JSON.stringify({
      status: result.status,
      receipt: result.receiptPath,
      originalAttemptStatus: result.receipt.originalAttemptStatus,
      originalRestorationStatus: result.receipt.originalRestorationStatus,
      verification: result.receipt.verification.status,
      cleanup: result.receipt.cleanup.status,
    }, null, 2) + '\n');
    return;
  }
  const cli = parseCli(argv);
  if (cli.help) {
    process.stdout.write(usage() + '\n');
    return;
  }

  let forks;
  let allowedNames;
  try {
    preflight(cli);
    report.stage = 'preflight-complete';
    ownedScratch = createOwnedScratch();
    report.scratch = {
      path: ownedScratch.path,
      ownerMarker: ownedScratch.marker,
      canonicalReportsRoot: ownedScratch.reportsRoot,
    };
    writeReport();

    loadRuntime();
    progress('native-preflight', 'Проверяю ibcmd, исходную активную конфигурацию и список расширений.');
    validateNativeInitialState();

    forks = createExportsAndForks();
    allowedNames = buildAllowedRootConfigNames(originalCfIdentity, originalCfeIdentity);
    report.native.initialExtensionInventory = report.native.extensionInventoryLast;
    report.baselineRootMetadataNames = {
      cf: [...allowedNames.cf],
      cfe: [...allowedNames.cfe],
    };
    progress('cfe-compare', 'Сравниваю CFE 2.17 target/source через публичный compare facade.');
    const cfeRuntime = await mutationSupport.createMergeMutationTestRuntime(forks.cfeTargetRoot);
    let cfePrepared;
    try {
      cfePrepared = await executePublicAcceptance(
        'cfe', forks.cfeTargetRoot, forks.cfeSourceRoot, forks.cfeSeed, cfeRuntime
      );
    } finally {
      await cfeRuntime.coordinator.dispose();
    }
    nativeImportAcceptance('cfe', cfePrepared);
    const cfAfterCfePath = makeRunPath('cf-after-cfe-acceptance');
    const cfAfterCfeManifest = runExport('Verify CFE merge leaves the current CF unchanged', false, cfAfterCfePath);
    assertManifestEqual(treeManifest(originalCfRoot), cfAfterCfeManifest, 'CF after CFE acceptance');
    report.native.cfe.baseCfUnchanged = {
      treeSha256: cfAfterCfeManifest.treeSha256,
      fileCount: cfAfterCfeManifest.fileCount,
    };

    progress('cf-compare', 'Сравниваю CF target/source через публичный compare facade.');
    const cfRuntime = await mutationSupport.createMergeMutationTestRuntime(forks.cfTargetRoot);
    let cfPrepared;
    try {
      cfPrepared = await executePublicAcceptance(
        'cf', forks.cfTargetRoot, forks.cfSourceRoot, forks.cfSeed, cfRuntime
      );
    } finally {
      await cfRuntime.coordinator.dispose();
    }
    nativeImportAcceptance('cf', cfPrepared);

    const fixtureAfter = treeManifest(SOURCE_FIXTURE_ROOT).treeSha256;
    assert.equal(fixtureAfter, report.sourceFixtureSha256Before, 'Read-only native source fixture changed.');
    report.sourceFixtureSha256After = fixtureAfter;
    report.restoration.sourceFixtureUnchanged = true;
    report.status = 'passed';
    report.stage = 'native-acceptance-complete';
  } catch (error) {
    primaryError = error;
    report.error = error && error.stack ? truncateLog(error.stack) : truncateLog(errorMessage(error));
    report.status = error && error.blocked ? 'blocked' : 'failed';
    if (error instanceof NativeCommandFailure) {
      report.nativeFailure = {
        command: error.description,
        blocked: error.blocked,
        status: error.record.status,
        stdout: error.record.stdout,
        stderr: error.record.stderr,
      };
    }
  } finally {
    if (nativeImportAttempted && originalCfRoot && originalCfeRoot && allowedNames) {
      try {
        restoreOriginalNativeState(allowedNames);
      } catch (error) {
        restorationError = error;
        report.restoration = {
          status: 'failed',
          error: error && error.stack ? truncateLog(error.stack) : truncateLog(errorMessage(error)),
          scratchPreserved: true,
          originalCfBackup: originalCfRoot,
          originalCfeBackup: originalCfeRoot,
          scratchPath: ownedScratch ? ownedScratch.path : null,
          recoveryCommandsRecorded: report.commands.length,
        };
      }
    } else if (!nativeImportAttempted) {
      report.restoration = {
        status: 'not-required-no-native-import-attempted',
        reason: primaryError ? 'pre-mutation failure' : 'native acceptance did not start',
      };
    }

    try {
      const fixtureAfter = treeManifest(SOURCE_FIXTURE_ROOT).treeSha256;
      report.sourceFixtureSha256After = fixtureAfter;
      if (report.sourceFixtureSha256Before) {
        assert.equal(fixtureAfter, report.sourceFixtureSha256Before, 'Read-only native source fixture changed.');
        report.restoration.sourceFixtureUnchanged = true;
      }
    } catch (error) {
      report.status = 'failed';
      report.sourceFixtureIntegrityError = truncateLog(errorMessage(error));
      primaryError = primaryError || error;
    }

    const mayCleanup = Boolean(ownedScratch) && !restorationError &&
      (!nativeImportAttempted || restorationPassed);
    if (mayCleanup) {
      try {
        report.cleanup.status = nativeImportAttempted
          ? 'removing-owned-scratch-after-restoration'
          : 'removing-owned-scratch-after-pre-mutation-failure';
        report.finishedAt = new Date().toISOString();
        writeReport();
        cleanupOwnedScratch(ownedScratch);
        report.cleanup = {
          status: 'removed-owned-scratch',
          canonicalReportsRoot: ownedScratch.reportsRoot,
          ownershipMarkerVerified: true,
        };
      } catch (error) {
        report.cleanup = {
          status: 'failed-preserved',
          error: truncateLog(errorMessage(error)),
          scratchPath: ownedScratch.path,
        };
        report.status = 'failed';
        primaryError = primaryError || error;
      }
    } else {
      report.cleanup = {
        status: 'preserved-for-recovery',
        scratchPath: ownedScratch ? ownedScratch.path : null,
        originalCfBackup: originalCfRoot,
        originalCfeBackup: originalCfeRoot,
      };
    }

    if (restorationError) {
      report.status = 'failed';
    } else if (!primaryError && report.status === 'passed' && nativeImportAttempted && !restorationPassed) {
      report.status = 'failed';
      report.error = 'Native import completed without a verified restoration.';
    }
    report.finishedAt = new Date().toISOString();
    report.stage = 'finished';
    try {
      writeReport();
    } catch (error) {
      process.stderr.write('Could not write final native acceptance report: ' + errorMessage(error) + '\n');
      primaryError = primaryError || error;
      report.status = 'failed';
    }
  }

  process.stdout.write(JSON.stringify({
    status: report.status,
    report: REPORT_PATH,
    cfeCandidate: report.cfe217Candidate,
    native: report.native,
    restoration: report.restoration,
    cleanup: report.cleanup,
  }, null, 2) + '\n');
  if (restorationError) {
    throw restorationError;
  }
  if (primaryError) {
    throw primaryError;
  }
  if (report.status !== 'passed') {
    throw new Error('Native root-properties acceptance finished with status ' + report.status + '.');
  }
}

function verifyExportedRestoration(options) {
  assert.ok(options && typeof options === 'object', 'Offline restoration verification options are required.');
  loadRuntime();
  const roots = [
    ['original CF', options.originalCfRoot],
    ['restored CF', options.restoredCfRoot],
    ['original CFE', options.originalCfeRoot],
    ['restored CFE', options.restoredCfeRoot],
  ];
  for (const [label, root] of roots) {
    assert.equal(typeof root, 'string', label + ' export path is required.');
    const resolved = fs.realpathSync.native(path.resolve(root));
    assertWithin(SUITE_REPORTS, resolved, label + ' export path');
    assertDirectory(resolved, label + ' export root');
    assertNoReparseTree(resolved);
  }
  const allowedNames = options.allowedNames || {};
  const cf = assertRestoredTree(
    path.resolve(options.originalCfRoot), path.resolve(options.restoredCfRoot),
    new Set(allowedNames.cf || []), 'Offline restored CF'
  );
  const cfe = assertRestoredTree(
    path.resolve(options.originalCfeRoot), path.resolve(options.restoredCfeRoot),
    new Set(allowedNames.cfe || []), 'Offline restored CFE'
  );
  return { status: 'passed', cf, cfe };
}

function finalizeExportedRestoration(attemptReportPath) {
  return finalizationSupport.finalize(attemptReportPath);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

if (require.main === module) {
  main().catch((error) => {
  const finalizationRequested = process.argv.slice(2).some((argument) => typeof argument === 'string' &&
    (argument === '--finalize-restoration' || argument.startsWith('--finalize-restoration=')));
  if (!finalizationRequested) {
    if (!report.finishedAt) {
      report.finishedAt = new Date().toISOString();
    }
    report.status = report.status === 'blocked' ? 'blocked' : 'failed';
    report.error = report.error || truncateLog(error && error.stack ? error.stack : errorMessage(error));
    try {
      writeReport();
    } catch {
      // Keep the original native acceptance failure as the process error.
    }
  }
  process.stderr.write((error && error.stack ? error.stack : errorMessage(error)) + '\n');
  process.exitCode = 1;
  });
}

module.exports = { verifyExportedRestoration };
