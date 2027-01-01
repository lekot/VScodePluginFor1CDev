import * as fs from 'fs';
import * as path from 'path';
import type { AgentResult, ConfigurationScopedParams } from '../agent/types';
import { resolveAgentPath } from '../agent/agentPathResolver';
import type { DesignerLocalizedTextEntry } from '../utils/xml/designerMetadataXmlHelpers';
import type {
  BusinessProcessAffectedFile,
  BusinessProcessDiagnostic,
  BusinessProcessHandlerInfo,
  BusinessProcessLink,
  BusinessProcessModel,
  BusinessProcessRoutePoint,
  BusinessProcessUnresolvedBranch,
} from './businessProcessTypes';
import { validateBusinessProcessModel } from './businessProcessValidator';
import { inspectBusinessProcessHandlers, resolveBusinessProcessModulePath } from './businessProcessModuleLink';
import { loadBusinessProcessFromDisk, planAndCommitBusinessProcess } from './businessProcessStorage';

export interface AgentBusinessProcessGetParams extends ConfigurationScopedParams {
  path: string;
}

export interface AgentBusinessProcessUpdateParams extends ConfigurationScopedParams {
  path: string;
  ifRev?: string;
  dryRun?: boolean;
  synonyms?: readonly DesignerLocalizedTextEntry[];
  comment?: string;
  taskRef?: string;
  createTaskInPrivilegedMode?: boolean;
  routePoints?: readonly BusinessProcessRoutePoint[];
  links?: readonly BusinessProcessLink[];
}

export interface AgentBusinessProcessGetResult {
  readonly path: string;
  readonly filePath: string;
  readonly flowchartPath: string;
  readonly rev: string;
  readonly model: BusinessProcessModel;
  readonly handlers: Readonly<Record<string, BusinessProcessHandlerInfo>>;
  readonly unresolvedBranches: readonly BusinessProcessUnresolvedBranch[];
  readonly diagnostics: readonly BusinessProcessDiagnostic[];
}

export interface AgentBusinessProcessUpdateResult {
  readonly path: string;
  readonly filePath: string;
  readonly flowchartPath: string;
  readonly rev: string;
  readonly previousRev: string;
  readonly dryRun: boolean;
  readonly changed: boolean;
  readonly affectedFiles: readonly BusinessProcessAffectedFile[];
  readonly model: BusinessProcessModel;
  readonly unresolvedBranches: readonly BusinessProcessUnresolvedBranch[];
  readonly diagnostics: readonly BusinessProcessDiagnostic[];
}

function resolveBpFilePath(configRoot: string, agentPath: string): { filePath: string; objectName: string } {
  const resolved = resolveAgentPath(configRoot, agentPath);
  if (resolved.nestedPath || resolved.rootTag !== 'BusinessProcess') {
    throw new Error(`Ожидается корневой путь BusinessProcess.<Имя>, получено: "${agentPath}".`);
  }
  if (fs.existsSync(resolved.filePath)) {
    return { filePath: resolved.filePath, objectName: resolved.objectName };
  }
  const mdoCandidates = [
    path.join(configRoot, 'src', 'BusinessProcesses', resolved.objectName, `${resolved.objectName}.mdo`),
    path.join(configRoot, 'src', 'BusinessProcesses', resolved.objectName, 'BusinessProcess.mdo'),
  ];
  const mdoPath = mdoCandidates.find((candidate) => fs.existsSync(candidate));
  return { filePath: mdoPath ?? resolved.filePath, objectName: resolved.objectName };
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Reads a BusinessProcess descriptor, route map, BSL handlers, unresolved branches, and diagnostics. */
export async function getBusinessProcessForAgent(
  configRoot: string,
  params: AgentBusinessProcessGetParams,
): Promise<AgentResult<AgentBusinessProcessGetResult>> {
  try {
    const target = resolveBpFilePath(configRoot, params.path);
    if (!fs.existsSync(target.filePath)) {
      return { success: false, code: 'NOT_FOUND', error: `Файл бизнес-процесса не найден: ${target.filePath}` };
    }
    const snapshot = loadBusinessProcessFromDisk(target.filePath);
    const modulePath = resolveBusinessProcessModulePath(target.filePath, snapshot.model.name || target.objectName);
    const handlerMap = inspectBusinessProcessHandlers(modulePath);
    return {
      success: true,
      data: {
        path: params.path,
        filePath: target.filePath,
        flowchartPath: snapshot.flowchartPath,
        rev: snapshot.rev,
        model: snapshot.model,
        handlers: Object.fromEntries(handlerMap.entries()),
        unresolvedBranches: snapshot.model.unresolvedBranches,
        diagnostics: validateBusinessProcessModel(snapshot.model, new Set(handlerMap.keys())),
      },
    };
  } catch (err) {
    return { success: false, code: 'INVALID_ARGUMENTS', error: formatError(err) };
  }
}

/** Atomically updates BusinessProcess root properties and `Ext/Flowchart.xml` via `MutationPlanExecutor`. */
export async function updateBusinessProcessForAgent(
  configRoot: string,
  params: AgentBusinessProcessUpdateParams,
): Promise<AgentResult<AgentBusinessProcessUpdateResult>> {
  try {
    const target = resolveBpFilePath(configRoot, params.path);
    if (!fs.existsSync(target.filePath)) {
      return { success: false, code: 'NOT_FOUND', error: `Файл бизнес-процесса не найден: ${target.filePath}` };
    }
    const current = loadBusinessProcessFromDisk(target.filePath);
    if (current.model.mode === 'readonly') {
      return {
        success: false,
        code: 'READONLY_TARGET',
        error: current.model.readonlyReason ?? 'Бизнес-процесс открыт только для чтения.',
      };
    }
    if (params.ifRev !== undefined && params.ifRev !== current.rev) {
      return {
        success: false,
        code: 'CONFLICT',
        error: `Конфликт ревизии бизнес-процесса: ожидалась ${params.ifRev}, текущая ${current.rev}.`,
      };
    }
    const nextModel: BusinessProcessModel = {
      ...current.model,
      ...(params.synonyms !== undefined ? { synonyms: params.synonyms } : {}),
      ...(params.comment !== undefined ? { comment: params.comment } : {}),
      ...(params.taskRef !== undefined ? { taskRef: params.taskRef } : {}),
      ...(params.createTaskInPrivilegedMode !== undefined
        ? { createTaskInPrivilegedMode: params.createTaskInPrivilegedMode }
        : {}),
      ...(params.routePoints !== undefined ? { routePoints: params.routePoints } : {}),
      ...(params.links !== undefined ? { links: params.links } : {}),
    };
    const modulePath = resolveBusinessProcessModulePath(target.filePath, nextModel.name || target.objectName);
    const handlerKeys = new Set(inspectBusinessProcessHandlers(modulePath).keys());
    const diagnostics = validateBusinessProcessModel(nextModel, handlerKeys);
    const blocking = diagnostics.find((d) => d.severity === 'error');
    if (blocking) {
      return {
        success: false,
        code: 'VALIDATION_ERROR',
        error: blocking.message,
        data: {
          path: params.path,
          filePath: target.filePath,
          flowchartPath: current.flowchartPath,
          rev: current.rev,
          previousRev: current.rev,
          dryRun: Boolean(params.dryRun),
          changed: false,
          affectedFiles: [],
          model: nextModel,
          unresolvedBranches: nextModel.unresolvedBranches,
          diagnostics,
        },
      };
    }
    const commit = await planAndCommitBusinessProcess(target.filePath, nextModel, {
      kind: 'agent.businessProcess.update',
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
        flowchartPath: current.flowchartPath,
        rev: commit.rev,
        previousRev: commit.previousRev,
        dryRun: Boolean(params.dryRun),
        changed: commit.changed,
        affectedFiles: commit.affectedFiles,
        model: commit.model,
        unresolvedBranches: commit.model.unresolvedBranches,
        diagnostics: validateBusinessProcessModel(commit.model, handlerKeys),
      },
    };
  } catch (err) {
    return { success: false, code: 'INTERNAL_ERROR', error: formatError(err) };
  }
}
