/* Webview side of the managed form comparison: two Form.xml versions drawn
 * side by side by FormDiffView with semantic cards and optional Form/Module.bsl
 * tab. Read-only; «XML» asks the extension for the plain text diff. */
(function () {
  'use strict';

  var vscode = acquireVsCodeApi();
  var host = document.getElementById('diff-panel');

  function syncTheme() {
    var cls = document.body.classList;
    var dark = cls.contains('vscode-dark') || cls.contains('vscode-high-contrast');
    document.documentElement.classList.toggle('theme-dark', dark);
    document.documentElement.classList.toggle('theme-light', !dark);
    document.documentElement.classList.toggle('dark', dark);
  }

  function fail(message) {
    host.innerHTML = '';
    var note = document.createElement('div');
    note.className = 'te-error';
    note.textContent = message;
    host.appendChild(note);
  }

  function never() { return false; }

  function tryParseModel(text) {
    if (!text || !window.FormPreview || !window.FormPreview.parse) {
      return null;
    }
    try {
      var parsed = window.FormPreview.parse(text);
      return parsed && !parsed.error ? parsed.model : null;
    } catch (_err) {
      return null;
    }
  }

  function show(msg) {
    var leftText = (msg.left && msg.left.text) || '';
    var rightText = (msg.right && msg.right.text) || '';
    var leftModule = msg.left && typeof msg.left.moduleText === 'string' ? msg.left.moduleText : undefined;
    var rightModule = msg.right && typeof msg.right.moduleText === 'string' ? msg.right.moduleText : undefined;
    var hasModule = leftModule !== undefined || rightModule !== undefined;
    var emptyForm = '<?xml version="1.0" encoding="UTF-8"?><Form xmlns="http://v8.1c.ru/8.3/xcf/logform"/>';

    var diffOptions = hasModule ? { moduleBefore: leftModule || '', moduleAfter: rightModule || '' } : undefined;
    var diff = window.FormDiff.compareXml(leftText || emptyForm, rightText || emptyForm, diffOptions);
    if (diff.error) {
      fail('Не удалось сравнить формы: ' + diff.error);
      return;
    }

    var leftModel = tryParseModel(leftText);
    var rightModel = tryParseModel(rightText);
    var moduleState = null;
    if (hasModule) {
      var beforeMod = leftModule || '';
      var afterMod = rightModule || '';
      moduleState = {
        before: beforeMod,
        after: afterMod,
        changed: beforeMod !== afterMod,
        changes: diff.moduleChanges,
      };
    }

    host.innerHTML = '';
    window.FormDiffView.render(document, host, {
      diff: diff,
      left: { model: leftModel, label: (msg.left && msg.left.label) || 'Приёмник' },
      right: { model: rightModel, label: (msg.right && msg.right.label) || 'Источник' },
      module: moduleState,
      canRestore: never,
      onRestore: never,
      onShowXml: function () { vscode.postMessage({ type: 'showXml' }); },
    });
  }

  window.addEventListener('message', function (event) {
    var msg = event.data || {};
    if (msg.type === 'show') show(msg);
  });

  new MutationObserver(syncTheme).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  syncTheme();
  vscode.postMessage({ type: 'ready' });
})();
