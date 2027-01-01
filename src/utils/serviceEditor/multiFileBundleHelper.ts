import * as fs from 'fs';
import * as path from 'path';
import type { AgentResult } from '../../agent/types';
import { resolveAgentPath } from '../../agent/agentPathResolver';
import { getConfigurationMutationEngine } from '../../services/configurationSession/ConfigurationMutationEngine';
import type { MutationPlan, MutationStep } from '../../services/configurationSession/mutationPlan';

export interface BundleCommitResult<TModel, TAffected> {
  readonly status: 'committed' | 'dryRun' | 'conflict' | 'error';
  readonly rev: string;
  readonly previousRev: string;
  readonly changed: boolean;
  readonly affectedFiles: readonly TAffected[];
  readonly model?: TModel;
  readonly code?: string;
  readonly message?: string;
}

/** Resolves a Designer XML metadata descriptor or its EDT `.mdo` fallback for a root object tag. */
export function resolveMetadataBundleFilePath(
  configRoot: string,
  agentPath: string,
  rootTag: string,
  folderName: string,
  mdoBasename: string,
): { filePath: string; objectName: string } {
  const resolved = resolveAgentPath(configRoot, agentPath);
  if (resolved.nestedPath || resolved.rootTag !== rootTag) {
    throw new Error(`Ожидается корневой путь ${rootTag}.<Имя>, получено: "${agentPath}".`);
  }
  if (fs.existsSync(resolved.filePath)) {
    return { filePath: resolved.filePath, objectName: resolved.objectName };
  }
  const mdoCandidates = [
    path.join(configRoot, 'src', folderName, resolved.objectName, `${resolved.objectName}.mdo`),
    path.join(configRoot, 'src', folderName, resolved.objectName, mdoBasename),
  ];
  const mdoPath = mdoCandidates.find((candidate) => fs.existsSync(candidate));
  return { filePath: mdoPath ?? resolved.filePath, objectName: resolved.objectName };
}

/** Executes a prepared multi-file `MutationPlan` via `ConfigurationMutationEngine` and normalizes outcome. */
export async function executeBundleMutationPlan<
  TSnapshot extends { readonly rev: string; readonly model: TModel },
  TModel,
  TAffected,
>(args: {
  readonly rootFilePath: string;
  readonly kind: string;
  readonly session?: { readonly id: string; readonly generation: number };
  readonly previousRev: string;
  readonly nextRev: string;
  readonly dryRun?: boolean;
  readonly affectedFiles: readonly TAffected[];
  readonly steps: readonly MutationStep[];
  readonly snapshot: TSnapshot;
  readonly conflictMessage: string;
  readonly errorMessage: string;
}): Promise<BundleCommitResult<TModel, TAffected>> {
  const changed = args.affectedFiles.length > 0;
  if (args.dryRun) {
    return {
      status: 'dryRun',
      rev: args.nextRev,
      previousRev: args.previousRev,
      changed,
      affectedFiles: args.affectedFiles,
      model: args.snapshot.model,
    };
  }
  if (!changed) {
    return {
      status: 'committed',
      rev: args.previousRev,
      previousRev: args.previousRev,
      changed: false,
      affectedFiles: [],
      model: args.snapshot.model,
    };
  }
  const plan: MutationPlan<TSnapshot> = { kind: args.kind, steps: args.steps, result: args.snapshot };
  const receipt = await getConfigurationMutationEngine().executePlan(
    args.rootFilePath,
    { kind: args.kind, resourcePath: args.rootFilePath, session: args.session },
    () => plan,
  );
  if (receipt.status === 'conflict') {
    return {
      status: 'conflict',
      code: receipt.code ?? 'PLAN_CONFLICT',
      rev: args.previousRev,
      previousRev: args.previousRev,
      changed: false,
      affectedFiles: [],
      message: receipt.message ?? args.conflictMessage,
    };
  }
  if (receipt.status !== 'committed' || !receipt.result) {
    return {
      status: 'error',
      code: receipt.code ?? 'MUTATION_FAILED',
      rev: args.previousRev,
      previousRev: args.previousRev,
      changed: false,
      affectedFiles: [],
      message: receipt.message ?? args.errorMessage,
    };
  }
  return {
    status: 'committed',
    rev: receipt.result.rev,
    previousRev: args.previousRev,
    changed: true,
    affectedFiles: args.affectedFiles,
    model: receipt.result.model,
  };
}

/** Projects a bundle commit result into a typed `AgentResult`, returning error codes on conflict/failure. */
export function mapBundleCommitToAgentResult<TModel, TAffected, TResult>(
  commit: BundleCommitResult<TModel, TAffected>,
  buildSuccess: (model: TModel) => TResult,
): AgentResult<TResult> {
  if (commit.status === 'conflict') {
    return { success: false, code: 'CONFLICT', error: commit.message ?? 'Конфликт сохранения.' };
  }
  if (commit.status === 'error' || !commit.model) {
    return { success: false, code: 'INTERNAL_ERROR', error: commit.message ?? 'Ошибка сохранения.' };
  }
  return { success: true, data: buildSuccess(commit.model) };
}
