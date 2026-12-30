import * as assert from 'assert';
import '../helpers/vscodeStubRegister';
import {
  agentBuildDistributionFiles,
  type AgentDistributionDependencies,
} from '../../src/agent/agentDistributionOperations';
import { registerAgentDistributionCommands } from '../../src/agent/agentDistributionCommands';
import { AgentTaskManager } from '../../src/agent/agentTaskManager';
import { resetVscodeTestState, vscodeTestState } from '../helpers/vscodeModuleStub';
import type { BuildDistributionFilesOptions, DistributionBuildResult } from '../../src/services/distribution/distributionTypes';
import type { InfobaseEntry } from '../../src/infobases/models/infobaseEntry';
import { WorkspaceRegistry } from '../../src/services/configurationSession/WorkspaceRegistry';

function makeEntry(overrides: Partial<InfobaseEntry> = {}): InfobaseEntry {
  return {
    id: 'ib-1',
    name: 'LocalIB',
    type: 'file',
    filePath: 'C:\\Bases\\LocalIB',
    user: 'Operator',
    hasStoredPassword: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function completedResult(overrides: Partial<Extract<DistributionBuildResult, { state: 'completed' }>> = {}): DistributionBuildResult {
  return {
    state: 'completed',
    cfFilePath: 'C:\\Out\\Demo_1.0.0.1.cf',
    cfSizeBytes: 1024,
    previousCfCount: 0,
    previousVersionCount: 0,
    combinedLog: '',
    ...overrides,
  };
}

suite('agentDistributionOperations', () => {
  setup(() => resetVscodeTestState());
  test('accepts explicit xmlDirectory and passes all previous sources and options', async () => {
    const calls: BuildDistributionFilesOptions[] = [];
    const deps: AgentDistributionDependencies = {
      buildDistributionFiles: async (opts) => {
        calls.push(opts);
        return completedResult({
          cfuFilePath: 'C:\\Out\\Demo_1.0.0.2.cfu',
          cfuSizeBytes: 256,
          previousCfCount: 2,
        });
      },
    };

    const result = await agentBuildDistributionFiles(
      {
        xmlDirectory: 'C:/Repo/Config',
        cfFilePath: 'C:/Out/Demo_1.0.0.2.cf',
        cfuFilePath: 'C:/Out/Demo_1.0.0.2.cfu',
        previousCfPaths: ['C:/Releases/v1.cf'],
        previousCfDirectory: 'C:/Releases',
        previousXmlDirectories: ['C:/Repo/OldConfig'],
        warningAsError: true,
        timeoutMs: 120000,
        background: false,
      },
      deps
    );

    assert.strictEqual(result.success, true);
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].source.kind, 'xmlDirectory');
    assert.strictEqual(calls[0].warningAsError, true);
    assert.strictEqual(calls[0].timeoutMs, 120000);
    assert.strictEqual(calls[0].previousCfPaths?.length, 1);
    assert.strictEqual(calls[0].previousXmlDirectories?.length, 1);
  });

  test('resolves infobaseId through storage including SecretStorage password', async () => {
    const calls: BuildDistributionFilesOptions[] = [];
    const entry = makeEntry();
    const deps: AgentDistributionDependencies = {
      infobaseStorage: {
        getById: async (id: string) => (id === 'ib-1' ? entry : undefined),
        readPasswordSecret: async () => 'stored-pw',
      },
      buildDistributionFiles: async (opts) => {
        calls.push(opts);
        return completedResult();
      },
    };

    const result = await agentBuildDistributionFiles(
      {
        infobaseId: 'ib-1',
        cfFilePath: 'C:/Out/local.cf',
        previousVersions: ['1.0.0.0'],
      },
      deps
    );

    assert.strictEqual(result.success, true);
    assert.deepStrictEqual(calls[0].source, {
      kind: 'infobase',
      entry,
      credentials: { user: 'Operator', password: 'stored-pw' },
    });
    assert.deepStrictEqual(calls[0].previousVersions, ['1.0.0.0']);
  });

  test('supports explicit file and server infobase objects and validates credentials', async () => {
    const calls: BuildDistributionFilesOptions[] = [];
    const deps: AgentDistributionDependencies = {
      buildDistributionFiles: async (opts) => {
        calls.push(opts);
        return completedResult();
      },
    };

    const srvResult = await agentBuildDistributionFiles(
      {
        infobase: {
          type: 'server',
          server: 'srv01:1541',
          database: 'app',
          credentials: { user: 'Bot', password: 'pw' },
        },
        cfFilePath: 'C:/Out/srv.cf',
      },
      deps
    );
    assert.strictEqual(srvResult.success, true);
    assert.strictEqual(calls[0].source.kind, 'infobase');

    const badCreds = await agentBuildDistributionFiles(
      {
        infobase: {
          type: 'file',
          filePath: 'C:/Bases/Ib',
          credentials: { password: 'pw-without-user' },
        },
        cfFilePath: 'C:/Out/file.cf',
      },
      deps
    );
    assert.strictEqual(badCreds.success, false);
    assert.strictEqual(badCreds.code, 'INVALID_ARGUMENTS');
  });

  test('rejects mutually exclusive sources, unknown keys, and non-positive timeout', async () => {
    const deps: AgentDistributionDependencies = {
      buildDistributionFiles: async () => completedResult(),
      getConfigurationRegistry: async () => new WorkspaceRegistry(),
    };

    const conflict = await agentBuildDistributionFiles(
      {
        xmlDirectory: 'C:/Repo/Config',
        infobaseId: 'ib-1',
        cfFilePath: 'C:/Out/a.cf',
      },
      deps
    );
    assert.strictEqual(conflict.success, false);
    assert.strictEqual(conflict.code, 'INVALID_ARGUMENTS');

    const unknownKey = await agentBuildDistributionFiles(
      {
        xmlDirectory: 'C:/Repo/Config',
        cfFilePath: 'C:/Out/a.cf',
        extraField: true,
      },
      deps
    );
    assert.strictEqual(unknownKey.success, false);
    assert.strictEqual(unknownKey.code, 'INVALID_ARGUMENTS');

    const badTimeout = await agentBuildDistributionFiles(
      {
        xmlDirectory: 'C:/Repo/Config',
        cfFilePath: 'C:/Out/a.cf',
        timeoutMs: 0,
      },
      deps
    );
    assert.strictEqual(badTimeout.success, false);
    assert.strictEqual(badTimeout.code, 'INVALID_ARGUMENTS');
  });

  test('maps failed and inDoubt service results into AgentResult failure envelope', async () => {
    const failed = await agentBuildDistributionFiles(
      { xmlDirectory: 'C:/Repo/Config', cfFilePath: 'C:/Out/a.cf' },
      {
        buildDistributionFiles: async () => ({
          state: 'failed',
          code: 'DISTRIBUTION_VENDOR_MISSING',
          message: 'Нет поставщика',
          retryable: false,
          effectPossible: false,
          combinedLog: 'log',
        }),
      }
    );
    assert.strictEqual(failed.success, false);
    assert.strictEqual(failed.code, 'DISTRIBUTION_VENDOR_MISSING');
    assert.strictEqual(failed.error, 'Нет поставщика');

    const inDoubt = await agentBuildDistributionFiles(
      { xmlDirectory: 'C:/Repo/Config', cfFilePath: 'C:/Out/a.cf' },
      {
        buildDistributionFiles: async () => ({
          state: 'inDoubt',
          code: 'CONFIGURATOR_IN_DOUBT',
          message: 'Таймаут',
          retryable: false,
          effectPossible: true,
          combinedLog: 'log',
          processErrorCode: 'CONFIGURATOR_TIMED_OUT_AFTER_START',
        }),
      }
    );
    assert.strictEqual(inDoubt.success, false);
    assert.strictEqual(inDoubt.code, 'CONFIGURATOR_IN_DOUBT');
  });

  test('resolves configurationId and default single workspace configuration from WorkspaceRegistry', async () => {
    const mockSession = {
      identity: {
        configurationId: 'cfg-demo',
        rootPath: 'C:\\Workspace\\DemoConfig',
        capabilities: { read: true, write: true },
      },
    };
    const registry = {
      require: (id: string) => {
        if (id === 'cfg-demo') {
          return mockSession;
        }
        throw new Error(`Unknown configuration: ${id}`);
      },
      resolveLegacyDefault: () => mockSession,
    } as unknown as WorkspaceRegistry;

    const calls: BuildDistributionFilesOptions[] = [];
    const deps: AgentDistributionDependencies = {
      getConfigurationRegistry: async () => registry,
      buildDistributionFiles: async (opts) => {
        calls.push(opts);
        return completedResult();
      },
    };

    const byId = await agentBuildDistributionFiles(
      { configurationId: 'cfg-demo', cfFilePath: 'C:/Out/demo.cf' },
      deps
    );
    assert.strictEqual(byId.success, true);
    assert.deepStrictEqual(calls[0].source, {
      kind: 'xmlDirectory',
      directoryPath: 'C:\\Workspace\\DemoConfig',
    });

    const implicit = await agentBuildDistributionFiles(
      { cfFilePath: 'C:/Out/demo2.cf' },
      deps
    );
    assert.strictEqual(implicit.success, true);
    assert.deepStrictEqual(calls[1].source, {
      kind: 'xmlDirectory',
      directoryPath: 'C:\\Workspace\\DemoConfig',
    });

    const missingStorage = await agentBuildDistributionFiles(
      { infobaseId: 'ib-missing', cfFilePath: 'C:/Out/x.cf' },
      { buildDistributionFiles: async () => completedResult() }
    );
    assert.strictEqual(missingStorage.success, false);
    assert.strictEqual(missingStorage.code, 'DISTRIBUTION_SOURCE_INVALID');

    const missingIb = await agentBuildDistributionFiles(
      { infobaseId: 'ib-missing', cfFilePath: 'C:/Out/x.cf' },
      {
        infobaseStorage: {
          getById: async () => undefined,
          readPasswordSecret: async () => undefined,
        },
        buildDistributionFiles: async () => completedResult(),
      }
    );
    assert.strictEqual(missingIb.success, false);
    assert.strictEqual(missingIb.code, 'DISTRIBUTION_SOURCE_INVALID');
  });

  test('registerAgentDistributionCommands supports sync and background task execution', async () => {
    const taskManager = new AgentTaskManager();
    try {
      const registry = new WorkspaceRegistry();
      const disposables = registerAgentDistributionCommands({
        taskManager,
        getConfigurationRegistry: async () => registry,
      });
      assert.strictEqual(disposables.length, 1);

      const handler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.agent.buildDistributionFiles');
      assert.ok(handler);

      const syncRes = await handler({
        xmlDirectory: 'C:/nonexistent-dist-dir',
        cfFilePath: 'C:/Out/test.cf',
        background: false,
      }) as { success: boolean; code?: string };
      assert.strictEqual(syncRes.success, false);
      assert.strictEqual(syncRes.code, 'DISTRIBUTION_SOURCE_INVALID');

      const bgRes = await handler({
        xmlDirectory: 'C:/nonexistent-dist-dir',
        cfFilePath: 'C:/Out/test.cf',
        background: true,
      }) as { success: boolean; data?: { taskId?: string; status?: string } };
      assert.strictEqual(bgRes.success, true);
      assert.strictEqual(typeof bgRes.data?.taskId, 'string');
    } finally {
      taskManager.dispose();
    }
  });
});
