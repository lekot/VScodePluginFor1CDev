import * as assert from 'assert';
import '../helpers/vscodeStubRegister';
import {
  buildPerformanceMeasureHtml,
  formatMeasureSummaryMarkdown,
} from '../../src/debug/performanceMeasure/performanceMeasureWebviewHtml';
import type { PerformanceMeasureSnapshot } from '../../src/debug/performanceMeasure/performanceMeasureTypes';

function sampleSnapshot(label = 'Замер #1 <script>alert(1)</script>'): PerformanceMeasureSnapshot {
  return {
    seanceId: 's-1',
    label,
    startedAt: 1700000000000,
    stoppedAt: 1700000002500,
    totalTimeMs: 412.5,
    totalSelfTimeMs: 390.2,
    serverIndependentTimeMs: 120.4,
    totalCalls: 45,
    totalServerCalls: 3,
    lineCount: 2,
    targets: [{ id: 't-1', targetType: 'Server', userName: 'Admin' }],
    modules: [
      {
        key: 'm-1',
        label: 'CommonModule.Orders<b>',
        filePath: 'C:\\cfg\\CommonModules\\Orders\\Ext\\Module.bsl',
        calls: 45,
        totalTimeMs: 412.5,
        selfTimeMs: 390.2,
        percentOfTotal: 100,
        serverCalls: 3,
        routines: [
          {
            key: 'r-1',
            moduleKey: 'm-1',
            moduleLabel: 'CommonModule.Orders<b>',
            filePath: 'C:\\cfg\\CommonModules\\Orders\\Ext\\Module.bsl',
            name: 'Выполнить<img src=x onerror=alert(1)>',
            kind: 'procedure',
            startLine: 10,
            calls: 45,
            totalTimeMs: 412.5,
            selfTimeMs: 390.2,
            percentOfTotal: 100,
            serverCalls: 3,
            lines: [
              {
                moduleKey: 'm-1',
                moduleLabel: 'CommonModule.Orders<b>',
                filePath: 'C:\\cfg\\CommonModules\\Orders\\Ext\\Module.bsl',
                routineName: 'Выполнить',
                lineNo: 12,
                sourceText: 'Результат = Запрос.Выполнить();',
                calls: 45,
                totalTimeMs: 412.5,
                selfTimeMs: 390.2,
                percentOfTotal: 100,
                serverCalls: 3,
              },
            ],
          },
        ],
      },
    ],
    hotLines: [
      {
        moduleKey: 'm-1',
        moduleLabel: 'CommonModule.Orders<b>',
        filePath: 'C:\\cfg\\CommonModules\\Orders\\Ext\\Module.bsl',
        routineName: 'Выполнить',
        lineNo: 12,
        sourceText: 'Результат = Запрос.Выполнить();',
        calls: 45,
        totalTimeMs: 412.5,
        selfTimeMs: 390.2,
        percentOfTotal: 100,
        serverCalls: 3,
      },
    ],
  };
}

suite('performanceMeasureWebview', () => {
  test('buildPerformanceMeasureHtml enforces strict nonce CSP and contains no raw inline script bypass', () => {
    const html = buildPerformanceMeasureHtml();
    assert.ok(html.includes('Content-Security-Policy'));
    assert.ok(html.includes("default-src 'none'"));
    assert.match(html, /script-src 'nonce-[A-Za-z0-9_-]+'/);
    assert.strictEqual(/script-src[^;]*unsafe-inline/i.test(html), false);
    assert.ok(html.includes('Замер производительности'));
    assert.ok(html.includes('startMeasure'));
    assert.ok(html.includes('stopMeasure'));
    assert.ok(html.includes('navigate'));
  });

  test('formatMeasureSummaryMarkdown formats metrics and neutralizes pipe/newline characters', () => {
    const snap = sampleSnapshot('Замер | #1\nline2');
    const md = formatMeasureSummaryMarkdown(snap);
    assert.ok(md.includes('412.5'));
    assert.ok(md.includes('390.2'));
    assert.ok(md.includes('120.4'));
    assert.ok(md.includes('CommonModule.Orders'));
    assert.ok(md.includes('Выполнить'));
    assert.strictEqual(md.includes('Замер | #1\nline2'), false);
  });

  test('formatMeasureSummaryMarkdown handles empty snapshot safely', () => {
    const md = formatMeasureSummaryMarkdown({
      seanceId: 'empty',
      label: 'Empty',
      startedAt: 0,
      totalTimeMs: 0,
      totalSelfTimeMs: 0,
      serverIndependentTimeMs: 0,
      totalCalls: 0,
      totalServerCalls: 0,
      lineCount: 0,
      targets: [],
      modules: [],
      hotLines: [],
    });
    assert.ok(md.includes('Нет данных'));
  });
});
