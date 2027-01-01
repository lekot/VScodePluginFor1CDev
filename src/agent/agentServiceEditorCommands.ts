import * as vscode from 'vscode';
import type { AgentResult, ConfigurationScopedParams } from './types';
import type { ConfigurationIdentity } from '../services/configurationSession/types';
import {
  getObjectModelForAgent,
  updateObjectModelForAgent,
  type AgentObjectModelGetParams,
  type AgentObjectModelUpdateParams,
} from './agentServiceEditorOperations';

export type AgentServiceEditorRunner = <T>(
  params: ConfigurationScopedParams,
  capability: keyof ConfigurationIdentity['capabilities'],
  mutationKind: string | undefined,
  operation: (configRoot: string) => Promise<AgentResult<T>>,
) => Promise<AgentResult<T>>;

/** Registers the unified polymorphic Agent API commands for specialized 1C metadata object models. */
export function registerAgentServiceEditorCommands(deps: {
  readonly runForConfiguration: AgentServiceEditorRunner;
}): vscode.Disposable[] {
  const { runForConfiguration } = deps;
  return [
    vscode.commands.registerCommand(
      '1c-metadata-tree.agent.objectModel.get',
      (params: AgentObjectModelGetParams) =>
        runForConfiguration(params, 'read', undefined, (root) => getObjectModelForAgent(root, params)),
    ),
    vscode.commands.registerCommand(
      '1c-metadata-tree.agent.objectModel.update',
      (params: AgentObjectModelUpdateParams) =>
        runForConfiguration(params, 'write', 'agent.objectModel.update', (root) => updateObjectModelForAgent(root, params)),
    ),
  ];
}
