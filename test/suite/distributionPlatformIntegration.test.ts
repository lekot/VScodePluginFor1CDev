import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import {
  buildConfiguratorCreateInfobaseArgs,
  buildConfiguratorLoadConfigAndUpdateDbArgs,
} from '../../src/services/configurator/configuratorBatchArgs';
import { resolveConfiguratorExecutableForStandalone } from '../../src/services/configurator/configuratorExecutableResolver';
import { runConfiguratorProcess } from '../../src/services/configurator/configuratorProcessRunner';
import { inspectConfigurationXmlMetadata } from '../../src/services/distribution/distributionPreflight';
import { buildDistributionFiles } from '../../src/services/distribution/distributionService';
import type { InfobaseEntry } from '../../src/infobases/models/infobaseEntry';

const execFileAsync = promisify(execFile);
const RUN_PLATFORM_TESTS = process.env.CDT_RUN_1CV8_DISTRIBUTION_TESTS === '1';
const NO_CANCEL = {
  isCancellationRequested: false,
  onCancellationRequested: () => ({ dispose: () => undefined }),
};

async function runDesigner(exe: string, args: readonly string[], outPath: string): Promise<{ exitCode: number; log: string }> {
  const fullArgs = [...args, '/Out', outPath];
  let exitCode = 0;
  try {
    await execFileAsync(exe, fullArgs, { timeout: 90_000, windowsHide: true });
  } catch (error) {
    exitCode = typeof (error as { code?: unknown }).code === 'number'
      ? (error as { code: number }).code
      : 1;
  }
  const log = await fs.readFile(outPath, 'utf8').catch(() => '');
  return { exitCode, log };
}

suite('DistributionPlatformIntegration (1cv8)', function () {
  this.timeout(180_000);

  let tempRoot = '';
  let exePath = '';
  let ibcmdPath = '';
  let v1Xml = '';
  let v2Xml = '';
  let v3Xml = '';
  let noVendorXml = '';
  let releasesDir = '';
  let v1Cf = '';
  let v2Cf = '';
  let v1ToV2Cfu = '';
  let multiV3Cfu = '';

  suiteSetup(async function () {
    if (!RUN_PLATFORM_TESTS) {
      this.skip();
      return;
    }
    const resolved = resolveConfiguratorExecutableForStandalone();
    if (resolved.status !== 'resolved') {
      throw new Error(`1cv8 executable not found: ${resolved.message}`);
    }
    exePath = resolved.path;
    ibcmdPath = path.join(path.dirname(exePath), process.platform === 'win32' ? 'ibcmd.exe' : 'ibcmd');
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cdt-dist-e2e-'));
    releasesDir = path.join(tempRoot, 'releases');
    v1Xml = path.join(tempRoot, 'v1_xml');
    v2Xml = path.join(tempRoot, 'v2_xml');
    v3Xml = path.join(tempRoot, 'v3_xml');
    noVendorXml = path.join(tempRoot, 'no_vendor_xml');
    await fs.mkdir(releasesDir, { recursive: true });
    await fs.mkdir(v1Xml, { recursive: true });
    await fs.mkdir(v2Xml, { recursive: true });
    await fs.mkdir(v3Xml, { recursive: true });
    await fs.mkdir(noVendorXml, { recursive: true });

    const bootstrapIb = path.join(tempRoot, 'bootstrap_ib');
    const createRes = await runConfiguratorProcess({
      executablePath: exePath,
      batchArguments: buildConfiguratorCreateInfobaseArgs({
        infobaseDirectory: bootstrapIb,
        outputFilePath: path.join(tempRoot, 'bootstrap-create.log'),
      }),
      timeoutMs: 60_000,
      cancellation: NO_CANCEL,
    });
    assert.strictEqual(createRes.status, 'acknowledged', createRes.combinedLog);

    const dumpRes = await runDesigner(
      exePath,
      ['DESIGNER', '/F', bootstrapIb, '/DisableStartupDialogs', '/DisableStartupMessages', '/DumpConfigToFiles', v1Xml],
      path.join(tempRoot, 'bootstrap-dump.log')
    );
    assert.strictEqual(dumpRes.exitCode, 0, dumpRes.log);

    const rawTemplate = await fs.readFile(path.join(v1Xml, 'Configuration.xml'), 'utf8');
    const withVendor = (version: string, comment: string): string =>
      rawTemplate
        .replace('<Vendor/>', '<Vendor>CDTTestVendor</Vendor>')
        .replace('<Version/>', `<Version>${version}</Version>`)
        .replace('<Comment/>', `<Comment>${comment}</Comment>`);

    await fs.cp(v1Xml, v2Xml, { recursive: true });
    await fs.cp(v1Xml, v3Xml, { recursive: true });
    await fs.cp(v1Xml, noVendorXml, { recursive: true });
    await fs.writeFile(path.join(v1Xml, 'Configuration.xml'), withVendor('1.0.0.1', 'v1'), 'utf8');
    await fs.writeFile(path.join(v2Xml, 'Configuration.xml'), withVendor('1.0.0.2', 'v2'), 'utf8');
    await fs.writeFile(path.join(v3Xml, 'Configuration.xml'), withVendor('1.0.0.3', 'v3'), 'utf8');
    await fs.writeFile(path.join(noVendorXml, 'Configuration.xml'), rawTemplate.replace('<Version/>', '<Version>1.0.0.1</Version>'), 'utf8');

    v1Cf = path.join(releasesDir, 'App_1.0.0.1.cf');
    v2Cf = path.join(releasesDir, 'App_1.0.0.2.cf');
    v1ToV2Cfu = path.join(releasesDir, 'App_1.0.0.1_to_1.0.0.2.cfu');
    multiV3Cfu = path.join(releasesDir, 'App_multi_to_1.0.0.3.cfu');
  });

  suiteTeardown(async () => {
    if (tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  test('first delivery into empty previousCfDirectory creates cf and skips cfu cleanly', async () => {
    const result = await buildDistributionFiles({
      source: { kind: 'xmlDirectory', directoryPath: v1Xml },
      cfFilePath: v1Cf,
      cfuFilePath: path.join(releasesDir, 'App_1.0.0.1.cfu'),
      previousCfDirectory: releasesDir,
    });
    assert.strictEqual(result.state, 'completed', result.state === 'completed' ? '' : result.message);
    if (result.state === 'completed') {
      assert.ok((result.cfSizeBytes ?? 0) > 0);
      assert.strictEqual(result.cfuFilePath, undefined);
      assert.strictEqual(result.cfuSkippedReason, 'NO_PREVIOUS_VERSIONS');
      assert.ok(result.warning);
    }
  });

  test('second delivery builds cf+cfu from previousCfDirectory and excludes target cf on rebuild', async () => {
    const result = await buildDistributionFiles({
      source: { kind: 'xmlDirectory', directoryPath: v2Xml },
      cfFilePath: v2Cf,
      cfuFilePath: v1ToV2Cfu,
      previousCfDirectory: releasesDir,
    });
    assert.strictEqual(result.state, 'completed', result.state === 'completed' ? '' : result.message);
    if (result.state === 'completed') {
      assert.ok((result.cfSizeBytes ?? 0) > 0);
      assert.ok((result.cfuSizeBytes ?? 0) > 0);
      assert.strictEqual(result.previousCfCount, 1);
    }

    const rebuild = await buildDistributionFiles({
      source: { kind: 'xmlDirectory', directoryPath: v2Xml },
      cfFilePath: v2Cf,
      cfuFilePath: v1ToV2Cfu,
      previousCfDirectory: releasesDir,
    });
    assert.strictEqual(rebuild.state, 'completed', rebuild.state === 'completed' ? '' : rebuild.message);
    if (rebuild.state === 'completed') {
      assert.strictEqual(rebuild.previousCfCount, 1);
    }
  });

  test('builds multi-version cfu from [v1.cf, v2.cf] and builds cfu from previousXmlDirectories', async () => {
    const multi = await buildDistributionFiles({
      source: { kind: 'xmlDirectory', directoryPath: v3Xml },
      cfuFilePath: multiV3Cfu,
      previousCfPaths: [v1Cf, v2Cf],
    });
    assert.strictEqual(multi.state, 'completed', multi.state === 'completed' ? '' : multi.message);
    if (multi.state === 'completed') {
      assert.strictEqual(multi.previousCfCount, 2);
      assert.ok((multi.cfuSizeBytes ?? 0) > 0);
    }

    const fromXmlPrev = await buildDistributionFiles({
      source: { kind: 'xmlDirectory', directoryPath: v2Xml },
      cfuFilePath: path.join(tempRoot, 'from_prev_xml.cfu'),
      previousXmlDirectories: [v1Xml],
    });
    assert.strictEqual(fromXmlPrev.state, 'completed', fromXmlPrev.state === 'completed' ? '' : fromXmlPrev.message);
    if (fromXmlPrev.state === 'completed') {
      assert.strictEqual(fromXmlPrev.previousCfCount, 1);
    }
  });

  test('real 1cv8 /UpdateCfg applies produced cfu files cleanly and advances configuration Version', async () => {
    const verifyIb = path.join(tempRoot, 'verify_ib');
    await runConfiguratorProcess({
      executablePath: exePath,
      batchArguments: buildConfiguratorCreateInfobaseArgs({
        infobaseDirectory: verifyIb,
        outputFilePath: path.join(tempRoot, 'verify-create.log'),
      }),
      timeoutMs: 60_000,
      cancellation: NO_CANCEL,
    });

    const loadV1 = await runDesigner(
      exePath,
      ['DESIGNER', '/F', verifyIb, '/DisableStartupDialogs', '/DisableStartupMessages', '/LoadCfg', v1Cf, '/UpdateDBCfg'],
      path.join(tempRoot, 'verify-load-v1.log')
    );
    assert.strictEqual(loadV1.exitCode, 0, loadV1.log);

    const updV2 = await runDesigner(
      exePath,
      ['DESIGNER', '/F', verifyIb, '/DisableStartupDialogs', '/DisableStartupMessages', '/UpdateCfg', v1ToV2Cfu, '/UpdateDBCfg'],
      path.join(tempRoot, 'verify-upd-v2.log')
    );
    assert.strictEqual(updV2.exitCode, 0, updV2.log);

    const dumpV2Dir = path.join(tempRoot, 'dumped_v2');
    await fs.mkdir(dumpV2Dir, { recursive: true });
    const dumpV2 = await runDesigner(
      exePath,
      ['DESIGNER', '/F', verifyIb, '/DisableStartupDialogs', '/DisableStartupMessages', '/DumpConfigToFiles', dumpV2Dir],
      path.join(tempRoot, 'verify-dump-v2.log')
    );
    assert.strictEqual(dumpV2.exitCode, 0, dumpV2.log);
    const metaV2 = await inspectConfigurationXmlMetadata(dumpV2Dir);
    assert.strictEqual(metaV2.ok, true);
    if (metaV2.ok) {
      assert.strictEqual(metaV2.metadata.version, '1.0.0.2');
    }

    const updV3 = await runDesigner(
      exePath,
      ['DESIGNER', '/F', verifyIb, '/DisableStartupDialogs', '/DisableStartupMessages', '/UpdateCfg', multiV3Cfu, '/UpdateDBCfg'],
      path.join(tempRoot, 'verify-upd-v3.log')
    );
    assert.strictEqual(updV3.exitCode, 0, updV3.log);

    const dumpV3Dir = path.join(tempRoot, 'dumped_v3');
    await fs.mkdir(dumpV3Dir, { recursive: true });
    const dumpV3 = await runDesigner(
      exePath,
      ['DESIGNER', '/F', verifyIb, '/DisableStartupDialogs', '/DisableStartupMessages', '/DumpConfigToFiles', dumpV3Dir],
      path.join(tempRoot, 'verify-dump-v3.log')
    );
    assert.strictEqual(dumpV3.exitCode, 0, dumpV3.log);
    const metaV3 = await inspectConfigurationXmlMetadata(dumpV3Dir);
    assert.strictEqual(metaV3.ok, true);
    if (metaV3.ok) {
      assert.strictEqual(metaV3.metadata.version, '1.0.0.3');
    }
  });

  test('existing file infobase source builds cf directly without running UpdateDBCfg', async () => {
    const existingIb = path.join(tempRoot, 'existing_ib');
    const cRes = await runConfiguratorProcess({
      executablePath: exePath,
      batchArguments: buildConfiguratorCreateInfobaseArgs({
        infobaseDirectory: existingIb,
        outputFilePath: path.join(tempRoot, 'existing-create.log'),
      }),
      timeoutMs: 60_000,
      cancellation: NO_CANCEL,
    });
    assert.strictEqual(cRes.status, 'acknowledged', cRes.combinedLog);
    const lRes = await runConfiguratorProcess({
      executablePath: exePath,
      batchArguments: buildConfiguratorLoadConfigAndUpdateDbArgs({
        target: { type: 'file', filePath: existingIb },
        sourceDirectory: v1Xml,
        outputFilePath: path.join(tempRoot, 'existing-load.log'),
      }),
      timeoutMs: 60_000,
      cancellation: NO_CANCEL,
    });
    assert.strictEqual(lRes.status, 'acknowledged', lRes.combinedLog);

    const entry: InfobaseEntry = {
      id: 'e2e-file-ib',
      name: 'ExistingIB',
      type: 'file',
      filePath: existingIb,
      hasStoredPassword: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const result = await buildDistributionFiles({
      source: { kind: 'infobase', entry },
      cfFilePath: path.join(tempRoot, 'from_existing_ib.cf'),
    });
    assert.strictEqual(result.state, 'completed', result.state === 'completed' ? '' : result.message);
  });

  test('negative platform cases: missing Vendor and ibcmd-generated .cf rejected with typed codes', async () => {
    const vendorFail = await buildDistributionFiles({
      source: { kind: 'xmlDirectory', directoryPath: noVendorXml },
      cfFilePath: path.join(tempRoot, 'no_vendor.cf'),
    });
    assert.strictEqual(vendorFail.state, 'failed');
    if (vendorFail.state === 'failed') {
      assert.strictEqual(vendorFail.code, 'DISTRIBUTION_VENDOR_MISSING');
    }

    const ibcmdBase = path.join(tempRoot, 'ibcmd_base');
    const ibcmdCf = path.join(tempRoot, 'ibcmd_dump.cf');
    await execFileAsync(ibcmdPath, ['infobase', 'create', `--db-path=${ibcmdBase}`], { windowsHide: true });
    await execFileAsync(ibcmdPath, ['infobase', 'config', 'import', `--db-path=${ibcmdBase}`, v1Xml, `--out=${ibcmdCf}`], { windowsHide: true });

    const invalidPrev = await buildDistributionFiles({
      source: { kind: 'xmlDirectory', directoryPath: v2Xml },
      cfuFilePath: path.join(tempRoot, 'bad_prev.cfu'),
      previousCfPaths: [ibcmdCf],
    });
    assert.strictEqual(invalidPrev.state, 'failed');
    if (invalidPrev.state === 'failed') {
      assert.strictEqual(invalidPrev.code, 'DISTRIBUTION_PREVIOUS_CF_INVALID');
    }
  });
});
