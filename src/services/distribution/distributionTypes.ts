import type { InfobaseEntry } from '../../infobases/models/infobaseEntry';
import type { ConfiguratorCredentials } from '../configurator/configuratorBatchArgs';
import type { StreamCancellation } from '../process/streamingProcessRunner';

export type DistributionSource =
  | {
      readonly kind: 'xmlDirectory';
      readonly directoryPath: string;
    }
  | {
      readonly kind: 'infobase';
      readonly entry: InfobaseEntry;
      readonly credentials?: ConfiguratorCredentials;
    };

export interface BuildDistributionFilesOptions {
  readonly source: DistributionSource;
  readonly cfFilePath?: string;
  readonly cfuFilePath?: string;
  readonly previousCfPaths?: readonly string[];
  readonly previousCfDirectory?: string;
  readonly previousXmlDirectories?: readonly string[];
  readonly previousVersions?: readonly string[];
  readonly warningAsError?: boolean;
  readonly timeoutMs?: number;
  readonly cancellation?: StreamCancellation;
  readonly onOutput?: (chunk: string) => void;
  readonly onStage?: (message: string) => void;
}

export type DistributionCfuSkippedReason = 'NO_PREVIOUS_VERSIONS';

export type DistributionFailedErrorCode =
  | 'DISTRIBUTION_OUTPUT_MISSING'
  | 'DISTRIBUTION_OUTPUT_CONFLICT'
  | 'DISTRIBUTION_SOURCE_INVALID'
  | 'DISTRIBUTION_VENDOR_MISSING'
  | 'DISTRIBUTION_VERSION_MISSING'
  | 'DISTRIBUTION_PREVIOUS_REQUIRED'
  | 'DISTRIBUTION_PREVIOUS_INVALID'
  | 'DISTRIBUTION_DB_UPDATE_REQUIRED'
  | 'DISTRIBUTION_PREVIOUS_CF_INVALID'
  | 'CONFIGURATOR_UNAVAILABLE'
  | 'CONFIGURATOR_CANCELLED_BEFORE_START'
  | 'CONFIGURATOR_FAILED'
  | 'DISTRIBUTION_POSTCONDITION_FAILED'
  | 'DISTRIBUTION_IO_FAILED';

export type DistributionInDoubtErrorCode = 'CONFIGURATOR_IN_DOUBT';

export type DistributionErrorCode = DistributionFailedErrorCode | DistributionInDoubtErrorCode;

export interface ConfigurationXmlMetadata {
  readonly name: string;
  readonly vendor: string;
  readonly version: string;
}

export type DistributionBuildResult =
  | {
      readonly state: 'completed';
      readonly cfFilePath?: string;
      readonly cfSizeBytes?: number;
      readonly cfuFilePath?: string;
      readonly cfuSizeBytes?: number;
      readonly cfuSkippedReason?: DistributionCfuSkippedReason;
      readonly previousCfCount: number;
      readonly previousVersionCount: number;
      readonly configurationName?: string;
      readonly vendor?: string;
      readonly version?: string;
      readonly warning?: string;
      readonly combinedLog: string;
    }
  | {
      readonly state: 'failed';
      readonly code: DistributionFailedErrorCode;
      readonly message: string;
      readonly retryable: boolean;
      readonly effectPossible: boolean;
      readonly combinedLog: string;
    }
  | {
      readonly state: 'inDoubt';
      readonly code: DistributionInDoubtErrorCode;
      readonly message: string;
      readonly retryable: false;
      readonly effectPossible: true;
      readonly combinedLog: string;
      readonly processErrorCode?: string;
    };
