import { randomBytes } from 'crypto';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import {
  InfobaseConfigurationQueueQuarantinedError,
  sharedInfobaseConfigurationOperationQueue,
} from '../../infobases/infobaseConfigurationOperationQueue';
import {
  resolveInfobaseCanonicalIdentity,
  type InfobaseCanonicalIdentity,
} from '../../infobases/infobaseCanonicalIdentity';
import type { InfobaseEntry } from '../../infobases/models/infobaseEntry';
import {
  buildConfiguratorCreateDistributionFilesArgs,
  buildConfiguratorCreateInfobaseArgs,
  buildConfiguratorLoadConfigAndUpdateDbArgs,
  type ConfiguratorCredentials,
  type ConfiguratorExecutionTarget,
} from '../configurator/configuratorBatchArgs';
import {
  resolveConfiguratorExecutable,
  resolveConfiguratorExecutableForStandalone,
  type ConfiguratorExecutableResolution,
  type ConfiguratorExecutableResolverOptions,
} from '../configurator/configuratorExecutableResolver';
import {
  runConfiguratorProcess,
  type ConfiguratorProcessOutcome,
  type ConfiguratorProcessRunnerOptions,
} from '../configurator/configuratorProcessRunner';
import type { StreamCancellation } from '../process/streamingProcessRunner';
import {
  classifyDistributionConfiguratorError,
  prepareDistributionPlan,
  type PreparedDistributionPlan,
} from './distributionPreflight';
import type {
  BuildDistributionFilesOptions,
  DistributionBuildResult,
  DistributionFailedErrorCode,
} from './distributionTypes';

const DEFAULT_TIMEOUT_MS = 600_000;
const NO_CANCELLATION: StreamCancellation = {
  isCancellationRequested: false,
  onCancellationRequested: () => ({ dispose: () => undefined }),
};

interface DistributionQueue {
  runComposite<T>(
    identities: readonly (InfobaseCanonicalIdentity | string)[],
    operation: () => Promise<T>
  ): Promise<T>;
}

export interface DistributionServiceDependencies {
  readonly queue?: DistributionQueue;
  readonly resolveInfobaseIdentity?: typeof resolveInfobaseCanonicalIdentity;
  readonly resolveExecutable?: (
    entry: InfobaseEntry,
    options?: ConfiguratorExecutableResolverOptions
  ) => ConfiguratorExecutableResolution;
  readonly resolveStandaloneExecutable?: (
    options?: ConfiguratorExecutableResolverOptions
  ) => ConfiguratorExecutableResolution;
  readonly runProcess?: (
    options: ConfiguratorProcessRunnerOptions
  ) => Promise<ConfiguratorProcessOutcome>;
  readonly tempBaseDir?: string;
}

interface StagingPair {
  readonly cfStagingPath?: string;
  readonly cfuStagingPath?: string;
}

interface StepFailure {
  readonly failed: true;
  readonly result: Extract<DistributionBuildResult, { state: 'failed' | 'inDoubt' }>;
}

/** Builds full delivery (.cf) and/or update (.cfu) files using 1cv8 DESIGNER batch mode. */
export async function buildDistributionFiles(
  options: BuildDistributionFilesOptions,
  dependencies: DistributionServiceDependencies = {}
): Promise<DistributionBuildResult> {
  return new DistributionService(dependencies).build(options);
}

/** Orchestrates temp-IB XML builds, existing IB distribution runs, and atomic output publication. */
export class DistributionService {
  private readonly queue: DistributionQueue;
  private readonly resolveIdentity: typeof resolveInfobaseCanonicalIdentity;
  private readonly resolveExecutable: (
    entry: InfobaseEntry,
    options?: ConfiguratorExecutableResolverOptions
  ) => ConfiguratorExecutableResolution;
  private readonly resolveStandaloneExecutable: (
    options?: ConfiguratorExecutableResolverOptions
  ) => ConfiguratorExecutableResolution;
  private readonly runProcess: (
    options: ConfiguratorProcessRunnerOptions
  ) => Promise<ConfiguratorProcessOutcome>;

  constructor(private readonly deps: DistributionServiceDependencies = {}) {
    this.queue = deps.queue ?? sharedInfobaseConfigurationOperationQueue;
    this.resolveIdentity = deps.resolveInfobaseIdentity ?? resolveInfobaseCanonicalIdentity;
    this.resolveExecutable = deps.resolveExecutable ?? resolveConfiguratorExecutable;
    this.resolveStandaloneExecutable = deps.resolveStandaloneExecutable
      ?? (deps.resolveExecutable
        ? (resolverOptions) => deps.resolveExecutable!(standaloneDummyEntry(), resolverOptions)
        : resolveConfiguratorExecutableForStandalone);
    this.runProcess = deps.runProcess ?? runConfiguratorProcess;
  }

  async build(options: BuildDistributionFilesOptions): Promise<DistributionBuildResult> {
    const preflight = await prepareDistributionPlan(options);
    if (!preflight.ok) {
      return fail(preflight.code, preflight.message, false, false, '');
    }
    const { plan } = preflight;
    const cancellation = options.cancellation ?? NO_CANCELLATION;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    if (cancellation.isCancellationRequested) {
      return fail('CONFIGURATOR_CANCELLED_BEFORE_START', 'Операция отменена до запуска Конфигуратора.', true, false, '');
    }

    const executable = options.source.kind === 'infobase'
      ? this.resolveExecutable(options.source.entry, { allowServerTarget: true })
      : this.resolveStandaloneExecutable();

    if (executable.status === 'failed') {
      return fail('CONFIGURATOR_UNAVAILABLE', executable.message, false, false, '');
    }

    const runCore = () => this.executeWithPlan(options, plan, executable.path, timeoutMs, cancellation);
    if (options.source.kind !== 'infobase') {
      return runCore();
    }

    const identity = await this.resolveIdentity(options.source.entry);
    try {
      return await this.queue.runComposite([identity], runCore);
    } catch (error) {
      if (error instanceof InfobaseConfigurationQueueQuarantinedError) {
        return fail('CONFIGURATOR_FAILED', error.message, false, false, '');
      }
      return fail('DISTRIBUTION_IO_FAILED', errorMessage(error), false, false, '');
    }
  }

  private async executeWithPlan(
    options: BuildDistributionFilesOptions,
    plan: PreparedDistributionPlan,
    executablePath: string,
    timeoutMs: number,
    cancellation: StreamCancellation
  ): Promise<DistributionBuildResult> {
    const logs: string[] = [];
    const baseTemp = this.deps.tempBaseDir ?? os.tmpdir();
    const tempRoot = await fs.mkdtemp(path.join(baseTemp, 'cdt-dist-'));
    const staging: StagingPair = {
      cfStagingPath: plan.cfFilePath ? createStagingPath(plan.cfFilePath) : undefined,
      cfuStagingPath: plan.effectiveCfuFilePath ? createStagingPath(plan.effectiveCfuFilePath) : undefined,
    };

    try {
      await ensureParentDirectories(plan);

      let target: ConfiguratorExecutionTarget;
      let credentials: ConfiguratorCredentials | undefined;
      if (options.source.kind === 'xmlDirectory') {
        const targetIbDir = path.join(tempRoot, 'target-ib');
        const prepared = await this.prepareTempInfobase(
          executablePath,
          targetIbDir,
          plan.resolvedSourcePath!,
          tempRoot,
          'target',
          timeoutMs,
          cancellation,
          options,
          logs
        );
        if (prepared) {
          return prepared.result;
        }
        target = { type: 'file', filePath: targetIbDir };
      } else {
        target = toExecutionTarget(options.source.entry);
        credentials = options.source.credentials;
      }

      const previousCfPaths = [...plan.previousCfPaths];
      if (plan.effectiveCfuFilePath && plan.previousXmlDirectories.length > 0) {
        for (let index = 0; index < plan.previousXmlDirectories.length; index += 1) {
          const prevXmlDir = plan.previousXmlDirectories[index];
          options.onStage?.(`Сборка предыдущей версии (${index + 1}/${plan.previousXmlDirectories.length})…`);
          const prevIbDir = path.join(tempRoot, `prev-ib-${index}`);
          const prevCfPath = path.join(tempRoot, `prev-${index}.cf`);
          const prevPrep = await this.prepareTempInfobase(
            executablePath,
            prevIbDir,
            prevXmlDir,
            tempRoot,
            `prev-${index}`,
            timeoutMs,
            cancellation,
            options,
            logs
          );
          if (prevPrep) {
            return prevPrep.result;
          }
          const prevDistArgs = buildConfiguratorCreateDistributionFilesArgs({
            target: { type: 'file', filePath: prevIbDir },
            outputFilePath: path.join(tempRoot, `prev-${index}-dist.out.log`),
            cfFilePath: prevCfPath,
            warningAsError: options.warningAsError,
          });
          const prevDistOutcome = await this.runStep(executablePath, prevDistArgs, timeoutMs, cancellation, options, logs);
          if (prevDistOutcome) {
            return prevDistOutcome.result;
          }
          const prevSize = await verifyNonEmptyFile(prevCfPath);
          if (prevSize === undefined) {
            return fail(
              'DISTRIBUTION_POSTCONDITION_FAILED',
              `Не удалось сформировать временный файл поставки для предыдущей версии: ${prevXmlDir}`,
              false,
              false,
              logs.join('\n')
            );
          }
          previousCfPaths.push(prevCfPath);
        }
      }

      options.onStage?.('Формирование файлов поставки…');
      const distArgs = buildConfiguratorCreateDistributionFilesArgs({
        target,
        credentials,
        outputFilePath: path.join(tempRoot, 'distribution.out.log'),
        ...(staging.cfStagingPath ? { cfFilePath: staging.cfStagingPath } : {}),
        ...(staging.cfuStagingPath ? { cfuFilePath: staging.cfuStagingPath } : {}),
        ...(plan.effectiveCfuFilePath && previousCfPaths.length > 0 ? { previousCfPaths } : {}),
        ...(plan.effectiveCfuFilePath && plan.previousVersions.length > 0 ? { previousVersions: plan.previousVersions } : {}),
        ...(options.warningAsError ? { warningAsError: true } : {}),
      });
      const distFailure = await this.runStep(executablePath, distArgs, timeoutMs, cancellation, options, logs);
      if (distFailure) {
        return distFailure.result;
      }

      let cfSizeBytes: number | undefined;
      if (staging.cfStagingPath) {
        cfSizeBytes = await verifyNonEmptyFile(staging.cfStagingPath);
        if (cfSizeBytes === undefined) {
          return fail(
            'DISTRIBUTION_POSTCONDITION_FAILED',
            'Платформа завершила работу с кодом 0, но файл поставки (.cf) не создан или пуст.',
            false,
            false,
            logs.join('\n')
          );
        }
      }

      let cfuSizeBytes: number | undefined;
      if (staging.cfuStagingPath) {
        cfuSizeBytes = await verifyNonEmptyFile(staging.cfuStagingPath);
        if (cfuSizeBytes === undefined) {
          return fail(
            'DISTRIBUTION_POSTCONDITION_FAILED',
            'Платформа завершила работу с кодом 0, но файл обновления (.cfu) не создан или пуст.',
            false,
            false,
            logs.join('\n')
          );
        }
      }

      if (staging.cfStagingPath && plan.cfFilePath) {
        await publishAtomically(staging.cfStagingPath, plan.cfFilePath);
      }
      if (staging.cfuStagingPath && plan.effectiveCfuFilePath) {
        await publishAtomically(staging.cfuStagingPath, plan.effectiveCfuFilePath);
      }

      return {
        state: 'completed',
        ...(plan.cfFilePath ? { cfFilePath: plan.cfFilePath, cfSizeBytes } : {}),
        ...(plan.effectiveCfuFilePath ? { cfuFilePath: plan.effectiveCfuFilePath, cfuSizeBytes } : {}),
        ...(plan.cfuSkippedReason ? { cfuSkippedReason: plan.cfuSkippedReason } : {}),
        previousCfCount: plan.effectiveCfuFilePath ? previousCfPaths.length : 0,
        previousVersionCount: plan.effectiveCfuFilePath ? plan.previousVersions.length : 0,
        ...(plan.metadata?.name ? { configurationName: plan.metadata.name } : {}),
        ...(plan.metadata?.vendor ? { vendor: plan.metadata.vendor } : {}),
        ...(plan.metadata?.version ? { version: plan.metadata.version } : {}),
        ...(plan.warning ? { warning: plan.warning } : {}),
        combinedLog: logs.join('\n'),
      };
    } catch (error) {
      return fail('DISTRIBUTION_IO_FAILED', errorMessage(error), false, false, logs.join('\n'));
    } finally {
      await removeQuietly(staging.cfStagingPath);
      await removeQuietly(staging.cfuStagingPath);
      await removeDirQuietly(tempRoot);
    }
  }

  private async prepareTempInfobase(
    executablePath: string,
    infobaseDirectory: string,
    sourceDirectory: string,
    tempRoot: string,
    label: string,
    timeoutMs: number,
    cancellation: StreamCancellation,
    options: BuildDistributionFilesOptions,
    logs: string[]
  ): Promise<StepFailure | undefined> {
    options.onStage?.(`Создание временной информационной базы (${label})…`);
    const createArgs = buildConfiguratorCreateInfobaseArgs({
      infobaseDirectory,
      outputFilePath: path.join(tempRoot, `${label}-create.out.log`),
    });
    const createFailure = await this.runStep(executablePath, createArgs, timeoutMs, cancellation, options, logs);
    if (createFailure) {
      return createFailure;
    }

    options.onStage?.(`Загрузка конфигурации из XML и обновление БД (${label})…`);
    const loadArgs = buildConfiguratorLoadConfigAndUpdateDbArgs({
      target: { type: 'file', filePath: infobaseDirectory },
      sourceDirectory,
      outputFilePath: path.join(tempRoot, `${label}-load.out.log`),
    });
    return this.runStep(executablePath, loadArgs, timeoutMs, cancellation, options, logs);
  }

  private async runStep(
    executablePath: string,
    batchArguments: ReturnType<typeof buildConfiguratorCreateDistributionFilesArgs>
      | ReturnType<typeof buildConfiguratorCreateInfobaseArgs>
      | ReturnType<typeof buildConfiguratorLoadConfigAndUpdateDbArgs>,
    timeoutMs: number,
    cancellation: StreamCancellation,
    options: BuildDistributionFilesOptions,
    logs: string[]
  ): Promise<StepFailure | undefined> {
    const outcome = await this.runProcess({
      executablePath,
      batchArguments,
      timeoutMs,
      cancellation,
      ...(options.onOutput ? { onOutput: options.onOutput } : {}),
    });
    if (outcome.combinedLog) {
      logs.push(outcome.combinedLog);
    }
    if (outcome.status === 'acknowledged') {
      return undefined;
    }
    const combinedLog = logs.join('\n');
    if (outcome.status === 'failed') {
      const code: DistributionFailedErrorCode = outcome.errorCode === 'CONFIGURATOR_CANCELLED_BEFORE_START'
        ? 'CONFIGURATOR_CANCELLED_BEFORE_START'
        : 'CONFIGURATOR_FAILED';
      return {
        failed: true,
        result: fail(code, outcome.errorMessage ?? 'Не удалось запустить Конфигуратор 1С.', outcome.retryable, outcome.effectPossible, combinedLog),
      };
    }

    const classified = classifyDistributionConfiguratorError(outcome.combinedLog);
    if (classified) {
      return {
        failed: true,
        result: fail(classified.code, classified.message, false, false, combinedLog),
      };
    }

    if (outcome.errorCode === 'CONFIGURATOR_EXIT_FAILED' || outcome.errorCode === 'CONFIGURATOR_FATAL_MARKER') {
      const message = outcome.errorMessage?.trim()
        || outcome.combinedLog.trim()
        || 'Конфигуратор 1С завершился с ошибкой при создании файлов поставки.';
      return {
        failed: true,
        result: fail('CONFIGURATOR_FAILED', message, false, false, combinedLog),
      };
    }

    return {
      failed: true,
      result: {
        state: 'inDoubt',
        code: 'CONFIGURATOR_IN_DOUBT',
        message: outcome.errorMessage ?? 'Завершение пакетной операции Конфигуратора не подтверждено.',
        retryable: false,
        effectPossible: true,
        combinedLog,
        processErrorCode: outcome.errorCode,
      },
    };
  }
}

function createStagingPath(destinationPath: string): string {
  const token = randomBytes(6).toString('hex');
  return path.join(path.dirname(destinationPath), `.cdt-dist-${token}-${path.basename(destinationPath)}`);
}

async function ensureParentDirectories(plan: PreparedDistributionPlan): Promise<void> {
  const dirs = new Set<string>();
  if (plan.cfFilePath) {
    dirs.add(path.dirname(plan.cfFilePath));
  }
  if (plan.effectiveCfuFilePath) {
    dirs.add(path.dirname(plan.effectiveCfuFilePath));
  }
  for (const dir of dirs) {
    await fs.mkdir(dir, { recursive: true });
  }
}

async function verifyNonEmptyFile(filePath: string): Promise<number | undefined> {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile() && stat.size > 0 ? stat.size : undefined;
  } catch {
    return undefined;
  }
}

async function publishAtomically(stagingPath: string, destinationPath: string): Promise<void> {
  try {
    await fs.rename(stagingPath, destinationPath);
  } catch {
    await fs.rm(destinationPath, { force: true });
    await fs.rename(stagingPath, destinationPath);
  }
}

async function removeQuietly(filePath: string | undefined): Promise<void> {
  if (!filePath) {
    return;
  }
  try {
    await fs.rm(filePath, { force: true });
  } catch {
    // Cleanup errors must not mask the primary result.
  }
}

async function removeDirQuietly(dirPath: string): Promise<void> {
  try {
    await fs.rm(dirPath, { recursive: true, force: true });
  } catch {
    // Cleanup errors must not mask the primary result.
  }
}

function toExecutionTarget(entry: InfobaseEntry): ConfiguratorExecutionTarget {
  if (entry.type === 'file') {
    return { type: 'file', filePath: entry.filePath! };
  }
  return { type: 'server', server: entry.server!, database: entry.database! };
}

function standaloneDummyEntry(): InfobaseEntry {
  return {
    id: '__standalone__',
    name: 'Standalone',
    type: 'file',
    filePath: os.tmpdir(),
    hasStoredPassword: false,
    createdAt: '',
  };
}

function fail(
  code: DistributionFailedErrorCode,
  message: string,
  retryable: boolean,
  effectPossible: boolean,
  combinedLog: string
): Extract<DistributionBuildResult, { state: 'failed' }> {
  return {
    state: 'failed',
    code,
    message,
    retryable,
    effectPossible,
    combinedLog,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
