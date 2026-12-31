export type HttpServiceCapabilityMode = 'editable' | 'readonly';

export type HttpServiceReuseSessions = 'DontUse' | 'AutoUse';

export type HttpServiceHttpMethod =
  | 'GET'
  | 'POST'
  | 'PUT'
  | 'PATCH'
  | 'DELETE'
  | 'HEAD'
  | 'OPTIONS'
  | 'MERGE'
  | 'CONNECT'
  | 'ANY';

export const HTTP_SERVICE_METHODS: readonly HttpServiceHttpMethod[] = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
  'MERGE',
  'CONNECT',
  'ANY',
];

export const HTTP_SERVICE_REUSE_SESSIONS_VALUES: readonly HttpServiceReuseSessions[] = [
  'AutoUse',
  'DontUse',
];

export interface LocalizedTextEntry {
  readonly lang: string;
  readonly content: string;
}

export interface HttpServiceMethodModel {
  readonly id: string;
  readonly name: string;
  readonly synonyms: readonly LocalizedTextEntry[];
  readonly comment: string;
  readonly httpMethod: HttpServiceHttpMethod;
  readonly handler: string;
}

export interface HttpServiceUrlTemplateModel {
  readonly id: string;
  readonly name: string;
  readonly synonyms: readonly LocalizedTextEntry[];
  readonly comment: string;
  readonly template: string;
  readonly methods: readonly HttpServiceMethodModel[];
}

export interface HttpServiceModel {
  readonly mode: HttpServiceCapabilityMode;
  readonly readonlyReason?: string;
  readonly format?: 'designer' | 'edt-xmi' | 'edt-inline';
  readonly id: string;
  readonly name: string;
  readonly synonyms: readonly LocalizedTextEntry[];
  readonly comment: string;
  readonly rootURL: string;
  readonly reuseSessions: HttpServiceReuseSessions;
  readonly sessionMaxAge: number;
  readonly urlTemplates: readonly HttpServiceUrlTemplateModel[];
}

export interface HttpServiceDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly message: string;
  readonly templateName?: string;
  readonly methodName?: string;
}

export interface HttpServiceHandlerInfo {
  readonly name: string;
  readonly lineNo: number;
  readonly kind: 'procedure' | 'function';
}
