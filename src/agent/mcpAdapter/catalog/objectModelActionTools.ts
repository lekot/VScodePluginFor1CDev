import { z } from 'zod';
import type { McpToolDefinition, McpToolDeprecation } from './types';
import { WRITE_CLOSED, WRITE_OPEN } from './types';
import {
  configurationScopeShape,
  hasExactlyOneExternalSource,
  hasExternalSource,
  hasXdtoSelector,
  nonEmptyString,
  trimmedElementName,
} from './schemas';
import { parseSourceAddress } from '../../agentPathResolver';
import { joinStrategy, xsdOutputPath } from './xdtoTools';
import { reportFile, skdEditOperation, skdMode } from './skdTools';

export const OBJECT_MODEL_ACTIONS = [
  'xdto.exportXsd',
  'xdto.importXsd',
  'xdto.createFromXsd',
  'xdto.merge',
] as const;

export const OBJECT_MODEL_LIVE_ACTIONS = [
  'skd.compile',
  'skd.info',
  'skd.edit',
  'skd.validate',
] as const;

function hasXdtoTarget(input: { path?: string; packageName?: string; metadataPath?: string }): boolean {
  if (hasXdtoSelector(input)) {
    return true;
  }
  if (!input.path) {
    return false;
  }
  try {
    const { dotPath } = parseSourceAddress(input.path);
    const segments = dotPath.split('.');
    return segments.length === 2 && segments[0] === 'XDTOPackage' && segments[1].length > 0;
  } catch {
    return false;
  }
}

function addIssue(ctx: z.RefinementCtx, path: string[], message: string): void {
  ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
}

const objectModelActionInput = z.strictObject({
  ...configurationScopeShape,
  action: z.enum(OBJECT_MODEL_ACTIONS),
  path: z.string().min(1).optional(),
  packageName: trimmedElementName.optional(),
  metadataPath: nonEmptyString.optional(),
  outputPath: xsdOutputPath.optional(),
  includeSource: z.boolean().optional(),
  inputPath: z.string().optional(),
  source: z.string().optional(),
  selectedIds: z.array(z.string()).optional(),
  joinStrategy: joinStrategy.optional(),
}).superRefine((input, ctx) => {
  if (input.action === 'xdto.createFromXsd') {
    if (!input.packageName) {
      addIssue(ctx, ['packageName'], 'packageName is required for xdto.createFromXsd');
    }
    if (!hasExactlyOneExternalSource(input)) {
      addIssue(ctx, ['inputPath'], 'exactly one of inputPath or source is required');
    }
    return;
  }
  if (!hasXdtoTarget(input)) {
    addIssue(ctx, ['path'], 'XDTOPackage path, packageName, or metadataPath is required');
  }
  if (input.action === 'xdto.importXsd' && !hasExactlyOneExternalSource(input)) {
    addIssue(ctx, ['inputPath'], 'exactly one of inputPath or source is required');
  }
  if (input.action === 'xdto.merge') {
    if (!hasExternalSource(input)) {
      addIssue(ctx, ['inputPath'], 'inputPath or source is required for xdto.merge');
    }
    if (!input.selectedIds) {
      addIssue(ctx, ['selectedIds'], 'selectedIds is required for xdto.merge');
    }
  }
});

const objectModelLiveActionInput = z.strictObject({
  ...configurationScopeShape,
  configPath: nonEmptyString.optional(),
  action: z.enum(OBJECT_MODEL_LIVE_ACTIONS),
  definitionFile: z.string().optional(),
  value: z.string().optional(),
  outputPath: nonEmptyString.optional(),
  templatePath: nonEmptyString.optional(),
  mode: skdMode.optional(),
  name: z.string().optional(),
  batch: z.number().optional(),
  limit: z.number().optional(),
  offset: z.number().optional(),
  outFile: reportFile.optional(),
  operation: skdEditOperation.optional(),
  dataSet: z.string().optional(),
  variant: z.string().optional(),
  noSelection: z.boolean().optional(),
  detailed: z.boolean().optional(),
  maxErrors: z.number().optional(),
  background: z.boolean().default(true),
}).superRefine((input, ctx) => {
  if (input.action === 'skd.compile') {
    if (!input.outputPath) {
      addIssue(ctx, ['outputPath'], 'outputPath is required for skd.compile');
    }
    if (Number(Boolean(input.definitionFile)) + Number(Boolean(input.value)) !== 1) {
      addIssue(ctx, ['definitionFile'], 'exactly one of definitionFile or value is required');
    }
    return;
  }
  if (!input.templatePath) {
    addIssue(ctx, ['templatePath'], `templatePath is required for ${input.action}`);
  }
  if (input.action === 'skd.edit') {
    if (!input.operation) {
      addIssue(ctx, ['operation'], 'operation is required for skd.edit');
    }
    if (input.value === undefined) {
      addIssue(ctx, ['value'], 'value is required for skd.edit');
    }
  }
});

/** Unified closed-world & live action MCP tools consolidating XDTO and SKD operations (#449). */
export const OBJECT_MODEL_ACTION_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'cdt_object_model_action',
    description:
      'Execute a closed-world action on a 1C metadata object model (XDTO: xdto.exportXsd, xdto.importXsd, xdto.createFromXsd, xdto.merge).',
    command: '1c-metadata-tree.agent.objectModel.action',
    inputSchema: objectModelActionInput,
    annotations: WRITE_CLOSED,
  },
  {
    name: 'cdt_object_model_live_action',
    description:
      'Execute a live PowerShell-backed action on a 1C metadata object model (SKD: skd.compile, skd.info, skd.edit, skd.validate). Returns a task receipt by default; set background=false to wait synchronously.',
    command: '1c-metadata-tree.agent.objectModel.liveAction',
    inputSchema: objectModelLiveActionInput,
    annotations: WRITE_OPEN,
  },
] as const;

/** Migration metadata for the 25 narrow MCP operations consolidated into `cdt_object_model_*` (#449). */
export const DEPRECATED_OPERATION_MIGRATIONS: Readonly<Record<string, McpToolDeprecation>> = {
  cdt_xdto_list_packages: {
    replacement: 'cdt_object_model_get',
    migrationHint: 'Use cdt_object_model_get with { aspect: "xdtoList", configurationId? }.',
  },
  cdt_xdto_get_package: {
    replacement: 'cdt_object_model_get',
    migrationHint: 'Use cdt_object_model_get with { path: "XDTOPackage.<Name>", options?: { includeSource? } }.',
  },
  cdt_xdto_compare: {
    replacement: 'cdt_object_model_get',
    migrationHint: 'Use cdt_object_model_get with { path: "XDTOPackage.<Name>", aspect: "xdtoCompare", options: { inputPath?, source?, includeTree?, joinStrategy? } }.',
  },
  cdt_xdto_export_xsd: {
    replacement: 'cdt_object_model_action',
    migrationHint: 'Use cdt_object_model_action with { action: "xdto.exportXsd", path?, packageName?, metadataPath?, outputPath?, includeSource? }.',
  },
  cdt_xdto_import_xsd: {
    replacement: 'cdt_object_model_action',
    migrationHint: 'Use cdt_object_model_action with { action: "xdto.importXsd", path?, packageName?, metadataPath?, inputPath?, source? }.',
  },
  cdt_xdto_create_from_xsd: {
    replacement: 'cdt_object_model_action',
    migrationHint: 'Use cdt_object_model_action with { action: "xdto.createFromXsd", packageName, inputPath?, source? }.',
  },
  cdt_xdto_merge: {
    replacement: 'cdt_object_model_action',
    migrationHint: 'Use cdt_object_model_action with { action: "xdto.merge", path?, packageName?, metadataPath?, inputPath?, source?, selectedIds, joinStrategy? }.',
  },
  cdt_skd_compile: {
    replacement: 'cdt_object_model_live_action',
    migrationHint: 'Use cdt_object_model_live_action with { action: "skd.compile", outputPath, definitionFile?, value?, configPath?, background? }.',
  },
  cdt_skd_info: {
    replacement: 'cdt_object_model_live_action',
    migrationHint: 'Use cdt_object_model_live_action with { action: "skd.info", templatePath, mode?, name?, batch?, limit?, offset?, outFile?, configPath?, background? }.',
  },
  cdt_skd_edit: {
    replacement: 'cdt_object_model_live_action',
    migrationHint: 'Use cdt_object_model_live_action with { action: "skd.edit", templatePath, operation, value, dataSet?, variant?, noSelection?, configPath?, background? }.',
  },
  cdt_skd_validate: {
    replacement: 'cdt_object_model_live_action',
    migrationHint: 'Use cdt_object_model_live_action with { action: "skd.validate", templatePath, detailed?, maxErrors?, outFile?, configPath?, background? }.',
  },
  cdt_form_inspect: {
    replacement: 'cdt_object_model_get',
    migrationHint: 'Use cdt_object_model_get with { aspect: "form", formPath }.',
  },
  cdt_form_validate: {
    replacement: 'cdt_object_model_get',
    migrationHint: 'Use cdt_object_model_get with { aspect: "formValidate", formPath, options?: { formatVersion? } }.',
  },
  cdt_form_edit: {
    replacement: 'cdt_object_model_update',
    migrationHint: 'Use cdt_object_model_update with { aspect: "form", formPath, ifRev?, dryRun?, patch: { operations } }.',
  },
  cdt_roles_set_rights: {
    replacement: 'cdt_object_model_update',
    migrationHint: 'Use cdt_object_model_update with { path: "Role.<Name>", patch: { objects } }.',
  },
  cdt_get_event_subscription_source: {
    replacement: 'cdt_object_model_get',
    migrationHint: 'Use cdt_object_model_get with { path: "EventSubscription.<Name>" }.',
  },
  cdt_set_event_subscription_source: {
    replacement: 'cdt_object_model_update',
    migrationHint: 'Use cdt_object_model_update with { path: "EventSubscription.<Name>", ifRev?, dryRun?, patch: { types } }.',
  },
  cdt_get_subsystem_command_interface: {
    replacement: 'cdt_object_model_get',
    migrationHint: 'Use cdt_object_model_get with { path: "Subsystem.<Name>" } (nested Subsystem.A.Subsystem.B supported).',
  },
  cdt_set_subsystem_command_visibility: {
    replacement: 'cdt_object_model_update',
    migrationHint: 'Use cdt_object_model_update with { path: "Subsystem.<Name>", patch: { commandVisibility: { commandName, common } } }.',
  },
  cdt_set_subsystem_command_order: {
    replacement: 'cdt_object_model_update',
    migrationHint: 'Use cdt_object_model_update with { path: "Subsystem.<Name>", patch: { commandOrder: [...] } }.',
  },
  cdt_set_subsystem_subsystems_order: {
    replacement: 'cdt_object_model_update',
    migrationHint: 'Use cdt_object_model_update with { path: "Subsystem.<Name>", patch: { subsystemsOrder: [...] } }.',
  },
  cdt_list_predefined_characteristics: {
    replacement: 'cdt_object_model_get',
    migrationHint: 'Use cdt_object_model_get with { path: "ChartOfCharacteristicTypes.<Name>" }.',
  },
  cdt_get_predefined_characteristic_type: {
    replacement: 'cdt_object_model_get',
    migrationHint: 'Use cdt_object_model_get with { path: "ChartOfCharacteristicTypes.<Name>", options: { predefinedName } }.',
  },
  cdt_set_predefined_characteristic_type: {
    replacement: 'cdt_object_model_update',
    migrationHint: 'Use cdt_object_model_update with { path: "ChartOfCharacteristicTypes.<Name>", patch: { predefinedName, types } }.',
  },
  cdt_get_characteristic_value_registers: {
    replacement: 'cdt_object_model_get',
    migrationHint: 'Use cdt_object_model_get with { path: "ChartOfCharacteristicTypes.<Name>", aspect: "characteristicValueRegisters" }.',
  },
};
