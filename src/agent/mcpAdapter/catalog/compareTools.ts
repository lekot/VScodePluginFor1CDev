import { z } from 'zod';
import type { McpToolDefinition } from './types';
import { READ_CLOSED, WRITE_CLOSED, WRITE_CLOSED_IDEMPOTENT } from './types';
import { configurationScopeShape, trimmedNonEmptyString } from './schemas';

const customPairSchema = z.strictObject({
  leftQualifiedName: trimmedNonEmptyString,
  rightQualifiedName: trimmedNonEmptyString,
});

const joinStrategy = z.enum(['left', 'right', 'full']);

const startInput = z.strictObject({
  ...configurationScopeShape,
  targetPath: trimmedNonEmptyString.optional(),
  sourcePath: trimmedNonEmptyString.optional(),
  sourceConfigurationId: trimmedNonEmptyString.optional(),
  strategy: joinStrategy.optional(),
  customPairs: z.array(customPairSchema).optional(),
  background: z.boolean().optional(),
})
  .refine(
    (value) => !(value.configurationId !== undefined && value.targetPath !== undefined),
    { message: 'specify either configurationId or targetPath, not both' },
  )
  .refine(
    (value) => !(value.sourcePath !== undefined && value.sourceConfigurationId !== undefined),
    { message: 'specify either sourcePath or sourceConfigurationId, not both' },
  )
  .refine(
    (value) => value.sourcePath !== undefined || value.sourceConfigurationId !== undefined,
    { message: 'sourcePath or sourceConfigurationId is required' },
  );

const listInput = z.strictObject({
  sessionId: trimmedNonEmptyString,
  query: z.string().optional(),
  metadataType: z.string().optional(),
  kind: z.string().optional(),
  status: z.enum(['equal', 'changed', 'leftOnly', 'rightOnly']).optional(),
  mergeableOnly: z.boolean().optional(),
  onlyDifferences: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).optional(),
});

const pairInput = z.strictObject({
  sessionId: trimmedNonEmptyString,
  action: z.enum(['add', 'remove', 'list', 'candidates']),
  leftQualifiedName: trimmedNonEmptyString.optional(),
  rightQualifiedName: trimmedNonEmptyString.optional(),
  metadataType: z.string().optional(),
  query: z.string().optional(),
  limit: z.number().int().min(1).max(200).optional(),
  background: z.boolean().optional(),
}).refine(
  (value) => (value.action !== 'add' && value.action !== 'remove')
    || (value.leftQualifiedName !== undefined && value.rightQualifiedName !== undefined),
  { message: 'leftQualifiedName and rightQualifiedName are required for add and remove actions' },
);

const previewInput = z.strictObject({
  sessionId: trimmedNonEmptyString,
  nodeIds: z.array(trimmedNonEmptyString).min(1),
});

const executeInput = z.strictObject({
  sessionId: trimmedNonEmptyString,
  previewId: trimmedNonEmptyString,
  destructiveConfirmed: z.boolean().optional(),
  refresh: z.boolean().optional(),
});

const closeInput = z.strictObject({
  sessionId: trimmedNonEmptyString,
});

export const COMPARE_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'cdt_compare_start',
    description: 'Start a CF/CFE compare-and-merge session between a target configuration and a source folder or configuration; supports optional customPairs and background mode.',
    command: '1c-metadata-tree.agent.compare.start',
    inputSchema: startInput,
    annotations: READ_CLOSED,
  },
  {
    name: 'cdt_compare_list',
    description: 'List and filter differences from an active compare session with pagination and compact truncated values.',
    command: '1c-metadata-tree.agent.compare.list',
    inputSchema: listInput,
    annotations: READ_CLOSED,
  },
  {
    name: 'cdt_compare_pair',
    description: 'List, inspect candidates for, add, or remove manual custom object pairs in a CF compare session.',
    command: '1c-metadata-tree.agent.compare.pair',
    inputSchema: pairInput,
    annotations: READ_CLOSED,
  },
  {
    name: 'cdt_compare_preview',
    description: 'Build a dry-run merge preview for selected canonical nodeIds in an active compare session.',
    command: '1c-metadata-tree.agent.compare.preview',
    inputSchema: previewInput,
    annotations: READ_CLOSED,
  },
  {
    name: 'cdt_compare_execute',
    description: 'Approve and execute a previously created compare preview with CAS checks and backups. Requires destructiveConfirmed=true when destructiveCount > 0. Skips full re-compare by default; pass refresh=true to force immediate re-compare.',
    command: '1c-metadata-tree.agent.compare.execute',
    inputSchema: executeInput,
    annotations: WRITE_CLOSED,
  },
  {
    name: 'cdt_compare_close',
    description: 'Close and dispose an active compare session idempotently.',
    command: '1c-metadata-tree.agent.compare.close',
    inputSchema: closeInput,
    annotations: WRITE_CLOSED_IDEMPOTENT,
  },
] as const;
