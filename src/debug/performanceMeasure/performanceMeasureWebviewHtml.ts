import { renderSecureWebview } from '../../utils/webviewSecurity';
import type { PerformanceMeasureSnapshot } from './performanceMeasureTypes';

/** Formats a Markdown report suitable for pasting into PRs, issues, or chat. */
export function formatMeasureSummaryMarkdown(snapshot: PerformanceMeasureSnapshot): string {
  const safeLabel = snapshot.label.replace(/[\r\n|]+/g, ' ').trim();
  const header = [
    `### Замер производительности: ${safeLabel}`,
    '',
    `- Общее время: **${formatMs(snapshot.totalTimeMs)} мс**`,
    `- Чистое время: **${formatMs(snapshot.totalSelfTimeMs)} мс**`,
    `- Независимое время сервера: **${formatMs(snapshot.serverIndependentTimeMs)} мс**`,
    `- Выполнено строк: **${snapshot.lineCount}** | Вызовов: **${snapshot.totalCalls}** | Серверных вызовов: **${snapshot.totalServerCalls}**`,
    '',
  ];
  if (snapshot.hotLines.length === 0) {
    return [...header, 'Нет данных замера.'].join('\n');
  }
  const rows = [
    '| Модуль | Процедура | Строка | Вызовы | Время (мс) | Чистое (мс) | % | Код |',
    '|---|---|---:|---:|---:|---:|---:|---|',
    ...snapshot.hotLines.slice(0, 30).map((line) => {
      const mod = sanitizeCell(line.moduleLabel);
      const routine = sanitizeCell(line.routineName);
      const code = sanitizeCell(line.sourceText).slice(0, 80);
      return `| ${mod} | ${routine} | ${line.lineNo} | ${line.calls} | ${formatMs(line.totalTimeMs)} | ${formatMs(line.selfTimeMs)} | ${line.percentOfTotal.toFixed(1)}% | \`${code}\` |`;
    }),
  ];
  return [...header, ...rows].join('\n');
}

function sanitizeCell(value: string): string {
  return value.replace(/[\r\n|]+/g, ' ').replace(/`/g, "'").trim();
}

function formatMs(value: number): string {
  return Number.isFinite(value) ? value.toFixed(2) : '0.00';
}

/** Builds strict-CSP interactive HTML form for 1C RDBG performance measurements. */
export function buildPerformanceMeasureHtml(): string {
  const template = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Замер производительности 1С</title>
<style>
  :root {
    --bg: var(--vscode-editor-background);
    --fg: var(--vscode-editor-foreground);
    --border: var(--vscode-panel-border, rgba(128,128,128,0.28));
    --card: var(--vscode-editorWidget-background, rgba(128,128,128,0.08));
    --accent: var(--vscode-button-background, #0e639c);
    --accent-fg: var(--vscode-button-foreground, #ffffff);
    --muted: var(--vscode-descriptionForeground, #8c8c8c);
    --hover: var(--vscode-list-hoverBackground, rgba(128,128,128,0.14));
    --warn: #d97706;
    --hot: #dc2626;
    --cool: #2563eb;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 0;
    font-family: var(--vscode-font-family, 'Segoe UI', sans-serif);
    font-size: 13px;
    color: var(--fg);
    background: var(--bg);
    display: flex;
    flex-direction: column;
    height: 100vh;
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 10px 12px;
    border-bottom: 1px solid var(--border);
    background: var(--card);
  }
  .toolbar h1 {
    margin: 0 8px 0 0;
    font-size: 14px;
    font-weight: 600;
  }
  button, select, input {
    font-family: inherit;
    font-size: 12px;
    border-radius: 4px;
    border: 1px solid var(--border);
    padding: 4px 10px;
    background: var(--vscode-input-background, var(--bg));
    color: var(--vscode-input-foreground, var(--fg));
  }
  button { cursor: pointer; }
  button:hover { background: var(--hover); }
  button.primary {
    background: var(--accent);
    color: var(--accent-fg);
    border-color: transparent;
  }
  button.recording {
    background: var(--hot);
    color: #fff;
    border-color: transparent;
  }
  button.tab.active {
    background: var(--accent);
    color: var(--accent-fg);
    border-color: transparent;
  }
  .spacer { flex: 1; }
  .search { min-width: 190px; }
  .kpi-bar {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(135px, 1fr));
    gap: 8px;
    padding: 10px 12px;
    border-bottom: 1px solid var(--border);
  }
  .kpi {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 8px 10px;
  }
  .kpi-label { font-size: 11px; color: var(--muted); }
  .kpi-val { font-size: 16px; font-weight: 600; margin-top: 2px; }
  .tabs-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 12px;
    border-bottom: 1px solid var(--border);
  }
  .content { flex: 1; overflow: auto; }
  table {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
  }
  th, td {
    padding: 6px 8px;
    border-bottom: 1px solid var(--border);
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  th {
    position: sticky;
    top: 0;
    background: var(--card);
    font-weight: 600;
    cursor: pointer;
    user-select: none;
    z-index: 1;
  }
  th.num, td.num { text-align: right; }
  tr.clickable:hover { background: var(--hover); cursor: pointer; }
  tr.group-row { background: rgba(128,128,128,0.06); font-weight: 600; }
  tr.sub-row td:first-child { padding-left: 24px; }
  tr.line-row td:first-child { padding-left: 42px; font-family: var(--vscode-editor-font-family, monospace); font-size: 12px; }
  .bar-wrap {
    display: flex;
    align-items: center;
    gap: 6px;
    justify-content: flex-end;
  }
  .bar-bg {
    width: 64px;
    height: 7px;
    border-radius: 4px;
    background: rgba(128,128,128,0.22);
    overflow: hidden;
    flex-shrink: 0;
  }
  .bar-fill { height: 100%; border-radius: 4px; }
  .bar-cool { background: var(--cool); }
  .bar-warn { background: var(--warn); }
  .bar-hot { background: var(--hot); }
  .badge {
    display: inline-block;
    padding: 1px 6px;
    border-radius: 10px;
    font-size: 10px;
    background: rgba(217, 119, 6, 0.2);
    color: var(--warn);
    margin-left: 6px;
  }
  .empty {
    padding: 40px 20px;
    text-align: center;
    color: var(--muted);
  }
</style>
</head>
<body>
  <div class="toolbar">
    <h1>Замер производительности</h1>
    <button id="btnStart" class="primary">Начать замер</button>
    <button id="btnStop" class="recording" hidden>Остановить замер</button>
    <select id="runSelect" title="История замеров"></select>
    <span class="spacer"></span>
    <button id="btnDeco">Подсветка в BSL: Вкл</button>
    <button id="btnCopy">Копировать отчёт</button>
    <button id="btnClear">Очистить</button>
  </div>
  <div class="kpi-bar" id="kpiBar"></div>
  <div class="tabs-bar">
    <button class="tab active" data-tab="routines">По процедурам</button>
    <button class="tab" data-tab="hotLines">Горячие строки</button>
    <button class="tab" data-tab="modules">По модулям</button>
    <span class="spacer"></span>
    <input id="searchInput" class="search" type="search" placeholder="Фильтр: модуль, процедура, код…" />
  </div>
  <div class="content" id="content"></div>
<script nonce="\${nonce}">
(function () {
  const vscode = acquireVsCodeApi();
  let appState = { recording: false, decorationsEnabled: true, runs: [], activeSnapshot: undefined };
  let activeTab = 'routines';
  let sortKey = 'selfTimeMs';
  let sortDir = -1;
  let searchQuery = '';
  const expanded = new Set();

  const btnStart = document.getElementById('btnStart');
  const btnStop = document.getElementById('btnStop');
  const runSelect = document.getElementById('runSelect');
  const btnDeco = document.getElementById('btnDeco');
  const btnCopy = document.getElementById('btnCopy');
  const btnClear = document.getElementById('btnClear');
  const kpiBar = document.getElementById('kpiBar');
  const content = document.getElementById('content');
  const searchInput = document.getElementById('searchInput');

  btnStart.addEventListener('click', () => vscode.postMessage({ type: 'startMeasure' }));
  btnStop.addEventListener('click', () => vscode.postMessage({ type: 'stopMeasure' }));
  btnDeco.addEventListener('click', () => vscode.postMessage({ type: 'toggleDecorations' }));
  btnCopy.addEventListener('click', () => vscode.postMessage({ type: 'copySummary' }));
  btnClear.addEventListener('click', () => vscode.postMessage({ type: 'clearHistory' }));
  runSelect.addEventListener('change', () => vscode.postMessage({ type: 'selectRun', seanceId: runSelect.value }));
  searchInput.addEventListener('input', () => { searchQuery = searchInput.value.trim().toLowerCase(); renderTable(); });
  document.querySelectorAll('button.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.getAttribute('data-tab') || 'routines';
      document.querySelectorAll('button.tab').forEach((b) => b.classList.toggle('active', b === btn));
      renderTable();
    });
  });

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtMs(val) {
    const num = Number(val);
    return Number.isFinite(num) ? num.toFixed(2) : '0.00';
  }

  function heatClass(pct) {
    if (pct >= 20) return 'bar-hot';
    if (pct >= 5) return 'bar-warn';
    return 'bar-cool';
  }

  function pctCell(pct) {
    const width = Math.max(0, Math.min(100, Number(pct) || 0));
    return '<div class="bar-wrap"><div class="bar-bg"><div class="bar-fill ' + heatClass(width) + '" style="width:' + width + '%"></div></div><span>' + width.toFixed(1) + '%</span></div>';
  }

  function matchesFilter(text) {
    if (!searchQuery) return true;
    return String(text || '').toLowerCase().includes(searchQuery);
  }

  function cmp(a, b) {
    const av = a[sortKey];
    const bv = b[sortKey];
    if (typeof av === 'string' || typeof bv === 'string') {
      return String(av || '').localeCompare(String(bv || '')) * sortDir;
    }
    return ((Number(av) || 0) - (Number(bv) || 0)) * sortDir;
  }

  function renderHeader(firstTitle) {
    const arrow = (key) => (sortKey === key ? (sortDir < 0 ? ' ▼' : ' ▲') : '');
    return '<thead><tr>'
      + '<th data-sort="name" style="width:46%">' + esc(firstTitle) + arrow('name') + '</th>'
      + '<th class="num" data-sort="calls" style="width:10%">Вызовы' + arrow('calls') + '</th>'
      + '<th class="num" data-sort="totalTimeMs" style="width:13%">Время, мс' + arrow('totalTimeMs') + '</th>'
      + '<th class="num" data-sort="selfTimeMs" style="width:13%">Чистое, мс' + arrow('selfTimeMs') + '</th>'
      + '<th class="num" data-sort="percentOfTotal" style="width:18%">%' + arrow('percentOfTotal') + '</th>'
      + '</tr></thead>';
  }

  function bindSortAndNav() {
    content.querySelectorAll('th[data-sort]').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.getAttribute('data-sort');
        if (sortKey === key) { sortDir = -sortDir; }
        else { sortKey = key; sortDir = key === 'name' ? 1 : -1; }
        renderTable();
      });
    });
    content.querySelectorAll('[data-toggle]').forEach((row) => {
      row.addEventListener('click', () => {
        const key = row.getAttribute('data-toggle');
        if (expanded.has(key)) expanded.delete(key);
        else expanded.add(key);
        renderTable();
      });
    });
    content.querySelectorAll('[data-file][data-line]').forEach((row) => {
      row.addEventListener('dblclick', () => {
        const filePath = row.getAttribute('data-file');
        const lineNo = Number(row.getAttribute('data-line')) || 1;
        if (filePath) vscode.postMessage({ type: 'navigate', filePath, lineNo });
      });
    });
  }

  function serverBadge(count) {
    return count > 0 ? '<span class="badge" title="Серверные вызовы">S×' + count + '</span>' : '';
  }

  function renderTable() {
    const snap = appState.activeSnapshot;
    if (!snap || snap.lineCount === 0) {
      content.innerHTML = '<div class="empty">'
        + (appState.recording
          ? 'Замер выполняется… Выполните действия в клиенте 1С, затем остановите замер.'
          : 'Нет данных замера. Запустите отладку BSL и нажмите «Начать замер».')
        + '</div>';
      return;
    }

    let html = '<table>';
    if (activeTab === 'hotLines') {
      html += renderHeader('Модуль / Строка кода');
      const items = snap.hotLines
        .filter((l) => matchesFilter(l.moduleLabel + ' ' + l.routineName + ' ' + l.sourceText))
        .map((l) => Object.assign({}, l, { name: l.moduleLabel + ':' + l.lineNo }))
        .sort(cmp);
      html += '<tbody>' + items.map((l) =>
        '<tr class="clickable" data-file="' + esc(l.filePath || '') + '" data-line="' + l.lineNo + '" title="Двойной клик: открыть строку в редакторе">'
        + '<td>' + esc(l.moduleLabel) + ':' + l.lineNo + ' — ' + esc(l.sourceText || l.routineName) + serverBadge(l.serverCalls) + '</td>'
        + '<td class="num">' + l.calls + '</td>'
        + '<td class="num">' + fmtMs(l.totalTimeMs) + '</td>'
        + '<td class="num">' + fmtMs(l.selfTimeMs) + '</td>'
        + '<td class="num">' + pctCell(l.percentOfTotal) + '</td>'
        + '</tr>'
      ).join('') + '</tbody>';
    } else if (activeTab === 'routines') {
      html += renderHeader('Процедура / Функция');
      const routines = [];
      for (const m of snap.modules) {
        for (const r of m.routines) {
          if (matchesFilter(m.label + ' ' + r.name + ' ' + r.lines.map((x) => x.sourceText).join(' '))) {
            routines.push(Object.assign({}, r, { displayName: r.name + ' (' + m.label + ')' }));
          }
        }
      }
      routines.sort(cmp);
      html += '<tbody>' + routines.map((r) => {
        const isOpen = expanded.has(r.key);
        const marker = isOpen ? '▾ ' : '▸ ';
        let out = '<tr class="clickable group-row" data-toggle="' + esc(r.key) + '" data-file="' + esc(r.filePath || '') + '" data-line="' + r.startLine + '">'
          + '<td>' + marker + esc(r.displayName) + serverBadge(r.serverCalls) + '</td>'
          + '<td class="num">' + r.calls + '</td>'
          + '<td class="num">' + fmtMs(r.totalTimeMs) + '</td>'
          + '<td class="num">' + fmtMs(r.selfTimeMs) + '</td>'
          + '<td class="num">' + pctCell(r.percentOfTotal) + '</td>'
          + '</tr>';
        if (isOpen) {
          out += r.lines.map((l) =>
            '<tr class="clickable line-row" data-file="' + esc(l.filePath || '') + '" data-line="' + l.lineNo + '">'
            + '<td>' + l.lineNo + ': ' + esc(l.sourceText) + serverBadge(l.serverCalls) + '</td>'
            + '<td class="num">' + l.calls + '</td>'
            + '<td class="num">' + fmtMs(l.totalTimeMs) + '</td>'
            + '<td class="num">' + fmtMs(l.selfTimeMs) + '</td>'
            + '<td class="num">' + pctCell(l.percentOfTotal) + '</td>'
            + '</tr>'
          ).join('');
        }
        return out;
      }).join('') + '</tbody>';
    } else {
      html += renderHeader('Модуль / Процедура / Строка');
      const mods = snap.modules
        .filter((m) => matchesFilter(m.label + ' ' + m.routines.map((r) => r.name).join(' ')))
        .map((m) => Object.assign({}, m, { name: m.label }))
        .sort(cmp);
      html += '<tbody>' + mods.map((m) => {
        const modOpen = expanded.has(m.key);
        let out = '<tr class="clickable group-row" data-toggle="' + esc(m.key) + '">'
          + '<td>' + (modOpen ? '▾ ' : '▸ ') + esc(m.label) + serverBadge(m.serverCalls) + '</td>'
          + '<td class="num">' + m.calls + '</td>'
          + '<td class="num">' + fmtMs(m.totalTimeMs) + '</td>'
          + '<td class="num">' + fmtMs(m.selfTimeMs) + '</td>'
          + '<td class="num">' + pctCell(m.percentOfTotal) + '</td>'
          + '</tr>';
        if (modOpen) {
          for (const r of m.routines) {
            const rOpen = expanded.has(r.key);
            out += '<tr class="clickable sub-row" data-toggle="' + esc(r.key) + '" data-file="' + esc(r.filePath || '') + '" data-line="' + r.startLine + '">'
              + '<td>' + (rOpen ? '▾ ' : '▸ ') + esc(r.name) + serverBadge(r.serverCalls) + '</td>'
              + '<td class="num">' + r.calls + '</td>'
              + '<td class="num">' + fmtMs(r.totalTimeMs) + '</td>'
              + '<td class="num">' + fmtMs(r.selfTimeMs) + '</td>'
              + '<td class="num">' + pctCell(r.percentOfTotal) + '</td>'
              + '</tr>';
            if (rOpen) {
              out += r.lines.map((l) =>
                '<tr class="clickable line-row" data-file="' + esc(l.filePath || '') + '" data-line="' + l.lineNo + '">'
                + '<td>' + l.lineNo + ': ' + esc(l.sourceText) + serverBadge(l.serverCalls) + '</td>'
                + '<td class="num">' + l.calls + '</td>'
                + '<td class="num">' + fmtMs(l.totalTimeMs) + '</td>'
                + '<td class="num">' + fmtMs(l.selfTimeMs) + '</td>'
                + '<td class="num">' + pctCell(l.percentOfTotal) + '</td>'
                + '</tr>'
              ).join('');
            }
          }
        }
        return out;
      }).join('') + '</tbody>';
    }
    html += '</table>';
    content.innerHTML = html;
    bindSortAndNav();
  }

  function renderAll() {
    btnStart.hidden = appState.recording;
    btnStop.hidden = !appState.recording;
    btnDeco.textContent = 'Подсветка в BSL: ' + (appState.decorationsEnabled ? 'Вкл' : 'Выкл');

    const runs = appState.runs || [];
    runSelect.innerHTML = runs.length === 0
      ? '<option value="">Нет замеров</option>'
      : runs.map((r) => '<option value="' + esc(r.seanceId) + '"' + (appState.activeSnapshot && appState.activeSnapshot.seanceId === r.seanceId ? ' selected' : '') + '>' + esc(r.label) + ' — ' + fmtMs(r.totalTimeMs) + ' мс</option>').join('');

    const snap = appState.activeSnapshot;
    const kpis = [
      ['Общее время', snap ? fmtMs(snap.totalTimeMs) + ' мс' : '—'],
      ['Чистое время', snap ? fmtMs(snap.totalSelfTimeMs) + ' мс' : '—'],
      ['Незав. сервер', snap ? fmtMs(snap.serverIndependentTimeMs) + ' мс' : '—'],
      ['Строк', snap ? String(snap.lineCount) : '0'],
      ['Модулей', snap ? String(snap.modules.length) : '0'],
      ['Серверных вызовов', snap ? String(snap.totalServerCalls) : '0'],
    ];
    kpiBar.innerHTML = kpis.map(([label, value]) =>
      '<div class="kpi"><div class="kpi-label">' + esc(label) + '</div><div class="kpi-val">' + esc(value) + '</div></div>'
    ).join('');
    renderTable();
  }

  window.addEventListener('message', (event) => {
    const msg = event.data || {};
    if (msg.type === 'state' && msg.state) {
      appState = msg.state;
      renderAll();
    }
  });

  renderAll();
  vscode.postMessage({ type: 'ready' });
})();
</script>
</body>
</html>`;
  return renderSecureWebview(template, {
    csp: { allowUnsafeInlineStyles: true },
  }).html;
}
