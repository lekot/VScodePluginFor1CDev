import type * as vscode from 'vscode';
import type { AgentResult, ConfigurationScopedParams } from './types';
import { parseSourceAddress } from './agentPathResolver';
import {
  getObjectModelForAgent,
  updateObjectModelForAgent,
  type AgentObjectModelGetParams,
  type AgentObjectModelUpdateParams,
} from './agentServiceEditorOperations';
import {
  eventSubscriptionPatchSchema,
  formEditPatchSchema,
  isSubsystemDotPath,
  predefinedCharacteristicPatchSchema,
  roleRightsPatchSchema,
  subsystemCommandInterfacePatchSchema,
} from './mcpAdapter/catalog/serviceEditorTools';
import type { AgentServiceEditorRunner } from './agentServiceEditorCommands';
import { readRoleRightsWithDiagnostics } from '../rolesEditor/rlsSemanticValidator';

export type AgentCommandDispatch = (
  command: string,
  args: Record<string, unknown>,
  cancellation?: vscode.CancellationToken,
) => Promise<unknown>;

export interface UnifiedObjectModelGetParams extends ConfigurationScopedParams {
  path?: string;
  formPath?: string;
  aspect?:
    | 'default'
    | 'localization'
    | 'form'
    | 'formValidate'
    | 'xdtoList'
    | 'xdtoCompare'
    | 'characteristicValueRegisters';
  options?: Record<string, unknown>;
}

export interface UnifiedObjectModelUpdateParams extends ConfigurationScopedParams {
  path?: string;
  formPath?: string;
  aspect?: 'default' | 'localization' | 'form';
  ifRev?: string;
  dryRun?: boolean;
  patch: Record<string, unknown>;
}

export interface UnifiedObjectModelActionParams extends ConfigurationScopedParams {
  action: 'xdto.exportXsd' | 'xdto.importXsd' | 'xdto.createFromXsd' | 'xdto.merge';
  path?: string;
  packageName?: string;
  metadataPath?: string;
  outputPath?: string;
  includeSource?: boolean;
  inputPath?: string;
  source?: string;
  selectedIds?: string[];
  joinStrategy?: 'left' | 'right' | 'full';
}

export interface UnifiedObjectModelLiveActionParams extends ConfigurationScopedParams {
  configPath?: string;
  action: 'skd.compile' | 'skd.info' | 'skd.edit' | 'skd.validate';
  definitionFile?: string;
  value?: string;
  outputPath?: string;
  templatePath?: string;
  mode?: string;
  name?: string;
  batch?: number;
  limit?: number;
  offset?: number;
  outFile?: string;
  operation?: string;
  dataSet?: string;
  variant?: string;
  noSelection?: boolean;
  detailed?: boolean;
  maxErrors?: number;
  background?: boolean;
}

function invalidArgs(error: string): AgentResult<never> {
  return { success: false, code: 'INVALID_ARGUMENTS', error };
}

function extractAddressParts(agentPath?: string): { rootTag?: string; objectName?: string } {
  if (!agentPath) {
    return {};
  }
  try {
    const { dotPath } = parseSourceAddress(agentPath);
    const segments = dotPath.split('.');
    return { rootTag: segments[0], objectName: segments[1] };
  } catch {
    return {};
  }
}

function scopeFields(params: ConfigurationScopedParams): Record<string, unknown> {
  return params.configurationId !== undefined ? { configurationId: params.configurationId } : {};
}

function normalizeXdtoSelector(params: {
  path?: string;
  packageName?: string;
  metadataPath?: string;
}): Record<string, unknown> {
  if (params.packageName !== undefined || params.metadataPath !== undefined) {
    return {
      ...(params.packageName !== undefined ? { packageName: params.packageName } : {}),
      ...(params.metadataPath !== undefined ? { metadataPath: params.metadataPath } : {}),
    };
  }
  const { rootTag, objectName } = extractAddressParts(params.path);
  return rootTag === 'XDTOPackage' && objectName ? { packageName: objectName } : {};
}

/** Unified dispatcher backing `cdt_object_model_get` (#449). */
export async function dispatchObjectModelGet(
  params: UnifiedObjectModelGetParams,
  runForConfiguration: AgentServiceEditorRunner,
  executeCommand: AgentCommandDispatch,
): Promise<AgentResult<unknown>> {
  const aspect = params.aspect ?? 'default';
  const scope = scopeFields(params);

  if (aspect === 'xdtoList') {
    return (await executeCommand('1c-metadata-tree.agent.xdto.listPackages', scope)) as AgentResult<unknown>;
  }
  if (aspect === 'form') {
    if (!params.formPath) {
      return invalidArgs('formPath is required for aspect="form".');
    }
    return (await executeCommand('1c-metadata-tree.agent.forms.inspect', { ...scope, formPath: params.formPath })) as AgentResult<unknown>;
  }
  if (aspect === 'formValidate') {
    if (!params.formPath) {
      return invalidArgs('formPath is required for aspect="formValidate".');
    }
    return (await executeCommand('1c-metadata-tree.agent.forms.validate', {
      ...scope,
      formPath: params.formPath,
      ...(params.options?.formatVersion !== undefined ? { formatVersion: params.options.formatVersion } : {}),
    })) as AgentResult<unknown>;
  }
  if (!params.path) {
    return invalidArgs('path is required for cdt_object_model_get.');
  }
  if (aspect === 'xdtoCompare') {
    return (await executeCommand('1c-metadata-tree.agent.xdto.compare', {
      ...scope,
      ...normalizeXdtoSelector({ path: params.path }),
      ...(params.options ?? {}),
    })) as AgentResult<unknown>;
  }
  if (aspect === 'characteristicValueRegisters') {
    return (await executeCommand('1c-metadata-tree.agent.getCharacteristicValueRegisters', {
      ...scope,
      path: params.path,
    })) as AgentResult<unknown>;
  }
  if (aspect === 'localization') {
    return runForConfiguration(params, 'read', undefined, (root) =>
      getObjectModelForAgent(root, { ...params, path: params.path!, aspect: 'localization' } as AgentObjectModelGetParams));
  }
  if (isSubsystemDotPath(params.path)) {
    return (await executeCommand('1c-metadata-tree.agent.getSubsystemCommandInterface', {
      ...scope,
      subsystemPath: params.path,
    })) as AgentResult<unknown>;
  }

  const { rootTag, objectName } = extractAddressParts(params.path);
  if (rootTag === 'Role' && objectName) {
    return runForConfiguration(params, 'read', undefined, async (root) => ({
      success: true,
      data: readRoleRightsWithDiagnostics(root, objectName),
    }));
  }
  if (rootTag === 'EventSubscription') {
    return (await executeCommand('1c-metadata-tree.agent.getSource', { ...scope, path: params.path })) as AgentResult<unknown>;
  }
  if (rootTag === 'ChartOfCharacteristicTypes') {
    const predefinedName = typeof params.options?.predefinedName === 'string' ? params.options.predefinedName : undefined;
    if (predefinedName) {
      return (await executeCommand('1c-metadata-tree.agent.getPredefinedCharacteristicType', {
        ...scope,
        path: params.path,
        predefinedName,
      })) as AgentResult<unknown>;
    }
    return (await executeCommand('1c-metadata-tree.agent.listPredefinedCharacteristics', {
      ...scope,
      path: params.path,
    })) as AgentResult<unknown>;
  }
  if (rootTag === 'XDTOPackage') {
    return (await executeCommand('1c-metadata-tree.agent.xdto.getPackage', {
      ...scope,
      ...normalizeXdtoSelector({ path: params.path }),
      ...(params.options?.includeSource !== undefined ? { includeSource: params.options.includeSource } : {}),
    })) as AgentResult<unknown>;
  }

  return runForConfiguration(params, 'read', undefined, (root) =>
    getObjectModelForAgent(root, { ...params, path: params.path!, aspect: 'default' } as AgentObjectModelGetParams));
}

/** Unified dispatcher backing `cdt_object_model_update` (#449). */
export async function dispatchObjectModelUpdate(
  params: UnifiedObjectModelUpdateParams,
  runForConfiguration: AgentServiceEditorRunner,
  executeCommand: AgentCommandDispatch,
): Promise<AgentResult<unknown>> {
  const aspect = params.aspect ?? 'default';
  const scope = scopeFields(params);
  const mutationOpts = {
    ...(params.ifRev !== undefined ? { ifRev: params.ifRev } : {}),
    ...(params.dryRun !== undefined ? { dryRun: params.dryRun } : {}),
  };

  if (aspect === 'form') {
    if (!params.formPath) {
      return invalidArgs('formPath is required for aspect="form".');
    }
    const parsed = formEditPatchSchema.safeParse(params.patch);
    if (!parsed.success) {
      return invalidArgs(`Invalid form edit patch: ${parsed.error.message}`);
    }
    return (await executeCommand('1c-metadata-tree.agent.forms.edit', {
      ...scope,
      ...mutationOpts,
      formPath: params.formPath,
      operations: parsed.data.operations,
    })) as AgentResult<unknown>;
  }
  if (!params.path) {
    return invalidArgs('path is required for cdt_object_model_update.');
  }
  if (aspect === 'localization') {
    return runForConfiguration(params, 'write', 'agent.objectModel.update', (root) =>
      updateObjectModelForAgent(root, { ...params, path: params.path!, aspect: 'localization' } as AgentObjectModelUpdateParams));
  }
  if (isSubsystemDotPath(params.path)) {
    if (params.dryRun === true || params.ifRev !== undefined) {
      return {
        success: false,
        code: 'UNSUPPORTED_OPTION',
        error: 'Subsystem command-interface updates do not support dryRun or ifRev.',
      };
    }
    const parsed = subsystemCommandInterfacePatchSchema.safeParse(params.patch);
    if (!parsed.success) {
      return invalidArgs(`Invalid Subsystem patch: ${parsed.error.message}`);
    }
    const presentFields = [
      parsed.data.commandVisibility !== undefined ? 'commandVisibility' : undefined,
      parsed.data.commandOrder !== undefined ? 'commandOrder' : undefined,
      parsed.data.subsystemsOrder !== undefined ? 'subsystemsOrder' : undefined,
    ].filter((field): field is string => field !== undefined);
    if (presentFields.length > 1) {
      return invalidArgs(
        `Subsystem patch supports one command-interface field per call until atomic batching is available; received: ${presentFields.join(', ')}.`,
      );
    }
    if (parsed.data.commandVisibility !== undefined) {
      return (await executeCommand('1c-metadata-tree.agent.setSubsystemCommandVisibility', {
        ...scope,
        subsystemPath: params.path,
        commandName: parsed.data.commandVisibility.commandName,
        common: parsed.data.commandVisibility.common,
      })) as AgentResult<unknown>;
    }
    if (parsed.data.commandOrder !== undefined) {
      return (await executeCommand('1c-metadata-tree.agent.setSubsystemCommandOrder', {
        ...scope,
        subsystemPath: params.path,
        entries: parsed.data.commandOrder,
      })) as AgentResult<unknown>;
    }
    if (parsed.data.subsystemsOrder !== undefined) {
      return (await executeCommand('1c-metadata-tree.agent.setSubsystemSubsystemsOrder', {
        ...scope,
        subsystemPath: params.path,
        order: parsed.data.subsystemsOrder,
      })) as AgentResult<unknown>;
    }
    return invalidArgs('Subsystem patch must specify one command-interface field.');
  }

  const { rootTag, objectName } = extractAddressParts(params.path);
  if (rootTag === 'Role') {
    if (params.dryRun === true || params.ifRev !== undefined) {
      return {
        success: false,
        code: 'UNSUPPORTED_OPTION',
        error: 'Role rights updates do not support dryRun or ifRev.',
      };
    }
    const parsed = roleRightsPatchSchema.safeParse(params.patch);
    if (!parsed.success) {
      return invalidArgs(`Invalid Role rights patch: ${parsed.error.message}`);
    }
    if (!objectName) {
      return invalidArgs(`Invalid Role path: "${params.path}".`);
    }
    return (await executeCommand('1c-metadata-tree.agent.roles.setRights', {
      ...scope,
      roleName: objectName,
      objects: parsed.data.objects,
    })) as AgentResult<unknown>;
  }
  if (rootTag === 'EventSubscription') {
    const parsed = eventSubscriptionPatchSchema.safeParse(params.patch);
    if (!parsed.success) {
      return invalidArgs(`Invalid EventSubscription patch: ${parsed.error.message}`);
    }
    return (await executeCommand('1c-metadata-tree.agent.setSource', {
      ...scope,
      ...mutationOpts,
      path: params.path,
      types: parsed.data.types,
    })) as AgentResult<unknown>;
  }
  if (rootTag === 'ChartOfCharacteristicTypes') {
    if (params.dryRun === true || params.ifRev !== undefined) {
      return {
        success: false,
        code: 'UNSUPPORTED_OPTION',
        error: 'ChartOfCharacteristicTypes predefined type updates do not support dryRun or ifRev.',
      };
    }
    const parsed = predefinedCharacteristicPatchSchema.safeParse(params.patch);
    if (!parsed.success) {
      return invalidArgs(`Invalid ChartOfCharacteristicTypes patch: ${parsed.error.message}`);
    }
    return (await executeCommand('1c-metadata-tree.agent.setPredefinedCharacteristicType', {
      ...scope,
      path: params.path,
      predefinedName: parsed.data.predefinedName,
      types: parsed.data.types,
    })) as AgentResult<unknown>;
  }

  return runForConfiguration(params, 'write', 'agent.objectModel.update', (root) =>
    updateObjectModelForAgent(root, { ...params, path: params.path!, aspect: 'default' } as AgentObjectModelUpdateParams));
}

/** Unified dispatcher backing `cdt_object_model_action` (closed-world XDTO actions, #449). */
export async function dispatchObjectModelAction(
  params: UnifiedObjectModelActionParams,
  executeCommand: AgentCommandDispatch,
): Promise<AgentResult<unknown>> {
  const scope = scopeFields(params);
  const selector = normalizeXdtoSelector(params);
  const rest: Record<string, unknown> = { ...scope };
  if (params.outputPath !== undefined) { rest.outputPath = params.outputPath; }
  if (params.includeSource !== undefined) { rest.includeSource = params.includeSource; }
  if (params.inputPath !== undefined) { rest.inputPath = params.inputPath; }
  if (params.source !== undefined) { rest.source = params.source; }
  if (params.selectedIds !== undefined) { rest.selectedIds = params.selectedIds; }
  if (params.joinStrategy !== undefined) { rest.joinStrategy = params.joinStrategy; }

  switch (params.action) {
    case 'xdto.exportXsd':
      return (await executeCommand('1c-metadata-tree.agent.xdto.exportXsd', { ...selector, ...rest })) as AgentResult<unknown>;
    case 'xdto.importXsd':
      return (await executeCommand('1c-metadata-tree.agent.xdto.importXsd', { ...selector, ...rest })) as AgentResult<unknown>;
    case 'xdto.createFromXsd':
      return (await executeCommand('1c-metadata-tree.agent.xdto.createFromXsd', {
        ...rest,
        packageName: params.packageName,
      })) as AgentResult<unknown>;
    case 'xdto.merge':
      return (await executeCommand('1c-metadata-tree.agent.xdto.merge', { ...selector, ...rest })) as AgentResult<unknown>;
    default:
      return invalidArgs(`Unsupported objectModel.action: "${String((params as { action?: unknown }).action)}".`);
  }
}

/** Unified dispatcher backing `cdt_object_model_live_action` (live PowerShell SKD actions, #449). */
export async function dispatchObjectModelLiveAction(
  params: UnifiedObjectModelLiveActionParams,
  cancellation: vscode.CancellationToken | undefined,
  executeCommand: AgentCommandDispatch,
): Promise<AgentResult<unknown>> {
  const payload: Record<string, unknown> = { ...params };
  delete payload.action;
  switch (params.action) {
    case 'skd.compile':
      return (await executeCommand('1c-metadata-tree.agent.skd.compile', payload, cancellation)) as AgentResult<unknown>;
    case 'skd.info':
      return (await executeCommand('1c-metadata-tree.agent.skd.info', payload, cancellation)) as AgentResult<unknown>;
    case 'skd.edit':
      return (await executeCommand('1c-metadata-tree.agent.skd.edit', payload, cancellation)) as AgentResult<unknown>;
    case 'skd.validate':
      return (await executeCommand('1c-metadata-tree.agent.skd.validate', payload, cancellation)) as AgentResult<unknown>;
    default:
      return invalidArgs(`Unsupported objectModel.liveAction: "${String((params as { action?: unknown }).action)}".`);
  }
}
