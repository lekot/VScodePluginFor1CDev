import * as path from 'path';
import { pathToFileURL } from 'url';

import { parseBslRoutines } from '../../bsl/routineRangeProvider';
import type { BslRoutineInfo } from '../../bsl/bslRoutineTypes';
import { trimTrailingBslLineBreaks } from '../bsl/bslLineEndings';
import type { CompareMessage } from '../domain/compareContracts';
import type { CompareTreeNode } from '../compareTreeTypes';
import { diffBslModules } from '../bsl/bslRoutineDiff';
import { createBslRoutineLogicalMergePlan } from '../bsl/bslRoutineLogicalMerge';
import { hashText } from '../bsl/bslRoutineLogicalScanner';
import { applyLogicalInsertBlocks } from '../bsl/bslRoutineLogicalApply';
import type { BslRoutineLogicalMergePlan, BslRoutineLogicalSnapshot } from '../bsl/bslRoutineMergePlanTypes';
import type { ExecutableCandidateFactory } from '../adapters/mergeAdapter';
import { captureBslRoutineSpan } from '../linkedDesignerRoutineSpan';
import { scanBslInterceptorBlocks, scanBslMethods } from '../../extensionSupport/cfeProject/bslInterceptorScanner';
import { proveChangeAndValidateBaseSegments } from '../../extensionSupport/cfeProject/cfeChangeAndValidateProof';
import { captureMergePath } from '../merge/mergeSnapshot';
import type { MergeCandidate, MergeFileWitness } from '../merge/mergePreview';
import type { ExtensionLinkedRoutineSelection } from './extensionLinkedDesignerBsl';
import type { ExtensionBslBaseModule, ExtensionBslCapturedModule, ExtensionBslDecoratorIdentity, ExtensionBslModulePermission, ExtensionBslRoutineModuleDescriptor } from './extensionBslModuleTypes';
import type { ExtensionMetadataIndex } from './extensionMetadataIndex';
import type { ExtensionTransferRow } from './extensionTransfer';
import type { CfeChangeAndValidateReplacementPayload } from '../merge/mergePreview';

export function buildExtensionBslRoutineNodes(input: {
  readonly row: ExtensionTransferRow;
  readonly moduleId: string;
  readonly descriptor: ExtensionBslRoutineModuleDescriptor;
  readonly targetRoot: ExtensionMetadataIndex;
  readonly incomingRoot: ExtensionMetadataIndex;
  readonly targetRelativePath: string;
  readonly sourceRelativePath: string;
  readonly rightSnapshotId: string;
  readonly target: ExtensionBslCapturedModule;
  readonly source: ExtensionBslCapturedModule;
  readonly base?: ExtensionBslBaseModule;
  readonly permission: ExtensionBslModulePermission;
  readonly witnesses: readonly MergeFileWitness[];
  readonly routineSelections: Map<string, ExtensionLinkedRoutineSelection>;
  readonly changeAndValidate?: { readonly baseSource: string; readonly baseRoutines: readonly BslRoutineInfo[] };
}): CompareTreeNode[] {
  const diff = diffBslModules({ left: input.target.index, right: input.source.index });
  if (diff.diagnostics.some((item) => item.blocking) || input.target.decoratorError || input.source.decoratorError) {return [];}
  const blockedIncomingRoutineNames = new Set(diff.routines
    .filter((item) => item.mergeBlockReason)
    .map((item) => item.normalizedName));
  const incomingInterceptorCollisions = findInterceptorCollisions(input.source, blockedIncomingRoutineNames);
  const targetInterceptorCollisions = findInterceptorCollisions(input.target);
  const nodes: CompareTreeNode[] = [];
  for (const item of diff.routines) {
    const left = item.left;
    const right = item.right;
    const leftDecorator = left ? input.target.decorators.get(left.normalizedName) : undefined;
    const rightDecorator = right ? input.source.decorators.get(right.normalizedName) : undefined;
    const decoratorDrift = Boolean(left && right && !sameDecorator(leftDecorator, rightDecorator));
    const routine = right ?? left!;
    const decorator = rightDecorator ?? leftDecorator;
    const key = decoratorDrift
      ? `decorator-drift:${routine.normalizedName}:${decoratorKey(leftDecorator)}=>${decoratorKey(rightDecorator)}`
      : routineIdentityKey(routine, decorator);
    const nodeId = routineNodeId(input.moduleId, key);
    let reason: string | undefined;
    let factory: ExecutableCandidateFactory | undefined;
    if (decoratorDrift) {
      reason = 'Декоратор перехватчика или целевой метод изменился; измените декоратор и тело процедуры одним явным ручным решением.';
    } else if (item.mergeBlockReason) {
      reason = item.mergeBlockReason;
    } else if (rightDecorator && item.status !== 'unchanged'
      && incomingInterceptorCollisions.has(interceptorSemanticKey(rightDecorator))) {
      reason = 'В исходном модуле несколько перехватчиков одного типа для одного базового метода; выбор требует ручного разрешения.';
    } else if (rightDecorator && item.status !== 'unchanged'
      && targetInterceptorCollisions.has(interceptorSemanticKey(rightDecorator))) {
      reason = 'В целевом модуле несколько перехватчиков одного типа для одного базового метода; выбор требует ручного разрешения.';
    } else if (item.status === 'added' && rightDecorator && input.target.index.routines.some((candidate) => {
      const targetDecorator = input.target.decorators.get(candidate.normalizedName);
      return candidate.normalizedName !== routine.normalizedName
        && targetDecorator !== undefined
        && interceptorSemanticKey(targetDecorator) === interceptorSemanticKey(rightDecorator);
    })) {
      reason = 'В целевом модуле уже есть перехватчик того же типа для этого базового метода; второй блок не добавляется автоматически.';
    } else if (decorator && (decorator.kind === 'before' || decorator.kind === 'after') && routine.kind === 'function') {
      reason = 'Платформа допускает перехваты Перед/После только для процедур.';
    } else if (!input.permission.allowed) {
      reason = input.permission.reason;
    } else if (decorator?.kind === 'changeAndValidate') {
      if (item.status === 'unchanged') {
        reason = 'Нет отдельного входящего изменения для переноса.';
      } else if (item.status === 'changed' && left && right) {
        const proof = input.changeAndValidate
          ? buildChangeAndValidateReplacement(input, left, right, leftDecorator, rightDecorator)
          : undefined;
        if (proof) {factory = createChangeAndValidateFactory(input, nodeId, proof);}
        else {reason = 'ИзменениеИКонтроль требует доказательства базового BSL-модуля и конкретного базового метода; без полного proof перенос заблокирован.';}
      } else {
        reason = 'ИзменениеИКонтроль требует доказательства базового BSL-модуля и конкретного базового метода; без полного proof перенос заблокирован.';
      }
    } else if (item.status === 'added' && right) {
      const captured = captureExtensionRoutineSource(input.source.source, right, rightDecorator);
      if (!captured) {reason = 'Не удалось атомарно захватить декоратор и тело входящей процедуры.';}
      else {factory = createRoutineInsertFactory(input, right, nodeId, captured);}
    } else if (item.status === 'changed' && left && right) {
      // CF proves the adopted owner and interceptor target, not the ancestry of a
      // CFE-local routine body. Keep the logical base source/routine as one CFE snapshot.
      const baseRoutine = left;
      const baseSource = input.target.source;
      const plan = createBslRoutineLogicalMergePlan({
        moduleId: input.moduleId,
        base: { source: baseSource, routine: baseRoutine },
        current: { source: input.target.source, routine: left },
        incoming: { source: input.source.source, routine: right },
      });
      if (plan.status === 'auto') {
        factory = createLogicalRoutineFactory(input, baseSource, baseRoutine, right, nodeId);
      } else {
        reason = manualLogicalReason(plan);
      }
    } else if (item.status === 'deleted') {
      reason = 'Удаление процедуры не выполняется автоматически; объедините изменение вручную.';
    } else if (item.status === 'reordered') {
      reason = 'Порядок процедур изменился; автоматическое слияние порядка недоступно.';
    } else {
      reason = 'Нет отдельного входящего изменения для переноса.';
    }
    const status = item.status === 'added' ? 'rightOnly' : item.status === 'deleted' ? 'leftOnly'
      : item.status === 'unchanged' ? 'equal' : 'changed';
    nodes.push({
      id: nodeId, label: routine.name, kind: 'bslRoutine', status,
      leftValue: left ? `${left.kind} ${left.parameterText}` : '',
      rightValue: right ? `${right.kind} ${right.parameterText}` : '',
      mergeable: Boolean(factory),
      payloadRef: `bslRoutine:${input.moduleId}:${key}`,
      ...(reason && status !== 'equal' ? { conflict: { kind: 'bslLogicalConflict', blocking: true, message: reason } } : {}),
      mergeState: factory
        ? { state: 'ready', targetFilePath: input.targetRelativePath }
        : { state: status === 'equal' ? 'readOnly' : 'blocked', reason: reason ?? 'Процедура недоступна для автоматического переноса.' },
      presentation: { metadataType: input.row.target!.metadataType, moduleKind: input.descriptor.kind, qualifiedName: input.row.qualifiedName },
      children: [],
    });
    if (factory) {
      input.routineSelections.set(nodeId, {
        nodeId, rowId: input.row.id, moduleId: input.moduleId, candidateFactory: factory,
      });
    }
  }
  return nodes;
}

function buildChangeAndValidateReplacement(
  input: Parameters<typeof buildExtensionBslRoutineNodes>[0],
  targetRoutine: BslRoutineInfo,
  sourceRoutine: BslRoutineInfo,
  targetDecorator?: ExtensionBslDecoratorIdentity,
  sourceDecorator?: ExtensionBslDecoratorIdentity,
): CfeChangeAndValidateReplacementPayload | undefined {
  if (!input.changeAndValidate || targetDecorator?.kind !== 'changeAndValidate' || sourceDecorator?.kind !== 'changeAndValidate'
    || targetDecorator.targetMethod !== sourceDecorator.targetMethod) {return undefined;}
  let baseMethods: ReturnType<typeof scanBslMethods>;
  let targetBlocks: ReturnType<typeof scanBslInterceptorBlocks>;
  let sourceBlocks: ReturnType<typeof scanBslInterceptorBlocks>;
  try {
    baseMethods = scanBslMethods(input.changeAndValidate.baseSource)
      .filter((candidate) => candidate.normalizedName === targetDecorator.targetMethod);
    targetBlocks = scanBslInterceptorBlocks(input.target.source)
      .filter((block) => block.interceptorKind === 'changeAndValidate'
        && block.method.normalizedName === targetRoutine.normalizedName
        && normalizeName(block.targetMethodName) === targetDecorator.targetMethod);
    sourceBlocks = scanBslInterceptorBlocks(input.source.source)
      .filter((block) => block.interceptorKind === 'changeAndValidate'
        && block.method.normalizedName === sourceRoutine.normalizedName
        && normalizeName(block.targetMethodName) === sourceDecorator.targetMethod);
  } catch {
    return undefined;
  }
  if (baseMethods.length !== 1 || targetBlocks.length !== 1 || sourceBlocks.length !== 1) {return undefined;}
  const baseMethod = baseMethods[0]!;
  const targetBlock = targetBlocks[0]!;
  const sourceBlock = sourceBlocks[0]!;
  if (targetBlock.method.wrappers.some((wrapper) => wrapper.kind === 'preprocessor')
    || sourceBlock.method.wrappers.some((wrapper) => wrapper.kind === 'preprocessor')) {return undefined;}
  if (!baseMethod.bodyText || !targetBlock.method.bodyText || !sourceBlock.method.bodyText
    || !proveChangeAndValidateBaseSegments(baseMethod.bodyText, targetBlock.method.bodyText).ok
    || !proveChangeAndValidateBaseSegments(baseMethod.bodyText, sourceBlock.method.bodyText).ok) {return undefined;}
  const targetEol = detectEol(input.target.source) ?? '\n';
  const rawTargetEnvelope = targetBlock.coreText.replace(/\n/gu, targetEol);
  const firstIndex = input.target.source.indexOf(rawTargetEnvelope);
  if (firstIndex < 0 || firstIndex !== input.target.source.lastIndexOf(rawTargetEnvelope)) {return undefined;}
  return {
    targetEnvelope: rawTargetEnvelope,
    sourceEnvelope: sourceBlock.coreText,
    targetRoutineName: targetRoutine.normalizedName,
    expectedTargetModuleHash: input.target.file.hash,
  };
}

function createChangeAndValidateFactory(
  input: Parameters<typeof buildExtensionBslRoutineNodes>[0],
  nodeId: string,
  replacement: CfeChangeAndValidateReplacementPayload,
): ExecutableCandidateFactory {
  const targetPath = path.join(input.targetRoot.canonicalRootPath ?? input.targetRoot.rootPath, input.targetRelativePath);
  const targetUri = pathToFileURL(targetPath).toString();
  const expectedRawHash = input.target.file.hash;
  const expectedSemanticHash = semanticHash(input.target.content);
  return async () => {
    const current = await captureMergePath(targetPath, { retainContent: true }).catch(() => undefined);
    if (!current || current.state !== 'file' || current.hash !== expectedRawHash || current.contentBase64 === undefined) {
      return blockedResult(input.targetRoot.sourceId, nodeId, `Целевой BSL-модуль изменился после сравнения: ${input.targetRelativePath}`);
    }
    const currentText = Buffer.from(current.contentBase64, 'base64').toString('utf8');
    const firstIndex = currentText.indexOf(replacement.targetEnvelope);
    if (firstIndex < 0 || firstIndex !== currentText.lastIndexOf(replacement.targetEnvelope)) {
      return blockedResult(input.targetRoot.sourceId, nodeId, 'C&V target envelope отсутствует или неоднозначен перед preview.');
    }
    const eol = detectEol(currentText) ?? '\n';
    const sourceEnvelope = replacement.sourceEnvelope.replace(/\r\n|\r|\n/gu, eol);
    const nextText = `${currentText.slice(0, firstIndex)}${sourceEnvelope}${currentText.slice(firstIndex + replacement.targetEnvelope.length)}`;
    return {
      ok: true,
      candidate: {
        kind: 'bslRoutineReplace',
        sourceId: input.incomingRoot.sourceId,
        snapshotId: input.rightSnapshotId,
        nodeId,
        targetUri,
        expectedOldHash: expectedSemanticHash,
        newHash: hashText(nextText),
        sourceWitnesses: [...input.witnesses],
        cfeChangeAndValidate: replacement,
      },
    };
  };
}

function createRoutineInsertFactory(
  input: Parameters<typeof buildExtensionBslRoutineNodes>[0],
  routine: BslRoutineInfo,
  nodeId: string,
  captured: { readonly sourceText: string; readonly routineRange?: BslRoutineInfo['range']; readonly sourceTextRange?: BslRoutineInfo['range'] },
): ExecutableCandidateFactory {
  const targetPath = path.join(input.targetRoot.canonicalRootPath ?? input.targetRoot.rootPath, input.targetRelativePath);
  const targetUri = pathToFileURL(targetPath).toString();
  const expectedRawHash = input.target.file.hash;
  const expectedSemanticHash = semanticHash(input.target.content);
  return async () => {
    const current = await captureMergePath(targetPath, { retainContent: true }).catch(() => undefined);
    if (!current || current.state !== 'file' || current.hash !== expectedRawHash || current.contentBase64 === undefined) {
      return blockedResult(input.targetRoot.sourceId, nodeId, `Целевой BSL-модуль изменился после сравнения: ${input.targetRelativePath}`);
    }
    const currentText = Buffer.from(current.contentBase64, 'base64').toString('utf8');
    const parsed = parseBslRoutines(currentText);
    if (parsed.diagnostics.some((diagnostic) => diagnostic.severity === 'error')
      || parsed.routines.some((candidate) => candidate.normalizedName === routine.normalizedName)) {
      return blockedResult(input.targetRoot.sourceId, nodeId, 'Целевой BSL-модуль больше не допускает однозначную вставку этой процедуры.');
    }
    const next = appendRoutine(currentText, captured.sourceText);
    const candidate: MergeCandidate = {
      kind: 'bslRoutineInsert', sourceId: input.incomingRoot.sourceId,
      snapshotId: input.rightSnapshotId, nodeId, targetUri,
      expectedOldHash: expectedSemanticHash, newHash: hashText(next), sourceWitnesses: [...input.witnesses],
      bslRoutine: {
        kind: 'insertRoutine', targetPath: targetUri, expectedOldHash: expectedSemanticHash, newHash: hashText(next),
        routine: { name: routine.name, normalizedName: routine.normalizedName, kind: routine.kind, exported: routine.exported },
        sourceText: captured.sourceText,
        ...(captured.routineRange ? { sourceRange: captured.routineRange } : {}),
        ...(captured.sourceTextRange ? { sourceTextRange: captured.sourceTextRange } : {}),
      },
    };
    return { ok: true, candidate };
  };
}

function captureExtensionRoutineSource(
  source: string,
  routine: BslRoutineInfo,
  decorator?: ExtensionBslDecoratorIdentity,
): { readonly sourceText: string; readonly routineRange?: BslRoutineInfo['range']; readonly sourceTextRange?: BslRoutineInfo['range'] } | undefined {
  if (!decorator) {
    const captured = captureBslRoutineSpan(source, routine);
    return captured ? { sourceText: captured.sourceText, routineRange: captured.routineRange, sourceTextRange: captured.sourceTextRange } : undefined;
  }
  if (decorator.kind === 'changeAndValidate') {return undefined;}
  const blocks = scanBslInterceptorBlocks(source).filter((block) => block.method.normalizedName === routine.normalizedName);
  if (blocks.length !== 1) {return undefined;}
  const block = blocks[0]!;
  if (block.interceptorKind !== decorator.kind || block.targetMethodName.normalize('NFC').toLocaleLowerCase('en-US') !== decorator.targetMethod) {
    return undefined;
  }
  // coreText is the scanner's atomic context-directive + decorator + procedure span.
  // Intervening comments stay in that envelope; only line endings are normalized.
  return { sourceText: block.coreText, routineRange: routine.range };
}

function createLogicalRoutineFactory(
  input: Parameters<typeof buildExtensionBslRoutineNodes>[0],
  baseSource: string,
  baseRoutine: BslRoutineInfo,
  incomingRoutine: BslRoutineInfo,
  nodeId: string,
): ExecutableCandidateFactory {
  const targetPath = path.join(input.targetRoot.canonicalRootPath ?? input.targetRoot.rootPath, input.targetRelativePath);
  const targetUri = pathToFileURL(targetPath).toString();
  const expectedRawHash = input.target.file.hash;
  const expectedSemanticHash = semanticHash(input.target.content);
  return async () => {
    const current = await captureMergePath(targetPath, { retainContent: true }).catch(() => undefined);
    if (!current || current.state !== 'file' || current.hash !== expectedRawHash || current.contentBase64 === undefined) {
      return blockedResult(input.targetRoot.sourceId, nodeId, `Целевой BSL-модуль изменился после сравнения: ${input.targetRelativePath}`);
    }
    const source = Buffer.from(current.contentBase64, 'base64').toString('utf8');
    const parsed = parseBslRoutines(source);
    const currentRoutine = parsed.routines.find((item) => item.normalizedName === incomingRoutine.normalizedName);
    if (parsed.diagnostics.some((diagnostic) => diagnostic.severity === 'error') || !currentRoutine) {
      return blockedResult(input.targetRoot.sourceId, nodeId, 'Текущую целевую процедуру нельзя подтвердить перед preview.');
    }
    const currentSnapshot: BslRoutineLogicalSnapshot = { source, routine: currentRoutine };
    const plan = createBslRoutineLogicalMergePlan({
      moduleId: input.moduleId,
      base: { source: baseSource, routine: baseRoutine },
      current: currentSnapshot,
      incoming: { source: input.source.source, routine: incomingRoutine },
    });
    if (plan.status !== 'auto') {return blockedResult(input.targetRoot.sourceId, nodeId, manualLogicalReason(plan));}
    const next = applyLogicalInsertBlocks(currentSnapshot, plan);
    if (!next) {return blockedResult(input.targetRoot.sourceId, nodeId, 'Не удалось разрешить якоря безопасной вставки перед preview.');}
    return {
      ok: true,
      candidate: {
        kind: 'bslLogicalRoutineMerge', sourceId: input.incomingRoot.sourceId,
        snapshotId: input.rightSnapshotId, nodeId, targetUri,
        expectedOldHash: expectedSemanticHash, newHash: hashText(next), sourceWitnesses: [...input.witnesses],
        logicalRoutine: { moduleId: input.moduleId, current: currentSnapshot, plan },
      },
    };
  };
}

function appendRoutine(source: string, routineSource: string): string {
  const eol = detectEol(source) ?? detectEol(routineSource) ?? '\n';
  const current = trimTrailingBslLineBreaks(source);
  const routine = trimTrailingBslLineBreaks(routineSource).replace(/\r\n|\r|\n/gu, eol);
  return current.length === 0 ? routine : `${current}${eol}${routine}`;
}

function detectEol(source: string): string | undefined {return /\r\n|\r|\n/u.exec(source)?.[0];}

function manualLogicalReason(plan: BslRoutineLogicalMergePlan): string {
  const reasons = new Set(plan.diagnostics.map((diagnostic) => diagnostic.reason));
  if (reasons.has('routine-identity-changed')) {return 'Сигнатура, директивы или идентичность процедуры различаются; объедините её вручную.';}
  if (reasons.has('scanner-diagnostic')) {return 'Не удалось безопасно разобрать тело процедуры для автоматического слияния.';}
  if (reasons.has('changed-existing-node')) {return 'Изменена существующая логика процедуры; автоматический перенос поддерживает только безопасные вставки.';}
  if (reasons.has('no-logical-insertion')) {return 'Изменение требует замены или удаления логики; выполните ручное слияние.';}
  return 'Не удалось подтвердить безопасные якоря логической вставки; выполните ручное слияние.';
}

function sameDecorator(left?: ExtensionBslDecoratorIdentity, right?: ExtensionBslDecoratorIdentity): boolean {
  return left?.kind === right?.kind && left?.targetMethod === right?.targetMethod;
}

function findInterceptorCollisions(
  module: ExtensionBslCapturedModule,
  excludedRoutineNames: ReadonlySet<string> = new Set()
): ReadonlySet<string> {
  const routineNamesByInterceptor = new Map<string, Set<string>>();
  for (const routine of module.index.routines) {
    if (excludedRoutineNames.has(routine.normalizedName)) {continue;}
    const decorator = module.decorators.get(routine.normalizedName);
    if (!decorator) {continue;}
    const key = interceptorSemanticKey(decorator);
    const names = routineNamesByInterceptor.get(key) ?? new Set<string>();
    names.add(routine.normalizedName);
    routineNamesByInterceptor.set(key, names);
  }
  return new Set([...routineNamesByInterceptor]
    .filter(([, names]) => names.size > 1)
    .map(([key]) => key));
}

function interceptorSemanticKey(decorator: ExtensionBslDecoratorIdentity): string {
  return `${decorator.kind}\0${decorator.targetMethod}`;
}

function routineIdentityKey(routine: BslRoutineInfo, decorator?: ExtensionBslDecoratorIdentity): string {
  return `${decorator?.kind ?? 'routine'}:${decorator?.targetMethod ?? ''}:${normalizeName(routine.normalizedName)}`;
}

function decoratorKey(decorator?: ExtensionBslDecoratorIdentity): string {return decorator ? `${decorator.kind}:${decorator.targetMethod}` : 'routine';}
function routineNodeId(moduleId: string, key: string): string {return `bsl:routine:${moduleId}:${encodeURIComponent(key)}`;}
function normalizeName(value: string): string {return value.normalize('NFC').toLocaleLowerCase('en-US');}
function semanticHash(content: Buffer): string {return hashText(content.toString('utf8'));}

function blockedResult(sourceId: string, nodeId: string, message: string): Awaited<ReturnType<ExecutableCandidateFactory>> {
  const diagnostic: CompareMessage = { severity: 'error', code: 'EXTENSION_BSL_PREVIEW_BLOCKED', phase: 'preview', sourceId, nodeId, blocking: true, suggestedAction: message };
  return { ok: false, diagnostics: [diagnostic] };
}
