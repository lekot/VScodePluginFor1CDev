import * as fs from 'fs';
import { hashContent } from '../services/configurationSession/atomicFileStorage';
import type { MutationStep } from '../services/configurationSession/mutationPlan';
import {
  executeBundleMutationPlan,
  type BundleCommitResult,
} from '../utils/serviceEditor/multiFileBundleHelper';
import type { TaskAffectedFile, TaskModel } from './taskTypes';
import { inspectTaskAddressingWorkspaceContext } from './taskWorkspaceContext';
import { parseTaskXml, serializeTaskDesignerXml } from './taskXmlCodec';

export interface TaskDiskSnapshot {
  readonly filePath: string;
  readonly xml: string;
  readonly rev: string;
  readonly model: TaskModel;
}

export interface TaskCommitOptions {
  readonly kind: string;
  readonly expectedRev?: string;
  readonly dryRun?: boolean;
  readonly session?: { readonly id: string; readonly generation: number };
}

export type TaskCommitResult = BundleCommitResult<TaskModel, TaskAffectedFile>;

/** Loads a Task Designer XML or EDT `.mdo` file along with workspace register/session-parameter context. */
export function loadTaskFromDisk(filePath: string): TaskDiskSnapshot {
  const xml = fs.readFileSync(filePath, 'utf8');
  const workspaceContext = inspectTaskAddressingWorkspaceContext(filePath);
  const rev = hashContent(xml);
  const model = parseTaskXml(xml, filePath, workspaceContext);
  return { filePath, xml, rev, model };
}

/** Atomically commits Task addressing changes via `ConfigurationMutationEngine.executePlan`. */
export async function planAndCommitTask(
  filePath: string,
  nextModel: TaskModel,
  options: TaskCommitOptions,
): Promise<TaskCommitResult> {
  const current = loadTaskFromDisk(filePath);
  if (current.model.mode === 'readonly') {
    return {
      status: 'error',
      code: 'READONLY_TARGET',
      rev: current.rev,
      previousRev: current.rev,
      changed: false,
      affectedFiles: [],
      message: current.model.readonlyReason ?? 'Формат EDT (.mdo) доступен только для чтения.',
    };
  }
  if (options.expectedRev !== undefined && options.expectedRev !== current.rev) {
    return {
      status: 'conflict',
      code: 'STALE_TARGET_REVISION',
      rev: current.rev,
      previousRev: current.rev,
      changed: false,
      affectedFiles: [],
      message: `Конфликт ревизии задачи: ожидалась ${options.expectedRev}, текущая ${current.rev}.`,
    };
  }

  const nextXml = serializeTaskDesignerXml(nextModel, current.xml);
  const nextRev = hashContent(nextXml);
  const parsedNext = parseTaskXml(nextXml, filePath, current.model.workspaceContext);
  const affectedFiles: TaskAffectedFile[] = [];
  const steps: MutationStep[] = [];
  if (nextXml !== current.xml) {
    affectedFiles.push({ action: 'updated', filePath });
    steps.push({
      type: 'writeFile',
      targetPath: filePath,
      content: nextXml,
      encoding: 'utf8',
      expected: { state: 'file', hash: current.rev },
    });
  }

  return executeBundleMutationPlan({
    rootFilePath: filePath,
    kind: options.kind,
    session: options.session,
    previousRev: current.rev,
    nextRev,
    dryRun: options.dryRun,
    affectedFiles,
    steps,
    snapshot: { filePath, xml: nextXml, rev: nextRev, model: parsedNext },
    conflictMessage: 'Конфликт при сохранении задачи.',
    errorMessage: 'Не удалось сохранить задачу.',
  });
}
