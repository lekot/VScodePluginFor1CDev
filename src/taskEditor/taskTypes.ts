import type { DesignerLocalizedTextEntry } from '../utils/xml/designerMetadataXmlHelpers';

export const TASK_AUTO_PREFIX_VALUES = ['DontUse', 'BusinessProcessNumber'] as const;
export type TaskAutoPrefix = (typeof TASK_AUTO_PREFIX_VALUES)[number];

export const TASK_INDEXING_VALUES = ['DontIndex', 'Index', 'IndexWithAdditionalOrder'] as const;
export type TaskIndexing = (typeof TASK_INDEXING_VALUES)[number];

export const TASK_FILL_CHECKING_VALUES = ['DontCheck', 'ShowError'] as const;
export type TaskFillChecking = (typeof TASK_FILL_CHECKING_VALUES)[number];

export const TASK_USE_DONT_USE_VALUES = ['Use', 'DontUse'] as const;
export type TaskUseDontUse = (typeof TASK_USE_DONT_USE_VALUES)[number];

export interface TaskAddressingAttributeModel {
  readonly id: string;
  readonly name: string;
  readonly synonyms: readonly DesignerLocalizedTextEntry[];
  readonly comment: string;
  readonly rawTypes: readonly string[];
  readonly typeEditable: boolean;
  readonly addressingDimension: string;
  readonly indexing: TaskIndexing;
  readonly fillChecking: TaskFillChecking;
  readonly fullTextSearch: TaskUseDontUse;
  readonly dataHistory: TaskUseDontUse;
}

export interface TaskAddressingRegisterDimensionContext {
  readonly name: string;
  readonly ref: string;
  readonly rawTypes: readonly string[];
}

export interface TaskAddressingRegisterContext {
  readonly name: string;
  readonly ref: string;
  readonly dimensions: readonly TaskAddressingRegisterDimensionContext[];
}

export interface TaskSessionParameterContext {
  readonly name: string;
  readonly ref: string;
  readonly rawTypes: readonly string[];
}

export interface TaskAddressingWorkspaceContext {
  readonly hasRegistersDir: boolean;
  readonly hasSessionParametersDir: boolean;
  readonly registers: readonly TaskAddressingRegisterContext[];
  readonly sessionParameters: readonly TaskSessionParameterContext[];
}

export interface TaskModel {
  readonly mode: 'editable' | 'readonly';
  readonly readonlyReason?: string;
  readonly format: 'designer' | 'edt-xmi' | 'edt-inline';
  readonly id: string;
  readonly name: string;
  readonly synonyms: readonly DesignerLocalizedTextEntry[];
  readonly comment: string;
  readonly addressing: string;
  readonly mainAddressingAttribute: string;
  readonly currentPerformer: string;
  readonly taskNumberAutoPrefix: TaskAutoPrefix;
  readonly addressingAttributes: readonly TaskAddressingAttributeModel[];
  readonly workspaceContext: TaskAddressingWorkspaceContext;
}

export interface TaskDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly message: string;
  readonly target?: string;
}

export interface TaskAffectedFile {
  readonly action: 'updated';
  readonly filePath: string;
}
