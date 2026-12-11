import * as path from 'path';

import type { ExecutableCandidateFactory } from './adapters/mergeAdapter';
import type { ConfigurationRootModulesContext } from './configurationRootModules';
import type { LinkedFormModuleSnapshot } from './linkedDesignerTypes';

/** Provides only the paired root-module capture needed by the existing BSL file composer. */
export function buildConfigurationRootComposerModuleSnapshots(input: {
  readonly context: ConfigurationRootModulesContext;
  readonly targetRootPath: string;
  readonly sourceRootPath: string;
  readonly targetSources: ReadonlyMap<string, string>;
  readonly sourceSources: ReadonlyMap<string, string>;
  readonly routineCandidateFactories: ReadonlyMap<string, ExecutableCandidateFactory>;
}): LinkedFormModuleSnapshot[] {
  const { context } = input;
  if (context.state !== 'ready') {return [];}
  const leftModulesById = new Map(context.leftModules.map((module) => [module.identity.moduleId, module]));
  const rightModulesById = new Map(context.rightModules.map((module) => [module.identity.moduleId, module]));
  const leftArtifactsByPath = new Map(context.leftArtifacts.map((artifact) => [artifact.filePath, artifact]));
  const rightArtifactsByPath = new Map(context.rightArtifacts.map((artifact) => [artifact.filePath, artifact]));
  const candidateIds = [...input.routineCandidateFactories.keys()];
  const snapshots: LinkedFormModuleSnapshot[] = [];

  for (const [moduleId, left] of leftModulesById) {
    const right = rightModulesById.get(moduleId);
    if (!right) {continue;}
    const targetContent = input.targetSources.get(left.identity.filePath);
    const sourceContent = input.sourceSources.get(right.identity.filePath);
    const targetArtifact = leftArtifactsByPath.get(left.identity.filePath);
    const sourceArtifact = rightArtifactsByPath.get(right.identity.filePath);
    if (targetContent === undefined || sourceContent === undefined || !targetArtifact || !sourceArtifact) {continue;}

    const prefix = `bsl:routine:${moduleId}:`;
    const routineCandidateIds = new Map<string, string>();
    for (const nodeId of candidateIds) {
      if (nodeId.startsWith(prefix)) {
        routineCandidateIds.set(nodeId.slice(prefix.length).toLocaleLowerCase('en-US'), nodeId);
      }
    }
    snapshots.push({
      moduleId,
      targetRelativePath: path.relative(input.targetRootPath, left.identity.filePath).split(path.sep).join('/'),
      sourceRelativePath: path.relative(input.sourceRootPath, right.identity.filePath).split(path.sep).join('/'),
      targetHash: stripArtifactHash(targetArtifact.contentHash),
      sourceHash: stripArtifactHash(sourceArtifact.contentHash),
      targetContent,
      routineCandidateIds,
    });
  }
  return snapshots;
}

function stripArtifactHash(value: string): string {
  return value.startsWith('sha256:') ? value.slice('sha256:'.length) : value;
}
