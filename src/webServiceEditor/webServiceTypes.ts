import type { LocalizedTextEntry } from '../httpServiceEditor/httpServiceTypes';

export type { LocalizedTextEntry };

export type WebServiceCapabilityMode = 'editable' | 'readonly';

export type WebServiceReuseSessions = 'DontUse' | 'Use' | 'AutoUse';

export type WebServiceDataLockMode = 'Automatic' | 'Managed';

export type WebServiceTransferDirection = 'In' | 'Out' | 'InOut';

export const WEB_SERVICE_REUSE_SESSIONS_VALUES: readonly WebServiceReuseSessions[] = [
  'DontUse',
  'Use',
  'AutoUse',
];

export const WEB_SERVICE_DATA_LOCK_MODES: readonly WebServiceDataLockMode[] = [
  'Automatic',
  'Managed',
];

export const WEB_SERVICE_TRANSFER_DIRECTIONS: readonly WebServiceTransferDirection[] = [
  'In',
  'Out',
  'InOut',
];

export interface XdtoTypeRef {
  readonly typeName: string;
  readonly xmlnsPrefix?: string;
  readonly xmlnsUri?: string;
}

export interface WebServiceXdtoPackageRef {
  readonly kind: 'mdObjectRef' | 'uri';
  readonly value: string;
  readonly presentation?: string;
  readonly checkState?: string;
}

export interface WebServiceParameterModel {
  readonly id: string;
  readonly name: string;
  readonly synonyms: readonly LocalizedTextEntry[];
  readonly comment: string;
  readonly valueType: XdtoTypeRef;
  readonly nillable: boolean;
  readonly transferDirection: WebServiceTransferDirection;
}

export interface WebServiceOperationModel {
  readonly id: string;
  readonly name: string;
  readonly synonyms: readonly LocalizedTextEntry[];
  readonly comment: string;
  readonly returnType: XdtoTypeRef;
  readonly nillable: boolean;
  readonly transactioned: boolean;
  readonly procedureName: string;
  readonly dataLockControlMode: WebServiceDataLockMode;
  readonly parameters: readonly WebServiceParameterModel[];
}

export interface WebServiceModel {
  readonly kind: 'webService';
  readonly mode: WebServiceCapabilityMode;
  readonly readonlyReason?: string;
  readonly format: 'designer' | 'edt-xmi' | 'edt-inline';
  readonly id: string;
  readonly name: string;
  readonly synonyms: readonly LocalizedTextEntry[];
  readonly comment: string;
  readonly namespace: string;
  readonly descriptorFileName: string;
  readonly reuseSessions: WebServiceReuseSessions;
  readonly sessionMaxAge: number;
  readonly xdtoPackages: readonly WebServiceXdtoPackageRef[];
  readonly operations: readonly WebServiceOperationModel[];
}

export interface WsReferencePortInfo {
  readonly serviceName: string;
  readonly portName: string;
  readonly binding: string;
  readonly address: string;
  readonly soapVersion: '1.1' | '1.2' | 'unknown';
}

export interface WsReferenceOperationInfo {
  readonly portType: string;
  readonly name: string;
  readonly inputMessage: string;
  readonly outputMessage: string;
  readonly faults: readonly string[];
}

export interface WsReferenceContractModel {
  readonly kind: 'wsReference';
  readonly mode: 'readonly';
  readonly readonlyReason: string;
  readonly format: 'designer';
  readonly id: string;
  readonly name: string;
  readonly synonyms: readonly LocalizedTextEntry[];
  readonly comment: string;
  readonly locationURL: string;
  readonly targetNamespace: string;
  readonly wsdlPath?: string;
  readonly ports: readonly WsReferencePortInfo[];
  readonly operations: readonly WsReferenceOperationInfo[];
}

export type WebServiceEditorDocument = WebServiceModel | WsReferenceContractModel;

export interface WebServiceDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly message: string;
  readonly operationName?: string;
  readonly parameterName?: string;
}

export interface WebServiceHandlerInfo {
  readonly name: string;
  readonly lineNo: number;
  readonly kind: 'procedure' | 'function';
}

export interface SoapEndpointPreview {
  readonly endpoint: string;
  readonly wsdl: string;
  readonly soap11Port: string;
  readonly soap12Port: string;
}
