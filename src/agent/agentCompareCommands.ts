import * as vscode from 'vscode';

import type { CompareCancellationToken } from '../compareMerge/compareCancellation';
import type { ConfigurationIdentity } from '../services/configurationSession/types';
import type { WorkspaceRegistry } from '../services/configurationSession/WorkspaceRegistry';
import type { AgentTaskManager } from './agentTaskManager';
import { resolveAgentConfiguration } from './agentConfigurationResolver';
import {
  AgentCompareOperations,
  AgentCompareSessionRegistry,
} from './agentCompareOperations';
import type {
  AgentCompareCloseParams,
  AgentCompareExecuteData,
  AgentCompareExecuteParams,
  AgentCompareListParams,
  AgentComparePairParams,
  AgentComparePreviewParams,
  AgentCompareStartParams,
} from './agentCompareTypes';
import type { AgentResolutionContext, AgentResult, ConfigurationScopedParams } from './types';

export interface AgentCompareCommandsDeps {
  readonly context: vscode.ExtensionContext;
  readonly taskManager: AgentTaskManager;
  readonly getConfigurationRegistry: () => Promise<WorkspaceRegistry>;
  readonly runForConfiguration: <T>(
    params: ConfigurationScopedParams,
    capability: keyof ConfigurationIdentity['capabilities'],
    mutationKind: string | undefined,
    operation: (configRoot: string, context: AgentResolutionContext) => Promise<AgentResult<T>>,
    cancellation?: vscode.CancellationToken,
  ) => Promise<AgentResult<T>>;
}

export function registerAgentCompareCommands(deps: AgentCompareCommandsDeps): vscode.Disposable[] {
  const registry = new AgentCompareSessionRegistry();
  const operations = new AgentCompareOperations(registry);

  const resolveConfigurationRoot = async (configurationId?: string) => {
    const workspaceRegistry = await deps.getConfigurationRegistry();
    const session = resolveAgentConfiguration(workspaceRegistry, { configurationId }, 'read');
    return {
      rootPath: session.identity.rootPath,
      configurationId: session.identity.configurationId,
    };
  };

  const toCompareCancellation = (token?: vscode.CancellationToken): CompareCancellationToken | undefined =>
    token ? { get isCancellationRequested() { return token.isCancellationRequested; } } : undefined;

  const startCommand = vscode.commands.registerCommand(
    '1c-metadata-tree.agent.compare.start',
    async (params: AgentCompareStartParams, requestToken?: vscode.CancellationToken) => {
      const run = (token?: vscode.CancellationToken) =>
        operations.start(params, {
          resolveConfigurationRoot,
          backupBasePath: deps.context.globalStorageUri?.fsPath,
          cancellation: toCompareCancellation(token),
        });
      if (params?.background === true) {
        return deps.taskManager.start('agent.compare.start', async (token, reportStage) => {
          reportStage('Запущено сравнение конфигураций.');
          return run(token);
        });
      }
      return run(requestToken);
    }
  );

  const listCommand = vscode.commands.registerCommand(
    '1c-metadata-tree.agent.compare.list',
    async (params: AgentCompareListParams) => operations.list(params)
  );

  const pairCommand = vscode.commands.registerCommand(
    '1c-metadata-tree.agent.compare.pair',
    async (params: AgentComparePairParams, requestToken?: vscode.CancellationToken) => {
      const run = (token?: vscode.CancellationToken) =>
        operations.pair(params, toCompareCancellation(token));
      if (params?.background === true && (params.action === 'add' || params.action === 'remove')) {
        return deps.taskManager.start('agent.compare.pair', async (token, reportStage) => {
          reportStage('Обновление ручного сопоставления объектов.');
          return run(token);
        });
      }
      return run(requestToken);
    }
  );

  const previewCommand = vscode.commands.registerCommand(
    '1c-metadata-tree.agent.compare.preview',
    async (params: AgentComparePreviewParams) => operations.preview(params)
  );

  const executeCommand = vscode.commands.registerCommand(
    '1c-metadata-tree.agent.compare.execute',
    async (params: AgentCompareExecuteParams) =>
      operations.execute(params, (configurationId, runMerge) =>
        deps.runForConfiguration<AgentCompareExecuteData>(
          { configurationId },
          'write',
          'agent.compare.execute',
          () => runMerge()
        ))
  );

  const closeCommand = vscode.commands.registerCommand(
    '1c-metadata-tree.agent.compare.close',
    async (params: AgentCompareCloseParams) => operations.close(params)
  );

  return [
    startCommand,
    listCommand,
    pairCommand,
    previewCommand,
    executeCommand,
    closeCommand,
    { dispose: () => registry.dispose() },
  ];
}
