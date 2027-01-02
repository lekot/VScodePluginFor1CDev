import * as fs from 'fs';
import type { AgentResult, ConfigurationScopedParams } from '../agent/types';
import { hashContent } from '../services/configurationSession/atomicFileStorage';
import {
  executeServiceUpdate,
  formatServiceOpsError,
  resolveServiceFilePath,
} from '../utils/serviceEditor/singleXmlAgentOps';
import { parseHttpServiceXml, serializeHttpServiceDesignerXml } from './httpServiceXmlCodec';
import { buildEffectiveRoute, validateHttpServiceModel } from './httpServiceValidator';
import { inspectHttpServiceHandlers, resolveHttpServiceModulePath } from './httpServiceModuleLink';
import type {
  HttpServiceDiagnostic,
  HttpServiceHandlerInfo,
  HttpServiceModel,
  HttpServiceReuseSessions,
  HttpServiceUrlTemplateModel,
  LocalizedTextEntry,
} from './httpServiceTypes';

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
    return { success: false, code: 'INVALID_ARGUMENTS', error: formatServiceOpsError(err) };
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
