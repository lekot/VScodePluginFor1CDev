import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  formatLocalizationSummary,
  inspectLocalizationWorkspaceContext,
  loadLocalizationFromDisk,
  LocalizationEditorProvider,
  parseLocalizationXml,
  planAndCommitLocalization,
  serializeLocalizationDesignerXml,
  validateLocalizationModel,
} from '../../src/localizationEditor';
import {
  ConfigurationMutationEngine,
  getConfigurationMutationEngine,
  setConfigurationMutationEngine,
} from '../../src/services/configurationSession/ConfigurationMutationEngine';
import { createFakeExtensionContext } from '../helpers/rightsEditorTestHarness';
import { MetadataType } from '../../src/models/treeNode';

const CONFIG_XML = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r\n<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20">\r\n\t<Configuration uuid="00000000-0000-4000-8000-000000000001">\r\n\t\t<Properties>\r\n\t\t\t<Name>LocCfg</Name>\r\n\t\t\t<DefaultLanguage>Language.Русский</DefaultLanguage>\r\n\t\t</Properties>\r\n\t\t<ChildObjects/>\r\n\t</Configuration>\r\n</MetaDataObject>`;

const RU_LANG_XML = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r\n<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">\r\n\t<Language uuid="11111111-1111-4111-8111-111111111111">\r\n\t\t<Properties>\r\n\t\t\t<Name>Русский</Name>\r\n\t\t\t<Synonym>\r\n\t\t\t\t<v8:item>\r\n\t\t\t\t\t<v8:lang>ru</v8:lang>\r\n\t\t\t\t\t<v8:content>Русский</v8:content>\r\n\t\t\t\t</v8:item>\r\n\t\t\t</Synonym>\r\n\t\t\t<Comment/>\r\n\t\t\t<LanguageCode>ru</LanguageCode>\r\n\t\t</Properties>\r\n\t</Language>\r\n</MetaDataObject>`;

const EN_LANG_XML = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r\n<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" version="2.20">\r\n\t<Language uuid="22222222-2222-4222-8222-222222222222">\r\n\t\t<Properties>\r\n\t\t\t<Name>Английский</Name>\r\n\t\t\t<Synonym>\r\n\t\t\t\t<v8:item>\r\n\t\t\t\t\t<v8:lang>ru</v8:lang>\r\n\t\t\t\t\t<v8:content>Английский</v8:content>\r\n\t\t\t\t</v8:item>\r\n\t\t\t\t<v8:item>\r\n\t\t\t\t\t<v8:lang>en</v8:lang>\r\n\t\t\t\t\t<v8:content>English</v8:content>\r\n\t\t\t\t</v8:item>\r\n\t\t\t</Synonym>\r\n\t\t\t<Comment/>\r\n\t\t\t<LanguageCode>en</LanguageCode>\r\n\t\t</Properties>\r\n\t</Language>\r\n</MetaDataObject>`;

const CATALOG_MULTI_XML = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r\n<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" xmlns:xs="http://www.w3.org/2001/XMLSchema" version="2.20">\r\n\t<Catalog uuid="33333333-3333-4333-8333-333333333333">\r\n\t\t<InternalInfo/>\r\n\t\t<!-- keep-comment -->\r\n\t\t<Properties>\r\n\t\t\t<Name>Goods</Name>\r\n\t\t\t<Synonym>\r\n\t\t\t\t<v8:item>\r\n\t\t\t\t\t<v8:lang>ru</v8:lang>\r\n\t\t\t\t\t<v8:content>Товары</v8:content>\r\n\t\t\t\t</v8:item>\r\n\t\t\t\t<v8:item>\r\n\t\t\t\t\t<v8:lang>de</v8:lang>\r\n\t\t\t\t\t<v8:content>Waren</v8:content>\r\n\t\t\t\t</v8:item>\r\n\t\t\t\t<v8:item>\r\n\t\t\t\t\t<v8:lang>en</v8:lang>\r\n\t\t\t\t\t<v8:content>Goods</v8:content>\r\n\t\t\t\t</v8:item>\r\n\t\t\t</Synonym>\r\n\t\t\t<Comment>KeepComment</Comment>\r\n\t\t\t<ObjectPresentation/>\r\n\t\t\t<ExtendedObjectPresentation/>\r\n\t\t\t<ListPresentation/>\r\n\t\t\t<ExtendedListPresentation/>\r\n\t\t\t<Explanation/>\r\n\t\t\t<StandardAttributes>\r\n\t\t\t\t<xr:StandardAttribute name="Description">\r\n\t\t\t\t\t<xr:Synonym>\r\n\t\t\t\t\t\t<v8:item>\r\n\t\t\t\t\t\t\t<v8:lang>ru</v8:lang>\r\n\t\t\t\t\t\t\t<v8:content>Название</v8:content>\r\n\t\t\t\t\t\t</v8:item>\r\n\t\t\t\t\t\t<v8:item>\r\n\t\t\t\t\t\t\t<v8:lang>kk</v8:lang>\r\n\t\t\t\t\t\t\t<v8:content>Атауы</v8:content>\r\n\t\t\t\t\t\t</v8:item>\r\n\t\t\t\t\t</xr:Synonym>\r\n\t\t\t\t\t<xr:ToolTip/>\r\n\t\t\t\t</xr:StandardAttribute>\r\n\t\t\t</StandardAttributes>\r\n\t\t</Properties>\r\n\t\t<ChildObjects>\r\n\t\t\t<Attribute uuid="44444444-4444-4444-8444-444444444444">\r\n\t\t\t\t<Properties>\r\n\t\t\t\t\t<Name>Title</Name>\r\n\t\t\t\t\t<Synonym>\r\n\t\t\t\t\t\t<v8:item>\r\n\t\t\t\t\t\t\t<v8:lang>ru</v8:lang>\r\n\t\t\t\t\t\t\t<v8:content>Заголовок</v8:content>\r\n\t\t\t\t\t\t</v8:item>\r\n\t\t\t\t\t</Synonym>\r\n\t\t\t\t\t<ToolTip>\r\n\t\t\t\t\t\t<v8:item>\r\n\t\t\t\t\t\t\t<v8:lang>ru</v8:lang>\r\n\t\t\t\t\t\t\t<v8:content>Подсказка</v8:content>\r\n\t\t\t\t\t\t</v8:item>\r\n\t\t\t\t\t\t<v8:item>\r\n\t\t\t\t\t\t\t<v8:lang>fr</v8:lang>\r\n\t\t\t\t\t\t\t<v8:content>Astuce</v8:content>\r\n\t\t\t\t\t\t</v8:item>\r\n\t\t\t\t\t</ToolTip>\r\n\t\t\t\t</Properties>\r\n\t\t\t</Attribute>\r\n\t\t\t<TabularSection uuid="55555555-5555-4555-8555-555555555555">\r\n\t\t\t\t<Properties>\r\n\t\t\t\t\t<Name>Lines</Name>\r\n\t\t\t\t\t<Synonym/>\r\n\t\t\t\t</Properties>\r\n\t\t\t\t<ChildObjects>\r\n\t\t\t\t\t<Attribute uuid="66666666-6666-4666-8666-666666666666">\r\n\t\t\t\t\t\t<Properties>\r\n\t\t\t\t\t\t\t<Name>Qty</Name>\r\n\t\t\t\t\t\t\t<Synonym>\r\n\t\t\t\t\t\t\t\t<v8:item>\r\n\t\t\t\t\t\t\t\t\t<v8:lang>ru</v8:lang>\r\n\t\t\t\t\t\t\t\t\t<v8:content>Количество</v8:content>\r\n\t\t\t\t\t\t\t\t</v8:item>\r\n\t\t\t\t\t\t\t</Synonym>\r\n\t\t\t\t\t\t</Properties>\r\n\t\t\t\t\t</Attribute>\r\n\t\t\t\t</ChildObjects>\r\n\t\t\t</TabularSection>\r\n\t\t</ChildObjects>\r\n\t</Catalog>\r\n</MetaDataObject>`;

function makeWorkspace(): { root: string; catPath: string; ruPath: string; enPath: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loc-editor-'));
  fs.mkdirSync(path.join(root, 'Languages'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Catalogs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Configuration.xml'), CONFIG_XML, 'utf8');
  const ruPath = path.join(root, 'Languages', 'Русский.xml');
  const enPath = path.join(root, 'Languages', 'Английский.xml');
  const catPath = path.join(root, 'Catalogs', 'Goods.xml');
  fs.writeFileSync(ruPath, RU_LANG_XML, 'utf8');
  fs.writeFileSync(enPath, EN_LANG_XML, 'utf8');
  fs.writeFileSync(catPath, CATALOG_MULTI_XML, 'utf8');
  return { root, catPath, ruPath, enPath };
}

suite('Localization editor (Issue #31 Slice 7)', () => {
  let prevEngine: ConfigurationMutationEngine;

  setup(() => {
    prevEngine = getConfigurationMutationEngine();
    setConfigurationMutationEngine(new ConfigurationMutationEngine());
  });

  teardown(() => {
    setConfigurationMutationEngine(prevEngine);
  });

  test('parses tracked Language and multilingual Catalog fixtures and round-trips byte-identically on no-op', () => {
    const trackedLang = path.resolve('FormatSamples/empty_conf/Languages/Русский.xml');
    const langRaw = fs.readFileSync(trackedLang, 'utf8');
    const langCtx = inspectLocalizationWorkspaceContext(trackedLang);
    const langModel = parseLocalizationXml(langRaw, trackedLang, langCtx);
    assert.strictEqual(langModel.mode, 'editable');
    assert.strictEqual(langModel.format, 'designer');
    assert.strictEqual(langModel.objectTag, 'Language');
    assert.strictEqual(serializeLocalizationDesignerXml(langModel, langRaw), langRaw);

    const ws = makeWorkspace();
    try {
      const catRaw = fs.readFileSync(ws.catPath, 'utf8');
      const catCtx = inspectLocalizationWorkspaceContext(ws.catPath);
      const catModel = parseLocalizationXml(catRaw, ws.catPath, catCtx);
      assert.strictEqual(catModel.mode, 'editable');
      assert.strictEqual(catModel.format, 'designer');
      assert.strictEqual(serializeLocalizationDesignerXml(catModel, catRaw), catRaw);
      assert.ok(catModel.entries.some((e) => e.key === 'Synonym' && e.tagName === 'Synonym'));
      assert.ok(catModel.entries.some((e) => e.key === 'ObjectPresentation'));
      assert.ok(catModel.entries.some((e) => e.key === 'Attribute.Title.ToolTip'));
      assert.ok(catModel.entries.some((e) => e.scope === 'standardAttribute' && e.tagName.startsWith('xr:')));
    } finally {
      fs.rmSync(ws.root, { recursive: true, force: true });
    }

    // Extra local-only UH fixtures check when present on developer machine
    const sampleRu = path.resolve('FormatSamples/uh/Languages/Русский.xml');
    const sampleEn = path.resolve('FormatSamples/uh/Languages/Английский.xml');
    const sampleCat = path.resolve('FormatSamples/uh/Catalogs/АвансовыйОтчетПрисоединенныеФайлы.xml');
    if (fs.existsSync(sampleRu) && fs.existsSync(sampleEn) && fs.existsSync(sampleCat)) {
      for (const filePath of [sampleRu, sampleEn, sampleCat]) {
        const raw = fs.readFileSync(filePath, 'utf8');
        const ctx = inspectLocalizationWorkspaceContext(filePath);
        const model = parseLocalizationXml(raw, filePath, ctx);
        assert.strictEqual(serializeLocalizationDesignerXml(model, raw), raw, `expected byte-identical no-op for ${filePath}`);
      }
    }
  });

  test('preserves unknown languages, xr: prefixes, comments, self-closing tags, BOM/CRLF, and supports explicit removal', () => {
    const ws = makeWorkspace();
    try {
      const snap = loadLocalizationFromDisk(ws.catPath);
      assert.strictEqual(snap.model.workspaceContext.defaultLanguageCode, 'ru');
      assert.deepStrictEqual(snap.model.unknownLanguageCodes, ['de', 'kk', 'fr']);
      assert.ok(snap.model.entries.some((e) => e.key === 'TabularSection.Lines.Attribute.Qty.Synonym'));

      // Drop unknown languages from model — default serialize MUST preserve them verbatim
      const edited = {
        ...snap.model,
        entries: snap.model.entries.map((entry) => {
          if (entry.key === 'Synonym') {
            return {
              ...entry,
              values: [
                { lang: 'ru', content: 'Товары (обн.)' },
                { lang: 'en', content: 'Goods (upd)' },
              ],
            };
          }
          if (entry.key === 'StandardAttribute.Description.Synonym') {
            return { ...entry, values: [{ lang: 'ru', content: 'Наименование' }] };
          }
          if (entry.key === 'Attribute.Title.ToolTip') {
            return { ...entry, values: [{ lang: 'ru', content: 'Новая подсказка' }] };
          }
          return entry;
        }),
      };

      const preservedXml = serializeLocalizationDesignerXml(edited, snap.xml);
      assert.ok(preservedXml.startsWith('\uFEFF'), 'BOM must be preserved');
      assert.ok(preservedXml.includes('<!-- keep-comment -->'), 'XML comments must be preserved');
      assert.ok(preservedXml.includes('<ObjectPresentation/>'), 'untouched self-closing tag must stay self-closing');
      assert.ok(preservedXml.includes('<v8:lang>de</v8:lang>'), 'unknown de must be preserved');
      assert.ok(preservedXml.includes('<v8:content>Waren</v8:content>'));
      assert.ok(preservedXml.includes('<v8:lang>kk</v8:lang>'), 'unknown kk inside xr:Synonym must be preserved');
      assert.ok(preservedXml.includes('<xr:Synonym>'), 'xr: namespace prefix must be preserved');
      assert.ok(preservedXml.includes('<v8:lang>fr</v8:lang>'), 'unknown fr inside nested Attribute ToolTip must be preserved');
      assert.ok(preservedXml.includes('<v8:content>Товары (обн.)</v8:content>'));
      // Check de remained between ru and en at its original position
      const ruIdx = preservedXml.indexOf('<v8:lang>ru</v8:lang>');
      const deIdx = preservedXml.indexOf('<v8:lang>de</v8:lang>');
      const enIdx = preservedXml.indexOf('<v8:lang>en</v8:lang>');
      assert.ok(ruIdx < deIdx && deIdx < enIdx, 'original item ordering must be preserved');

      // Explicit opt-out removes unknown languages
      const strippedXml = serializeLocalizationDesignerXml(edited, snap.xml, { preserveUnknownLanguages: false });
      assert.ok(!strippedXml.includes('<v8:lang>de</v8:lang>'));
      assert.ok(!strippedXml.includes('<v8:lang>kk</v8:lang>'));
      assert.ok(!strippedXml.includes('<v8:lang>fr</v8:lang>'));
    } finally {
      fs.rmSync(ws.root, { recursive: true, force: true });
    }
  });

  test('edits Language object LanguageCode/Comment and supports atomic commit, dryRun, and CAS conflicts', async () => {
    const ws = makeWorkspace();
    try {
      const snap = loadLocalizationFromDisk(ws.enPath);
      assert.strictEqual(snap.model.objectTag, 'Language');
      assert.strictEqual(snap.model.languageCode, 'en');
      const next = {
        ...snap.model,
        languageCode: 'en_US',
        comment: 'English localization',
      };
      const dry = await planAndCommitLocalization(ws.enPath, next, {
        kind: 'test.loc',
        expectedRev: snap.rev,
        dryRun: true,
      });
      assert.strictEqual(dry.status, 'dryRun');
      assert.strictEqual(dry.changed, true);
      assert.ok(fs.readFileSync(ws.enPath, 'utf8').includes('<LanguageCode>en</LanguageCode>'));

      const conflict = await planAndCommitLocalization(ws.enPath, next, {
        kind: 'test.loc',
        expectedRev: 'stale-rev',
      });
      assert.strictEqual(conflict.status, 'conflict');

      const committed = await planAndCommitLocalization(ws.enPath, next, {
        kind: 'test.loc',
        expectedRev: snap.rev,
      });
      assert.strictEqual(committed.status, 'committed');
      assert.strictEqual(committed.changed, true);
      const after = fs.readFileSync(ws.enPath, 'utf8');
      assert.ok(after.includes('<LanguageCode>en_US</LanguageCode>'));
      assert.ok(after.includes('<Comment>English localization</Comment>'));

      // No-op commit reports changed: false
      const noop = await planAndCommitLocalization(ws.enPath, committed.model!, {
        kind: 'test.loc',
        expectedRev: committed.rev,
      });
      assert.strictEqual(noop.status, 'committed');
      assert.strictEqual(noop.changed, false);
    } finally {
      fs.rmSync(ws.root, { recursive: true, force: true });
    }
  });

  test('parses EDT .mdo as readonly and rejects writes', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loc-edt-'));
    try {
      const mdoDir = path.join(root, 'src', 'Catalogs', 'Items');
      const langDir = path.join(root, 'src', 'Languages', 'Russian');
      const cfgDir = path.join(root, 'src', 'Configuration');
      fs.mkdirSync(mdoDir, { recursive: true });
      fs.mkdirSync(langDir, { recursive: true });
      fs.mkdirSync(cfgDir, { recursive: true });
      fs.writeFileSync(path.join(cfgDir, 'Configuration.mdo'), '<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass"><name>EdtCfg</name><defaultLanguage>Language.Russian</defaultLanguage></mdclass:Configuration>', 'utf8');
      fs.writeFileSync(path.join(langDir, 'Russian.mdo'), '<mdclass:Language xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass"><name>Russian</name><languageCode>ru</languageCode></mdclass:Language>', 'utf8');
      const mdoPath = path.join(mdoDir, 'Items.mdo');
      fs.writeFileSync(mdoPath, `<?xml version="1.0" encoding="UTF-8"?>\n<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa">\n\t<name>Items</name>\n\t<synonym><key>ru</key><value>Номенклатура</value></synonym>\n\t<synonym><key>de</key><value>Artikel</value></synonym>\n\t<objectPresentation><key>ru</key><value>Позиция</value></objectPresentation>\n\t<attributes><name>CodeExt</name><toolTip><key>ru</key><value>Внешний код</value></toolTip></attributes>\n\t<tabularSections><name>Rows</name><attributes><name>Note</name><synonym><key>ru</key><value>Примечание</value></synonym></attributes></tabularSections>\n</mdclass:Catalog>`, 'utf8');

      const snap = loadLocalizationFromDisk(mdoPath);
      assert.strictEqual(snap.model.mode, 'readonly');
      assert.strictEqual(snap.model.format, 'edt-xmi');
      assert.strictEqual(snap.model.workspaceContext.defaultLanguageCode, 'ru');
      assert.deepStrictEqual(snap.model.unknownLanguageCodes, ['de']);
      assert.ok(snap.model.entries.some((e) => e.key === 'Attribute.CodeExt.ToolTip'));
      assert.ok(snap.model.entries.some((e) => e.key === 'TabularSection.Rows.Attribute.Note.Synonym'));

      const rejected = await planAndCommitLocalization(mdoPath, snap.model, { kind: 'test.loc' });
      assert.strictEqual(rejected.status, 'error');
      assert.strictEqual(rejected.code, 'READONLY_TARGET');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('validator detects invalid/duplicate language codes, duplicate workspace LanguageCode, unknown and missing translations', () => {
    const ws = makeWorkspace();
    try {
      const snap = loadLocalizationFromDisk(ws.catPath);
      const diags = validateLocalizationModel(snap.model);
      assert.ok(diags.some((d) => d.code === 'UNKNOWN_LANGUAGE' && d.lang === 'de'));
      assert.ok(diags.some((d) => d.code === 'MISSING_TRANSLATION' && d.entryKey === 'Attribute.Title.Synonym' && d.lang === 'en'));

      const badModel = {
        ...snap.model,
        entries: [
          {
            ...snap.model.entries[0],
            values: [
              { lang: '123 bad', content: 'x' },
              { lang: 'ru', content: 'a' },
              { lang: 'RU', content: 'b' },
            ],
          },
        ],
      };
      const badDiags = validateLocalizationModel(badModel);
      assert.ok(badDiags.some((d) => d.severity === 'error' && d.code === 'INVALID_LANG_CODE'));
      assert.ok(badDiags.some((d) => d.severity === 'error' && d.code === 'DUPLICATE_LANG_CODE'));

      // Duplicate workspace LanguageCode warning on Language object
      const langSnap = loadLocalizationFromDisk(ws.enPath);
      const dupLangDiags = validateLocalizationModel({ ...langSnap.model, languageCode: 'ru' });
      assert.ok(dupLangDiags.some((d) => d.severity === 'warning' && d.code === 'DUPLICATE_WORKSPACE_LANGUAGE_CODE'));

      // Invalid LanguageCode error
      const invalidLangDiags = validateLocalizationModel({ ...langSnap.model, languageCode: '1!' });
      assert.ok(invalidLangDiags.some((d) => d.severity === 'error' && d.code === 'INVALID_LANGUAGE_CODE'));

      const summary = formatLocalizationSummary(snap.model);
      assert.ok(summary.includes('Goods'));
      assert.ok(summary.includes('Товары'));
      assert.ok(summary.includes('Waren'));
    } finally {
      fs.rmSync(ws.root, { recursive: true, force: true });
    }
  });

  test('LocalizationEditorProvider renders safe DOM HTML, handles save with deterministic waiter, stale generation, openXml, openLanguageXml, and copyLocalization', async () => {
    const ws = makeWorkspace();
    let messageListener: ((msg: unknown) => void) | undefined;
    const posted: unknown[] = [];
    const saveWaiters: Array<(m: { type: string; ok: boolean }) => void> = [];
    const waitForNextSave = (): Promise<{ type: string; ok: boolean }> =>
      new Promise((resolve) => { saveWaiters.push(resolve); });
    const openedUris: string[] = [];
    let clipboardText = '';
    const origCreatePanel = vscode.window.createWebviewPanel;
    const origExec = vscode.commands.executeCommand;
    const origClip = vscode.env.clipboard;

    let capturedHtml = '';
    (vscode.window as any).createWebviewPanel = () => ({
      title: '',
      reveal: () => undefined,
      dispose: () => undefined,
      onDidDispose: () => ({ dispose: () => undefined }),
      webview: {
        cspSource: 'vscode-webview:',
        get html() { return capturedHtml; },
        set html(v: string) { capturedHtml = v; },
        onDidReceiveMessage: (cb: (msg: unknown) => void) => {
          messageListener = cb;
          return { dispose: () => undefined };
        },
        postMessage: async (m: unknown) => {
          posted.push(m);
          const rec = m as { type?: string; ok?: boolean };
          if (rec?.type === 'saveResult' && saveWaiters.length > 0) {
            saveWaiters.shift()!({ type: rec.type, ok: Boolean(rec.ok) });
          }
          return true;
        },
      },
    });
    (vscode.commands as any).executeCommand = async (cmd: string, uri?: vscode.Uri) => {
      if (cmd === 'vscode.open' && uri) {
        openedUris.push(uri.fsPath);
      }
      return undefined;
    };
    (vscode.env as unknown as Record<string, unknown>).clipboard = {
      writeText: async (text: string) => { clipboardText = text; },
    };

    try {
      const ctx = createFakeExtensionContext();
      const provider = new LocalizationEditorProvider(ctx);
      await provider.show({
        id: 'cat1', name: 'Goods', type: MetadataType.Catalog, properties: {}, filePath: ws.catPath,
      });
      assert.ok(capturedHtml.includes('window.__LOCALIZATION_DATA__'));
      assert.ok(!capturedHtml.includes('.innerHTML'), 'webview must not use innerHTML');

      const gen = provider.sessionGeneration;
      const snap = loadLocalizationFromDisk(ws.catPath);

      messageListener!({ type: 'openXml' });
      messageListener!({ type: 'openLanguageXml', name: 'Английский' });
      messageListener!({ type: 'copyLocalization', model: snap.model });
      await new Promise((r) => setImmediate(r));
      assert.ok(openedUris.includes(ws.catPath));
      assert.ok(openedUris.includes(ws.enPath));
      assert.ok(clipboardText.includes('Goods'));

      // Stale generation discarded
      messageListener!({ type: 'save', model: snap.model, filePath: ws.catPath, generation: gen + 99 });
      assert.strictEqual(posted.length, 0);

      // Valid save preserves unknown languages
      const saveWait = waitForNextSave();
      const editedModel = {
        ...snap.model,
        preserveUnknownLanguages: true,
        entries: snap.model.entries.map((e) => (
          e.key === 'Synonym'
            ? { ...e, values: [{ lang: 'ru', content: 'Товары UI' }, { lang: 'en', content: 'Goods UI' }] }
            : e
        )),
      };
      messageListener!({
        type: 'save',
        model: editedModel,
        filePath: ws.catPath,
        generation: gen,
      });
      const res = await saveWait;
      assert.strictEqual(res.ok, true);
      const savedXml = fs.readFileSync(ws.catPath, 'utf8');
      assert.ok(savedXml.includes('<v8:content>Товары UI</v8:content>'));
      assert.ok(savedXml.includes('<v8:content>Waren</v8:content>'), 'UI save must preserve unknown language de');

      provider.dispose();
    } finally {
      (vscode.window as any).createWebviewPanel = origCreatePanel;
      (vscode.commands as any).executeCommand = origExec;
      (vscode.env as unknown as Record<string, unknown>).clipboard = origClip;
      fs.rmSync(ws.root, { recursive: true, force: true });
    }
  });
});
