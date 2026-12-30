import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import type { ConfiguratorProcessOutcome, ConfiguratorProcessRunnerOptions } from '../../src/services/configurator/configuratorProcessRunner';
import { InfobaseConfigurationQueueQuarantinedError } from '../../src/infobases/infobaseConfigurationOperationQueue';
import {
  buildDistributionFiles,
  type DistributionServiceDependencies,
} from '../../src/services/distribution/distributionService';
import type { InfobaseEntry } from '../../src/infobases/models/infobaseEntry';

function makeXml(name: string, vendor: string, version: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20">
  <Configuration uuid="42bff091-dd0b-4592-a67f-70c38db7993f">
    <Properties>
      <Name>${name}</Name>
      <Vendor>${vendor}</Vendor>
      <Version>${version}</Version>
    </Properties>
    <ChildObjects/>
  </Configuration>
</MetaDataObject>`;
}

function ackOutcome(options: ConfiguratorProcessRunnerOptions, log = 'ok'): ConfiguratorProcessOutcome {
  return {
    status: 'acknowledged',
    started: true,
    effectPossible: true,
    exitCode: 0,
    signal: null,
    combinedLog: log,
    outputFileReadable: true,
    logTruncated: false,
    diagnostic: {
      executablePath: options.executablePath,
      args: [...options.batchArguments.diagnosticArgs],
    },
  };
}

function createFakeQueue() {
  const keys: string[][] = [];
  return {
    keys,
    queue: {
      async runComposite<T>(
        identities: readonly ({ canonicalTargetId: string } | string)[],
        operation: () => Promise<T>
      ): Promise<T> {
        keys.push(identities.map((id) => (typeof id === 'string' ? id : id.canonicalTargetId)));
        return operation();
      },
    },
  };
}

async function writeStagingFromArgs(args: readonly string[], content = 'binary-payload'): Promise<void> {
  for (const flag of ['-cffile', '-cfufile']) {
    const idx = args.indexOf(flag);
    if (idx >= 0 && args[idx + 1]) {
      await fs.writeFile(args[idx + 1], content, 'utf8');
    }
  }
}

suite('DistributionService', () => {
  let tempRoot: string;

  setup(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cdt-dist-svc-'));
  });

  teardown(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  test('builds cf-only from XML directory via temp IB and cleans up temp root', async () => {
    const xmlDir = path.join(tempRoot, 'xml');
    await fs.mkdir(xmlDir);
    await fs.writeFile(path.join(xmlDir, 'Configuration.xml'), makeXml('Demo', 'Vendor', '1.0.0.1'), 'utf8');
    const cfOut = path.join(tempRoot, 'nested', 'Demo_1.0.0.1.cf');
    const calls: ConfiguratorProcessRunnerOptions[] = [];
    let observedTempIbDir = '';

    const deps: DistributionServiceDependencies = {
      resolveExecutable: () => ({
        status: 'resolved',
        path: 'C:\\1cv8\\bin\\1cv8.exe',
        version: '8.3.27.1859',
        source: 'settings',
      }),
      runProcess: async (options) => {
        calls.push(options);
        if (options.batchArguments.operation === 'createInfobase') {
          const match = options.batchArguments.executionArgs[1]?.match(/^File='(.+)';$/);
          observedTempIbDir = match?.[1] ?? '';
          await fs.mkdir(observedTempIbDir, { recursive: true });
        }
        if (options.batchArguments.operation === 'createDistributionFiles') {
          await writeStagingFromArgs(options.batchArguments.executionArgs, 'CF-CONTENT');
        }
        return ackOutcome(options);
      },
    };

    const result = await buildDistributionFiles(
      {
        source: { kind: 'xmlDirectory', directoryPath: xmlDir },
        cfFilePath: cfOut,
      },
      deps
    );

    assert.strictEqual(result.state, 'completed');
    if (result.state === 'completed') {
      assert.strictEqual(result.cfFilePath, path.resolve(cfOut));
      assert.strictEqual(result.cfuFilePath, undefined);
      assert.strictEqual(result.cfSizeBytes, Buffer.byteLength('CF-CONTENT', 'utf8'));
      assert.strictEqual(result.configurationName, 'Demo');
      assert.strictEqual(result.vendor, 'Vendor');
      assert.strictEqual(result.version, '1.0.0.1');
    }
    assert.deepStrictEqual(
      calls.map((c) => c.batchArguments.operation),
      ['createInfobase', 'loadConfigAndUpdateDb', 'createDistributionFiles']
    );
    assert.strictEqual(await fs.readFile(cfOut, 'utf8'), 'CF-CONTENT');
    if (observedTempIbDir) {
      await assert.rejects(() => fs.access(observedTempIbDir));
    }
  });

  test('builds cf+cfu in one call when previous versions exist, and skips cfu cleanly when previous dir is empty', async () => {
    const xmlDir = path.join(tempRoot, 'xml');
    const relDir = path.join(tempRoot, 'releases');
    await fs.mkdir(xmlDir);
    await fs.mkdir(relDir);
    await fs.writeFile(path.join(xmlDir, 'Configuration.xml'), makeXml('Demo', 'Vendor', '1.0.0.2'), 'utf8');

    const emptyDeps: DistributionServiceDependencies = {
      resolveExecutable: () => ({ status: 'resolved', path: '1cv8.exe', version: '8.3.27.1859', source: 'discovery' }),
      runProcess: async (options) => {
        if (options.batchArguments.operation === 'createDistributionFiles') {
          assert.strictEqual(options.batchArguments.executionArgs.includes('-cfufile'), false);
          await writeStagingFromArgs(options.batchArguments.executionArgs, 'CF-V2');
        }
        return ackOutcome(options);
      },
    };
    const first = await buildDistributionFiles(
      {
        source: { kind: 'xmlDirectory', directoryPath: xmlDir },
        cfFilePath: path.join(relDir, 'Demo_1.0.0.2.cf'),
        cfuFilePath: path.join(relDir, 'Demo_1.0.0.2.cfu'),
        previousCfDirectory: relDir,
      },
      emptyDeps
    );
    assert.strictEqual(first.state, 'completed');
    if (first.state === 'completed') {
      assert.strictEqual(first.cfuFilePath, undefined);
      assert.strictEqual(first.cfuSkippedReason, 'NO_PREVIOUS_VERSIONS');
      assert.ok(first.warning);
    }

    const v1Cf = path.join(relDir, 'Demo_1.0.0.1.cf');
    await fs.writeFile(v1Cf, 'CF-V1', 'utf8');
    let distArgs: readonly string[] = [];
    const secondDeps: DistributionServiceDependencies = {
      resolveExecutable: () => ({ status: 'resolved', path: '1cv8.exe', version: '8.3.27.1859', source: 'discovery' }),
      runProcess: async (options) => {
        if (options.batchArguments.operation === 'createDistributionFiles') {
          distArgs = options.batchArguments.executionArgs;
          await writeStagingFromArgs(options.batchArguments.executionArgs, 'DIST-PAYLOAD');
        }
        return ackOutcome(options);
      },
    };
    const second = await buildDistributionFiles(
      {
        source: { kind: 'xmlDirectory', directoryPath: xmlDir },
        cfFilePath: path.join(relDir, 'Demo_1.0.0.2.cf'),
        cfuFilePath: path.join(relDir, 'Demo_1.0.0.2.cfu'),
        previousCfDirectory: relDir,
      },
      secondDeps
    );
    assert.strictEqual(second.state, 'completed');
    if (second.state === 'completed') {
      assert.strictEqual(second.previousCfCount, 1);
      assert.ok(second.cfuFilePath);
      assert.ok(second.cfFilePath);
    }
    const fIndices = distArgs.flatMap((token, idx) => (token === '-f' ? [distArgs[idx + 1]] : []));
    assert.strictEqual(fIndices.length, 1);
    assert.strictEqual(path.basename(fIndices[0]), 'Demo_1.0.0.1.cf');
  });

  test('builds temp distribution cf for previousXmlDirectories before creating cfu', async () => {
    const v1Xml = path.join(tempRoot, 'v1');
    const v2Xml = path.join(tempRoot, 'v2');
    await fs.mkdir(v1Xml);
    await fs.mkdir(v2Xml);
    await fs.writeFile(path.join(v1Xml, 'Configuration.xml'), makeXml('Demo', 'Vendor', '1.0.0.1'), 'utf8');
    await fs.writeFile(path.join(v2Xml, 'Configuration.xml'), makeXml('Demo', 'Vendor', '1.0.0.2'), 'utf8');

    const ops: string[] = [];
    let cfuArgs: readonly string[] = [];
    const deps: DistributionServiceDependencies = {
      resolveExecutable: () => ({ status: 'resolved', path: '1cv8.exe', version: '8.3.27.1859', source: 'discovery' }),
      runProcess: async (options) => {
        ops.push(options.batchArguments.operation);
        if (options.batchArguments.operation === 'createDistributionFiles') {
          if (options.batchArguments.executionArgs.includes('-cfufile')) {
            cfuArgs = options.batchArguments.executionArgs;
          }
          await writeStagingFromArgs(options.batchArguments.executionArgs, 'DATA');
        }
        return ackOutcome(options);
      },
    };

    const result = await buildDistributionFiles(
      {
        source: { kind: 'xmlDirectory', directoryPath: v2Xml },
        cfuFilePath: path.join(tempRoot, 'out', 'v2.cfu'),
        previousXmlDirectories: [v1Xml],
      },
      deps
    );
    assert.strictEqual(result.state, 'completed');
    assert.deepStrictEqual(ops, [
      'createInfobase',
      'loadConfigAndUpdateDb',
      'createInfobase',
      'loadConfigAndUpdateDb',
      'createDistributionFiles',
      'createDistributionFiles',
    ]);
    assert.ok(cfuArgs.includes('-f'));
  });

  test('runs direct CreateDistributionFiles for existing server/file infobase via queue and never runs UpdateDBCfg', async () => {
    const serverEntry: InfobaseEntry = {
      id: 'srv-1',
      name: 'Prod',
      type: 'server',
      server: 'srv01',
      database: 'app',
      user: 'ReleaseUser',
      hasStoredPassword: true,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const fakeQueue = createFakeQueue();
    const ops: string[] = [];
    let capturedAllowServer = false;
    const deps: DistributionServiceDependencies = {
      queue: fakeQueue.queue,
      resolveExecutable: (_entry, options) => {
        capturedAllowServer = options?.allowServerTarget === true;
        return { status: 'resolved', path: '1cv8.exe', version: '8.3.27.1859', source: 'discovery' };
      },
      runProcess: async (options) => {
        ops.push(options.batchArguments.operation);
        await writeStagingFromArgs(options.batchArguments.executionArgs, 'SERVER-CF');
        return ackOutcome(options);
      },
    };

    const result = await buildDistributionFiles(
      {
        source: { kind: 'infobase', entry: serverEntry, credentials: { user: 'ReleaseUser', password: 'pw' } },
        cfFilePath: path.join(tempRoot, 'srv.cf'),
      },
      deps
    );
    assert.strictEqual(result.state, 'completed');
    assert.strictEqual(capturedAllowServer, true);
    assert.deepStrictEqual(ops, ['createDistributionFiles']);
    assert.strictEqual(fakeQueue.keys.length, 1);
  });

  test('preserves existing destination file on failure and cleans up staging; detects empty output postcondition', async () => {
    const xmlDir = path.join(tempRoot, 'xml');
    await fs.mkdir(xmlDir);
    await fs.writeFile(path.join(xmlDir, 'Configuration.xml'), makeXml('Demo', 'Vendor', '1.0.0.1'), 'utf8');
    const existingCf = path.join(tempRoot, 'existing.cf');
    await fs.writeFile(existingCf, 'ORIGINAL-SAFE', 'utf8');

    const failedDeps: DistributionServiceDependencies = {
      resolveExecutable: () => ({ status: 'resolved', path: '1cv8.exe', version: '8.3.27.1859', source: 'discovery' }),
      runProcess: async (options) => {
        if (options.batchArguments.operation === 'createDistributionFiles') {
          await writeStagingFromArgs(options.batchArguments.executionArgs, 'BAD');
          return {
            status: 'inDoubt',
            started: true,
            effectPossible: true,
            exitCode: 1,
            signal: null,
            errorCode: 'CONFIGURATOR_EXIT_FAILED',
            combinedLog: 'Для создания файлов требуется обновить конфигурацию базы данных',
            logTruncated: false,
            diagnostic: { executablePath: options.executablePath, args: [] },
          };
        }
        return ackOutcome(options);
      },
    };

    const failResult = await buildDistributionFiles(
      { source: { kind: 'xmlDirectory', directoryPath: xmlDir }, cfFilePath: existingCf },
      failedDeps
    );
    assert.strictEqual(failResult.state, 'failed');
    if (failResult.state === 'failed') {
      assert.strictEqual(failResult.code, 'DISTRIBUTION_DB_UPDATE_REQUIRED');
    }
    assert.strictEqual(await fs.readFile(existingCf, 'utf8'), 'ORIGINAL-SAFE');
    const leftoverFiles = await fs.readdir(tempRoot);
    assert.strictEqual(leftoverFiles.some((name) => name.startsWith('.cdt-dist-')), false);

    // Empty staging file triggers DISTRIBUTION_POSTCONDITION_FAILED
    const emptyOutDeps: DistributionServiceDependencies = {
      resolveExecutable: () => ({ status: 'resolved', path: '1cv8.exe', version: '8.3.27.1859', source: 'discovery' }),
      runProcess: async (options) => {
        if (options.batchArguments.operation === 'createDistributionFiles') {
          await writeStagingFromArgs(options.batchArguments.executionArgs, '');
        }
        return ackOutcome(options);
      },
    };
    const emptyOut = await buildDistributionFiles(
      { source: { kind: 'xmlDirectory', directoryPath: xmlDir }, cfFilePath: existingCf },
      emptyOutDeps
    );
    assert.strictEqual(emptyOut.state, 'failed');
    if (emptyOut.state === 'failed') {
      assert.strictEqual(emptyOut.code, 'DISTRIBUTION_POSTCONDITION_FAILED');
    }
    assert.strictEqual(await fs.readFile(existingCf, 'utf8'), 'ORIGINAL-SAFE');
  });

  test('maps vendor/previous-cf errors, unavailable executable, quarantined queue, and post-start inDoubt outcomes', async () => {
    const entry: InfobaseEntry = {
      id: 'ib-1',
      name: 'Local',
      type: 'file',
      filePath: path.join(tempRoot, 'ib'),
      hasStoredPassword: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const cfOut = path.join(tempRoot, 'out.cf');

    const unavailable = await buildDistributionFiles(
      { source: { kind: 'infobase', entry }, cfFilePath: cfOut },
      {
        resolveExecutable: () => ({
          status: 'failed',
          errorCode: 'CONFIGURATOR_EXECUTABLE_NOT_FOUND',
          message: '1cv8.exe not found',
        }),
      }
    );
    assert.strictEqual(unavailable.state, 'failed');
    if (unavailable.state === 'failed') {
      assert.strictEqual(unavailable.code, 'CONFIGURATOR_UNAVAILABLE');
    }

    const quarantined = await buildDistributionFiles(
      { source: { kind: 'infobase', entry }, cfFilePath: cfOut },
      {
        resolveExecutable: () => ({ status: 'resolved', path: '1cv8.exe', version: '8.3.27.1859', source: 'discovery' }),
        queue: {
          async runComposite() {
            throw new InfobaseConfigurationQueueQuarantinedError([
              { canonicalTargetId: 'file:ib', reason: 'Previous run timed out', quarantinedAt: '2026-01-01T00:00:00.000Z' },
            ]);
          },
        },
      }
    );
    assert.strictEqual(quarantined.state, 'failed');
    if (quarantined.state === 'failed') {
      assert.strictEqual(quarantined.code, 'CONFIGURATOR_FAILED');
    }

    const badPrev = await buildDistributionFiles(
      { source: { kind: 'infobase', entry }, cfFilePath: cfOut },
      {
        resolveExecutable: () => ({ status: 'resolved', path: '1cv8.exe', version: '8.3.27.1859', source: 'discovery' }),
        runProcess: async (options) => ({
          status: 'inDoubt',
          started: true,
          effectPossible: true,
          exitCode: 1,
          signal: null,
          errorCode: 'CONFIGURATOR_EXIT_FAILED',
          combinedLog: 'Неверная конфигурация для обновления: v1_dump.cf',
          logTruncated: false,
          diagnostic: { executablePath: options.executablePath, args: [] },
        }),
      }
    );
    assert.strictEqual(badPrev.state, 'failed');
    if (badPrev.state === 'failed') {
      assert.strictEqual(badPrev.code, 'DISTRIBUTION_PREVIOUS_CF_INVALID');
    }

    const timedOut = await buildDistributionFiles(
      { source: { kind: 'infobase', entry }, cfFilePath: cfOut },
      {
        resolveExecutable: () => ({ status: 'resolved', path: '1cv8.exe', version: '8.3.27.1859', source: 'discovery' }),
        runProcess: async (options) => ({
          status: 'inDoubt',
          started: true,
          effectPossible: true,
          exitCode: null,
          signal: null,
          errorCode: 'CONFIGURATOR_TIMED_OUT_AFTER_START',
          combinedLog: 'timeout',
          logTruncated: false,
          diagnostic: { executablePath: options.executablePath, args: [] },
        }),
      }
    );
    assert.strictEqual(timedOut.state, 'inDoubt');
    if (timedOut.state === 'inDoubt') {
      assert.strictEqual(timedOut.code, 'CONFIGURATOR_IN_DOUBT');
    }
  });
});
