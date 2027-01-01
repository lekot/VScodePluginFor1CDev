import * as fs from 'fs';
import * as path from 'path';
import type { AgentResult, ConfigurationScopedParams } from './types';
import { resolveAgentPath } from './agentPathResolver';
import { hashContent } from '../services/configurationSession/atomicFileStorage';
import { getConfigurationMutationEngine } from '../services/configurationSession/ConfigurationMutationEngine';
import { unwrapMutationReceipt } from '../services/configurationSession/mutationReceiptError';
import {
  parseHttpServiceXml,
  serializeHttpServiceDesignerXml,
} from '../httpServiceEditor/httpServiceXmlCodec';
import {
  buildEffectiveRoute,
  validateHttpServiceModel,
} from '../httpServiceEditor/httpServiceValidator';
import {
  inspectHttpServiceHandlers,
  resolveHttpServiceModulePath,
} from '../httpServiceEditor/httpServiceModuleLink';
import type {
  HttpServiceDiagnostic,
  HttpServiceHandlerInfo,
  HttpServiceModel,
  HttpServiceReuseSessions,
  HttpServiceUrlTemplateModel,
  LocalizedTextEntry,
} from '../httpServiceEditor/httpServiceTypes';
import {
  parseWebServiceXml,
  serializeWebServiceDesignerXml,
} from '../webServiceEditor/webServiceXmlCodec';
import {
  buildSoapEndpointPreview,
  validateWebServiceModel,
} from '../webServiceEditor/webServiceValidator';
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
  return {
    filePath: mdoPath ?? resolved.filePath,
    rootTag: resolved.rootTag,
    objectName: resolved.objectName,
  };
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
  try {
    const target = resolveServiceFilePath(configRoot, params.path, ['HTTPService']);
    if (!fs.existsSync(target.filePath)) {
      return { success: false, code: 'NOT_FOUND', error: `Файл HTTP-сервиса не найден: ${target.filePath}` };
    }
    const xml = fs.readFileSync(target.filePath, 'utf8');
    const previousRev = hashContent(xml);
    if (params.ifRev !== undefined && params.ifRev !== previousRev) {
      return {
        success: false,
        code: 'CONFLICT',
        error: `Конфликт ревизии HTTP-сервиса: ожидалась ${params.ifRev}, текущая ${previousRev}.`,
      };
    }
    const currentModel = parseHttpServiceXml(xml, target.filePath);
    if (currentModel.mode === 'readonly') {
      return {
        success: false,
        code: 'READONLY_TARGET',
        error: currentModel.readonlyReason ?? 'HTTP-сервис открыт только для чтения.',
      };
    }
    const nextModel: HttpServiceModel = {
      ...currentModel,
      ...(params.synonyms !== undefined ? { synonyms: params.synonyms } : {}),
      ...(params.comment !== undefined ? { comment: params.comment } : {}),
      ...(params.rootURL !== undefined ? { rootURL: params.rootURL } : {}),
      ...(params.reuseSessions !== undefined ? { reuseSessions: params.reuseSessions } : {}),
      ...(params.sessionMaxAge !== undefined ? { sessionMaxAge: params.sessionMaxAge } : {}),
      ...(params.urlTemplates !== undefined ? { urlTemplates: params.urlTemplates } : {}),
    };
    const modulePath = resolveHttpServiceModulePath(target.filePath, nextModel.name || target.objectName);
    const handlerKeys = new Set(inspectHttpServiceHandlers(modulePath).keys());
    const diagnostics = validateHttpServiceModel(nextModel, handlerKeys);
    const blocking = diagnostics.find((d) => d.severity === 'error');
    if (blocking) {
      return {
        success: false,
        code: 'VALIDATION_ERROR',
        error: blocking.message,
        data: {
          path: params.path,
          filePath: target.filePath,
          rev: previousRev,
          previousRev,
          dryRun: Boolean(params.dryRun),
          changed: false,
          model: nextModel,
          routes: collectHttpRoutes(nextModel),
          diagnostics,
        },
      };
    }
    const serialized = serializeHttpServiceDesignerXml(nextModel, xml);
    const changed = serialized !== xml;
    if (params.dryRun === true) {
      return {
        success: true,
        data: {
          path: params.path,
          filePath: target.filePath,
          rev: hashContent(serialized),
          previousRev,
          dryRun: true,
          changed,
          model: nextModel,
          routes: collectHttpRoutes(nextModel),
          diagnostics,
        },
      };
    }
    const receipt = await getConfigurationMutationEngine().transformFile(
      target.filePath,
      {
        kind: 'agent.httpService.update',
        resourcePath: target.filePath,
        expectedRevision: previousRev,
      },
      async (fileState) => {
        const nextXml = serializeHttpServiceDesignerXml(nextModel, fileState.content);
        const reparsed = parseHttpServiceXml(nextXml, target.filePath);
        return { content: nextXml, result: reparsed };
      },
    );
    const savedModel = unwrapMutationReceipt(
      receipt,
      receipt.status === 'conflict'
        ? `Конфликт сохранения HTTP-сервиса: ${receipt.message}`
        : receipt.status !== 'committed'
          ? `Ошибка записи HTTP-сервиса: ${receipt.message}`
          : undefined,
    );
    return {
      success: true,
      data: {
        path: params.path,
        filePath: target.filePath,
        rev: receipt.newRevision ?? hashContent(serialized),
        previousRev,
        dryRun: false,
        changed,
        model: savedModel,
        routes: collectHttpRoutes(savedModel),
        diagnostics: validateHttpServiceModel(savedModel, handlerKeys),
      },
    };
  } catch (err) {
    return { success: false, code: 'INTERNAL_ERROR', error: formatError(err) };
  }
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
        data: {
          path: params.path,
          filePath: target.filePath,
          rev: hashContent(xml),
          document,
          handlers: {},
          diagnostics: [],
        },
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
  try {
    const target = resolveServiceFilePath(configRoot, params.path, ['WebService']);
    if (!fs.existsSync(target.filePath)) {
      return { success: false, code: 'NOT_FOUND', error: `Файл Web-сервиса не найден: ${target.filePath}` };
    }
    const xml = fs.readFileSync(target.filePath, 'utf8');
    const previousRev = hashContent(xml);
    if (params.ifRev !== undefined && params.ifRev !== previousRev) {
      return {
        success: false,
        code: 'CONFLICT',
        error: `Конфликт ревизии Web-сервиса: ожидалась ${params.ifRev}, текущая ${previousRev}.`,
      };
    }
    const currentDoc = parseWebServiceXml(xml, target.filePath);
    if (currentDoc.kind !== 'webService' || currentDoc.mode === 'readonly') {
      return {
        success: false,
        code: 'READONLY_TARGET',
        error: currentDoc.readonlyReason ?? 'Web-сервис открыт только для чтения.',
      };
    }
    const nextModel: WebServiceModel = {
      ...currentDoc,
      ...(params.synonyms !== undefined ? { synonyms: params.synonyms } : {}),
      ...(params.comment !== undefined ? { comment: params.comment } : {}),
      ...(params.namespace !== undefined ? { namespace: params.namespace } : {}),
      ...(params.descriptorFileName !== undefined ? { descriptorFileName: params.descriptorFileName } : {}),
      ...(params.reuseSessions !== undefined ? { reuseSessions: params.reuseSessions } : {}),
      ...(params.sessionMaxAge !== undefined ? { sessionMaxAge: params.sessionMaxAge } : {}),
      ...(params.xdtoPackages !== undefined ? { xdtoPackages: params.xdtoPackages } : {}),
      ...(params.operations !== undefined ? { operations: params.operations } : {}),
    };
    const modulePath = resolveWebServiceModulePath(target.filePath, nextModel.name || target.objectName);
    const handlerKeys = new Set(inspectWebServiceHandlers(modulePath).keys());
    const diagnostics = validateWebServiceModel(nextModel, handlerKeys);
    const blocking = diagnostics.find((d) => d.severity === 'error');
    const endpoint = buildSoapEndpointPreview(nextModel.descriptorFileName, nextModel.name);
    if (blocking) {
      return {
        success: false,
        code: 'VALIDATION_ERROR',
        error: blocking.message,
        data: {
          path: params.path,
          filePath: target.filePath,
          rev: previousRev,
          previousRev,
          dryRun: Boolean(params.dryRun),
          changed: false,
          model: nextModel,
          endpoint,
          diagnostics,
        },
      };
    }
    const serialized = serializeWebServiceDesignerXml(nextModel, xml);
    const changed = serialized !== xml;
    if (params.dryRun === true) {
      return {
        success: true,
        data: {
          path: params.path,
          filePath: target.filePath,
          rev: hashContent(serialized),
          previousRev,
          dryRun: true,
          changed,
          model: nextModel,
          endpoint,
          diagnostics,
        },
      };
    }
    const receipt = await getConfigurationMutationEngine().transformFile(
      target.filePath,
      {
        kind: 'agent.webService.update',
        resourcePath: target.filePath,
        expectedRevision: previousRev,
      },
      async (fileState) => {
        const nextXml = serializeWebServiceDesignerXml(nextModel, fileState.content);
        const reparsed = parseWebServiceXml(nextXml, target.filePath);
        if (reparsed.kind !== 'webService') {
          throw new Error('Сериализованный XML не является WebService.');
        }
        return { content: nextXml, result: reparsed };
      },
    );
    const savedModel = unwrapMutationReceipt(
      receipt,
      receipt.status === 'conflict'
        ? `Конфликт сохранения Web-сервиса: ${receipt.message}`
        : receipt.status !== 'committed'
          ? `Ошибка записи Web-сервиса: ${receipt.message}`
          : undefined,
    );
    return {
      success: true,
      data: {
        path: params.path,
        filePath: target.filePath,
        rev: receipt.newRevision ?? hashContent(serialized),
        previousRev,
        dryRun: false,
        changed,
        model: savedModel,
        endpoint: buildSoapEndpointPreview(savedModel.descriptorFileName, savedModel.name),
        diagnostics: validateWebServiceModel(savedModel, handlerKeys),
      },
    };
  } catch (err) {
    return { success: false, code: 'INTERNAL_ERROR', error: formatError(err) };
  }
}
