import * as fs from 'fs';
import * as path from 'path';
import type { AgentResult } from '../../agent/types';
import { resolveAgentPath } from '../../agent/agentPathResolver';
import { hashContent } from '../../services/configurationSession/atomicFileStorage';
import { getConfigurationMutationEngine } from '../../services/configurationSession/ConfigurationMutationEngine';
import { unwrapMutationReceipt } from '../../services/configurationSession/mutationReceiptError';

/** Resolves a Designer XML metadata descriptor or EDT `.mdo` fallback for one of the allowed root tags. */
export function resolveServiceFilePath(
  configRoot: string,
  agentPath: string,
  allowedRootTags: readonly string[],
): { readonly filePath: string; readonly rootTag: string; readonly objectName: string } {
  const resolved = resolveAgentPath(configRoot, agentPath);
  if (resolved.nestedPath || !allowedRootTags.includes(resolved.rootTag)) {
    throw new Error(
      `Ожидается корневой путь ${allowedRootTags.map((t) => `${t}.<Имя>`).join(' или ')}, получено: "${agentPath}".`,
    );
  }
  if (fs.existsSync(resolved.filePath)) {
    return { filePath: resolved.filePath, rootTag: resolved.rootTag, objectName: resolved.objectName };
  }
  const folderName = path.basename(path.dirname(resolved.filePath));
  const mdoCandidates = [
    path.join(configRoot, 'src', folderName, resolved.objectName, `${resolved.objectName}.mdo`),
    path.join(configRoot, 'src', folderName, resolved.objectName, `${resolved.rootTag}.mdo`),
  ];
  const mdoPath = mdoCandidates.find((candidate) => fs.existsSync(candidate));
  return { filePath: mdoPath ?? resolved.filePath, rootTag: resolved.rootTag, objectName: resolved.objectName };
}

export function formatServiceOpsError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export interface ServiceUpdateSpec<
  TModel extends { readonly name: string },
  TDiag extends { readonly severity: 'error' | 'warning'; readonly message: string },
  TResult,
> {
  readonly label: string;
  readonly allowedTag: string;
  readonly mutationKind: string;
  readonly configRoot: string;
  readonly agentPath: string;
  readonly ifRev?: string;
  readonly dryRun?: boolean;
  readonly parseEditable: (xml: string, filePath: string) => { readonly model?: TModel; readonly readonlyReason?: string };
  readonly mergeModel: (current: TModel) => TModel;
  readonly resolveModulePath: (filePath: string, serviceName: string) => string;
  readonly inspectHandlers: (modulePath: string) => Map<string, unknown>;
  readonly validate: (model: TModel, handlerKeys: ReadonlySet<string>) => TDiag[];
  readonly serialize: (model: TModel, originalXml: string) => string;
  readonly buildResult: (args: {
    path: string;
    filePath: string;
    rev: string;
    previousRev: string;
    dryRun: boolean;
    changed: boolean;
    model: TModel;
    diagnostics: TDiag[];
  }) => TResult;
}

/** Shared CAS/dryRun/validate/commit flow for single-XML service editor Agent operations. */
export async function executeServiceUpdate<
  TModel extends { readonly name: string },
  TDiag extends { readonly severity: 'error' | 'warning'; readonly message: string },
  TResult,
>(spec: ServiceUpdateSpec<TModel, TDiag, TResult>): Promise<AgentResult<TResult>> {
  try {
    const target = resolveServiceFilePath(spec.configRoot, spec.agentPath, [spec.allowedTag]);
    if (!fs.existsSync(target.filePath)) {
      return { success: false, code: 'NOT_FOUND', error: `Файл ${spec.label} не найден: ${target.filePath}` };
    }
    const xml = fs.readFileSync(target.filePath, 'utf8');
    const previousRev = hashContent(xml);
    if (spec.ifRev !== undefined && spec.ifRev !== previousRev) {
      return {
        success: false,
        code: 'CONFLICT',
        error: `Конфликт ревизии ${spec.label}: ожидалась ${spec.ifRev}, текущая ${previousRev}.`,
      };
    }
    const parsed = spec.parseEditable(xml, target.filePath);
    if (!parsed.model) {
      return {
        success: false,
        code: 'READONLY_TARGET',
        error: parsed.readonlyReason ?? `${spec.label} открыт только для чтения.`,
      };
    }
    const nextModel = spec.mergeModel(parsed.model);
    const modulePath = spec.resolveModulePath(target.filePath, nextModel.name || target.objectName);
    const handlerKeys = new Set(spec.inspectHandlers(modulePath).keys());
    const diagnostics = spec.validate(nextModel, handlerKeys);
    const blocking = diagnostics.find((d) => d.severity === 'error');
    if (blocking) {
      return {
        success: false,
        code: 'VALIDATION_ERROR',
        error: blocking.message,
        data: spec.buildResult({
          path: spec.agentPath,
          filePath: target.filePath,
          rev: previousRev,
          previousRev,
          dryRun: Boolean(spec.dryRun),
          changed: false,
          model: nextModel,
          diagnostics,
        }),
      };
    }
    const serialized = spec.serialize(nextModel, xml);
    const changed = serialized !== xml;
    if (spec.dryRun === true) {
      return {
        success: true,
        data: spec.buildResult({
          path: spec.agentPath,
          filePath: target.filePath,
          rev: hashContent(serialized),
          previousRev,
          dryRun: true,
          changed,
          model: nextModel,
          diagnostics,
        }),
      };
    }
    const receipt = await getConfigurationMutationEngine().transformFile(
      target.filePath,
      {
        kind: spec.mutationKind,
        resourcePath: target.filePath,
        expectedRevision: previousRev,
      },
      async (fileState) => {
        const nextXml = spec.serialize(nextModel, fileState.content);
        const reparsed = spec.parseEditable(nextXml, target.filePath);
        if (!reparsed.model) {
          throw new Error(`Сериализованный XML не является редактируемым ${spec.allowedTag}.`);
        }
        return { content: nextXml, result: reparsed.model };
      },
    );
    const savedModel = unwrapMutationReceipt(
      receipt,
      receipt.status === 'conflict'
        ? `Конфликт сохранения ${spec.label}: ${receipt.message}`
        : receipt.status !== 'committed'
          ? `Ошибка записи ${spec.label}: ${receipt.message}`
          : undefined,
    );
    return {
      success: true,
      data: spec.buildResult({
        path: spec.agentPath,
        filePath: target.filePath,
        rev: receipt.newRevision ?? hashContent(serialized),
        previousRev,
        dryRun: false,
        changed,
        model: savedModel,
        diagnostics: spec.validate(savedModel, handlerKeys),
      }),
    };
  } catch (err) {
    return { success: false, code: 'INTERNAL_ERROR', error: formatServiceOpsError(err) };
  }
}
