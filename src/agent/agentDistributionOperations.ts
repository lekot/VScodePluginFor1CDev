import * as path from 'path';
import type * as vscode from 'vscode';
import type { InfobaseEntry } from '../infobases/models/infobaseEntry';
import type { WorkspaceRegistry } from '../services/configurationSession/WorkspaceRegistry';
import { buildDistributionFiles as defaultBuildDistributionFiles } from '../services/distribution/distributionService';
import type {
  BuildDistributionFilesOptions,
  DistributionBuildResult,
  DistributionSource,
} from '../services/distribution/distributionTypes';
import { createProcessOutputLineReporter } from '../services/process/processOutputLineReporter';
import { resolveAgentConfiguration } from './agentConfigurationResolver';
import type {
  AgentBuildDistributionFilesParams,
  AgentResult,
  DistributionAgentData,
} from './types';

export interface AgentDistributionInfobaseStorage {
  getById(id: string): Promise<InfobaseEntry | undefined>;
  readPasswordSecret(id: string): Promise<string | undefined>;
}

export interface AgentDistributionDependencies {
  readonly infobaseStorage?: AgentDistributionInfobaseStorage | null;
  readonly getConfigurationRegistry?: () => Promise<WorkspaceRegistry>;
  readonly buildDistributionFiles?: (options: BuildDistributionFilesOptions) => Promise<DistributionBuildResult>;
}

const ALLOWED_TOP_LEVEL_KEYS = [
  'configurationId',
  'xmlDirectory',
  'infobaseId',
  'infobase',
  'cfFilePath',
  'cfuFilePath',
  'previousCfPaths',
  'previousCfDirectory',
  'previousXmlDirectories',
  'previousVersions',
  'warningAsError',
  'timeoutMs',
  'background',
] as const;

/** Builds distribution (.cf) and/or update (.cfu) files through the Agent API. */
export async function agentBuildDistributionFiles(
  input: AgentBuildDistributionFilesParams | unknown,
  deps: AgentDistributionDependencies = {},
  token?: vscode.CancellationToken,
  reportStage?: (message: string) => void
): Promise<AgentResult<DistributionAgentData>> {
  const parsed = parseRequest(input);
  if ('success' in parsed) {
    return parsed;
  }

  const sourceResult = await resolveSource(parsed, deps);
  if ('success' in sourceResult) {
    return sourceResult;
  }

  const runBuild = deps.buildDistributionFiles ?? defaultBuildDistributionFiles;
  const output = reportStage ? createProcessOutputLineReporter(reportStage) : undefined;
  let result: DistributionBuildResult;
  try {
    result = await runBuild({
      source: sourceResult.source,
      ...(parsed.cfFilePath ? { cfFilePath: path.resolve(parsed.cfFilePath) } : {}),
      ...(parsed.cfuFilePath ? { cfuFilePath: path.resolve(parsed.cfuFilePath) } : {}),
      ...(parsed.previousCfPaths ? { previousCfPaths: parsed.previousCfPaths.map((p) => path.resolve(p)) } : {}),
      ...(parsed.previousCfDirectory ? { previousCfDirectory: path.resolve(parsed.previousCfDirectory) } : {}),
      ...(parsed.previousXmlDirectories
        ? { previousXmlDirectories: parsed.previousXmlDirectories.map((p) => path.resolve(p)) }
        : {}),
      ...(parsed.previousVersions ? { previousVersions: parsed.previousVersions } : {}),
      ...(parsed.warningAsError !== undefined ? { warningAsError: parsed.warningAsError } : {}),
      ...(parsed.timeoutMs !== undefined ? { timeoutMs: parsed.timeoutMs } : {}),
      ...(token ? { cancellation: token } : {}),
      ...(reportStage ? { onStage: reportStage } : {}),
      ...(output ? { onOutput: output.accept } : {}),
    });
  } finally {
    output?.flush();
  }
  return toAgentResult(result);
}

function parseRequest(
  input: unknown
): AgentBuildDistributionFilesParams | AgentResult<DistributionAgentData> {
  const record = asRecord(input);
  if (!record || !hasOnlyKeys(record, ALLOWED_TOP_LEVEL_KEYS)) {
    return invalid('Параметры сборки файлов поставки содержат неизвестные поля или неверный формат.');
  }

  const sourceSelectors = [
    record.configurationId !== undefined,
    record.xmlDirectory !== undefined,
    record.infobaseId !== undefined,
    record.infobase !== undefined,
  ].filter(Boolean).length;
  if (sourceSelectors > 1) {
    return invalid('Укажите только один источник: configurationId, xmlDirectory, infobaseId или infobase.');
  }

  if (
    !isOptionalNonEmptyString(record.configurationId)
    || !isOptionalNonEmptyString(record.xmlDirectory)
    || !isOptionalNonEmptyString(record.infobaseId)
    || !isOptionalNonEmptyString(record.cfFilePath)
    || !isOptionalNonEmptyString(record.cfuFilePath)
    || !isOptionalStringArray(record.previousCfPaths)
    || !isOptionalNonEmptyString(record.previousCfDirectory)
    || !isOptionalStringArray(record.previousXmlDirectories)
    || !isOptionalStringArray(record.previousVersions)
    || (record.warningAsError !== undefined && typeof record.warningAsError !== 'boolean')
    || !isOptionalPositiveInteger(record.timeoutMs)
    || (record.background !== undefined && typeof record.background !== 'boolean')
  ) {
    return invalid('Параметры сборки файлов поставки заполнены некорректно.');
  }

  const infobase = record.infobase !== undefined ? parseExplicitInfobase(record.infobase) : undefined;
  if (record.infobase !== undefined && !infobase) {
    return invalid('Поле infobase должно описывать файловую или серверную ИБ с корректными credentials.');
  }

  return {
    ...(record.configurationId !== undefined ? { configurationId: record.configurationId as string } : {}),
    ...(record.xmlDirectory !== undefined ? { xmlDirectory: record.xmlDirectory as string } : {}),
    ...(record.infobaseId !== undefined ? { infobaseId: record.infobaseId as string } : {}),
    ...(infobase ? { infobase } : {}),
    ...(record.cfFilePath !== undefined ? { cfFilePath: record.cfFilePath as string } : {}),
    ...(record.cfuFilePath !== undefined ? { cfuFilePath: record.cfuFilePath as string } : {}),
    ...(record.previousCfPaths !== undefined ? { previousCfPaths: record.previousCfPaths as string[] } : {}),
    ...(record.previousCfDirectory !== undefined ? { previousCfDirectory: record.previousCfDirectory as string } : {}),
    ...(record.previousXmlDirectories !== undefined
      ? { previousXmlDirectories: record.previousXmlDirectories as string[] }
      : {}),
    ...(record.previousVersions !== undefined ? { previousVersions: record.previousVersions as string[] } : {}),
    ...(record.warningAsError !== undefined ? { warningAsError: record.warningAsError as boolean } : {}),
    ...(record.timeoutMs !== undefined ? { timeoutMs: record.timeoutMs as number } : {}),
    ...(record.background !== undefined ? { background: record.background as boolean } : {}),
  };
}

async function resolveSource(
  params: AgentBuildDistributionFilesParams,
  deps: AgentDistributionDependencies
): Promise<{ readonly source: DistributionSource } | AgentResult<DistributionAgentData>> {
  if (params.xmlDirectory) {
    return { source: { kind: 'xmlDirectory', directoryPath: path.resolve(params.xmlDirectory) } };
  }
  if (params.infobaseId) {
    const storage = deps.infobaseStorage;
    if (!storage) {
      return invalid('Каталог информационных баз не инициализирован.', 'DISTRIBUTION_SOURCE_INVALID');
    }
    const entry = await storage.getById(params.infobaseId);
    if (!entry) {
      return invalid(`Информационная база не найдена: ${params.infobaseId}`, 'DISTRIBUTION_SOURCE_INVALID');
    }
    const user = entry.user?.trim();
    const password = user && entry.hasStoredPassword
      ? await storage.readPasswordSecret(entry.id)
      : undefined;
    return {
      source: {
        kind: 'infobase',
        entry,
        ...(user ? { credentials: password ? { user, password } : { user } } : {}),
      },
    };
  }
  if (params.infobase) {
    const syntheticEntry: InfobaseEntry = params.infobase.type === 'file'
      ? {
          id: '__agent_explicit_file__',
          name: path.basename(params.infobase.filePath),
          type: 'file',
          filePath: path.resolve(params.infobase.filePath),
          hasStoredPassword: false,
          createdAt: '',
        }
      : {
          id: '__agent_explicit_server__',
          name: `${params.infobase.server}\\${params.infobase.database}`,
          type: 'server',
          server: params.infobase.server,
          database: params.infobase.database,
          hasStoredPassword: false,
          createdAt: '',
        };
    return {
      source: {
        kind: 'infobase',
        entry: syntheticEntry,
        ...(params.infobase.credentials ? { credentials: params.infobase.credentials } : {}),
      },
    };
  }

  if (!deps.getConfigurationRegistry) {
    return invalid('Не указан источник конфигурации и недоступен реестр workspace.');
  }
  try {
    const registry = await deps.getConfigurationRegistry();
    const session = resolveAgentConfiguration(
      registry,
      params.configurationId ? { configurationId: params.configurationId } : {},
      'read'
    );
    return { source: { kind: 'xmlDirectory', directoryPath: session.identity.rootPath } };
  } catch (error) {
    return invalid(error instanceof Error ? error.message : String(error), 'DISTRIBUTION_SOURCE_INVALID');
  }
}

function parseExplicitInfobase(
  value: unknown
): NonNullable<AgentBuildDistributionFilesParams['infobase']> | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  const credentials = parseCredentials(record.credentials);
  if (record.credentials !== undefined && !credentials) {
    return undefined;
  }
  if (record.type === 'file') {
    if (!hasOnlyKeys(record, ['type', 'filePath', 'credentials']) || !isNonEmptyString(record.filePath)) {
      return undefined;
    }
    return {
      type: 'file',
      filePath: record.filePath,
      ...(credentials ? { credentials } : {}),
    };
  }
  if (record.type === 'server') {
    if (
      !hasOnlyKeys(record, ['type', 'server', 'database', 'credentials'])
      || !isNonEmptyString(record.server)
      || !isNonEmptyString(record.database)
    ) {
      return undefined;
    }
    return {
      type: 'server',
      server: record.server,
      database: record.database,
      ...(credentials ? { credentials } : {}),
    };
  }
  return undefined;
}

function parseCredentials(value: unknown): { user?: string; password?: string } | undefined {
  if (value === undefined) {
    return undefined;
  }
  const record = asRecord(value);
  if (
    !record
    || !hasOnlyKeys(record, ['user', 'password'])
    || (record.user !== undefined && typeof record.user !== 'string')
    || (record.password !== undefined && typeof record.password !== 'string')
    || (typeof record.password === 'string'
      && record.password.length > 0
      && (typeof record.user !== 'string' || record.user.trim().length === 0))
  ) {
    return undefined;
  }
  return {
    ...(typeof record.user === 'string' && record.user.trim() ? { user: record.user.trim() } : {}),
    ...(typeof record.password === 'string' && record.password.length > 0 ? { password: record.password } : {}),
  };
}

function toAgentResult(result: DistributionBuildResult): AgentResult<DistributionAgentData> {
  if (result.state === 'completed') {
    return { success: true, data: result };
  }
  return {
    success: false,
    code: result.code,
    error: result.message,
    data: result,
  };
}

function invalid(error: string, code = 'INVALID_ARGUMENTS'): AgentResult<DistributionAgentData> {
  return { success: false, code, error };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: readonly string[]): boolean {
  const allowedSet = new Set(allowed);
  return Object.keys(record).every((key) => allowedSet.has(key));
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isOptionalNonEmptyString(value: unknown): boolean {
  return value === undefined || isNonEmptyString(value);
}

function isOptionalStringArray(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every(isNonEmptyString));
}

function isOptionalPositiveInteger(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isInteger(value) && value > 0);
}
