import * as fs from 'fs';
import * as path from 'path';
import type { AgentResult, ConfigurationScopedParams } from './types';
import { parseSourceAddress, resolveAgentPath } from './agentPathResolver';
import {
  businessProcessPatchSchema,
  externalDataSourcePatchSchema,
  httpServicePatchSchema,
  integrationServicePatchSchema,
  localizationPatchSchema,
  taskPatchSchema,
  webServicePatchSchema,
} from './mcpAdapter/catalog/serviceEditorTools';
import {
  getLocalizationForAgent,
  updateLocalizationForAgent,
  type AgentLocalizationGetResult,
  type AgentLocalizationUpdateParams,
  type AgentLocalizationUpdateResult,
} from '../localizationEditor/localizationAgentOps';
export {
  getLocalizationForAgent,
  updateLocalizationForAgent,
  type AgentLocalizationGetParams,
  type AgentLocalizationGetResult,
  type AgentLocalizationUpdateParams,
  type AgentLocalizationUpdateResult,
} from '../localizationEditor/localizationAgentOps';
import {
  getTaskForAgent,
  updateTaskForAgent,
  type AgentTaskGetResult,
  type AgentTaskUpdateParams,
  type AgentTaskUpdateResult,
} from '../taskEditor/taskAgentOps';
export {
  getTaskForAgent,
  updateTaskForAgent,
  type AgentTaskGetParams,
  type AgentTaskGetResult,
  type AgentTaskUpdateParams,
  type AgentTaskUpdateResult,
} from '../taskEditor/taskAgentOps';
import {
  getBusinessProcessForAgent,
  updateBusinessProcessForAgent,
  type AgentBusinessProcessGetResult,
  type AgentBusinessProcessUpdateParams,
  type AgentBusinessProcessUpdateResult,
} from '../businessProcessEditor/businessProcessAgentOps';
export {
  getBusinessProcessForAgent,
  updateBusinessProcessForAgent,
  type AgentBusinessProcessGetParams,
  type AgentBusinessProcessGetResult,
  type AgentBusinessProcessUpdateParams,
  type AgentBusinessProcessUpdateResult,
} from '../businessProcessEditor/businessProcessAgentOps';
import {
  getExternalDataSourceForAgent,
  updateExternalDataSourceForAgent,
  type AgentExternalDataSourceGetResult,
  type AgentExternalDataSourceUpdateParams,
  type AgentExternalDataSourceUpdateResult,
} from '../externalDataSourceEditor/externalDataSourceAgentOps';
export {
  getExternalDataSourceForAgent,
  updateExternalDataSourceForAgent,
  type AgentExternalDataSourceGetParams,
  type AgentExternalDataSourceGetResult,
  type AgentExternalDataSourceUpdateParams,
  type AgentExternalDataSourceUpdateResult,
} from '../externalDataSourceEditor/externalDataSourceAgentOps';
import { hashContent } from '../services/configurationSession/atomicFileStorage';
import { getConfigurationMutationEngine } from '../services/configurationSession/ConfigurationMutationEngine';
import { unwrapMutationReceipt } from '../services/configurationSession/mutationReceiptError';
import { parseHttpServiceXml, serializeHttpServiceDesignerXml } from '../httpServiceEditor/httpServiceXmlCodec';
import { buildEffectiveRoute, validateHttpServiceModel } from '../httpServiceEditor/httpServiceValidator';
import { inspectHttpServiceHandlers, resolveHttpServiceModulePath } from '../httpServiceEditor/httpServiceModuleLink';
import type {
  HttpServiceDiagnostic,
  HttpServiceHandlerInfo,
  HttpServiceModel,
  HttpServiceReuseSessions,
  HttpServiceUrlTemplateModel,
  LocalizedTextEntry,
} from '../httpServiceEditor/httpServiceTypes';
import { parseWebServiceXml, serializeWebServiceDesignerXml } from '../webServiceEditor/webServiceXmlCodec';
import { buildSoapEndpointPreview, validateWebServiceModel } from '../webServiceEditor/webServiceValidator';
import {
  inspectWebServiceHandlers,
  resolveWebServiceModulePath,
  resolveWsReferenceWsdlPath,
} from '../webServiceEditor/webServiceModuleLink';
import type {
  SoapEndpointPreview,
  WebServiceDiagnostic,
  WebServiceEditorDocument,
  WebServiceHandlerInfo,
  WebServiceModel,
  WebServiceOperationModel,
  WebServiceReuseSessions,
  WebServiceXdtoPackageRef,
} from '../webServiceEditor/webServiceTypes';
import {
  parseIntegrationServiceXml,
  serializeIntegrationServiceDesignerXml,
} from '../integrationServiceEditor/integrationServiceXmlCodec';
import { validateIntegrationServiceModel } from '../integrationServiceEditor/integrationServiceValidator';
import {
  inspectIntegrationServiceHandlers,
  resolveIntegrationServiceModulePath,
} from '../integrationServiceEditor/integrationServiceModuleLink';
import type {
  IntegrationServiceChannelModel,
  IntegrationServiceDiagnostic,
  IntegrationServiceHandlerInfo,
  IntegrationServiceModel,
} from '../integrationServiceEditor/integrationServiceTypes';

export interface AgentHttpServiceGetParams extends ConfigurationScopedParams {
  path: string;
}

export interface AgentHttpServiceUpdateParams extends ConfigurationScopedParams {
  path: string;
  ifRev?: string;
  dryRun?: boolean;
  synonyms?: readonly LocalizedTextEntry[];
  comment?: string;
  rootURL?: string;
  reuseSessions?: HttpServiceReuseSessions;
  sessionMaxAge?: number;
  urlTemplates?: readonly HttpServiceUrlTemplateModel[];
}

export interface AgentHttpServiceRouteInfo {
  readonly templateName: string;
  readonly methodName: string;
  readonly httpMethod: string;
  readonly route: string;
  readonly handler: string;
}

export interface AgentHttpServiceGetResult {
  readonly path: string;
  readonly filePath: string;
  readonly rev: string;
  readonly model: HttpServiceModel;
  readonly routes: readonly AgentHttpServiceRouteInfo[];
  readonly handlers: Readonly<Record<string, HttpServiceHandlerInfo>>;
  readonly diagnostics: readonly HttpServiceDiagnostic[];
}

export interface AgentHttpServiceUpdateResult {
  readonly path: string;
  readonly filePath: string;
  readonly rev: string;
  readonly previousRev: string;
  readonly dryRun: boolean;
  readonly changed: boolean;
  readonly model: HttpServiceModel;
  readonly routes: readonly AgentHttpServiceRouteInfo[];
  readonly diagnostics: readonly HttpServiceDiagnostic[];
}

export interface AgentWebServiceGetParams extends ConfigurationScopedParams {
  path: string;
}

export interface AgentWebServiceUpdateParams extends ConfigurationScopedParams {
  path: string;
  ifRev?: string;
  dryRun?: boolean;
  synonyms?: readonly LocalizedTextEntry[];
  comment?: string;
  namespace?: string;
  descriptorFileName?: string;
  reuseSessions?: WebServiceReuseSessions;
  sessionMaxAge?: number;
  xdtoPackages?: readonly WebServiceXdtoPackageRef[];
  operations?: readonly WebServiceOperationModel[];
}

export interface AgentWebServiceGetResult {
  readonly path: string;
  readonly filePath: string;
  readonly rev: string;
  readonly document: WebServiceEditorDocument;
  readonly endpoint?: SoapEndpointPreview;
  readonly handlers: Readonly<Record<string, WebServiceHandlerInfo>>;
  readonly diagnostics: readonly WebServiceDiagnostic[];
}

export interface AgentWebServiceUpdateResult {
  readonly path: string;
  readonly filePath: string;
  readonly rev: string;
  readonly previousRev: string;
  readonly dryRun: boolean;
  readonly changed: boolean;
  readonly model: WebServiceModel;
  readonly endpoint: SoapEndpointPreview;
  readonly diagnostics: readonly WebServiceDiagnostic[];
}

function resolveServiceFilePath(
  configRoot: string,
  agentPath: string,
  allowedRootTags: readonly string[],
): { readonly filePath: string; readonly rootTag: string; readonly objectName: string } {
  const resolved = resolveAgentPath(configRoot, agentPath);
  if (resolved.nestedPath || !allowedRootTags.includes(resolved.rootTag)) {
    throw new Error(
      `Ожидается корневой путь ${allowedRootTags.map((t) => `${t}.<Имя>`).join(' или ')}, получено: "${agentPath}".`,
    );
  }
  if (fs.existsSync(resolved.filePath)) {
    return { filePath: resolved.filePath, rootTag: resolved.rootTag, objectName: resolved.objectName };
  }
  const folderName = path.basename(path.dirname(resolved.filePath));
  const mdoCandidates = [
    path.join(configRoot, 'src', folderName, resolved.objectName, `${resolved.objectName}.mdo`),
    path.join(configRoot, 'src', folderName, resolved.objectName, `${resolved.rootTag}.mdo`),
  ];
  const mdoPath = mdoCandidates.find((candidate) => fs.existsSync(candidate));
  return { filePath: mdoPath ?? resolved.filePath, rootTag: resolved.rootTag, objectName: resolved.objectName };
}

function collectHttpRoutes(model: HttpServiceModel): AgentHttpServiceRouteInfo[] {
  const routes: AgentHttpServiceRouteInfo[] = [];
  for (const tpl of model.urlTemplates) {
    const route = buildEffectiveRoute(model.rootURL, tpl.template);
    for (const method of tpl.methods) {
      routes.push({
        templateName: tpl.name,
        methodName: method.name,
        httpMethod: method.httpMethod,
        route,
        handler: method.handler,
      });
    }
  }
  return routes;
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface ServiceUpdateSpec<
  TModel extends { readonly name: string },
  TDiag extends { readonly severity: 'error' | 'warning'; readonly message: string },
  TResult,
> {
  readonly label: string;
  readonly allowedTag: string;
  readonly mutationKind: string;
  readonly configRoot: string;
  readonly agentPath: string;
  readonly ifRev?: string;
  readonly dryRun?: boolean;
  readonly parseEditable: (xml: string, filePath: string) => { readonly model?: TModel; readonly readonlyReason?: string };
  readonly mergeModel: (current: TModel) => TModel;
  readonly resolveModulePath: (filePath: string, serviceName: string) => string;
  readonly inspectHandlers: (modulePath: string) => Map<string, unknown>;
  readonly validate: (model: TModel, handlerKeys: ReadonlySet<string>) => TDiag[];
  readonly serialize: (model: TModel, originalXml: string) => string;
  readonly buildResult: (args: {
    path: string;
    filePath: string;
    rev: string;
    previousRev: string;
    dryRun: boolean;
    changed: boolean;
    model: TModel;
    diagnostics: TDiag[];
  }) => TResult;
}

async function executeServiceUpdate<
  TModel extends { readonly name: string },
  TDiag extends { readonly severity: 'error' | 'warning'; readonly message: string },
  TResult,
>(spec: ServiceUpdateSpec<TModel, TDiag, TResult>): Promise<AgentResult<TResult>> {
  try {
    const target = resolveServiceFilePath(spec.configRoot, spec.agentPath, [spec.allowedTag]);
    if (!fs.existsSync(target.filePath)) {
      return { success: false, code: 'NOT_FOUND', error: `Файл ${spec.label} не найден: ${target.filePath}` };
    }
    const xml = fs.readFileSync(target.filePath, 'utf8');
    const previousRev = hashContent(xml);
    if (spec.ifRev !== undefined && spec.ifRev !== previousRev) {
      return {
        success: false,
        code: 'CONFLICT',
        error: `Конфликт ревизии ${spec.label}: ожидалась ${spec.ifRev}, текущая ${previousRev}.`,
      };
    }
    const parsed = spec.parseEditable(xml, target.filePath);
    if (!parsed.model) {
      return {
        success: false,
        code: 'READONLY_TARGET',
        error: parsed.readonlyReason ?? `${spec.label} открыт только для чтения.`,
      };
    }
    const nextModel = spec.mergeModel(parsed.model);
    const modulePath = spec.resolveModulePath(target.filePath, nextModel.name || target.objectName);
    const handlerKeys = new Set(spec.inspectHandlers(modulePath).keys());
    const diagnostics = spec.validate(nextModel, handlerKeys);
    const blocking = diagnostics.find((d) => d.severity === 'error');
    if (blocking) {
      return {
        success: false,
        code: 'VALIDATION_ERROR',
        error: blocking.message,
        data: spec.buildResult({
          path: spec.agentPath,
          filePath: target.filePath,
          rev: previousRev,
          previousRev,
          dryRun: Boolean(spec.dryRun),
          changed: false,
          model: nextModel,
          diagnostics,
        }),
      };
    }
    const serialized = spec.serialize(nextModel, xml);
    const changed = serialized !== xml;
    if (spec.dryRun === true) {
      return {
        success: true,
        data: spec.buildResult({
          path: spec.agentPath,
          filePath: target.filePath,
          rev: hashContent(serialized),
          previousRev,
          dryRun: true,
          changed,
          model: nextModel,
          diagnostics,
        }),
      };
    }
    const receipt = await getConfigurationMutationEngine().transformFile(
      target.filePath,
      {
        kind: spec.mutationKind,
        resourcePath: target.filePath,
        expectedRevision: previousRev,
      },
      async (fileState) => {
        const nextXml = spec.serialize(nextModel, fileState.content);
        const reparsed = spec.parseEditable(nextXml, target.filePath);
        if (!reparsed.model) {
          throw new Error(`Сериализованный XML не является редактируемым ${spec.allowedTag}.`);
        }
        return { content: nextXml, result: reparsed.model };
      },
    );
    const savedModel = unwrapMutationReceipt(
      receipt,
      receipt.status === 'conflict'
        ? `Конфликт сохранения ${spec.label}: ${receipt.message}`
        : receipt.status !== 'committed'
          ? `Ошибка записи ${spec.label}: ${receipt.message}`
          : undefined,
    );
    return {
      success: true,
      data: spec.buildResult({
        path: spec.agentPath,
        filePath: target.filePath,
        rev: receipt.newRevision ?? hashContent(serialized),
        previousRev,
        dryRun: false,
        changed,
        model: savedModel,
        diagnostics: spec.validate(savedModel, handlerKeys),
      }),
    };
  } catch (err) {
    return { success: false, code: 'INTERNAL_ERROR', error: formatError(err) };
  }
}

/** Reads an HTTPService model, routes, BSL handler locations, and validation diagnostics. */
export async function getHttpServiceForAgent(
  configRoot: string,
  params: AgentHttpServiceGetParams,
): Promise<AgentResult<AgentHttpServiceGetResult>> {
  try {
    const target = resolveServiceFilePath(configRoot, params.path, ['HTTPService']);
    if (!fs.existsSync(target.filePath)) {
      return { success: false, code: 'NOT_FOUND', error: `Файл HTTP-сервиса не найден: ${target.filePath}` };
    }
    const xml = fs.readFileSync(target.filePath, 'utf8');
    const model = parseHttpServiceXml(xml, target.filePath);
    const modulePath = resolveHttpServiceModulePath(target.filePath, model.name || target.objectName);
    const handlerMap = inspectHttpServiceHandlers(modulePath);
    return {
      success: true,
      data: {
        path: params.path,
        filePath: target.filePath,
        rev: hashContent(xml),
        model,
        routes: collectHttpRoutes(model),
        handlers: Object.fromEntries(handlerMap.entries()),
        diagnostics: validateHttpServiceModel(model, new Set(handlerMap.keys())),
      },
    };
  } catch (err) {
    return { success: false, code: 'INVALID_ARGUMENTS', error: formatError(err) };
  }
}

/** Updates an HTTPService Designer XML losslessly via ConfigurationMutationEngine with CAS/dryRun support. */
export async function updateHttpServiceForAgent(
  configRoot: string,
  params: AgentHttpServiceUpdateParams,
): Promise<AgentResult<AgentHttpServiceUpdateResult>> {
  return executeServiceUpdate<HttpServiceModel, HttpServiceDiagnostic, AgentHttpServiceUpdateResult>({
    label: 'HTTP-сервиса',
    allowedTag: 'HTTPService',
    mutationKind: 'agent.httpService.update',
    configRoot,
    agentPath: params.path,
    ifRev: params.ifRev,
    dryRun: params.dryRun,
    parseEditable: (xml, filePath) => {
      const model = parseHttpServiceXml(xml, filePath);
      return model.mode === 'readonly' ? { readonlyReason: model.readonlyReason } : { model };
    },
    mergeModel: (current) => ({
      ...current,
      ...(params.synonyms !== undefined ? { synonyms: params.synonyms } : {}),
      ...(params.comment !== undefined ? { comment: params.comment } : {}),
      ...(params.rootURL !== undefined ? { rootURL: params.rootURL } : {}),
      ...(params.reuseSessions !== undefined ? { reuseSessions: params.reuseSessions } : {}),
      ...(params.sessionMaxAge !== undefined ? { sessionMaxAge: params.sessionMaxAge } : {}),
      ...(params.urlTemplates !== undefined ? { urlTemplates: params.urlTemplates } : {}),
    }),
    resolveModulePath: resolveHttpServiceModulePath,
    inspectHandlers: inspectHttpServiceHandlers,
    validate: validateHttpServiceModel,
    serialize: serializeHttpServiceDesignerXml,
    buildResult: (args) => ({ ...args, routes: collectHttpRoutes(args.model) }),
  });
}

/** Reads a WebService (SOAP) or WSReference (WSDL readonly) contract, handlers, and diagnostics. */
export async function getWebServiceForAgent(
  configRoot: string,
  params: AgentWebServiceGetParams,
): Promise<AgentResult<AgentWebServiceGetResult>> {
  try {
    const target = resolveServiceFilePath(configRoot, params.path, ['WebService', 'WSReference']);
    if (!fs.existsSync(target.filePath)) {
      return { success: false, code: 'NOT_FOUND', error: `Файл Web-сервиса не найден: ${target.filePath}` };
    }
    const xml = fs.readFileSync(target.filePath, 'utf8');
    let wsdlXml: string | undefined;
    let wsdlPath: string | undefined;
    if (target.rootTag === 'WSReference') {
      const candidate = resolveWsReferenceWsdlPath(target.filePath, target.objectName);
      if (fs.existsSync(candidate)) {
        wsdlXml = fs.readFileSync(candidate, 'utf8');
        wsdlPath = candidate;
      }
    }
    const document = parseWebServiceXml(xml, target.filePath, wsdlXml, wsdlPath);
    if (document.kind === 'wsReference') {
      return {
        success: true,
        data: { path: params.path, filePath: target.filePath, rev: hashContent(xml), document, handlers: {}, diagnostics: [] },
      };
    }
    const modulePath = resolveWebServiceModulePath(target.filePath, document.name || target.objectName);
    const handlerMap = inspectWebServiceHandlers(modulePath);
    return {
      success: true,
      data: {
        path: params.path,
        filePath: target.filePath,
        rev: hashContent(xml),
        document,
        endpoint: buildSoapEndpointPreview(document.descriptorFileName, document.name),
        handlers: Object.fromEntries(handlerMap.entries()),
        diagnostics: validateWebServiceModel(document, new Set(handlerMap.keys())),
      },
    };
  } catch (err) {
    return { success: false, code: 'INVALID_ARGUMENTS', error: formatError(err) };
  }
}

/** Updates a WebService Designer XML losslessly via ConfigurationMutationEngine with CAS/dryRun support. */
export async function updateWebServiceForAgent(
  configRoot: string,
  params: AgentWebServiceUpdateParams,
): Promise<AgentResult<AgentWebServiceUpdateResult>> {
  return executeServiceUpdate<WebServiceModel, WebServiceDiagnostic, AgentWebServiceUpdateResult>({
    label: 'Web-сервиса',
    allowedTag: 'WebService',
    mutationKind: 'agent.webService.update',
    configRoot,
    agentPath: params.path,
    ifRev: params.ifRev,
    dryRun: params.dryRun,
    parseEditable: (xml, filePath) => {
      const doc = parseWebServiceXml(xml, filePath);
      if (doc.kind !== 'webService' || doc.mode === 'readonly') {
        return { readonlyReason: doc.readonlyReason };
      }
      return { model: doc };
    },
    mergeModel: (current) => ({
      ...current,
      ...(params.synonyms !== undefined ? { synonyms: params.synonyms } : {}),
      ...(params.comment !== undefined ? { comment: params.comment } : {}),
      ...(params.namespace !== undefined ? { namespace: params.namespace } : {}),
      ...(params.descriptorFileName !== undefined ? { descriptorFileName: params.descriptorFileName } : {}),
      ...(params.reuseSessions !== undefined ? { reuseSessions: params.reuseSessions } : {}),
      ...(params.sessionMaxAge !== undefined ? { sessionMaxAge: params.sessionMaxAge } : {}),
      ...(params.xdtoPackages !== undefined ? { xdtoPackages: params.xdtoPackages } : {}),
      ...(params.operations !== undefined ? { operations: params.operations } : {}),
    }),
    resolveModulePath: resolveWebServiceModulePath,
    inspectHandlers: inspectWebServiceHandlers,
    validate: validateWebServiceModel,
    serialize: serializeWebServiceDesignerXml,
    buildResult: (args) => ({ ...args, endpoint: buildSoapEndpointPreview(args.model.descriptorFileName, args.model.name) }),
  });
}

export interface AgentIntegrationServiceGetParams extends ConfigurationScopedParams {
  path: string;
}

export interface AgentIntegrationServiceUpdateParams extends ConfigurationScopedParams {
  path: string;
  ifRev?: string;
  dryRun?: boolean;
  synonyms?: readonly LocalizedTextEntry[];
  comment?: string;
  externalIntegrationServiceAddress?: string;
  channels?: readonly IntegrationServiceChannelModel[];
}

export interface AgentIntegrationServiceGetResult {
  readonly path: string;
  readonly filePath: string;
  readonly rev: string;
  readonly model: IntegrationServiceModel;
  readonly handlers: Readonly<Record<string, IntegrationServiceHandlerInfo>>;
  readonly diagnostics: readonly IntegrationServiceDiagnostic[];
}

export interface AgentIntegrationServiceUpdateResult {
  readonly path: string;
  readonly filePath: string;
  readonly rev: string;
  readonly previousRev: string;
  readonly dryRun: boolean;
  readonly changed: boolean;
  readonly model: IntegrationServiceModel;
  readonly diagnostics: readonly IntegrationServiceDiagnostic[];
}

/** Reads an IntegrationService model, channel handlers, and platform validation diagnostics. */
export async function getIntegrationServiceForAgent(
  configRoot: string,
  params: AgentIntegrationServiceGetParams,
): Promise<AgentResult<AgentIntegrationServiceGetResult>> {
  try {
    const target = resolveServiceFilePath(configRoot, params.path, ['IntegrationService']);
    if (!fs.existsSync(target.filePath)) {
      return { success: false, code: 'NOT_FOUND', error: `Файл сервиса интеграции не найден: ${target.filePath}` };
    }
    const xml = fs.readFileSync(target.filePath, 'utf8');
    const model = parseIntegrationServiceXml(xml, target.filePath);
    const modulePath = resolveIntegrationServiceModulePath(target.filePath, model.name || target.objectName);
    const handlerMap = inspectIntegrationServiceHandlers(modulePath);
    return {
      success: true,
      data: {
        path: params.path,
        filePath: target.filePath,
        rev: hashContent(xml),
        model,
        handlers: Object.fromEntries(handlerMap.entries()),
        diagnostics: validateIntegrationServiceModel(model, new Set(handlerMap.keys())),
      },
    };
  } catch (err) {
    return { success: false, code: 'INVALID_ARGUMENTS', error: formatError(err) };
  }
}

/** Updates an IntegrationService Designer XML losslessly via ConfigurationMutationEngine with CAS/dryRun support. */
export async function updateIntegrationServiceForAgent(
  configRoot: string,
  params: AgentIntegrationServiceUpdateParams,
): Promise<AgentResult<AgentIntegrationServiceUpdateResult>> {
  return executeServiceUpdate<IntegrationServiceModel, IntegrationServiceDiagnostic, AgentIntegrationServiceUpdateResult>({
    label: 'сервиса интеграции',
    allowedTag: 'IntegrationService',
    mutationKind: 'agent.integrationService.update',
    configRoot,
    agentPath: params.path,
    ifRev: params.ifRev,
    dryRun: params.dryRun,
    parseEditable: (xml, filePath) => {
      const model = parseIntegrationServiceXml(xml, filePath);
      return model.mode === 'readonly' ? { readonlyReason: model.readonlyReason } : { model };
    },
    mergeModel: (current) => ({
      ...current,
      ...(params.synonyms !== undefined ? { synonyms: params.synonyms } : {}),
      ...(params.comment !== undefined ? { comment: params.comment } : {}),
      ...(params.externalIntegrationServiceAddress !== undefined
        ? { externalIntegrationServiceAddress: params.externalIntegrationServiceAddress }
        : {}),
      ...(params.channels !== undefined ? { channels: params.channels } : {}),
    }),
    resolveModulePath: resolveIntegrationServiceModulePath,
    inspectHandlers: inspectIntegrationServiceHandlers,
    validate: validateIntegrationServiceModel,
    serialize: serializeIntegrationServiceDesignerXml,
    buildResult: (args) => args,
  });
}

export interface AgentObjectModelGetParams extends ConfigurationScopedParams {
  path: string;
  aspect?: 'default' | 'localization';
}

export interface AgentObjectModelUpdateParams extends ConfigurationScopedParams {
  path: string;
  aspect?: 'default' | 'localization';
  ifRev?: string;
  dryRun?: boolean;
  patch: Record<string, unknown>;
}

function extractRootTag(agentPath: string): string | undefined {
  try {
    const { dotPath } = parseSourceAddress(agentPath);
    const segments = dotPath.split('.');
    return segments.length === 2 ? segments[0] : undefined;
  } catch {
    return undefined;
  }
}

/** Unified polymorphic reader for specialized 1C metadata object models and `aspect="localization"`. */
export async function getObjectModelForAgent(
  configRoot: string,
  params: AgentObjectModelGetParams,
): Promise<AgentResult<AgentHttpServiceGetResult | AgentWebServiceGetResult | AgentIntegrationServiceGetResult | AgentExternalDataSourceGetResult | AgentBusinessProcessGetResult | AgentTaskGetResult | AgentLocalizationGetResult>> {
  const rootTag = extractRootTag(params.path);
  if (params.aspect === 'localization' || rootTag === 'Language') {
    return getLocalizationForAgent(configRoot, params);
  }
  switch (rootTag) {
    case 'HTTPService':
      return getHttpServiceForAgent(configRoot, params);
    case 'WebService':
    case 'WSReference':
      return getWebServiceForAgent(configRoot, params);
    case 'IntegrationService':
      return getIntegrationServiceForAgent(configRoot, params);
    case 'ExternalDataSource':
      return getExternalDataSourceForAgent(configRoot, params);
    case 'BusinessProcess':
      return getBusinessProcessForAgent(configRoot, params);
    case 'Task':
      return getTaskForAgent(configRoot, params);
    default:
      return {
        success: false,
        code: 'INVALID_ARGUMENTS',
        error: `Неподдерживаемый тип объекта для cdt_object_model_get: "${params.path}".`,
      };
  }
}

/** Unified polymorphic lossless updater for specialized 1C metadata object models and `aspect="localization"`. */
export async function updateObjectModelForAgent(
  configRoot: string,
  params: AgentObjectModelUpdateParams,
): Promise<AgentResult<AgentHttpServiceUpdateResult | AgentWebServiceUpdateResult | AgentIntegrationServiceUpdateResult | AgentExternalDataSourceUpdateResult | AgentBusinessProcessUpdateResult | AgentTaskUpdateResult | AgentLocalizationUpdateResult>> {
  const rootTag = extractRootTag(params.path);
  const rawPatch = params.patch;
  if (params.aspect === 'localization' || rootTag === 'Language') {
    const parsed = localizationPatchSchema.safeParse(rawPatch);
    if (!parsed.success) {
      return { success: false, code: 'INVALID_ARGUMENTS', error: `Некорректный patch для локализации: ${parsed.error.message}` };
    }
    return updateLocalizationForAgent(configRoot, {
      ...params,
      ...(parsed.data as Partial<AgentLocalizationUpdateParams>),
    });
  }
  switch (rootTag) {
    case 'HTTPService': {
      const parsed = httpServicePatchSchema.safeParse(rawPatch);
      if (!parsed.success) {
        return { success: false, code: 'INVALID_ARGUMENTS', error: `Некорректный patch для HTTPService: ${parsed.error.message}` };
      }
      return updateHttpServiceForAgent(configRoot, {
        ...params,
        ...(parsed.data as Partial<AgentHttpServiceUpdateParams>),
      });
    }
    case 'WebService': {
      const parsed = webServicePatchSchema.safeParse(rawPatch);
      if (!parsed.success) {
        return { success: false, code: 'INVALID_ARGUMENTS', error: `Некорректный patch для WebService: ${parsed.error.message}` };
      }
      return updateWebServiceForAgent(configRoot, {
        ...params,
        ...(parsed.data as Partial<AgentWebServiceUpdateParams>),
      });
    }
    case 'IntegrationService': {
      const parsed = integrationServicePatchSchema.safeParse(rawPatch);
      if (!parsed.success) {
        return { success: false, code: 'INVALID_ARGUMENTS', error: `Некорректный patch для IntegrationService: ${parsed.error.message}` };
      }
      return updateIntegrationServiceForAgent(configRoot, {
        ...params,
        ...(parsed.data as Partial<AgentIntegrationServiceUpdateParams>),
      });
    }
    case 'ExternalDataSource': {
      const parsed = externalDataSourcePatchSchema.safeParse(rawPatch);
      if (!parsed.success) {
        return { success: false, code: 'INVALID_ARGUMENTS', error: `Некорректный patch для ExternalDataSource: ${parsed.error.message}` };
      }
      return updateExternalDataSourceForAgent(configRoot, {
        ...params,
        ...(parsed.data as Partial<AgentExternalDataSourceUpdateParams>),
      });
    }
    case 'BusinessProcess': {
      const parsed = businessProcessPatchSchema.safeParse(rawPatch);
      if (!parsed.success) {
        return { success: false, code: 'INVALID_ARGUMENTS', error: `Некорректный patch для BusinessProcess: ${parsed.error.message}` };
      }
      return updateBusinessProcessForAgent(configRoot, {
        ...params,
        ...(parsed.data as Partial<AgentBusinessProcessUpdateParams>),
      });
    }
    case 'Task': {
      const parsed = taskPatchSchema.safeParse(rawPatch);
      if (!parsed.success) {
        return { success: false, code: 'INVALID_ARGUMENTS', error: `Некорректный patch для Task: ${parsed.error.message}` };
      }
      return updateTaskForAgent(configRoot, {
        ...params,
        ...(parsed.data as Partial<AgentTaskUpdateParams>),
      });
    }
    default:
      return {
        success: false,
        code: 'INVALID_ARGUMENTS',
        error: `Неподдерживаемый тип объекта для cdt_object_model_update: "${params.path}".`,
      };
  }
}
