import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { resetVscodeTestState, vscodeTestState } from '../helpers/vscodeModuleStub';
import { registerDistributionCommands } from '../../src/commands/distributionCommands';
import { MetadataType, type TreeNode } from '../../src/models/treeNode';
import type { InfobaseEntry } from '../../src/infobases/models/infobaseEntry';
import type { BuildDistributionFilesOptions, DistributionBuildResult } from '../../src/services/distribution/distributionTypes';

function makeConfigNode(configDir: string): TreeNode {
  return {
    id: 'cfg-root',
    name: 'Demo',
    type: MetadataType.Configuration,
    properties: {},
    filePath: path.join(configDir, 'Configuration.xml'),
  };
}

function makeInfobaseEntry(overrides: Partial<InfobaseEntry> = {}): InfobaseEntry {
  return {
    id: 'ib-1',
    name: 'ProdBase',
    type: 'file',
    filePath: 'C:\\Bases\\ProdBase',
    user: 'Admin',
    hasStoredPassword: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeContext(options: {
  configPath?: string;
  entries?: InfobaseEntry[];
  secretPassword?: string;
} = {}) {
  return {
    treeDataProvider: {
      getConfigPath: () => options.configPath,
    },
    treeView: {
      selection: [],
    },
    infobaseStorage: {
      load: async () => options.entries ?? [],
      readPasswordSecret: async () => options.secretPassword,
    },
  } as unknown as Parameters<typeof registerDistributionCommands>[0]['state'];
}

suite('distributionCommands', () => {
  let tempRoot: string;

  setup(async () => {
    resetVscodeTestState();
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cdt-dist-cmd-'));
    await fs.writeFile(
      path.join(tempRoot, 'Configuration.xml'),
      '<?xml version="1.0" encoding="UTF-8"?><MetaDataObject><Configuration><Properties><Name>Demo</Name><Vendor>V</Vendor><Version>1.0.0.2</Version></Properties></Configuration></MetaDataObject>',
      'utf8'
    );
  });

  teardown(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  test('invokes buildDistributionFiles directly for Configuration tree node (cf+cfu mode with previous dir)', async () => {
    const calls: BuildDistributionFilesOptions[] = [];
    const prevDir = path.join(tempRoot, 'releases');
    const cfPath = path.join(prevDir, 'Demo_1.0.0.2.cf');
    const cfuPath = path.join(prevDir, 'Demo_1.0.0.2.cfu');

    vscodeTestState.quickPickQueue.push(
      { mode: 'both', label: 'Полный .cf + обновление .cfu' },
      { prevMode: 'cfDirectory', label: 'Папка с предыдущими .cf' }
    );
    vscodeTestState.openDialogQueue.push([{ fsPath: prevDir, scheme: 'file' }]);
    vscodeTestState.saveDialogQueue.push(
      { fsPath: cfPath, scheme: 'file' },
      { fsPath: cfuPath, scheme: 'file' }
    );

    const disposables = registerDistributionCommands({
      state: makeContext({ configPath: tempRoot }),
      buildDistributionFiles: async (opts): Promise<DistributionBuildResult> => {
        calls.push(opts);
        return {
          state: 'completed',
          cfFilePath: cfPath,
          cfSizeBytes: 123,
          cfuSkippedReason: 'NO_PREVIOUS_VERSIONS',
          warning: 'Предыдущие файлы .cf не найдены — собран только .cf.',
          previousCfCount: 0,
          previousVersionCount: 0,
          combinedLog: '',
        };
      },
    });
    assert.strictEqual(disposables.length, 1);

    const handler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.distribution.build');
    assert.ok(handler);
    await handler(makeConfigNode(tempRoot));

    assert.strictEqual(calls.length, 1);
    assert.deepStrictEqual(calls[0].source, { kind: 'xmlDirectory', directoryPath: tempRoot });
    assert.strictEqual(calls[0].cfFilePath, cfPath);
    assert.strictEqual(calls[0].cfuFilePath, cfuPath);
    assert.strictEqual(calls[0].previousCfDirectory, prevDir);
    assert.ok(vscodeTestState.warningLog.some((m) => m.includes('только .cf')));
  });

  test('invokes buildDistributionFiles from InfobaseTreeEntry and loads stored password from SecretStorage', async () => {
    const calls: BuildDistributionFilesOptions[] = [];
    const entry = makeInfobaseEntry();
    const cfPath = path.join(tempRoot, 'Prod.cf');

    vscodeTestState.quickPickQueue.push({ mode: 'cf', label: 'Только полный .cf' });
    vscodeTestState.saveDialogQueue.push({ fsPath: cfPath, scheme: 'file' });

    registerDistributionCommands({
      state: makeContext({ entries: [entry], secretPassword: 'secret-from-storage' }),
      buildDistributionFiles: async (opts) => {
        calls.push(opts);
        return {
          state: 'completed',
          cfFilePath: cfPath,
          cfSizeBytes: 512,
          previousCfCount: 0,
          previousVersionCount: 0,
          combinedLog: '',
        };
      },
    });

    const handler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.distribution.build');
    await handler?.({ kind: 'entry', entry });

    assert.strictEqual(calls.length, 1);
    assert.deepStrictEqual(calls[0].source, {
      kind: 'infobase',
      entry,
      credentials: { user: 'Admin', password: 'secret-from-storage' },
    });
    assert.ok(vscodeTestState.informationLog.some((m) => m.includes('Prod.cf')));
  });

  test('supports command palette source selection, cfu-only previous XML dir, and version list (-v)', async () => {
    const calls: BuildDistributionFilesOptions[] = [];
    const entry = makeInfobaseEntry({ type: 'server', server: 'srv01', database: 'app', filePath: undefined, hasStoredPassword: false, user: undefined });
    const cfuPath = path.join(tempRoot, 'update.cfu');

    vscodeTestState.quickPickQueue.push(
      { sourceKind: 'infobase', entry, label: entry.name },
      { mode: 'cfu', label: 'Только обновление .cfu' },
      { prevMode: 'versions', label: 'Номера предыдущих версий (-v)' }
    );
    vscodeTestState.inputBoxQueue.push('1.0.0.0, 1.0.0.1');
    vscodeTestState.saveDialogQueue.push({ fsPath: cfuPath, scheme: 'file' });

    registerDistributionCommands({
      state: makeContext({ configPath: tempRoot, entries: [entry] }),
      buildDistributionFiles: async (opts) => {
        calls.push(opts);
        return {
          state: 'failed',
          code: 'DISTRIBUTION_DB_UPDATE_REQUIRED',
          message: 'Нужно обновить конфигурацию БД',
          retryable: false,
          effectPossible: false,
          combinedLog: '',
        };
      },
    });

    const handler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.distribution.build');
    await handler?.();

    assert.strictEqual(calls.length, 1);
    assert.deepStrictEqual(calls[0].previousVersions, ['1.0.0.0', '1.0.0.1']);
    assert.ok(vscodeTestState.errorLog.some((m) => m.includes('Нужно обновить')));
  });

  test('cancelling any dialog aborts without invoking buildDistributionFiles', async () => {
    let called = false;
    registerDistributionCommands({
      state: makeContext({ configPath: tempRoot }),
      buildDistributionFiles: async () => {
        called = true;
        throw new Error('must not be called');
      },
    });
    const handler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.distribution.build');
    // QuickPick queue is empty -> returns undefined -> cancel
    await handler?.(makeConfigNode(tempRoot));
    assert.strictEqual(called, false);
  });

  test('supports otherXml source, cfFiles/xmlDirectories previous modes, revealFileInOS action, and inDoubt errors', async () => {
    const calls: BuildDistributionFilesOptions[] = [];
    const prevCf = path.join(tempRoot, 'v1.cf');
    const prevXml = path.join(tempRoot, 'v1_xml');
    const outCfu = path.join(tempRoot, 'v2.cfu');
    const executedCommands: string[] = [];
    const prevExecHandler = vscodeTestState.executeCommandHandler;
    vscodeTestState.executeCommandHandler = async (cmd: string) => {
      executedCommands.push(cmd);
      return undefined;
    };
    try {
      vscodeTestState.quickPickQueue.push(
        { sourceKind: 'otherXml', label: 'Выбрать другой каталог XML-конфигурации…' },
        { mode: 'cfu', label: 'Только обновление .cfu' },
        { prevMode: 'cfFiles', label: 'Выбрать файлы предыдущих версий (.cf)…' }
      );
      vscodeTestState.openDialogQueue.push(
        [{ fsPath: tempRoot, scheme: 'file' }],
        [{ fsPath: prevCf, scheme: 'file' }]
      );
      vscodeTestState.saveDialogQueue.push({ fsPath: outCfu, scheme: 'file' });
      vscodeTestState.informationMessageResult = 'Показать в проводнике';

      registerDistributionCommands({
        state: makeContext({}),
        buildDistributionFiles: async (opts) => {
          calls.push(opts);
          return {
            state: 'completed',
            cfuFilePath: outCfu,
            cfuSizeBytes: 256,
            previousCfCount: 1,
            previousVersionCount: 0,
            combinedLog: '',
          };
        },
      });

      const handler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.distribution.build');
      await handler?.();
      assert.strictEqual(calls.length, 1);
      assert.deepStrictEqual(calls[0].previousCfPaths, [prevCf]);
      assert.ok(executedCommands.includes('revealFileInOS'));

      // xmlDirectories previous mode + inDoubt error reporting
      vscodeTestState.quickPickQueue.push(
        { mode: 'cfu', label: 'Только обновление .cfu' },
        { prevMode: 'xmlDirectories', label: 'Каталог XML предыдущей версии…' }
      );
      vscodeTestState.openDialogQueue.push([{ fsPath: prevXml, scheme: 'file' }]);
      vscodeTestState.saveDialogQueue.push({ fsPath: outCfu, scheme: 'file' });

      registerDistributionCommands({
        state: makeContext({ configPath: tempRoot }),
        buildDistributionFiles: async (opts) => {
          calls.push(opts);
          return {
            state: 'inDoubt',
            code: 'CONFIGURATOR_IN_DOUBT',
            message: 'Не подтверждено завершение 1cv8',
            retryable: false,
            effectPossible: true,
            combinedLog: '',
          };
        },
      });
      await vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.distribution.build')?.(makeConfigNode(tempRoot));
      assert.strictEqual(calls.length, 2);
      assert.deepStrictEqual(calls[1].previousXmlDirectories, [prevXml]);
      assert.ok(vscodeTestState.errorLog.some((m) => m.includes('Не подтверждено')));
    } finally {
      vscodeTestState.executeCommandHandler = prevExecHandler;
    }
  });
});
