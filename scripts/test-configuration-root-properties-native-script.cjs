'use strict';

const assert = require('node:assert/strict');
const {
  createNativeRestorationSteps,
  runNativeRestorationSteps,
  safeNativeLog,
} = require('./configuration-root-properties-native-restoration.cjs');
const { createNativeXmlSupport } = require('./configuration-root-properties-native-xml.cjs');

const expectedStepIds = [
  'restore-cf',
  'restore-cfe',
  'activate-cfe',
  'check-cf',
  'check-cfe',
  'apply-cf',
  'apply-cfe',
  'reactivate-cfe',
];

function makeSteps() {
  return createNativeRestorationSteps({
    cfImportArgs: ['fake', 'import-cf'],
    cfeImportArgs: ['fake', 'import-cfe'],
    activateCfeArgs: ['fake', 'active-yes'],
    checkCfArgs: ['fake', 'check-cf'],
    checkCfeArgs: ['fake', 'check-cfe'],
    applyCfArgs: ['fake', 'apply-cf'],
    applyCfeArgs: ['fake', 'apply-cfe'],
  });
}

function runCommandLogFaultInjection() {
  const epipe = Object.assign(new Error('EPIPE: stdout closed'), { code: 'EPIPE' });
  let callbackCalls = 0;
  const failed = safeNativeLog(() => { throw epipe; }, '[ibcmd] restore\n', () => {
    callbackCalls += 1;
    throw new Error('recorder unavailable');
  });
  assert.equal(failed, false, 'A broken command logger must be reported as non-fatal.');
  assert.equal(callbackCalls, 1, 'The command-log error callback must receive EPIPE.');
  assert.equal(safeNativeLog(() => {}, '[ibcmd] restore\n'), true);
  return { commandLogEpipe: true };
}

function runNativeXmlAttributeFaultInjection() {
  const xmlSupport = createNativeXmlSupport({
    dom: {}, fs: {}, path: {}, report: {}, truncateLog: String, errorMessage: String, findManifestPath() {},
  });
  const namespaces = Array.from({ length: 17 }, (_, index) => ({ name: 'xmlns:n' + index, value: 'urn:n' + index }));
  const valid = { attributes: [{ name: 'xsi:type', value: 'xr:MDObjectRef' }, ...namespaces] };
  assert.equal(xmlSupport.nonNamespaceAttributes(valid).length, 1);
  const foreign = { attributes: [{ name: 'xsi:type', value: 'xr:MDObjectRef' }, ...namespaces, { name: 'evil:marker', value: 'nope' }] };
  assert.equal(xmlSupport.nonNamespaceAttributes(foreign).length, 2);
  assert.throws(() => assert.equal(xmlSupport.nonNamespaceAttributes(foreign).length, 1), /2/u);
  return { redundantNamespaceAttributes: 17, foreignAttributeRejected: true };
}

function runDumpInfoFingerprintRegression() {
  const dom = require('../out/src/compareMerge/xml/xmlDom.js');
  const xmlSupport = createNativeXmlSupport({ dom, fs: {}, path: {}, report: {}, truncateLog: String, errorMessage: String, findManifestPath() {} });
  const make = (extra = '', version = '2.17') => `<Root><Metadata name="Configuration.Target" id="id-1" configVersion="${version}"/><Metadata name="Catalog.Products" id="id-2" configVersion="2.17"/>${extra}</Root>`;
  const allowed = new Set(['Configuration.Target', 'Catalog.Products']);
  const baseline = xmlSupport.dumpInfoFingerprint(make(), allowed, 'dump baseline');
  const versionOnly = xmlSupport.dumpInfoFingerprint(make('', '2.20'), allowed, 'dump version');
  assert.deepEqual(versionOnly.fingerprint, baseline.fingerprint, 'configVersion-only change must normalize');
  const negatives = [
    ['name', make('', '2.17').replace('Catalog.Products', 'Catalog.Renamed')],
    ['id', make().replace('id-2', 'id-other')],
    ['text', make().replace('configVersion="2.17"', 'configVersion="2.17">text</Metadata>')],
    ['add', make('<Metadata name="Extra" id="id-3" configVersion="2.17"/>')],
    ['remove', '<Root><Metadata name="Configuration.Target" id="id-1" configVersion="2.17"/></Root>'],
    ['order', '<Root><Metadata name="Catalog.Products" id="id-2" configVersion="2.17"/><Metadata name="Configuration.Target" id="id-1" configVersion="2.17"/></Root>'],
  ];
  let rejectedNegativeCases = 0;
  for (const [label, xml] of negatives) {
    try {
      const candidate = xmlSupport.dumpInfoFingerprint(xml, allowed, 'dump ' + label);
      assert.notDeepEqual(candidate.fingerprint, baseline.fingerprint, label + ' dump mutation must be rejected by fingerprint.');
    } catch (error) {
      assert.match(String(error && error.message), /dump|Metadata|captured|duplicate/iu, label + ' must fail with a dump validation error.');
    }
    rejectedNegativeCases += 1;
  }
  return { dumpInfoVersionOnlyAllowed: true, dumpInfoNegativeCases: rejectedNegativeCases };
}

function runDumpInfoUnstampedRegression() {
  const dom = require('../out/src/compareMerge/xml/xmlDom.js');
  const xmlSupport = createNativeXmlSupport({ dom, fs: {}, path: {}, report: {}, truncateLog: String, errorMessage: String, findManifestPath() {} });
  const baseline = '<Root><Metadata name="Configuration.Target" id="id-1" configVersion="2.17"/><Metadata name="Catalog.Products" id="id-2"/></Root>';
  const allowed = new Set(['Configuration.Target', 'Catalog.Products']);
  const versioned = new Set(['Configuration.Target']);
  const original = xmlSupport.dumpInfoFingerprint(baseline, allowed, 'unstamped baseline', { configVersionNames: versioned });
  const versionOnly = xmlSupport.dumpInfoFingerprint(baseline.replace('2.17', '2.20'), allowed, 'unstamped version', { configVersionNames: versioned });
  assert.deepEqual(versionOnly.fingerprint, original.fingerprint);
  const negatives = [
    baseline.replace('Catalog.Products', 'Catalog.Renamed'),
    baseline.replace('id-2', 'id-other'),
    baseline.replace('id="id-2"', 'id="id-2">text</Metadata>'),
    baseline.replace('</Root>', '<Metadata name="Extra" id="id-3"/></Root>'),
    baseline.replace('<Metadata name="Catalog.Products" id="id-2"/>', ''),
    baseline.replace('<Metadata name="Catalog.Products" id="id-2"/>', '<Metadata name="Catalog.Products" id="id-2" configVersion="2.17"/>'),
  ];
  for (const [index, candidateXml] of negatives.entries()) {
    try {
      assert.notDeepEqual(
        xmlSupport.dumpInfoFingerprint(candidateXml, allowed, 'unstamped negative ' + String(index), { configVersionNames: versioned }).fingerprint,
        original.fingerprint,
        'unstamped mutation ' + String(index) + ' must be rejected'
      );
    } catch (error) {
      assert.match(String(error && error.message), /unstamped|Metadata|captured|duplicate/iu);
    }
  }
  return { unstampedMetadataPreserved: true, unstampedNegativeCases: negatives.length };
}

function runRecoveryFaultInjection() {
  const attempted = [];
  const eacces = Object.assign(new Error('EACCES: report path denied'), { code: 'EACCES' });
  const sizeLimit = Object.assign(new Error('Native acceptance report exceeds its bounded size.'), { code: 'REPORT_LIMIT' });
  const progressPipe = Object.assign(new Error('EPIPE: progress output closed'), { code: 'EPIPE' });
  let reportWrites = 0;
  const result = runNativeRestorationSteps({
    steps: makeSteps(),
    onProgress(step) {
      if (step.id === 'activate-cfe') {
        throw progressPipe;
      }
    },
    writeReport(step) {
      reportWrites += 1;
      if (step.id === 'restore-cf') {
        throw eacces;
      }
      if (step.id === 'restore-cfe') {
        throw sizeLimit;
      }
    },
    executeCommand(step) {
      attempted.push(step.id);
      if (step.id === 'check-cf') {
        throw new Error('fake CF check failure');
      }
      return { status: 0 };
    },
    onReportError() {
      throw new Error('fake in-memory recorder failure');
    },
    safeStderr() {
      throw new Error('fake stderr EPIPE');
    },
  });

  assert.deepEqual(attempted, expectedStepIds,
    'Every CF/CFE restore, activation, check, and apply command must be attempted despite logger failures.');
  assert.equal(reportWrites, expectedStepIds.length * 2, 'The runner should attempt before/after report writes per command.');
  assert.deepEqual(result.outcomes.map((entry) => entry.id), expectedStepIds);
  assert.deepEqual(result.commandFailures.map((entry) => entry.id), ['check-cf']);
  assert.ok(result.reportingErrors.some((entry) => entry.error.code === 'EACCES'));
  assert.ok(result.reportingErrors.some((entry) => entry.error.code === 'REPORT_LIMIT'));
  assert.ok(result.reportingErrors.some((entry) => entry.error.code === 'EPIPE'));
  return { attempted: attempted.length, reportFailures: result.reportingErrors.length, commandFailures: result.commandFailures.length };
}

const result = runRecoveryFaultInjection();
const commandLogResult = runCommandLogFaultInjection();
const xmlAttributeResult = runNativeXmlAttributeFaultInjection();
const dumpInfoResult = runDumpInfoFingerprintRegression();
const unstampedResult = runDumpInfoUnstampedRegression();
process.stdout.write(JSON.stringify({ status: 'passed', ...result, ...commandLogResult, ...xmlAttributeResult, ...dumpInfoResult, ...unstampedResult }) + '\n');
