import * as vscode from 'vscode';
import type { AgentResult, ConfigurationScopedParams } from './types';
import type { ConfigurationIdentity } from '../services/configurationSession/types';
import {
  dispatchObjectModelAction,
  dispatchObjectModelGet,
  dispatchObjectModelLiveAction,
  dispatchObjectModelUpdate,
  type AgentCommandDispatch,
  type UnifiedObjectModelActionParams,
  type UnifiedObjectModelGetParams,
  type UnifiedObjectModelLiveActionParams,
  type UnifiedObjectModelUpdateParams,
} from './agentObjectModelRouter';

export type AgentServiceEditorRunner = <T>(
  params: ConfigurationScopedParams,
  capability: keyof ConfigurationIdentity['capabilities'],
  mutationKind: string | undefined,
  operation: (configRoot: string) => Promise<AgentResult<T>>,
) => Promise<AgentResult<T>>;

/** Registers the 4 unified polymorphic Agent API commands for 1C metadata object models (#449). */
export function registerAgentServiceEditorCommands(deps: {
  readonly runForConfiguration: AgentServiceEditorRunner;
  readonly executeCommand?: AgentCommandDispatch;
}): vscode.Disposable[] {
  const { runForConfiguration } = deps;
  const exec: AgentCommandDispatch = deps.executeCommand
    ?? ((command, args, cancellation) => Promise.resolve(vscode.commands.executeCommand(command, args, cancellation)));
  return [
    vscode.commands.registerCommand(
      '1c-metadata-tree.agent.objectModel.get',
      (params: UnifiedObjectModelGetParams) => dispatchObjectModelGet(params, runForConfiguration, exec),
    ),
    vscode.commands.registerCommand(
      '1c-metadata-tree.agent.objectModel.update',
      (params: UnifiedObjectModelUpdateParams) => dispatchObjectModelUpdate(params, runForConfiguration, exec),
    ),
    vscode.commands.registerCommand(
      '1c-metadata-tree.agent.objectModel.action',
      (params: UnifiedObjectModelActionParams) => dispatchObjectModelAction(params, exec),
    ),
    vscode.commands.registerCommand(
      '1c-metadata-tree.agent.objectModel.liveAction',
      (params: UnifiedObjectModelLiveActionParams, cancellation?: vscode.CancellationToken) =>
        dispatchObjectModelLiveAction(params, cancellation, exec),
    ),
  ];
}
