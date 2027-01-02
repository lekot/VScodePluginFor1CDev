import * as assert from 'assert';
import type * as vscode from 'vscode';
import {
  dispatchObjectModelAction,
  dispatchObjectModelGet,
  dispatchObjectModelLiveAction,
  dispatchObjectModelUpdate,
} from '../../src/agent/agentObjectModelRouter';
import type { AgentServiceEditorRunner } from '../../src/agent/agentServiceEditorCommands';
import type { AgentResult } from '../../src/agent/types';

function createRecorder() {
  const calls: Array<{ command: string; args: Record<string, unknown>; cancellation?: vscode.CancellationToken }> = [];
  const exec = async (command: string, args: Record<string, unknown>, cancellation?: vscode.CancellationToken): Promise<AgentResult<unknown>> => {
    calls.push({ command, args, cancellation });
    return { success: true, data: { command, args } };
  };
  const runForConfiguration: AgentServiceEditorRunner = async (params, capability, mutationKind) => {
    calls.push({ command: `runner:${capability}:${mutationKind ?? 'none'}`, args: params as unknown as Record<string, unknown> });
    return { success: true, data: { routedToServiceEditor: true } as unknown as never };
  };
  return { calls, exec, runForConfiguration };
}

suite('Unified objectModel router (Issue #449)', () => {
  test('dispatchObjectModelGet routes all consolidated read operations', async () => {
    const { calls, exec, runForConfiguration } = createRecorder();

    await dispatchObjectModelGet({ configurationId: 'cfg', aspect: 'xdtoList' }, runForConfiguration, exec);
    await dispatchObjectModelGet({ configurationId: 'cfg', path: 'XDTOPackage.Pkg1', options: { includeSource: true } }, runForConfiguration, exec);
    await dispatchObjectModelGet({ configurationId: 'cfg', path: 'XDTOPackage.Pkg1', aspect: 'xdtoCompare', options: { source: '<xsd/>', includeTree: true } }, runForConfiguration, exec);
    await dispatchObjectModelGet({ configurationId: 'cfg', aspect: 'form', formPath: 'Catalogs/Goods/Forms/ItemForm/Ext/Form.xml' }, runForConfiguration, exec);
    await dispatchObjectModelGet({ configurationId: 'cfg', aspect: 'formValidate', formPath: 'Catalogs/Goods/Forms/ItemForm/Ext/Form.xml', options: { formatVersion: '2.20' } }, runForConfiguration, exec);
    await dispatchObjectModelGet({ configurationId: 'cfg', path: 'EventSubscription.OnWrite' }, runForConfiguration, exec);
    await dispatchObjectModelGet({ configurationId: 'cfg', path: 'Subsystem.Sales.Subsystem.Orders' }, runForConfiguration, exec);
    await dispatchObjectModelGet({ configurationId: 'cfg', path: 'ChartOfCharacteristicTypes.Props' }, runForConfiguration, exec);
    await dispatchObjectModelGet({ configurationId: 'cfg', path: 'ChartOfCharacteristicTypes.Props', options: { predefinedName: 'Color' } }, runForConfiguration, exec);
    await dispatchObjectModelGet({ configurationId: 'cfg', path: 'ChartOfCharacteristicTypes.Props', aspect: 'characteristicValueRegisters' }, runForConfiguration, exec);
    await dispatchObjectModelGet({ configurationId: 'cfg', path: 'Catalog.Goods', aspect: 'localization' }, runForConfiguration, exec);

    assert.deepStrictEqual(calls.map((c) => c.command), [
      '1c-metadata-tree.agent.xdto.listPackages',
      '1c-metadata-tree.agent.xdto.getPackage',
      '1c-metadata-tree.agent.xdto.compare',
      '1c-metadata-tree.agent.forms.inspect',
      '1c-metadata-tree.agent.forms.validate',
      '1c-metadata-tree.agent.getSource',
      '1c-metadata-tree.agent.getSubsystemCommandInterface',
      '1c-metadata-tree.agent.listPredefinedCharacteristics',
      '1c-metadata-tree.agent.getPredefinedCharacteristicType',
      '1c-metadata-tree.agent.getCharacteristicValueRegisters',
      'runner:read:none',
    ]);
    assert.strictEqual(calls[1].args.packageName, 'Pkg1');
    assert.strictEqual(calls[1].args.includeSource, true);
    assert.strictEqual(calls[2].args.packageName, 'Pkg1');
    assert.strictEqual(calls[4].args.formatVersion, '2.20');
    assert.strictEqual(calls[6].args.subsystemPath, 'Subsystem.Sales.Subsystem.Orders');
    assert.strictEqual(calls[8].args.predefinedName, 'Color');

    // Missing required targets fail cleanly
    assert.strictEqual((await dispatchObjectModelGet({ aspect: 'form' }, runForConfiguration, exec)).code, 'INVALID_ARGUMENTS');
    assert.strictEqual((await dispatchObjectModelGet({ aspect: 'formValidate' }, runForConfiguration, exec)).code, 'INVALID_ARGUMENTS');
    assert.strictEqual((await dispatchObjectModelGet({}, runForConfiguration, exec)).code, 'INVALID_ARGUMENTS');
  });

  test('dispatchObjectModelUpdate routes Role, EventSubscription, Subsystem (single-field), ChartOfCharacteristicTypes, Form, and Localization', async () => {
    const { calls, exec, runForConfiguration } = createRecorder();

    await dispatchObjectModelUpdate({
      configurationId: 'cfg',
      aspect: 'form',
      formPath: 'CommonForms/F/Ext/Form.xml',
      ifRev: 'r1',
      dryRun: true,
      patch: { operations: [{ type: 'setFormEvents', events: [] }] },
    }, runForConfiguration, exec);
    await dispatchObjectModelUpdate({
      configurationId: 'cfg',
      path: 'Role.Operator',
      patch: { objects: ['Catalog.Goods: @edit'] },
    }, runForConfiguration, exec);
    await dispatchObjectModelUpdate({
      configurationId: 'cfg',
      path: 'EventSubscription.OnWrite',
      ifRev: 'r2',
      patch: { types: ['cfg:DocumentObject.Order'] },
    }, runForConfiguration, exec);
    await dispatchObjectModelUpdate({
      configurationId: 'cfg',
      path: 'Subsystem.Sales',
      patch: {
        commandVisibility: { commandName: 'Catalog.Goods.StandardCommand.OpenList', common: 'visible' },
      },
    }, runForConfiguration, exec);
    await dispatchObjectModelUpdate({
      configurationId: 'cfg',
      path: 'Subsystem.Sales',
      patch: {
        commandOrder: [{ commandName: 'Catalog.Goods.StandardCommand.OpenList', commandGroup: 'NavigationPanelOrdinary' }],
      },
    }, runForConfiguration, exec);
    await dispatchObjectModelUpdate({
      configurationId: 'cfg',
      path: 'Subsystem.Sales',
      patch: {
        subsystemsOrder: ['Orders'],
      },
    }, runForConfiguration, exec);
    await dispatchObjectModelUpdate({
      configurationId: 'cfg',
      path: 'ChartOfCharacteristicTypes.Props',
      patch: { predefinedName: 'Color', types: ['xs:string'] },
    }, runForConfiguration, exec);
    await dispatchObjectModelUpdate({
      configurationId: 'cfg',
      path: 'Catalog.Goods',
      aspect: 'localization',
      patch: { comment: 'loc' },
    }, runForConfiguration, exec);

    assert.deepStrictEqual(calls.map((c) => c.command), [
      '1c-metadata-tree.agent.forms.edit',
      '1c-metadata-tree.agent.roles.setRights',
      '1c-metadata-tree.agent.setSource',
      '1c-metadata-tree.agent.setSubsystemCommandVisibility',
      '1c-metadata-tree.agent.setSubsystemCommandOrder',
      '1c-metadata-tree.agent.setSubsystemSubsystemsOrder',
      '1c-metadata-tree.agent.setPredefinedCharacteristicType',
      'runner:write:agent.objectModel.update',
    ]);
    assert.strictEqual(calls[1].args.roleName, 'Operator');
    assert.strictEqual(calls[2].args.ifRev, 'r2');

    // Invalid patches rejected cleanly
    assert.strictEqual((await dispatchObjectModelUpdate({ aspect: 'form', patch: {} }, runForConfiguration, exec)).code, 'INVALID_ARGUMENTS');
    assert.strictEqual((await dispatchObjectModelUpdate({ aspect: 'form', formPath: 'CommonForms/F/Ext/Form.xml', patch: {} }, runForConfiguration, exec)).code, 'INVALID_ARGUMENTS');
    assert.strictEqual((await dispatchObjectModelUpdate({ patch: {} }, runForConfiguration, exec)).code, 'INVALID_ARGUMENTS');
    assert.strictEqual((await dispatchObjectModelUpdate({ path: 'Role.Operator', patch: {} }, runForConfiguration, exec)).code, 'INVALID_ARGUMENTS');
    assert.strictEqual((await dispatchObjectModelUpdate({ path: 'EventSubscription.OnWrite', patch: {} }, runForConfiguration, exec)).code, 'INVALID_ARGUMENTS');
    assert.strictEqual((await dispatchObjectModelUpdate({ path: 'Subsystem.Sales', patch: {} }, runForConfiguration, exec)).code, 'INVALID_ARGUMENTS');
    assert.strictEqual((await dispatchObjectModelUpdate({ path: 'ChartOfCharacteristicTypes.Props', patch: {} }, runForConfiguration, exec)).code, 'INVALID_ARGUMENTS');

    // Reject multi-field Subsystem updates until atomic batching is supported (no side effects)
    const beforeMulti = calls.length;
    const multiSubsystem = await dispatchObjectModelUpdate({
      path: 'Subsystem.Sales',
      patch: {
        commandVisibility: { commandName: 'X', common: 'hidden' },
        commandOrder: [],
      },
    }, runForConfiguration, exec);
    assert.strictEqual(multiSubsystem.success, false);
    assert.strictEqual(multiSubsystem.code, 'INVALID_ARGUMENTS');
    assert.strictEqual(calls.length, beforeMulti);

    // Fail-closed when dryRun or ifRev is passed to targets that do not support them
    for (const unsupported of [
      { path: 'Role.Operator', patch: { objects: ['Catalog.Goods: @view'] }, dryRun: true },
      { path: 'Role.Operator', patch: { objects: ['Catalog.Goods: @view'] }, ifRev: 'rev-1' },
      { path: 'Subsystem.Sales', patch: { subsystemsOrder: ['Orders'] }, dryRun: true },
      { path: 'Subsystem.Sales', patch: { subsystemsOrder: ['Orders'] }, ifRev: 'rev-1' },
      { path: 'ChartOfCharacteristicTypes.Props', patch: { predefinedName: 'Color', types: ['xs:string'] }, dryRun: true },
      { path: 'ChartOfCharacteristicTypes.Props', patch: { predefinedName: 'Color', types: ['xs:string'] }, ifRev: 'rev-1' },
    ]) {
      const before = calls.length;
      const res = await dispatchObjectModelUpdate(unsupported, runForConfiguration, exec);
      assert.strictEqual(res.success, false, `expected fail-closed for ${unsupported.path}`);
      assert.strictEqual(res.code, 'UNSUPPORTED_OPTION');
      assert.strictEqual(calls.length, before, `must not execute commands for ${unsupported.path}`);
    }
  });

  test('dispatchObjectModelAction and dispatchObjectModelLiveAction route all XDTO and SKD actions and forward cancellation', async () => {
    const { calls, exec } = createRecorder();
    const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) } as vscode.CancellationToken;

    await dispatchObjectModelAction({ action: 'xdto.exportXsd', path: 'XDTOPackage.Pkg1', outputPath: 'out.xsd' }, exec);
    await dispatchObjectModelAction({ action: 'xdto.importXsd', packageName: 'Pkg1', source: '<xsd/>' }, exec);
    await dispatchObjectModelAction({ action: 'xdto.createFromXsd', packageName: 'Pkg2', inputPath: 'in.xsd' }, exec);
    await dispatchObjectModelAction({ action: 'xdto.merge', metadataPath: 'XDTOPackages/Pkg1.xml', source: '<xsd/>', selectedIds: ['id1'], joinStrategy: 'full' }, exec);

    await dispatchObjectModelLiveAction({ action: 'skd.compile', outputPath: 't.xml', value: '{}' }, token, exec);
    await dispatchObjectModelLiveAction({ action: 'skd.info', templatePath: 't.xml', mode: 'overview' }, token, exec);
    await dispatchObjectModelLiveAction({ action: 'skd.edit', templatePath: 't.xml', operation: 'SetQuery', value: 'SELECT 1' }, token, exec);
    await dispatchObjectModelLiveAction({ action: 'skd.validate', templatePath: 't.xml', detailed: true }, token, exec);

    assert.deepStrictEqual(calls.map((c) => c.command), [
      '1c-metadata-tree.agent.xdto.exportXsd',
      '1c-metadata-tree.agent.xdto.importXsd',
      '1c-metadata-tree.agent.xdto.createFromXsd',
      '1c-metadata-tree.agent.xdto.merge',
      '1c-metadata-tree.agent.skd.compile',
      '1c-metadata-tree.agent.skd.info',
      '1c-metadata-tree.agent.skd.edit',
      '1c-metadata-tree.agent.skd.validate',
    ]);
    assert.strictEqual(calls[0].args.packageName, 'Pkg1');
    assert.strictEqual(calls[4].cancellation, token);
    assert.strictEqual(calls[4].args.action, undefined);

    assert.strictEqual((await dispatchObjectModelAction({ action: 'bad' as never }, exec)).code, 'INVALID_ARGUMENTS');
    assert.strictEqual((await dispatchObjectModelLiveAction({ action: 'bad' as never }, undefined, exec)).code, 'INVALID_ARGUMENTS');
  });
});
