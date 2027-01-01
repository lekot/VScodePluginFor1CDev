import type { DesignerLocalizedTextEntry } from '../utils/xml/designerMetadataXmlHelpers';

export const EDS_DATA_LOCK_MODES = ['Automatic', 'Managed'] as const;
export type EdsDataLockMode = (typeof EDS_DATA_LOCK_MODES)[number];

export const EDS_TABLE_TYPES = ['Table', 'Expression'] as const;
export type EdsTableType = (typeof EDS_TABLE_TYPES)[number];

export const EDS_TABLE_DATA_TYPES = ['ObjectData', 'NonobjectData'] as const;
export type EdsTableDataType = (typeof EDS_TABLE_DATA_TYPES)[number];

export const EDS_ISOLATION_LEVELS = [
  'Auto',
  'ReadUncommitted',
  'ReadCommitted',
  'RepeatableRead',
  'Serializable',
] as const;
export type EdsIsolationLevel = (typeof EDS_ISOLATION_LEVELS)[number];

export const EDS_SIMPLE_FIELD_TYPES = [
  'xs:string',
  'xs:decimal',
  'xs:boolean',
  'xs:dateTime',
  'xs:base64Binary',
  'v8:UUID',
] as const;
export type EdsSimpleFieldType = (typeof EDS_SIMPLE_FIELD_TYPES)[number];

export const EDS_STRING_ALLOWED_LENGTHS = ['Variable', 'Fixed'] as const;
export type EdsStringAllowedLength = (typeof EDS_STRING_ALLOWED_LENGTHS)[number];

export const EDS_NUMBER_ALLOWED_SIGNS = ['Any', 'Nonnegative'] as const;
export type EdsNumberAllowedSign = (typeof EDS_NUMBER_ALLOWED_SIGNS)[number];

export const EDS_DATE_FRACTIONS = ['Date', 'Time', 'DateTime'] as const;
export type EdsDateFractions = (typeof EDS_DATE_FRACTIONS)[number];

export interface ExternalDataSourceFieldTypeModel {
  readonly kind: 'simple' | 'unrepresentable';
  readonly rawTypes: readonly string[];
  readonly primitiveType?: EdsSimpleFieldType;
  readonly stringLength?: number;
  readonly stringAllowedLength?: EdsStringAllowedLength;
  readonly numberDigits?: number;
  readonly numberFractionDigits?: number;
  readonly numberAllowedSign?: EdsNumberAllowedSign;
  readonly dateFractions?: EdsDateFractions;
  readonly unrepresentableReason?: string;
}

export interface ExternalDataSourceFieldModel {
  readonly id: string;
  readonly name: string;
  readonly synonyms: readonly DesignerLocalizedTextEntry[];
  readonly comment: string;
  readonly nameInDataSource: string;
  readonly readOnly: boolean;
  readonly allowNull: boolean;
  readonly type: ExternalDataSourceFieldTypeModel;
}

export interface ExternalDataSourceTableModel {
  readonly id: string;
  readonly name: string;
  readonly synonyms: readonly DesignerLocalizedTextEntry[];
  readonly comment: string;
  readonly tableType: EdsTableType;
  readonly nameInDataSource: string;
  readonly expressionInDataSource: string;
  readonly tableDataType: EdsTableDataType;
  readonly keyFields: readonly string[];
  readonly presentationField: string;
  readonly parentField: string;
  readonly readOnly: boolean;
  readonly transactionsIsolationLevel: EdsIsolationLevel;
  readonly dataLockControlMode: EdsDataLockMode;
  readonly filePath?: string;
  readonly missingFile?: boolean;
  readonly fields: readonly ExternalDataSourceFieldModel[];
}

export interface ExternalDataSourceFunctionModel {
  readonly id: string;
  readonly name: string;
  readonly synonyms: readonly DesignerLocalizedTextEntry[];
  readonly comment: string;
  readonly expressionInDataSource: string;
}

export interface ExternalDataSourceUnrepresentableItem {
  readonly kind: 'field-type' | 'table-property' | 'child-object' | 'edt-feature';
  readonly location: string;
  readonly xmlTag: string;
  readonly reason: string;
  readonly preserved: true;
}

export interface ExternalDataSourceMappingEntry {
  readonly objectKind: 'source' | 'table' | 'field' | 'function' | 'unrepresentable';
  readonly name: string;
  readonly designerPath: string;
  readonly edtPath: string;
  readonly status: 'mapped' | 'readonly-preserved' | 'unrepresentable';
  readonly note?: string;
}

export interface ExternalDataSourceFormatMapping {
  readonly sourceFormat: 'designer' | 'edt-xmi' | 'edt-inline';
  readonly storageLayout: 'split-files' | 'inline-mdo';
  readonly entries: readonly ExternalDataSourceMappingEntry[];
  readonly unrepresentableItems: readonly ExternalDataSourceUnrepresentableItem[];
}

export interface ExternalDataSourceModel {
  readonly mode: 'editable' | 'readonly';
  readonly readonlyReason?: string;
  readonly format: 'designer' | 'edt-xmi' | 'edt-inline';
  readonly id: string;
  readonly name: string;
  readonly synonyms: readonly DesignerLocalizedTextEntry[];
  readonly comment: string;
  readonly dataLockControlMode: EdsDataLockMode;
  readonly tables: readonly ExternalDataSourceTableModel[];
  readonly functions: readonly ExternalDataSourceFunctionModel[];
  readonly unrepresentableItems: readonly ExternalDataSourceUnrepresentableItem[];
  readonly formatMapping: ExternalDataSourceFormatMapping;
}

export interface ExternalDataSourceDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly message: string;
  readonly target?: string;
}

export interface ExternalDataSourceAffectedFile {
  readonly action: 'updated' | 'created' | 'deleted';
  readonly filePath: string;
}
