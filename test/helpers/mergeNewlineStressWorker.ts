import * as fsSync from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';

import { buildConfigurationCompare } from '../../src/compareMerge/configurationCompareService';
import type { CompareTreeNode } from '../../src/compareMerge/compareTreeTypes';
import { createMergeMutationTestRuntime } from '../suite/compareMerge/mergeMutationTestSupport';

interface StressRequest {
  readonly tempRoot: string;
  readonly leftRootPath: string;
  readonly rightRootPath: string;
  readonly routineLabel: string;
  readonly eventHandlerName?: string;
  readonly progressPath: string;
}

async function run(): Promise<void> {
  const requestPath = process.argv[2];
  if (!requestPath) {throw new Error('Expected the stress request path as the first argument.');}
  const request = JSON.parse(await fs.readFile(requestPath, 'utf8')) as StressRequest;
  checkpoint(request, 'runtime:start');
  const runtime = await createMergeMutationTestRuntime(request.leftRootPath);
  checkpoint(request, 'runtime:complete');
  let workspace: Awaited<ReturnType<typeof buildConfigurationCompare>>['workspace'] | undefined;
  const linkedBslRuntime = require('../../src/compareMerge/linkedDesignerBslMaterializer') as typeof import('../../src/compareMerge/linkedDesignerBslMaterializer');
  const originalComposeBslCandidates = linkedBslRuntime.composeBslCandidates;
  let composedRoutineCandidateCount = 0;
  linkedBslRuntime.composeBslCandidates = async (input, candidates) => {
    const routineCandidates = candidates.filter((candidate) => candidate.bslRoutine !== undefined).length;
    composedRoutineCandidateCount += routineCandidates;
    checkpoint(request, `linked-bsl-compose:start;routineCandidates=${routineCandidates}`);
    const result = await originalComposeBslCandidates(input, candidates);
    checkpoint(request, 'linked-bsl-compose:complete');
    return result;
  };
  try {
    checkpoint(request, 'compare:start');
    const compare = await buildConfigurationCompare({
      leftRootPath: request.leftRootPath,
      rightRootPath: request.rightRootPath,
      backupRootPath: path.join(request.tempRoot, 'backups'),
      mutationEngine: runtime.engine,
      configurationId: runtime.configurationId,
    });
    workspace = compare.workspace;
    checkpoint(request, 'compare:complete');
    const matches = collectNodes(compare.projection.root).filter((node) =>
      node.kind === 'bslRoutine' && node.label === request.routineLabel && node.mergeable === true,
    );
    if (matches.length !== 1) {
      throw new Error(`Expected one mergeable routine ${request.routineLabel}, found ${matches.length}.`);
    }
    const nodeIds = [matches[0]!.id];
    if (request.eventHandlerName) {
      const events = collectNodes(compare.projection.root).filter((node) =>
        node.label.startsWith('Событие:') && node.rightValue?.includes(request.eventHandlerName!) && node.mergeable === true,
      );
      if (events.length !== 1) {
        throw new Error(`Expected one mergeable event reference for ${request.eventHandlerName}, found ${events.length}.`);
      }
      nodeIds.push(events[0]!.id);
    }
    checkpoint(request, 'preview:start');
    const preview = await workspace.createPreviewForNodeIds(nodeIds);
    if (!preview.ok) {throw new Error(`Preview failed: ${JSON.stringify(preview.diagnostics)}`);}
    checkpoint(request, 'preview:complete');
    const approval = workspace.approvePreview(preview.preview.previewId);
    if (!approval.ok) {throw new Error(`Approval failed: ${JSON.stringify(approval.diagnostics)}`);}
    checkpoint(request, 'execute:start');
    const execution = await workspace.executeApprovedPreview(preview.preview.previewId, { destructiveConfirmed: true });
    if (!execution.ok) {
      throw new Error(`Execution failed: ${JSON.stringify({ diagnostics: execution.diagnostics, failed: execution.result?.failed })}`);
    }
    checkpoint(request, `execute:complete;composeRoutineCandidates=${composedRoutineCandidateCount}`);
    if (request.eventHandlerName && composedRoutineCandidateCount === 0) {
      throw new Error('The public compare did not route a BSL routine candidate through linkedDesignerBslMaterializer.');
    }
  } finally {
    workspace?.dispose();
    await runtime.coordinator.dispose();
    linkedBslRuntime.composeBslCandidates = originalComposeBslCandidates;
  }
}

function checkpoint(request: StressRequest, stage: string): void {
  const progress = JSON.stringify({ stage, timestamp: new Date().toISOString() });
  fsSync.writeFileSync(request.progressPath, progress, 'utf8');
  process.stderr.write(`newline-stress:${progress}\n`);
}

function collectNodes(root: CompareTreeNode): CompareTreeNode[] {
  const nodes: CompareTreeNode[] = [root];
  for (const child of root.children) {nodes.push(...collectNodes(child));}
  return nodes;
}

void run().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
