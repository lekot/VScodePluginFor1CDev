import type { DesignerLocalizedTextEntry } from '../utils/xml/designerMetadataXmlHelpers';

export const KNOWN_LOCALIZED_PROPERTIES = [
  'Synonym',
  'ObjectPresentation',
  'ExtendedObjectPresentation',
  'ListPresentation',
  'ExtendedListPresentation',
  'RecordPresentation',
  'ExtendedRecordPresentation',
  'Explanation',
  'ToolTip',
  'Title',
  'BriefInformation',
  'DetailedInformation',
  'Copyright',
  'VendorInformationAddress',
  'ConfigurationInformationAddress',
] as const;

export const KNOWN_LOCALIZED_PROPERTIES_SET: ReadonlySet<string> = new Set<string>(KNOWN_LOCALIZED_PROPERTIES);

export const KNOWN_EDT_LOCALIZED_PROPERTIES_SET: ReadonlySet<string> = new Set<string>(
  KNOWN_LOCALIZED_PROPERTIES.map((p) => p.charAt(0).toLowerCase() + p.slice(1)),
);

export const KNOWN_EDT_CHILD_COLLECTIONS = [
  'attributes',
  'tabularSections',
  'dimensions',
  'resources',
  'enumValues',
  'commands',
  'addressingAttributes',
  'urlTemplates',
  'methods',
  'operations',
  'parameters',
  'channels',
  'tables',
  'fields',
  'functions',
] as const;

export interface LocalizationLanguageInfo {
  readonly name: string;
  readonly languageCode: string;
  readonly isDefault: boolean;
  readonly filePath?: string;
}

export interface LocalizationWorkspaceContext {
  readonly configRoot?: string;
  readonly defaultLanguageName?: string;
  readonly defaultLanguageCode?: string;
  readonly languages: readonly LocalizationLanguageInfo[];
}

export type LocalizationEntryScope = 'object' | 'standardAttribute' | 'childObject';

export interface LocalizationEntryModel {
  readonly key: string;
  readonly scope: LocalizationEntryScope;
  readonly ownerPath: string;
  readonly ownerKind: string;
  readonly ownerName: string;
  readonly propertyName: string;
  readonly tagName: string;
  readonly values: readonly DesignerLocalizedTextEntry[];
  readonly unknownLanguages: readonly string[];
}

export interface LocalizationModel {
  readonly mode: 'editable' | 'readonly';
  readonly readonlyReason?: string;
  readonly format: 'designer' | 'edt-xmi' | 'edt-inline';
  readonly objectTag: string;
  readonly uuid: string;
  readonly name: string;
  readonly comment: string;
  readonly languageCode?: string;
  readonly preserveUnknownLanguages?: boolean;
  readonly entries: readonly LocalizationEntryModel[];
  readonly unknownLanguageCodes: readonly string[];
  readonly workspaceContext: LocalizationWorkspaceContext;
}

export interface LocalizationDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly message: string;
  readonly entryKey?: string;
  readonly lang?: string;
}

export interface LocalizationAffectedFile {
  readonly action: 'updated';
  readonly filePath: string;
}

export interface LocalizationEntryPatch {
  readonly key: string;
  readonly values: readonly DesignerLocalizedTextEntry[];
}
