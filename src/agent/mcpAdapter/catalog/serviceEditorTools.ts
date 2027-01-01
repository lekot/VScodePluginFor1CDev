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
import {
  EDS_DATA_LOCK_MODES,
  EDS_DATE_FRACTIONS,
  EDS_ISOLATION_LEVELS,
  EDS_NUMBER_ALLOWED_SIGNS,
  EDS_SIMPLE_FIELD_TYPES,
  EDS_STRING_ALLOWED_LENGTHS,
  EDS_TABLE_DATA_TYPES,
  EDS_TABLE_TYPES,
} from '../../../externalDataSourceEditor/externalDataSourceTypes';
import { BP_ROUTE_POINT_KINDS } from '../../../businessProcessEditor/businessProcessTypes';
import {
  TASK_AUTO_PREFIX_VALUES,
  TASK_FILL_CHECKING_VALUES,
  TASK_INDEXING_VALUES,
  TASK_USE_DONT_USE_VALUES,
} from '../../../taskEditor/taskTypes';
import { configurationScopeShape, mutationOptionsShape, rootObjectPath } from './schemas';

export const SUPPORTED_OBJECT_MODEL_READ_TAGS = [
  'HTTPService',
  'WebService',
  'WSReference',
  'IntegrationService',
  'ExternalDataSource',
  'BusinessProcess',
  'Task',
  'Language',
] as const;

export const SUPPORTED_OBJECT_MODEL_WRITE_TAGS = [
  'HTTPService',
  'WebService',
  'IntegrationService',
  'ExternalDataSource',
  'BusinessProcess',
  'Task',
  'Language',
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

const edsFieldTypeSchema = z.strictObject({
  kind: z.enum(['simple', 'unrepresentable']),
  rawTypes: z.array(z.string()),
  primitiveType: z.enum(EDS_SIMPLE_FIELD_TYPES).optional(),
  stringLength: z.number().int().nonnegative().optional(),
  stringAllowedLength: z.enum(EDS_STRING_ALLOWED_LENGTHS).optional(),
  numberDigits: z.number().int().min(1).max(38).optional(),
  numberFractionDigits: z.number().int().nonnegative().optional(),
  numberAllowedSign: z.enum(EDS_NUMBER_ALLOWED_SIGNS).optional(),
  dateFractions: z.enum(EDS_DATE_FRACTIONS).optional(),
  unrepresentableReason: z.string().optional(),
});

const edsFieldSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  synonyms: z.array(localizedEntrySchema),
  comment: z.string(),
  nameInDataSource: z.string(),
  readOnly: z.boolean(),
  allowNull: z.boolean(),
  type: edsFieldTypeSchema,
});

const edsTableSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  synonyms: z.array(localizedEntrySchema),
  comment: z.string(),
  tableType: z.enum(EDS_TABLE_TYPES),
  nameInDataSource: z.string(),
  expressionInDataSource: z.string(),
  tableDataType: z.enum(EDS_TABLE_DATA_TYPES),
  keyFields: z.array(z.string()),
  presentationField: z.string(),
  parentField: z.string(),
  readOnly: z.boolean(),
  transactionsIsolationLevel: z.enum(EDS_ISOLATION_LEVELS),
  dataLockControlMode: z.enum(EDS_DATA_LOCK_MODES),
  filePath: z.string().optional(),
  missingFile: z.boolean().optional(),
  fields: z.array(edsFieldSchema),
});

const edsFunctionSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  synonyms: z.array(localizedEntrySchema),
  comment: z.string(),
  expressionInDataSource: z.string(),
});

export const externalDataSourcePatchSchema = z.strictObject({
  synonyms: z.array(localizedEntrySchema).optional(),
  comment: z.string().optional(),
  dataLockControlMode: z.enum(EDS_DATA_LOCK_MODES).optional(),
  tables: z.array(edsTableSchema).optional(),
  functions: z.array(edsFunctionSchema).optional(),
});

const bpLocationSchema = z.strictObject({
  top: z.number(),
  left: z.number(),
  bottom: z.number(),
  right: z.number(),
});

const bpEventSchema = z.strictObject({
  name: z.string(),
  handler: z.string(),
});

const bpRoutePointSchema = z.strictObject({
  id: z.number().int().nonnegative(),
  uuid: z.string(),
  kind: z.enum(BP_ROUTE_POINT_KINDS),
  name: z.string(),
  title: z.array(localizedEntrySchema),
  location: bpLocationSchema,
  taskDescription: z.string().optional(),
  explanation: z.string().optional(),
  group: z.boolean().optional(),
  truePortIndex: z.number().int().min(1).max(4).optional(),
  falsePortIndex: z.number().int().min(1).max(4).optional(),
  events: z.array(bpEventSchema),
});

const bpLinkSchema = z.strictObject({
  id: z.number().int().nonnegative(),
  name: z.string(),
  title: z.array(localizedEntrySchema),
  fromItem: z.string(),
  fromPortIndex: z.number().int().min(1).max(4),
  toItem: z.string(),
  toPortIndex: z.number().int().min(1).max(4),
  decorative: z.boolean(),
  branchKind: z.enum(['default', 'true', 'false', 'unresolved']),
});

export const businessProcessPatchSchema = z.strictObject({
  synonyms: z.array(localizedEntrySchema).optional(),
  comment: z.string().optional(),
  taskRef: z.string().optional(),
  createTaskInPrivilegedMode: z.boolean().optional(),
  routePoints: z.array(bpRoutePointSchema).optional(),
  links: z.array(bpLinkSchema).optional(),
});

const taskAddressingAttributeSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  synonyms: z.array(localizedEntrySchema),
  comment: z.string(),
  rawTypes: z.array(z.string()),
  typeEditable: z.boolean(),
  addressingDimension: z.string(),
  indexing: z.enum(TASK_INDEXING_VALUES),
  fillChecking: z.enum(TASK_FILL_CHECKING_VALUES),
  fullTextSearch: z.enum(TASK_USE_DONT_USE_VALUES),
  dataHistory: z.enum(TASK_USE_DONT_USE_VALUES),
});

export const taskPatchSchema = z.strictObject({
  synonyms: z.array(localizedEntrySchema).optional(),
  comment: z.string().optional(),
  addressing: z.string().optional(),
  mainAddressingAttribute: z.string().optional(),
  currentPerformer: z.string().optional(),
  taskNumberAutoPrefix: z.enum(TASK_AUTO_PREFIX_VALUES).optional(),
  addressingAttributes: z.array(taskAddressingAttributeSchema).optional(),
});

const localizationEntryPatchSchema = z.strictObject({
  key: z.string().min(1),
  values: z.array(localizedEntrySchema),
});

export const localizationPatchSchema = z.strictObject({
  languageCode: z.string().optional(),
  comment: z.string().optional(),
  preserveUnknownLanguages: z.boolean().optional(),
  entries: z.array(localizationEntryPatchSchema).optional(),
});

function validateObjectModelPath(
  input: { path: string; aspect?: 'default' | 'localization' },
  allowedTags: readonly string[],
  ctx: z.RefinementCtx,
): void {
  if (input.aspect === 'localization') {
    if (!rootObjectPath.safeParse(input.path).success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['path'],
        message: 'must have the form <RootTag>.Name for aspect="localization"',
      });
    }
    return;
  }
  if (!makeRootTypePath(allowedTags).safeParse(input.path).success) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['path'],
      message: `must have the form <${allowedTags.join('|')}>.Name`,
    });
  }
}

const objectModelGetInput = z.strictObject({
  ...configurationScopeShape,
  path: z.string().min(1),
  aspect: z.enum(['default', 'localization']).optional(),
}).superRefine((input, ctx) => validateObjectModelPath(input, SUPPORTED_OBJECT_MODEL_READ_TAGS, ctx));

const objectModelUpdateInput = z.strictObject({
  ...configurationScopeShape,
  ...mutationOptionsShape,
  path: z.string().min(1),
  aspect: z.enum(['default', 'localization']).optional(),
  patch: z.record(z.string(), z.unknown()),
}).superRefine((input, ctx) => validateObjectModelPath(input, SUPPORTED_OBJECT_MODEL_WRITE_TAGS, ctx));

export const SERVICE_EDITOR_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'cdt_object_model_get',
    description:
      'Read a specialized 1C metadata object model (HTTPService, WebService, WSReference readonly, IntegrationService, ExternalDataSource, BusinessProcess, Task, Language), or multilingual localization entries for any root object with aspect="localization".',
    command: '1c-metadata-tree.agent.objectModel.get',
    inputSchema: objectModelGetInput,
    annotations: READ_CLOSED,
  },
  {
    name: 'cdt_object_model_update',
    description:
      'Losslessly update a specialized 1C metadata object model (HTTPService, WebService, IntegrationService, ExternalDataSource, BusinessProcess, Task, Language), or multilingual localization entries for any root object with aspect="localization" (preserving unknown languages by default).',
    command: '1c-metadata-tree.agent.objectModel.update',
    inputSchema: objectModelUpdateInput,
    annotations: WRITE_CLOSED,
  },
] as const;
