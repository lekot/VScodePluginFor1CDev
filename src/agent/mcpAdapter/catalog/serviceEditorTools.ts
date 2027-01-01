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
  }, { message: `must have the form ${allowedTags.map((t) => `${t}.Name`).join(' or ')}` });
}

const localizedEntrySchema = z.strictObject({
  lang: z.string(),
  content: z.string(),
});

const httpMethodEnum = z.enum(HTTP_SERVICE_METHODS as [string, ...string[]]);
const httpReuseEnum = z.enum(HTTP_SERVICE_REUSE_SESSIONS_VALUES as [string, ...string[]]);

const httpServiceMethodSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  synonyms: z.array(localizedEntrySchema),
  comment: z.string(),
  httpMethod: httpMethodEnum,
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

const httpServicePath = makeRootTypePath(['HTTPService']);
const webServiceReadPath = makeRootTypePath(['WebService', 'WSReference']);
const webServiceWritePath = makeRootTypePath(['WebService']);
const integrationServicePath = makeRootTypePath(['IntegrationService']);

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

const integrationServiceGetInput = z.strictObject({
  ...configurationScopeShape,
  path: integrationServicePath,
});

const integrationServiceUpdateInput = z.strictObject({
  ...configurationScopeShape,
  ...mutationOptionsShape,
  path: integrationServicePath,
  synonyms: z.array(localizedEntrySchema).optional(),
  comment: z.string().optional(),
  externalIntegrationServiceAddress: z.string().optional(),
  channels: z.array(integrationChannelSchema).optional(),
});

const httpServiceGetInput = z.strictObject({
  ...configurationScopeShape,
  path: httpServicePath,
});

const httpServiceUpdateInput = z.strictObject({
  ...configurationScopeShape,
  ...mutationOptionsShape,
  path: httpServicePath,
  synonyms: z.array(localizedEntrySchema).optional(),
  comment: z.string().optional(),
  rootURL: z.string().optional(),
  reuseSessions: httpReuseEnum.optional(),
  sessionMaxAge: z.number().int().nonnegative().optional(),
  urlTemplates: z.array(httpServiceTemplateSchema).optional(),
});

const webServiceGetInput = z.strictObject({
  ...configurationScopeShape,
  path: webServiceReadPath,
});

const webServiceUpdateInput = z.strictObject({
  ...configurationScopeShape,
  ...mutationOptionsShape,
  path: webServiceWritePath,
  synonyms: z.array(localizedEntrySchema).optional(),
  comment: z.string().optional(),
  namespace: z.string().optional(),
  descriptorFileName: z.string().optional(),
  reuseSessions: z.enum(WEB_SERVICE_REUSE_SESSIONS_VALUES as [string, ...string[]]).optional(),
  sessionMaxAge: z.number().int().nonnegative().optional(),
  xdtoPackages: z.array(webServicePackageSchema).optional(),
  operations: z.array(webServiceOperationSchema).optional(),
});

export const SERVICE_EDITOR_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'cdt_http_service_get',
    description: 'Read a 1C HTTPService model, effective routes, BSL handler locations, and validation diagnostics.',
    command: '1c-metadata-tree.agent.httpService.get',
    inputSchema: httpServiceGetInput,
    annotations: READ_CLOSED,
  },
  {
    name: 'cdt_http_service_update',
    description: 'Update a 1C HTTPService Designer XML losslessly with validation, dryRun, and ifRev optimistic locking.',
    command: '1c-metadata-tree.agent.httpService.update',
    inputSchema: httpServiceUpdateInput,
    annotations: WRITE_CLOSED,
  },
  {
    name: 'cdt_web_service_get',
    description: 'Read a 1C WebService (SOAP) or WSReference (WSDL readonly) contract, handlers, and validation diagnostics.',
    command: '1c-metadata-tree.agent.webService.get',
    inputSchema: webServiceGetInput,
    annotations: READ_CLOSED,
  },
  {
    name: 'cdt_web_service_update',
    description: 'Update a 1C WebService Designer XML losslessly with validation, dryRun, and ifRev optimistic locking.',
    command: '1c-metadata-tree.agent.webService.update',
    inputSchema: webServiceUpdateInput,
    annotations: WRITE_CLOSED,
  },
  {
    name: 'cdt_integration_service_get',
    description: 'Read a 1C IntegrationService model, channel handlers, and platform validation diagnostics.',
    command: '1c-metadata-tree.agent.integrationService.get',
    inputSchema: integrationServiceGetInput,
    annotations: READ_CLOSED,
  },
  {
    name: 'cdt_integration_service_update',
    description: 'Update a 1C IntegrationService Designer XML losslessly with platform limits, dryRun, and ifRev CAS locking.',
    command: '1c-metadata-tree.agent.integrationService.update',
    inputSchema: integrationServiceUpdateInput,
    annotations: WRITE_CLOSED,
  },
] as const;
