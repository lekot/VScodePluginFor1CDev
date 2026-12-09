import { getPropertyLabel } from '../constants/propertyLabels';
import type {
  ConfigurationRootKind,
  ConfigurationRootPropertyPolicy,
  ConfigurationRootWritableField,
  ConfigurationRootWritablePair,
} from './configurationRootPropertiesTypes';

const CF_FORMATS = ['2.17', '2.18', '2.19', '2.20', '2.21'] as const;
const CFE_FORMAT = '2.17';
const MD_CLASSES_NAMESPACE = 'http://v8.1c.ru/8.3/MDClasses';
const CORE_NAMESPACE = 'http://v8.1c.ru/8.1/data/core';
const READABLE_NAMESPACE = 'http://v8.1c.ru/8.3/xcf/readable';
const APPLICATION_NAMESPACE = 'http://v8.1c.ru/8.2/managed-application/core';
const XSI_NAMESPACE = 'http://www.w3.org/2001/XMLSchema-instance';

const MIXED_PAIRS: readonly ConfigurationRootWritablePair[] = [
  { targetKind: 'cf', targetFormat: '2.17', sourceKind: 'cfe', sourceFormat: '2.17' },
  { targetKind: 'cfe', targetFormat: '2.17', sourceKind: 'cf', sourceFormat: '2.17' },
];

function sameVersionPairs(kind: ConfigurationRootKind, formats: readonly string[]): ConfigurationRootWritablePair[] {
  return formats.map((format) => ({ targetKind: kind, targetFormat: format, sourceKind: kind, sourceFormat: format }));
}

function cf(): ConfigurationRootWritablePair[] {
  return sameVersionPairs('cf', CF_FORMATS);
}

function common(): ConfigurationRootWritablePair[] {
  return [...sameVersionPairs('cfe', [CFE_FORMAT]), ...cf(), ...MIXED_PAIRS];
}

function policy(
  name: ConfigurationRootWritableField,
  shape: ConfigurationRootPropertyPolicy['shape'],
  pairs: readonly ConfigurationRootWritablePair[],
  operations: ConfigurationRootPropertyPolicy['operations'],
  options: Pick<ConfigurationRootPropertyPolicy, 'stableItemKey' | 'referenceTargetType' | 'enumValuesByRootKind'> = {},
): ConfigurationRootPropertyPolicy {
  return { name, label: getPropertyLabel(name), shape, writablePairs: pairs, operations, ...options };
}

const text = ['replace'] as const;
const replaceEnum = ['replace'] as const;
const addUpdate = ['add', 'update'] as const;
const addRemove = ['add', 'remove'] as const;

const scriptVariant = ['Russian', 'English'];
const mobilePurposes = ['PlatformApplication', 'MobilePlatformApplication'];
const functionalityNames = [
  'Biometrics', 'Location', 'BackgroundLocation', 'BluetoothPrinters', 'WiFiPrinters', 'Contacts', 'Calendars',
  'PushNotifications', 'LocalNotifications', 'InAppPurchases', 'PersonalComputerFileExchange', 'Ads', 'NumberDialing',
  'CallProcessing', 'CallLog', 'AutoSendSMS', 'ReceiveSMS', 'SMSLog', 'Camera', 'Microphone', 'MusicLibrary',
  'PictureAndVideoLibraries', 'AudioPlaybackAndVibration', 'BackgroundAudioPlaybackAndVibration', 'InstallPackages',
  'OSBackup', 'ApplicationUsageStatistics', 'BarcodeScanning', 'BackgroundAudioRecording', 'AllFilesAccess',
  'Videoconferences', 'NFC', 'DocumentScanning', 'SpeechToText', 'Geofences', 'IncomingShareRequests',
  'AllIncomingShareRequestsTypesProcessing', 'TextToSpeech',
];

const rows: readonly ConfigurationRootPropertyPolicy[] = [
  policy('Comment', 'scalar', common(), text),
  policy('Vendor', 'scalar', common(), text),
  policy('Version', 'scalar', common(), text),
  policy('NamePrefix', 'scalar', cf(), text),
  policy('UpdateCatalogAddress', 'scalar', cf(), text),
  policy('AdditionalFullTextSearchDictionaries', 'scalar', cf(), text),
  ...(['Synonym', 'BriefInformation', 'DetailedInformation', 'Copyright', 'VendorInformationAddress', 'ConfigurationInformationAddress'] as const)
    .map((name) => policy(name, 'LocalString', common(), addUpdate, { stableItemKey: 'languageCode' })),
  policy('IncludeHelpInContents', 'scalar', cf(), text),
  policy('UseManagedFormInOrdinaryApplication', 'scalar', cf(), text),
  policy('UseOrdinaryFormInManagedApplication', 'scalar', cf(), text),
  policy('ScriptVariant', 'enum', common(), replaceEnum, { enumValuesByRootKind: { cf: scriptVariant, cfe: scriptVariant } }),
  policy('DataLockControlMode', 'enum', cf(), replaceEnum, { enumValuesByRootKind: { cf: ['Managed', 'Automatic'] } }),
  policy('ObjectAutonumerationMode', 'enum', cf(), replaceEnum, { enumValuesByRootKind: { cf: ['NotAutoFree', 'AutoFree'] } }),
  policy('ModalityUseMode', 'enum', cf(), replaceEnum, { enumValuesByRootKind: { cf: ['DontUse', 'Use', 'UseWithWarnings'] } }),
  policy('SynchronousPlatformExtensionAndAddInCallUseMode', 'enum', cf(), replaceEnum, { enumValuesByRootKind: { cf: ['DontUse', 'Use'] } }),
  policy('DatabaseTablespacesUseMode', 'enum', cf(), replaceEnum, { enumValuesByRootKind: { cf: ['DontUse', 'Use'] } }),
  policy('MainClientApplicationWindowMode', 'enum', cf(), replaceEnum, { enumValuesByRootKind: { cf: ['Normal', 'Fullscreen', 'Kiosk'] } }),
  policy('DefaultLanguage', 'reference', common(), ['replace'], { referenceTargetType: 'Language' }),
  policy('DefaultRoles', 'referenceCollection', common(), addRemove, {
    stableItemKey: 'qualifiedMetadataName', referenceTargetType: 'Role',
  }),
  policy('UsePurposes', 'enumCollection', cf(), addRemove, {
    stableItemKey: 'enumValue', enumValuesByRootKind: { cf: mobilePurposes },
  }),
  policy('UsedMobileApplicationFunctionalities', 'keyedCollection', cf(), ['add', 'update', 'remove'], {
    stableItemKey: 'functionalityName', enumValuesByRootKind: { cf: functionalityNames },
  }),
];

const rowByName = new Map(rows.map((row) => [row.name, row]));

export function getConfigurationRootPropertyPolicy(name: string): ConfigurationRootPropertyPolicy | undefined {
  return rowByName.get(name as ConfigurationRootWritableField);
}

export function configurationRootPropertyPolicies(): readonly ConfigurationRootPropertyPolicy[] {
  return rows;
}

export const configurationRootPropertyNamespaces = {
  mdClasses: MD_CLASSES_NAMESPACE,
  core: CORE_NAMESPACE,
  readable: READABLE_NAMESPACE,
  application: APPLICATION_NAMESPACE,
  xsi: XSI_NAMESPACE,
} as const;

export function isConfigurationRootWritablePair(
  policyRow: ConfigurationRootPropertyPolicy,
  targetKind: ConfigurationRootKind,
  targetFormat: string,
  sourceKind: ConfigurationRootKind,
  sourceFormat: string,
): boolean {
  return policyRow.writablePairs.some((pair) => pair.targetKind === targetKind && pair.targetFormat === targetFormat &&
    pair.sourceKind === sourceKind && pair.sourceFormat === sourceFormat);
}
