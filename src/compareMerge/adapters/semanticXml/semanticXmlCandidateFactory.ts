import type { ExecutableCandidateFactory, XmlPatchPayload } from '../mergeAdapter';
import type { MergeCandidate } from '../../merge/mergePreview';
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
    let leftXml: string;
    if (readTargetSnapshot) {
      try {
        leftXml = await readTargetSnapshot();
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
      if (hashXmlText(leftXml) !== patch.expectedOldHash) {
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

    const xmlPatch: XmlPatchPayload = {
      ...patch,
      newHash: hashXmlText(applyXmlPatch(leftXml, patch)),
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
