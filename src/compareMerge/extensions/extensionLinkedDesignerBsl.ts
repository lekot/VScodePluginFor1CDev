import * as path from 'path';
import { createHash } from 'crypto';
import { pathToFileURL } from 'url';

import { parseBslRoutines } from '../../bsl/routineRangeProvider';
import type { BslRoutineInfo } from '../../bsl/bslRoutineTypes';
import { fingerprintBslRoutineConditionalContexts, indexBslModuleSource, type BslModuleIdentity } from '../bsl/bslModuleIndexer';
import { diffBslModules } from '../bsl/bslRoutineDiff';
import type { AdapterCompareInput, ExecutableCandidateFactory } from '../adapters/mergeAdapter';
import type { CompareMessage } from '../domain/compareContracts';
import type { CompareTreeNode } from '../compareTreeTypes';
import type { LinkedFormModuleSnapshot } from '../linkedDesignerTypes';
import { captureBslRoutineSpan } from '../linkedDesignerRoutineSpan';
import { canonicalFormModuleId, mapLinkedModulesByTargetPath } from '../linkedDesignerContext';
import { captureMergePath } from '../merge/mergeSnapshot';
import { MISSING_TARGET_HASH } from '../merge/mergePreview';
import { hashText } from '../bsl/bslRoutineLogicalScanner';
import { elementChildren, parseXmlDocument, textContent } from '../xml/xmlDom';
import { namespaceUriForName } from '../adapters/semanticXml/semanticXmlIdentity';
import type { ExtensionIndexedObject, ExtensionMetadataIndex } from './extensionMetadataIndex';
import type { ExtensionTransferRow } from './extensionTransfer';
import { buildExtensionBslRoutineNodes } from './extensionBslRoutineProjection';
import type { ExtensionBslCapturedModule } from './extensionBslModuleTypes';
import { scanBslInterceptorBlocks } from '../../extensionSupport/cfeProject/bslInterceptorScanner';
import type { MergeFileWitness } from '../merge/mergePreview';
import { hasChangeAndValidateDecorator } from './extensionInterceptScanner';
import { matchesCapturedAdoptedOwnFormSelection, type CapturedAdoptedOwnFormSelection } from './extensionAdoptedOwnFormHost';
import { matchesCapturedOwnParentFormSelection, type CapturedOwnParentFormSelection } from './extensionOwnParentFormBslHost';
import type { AdoptedFormArtifactRecipe } from './extensionAdoptedSemanticBridge';

const LOGFORM_NAMESPACE = 'http://v8.1c.ru/8.3/xcf/logform';

export interface ExtensionLinkedRoutineSelection {
  readonly nodeId: string;
  readonly rowId: string;
  readonly moduleId: string;
  readonly candidateFactory: ExecutableCandidateFactory;
}

export interface ExtensionFormEventProjection {
  readonly context: NonNullable<AdapterCompareInput['linkedDesignerContext']>['formEventHandlers'];
  readonly module?: LinkedFormModuleSnapshot;
  readonly routineSelections: ReadonlyMap<string, ExtensionLinkedRoutineSelection>;
  readonly routineNodes: readonly CompareTreeNode[];
  readonly diagnostics: readonly CompareMessage[];
}

export function collectExtensionEventDependencies(input: {
  readonly nodes: readonly CompareTreeNode[];
  readonly capabilities: ExtensionFormEventProjection['context'];
  readonly module: LinkedFormModuleSnapshot;
  readonly output: Map<string, import('../linkedDesignerTypes').LinkedEventDependency>;
}): void {
  const byName = new Map(input.capabilities.map((item) => [item.name.trim().toLocaleLowerCase('en-US'), item]));
  for (const node of flattenNodes(input.nodes)) {
    if (!node.mergeable || node.status === 'leftOnly' || !isEventPointer(node.payloadRef ?? '')) {continue;}
    const value = node.rightValue?.trim() ?? '';
    const handlerName = eventHandlerName(value);
    if (!handlerName) {continue;}
    const capability = byName.get(handlerName.toLocaleLowerCase('en-US'));
    if (!capability) {continue;}
    input.output.set(node.id, {
      moduleId: input.module.moduleId,
      handlerName: capability.name,
      targetHasHandler: capability.targetHasHandler,
      ...(capability.incomingRoutineNodeId ? { incomingRoutineNodeId: capability.incomingRoutineNodeId } : {}),
      ...(capability.targetWitnesses?.length ? { targetWitnesses: capability.targetWitnesses } : {}),
    });
  }
}

/** Captures only a paired Form module needed to prove changed Event handler references. */
interface ExtensionFormEventInput {
  readonly row: ExtensionTransferRow;
  readonly targetRoot: ExtensionMetadataIndex;
  readonly incomingRoot: ExtensionMetadataIndex;
  readonly targetOwner: ExtensionIndexedObject;
  readonly incomingOwner: ExtensionIndexedObject;
  readonly targetFormPath: string;
  readonly sourceFormPath: string;
  readonly targetFormXml: Buffer;
  readonly sourceFormXml: Buffer;
  readonly rightSnapshotId: string;
  readonly pairedOwnForm?: CapturedAdoptedOwnFormSelection;
  readonly pairedOwnParentForm?: CapturedOwnParentFormSelection;
  /** Host-captured borrowed Form bridge recipe; only proven CFE↔CFE pairs may use it. */
  readonly pairedAdoptedForm?: AdoptedFormArtifactRecipe;
  readonly pairedAdoptedFormWitnesses?: readonly MergeFileWitness[];
}

type FormModuleFile = ExtensionIndexedObject['sidecarFiles'][number];
type ParsedBslModule = {
  readonly routines: readonly BslRoutineInfo[];
  readonly diagnostics: readonly { readonly severity: string }[];
  readonly routineConditionalContextFingerprints?: readonly string[];
};

interface CapturedFormModules {
  readonly targetModulePath: string;
  readonly targetFile?: FormModuleFile;
  readonly sourceFile?: FormModuleFile;
  readonly targetContent?: Buffer;
  readonly sourceContent?: Buffer;
  readonly failure?: string;
}

interface FormHandlerProjectionState {
  readonly input: ExtensionFormEventInput;
  readonly capture: CapturedFormModules;
  readonly targetText?: string;
  readonly sourceText?: string;
  readonly targetIndex?: ParsedBslModule;
  readonly sourceIndex?: ParsedBslModule;
  readonly targetHasParseErrors: boolean;
  readonly sourceHasParseErrors: boolean;
  readonly sourceRoutinesByName: Map<string, IndexedBslRoutine[]>;
  readonly sourceConditionalContexts?: readonly string[];
  readonly moduleId: string;
  readonly targetPath: string;
  readonly sourcePath?: string;
  readonly routineSelections: Map<string, ExtensionLinkedRoutineSelection>;
  readonly routineCandidateIds: Map<string, string>;
  readonly routineNodes: CompareTreeNode[];
  readonly completePairedModule: boolean;
  readonly targetCapturedModule?: ExtensionBslCapturedModule;
  readonly sourceCapturedModule?: ExtensionBslCapturedModule;
}

interface FormHandlerCapability {
  readonly name: string;
  readonly targetHasHandler: boolean;
  readonly incomingRoutineNodeId?: string;
  readonly targetWitnesses?: NonNullable<AdapterCompareInput['linkedDesignerContext']>['formEventHandlers'][number]['targetWitnesses'];
}

export async function projectExtensionFormEventHandlers(
  input: ExtensionFormEventInput
): Promise<ExtensionFormEventProjection> {
  const capture = await captureFormModules(input);
  if (capture.failure) {
    return projectionFailure(input, capture.failure);
  }

  const state = buildFormHandlerProjectionState(input, capture);
  if (state.completePairedModule) {
    projectCompletePairedFormModule(state);
  }
  const context = eventHandlers(input.sourceFormXml).map((name) => projectFormHandler(name, state));
  const module = createFormModuleSnapshot(state);
  return {
    context,
    module,
    routineSelections: state.routineSelections,
    routineNodes: state.routineNodes,
    diagnostics: [],
  };
}

async function captureFormModules(input: ExtensionFormEventInput): Promise<CapturedFormModules> {
  const targetModulePath = path.posix.join(path.posix.dirname(input.targetFormPath), 'Form', 'Module.bsl');
  const sourceModulePath = path.posix.join(path.posix.dirname(input.sourceFormPath), 'Form', 'Module.bsl');
  const ownParent = input.pairedOwnParentForm;
  const targetFiles = ownParent ? (samePath(ownParent.targetModuleFile.relativePath, targetModulePath) ? [ownParent.targetModuleFile] : [])
    : input.targetOwner.sidecarFiles.filter((file) => samePath(file.relativePath, targetModulePath));
  const sourceFiles = ownParent ? (samePath(ownParent.sourceModuleFile.relativePath, sourceModulePath) ? [ownParent.sourceModuleFile] : [])
    : input.incomingOwner.sidecarFiles.filter((file) => samePath(file.relativePath, sourceModulePath));
  const result: CapturedFormModules = { targetModulePath, targetFile: targetFiles[0], sourceFile: sourceFiles[0] };
  if (targetFiles.length > 1 || sourceFiles.length > 1) {
    return { ...result, failure: 'Module формы имеет неоднозначный sidecar path.' };
  }

  const [targetContent, sourceContent] = await Promise.all([
    targetFiles[0] ? captureFile(input.targetRoot, input.targetOwner, targetFiles[0]) : Promise.resolve(undefined),
    sourceFiles[0] ? captureFile(input.incomingRoot, input.incomingOwner, sourceFiles[0]) : Promise.resolve(undefined),
  ]);
  if ((targetFiles[0] && !targetContent) || (sourceFiles[0] && !sourceContent)) {
    return { ...result, targetContent, sourceContent, failure: 'Не удалось подтвердить captured BSL module формы.' };
  }
  return { ...result, targetContent, sourceContent };
}

function buildFormHandlerProjectionState(
  input: ExtensionFormEventInput,
  capture: CapturedFormModules
): FormHandlerProjectionState {
  const targetText = capture.targetContent?.toString('utf8');
  const sourceText = capture.sourceContent?.toString('utf8');
  const formName = path.posix.basename(path.posix.dirname(path.posix.dirname(input.targetFormPath)));
  const formType = input.row.incoming?.metadataType ?? input.row.target?.metadataType;
  const formQualifiedName = formType === 'CommonForm'
    ? input.row.qualifiedName
    : `${input.row.qualifiedName}.Form.${formName}`;
  const moduleId = canonicalFormModuleId(formQualifiedName);
  const completePairedModule = isCompleteCommonFormPair(input, capture)
    || isCompleteAdoptedOwnFormPair(input, capture) || isCompleteBorrowedAdoptedFormPair(input, capture)
    || isCompleteOwnParentFormPair(input, capture);
  const targetIndex = targetText === undefined ? undefined : completePairedModule
    ? indexBslModuleSource({
      identity: formModuleIdentity(input.targetRoot, input.targetOwner, capture.targetFile, input.targetFormPath, moduleId),
      source: targetText,
    })
    : parseBslRoutines(targetText);
  const sourceIndex = sourceText === undefined ? undefined : completePairedModule
    ? indexBslModuleSource({
      identity: formModuleIdentity(input.incomingRoot, input.incomingOwner, capture.sourceFile, input.sourceFormPath, moduleId),
      source: sourceText,
    })
    : parseBslRoutines(sourceText);
  const targetCapturedModule = completePairedModule && targetIndex && 'identity' in targetIndex && capture.targetFile && capture.targetContent
    ? createCapturedFormModule(capture.targetFile, capture.targetContent, targetIndex) : undefined;
  const sourceCapturedModule = completePairedModule && sourceIndex && 'identity' in sourceIndex && capture.sourceFile && capture.sourceContent
    ? createCapturedFormModule(capture.sourceFile, capture.sourceContent, sourceIndex) : undefined;
  return {
    input,
    capture,
    targetText,
    sourceText,
    targetIndex,
    sourceIndex,
    targetHasParseErrors: hasBslParseErrors(targetIndex),
    sourceHasParseErrors: hasBslParseErrors(sourceIndex),
    sourceRoutinesByName: indexRoutinesByName(sourceIndex?.routines ?? []),
    sourceConditionalContexts: sourceIndex && sourceText !== undefined
      ? ('routineConditionalContextFingerprints' in sourceIndex
        ? sourceIndex.routineConditionalContextFingerprints
        : fingerprintBslRoutineConditionalContexts(sourceText, sourceIndex.routines))
      : undefined,
    moduleId,
    targetPath: capture.targetFile?.relativePath ?? capture.targetModulePath,
    sourcePath: capture.sourceFile?.relativePath,
    routineSelections: new Map(),
    routineCandidateIds: new Map(),
    routineNodes: [],
    completePairedModule,
    targetCapturedModule,
    sourceCapturedModule,
  };
}

function hasBslParseErrors(index: ParsedBslModule | undefined): boolean {
  return index?.diagnostics.some((item) => item.severity === 'error') ?? false;
}

function formModuleIdentity(
  root: ExtensionMetadataIndex,
  owner: ExtensionIndexedObject,
  file: FormModuleFile | undefined,
  formPath: string,
  moduleId: string,
): BslModuleIdentity {
  const formName = path.posix.basename(path.posix.dirname(path.posix.dirname(formPath)));
  return {
    sourceId: root.sourceId,
    side: root.side,
    filePath: path.join(root.canonicalRootPath ?? root.rootPath, file?.relativePath ?? formPath),
    configRoot: root.canonicalRootPath ?? root.rootPath,
    metadataType: owner.metadataType,
    objectName: owner.name,
    moduleKind: 'Form',
    moduleId,
    displayName: `${owner.qualifiedName} / ${file?.relativePath ?? formPath}`,
    formName,
  };
}

function createCapturedFormModule(
  file: FormModuleFile,
  content: Buffer,
  index: ReturnType<typeof indexBslModuleSource>,
): ExtensionBslCapturedModule {
  const source = content.toString('utf8');
  try {
    const decorators = new Map<string, import('./extensionBslModuleTypes').ExtensionBslDecoratorIdentity>();
    for (const block of scanBslInterceptorBlocks(source)) {
      if (decorators.has(block.method.normalizedName)) {
        throw new Error(`Для процедуры «${block.method.name}» обнаружено несколько декораторов перехватчика.`);
      }
      decorators.set(block.method.normalizedName, {
        kind: block.interceptorKind,
        targetMethod: block.targetMethodName.normalize('NFC').toLocaleLowerCase('en-US'),
      });
    }
    return { file, content, source, index, decorators };
  } catch (error) {
    return {
      file, content, source, index, decorators: new Map(),
      decoratorError: error instanceof Error ? error.message : String(error),
    };
  }
}

function isCompleteCommonFormPair(input: ExtensionFormEventInput, capture: CapturedFormModules): boolean {
  const targetIdentity = input.targetOwner.identity;
  const sourceIdentity = input.incomingOwner.identity;
  const targetFormPath = isCanonicalCommonFormPath(input.targetFormPath, input.targetOwner.name);
  const sourceFormPath = isCanonicalCommonFormPath(input.sourceFormPath, input.incomingOwner.name);
  return input.targetRoot.rootKind === 'cfe' && input.incomingRoot.rootKind === 'cfe'
    && input.targetOwner.metadataType === 'CommonForm' && input.incomingOwner.metadataType === 'CommonForm'
    && targetIdentity?.type === 'CommonForm' && sourceIdentity?.type === 'CommonForm'
    && targetIdentity.ownership === 'own' && sourceIdentity.ownership === 'own'
    && targetIdentity.uuid.toLowerCase() === sourceIdentity.uuid.toLowerCase()
    && input.targetOwner.qualifiedName === input.incomingOwner.qualifiedName
    && input.row.action === 'full-copy' && !input.row.reason
    && targetFormPath && sourceFormPath
    && input.targetRoot.configurationHash !== undefined && input.incomingRoot.configurationHash !== undefined
    && input.targetOwner.descriptorRelativePath !== undefined && input.targetOwner.descriptorHash !== undefined
    && input.incomingOwner.descriptorRelativePath !== undefined && input.incomingOwner.descriptorHash !== undefined
    && input.targetOwner.sidecarFiles.filter((file) => samePath(file.relativePath, input.targetFormPath)).length === 1
    && input.incomingOwner.sidecarFiles.filter((file) => samePath(file.relativePath, input.sourceFormPath)).length === 1
    && Boolean(capture.targetFile && capture.sourceFile && capture.targetContent && capture.sourceContent);
}

function isCompleteAdoptedOwnFormPair(input: ExtensionFormEventInput, capture: CapturedFormModules): boolean {
  const recipe = input.pairedOwnForm;
  const targetIdentity = input.targetOwner.identity;
  const sourceIdentity = input.incomingOwner.identity;
  const targetFormIdentity = recipe?.targetIdentity;
  const sourceFormIdentity = recipe?.sourceIdentity;
  const targetSidecar = input.targetOwner.sidecarRelativePath?.replace(/\\/gu, '/');
  const sourceSidecar = input.incomingOwner.sidecarRelativePath?.replace(/\\/gu, '/');
  const admittedRoute = input.row.action === 'adopted-cfe-copy' && !input.row.reason
    || input.row.semanticAction === 'adopted-cfe-semantic';
  if (!recipe || !targetIdentity || !sourceIdentity || !targetFormIdentity || !sourceFormIdentity
    || !targetSidecar || !sourceSidecar
    || input.targetRoot.rootKind !== 'cfe' || input.incomingRoot.rootKind !== 'cfe'
    || input.row.target !== input.targetOwner || input.row.incoming !== input.incomingOwner
    || !input.row.target || !input.row.incoming || !admittedRoute
    || input.row.sameProvenBase !== true
    || input.targetOwner.metadataType !== input.incomingOwner.metadataType
    || input.targetOwner.qualifiedName !== input.incomingOwner.qualifiedName
    || input.row.qualifiedName !== input.targetOwner.qualifiedName
    || targetIdentity.ownership !== 'adopted' || sourceIdentity.ownership !== 'adopted'
    || targetIdentity.type !== input.targetOwner.metadataType || sourceIdentity.type !== input.incomingOwner.metadataType
    || !targetIdentity.sourceUuid || targetIdentity.sourceUuid.toLowerCase() !== sourceIdentity.sourceUuid?.toLowerCase()
    || targetFormIdentity.ownership !== 'own' || sourceFormIdentity.ownership !== 'own'
    || targetFormIdentity.type !== 'Form' || sourceFormIdentity.type !== 'Form'
    || targetFormIdentity.name.trim().normalize('NFC') !== sourceFormIdentity.name.trim().normalize('NFC')
    || targetFormIdentity.uuid.toLowerCase() !== sourceFormIdentity.uuid.toLowerCase()
    || !input.targetRoot.configurationHash || !input.incomingRoot.configurationHash
    || !input.targetOwner.descriptorRelativePath || !input.targetOwner.descriptorHash
    || !input.incomingOwner.descriptorRelativePath || !input.incomingOwner.descriptorHash) {
    return false;
  }

  const targetFormPath = path.posix.join(targetSidecar, 'Forms', targetFormIdentity.name, 'Ext', 'Form.xml');
  const sourceFormPath = path.posix.join(sourceSidecar, 'Forms', sourceFormIdentity.name, 'Ext', 'Form.xml');
  if (!samePath(input.targetFormPath, targetFormPath) || !samePath(input.sourceFormPath, sourceFormPath)
    || !samePath(recipe.targetRelativePath, targetFormPath) || !samePath(recipe.sourceRelativePath, sourceFormPath)) {
    return false;
  }
  const targetFormFiles = input.targetOwner.sidecarFiles.filter((file) => samePath(file.relativePath, targetFormPath));
  const sourceFormFiles = input.incomingOwner.sidecarFiles.filter((file) => samePath(file.relativePath, sourceFormPath));
  if (targetFormFiles.length !== 1 || sourceFormFiles.length !== 1
    || !sameHash(targetFormFiles[0]!.hash, recipe.targetHash) || !sameHash(sourceFormFiles[0]!.hash, recipe.sourceHash)
    || !sameHash(hashBuffer(input.targetFormXml), recipe.targetHash)
    || !sameHash(hashBuffer(input.sourceFormXml), recipe.sourceHash)) {
    return false;
  }

  const targetModulePath = path.posix.join(path.posix.dirname(targetFormPath), 'Form', 'Module.bsl');
  const sourceModulePath = path.posix.join(path.posix.dirname(sourceFormPath), 'Form', 'Module.bsl');
  return Boolean(capture.targetFile && capture.sourceFile && capture.targetContent && capture.sourceContent
    && samePath(capture.targetFile.relativePath, targetModulePath)
    && samePath(capture.sourceFile.relativePath, sourceModulePath)
    && matchesCapturedAdoptedOwnFormSelection(input.row, {
      nodeId: input.row.id,
      rowId: input.row.id,
      kind: 'formXml',
      targetRelativePath: input.targetFormPath,
      sourceRelativePath: input.sourceFormPath,
      targetHash: targetFormFiles[0]!.hash,
      sourceHash: sourceFormFiles[0]!.hash,
      dependencyWitnesses: recipe.requiredWitnesses,
      adoptedOwnForm: recipe,
    }));
}

/**
 * Admits deep BSL analysis for a borrowed Form only when the semantic host has
 * already captured the exact CFE↔CFE bridge recipe. Form XML passed here is the
 * logical (BaseForm-stripped) body, therefore it is compared to the recipe's
 * logical snapshots rather than to the raw physical Form.xml witnesses.
 */
function isCompleteBorrowedAdoptedFormPair(input: ExtensionFormEventInput, capture: CapturedFormModules): boolean {
  const recipe = input.pairedAdoptedForm;
  const targetIdentity = input.targetOwner.identity;
  const sourceIdentity = input.incomingOwner.identity;
  const base = recipe?.baseForm.identity;
  const targetSidecar = input.targetOwner.sidecarRelativePath?.replace(/\\/gu, '/');
  const sourceSidecar = input.incomingOwner.sidecarRelativePath?.replace(/\\/gu, '/');
  const admittedRoute = input.row.semanticAction === 'adopted-cfe-semantic'
    || input.row.action === 'adopted-cfe-copy' && !input.row.reason;
  if (!recipe || recipe.kind !== 'adopted-form' || recipe.direction !== 'adopted-to-adopted'
    || recipe.targetWasMissing || !('witness' in recipe.target)
    || !targetIdentity || !sourceIdentity || !base
    || input.targetRoot.rootKind !== 'cfe' || input.incomingRoot.rootKind !== 'cfe'
    || !input.row.target || !input.row.incoming || input.row.target !== input.targetOwner
    || input.row.incoming !== input.incomingOwner || input.row.sameProvenBase !== true || !admittedRoute
    || targetIdentity.ownership !== 'adopted' || sourceIdentity.ownership !== 'adopted'
    || base.ownership !== 'own' || recipe.target.identity.type !== 'Form' || recipe.source.identity.type !== 'Form' || base.type !== 'Form'
    || targetIdentity.type !== input.targetOwner.metadataType || sourceIdentity.type !== input.incomingOwner.metadataType
    || targetIdentity.sourceUuid?.toLowerCase() !== sourceIdentity.sourceUuid?.toLowerCase()
    || recipe.target.identity.sourceUuid?.toLowerCase() !== base.uuid.toLowerCase()
    || recipe.source.identity.sourceUuid?.toLowerCase() !== base.uuid.toLowerCase()
    || !targetSidecar || !sourceSidecar || !recipe.requiredWitnesses.length
    || !sameHash(hashBuffer(input.targetFormXml), hashBuffer(recipe.initialLogicalTarget))
    || !sameHash(hashBuffer(input.sourceFormXml), hashBuffer(recipe.initialLogicalSource))) {
    return false;
  }
  const targetPath = path.posix.join(targetSidecar, 'Forms', recipe.target.identity.name, 'Ext', 'Form.xml');
  const sourcePath = path.posix.join(sourceSidecar, 'Forms', recipe.source.identity.name, 'Ext', 'Form.xml');
  if (!samePath(input.targetFormPath, targetPath) || !samePath(input.sourceFormPath, sourcePath)
    || !samePath(recipe.target.witness.relativePath, targetPath)
    || !samePath(recipe.source.witness.relativePath, sourcePath)) { return false; }
  const targetFiles = input.targetOwner.sidecarFiles.filter((file) => samePath(file.relativePath, targetPath));
  const sourceFiles = input.incomingOwner.sidecarFiles.filter((file) => samePath(file.relativePath, sourcePath));
  if (targetFiles.length !== 1 || sourceFiles.length !== 1
    || !sameHash(targetFiles[0]!.hash, recipe.target.witness.expectedHash)
    || !sameHash(sourceFiles[0]!.hash, recipe.source.witness.expectedHash)) { return false; }
  const targetModulePath = path.posix.join(path.posix.dirname(targetPath), 'Form', 'Module.bsl');
  const sourceModulePath = path.posix.join(path.posix.dirname(sourcePath), 'Form', 'Module.bsl');
  const targetFile = capture.targetFile;
  const sourceFile = capture.sourceFile;
  return Boolean(targetFile && sourceFile && capture.targetContent && capture.sourceContent)
    && samePath(targetFile?.relativePath ?? '', targetModulePath)
    && samePath(sourceFile?.relativePath ?? '', sourceModulePath);
}

function isCompleteOwnParentFormPair(input: ExtensionFormEventInput, capture: CapturedFormModules): boolean {
  const recipe = input.pairedOwnParentForm;
  if (!recipe || input.row.target !== input.targetOwner || input.row.incoming !== input.incomingOwner
    || input.row.targetRoot !== input.targetRoot || input.row.incomingRoot !== input.incomingRoot
    || !input.targetOwner.sidecarRelativePath || !input.incomingOwner.sidecarRelativePath
    || !capture.targetFile || !capture.sourceFile || !capture.targetContent || !capture.sourceContent) { return false; }
  const targetPath = path.posix.join(input.targetOwner.sidecarRelativePath.replace(/\\/gu, '/'), 'Forms', recipe.targetIdentity.name, 'Ext', 'Form.xml');
  const sourcePath = path.posix.join(input.incomingOwner.sidecarRelativePath.replace(/\\/gu, '/'), 'Forms', recipe.sourceIdentity.name, 'Ext', 'Form.xml');
  return samePath(input.targetFormPath, targetPath) && samePath(input.sourceFormPath, sourcePath)
    && samePath(capture.targetFile.relativePath, path.posix.join(path.posix.dirname(targetPath), 'Form', 'Module.bsl'))
    && samePath(capture.sourceFile.relativePath, path.posix.join(path.posix.dirname(sourcePath), 'Form', 'Module.bsl'))
    && sameHash(hashBuffer(input.targetFormXml), recipe.targetHash) && sameHash(hashBuffer(input.sourceFormXml), recipe.sourceHash)
    && matchesCapturedOwnParentFormSelection(input.row, { rowId: input.row.id, kind: 'formXml',
      targetRelativePath: input.targetFormPath, sourceRelativePath: input.sourceFormPath,
      targetHash: recipe.targetHash, sourceHash: recipe.sourceHash, dependencyWitnesses: recipe.requiredWitnesses, ownParentForm: recipe });
}

function isCanonicalCommonFormPath(formPath: string, ownerName: string): boolean {
  return samePath(formPath, path.posix.join('CommonForms', ownerName, 'Ext', 'Form.xml'));
}

function projectCompletePairedFormModule(state: FormHandlerProjectionState): void {
  const target = state.targetCapturedModule;
  const source = state.sourceCapturedModule;
  if (!target || !source || !state.sourcePath) {return;}
  const descriptor = { kind: 'FormModule' as const, label: 'Модуль общей формы' };
  const witnesses = pairedFormWitnesses(state);
  const children = buildExtensionBslRoutineNodes({
    row: state.input.row,
    moduleId: state.moduleId,
    descriptor,
    targetRoot: state.input.targetRoot,
    incomingRoot: state.input.incomingRoot,
    targetRelativePath: state.targetPath,
    sourceRelativePath: state.sourcePath,
    rightSnapshotId: state.input.rightSnapshotId,
    target,
    source,
    permission: { allowed: true },
    witnesses,
    routineSelections: state.routineSelections,
  });
  const projectedChildren = children.map((node) => ({
    ...node,
    presentation: { ...node.presentation, qualifiedName: state.moduleId },
  }));
  state.routineNodes.push(...projectedChildren);
  const parseDiagnostics = [
    ...target.index.diagnostics.filter((diagnostic) => diagnostic.severity === 'error'),
    ...source.index.diagnostics.filter((diagnostic) => diagnostic.severity === 'error'),
  ];
  if (target.decoratorError || source.decoratorError || parseDiagnostics.length > 0) {
    const reason = target.decoratorError ?? source.decoratorError
      ?? parseDiagnostics[0]?.message
      ?? 'BSL-модуль общей формы не прошёл полный анализ.';
    state.routineNodes.push({
      id: `${state.moduleId}:analysis-blocked`, label: 'Диагностика модуля', kind: 'diagnostic',
      status: 'changed', leftValue: '', rightValue: reason, mergeable: false,
      conflict: { kind: 'unsupported', blocking: true, message: reason },
      mergeState: { state: 'blocked', reason }, presentation: { qualifiedName: state.moduleId }, children: [],
    });
  }
  const diff = diffBslModules({ left: target.index, right: source.index });
  const moduleDiagnostics = [
    ...(diff.nonRoutineChange ? [diff.nonRoutineChange.message] : []),
    ...diff.diagnostics.filter((diagnostic) => diagnostic.blocking).map((diagnostic) => diagnostic.message),
  ];
  for (const [index, reason] of moduleDiagnostics.entries()) {
    state.routineNodes.push({
      id: `${state.moduleId}:module-diagnostic:${index}`, label: 'Диагностика модуля', kind: 'diagnostic',
      status: 'changed', leftValue: '', rightValue: reason, mergeable: false,
      conflict: { kind: 'unsupported', blocking: true, message: reason },
      mergeState: { state: 'blocked', reason }, presentation: { qualifiedName: state.moduleId }, children: [],
    });
  }
  const nodesByRoutineName = new Map(projectedChildren
    .filter((candidate) => candidate.kind === 'bslRoutine')
    .map((candidate) => [candidate.label.toLocaleLowerCase('en-US'), candidate] as const));
  for (const routine of source.index.routines) {
    const node = nodesByRoutineName.get(routine.name.toLocaleLowerCase('en-US'));
    if (node && state.routineSelections.has(node.id)) {
      state.routineCandidateIds.set(routine.normalizedName, node.id);
    }
  }
}

function pairedFormWitnesses(state: FormHandlerProjectionState): MergeFileWitness[] {
  const { input, capture } = state;
  const witnesses: MergeFileWitness[] = [
    ...(input.pairedOwnForm?.requiredWitnesses ?? []),
    ...(input.pairedOwnParentForm?.requiredWitnesses ?? []),
    ...(input.pairedAdoptedForm?.requiredWitnesses ?? []),
    ...(input.pairedAdoptedFormWitnesses ?? []),
  ];
  for (const root of [input.targetRoot, input.incomingRoot]) {
    if (root.configurationHash) {witnesses.push({ sourceId: root.sourceId, relativePath: 'Configuration.xml', expectedHash: root.configurationHash, kind: 'file' });}
  }
  for (const [root, owner] of [[input.targetRoot, input.targetOwner], [input.incomingRoot, input.incomingOwner]] as const) {
    if (owner.descriptorRelativePath && owner.descriptorHash) {
      witnesses.push({ sourceId: root.sourceId, relativePath: owner.descriptorRelativePath, expectedHash: owner.descriptorHash, kind: 'file' });
    }
  }
  for (const [root, owner, relativePath] of input.pairedOwnParentForm ? [] : [
    [input.targetRoot, input.targetOwner, input.targetFormPath],
    [input.incomingRoot, input.incomingOwner, input.sourceFormPath],
  ] as const) {
    const formFile = owner.sidecarFiles.find((file) => samePath(file.relativePath, relativePath));
    if (formFile) {witnesses.push({ sourceId: root.sourceId, relativePath: formFile.relativePath, expectedHash: formFile.hash, kind: 'file' });}
  }
  if (capture.targetFile) {witnesses.push({ sourceId: input.targetRoot.sourceId, relativePath: capture.targetFile.relativePath, expectedHash: capture.targetFile.hash, kind: 'file' });}
  if (capture.sourceFile) {witnesses.push({ sourceId: input.incomingRoot.sourceId, relativePath: capture.sourceFile.relativePath, expectedHash: capture.sourceFile.hash, kind: 'file' });}
  return dedupeFormWitnesses(witnesses);
}

function dedupeFormWitnesses(witnesses: readonly MergeFileWitness[]): MergeFileWitness[] {
  const unique = new Map<string, MergeFileWitness>();
  for (const witness of witnesses) {
    let relativePath = witness.relativePath.replace(/\\/gu, '/').normalize('NFC');
    if (process.platform === 'win32') { relativePath = relativePath.toLocaleLowerCase('en-US'); }
    const key = `${witness.sourceId}\0${relativePath}\0${witness.kind}`;
    if (!unique.has(key)) { unique.set(key, witness); }
  }
  return [...unique.values()];
}


function projectFormHandler(name: string, state: FormHandlerProjectionState): FormHandlerCapability {
  const normalized = name.toLocaleLowerCase('en-US');
  const targetMatches = state.targetIndex?.routines.filter((routine) => routine.normalizedName === normalized) ?? [];
  const targetHasHandler = Boolean(state.targetIndex && !state.targetHasParseErrors && targetMatches.length === 1);
  const sourceMatches = state.sourceRoutinesByName.get(normalized) ?? [];
  const sharedIncomingRoutineNodeId = state.routineCandidateIds.get(normalized);
  if (state.completePairedModule) {
    return {
      name,
      targetHasHandler,
      incomingRoutineNodeId: sharedIncomingRoutineNodeId,
      ...(state.capture.targetFile ? { targetWitnesses: [createTargetModuleWitness(state)] } : {}),
    };
  }
  const sourceRoutine = findAddableSourceRoutine(sourceMatches, targetHasHandler, state);
  const incomingRoutineNodeId = sourceRoutine ? addIncomingFormRoutine(normalized, sourceRoutine, state) : undefined;
  return {
    name,
    targetHasHandler,
    ...(incomingRoutineNodeId ? { incomingRoutineNodeId } : {}),
    ...(state.capture.targetFile ? { targetWitnesses: [createTargetModuleWitness(state)] } : {}),
  };
}

function findAddableSourceRoutine(
  sourceMatches: readonly IndexedBslRoutine[],
  targetHasHandler: boolean,
  state: FormHandlerProjectionState
): IndexedBslRoutine | undefined {
  if (targetHasHandler || !state.sourceIndex || state.sourceHasParseErrors || sourceMatches.length !== 1
    || !state.sourcePath || !state.capture.sourceFile) {
    return undefined;
  }
  return sourceMatches[0];
}

function addIncomingFormRoutine(
  normalized: string,
  indexedRoutine: IndexedBslRoutine,
  state: FormHandlerProjectionState
): string | undefined {
  const { routine, index } = indexedRoutine;
  const nodeId = formRoutineNodeId(normalized, state);
  const context = state.sourceConditionalContexts?.[index];
  if (context !== '') {
    state.routineNodes.push(blockedFormEventRoutineNode({
      nodeId,
      moduleId: state.moduleId,
      routine,
      targetPath: state.targetPath,
      reason: conditionalHandlerBlockReason(context),
    }));
    return undefined;
  }

  const sourceSpan = state.sourceText === undefined ? undefined : captureBslRoutineSpan(state.sourceText, routine);
  if (!sourceSpan || !state.sourcePath || !state.capture.sourceFile) {
    return undefined;
  }
  const sourceTextForRoutine = sourceSpan.sourceText;
  if (hasChangeAndValidateDecorator(Buffer.from(sourceTextForRoutine, 'utf8'))) {
    state.routineNodes.push(blockedFormEventRoutineNode({
      nodeId,
      moduleId: state.moduleId,
      routine,
      targetPath: state.targetPath,
      reason: 'Обработчик формы с ИзменениеИКонтроль не может быть добавлен автоматически без доказательства базового BSL-модуля.',
    }));
    return undefined;
  }
  const candidateFactory = createFormRoutineCandidate(nodeId, routine, sourceSpan, sourceTextForRoutine, state);
  state.routineCandidateIds.set(normalized, nodeId);
  state.routineSelections.set(nodeId, {
    nodeId,
    rowId: state.input.row.id,
    moduleId: state.moduleId,
    candidateFactory,
  });
  state.routineNodes.push(readyFormEventRoutineNode(nodeId, routine, sourceTextForRoutine, state));
  return nodeId;
}

function formRoutineNodeId(normalized: string, state: FormHandlerProjectionState): string {
  return `extension:bsl-routine:${state.input.row.id}:${encodeURIComponent(state.moduleId)}:${encodeURIComponent(normalized)}`;
}

function createFormRoutineCandidate(
  nodeId: string,
  routine: BslRoutineInfo,
  sourceSpan: NonNullable<ReturnType<typeof captureBslRoutineSpan>>,
  sourceTextForRoutine: string,
  state: FormHandlerProjectionState
): ExecutableCandidateFactory {
  return routineCandidateFactory({
    nodeId,
    row: state.input.row,
    rightSnapshotId: state.input.rightSnapshotId,
    targetPath: state.targetPath,
    sourcePath: state.sourcePath!,
    targetText: state.targetText,
    targetMissing: !state.capture.targetFile,
    targetSourceId: state.input.targetRoot.sourceId,
    sourceId: state.input.incomingRoot.sourceId,
    sourceText: sourceTextForRoutine,
    sourceHash: state.capture.sourceFile!.hash,
    routine,
    sourceTextRange: sourceSpan.sourceTextRange,
  });
}

function readyFormEventRoutineNode(
  nodeId: string,
  routine: BslRoutineInfo,
  sourceText: string,
  state: FormHandlerProjectionState
): CompareTreeNode {
  return {
    id: nodeId,
    label: `Процедура: ${routine.name}`,
    kind: 'bslRoutine',
    status: 'rightOnly',
    leftValue: '',
    rightValue: sourceText,
    mergeable: true,
    mergeState: { state: 'ready', targetFilePath: state.targetPath },
    presentation: { qualifiedName: state.moduleId },
    children: [],
  };
}

function createTargetModuleWitness(state: FormHandlerProjectionState): NonNullable<FormHandlerCapability['targetWitnesses']>[number] {
  return {
    sourceId: state.input.targetRoot.sourceId,
    relativePath: state.capture.targetFile!.relativePath,
    expectedHash: state.capture.targetFile!.hash,
    kind: 'file',
  };
}

function createFormModuleSnapshot(state: FormHandlerProjectionState): LinkedFormModuleSnapshot | undefined {
  if (!state.sourcePath || !state.capture.sourceFile) {
    return undefined;
  }
  return {
    moduleId: state.moduleId,
    targetRelativePath: state.targetPath,
    sourceRelativePath: state.sourcePath,
    targetHash: state.capture.targetFile?.hash ?? MISSING_TARGET_HASH,
    sourceHash: state.capture.sourceFile.hash,
    targetContent: state.targetText,
    sourceContent: state.sourceText,
    ...(!state.capture.targetFile ? { targetMissing: true as const } : {}),
    ...(state.completePairedModule && state.targetCapturedModule && state.sourceCapturedModule
      && !state.targetCapturedModule.decoratorError && !state.sourceCapturedModule.decoratorError
      && !hasBslParseErrors(state.targetCapturedModule.index) && !hasBslParseErrors(state.sourceCapturedModule.index)
      ? { bslRoutineAnalysis: 'complete' as const } : {}),
    routineCandidateIds: state.routineCandidateIds,
  };
}

interface IndexedBslRoutine {
  readonly routine: BslRoutineInfo;
  readonly index: number;
}

function indexRoutinesByName(routines: readonly BslRoutineInfo[]): Map<string, IndexedBslRoutine[]> {
  const byName = new Map<string, IndexedBslRoutine[]>();
  routines.forEach((routine, index) => {
    const matches = byName.get(routine.normalizedName) ?? [];
    matches.push({ routine, index });
    byName.set(routine.normalizedName, matches);
  });
  return byName;
}

function conditionalHandlerBlockReason(context: string | undefined): string {
  return context === undefined
    ? 'Условный контекст обработчика формы не подтверждён; требуется ручное добавление.'
    : 'Обработчик формы расположен внутри условных директив; автоматическое добавление небезопасно.';
}

function blockedFormEventRoutineNode(input: {
  readonly nodeId: string;
  readonly moduleId: string;
  readonly routine: BslRoutineInfo;
  readonly targetPath: string;
  readonly reason: string;
}): CompareTreeNode {
  return {
    id: input.nodeId,
    label: `Процедура: ${input.routine.name}`,
    kind: 'bslRoutine',
    status: 'rightOnly',
    leftValue: '',
    rightValue: input.routine.name,
    mergeable: false,
    payloadRef: `extensionBslRoutine:${input.moduleId}:${input.routine.normalizedName}`,
    conflict: { kind: 'bslLogicalConflict', blocking: true, message: input.reason },
    mergeState: { state: 'blocked', reason: input.reason, targetFilePath: input.targetPath },
    presentation: { qualifiedName: input.moduleId },
    children: [],
  };
}

export function makeExtensionLinkedBslContext(
  input: {
    readonly targetRootPath: string;
    readonly sourceRootPath: string;
    readonly targetSourceId: string;
    readonly sourceId: string;
    readonly rightSnapshotId: string;
    readonly session: import('../domain/compareSession').CompareSession;
  },
  modules: readonly LinkedFormModuleSnapshot[],
): import('../linkedDesignerTypes').LinkedDesignerMaterializerContext {
  const targetPathMap = mapLinkedModulesByTargetPath(input.targetRootPath, modules);
  return {
    ...input,
    candidateFactories: new Map(),
    packagesByNodeId: new Map(),
    formModules: modules,
    modulesByTargetPath: targetPathMap,
  };
}

function routineCandidateFactory(input: {
  readonly nodeId: string;
  readonly row: ExtensionTransferRow;
  readonly rightSnapshotId: string;
  readonly targetPath: string;
  readonly sourcePath: string;
  readonly targetText?: string;
  readonly targetMissing: boolean;
  readonly targetSourceId: string;
  readonly sourceId: string;
  readonly sourceText: string;
  readonly sourceHash: string;
  readonly routine: BslRoutineInfo;
  readonly sourceTextRange: import('../../bsl/bslRoutineTypes').BslTextRange;
}): ExecutableCandidateFactory {
  return async () => {
    const targetUri = pathToFileURL(path.join(input.row.targetRoot.canonicalRootPath ?? input.row.targetRoot.rootPath, input.targetPath)).toString();
    if (input.targetMissing) {
      const current = await captureMergePath(path.join(input.row.targetRoot.canonicalRootPath ?? input.row.targetRoot.rootPath, input.targetPath), { retainContent: false }).catch(() => undefined);
      if (current?.state !== 'missing') {
        return { ok: false, diagnostics: [blocked(`Целевой BSL module появился после compare: ${input.targetPath}`, input.targetSourceId, input.nodeId)] };
      }
    }
    if (!input.targetMissing && input.targetText === undefined) {
      return { ok: false, diagnostics: [blocked('Captured целевой BSL module отсутствует в compare snapshot.', input.targetSourceId, input.nodeId)] };
    }
    const expectedOldHash = input.targetMissing ? MISSING_TARGET_HASH : hashText(input.targetText!);
    const next = input.targetMissing ? input.sourceText : insertRoutine(input.targetText!, input.sourceText);
    if (!next) {return { ok: false, diagnostics: [blocked('Не удалось собрать preview процедуры формы.', input.targetSourceId, input.nodeId)] };}
    const newHash = hashText(next);
    return {
      ok: true,
      candidate: {
        kind: 'bslRoutineInsert',
        sourceId: input.row.incomingRoot.sourceId,
        snapshotId: input.rightSnapshotId,
        nodeId: input.nodeId,
        targetUri,
        expectedOldHash,
        newHash,
        sourceWitnesses: [{ sourceId: input.sourceId, relativePath: input.sourcePath, expectedHash: input.sourceHash, kind: 'file' }],
        bslRoutine: {
          kind: 'insertRoutine',
          targetPath: targetUri,
          expectedOldHash,
          newHash,
          routine: {
            name: input.routine.name,
            normalizedName: input.routine.normalizedName,
            kind: input.routine.kind,
            exported: input.routine.exported,
          },
          sourceText: input.sourceText,
          sourceRange: input.routine.range,
          sourceTextRange: input.sourceTextRange,
        },
      },
    };
  };
}

function eventHandlers(xml: Buffer): string[] {
  try {
    const root = parseXmlDocument(xml.toString('utf8')).root;
    if (root.localName !== 'Form' || namespaceUriForName(root) !== LOGFORM_NAMESPACE) {return [];}
    const events: string[] = [];
    const visit = (element: import('../xml/xmlDom').XmlElement): void => {
      if (element !== root && element.localName === 'BaseForm') {return;}
      if (namespaceUriForName(element) !== LOGFORM_NAMESPACE) {return;}
      if (element.localName === 'Event' && element.parent?.localName === 'Events'
        && namespaceUriForName(element.parent) === LOGFORM_NAMESPACE) {
        const handler = textContent(element).trim();
        if (handler) {events.push(handler);}
        return;
      }
      for (const child of elementChildren(element)) {visit(child);}
    };
    visit(root);
    return events;
  } catch {
    return [];
  }
}

function flattenNodes(nodes: readonly CompareTreeNode[]): CompareTreeNode[] {
  return nodes.flatMap((node) => [node, ...flattenNodes(node.children)]);
}

function isEventPointer(value: string): boolean {
  return /(?:^|%2F|\/)Event(?:%5B|\[)/iu.test(value);
}

function eventHandlerName(value: string): string | undefined {
  if (!value) {return undefined;}
  if (!value.startsWith('<')) {return value.trim() || undefined;}
  try {
    const root = parseXmlDocument(value).root;
    return root.localName === 'Event' ? textContent(root).trim() || undefined : undefined;
  } catch {
    return undefined;
  }
}

function insertRoutine(target: string, routine: string): string | undefined {
  const eol = /\r\n|\r|\n/u.exec(target)?.[0] ?? /\r\n|\r|\n/u.exec(routine)?.[0] ?? '\n';
  const body = routine.replace(/\r\n|\r|\n/gu, eol).replace(/[\r\n]+$/u, '');
  const existing = target.replace(/[\r\n]+$/u, '');
  if (!body) {return undefined;}
  return existing ? `${existing}${eol}${body}` : body;
}

async function captureFile(root: ExtensionMetadataIndex, _owner: ExtensionIndexedObject, file: ExtensionIndexedObject['sidecarFiles'][number]): Promise<Buffer | undefined> {
  if (file.content) {return Buffer.from(file.content);}
  const snapshot = await captureMergePath(path.join(root.canonicalRootPath ?? root.rootPath, file.relativePath), { retainContent: true }).catch(() => undefined);
  if (snapshot?.state !== 'file' || snapshot.hash !== file.hash || snapshot.contentBase64 === undefined) {return undefined;}
  return Buffer.from(snapshot.contentBase64, 'base64');
}

function projectionFailure(
  input: { readonly row: ExtensionTransferRow; readonly incomingRoot: ExtensionMetadataIndex; readonly targetRoot: ExtensionMetadataIndex; readonly targetFormPath: string },
  message: string,
): ExtensionFormEventProjection {
  return {
    context: [],
    routineSelections: new Map(),
    routineNodes: [],
    diagnostics: [{ severity: 'error', code: 'EXTENSION_SEMANTIC_XML_UNAVAILABLE', phase: 'compare', sourceId: input.incomingRoot.sourceId, nodeId: input.row.id, path: input.targetFormPath, blocking: true, suggestedAction: message }],
  };
}

function samePath(left: string, right: string): boolean {
  const a = left.replace(/\\/gu, '/').normalize('NFC');
  const b = right.replace(/\\/gu, '/').normalize('NFC');
  return process.platform === 'win32' ? a.toLocaleLowerCase('en-US') === b.toLocaleLowerCase('en-US') : a === b;
}

function hashBuffer(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

function sameHash(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

function blocked(message: string, sourceId: string, nodeId?: string): CompareMessage {
  return { severity: 'error', code: 'EXTENSION_TRANSFER_BLOCKED', phase: 'compare', sourceId, nodeId, blocking: true, suggestedAction: message };
}
