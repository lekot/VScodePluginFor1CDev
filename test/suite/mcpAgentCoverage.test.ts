import * as assert from 'assert';
import '../helpers/vscodeStubRegister';
import { createEmptyWorkspaceRegistryProvider, registerAgentCommands } from '../helpers/agentCommandRegistration';
import { DebugSessionRegistry } from '../../src/agent/debugSessionRegistry';
import {
  MCP_OPERATION_CATALOG,
  MCP_TOOL_CATALOG,
} from '../../src/agent/mcpAdapter/toolCatalog';
import { resetVscodeTestState, vscodeTestState } from '../helpers/vscodeModuleStub';

type AnnotationKind = 'readClosed' | 'writeClosed' | 'writeClosedIdempotent' | 'readOpen' | 'writeOpen' | 'verifyOpen';

interface ExpectedTool {
  readonly name: string;
  readonly command: string;
  readonly annotations: AnnotationKind;
}

const PREFIX = '1c-metadata-tree.agent.';
const tool = (name: string, command: string, annotations: AnnotationKind): ExpectedTool => ({
  name,
  command: `${PREFIX}${command}`,
  annotations,
});

const EXPECTED_TOOLS: readonly ExpectedTool[] = [
  tool('cdt_list_configurations', 'listConfigurations', 'readClosed'),
  tool('cdt_create_object', 'createObject', 'writeClosed'),
  tool('cdt_get_yaml', 'getYaml', 'readClosed'),
  tool('cdt_list_objects', 'listObjects', 'readClosed'),
  tool('cdt_list_children', 'listChildren', 'readClosed'),
  tool('cdt_resolve_source_address', 'resolveSourceAddress', 'readClosed'),
  tool('cdt_get_properties', 'getProperties', 'readClosed'),
  tool('cdt_add_attribute', 'addAttribute', 'writeClosed'),
  tool('cdt_add_tabular_section', 'addTabularSection', 'writeClosed'),
  tool('cdt_add_tabular_section_column', 'addTabularSectionColumn', 'writeClosed'),
  tool('cdt_delete_attribute', 'deleteAttribute', 'writeClosed'),
  tool('cdt_delete_tabular_section', 'deleteTabularSection', 'writeClosed'),
  tool('cdt_delete_object', 'deleteObject', 'writeClosed'),
  tool('cdt_rename_object', 'renameObject', 'writeClosed'),
  tool('cdt_duplicate_object', 'duplicateObject', 'writeClosed'),
  tool('cdt_set_properties', 'setProperties', 'writeClosed'),

  tool('cdt_debug_start', 'debug.start', 'writeOpen'),
  tool('cdt_debug_stop', 'debug.stop', 'writeOpen'),
  tool('cdt_debug_set_breakpoint', 'debug.setBreakpoint', 'writeOpen'),
  tool('cdt_debug_clear_breakpoints', 'debug.clearBreakpoints', 'writeOpen'),
  tool('cdt_debug_set_exception_filter', 'debug.setExceptionFilter', 'writeOpen'),
  tool('cdt_debug_wait_for_stop', 'debug.waitForStop', 'readOpen'),
  tool('cdt_debug_get_stack_trace', 'debug.getStackTrace', 'readOpen'),
  tool('cdt_debug_get_scopes', 'debug.getScopes', 'readOpen'),
  tool('cdt_debug_get_variables', 'debug.getVariables', 'readOpen'),
  tool('cdt_debug_evaluate', 'debug.evaluate', 'writeOpen'),
  tool('cdt_debug_continue', 'debug.continue', 'writeOpen'),
  tool('cdt_debug_step_over', 'debug.stepOver', 'writeOpen'),
  tool('cdt_debug_step_in', 'debug.stepIn', 'writeOpen'),
  tool('cdt_debug_step_out', 'debug.stepOut', 'writeOpen'),
  tool('cdt_debug_start_from_binding', 'debug.startFromBinding', 'writeOpen'),
  tool('cdt_debug_start_measure', 'debug.startMeasure', 'writeOpen'),
  tool('cdt_debug_stop_measure', 'debug.stopMeasure', 'writeOpen'),
  tool('cdt_debug_get_measure', 'debug.getMeasure', 'readOpen'),

  tool('cdt_resolve_binding', 'resolveBinding', 'readClosed'),
  tool('cdt_list_bindings', 'listBindings', 'readClosed'),
  tool('cdt_deploy', 'deploy', 'writeOpen'),
  tool('cdt_deploy_selected_objects', 'deploySelectedObjects', 'writeOpen'),
  tool('cdt_deploy_changed_files', 'deployChangedFiles', 'writeOpen'),
  tool('cdt_pull_selected_objects', 'pullSelectedObjects', 'writeOpen'),
  tool('cdt_export_status', 'exportStatus', 'readOpen'),

  tool('cdt_get_type', 'getType', 'readClosed'),
  tool('cdt_set_type', 'setType', 'writeClosed'),
  tool('cdt_get_event_subscription_source', 'getSource', 'readClosed'),
  tool('cdt_set_event_subscription_source', 'setSource', 'writeClosed'),
  tool('cdt_get_subsystem_command_interface', 'getSubsystemCommandInterface', 'readClosed'),
  tool('cdt_set_subsystem_command_visibility', 'setSubsystemCommandVisibility', 'writeClosed'),
  tool('cdt_set_subsystem_command_order', 'setSubsystemCommandOrder', 'writeClosed'),
  tool('cdt_set_subsystem_subsystems_order', 'setSubsystemSubsystemsOrder', 'writeClosed'),
  tool('cdt_list_predefined_characteristics', 'listPredefinedCharacteristics', 'readClosed'),
  tool('cdt_get_predefined_characteristic_type', 'getPredefinedCharacteristicType', 'readClosed'),
  tool('cdt_set_predefined_characteristic_type', 'setPredefinedCharacteristicType', 'writeClosed'),
  tool('cdt_get_characteristic_value_registers', 'getCharacteristicValueRegisters', 'readClosed'),

  tool('cdt_forms_discover', 'forms.discover', 'readOpen'),
  tool('cdt_forms_launch', 'forms.launch', 'writeOpen'),
  tool('cdt_forms_start', 'forms.start', 'writeOpen'),
  tool('cdt_forms_stop', 'forms.stop', 'writeOpen'),
  tool('cdt_forms_shot', 'forms.shot', 'writeOpen'),
  tool('cdt_forms_status', 'forms.status', 'readOpen'),
  tool('cdt_forms_native', 'forms.native', 'writeOpen'),
  tool('cdt_form_inspect', 'forms.inspect', 'readClosed'),
  tool('cdt_form_validate', 'forms.validate', 'readClosed'),
  tool('cdt_form_edit', 'forms.edit', 'writeClosed'),

  tool('cdt_skd_compile', 'skd.compile', 'writeOpen'),
  tool('cdt_skd_info', 'skd.info', 'writeOpen'),
  tool('cdt_skd_edit', 'skd.edit', 'writeOpen'),
  tool('cdt_skd_validate', 'skd.validate', 'writeOpen'),

  tool('cdt_xdto_list_packages', 'xdto.listPackages', 'readClosed'),
  tool('cdt_xdto_get_package', 'xdto.getPackage', 'readClosed'),
  tool('cdt_xdto_export_xsd', 'xdto.exportXsd', 'writeClosed'),
  tool('cdt_xdto_import_xsd', 'xdto.importXsd', 'writeClosed'),
  tool('cdt_xdto_create_from_xsd', 'xdto.createFromXsd', 'writeClosed'),
  tool('cdt_xdto_compare', 'xdto.compare', 'readClosed'),
  tool('cdt_xdto_merge', 'xdto.merge', 'writeClosed'),

  tool('cdt_compare_start', 'compare.start', 'readClosed'),
  tool('cdt_compare_list', 'compare.list', 'readClosed'),
  tool('cdt_compare_pair', 'compare.pair', 'readClosed'),
  tool('cdt_compare_preview', 'compare.preview', 'readClosed'),
  tool('cdt_compare_execute', 'compare.execute', 'writeClosed'),
  tool('cdt_compare_close', 'compare.close', 'writeClosedIdempotent'),

  tool('cdt_support_get_status', 'supportGetStatus', 'readClosed'),
  tool('cdt_support_set_object_mode', 'supportSetObjectMode', 'writeOpen'),
  tool('cdt_support_enable_object_rules', 'supportEnableObjectRules', 'writeOpen'),
  tool('cdt_support_sync', 'supportSync', 'writeOpen'),
  tool('cdt_support_verify', 'supportVerify', 'verifyOpen'),
  tool('cdt_support_get_last_run', 'supportGetLastRun', 'readClosed'),

  tool('cdt_dump_external_processor', 'dumpExternalProcessor', 'writeOpen'),
  tool('cdt_build_external_processor', 'buildExternalProcessor', 'writeOpen'),
  tool('cdt_build_distribution_files', 'buildDistributionFiles', 'writeOpen'),

  tool('cdt_cfe_list_projects', 'cfe.listProjects', 'readClosed'),
  tool('cdt_cfe_get_context', 'cfe.getContext', 'readClosed'),
  tool('cdt_cfe_validate', 'cfe.validate', 'readClosed'),
  tool('cdt_cfe_create_project', 'cfe.createProject', 'writeClosed'),
  tool('cdt_cfe_borrow_object', 'cfe.borrowObject', 'writeClosedIdempotent'),
  tool('cdt_cfe_create_interceptor', 'cfe.createInterceptor', 'writeClosedIdempotent'),
  tool('cdt_cfe_create_own_form', 'cfe.createOwnForm', 'writeClosedIdempotent'),
  tool('cdt_cfe_borrow_form', 'cfe.borrowForm', 'writeClosedIdempotent'),
  tool('cdt_cfe_extend_form', 'cfe.extendForm', 'writeClosedIdempotent'),
  tool('cdt_task_status', 'task.status', 'readClosed'),
  tool('cdt_task_result', 'task.result', 'readClosed'),
  tool('cdt_task_cancel', 'task.cancel', 'writeOpen'),
  tool('cdt_repository_connect', 'repository.connect', 'writeOpen'),
  tool('cdt_repository_disconnect', 'repository.disconnect', 'writeOpen'),
  tool('cdt_repository_lock', 'repository.lock', 'writeOpen'),
  tool('cdt_repository_unlock', 'repository.unlock', 'writeOpen'),
  tool('cdt_repository_commit', 'repository.commit', 'writeOpen'),
  tool('cdt_repository_update_object', 'repository.updateObject', 'writeOpen'),
  tool('cdt_repository_update_configuration', 'repository.updateConfiguration', 'writeOpen'),
  tool('cdt_repository_get_status', 'repository.getStatus', 'readClosed'),
  tool('cdt_http_service_get', 'httpService.get', 'readClosed'),
  tool('cdt_http_service_update', 'httpService.update', 'writeClosed'),
  tool('cdt_web_service_get', 'webService.get', 'readClosed'),
  tool('cdt_web_service_update', 'webService.update', 'writeClosed'),
  tool('cdt_integration_service_get', 'integrationService.get', 'readClosed'),
  tool('cdt_integration_service_update', 'integrationService.update', 'writeClosed'),
  tool('cdt_roles_set_rights', 'roles.setRights', 'writeClosed'),
  tool('cdt_syntax_help', 'syntaxHelp', 'readClosed'),
];

const EXPECTED_ANNOTATIONS: Readonly<Record<AnnotationKind, Readonly<Record<string, boolean>>>> = {
  readClosed: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  writeClosed: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  writeClosedIdempotent: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  readOpen: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  writeOpen: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  verifyOpen: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
};

const VALID_INPUTS: Readonly<Record<string, Record<string, unknown>>> = {
  cdt_list_configurations: {},
  cdt_cfe_list_projects: { configurationId: 'cfg' },
  cdt_cfe_get_context: { configurationId: 'cfg' },
  cdt_cfe_validate: { configurationId: 'cfg' },
  cdt_cfe_create_project: {
    baseConfigurationId: 'cfg', extensionName: 'Extension', purpose: 'Customization',
    namePrefix: 'Ext_', compatibilityMode: 'Version8_3_24', target: 'extensions/Extension', includeDefaultRole: true,
  },
  cdt_cfe_borrow_object: {
    extensionConfigurationId: 'cfg', sourceDotPath: 'Catalog.Goods',
  },
  cdt_cfe_create_interceptor: {
    extensionConfigurationId: 'cfg', targetSourceUuid: '11111111-1111-4111-8111-111111111111',
    moduleKind: 'ObjectModule', methodName: 'OnWrite', kind: 'before',
  },
  cdt_cfe_create_own_form: {
    extensionConfigurationId: 'cfg', ownerDotPath: 'Catalog.Goods', formName: 'Ext_Form', formType: 'Managed',
  },
  cdt_cfe_borrow_form: {
    extensionConfigurationId: 'cfg', ownerSourceUuid: '11111111-1111-4111-8111-111111111111',
    sourceFormUuid: '22222222-2222-4222-8222-222222222222',
  },
  cdt_cfe_extend_form: {
    extensionConfigurationId: 'cfg', sourceFormUuid: '22222222-2222-4222-8222-222222222222',
    expectedFormHash: 'a'.repeat(64),
    operations: [{ kind: 'addAttribute', name: 'Ext_Value', type: { typeName: 'xs:string' } }],
  },
  cdt_create_object: { configurationId: 'cfg', type: 'Catalog', name: 'Goods', synonym: 'Goods', properties: { nested: { enabled: true }, values: [1, null] } },
  cdt_get_yaml: { configurationId: 'cfg', path: 'Catalog.Goods' },
  cdt_list_objects: { configurationId: 'cfg', type: 'Catalog', query: 'good' },
  cdt_list_children: { configurationId: 'cfg', path: 'HTTPService.Api' },
  cdt_resolve_source_address: { configurationId: 'cfg', address: 'Catalog.Goods' },
  cdt_get_properties: { configurationId: 'cfg', path: 'Catalog.Goods' },
  cdt_add_attribute: { configurationId: 'cfg', path: 'Catalog.Goods', name: 'VendorCode' },
  cdt_add_tabular_section: { configurationId: 'cfg', path: 'Catalog.Goods', name: 'Items' },
  cdt_add_tabular_section_column: { configurationId: 'cfg', path: 'Catalog.Goods.TabularSection.Items', name: 'Quantity' },
  cdt_delete_attribute: { configurationId: 'cfg', path: 'Catalog.Goods.Attribute.VendorCode' },
  cdt_delete_tabular_section: { configurationId: 'cfg', path: 'Catalog.Goods.TabularSection.Items' },
  cdt_delete_object: { configurationId: 'cfg', path: 'Catalog.Goods' },
  cdt_rename_object: { configurationId: 'cfg', path: 'Catalog.Goods', newName: 'Products' },
  cdt_duplicate_object: { configurationId: 'cfg', path: 'Catalog.Goods', newName: 'GoodsCopy', dryRun: true, ifRev: 'a'.repeat(64) },
  cdt_set_properties: { configurationId: 'cfg', path: 'Catalog.Goods', properties: { nested: { enabled: true }, values: [1, null] } },
  cdt_debug_start: { rootProject: 'C:/project', infobase: 'File=C:/db', platformPath: 'C:/1cv8', extensions: ['C:/ext'], debugServerHost: '127.0.0.1', debugServerPort: 1550, debuggeeType: 'thinClient', databasePath: 'C:/db' },
  cdt_debug_stop: { sessionId: 'session' },
  cdt_debug_set_breakpoint: { file: 'C:/project/Module.bsl', line: 1, condition: 'true', hitCondition: '1', logMessage: 'hit' },
  cdt_debug_clear_breakpoints: { file: 'C:/project/Module.bsl' },
  cdt_debug_set_exception_filter: { sessionId: 'session', enabled: true, substring: 'error' },
  cdt_debug_wait_for_stop: { sessionId: 'session', timeoutMs: 1000 },
  cdt_debug_get_stack_trace: { sessionId: 'session', threadId: 1 },
  cdt_debug_get_scopes: { sessionId: 'session', frameId: 1 },
  cdt_debug_get_variables: { sessionId: 'session', varRef: 1 },
  cdt_debug_evaluate: { sessionId: 'session', expression: 'Counter', frameId: 1 },
  cdt_debug_continue: { sessionId: 'session', threadId: 1 },
  cdt_debug_step_over: { sessionId: 'session', threadId: 1 },
  cdt_debug_step_in: { sessionId: 'session', threadId: 1 },
  cdt_debug_step_out: { sessionId: 'session', threadId: 1 },
  cdt_debug_start_from_binding: { configPath: 'C:/project/Configuration.xml', debuggeeType: 'webServer' },
  cdt_debug_start_measure: { sessionId: 'session' },
  cdt_debug_stop_measure: { sessionId: 'session', topLimit: 25, includeMarkdown: true, openPanel: false, drainMs: 100 },
  cdt_debug_get_measure: { seanceId: 'run-1', topLimit: 25, includeMarkdown: false },
  cdt_resolve_binding: { configPath: 'C:/project/Configuration.xml' },
  cdt_list_bindings: {},
  cdt_deploy: { configurationId: 'cfg', configPath: 'C:/project' },
  cdt_deploy_selected_objects: { configurationId: 'cfg', configPath: 'C:/project', files: ['Catalogs/Goods.xml'] },
  cdt_deploy_changed_files: { configurationId: 'cfg', configPath: 'C:/project' },
  cdt_pull_selected_objects: { configurationId: 'cfg', configPath: 'C:/project', objectIds: ['Catalog.Goods'], infobaseName: 'main' },
  cdt_export_status: { configurationId: 'cfg', configPath: 'C:/project' },
  cdt_get_type: { configurationId: 'cfg', path: 'Catalog.Goods.Attribute.VendorCode' },
  cdt_set_type: { configurationId: 'cfg', path: 'Catalog.Goods.Attribute.VendorCode', types: ['xs:string'] },
  cdt_get_event_subscription_source: { configurationId: 'cfg', path: 'EventSubscription.OnWrite' },
  cdt_set_event_subscription_source: {
    configurationId: 'cfg', path: 'EventSubscription.OnWrite',
    types: ['cfg:DocumentObject.Receipt', 'cfg:CatalogManager'],
  },
  cdt_get_subsystem_command_interface: { configurationId: 'cfg', subsystemPath: 'Subsystem.Sales' },
  cdt_set_subsystem_command_visibility: { configurationId: 'cfg', subsystemPath: 'Subsystem.Sales', commandName: 'Catalog.Goods.Command.Open', common: 'visible' },
  cdt_set_subsystem_command_order: { configurationId: 'cfg', subsystemPath: 'Subsystem.Sales', entries: [{ commandName: 'Catalog.Goods.Command.Open', commandGroup: 'NavigationPanelImportant' }] },
  cdt_set_subsystem_subsystems_order: { configurationId: 'cfg', subsystemPath: 'Subsystem.Sales', order: ['Subsystem.Inventory'] },
  cdt_list_predefined_characteristics: { configurationId: 'cfg', path: 'ChartOfCharacteristicTypes.Kinds' },
  cdt_get_predefined_characteristic_type: { configurationId: 'cfg', path: 'ChartOfCharacteristicTypes.Kinds', predefinedName: 'Color' },
  cdt_set_predefined_characteristic_type: { configurationId: 'cfg', path: 'ChartOfCharacteristicTypes.Kinds', predefinedName: 'Color', types: ['xs:string'] },
  cdt_get_characteristic_value_registers: { configurationId: 'cfg', path: 'ChartOfCharacteristicTypes.Kinds' },
  cdt_forms_discover: {},
  cdt_forms_launch: { dbPath: 'C:/db' },
  cdt_forms_start: { port: 32138 },
  cdt_forms_stop: {},
  cdt_forms_shot: { file: 'C:/temp/form.png' },
  cdt_forms_status: {},
  cdt_forms_native: { action: 'overview' },
  cdt_form_inspect: { configurationId: 'cfg', formPath: 'Catalogs/Goods/Forms/Main/Ext/Form.xml' },
  cdt_form_validate: { configurationId: 'cfg', formPath: 'CommonForms/Editor/Ext/Form.xml', formatVersion: '2.20' },
  cdt_form_edit: {
    configurationId: 'cfg',
    formPath: 'Catalogs/Goods/Forms/Main/Ext/Form.xml',
    operations: [{ type: 'setElementIdentity', element: { id: '1' }, name: 'Renamed', id: '2' }],
    dryRun: true,
  },
  cdt_skd_compile: { value: '{}', outputPath: 'C:/project/template.xml' },
  cdt_skd_info: { templatePath: 'C:/project/template.xml', mode: 'overview', name: 'main', batch: 1, limit: 10, offset: 0, outFile: 'C:/temp/info.txt' },
  cdt_skd_edit: { templatePath: 'C:/project/template.xml', operation: 'add-field', value: '{}', dataSet: 'Main', variant: 'Default', noSelection: false },
  cdt_skd_validate: { templatePath: 'C:/project/template.xml', detailed: true, maxErrors: 10, outFile: 'C:/temp/validation.log' },
  cdt_xdto_list_packages: { configurationId: 'cfg' },
  cdt_xdto_get_package: { configurationId: 'cfg', packageName: 'example', includeSource: true },
  cdt_xdto_export_xsd: { configurationId: 'cfg', metadataPath: 'XDTOPackage.example', outputPath: 'C:/project/example.xsd', includeSource: true },
  cdt_xdto_import_xsd: { configurationId: 'cfg', packageName: 'example', source: '<xs:schema/>' },
  cdt_xdto_create_from_xsd: { configurationId: 'cfg', packageName: 'example', inputPath: 'C:/project/example.xsd' },
  cdt_xdto_compare: { configurationId: 'cfg', packageName: 'example', source: '<xs:schema/>', includeTree: true, joinStrategy: 'full' },
  cdt_xdto_merge: { configurationId: 'cfg', metadataPath: 'XDTOPackage.example', inputPath: 'C:/project/example.xsd', selectedIds: ['type:Product'], joinStrategy: 'left' },
  cdt_compare_start: { configurationId: 'cfg', sourcePath: 'C:/source', strategy: 'full', customPairs: [{ leftQualifiedName: 'Catalog.A', rightQualifiedName: 'Catalog.B' }] },
  cdt_compare_list: { sessionId: 'cmp-1', query: 'Attr', metadataType: 'Catalog', status: 'rightOnly', mergeableOnly: true, limit: 50, offset: 0 },
  cdt_compare_pair: { sessionId: 'cmp-1', action: 'add', leftQualifiedName: 'Catalog.A', rightQualifiedName: 'Catalog.B' },
  cdt_compare_preview: { sessionId: 'cmp-1', nodeIds: ['metadataXml:node-1'] },
  cdt_compare_execute: { sessionId: 'cmp-1', previewId: 'preview-1', destructiveConfirmed: true },
  cdt_compare_close: { sessionId: 'cmp-1' },
  cdt_http_service_get: { configurationId: 'cfg', path: 'HTTPService.Api' },
  cdt_http_service_update: { configurationId: 'cfg', path: 'HTTPService.Api', rootURL: 'api/v2', dryRun: true },
  cdt_web_service_get: { configurationId: 'cfg', path: 'WebService.SoapApi' },
  cdt_web_service_update: { configurationId: 'cfg', path: 'WebService.SoapApi', namespace: 'http://example.org/soap', dryRun: true },
  cdt_integration_service_get: { configurationId: 'cfg', path: 'IntegrationService.Bus' },
  cdt_integration_service_update: { configurationId: 'cfg', path: 'IntegrationService.Bus', externalIntegrationServiceAddress: 'https://bus.test', dryRun: true },
  cdt_support_get_status: {
    configurationId: 'cfg',
    objectIds: ['11111111-1111-1111-1111-111111111111'],
  },
  cdt_support_set_object_mode: {
    configurationId: 'cfg',
    objectId: '11111111-1111-1111-1111-111111111111',
    targetMode: 'editableWithSupport',
    expectedGenerationId: 'a'.repeat(64),
  },
  cdt_support_enable_object_rules: {
    configurationId: 'cfg',
    targetObjectId: '11111111-1111-1111-1111-111111111111',
    targetMode: 'removedFromSupport',
    expectedGenerationId: 'b'.repeat(64),
    expectedMetadataUniverseGenerationId: 'c'.repeat(64),
  },
  cdt_support_sync: {
    configurationId: 'cfg',
    targets: { kind: 'ids', targetIds: ['file:C:/db/main'] },
    verification: 'strict',
  },
  cdt_support_verify: {
    configurationId: 'cfg',
    targets: { kind: 'all' },
  },
  cdt_support_get_last_run: { configurationId: 'cfg' },
  cdt_dump_external_processor: {
    srcPath: 'C:/test/file.epf',
    format: 'Hierarchical',
    context: { kind: 'standalone', acknowledgeTypeLoss: true },
  },
  cdt_build_external_processor: {
    rootXmlPath: 'C:/test/file_src/file.xml',
    context: {
      kind: 'infobase',
      infobasePath: 'C:/db',
      credentials: { user: 'operator', password: 'secret' },
    },
  },
  cdt_build_distribution_files: {
    xmlDirectory: 'C:/test/config',
    cfFilePath: 'C:/test/releases/App_1.0.0.1.cf',
  },
  cdt_task_status: { taskId: 'task-id' },
  cdt_task_result: { taskId: 'task-id' },
  cdt_task_cancel: { taskId: 'task-id' },
  cdt_repository_connect: {
    configurationId: 'cfg', executionInfobaseId: 'file-main', repositoryPath: 'C:/repo', repositoryUser: 'operator',
    repositoryPassword: 'secret',
  },
  cdt_repository_disconnect: { configurationId: 'cfg' },
  cdt_repository_lock: { configurationId: 'cfg', path: 'Catalog.Goods' },
  cdt_repository_unlock: { configurationId: 'cfg', path: 'Catalog.Goods' },
  cdt_repository_commit: { configurationId: 'cfg', path: 'Catalog.Goods', comment: 'commit message' },
  cdt_repository_update_object: { configurationId: 'cfg', path: 'Catalog.Goods' },
  cdt_repository_update_configuration: { configurationId: 'cfg' },
  cdt_repository_get_status: { configurationId: 'cfg' },
  cdt_roles_set_rights: {
    configurationId: 'cfg', roleName: 'Manager', objects: ['Catalog.Goods: @admin'],
  },
  cdt_syntax_help: { query: 'Справочник' },
};

interface InvalidRefinementCase {
  readonly label: string;
  readonly tool: string;
  readonly input: Record<string, unknown>;
}

const INVALID_REFINEMENT_CASES: readonly InvalidRefinementCase[] = [
  { label: 'debug start measure rejects blank sessionId', tool: 'cdt_debug_start_measure', input: { sessionId: '   ' } },
  { label: 'debug stop measure rejects topLimit below 1', tool: 'cdt_debug_stop_measure', input: { topLimit: 0 } },
  { label: 'debug stop measure rejects topLimit above 500', tool: 'cdt_debug_stop_measure', input: { topLimit: 501 } },
  { label: 'debug stop measure rejects negative drainMs', tool: 'cdt_debug_stop_measure', input: { drainMs: -1 } },
  { label: 'debug stop measure rejects drainMs above 5000', tool: 'cdt_debug_stop_measure', input: { drainMs: 5001 } },
  { label: 'debug get measure rejects blank seanceId', tool: 'cdt_debug_get_measure', input: { seanceId: '  ' } },
  { label: 'debug get measure rejects topLimit above 500', tool: 'cdt_debug_get_measure', input: { topLimit: 501 } },
  { label: 'task status requires a nonblank id', tool: 'cdt_task_status', input: { taskId: '   ' } },
  { label: 'compare start requires a source', tool: 'cdt_compare_start', input: { configurationId: 'cfg' } },
  { label: 'compare start rejects both configurationId and targetPath', tool: 'cdt_compare_start', input: { configurationId: 'cfg', targetPath: 'C:/left', sourcePath: 'C:/right' } },
  { label: 'compare start rejects both sourcePath and sourceConfigurationId', tool: 'cdt_compare_start', input: { sourcePath: 'C:/right', sourceConfigurationId: 'src' } },
  { label: 'compare list rejects limit above 200', tool: 'cdt_compare_list', input: { sessionId: 'cmp-1', limit: 201 } },
  { label: 'compare list rejects blank sessionId', tool: 'cdt_compare_list', input: { sessionId: '   ' } },
  { label: 'compare pair add requires both qualified names', tool: 'cdt_compare_pair', input: { sessionId: 'cmp-1', action: 'add', leftQualifiedName: 'Catalog.A' } },
  { label: 'compare preview requires non-empty nodeIds', tool: 'cdt_compare_preview', input: { sessionId: 'cmp-1', nodeIds: [] } },
  { label: 'repository connect rejects the legacy infobaseId field', tool: 'cdt_repository_connect', input: { configurationId: 'cfg', infobaseId: 'file-main', repositoryPath: 'C:/repo', repositoryUser: 'operator' } },
  { label: 'repository path must select a root object', tool: 'cdt_repository_lock', input: { configurationId: 'cfg', path: 'Catalog.Goods.Attribute.Code' } },
  { label: 'repository commit requires a nonblank comment', tool: 'cdt_repository_commit', input: { configurationId: 'cfg', path: 'Catalog.Goods', comment: '  \t ' } },
  { label: 'syntax help get rejects both ID and query', tool: 'cdt_syntax_help', input: { action: 'get', id: 1, query: 'other' } },
  { label: 'syntax help search requires query', tool: 'cdt_syntax_help', input: { action: 'search' } },
  { label: 'syntax help rejects a limit above 50', tool: 'cdt_syntax_help', input: { query: 'Форма', limit: 51 } },
  { label: 'syntax help rejects snippet length below 40', tool: 'cdt_syntax_help', input: { query: 'Форма', snippetLength: 39 } },
  { label: 'CFE create rejects an invalid extension identifier', tool: 'cdt_cfe_create_project', input: { baseConfigurationId: 'cfg', extensionName: 'Bad-Name', purpose: 'Customization', namePrefix: 'Ext_', compatibilityMode: 'Version8_3_24' } },
  { label: 'CFE create rejects an invalid name prefix', tool: 'cdt_cfe_create_project', input: { baseConfigurationId: 'cfg', extensionName: 'Extension', purpose: 'Customization', namePrefix: 'Bad-Name', compatibilityMode: 'Version8_3_24' } },
  { label: 'CFE create rejects an invalid compatibility mode', tool: 'cdt_cfe_create_project', input: { baseConfigurationId: 'cfg', extensionName: 'Extension', purpose: 'Customization', namePrefix: 'Ext_', compatibilityMode: 'Version8_2_24' } },
  { label: 'CFE create rejects an absolute target before dispatch', tool: 'cdt_cfe_create_project', input: { baseConfigurationId: 'cfg', extensionName: 'Extension', purpose: 'Customization', namePrefix: 'Ext_', compatibilityMode: 'Version8_3_24', target: 'C:/outside' } },
  { label: 'CFE create rejects a traversal target before dispatch', tool: 'cdt_cfe_create_project', input: { baseConfigurationId: 'cfg', extensionName: 'Extension', purpose: 'Customization', namePrefix: 'Ext_', compatibilityMode: 'Version8_3_24', target: 'extensions/../outside' } },
  { label: 'CFE borrow requires exactly one source', tool: 'cdt_cfe_borrow_object', input: { extensionConfigurationId: 'cfg' } },
  { label: 'CFE borrow rejects two sources', tool: 'cdt_cfe_borrow_object', input: { extensionConfigurationId: 'cfg', sourceDotPath: 'Catalog.Goods', sourceUuid: '11111111-1111-4111-8111-111111111111' } },
  { label: 'CFE borrow rejects a malformed source path', tool: 'cdt_cfe_borrow_object', input: { extensionConfigurationId: 'cfg', sourceDotPath: 'Catalog.Bad-Name' } },
  { label: 'CFE borrow rejects a zero source UUID', tool: 'cdt_cfe_borrow_object', input: { extensionConfigurationId: 'cfg', sourceUuid: '00000000-0000-0000-0000-000000000000' } },
  { label: 'CFE interceptor requires hash for changeAndValidate', tool: 'cdt_cfe_create_interceptor', input: { extensionConfigurationId: 'cfg', targetSourceUuid: '11111111-1111-4111-8111-111111111111', moduleKind: 'ObjectModule', methodName: 'OnWrite', kind: 'changeAndValidate' } },
  { label: 'CFE borrowed form requires exactly one source', tool: 'cdt_cfe_borrow_form', input: { extensionConfigurationId: 'cfg', ownerSourceUuid: '11111111-1111-4111-8111-111111111111' } },
  { label: 'CFE extension requires non-empty operations', tool: 'cdt_cfe_extend_form', input: { extensionConfigurationId: 'cfg', sourceFormUuid: '22222222-2222-4222-8222-222222222222', expectedFormHash: 'a'.repeat(64), operations: [] } },
  { label: 'createObject empty type', tool: 'cdt_create_object', input: { type: '', name: 'Goods' } },
  { label: 'createObject empty name', tool: 'cdt_create_object', input: { type: 'Catalog', name: '' } },
  { label: 'createObject invalid type identifier', tool: 'cdt_create_object', input: { type: 'Bad-Type', name: 'Goods' } },
  { label: 'createObject invalid name identifier', tool: 'cdt_create_object', input: { type: 'Catalog', name: '1Goods' } },
  { label: 'addAttribute invalid name identifier', tool: 'cdt_add_attribute', input: { path: 'Catalog.Goods', name: 'Bad-Name' } },
  { label: 'renameObject invalid newName identifier', tool: 'cdt_rename_object', input: { path: 'Catalog.Goods', newName: 'Bad-Name' } },
  { label: 'duplicateObject invalid newName identifier', tool: 'cdt_duplicate_object', input: { path: 'Catalog.Goods', newName: 'Bad-Name' } },

  { label: 'Agent path has one segment', tool: 'cdt_get_yaml', input: { path: 'Catalog' } },
  { label: 'Agent path has three segments', tool: 'cdt_get_properties', input: { path: 'Catalog.Goods.Attribute' } },
  { label: 'Agent path has five segments', tool: 'cdt_set_properties', input: { path: 'Catalog.Goods.Attribute.Code.Extra', properties: {} } },
  { label: 'Agent path contains invalid identifier', tool: 'cdt_delete_object', input: { path: 'Catalog.Bad-Name' } },
  { label: 'deleteObject rejects nested path', tool: 'cdt_delete_object', input: { path: 'Catalog.Goods.Attribute.Code' } },
  { label: 'root object path has four segments', tool: 'cdt_rename_object', input: { path: 'Catalog.Goods.Attribute.Code', newName: 'Products' } },
  { label: 'duplicateObject rejects nested path', tool: 'cdt_duplicate_object', input: { path: 'Catalog.Goods.Attribute.Code', newName: 'CodeCopy' } },
  { label: 'attribute path has two segments', tool: 'cdt_delete_attribute', input: { path: 'Catalog.Goods' } },
  { label: 'attribute path has invalid segment', tool: 'cdt_delete_attribute', input: { path: 'Catalog.Goods.Attribute.Bad-Name' } },
  { label: 'tabular section path has wrong marker', tool: 'cdt_add_tabular_section_column', input: { path: 'Catalog.Goods.Attribute.Items', name: 'Quantity' } },
  { label: 'tabular section path has six segments', tool: 'cdt_delete_tabular_section', input: { path: 'Catalog.Goods.TabularSection.Items.Attribute.Quantity' } },
  { label: 'setProperties cannot rename through Name', tool: 'cdt_set_properties', input: { path: 'Catalog.Goods', properties: { Name: 'Products' } } },
  { label: 'setProperties cannot rename through lowercase name alias', tool: 'cdt_set_properties', input: { path: 'Catalog.Goods', properties: { name: 'Products' } } },
  { label: 'setProperties cannot rename through Russian name alias', tool: 'cdt_set_properties', input: { path: 'Catalog.Goods', properties: { Имя: 'Products' } } },
  { label: 'setType rejects unsupported primitive type', tool: 'cdt_set_type', input: { path: 'Catalog.Goods.Attribute.Code', types: ['xs:integer'] } },
  { label: 'setType rejects incomplete cfg reference', tool: 'cdt_set_type', input: { path: 'Catalog.Goods.Attribute.Code', types: ['cfg:CatalogRef'] } },
  { label: 'event subscription source rejects nested path', tool: 'cdt_get_event_subscription_source', input: { path: 'EventSubscription.OnWrite.Attribute.Source' } },
  { label: 'event subscription source rejects invalid object kind', tool: 'cdt_set_event_subscription_source', input: { path: 'EventSubscription.OnWrite', types: ['cfg:UnknownKind.Item'] } },
  { label: 'event subscription source rejects missing object name', tool: 'cdt_set_event_subscription_source', input: { path: 'EventSubscription.OnWrite', types: ['cfg:DocumentObject'] } },
  { label: 'event subscription source rejects named manager kind', tool: 'cdt_set_event_subscription_source', input: { path: 'EventSubscription.OnWrite', types: ['cfg:CatalogManager.Items'] } },

  { label: 'debugStart empty rootProject', tool: 'cdt_debug_start', input: { rootProject: '', infobase: 'File=C:/db', platformPath: 'C:/1cv8' } },
  { label: 'debugStart empty infobase', tool: 'cdt_debug_start', input: { rootProject: 'C:/project', infobase: '', platformPath: 'C:/1cv8' } },
  { label: 'debugStart empty platformPath', tool: 'cdt_debug_start', input: { rootProject: 'C:/project', infobase: 'File=C:/db', platformPath: '' } },
  { label: 'debugStart port zero', tool: 'cdt_debug_start', input: { rootProject: 'C:/project', infobase: 'File=C:/db', platformPath: 'C:/1cv8', debugServerPort: 0 } },
  { label: 'debugStart port above 65535', tool: 'cdt_debug_start', input: { rootProject: 'C:/project', infobase: 'File=C:/db', platformPath: 'C:/1cv8', debugServerPort: 65536 } },
  { label: 'debugStart fractional port', tool: 'cdt_debug_start', input: { rootProject: 'C:/project', infobase: 'File=C:/db', platformPath: 'C:/1cv8', debugServerPort: 1550.5 } },
  { label: 'debugStart webServer without file database', tool: 'cdt_debug_start', input: { rootProject: 'C:/project', infobase: 'Srvr=host;Ref=db', platformPath: 'C:/1cv8', debuggeeType: 'webServer' } },
  { label: 'debugStart webServer with empty databasePath', tool: 'cdt_debug_start', input: { rootProject: 'C:/project', infobase: 'Srvr=host;Ref=db', platformPath: 'C:/1cv8', debuggeeType: 'webServer', databasePath: '' } },
  { label: 'debugStop empty session', tool: 'cdt_debug_stop', input: { sessionId: '' } },
  { label: 'exception filter empty session', tool: 'cdt_debug_set_exception_filter', input: { sessionId: '', enabled: true } },
  { label: 'waitForStop empty session', tool: 'cdt_debug_wait_for_stop', input: { sessionId: '' } },
  { label: 'stack trace empty session', tool: 'cdt_debug_get_stack_trace', input: { sessionId: '', threadId: 1 } },
  { label: 'scopes empty session', tool: 'cdt_debug_get_scopes', input: { sessionId: '', frameId: 1 } },
  { label: 'variables empty session', tool: 'cdt_debug_get_variables', input: { sessionId: '', varRef: 1 } },
  { label: 'evaluate empty session', tool: 'cdt_debug_evaluate', input: { sessionId: '', expression: 'Counter' } },
  { label: 'continue empty session', tool: 'cdt_debug_continue', input: { sessionId: '', threadId: 1 } },
  { label: 'stepOver empty session', tool: 'cdt_debug_step_over', input: { sessionId: '', threadId: 1 } },
  { label: 'stepIn empty session', tool: 'cdt_debug_step_in', input: { sessionId: '', threadId: 1 } },
  { label: 'stepOut empty session', tool: 'cdt_debug_step_out', input: { sessionId: '', threadId: 1 } },
  { label: 'breakpoint empty file', tool: 'cdt_debug_set_breakpoint', input: { file: '', line: 1 } },
  { label: 'breakpoint line zero', tool: 'cdt_debug_set_breakpoint', input: { file: 'Module.bsl', line: 0 } },
  { label: 'breakpoint fractional line', tool: 'cdt_debug_set_breakpoint', input: { file: 'Module.bsl', line: 1.5 } },
  { label: 'evaluate empty expression', tool: 'cdt_debug_evaluate', input: { sessionId: 'session', expression: '' } },
  { label: 'startFromBinding supplied empty path', tool: 'cdt_debug_start_from_binding', input: { configPath: '' } },

  { label: 'resolveBinding supplied empty path', tool: 'cdt_resolve_binding', input: { configPath: '' } },
  { label: 'deploySelectedObjects empty files', tool: 'cdt_deploy_selected_objects', input: { files: [] } },
  { label: 'pullSelectedObjects empty objectIds', tool: 'cdt_pull_selected_objects', input: { objectIds: [] } },
  { label: 'formsStart missing port', tool: 'cdt_forms_start', input: {} },
  { label: 'form inspect rejects traversal paths', tool: 'cdt_form_inspect', input: { formPath: 'Catalogs/Goods/Forms/../Other/Ext/Form.xml' } },
  { label: 'form inspect rejects absolute paths', tool: 'cdt_form_inspect', input: { formPath: 'C:/outside/Forms/Main/Ext/Form.xml' } },
  { label: 'form validate rejects arbitrary XML paths', tool: 'cdt_form_validate', input: { formPath: 'Catalogs/Goods/Object.xml' } },
  { label: 'form validate restricts format version', tool: 'cdt_form_validate', input: { formPath: 'Catalogs/Goods/Forms/Main/Ext/Form.xml', formatVersion: '2.22' } },
  { label: 'form edit rejects an empty operation list', tool: 'cdt_form_edit', input: { formPath: 'Catalogs/Goods/Forms/Main/Ext/Form.xml', operations: [] } },
  { label: 'form edit requires a valid revision shape', tool: 'cdt_form_edit', input: { formPath: 'Catalogs/Goods/Forms/Main/Ext/Form.xml', operations: [{ type: 'removeElement', element: { id: '1' } }], ifRev: 'stale' } },
  { label: 'form edit rejects an unknown edit operation', tool: 'cdt_form_edit', input: { formPath: 'Catalogs/Goods/Forms/Main/Ext/Form.xml', operations: [{ type: 'replaceAllXml', xml: '<Form/>' }] } },
  {
    label: 'external dump requires execution context',
    tool: 'cdt_dump_external_processor',
    input: { srcPath: 'file.epf', format: 'Plain' },
  },
  {
    label: 'external standalone requires explicit type-loss acknowledgement',
    tool: 'cdt_dump_external_processor',
    input: {
      srcPath: 'file.epf',
      format: 'Plain',
      context: { kind: 'standalone', acknowledgeTypeLoss: false },
    },
  },
  {
    label: 'external standalone rejects infobase fields',
    tool: 'cdt_build_external_processor',
    input: {
      rootXmlPath: 'file.xml',
      context: { kind: 'standalone', acknowledgeTypeLoss: true, infobasePath: 'C:/db' },
    },
  },
  {
    label: 'external credentials are strict',
    tool: 'cdt_build_external_processor',
    input: {
      rootXmlPath: 'file.xml',
      context: {
        kind: 'infobase',
        infobasePath: 'C:/db',
        credentials: { user: 'operator', password: 'secret', token: 'unexpected' },
      },
    },
  },
  {
    label: 'supportSync ids require at least one target',
    tool: 'cdt_support_sync',
    input: { configurationId: 'cfg', targets: { kind: 'ids', targetIds: [] } },
  },
  {
    label: 'supportVerify ids must be unique',
    tool: 'cdt_support_verify',
    input: {
      configurationId: 'cfg',
      targets: { kind: 'ids', targetIds: ['file:C:/db', 'file:C:/db'] },
    },
  },

  { label: 'SKD compile empty outputPath', tool: 'cdt_skd_compile', input: { value: '{}', outputPath: '' } },
  { label: 'SKD compile missing source', tool: 'cdt_skd_compile', input: { outputPath: 'out.xml' } },
  { label: 'SKD compile has both sources', tool: 'cdt_skd_compile', input: { definitionFile: 'in.json', value: '{}', outputPath: 'out.xml' } },
  { label: 'SKD info empty templatePath', tool: 'cdt_skd_info', input: { templatePath: '' } },
  { label: 'SKD edit empty templatePath', tool: 'cdt_skd_edit', input: { templatePath: '', operation: 'add-field', value: '{}' } },
  { label: 'SKD validate empty templatePath', tool: 'cdt_skd_validate', input: { templatePath: '' } },

  { label: 'XDTO selector empty packageName', tool: 'cdt_xdto_get_package', input: { packageName: '' } },
  { label: 'XDTO selector whitespace packageName', tool: 'cdt_xdto_get_package', input: { packageName: '   ' } },
  { label: 'XDTO selector invalid packageName', tool: 'cdt_xdto_get_package', input: { packageName: 'Bad-Name' } },
  { label: 'XDTO selector whitespace metadataPath', tool: 'cdt_xdto_get_package', input: { metadataPath: '   ' } },
  { label: 'XDTO create whitespace packageName', tool: 'cdt_xdto_create_from_xsd', input: { packageName: '   ', source: '<x/>' } },
  { label: 'XDTO create invalid packageName', tool: 'cdt_xdto_create_from_xsd', input: { packageName: 'Bad-Name', source: '<x/>' } },
  { label: 'XDTO export empty outputPath', tool: 'cdt_xdto_export_xsd', input: { packageName: 'p', outputPath: '' } },
  { label: 'XDTO export whitespace outputPath', tool: 'cdt_xdto_export_xsd', input: { packageName: 'p', outputPath: '   ' } },
  { label: 'XDTO export non-XSD outputPath', tool: 'cdt_xdto_export_xsd', input: { packageName: 'p', outputPath: 'schema.xml' } },
  { label: 'XDTO import missing source', tool: 'cdt_xdto_import_xsd', input: { packageName: 'p' } },
  { label: 'XDTO import empty inputPath only', tool: 'cdt_xdto_import_xsd', input: { packageName: 'p', inputPath: '' } },
  { label: 'XDTO import both sources', tool: 'cdt_xdto_import_xsd', input: { packageName: 'p', inputPath: 'p.xsd', source: '<x/>' } },
  { label: 'XDTO create missing source', tool: 'cdt_xdto_create_from_xsd', input: { packageName: 'p' } },
  { label: 'XDTO create empty inputPath only', tool: 'cdt_xdto_create_from_xsd', input: { packageName: 'p', inputPath: '' } },
  { label: 'XDTO create both sources', tool: 'cdt_xdto_create_from_xsd', input: { packageName: 'p', inputPath: 'p.xsd', source: '<x/>' } },
  { label: 'XDTO compare missing external source', tool: 'cdt_xdto_compare', input: { packageName: 'p' } },
  { label: 'XDTO compare empty inputPath only', tool: 'cdt_xdto_compare', input: { packageName: 'p', inputPath: '' } },
  { label: 'XDTO merge missing external source', tool: 'cdt_xdto_merge', input: { packageName: 'p', selectedIds: [] } },
  { label: 'XDTO merge empty inputPath only', tool: 'cdt_xdto_merge', input: { packageName: 'p', inputPath: '', selectedIds: [] } },
  { label: 'HTTP service get rejects Catalog path', tool: 'cdt_http_service_get', input: { path: 'Catalog.Goods' } },
  { label: 'HTTP service update rejects WebService path', tool: 'cdt_http_service_update', input: { path: 'WebService.Api' } },
  { label: 'Web service get rejects HTTPService path', tool: 'cdt_web_service_get', input: { path: 'HTTPService.Api' } },
  { label: 'Web service update rejects WSReference path', tool: 'cdt_web_service_update', input: { path: 'WSReference.Ext' } },
  { label: 'Integration service get rejects HTTPService path', tool: 'cdt_integration_service_get', input: { path: 'HTTPService.Api' } },
  { label: 'Integration service update rejects WebService path', tool: 'cdt_integration_service_update', input: { path: 'WebService.Api' } },
];

function schema(name: string): {
  safeParse(value: unknown): { success: boolean };
  parse(value: unknown): unknown;
} {
  const found = MCP_OPERATION_CATALOG.find((candidate) => candidate.name === name);
  assert.ok(found, `MCP operation is missing: ${name}`);
  return found.inputSchema;
}

function accepts(name: string, input: unknown): boolean {
  return schema(name).safeParse(input).success;
}

suite('MCP Agent catalog coverage', () => {
  setup(resetVscodeTestState);
  teardown(resetVscodeTestState);

  test('operation registry has the exact 117 name-command-annotation contracts', () => {
    assert.strictEqual(EXPECTED_TOOLS.length, 117, 'test oracle must enumerate all 117 operations');
    assert.strictEqual(new Set(EXPECTED_TOOLS.map(({ name }) => name)).size, 117);
    assert.strictEqual(new Set(EXPECTED_TOOLS.map(({ command }) => command)).size, 117);

    assert.deepStrictEqual(
      MCP_OPERATION_CATALOG.map(({ name, command, annotations }) => ({ name, command, annotations })),
      EXPECTED_TOOLS.map(({ name, command, annotations }) => ({
        name,
        command,
        annotations: EXPECTED_ANNOTATIONS[annotations],
      })),
    );
  });

  test('default MCP root catalog is exactly the seven compact tools', () => {
    assert.deepStrictEqual(MCP_TOOL_CATALOG.map(({ name }) => name), [
      'cdt_read',
      'cdt_write',
      'cdt_write_idempotent',
      'cdt_read_live',
      'cdt_write_live',
      'cdt_verify_live',
      'cdt_catalog',
    ]);
    assert.ok(MCP_TOOL_CATALOG.every(({ description }) => description.trim().length > 0));
  });

  test('every tool has a description, schema and all four boolean annotations', () => {
    for (const candidate of MCP_TOOL_CATALOG) {
      assert.ok(candidate.description.trim().length > 0, `${candidate.name}: description`);
      assert.strictEqual(typeof candidate.inputSchema.safeParse, 'function', `${candidate.name}: schema`);
      assert.deepStrictEqual(
        Object.keys(candidate.annotations).sort(),
        ['destructiveHint', 'idempotentHint', 'openWorldHint', 'readOnlyHint'],
        `${candidate.name}: annotation keys`,
      );
      for (const value of Object.values(candidate.annotations)) {
        assert.strictEqual(typeof value, 'boolean', `${candidate.name}: annotation value`);
      }
    }
  });

  test('support verify advertises external, non-destructive, non-idempotent process effects', () => {
    const verify = MCP_OPERATION_CATALOG.find(({ name }) => name === 'cdt_support_verify');
    assert.deepStrictEqual(verify?.annotations, {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    });
  });

  test('runtime Agent registration is exactly the catalog command set and excludes UI commands', () => {
    const context = { subscriptions: [] as Array<{ dispose(): void }> };
    registerAgentCommands(context as never, () => null, createEmptyWorkspaceRegistryProvider(), new DebugSessionRegistry());
    const registered = vscodeTestState.registeredCommandIds;
    const expectedCommands = EXPECTED_TOOLS.map(({ command }) => command);

    assert.strictEqual(registered.length, 117);
    assert.strictEqual(new Set(registered).size, 117);
    assert.deepStrictEqual([...registered].sort(), [...expectedCommands].sort());
    for (const uiCommand of [
      '1c-metadata-tree.borrowToExtension',
      '1c-metadata-tree.navigateToMainObject',
      '1c-metadata-tree.showRelatedObjects',
      '1c-metadata-tree.showInterceptors',
      '1c-metadata-tree.agent.forms.exec',
    ]) {
      assert.ok(!registered.includes(uiCommand), uiCommand);
      assert.ok(!MCP_OPERATION_CATALOG.some(({ command }) => command === uiCommand), uiCommand);
    }
  });

  test('all 117 valid operation fixtures pass and every root schema rejects an extra property', () => {
    assert.deepStrictEqual(Object.keys(VALID_INPUTS).sort(), EXPECTED_TOOLS.map(({ name }) => name).sort());
    for (const { name } of EXPECTED_TOOLS) {
      const input = VALID_INPUTS[name];
      assert.strictEqual(accepts(name, input), true, `${name}: valid fixture`);
      assert.strictEqual(accepts(name, { ...input, unexpectedRootProperty: true }), false, `${name}: strict root`);
    }
  });

  test('every explicit runtime refinement rejects its invalid fixture', () => {
    for (const invalid of INVALID_REFINEMENT_CASES) {
      assert.strictEqual(
        accepts(invalid.tool, invalid.input),
        false,
        `${invalid.label} (${invalid.tool})`,
      );
    }
  });

  test('cross-field and trimming refinements preserve their valid boundary cases', () => {
    assert.deepStrictEqual(schema('cdt_repository_commit').safeParse({
      configurationId: 'cfg', path: 'Catalog.Goods', comment: '  Put changes  ',
    }).success, true);
    const parsedCommit = schema('cdt_repository_commit').parse({
      configurationId: 'cfg', path: 'Catalog.Goods', comment: '  Put changes  ',
    });
    assert.strictEqual((parsedCommit as { comment: string }).comment, 'Put changes');
    const parsedDeploy = schema('cdt_deploy').parse({
      configurationId: 'cfg',
    });
    assert.strictEqual((parsedDeploy as { background: boolean }).background, true);
    const parsedRepositoryCommit = schema('cdt_repository_commit').parse({
      configurationId: 'cfg', path: 'Catalog.Goods', comment: 'Release',
    });
    assert.strictEqual((parsedRepositoryCommit as { background: boolean }).background, true);
    for (const toolName of [
      'cdt_deploy',
      'cdt_deploy_selected_objects',
      'cdt_deploy_changed_files',
      'cdt_pull_selected_objects',
      'cdt_export_status',
      'cdt_dump_external_processor',
      'cdt_build_external_processor',
      'cdt_build_distribution_files',
      'cdt_repository_connect',
      'cdt_repository_disconnect',
      'cdt_repository_lock',
      'cdt_repository_unlock',
      'cdt_repository_commit',
      'cdt_repository_update_object',
      'cdt_repository_update_configuration',
    ]) {
      const parsed = schema(toolName).parse(VALID_INPUTS[toolName]);
      assert.strictEqual((parsed as { background: boolean }).background, true, `${toolName} defaults to background`);
    }
    for (const toolName of [
      'cdt_skd_compile',
      'cdt_skd_info',
      'cdt_skd_edit',
      'cdt_skd_validate',
      'cdt_forms_start',
      'cdt_forms_shot',
      'cdt_debug_start',
      'cdt_debug_start_from_binding',
      'cdt_debug_wait_for_stop',
      'cdt_support_set_object_mode',
      'cdt_support_enable_object_rules',
      'cdt_support_sync',
      'cdt_support_verify',
    ]) {
      const input = VALID_INPUTS[toolName];
      const parsedDefault = schema(toolName).parse(input);
      assert.strictEqual((parsedDefault as { background: boolean }).background, true, `${toolName} defaults to background`);
      const parsedSync = schema(toolName).parse({ ...input, background: false });
      assert.strictEqual((parsedSync as { background: boolean }).background, false, `${toolName} allows synchronous mode`);
    }
    assert.strictEqual(accepts('cdt_debug_start', {
      rootProject: 'C:/project',
      infobase: 'Srvr=host;Ref=db',
      platformPath: 'C:/1cv8',
      debuggeeType: 'webServer',
      databasePath: 'C:/db',
    }), true);
    assert.strictEqual(accepts('cdt_debug_start', {
      rootProject: 'C:/project',
      infobase: 'File = C:/db;Usr=admin',
      platformPath: 'C:/1cv8',
      debuggeeType: 'webServer',
    }), true);
    assert.strictEqual(accepts('cdt_xdto_create_from_xsd', {
      packageName: '  example  ',
      source: '<x/>',
    }), true);
    assert.strictEqual(accepts('cdt_xdto_get_package', {
      packageName: '  example  ',
    }), true);
    assert.strictEqual(accepts('cdt_xdto_export_xsd', {
      packageName: 'example',
      outputPath: '  schema.XSD  ',
    }), true);
    for (const name of ['cdt_xdto_import_xsd', 'cdt_xdto_create_from_xsd', 'cdt_xdto_compare']) {
      assert.strictEqual(accepts(name, { packageName: 'example', source: '' }), true, name);
    }
    assert.strictEqual(accepts('cdt_xdto_merge', {
      packageName: 'example', source: '', selectedIds: [],
    }), true);
  });

  test('forms start requires a native TestClient port and rejects web-only inputs', () => {
    assert.strictEqual(accepts('cdt_forms_start', {}), false);
    assert.strictEqual(accepts('cdt_forms_start', { port: 32138 }), true);
    assert.strictEqual(accepts('cdt_forms_start', { driver: 'native', port: 32138 }), true);
    assert.strictEqual(accepts('cdt_forms_start', { driver: 'native' }), false);
    assert.strictEqual(accepts('cdt_forms_start', { driver: 'web', port: 32138 }), false);
    assert.strictEqual(accepts('cdt_forms_start', { port: 32138, url: 'http://localhost/app' }), false);
    assert.strictEqual(accepts('cdt_forms_start', { port: 32138, dbPath: 'C:/db' }), false);
    assert.strictEqual(accepts('cdt_forms_start', { port: 32138, platformPath: 'C:/1cv8/bin' }), false);
    assert.strictEqual(accepts('cdt_forms_start', { port: 32138, readyTimeoutMs: 1000 }), false);
    assert.strictEqual(accepts('cdt_forms_start', { driver: 'native', port: 32138, url: 'http://localhost/app' }), false);
  });

  test('forms launch requires exactly one database source and bounds port/readiness timeout', () => {
    assert.strictEqual(accepts('cdt_forms_launch', { dbPath: 'C:/db' }), true);
    assert.strictEqual(accepts('cdt_forms_launch', { infobaseId: 'ib-1' }), true);
    assert.strictEqual(accepts('cdt_forms_launch', { dbPath: 'C:/db', infobaseId: 'ib-1' }), false);
    assert.strictEqual(accepts('cdt_forms_launch', {}), false);
    assert.strictEqual(accepts('cdt_forms_launch', { dbPath: '   ' }), false);
    assert.strictEqual(accepts('cdt_forms_launch', { dbPath: 'C:/db', port: 65_536 }), false);
    assert.strictEqual(accepts('cdt_forms_launch', { dbPath: 'C:/db', waitTimeoutMs: 120_000 }), true);
    assert.strictEqual(accepts('cdt_forms_launch', { dbPath: 'C:/db', waitTimeoutMs: 120_001 }), false);
    assert.strictEqual(accepts('cdt_forms_launch', { dbPath: 'C:/db', shell: true }), false);
    const parsed = schema('cdt_forms_launch').parse({ dbPath: 'C:/db' }) as { background: boolean };
    assert.strictEqual(parsed.background, true);
  });

  test('native forms actions require discriminated typed arguments', () => {
    assert.strictEqual(accepts('cdt_forms_native', { action: 'overview' }), true);
    assert.strictEqual(accepts('cdt_forms_native', { action: 'find', name: 'OK' }), true);
    assert.strictEqual(accepts('cdt_forms_native', { action: 'find' }), false);
    assert.strictEqual(accepts('cdt_forms_native', { action: 'readField', ref: { id: 'f-1' } }), true);
    assert.strictEqual(accepts('cdt_forms_native', { action: 'writeField', ref: { id: 'f-1' }, value: 'abc' }), true);
    assert.strictEqual(accepts('cdt_forms_native', { action: 'writeField', ref: { id: 'f-1' }, value: true }), false);
    assert.strictEqual(accepts('cdt_forms_native', { action: 'act', ref: { id: 'f-1' }, method: 'click' }), true);
    assert.strictEqual(accepts('cdt_forms_native', { action: 'act', ref: { id: 'f-1' }, method: 'unsupported' }), false);
  });

  test('SKD compile requires exactly one source and constrains enums', () => {
    assert.strictEqual(accepts('cdt_skd_compile', { value: '{}', outputPath: 'out.xml' }), true);
    assert.strictEqual(accepts('cdt_skd_compile', { definitionFile: 'in.json', outputPath: 'out.xml', configurationId: 'config-1' }), true);
    assert.strictEqual(accepts('cdt_skd_compile', { definitionFile: 'in.json', outputPath: 'out.xml', configPath: 'C:/project' }), true);
    assert.strictEqual(accepts('cdt_skd_compile', { definitionFile: 'in.json', value: '{}', outputPath: 'out.xml' }), false);
    assert.strictEqual(accepts('cdt_skd_compile', { outputPath: 'out.xml' }), false);
    assert.strictEqual(accepts('cdt_skd_info', { templatePath: 'in.xml', mode: 'invalid' }), false);
    assert.strictEqual(accepts('cdt_skd_edit', { templatePath: 'in.xml', operation: 'invalid', value: '{}' }), false);
    assert.strictEqual(accepts('cdt_skd_info', { templatePath: 'relative/template.xml', configurationId: 'config-1' }), true);
    assert.strictEqual(accepts('cdt_skd_validate', { templatePath: 'relative/template.xml', configPath: 'C:/project' }), true);
    assert.strictEqual(accepts('cdt_skd_info', { templatePath: 'in.xml', outFile: 'reports/info.json' }), false);
    assert.strictEqual(accepts('cdt_skd_validate', { templatePath: 'in.xml', outFile: 'reports/validation.txt' }), true);
  });

  test('XDTO selectors and source refinements preserve their distinct semantics', () => {
    assert.strictEqual(accepts('cdt_xdto_get_package', { packageName: 'p' }), true);
    assert.strictEqual(accepts('cdt_xdto_get_package', { metadataPath: 'XDTOPackage.p' }), true);
    assert.strictEqual(accepts('cdt_xdto_get_package', { packageName: 'p', metadataPath: 'XDTOPackage.p' }), true);
    assert.strictEqual(accepts('cdt_xdto_get_package', {}), false);

    assert.strictEqual(accepts('cdt_xdto_import_xsd', { packageName: 'p', source: '<x/>' }), true);
    assert.strictEqual(accepts('cdt_xdto_import_xsd', { packageName: 'p', inputPath: 'p.xsd' }), true);
    assert.strictEqual(accepts('cdt_xdto_import_xsd', { packageName: 'p', source: '<x/>', inputPath: 'p.xsd' }), false);
    assert.strictEqual(accepts('cdt_xdto_import_xsd', { packageName: 'p' }), false);

    assert.strictEqual(accepts('cdt_xdto_create_from_xsd', { packageName: 'p', source: '<x/>' }), true);
    assert.strictEqual(accepts('cdt_xdto_create_from_xsd', { packageName: 'p', inputPath: 'p.xsd' }), true);
    assert.strictEqual(accepts('cdt_xdto_create_from_xsd', { packageName: 'p', source: '<x/>', inputPath: 'p.xsd' }), false);
    assert.strictEqual(accepts('cdt_xdto_create_from_xsd', { packageName: 'p' }), false);

    assert.strictEqual(accepts('cdt_xdto_compare', { packageName: 'p', source: '<x/>', inputPath: 'p.xsd' }), true);
    assert.strictEqual(accepts('cdt_xdto_compare', { packageName: 'p' }), false);
    assert.strictEqual(accepts('cdt_xdto_compare', { packageName: 'p', source: '<x/>', joinStrategy: 'invalid' }), false);

    assert.strictEqual(accepts('cdt_xdto_merge', { packageName: 'p', source: '<x/>', inputPath: 'p.xsd', selectedIds: [] }), true);
    assert.strictEqual(accepts('cdt_xdto_merge', { packageName: 'p', selectedIds: [] }), false);
    assert.strictEqual(accepts('cdt_xdto_merge', { source: '<x/>', selectedIds: [] }), false);
  });

  test('all closed enum domains reject unknown values', () => {
    assert.strictEqual(accepts('cdt_debug_start', {
      rootProject: 'C:/project', infobase: 'File=C:/db', platformPath: 'C:/1cv8', debuggeeType: 'invalid',
    }), false);
    assert.strictEqual(accepts('cdt_debug_start_from_binding', { debuggeeType: 'invalid' }), false);
    assert.strictEqual(accepts('cdt_set_subsystem_command_visibility', {
      subsystemPath: 'Subsystem.Sales', commandName: 'Catalog.Goods.Command.Open', common: 'invalid',
    }), false);
    assert.strictEqual(accepts('cdt_set_subsystem_command_visibility', {
      subsystemPath: 'Subsystem.Sales', commandName: 'Catalog.Goods.Command.Open', common: null,
    }), true);
  });

  test('arbitrary metadata properties stay open while nested command entries stay strict', () => {
    assert.strictEqual(accepts('cdt_set_properties', {
      path: 'Catalog.Goods',
      properties: { anyName: { nested: [1, true, null] } },
    }), true);
    assert.strictEqual(accepts('cdt_set_subsystem_command_order', {
      subsystemPath: 'Subsystem.Sales',
      entries: [{ commandName: 'Catalog.Goods.Command.Open', commandGroup: 'NavigationPanelImportant', extra: true }],
    }), false);
  });

  test('ExternalDataSource Table, Field, and reserved Function paths pass MCP metadata schemas', () => {
    assert.strictEqual(accepts('cdt_list_children', {
      path: 'ExternalDataSource.Warehouse',
    }), true);
    assert.strictEqual(accepts('cdt_get_properties', {
      path: 'ExternalDataSource.Warehouse.Table.Tasks',
    }), true);
    assert.strictEqual(accepts('cdt_get_properties', {
      path: 'ExternalDataSource.Warehouse.Table.Tasks.Field.Shared',
    }), true);
    assert.strictEqual(accepts('cdt_set_properties', {
      path: 'ExternalDataSource.Warehouse.Function.GetTask',
      properties: { Comment: 'updated' },
    }), true);
  });
});
