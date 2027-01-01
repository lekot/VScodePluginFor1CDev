import type { DesignerLocalizedTextEntry } from '../utils/xml/designerMetadataXmlHelpers';
import type { HttpServiceHandlerInfo } from '../httpServiceEditor/httpServiceTypes';

export const BP_ROUTE_POINT_KINDS = [
  'Start',
  'Completion',
  'Activity',
  'Condition',
  'Processing',
  'Split',
  'Join',
  'Switch',
  'NestedBusinessProcess',
] as const;

export type BpRoutePointKind = (typeof BP_ROUTE_POINT_KINDS)[number];

export interface BusinessProcessPointLocation {
  readonly top: number;
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
}

export interface BusinessProcessEventEntry {
  readonly name: string;
  readonly handler: string;
}

export interface BusinessProcessRoutePoint {
  readonly id: number;
  readonly uuid: string;
  readonly kind: BpRoutePointKind;
  readonly name: string;
  readonly title: readonly DesignerLocalizedTextEntry[];
  readonly location: BusinessProcessPointLocation;
  readonly taskDescription?: string;
  readonly explanation?: string;
  readonly group?: boolean;
  readonly truePortIndex?: number;
  readonly falsePortIndex?: number;
  readonly events: readonly BusinessProcessEventEntry[];
}

export type BusinessProcessBranchKind = 'default' | 'true' | 'false' | 'unresolved';

export interface BusinessProcessLink {
  readonly id: number;
  readonly name: string;
  readonly title: readonly DesignerLocalizedTextEntry[];
  readonly fromItem: string;
  readonly fromPortIndex: number;
  readonly toItem: string;
  readonly toPortIndex: number;
  readonly decorative: boolean;
  readonly branchKind: BusinessProcessBranchKind;
}

export type BusinessProcessUnresolvedBranchKind =
  | 'missing-true-branch'
  | 'missing-false-branch'
  | 'dangling-link'
  | 'unreachable-point'
  | 'dead-end-point'
  | 'missing-start'
  | 'missing-completion'
  | 'unmatched-condition-port';

export interface BusinessProcessUnresolvedBranch {
  readonly kind: BusinessProcessUnresolvedBranchKind;
  readonly pointName: string;
  readonly linkName?: string;
  readonly branchLabel?: 'True' | 'False';
  readonly message: string;
}

export type BusinessProcessHandlerInfo = HttpServiceHandlerInfo;

export interface BusinessProcessModel {
  readonly mode: 'editable' | 'readonly';
  readonly readonlyReason?: string;
  readonly format: 'designer' | 'edt-xmi' | 'edt-inline';
  readonly id: string;
  readonly name: string;
  readonly synonyms: readonly DesignerLocalizedTextEntry[];
  readonly comment: string;
  readonly taskRef: string;
  readonly createTaskInPrivilegedMode: boolean;
  readonly hasFlowchartFile: boolean;
  readonly flowchartPath?: string;
  readonly routePoints: readonly BusinessProcessRoutePoint[];
  readonly links: readonly BusinessProcessLink[];
  readonly preservedItemCount: number;
  readonly unresolvedBranches: readonly BusinessProcessUnresolvedBranch[];
}

export interface BusinessProcessDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly message: string;
  readonly target?: string;
}

export interface BusinessProcessAffectedFile {
  readonly action: 'updated' | 'created';
  readonly filePath: string;
}
