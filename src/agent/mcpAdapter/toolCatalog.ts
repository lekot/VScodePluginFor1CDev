import * as vscode from 'vscode';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { AgentResult } from '../types';
import { METADATA_TOOLS } from './catalog/metadataTools';
import { DEBUG_TOOLS } from './catalog/debugTools';
import { BINDINGS_DEPLOY_TOOLS } from './catalog/bindingsDeployTools';
import { ADVANCED_METADATA_TOOLS } from './catalog/advancedMetadataTools';
import { FORMS_TOOLS } from './catalog/formsTools';
import { SKD_TOOLS } from './catalog/skdTools';
import { XDTO_TOOLS } from './catalog/xdtoTools';
import { COMPARE_TOOLS } from './catalog/compareTools';
import { SUPPORT_TOOLS } from './catalog/supportTools';
import { EXTERNAL_PROCESSOR_MCP_TOOLS } from './catalog/externalProcessorTools';
import { DISTRIBUTION_TOOLS } from './catalog/distributionTools';
import { CFE_PROJECT_TOOLS } from './catalog/cfeProjectTools';
import { ROLE_RIGHTS_TOOLS } from './catalog/roleRightsTools';
import { SYNTAX_HELP_TOOLS } from './catalog/syntaxHelpTools';
import { TASK_TOOLS } from './catalog/taskTools';
import { REPOSITORY_TOOLS } from './catalog/repositoryTools';
import { SERVICE_EDITOR_TOOLS } from './catalog/serviceEditorTools';
import {
  DEPRECATED_OPERATION_MIGRATIONS,
  OBJECT_MODEL_ACTION_TOOLS,
} from './catalog/objectModelActionTools';
import type { McpToolAnnotations, McpToolDefinition, McpToolDeprecation } from './catalog/types';
import {
  READ_CLOSED,
  READ_OPEN,
  VERIFY_OPEN,
  WRITE_CLOSED,
  WRITE_CLOSED_IDEMPOTENT,
  WRITE_OPEN,
} from './catalog/types';

export type { McpToolDefinition } from './catalog/types';

/** The original per-operation MCP tools, retained for explicit legacy opt-in. */
export const LEGACY_MCP_TOOL_CATALOG: readonly McpToolDefinition[] = [
  ...METADATA_TOOLS,
  ...DEBUG_TOOLS,
  ...BINDINGS_DEPLOY_TOOLS,
  ...ADVANCED_METADATA_TOOLS,
  ...FORMS_TOOLS,
  ...SKD_TOOLS,
  ...XDTO_TOOLS,
  ...COMPARE_TOOLS,
  ...SUPPORT_TOOLS,
  ...EXTERNAL_PROCESSOR_MCP_TOOLS,
  ...DISTRIBUTION_TOOLS,
  ...CFE_PROJECT_TOOLS,
  ...TASK_TOOLS,
  ...REPOSITORY_TOOLS,
  ...SERVICE_EDITOR_TOOLS,
  ...OBJECT_MODEL_ACTION_TOOLS,
];

export type McpToolProfile =
  | 'read'
  | 'write'
  | 'write_idempotent'
  | 'read_live'
  | 'write_live'
  | 'verify_live';

export interface McpOperationDefinition extends McpToolDefinition {
  readonly profile: McpToolProfile;
  readonly deprecated?: McpToolDeprecation;
}

export interface CompactMcpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly profile?: McpToolProfile;
  readonly inputSchema: z.ZodType<Record<string, unknown>>;
  readonly annotations: McpToolAnnotations;
}

const PROFILE_ANNOTATIONS: Readonly<Record<McpToolProfile, McpToolAnnotations>> = {
  read: READ_CLOSED,
  write: WRITE_CLOSED,
  write_idempotent: WRITE_CLOSED_IDEMPOTENT,
  read_live: READ_OPEN,
  write_live: WRITE_OPEN,
  verify_live: VERIFY_OPEN,
};

function profileForAnnotations(annotations: McpToolAnnotations): McpToolProfile {
  const profile = (Object.entries(PROFILE_ANNOTATIONS) as Array<[McpToolProfile, McpToolAnnotations]>)
    .find(([, expected]) => Object.keys(expected).every((key) =>
      annotations[key as keyof McpToolAnnotations] === expected[key as keyof McpToolAnnotations],
    ))?.[0];
  if (!profile) {
    throw new Error('MCP operation has no matching compact tool profile.');
  }
  return profile;
}

/** Complete closed operation registry including deprecated legacy aliases (115 total, #449). */
export const ALL_MCP_OPERATIONS: readonly McpOperationDefinition[] = [
  ...LEGACY_MCP_TOOL_CATALOG,
  ...ROLE_RIGHTS_TOOLS,
  ...SYNTAX_HELP_TOOLS,
].map((tool) => {
  const deprecated = tool.deprecated ?? DEPRECATED_OPERATION_MIGRATIONS[tool.name];
  return {
    ...tool,
    profile: profileForAnnotations(tool.annotations),
    ...(deprecated ? { deprecated } : {}),
  };
});

/** Active canonical MCP operations (90 total after #449 consolidation). */
export const MCP_OPERATION_CATALOG: readonly McpOperationDefinition[] =
  ALL_MCP_OPERATIONS.filter((operation) => !operation.deprecated);

/** Deprecated narrow MCP operations retained as migration aliases (25 total, #449). */
export const DEPRECATED_MCP_OPERATIONS: readonly McpOperationDefinition[] =
  ALL_MCP_OPERATIONS.filter((operation) => Boolean(operation.deprecated));

const allOperationByName = new Map(ALL_MCP_OPERATIONS.map((operation) => [operation.name, operation]));
const activeOperationByName = new Map(MCP_OPERATION_CATALOG.map((operation) => [operation.name, operation]));

function makeProfileTool(
  name: string,
  profile: McpToolProfile,
  description: string,
  sourceOperations: readonly McpOperationDefinition[] = MCP_OPERATION_CATALOG,
): CompactMcpToolDefinition {
  const operations = sourceOperations.filter((operation) => operation.profile === profile);
  const operationNames = operations.map((operation) => operation.name);
  if (operationNames.length === 0) {
    throw new Error(`MCP profile ${profile} has no operations.`);
  }
  const enumValues = operationNames as [string, ...string[]];
  return {
    name,
    description,
    profile,
    inputSchema: z.strictObject({
      operation: z.enum(enumValues),
      arguments: z.record(z.string(), z.unknown()),
    }),
    annotations: PROFILE_ANNOTATIONS[profile],
  };
}

function buildCompactCatalog(sourceOperations: readonly McpOperationDefinition[]): readonly CompactMcpToolDefinition[] {
  return [
    makeProfileTool('cdt_read', 'read', 'Run one closed-world read-only Agent operation.', sourceOperations),
    makeProfileTool('cdt_write', 'write', 'Run one closed-world Agent operation that writes configuration files.', sourceOperations),
    makeProfileTool(
      'cdt_write_idempotent',
      'write_idempotent',
      'Run one closed-world, repeat-safe Agent write operation.',
      sourceOperations,
    ),
    makeProfileTool('cdt_read_live', 'read_live', 'Run one read operation that inspects a live external system.', sourceOperations),
    makeProfileTool('cdt_write_live', 'write_live', 'Run one write operation against a live external system.', sourceOperations),
    makeProfileTool('cdt_verify_live', 'verify_live', 'Run one verification operation against a live external system.', sourceOperations),
    catalogTool,
  ];
}

const catalogTool: CompactMcpToolDefinition = {
  name: 'cdt_catalog',
  description: 'List active canonical Agent operations and profiles (or include deprecated aliases with includeDeprecated=true), or describe one operation schema.',
  inputSchema: z.strictObject({
    operation: z.string().optional(),
    includeDeprecated: z.boolean().optional(),
  }),
  annotations: READ_CLOSED,
};

/** The seven tools visible in MCP tools/list by default (backed by the 90 canonical operations). */
export const MCP_TOOL_CATALOG: readonly CompactMcpToolDefinition[] = buildCompactCatalog(MCP_OPERATION_CATALOG);
const LEGACY_COMPACT_TOOL_CATALOG: readonly CompactMcpToolDefinition[] = buildCompactCatalog(ALL_MCP_OPERATIONS);

export type AgentCommandExecutor = (
  command: string,
  args: Record<string, unknown>,
  cancellation?: vscode.CancellationToken,
) => Promise<unknown>;

const defaultExecutor: AgentCommandExecutor = (command, args, cancellation) =>
  Promise.resolve(vscode.commands.executeCommand(command, args, cancellation));

function agentFailure(code: string, error: string, data?: Record<string, unknown>): AgentResult<unknown> {
  return { success: false, code, error, ...(data ? { data } : {}) };
}

function cancellationResult(): AgentResult {
  return {
    success: false,
    code: 'REQUEST_CANCELLED',
    error: 'MCP request was cancelled',
  };
}

function exceptionResult(): AgentResult {
  return {
    success: false,
    code: 'AGENT_COMMAND_FAILED',
    error: 'Agent command failed',
  };
}

export function mapAgentResult(result: AgentResult<unknown>): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(result) }],
    structuredContent: result as unknown as Record<string, unknown>,
    ...(result.success ? {} : { isError: true }),
  };
}

function toInputJsonSchema(operation: McpOperationDefinition): Record<string, unknown> {
  const schema: Record<string, unknown> = {
    ...z.toJSONSchema(operation.inputSchema, {
      target: 'draft-2020-12',
      unrepresentable: 'any',
    }),
  };
  delete schema['~standard'];
  return schema;
}

function catalogResult(operationName?: string, includeDeprecated = false): AgentResult<unknown> {
  if (operationName === undefined) {
    const source = includeDeprecated ? ALL_MCP_OPERATIONS : MCP_OPERATION_CATALOG;
    return {
      success: true,
      data: {
        operations: source.map(({ name, description, profile, deprecated }) => ({
          name,
          description,
          profile,
          ...(deprecated ? { deprecated: true, replacement: deprecated.replacement, migrationHint: deprecated.migrationHint } : {}),
        })),
      },
    };
  }

  const operation = allOperationByName.get(operationName);
  if (!operation) {
    return agentFailure('MCP_OPERATION_NOT_FOUND', `Unknown Agent operation: ${operationName}`);
  }

  try {
    return {
      success: true,
      data: {
        operation: {
          name: operation.name,
          description: operation.description,
          profile: operation.profile,
          inputSchema: toInputJsonSchema(operation),
          ...(operation.deprecated
            ? {
                deprecated: true,
                replacement: operation.deprecated.replacement,
                migrationHint: operation.deprecated.migrationHint,
              }
            : {}),
        },
      },
    };
  } catch {
    return agentFailure('MCP_SCHEMA_SERIALIZATION_FAILED', 'Agent operation schema is unavailable.');
  }
}

function registerOperationTool(
  server: McpServer,
  tool: McpToolDefinition,
  executeCommand: AgentCommandExecutor,
): void {
  server.registerTool(
    tool.name,
    {
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: tool.annotations,
    },
    async (args, extra): Promise<CallToolResult> => {
      if (extra.signal.aborted) {
        return mapAgentResult(cancellationResult());
      }

      let result: AgentResult;
      try {
        result = await executeCommand(tool.command, args, cancellationToken(extra.signal)) as AgentResult;
      } catch {
        result = exceptionResult();
      }

      if (extra.signal.aborted && !isRepositoryServiceResult(tool.command, result) && !isTaskEnvelope(result)) {
        return mapAgentResult(cancellationResult());
      }
      return mapAgentResult(result);
    },
  );
}

function registerCompactTool(
  server: McpServer,
  tool: CompactMcpToolDefinition,
  executeCommand: AgentCommandExecutor,
  lookup: ReadonlyMap<string, McpOperationDefinition>,
): void {
  server.registerTool(
    tool.name,
    {
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: tool.annotations,
    },
    async (rawArgs, extra): Promise<CallToolResult> => {
      if (extra.signal.aborted) {
        return mapAgentResult(cancellationResult());
      }

      const outer = tool.inputSchema.safeParse(rawArgs);
      if (!outer.success) {
        return mapAgentResult(agentFailure('INVALID_ARGUMENTS', 'Arguments do not match this MCP tool schema.'));
      }

      if (tool.name === catalogTool.name) {
        const result = catalogResult(
          outer.data.operation as string | undefined,
          Boolean(outer.data.includeDeprecated),
        );
        return mapAgentResult(result);
      }

      const operation = lookup.get(outer.data.operation as string);
      if (!operation) {
        return mapAgentResult(agentFailure('MCP_OPERATION_NOT_FOUND', 'Agent operation was not found.'));
      }
      if (operation.profile !== tool.profile) {
        return mapAgentResult(agentFailure('MCP_OPERATION_PROFILE_MISMATCH', 'Agent operation does not belong to this tool profile.'));
      }

      const validated = operation.inputSchema.safeParse(outer.data.arguments);
      if (!validated.success) {
        return mapAgentResult(agentFailure('INVALID_ARGUMENTS', 'Arguments do not match the selected Agent operation schema.', {
          issues: validated.error.issues.map((issue) => ({
            path: issue.path,
            code: issue.code,
            message: issue.message,
          })),
        }));
      }

      let result: AgentResult;
      try {
        result = await executeCommand(operation.command, validated.data, cancellationToken(extra.signal)) as AgentResult;
      } catch {
        result = exceptionResult();
      }

      if (extra.signal.aborted && !isRepositoryServiceResult(operation.command, result) && !isTaskEnvelope(result)) {
        return mapAgentResult(cancellationResult());
      }
      return mapAgentResult(result);
    },
  );
}

function cancellationToken(signal: AbortSignal): vscode.CancellationToken {
  return {
    get isCancellationRequested(): boolean {
      return signal.aborted;
    },
    onCancellationRequested(listener: (event: unknown) => unknown): vscode.Disposable {
      const onAbort = () => { void listener(undefined); };
      if (signal.aborted) {
        onAbort();
        return { dispose: () => undefined };
      }
      signal.addEventListener('abort', onAbort, { once: true });
      return { dispose: () => signal.removeEventListener('abort', onAbort) };
    },
  };
}

function isRepositoryServiceResult(command: string, result: AgentResult): boolean {
  if (!command.startsWith('1c-metadata-tree.agent.repository.')) {
    return false;
  }
  if (!result.data || typeof result.data !== 'object') {
    return false;
  }
  const status = (result.data as { status?: unknown }).status;
  return status === 'acknowledged' || status === 'failed' || status === 'inDoubt' || status === 'cancelled';
}

function isTaskEnvelope(result: AgentResult): boolean {
  if (!result.data || typeof result.data !== 'object') {
    return false;
  }
  const data = result.data as { taskId?: unknown; status?: unknown };
  return typeof data.taskId === 'string' && typeof data.status === 'string';
}

export function registerMcpTools(
  server: McpServer,
  executeCommand: AgentCommandExecutor = defaultExecutor,
): void {
  const legacyEnabled = process.env.CDT_MCP_LEGACY_TOOLS === '1';
  const compactCatalog = legacyEnabled ? LEGACY_COMPACT_TOOL_CATALOG : MCP_TOOL_CATALOG;
  const lookup = legacyEnabled ? allOperationByName : activeOperationByName;
  for (const tool of compactCatalog) {
    registerCompactTool(server, tool, executeCommand, lookup);
  }

  if (legacyEnabled) {
    for (const tool of ALL_MCP_OPERATIONS) {
      registerOperationTool(server, tool, executeCommand);
    }
  }
}
