import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import {
  classifyDistributionConfiguratorError,
  inspectConfigurationXmlMetadata,
  prepareDistributionPlan,
} from '../../src/services/distribution/distributionPreflight';

function makeConfigurationXml(options: {
  name?: string;
  vendor?: string;
  version?: string;
  bom?: boolean;
  selfClosingVendor?: boolean;
  selfClosingVersion?: boolean;
}): string {
  const vendorTag = options.selfClosingVendor
    ? '<Vendor/>'
    : `<Vendor>${options.vendor ?? ''}</Vendor>`;
  const versionTag = options.selfClosingVersion
    ? '<Version/>'
    : `<Version>${options.version ?? ''}</Version>`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">
\t<Configuration uuid="42bff091-dd0b-4592-a67f-70c38db7993f">
\t\t<Properties>
\t\t\t<Name>${options.name ?? 'DemoApp'}</Name>
\t\t\t<Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>Demo &amp; Co</v8:content></v8:item></Synonym>
\t\t\t${vendorTag}
\t\t\t${versionTag}
\t\t</Properties>
\t\t<ChildObjects/>
\t</Configuration>
</MetaDataObject>`;
  return options.bom ? `\uFEFF${xml}` : xml;
}

async function createConfigDir(root: string, folderName: string, xml: string): Promise<string> {
  const dir = path.join(root, folderName);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'Configuration.xml'), xml, 'utf8');
  return dir;
}

suite('DistributionPreflight', () => {
  let tempRoot: string;

  setup(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cdt-dist-preflight-'));
  });

  teardown(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  test('inspectConfigurationXmlMetadata parses BOM, XML entities, self-closing and whitespace values', async () => {
    const dir = await createConfigDir(
      tempRoot,
      'cfg-entities',
      makeConfigurationXml({
        name: 'My_App',
        vendor: 'ACME &amp; &quot;Sons&quot;',
        version: '1.2.3.4',
        bom: true,
      })
    );
    const parsed = await inspectConfigurationXmlMetadata(dir);
    assert.strictEqual(parsed.ok, true);
    if (parsed.ok) {
      assert.deepStrictEqual(parsed.metadata, {
        name: 'My_App',
        vendor: 'ACME & "Sons"',
        version: '1.2.3.4',
      });
    }

    const emptyDir = await createConfigDir(
      tempRoot,
      'cfg-empty',
      makeConfigurationXml({
        name: 'EmptyMeta',
        selfClosingVendor: true,
        selfClosingVersion: true,
      })
    );
    const emptyParsed = await inspectConfigurationXmlMetadata(emptyDir);
    assert.strictEqual(emptyParsed.ok, true);
    if (emptyParsed.ok) {
      assert.deepStrictEqual(emptyParsed.metadata, {
        name: 'EmptyMeta',
        vendor: '',
        version: '',
      });
    }

    const missing = await inspectConfigurationXmlMetadata(path.join(tempRoot, 'missing'));
    assert.strictEqual(missing.ok, false);

    const badXmlDir = await createConfigDir(tempRoot, 'cfg-bad', '<MetaDataObject><broken');
    const bad = await inspectConfigurationXmlMetadata(badXmlDir);
    assert.strictEqual(bad.ok, false);
  });

  test('rejects missing outputs, duplicate output paths, wrong extensions and directory outputs', async () => {
    const xmlDir = await createConfigDir(
      tempRoot,
      'src',
      makeConfigurationXml({ name: 'App', vendor: 'Vendor', version: '1.0.0.1' })
    );

    const noOut = await prepareDistributionPlan({
      source: { kind: 'xmlDirectory', directoryPath: xmlDir },
    });
    assert.strictEqual(noOut.ok, false);
    if (!noOut.ok) {
      assert.strictEqual(noOut.code, 'DISTRIBUTION_OUTPUT_MISSING');
    }

    const samePath = path.join(tempRoot, 'out', 'same.cf');
    const conflict = await prepareDistributionPlan({
      source: { kind: 'xmlDirectory', directoryPath: xmlDir },
      cfFilePath: samePath,
      cfuFilePath: samePath,
    });
    assert.strictEqual(conflict.ok, false);
    if (!conflict.ok) {
      assert.strictEqual(conflict.code, 'DISTRIBUTION_OUTPUT_CONFLICT');
    }

    const badExt = await prepareDistributionPlan({
      source: { kind: 'xmlDirectory', directoryPath: xmlDir },
      cfFilePath: path.join(tempRoot, 'out', 'app.epf'),
    });
    assert.strictEqual(badExt.ok, false);
    if (!badExt.ok) {
      assert.strictEqual(badExt.code, 'DISTRIBUTION_OUTPUT_CONFLICT');
    }

    const dirAsOutput = path.join(tempRoot, 'existing.cf');
    await fs.mkdir(dirAsOutput);
    const dirConflict = await prepareDistributionPlan({
      source: { kind: 'xmlDirectory', directoryPath: xmlDir },
      cfFilePath: dirAsOutput,
    });
    assert.strictEqual(dirConflict.ok, false);
    if (!dirConflict.ok) {
      assert.strictEqual(dirConflict.code, 'DISTRIBUTION_OUTPUT_CONFLICT');
    }
  });

  test('first-time delivery: cf-only requires no previous files, cf+cfu skips cfu when previous dir is empty or only contains target cf', async () => {
    const xmlDir = await createConfigDir(
      tempRoot,
      'src',
      makeConfigurationXml({ name: 'App', vendor: 'Vendor', version: '1.0.0.1' })
    );
    const releasesDir = path.join(tempRoot, 'releases');
    await fs.mkdir(releasesDir);

    const cfOnly = await prepareDistributionPlan({
      source: { kind: 'xmlDirectory', directoryPath: xmlDir },
      cfFilePath: path.join(releasesDir, 'App_1.0.0.1.cf'),
    });
    assert.strictEqual(cfOnly.ok, true);
    if (cfOnly.ok) {
      assert.strictEqual(cfOnly.plan.effectiveCfuFilePath, undefined);
      assert.strictEqual(cfOnly.plan.cfuSkippedReason, undefined);
      assert.strictEqual(cfOnly.plan.warning, undefined);
    }

    const cfAndCfuEmptyDir = await prepareDistributionPlan({
      source: { kind: 'xmlDirectory', directoryPath: xmlDir },
      cfFilePath: path.join(releasesDir, 'App_1.0.0.1.cf'),
      cfuFilePath: path.join(releasesDir, 'App_1.0.0.1.cfu'),
      previousCfDirectory: releasesDir,
    });
    assert.strictEqual(cfAndCfuEmptyDir.ok, true);
    if (cfAndCfuEmptyDir.ok) {
      assert.strictEqual(cfAndCfuEmptyDir.plan.effectiveCfuFilePath, undefined);
      assert.strictEqual(cfAndCfuEmptyDir.plan.cfuSkippedReason, 'NO_PREVIOUS_VERSIONS');
      assert.ok(cfAndCfuEmptyDir.plan.warning);
      assert.deepStrictEqual(cfAndCfuEmptyDir.plan.previousCfPaths, []);
    }

    // Rebuilding into the same releasesDir where target cf already exists must exclude itself
    const targetCf = path.join(releasesDir, 'App_1.0.0.1.cf');
    await fs.writeFile(targetCf, 'dummy-cf', 'utf8');
    const selfOnly = await prepareDistributionPlan({
      source: { kind: 'xmlDirectory', directoryPath: xmlDir },
      cfFilePath: targetCf,
      cfuFilePath: path.join(releasesDir, 'App_1.0.0.1.cfu'),
      previousCfDirectory: releasesDir,
    });
    assert.strictEqual(selfOnly.ok, true);
    if (selfOnly.ok) {
      assert.strictEqual(selfOnly.plan.effectiveCfuFilePath, undefined);
      assert.strictEqual(selfOnly.plan.cfuSkippedReason, 'NO_PREVIOUS_VERSIONS');
    }

    // Adding an older v0.cf picks only v0.cf and excludes target cf
    const prevCf = path.join(releasesDir, 'App_1.0.0.0.cf');
    await fs.writeFile(prevCf, 'old-cf', 'utf8');
    const withPrev = await prepareDistributionPlan({
      source: { kind: 'xmlDirectory', directoryPath: xmlDir },
      cfFilePath: targetCf,
      cfuFilePath: path.join(releasesDir, 'App_1.0.0.1.cfu'),
      previousCfDirectory: releasesDir,
    });
    assert.strictEqual(withPrev.ok, true);
    if (withPrev.ok) {
      assert.strictEqual(withPrev.plan.effectiveCfuFilePath, path.resolve(releasesDir, 'App_1.0.0.1.cfu'));
      assert.strictEqual(withPrev.plan.cfuSkippedReason, undefined);
      assert.strictEqual(withPrev.plan.previousCfPaths.length, 1);
      assert.strictEqual(path.basename(withPrev.plan.previousCfPaths[0]), 'App_1.0.0.0.cf');
    }
  });

  test('cfu-only fails with DISTRIBUTION_PREVIOUS_REQUIRED when no previous versions exist', async () => {
    const xmlDir = await createConfigDir(
      tempRoot,
      'src',
      makeConfigurationXml({ name: 'App', vendor: 'Vendor', version: '1.0.0.2' })
    );
    const emptyDir = path.join(tempRoot, 'empty');
    await fs.mkdir(emptyDir);

    const noPrev = await prepareDistributionPlan({
      source: { kind: 'xmlDirectory', directoryPath: xmlDir },
      cfuFilePath: path.join(tempRoot, 'out', 'update.cfu'),
      previousCfDirectory: emptyDir,
    });
    assert.strictEqual(noPrev.ok, false);
    if (!noPrev.ok) {
      assert.strictEqual(noPrev.code, 'DISTRIBUTION_PREVIOUS_REQUIRED');
    }
  });

  test('validates Vendor and Version for XML sources and rejects previousVersions for xmlDirectory', async () => {
    const noVendorDir = await createConfigDir(
      tempRoot,
      'no-vendor',
      makeConfigurationXml({ name: 'App', vendor: '   ', version: '1.0.0.1' })
    );
    const vendorResult = await prepareDistributionPlan({
      source: { kind: 'xmlDirectory', directoryPath: noVendorDir },
      cfFilePath: path.join(tempRoot, 'out', 'a.cf'),
    });
    assert.strictEqual(vendorResult.ok, false);
    if (!vendorResult.ok) {
      assert.strictEqual(vendorResult.code, 'DISTRIBUTION_VENDOR_MISSING');
    }

    const noVersionDir = await createConfigDir(
      tempRoot,
      'no-version',
      makeConfigurationXml({ name: 'App', vendor: 'Vendor', selfClosingVersion: true })
    );
    const prevCf = path.join(tempRoot, 'prev.cf');
    await fs.writeFile(prevCf, 'prev', 'utf8');
    const versionForCfu = await prepareDistributionPlan({
      source: { kind: 'xmlDirectory', directoryPath: noVersionDir },
      cfuFilePath: path.join(tempRoot, 'out', 'u.cfu'),
      previousCfPaths: [prevCf],
    });
    assert.strictEqual(versionForCfu.ok, false);
    if (!versionForCfu.ok) {
      assert.strictEqual(versionForCfu.code, 'DISTRIBUTION_VERSION_MISSING');
    }

    const validXml = await createConfigDir(
      tempRoot,
      'valid-xml',
      makeConfigurationXml({ name: 'App', vendor: 'Vendor', version: '1.0.0.2' })
    );
    const prevVersionsWithXml = await prepareDistributionPlan({
      source: { kind: 'xmlDirectory', directoryPath: validXml },
      cfuFilePath: path.join(tempRoot, 'out', 'u.cfu'),
      previousVersions: ['1.0.0.1'],
    });
    assert.strictEqual(prevVersionsWithXml.ok, false);
    if (!prevVersionsWithXml.ok) {
      assert.strictEqual(prevVersionsWithXml.code, 'DISTRIBUTION_PREVIOUS_INVALID');
    }
  });

  test('validates previousCfPaths, previousXmlDirectories, deduplicates canonical paths, and checks infobase sources', async () => {
    const xmlDir = await createConfigDir(
      tempRoot,
      'src',
      makeConfigurationXml({ name: 'App', vendor: 'Vendor', version: '1.0.0.2' })
    );
    const prevCf = path.join(tempRoot, 'v1.cf');
    await fs.writeFile(prevCf, 'v1', 'utf8');

    const dedup = await prepareDistributionPlan({
      source: { kind: 'xmlDirectory', directoryPath: xmlDir },
      cfuFilePath: path.join(tempRoot, 'out', 'u.cfu'),
      previousCfPaths: [prevCf, prevCf],
    });
    assert.strictEqual(dedup.ok, true);
    if (dedup.ok) {
      assert.strictEqual(dedup.plan.previousCfPaths.length, 1);
    }

    const badPrevXml = await prepareDistributionPlan({
      source: { kind: 'xmlDirectory', directoryPath: xmlDir },
      cfuFilePath: path.join(tempRoot, 'out', 'u.cfu'),
      previousXmlDirectories: [path.join(tempRoot, 'does-not-exist')],
    });
    assert.strictEqual(badPrevXml.ok, false);
    if (!badPrevXml.ok) {
      assert.strictEqual(badPrevXml.code, 'DISTRIBUTION_PREVIOUS_INVALID');
    }

    const webInfobase = await prepareDistributionPlan({
      source: {
        kind: 'infobase',
        entry: {
          id: 'web-1',
          name: 'Web',
          type: 'web',
          webUrl: 'https://example.local/app',
          hasStoredPassword: false,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      },
      cfFilePath: path.join(tempRoot, 'out', 'web.cf'),
    });
    assert.strictEqual(webInfobase.ok, false);
    if (!webInfobase.ok) {
      assert.strictEqual(webInfobase.code, 'DISTRIBUTION_SOURCE_INVALID');
    }

    const serverWithVersions = await prepareDistributionPlan({
      source: {
        kind: 'infobase',
        entry: {
          id: 'srv-1',
          name: 'Server',
          type: 'server',
          server: 'srv01',
          database: 'app',
          hasStoredPassword: false,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      },
      cfuFilePath: path.join(tempRoot, 'out', 'srv.cfu'),
      previousVersions: ['1.0.0.1'],
    });
    assert.strictEqual(serverWithVersions.ok, true);
  });

  test('classifyDistributionConfiguratorError maps known 1C platform diagnostics', () => {
    const vendor = classifyDistributionConfiguratorError(
      'Для создания файлов требуется заполненное свойство Поставщик.'
    );
    assert.strictEqual(vendor?.code, 'DISTRIBUTION_VENDOR_MISSING');

    const dbUpdate = classifyDistributionConfiguratorError(
      'Для создания файлов требуется обновить конфигурацию базы данных'
    );
    assert.strictEqual(dbUpdate?.code, 'DISTRIBUTION_DB_UPDATE_REQUIRED');

    const badCf = classifyDistributionConfiguratorError(
      'Неверная конфигурация для обновления: C:\\Temp\\v1_dump.cf'
    );
    assert.strictEqual(badCf?.code, 'DISTRIBUTION_PREVIOUS_CF_INVALID');
    assert.match(badCf?.message ?? '', /DumpCfg|ibcmd/iu);

    assert.strictEqual(classifyDistributionConfiguratorError('Неизвестный сбой сети'), undefined);
  });
});
