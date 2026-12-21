import type { MetadataIdentityMatch } from '../domain/compareContracts';
import type { ResolvedBslInventoryFile } from './bslSourceRetention';

export type ResolvedIdentifiableBslFile = ResolvedBslInventoryFile & {
  identity: NonNullable<ResolvedBslInventoryFile['identity']>;
};

export interface CustomBslModulePair {
  readonly moduleId: string;
  readonly leftFile: ResolvedIdentifiableBslFile;
  readonly rightFile: ResolvedIdentifiableBslFile;
}

/**
 * Pairs BSL modules belonging to manually paired CF objects whose qualified names differ.
 * Matches only when there is a unique 1-to-1 candidate on each side.
 */
export function resolveCustomBslModulePairs(input: {
  readonly matches: readonly MetadataIdentityMatch[];
  readonly leftFiles: readonly ResolvedBslInventoryFile[];
  readonly rightFiles: readonly ResolvedBslInventoryFile[];
}): CustomBslModulePair[] {
  const manualMatches = input.matches.filter(
    (match) => match.matchKind === 'manual' && match.left.qualifiedName !== match.right.qualifiedName
  );
  if (manualMatches.length === 0) {
    return [];
  }

  const leftByOwner = groupByOwner(input.leftFiles);
  const rightByOwner = groupByOwner(input.rightFiles);
  const pairs: CustomBslModulePair[] = [];
  const usedLeftIds = new Set<string>();
  const usedRightIds = new Set<string>();

  for (const match of manualMatches) {
    const leftGroup = leftByOwner.get(normalizeKey(match.left.qualifiedName)) ?? [];
    const rightGroup = rightByOwner.get(normalizeKey(match.right.qualifiedName)) ?? [];
    if (leftGroup.length === 0 || rightGroup.length === 0) {
      continue;
    }
    const leftKeys = groupByModuleSlot(leftGroup);
    const rightKeys = groupByModuleSlot(rightGroup);
    for (const [slot, leftCandidates] of leftKeys) {
      const rightCandidates = rightKeys.get(slot);
      if (leftCandidates.length !== 1 || rightCandidates?.length !== 1) {
        continue;
      }
      const leftFile = leftCandidates[0]!;
      const rightFile = rightCandidates[0]!;
      if (usedLeftIds.has(leftFile.identity.moduleId) || usedRightIds.has(rightFile.identity.moduleId)) {
        continue;
      }
      usedLeftIds.add(leftFile.identity.moduleId);
      usedRightIds.add(rightFile.identity.moduleId);
      pairs.push({
        moduleId: leftFile.identity.moduleId,
        leftFile,
        rightFile,
      });
    }
  }

  return pairs;
}

function groupByOwner(files: readonly ResolvedBslInventoryFile[]): Map<string, ResolvedIdentifiableBslFile[]> {
  const result = new Map<string, ResolvedIdentifiableBslFile[]>();
  for (const file of files) {
    if (!file.identity || !file.identity.metadataType || !file.identity.objectName) {
      continue;
    }
    const typed = file as ResolvedIdentifiableBslFile;
    const owner = `${typed.identity.metadataType}.${typed.identity.objectName}`;
    const key = normalizeKey(owner);
    const list = result.get(key) ?? [];
    list.push(typed);
    result.set(key, list);
  }
  return result;
}

function groupByModuleSlot(files: readonly ResolvedIdentifiableBslFile[]): Map<string, ResolvedIdentifiableBslFile[]> {
  const result = new Map<string, ResolvedIdentifiableBslFile[]>();
  for (const file of files) {
    const kind = file.identity.moduleKind;
    const slot = kind === 'Form'
      ? (file.identity.formName ? `Form:${normalizeKey(file.identity.formName)}` : undefined)
      : kind === 'Command'
        ? (file.identity.commandName ? `Command:${normalizeKey(file.identity.commandName)}` : undefined)
        : `standard:${kind}`;
    if (!slot) {
      continue;
    }
    const list = result.get(slot) ?? [];
    list.push(file);
    result.set(slot, list);
  }
  return result;
}

function normalizeKey(value: string): string {
  return value.normalize('NFC').toLocaleLowerCase('en-US');
}
