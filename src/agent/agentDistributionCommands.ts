import * as vscode from 'vscode';
import type { AgentTaskManager } from './agentTaskManager';
import {
  agentBuildDistributionFiles,
  type AgentDistributionInfobaseStorage,
} from './agentDistributionOperations';
import type { WorkspaceRegistry } from '../services/configurationSession/WorkspaceRegistry';
import type { AgentBuildDistributionFilesParams } from './types';

export interface RegisterAgentDistributionCommandsDeps {
  readonly taskManager: AgentTaskManager;
  readonly getConfigurationRegistry: () => Promise<WorkspaceRegistry>;
  readonly infobaseStorage?: AgentDistributionInfobaseStorage | null;
}

/** Registers the Agent API command for building 1C distribution (.cf / .cfu) files. */
export function registerAgentDistributionCommands(
  deps: RegisterAgentDistributionCommandsDeps
): vscode.Disposable[] {
  const command = vscode.commands.registerCommand(
    '1c-metadata-tree.agent.buildDistributionFiles',
    async (params: AgentBuildDistributionFilesParams = {}, requestToken?: vscode.CancellationToken) => {
      const opDeps = {
        getConfigurationRegistry: deps.getConfigurationRegistry,
        infobaseStorage: deps.infobaseStorage,
      };
      if (params?.background === true) {
        return deps.taskManager.start('agent.buildDistributionFiles', async (token, reportStage) => {
          reportStage('Запущена сборка файлов поставки 1С.');
          return agentBuildDistributionFiles(params, opDeps, token, reportStage);
        });
      }
      return agentBuildDistributionFiles(params, opDeps, requestToken);
    }
  );
  return [command];
}
