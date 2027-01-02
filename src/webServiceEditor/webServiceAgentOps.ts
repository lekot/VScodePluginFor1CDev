import * as fs from 'fs';
import type { AgentResult, ConfigurationScopedParams } from '../agent/types';
import { hashContent } from '../services/configurationSession/atomicFileStorage';
import {
  executeServiceUpdate,
  formatServiceOpsError,
  resolveServiceFilePath,
} from '../utils/serviceEditor/singleXmlAgentOps';
import { parseWebServiceXml, serializeWebServiceDesignerXml } from './webServiceXmlCodec';
import { buildSoapEndpointPreview, validateWebServiceModel } from './webServiceValidator';
import {
  inspectWebServiceHandlers,
  resolveWebServiceModulePath,
  resolveWsReferenceWsdlPath,
} from './webServiceModuleLink';
import type {
  LocalizedTextEntry,
  SoapEndpointPreview,
  WebServiceDiagnostic,
  WebServiceEditorDocument,
  WebServiceHandlerInfo,
  WebServiceModel,
  WebServiceOperationModel,
  WebServiceReuseSessions,
  WebServiceXdtoPackageRef,
} from './webServiceTypes';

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
    return { success: false, code: 'INVALID_ARGUMENTS', error: formatServiceOpsError(err) };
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
