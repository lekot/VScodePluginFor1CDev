import type { RootObjectConfigurationMutation } from '../services/configurationXmlUpdater';
import * as fs from 'fs/promises';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { CompareMessage } from './domain/compareContracts';
import { MISSING_TARGET_HASH, type MergeCandidate, type MergeFileWitness } from './merge/mergePreview';
import { captureMergePath, mergeSnapshotHash } from './merge/mergeSnapshot';
import { assertNoSymlinkSegments, assertPathWithinRoot } from '../services/configurationSession/pathBoundary';
import { isPathInside } from '../services/configurationSession/pathBoundary';
import { validateMergeFileWitnesses } from './merge/capturedFileWrite';
import { createCapturedOutputCandidate, createCapturedWriteCandidate, materializePackageMembers, materializeRootConfigurationWrite } from './linkedDesignerPackageWrites';
import { composeBslCandidates } from './linkedDesignerBslMaterializer';
import { composeXmlCandidates } from './linkedDesignerXmlMaterializer';
import { validateFinalLinkedDesignerState } from './linkedDesignerValidation';
import { namespaceUriForName } from './adapters/semanticXml/semanticXmlIdentity';
import { blocked, normalizeAbsolutePath, normalizePath, stripHash, uniqueWitnesses } from './linkedDesignerUtils';
import { mapLimit } from './compareBuildPipeline';
import { formXmlReferencesHandler } from './linkedDesignerContext';
import { materializeLinkedTemplateTypeTransition } from './linkedDesignerTemplateTransitions';
import { resolveSelectedLinkedDesignerPackages } from './linkedDesignerPackageHydration';
import { captureSelectedFormReferenceOwnerStates } from './linkedDesignerReferenceOwners';
import { elementChildren, parseXmlDocument, textContent } from './xml/xmlDom';
import type { LinkedDesignerMaterializerContext, LinkedDesignerMaterializationResult, LinkedDesignerPackageRecipe, LinkedFormXmlSnapshot, LinkedRootObjectCopyRecipe } from './linkedDesignerTypes';
import type { ConfigurationRootPropertySelection } from './configurationRootPropertiesTypes';
import { materializeConfigurationRootProperties } from './configurationRootPropertiesMaterializer';
import { selectedConfigurationRootMetadataDelta } from './configurationRootPropertiesReferenceResolver';
import { isConfigurationRootPropertiesNodeId } from './configurationRootPropertiesProjection';

const MDCLASSES_NAMESPACE = 'http://v8.1c.ru/8.3/MDClasses';

export { type LinkedDesignerKind, type LinkedDesignerPackageMember, type LinkedDesignerPackageRecipe, type LinkedDesignerPackageReference, type LinkedDesignerPackageReferenceIndex, type LinkedDesignerFileWriteMember, type LinkedFormModuleSnapshot, type LinkedFormXmlSnapshot, type LinkedDefaultFormDependency, type LinkedDesignerRootConfigurationSnapshot, type LinkedDesignerCompareIndex, type LinkedDesignerMaterializerContext, type LinkedDesignerMaterializationResult } from './linkedDesignerTypes';
export { buildLinkedDesignerCompareIndex, buildLinkedDesignerPackageReferenceIndex, bindLinkedDesignerPackageNodes, captureLinkedRootConfiguration } from './linkedDesignerPackageIndex';

/** Materializes linked packages and selected XML/BSL changes as captured writes per target file. */
export async function materializeLinkedDesignerSelection(
  input: LinkedDesignerMaterializerContext,
  nodeIds: readonly string[],
): Promise<LinkedDesignerMaterializationResult> {
  const diagnostics: CompareMessage[] = [];
  const selectedPackages = new Map<string, LinkedDesignerPackageRecipe>();
  const selectedRootObjectCopies = new Map<string, LinkedRootObjectCopyRecipe>();
  const selectedCandidates: MergeCandidate[] = [];
  const rootMutations: RootObjectConfigurationMutation[] = [];
  const selectedRootProperties: ConfigurationRootPropertySelection[] = [];
  const sourceRoots = new Set(input.session.state.sources.map((source) => source.sourceId));

  if (nodeIds.length === 0) {return { ok: false, diagnostics: [blocked('Выберите хотя бы одно поддерживаемое изменение.', input.sourceId)] };}
  const rootSelections = input.rootProperties
    ? nodeIds.map((nodeId) => input.rootProperties!.selectionsByNodeId.get(nodeId)).filter((selection): selection is ConfigurationRootPropertySelection => Boolean(selection))
    : [];
  if (rootSelections.length > 0) {
    const rootPath = path.join(input.targetRootPath, 'Configuration.xml');
    const current = await captureMergePath(rootPath, { retainContent: false }).catch(() => undefined);
    if (current?.state !== 'file' || current.hash !== input.rootProperties!.target.rawHash) {
      return { ok: false, diagnostics: [blocked('Целевой Configuration.xml изменился после сравнения. Повторите сравнение.', input.targetSourceId)] };
    }
  }
  const selectedReferencesByPackageId = new Map<string, import('./linkedDesignerTypes').LinkedDesignerPackageReference>();
  for (const nodeId of nodeIds) {
    const reference = input.packageReferencesByNodeId?.get(nodeId);
    if (reference) {selectedReferencesByPackageId.set(reference.packageId, reference);}
  }
  const selectedReferenceRecipes = new Map<string, LinkedDesignerPackageRecipe>();
  if (selectedReferencesByPackageId.size > 0) {
    const resolved = await resolveSelectedLinkedDesignerPackages({
      context: input,
      references: [...selectedReferencesByPackageId.values()],
    });
    if (resolved.diagnostics.length > 0) {return { ok: false, diagnostics: [...resolved.diagnostics] };}
    for (const [nodeId, recipe] of resolved.recipesByNodeId) {selectedReferenceRecipes.set(nodeId, recipe);}
  }
  const wholeObjectTasks: Array<{ nodeId: string; recipe: LinkedRootObjectCopyRecipe }> = [];
  for (const nodeId of nodeIds) {
    const wholeObjectCopy = input.wholeObjectCopiesByNodeId?.get(nodeId);
    if (wholeObjectCopy
      && !input.rootProperties?.selectionsByNodeId.get(nodeId)
      && !isConfigurationRootPropertiesNodeId(nodeId)
      && !input.templateTypeTransitionsByNodeId?.get(nodeId)
      && !(selectedReferenceRecipes.get(nodeId) ?? input.packagesByNodeId?.get(nodeId))
      && !input.fileWritesByNodeId?.get(nodeId)) {
      wholeObjectTasks.push({ nodeId, recipe: wholeObjectCopy });
    }
  }
  const wholeObjectResults = await mapLimit(
    wholeObjectTasks,
    16,
    (task) => materializeWholeObjectCopy(input, task.recipe),
  );
  const wholeObjectResultByNodeId = new Map<string, Awaited<ReturnType<typeof materializeWholeObjectCopy>>>();
  for (let index = 0; index < wholeObjectTasks.length; index += 1) {
    wholeObjectResultByNodeId.set(wholeObjectTasks[index]!.nodeId, wholeObjectResults[index]!);
  }
  for (const nodeId of nodeIds) {
    const rootSelection = input.rootProperties?.selectionsByNodeId.get(nodeId);
    if (rootSelection) {
      const result = await rootSelection.candidateFactory();
      if (!result.ok) {diagnostics.push(...result.diagnostics);}
      else {selectedRootProperties.push(rootSelection);}
      continue;
    }
    if (isConfigurationRootPropertiesNodeId(nodeId)) {
      diagnostics.push(blocked('Р’С‹Р±СЂР°РЅРЅС‹Р№ СѓР·РµР» РєРѕСЂРЅРµРІРѕРіРѕ СЃРІРѕР№СЃС‚РІР° РѕС‚СЃСѓС‚СЃС‚РІСѓРµС‚ РІ captured host projection.', input.sourceId, nodeId));
      continue;
    }
    const templateTransition = input.templateTypeTransitionsByNodeId?.get(nodeId);
    if (templateTransition) {
      const factory = input.candidateFactories.get(nodeId);
      if (!factory) {
        diagnostics.push(blocked('TemplateType bundle не содержит captured XML candidate.', input.sourceId, nodeId));
        continue;
      }
      const scalar = await factory();
      if (!scalar.ok) {diagnostics.push(...scalar.diagnostics); continue;}
      const materialized = await materializeLinkedTemplateTypeTransition({
        context: input,
        binding: templateTransition,
        scalarCandidate: scalar.candidate,
      });
      if ('diagnostic' in materialized) {diagnostics.push(materialized.diagnostic);}
      else {selectedCandidates.push(...materialized.candidates);}
      continue;
    }
    const recipe = selectedReferenceRecipes.get(nodeId) ?? input.packagesByNodeId?.get(nodeId);
    if (recipe) {
      if (recipe.action === 'delete' && !recipe.targetDirectoryWitness) {
        diagnostics.push(blocked('Удаляемый Designer-пакет не содержит witness каталога sidecar.', input.targetSourceId, nodeId));
        continue;
      }
      const existing = selectedPackages.get(recipe.packageId);
      if (existing && existing.action !== recipe.action) {
        diagnostics.push(blocked('Один Designer-пакет одновременно выбран для добавления и удаления.', input.sourceId, nodeId));
      }
      selectedPackages.set(recipe.packageId, recipe);
      if (recipe.rootRegistration) {
        rootMutations.push({ type: recipe.action === 'copy' ? 'add' : 'remove', ...recipe.rootRegistration });
        continue;
      }
      if (recipe.registrationNodeId && recipe.registrationNodeId !== nodeId) {
        const factory = input.candidateFactories.get(recipe.registrationNodeId);
        if (!factory) {
          diagnostics.push(blocked('Связанная регистрация недоступна в текущем compare snapshot.', input.sourceId, nodeId));
        } else {
          const registration = await factory();
          if (!registration.ok) {diagnostics.push(...registration.diagnostics);}
          else {selectedCandidates.push(registration.candidate);}
        }
      } else if (recipe.registrationNodeId) {
        const factory = input.candidateFactories.get(nodeId);
        if (!factory) {diagnostics.push(blocked('Узел регистрации не имеет host-side candidate.', input.sourceId, nodeId));}
        else {
          const registration = await factory();
          if (!registration.ok) {diagnostics.push(...registration.diagnostics);}
          else {selectedCandidates.push(registration.candidate);}
        }
      }
      continue;
    }

    const capturedFile = input.fileWritesByNodeId?.get(nodeId);
    if (capturedFile) {
      const candidate = await createCapturedWriteCandidate(input, {
        nodeId,
        targetRelativePath: capturedFile.targetRelativePath,
        expectedTargetHash: capturedFile.expectedTargetHash,
        sourceRelativePath: capturedFile.sourceRelativePath,
        sourceHash: capturedFile.sourceHash,
        content: capturedFile.content,
      });
      if ('diagnostic' in candidate) {diagnostics.push(candidate.diagnostic);}
      else {selectedCandidates.push(candidate);}
      continue;
    }

    const wholeObjectCopy = input.wholeObjectCopiesByNodeId?.get(nodeId);
    if (wholeObjectCopy) {
      const materialized = wholeObjectResultByNodeId.get(nodeId) ?? await materializeWholeObjectCopy(input, wholeObjectCopy);
      if ('diagnostic' in materialized) {
        diagnostics.push(materialized.diagnostic);
      } else {
        selectedRootObjectCopies.set(nodeId, wholeObjectCopy);
        selectedCandidates.push(...materialized.candidates);
        if (wholeObjectCopy.configurationMode === 'registered') {
          rootMutations.push({ type: 'add', ...wholeObjectCopy.rootRegistration });
        }
      }
      continue;
    }

    const factory = input.candidateFactories.get(nodeId);
    if (!factory) {
      diagnostics.push(blocked('Выбранный узел отсутствует в текущем host-side сравнении.', input.sourceId, nodeId));
      continue;
    }
    const result = await factory();
    if (!result.ok) {diagnostics.push(...result.diagnostics);}
    else {selectedCandidates.push(result.candidate);}
  }
  if (diagnostics.length > 0) {return { ok: false, diagnostics };}

  const selectedXmlTargets = await selectedXmlTargetPaths(input.targetRootPath, selectedCandidates);
  const referenceOwnerCapture = await captureSelectedFormReferenceOwnerStates(input, selectedPackages, selectedXmlTargets.paths);
  if (referenceOwnerCapture.diagnostics.length > 0) {
    return { ok: false, diagnostics: [...referenceOwnerCapture.diagnostics] };
  }
  const deletedFormReferenceWitnesses = referenceOwnerCapture.witnesses;

  const formXmlContentCache = new Map<string, string>();
  const touchedFormModuleIds = new Set<string>();
  for (let index = 0; index < selectedCandidates.length; index += 1) {
    const candidate = selectedCandidates[index]!;
    const witnesses: MergeFileWitness[] = [
      ...(input.defaultFormDependencies?.get(candidate.nodeId)?.targetWitnesses ?? []),
      ...(input.eventRoutineDependencies?.get(candidate.nodeId)?.targetWitnesses ?? []),
    ];
    const deletedRoutine = candidate.bslRoutine?.kind === 'deleteRoutine' ? candidate.bslRoutine.routine.normalizedName : undefined;
    if (deletedRoutine) {
      const candidateModuleId = resolveCandidateModuleId(input, candidate);
      if (candidateModuleId) {
        touchedFormModuleIds.add(candidateModuleId);
      }
      for (const form of input.formXmlSnapshots ?? []) {
        if (candidateModuleId && form.moduleId !== candidateModuleId) {
          continue;
        }
        const loaded = await loadVerifiedFormXmlContent(input.targetRootPath, form, formXmlContentCache);
        if (!loaded.ok) {
          return { ok: false, diagnostics: [blocked(loaded.message, input.targetSourceId, candidate.nodeId)] };
        }
        if (formXmlReferencesHandler(loaded.content, deletedRoutine)) {
          witnesses.push({
            sourceId: input.targetSourceId,
            relativePath: form.targetRelativePath,
            expectedHash: form.targetHash,
            kind: 'file',
          });
        }
      }
    }
    if (witnesses.length > 0) {
      selectedCandidates[index] = {
        ...candidate,
        sourceWitnesses: uniqueWitnesses([...(candidate.sourceWitnesses ?? []), ...witnesses]),
      };
    }
  }

  const packageWrites: MergeCandidate[] = [];
  for (const recipe of selectedPackages.values()) {
    const memberResults = await materializePackageMembers(input, recipe);
    if ('diagnostic' in memberResults) {diagnostics.push(memberResults.diagnostic);continue;}
    packageWrites.push(...memberResults.candidates);
  }
  if (diagnostics.length > 0) {return { ok: false, diagnostics };}
  if (rootMutations.length > 0 || selectedRootProperties.length > 0) {
    const rootWrite = rootMutations.length > 0 ? await materializeRootConfigurationWrite(
      input,
      rootMutations,
      [...selectedPackages.values(), ...selectedRootObjectCopies.values()],
    ) : undefined;
    let rootContent: Buffer | undefined;
    let rootWitnesses: MergeFileWitness[] = [];
    if (rootWrite && 'diagnostic' in rootWrite) {return { ok: false, diagnostics: [rootWrite.diagnostic] };}
    if (rootWrite) {
      const encoded = rootWrite.candidate.fileWrite?.contentBase64;
      if (!encoded) {return { ok: false, diagnostics: [blocked('Р РµРіРёСЃС‚СЂР°С†РёСЏ root РѕР±СЉРµРєС‚Р° РЅРµ СЃРѕРґРµСЂР¶РёС‚ captured Configuration.xml bytes.', input.sourceId)] };}
      rootContent = Buffer.from(encoded, 'base64');
      rootWitnesses = [...(rootWrite.candidate.fileWrite?.witnesses ?? [])];
    } else if (input.rootConfiguration?.targetContent) {
      rootContent = Buffer.from(input.rootConfiguration.targetContent);
    }
    if (!rootContent || !input.rootProperties) {
      if (rootWrite) {packageWrites.push(rootWrite.candidate);}
      else {return { ok: false, diagnostics: [blocked('РќРµ СѓРґР°Р»РѕСЃСЊ РїРѕР»СѓС‡РёС‚СЊ captured Configuration.xml РґР»СЏ root-properties write.', input.sourceId)] };}
    } else {
      const delta = selectedConfigurationRootMetadataDelta({
        selectedNodeIds: nodeIds,
        metadataActionsByNodeId: input.rootProperties.metadataActionsByNodeId,
      });
      const rootOutput = await materializeConfigurationRootProperties({
        target: input.rootProperties.target,
        source: input.rootProperties.source,
        contentAfterRootMutations: rootContent,
        selections: selectedRootProperties,
        references: input.rootProperties.references,
        selectedMetadataDelta: delta,
      });
      if ('diagnostic' in rootOutput) {return { ok: false, diagnostics: [blocked(rootOutput.diagnostic, input.sourceId)] };}
      const candidate = await createCapturedOutputCandidate(input, {
        nodeId: selectedRootProperties[0]?.nodeId ?? rootWrite?.candidate.nodeId ?? 'configuration-root-properties',
        targetRelativePath: 'Configuration.xml',
        expectedTargetHash: input.rootProperties.target.rawHash,
        content: rootOutput.content,
        witnesses: [...rootWitnesses, ...rootOutput.sourceWitnesses],
      });
      packageWrites.push(candidate);
    }
  }

  const deletionWitnessesByOwner = new Map<string, MergeFileWitness[]>();
  for (const recipe of selectedPackages.values()) {
    if (recipe.action !== 'delete' || recipe.rootRegistration || !recipe.ownerTargetRelativePath || !recipe.targetDirectoryWitness) {continue;}
    deletionWitnessesByOwner.set(recipe.ownerTargetRelativePath, [
      ...(deletionWitnessesByOwner.get(recipe.ownerTargetRelativePath) ?? []),
      recipe.targetDirectoryWitness,
    ]);
  }
  const deletionOwnerPathKeys = new Map([...deletionWitnessesByOwner.keys()].map((relativePath) => [normalizePath(relativePath), relativePath]));
  for (const state of referenceOwnerCapture.states) {
    const witness: MergeFileWitness = {
      sourceId: input.targetSourceId,
      relativePath: state.targetRelativePath,
      expectedHash: state.targetHash,
      kind: 'file',
    };
    const deletionPath = deletionOwnerPathKeys.get(normalizePath(state.targetRelativePath));
    if (deletionPath) {
      deletionWitnessesByOwner.set(deletionPath, [...deletionWitnessesByOwner.get(deletionPath)!, witness]);
      continue;
    }
    const targetPath = normalizeAbsolutePath(path.resolve(selectedXmlTargets.canonicalRootPath, ...state.targetRelativePath.split('/')));
    const candidateIndex = selectedXmlTargets.candidateIndexesByPath.get(targetPath)?.[0];
    if (candidateIndex !== undefined) {
      const candidate = selectedCandidates[candidateIndex]!;
      selectedCandidates[candidateIndex] = {
        ...candidate,
        sourceWitnesses: uniqueWitnesses([...(candidate.sourceWitnesses ?? []), witness]),
      };
    }
  }
  const addedMetadataReferences = rootMutations
    .filter((mutation) => mutation.type === 'add')
    .map((mutation) => `${mutation.rootTag}.${mutation.objectName}`);
  if (addedMetadataReferences.length > 0) {
    const augmentedRefsCache = new Map<readonly string[], readonly string[]>();
    const rootTargetWitness: MergeFileWitness | undefined = input.rootConfiguration
      ? { sourceId: input.targetSourceId, relativePath: 'Configuration.xml', expectedHash: input.rootConfiguration.targetHash, kind: 'file' }
      : undefined;
    for (let index = 0; index < selectedCandidates.length; index += 1) {
      const candidate = selectedCandidates[index]!;
      const baseRefs = candidate.xmlPatch?.semanticContext?.availableMetadataReferences;
      if (!candidate.xmlPatch || !candidate.xmlPatch.semanticContext || baseRefs === undefined) {continue;}
      let augmented = augmentedRefsCache.get(baseRefs);
      if (!augmented) {
        augmented = Object.freeze([...new Set([...baseRefs, ...addedMetadataReferences])]);
        augmentedRefsCache.set(baseRefs, augmented);
      }
      const nextWitnesses = rootTargetWitness
        ? uniqueWitnesses([...(candidate.sourceWitnesses ?? []), rootTargetWitness])
        : candidate.sourceWitnesses;
      selectedCandidates[index] = {
        ...candidate,
        ...(nextWitnesses ? { sourceWitnesses: nextWitnesses } : {}),
        xmlPatch: {
          ...candidate.xmlPatch,
          semanticContext: {
            ...candidate.xmlPatch.semanticContext,
            availableMetadataReferences: augmented,
          },
        },
      };
    }
  }
  const xmlResult = await composeXmlCandidates(input, selectedCandidates, deletionWitnessesByOwner);
  if ('diagnostics' in xmlResult) {return { ok: false, diagnostics: xmlResult.diagnostics};}
  const bslResult = await composeBslCandidates(input, selectedCandidates);
  if ('diagnostics' in bslResult) {return { ok: false, diagnostics: bslResult.diagnostics};}
  const deletionOwnerPaths = new Set([...deletionWitnessesByOwner.keys()].map((relativePath) =>
    normalizeAbsolutePath(path.join(input.targetRootPath, ...relativePath.replace(/\\/gu, '/').split('/')))
  ));
  const xmlCandidates = [
    ...selectedCandidates.filter((candidate) => candidate.xmlPatch && !deletionOwnerPaths.has(targetPathForXmlCandidate(candidate))),
    ...xmlResult.candidates.filter((candidate) => candidate.targetUri && deletionOwnerPaths.has(targetPathForCandidate(candidate))),
  ];
  const candidates = [
    ...packageWrites,
    ...xmlCandidates,
    ...bslResult.candidates,
    ...selectedCandidates.filter((candidate) => !candidate.xmlPatch && !candidate.bslRoutine && candidate.kind !== 'bslLogicalRoutineMerge'),
  ];
  const witnessCarrierFailure = attachFormDeleteWitnessCarrier(input, candidates, selectedPackages, deletedFormReferenceWitnesses);
  if (witnessCarrierFailure) {return { ok: false, diagnostics: [witnessCarrierFailure] };}

  for (const outputPath of bslResult.outputs.keys()) {
    const module = input.modulesByTargetPath?.get(normalizeAbsolutePath(outputPath));
    if (module) {
      touchedFormModuleIds.add(module.moduleId);
    }
  }
  const hydratedFormXmlSnapshots: LinkedFormXmlSnapshot[] = [];
  for (const snapshot of input.formXmlSnapshots ?? []) {
    const outputPath = normalizeAbsolutePath(path.join(input.targetRootPath, snapshot.targetRelativePath));
    if (xmlResult.outputs.has(outputPath) || touchedFormModuleIds.has(snapshot.moduleId)) {
      const loaded = await loadVerifiedFormXmlContent(input.targetRootPath, snapshot, formXmlContentCache);
      if (!loaded.ok) {
        return { ok: false, diagnostics: [blocked(loaded.message, input.targetSourceId)] };
      }
      hydratedFormXmlSnapshots.push(snapshot.targetContent !== undefined ? snapshot : { ...snapshot, targetContent: loaded.content });
    } else {
      hydratedFormXmlSnapshots.push(snapshot);
    }
  }

  const linkedStateDiagnostics = await validateFinalLinkedDesignerState(
    { ...input, formXmlSnapshots: hydratedFormXmlSnapshots },
    selectedPackages,
    selectedCandidates,
    bslResult.outputs,
    xmlResult.outputs,
    referenceOwnerCapture.states,
  );
  if (linkedStateDiagnostics.length > 0) {return { ok: false, diagnostics: linkedStateDiagnostics};}

  for (const candidate of candidates) {
    for (const witness of candidate.sourceWitnesses ?? []) {
      if (!sourceRoots.has(witness.sourceId)) {
        return { ok: false, diagnostics: [blocked('Linked Designer candidate содержит witness вне текущей compare session.', witness.sourceId, candidate.nodeId)] };
      }
    }
    if (candidate.fileWrite) {
      for (const witness of candidate.fileWrite.witnesses) {
        if (!sourceRoots.has(witness.sourceId)) {
          return { ok: false, diagnostics: [blocked('Captured Designer write содержит witness вне текущей compare session.', witness.sourceId, candidate.nodeId)] };
        }
      }
    }
  }
  const witnessDiagnostics = await verifyLinkedCandidateWitnesses(input, candidates);
  if (witnessDiagnostics.length > 0) {return { ok: false, diagnostics: witnessDiagnostics};}
  return { ok: true, candidates };
}

async function loadVerifiedFormXmlContent(
  targetRootPath: string,
  form: LinkedFormXmlSnapshot,
  cache: Map<string, string>,
): Promise<{ ok: true; content: string } | { ok: false; message: string }> {
  if (form.targetContent !== undefined) {
    return { ok: true, content: form.targetContent };
  }
  const cacheKey = normalizePath(form.targetRelativePath);
  const cached = cache.get(cacheKey);
  if (cached !== undefined) {
    return { ok: true, content: cached };
  }
  const fullPath = path.join(targetRootPath, ...form.targetRelativePath.replace(/\\/gu, '/').split('/'));
  const captured = await captureMergePath(fullPath, { retainContent: true }).catch(() => undefined);
  if (captured?.state !== 'file' || !captured.contentBase64 || captured.hash !== stripHash(form.targetHash)) {
    return { ok: false, message: 'Связанный Form.xml изменился после сравнения. Повторите сравнение.' };
  }
  const content = Buffer.from(captured.contentBase64, 'base64').toString('utf8');
  cache.set(cacheKey, content);
  return { ok: true, content };
}

function resolveCandidateModuleId(
  input: LinkedDesignerMaterializerContext,
  candidate: MergeCandidate,
): string | undefined {
  if (candidate.targetUri) {
    try {
      const targetPath = normalizeAbsolutePath(fileURLToPath(candidate.targetUri));
      const matched = input.modulesByTargetPath?.get(targetPath);
      if (matched) {
        return matched.moduleId;
      }
    } catch {
      // Fall through to nodeId prefix parsing.
    }
  }
  const prefix = 'bsl:routine:';
  if (candidate.nodeId.startsWith(prefix)) {
    const rest = candidate.nodeId.slice(prefix.length);
    const separator = rest.lastIndexOf(':');
    if (separator > 0) {
      return rest.slice(0, separator);
    }
  }
  return undefined;
}

async function materializeWholeObjectCopy(
  input: LinkedDesignerMaterializerContext,
  recipe: LinkedRootObjectCopyRecipe,
): Promise<{ candidates: MergeCandidate[] } | { diagnostic: CompareMessage }> {
  const factory = input.candidateFactories.get(recipe.nodeId);
  if (!factory) {
    return { diagnostic: blocked('Кандидат копирования корневого объекта отсутствует в текущем сравнении.', input.sourceId, recipe.nodeId) };
  }
  const result = await factory();
  if (!result.ok) {return { diagnostic: result.diagnostics[0] ?? blocked('Не удалось подготовить копирование корневого объекта.', input.sourceId, recipe.nodeId) };}
  const candidate = result.candidate;
  const operation = candidate.fileOperation;
  const expectedDescriptorPath = path.resolve(input.sourceRootPath, ...recipe.sourceDescriptorRelativePath.split('/'));
  const descriptorSnapshot = await captureMergePath(expectedDescriptorPath, { retainContent: true }).catch(() => undefined);
  if (descriptorSnapshot?.state !== 'file'
    || descriptorSnapshot.contentBase64 === undefined
    || (recipe.sourceDescriptorHash !== undefined && descriptorSnapshot.hash !== stripHash(recipe.sourceDescriptorHash))
    || (recipe.sourceDescriptorHash === undefined
      && !matchesRootObjectDescriptor(Buffer.from(descriptorSnapshot.contentBase64, 'base64'), recipe))) {
    return { diagnostic: blocked('Дескриптор корневого объекта изменился после сравнения.', input.sourceId, recipe.nodeId) };
  }
  if (!operation || (operation.kind !== 'folderCopy' && operation.kind !== 'fileCopy')
    || candidate.kind !== operation.kind
    || candidate.expectedOldHash !== MISSING_TARGET_HASH
    || operation.expectedOldHash !== MISSING_TARGET_HASH
    || !operation.sourcePath
    || !operation.sourceHash) {
    return { diagnostic: blocked('Кандидат корневого объекта не содержит проверяемое копирование с целевой защитой.', input.sourceId, recipe.nodeId) };
  }

  const normalizedSourcePath = normalizeAbsolutePath(operation.sourcePath);
  const descriptorWitness: MergeFileWitness = {
    sourceId: input.sourceId,
    relativePath: recipe.sourceDescriptorRelativePath,
    expectedHash: descriptorSnapshot.hash,
    kind: 'file',
  };
  const looseRootConfigurationWitnesses: MergeFileWitness[] = recipe.configurationMode === 'legacyLoose'
    ? [
        {
          sourceId: input.targetSourceId,
          relativePath: 'Configuration.xml',
          expectedHash: MISSING_TARGET_HASH,
          kind: 'file',
        },
        {
          sourceId: input.sourceId,
          relativePath: 'Configuration.xml',
          expectedHash: MISSING_TARGET_HASH,
          kind: 'file',
        },
      ]
    : [];
  const candidates: MergeCandidate[] = [{
    ...candidate,
    sourceWitnesses: uniqueWitnesses([
      ...(candidate.sourceWitnesses ?? []),
      descriptorWitness,
      ...looseRootConfigurationWitnesses,
    ]),
  }];

  if (operation.kind === 'fileCopy') {
    if (normalizedSourcePath !== normalizeAbsolutePath(expectedDescriptorPath)
      || operation.sourceHash !== descriptorSnapshot.hash) {
      return { diagnostic: blocked('Плоский fileCopy не совпадает с захваченным дескриптором корневого объекта.', input.sourceId, recipe.nodeId) };
    }
    return { candidates };
  }

  if (normalizedSourcePath !== normalizeAbsolutePath(recipe.sourceContainerPath)) {
    return { diagnostic: blocked('folderCopy не совпадает с каталогом захваченного корневого объекта.', input.sourceId, recipe.nodeId) };
  }
  if (recipe.sourceDescriptorInContainer) {return { candidates };}

  const descriptorWrite = await createCapturedWriteCandidate(input, {
    nodeId: `${recipe.nodeId}:descriptor`,
    targetRelativePath: recipe.sourceDescriptorRelativePath,
    expectedTargetHash: MISSING_TARGET_HASH,
    sourceRelativePath: recipe.sourceDescriptorRelativePath,
    sourceHash: descriptorSnapshot.hash,
    content: Buffer.from(descriptorSnapshot.contentBase64, 'base64'),
  });
  if ('diagnostic' in descriptorWrite) {return { diagnostic: descriptorWrite.diagnostic };}
  candidates.push(descriptorWrite);
  return { candidates };
}

function matchesRootObjectDescriptor(content: Buffer, recipe: LinkedRootObjectCopyRecipe): boolean {
  try {
    const root = parseXmlDocument(content.toString('utf8')).root;
    if (root.localName !== 'MetaDataObject' || namespaceUriForName(root) !== MDCLASSES_NAMESPACE) {return false;}
    const owners = elementChildren(root);
    if (owners.length !== 1
      || owners[0]!.localName !== recipe.rootRegistration.rootTag
      || namespaceUriForName(owners[0]!) !== MDCLASSES_NAMESPACE) {return false;}
    const owner = owners[0]!;
    if (recipe.sourceUuid) {
      const uuid = owner.attributes.find((attribute) => attribute.localName === 'uuid')?.value;
      if (uuid?.toLocaleLowerCase('en-US') !== recipe.sourceUuid.toLocaleLowerCase('en-US')) {return false;}
    }
    const properties = elementChildren(owner).filter((element) =>
      element.localName === 'Properties' && namespaceUriForName(element) === MDCLASSES_NAMESPACE);
    if (properties.length !== 1) {return false;}
    const names = elementChildren(properties[0]!).filter((element) =>
      element.localName === 'Name' && namespaceUriForName(element) === MDCLASSES_NAMESPACE);
    return names.length === 1 && textContent(names[0]!).trim() === recipe.rootRegistration.objectName;
  } catch {
    return false;
  }
}

async function verifyLinkedCandidateWitnesses(
  input: LinkedDesignerMaterializerContext,
  candidates: readonly MergeCandidate[],
): Promise<CompareMessage[]> {
  const roots = new Map([
    [input.targetSourceId, input.targetRootPath],
    [input.sourceId, input.sourceRootPath],
  ]);
  const sourceIds = new Set(input.session.state.sources.map((source) => source.sourceId));
  const uniqueByKey = new Map<string, { witness: MergeFileWitness; nodeId: string }>();
  for (const candidate of candidates) {
    const witnesses = [
      ...(candidate.sourceWitnesses ?? []),
      ...(candidate.xmlPatch?.sourceWitnesses ?? []),
      ...(candidate.fileWrite?.witnesses ?? []),
    ];
    if (witnesses.length === 0) {continue;}
    const validation = validateMergeFileWitnesses(witnesses, sourceIds);
    if (validation.length > 0) {
      return [blocked(`Невозможно проверить связанные файлы перед preview: ${validation[0]}`, input.sourceId, candidate.nodeId)];
    }
    for (const witness of witnesses) {
      const key = `${witness.sourceId}\0${normalizePath(witness.relativePath)}`;
      const existing = uniqueByKey.get(key);
      if (existing) {
        if (stripHash(existing.witness.expectedHash) !== stripHash(witness.expectedHash)
          || (existing.witness.kind ?? 'file') !== (witness.kind ?? 'file')) {
          return [blocked(`Связанный файл ${witness.relativePath} содержит противоречивые хэши перед preview.`, witness.sourceId, candidate.nodeId)];
        }
      } else {
        uniqueByKey.set(key, { witness, nodeId: candidate.nodeId });
      }
    }
  }
  const entries = [...uniqueByKey.values()];
  const checkResults = await mapLimit(entries, 16, async ({ witness, nodeId }): Promise<CompareMessage | undefined> => {
    const root = roots.get(witness.sourceId);
    if (!root) {
      return blocked('Связанный файл относится к источнику вне текущего Designer compare.', witness.sourceId, nodeId);
    }
    try {
      const absolute = path.resolve(root, ...witness.relativePath.split(/[\\/]/u));
      const bounded = await assertPathWithinRoot(root, absolute);
      await assertNoSymlinkSegments(bounded.canonicalRoot, bounded.canonicalTarget);
      const snapshot = await captureMergePath(bounded.canonicalTarget, { retainContent: false });
      const actualHash = snapshot.state === 'missing' ? MISSING_TARGET_HASH : mergeSnapshotHash(snapshot);
      if (actualHash !== stripHash(witness.expectedHash)
        || (snapshot.state !== 'missing' && (witness.kind ?? 'file') !== snapshot.type)) {
        return blocked(`Связанный файл ${witness.relativePath} изменился после сравнения. Повторите сравнение.`, witness.sourceId, nodeId);
      }
    } catch {
      return blocked(`Связанный файл ${witness.relativePath} нельзя безопасно проверить перед preview.`, witness.sourceId, nodeId);
    }
    return undefined;
  });
  for (const error of checkResults) {
    if (error) {return [error];}
  }
  return [];
}

function targetPathForXmlCandidate(candidate: MergeCandidate): string {
  const value = candidate.xmlPatch?.target.filePath ?? '';
  try {return normalizeAbsolutePath(fileURLToPath(value));}
  catch {return normalizeAbsolutePath(value);}
}

interface SelectedXmlTargetIndex {
  readonly canonicalRootPath: string;
  readonly paths: ReadonlySet<string>;
  readonly candidateIndexesByPath: ReadonlyMap<string, readonly number[]>;
}

async function selectedXmlTargetPaths(rootPath: string, candidates: readonly MergeCandidate[]): Promise<SelectedXmlTargetIndex> {
  const xmlCandidates = candidates.filter((candidate) => candidate.xmlPatch);
  if (xmlCandidates.length === 0) {
    return { canonicalRootPath: path.resolve(rootPath), paths: new Set(), candidateIndexesByPath: new Map() };
  }
  const canonicalRoot = await fs.realpath(rootPath);
  const paths = new Set<string>();
  const candidateIndexesByPath = new Map<string, number[]>();
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]!;
    if (!candidate.xmlPatch) {continue;}
    const target = targetPathForXmlCandidate(candidate);
    try {
      const canonicalTarget = await fs.realpath(target);
      if (!isPathInside(canonicalRoot, canonicalTarget)) {continue;}
      const key = normalizeAbsolutePath(canonicalTarget);
      paths.add(key);
      candidateIndexesByPath.set(key, [...(candidateIndexesByPath.get(key) ?? []), index]);
    } catch {continue;}
  }
  return { canonicalRootPath: canonicalRoot, paths, candidateIndexesByPath };
}

function attachFormDeleteWitnessCarrier(
  input: LinkedDesignerMaterializerContext,
  candidates: MergeCandidate[],
  selectedPackages: ReadonlyMap<string, LinkedDesignerPackageRecipe>,
  witnesses: readonly MergeFileWitness[],
): import('./domain/compareContracts').CompareMessage | undefined {
  if (witnesses.length === 0) {return undefined;}
  const deletedForms = [...selectedPackages.values()].filter((recipe) => recipe.kind === 'Form' && recipe.action === 'delete');
  if (deletedForms.length === 0) {return undefined;}
  const deleteNodeIds = new Set(deletedForms.map((recipe) => recipe.registrationNodeId ?? recipe.packageId));
  let carrier = candidates.findIndex((candidate) => deleteNodeIds.has(candidate.nodeId) && candidate.fileOperation?.kind === 'fileDelete');
  if (carrier < 0) {carrier = candidates.findIndex((candidate) => candidate.fileWrite || candidate.fileOperation || candidate.xmlPatch || candidate.bslRoutine);}
  if (carrier < 0) {return blocked('Удаление формы не содержит кандидата для защиты owner witnesses.', input.targetSourceId);}
  const candidate = candidates[carrier]!;
  candidates[carrier] = {
    ...candidate,
    sourceWitnesses: uniqueWitnesses([...(candidate.sourceWitnesses ?? []), ...witnesses]),
  };
  return undefined;
}

function targetPathForCandidate(candidate: MergeCandidate): string {
  const value = candidate.targetUri ?? '';
  try {return normalizeAbsolutePath(fileURLToPath(value));}
  catch {return normalizeAbsolutePath(value);}
}
