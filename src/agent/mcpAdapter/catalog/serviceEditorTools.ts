import { z } from 'zod';
import type { McpToolDefinition } from './types';
import { READ_CLOSED, WRITE_CLOSED } from './types';
import { parseSourceAddress } from '../../agentPathResolver';
import { HTTP_SERVICE_METHODS, HTTP_SERVICE_REUSE_SESSIONS_VALUES } from '../../../httpServiceEditor/httpServiceTypes';
import {
  WEB_SERVICE_DATA_LOCK_MODES,
  WEB_SERVICE_REUSE_SESSIONS_VALUES,
  WEB_SERVICE_TRANSFER_DIRECTIONS,
} from '../../../webServiceEditor/webServiceTypes';
import { INTEGRATION_CHANNEL_DIRECTIONS } from '../../../integrationServiceEditor/integrationServiceTypes';
import { configurationScopeShape, mutationOptionsShape, rootObjectPath } from './schemas';

export const SUPPORTED_OBJECT_MODEL_READ_TAGS = [
  'HTTPService',
  'WebService',
  'WSReference',
  'IntegrationService',
] as const;

export const SUPPORTED_OBJECT_MODEL_WRITE_TAGS = [
  'HTTPService',
  'WebService',
  'IntegrationService',
] as const;

function makeRootTypePath(allowedTags: readonly string[]) {
  return z.string().refine((value) => {
    try {
      const { dotPath } = parseSourceAddress(value);
      const segments = dotPath.split('.');
      return segments.length === 2
        && allowedTags.includes(segments[0])
        && rootObjectPath.safeParse(value).success;
    } catch {
      return false;
    }
  }, { message: `must have the form <${allowedTags.join('|')}>.Name` });
}

const localizedEntrySchema = z.strictObject({
  lang: z.string(),
  content: z.string(),
});

const httpServiceMethodSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  synonyms: z.array(localizedEntrySchema),
  comment: z.string(),
  httpMethod: z.enum(HTTP_SERVICE_METHODS as [string, ...string[]]),
  handler: z.string(),
});

const httpServiceTemplateSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  synonyms: z.array(localizedEntrySchema),
  comment: z.string(),
  template: z.string(),
  methods: z.array(httpServiceMethodSchema),
});

const xdtoTypeRefSchema = z.strictObject({
  typeName: z.string(),
  xmlnsPrefix: z.string().optional(),
  xmlnsUri: z.string().optional(),
});

const webServicePackageSchema = z.strictObject({
  kind: z.enum(['mdObjectRef', 'uri']),
  value: z.string(),
  presentation: z.string().optional(),
  checkState: z.string().optional(),
});

const webServiceParameterSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  synonyms: z.array(localizedEntrySchema),
  comment: z.string(),
  valueType: xdtoTypeRefSchema,
  nillable: z.boolean(),
  transferDirection: z.enum(WEB_SERVICE_TRANSFER_DIRECTIONS as [string, ...string[]]),
});

const webServiceOperationSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  synonyms: z.array(localizedEntrySchema),
  comment: z.string(),
  returnType: xdtoTypeRefSchema,
  nillable: z.boolean(),
  transactioned: z.boolean(),
  procedureName: z.string(),
  dataLockControlMode: z.enum(WEB_SERVICE_DATA_LOCK_MODES as [string, ...string[]]),
  parameters: z.array(webServiceParameterSchema),
});

const integrationChannelSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  synonyms: z.array(localizedEntrySchema),
  comment: z.string(),
  externalChannelName: z.string(),
  messageDirection: z.enum(INTEGRATION_CHANNEL_DIRECTIONS as [string, ...string[]]),
  receiveMessageProcessing: z.string(),
  transactioned: z.boolean(),
});

export const httpServicePatchSchema = z.strictObject({
  synonyms: z.array(localizedEntrySchema).optional(),
  comment: z.string().optional(),
  rootURL: z.string().optional(),
  reuseSessions: z.enum(HTTP_SERVICE_REUSE_SESSIONS_VALUES as [string, ...string[]]).optional(),
  sessionMaxAge: z.number().int().nonnegative().optional(),
  urlTemplates: z.array(httpServiceTemplateSchema).optional(),
});

export const webServicePatchSchema = z.strictObject({
  synonyms: z.array(localizedEntrySchema).optional(),
  comment: z.string().optional(),
  namespace: z.string().optional(),
  descriptorFileName: z.string().optional(),
  reuseSessions: z.enum(WEB_SERVICE_REUSE_SESSIONS_VALUES as [string, ...string[]]).optional(),
  sessionMaxAge: z.number().int().nonnegative().optional(),
  xdtoPackages: z.array(webServicePackageSchema).optional(),
  operations: z.array(webServiceOperationSchema).optional(),
});

export const integrationServicePatchSchema = z.strictObject({
  synonyms: z.array(localizedEntrySchema).optional(),
  comment: z.string().optional(),
  externalIntegrationServiceAddress: z.string().optional(),
  channels: z.array(integrationChannelSchema).optional(),
});

const objectModelGetInput = z.strictObject({
  ...configurationScopeShape,
  path: makeRootTypePath(SUPPORTED_OBJECT_MODEL_READ_TAGS),
});

const objectModelUpdateInput = z.strictObject({
  ...configurationScopeShape,
  ...mutationOptionsShape,
  path: makeRootTypePath(SUPPORTED_OBJECT_MODEL_WRITE_TAGS),
  patch: z.record(z.string(), z.unknown()),
});

export const SERVICE_EDITOR_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'cdt_object_model_get',
    description:
      'Read a specialized 1C metadata object model (HTTPService, WebService, WSReference readonly, IntegrationService) with BSL handlers, endpoint previews, and validation diagnostics.',
    command: '1c-metadata-tree.agent.objectModel.get',
    inputSchema: objectModelGetInput,
    annotations: READ_CLOSED,
  },
  {
    name: 'cdt_object_model_update',
    description:
      'Losslessly update a specialized 1C metadata object model (HTTPService, WebService, IntegrationService) via typed patch with validation, platform limits, dryRun, and ifRev CAS locking.',
    command: '1c-metadata-tree.agent.objectModel.update',
    inputSchema: objectModelUpdateInput,
    annotations: WRITE_CLOSED,
  },
] as const;
