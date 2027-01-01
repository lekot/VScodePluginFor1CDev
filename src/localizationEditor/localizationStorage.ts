import * as fs from 'fs';
import { hashContent } from '../services/configurationSession/atomicFileStorage';
import {
  commitSingleXmlBundle,
  type BundleCommitResult,
} from '../utils/serviceEditor/multiFileBundleHelper';
import type { LocalizationAffectedFile, LocalizationModel } from './localizationTypes';
import { inspectLocalizationWorkspaceContext } from './localizationWorkspaceContext';
import { parseLocalizationXml, serializeLocalizationDesignerXml } from './localizationXmlCodec';

export interface LocalizationDiskSnapshot {
  readonly filePath: string;
  readonly xml: string;
  readonly rev: string;
  readonly model: LocalizationModel;
}

export interface LocalizationCommitOptions {
  readonly kind: string;
  readonly expectedRev?: string;
  readonly dryRun?: boolean;
  readonly preserveUnknownLanguages?: boolean;
  readonly session?: { readonly id: string; readonly generation: number };
}

export type LocalizationCommitResult = BundleCommitResult<LocalizationModel, LocalizationAffectedFile>;

/** Loads a metadata object's localization model and workspace language context from disk. */
export function loadLocalizationFromDisk(filePath: string): LocalizationDiskSnapshot {
  const xml = fs.readFileSync(filePath, 'utf8');
  const workspaceContext = inspectLocalizationWorkspaceContext(filePath);
  const rev = hashContent(xml);
  const model = parseLocalizationXml(xml, filePath, workspaceContext);
  return { filePath, xml, rev, model };
}

/** Atomically commits localization updates via `ConfigurationMutationEngine.executePlan`. */
export async function planAndCommitLocalization(
  filePath: string,
  nextModel: LocalizationModel,
  options: LocalizationCommitOptions,
): Promise<LocalizationCommitResult> {
  const current = loadLocalizationFromDisk(filePath);
  return commitSingleXmlBundle({
    filePath,
    currentXml: current.xml,
    currentRev: current.rev,
    currentModel: current.model,
    expectedRev: options.expectedRev,
    kind: options.kind,
    dryRun: options.dryRun,
    session: options.session,
    serialize: () => serializeLocalizationDesignerXml(nextModel, current.xml, {
      preserveUnknownLanguages: options.preserveUnknownLanguages,
    }),
    parseNext: (nextXml) => parseLocalizationXml(nextXml, filePath, current.model.workspaceContext),
    readonlyMessage: 'Формат EDT (.mdo) доступен только для чтения.',
    staleRevMessage: (expected, actual) => `Конфликт ревизии локализации: ожидалась ${expected}, текущая ${actual}.`,
    conflictMessage: 'Конфликт при сохранении локализации.',
    errorMessage: 'Не удалось сохранить локализацию.',
  });
}
