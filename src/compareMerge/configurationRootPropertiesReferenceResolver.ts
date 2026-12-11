import { normalizeReferenceValue } from './adapters/semanticXml/semanticXmlIdentity';
import type {
  ConfigurationRootMetadataSelectionAction,
  ConfigurationRootMetadataSelectionDelta,
  ConfigurationRootReferenceCatalog,
  ConfigurationRootReferenceDescriptor,
  ConfigurationRootReferenceResolution,
} from './configurationRootPropertiesTypes';
import type { MergeFileWitness } from './merge/mergePreview';

const SHA256_PREFIX = /^sha256:/iu;
const RAW_SHA256 = /^[\da-f]{64}$/iu;

export function selectedConfigurationRootMetadataDelta(input: {
  readonly selectedNodeIds: readonly string[];
  readonly metadataActionsByNodeId: ReadonlyMap<string, ConfigurationRootMetadataSelectionAction>;
}): ConfigurationRootMetadataSelectionDelta {
  const additions: ConfigurationRootReferenceDescriptor[] = [];
  const removals: ConfigurationRootReferenceDescriptor[] = [];
  const seenNodeIds = new Set<string>();

  for (const nodeId of input.selectedNodeIds) {
    if (seenNodeIds.has(nodeId)) {
      continue;
    }
    seenNodeIds.add(nodeId);

    const action = input.metadataActionsByNodeId.get(nodeId);
    if (!action) {
      continue;
    }
    if (action.nodeId !== nodeId) {
      throw new Error(`Выбранный узел метаданных ${nodeId} не совпадает с привязанным действием ${action.nodeId}.`);
    }
    if (action.operation === 'add') {
      additions.push(action.descriptor);
    } else if (action.operation === 'remove') {
      removals.push(action.descriptor);
    }
  }

  return { additions, removals };
}

export function resolveConfigurationRootReference(input: {
  readonly qualifiedName: string;
  readonly targetType: 'Language' | 'Role';
  readonly catalog: ConfigurationRootReferenceCatalog;
  readonly selectedMetadataDelta: ConfigurationRootMetadataSelectionDelta;
}): ConfigurationRootReferenceResolution {
  const requestedName = normalizeReferenceValue(input.qualifiedName);
  if (!hasExpectedQNameKind(input.qualifiedName, input.targetType)) {
    return failure('wrongType', `Ссылка ${input.qualifiedName} не соответствует типу метаданных ${input.targetType}.`);
  }

  const additions = input.selectedMetadataDelta.additions.filter((descriptor) => matchesName(descriptor, requestedName));
  const removals = input.selectedMetadataDelta.removals.filter((descriptor) => matchesName(descriptor, requestedName));

  if (additions.length > 0 && removals.length > 0) {
    return failure('ambiguous', `Ссылка ${input.qualifiedName} одновременно выбрана для добавления и удаления.`);
  }
  if (additions.length > 1 || removals.length > 1) {
    return failure('ambiguous', `Для ссылки ${input.qualifiedName} выбрано несколько одинаковых действий с метаданными.`);
  }
  if (removals.length === 1) {
    if (removals[0]!.metadataType !== input.targetType) {
      return failure('wrongType', `Удаляемый объект ${input.qualifiedName} имеет неверный тип метаданных.`);
    }
    return failure('removed', `Ссылка ${input.qualifiedName} выбрана для удаления из целевого состояния.`);
  }

  const targetCandidates = descriptorsFor(input.catalog.target, requestedName);
  if (targetCandidates.length > 1) {
    return failure('ambiguous', `В целевом каталоге найдено несколько объектов ${input.qualifiedName}.`);
  }
  if (targetCandidates.length === 1) {
    return resolveCatalogDescriptor(targetCandidates[0]!, input.targetType, false, input.qualifiedName);
  }

  const baseCandidates = descriptorsFor(input.catalog.provenBase, requestedName);
  if (baseCandidates.length > 1) {
    return failure('ambiguous', `В доказанной базовой конфигурации найдено несколько объектов ${input.qualifiedName}.`);
  }
  if (baseCandidates.length === 1) {
    return resolveCatalogDescriptor(baseCandidates[0]!, input.targetType, true, input.qualifiedName);
  }

  if (additions.length === 1) {
    const selected = additions[0]!;
    if (selected.metadataType !== input.targetType) {
      return failure('wrongType', `Добавляемый объект ${input.qualifiedName} имеет неверный тип метаданных.`);
    }

    const incomingCandidates = descriptorsFor(input.catalog.incoming, requestedName);
    if (incomingCandidates.length > 1) {
      return failure('ambiguous', `Во входящем каталоге найдено несколько объектов ${input.qualifiedName}.`);
    }
    if (incomingCandidates.length !== 1) {
      return failure('missing', `Выбранное добавление ${input.qualifiedName} не подтверждено входящим каталогом.`);
    }

    const incoming = incomingCandidates[0]!;
    if (incoming.metadataType !== input.targetType) {
      return failure('wrongType', `Входящий объект ${input.qualifiedName} имеет неверный тип метаданных.`);
    }
    if (!sameCapturedDescriptor(selected, incoming)) {
      return failure('missing', `Доказательство выбранного добавления ${input.qualifiedName} не совпадает с захваченным входящим объектом.`);
    }
    return resolveCatalogDescriptor(incoming, input.targetType, false, input.qualifiedName);
  }

  return failure('missing', `Ссылка ${input.qualifiedName} не найдена в целевом состоянии, доказанной базе или выбранных добавлениях.`);
}

function resolveCatalogDescriptor(
  descriptor: ConfigurationRootReferenceDescriptor,
  targetType: 'Language' | 'Role',
  requireBaseRegistration: boolean,
  requestedName: string
): ConfigurationRootReferenceResolution {
  if (descriptor.metadataType !== targetType) {
    return failure('wrongType', `Объект ${descriptor.qualifiedName} имеет тип ${descriptor.metadataType}, ожидался ${targetType}.`);
  }

  const descriptorWitness = descriptorToWitness(descriptor);
  if (!descriptorWitness) {
    return failure('missing', `Не удалось подтвердить файл и SHA-256 объекта ${requestedName}.`);
  }

  const proofWitnesses = descriptor.proofWitnesses ?? [];
  const normalizedProofWitnesses: MergeFileWitness[] = [];
  for (const witness of proofWitnesses) {
    const normalized = normalizeWitness(witness);
    if (!normalized) {
      return failure('missing', `Доказательство объекта ${requestedName} содержит некорректный путь или SHA-256.`);
    }
    normalizedProofWitnesses.push(normalized);
  }

  if (requireBaseRegistration && !normalizedProofWitnesses.some((witness) =>
    witness.kind === 'file'
    && witness.sourceId === descriptor.sourceId
    && normalizeRelativePath(witness.relativePath) === 'Configuration.xml'
  )) {
    return failure('missing', `Базовый объект ${requestedName} не подтверждён регистрацией в Configuration.xml.`);
  }

  const witnesses = dedupeConsistentWitnesses([descriptorWitness, ...normalizedProofWitnesses]);
  if (!witnesses) {
    return failure('missing', `SHA-256 доказательств объекта ${requestedName} противоречат друг другу.`);
  }
  return { status: 'resolved', descriptor, witnesses };
}

function descriptorToWitness(descriptor: ConfigurationRootReferenceDescriptor): MergeFileWitness | undefined {
  if (!isNonEmptyString(descriptor.sourceId) || !isSafeRelativePath(descriptor.relativePath)) {
    return undefined;
  }
  const expectedHash = normalizeSha256(descriptor.expectedHash);
  if (!expectedHash) {
    return undefined;
  }
  return { sourceId: descriptor.sourceId, relativePath: descriptor.relativePath, expectedHash, kind: 'file' };
}

function normalizeWitness(witness: MergeFileWitness): MergeFileWitness | undefined {
  if (!witness || !isNonEmptyString(witness.sourceId) || !isSafeRelativePath(witness.relativePath)) {
    return undefined;
  }
  if (witness.kind !== undefined && witness.kind !== 'file' && witness.kind !== 'directory') {
    return undefined;
  }
  const expectedHash = normalizeSha256(witness.expectedHash);
  if (!expectedHash) {
    return undefined;
  }
  return { ...witness, expectedHash };
}

function dedupeConsistentWitnesses(witnesses: readonly MergeFileWitness[]): readonly MergeFileWitness[] | undefined {
  const hashesByPath = new Map<string, string>();
  const byExactKey = new Map<string, MergeFileWitness>();

  for (const witness of witnesses) {
    const pathKey = `${witness.sourceId}\0${normalizeRelativePath(witness.relativePath)}`;
    const existingHash = hashesByPath.get(pathKey);
    if (existingHash !== undefined && existingHash !== witness.expectedHash) {
      return undefined;
    }
    hashesByPath.set(pathKey, witness.expectedHash);

    const exactKey = `${pathKey}\0${witness.kind ?? ''}`;
    if (!byExactKey.has(exactKey)) {
      byExactKey.set(exactKey, witness);
    }
  }

  return Array.from(byExactKey.values());
}

function descriptorsFor(
  catalog: ReadonlyMap<string, readonly ConfigurationRootReferenceDescriptor[]>,
  requestedName: string
): ConfigurationRootReferenceDescriptor[] {
  return (catalog.get(requestedName) ?? []).filter((descriptor) => matchesName(descriptor, requestedName));
}

function matchesName(descriptor: ConfigurationRootReferenceDescriptor, normalizedName: string): boolean {
  return Boolean(descriptor && typeof descriptor.qualifiedName === 'string'
    && normalizeReferenceValue(descriptor.qualifiedName) === normalizedName);
}

function sameCapturedDescriptor(
  selected: ConfigurationRootReferenceDescriptor,
  incoming: ConfigurationRootReferenceDescriptor
): boolean {
  const selectedHash = normalizeSha256(selected.expectedHash);
  const incomingHash = normalizeSha256(incoming.expectedHash);
  return selectedHash !== undefined
    && selectedHash === incomingHash
    && normalizeReferenceValue(selected.qualifiedName) === normalizeReferenceValue(incoming.qualifiedName)
    && selected.metadataType === incoming.metadataType
    && selected.sourceId === incoming.sourceId
    && selected.relativePath === incoming.relativePath;
}

function hasExpectedQNameKind(qualifiedName: string, targetType: 'Language' | 'Role'): boolean {
  if (typeof qualifiedName !== 'string') {
    return false;
  }
  const normalized = qualifiedName.trim().normalize('NFC');
  const separator = normalized.indexOf('.');
  return separator > 0
    && separator < normalized.length - 1
    && normalizeReferenceValue(normalized.slice(0, separator)) === normalizeReferenceValue(targetType);
}

function normalizeSha256(value: string): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim().replace(SHA256_PREFIX, '').toLocaleLowerCase('en-US');
  return RAW_SHA256.test(normalized) ? normalized : undefined;
}

function isNonEmptyString(value: string): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function isSafeRelativePath(value: string): boolean {
  if (!isNonEmptyString(value)) {
    return false;
  }
  const normalized = normalizeRelativePath(value);
  return !normalized.startsWith('/')
    && !/^[a-z]:/iu.test(normalized)
    && !normalized.split('/').some((segment) => segment === '..');
}

function normalizeRelativePath(value: string): string {
  return value.replace(/\\/gu, '/');
}

function failure(
  status: 'missing' | 'removed' | 'wrongType' | 'ambiguous',
  reason: string
): ConfigurationRootReferenceResolution {
  return { status, reason };
}
