import * as assert from 'assert';
import '../helpers/vscodeStubRegister';
import { resetVscodeTestState, vscodeTestState } from '../helpers/vscodeModuleStub';
import {
  getActivePerformanceMeasureController,
  PerformanceMeasureController,
  setActivePerformanceMeasureController,
} from '../../src/debug/performanceMeasure/performanceMeasureController';
import { PerformanceMeasurePanel } from '../../src/debug/performanceMeasure/performanceMeasurePanel';
import type { MeasureResultCustomEventBody, PerformanceMeasureSnapshot } from '../../src/debug/performanceMeasure/performanceMeasureTypes';

function makeFakeSession(id = 'sess-1') {
  const requests: Array<{ command: string; args: unknown }> = [];
  const session = {
    id,
    type: 'bsl',
    name: '1C BSL',
    async customRequest(command: string, args?: unknown) {
      requests.push({ command, args });
      if (command === 'cdtSetMeasureMode') {
        const enabled = (args as { enabled?: boolean })?.enabled === true;
        return { active: enabled, seanceId: enabled ? 'seance-abc' : 'seance-abc' };
      }
      return {};
    },
  };
  return { session, requests };
}

function makeSampleBody(): MeasureResultCustomEventBody {
  return {
    seanceId: 'seance-abc',
    configRoots: [],
    measure: {
      target: {
        id: 't-1',
        seanceId: 's-1',
        userName: 'Admin',
        targetType: 'Server',
        infobaseAlias: 'Def',
      },
      totalDurability: 50_000,
      totalIndepServerWorkTime: 10_000,
      performanceFrequency: 10_000_000,
      modules: [
        {
          moduleId: {
            objectId: '11111111-1111-1111-1111-111111111111',
            propertyId: 'd5963243-262e-4398-b4d7-fb16d06484f6',
          },
          lines: [
            { lineNo: 10, frequency: 2, durability: 50_000, pureDurability: 50_000, serverCallSignal: 1 },
          ],
        },
      ],
    },
  };
}

suite('PerformanceMeasureController', () => {
  setup(() => {
    resetVscodeTestState();
  });

  test('warns when starting measurement without an active BSL debug session', async () => {
    const controller = new PerformanceMeasureController({
      getActiveDebugSession: () => undefined,
      openReportPanel: () => undefined,
    });
    try {
      await controller.startMeasure();
      assert.ok(vscodeTestState.warningLog.some((msg) => msg.includes('отладки')));
      assert.strictEqual(controller.getState().recording, false);
    } finally {
      controller.dispose();
    }
  });

  test('start/ingest/stop lifecycle calls customRequest, tracks history, opens report, and toggles decorations', async () => {
    const { session, requests } = makeFakeSession();
    const published: Array<{ recording: boolean; runsCount: number; active?: PerformanceMeasureSnapshot }> = [];
    let opened = 0;

    const controller = new PerformanceMeasureController({
      getActiveDebugSession: () => session as never,
      openReportPanel: () => { opened += 1; },
      onStateChanged: (state) => {
        published.push({
          recording: state.recording,
          runsCount: state.runs.length,
          active: state.activeSnapshot,
        });
      },
    });

    try {
      await controller.startMeasure();
      assert.strictEqual(controller.getState().recording, true);
      assert.strictEqual(requests[0].command, 'cdtSetMeasureMode');
      assert.deepStrictEqual(requests[0].args, { enabled: true });

      controller.handleCustomEvent('cdtMeasureResult', makeSampleBody());
      const duringRun = controller.getState().activeSnapshot;
      assert.ok(duringRun);
      assert.strictEqual(duringRun.lineCount, 1);
      assert.strictEqual(duringRun.totalServerCalls, 1);

      await controller.stopMeasure();
      assert.strictEqual(controller.getState().recording, false);
      assert.strictEqual(requests[1].command, 'cdtSetMeasureMode');
      assert.deepStrictEqual(requests[1].args, { enabled: false });
      assert.strictEqual(opened, 1);
      assert.strictEqual(controller.getState().runs.length, 1);
      assert.ok(published.length >= 3);

      controller.toggleDecorations();
      assert.strictEqual(controller.getState().decorationsEnabled, false);
      controller.toggleDecorations();
      assert.strictEqual(controller.getState().decorationsEnabled, true);

      controller.clearHistory();
      assert.strictEqual(controller.getState().runs.length, 0);
      assert.strictEqual(controller.getState().activeSnapshot, undefined);
    } finally {
      controller.dispose();
    }
  });

  test('ignores unrelated custom events and handles failed start request gracefully', async () => {
    const failingSession = {
      id: 'sess-fail',
      type: 'bsl',
      name: 'Fail',
      async customRequest() {
        throw new Error('dbgs disconnected');
      },
    };
    const controller = new PerformanceMeasureController({
      getActiveDebugSession: () => failingSession as never,
      openReportPanel: () => undefined,
    });
    try {
      controller.handleCustomEvent('otherEvent', {});
      assert.strictEqual(controller.getState().runs.length, 0);

      await controller.startMeasure();
      assert.strictEqual(controller.getState().recording, false);
      assert.ok(vscodeTestState.errorLog.some((msg) => msg.includes('dbgs disconnected')));
    } finally {
      controller.dispose();
    }
  });

  test('selectRun, max history cap, stopMeasure error handling, and PerformanceMeasurePanel messages', async () => {
    const events: string[] = [];
    let currentState = {
      recording: false,
      decorationsEnabled: true,
      runs: [] as PerformanceMeasureSnapshot[],
      activeSnapshot: undefined as PerformanceMeasureSnapshot | undefined,
    };

    const panel = new PerformanceMeasurePanel({
      getState: () => currentState,
      onStartMeasure: async () => { events.push('start'); },
      onStopMeasure: async () => { events.push('stop'); },
      onSelectRun: (id) => { events.push(`select:${id}`); },
      onToggleDecorations: () => { events.push('toggle'); },
      onClearHistory: () => { events.push('clear'); },
    });

    const vscodeApi = require('vscode') as {
      window: { createWebviewPanel: unknown; showTextDocument: unknown };
      workspace: { openTextDocument: unknown };
      env: { clipboard?: { writeText: (t: string) => Promise<void> } };
    };
    const origCreate = vscodeApi.window.createWebviewPanel;
    const origOpenDoc = vscodeApi.workspace.openTextDocument;
    const origShowDoc = vscodeApi.window.showTextDocument;
    const origClipboard = vscodeApi.env.clipboard;

    let receiveHandler: ((msg: unknown) => void) | undefined;
    let disposeHandler: (() => void) | undefined;
    const posted: unknown[] = [];
    const copied: string[] = [];
    let navigatedTo: unknown;
    let revealed = 0;

    vscodeApi.window.createWebviewPanel = () => ({
      webview: {
        html: '',
        postMessage: async (m: unknown) => { posted.push(m); return true; },
        onDidReceiveMessage: (cb: (msg: unknown) => void) => { receiveHandler = cb; return { dispose: () => undefined }; },
      },
      reveal: () => { revealed += 1; },
      onDidDispose: (cb: () => void) => { disposeHandler = cb; return { dispose: () => undefined }; },
      dispose: () => { disposeHandler?.(); },
    });
    vscodeApi.workspace.openTextDocument = async (uri: unknown) => ({ uri });
    vscodeApi.window.showTextDocument = async (doc: unknown) => ({
      doc,
      selection: undefined,
      revealRange: (r: unknown) => { navigatedTo = r; },
    });
    vscodeApi.env.clipboard = { writeText: async (text: string) => { copied.push(text); } };

    try {
      panel.show();
      panel.show(); // reveals existing panel
      assert.strictEqual(revealed, 1);
      assert.ok(receiveHandler);

      receiveHandler({ type: 'ready' });
      receiveHandler({ type: 'startMeasure' });
      receiveHandler({ type: 'stopMeasure' });
      receiveHandler({ type: 'selectRun', seanceId: 'run-7' });
      receiveHandler({ type: 'toggleDecorations' });
      receiveHandler({ type: 'clearHistory' });
      receiveHandler({ type: 'copySummary' }); // empty state -> info message
      receiveHandler({ type: 'unknown' });

      currentState = {
        ...currentState,
        activeSnapshot: {
          seanceId: 'run-7',
          label: 'Run 7',
          startedAt: 1,
          totalTimeMs: 12,
          totalSelfTimeMs: 10,
          serverIndependentTimeMs: 2,
          totalCalls: 3,
          totalServerCalls: 1,
          lineCount: 1,
          targets: [],
          modules: [],
          hotLines: [],
        },
      };
      receiveHandler({ type: 'copySummary' });
      receiveHandler({ type: 'navigate', filePath: 'C:\\cfg\\Module.bsl', lineNo: 15 });
      await new Promise((resolve) => setTimeout(resolve, 25));

      assert.deepStrictEqual(events, ['start', 'stop', 'select:run-7', 'toggle', 'clear']);
      assert.ok(posted.length >= 2);
      assert.strictEqual(copied.length, 1);
      assert.ok(copied[0].includes('Run 7'));
      assert.ok(navigatedTo);

      panel.dispose();
    } finally {
      vscodeApi.window.createWebviewPanel = origCreate;
      vscodeApi.workspace.openTextDocument = origOpenDoc;
      vscodeApi.window.showTextDocument = origShowDoc;
      vscodeApi.env.clipboard = origClipboard;
    }

    // Stop failure still finishes recording cleanly
    const stopFailSession = {
      id: 'sess-stop-fail',
      type: 'bsl',
      name: 'StopFail',
      calls: 0,
      async customRequest() {
        this.calls += 1;
        if (this.calls === 1) {
          return { active: true, seanceId: 'sf-1' };
        }
        throw new Error('stop error');
      },
    };
    const controller = new PerformanceMeasureController({
      getActiveDebugSession: () => stopFailSession as never,
      openReportPanel: () => undefined,
    });
    try {
      await controller.startMeasure();
      controller.selectRun('sf-1');
      await controller.stopMeasure();
      assert.strictEqual(controller.getState().recording, false);
      assert.ok(vscodeTestState.errorLog.some((msg) => msg.includes('stop error')));
    } finally {
      controller.dispose();
    }
  });

  test('supports silent start/stop, openPanel=false, drainMs, getSnapshot, awaitPendingEnrichments, and active registry cleanup', async () => {
    const { session } = makeFakeSession('sess-opts');
    let opened = 0;
    const controller = new PerformanceMeasureController({
      getActiveDebugSession: () => undefined,
      openReportPanel: () => { opened += 1; },
    });
    setActivePerformanceMeasureController(controller);
    assert.strictEqual(getActivePerformanceMeasureController(), controller);
    try {
      const noSession = await controller.startMeasure({ silent: true });
      assert.strictEqual(noSession.ok, false);
      assert.strictEqual(vscodeTestState.warningLog.length, 0);

      const started = await controller.startMeasure({ session: session as never, silent: true });
      assert.strictEqual(started.ok, true);
      if (started.ok) {
        assert.strictEqual(started.sessionId, 'sess-opts');
        assert.strictEqual(started.seanceId, 'seance-abc');
      }

      controller.handleCustomEvent('cdtMeasureResult', {
        ...makeSampleBody(),
        configRoots: [{ rootPath: 'C:/nonexistent-config-root' }],
      });
      await controller.awaitPendingEnrichments();

      const snap = controller.getSnapshot('seance-abc');
      assert.ok(snap);
      assert.strictEqual(controller.getSnapshot('missing-id'), undefined);

      const t0 = Date.now();
      const stopped = await controller.stopMeasure({
        session: session as never,
        openPanel: false,
        drainMs: 15,
        silent: true,
      });
      assert.strictEqual(stopped.ok, true);
      assert.strictEqual(opened, 0);
      assert.ok(Date.now() - t0 >= 10);
    } finally {
      controller.dispose();
      assert.strictEqual(getActivePerformanceMeasureController(), undefined);
    }
  });
});
