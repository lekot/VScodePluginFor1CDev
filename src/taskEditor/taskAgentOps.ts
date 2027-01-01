import * as fs from 'fs';
import type { AgentResult, ConfigurationScopedParams } from '../agent/types';
import type { DesignerLocalizedTextEntry } from '../utils/xml/designerMetadataXmlHelpers';
import {
  mapBundleCommitToAgentResult,
  resolveMetadataBundleFilePath,
} from '../utils/serviceEditor/multiFileBundleHelper';
import type {
  TaskAddressingAttributeModel,
  TaskAffectedFile,
  TaskAutoPrefix,
  TaskDiagnostic,
  TaskModel,
} from './taskTypes';
import { validateTaskModel } from './taskValidator';
import { loadTaskFromDisk, planAndCommitTask } from './taskStorage';

export interface AgentTaskGetParams extends ConfigurationScopedParams {
  path: string;
}

export interface AgentTaskUpdateParams extends ConfigurationScopedParams {
  path: string;
  ifRev?: string;
  dryRun?: boolean;
  synonyms?: readonly DesignerLocalizedTextEntry[];
  comment?: string;
  addressing?: string;
  mainAddressingAttribute?: string;
  currentPerformer?: string;
  taskNumberAutoPrefix?: TaskAutoPrefix;
  addressingAttributes?: readonly TaskAddressingAttributeModel[];
}

export interface AgentTaskGetResult {
  readonly path: string;
  readonly filePath: string;
  readonly rev: string;
  readonly model: TaskModel;
  readonly diagnostics: readonly TaskDiagnostic[];
}

export interface AgentTaskUpdateResult {
  readonly path: string;
  readonly filePath: string;
  readonly rev: string;
  readonly previousRev: string;
  readonly dryRun: boolean;
  readonly changed: boolean;
  readonly affectedFiles: readonly TaskAffectedFile[];
  readonly model: TaskModel;
  readonly diagnostics: readonly TaskDiagnostic[];
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Reads a Task addressing model, workspace context, and platform validation diagnostics. */
export async function getTaskForAgent(
  configRoot: string,
  params: AgentTaskGetParams,
): Promise<AgentResult<AgentTaskGetResult>> {
  try {
    const target = resolveMetadataBundleFilePath(configRoot, params.path, 'Task', 'Tasks', 'Task.mdo');
    if (!fs.existsSync(target.filePath)) {
      return { success: false, code: 'NOT_FOUND', error: `Файл задачи не найден: ${target.filePath}` };
    }
    const snapshot = loadTaskFromDisk(target.filePath);
    return {
      success: true,
      data: {
        path: params.path,
        filePath: target.filePath,
        rev: snapshot.rev,
        model: snapshot.model,
        diagnostics: validateTaskModel(snapshot.model),
      },
    };
  } catch (err) {
    return { success: false, code: 'INVALID_ARGUMENTS', error: formatError(err) };
  }
}

/** Updates Task addressing rules losslessly via `ConfigurationMutationEngine` with CAS/dryRun support. */
export async function updateTaskForAgent(
  configRoot: string,
  params: AgentTaskUpdateParams,
): Promise<AgentResult<AgentTaskUpdateResult>> {
  try {
    const target = resolveMetadataBundleFilePath(configRoot, params.path, 'Task', 'Tasks', 'Task.mdo');
    if (!fs.existsSync(target.filePath)) {
      return { success: false, code: 'NOT_FOUND', error: `Файл задачи не найден: ${target.filePath}` };
    }
    const current = loadTaskFromDisk(target.filePath);
    if (current.model.mode === 'readonly') {
      return { success: false, code: 'READONLY_TARGET', error: current.model.readonlyReason ?? 'Задача открыта только для чтения.' };
    }
    if (params.ifRev !== undefined && params.ifRev !== current.rev) {
      return { success: false, code: 'CONFLICT', error: `Конфликт ревизии задачи: ожидалась ${params.ifRev}, текущая ${current.rev}.` };
    }
    const nextModel: TaskModel = {
      ...current.model,
      ...(params.synonyms !== undefined ? { synonyms: params.synonyms } : {}),
      ...(params.comment !== undefined ? { comment: params.comment } : {}),
      ...(params.addressing !== undefined ? { addressing: params.addressing } : {}),
      ...(params.mainAddressingAttribute !== undefined ? { mainAddressingAttribute: params.mainAddressingAttribute } : {}),
      ...(params.currentPerformer !== undefined ? { currentPerformer: params.currentPerformer } : {}),
      ...(params.taskNumberAutoPrefix !== undefined ? { taskNumberAutoPrefix: params.taskNumberAutoPrefix } : {}),
      ...(params.addressingAttributes !== undefined ? { addressingAttributes: params.addressingAttributes } : {}),
    };
    const diagnostics = validateTaskModel(nextModel);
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
          diagnostics,
        },
      };
    }
    const commit = await planAndCommitTask(target.filePath, nextModel, {
      kind: 'agent.task.update',
      expectedRev: params.ifRev ?? current.rev,
      dryRun: params.dryRun,
    });
    return mapBundleCommitToAgentResult(commit, (model) => ({
      path: params.path,
      filePath: target.filePath,
      rev: commit.rev,
      previousRev: commit.previousRev,
      dryRun: Boolean(params.dryRun),
      changed: commit.changed,
      affectedFiles: commit.affectedFiles,
      model,
      diagnostics: validateTaskModel(model),
    }));
  } catch (err) {
    return { success: false, code: 'INTERNAL_ERROR', error: formatError(err) };
  }
}
