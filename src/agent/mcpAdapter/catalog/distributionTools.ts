import { z } from 'zod';
import type { McpToolDefinition } from './types';
import { WRITE_OPEN } from './types';
import { trimmedNonEmptyString } from './schemas';

const credentialsSchema = z.strictObject({
  user: z.string().optional(),
  password: z.string().optional(),
}).refine(
  (creds) => !creds.password || (typeof creds.user === 'string' && creds.user.trim().length > 0),
  { message: 'password requires a non-empty user' },
);

const explicitInfobaseSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('file'),
    filePath: trimmedNonEmptyString,
    credentials: credentialsSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('server'),
    server: trimmedNonEmptyString,
    database: trimmedNonEmptyString,
    credentials: credentialsSchema.optional(),
  }),
]);

export const agentBuildDistributionFilesSchema = z.strictObject({
  configurationId: trimmedNonEmptyString.optional(),
  xmlDirectory: trimmedNonEmptyString.optional(),
  infobaseId: trimmedNonEmptyString.optional(),
  infobase: explicitInfobaseSchema.optional(),
  cfFilePath: trimmedNonEmptyString.optional(),
  cfuFilePath: trimmedNonEmptyString.optional(),
  previousCfPaths: z.array(trimmedNonEmptyString).optional(),
  previousCfDirectory: trimmedNonEmptyString.optional(),
  previousXmlDirectories: z.array(trimmedNonEmptyString).optional(),
  previousVersions: z.array(trimmedNonEmptyString).optional(),
  warningAsError: z.boolean().optional(),
  timeoutMs: z.number().int().positive().optional(),
  background: z.boolean().default(true),
});

export const DISTRIBUTION_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'cdt_build_distribution_files',
    description: 'Build full 1C delivery (.cf) and/or update (.cfu) distribution files via 1cv8 DESIGNER /CreateDistributionFiles.',
    command: '1c-metadata-tree.agent.buildDistributionFiles',
    inputSchema: agentBuildDistributionFilesSchema,
    annotations: WRITE_OPEN,
  },
];
