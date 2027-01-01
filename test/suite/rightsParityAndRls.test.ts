import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  CHILD_OBJECT_RIGHTS_MATRIX,
  RIGHTS_PARITY_MATRIX,
  RIGHTS_PARITY_MATRIX_VERSION,
  UNSUPPORTED_RIGHTS_FEATURES,
  resolveObjectRightsRule,
  verifyRegistryAgainstParityMatrix,
} from '../../src/rolesEditor/rightsParityMatrix';
import {
  inspectRlsWorkspaceContext,
  readRoleRightsWithDiagnostics,
  validateRestrictionTemplatesText,
  validateRightsXmlSemantics,
} from '../../src/rolesEditor/rlsSemanticValidator';
import { RightsValidator } from '../../src/rolesEditor/rightsValidator';
import { ConfigFormat } from '../../src/parsers/formatDetector';
import { planSetRoleRights } from '../../src/agent/agentRoleRights';
import { ConfigFormat as RoleConfigFormat, createEmptyObjectRights, type RoleModel } from '../../src/rolesEditor/models';

const RIGHTS_HEADER = `<?xml version="1.0" encoding="UTF-8"?>\r\n<Rights xmlns="http://v8.1c.ru/8.2/roles" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="Rights" version="2.20">\r\n\t<setForNewObjects>false</setForNewObjects>\r\n\t<setForAttributesByDefault>true</setForAttributesByDefault>\r\n\t<independentRightsOfChildObjects>false</independentRightsOfChildObjects>\r\n`;

function makeTempConfig(): { root: string; roleRightsPath: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rls-parity-'));
  fs.mkdirSync(path.join(root, 'SessionParameters'), { recursive: true });
  fs.mkdirSync(path.join(root, 'FunctionalOptions'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Catalogs'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Roles', 'Operator', 'Ext'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'Configuration.xml'),
    `<?xml version="1.0" encoding="UTF-8"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Configuration><Properties><Name>TestCfg</Name></Properties><ChildObjects><SessionParameter>ТекущийПользователь</SessionParameter><FunctionalOption>ИспользоватьRLS</FunctionalOption><Catalog>Товары</Catalog><Role>Operator</Role></ChildObjects></Configuration></MetaDataObject>`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(root, 'SessionParameters', 'ТекущийПользователь.xml'),
    `<?xml version="1.0" encoding="UTF-8"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><SessionParameter><Properties><Name>ТекущийПользователь</Name></Properties></SessionParameter></MetaDataObject>`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(root, 'FunctionalOptions', 'ИспользоватьRLS.xml'),
    `<?xml version="1.0" encoding="UTF-8"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><FunctionalOption><Properties><Name>ИспользоватьRLS</Name></Properties></FunctionalOption></MetaDataObject>`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(root, 'Catalogs', 'Товары.xml'),
    `<?xml version="1.0" encoding="UTF-8"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Catalog><Properties><Name>Товары</Name></Properties><ChildObjects/></Catalog></MetaDataObject>`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(root, 'Roles', 'Operator.xml'),
    `<?xml version="1.0" encoding="UTF-8"?><MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.20"><Role><Properties><Name>Operator</Name></Properties></Role></MetaDataObject>`,
    'utf8',
  );
  const roleRightsPath = path.join(root, 'Roles', 'Operator', 'Ext', 'Rights.xml');
  return { root, roleRightsPath };
}

suite('Role rights parity matrix & RLS semantic validator (Issue #28)', () => {
  test('parity matrix aligns 100% with roleRightsRegistry, UI projections, and covers root/configuration/child levels', () => {
    assert.strictEqual(RIGHTS_PARITY_MATRIX_VERSION, '2.20-8.3.27');
    const check = verifyRegistryAgainstParityMatrix();
    assert.deepStrictEqual(check.issues, [], `parity issues: ${check.issues.join('; ')}`);
    assert.strictEqual(check.ok, true);
    assert.ok(RIGHTS_PARITY_MATRIX.some((e) => e.level === 'configuration' && e.objectType === 'Configuration'));
    assert.ok(CHILD_OBJECT_RIGHTS_MATRIX.some((e) => e.childKind === 'TabularSection.Attribute'));
    assert.ok(CHILD_OBJECT_RIGHTS_MATRIX.some((e) => e.childKind === 'ExternalDataSource.Table'));
    assert.ok(UNSUPPORTED_RIGHTS_FEATURES.length >= 3);

    const cfgRule = resolveObjectRightsRule('TestCfg');
    assert.strictEqual(cfgRule?.level, 'configuration');
    assert.deepStrictEqual(cfgRule?.rlsRights, []);

    const cfgExplicit = resolveObjectRightsRule('Configuration.TestCfg');
    assert.strictEqual(cfgExplicit?.level, 'configuration');

    const catRule = resolveObjectRightsRule('Catalog.Товары');
    assert.strictEqual(catRule?.level, 'root');
    assert.ok(catRule?.rlsRights.includes('Read'));
    assert.ok(catRule?.allowedRights.includes('Read'));

    const attrRule = resolveObjectRightsRule('Catalog.Товары.Attribute.Ответственный');
    assert.strictEqual(attrRule?.level, 'child');
    assert.deepStrictEqual(attrRule?.allowedRights, ['View', 'Edit']);
    assert.deepStrictEqual(attrRule?.rlsRights, []);

    const tsAttrRule = resolveObjectRightsRule('Document.Заказ.TabularSection.Товары.Attribute.Цена');
    assert.strictEqual(tsAttrRule?.level, 'child');
    assert.deepStrictEqual(tsAttrRule?.allowedRights, ['View', 'Edit']);

    const cmdRule = resolveObjectRightsRule('DataProcessor.Tool.Command.Run');
    assert.strictEqual(cmdRule?.level, 'child');
    assert.deepStrictEqual(cmdRule?.allowedRights, ['View']);

    const edsTableRule = resolveObjectRightsRule('ExternalDataSource.Db.Table.Orders');
    assert.strictEqual(edsTableRule?.validationStatus, 'preserved-unvalidated');
  });

  test('validateRestrictionTemplatesText handles valid nested preprocessor, comments, variadic templates, and catches errors', () => {
    const valid = `
      <restrictionTemplate>
        <name>ПоОтветственному(Поле)</name>
        <condition>
          // Комментарий со словом #Если и "незакрытой кавычкой
          #Если &amp;ИспользоватьRLS #Тогда
            ГДЕ #Параметр(1) = &amp;ТекущийПользователь
          #ИначеЕсли ЛОЖЬ #Тогда
            ГДЕ ИСТИНА
          #Иначе
            ГДЕ ИСТИНА
          #КонецЕсли
        </condition>
      </restrictionTemplate>
      <restrictionTemplate>
        <name>ПоЗначениямРасширенный</name>
        <condition>ГДЕ (ЛОЖЬ ИЛИ ИСТИНА)</condition>
      </restrictionTemplate>
    `;
    const root = makeTempConfig();
    try {
      const ctx = inspectRlsWorkspaceContext(root.root);
      assert.ok(ctx.sessionParameters.has('ТекущийПользователь'));
      assert.ok(ctx.functionalOptions.has('ИспользоватьRLS'));
      assert.ok(ctx.knownObjects?.has('Catalog.Товары'));

      const okRes = validateRestrictionTemplatesText(valid, ctx);
      assert.deepStrictEqual(okRes.diagnostics.filter((d) => d.severity === 'error'), []);
      assert.strictEqual(okRes.templates.size, 2);
      assert.strictEqual(okRes.templates.get('поответственному')?.paramCount, 1);
      assert.strictEqual(okRes.templates.get('позначениямрасширенный')?.paramCount, null);

      // Empty is valid
      assert.strictEqual(validateRestrictionTemplatesText('   ').diagnostics.length, 0);

      // Malformed XML
      assert.ok(validateRestrictionTemplatesText('<restrictionTemplate><name>X').diagnostics.some((d) => d.code === 'MALFORMED_RLS_XML'));
      // Stray non-restrictionTemplate element
      assert.ok(validateRestrictionTemplatesText('<object><name>Catalog.A</name></object>').diagnostics.some((d) => d.code === 'UNEXPECTED_RLS_ELEMENT'));
      // Empty name & condition
      const emptyFields = validateRestrictionTemplatesText('<restrictionTemplate><name>  </name><condition> </condition></restrictionTemplate>');
      assert.ok(emptyFields.diagnostics.some((d) => d.code === 'EMPTY_TEMPLATE_NAME'));
      assert.ok(emptyFields.diagnostics.some((d) => d.code === 'EMPTY_RLS_CONDITION'));
      // Duplicate template & duplicate param
      const dup = validateRestrictionTemplatesText(`
        <restrictionTemplate><name>Tpl(А, а)</name><condition>ГДЕ ИСТИНА</condition></restrictionTemplate>
        <restrictionTemplate><name>tpl(X)</name><condition>ГДЕ ИСТИНА</condition></restrictionTemplate>
      `);
      assert.ok(dup.diagnostics.some((d) => d.code === 'DUPLICATE_TEMPLATE_PARAM'));
      assert.ok(dup.diagnostics.some((d) => d.code === 'DUPLICATE_TEMPLATE_NAME'));
      // Unbalanced preprocessor, missing #Тогда, unbalanced parens/quotes
      const badSyntax = validateRestrictionTemplatesText(`
        <restrictionTemplate><name>T1</name><condition>#Если ИСТИНА\nГДЕ (1 = 1</condition></restrictionTemplate>
        <restrictionTemplate><name>T2</name><condition>#Иначе\nГДЕ "unclosed</condition></restrictionTemplate>
      `);
      assert.ok(badSyntax.diagnostics.some((d) => d.code === 'MISSING_PREPROCESSOR_THEN'));
      assert.ok(badSyntax.diagnostics.some((d) => d.code === 'UNBALANCED_PREPROCESSOR'));
      assert.ok(badSyntax.diagnostics.some((d) => d.code === 'UNBALANCED_PARENTHESES'));
      assert.ok(badSyntax.diagnostics.some((d) => d.code === 'UNCLOSED_STRING_LITERAL'));
      // Unresolved &Param when workspace defines sessionParameters/functionalOptions
      const badParam = validateRestrictionTemplatesText(
        '<restrictionTemplate><name>T3</name><condition>ГДЕ X = &amp;НеизвестныйПараметр</condition></restrictionTemplate>',
        ctx,
      );
      assert.ok(badParam.diagnostics.some((d) => d.severity === 'error' && d.code === 'UNRESOLVED_RLS_PARAMETER'));
    } finally {
      fs.rmSync(root.root, { recursive: true, force: true });
    }
  });

  test('validateRightsXmlSemantics checks applicability, RLS eligibility, template refs/arity, and preserves unknown rights as warnings', () => {
    const ws = makeTempConfig();
    try {
      const ctx = inspectRlsWorkspaceContext(ws.root);
      const validXml = `${RIGHTS_HEADER}
\t<object>
\t\t<name>Catalog.Товары</name>
\t\t<right>
\t\t\t<name>Read</name>
\t\t\t<value>true</value>
\t\t\t<restrictionByCondition>
\t\t\t\t<condition>#ПоОтветственному("Ответственный") И Ответственный = &amp;ТекущийПользователь</condition>
\t\t\t</restrictionByCondition>
\t\t</right>
\t\t<right>
\t\t\t<name>FuturePlatformRight</name>
\t\t\t<value>true</value>
\t\t</right>
\t</object>
\t<object>
\t\t<name>ExternalDataSource.Db.Table.Orders</name>
\t\t<right><name>Read</name><value>true</value></right>
\t</object>
\t<restrictionTemplate>
\t\t<name>ПоОтветственному(Поле)</name>
\t\t<condition>ГДЕ #Параметр(1) = &amp;ТекущийПользователь</condition>
\t</restrictionTemplate>
</Rights>`;
      const ok = validateRightsXmlSemantics(validXml, ctx);
      assert.deepStrictEqual(ok.filter((d) => d.severity === 'error'), []);
      assert.ok(ok.some((d) => d.severity === 'warning' && d.code === 'UNKNOWN_RIGHT_PRESERVED' && d.rightName === 'FuturePlatformRight'));
      assert.ok(ok.some((d) => d.severity === 'warning' && d.code === 'UNVALIDATED_OBJECT_PRESERVED'));

      const badXml = `${RIGHTS_HEADER}
\t<object>
\t\t<name>Catalog.Товары</name>
\t\t<right><name>Posting</name><value>true</value></right>
\t\t<right>
\t\t\t<name>View</name><value>true</value>
\t\t\t<restrictionByCondition><condition>ГДЕ ИСТИНА</condition></restrictionByCondition>
\t\t</right>
\t\t<right>
\t\t\t<name>Read</name><value>true</value>
\t\t\t<restrictionByCondition><condition>#НетШаблона() И #ПоОтветственному(1, 2) И X = &amp;NoSuchParam</condition></restrictionByCondition>
\t\t</right>
\t</object>
\t<object>
\t\t<name>Catalog.Товары.Attribute.Ответственный</name>
\t\t<right><name>Update</name><value>true</value></right>
\t</object>
\t<restrictionTemplate>
\t\t<name>ПоОтветственному(Поле)</name>
\t\t<condition>ГДЕ ИСТИНА</condition>
\t</restrictionTemplate>
</Rights>`;
      const bad = validateRightsXmlSemantics(badXml, ctx);
      assert.ok(bad.some((d) => d.severity === 'error' && d.code === 'INAPPLICABLE_RIGHT' && d.rightName === 'Posting'));
      assert.ok(bad.some((d) => d.severity === 'error' && d.code === 'RLS_NOT_SUPPORTED_ON_RIGHT' && d.rightName === 'View'));
      assert.ok(bad.some((d) => d.severity === 'error' && d.code === 'UNDEFINED_RLS_TEMPLATE'));
      assert.ok(bad.some((d) => d.severity === 'error' && d.code === 'RLS_TEMPLATE_ARITY_MISMATCH'));
      assert.ok(bad.some((d) => d.severity === 'error' && d.code === 'UNRESOLVED_RLS_PARAMETER'));
      assert.ok(bad.some((d) => d.severity === 'error' && d.code === 'INAPPLICABLE_RIGHT' && d.objectName === 'Catalog.Товары.Attribute.Ответственный'));

      // Optional local UH real RLS check (skipped cleanly in CI when FormatSamples/uh absent)
      for (const rel of [
        'FormatSamples/uh/Roles/БазовыеПраваБИД/Ext/Rights.xml',
        'FormatSamples/uh/Roles/АдминистраторЦЗ/Ext/Rights.xml',
      ]) {
        const full = path.resolve(rel);
        if (fs.existsSync(full)) {
          const uhDiags = validateRightsXmlSemantics(fs.readFileSync(full, 'utf8'));
          assert.deepStrictEqual(
            uhDiags.filter((d) => d.severity === 'error' && d.code === 'MALFORMED_RLS_XML'),
            [],
            `unexpected malformed XML in ${rel}`,
          );
        }
      }
    } finally {
      fs.rmSync(ws.root, { recursive: true, force: true });
    }
  });

  test('RightsValidator and planSetRoleRights reject invalid rights/RLS before writing to disk', async () => {
    const ws = makeTempConfig();
    try {
      const ctx = inspectRlsWorkspaceContext(ws.root);
      const model: RoleModel = {
        name: 'Operator',
        filePath: ws.roleRightsPath,
        rights: {
          'Catalog.Товары': { ...createEmptyObjectRights(), read: true, posting: true },
        },
        restrictionTemplatesText: '<restrictionTemplate><name>Broken</name><condition>#Если ИСТИНА #Тогда ГДЕ ИСТИНА</condition></restrictionTemplate>',
        metadata: { format: RoleConfigFormat.Designer, version: '2.20', lastModified: new Date() },
      };
      const res = new RightsValidator().validateRights(model, { workspaceContext: ctx });
      assert.strictEqual(res.isValid, false);
      assert.ok(res.errors.some((e) => e.includes('Posting')));
      assert.ok(res.errors.some((e) => e.includes('Broken') || e.includes('#Если') || e.includes('#КонецЕсли')));

      // Corrupt existing Rights.xml with invalid RLS template — planSetRoleRights must fail closed without writing
      const badExisting = `${RIGHTS_HEADER}\t<object><name>Catalog.Товары</name><right><name>Read</name><value>true</value><restrictionByCondition><condition>#MissingTpl()</condition></restrictionByCondition></right></object>\r\n</Rights>`;
      fs.writeFileSync(ws.roleRightsPath, badExisting, 'utf8');
      await assert.rejects(
        () => planSetRoleRights(ws.root, ConfigFormat.Designer, { roleName: 'Operator', objects: ['Catalog.Товары: @view'] }),
        /MissingTpl|шаблон|RLS/i,
      );
      assert.strictEqual(fs.readFileSync(ws.roleRightsPath, 'utf8'), badExisting);

      // readRoleRightsWithDiagnostics exposes matrix version + RLS diagnostics for cdt_object_model_get
      const inspected = readRoleRightsWithDiagnostics(ws.root, 'Operator');
      assert.strictEqual(inspected.exists, true);
      assert.strictEqual(inspected.matrixVersion, RIGHTS_PARITY_MATRIX_VERSION);
      assert.ok(inspected.diagnostics.some((d) => d.code === 'UNDEFINED_RLS_TEMPLATE'));
    } finally {
      fs.rmSync(ws.root, { recursive: true, force: true });
    }
  });
});
