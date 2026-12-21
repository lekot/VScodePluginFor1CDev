import { compareCodeUnits } from '../utils/compareCodeUnits';
import type { CustomMetadataPair, MetadataIdentity } from './domain/compareContracts';

export interface PairPickCandidate {
  readonly qualifiedName: string;
  readonly metadataType: string;
}

export function normalizeCustomPair(pair: CustomMetadataPair): CustomMetadataPair {
  return {
    leftQualifiedName: pair.leftQualifiedName.trim().normalize('NFC'),
    rightQualifiedName: pair.rightQualifiedName.trim().normalize('NFC'),
  };
}

export function sameCustomPair(left: CustomMetadataPair, right: CustomMetadataPair): boolean {
  const a = normalizeCustomPair(left);
  const b = normalizeCustomPair(right);
  return normalizeKey(a.leftQualifiedName) === normalizeKey(b.leftQualifiedName) &&
    normalizeKey(a.rightQualifiedName) === normalizeKey(b.rightQualifiedName);
}

/**
 * Adds a custom pair while preserving a 1-to-1 bijection: any prior pair
 * sharing the same left or right qualified name is replaced.
 */
export function addCustomPairToList(
  pairs: readonly CustomMetadataPair[],
  incoming: CustomMetadataPair
): CustomMetadataPair[] {
  const normalized = normalizeCustomPair(incoming);
  if (!normalized.leftQualifiedName || !normalized.rightQualifiedName) {
    return [...pairs];
  }
  const leftKey = normalizeKey(normalized.leftQualifiedName);
  const rightKey = normalizeKey(normalized.rightQualifiedName);
  const filtered = pairs.filter((existing) => {
    const item = normalizeCustomPair(existing);
    return normalizeKey(item.leftQualifiedName) !== leftKey &&
      normalizeKey(item.rightQualifiedName) !== rightKey;
  });
  return [...filtered, normalized];
}

export function removeCustomPairFromList(
  pairs: readonly CustomMetadataPair[],
  target: CustomMetadataPair
): CustomMetadataPair[] {
  return pairs.filter((existing) => !sameCustomPair(existing, target));
}

export function availablePairTargetsFromMetadata(
  leftMetadata: readonly MetadataIdentity[],
  rightMetadata: readonly MetadataIdentity[]
): { left: readonly PairPickCandidate[]; right: readonly PairPickCandidate[] } {
  return {
    left: toSortedCandidates(leftMetadata),
    right: toSortedCandidates(rightMetadata),
  };
}

function toSortedCandidates(identities: readonly MetadataIdentity[]): PairPickCandidate[] {
  const unique = new Map<string, PairPickCandidate>();
  for (const identity of identities) {
    if (!identity.qualifiedName || !identity.metadataType) {
      continue;
    }
    if (!unique.has(identity.qualifiedName)) {
      unique.set(identity.qualifiedName, {
        qualifiedName: identity.qualifiedName,
        metadataType: identity.metadataType,
      });
    }
  }
  return [...unique.values()].sort((a, b) => compareCodeUnits(a.qualifiedName, b.qualifiedName));
}

function normalizeKey(value: string): string {
  return value.normalize('NFC').toLocaleLowerCase('en-US');
}
