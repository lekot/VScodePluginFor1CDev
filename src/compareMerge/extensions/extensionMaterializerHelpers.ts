export function decodeXml(content: Buffer): string {
  return content.toString('utf8').replace(/^\\uFEFF/u, '');
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isDefined<T>(value: T | undefined): value is T {
  return value !== undefined;
}
import { MISSING_TARGET_HASH, type MergeFileWitness } from '../merge/mergePreview';
import type { MergePathSnapshot } from '../merge/mergeSnapshot';


export function dedupeWitnesses(witnesses: readonly MergeFileWitness[]): MergeFileWitness[] {
  const byKey = new Map<string, MergeFileWitness>();
  for (const witness of witnesses) {byKey.set(`${witness.sourceId}\0${witness.relativePath}\0${witness.kind ?? 'file'}`, { ...witness });}
  return [...byKey.values()];
}

export function snapshotHashOrMissing(snapshot: MergePathSnapshot): string | undefined {
  if (snapshot.state === 'missing') {return MISSING_TARGET_HASH;}
  return snapshot.type === 'file' ? snapshot.hash : undefined;
}
