import type { LocalizedTextEntry } from '../httpServiceEditor/httpServiceTypes';

export type { LocalizedTextEntry };

export type IntegrationServiceCapabilityMode = 'editable' | 'readonly';

export type IntegrationChannelDirection = 'Receive' | 'Send';

export const INTEGRATION_CHANNEL_DIRECTIONS: readonly IntegrationChannelDirection[] = [
  'Receive',
  'Send',
];

export interface IntegrationServiceChannelModel {
  readonly id: string;
  readonly name: string;
  readonly synonyms: readonly LocalizedTextEntry[];
  readonly comment: string;
  readonly externalChannelName: string;
  readonly messageDirection: IntegrationChannelDirection;
  readonly receiveMessageProcessing: string;
  readonly transactioned: boolean;
}

export interface IntegrationServiceModel {
  readonly mode: IntegrationServiceCapabilityMode;
  readonly readonlyReason?: string;
  readonly format: 'designer' | 'edt-xmi' | 'edt-inline';
  readonly id: string;
  readonly name: string;
  readonly synonyms: readonly LocalizedTextEntry[];
  readonly comment: string;
  readonly externalIntegrationServiceAddress: string;
  readonly channels: readonly IntegrationServiceChannelModel[];
}

export interface IntegrationServiceDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly message: string;
  readonly channelName?: string;
}

export interface IntegrationServiceHandlerInfo {
  readonly name: string;
  readonly lineNo: number;
  readonly kind: 'procedure' | 'function';
}
