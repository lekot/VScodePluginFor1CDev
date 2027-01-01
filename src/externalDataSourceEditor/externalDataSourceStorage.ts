import * as fs from 'fs';
import * as path from 'path';
import { hashContent } from '../services/configurationSession/atomicFileStorage';
import { getConfigurationMutationEngine } from '../services/configurationSession/ConfigurationMutationEngine';
import type { MutationPlan, MutationStep } from '../services/configurationSession/mutationPlan';
import type {
  ExternalDataSourceAffectedFile,
  ExternalDataSourceModel,
} from './externalDataSourceTypes';
import {
  extractDesignerExternalDataSourceTableNames,
  parseExternalDataSourceBundle,
  serializeExternalDataSourceRootDesignerXml,
  serializeExternalDataSourceTableDesignerXml,
} from './externalDataSourceXmlCodec';

export interface ExternalDataSourceDiskSnapshot {
  readonly rootFilePath: string;
  readonly rootXml: string;
  readonly tableXmlByName: ReadonlyMap<string, string>;
  readonly tableFilePaths: ReadonlyMap<string, string>;
  readonly rev: string;
  readonly model: ExternalDataSourceModel;
}

export interface ExternalDataSourceCommitOptions {
  readonly kind: string;
  readonly expectedRev?: string;
  readonly dryRun?: boolean;
  readonly session?: { readonly id: string; readonly generation: number };
}

export interface ExternalDataSourceCommitResult {
  readonly status: 'committed' | 'dryRun' | 'conflict' | 'error';
  readonly rev: string;
  readonly previousRev: string;
  readonly changed: boolean;
  readonly affectedFiles: readonly ExternalDataSourceAffectedFile[];
  readonly model?: ExternalDataSourceModel;
  readonly code?: string;
  readonly message?: string;
}

export function resolveExternalDataSourceTablesDir(rootFilePath: string, sourceName: string): string {
  return path.join(path.dirname(rootFilePath), sourceName, 'Tables');
}

export function resolveExternalDataSourceTableFilePath(
  rootFilePath: string,
  sourceName: string,
  tableName: string,
): string {
  const tablesDir = path.resolve(resolveExternalDataSourceTablesDir(rootFilePath, sourceName));
  const candidate = path.resolve(tablesDir, `${tableName}.xml`);
  const rel = path.relative(tablesDir, candidate);
  if (path.isAbsolute(rel) || rel === '..' || rel.startsWith(`..${path.sep}`) || rel.includes(path.sep)) {
    throw new Error(`Небезопасное имя таблицы внешнего источника данных: "${tableName}".`);
  }
  return candidate;
}

/** Computes a deterministic composite revision hash across the root XML and all table XML files. */
export function computeExternalDataSourceRevision(
  rootXml: string,
  tableXmlByName: ReadonlyMap<string, string>,
): string {
  const parts: string[] = [`ROOT:${hashContent(rootXml)}`];
  const sortedNames = [...tableXmlByName.keys()].sort((a, b) => a.localeCompare(b));
  for (const name of sortedNames) {
    parts.push(`TABLE:${name}:${hashContent(tableXmlByName.get(name)!)}`);
  }
  return hashContent(parts.join('\n'));
}

/** Loads a Designer or EDT ExternalDataSource bundle and its table XML files from disk. */
export function loadExternalDataSourceFromDisk(rootFilePath: string): ExternalDataSourceDiskSnapshot {
  const rootXml = fs.readFileSync(rootFilePath, 'utf8');
  const tableXmlByName = new Map<string, string>();
  const tableFilePaths = new Map<string, string>();
  const isMdo = rootFilePath.toLocaleLowerCase('en-US').endsWith('.mdo');
  const sourceName = path.basename(rootFilePath, path.extname(rootFilePath));

  if (!isMdo) {
    let tableNames: string[] = [];
    try {
      tableNames = extractDesignerExternalDataSourceTableNames(rootXml);
    } catch {
      tableNames = [];
    }
    for (const tableName of tableNames) {
      let tablePath: string;
      try {
        tablePath = resolveExternalDataSourceTableFilePath(rootFilePath, sourceName, tableName);
      } catch {
        continue;
      }
      tableFilePaths.set(tableName, tablePath);
      if (fs.existsSync(tablePath)) {
        tableXmlByName.set(tableName, fs.readFileSync(tablePath, 'utf8'));
      }
    }
  }

  const rev = computeExternalDataSourceRevision(rootXml, tableXmlByName);
  const model = parseExternalDataSourceBundle(rootXml, tableXmlByName, rootFilePath, tableFilePaths);
  return { rootFilePath, rootXml, tableXmlByName, tableFilePaths, rev, model };
}

/** Commits a multi-file ExternalDataSource edit atomically via ConfigurationMutationEngine.executePlan. */
export async function planAndCommitExternalDataSource(
  rootFilePath: string,
  nextModel: ExternalDataSourceModel,
  options: ExternalDataSourceCommitOptions,
): Promise<ExternalDataSourceCommitResult> {
  const current = loadExternalDataSourceFromDisk(rootFilePath);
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
      message: `Конфликт ревизии внешнего источника данных: ожидалась ${options.expectedRev}, текущая ${current.rev}.`,
    };
  }

  const sourceName = nextModel.name || current.model.name;
  const nextRootXml = serializeExternalDataSourceRootDesignerXml(nextModel, current.rootXml);
  const nextTableXmlByName = new Map<string, string>();
  const nextTableFilePaths = new Map<string, string>();
  const affectedFiles: ExternalDataSourceAffectedFile[] = [];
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

  const tablesDir = resolveExternalDataSourceTablesDir(rootFilePath, sourceName);
  let ensuredTablesDir = false;

  for (const table of nextModel.tables) {
    const tablePath = resolveExternalDataSourceTableFilePath(rootFilePath, sourceName, table.name);
    nextTableFilePaths.set(table.name, tablePath);
    const existingXml = current.tableXmlByName.get(table.name);
    if (table.missingFile && existingXml === undefined) {
      continue;
    }
    const nextTableXml = serializeExternalDataSourceTableDesignerXml(sourceName, table, existingXml);
    nextTableXmlByName.set(table.name, nextTableXml);

    if (existingXml === undefined) {
      if (!ensuredTablesDir) {
        steps.push({ type: 'ensureDirectory', targetPath: tablesDir });
        ensuredTablesDir = true;
      }
      affectedFiles.push({ action: 'created', filePath: tablePath });
      steps.push({
        type: 'writeFile',
        targetPath: tablePath,
        content: nextTableXml,
        encoding: 'utf8',
        expected: { state: 'missing' },
      });
    } else if (nextTableXml !== existingXml) {
      affectedFiles.push({ action: 'updated', filePath: tablePath });
      steps.push({
        type: 'writeFile',
        targetPath: tablePath,
        content: nextTableXml,
        encoding: 'utf8',
        expected: { state: 'file', hash: hashContent(existingXml) },
      });
    }
  }

  const nextNames = new Set(nextModel.tables.map((t) => t.name));
  for (const [oldName, oldXml] of current.tableXmlByName.entries()) {
    if (!nextNames.has(oldName)) {
      const oldPath = current.tableFilePaths.get(oldName)
        ?? resolveExternalDataSourceTableFilePath(rootFilePath, current.model.name, oldName);
      affectedFiles.push({ action: 'deleted', filePath: oldPath });
      steps.push({
        type: 'deletePath',
        targetPath: oldPath,
        expected: { state: 'file', hash: hashContent(oldXml) },
      });
    }
  }

  const nextRev = computeExternalDataSourceRevision(nextRootXml, nextTableXmlByName);
  const changed = affectedFiles.length > 0;
  const parsedNext = parseExternalDataSourceBundle(nextRootXml, nextTableXmlByName, rootFilePath, nextTableFilePaths);

  if (options.dryRun) {
    return {
      status: 'dryRun',
      rev: nextRev,
      previousRev: current.rev,
      changed,
      affectedFiles,
      model: parsedNext,
    };
  }

  if (!changed) {
    return {
      status: 'committed',
      rev: current.rev,
      previousRev: current.rev,
      changed: false,
      affectedFiles: [],
      model: parsedNext,
    };
  }

  const snapshot: ExternalDataSourceDiskSnapshot = {
    rootFilePath,
    rootXml: nextRootXml,
    tableXmlByName: nextTableXmlByName,
    tableFilePaths: nextTableFilePaths,
    rev: nextRev,
    model: parsedNext,
  };
  const plan: MutationPlan<ExternalDataSourceDiskSnapshot> = {
    kind: options.kind,
    steps,
    result: snapshot,
  };

  const receipt = await getConfigurationMutationEngine().executePlan(
    rootFilePath,
    {
      kind: options.kind,
      resourcePath: rootFilePath,
      session: options.session,
    },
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
      message: receipt.message ?? 'Конфликт при сохранении внешнего источника данных.',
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
      message: receipt.message ?? 'Не удалось сохранить внешний источник данных.',
    };
  }

  return {
    status: 'committed',
    rev: receipt.result.rev,
    previousRev: current.rev,
    changed: true,
    affectedFiles,
    model: receipt.result.model,
  };
}
