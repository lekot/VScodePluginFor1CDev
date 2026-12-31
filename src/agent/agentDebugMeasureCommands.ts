import * as vscode from 'vscode';
import type { DebugSessionRegistry } from './debugSessionRegistry';
import type {
  DebugGetMeasureParams,
  DebugStartMeasureParams,
  DebugStopMeasureParams,
} from './agentDebugTypes';
import { AgentDebugMeasureOperations } from './agentDebugMeasureOperations';
import type { PerformanceMeasureController } from '../debug/performanceMeasure/performanceMeasureController';

export interface RegisterAgentDebugMeasureCommandsDeps {
  readonly debugRegistry: DebugSessionRegistry;
  readonly getController?: () => PerformanceMeasureController | undefined;
}

/** Registers Agent API commands for RDBG performance measurement. */
export function registerAgentDebugMeasureCommands(
  deps: RegisterAgentDebugMeasureCommandsDeps,
): vscode.Disposable[] {
  const ops = new AgentDebugMeasureOperations(deps);
  const startMeasureCommand = vscode.commands.registerCommand(
    '1c-metadata-tree.agent.debug.startMeasure',
    (params: DebugStartMeasureParams = {}) => ops.startMeasure(params),
  );
  const stopMeasureCommand = vscode.commands.registerCommand(
    '1c-metadata-tree.agent.debug.stopMeasure',
    (params: DebugStopMeasureParams = {}) => ops.stopMeasure(params),
  );
  const getMeasureCommand = vscode.commands.registerCommand(
    '1c-metadata-tree.agent.debug.getMeasure',
    (params: DebugGetMeasureParams = {}) => ops.getMeasure(params),
  );
  return [
    {
      dispose: () => {
        startMeasureCommand.dispose();
        ops.dispose();
      },
    },
    stopMeasureCommand,
    getMeasureCommand,
  ];
}
