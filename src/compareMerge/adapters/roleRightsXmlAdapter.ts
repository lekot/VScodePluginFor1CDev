import { createHash } from 'crypto';
import * as path from 'path';

import type { AdapterCompareInput, AdapterCompareResult, MergeAdapter, XmlPatchPayload } from './mergeAdapter';
import { buildXmlAdapterResult } from './semanticXml/semanticXmlAdapter';
import { namespaceUriForName, normalizeReferenceValue } from './semanticXml/semanticXmlIdentity';
import { getNormalizedMetadataReferenceSet } from './semanticXml/semanticXmlSourceWitnesses';
import { ROLE_RIGHTS_NAMESPACE } from './semanticXml/semanticXmlRights';
import { localFilePath } from './semanticXml/semanticXmlAdapterUtils';
import { projectRoleRightsPair, type RoleRightsProjectionIssue } from './roleRightsEffectiveProjection';
import { parseXmlAddressPointer } from '../xml/xmlAddress';
import { normalizeXmlNameFast } from '../xml/xmlFastNormalize';

const RIGHTS_STRUCTURES = new Set(['Rights', 'object', 'right', 'restrictionByCondition', 'restrictionTemplate']);

export const roleRightsXmlAdapter: MergeAdapter = {
  kind: 'roleRightsXml',
  async compare(input: AdapterCompareInput): Promise<AdapterCompareResult> {
    const container = input.match.left?.containerPath ?? input.match.right?.containerPath ?? '';
    const filePath = path.join(container, 'Ext', 'Rights.xml');
    const targetFilePath = input.artifactPaths?.left ?? filePath;
    const sourceFilePath = input.artifactPaths?.right
      ?? (input.match.right ? path.join(input.match.right.containerPath, 'Ext', 'Rights.xml') : undefined);
    const projection = projectRoleRightsPair({ targetXml: input.snapshots.left, sourceXml: input.snapshots.right });
    const rawSourceWitness = physicalSourceWitness(input, sourceFilePath);
    const compareInput: AdapterCompareInput = {
      ...input,
      semanticContextWitnesses: rawSourceWitness
        ? [...(input.semanticContextWitnesses ?? []), rawSourceWitness]
        : input.semanticContextWitnesses,
      snapshots: { left: input.snapshots.left, right: projection.comparisonSourceXml },
      parsedSnapshots: {
        left: input.parsedSnapshots?.left,
        right: projection.comparisonSourceXml === input.snapshots.right ? input.parsedSnapshots?.right : undefined,
      },
    };
    const result = await buildXmlAdapterResult(compareInput, {
      adapterKind: 'roleRightsXml',
      rootLabel: 'Права роли',
      rootKind: 'roleRightsXml',
      nodeIdPrefix: 'roleRightsXml',
      targetFilePath,
      sourceFilePath,
      semanticKind: 'roleRightsXml',
      elementKind: ({ element }) => {
        const name = localName(element.name);
        return name === 'object' ? 'roleRightsObject' : name === 'right' ? 'roleRight' : name === 'restrictionTemplate' ? 'roleRestrictionTemplate' : 'xmlElement';
      },
      knownComplexElement: ({ element }) => namespaceUriForName(element.dom) === ROLE_RIGHTS_NAMESPACE && RIGHTS_STRUCTURES.has(localName(element.name)),
    });

    const rawWitnessIssue = conflictingSourceWitness(input, rawSourceWitness);
    const issues = rawWitnessIssue
      ? [...projection.issues, { scope: 'file' as const, reason: rawWitnessIssue }]
      : projection.issues;
    const withIssues = applyRoleRightsProjectionIssues(result, issues, targetFilePath);
    return markUnavailableRightsObjectsReadOnly(
      withIssues,
      input.semanticValidationContext?.configurationName,
      input.semanticValidationContext?.availableMetadataReferences,
      input.addableMetadataReferences,
      targetFilePath,
    );
  },
};

function markUnavailableRightsObjectsReadOnly(
  result: AdapterCompareResult,
  targetConfigurationName: string | undefined,
  availableMetadataReferences: readonly string[] | undefined,
  addableMetadataReferences: readonly string[] | undefined,
  targetFilePath: string,
): AdapterCompareResult {
  if (!targetConfigurationName && availableMetadataReferences === undefined) {return result;}
  const targetKey = targetConfigurationName ? normalizeName(targetConfigurationName) : undefined;
  const availableSet = availableMetadataReferences !== undefined
    ? getNormalizedMetadataReferenceSet(availableMetadataReferences)
    : undefined;
  const addableSet = addableMetadataReferences
    ? getNormalizedMetadataReferenceSet(addableMetadataReferences)
    : undefined;
  const candidateFactories = new Map(result.candidateFactories);
  let changed = false;
  const visit = (node: AdapterCompareResult['nodes'][number]): AdapterCompareResult['nodes'][number] => {
    const children = node.children.map(visit);
    if (node.kind === 'roleRightsObject' && node.status === 'rightOnly' && node.mergeable) {
      const pointer = node.payloadRef?.startsWith('xmlPatch:') ? node.payloadRef.slice('xmlPatch:'.length) : undefined;
      if (pointer) {
        let segments: ReturnType<typeof parseXmlAddressPointer> | undefined;
        try {segments = parseXmlAddressPointer(pointer);} catch {segments = undefined;}
        const objSeg = segments?.find((seg) => seg.localName === 'object' && seg.selector.startsWith('rights-object='));
        const qualified = objSeg?.selector.slice('rights-object='.length) ?? '';
        const parts = qualified.split('.');
        if (parts.length >= 2) {
          const typeKey = normalizeName(parts[0]!);
          if (typeKey === 'configuration') {
            const otherName = parts.slice(1).join('.');
            if (targetKey && otherName && normalizeName(otherName) !== targetKey) {
              candidateFactories.delete(node.id);
              changed = true;
              return {
                ...node,
                mergeable: false,
                mergeState: {
                  state: 'readOnly',
                  reason: `Право относится к корневой конфигурации источника «${otherName}», а не к целевой «${targetConfigurationName}».`,
                  targetFilePath,
                },
                children,
              };
            }
          } else if (availableSet !== undefined) {
            const rootRef = normalizeReferenceValue(parts.slice(0, 2).join('.'));
            if (!availableSet.has(rootRef) && !(addableSet?.has(rootRef) ?? false)) {
              candidateFactories.delete(node.id);
              changed = true;
              return {
                ...node,
                mergeable: false,
                mergeState: {
                  state: 'readOnly',
                  reason: `Объект прав «${qualified}» отсутствует в целевой конфигурации и не может быть добавлен в текущем сравнении.`,
                  targetFilePath,
                },
                children,
              };
            }
          }
        }
      }
    }
    return children.some((child, i) => child !== node.children[i]) ? { ...node, children } : node;
  };
  const nodes = result.nodes.map(visit);
  return changed ? { ...result, nodes, candidateFactories } : result;
}

function physicalSourceWitness(input: AdapterCompareInput, sourcePath?: string): NonNullable<XmlPatchPayload['sourceWitnesses']>[number] | undefined {
  if (!sourcePath) {return undefined;}
  const inventoryRoot = path.resolve(localFilePath(input.rightInventory.rootPath));
  const absolutePath = path.resolve(localFilePath(sourcePath));
  const relativePath = path.relative(inventoryRoot, absolutePath).replace(/\\/gu, '/');
  if (!relativePath || relativePath === '.' || relativePath === '..' || relativePath.startsWith('../') || path.isAbsolute(relativePath)) {
    return undefined;
  }
  const sourceId = input.session.state.sources.find((source) => source.side === 'right')?.sourceId ?? 'right-source';
  return {
    sourceId,
    relativePath,
    expectedHash: createHash('sha256').update(Buffer.from(input.snapshots.right, 'utf8')).digest('hex'),
    kind: 'file',
  };
}

function conflictingSourceWitness(
  input: AdapterCompareInput,
  physical: NonNullable<XmlPatchPayload['sourceWitnesses']>[number] | undefined,
): string | undefined {
  if (!physical) {return 'Не удалось подтвердить физический файл Rights.xml для фиксации исходного SHA-256.';}
  const existing = (input.semanticContextWitnesses ?? []).find((witness) =>
    witness.sourceId === physical.sourceId && normalizePath(witness.relativePath) === normalizePath(physical.relativePath),
  );
  if (!existing || normalizeHash(existing.expectedHash) === physical.expectedHash) {return undefined;}
  return 'Снимок и физический SHA-256 Rights.xml противоречат друг другу; перенос доступен только для чтения.';
}

interface IndexedProjectionIssue {
  readonly order: number;
  readonly issue: RoleRightsProjectionIssue;
}

interface RoleRightsIssueIndex {
  readonly fileIssues: readonly IndexedProjectionIssue[];
  readonly policyByName: ReadonlyMap<string, readonly IndexedProjectionIssue[]>;
  readonly rightByObjAndRight: ReadonlyMap<string, readonly IndexedProjectionIssue[]>;
  readonly rightByObj: ReadonlyMap<string, readonly IndexedProjectionIssue[]>;
}

function indexRoleRightsIssues(issues: readonly RoleRightsProjectionIssue[]): RoleRightsIssueIndex {
  const fileIssues: IndexedProjectionIssue[] = [];
  const policyByName = new Map<string, IndexedProjectionIssue[]>();
  const rightByObjAndRight = new Map<string, IndexedProjectionIssue[]>();
  const rightByObj = new Map<string, IndexedProjectionIssue[]>();
  for (let order = 0; order < issues.length; order += 1) {
    const issue = issues[order]!;
    const entry: IndexedProjectionIssue = { order, issue };
    if (issue.scope === 'file') {
      fileIssues.push(entry);
    } else if (issue.scope === 'policy') {
      if (issue.policyName) {
        const list = policyByName.get(issue.policyName);
        if (list) { list.push(entry); } else { policyByName.set(issue.policyName, [entry]); }
      }
    } else if (issue.objectQualifiedName && issue.rightName) {
      const objKey = normalizeName(issue.objectQualifiedName);
      const rightKey = normalizeName(issue.rightName);
      const pairKey = `${objKey}\0${rightKey}`;
      const byPair = rightByObjAndRight.get(pairKey);
      if (byPair) { byPair.push(entry); } else { rightByObjAndRight.set(pairKey, [entry]); }
      const byObj = rightByObj.get(objKey);
      if (byObj) { byObj.push(entry); } else { rightByObj.set(objKey, [entry]); }
    }
  }
  return { fileIssues, policyByName, rightByObjAndRight, rightByObj };
}

export function applyRoleRightsProjectionIssues(
  result: AdapterCompareResult,
  issues: readonly RoleRightsProjectionIssue[],
  targetFilePath: string,
): AdapterCompareResult {
  if (issues.length === 0) {return result;}
  const issueIndex = indexRoleRightsIssues(issues);
  const candidateFactories = new Map(result.candidateFactories);
  const remaining = new Set(issues);
  const nodes = result.nodes.map((node) => rewriteNode(node, issueIndex, remaining, candidateFactories, targetFilePath));
  const unmatched = [...remaining].map((issue) => issueNode(issue, targetFilePath));
  return { ...result, nodes: [...nodes, ...unmatched], candidateFactories };
}

function rewriteNode(
  node: AdapterCompareResult['nodes'][number],
  issueIndex: RoleRightsIssueIndex,
  remaining: Set<RoleRightsProjectionIssue>,
  candidateFactories: Map<string, AdapterCompareResult['candidateFactories'] extends ReadonlyMap<string, infer T> ? T : never>,
  targetFilePath: string,
): AdapterCompareResult['nodes'][number] {
  const affected = collectMatchingIssues(node, issueIndex);
  for (const issue of affected) {remaining.delete(issue);}
  const children = node.children.map((child) => rewriteNode(child, issueIndex, remaining, candidateFactories, targetFilePath));
  if (affected.length === 0) {return { ...node, children };}
  candidateFactories.delete(node.id);
  const reason = affected.map((issue) => issue.reason).join(' ');
  return {
    ...node,
    mergeable: false,
    conflict: { kind: 'unsupported', blocking: true, message: reason },
    mergeState: { state: 'blocked', reason, targetFilePath },
    children,
  };
}

function collectMatchingIssues(
  node: AdapterCompareResult['nodes'][number],
  issueIndex: RoleRightsIssueIndex,
): RoleRightsProjectionIssue[] {
  const collected: IndexedProjectionIssue[] = [];
  if (issueIndex.fileIssues.length > 0) {
    collected.push(...issueIndex.fileIssues);
  }
  if (node.kind === 'xmlProperty' && issueIndex.policyByName.size > 0) {
    const policyHits = issueIndex.policyByName.get(node.label);
    if (policyHits) {collected.push(...policyHits);}
  }
  if (issueIndex.rightByObj.size > 0) {
    const pointer = node.payloadRef?.startsWith('xmlPatch:') ? node.payloadRef.slice('xmlPatch:'.length) : undefined;
    if (pointer) {
      let segments: ReturnType<typeof parseXmlAddressPointer> | undefined;
      try {segments = parseXmlAddressPointer(pointer);} catch {segments = undefined;}
      if (segments) {
        let objectSegment: string | undefined;
        let objectCount = 0;
        const rightKeys: string[] = [];
        for (const segment of segments) {
          if (segment.localName === 'object' && segment.selector.startsWith('rights-object=')) {
            objectCount += 1;
            objectSegment = segment.selector.slice('rights-object='.length);
          } else if (segment.localName === 'right' && segment.selector.startsWith('rights-right=')) {
            rightKeys.push(normalizeName(segment.selector.slice('rights-right='.length)));
          }
        }
        if (objectCount === 1 && objectSegment !== undefined) {
          const objKey = normalizeName(objectSegment);
          if (rightKeys.length > 0) {
            const seen = new Set<number>();
            for (const rightKey of rightKeys) {
              const hits = issueIndex.rightByObjAndRight.get(`${objKey}\0${rightKey}`);
              if (!hits) {continue;}
              for (const hit of hits) {
                if (!seen.has(hit.order)) {
                  seen.add(hit.order);
                  collected.push(hit);
                }
              }
            }
          } else if (node.id.length > 0 && node.kind === 'roleRightsObject') {
            const hits = issueIndex.rightByObj.get(objKey);
            if (hits) {collected.push(...hits);}
          }
        }
      }
    }
  }
  if (collected.length === 0) {return [];}
  if (collected.length > 1) {collected.sort((left, right) => left.order - right.order);}
  const unique: RoleRightsProjectionIssue[] = [];
  let prevOrder = -1;
  for (const entry of collected) {
    if (entry.order !== prevOrder) {
      prevOrder = entry.order;
      unique.push(entry.issue);
    }
  }
  return unique;
}

function issueNode(issue: RoleRightsProjectionIssue, targetFilePath: string): AdapterCompareResult['nodes'][number] {
  const identity = issue.scope === 'right'
    ? `${issue.objectQualifiedName ?? 'Объект'} / ${issue.rightName ?? 'право'}`
    : issue.policyName ? `Политика ${issue.policyName}` : 'Права роли';
  const reason = issue.reason;
  return {
    id: `roleRightsXml:projection-blocker:${encodeURIComponent(identity)}`,
    label: identity,
    kind: 'roleRightsProjectionBlocker',
    status: 'changed',
    mergeable: false,
    conflict: { kind: 'unsupported', blocking: true, message: reason },
    mergeState: { state: 'blocked', reason, targetFilePath },
    children: [],
  };
}

function normalizeName(value: string): string {
  return normalizeXmlNameFast(value);
}

function normalizePath(value: string): string {
  const normalized = value.replace(/\\/gu, '/');
  return process.platform === 'win32' ? normalized.toLocaleLowerCase('en-US') : normalized;
}

function normalizeHash(value: string): string {
  return value.startsWith('sha256:') ? value.slice('sha256:'.length).toLowerCase() : value.toLowerCase();
}

function localName(name: string): string {
  return name.includes(':') ? name.slice(name.lastIndexOf(':') + 1) : name;
}
