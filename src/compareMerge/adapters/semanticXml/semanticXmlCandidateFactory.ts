import type { ExecutableCandidateFactory, XmlPatchPayload } from '../mergeAdapter';
import type { MergeCandidate } from '../../merge/mergePreview';
import {
  getPreviewMaterializationCache,
  hashXmlPatchDescriptor,
  normalizeScopePathKey,
} from '../../merge/previewMaterializationScope';
import { applyXmlPatch, hashXmlText } from '../../xml/xmlPatch';

export interface DetachedXmlCandidateFactoryInput {
  readonly candidateKind: 'xmlNodeReplace' | 'xmlNodeInsert' | 'xmlNodeMove' | 'xmlNodeDelete';
  readonly previewEffect?: 'replace';
  readonly sourceId: string;
  readonly snapshotId: string;
  readonly nodeId: string;
  readonly targetFilePath: string;
  readonly targetUri: string;
  readonly patch: XmlPatchPayload;
  readonly readTargetSnapshot?: () => Promise<string>;
  readonly leftSnapshot?: string;
}

/**
 * Creates a merge candidate factory detached from DOM trees and CompareContext.
 * When `readTargetSnapshot` is provided, no full target XML string is retained in memory.
 */
export function createDetachedXmlCandidateFactory(
  input: DetachedXmlCandidateFactoryInput
): ExecutableCandidateFactory {
  const {
    candidateKind,
    previewEffect,
    sourceId,
    snapshotId,
    nodeId,
    targetFilePath,
    targetUri,
    patch,
    readTargetSnapshot,
  } = input;
  const retainedSnapshot = readTargetSnapshot ? undefined : input.leftSnapshot;

  return async () => {
    const scopeCache = getPreviewMaterializationCache();
    let leftXml: string;
    if (readTargetSnapshot) {
      let actualHash: string;
      try {
        if (scopeCache) {
          const cacheKey = normalizeScopePathKey(targetFilePath);
          let pending = scopeCache.xmlSnapshots.get(cacheKey);
          if (!pending) {
            pending = readTargetSnapshot().then(
              (text) => ({ text, hash: hashXmlText(text) }),
              (error) => {
                scopeCache.xmlSnapshots.delete(cacheKey);
                throw error;
              },
            );
            scopeCache.xmlSnapshots.set(cacheKey, pending);
          }
          const loaded = await pending;
          leftXml = loaded.text;
          actualHash = loaded.hash;
        } else {
          leftXml = await readTargetSnapshot();
          actualHash = hashXmlText(leftXml);
        }
      } catch (error) {
        return {
          ok: false,
          diagnostics: [{
            severity: 'error',
            code: 'MERGE_PLAN_CONFLICT',
            phase: 'preview',
            sourceId,
            path: targetFilePath,
            nodeId,
            blocking: true,
            suggestedAction: `Не удалось прочитать целевой XML для построения preview: ${error instanceof Error ? error.message : String(error)}`,
          }],
        };
      }
      if (actualHash !== patch.expectedOldHash) {
        return {
          ok: false,
          diagnostics: [{
            severity: 'error',
            code: 'MERGE_PLAN_CONFLICT',
            phase: 'preview',
            sourceId,
            path: targetFilePath,
            nodeId,
            blocking: true,
            suggestedAction: 'Целевой XML изменился после сравнения. Повторите сравнение.',
          }],
        };
      }
    } else {
      leftXml = retainedSnapshot ?? '';
    }

    const newHash = scopeCache && patch.semanticKind !== undefined
      ? hashXmlPatchDescriptor(patch)
      : hashXmlText(applyXmlPatch(leftXml, patch));
    const xmlPatch: XmlPatchPayload = {
      ...patch,
      newHash,
    };
    const candidate: MergeCandidate & { xmlPatch: XmlPatchPayload } = {
      kind: candidateKind,
      sourceId,
      snapshotId,
      nodeId,
      targetUri,
      ...(previewEffect ? { previewEffect } : {}),
      expectedOldHash: xmlPatch.expectedOldHash,
      newHash: xmlPatch.newHash,
      xmlPatch,
    };
    return { ok: true, candidate };
  };
}
