import * as vscode from 'vscode';
import type { AgentResult, ConfigurationScopedParams } from './types';
import type { ConfigurationIdentity } from '../services/configurationSession/types';
import {
  getHttpServiceForAgent,
  getIntegrationServiceForAgent,
  getWebServiceForAgent,
  updateHttpServiceForAgent,
  updateIntegrationServiceForAgent,
  updateWebServiceForAgent,
  type AgentHttpServiceGetParams,
  type AgentHttpServiceUpdateParams,
  type AgentIntegrationServiceGetParams,
  type AgentIntegrationServiceUpdateParams,
  type AgentWebServiceGetParams,
  type AgentWebServiceUpdateParams,
} from './agentServiceEditorOperations';

export type AgentServiceEditorRunner = <T>(
  params: ConfigurationScopedParams,
  capability: keyof ConfigurationIdentity['capabilities'],
  mutationKind: string | undefined,
  operation: (configRoot: string) => Promise<AgentResult<T>>,
) => Promise<AgentResult<T>>;

/** Registers Agent API commands for HTTPService and WebService/WSReference editors. */
export function registerAgentServiceEditorCommands(deps: {
  readonly runForConfiguration: AgentServiceEditorRunner;
}): vscode.Disposable[] {
  const { runForConfiguration } = deps;
  return [
    vscode.commands.registerCommand(
      '1c-metadata-tree.agent.httpService.get',
      (params: AgentHttpServiceGetParams) =>
        runForConfiguration(params, 'read', undefined, (root) => getHttpServiceForAgent(root, params)),
    ),
    vscode.commands.registerCommand(
      '1c-metadata-tree.agent.httpService.update',
      (params: AgentHttpServiceUpdateParams) =>
        runForConfiguration(params, 'write', 'agent.httpService.update', (root) => updateHttpServiceForAgent(root, params)),
    ),
    vscode.commands.registerCommand(
      '1c-metadata-tree.agent.webService.get',
      (params: AgentWebServiceGetParams) =>
        runForConfiguration(params, 'read', undefined, (root) => getWebServiceForAgent(root, params)),
    ),
    vscode.commands.registerCommand(
      '1c-metadata-tree.agent.webService.update',
      (params: AgentWebServiceUpdateParams) =>
        runForConfiguration(params, 'write', 'agent.webService.update', (root) => updateWebServiceForAgent(root, params)),
    ),
    vscode.commands.registerCommand(
      '1c-metadata-tree.agent.integrationService.get',
      (params: AgentIntegrationServiceGetParams) =>
        runForConfiguration(params, 'read', undefined, (root) => getIntegrationServiceForAgent(root, params)),
    ),
    vscode.commands.registerCommand(
      '1c-metadata-tree.agent.integrationService.update',
      (params: AgentIntegrationServiceUpdateParams) =>
        runForConfiguration(params, 'write', 'agent.integrationService.update', (root) => updateIntegrationServiceForAgent(root, params)),
    ),
  ];
}
