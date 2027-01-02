import * as fs from 'fs';
import type { AgentResult, ConfigurationScopedParams } from '../agent/types';
import { hashContent } from '../services/configurationSession/atomicFileStorage';
import {
  executeServiceUpdate,
  formatServiceOpsError,
  resolveServiceFilePath,
} from '../utils/serviceEditor/singleXmlAgentOps';
import {
  parseIntegrationServiceXml,
  serializeIntegrationServiceDesignerXml,
} from './integrationServiceXmlCodec';
import { validateIntegrationServiceModel } from './integrationServiceValidator';
import {
  inspectIntegrationServiceHandlers,
  resolveIntegrationServiceModulePath,
} from './integrationServiceModuleLink';
import type {
  IntegrationServiceChannelModel,
  IntegrationServiceDiagnostic,
  IntegrationServiceHandlerInfo,
  IntegrationServiceModel,
  LocalizedTextEntry,
} from './integrationServiceTypes';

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
    return { success: false, code: 'INVALID_ARGUMENTS', error: formatServiceOpsError(err) };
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
