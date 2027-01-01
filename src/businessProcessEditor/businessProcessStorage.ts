import * as fs from 'fs';
import * as path from 'path';
import { hashContent } from '../services/configurationSession/atomicFileStorage';
import { getConfigurationMutationEngine } from '../services/configurationSession/ConfigurationMutationEngine';
import type { MutationPlan, MutationStep } from '../services/configurationSession/mutationPlan';
import type { BusinessProcessAffectedFile, BusinessProcessModel } from './businessProcessTypes';
import { serializeFlowchartDesignerXml } from './businessProcessFlowchartCodec';
import {
  parseBusinessProcessBundle,
  serializeBusinessProcessRootDesignerXml,
} from './businessProcessXmlCodec';

export interface BusinessProcessDiskSnapshot {
  readonly rootFilePath: string;
  readonly flowchartPath: string;
  readonly rootXml: string;
  readonly flowchartXml?: string;
  readonly rev: string;
  readonly model: BusinessProcessModel;
}

export interface BusinessProcessCommitOptions {
  readonly kind: string;
  readonly expectedRev?: string;
  readonly dryRun?: boolean;
  readonly session?: { readonly id: string; readonly generation: number };
}

export interface BusinessProcessCommitResult {
  readonly status: 'committed' | 'dryRun' | 'conflict' | 'error';
  readonly rev: string;
  readonly previousRev: string;
  readonly changed: boolean;
  readonly affectedFiles: readonly BusinessProcessAffectedFile[];
  readonly model?: BusinessProcessModel;
  readonly code?: string;
  readonly message?: string;
}

export function resolveBusinessProcessFlowchartPath(rootFilePath: string, bpName: string): string {
  const baseName = bpName || path.basename(rootFilePath, path.extname(rootFilePath));
  return path.join(path.dirname(rootFilePath), baseName, 'Ext', 'Flowchart.xml');
}

export function computeBusinessProcessRevision(rootXml: string, flowchartXml: string | undefined): string {
  return hashContent(`ROOT:${hashContent(rootXml)}\nFLOW:${flowchartXml !== undefined ? hashContent(flowchartXml) : 'MISSING'}`);
}

/** Loads a Designer or EDT BusinessProcess descriptor plus optional `Ext/Flowchart.xml`. */
export function loadBusinessProcessFromDisk(rootFilePath: string): BusinessProcessDiskSnapshot {
  const rootXml = fs.readFileSync(rootFilePath, 'utf8');
  const bpName = path.basename(rootFilePath, path.extname(rootFilePath));
  const flowchartPath = resolveBusinessProcessFlowchartPath(rootFilePath, bpName);
  const isMdo = rootFilePath.toLocaleLowerCase('en-US').endsWith('.mdo');
  const flowchartXml = !isMdo && fs.existsSync(flowchartPath)
    ? fs.readFileSync(flowchartPath, 'utf8')
    : undefined;
  const rev = computeBusinessProcessRevision(rootXml, flowchartXml);
  const model = parseBusinessProcessBundle(rootXml, flowchartXml, rootFilePath, flowchartPath);
  return { rootFilePath, flowchartPath, rootXml, flowchartXml, rev, model };
}

/** Atomically commits root BusinessProcess XML and `Ext/Flowchart.xml` via `MutationPlanExecutor`. */
export async function planAndCommitBusinessProcess(
  rootFilePath: string,
  nextModel: BusinessProcessModel,
  options: BusinessProcessCommitOptions,
): Promise<BusinessProcessCommitResult> {
  const current = loadBusinessProcessFromDisk(rootFilePath);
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
      message: `Конфликт ревизии бизнес-процесса: ожидалась ${options.expectedRev}, текущая ${current.rev}.`,
    };
  }

  const nextRootXml = serializeBusinessProcessRootDesignerXml(nextModel, current.rootXml);
  const shouldWriteFlowchart = current.flowchartXml !== undefined
    || nextModel.routePoints.length > 0
    || nextModel.links.length > 0;
  const nextFlowchartXml = shouldWriteFlowchart
    ? serializeFlowchartDesignerXml(nextModel.routePoints, nextModel.links, current.flowchartXml)
    : undefined;

  const affectedFiles: BusinessProcessAffectedFile[] = [];
  const steps: MutationStep[] = [];

  if (nextRootXml !== current.rootXml) {
    affectedFiles.push({ action: 'updated', filePath: rootFilePath });
    steps.push({
      type: 'writeFile',
      targetPath: rootFilePath,
      content: nextRootXml,
      encoding: 'utf8',
      expected: { state: 'file', hash: hashContent(current.rootXml) },
    });
  }

  if (nextFlowchartXml !== undefined && nextFlowchartXml !== current.flowchartXml) {
    if (current.flowchartXml === undefined) {
      steps.push({ type: 'ensureDirectory', targetPath: path.dirname(current.flowchartPath) });
      affectedFiles.push({ action: 'created', filePath: current.flowchartPath });
      steps.push({
        type: 'writeFile',
        targetPath: current.flowchartPath,
        content: nextFlowchartXml,
        encoding: 'utf8',
        expected: { state: 'missing' },
      });
    } else {
      affectedFiles.push({ action: 'updated', filePath: current.flowchartPath });
      steps.push({
        type: 'writeFile',
        targetPath: current.flowchartPath,
        content: nextFlowchartXml,
        encoding: 'utf8',
        expected: { state: 'file', hash: hashContent(current.flowchartXml) },
      });
    }
  }

  const nextRev = computeBusinessProcessRevision(nextRootXml, nextFlowchartXml);
  const changed = affectedFiles.length > 0;
  const parsedNext = parseBusinessProcessBundle(nextRootXml, nextFlowchartXml, rootFilePath, current.flowchartPath);

  if (options.dryRun) {
    return { status: 'dryRun', rev: nextRev, previousRev: current.rev, changed, affectedFiles, model: parsedNext };
  }
  if (!changed) {
    return { status: 'committed', rev: current.rev, previousRev: current.rev, changed: false, affectedFiles: [], model: parsedNext };
  }

  const snapshot: BusinessProcessDiskSnapshot = {
    rootFilePath,
    flowchartPath: current.flowchartPath,
    rootXml: nextRootXml,
    flowchartXml: nextFlowchartXml,
    rev: nextRev,
    model: parsedNext,
  };
  const plan: MutationPlan<BusinessProcessDiskSnapshot> = { kind: options.kind, steps, result: snapshot };
  const receipt = await getConfigurationMutationEngine().executePlan(
    rootFilePath,
    { kind: options.kind, resourcePath: rootFilePath, session: options.session },
    () => plan,
  );

  if (receipt.status === 'conflict') {
    return {
      status: 'conflict',
      code: receipt.code ?? 'PLAN_CONFLICT',
      rev: current.rev,
      previousRev: current.rev,
      changed: false,
      affectedFiles: [],
      message: receipt.message ?? 'Конфликт при сохранении бизнес-процесса.',
    };
  }
  if (receipt.status !== 'committed' || !receipt.result) {
    return {
      status: 'error',
      code: receipt.code ?? 'MUTATION_FAILED',
      rev: current.rev,
      previousRev: current.rev,
      changed: false,
      affectedFiles: [],
      message: receipt.message ?? 'Не удалось сохранить бизнес-процесс.',
    };
  }
  return { status: 'committed', rev: receipt.result.rev, previousRev: current.rev, changed: true, affectedFiles, model: receipt.result.model };
}
