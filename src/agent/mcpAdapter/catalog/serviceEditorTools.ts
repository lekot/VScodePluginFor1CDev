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
import { FORM_FORMAT_VERSIONS } from '../../agentStaticForms';
import { commandOrderEntry, sourceType } from './advancedMetadataTools';
import { formXmlEdit, staticFormPath } from './formsTools';
import { joinStrategy } from './xdtoTools';
import { configurationScopeShape, hasExternalSource, mutationOptionsShape, rootObjectPath, stringArray } from './schemas';

export const SUPPORTED_OBJECT_MODEL_READ_TAGS = [
  'HTTPService',
  'WebService',
  'WSReference',
  'IntegrationService',
  'ExternalDataSource',
  'BusinessProcess',
  'Task',
  'Language',
  'EventSubscription',
  'Subsystem',
  'ChartOfCharacteristicTypes',
  'XDTOPackage',
  'Role',
] as const;

export const SUPPORTED_OBJECT_MODEL_WRITE_TAGS = [
  'HTTPService',
  'WebService',
  'IntegrationService',
  'ExternalDataSource',
  'BusinessProcess',
  'Task',
  'Language',
  'Role',
  'EventSubscription',
  'Subsystem',
  'ChartOfCharacteristicTypes',
] as const;

/** Checks `Subsystem.<Name>` or nested `Subsystem.<A>.Subsystem.<B>...` (with optional source-set prefix). */
export function isSubsystemDotPath(value: string): boolean {
  try {
    const { dotPath } = parseSourceAddress(value);
    const segments = dotPath.split('.');
    if (segments.length < 2 || segments.length % 2 !== 0) {
      return false;
    }
    for (let i = 0; i < segments.length; i += 2) {
      if (segments[i] !== 'Subsystem' || !segments[i + 1]?.trim()) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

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

export const roleRightsPatchSchema = z.strictObject({
  objects: z.array(z.string()).min(1),
});

export const eventSubscriptionPatchSchema = z.strictObject({
  types: z.array(sourceType),
});

export const subsystemCommandInterfacePatchSchema = z.strictObject({
  commandVisibility: z.strictObject({
    commandName: z.string().min(1),
    common: z.enum(['visible', 'hidden']).nullable(),
  }).optional(),
  commandOrder: z.array(commandOrderEntry).optional(),
  subsystemsOrder: stringArray.optional(),
}).refine(
  (p) => p.commandVisibility !== undefined || p.commandOrder !== undefined || p.subsystemsOrder !== undefined,
  { message: 'at least one of commandVisibility, commandOrder, or subsystemsOrder is required' },
);

export const predefinedCharacteristicPatchSchema = z.strictObject({
  predefinedName: z.string().min(1),
  types: stringArray,
});

export const formEditPatchSchema = z.strictObject({
  operations: z.array(formXmlEdit).min(1),
});

export const formValidateOptionsSchema = z.strictObject({
  formatVersion: z.enum(FORM_FORMAT_VERSIONS).optional(),
});

export const xdtoGetOptionsSchema = z.strictObject({
  includeSource: z.boolean().optional(),
});

export const xdtoCompareOptionsSchema = z.strictObject({
  inputPath: z.string().optional(),
  source: z.string().optional(),
  includeTree: z.boolean().optional(),
  joinStrategy: joinStrategy.optional(),
}).refine(hasExternalSource, { message: 'inputPath or source is required' });

export const predefinedCharacteristicGetOptionsSchema = z.strictObject({
  predefinedName: z.string().min(1),
});

export const OBJECT_MODEL_GET_ASPECTS = [
  'default',
  'localization',
  'form',
  'formValidate',
  'xdtoList',
  'xdtoCompare',
  'characteristicValueRegisters',
] as const;

export const OBJECT_MODEL_UPDATE_ASPECTS = [
  'default',
  'localization',
  'form',
] as const;

function validateGetTarget(
  input: { path?: string; formPath?: string; aspect?: (typeof OBJECT_MODEL_GET_ASPECTS)[number]; options?: Record<string, unknown> },
  ctx: z.RefinementCtx,
): void {
  const aspect = input.aspect ?? 'default';
  if (aspect === 'xdtoList') {
    return;
  }
  if (aspect === 'form' || aspect === 'formValidate') {
    if (!input.formPath || !staticFormPath.safeParse(input.formPath).success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['formPath'], message: 'valid formPath is required for aspect="form" / "formValidate"' });
    }
    if (aspect === 'formValidate' && input.options !== undefined && !formValidateOptionsSchema.safeParse(input.options).success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['options'], message: 'invalid options for aspect="formValidate"' });
    }
    return;
  }
  if (!input.path) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['path'], message: 'path is required' });
    return;
  }
  if (aspect === 'localization') {
    if (!rootObjectPath.safeParse(input.path).success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['path'], message: 'must have the form <RootTag>.Name for aspect="localization"' });
    }
    return;
  }
  if (aspect === 'xdtoCompare') {
    if (!makeRootTypePath(['XDTOPackage']).safeParse(input.path).success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['path'], message: 'must have the form XDTOPackage.Name for aspect="xdtoCompare"' });
    }
    if (!xdtoCompareOptionsSchema.safeParse(input.options).success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['options'], message: 'options with inputPath or source required for aspect="xdtoCompare"' });
    }
    return;
  }
  if (aspect === 'characteristicValueRegisters') {
    if (!makeRootTypePath(['ChartOfCharacteristicTypes']).safeParse(input.path).success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['path'], message: 'must have the form ChartOfCharacteristicTypes.Name' });
    }
    return;
  }
  if (isSubsystemDotPath(input.path)) {
    return;
  }
  if (!makeRootTypePath(SUPPORTED_OBJECT_MODEL_READ_TAGS).safeParse(input.path).success) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['path'],
      message: `must have the form <${SUPPORTED_OBJECT_MODEL_READ_TAGS.join('|')}>.Name`,
    });
  }
  if (input.options !== undefined) {
    const { dotPath } = parseSourceAddress(input.path);
    const rootTag = dotPath.split('.')[0];
    if (rootTag === 'XDTOPackage' && !xdtoGetOptionsSchema.safeParse(input.options).success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['options'], message: 'invalid options for XDTOPackage' });
    } else if (rootTag === 'ChartOfCharacteristicTypes' && !predefinedCharacteristicGetOptionsSchema.safeParse(input.options).success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['options'], message: 'invalid options for ChartOfCharacteristicTypes' });
    }
  }
}

function validateUpdateTarget(
  input: { path?: string; formPath?: string; aspect?: (typeof OBJECT_MODEL_UPDATE_ASPECTS)[number]; patch: Record<string, unknown> },
  ctx: z.RefinementCtx,
): void {
  const aspect = input.aspect ?? 'default';
  if (aspect === 'form') {
    if (!input.formPath || !staticFormPath.safeParse(input.formPath).success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['formPath'], message: 'valid formPath is required for aspect="form"' });
    }
    if (!formEditPatchSchema.safeParse(input.patch).success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['patch'], message: 'patch must contain non-empty operations array for aspect="form"' });
    }
    return;
  }
  if (!input.path) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['path'], message: 'path is required' });
    return;
  }
  if (aspect === 'localization') {
    if (!rootObjectPath.safeParse(input.path).success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['path'], message: 'must have the form <RootTag>.Name for aspect="localization"' });
    }
    return;
  }
  if (isSubsystemDotPath(input.path)) {
    if (!subsystemCommandInterfacePatchSchema.safeParse(input.patch).success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['patch'], message: 'invalid patch for Subsystem command interface' });
    }
    return;
  }
  if (!makeRootTypePath(SUPPORTED_OBJECT_MODEL_WRITE_TAGS).safeParse(input.path).success) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['path'],
      message: `must have the form <${SUPPORTED_OBJECT_MODEL_WRITE_TAGS.join('|')}>.Name`,
    });
    return;
  }
  const { dotPath } = parseSourceAddress(input.path);
  const rootTag = dotPath.split('.')[0];
  const strictPatchChecks: Readonly<Record<string, z.ZodType<unknown>>> = {
    Role: roleRightsPatchSchema,
    EventSubscription: eventSubscriptionPatchSchema,
    ChartOfCharacteristicTypes: predefinedCharacteristicPatchSchema,
  };
  const checker = strictPatchChecks[rootTag];
  if (checker && !checker.safeParse(input.patch).success) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['patch'], message: `invalid patch for ${rootTag}` });
  }
}

const objectModelGetInput = z.strictObject({
  ...configurationScopeShape,
  path: z.string().min(1).optional(),
  formPath: staticFormPath.optional(),
  aspect: z.enum(OBJECT_MODEL_GET_ASPECTS).optional(),
  options: z.record(z.string(), z.unknown()).optional(),
}).superRefine(validateGetTarget);

const objectModelUpdateInput = z.strictObject({
  ...configurationScopeShape,
  ...mutationOptionsShape,
  path: z.string().min(1).optional(),
  formPath: staticFormPath.optional(),
  aspect: z.enum(OBJECT_MODEL_UPDATE_ASPECTS).optional(),
  patch: z.record(z.string(), z.unknown()),
}).superRefine(validateUpdateTarget);

export const SERVICE_EDITOR_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'cdt_object_model_get',
    description:
      'Unified reader for 1C metadata object models: HTTPService, WebService, WSReference (readonly), IntegrationService, ExternalDataSource, BusinessProcess, Task, Language, EventSubscription, Subsystem (incl. nested), ChartOfCharacteristicTypes (predefined & value registers), XDTOPackage (get/list/compare), static Form.xml (aspect="form"|"formValidate"), and localization entries for any root object (aspect="localization").',
    command: '1c-metadata-tree.agent.objectModel.get',
    inputSchema: objectModelGetInput,
    annotations: READ_CLOSED,
  },
  {
    name: 'cdt_object_model_update',
    description:
      'Unified lossless updater for 1C metadata object models: HTTPService, WebService, IntegrationService, ExternalDataSource, BusinessProcess, Task, Language, Role (rights DSL), EventSubscription (Source types), Subsystem (command interface), ChartOfCharacteristicTypes (predefined type), static Form.xml (aspect="form"), and localization entries for any root object (aspect="localization", preserving unknown languages by default).',
    command: '1c-metadata-tree.agent.objectModel.update',
    inputSchema: objectModelUpdateInput,
    annotations: WRITE_CLOSED,
  },
] as const;
