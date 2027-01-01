import * as fs from 'fs';
import * as path from 'path';
import type { AgentResult, ConfigurationScopedParams } from '../agent/types';
import { resolveAgentPath } from '../agent/agentPathResolver';
import { mapBundleCommitToAgentResult } from '../utils/serviceEditor/multiFileBundleHelper';
import type {
  LocalizationAffectedFile,
  LocalizationDiagnostic,
  LocalizationEntryPatch,
  LocalizationModel,
} from './localizationTypes';
import { validateLocalizationModel } from './localizationValidator';
import { loadLocalizationFromDisk, planAndCommitLocalization } from './localizationStorage';

export interface AgentLocalizationGetParams extends ConfigurationScopedParams {
  path: string;
}

export interface AgentLocalizationUpdateParams extends ConfigurationScopedParams {
  path: string;
  ifRev?: string;
  dryRun?: boolean;
  languageCode?: string;
  comment?: string;
  preserveUnknownLanguages?: boolean;
  entries?: readonly LocalizationEntryPatch[];
}

export interface AgentLocalizationGetResult {
  readonly path: string;
  readonly filePath: string;
  readonly rev: string;
  readonly model: LocalizationModel;
  readonly diagnostics: readonly LocalizationDiagnostic[];
}

export interface AgentLocalizationUpdateResult {
  readonly path: string;
  readonly filePath: string;
  readonly rev: string;
  readonly previousRev: string;
  readonly dryRun: boolean;
  readonly changed: boolean;
  readonly affectedFiles: readonly LocalizationAffectedFile[];
  readonly model: LocalizationModel;
  readonly diagnostics: readonly LocalizationDiagnostic[];
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function resolveLocalizationFilePath(configRoot: string, agentPath: string): string {
  const resolved = resolveAgentPath(configRoot, agentPath);
  if (resolved.nestedPath) {
    throw new Error(`Ожидается корневой путь <Тип>.<Имя>, получено: "${agentPath}".`);
  }
  if (resolved.rootTag === 'Configuration') {
    const cfgXml = path.join(configRoot, 'Configuration.xml');
    if (fs.existsSync(cfgXml)) {
      return cfgXml;
    }
    const cfgMdo = path.join(configRoot, 'src', 'Configuration', 'Configuration.mdo');
    return fs.existsSync(cfgMdo) ? cfgMdo : cfgXml;
  }
  if (fs.existsSync(resolved.filePath)) {
    return resolved.filePath;
  }
  const folderName = path.basename(path.dirname(resolved.filePath));
  const mdoCandidates = [
    path.join(configRoot, 'src', folderName, resolved.objectName, `${resolved.objectName}.mdo`),
    path.join(configRoot, 'src', folderName, resolved.objectName, `${resolved.rootTag}.mdo`),
  ];
  return mdoCandidates.find((c) => fs.existsSync(c)) ?? resolved.filePath;
}

/** Reads multilingual entries and diagnostics for any 1C metadata object (including `Language.*` and `Configuration.*`). */
export async function getLocalizationForAgent(
  configRoot: string,
  params: AgentLocalizationGetParams,
): Promise<AgentResult<AgentLocalizationGetResult>> {
  try {
    const filePath = resolveLocalizationFilePath(configRoot, params.path);
    if (!fs.existsSync(filePath)) {
      return { success: false, code: 'NOT_FOUND', error: `Файл объекта не найден: ${filePath}` };
    }
    const snapshot = loadLocalizationFromDisk(filePath);
    return {
      success: true,
      data: {
        path: params.path,
        filePath,
        rev: snapshot.rev,
        model: snapshot.model,
        diagnostics: validateLocalizationModel(snapshot.model),
      },
    };
  } catch (err) {
    return { success: false, code: 'INVALID_ARGUMENTS', error: formatError(err) };
  }
}

/** Partially updates localized entries losslessly via `ConfigurationMutationEngine`, preserving unknown languages by default. */
export async function updateLocalizationForAgent(
  configRoot: string,
  params: AgentLocalizationUpdateParams,
): Promise<AgentResult<AgentLocalizationUpdateResult>> {
  try {
    const filePath = resolveLocalizationFilePath(configRoot, params.path);
    if (!fs.existsSync(filePath)) {
      return { success: false, code: 'NOT_FOUND', error: `Файл объекта не найден: ${filePath}` };
    }
    const current = loadLocalizationFromDisk(filePath);
    if (current.model.mode === 'readonly') {
      return { success: false, code: 'READONLY_TARGET', error: current.model.readonlyReason ?? 'Объект открыт только для чтения.' };
    }
    if (params.ifRev !== undefined && params.ifRev !== current.rev) {
      return { success: false, code: 'CONFLICT', error: `Конфликт ревизии локализации: ожидалась ${params.ifRev}, текущая ${current.rev}.` };
    }

    const preserveUnknown = params.preserveUnknownLanguages ?? true;
    const patchByKey = new Map<string, readonly { lang: string; content: string }[]>();
    for (const p of params.entries ?? []) {
      if (!current.model.entries.some((e) => e.key === p.key)) {
        return {
          success: false,
          code: 'INVALID_ARGUMENTS',
          error: `Слот локализации "${p.key}" не найден в ${params.path}.`,
        };
      }
      patchByKey.set(p.key, p.values);
    }

    const nextModel: LocalizationModel = {
      ...current.model,
      preserveUnknownLanguages: preserveUnknown,
      ...(params.comment !== undefined ? { comment: params.comment } : {}),
      ...(params.languageCode !== undefined && current.model.objectTag === 'Language'
        ? { languageCode: params.languageCode }
        : {}),
      entries: current.model.entries.map((entry) => {
        const patched = patchByKey.get(entry.key);
        return patched ? { ...entry, values: patched } : entry;
      }),
    };

    const diagnostics = validateLocalizationModel(nextModel);
    const blocking = diagnostics.find((d) => d.severity === 'error');
    if (blocking) {
      return {
        success: false,
        code: 'VALIDATION_ERROR',
        error: blocking.message,
        data: {
          path: params.path,
          filePath,
          rev: current.rev,
          previousRev: current.rev,
          dryRun: Boolean(params.dryRun),
          changed: false,
          affectedFiles: [],
          model: nextModel,
          diagnostics,
        },
      };
    }

    const commit = await planAndCommitLocalization(filePath, nextModel, {
      kind: 'agent.localization.update',
      expectedRev: params.ifRev ?? current.rev,
      dryRun: params.dryRun,
      preserveUnknownLanguages: preserveUnknown,
    });
    return mapBundleCommitToAgentResult(commit, (model) => ({
      path: params.path,
      filePath,
      rev: commit.rev,
      previousRev: commit.previousRev,
      dryRun: Boolean(params.dryRun),
      changed: commit.changed,
      affectedFiles: commit.affectedFiles,
      model,
      diagnostics: validateLocalizationModel(model),
    }));
  } catch (err) {
    return { success: false, code: 'INTERNAL_ERROR', error: formatError(err) };
  }
}
