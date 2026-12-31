import * as assert from 'assert';
import '../helpers/vscodeStubRegister';
import {
  fireDidStartDebugSession,
  resetDebugTestState,
  resetVscodeTestState,
  vscodeTestState,
} from '../helpers/vscodeModuleStub';
import { DebugSessionRegistry } from '../../src/agent/debugSessionRegistry';
import { AgentDebugMeasureOperations } from '../../src/agent/agentDebugMeasureOperations';
import { registerAgentDebugMeasureCommands } from '../../src/agent/agentDebugMeasureCommands';
import {
  getActivePerformanceMeasureController,
  PerformanceMeasureController,
  setActivePerformanceMeasureController,
} from '../../src/debug/performanceMeasure/performanceMeasureController';
import type { MeasureResultCustomEventBody } from '../../src/debug/performanceMeasure/performanceMeasureTypes';

function makeMockBslSession(
  id: string,
  options: {
    seanceId?: string;
    failStart?: string;
    failStop?: string;
  } = {},
) {
  const requests: Array<{ command: string; args: unknown }> = [];
  const session = {
    id,
    type: 'bsl',
    name: `BSL ${id}`,
    workspaceFolder: undefined,
    configuration: {},
    async customRequest(command: string, args?: unknown) {
      requests.push({ command, args });
      if (command === 'cdtSetMeasureMode') {
        const enabled = (args as { enabled?: boolean })?.enabled === true;
        if (enabled && options.failStart) {
          throw new Error(options.failStart);
        }
        if (!enabled && options.failStop) {
          throw new Error(options.failStop);
        }
        return { active: enabled, seanceId: options.seanceId ?? `seance-${id}` };
      }
      return {};
    },
  };
  return { session, requests };
}

function makeMeasureEvent(seanceId: string, moduleCount = 3, linesPerModule = 3): MeasureResultCustomEventBody {
  return {
    seanceId,
    configRoots: [],
    measure: {
      target: {
        id: 't-1',
        seanceId: 's-1',
        userName: 'Admin',
        targetType: 'Server',
        infobaseAlias: 'Def',
      },
      totalDurability: moduleCount * linesPerModule * 10_000,
      totalIndepServerWorkTime: 10_000,
      performanceFrequency: 10_000_000,
      modules: Array.from({ length: moduleCount }, (_, mIdx) => ({
        moduleId: {
          objectId: `${mIdx + 1}1111111-1111-1111-1111-111111111111`,
          propertyId: 'd5963243-262e-4398-b4d7-fb16d06484f6',
        },
        lines: Array.from({ length: linesPerModule }, (__, lIdx) => ({
          lineNo: lIdx + 10,
          frequency: lIdx + 1,
          durability: (mIdx + 1) * (lIdx + 1) * 10_000,
          pureDurability: (mIdx + 1) * (lIdx + 1) * 10_000,
          serverCallSignal: lIdx === 0 ? 1 : 0,
        })),
      })),
    },
  };
}

suite('AgentDebugMeasureOperations', () => {
  setup(() => {
    resetVscodeTestState();
    resetDebugTestState();
    setActivePerformanceMeasureController(undefined);
  });

  teardown(() => {
    setActivePerformanceMeasureController(undefined);
    resetVscodeTestState();
    resetDebugTestState();
  });

  test('startMeasure resolves explicit sessionId from registry, falls back to active/latest session, and reports errors', async () => {
    const registry = new DebugSessionRegistry();
    registry.activate();
    const { session: sess1, requests: req1 } = makeMockBslSession('s1', { seanceId: 'run-1' });
    const { session: sess2, requests: req2 } = makeMockBslSession('s2', { seanceId: 'run-2' });
    const controller = new PerformanceMeasureController({
      getActiveDebugSession: () => undefined,
      openReportPanel: () => undefined,
    });
    setActivePerformanceMeasureController(controller);

    const ops = new AgentDebugMeasureOperations({ debugRegistry: registry });
    try {
      // No active session
      const missing = await ops.startMeasure({});
      assert.strictEqual(missing.success, false);
      assert.ok(missing.error?.includes('сессия') || missing.error?.includes('BSL'));

      // Blank sessionId rejected
      const blank = await ops.startMeasure({ sessionId: '   ' });
      assert.strictEqual(blank.success, false);

      // Register sessions
      fireDidStartDebugSession(sess1 as never);
      fireDidStartDebugSession(sess2 as never);

      // Unknown explicit sessionId
      const unknown = await ops.startMeasure({ sessionId: 'does-not-exist' });
      assert.strictEqual(unknown.success, false);
      assert.ok(unknown.error?.includes('does-not-exist'));

      // Explicit sessionId picks sess1
      const explicit = await ops.startMeasure({ sessionId: 's1' });
      assert.strictEqual(explicit.success, true);
      assert.deepStrictEqual(explicit.data, {
        sessionId: 's1',
        seanceId: 'run-1',
        recording: true,
      });
      assert.strictEqual(req1.length, 1);
      assert.strictEqual(req2.length, 0);

      // Omitted sessionId picks latest registry session (sess2) when activeDebugSession is undefined
      const fallback = await ops.startMeasure({});
      assert.strictEqual(fallback.success, true);
      assert.strictEqual(fallback.data?.sessionId, 's2');
      assert.strictEqual(fallback.data?.seanceId, 'run-2');
      assert.strictEqual(req2.length, 1);

      // Active debug session takes priority when omitted
      const vscodeApi = require('vscode') as { debug: { activeDebugSession?: unknown } };
      const origActive = vscodeApi.debug.activeDebugSession;
      vscodeApi.debug.activeDebugSession = sess1;
      try {
        const activePick = await ops.startMeasure({});
        assert.strictEqual(activePick.success, true);
        assert.strictEqual(activePick.data?.sessionId, 's1');
      } finally {
        vscodeApi.debug.activeDebugSession = origActive;
      }

      // Error propagation from customRequest
      const { session: failSess } = makeMockBslSession('s-fail', { failStart: 'dbgs rejected' });
      fireDidStartDebugSession(failSess as never);
      const failed = await ops.startMeasure({ sessionId: 's-fail' });
      assert.strictEqual(failed.success, false);
      assert.ok(failed.error?.includes('dbgs rejected'));
      assert.strictEqual(vscodeTestState.errorLog.length, 0, 'silent agent start must not spam error toast');
    } finally {
      controller.dispose();
    }
  });

  test('stopMeasure drains, slices with topLimit, supports includeMarkdown and openPanel, and handles idle stop', async () => {
    const registry = new DebugSessionRegistry();
    registry.activate();
    const { session } = makeMockBslSession('s1', { seanceId: 'run-stop' });
    fireDidStartDebugSession(session as never);

    let panelOpened = 0;
    const controller = new PerformanceMeasureController({
      getActiveDebugSession: () => session as never,
      openReportPanel: () => { panelOpened += 1; },
    });
    setActivePerformanceMeasureController(controller);

    const ops = new AgentDebugMeasureOperations({ debugRegistry: registry });
    try {
      // Stopping when idle with no history returns clean empty result
      const idleStop = await ops.stopMeasure({ drainMs: 0 });
      assert.strictEqual(idleStop.success, true);
      assert.strictEqual(idleStop.data?.recording, false);
      assert.strictEqual(idleStop.data?.runCount, 0);
      assert.strictEqual(idleStop.data?.report, undefined);
      assert.strictEqual(panelOpened, 0);

      // Invalid validation bounds
      assert.strictEqual((await ops.stopMeasure({ topLimit: 0 })).success, false);
      assert.strictEqual((await ops.stopMeasure({ topLimit: 501 })).success, false);
      assert.strictEqual((await ops.stopMeasure({ drainMs: -1 })).success, false);
      assert.strictEqual((await ops.stopMeasure({ drainMs: 5001 })).success, false);

      // Start, ingest 3 modules × 3 lines = 9 lines, stop with topLimit=2 & includeMarkdown=true
      await ops.startMeasure({ sessionId: 's1' });
      controller.handleCustomEvent('cdtMeasureResult', makeMeasureEvent('run-stop', 3, 3));

      const stopped = await ops.stopMeasure({
        sessionId: 's1',
        topLimit: 2,
        includeMarkdown: true,
        openPanel: false,
        drainMs: 0,
      });
      assert.strictEqual(stopped.success, true);
      assert.strictEqual(stopped.data?.recording, false);
      assert.strictEqual(stopped.data?.seanceId, 'run-stop');
      assert.strictEqual(panelOpened, 0);
      assert.ok(stopped.data?.report);
      assert.strictEqual(stopped.data.report.modules.length, 2);
      assert.strictEqual(stopped.data.report.routines.length, 2);
      assert.strictEqual(stopped.data.report.hotLines.length, 2);
      assert.strictEqual(stopped.data.report.truncated.modules, true);
      assert.strictEqual(stopped.data.report.truncated.routines, true);
      assert.strictEqual(stopped.data.report.truncated.hotLines, true);
      assert.strictEqual(stopped.data.report.totals.lineCount, 9);
      assert.ok(stopped.data.markdown && stopped.data.markdown.includes('Замер'));

      // openPanel: true opens the UI report panel
      await ops.startMeasure({ sessionId: 's1' });
      controller.handleCustomEvent('cdtMeasureResult', makeMeasureEvent('run-stop', 1, 1));
      const openedStop = await ops.stopMeasure({
        sessionId: 's1',
        openPanel: true,
        includeMarkdown: false,
        drainMs: 0,
      });
      assert.strictEqual(openedStop.success, true);
      assert.strictEqual(panelOpened, 1);
      assert.strictEqual(openedStop.data?.markdown, undefined);
    } finally {
      controller.dispose();
    }
  });

  test('getMeasure reads live snapshot, selects historical seanceId, and returns MEASURE_RUN_NOT_FOUND for unknown run', async () => {
    const registry = new DebugSessionRegistry();
    registry.activate();
    let nextSeance = 'hist-1';
    const session = {
      id: 's1',
      type: 'bsl',
      name: 'BSL s1',
      async customRequest(command: string) {
        if (command === 'cdtSetMeasureMode') {
          return { active: true, seanceId: nextSeance };
        }
        return {};
      },
    };
    fireDidStartDebugSession(session as never);

    const controller = new PerformanceMeasureController({
      getActiveDebugSession: () => session as never,
      openReportPanel: () => undefined,
    });
    setActivePerformanceMeasureController(controller);

    const ops = new AgentDebugMeasureOperations({ debugRegistry: registry });
    try {
      // Empty history
      const empty = await ops.getMeasure({});
      assert.strictEqual(empty.success, true);
      assert.strictEqual(empty.data?.recording, false);
      assert.strictEqual(empty.data?.runCount, 0);
      assert.deepStrictEqual(empty.data?.runs, []);

      // Run 1
      await ops.startMeasure({ sessionId: 's1' });
      controller.handleCustomEvent('cdtMeasureResult', makeMeasureEvent('hist-1', 1, 2));
      const live = await ops.getMeasure({ topLimit: 10 });
      assert.strictEqual(live.success, true);
      assert.strictEqual(live.data?.recording, true, 'getMeasure must not stop active measurement');
      assert.strictEqual(live.data?.seanceId, 'hist-1');
      assert.strictEqual(live.data?.report?.totals.lineCount, 2);

      await ops.stopMeasure({ sessionId: 's1', drainMs: 0 });

      // Run 2
      nextSeance = 'hist-2';
      await ops.startMeasure({ sessionId: 's1' });
      controller.handleCustomEvent('cdtMeasureResult', makeMeasureEvent('hist-2', 2, 2));
      await ops.stopMeasure({ sessionId: 's1', drainMs: 0 });

      // Select older run explicitly
      const oldRun = await ops.getMeasure({ seanceId: 'hist-1', includeMarkdown: true });
      assert.strictEqual(oldRun.success, true);
      assert.strictEqual(oldRun.data?.seanceId, 'hist-1');
      assert.strictEqual(oldRun.data?.runCount, 2);
      assert.strictEqual(oldRun.data?.report?.totals.lineCount, 2);
      assert.ok(oldRun.data?.markdown);

      // Unknown run
      const missingRun = await ops.getMeasure({ seanceId: 'unknown-seance' });
      assert.strictEqual(missingRun.success, false);
      assert.strictEqual(missingRun.code, 'MEASURE_RUN_NOT_FOUND');

      // Blank seanceId / invalid topLimit
      assert.strictEqual((await ops.getMeasure({ seanceId: '  ' })).success, false);
      assert.strictEqual((await ops.getMeasure({ topLimit: 0 })).success, false);
    } finally {
      controller.dispose();
    }
  });

  test('registerAgentDebugMeasureCommands registers 3 commands and dispatches to shared active controller', async () => {
    const registry = new DebugSessionRegistry();
    registry.activate();
    const { session } = makeMockBslSession('s-cmd', { seanceId: 'cmd-run' });
    fireDidStartDebugSession(session as never);

    const controller = new PerformanceMeasureController({
      getActiveDebugSession: () => session as never,
      openReportPanel: () => undefined,
    });
    setActivePerformanceMeasureController(controller);
    assert.strictEqual(getActivePerformanceMeasureController(), controller);

    const disposables = registerAgentDebugMeasureCommands({ debugRegistry: registry });
    try {
      assert.strictEqual(disposables.length, 3);
      const startHandler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.agent.debug.startMeasure');
      const stopHandler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.agent.debug.stopMeasure');
      const getHandler = vscodeTestState.registeredCommandHandlers.get('1c-metadata-tree.agent.debug.getMeasure');
      assert.strictEqual(typeof startHandler, 'function');
      assert.strictEqual(typeof stopHandler, 'function');
      assert.strictEqual(typeof getHandler, 'function');

      const started = await (startHandler as (p: unknown) => Promise<{ success: boolean; data?: { seanceId: string } }>)({
        sessionId: 's-cmd',
      });
      assert.strictEqual(started.success, true);
      assert.strictEqual(started.data?.seanceId, 'cmd-run');

      controller.handleCustomEvent('cdtMeasureResult', makeMeasureEvent('cmd-run', 1, 1));
      const fetched = await (getHandler as (p: unknown) => Promise<{ success: boolean; data?: { recording: boolean } }>)({});
      assert.strictEqual(fetched.success, true);
      assert.strictEqual(fetched.data?.recording, true);

      const stopped = await (stopHandler as (p: unknown) => Promise<{ success: boolean; data?: { recording: boolean } }>)({
        drainMs: 0,
      });
      assert.strictEqual(stopped.success, true);
      assert.strictEqual(stopped.data?.recording, false);
    } finally {
      for (const d of disposables) {
        d.dispose();
      }
      controller.dispose();
      assert.strictEqual(getActivePerformanceMeasureController(), undefined);
    }
  });
});
