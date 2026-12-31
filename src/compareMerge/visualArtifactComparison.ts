import * as fs from 'fs/promises';
import * as path from 'path';

import { compareCodeUnits } from '../utils/compareCodeUnits';
import { isDataCompositionSchema } from '../templateEditor/previewCoreHtml';
import { trimTrailingPathSeparators } from './normalizedFilePath';
import type { CompareTreeNode } from './compareTreeTypes';

export type VisualArtifactDiffKind = 'form' | 'dcs' | 'template';

export interface VisualArtifactComparisonReference {
  readonly nodeId: string;
  readonly kind: VisualArtifactDiffKind;
  readonly label: string;
  readonly leftFilePath?: string;
  readonly rightFilePath?: string;
  readonly leftModulePath?: string;
  readonly rightModulePath?: string;
}

export interface VisualArtifactComparisonSnapshot {
  readonly kind: VisualArtifactDiffKind;
  readonly label: string;
  readonly leftText: string;
  readonly rightText: string;
  readonly leftModuleText?: string;
  readonly rightModuleText?: string;
}

export type VisualArtifactComparisonResolution =
  | { readonly ok: true; readonly snapshot: VisualArtifactComparisonSnapshot }
  | { readonly ok: false; readonly message: string };

export interface CollectVisualArtifactComparisonsInput {
  readonly root: CompareTreeNode;
  readonly leftRootPath: string;
  readonly rightRootPath: string;
}

const VISUAL_OWNER_KINDS = new Map<string, VisualArtifactDiffKind>([
  ['Form', 'form'],
  ['CommonForm', 'form'],
  ['Template', 'template'],
  ['CommonTemplate', 'template'],
]);

/** Walks the canonical compare tree and indexes form/DCS/template nodes for visual semantic diffs. */
export function collectVisualArtifactComparisons(
  input: CollectVisualArtifactComparisonsInput,
): ReadonlyMap<string, VisualArtifactComparisonReference> {
  const refs = new Map<string, VisualArtifactComparisonReference>();

  const visit = (node: CompareTreeNode, ownerNode?: CompareTreeNode): void => {
    const directRef = extractDirectVisualReference(node, ownerNode, input.leftRootPath, input.rightRootPath);
    if (directRef) {
      refs.set(node.id, directRef);
      if (ownerNode && !refs.has(ownerNode.id)) {
        refs.set(ownerNode.id, { ...directRef, nodeId: ownerNode.id, label: ownerNode.label || directRef.label });
      } else if (ownerNode && directRef.kind === 'dcs' && refs.get(ownerNode.id)?.kind === 'template') {
        refs.set(ownerNode.id, { ...directRef, nodeId: ownerNode.id, label: ownerNode.label || directRef.label });
      }
    }

    const nextOwner = node.kind === 'metadataOwner' ? node : ownerNode;
    for (const child of node.children) {
      visit(child, nextOwner);
    }

    // If a Form/Template owner itself carries file identities (e.g. leftOnly/rightOnly), bind it too.
    if (node.kind === 'metadataOwner' && !refs.has(node.id)) {
      const childVisual = node.children.map((child) => refs.get(child.id)).find((ref) => ref !== undefined);
      if (childVisual) {
        refs.set(node.id, { ...childVisual, nodeId: node.id, label: node.label || childVisual.label });
      } else {
        const ownerRef = extractOwnerFallbackReference(node, input.leftRootPath, input.rightRootPath);
        if (ownerRef) {
          refs.set(node.id, ownerRef);
        }
      }
    }
  };

  visit(input.root, undefined);
  return refs;
}

/** Projects canonical node IDs present in root to their visual diff kind for the webview payload. */
export function listVisualArtifactDiffKinds(
  root: CompareTreeNode,
  references: ReadonlyMap<string, VisualArtifactComparisonReference>,
): Record<string, VisualArtifactDiffKind> {
  const result: Record<string, VisualArtifactDiffKind> = {};
  if (references.size === 0) {
    return result;
  }
  const present = new Set<string>();
  const walk = (node: CompareTreeNode): void => {
    present.add(node.id);
    for (const child of node.children) {
      walk(child);
    }
  };
  walk(root);

  for (const nodeId of [...references.keys()].sort(compareCodeUnits)) {
    const ref = references.get(nodeId);
    if (ref && present.has(nodeId)) {
      result[nodeId] = ref.kind;
    }
  }
  return result;
}

/** Reads both sides safely inside configuration roots and prepares snapshot text for preview-core. */
export async function resolveVisualArtifactComparison(input: {
  readonly nodeId: string;
  readonly reference?: VisualArtifactComparisonReference;
  readonly leftRootPath: string;
  readonly rightRootPath: string;
}): Promise<VisualArtifactComparisonResolution> {
  const ref = input.reference;
  if (!ref || ref.nodeId !== input.nodeId) {
    return { ok: false, message: 'Визуальное сравнение для этого узла недоступно. Обновите сравнение.' };
  }

  try {
    const [leftText, rightText] = await Promise.all([
      readContainedOptionalUtf8(input.leftRootPath, ref.leftFilePath),
      readContainedOptionalUtf8(input.rightRootPath, ref.rightFilePath),
    ]);

    if (leftText === null || rightText === null) {
      return { ok: false, message: 'Путь к файлу сравнения выходит за пределы каталога конфигурации.' };
    }
    if (leftText === '' && rightText === '') {
      return { ok: false, message: 'Не удалось прочитать ни одну из сторон для визуального сравнения.' };
    }

    let kind: VisualArtifactDiffKind = ref.kind;
    if (kind === 'template' && (isDataCompositionSchema(leftText) || isDataCompositionSchema(rightText))) {
      kind = 'dcs';
    }

    if (kind === 'form') {
      const [leftModule, rightModule] = await Promise.all([
        readContainedOptionalUtf8(input.leftRootPath, ref.leftModulePath),
        readContainedOptionalUtf8(input.rightRootPath, ref.rightModulePath),
      ]);
      if (leftModule === null || rightModule === null) {
        return { ok: false, message: 'Путь к модулю формы выходит за пределы каталога конфигурации.' };
      }
      const hasModule = leftModule !== '' || rightModule !== '';
      return {
        ok: true,
        snapshot: {
          kind,
          label: ref.label,
          leftText,
          rightText,
          ...(hasModule ? { leftModuleText: leftModule, rightModuleText: rightModule } : {}),
        },
      };
    }

    return {
      ok: true,
      snapshot: { kind, label: ref.label, leftText, rightText },
    };
  } catch {
    return { ok: false, message: 'Не удалось прочитать файлы для визуального сравнения.' };
  }
}

function extractDirectVisualReference(
  node: CompareTreeNode,
  ownerNode: CompareTreeNode | undefined,
  leftRootPath: string,
  rightRootPath: string,
): VisualArtifactComparisonReference | undefined {
  let kind: VisualArtifactDiffKind | undefined;
  if (node.kind === 'formXml') {
    kind = 'form';
  } else if (node.kind === 'dcsXml') {
    kind = 'dcs';
  } else if (node.kind === 'fileArtifact' && isTemplateXmlNode(node)) {
    kind = 'template';
  }
  if (!kind) {
    return undefined;
  }

  const paths = extractSidePaths(node, leftRootPath, rightRootPath);
  if (!paths.leftFilePath && !paths.rightFilePath) {
    return undefined;
  }

  const label = ownerNode?.presentation?.qualifiedName || ownerNode?.label || node.presentation?.qualifiedName || node.label;
  return {
    nodeId: node.id,
    kind,
    label,
    leftFilePath: paths.leftFilePath,
    rightFilePath: paths.rightFilePath,
    ...(kind === 'form'
      ? {
          leftModulePath: deriveFormModulePath(paths.leftFilePath),
          rightModulePath: deriveFormModulePath(paths.rightFilePath),
        }
      : {}),
  };
}

function extractOwnerFallbackReference(
  ownerNode: CompareTreeNode,
  leftRootPath: string,
  rightRootPath: string,
): VisualArtifactComparisonReference | undefined {
  const metadataType = ownerNode.presentation?.metadataType;
  const kind = metadataType ? VISUAL_OWNER_KINDS.get(metadataType) : undefined;
  if (!kind) {
    return undefined;
  }
  const paths = extractSidePaths(ownerNode, leftRootPath, rightRootPath);
  const fileSuffix = kind === 'form' ? path.join('Ext', 'Form.xml') : path.join('Ext', 'Template.xml');
  const leftFilePath = deriveOwnerArtifactPath(paths.leftFilePath, fileSuffix);
  const rightFilePath = deriveOwnerArtifactPath(paths.rightFilePath, fileSuffix);
  if (!leftFilePath && !rightFilePath) {
    return undefined;
  }
  return {
    nodeId: ownerNode.id,
    kind,
    label: ownerNode.presentation?.qualifiedName || ownerNode.label,
    leftFilePath,
    rightFilePath,
    ...(kind === 'form'
      ? {
          leftModulePath: deriveFormModulePath(leftFilePath),
          rightModulePath: deriveFormModulePath(rightFilePath),
        }
      : {}),
  };
}

function extractSidePaths(
  node: CompareTreeNode,
  leftRootPath: string,
  rightRootPath: string,
): { leftFilePath?: string; rightFilePath?: string } {
  const identities = node.presentation?.identities ?? [];
  let leftFilePath = identities.find((item) => item.side === 'left' && item.filePath)?.filePath;
  let rightFilePath = identities.find((item) => item.side === 'right' && item.filePath)?.filePath;

  if (!leftFilePath && node.mergeState?.targetFilePath) {
    leftFilePath = node.mergeState.targetFilePath;
  }
  if (node.payloadRef?.startsWith('fileOperation:')) {
    const rel = node.payloadRef.slice('fileOperation:'.length);
    if (rel && !path.isAbsolute(rel)) {
      if (!leftFilePath && node.status !== 'rightOnly') {
        leftFilePath = path.join(leftRootPath, rel);
      }
      if (!rightFilePath && node.status !== 'leftOnly') {
        rightFilePath = path.join(rightRootPath, rel);
      }
    }
  }
  if (leftFilePath && !rightFilePath && node.status === 'changed') {
    const rel = path.relative(leftRootPath, leftFilePath);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      rightFilePath = path.join(rightRootPath, rel);
    }
  }
  return { leftFilePath, rightFilePath };
}

function isTemplateXmlNode(node: CompareTreeNode): boolean {
  const payload = node.payloadRef?.toLocaleLowerCase('en-US') ?? '';
  const target = node.mergeState?.targetFilePath?.toLocaleLowerCase('en-US') ?? '';
  const label = node.label.toLocaleLowerCase('en-US');
  return label === 'template.xml' || payload.endsWith('/template.xml') || payload.endsWith('\\template.xml')
    || target.endsWith('/template.xml') || target.endsWith('\\template.xml');
}

function deriveFormModulePath(formXmlPath: string | undefined): string | undefined {
  if (!formXmlPath) {
    return undefined;
  }
  return path.join(path.dirname(formXmlPath), 'Form', 'Module.bsl');
}

function deriveOwnerArtifactPath(descriptorOrContainer: string | undefined, suffix: string): string | undefined {
  if (!descriptorOrContainer) {
    return undefined;
  }
  const container = descriptorOrContainer.toLocaleLowerCase('en-US').endsWith('.xml')
    ? descriptorOrContainer.slice(0, -4)
    : descriptorOrContainer;
  return path.join(container, suffix);
}

/**
 * Returns file UTF-8 text (BOM stripped), '' if missing, or null if outside rootPath.
 */
async function readContainedOptionalUtf8(rootPath: string, filePath: string | undefined): Promise<string | null> {
  if (!filePath) {
    return '';
  }
  const resolvedRoot = trimTrailingPathSeparators(path.resolve(rootPath));
  const resolvedFile = path.resolve(filePath);
  if (!isPathInside(resolvedRoot, resolvedFile)) {
    return null;
  }
  try {
    const [realRoot, realFile] = await Promise.all([fs.realpath(resolvedRoot), fs.realpath(resolvedFile)]);
    if (!isPathInside(trimTrailingPathSeparators(realRoot), realFile)) {
      return null;
    }
    const content = await fs.readFile(realFile, 'utf8');
    return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return '';
    }
    throw error;
  }
}

function isPathInside(rootDir: string, candidate: string): boolean {
  const rel = path.relative(rootDir, candidate);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}
