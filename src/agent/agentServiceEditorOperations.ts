import type { AgentResult, ConfigurationScopedParams } from './types';
import { parseSourceAddress } from './agentPathResolver';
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
import {
  getTaskForAgent,
  updateTaskForAgent,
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
import {
  getExternalDataSourceForAgent,
  updateExternalDataSourceForAgent,
  type AgentExternalDataSourceGetResult,
  type AgentExternalDataSourceUpdateParams,
  type AgentExternalDataSourceUpdateResult,
} from '../externalDataSourceEditor/externalDataSourceAgentOps';
import {
  getHttpServiceForAgent,
  updateHttpServiceForAgent,
  type AgentHttpServiceGetResult,
  type AgentHttpServiceUpdateParams,
  type AgentHttpServiceUpdateResult,
} from '../httpServiceEditor/httpServiceAgentOps';
import {
  getWebServiceForAgent,
  updateWebServiceForAgent,
  type AgentWebServiceGetResult,
  type AgentWebServiceUpdateParams,
  type AgentWebServiceUpdateResult,
} from '../webServiceEditor/webServiceAgentOps';
import {
  getIntegrationServiceForAgent,
  updateIntegrationServiceForAgent,
  type AgentIntegrationServiceGetResult,
  type AgentIntegrationServiceUpdateParams,
  type AgentIntegrationServiceUpdateResult,
} from '../integrationServiceEditor/integrationServiceAgentOps';

export {
  getLocalizationForAgent,
  updateLocalizationForAgent,
  type AgentLocalizationGetParams,
  type AgentLocalizationGetResult,
  type AgentLocalizationUpdateParams,
  type AgentLocalizationUpdateResult,
} from '../localizationEditor/localizationAgentOps';
export {
  getTaskForAgent,
  updateTaskForAgent,
  type AgentTaskGetParams,
  type AgentTaskGetResult,
  type AgentTaskUpdateParams,
  type AgentTaskUpdateResult,
} from '../taskEditor/taskAgentOps';
export {
  getBusinessProcessForAgent,
  updateBusinessProcessForAgent,
  type AgentBusinessProcessGetParams,
  type AgentBusinessProcessGetResult,
  type AgentBusinessProcessUpdateParams,
  type AgentBusinessProcessUpdateResult,
} from '../businessProcessEditor/businessProcessAgentOps';
export {
  getExternalDataSourceForAgent,
  updateExternalDataSourceForAgent,
  type AgentExternalDataSourceGetParams,
  type AgentExternalDataSourceGetResult,
  type AgentExternalDataSourceUpdateParams,
  type AgentExternalDataSourceUpdateResult,
} from '../externalDataSourceEditor/externalDataSourceAgentOps';
export {
  getHttpServiceForAgent,
  updateHttpServiceForAgent,
  type AgentHttpServiceGetParams,
  type AgentHttpServiceGetResult,
  type AgentHttpServiceRouteInfo,
  type AgentHttpServiceUpdateParams,
  type AgentHttpServiceUpdateResult,
} from '../httpServiceEditor/httpServiceAgentOps';
export {
  getWebServiceForAgent,
  updateWebServiceForAgent,
  type AgentWebServiceGetParams,
  type AgentWebServiceGetResult,
  type AgentWebServiceUpdateParams,
  type AgentWebServiceUpdateResult,
} from '../webServiceEditor/webServiceAgentOps';
export {
  getIntegrationServiceForAgent,
  updateIntegrationServiceForAgent,
  type AgentIntegrationServiceGetParams,
  type AgentIntegrationServiceGetResult,
  type AgentIntegrationServiceUpdateParams,
  type AgentIntegrationServiceUpdateResult,
} from '../integrationServiceEditor/integrationServiceAgentOps';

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
