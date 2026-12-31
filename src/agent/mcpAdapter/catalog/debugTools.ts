import { z } from 'zod';
import type { McpToolDefinition } from './types';
import { READ_OPEN, WRITE_OPEN } from './types';
import {
  debuggeeType,
  debugServerPort,
  debugThreadInput,
  nonEmptyString,
  sessionInput,
  stringArray,
  trimmedNonEmptyString,
} from './schemas';

const debugStartInput = z.strictObject({
  rootProject: nonEmptyString,
  infobase: nonEmptyString,
  platformPath: nonEmptyString,
  extensions: stringArray.optional(),
  debugServerHost: z.string().optional(),
  debugServerPort: debugServerPort.optional(),
  debuggeeType: debuggeeType.optional(),
  databasePath: z.string().optional(),
  background: z.boolean().default(true),
}).refine((value) => value.debuggeeType !== 'webServer'
  || Boolean(value.databasePath || /File\s*=\s*([^;]+)/i.test(value.infobase)), {
  message: 'webServer requires databasePath or a File= infobase connection string',
});

const setBreakpointInput = z.strictObject({
  file: nonEmptyString,
  line: z.number().int().positive(),
  condition: z.string().optional(),
  hitCondition: z.string().optional(),
  logMessage: z.string().optional(),
});

const clearBreakpointsInput = z.strictObject({ file: z.string().optional() });

const exceptionFilterInput = z.strictObject({
  sessionId: nonEmptyString,
  enabled: z.boolean(),
  substring: z.string().optional(),
});

const waitForStopInput = z.strictObject({
  sessionId: nonEmptyString,
  timeoutMs: z.number().optional(),
  background: z.boolean().default(true),
});

const debugFrameInput = z.strictObject({
  sessionId: nonEmptyString,
  frameId: z.number(),
});

const debugVariablesInput = z.strictObject({
  sessionId: nonEmptyString,
  varRef: z.number(),
});

const debugEvaluateInput = z.strictObject({
  sessionId: nonEmptyString,
  expression: nonEmptyString,
  frameId: z.number().optional(),
});

const startFromBindingInput = z.strictObject({
  configPath: nonEmptyString.optional(),
  debuggeeType: debuggeeType.optional(),
  background: z.boolean().default(true),
});

const debugStartMeasureInput = z.strictObject({
  sessionId: trimmedNonEmptyString.optional(),
});

const debugStopMeasureInput = z.strictObject({
  sessionId: trimmedNonEmptyString.optional(),
  topLimit: z.number().int().min(1).max(500).optional(),
  includeMarkdown: z.boolean().optional(),
  openPanel: z.boolean().optional(),
  drainMs: z.number().int().min(0).max(5000).optional(),
});

const debugGetMeasureInput = z.strictObject({
  seanceId: trimmedNonEmptyString.optional(),
  topLimit: z.number().int().min(1).max(500).optional(),
  includeMarkdown: z.boolean().optional(),
});

export const DEBUG_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'cdt_debug_start',
    description: 'Start a 1C debug session. Returns a task receipt by default; set background=false to wait synchronously.',
    command: '1c-metadata-tree.agent.debug.start',
    inputSchema: debugStartInput,
    annotations: WRITE_OPEN,
  },
  {
    name: 'cdt_debug_stop',
    description: 'Stop a running 1C debug session.',
    command: '1c-metadata-tree.agent.debug.stop',
    inputSchema: sessionInput,
    annotations: WRITE_OPEN,
  },
  {
    name: 'cdt_debug_set_breakpoint',
    description: 'Add a global VS Code source breakpoint for 1C debugging.',
    command: '1c-metadata-tree.agent.debug.setBreakpoint',
    inputSchema: setBreakpointInput,
    annotations: WRITE_OPEN,
  },
  {
    name: 'cdt_debug_clear_breakpoints',
    description: 'Remove breakpoints for one file, or all global breakpoints when file is omitted.',
    command: '1c-metadata-tree.agent.debug.clearBreakpoints',
    inputSchema: clearBreakpointsInput,
    annotations: WRITE_OPEN,
  },
  {
    name: 'cdt_debug_set_exception_filter',
    description: 'Change exception-breakpoint settings in a running debug session.',
    command: '1c-metadata-tree.agent.debug.setExceptionFilter',
    inputSchema: exceptionFilterInput,
    annotations: WRITE_OPEN,
  },
  {
    name: 'cdt_debug_wait_for_stop',
    description: 'Wait for a running debug session to stop and return its top frame. Returns a task receipt by default; set background=false to wait synchronously.',
    command: '1c-metadata-tree.agent.debug.waitForStop',
    inputSchema: waitForStopInput,
    annotations: READ_OPEN,
  },
  {
    name: 'cdt_debug_get_stack_trace',
    description: 'Read the call stack of a stopped debug thread.',
    command: '1c-metadata-tree.agent.debug.getStackTrace',
    inputSchema: debugThreadInput,
    annotations: READ_OPEN,
  },
  {
    name: 'cdt_debug_get_scopes',
    description: 'Read variable scopes for a stopped debug frame.',
    command: '1c-metadata-tree.agent.debug.getScopes',
    inputSchema: debugFrameInput,
    annotations: READ_OPEN,
  },
  {
    name: 'cdt_debug_get_variables',
    description: 'Read variables from a debug scope or expandable value.',
    command: '1c-metadata-tree.agent.debug.getVariables',
    inputSchema: debugVariablesInput,
    annotations: READ_OPEN,
  },
  {
    name: 'cdt_debug_evaluate',
    description: 'Evaluate an arbitrary BSL expression in a debug session; the expression may have side effects.',
    command: '1c-metadata-tree.agent.debug.evaluate',
    inputSchema: debugEvaluateInput,
    annotations: WRITE_OPEN,
  },
  {
    name: 'cdt_debug_continue',
    description: 'Continue execution of a stopped debug thread.',
    command: '1c-metadata-tree.agent.debug.continue',
    inputSchema: debugThreadInput,
    annotations: WRITE_OPEN,
  },
  {
    name: 'cdt_debug_step_over',
    description: 'Step over the current statement in a stopped debug thread.',
    command: '1c-metadata-tree.agent.debug.stepOver',
    inputSchema: debugThreadInput,
    annotations: WRITE_OPEN,
  },
  {
    name: 'cdt_debug_step_in',
    description: 'Step into the current call in a stopped debug thread.',
    command: '1c-metadata-tree.agent.debug.stepIn',
    inputSchema: debugThreadInput,
    annotations: WRITE_OPEN,
  },
  {
    name: 'cdt_debug_step_out',
    description: 'Step out of the current call in a stopped debug thread.',
    command: '1c-metadata-tree.agent.debug.stepOut',
    inputSchema: debugThreadInput,
    annotations: WRITE_OPEN,
  },
  {
    name: 'cdt_debug_start_from_binding',
    description: 'Resolve an infobase binding and start a 1C debug session. Returns a task receipt by default; set background=false to wait synchronously.',
    command: '1c-metadata-tree.agent.debug.startFromBinding',
    inputSchema: startFromBindingInput,
    annotations: WRITE_OPEN,
  },
  {
    name: 'cdt_debug_start_measure',
    description: 'Start RDBG performance measurement in the active or specified 1C BSL debug session.',
    command: '1c-metadata-tree.agent.debug.startMeasure',
    inputSchema: debugStartMeasureInput,
    annotations: WRITE_OPEN,
  },
  {
    name: 'cdt_debug_stop_measure',
    description: 'Stop RDBG performance measurement, wait briefly for trailing chunks, and return the aggregated report.',
    command: '1c-metadata-tree.agent.debug.stopMeasure',
    inputSchema: debugStopMeasureInput,
    annotations: WRITE_OPEN,
  },
  {
    name: 'cdt_debug_get_measure',
    description: 'Read the current or historical RDBG performance measurement snapshot without stopping recording.',
    command: '1c-metadata-tree.agent.debug.getMeasure',
    inputSchema: debugGetMeasureInput,
    annotations: READ_OPEN,
  },
] as const;
