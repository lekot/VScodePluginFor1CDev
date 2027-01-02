import * as fs from 'fs';
import * as vscode from 'vscode';
import { getConfigurationMutationEngine } from '../../services/configurationSession/ConfigurationMutationEngine';
import { hashContent } from '../../services/configurationSession/atomicFileStorage';
import { projectMutationFailure, unwrapMutationReceipt } from '../../services/configurationSession/mutationReceiptError';
import { BundleModelEditorProvider } from './bundleModelEditorProvider';

export interface MetadataModelEditorConfig<
  TModel extends { readonly mode: 'editable' | 'readonly'; readonly name: string; readonly readonlyReason?: string },
  TDiag extends { readonly severity: 'error' | 'warning'; readonly message: string },
  THandler,
> {
  readonly viewType: string;
  readonly logLabel: string;
  readonly label: string;
  readonly labelGenitive: string;
  readonly mutationKind: string;
  readonly webviewSubdir: string;
  readonly webviewFileName: string;
  readonly dataPlaceholder: string;
  readonly dataGlobalName: string;
  readonly copyMessageType: 'copyRoutes' | 'copyContract';
  readonly copiedToast: string;
  readonly saveProtocol: 'split' | 'unified';
  readonly modelKey?: 'model' | 'document';
  readonly readonlyError?: string;
  readonly getTitle?: (model: TModel, fallbackName: string) => string;
  readonly loadFromDisk?: (filePath: string, nodeName: string) => { readonly model: TModel; readonly rev: string };
  readonly parseXml: (xml: string, filePath: string) => TModel;
  readonly serializeXml: (model: TModel, originalXml: string) => string;
  readonly validate: (model: TModel, handlerKeys: ReadonlySet<string>) => TDiag[];
  readonly resolveModulePath: (filePath: string, serviceName: string) => string;
  readonly inspectHandlers: (modulePath: string) => Map<string, THandler>;
  readonly openOrCreateHandler: (
    modulePath: string,
    handlerName: string,
    createIfMissing: boolean,
  ) => Promise<{ readonly opened: boolean; readonly created: boolean; readonly message?: string }>;
  readonly formatSummary: (model: TModel) => string;
  readonly isValidExtraMessage?: (msg: Record<string, unknown>) => boolean;
  readonly handleExtraMessage?: (args: {
    readonly msg: Record<string, unknown>;
    readonly filePath: string;
    readonly name: string;
    readonly currentModel: TModel | undefined;
    readonly postHandlersUpdated: () => void;
  }) => Promise<boolean>;
  readonly buildInitialExtra?: (model: TModel, initialItemName?: string) => Record<string, unknown>;
}

/** Single-XML adapter built on top of `BundleModelEditorProvider` to share one CSP/session/CAS lifecycle. */
export class MetadataModelEditorProvider<
  TModel extends { readonly mode: 'editable' | 'readonly'; readonly name: string; readonly readonlyReason?: string },
  TDiag extends { readonly severity: 'error' | 'warning'; readonly message: string },
  THandler,
> extends BundleModelEditorProvider<TModel, TDiag, { readonly action: 'updated'; readonly filePath: string }> {
  constructor(
    context: vscode.ExtensionContext,
    config: MetadataModelEditorConfig<TModel, TDiag, THandler>,
  ) {
    super(context, {
      viewType: config.viewType,
      logLabel: config.logLabel,
      titlePrefix: config.label,
      labelGenitive: config.labelGenitive,
      mutationKind: config.mutationKind,
      webviewSubdir: config.webviewSubdir,
      webviewFileName: config.webviewFileName,
      dataPlaceholder: config.dataPlaceholder,
      dataGlobalName: config.dataGlobalName,
      modelKey: config.modelKey ?? 'model',
      saveProtocol: config.saveProtocol,
      includeAffectedFilesOnSaveSuccess: false,
      readonlyError: config.readonlyError ?? 'Формат EDT (.mdo) доступен только для чтения.',
      saveErrorFallback: `Не удалось сохранить файл ${config.labelGenitive}.`,
      getTitle: config.getTitle,
      loadFromDisk: (filePath, nodeName) => {
        if (config.loadFromDisk) {
          return config.loadFromDisk(filePath, nodeName);
        }
        const xmlText = fs.readFileSync(filePath, 'utf8');
        return { model: config.parseXml(xmlText, filePath), rev: hashContent(xmlText) };
      },
      commit: async (filePath, nextModel, options) => {
        const currentXml = fs.readFileSync(filePath, 'utf8');
        const currentRev = hashContent(currentXml);
        const currentModel = config.parseXml(currentXml, filePath);
        if (currentModel.mode === 'readonly') {
          return {
            status: 'error',
            code: 'READONLY_TARGET',
            rev: currentRev,
            previousRev: currentRev,
            changed: false,
            affectedFiles: [],
            message: config.readonlyError ?? 'Формат EDT (.mdo) доступен только для чтения.',
          };
        }
        try {
          const receipt = await getConfigurationMutationEngine().transformFile(
            filePath,
            {
              kind: options.kind,
              resourcePath: filePath,
              expectedRevision: options.expectedRev,
              session: options.session,
            },
            async (fileState) => {
              const xml = config.serializeXml(nextModel, fileState.content);
              return { content: xml, result: config.parseXml(xml, filePath) };
            },
          );
          const failureMessage = receipt.status === 'conflict'
            ? (receipt.code === 'STALE_TARGET_REVISION'
              ? `Конфликт сохранения: файл ${config.labelGenitive} был изменён другим процессом.`
              : `Конфликт сохранения ${config.labelGenitive}: ${receipt.message}`)
            : receipt.status !== 'committed'
              ? `Ошибка записи файла ${config.labelGenitive}: ${receipt.message}`
              : undefined;
          const savedModel = unwrapMutationReceipt(receipt, failureMessage);
          return {
            status: 'committed',
            rev: receipt.newRevision ?? currentRev,
            previousRev: currentRev,
            changed: receipt.newRevision !== currentRev,
            affectedFiles: [{ action: 'updated' as const, filePath }],
            model: savedModel,
          };
        } catch (err) {
          const projected = projectMutationFailure(err);
          return {
            status: 'error',
            rev: currentRev,
            previousRev: currentRev,
            changed: false,
            affectedFiles: [],
            message: projected?.message ?? (err instanceof Error ? err.message : `Не удалось сохранить файл ${config.labelGenitive}.`),
          };
        }
      },
      validate: (model, handlerKeys) => config.validate(model, handlerKeys ?? new Set<string>()),
      inspectHandlers: (filePath, name) => {
        const map = config.inspectHandlers(config.resolveModulePath(filePath, name));
        return { handlers: Object.fromEntries(map.entries()), handlerKeys: new Set(map.keys()) };
      },
      isValidCustomMessage: (m) => {
        if (config.isValidExtraMessage?.(m)) {
          return true;
        }
        switch (m.type) {
          case 'openHandler':
          case 'createHandler':
            return typeof m.handler === 'string';
          case 'openModule':
          case 'refreshHandlers':
            return true;
          case 'copyRoutes':
          case 'copyContract':
            return m.type === config.copyMessageType
              && (m.model === undefined || (typeof m.model === 'object' && m.model !== null));
          default:
            return false;
        }
      },
      handleCustomMessage: async ({ msg, filePath, name, currentModel, postHandlersUpdated }) => {
        if (config.handleExtraMessage && await config.handleExtraMessage({ msg, filePath, name, currentModel, postHandlersUpdated })) {
          return;
        }
        const modulePath = config.resolveModulePath(filePath, name);
        switch (msg.type) {
          case 'openHandler':
          case 'createHandler': {
            const res = await config.openOrCreateHandler(modulePath, msg.handler as string, msg.type === 'createHandler');
            if (!res.opened && res.message) {
              void vscode.window.showWarningMessage(res.message);
            } else if (res.created) {
              postHandlersUpdated();
            }
            return;
          }
          case 'openModule':
            await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(modulePath));
            return;
          case 'copyRoutes':
          case 'copyContract': {
            const model = (msg.model as TModel | undefined) ?? currentModel;
            if (model) {
              await vscode.env.clipboard.writeText(config.formatSummary(model));
              void vscode.window.showInformationMessage(config.copiedToast);
            }
            return;
          }
          case 'refreshHandlers':
            postHandlersUpdated();
            return;
        }
      },
      buildInitialExtra: config.buildInitialExtra,
    });
  }
}
