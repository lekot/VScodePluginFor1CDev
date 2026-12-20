#!/usr/bin/env node
'use strict';

const assert = require('assert');
const { createHash, randomUUID } = require('crypto');
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const REPOSITORY_ROOT = path.resolve(__dirname, '..');
const SUITE_REPORTS = path.join(REPOSITORY_ROOT, 'suite-reports');
const TEMP_PREFIX = '.tmp-native-stage3-';
const OWNERSHIP_MARKER = '.1cviewer-native-stage3-owned.json';
const IBCMD_PATH = process.env.IBCMD_PATH?.trim()
  || 'C:\\Program Files\\1cv8\\8.3.27.1859\\bin\\ibcmd.exe';
const NATIVE_BASE_FIXTURE = path.join(
  REPOSITORY_ROOT,
  'test',
  'fixtures',
  'compareMerge',
  'extensions',
  'native-2.20',
  'managed-form-base',
);
const REPORT_PATH = path.join(SUITE_REPORTS, 'stage3-cfe-native-last.json');
const EXTENSION_NAME = 'Stage3NativeExt';
const EXTENSION_PREFIX = 'S3_';
const COMMAND_TIMEOUT_MS = 8 * 60 * 1000;
const MAX_LOG_CHARS = 4000;

const XML_NAMESPACES = 'xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:app="http://v8.1c.ru/8.2/managed-application/core" xmlns:cfg="http://v8.1c.ru/8.1/data/enterprise/current-config" xmlns:cmi="http://v8.1c.ru/8.2/managed-application/cmi" xmlns:ent="http://v8.1c.ru/8.1/data/enterprise" xmlns:lf="http://v8.1c.ru/8.2/managed-application/logform" xmlns:style="http://v8.1c.ru/8.1/data/ui/style" xmlns:sys="http://v8.1c.ru/8.1/data/ui/fonts/system" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:v8ui="http://v8.1c.ru/8.1/data/ui" xmlns:web="http://v8.1c.ru/8.1/data/ui/colors/web" xmlns:win="http://v8.1c.ru/8.1/data/ui/colors/windows" xmlns:xen="http://v8.1c.ru/8.3/xcf/enums" xmlns:xpr="http://v8.1c.ru/8.3/xcf/predef" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="2.20"';
const LOGFORM_NAMESPACES = 'xmlns="http://v8.1c.ru/8.3/xcf/logform" xmlns:app="http://v8.1c.ru/8.2/managed-application/core" xmlns:cfg="http://v8.1c.ru/8.1/data/enterprise/current-config" xmlns:dcscor="http://v8.1c.ru/8.1/data-composition-system/core" xmlns:dcssch="http://v8.1c.ru/8.1/data-composition-system/schema" xmlns:dcsset="http://v8.1c.ru/8.1/data-composition-system/settings" xmlns:ent="http://v8.1c.ru/8.1/data/enterprise" xmlns:lf="http://v8.1c.ru/8.2/managed-application/logform" xmlns:style="http://v8.1c.ru/8.1/data/ui/style" xmlns:sys="http://v8.1c.ru/8.1/data/ui/fonts/system" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:v8ui="http://v8.1c.ru/8.1/data/ui" xmlns:web="http://v8.1c.ru/8.1/data/ui/colors/web" xmlns:win="http://v8.1c.ru/8.1/data/ui/colors/windows" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="2.20"';

const BASE_CATALOG_UUID = 'c39f6b2f-c005-4039-9d58-fe4565807e54';
const BASE_CATALOG_NAME = 'Справочник55';
const BASE_FORM_UUID = '743fd883-fc92-4cb6-b8c6-55ab3d3ccf42';
const BASE_FORM_NAME = 'Matrix_858451263b1b_a1_mo2z8b69_1b';
const BASE_MODULE_UUID = 'd1030f9a-d305-4ce8-ba1a-bceab34fb00a';
const BASE_MODULE_NAME = 'тестМодуль';

const OWN_CATALOG_UUID = 'a1000000-1111-4111-8111-000000000001';
const OWN_COMMAND_UUID = 'a1000000-1111-4111-8111-000000000002';

async function main() {
  const run = {
    startedAt: new Date().toISOString(),
    status: 'running',
    stage: 'init',
    commands: [],
    assertions: {},
    cleanup: 'pending',
  };
  let failure;
  let workspace;

  try {
    workspace = createOwnedWorkspace();
    validateOwnedWorkspace(workspace);
    run.sourceFixtureSha256Before = hashDirectory(NATIVE_BASE_FIXTURE);
    await runStage3NativeAcceptance(workspace, run);
    run.stage = 'complete';
    run.status = 'passed';
  } catch (error) {
    failure = error;
    run.status = 'failed';
    run.error = error instanceof Error ? `${error.message}\n${error.stack}` : String(error);
  } finally {
    if (run.sourceFixtureSha256Before) {
      try {
        run.sourceFixtureSha256After = hashDirectory(NATIVE_BASE_FIXTURE);
        if (run.sourceFixtureSha256After !== run.sourceFixtureSha256Before) {
          throw new Error('The native acceptance run modified the checked-in managed-form-base fixture.');
        }
      } catch (error) {
        failure ??= error;
        run.status = 'failed';
        run.fixtureIntegrityError = error instanceof Error ? error.message : String(error);
      }
    }
    try {
      if (workspace) {
        cleanupOwnedWorkspace(workspace);
      }
      run.cleanup = 'removed';
    } catch (error) {
      run.cleanup = 'failed';
      run.cleanupError = error instanceof Error ? error.message : String(error);
      failure ??= error;
      run.status = 'failed';
    }
    run.finishedAt = new Date().toISOString();
    writeRunReport(run);
  }

  process.stdout.write(`${JSON.stringify(run, null, 2)}\n`);
  if (failure) {
    process.exitCode = 1;
  }
}

async function runStage3NativeAcceptance(workspace, run) {
  requireFile(IBCMD_PATH, 'ibcmd 8.3.27');
  const version = runIbcmdCommand(run, 'Read ibcmd version', ['--version']);
  run.ibcmdVersion = version.log.stdout.trim();
  if (!run.ibcmdVersion.includes('8.3.27.')) {
    throw new Error(`Expected ibcmd 8.3.27, got: ${run.ibcmdVersion || '(empty)'}`);
  }

  const root = workspace.workspace;
  const dbPath = path.join(root, 'db');
  const dataPath = path.join(root, 'data');
  const preparedBase = path.join(root, 'prepared-base');
  const canonicalBase = path.join(root, 'canonical-base');
  const targetCfe = path.join(root, 'target-cfe');
  const sourceCfe = path.join(root, 'source-cfe');
  const exportedCfe = path.join(root, 'exported-cfe');
  const backupRoot = path.join(root, 'backups');
  for (const dir of [dbPath, dataPath, canonicalBase, exportedCfe, backupRoot]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  // 1. Copy managed-form-base into temp dir and put a real method body in тестМодуль for C&V proof.
  run.stage = 'prepare-base-cf';
  fs.cpSync(NATIVE_BASE_FIXTURE, preparedBase, { recursive: true, errorOnExist: true });
  const baseModulePath = path.join(preparedBase, 'CommonModules', BASE_MODULE_NAME, 'Ext', 'Module.bsl');
  writeUtf8BomCrlf(baseModulePath, [
    'Процедура T336_BaseHook() Экспорт',
    '\tЗначение = 1;',
    '\tВозврат;',
    'КонецПроцедуры',
    '',
  ].join('\r\n'));

  runIbcmdCommand(run, 'Create infobase from prepared base CF', [
    'infobase', 'create',
    `--db-path=${dbPath}`, `--data=${dataPath}`,
    '--create-database', `--import=${preparedBase}`,
  ]);
  runIbcmdCommand(run, 'Check base CF', [
    'infobase', 'config', 'check',
    `--db-path=${dbPath}`, `--data=${dataPath}`,
  ]);
  runIbcmdCommand(run, 'Apply base CF', [
    'infobase', 'config', 'apply',
    `--db-path=${dbPath}`, `--data=${dataPath}`,
    '--force',
  ]);
  runIbcmdCommand(run, 'Export canonical base CF', [
    'infobase', 'config', 'export',
    `--db-path=${dbPath}`, `--data=${dataPath}`,
    canonicalBase,
  ]);

  // 2. Create the target & source CFE extensions anchored to the canonical base CF.
  run.stage = 'prepare-cfes';
  const ids = {
    targetConfigUuid: randomUUID(),
    sourceConfigUuid: randomUUID(),
    targetCatalogUuid: randomUUID(),
    sourceCatalogUuid: randomUUID(),
    targetFormUuid: randomUUID(),
    sourceFormUuid: randomUUID(),
    targetModuleUuid: randomUUID(),
    sourceModuleUuid: randomUUID(),
    ownCatalogTypeIds: makeCatalogGeneratedTypes(),
    ownCommandUuid: OWN_COMMAND_UUID,
  };
  run.extensionIds = {
    targetCatalogUuid: ids.targetCatalogUuid,
    sourceCatalogUuid: ids.sourceCatalogUuid,
    targetFormUuid: ids.targetFormUuid,
    sourceFormUuid: ids.sourceFormUuid,
    targetModuleUuid: ids.targetModuleUuid,
    sourceModuleUuid: ids.sourceModuleUuid,
    ownCatalogUuid: OWN_CATALOG_UUID,
    ownCommandUuid: OWN_COMMAND_UUID,
  };

  buildCfeVariant({
    rootPath: targetCfe,
    canonicalBase,
    variant: 'target',
    configUuid: ids.targetConfigUuid,
    adoptedCatalogUuid: ids.targetCatalogUuid,
    adoptedFormUuid: ids.targetFormUuid,
    adoptedModuleUuid: ids.targetModuleUuid,
    ownCatalogTypeIds: ids.ownCatalogTypeIds,
  });
  buildCfeVariant({
    rootPath: sourceCfe,
    canonicalBase,
    variant: 'source',
    configUuid: ids.sourceConfigUuid,
    adoptedCatalogUuid: ids.sourceCatalogUuid,
    adoptedFormUuid: ids.sourceFormUuid,
    adoptedModuleUuid: ids.sourceModuleUuid,
    ownCatalogTypeIds: ids.ownCatalogTypeIds,
  });

  // 3. Import, check, and apply unmerged target-cfe in ibcmd to prove the fixture itself is 100% platform-valid.
  run.stage = 'validate-unmerged-target-cfe';
  runIbcmdCommand(run, 'Create extension in infobase', [
    'extension', 'create',
    `--db-path=${dbPath}`, `--data=${dataPath}`,
    `--name=${EXTENSION_NAME}`,
    `--name-prefix=${EXTENSION_PREFIX}`,
    '--purpose=customization',
  ]);
  runIbcmdCommand(run, 'Import unmerged target CFE', [
    'infobase', 'config', 'import',
    `--db-path=${dbPath}`, `--data=${dataPath}`,
    `--extension=${EXTENSION_NAME}`,
    targetCfe,
  ]);
  runIbcmdCommand(run, 'Check unmerged target CFE', [
    'infobase', 'config', 'check',
    `--db-path=${dbPath}`, `--data=${dataPath}`,
    `--extension=${EXTENSION_NAME}`,
  ]);
  runIbcmdCommand(run, 'Apply unmerged target CFE', [
    'infobase', 'config', 'apply',
    `--db-path=${dbPath}`, `--data=${dataPath}`,
    `--extension=${EXTENSION_NAME}`,
    '--force',
  ]);

  const sourceHashBefore = hashDirectory(sourceCfe);
  const baseHashBefore = hashDirectory(canonicalBase);

  // 4. Compile private compare runtime and run public compare → preview → approve → execute.
  run.stage = 'compile-runtime';
  const buildRoot = compileNativeMergeRuntime(root, run);

  run.stage = 'public-compare-and-merge';
  const mergeSummary = await executeStage3Merge({
    buildRoot,
    targetCfe,
    sourceCfe,
    canonicalBase,
    backupRoot,
  });
  run.mergeSummary = mergeSummary;

  assert.strictEqual(hashDirectory(sourceCfe), sourceHashBefore, 'Source CFE must remain byte-unchanged after merge.');
  assert.strictEqual(hashDirectory(canonicalBase), baseHashBefore, 'Canonical base CF must remain byte-unchanged after merge.');

  // 5. Import, check, apply, and re-export the merged target-cfe in ibcmd.
  run.stage = 'validate-merged-target-cfe';
  runIbcmdCommand(run, 'Import merged target CFE', [
    'infobase', 'config', 'import',
    `--db-path=${dbPath}`, `--data=${dataPath}`,
    `--extension=${EXTENSION_NAME}`,
    targetCfe,
  ]);
  runIbcmdCommand(run, 'Check merged target CFE', [
    'infobase', 'config', 'check',
    `--db-path=${dbPath}`, `--data=${dataPath}`,
    `--extension=${EXTENSION_NAME}`,
  ]);
  runIbcmdCommand(run, 'Apply merged target CFE', [
    'infobase', 'config', 'apply',
    `--db-path=${dbPath}`, `--data=${dataPath}`,
    `--extension=${EXTENSION_NAME}`,
    '--force',
  ]);
  runIbcmdCommand(run, 'Export merged target CFE', [
    'infobase', 'config', 'export',
    `--db-path=${dbPath}`, `--data=${dataPath}`,
    `--extension=${EXTENSION_NAME}`,
    exportedCfe,
  ]);

  // 6. Verify exported artifacts.
  run.stage = 'verify-export';
  const cmdModulePath = path.join(exportedCfe, 'Catalogs', 'S3_Items', 'Commands', 'S3_Print', 'Ext', 'CommandModule.bsl');
  const catalogDescPath = path.join(exportedCfe, 'Catalogs', 'S3_Items.xml');
  const formModulePath = path.join(exportedCfe, 'Catalogs', BASE_CATALOG_NAME, 'Forms', BASE_FORM_NAME, 'Ext', 'Form', 'Module.bsl');
  const formXmlPath = path.join(exportedCfe, 'Catalogs', BASE_CATALOG_NAME, 'Forms', BASE_FORM_NAME, 'Ext', 'Form.xml');
  const formDescPath = path.join(exportedCfe, 'Catalogs', BASE_CATALOG_NAME, 'Forms', `${BASE_FORM_NAME}.xml`);
  const cvModulePath = path.join(exportedCfe, 'CommonModules', BASE_MODULE_NAME, 'Ext', 'Module.bsl');
  const cvDescPath = path.join(exportedCfe, 'CommonModules', `${BASE_MODULE_NAME}.xml`);

  const cmdModuleText = fs.readFileSync(cmdModulePath, 'utf8');
  assert.match(cmdModuleText, /S3_TargetOnly/u, 'Exported nested CommandModule must retain S3_TargetOnly.');
  assert.match(cmdModuleText, /S3_SourceAdded/u, 'Exported nested CommandModule must contain S3_SourceAdded.');
  const exportedCatalogDesc = fs.readFileSync(catalogDescPath, 'utf8');
  assert.match(exportedCatalogDesc, new RegExp(OWN_CATALOG_UUID, 'iu'), 'Own Catalog UUID preserved.');
  assert.match(exportedCatalogDesc, new RegExp(OWN_COMMAND_UUID, 'iu'), 'Own inline Command UUID preserved.');
  run.assertions.nestedCommand = true;

  const formModuleText = fs.readFileSync(formModulePath, 'utf8');
  const formXmlText = fs.readFileSync(formXmlPath, 'utf8');
  const formDescText = fs.readFileSync(formDescPath, 'utf8');
  assert.match(formModuleText, /FormTargetOnly/u, 'Exported borrowed Form Module.bsl must retain FormTargetOnly.');
  assert.match(formModuleText, /FormSourceAdded/u, 'Exported borrowed Form Module.bsl must contain FormSourceAdded.');
  assert.match(formXmlText, /<BaseForm\b/u, 'Exported borrowed Form.xml must retain BaseForm snapshot.');
  assert.match(formDescText, new RegExp(ids.targetFormUuid, 'iu'), 'Borrowed Form local UUID preserved.');
  assert.match(formDescText, new RegExp(BASE_FORM_UUID, 'iu'), 'Borrowed Form base anchor preserved.');
  run.assertions.borrowedFormBsl = true;

  const cvModuleText = fs.readFileSync(cvModulePath, 'utf8');
  const cvDescText = fs.readFileSync(cvDescPath, 'utf8');
  assert.match(cvModuleText, /Значение = 3;/u, 'Exported C&V module must contain incoming Значение = 3;.');
  assert.doesNotMatch(cvModuleText, /Значение = 2;/u, 'Exported C&V module must not retain replaced Значение = 2;.');
  assert.match(cvModuleText, /CvTargetOnly/u, 'Exported C&V module must retain CvTargetOnly.');
  assert.match(cvDescText, new RegExp(ids.targetModuleUuid, 'iu'), 'Borrowed CommonModule local UUID preserved.');
  assert.match(cvDescText, new RegExp(BASE_MODULE_UUID, 'iu'), 'Borrowed CommonModule base anchor preserved.');
  assert.match(cvDescText, /<xr:Property>Module<\/xr:Property>\s*<xr:State>Extended<\/xr:State>/u, 'Extended PropertyState preserved.');
  run.assertions.changeAndValidate = true;
}

function buildCfeVariant({
  rootPath,
  canonicalBase,
  variant,
  configUuid,
  adoptedCatalogUuid,
  adoptedFormUuid,
  adoptedModuleUuid,
  ownCatalogTypeIds,
}) {
  fs.mkdirSync(rootPath, { recursive: true });
  const baseCatalogXml = fs.readFileSync(path.join(canonicalBase, 'Catalogs', `${BASE_CATALOG_NAME}.xml`), 'utf8');
  const baseCatalogInternalInfo = extractTagBlock(baseCatalogXml, 'InternalInfo');
  const baseFormXml = fs.readFileSync(path.join(canonicalBase, 'Catalogs', BASE_CATALOG_NAME, 'Forms', `${BASE_FORM_NAME}`, 'Ext', 'Form.xml'), 'utf8');
  const baseFormInner = baseFormXml
    .replace(/^\uFEFF/u, '')
    .replace(/^<\?xml[^>]*\?>\s*/u, '')
    .replace(/^<Form[^>]*>/u, '')
    .replace(/<\/Form>\s*$/u, '')
    .trim();

  writeUtf8BomCrlf(path.join(rootPath, 'Configuration.xml'), [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<MetaDataObject ${XML_NAMESPACES}>`,
    `\t<Configuration uuid="${configUuid}">`,
    '\t\t<InternalInfo>',
    ...['9cd510cd-abfc-11d4-9434-004095e12fc7', '9fcd25a0-4822-11d4-9414-008048da11f9', 'e3687481-0a87-462c-a166-9f34594f9bba', '9de14907-ec23-4a07-96f0-85521cb6b53b', '51f2d5d8-ea4d-4064-8892-82951750031e', 'e68182ea-4237-4383-967f-90c1e3370bc7', 'fb282519-d103-4dd3-bc12-cb271d631dfc'].flatMap((classId) => [
      '\t\t\t<xr:ContainedObject>',
      `\t\t\t\t<xr:ClassId>${classId}</xr:ClassId>`,
      `\t\t\t\t<xr:ObjectId>${randomUUID()}</xr:ObjectId>`,
      '\t\t\t</xr:ContainedObject>',
    ]),
    '\t\t</InternalInfo>',
    '\t\t<Properties>',
    '\t\t\t<ObjectBelonging>Adopted</ObjectBelonging>',
    `\t\t\t<Name>${EXTENSION_NAME}</Name>`,
    '\t\t\t<Synonym/>',
    '\t\t\t<Comment/>',
    '\t\t\t<ConfigurationExtensionPurpose>Customization</ConfigurationExtensionPurpose>',
    '\t\t\t<KeepMappingToExtendedConfigurationObjectsByIDs>true</KeepMappingToExtendedConfigurationObjectsByIDs>',
    `\t\t\t<NamePrefix>${EXTENSION_PREFIX}</NamePrefix>`,
    '\t\t\t<ConfigurationExtensionCompatibilityMode>Version8_3_27</ConfigurationExtensionCompatibilityMode>',
    '\t\t\t<ScriptVariant>Russian</ScriptVariant>',
    '\t\t\t<Vendor/>',
    '\t\t\t<Version/>',
    '\t\t\t<BriefInformation/>',
    '\t\t\t<DetailedInformation/>',
    '\t\t\t<Copyright/>',
    '\t\t\t<VendorInformationAddress/>',
    '\t\t\t<ConfigurationInformationAddress/>',
    '\t\t</Properties>',
    '\t\t<ChildObjects>',
    `\t\t\t<CommonModule>${BASE_MODULE_NAME}</CommonModule>`,
    `\t\t\t<Catalog>${BASE_CATALOG_NAME}</Catalog>`,
    '\t\t\t<Catalog>S3_Items</Catalog>',
    '\t\t</ChildObjects>',
    '\t</Configuration>',
    '</MetaDataObject>',
    '',
  ].join('\r\n'));

  // Scenario A: Own Catalog S3_Items with own nested Command S3_Print
  writeUtf8BomCrlf(path.join(rootPath, 'Catalogs', 'S3_Items.xml'), [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<MetaDataObject ${XML_NAMESPACES}>`,
    `\t<Catalog uuid="${OWN_CATALOG_UUID}">`,
    '\t\t<InternalInfo>',
    ...ownCatalogTypeIds.flatMap((gt) => [
      `\t\t\t<xr:GeneratedType name="${gt.name}" category="${gt.category}">`,
      `\t\t\t\t<xr:TypeId>${gt.typeId}</xr:TypeId>`,
      `\t\t\t\t<xr:ValueId>${gt.valueId}</xr:ValueId>`,
      '\t\t\t</xr:GeneratedType>',
    ]),
    '\t\t</InternalInfo>',
    '\t\t<Properties>',
    '\t\t\t<Name>S3_Items</Name>',
    '\t\t\t<Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>S3_Items</v8:content></v8:item></Synonym>',
    '\t\t\t<Comment/>',
    '\t\t\t<Hierarchical>false</Hierarchical>',
    '\t\t\t<HierarchyType>HierarchyFoldersAndItems</HierarchyType>',
    '\t\t\t<LimitLevelCount>false</LimitLevelCount>',
    '\t\t\t<LevelCount>2</LevelCount>',
    '\t\t\t<FoldersOnTop>true</FoldersOnTop>',
    '\t\t\t<UseStandardCommands>true</UseStandardCommands>',
    '\t\t\t<Owners/>',
    '\t\t\t<SubordinationUse>ToItems</SubordinationUse>',
    '\t\t\t<CodeLength>9</CodeLength>',
    '\t\t\t<DescriptionLength>25</DescriptionLength>',
    '\t\t\t<CodeType>String</CodeType>',
    '\t\t\t<CodeAllowedLength>Variable</CodeAllowedLength>',
    '\t\t\t<CodeSeries>WholeCatalog</CodeSeries>',
    '\t\t\t<CheckUnique>true</CheckUnique>',
    '\t\t\t<Autonumbering>true</Autonumbering>',
    '\t\t\t<DefaultPresentation>AsDescription</DefaultPresentation>',
    '\t\t\t<Characteristics/>',
    '\t\t\t<PredefinedDataUpdate>Auto</PredefinedDataUpdate>',
    '\t\t\t<EditType>InDialog</EditType>',
    '\t\t\t<QuickChoice>false</QuickChoice>',
    '\t\t\t<ChoiceMode>BothWays</ChoiceMode>',
    '\t\t\t<InputByString><xr:Field>Catalog.S3_Items.StandardAttribute.Description</xr:Field><xr:Field>Catalog.S3_Items.StandardAttribute.Code</xr:Field></InputByString>',
    '\t\t\t<SearchStringModeOnInputByString>Begin</SearchStringModeOnInputByString>',
    '\t\t\t<FullTextSearchOnInputByString>DontUse</FullTextSearchOnInputByString>',
    '\t\t\t<ChoiceDataGetModeOnInputByString>Directly</ChoiceDataGetModeOnInputByString>',
    '\t\t\t<DefaultObjectForm/>',
    '\t\t\t<DefaultFolderForm/>',
    '\t\t\t<DefaultListForm/>',
    '\t\t\t<DefaultChoiceForm/>',
    '\t\t\t<DefaultFolderChoiceForm/>',
    '\t\t\t<AuxiliaryObjectForm/>',
    '\t\t\t<AuxiliaryFolderForm/>',
    '\t\t\t<AuxiliaryListForm/>',
    '\t\t\t<AuxiliaryChoiceForm/>',
    '\t\t\t<AuxiliaryFolderChoiceForm/>',
    '\t\t\t<IncludeHelpInContents>false</IncludeHelpInContents>',
    '\t\t\t<BasedOn/>',
    '\t\t\t<DataLockFields/>',
    '\t\t\t<DataLockControlMode>Managed</DataLockControlMode>',
    '\t\t\t<FullTextSearch>Use</FullTextSearch>',
    '\t\t\t<ObjectPresentation/>',
    '\t\t\t<ExtendedObjectPresentation/>',
    '\t\t\t<ListPresentation/>',
    '\t\t\t<ExtendedListPresentation/>',
    '\t\t\t<Explanation/>',
    '\t\t\t<CreateOnInput>Use</CreateOnInput>',
    '\t\t\t<ChoiceHistoryOnInput>Auto</ChoiceHistoryOnInput>',
    '\t\t\t<DataHistory>DontUse</DataHistory>',
    '\t\t\t<UpdateDataHistoryImmediatelyAfterWrite>false</UpdateDataHistoryImmediatelyAfterWrite>',
    '\t\t\t<ExecuteAfterWriteDataHistoryVersionProcessing>false</ExecuteAfterWriteDataHistoryVersionProcessing>',
    '\t\t</Properties>',
    '\t\t<ChildObjects>',
    `\t\t\t<Command uuid="${OWN_COMMAND_UUID}">`,
    '\t\t\t\t<Properties>',
    '\t\t\t\t\t<Name>S3_Print</Name>',
    '\t\t\t\t\t<Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>S3_Print</v8:content></v8:item></Synonym>',
    '\t\t\t\t\t<Comment/>',
    '\t\t\t\t\t<Group>ActionsPanelTools</Group>',
    '\t\t\t\t\t<CommandParameterType/>',
    '\t\t\t\t\t<ParameterUseMode>Single</ParameterUseMode>',
    '\t\t\t\t\t<ModifiesData>false</ModifiesData>',
    '\t\t\t\t\t<Representation>Auto</Representation>',
    '\t\t\t\t\t<ToolTip/>',
    '\t\t\t\t\t<Picture/>',
    '\t\t\t\t\t<Shortcut/>',
    '\t\t\t\t\t<OnMainServerUnavalableBehavior>Auto</OnMainServerUnavalableBehavior>',
    '\t\t\t\t</Properties>',
    '\t\t\t</Command>',
    '\t\t</ChildObjects>',
    '\t</Catalog>',
    '</MetaDataObject>',
    '',
  ].join('\r\n'));

  const cmdModuleLines = [
    '&НаКлиенте',
    'Процедура ОбработкаКоманды(ПараметрКоманды, ПараметрыВыполненияКоманды)',
    '\tS3_TargetOnly();',
    'КонецПроцедуры',
    '',
    '&НаКлиенте',
    'Процедура S3_TargetOnly()',
    '\tА = 1;',
    'КонецПроцедуры',
  ];
  if (variant === 'source') {
    cmdModuleLines.push(
      '',
      '&НаКлиенте',
      'Процедура S3_SourceAdded()',
      '\tБ = 2;',
      'КонецПроцедуры',
    );
  }
  writeUtf8BomCrlf(path.join(rootPath, 'Catalogs', 'S3_Items', 'Commands', 'S3_Print', 'Ext', 'CommandModule.bsl'), `${cmdModuleLines.join('\r\n')}\r\n`);

  // Scenario B: Borrowed Catalog Справочник55 + borrowed Form with BaseForm + Form/Module.bsl
  writeUtf8BomCrlf(path.join(rootPath, 'Catalogs', `${BASE_CATALOG_NAME}.xml`), [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<MetaDataObject ${XML_NAMESPACES}>`,
    `\t<Catalog uuid="${adoptedCatalogUuid}">`,
    `\t\t${baseCatalogInternalInfo}`,
    '\t\t<Properties>',
    '\t\t\t<ObjectBelonging>Adopted</ObjectBelonging>',
    `\t\t\t<Name>${BASE_CATALOG_NAME}</Name>`,
    '\t\t\t<Comment/>',
    `\t\t\t<ExtendedConfigurationObject>${BASE_CATALOG_UUID}</ExtendedConfigurationObject>`,
    '\t\t</Properties>',
    '\t\t<ChildObjects>',
    `\t\t\t<Form>${BASE_FORM_NAME}</Form>`,
    '\t\t</ChildObjects>',
    '\t</Catalog>',
    '</MetaDataObject>',
    '',
  ].join('\r\n'));

  writeUtf8BomCrlf(path.join(rootPath, 'Catalogs', BASE_CATALOG_NAME, 'Forms', `${BASE_FORM_NAME}.xml`), [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<MetaDataObject ${XML_NAMESPACES}>`,
    `\t<Form uuid="${adoptedFormUuid}">`,
    '\t\t<Properties>',
    '\t\t\t<ObjectBelonging>Adopted</ObjectBelonging>',
    `\t\t\t<Name>${BASE_FORM_NAME}</Name>`,
    '\t\t\t<Comment/>',
    `\t\t\t<ExtendedConfigurationObject>${BASE_FORM_UUID}</ExtendedConfigurationObject>`,
    '\t\t\t<FormType>Managed</FormType>',
    '\t\t</Properties>',
    '\t</Form>',
    '</MetaDataObject>',
    '',
  ].join('\r\n'));

  writeUtf8BomCrlf(path.join(rootPath, 'Catalogs', BASE_CATALOG_NAME, 'Forms', BASE_FORM_NAME, 'Ext', 'Form.xml'), [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<Form ${LOGFORM_NAMESPACES}>`,
    baseFormInner,
    '\t<BaseForm version="2.20">',
    baseFormInner,
    '\t</BaseForm>',
    '</Form>',
    '',
  ].join('\r\n'));

  const formModuleLines = [
    '&НаКлиенте',
    'Процедура FormTargetOnly()',
    '\tЗначение = 1;',
    'КонецПроцедуры',
  ];
  if (variant === 'source') {
    formModuleLines.push(
      '',
      '&НаКлиенте',
      'Процедура FormSourceAdded()',
      '\tЗначение = 2;',
      'КонецПроцедуры',
    );
  }
  writeUtf8BomCrlf(path.join(rootPath, 'Catalogs', BASE_CATALOG_NAME, 'Forms', BASE_FORM_NAME, 'Ext', 'Form', 'Module.bsl'), `${formModuleLines.join('\r\n')}\r\n`);

  // Scenario C: Borrowed CommonModule тестМодуль with Extended PropertyState + proved ИзменениеИКонтроль
  writeUtf8BomCrlf(path.join(rootPath, 'CommonModules', `${BASE_MODULE_NAME}.xml`), [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<MetaDataObject ${XML_NAMESPACES}>`,
    `\t<CommonModule uuid="${adoptedModuleUuid}">`,
    '\t\t<InternalInfo>',
    '\t\t\t<xr:PropertyState>',
    '\t\t\t\t<xr:Property>Module</xr:Property>',
    '\t\t\t\t<xr:State>Extended</xr:State>',
    '\t\t\t</xr:PropertyState>',
    '\t\t</InternalInfo>',
    '\t\t<Properties>',
    '\t\t\t<ObjectBelonging>Adopted</ObjectBelonging>',
    `\t\t\t<Name>${BASE_MODULE_NAME}</Name>`,
    '\t\t\t<Comment/>',
    `\t\t\t<ExtendedConfigurationObject>${BASE_MODULE_UUID}</ExtendedConfigurationObject>`,
    '\t\t\t<Global>false</Global>',
    '\t\t\t<ClientManagedApplication>true</ClientManagedApplication>',
    '\t\t\t<Server>true</Server>',
    '\t\t\t<ExternalConnection>true</ExternalConnection>',
    '\t\t\t<ClientOrdinaryApplication>true</ClientOrdinaryApplication>',
    '\t\t\t<ServerCall>true</ServerCall>',
    '\t\t</Properties>',
    '\t</CommonModule>',
    '</MetaDataObject>',
    '',
  ].join('\r\n'));

  const cvLines = [
    '&ИзменениеИКонтроль("T336_BaseHook")',
    'Процедура S3_T336_BaseHook() Экспорт',
    '#Удаление',
    '\tЗначение = 1;',
    '#КонецУдаления',
    '#Вставка',
    variant === 'source' ? '\tЗначение = 3;' : '\tЗначение = 2;',
    '#КонецВставки',
    '\tВозврат;',
    'КонецПроцедуры',
  ];
  if (variant === 'target') {
    cvLines.push(
      '',
      'Процедура CvTargetOnly()',
      '\tСохранить = Истина;',
      'КонецПроцедуры',
    );
  }
  writeUtf8BomCrlf(path.join(rootPath, 'CommonModules', BASE_MODULE_NAME, 'Ext', 'Module.bsl'), `${cvLines.join('\r\n')}\r\n`);
}

async function executeStage3Merge({ buildRoot, targetCfe, sourceCfe, canonicalBase, backupRoot }) {
  require(path.join(buildRoot, 'test', 'helpers', 'vscodeStubRegister.js'));
  const { buildConfigurationCompare } = require(path.join(buildRoot, 'src', 'compareMerge', 'configurationCompareService.js'));
  const { createMergeMutationTestRuntime } = require(path.join(buildRoot, 'test', 'suite', 'compareMerge', 'mergeMutationTestSupport.js'));

  const runtime = await createMergeMutationTestRuntime(targetCfe);
  let workspace;
  try {
    const compare = await buildConfigurationCompare({
      leftRootPath: targetCfe,
      rightRootPath: sourceCfe,
      backupRootPath: backupRoot,
      mutationEngine: runtime.engine,
      configurationId: runtime.configurationId,
      extensionBaseRoots: { left: canonicalBase, right: canonicalBase },
    });
    workspace = compare.workspace;
    const allNodes = collectNodes(compare.projection.root);
    const allWorkspaceNodes = collectNodes(workspace.payload.root);
    const findRoutine = (label, nodeList, idHint) =>
      nodeList.find((node) => node.kind === 'bslRoutine' && node.label === label && (!idHint || node.id.includes(idHint)));

    const cmdRoutine = findRoutine('S3_SourceAdded', allNodes, 'S3_Print')
      ?? findRoutine('S3_SourceAdded', allWorkspaceNodes, 'S3_Print');
    const formRoutine = findRoutine('FormSourceAdded', allWorkspaceNodes, BASE_FORM_NAME)
      ?? findRoutine('FormSourceAdded', allNodes, BASE_FORM_NAME);
    const cvRoutine = findRoutine('S3_T336_BaseHook', allNodes, BASE_MODULE_NAME)
      ?? findRoutine('S3_T336_BaseHook', allWorkspaceNodes, BASE_MODULE_NAME)
      ?? findRoutine('S3_T336_BaseHook', allNodes)
      ?? findRoutine('S3_T336_BaseHook', allWorkspaceNodes);

    assert.ok(cmdRoutine?.mergeable, `Expected nested Command routine S3_SourceAdded to be mergeable, got: ${JSON.stringify(cmdRoutine)}`);
    assert.ok(formRoutine?.mergeable, `Expected borrowed Form routine FormSourceAdded to be mergeable, got: ${JSON.stringify(formRoutine)}`);
    assert.ok(cvRoutine?.mergeable, `Expected proved C&V routine S3_T336_BaseHook to be mergeable, got: ${JSON.stringify(cvRoutine)}; modules=${JSON.stringify([...allNodes, ...allWorkspaceNodes].filter((n) => n.kind === 'bslModule').map((n) => ({ id: n.id, label: n.label, status: n.status, conflict: n.conflict, mergeState: n.mergeState, children: n.children.map((c) => ({ label: c.label, kind: c.kind, status: c.status, mergeable: c.mergeable, mergeState: c.mergeState })) })))}`);

    const selectedIds = [cmdRoutine.id, formRoutine.id, cvRoutine.id];
    const preview = await workspace.createPreviewForNodeIds(selectedIds);
    if (!preview.ok) {
      const catNode = allNodes.find((n) => n.kind === 'extensionMetadataObject' && n.label === `Catalog.${BASE_CATALOG_NAME}`);
      throw new Error(`Preview failed: ${JSON.stringify(preview.diagnostics)}; mergeable=${JSON.stringify(workspace.listMergeableNodeIds())}; catalogNode=${JSON.stringify(catNode && { id: catNode.id, mergeable: catNode.mergeable, conflict: catNode.conflict, mergeState: catNode.mergeState, children: catNode.children.map((c) => ({ id: c.id, kind: c.kind, label: c.label, mergeable: c.mergeable, conflict: c.conflict, mergeState: c.mergeState })) })}`);
    }
    const approval = workspace.approvePreview(preview.preview.previewId);
    if (!approval.ok) {
      throw new Error(`Approval failed: ${JSON.stringify(approval.diagnostics)}`);
    }
    const execution = await workspace.executeApprovedPreview(preview.preview.previewId, { destructiveConfirmed: true });
    if (!execution.ok) {
      throw new Error(`Execution failed: ${JSON.stringify({ diagnostics: execution.diagnostics, failed: execution.result?.failed })}`);
    }
    return {
      selectedIds,
      previewPaths: preview.preview.items.map((item) => item.previewPath),
      previewCount: preview.preview.items.length,
    };
  } finally {
    workspace?.dispose();
    await runtime.coordinator.dispose();
  }
}

function collectNodes(root) {
  const result = [];
  const visit = (node) => {
    if (!node) {return;}
    result.push(node);
    for (const child of node.children ?? []) {visit(child);}
  };
  visit(root);
  return result;
}

function makeCatalogGeneratedTypes() {
  return [
    { name: 'CatalogObject.S3_Items', category: 'Object' },
    { name: 'CatalogRef.S3_Items', category: 'Ref' },
    { name: 'CatalogSelection.S3_Items', category: 'Selection' },
    { name: 'CatalogList.S3_Items', category: 'List' },
    { name: 'CatalogManager.S3_Items', category: 'Manager' },
  ].map((entry) => ({ ...entry, typeId: randomUUID(), valueId: randomUUID() }));
}

function extractTagBlock(xml, tagName) {
  const match = new RegExp(`<${tagName}>[\\s\\S]*?<\\/${tagName}>`, 'u').exec(xml);
  if (!match) {throw new Error(`Tag <${tagName}> not found in base descriptor.`);}
  return match[0];
}

function writeUtf8BomCrlf(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.from(`\uFEFF${content.replace(/^\uFEFF/u, '')}`, 'utf8'));
}

function compileNativeMergeRuntime(workspaceRoot, run) {
  const buildRoot = path.join(workspaceRoot, 'compiled');
  fs.mkdirSync(buildRoot);
  const compiler = path.join(REPOSITORY_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  const entries = [
    path.join(REPOSITORY_ROOT, 'src', 'compareMerge', 'configurationCompareService.ts'),
    path.join(REPOSITORY_ROOT, 'test', 'helpers', 'vscodeStubRegister.ts'),
    path.join(REPOSITORY_ROOT, 'test', 'suite', 'compareMerge', 'mergeMutationTestSupport.ts'),
  ];
  const args = [
    compiler,
    '--target', 'ES2020',
    '--module', 'commonjs',
    '--lib', 'ES2020',
    '--outDir', buildRoot,
    '--rootDir', REPOSITORY_ROOT,
    '--strict',
    '--esModuleInterop',
    '--skipLibCheck',
    '--types', 'node,vscode',
    '--noImplicitReturns',
    '--noFallthroughCasesInSwitch',
    '--pretty', 'false',
    ...entries,
  ];
  const result = runCommand(process.execPath, args);
  run.commands.push({ description: 'Compile private compare runtime', ...result.log });
  assertSuccessfulCommand(result, 'Compile private compare runtime');
  return buildRoot;
}

function runIbcmdCommand(run, description, args) {
  const result = runCommand(IBCMD_PATH, args);
  run.commands.push({ description, ...result.log });
  assertSuccessfulCommand(result, description);
  return result;
}

function runCommand(command, args) {
  const result = spawnSync(command, args, {
    cwd: REPOSITORY_ROOT,
    windowsHide: true,
    shell: false,
    timeout: COMMAND_TIMEOUT_MS,
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    status: result.status,
    error: result.error?.message,
    log: {
      command,
      args,
      status: result.status,
      signal: result.signal,
      timedOut: result.error?.code === 'ETIMEDOUT',
      error: result.error?.message,
      stdout: truncateLog(decodeOutput(result.stdout)),
      stderr: truncateLog(decodeOutput(result.stderr)),
    },
  };
}

function decodeOutput(value) {
  if (!Buffer.isBuffer(value)) {return String(value ?? '');}
  const utf8 = value.toString('utf8');
  return utf8.includes('\uFFFD') ? new TextDecoder('cp866').decode(value) : utf8;
}

function assertSuccessfulCommand(result, description) {
  if (result.status !== 0 || result.error) {
    throw new Error(`${description} failed (status=${result.status ?? 'unknown'}${result.error ? `, ${result.error}` : ''}). stdout=${result.log.stdout} stderr=${result.log.stderr}`);
  }
}

function hashDirectory(root) {
  const hash = createHash('sha256');
  appendDirectoryHash(hash, root, '');
  return hash.digest('hex');
}

function appendDirectoryHash(hash, root, relative) {
  const directory = relative ? path.join(root, relative) : root;
  const entries = fs.readdirSync(directory, { withFileTypes: true })
    .sort((left, right) => left.name.localeCompare(right.name, 'en'));
  for (const entry of entries) {
    const childRelative = relative ? path.join(relative, entry.name) : entry.name;
    const childPath = path.join(root, childRelative);
    if (entry.isSymbolicLink()) {throw new Error(`Symbolic link in directory: ${childRelative}`);}
    if (entry.isDirectory()) {appendDirectoryHash(hash, root, childRelative); continue;}
    if (entry.isFile()) {hash.update(childRelative.replace(/\\/gu, '/')).update('\0').update(fs.readFileSync(childPath)).update('\0');}
  }
}

function createOwnedWorkspace() {
  fs.mkdirSync(SUITE_REPORTS, { recursive: true });
  const reportsRealPath = fs.realpathSync(SUITE_REPORTS);
  const workspace = fs.mkdtempSync(path.join(reportsRealPath, TEMP_PREFIX));
  const marker = { schema: 1, purpose: 'stage3-cfe-native-acceptance', nonce: randomUUID() };
  fs.writeFileSync(path.join(workspace, OWNERSHIP_MARKER), `${JSON.stringify(marker)}\n`, { encoding: 'utf8', flag: 'wx' });
  return { workspace, reportsRealPath, marker };
}

function validateOwnedWorkspace(owned) {
  const workspaceRealPath = fs.realpathSync(owned.workspace);
  if (path.dirname(workspaceRealPath) !== owned.reportsRealPath || !path.basename(workspaceRealPath).startsWith(TEMP_PREFIX)) {
    throw new Error('Native acceptance workspace escaped suite-reports.');
  }
  const marker = JSON.parse(fs.readFileSync(path.join(workspaceRealPath, OWNERSHIP_MARKER), 'utf8'));
  if (marker.schema !== owned.marker.schema || marker.purpose !== owned.marker.purpose || marker.nonce !== owned.marker.nonce) {
    throw new Error('Ownership marker mismatch.');
  }
}

function cleanupOwnedWorkspace(owned) {
  validateOwnedWorkspace(owned);
  fs.rmSync(owned.workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

function requireFile(filePath, description) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    throw new Error(`${description} not found: ${filePath}`);
  }
}

function truncateLog(value) {
  const text = String(value);
  return text.length > MAX_LOG_CHARS ? `${text.slice(0, MAX_LOG_CHARS)}…[truncated]` : text;
}

function writeRunReport(run) {
  fs.mkdirSync(SUITE_REPORTS, { recursive: true });
  fs.writeFileSync(REPORT_PATH, `${JSON.stringify(run, null, 2)}\n`, 'utf8');
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
