import { ROLE_RIGHTS_BY_TYPE, ROLE_RIGHTS_REGISTRY, UI_ROLE_RIGHTS } from './roleRightsRegistry';

export const RIGHTS_PARITY_MATRIX_VERSION = '2.20-8.3.27';
export const RIGHTS_PARITY_PLATFORM_SOURCE =
  '1C:Enterprise 8.3.27 Designer XML (http://v8.1c.ru/8.2/roles v2.20) & EDT Rights.rights';

export const RLS_CAPABLE_RIGHTS = ['Read', 'Insert', 'Update', 'Delete'] as const;

export const RLS_CAPABLE_TYPES: readonly string[] = Object.freeze([
  'Catalog',
  'Document',
  'InformationRegister',
  'AccumulationRegister',
  'AccountingRegister',
  'CalculationRegister',
  'ChartOfAccounts',
  'ChartOfCharacteristicTypes',
  'ChartOfCalculationTypes',
  'ExchangePlan',
  'BusinessProcess',
  'Task',
  'DocumentJournal',
  'Sequence',
]);

export type RightsProjectionCoverage = 'full' | 'preserved-readonly' | 'unsupported';
export type RightsValidationStatus = 'validated' | 'preserved-unvalidated';

export interface RightsParityMatrixEntry {
  readonly objectType: string;
  readonly level: 'configuration' | 'root';
  readonly allowedRights: readonly string[];
  readonly rlsRights: readonly string[];
  readonly uiEditableRights: readonly string[];
  readonly uiPreservedReadonlyRights: readonly string[];
  readonly uiProjection: RightsProjectionCoverage;
  readonly agentProjection: RightsProjectionCoverage;
  readonly formats: {
    readonly designer: RightsProjectionCoverage;
    readonly edt: RightsProjectionCoverage;
  };
  readonly validationStatus: RightsValidationStatus;
}

export interface ChildObjectParityEntry {
  readonly childKind: string;
  readonly allowedRights: readonly string[];
  readonly rlsRights: readonly string[];
  readonly uiProjection: RightsProjectionCoverage;
  readonly agentProjection: RightsProjectionCoverage;
  readonly validationStatus: RightsValidationStatus;
}

export interface ResolvedObjectRightsRule {
  readonly level: 'configuration' | 'root' | 'child';
  readonly ruleKey: string;
  readonly allowedRights: readonly string[];
  readonly rlsRights: readonly string[];
  readonly validationStatus: RightsValidationStatus;
}

export interface UnsupportedRightsFeature {
  readonly feature: string;
  readonly handling: 'preserved-lossless' | 'out-of-scope';
  readonly reason: string;
}

const RLS_CAPABLE_TYPE_SET = new Set<string>(RLS_CAPABLE_TYPES);
const UI_RIGHT_XML_NAMES = new Set<string>(UI_ROLE_RIGHTS.map((r) => r.xmlName));

function buildRootParityEntry(objectType: string): RightsParityMatrixEntry {
  const allowedRights = ROLE_RIGHTS_BY_TYPE[objectType] ?? [];
  const rlsRights = RLS_CAPABLE_TYPE_SET.has(objectType)
    ? RLS_CAPABLE_RIGHTS.filter((right) => allowedRights.includes(right))
    : [];
  const uiEditableRights = allowedRights.filter((right) => UI_RIGHT_XML_NAMES.has(right));
  const uiPreservedReadonlyRights = allowedRights.filter((right) => !UI_RIGHT_XML_NAMES.has(right));
  const uiProjection: RightsProjectionCoverage = uiEditableRights.length === 0
    ? 'preserved-readonly'
    : 'full';
  return Object.freeze({
    objectType,
    level: objectType === 'Configuration' ? 'configuration' : 'root',
    allowedRights: Object.freeze([...allowedRights]),
    rlsRights: Object.freeze([...rlsRights]),
    uiEditableRights: Object.freeze(uiEditableRights),
    uiPreservedReadonlyRights: Object.freeze(uiPreservedReadonlyRights),
    uiProjection,
    agentProjection: 'full',
    formats: Object.freeze({ designer: 'full', edt: 'full' }),
    validationStatus: 'validated',
  });
}

/** Versioned parity matrix covering Configuration root and every root metadata type in `roleRightsRegistry`. */
export const RIGHTS_PARITY_MATRIX: readonly RightsParityMatrixEntry[] = Object.freeze(
  Object.keys(ROLE_RIGHTS_BY_TYPE)
    .sort((a, b) => (a === 'Configuration' ? -1 : b === 'Configuration' ? 1 : a.localeCompare(b, 'en')))
    .map(buildRootParityEntry),
);

const ROOT_ENTRY_BY_TYPE = new Map(RIGHTS_PARITY_MATRIX.map((entry) => [entry.objectType, entry]));

const STANDARD_EDIT_VIEW_CHILD_KINDS = [
  'Attribute',
  'StandardAttribute',
  'Dimension',
  'Resource',
  'TabularSection',
  'TabularSection.Attribute',
  'AddressingAttribute',
  'AccountingFlag',
  'ExtDimensionAccountingFlag',
  'Recalculation',
] as const;

/** Versioned parity rules for nested child metadata object levels in `Rights.xml`. */
export const CHILD_OBJECT_RIGHTS_MATRIX: readonly ChildObjectParityEntry[] = Object.freeze([
  ...STANDARD_EDIT_VIEW_CHILD_KINDS.map((childKind) =>
    Object.freeze({
      childKind,
      allowedRights: Object.freeze(['View', 'Edit']),
      rlsRights: Object.freeze([]),
      uiProjection: 'full' as const,
      agentProjection: 'preserved-readonly' as const,
      validationStatus: 'validated' as const,
    }),
  ),
  Object.freeze({
    childKind: 'Command',
    allowedRights: Object.freeze(['View']),
    rlsRights: Object.freeze([]),
    uiProjection: 'preserved-readonly' as const,
    agentProjection: 'full' as const,
    validationStatus: 'validated' as const,
  }),
  Object.freeze({
    childKind: 'ExternalDataSource.Table',
    allowedRights: Object.freeze([]),
    rlsRights: Object.freeze([]),
    uiProjection: 'preserved-readonly' as const,
    agentProjection: 'preserved-readonly' as const,
    validationStatus: 'preserved-unvalidated' as const,
  }),
  Object.freeze({
    childKind: 'ExternalDataSource.Table.Field',
    allowedRights: Object.freeze([]),
    rlsRights: Object.freeze([]),
    uiProjection: 'preserved-readonly' as const,
    agentProjection: 'preserved-readonly' as const,
    validationStatus: 'preserved-unvalidated' as const,
  }),
  Object.freeze({
    childKind: 'ExternalDataSource.Cube',
    allowedRights: Object.freeze([]),
    rlsRights: Object.freeze([]),
    uiProjection: 'preserved-readonly' as const,
    agentProjection: 'preserved-readonly' as const,
    validationStatus: 'preserved-unvalidated' as const,
  }),
]);

const CHILD_ENTRY_BY_KIND = new Map(CHILD_OBJECT_RIGHTS_MATRIX.map((entry) => [entry.childKind, entry]));

/** Explicitly declared unsupported or lossless-preserved rights features (Issue #28). */
export const UNSUPPORTED_RIGHTS_FEATURES: readonly UnsupportedRightsFeature[] = Object.freeze([
  Object.freeze({
    feature: 'Unknown or future platform rights',
    handling: 'preserved-lossless',
    reason: 'Emitted as UNKNOWN_RIGHT_PRESERVED warning and preserved byte-for-byte on write without claiming semantic validation.',
  }),
  Object.freeze({
    feature: 'EDT Security Profiles',
    handling: 'out-of-scope',
    reason: 'Explicitly out of scope for Issue #28.',
  }),
  Object.freeze({
    feature: 'ExternalDataSource nested Table/Field/Cube rights',
    handling: 'preserved-lossless',
    reason: 'Schema rules vary per DBMS driver; emitted as UNVALIDATED_OBJECT_PRESERVED warning and preserved without mutation.',
  }),
  Object.freeze({
    feature: 'Dynamic runtime evaluation of RLS #Parameter macro expressions',
    handling: 'out-of-scope',
    reason: 'Only static syntax, preprocessor balance, template declaration/arity, and parameter reference resolution are validated offline.',
  }),
]);

/** Resolves applicability & RLS rules for a `Rights.xml` `<object><name>` value (configuration, root, or child). */
export function resolveObjectRightsRule(objectFullName: string): ResolvedObjectRightsRule | undefined {
  const trimmed = objectFullName.trim();
  if (!trimmed) {
    return undefined;
  }
  const segments = trimmed.split('.');
  if (segments.length === 1) {
    const cfg = ROOT_ENTRY_BY_TYPE.get('Configuration');
    return cfg
      ? { level: 'configuration', ruleKey: 'Configuration', allowedRights: cfg.allowedRights, rlsRights: cfg.rlsRights, validationStatus: cfg.validationStatus }
      : undefined;
  }
  if (segments.length === 2) {
    const entry = ROOT_ENTRY_BY_TYPE.get(segments[0]);
    return entry
      ? { level: entry.level, ruleKey: entry.objectType, allowedRights: entry.allowedRights, rlsRights: entry.rlsRights, validationStatus: entry.validationStatus }
      : undefined;
  }
  if (segments[0] === 'ExternalDataSource') {
    const key = segments.length >= 6 && segments[2] === 'Table' && segments[4] === 'Field'
      ? 'ExternalDataSource.Table.Field'
      : segments.length >= 4 && (segments[2] === 'Table' || segments[2] === 'Cube')
        ? `ExternalDataSource.${segments[2]}`
        : undefined;
    const entry = key ? CHILD_ENTRY_BY_KIND.get(key) : undefined;
    return entry
      ? { level: 'child', ruleKey: entry.childKind, allowedRights: entry.allowedRights, rlsRights: entry.rlsRights, validationStatus: entry.validationStatus }
      : undefined;
  }
  const childKind = segments.length >= 6
    ? `${segments[2]}.${segments[4]}`
    : segments[2];
  const entry = CHILD_ENTRY_BY_KIND.get(childKind);
  return entry
    ? { level: 'child', ruleKey: entry.childKind, allowedRights: entry.allowedRights, rlsRights: entry.rlsRights, validationStatus: entry.validationStatus }
    : undefined;
}

/** Checks 100% alignment between `ROLE_RIGHTS_REGISTRY`, `UI_ROLE_RIGHTS`, `ROLE_RIGHTS_BY_TYPE`, and `RIGHTS_PARITY_MATRIX`. */
export function verifyRegistryAgainstParityMatrix(): { readonly ok: boolean; readonly issues: readonly string[] } {
  const issues: string[] = [];
  const registryTypes = new Set(Object.keys(ROLE_RIGHTS_BY_TYPE));
  for (const type of registryTypes) {
    const entry = ROOT_ENTRY_BY_TYPE.get(type);
    if (!entry) {
      issues.push(`Missing matrix entry for registry type "${type}".`);
      continue;
    }
    const expected = [...ROLE_RIGHTS_BY_TYPE[type]].sort((a, b) => a.localeCompare(b, 'en-US'));
    const actual = [...entry.allowedRights].sort((a, b) => a.localeCompare(b, 'en-US'));
    if (expected.join(',') !== actual.join(',')) {
      issues.push(`Allowed rights drift for "${type}".`);
    }
  }
  for (const entry of RIGHTS_PARITY_MATRIX) {
    if (!registryTypes.has(entry.objectType)) {
      issues.push(`Extra matrix entry "${entry.objectType}" not present in ROLE_RIGHTS_BY_TYPE.`);
    }
    const rlsInvalid = entry.rlsRights.filter((r) => !entry.allowedRights.includes(r));
    if (rlsInvalid.length > 0) {
      issues.push(`RLS rights not in allowedRights for "${entry.objectType}": ${rlsInvalid.join(', ')}.`);
    }
  }
  const knownUi = new Set(UI_ROLE_RIGHTS.map((r) => r.xmlName));
  for (const right of ROLE_RIGHTS_REGISTRY) {
    if (right.applicableTo.length === 0) {
      issues.push(`Right "${right.xmlName}" has empty applicableTo.`);
    }
    if (right.ui && !knownUi.has(right.xmlName)) {
      issues.push(`UI right "${right.xmlName}" missing from UI_ROLE_RIGHTS projection.`);
    }
  }
  return { ok: issues.length === 0, issues };
}
