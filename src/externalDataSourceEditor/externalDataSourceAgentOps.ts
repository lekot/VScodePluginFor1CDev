import * as fs from 'fs';
import * as path from 'path';
import type { AgentResult, ConfigurationScopedParams } from '../agent/types';
import { resolveAgentPath } from '../agent/agentPathResolver';
import type { DesignerLocalizedTextEntry } from '../utils/xml/designerMetadataXmlHelpers';
import type {
  EdsDataLockMode,
  ExternalDataSourceAffectedFile,
  ExternalDataSourceDiagnostic,
  ExternalDataSourceFormatMapping,
  ExternalDataSourceFunctionModel,
  ExternalDataSourceModel,
  ExternalDataSourceTableModel,
} from './externalDataSourceTypes';
import { validateExternalDataSourceModel } from './externalDataSourceValidator';
import { loadExternalDataSourceFromDisk, planAndCommitExternalDataSource } from './externalDataSourceStorage';

export interface AgentExternalDataSourceGetParams extends ConfigurationScopedParams {
  path: string;
}

export interface AgentExternalDataSourceUpdateParams extends ConfigurationScopedParams {
  path: string;
  ifRev?: string;
  dryRun?: boolean;
  synonyms?: readonly DesignerLocalizedTextEntry[];
  comment?: string;
  dataLockControlMode?: EdsDataLockMode;
  tables?: readonly ExternalDataSourceTableModel[];
  functions?: readonly ExternalDataSourceFunctionModel[];
}

export interface AgentExternalDataSourceGetResult {
  readonly path: string;
  readonly filePath: string;
  readonly rev: string;
  readonly model: ExternalDataSourceModel;
  readonly formatMapping: ExternalDataSourceFormatMapping;
  readonly diagnostics: readonly ExternalDataSourceDiagnostic[];
}

export interface AgentExternalDataSourceUpdateResult {
  readonly path: string;
  readonly filePath: string;
  readonly rev: string;
  readonly previousRev: string;
  readonly dryRun: boolean;
  readonly changed: boolean;
  readonly affectedFiles: readonly ExternalDataSourceAffectedFile[];
  readonly model: ExternalDataSourceModel;
  readonly formatMapping: ExternalDataSourceFormatMapping;
  readonly diagnostics: readonly ExternalDataSourceDiagnostic[];
}

function resolveEdsFilePath(configRoot: string, agentPath: string): { filePath: string; objectName: string } {
  const resolved = resolveAgentPath(configRoot, agentPath);
  if (resolved.nestedPath || resolved.rootTag !== 'ExternalDataSource') {
    throw new Error(`Ожидается корневой путь ExternalDataSource.<Имя>, получено: "${agentPath}".`);
  }
  if (fs.existsSync(resolved.filePath)) {
    return { filePath: resolved.filePath, objectName: resolved.objectName };
  }
  const mdoCandidates = [
    path.join(configRoot, 'src', 'ExternalDataSources', resolved.objectName, `${resolved.objectName}.mdo`),
    path.join(configRoot, 'src', 'ExternalDataSources', resolved.objectName, 'ExternalDataSource.mdo'),
  ];
  const mdoPath = mdoCandidates.find((candidate) => fs.existsSync(candidate));
  return { filePath: mdoPath ?? resolved.filePath, objectName: resolved.objectName };
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Reads an ExternalDataSource bundle with Designer↔EDT mapping, unrepresentable items, and diagnostics. */
export async function getExternalDataSourceForAgent(
  configRoot: string,
  params: AgentExternalDataSourceGetParams,
): Promise<AgentResult<AgentExternalDataSourceGetResult>> {
  try {
    const target = resolveEdsFilePath(configRoot, params.path);
    if (!fs.existsSync(target.filePath)) {
      return { success: false, code: 'NOT_FOUND', error: `Файл внешнего источника данных не найден: ${target.filePath}` };
    }
    const snapshot = loadExternalDataSourceFromDisk(target.filePath);
    return {
      success: true,
      data: {
        path: params.path,
        filePath: target.filePath,
        rev: snapshot.rev,
        model: snapshot.model,
        formatMapping: snapshot.model.formatMapping,
        diagnostics: validateExternalDataSourceModel(snapshot.model),
      },
    };
  } catch (err) {
    return { success: false, code: 'INVALID_ARGUMENTS', error: formatError(err) };
  }
}

/** Updates an ExternalDataSource bundle atomically across root + Tables/*.xml via MutationPlanExecutor. */
export async function updateExternalDataSourceForAgent(
  configRoot: string,
  params: AgentExternalDataSourceUpdateParams,
): Promise<AgentResult<AgentExternalDataSourceUpdateResult>> {
  try {
    const target = resolveEdsFilePath(configRoot, params.path);
    if (!fs.existsSync(target.filePath)) {
      return { success: false, code: 'NOT_FOUND', error: `Файл внешнего источника данных не найден: ${target.filePath}` };
    }
    const current = loadExternalDataSourceFromDisk(target.filePath);
    if (current.model.mode === 'readonly') {
      return {
        success: false,
        code: 'READONLY_TARGET',
        error: current.model.readonlyReason ?? 'Внешний источник данных открыт только для чтения.',
      };
    }
    if (params.ifRev !== undefined && params.ifRev !== current.rev) {
      return {
        success: false,
        code: 'CONFLICT',
        error: `Конфликт ревизии внешнего источника данных: ожидалась ${params.ifRev}, текущая ${current.rev}.`,
      };
    }
    const nextModel: ExternalDataSourceModel = {
      ...current.model,
      ...(params.synonyms !== undefined ? { synonyms: params.synonyms } : {}),
      ...(params.comment !== undefined ? { comment: params.comment } : {}),
      ...(params.dataLockControlMode !== undefined ? { dataLockControlMode: params.dataLockControlMode } : {}),
      ...(params.tables !== undefined ? { tables: params.tables } : {}),
      ...(params.functions !== undefined ? { functions: params.functions } : {}),
    };
    const diagnostics = validateExternalDataSourceModel(nextModel);
    const blocking = diagnostics.find((d) => d.severity === 'error');
    if (blocking) {
      return {
        success: false,
        code: 'VALIDATION_ERROR',
        error: blocking.message,
        data: {
          path: params.path,
          filePath: target.filePath,
          rev: current.rev,
          previousRev: current.rev,
          dryRun: Boolean(params.dryRun),
          changed: false,
          affectedFiles: [],
          model: nextModel,
          formatMapping: nextModel.formatMapping,
          diagnostics,
        },
      };
    }

    const commit = await planAndCommitExternalDataSource(target.filePath, nextModel, {
      kind: 'agent.externalDataSource.update',
      expectedRev: params.ifRev ?? current.rev,
      dryRun: params.dryRun,
    });
    if (commit.status === 'conflict') {
      return { success: false, code: 'CONFLICT', error: commit.message ?? 'Конфликт сохранения.' };
    }
    if (commit.status === 'error' || !commit.model) {
      return { success: false, code: 'INTERNAL_ERROR', error: commit.message ?? 'Ошибка сохранения.' };
    }
    return {
      success: true,
      data: {
        path: params.path,
        filePath: target.filePath,
        rev: commit.rev,
        previousRev: commit.previousRev,
        dryRun: Boolean(params.dryRun),
        changed: commit.changed,
        affectedFiles: commit.affectedFiles,
        model: commit.model,
        formatMapping: commit.model.formatMapping,
        diagnostics: validateExternalDataSourceModel(commit.model),
      },
    };
  } catch (err) {
    return { success: false, code: 'INTERNAL_ERROR', error: formatError(err) };
  }
}
