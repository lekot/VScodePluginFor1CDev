import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

import { registerUtilityCommandsLeading } from '../../src/commands/utilityCommands';
import { createUtilityCommandsContext } from '../../src/extension/extensionFeatureContexts';
import { PropertiesProvider } from '../../src/providers/propertiesProvider';
import { MetadataTreeDataProvider } from '../../src/providers/treeDataProvider';
import { TypeEditorProvider } from '../../src/providers/typeEditorProvider';
import { resetVscodeTestState, vscodeTestState } from '../helpers/vscodeModuleStub';
import { createExtensionStateFixture } from '../helpers/extensionStateFixture';
import { createFakeExtensionContext } from '../helpers/rightsEditorTestHarness';

const TEST_COMMAND_IDS = [
  '1c-metadata-tree.getSelectionNameForTest',
  '1c-metadata-tree.getTreeReadyForTest',
  '1c-metadata-tree.diagnoseRevealForTest',
  '1c-metadata-tree.getPropertiesOpenStateForTest',
] as const;

interface PackageManifest {
  readonly main: string;
  readonly activationEvents: readonly string[];
  readonly capabilities?: { readonly virtualWorkspaces?: { readonly supported?: boolean } };
  readonly contributes: {
    readonly views: { readonly explorer: unknown };
    readonly viewsWelcome: ReadonlyArray<{ readonly view: string; readonly contents: string }>;
    readonly commands: ReadonlyArray<{ readonly command: string; readonly title?: string; readonly category?: string; readonly icon?: string }>;
    readonly menus: {
      readonly commandPalette: ReadonlyArray<{ readonly command: string; readonly when?: string }>;
      readonly 'view/title': ReadonlyArray<{ readonly command: string; readonly when?: string; readonly group?: string }>;
      readonly 'view/item/context': unknown;
      readonly 'explorer/context': unknown;
    };
  };
}

suite('extension manifest contracts', () => {
  test('activates for 1C workspace markers and the explicit BSL debug resolver, not standalone BSL files', () => {
    const pkg = readPackageJson();
    const expectedActivationEvents = [
      'workspaceContains:**/Configuration.xml',
      'workspaceContains:**/ConfigDumpInfo.xml',
      'workspaceContains:**/src/Configuration/Configuration.mdo',
      'workspaceContains:**/*.cf',
      'workspaceContains:**/*.cfe',
      'onDebugResolve:bsl',
    ];

    assert.deepStrictEqual(
      [...pkg.activationEvents].sort(),
      [...expectedActivationEvents].sort()
    );
    assert.ok(!pkg.activationEvents.includes('onStartupFinished'));
    assert.ok(!pkg.activationEvents.includes('workspaceContains:**/.project'));
    assert.ok(!pkg.activationEvents.includes('onLanguage:bsl'));
  });

  test('declares virtual workspaces unsupported because metadata access is filesystem based', () => {
    const pkg = readPackageJson();
    assert.strictEqual(pkg.capabilities?.virtualWorkspaces?.supported, false);
  });

  test('Explorer views are collapsed without a self-hiding context condition', () => {
    const pkg = readPackageJson();
    const views = pkg.contributes.views.explorer as Array<Record<string, unknown>>;

    for (const id of ['1c-metadata-tree', '1c-infobase-manager']) {
      const view = views.find((candidate) => candidate.id === id);
      assert.ok(view, `Missing Explorer view ${id}`);
      assert.strictEqual(view.visibility, 'collapsed');
      assert.ok(!Object.prototype.hasOwnProperty.call(view, 'when'));
    }
  });

  test('base configuration creation is available from the palette, tree title and empty state', () => {
    const pkg = readPackageJson();
    const commandId = '1c-metadata-tree.configuration.createProject';
    assert.ok(pkg.contributes.commands.some((entry) => entry.command === commandId));
    assert.ok(!pkg.contributes.menus.commandPalette.some(
      (entry) => entry.command === commandId && entry.when === 'false',
    ));
    assert.deepStrictEqual(
      pkg.contributes.menus['view/title'].find((entry) => entry.command === commandId),
      { command: commandId, when: 'view == 1c-metadata-tree', group: 'navigation' },
    );
    const welcome = pkg.contributes.viewsWelcome.find((entry) => entry.view === '1c-metadata-tree');
    assert.ok(welcome);
    assert.ok(welcome.contents.includes(`command:${commandId}`));
  });

  test('test-only commands are absent from command and palette contributions', () => {
    const pkg = readPackageJson();
    const contributed = new Set<string>(
      pkg.contributes.commands.map((entry: { command: string }) => entry.command)
    );
    const palette = new Set<string>(
      pkg.contributes.menus.commandPalette.map((entry: { command: string }) => entry.command)
    );

    for (const commandId of TEST_COMMAND_IDS) {
      assert.ok(!contributed.has(commandId), `${commandId} must not be contributed`);
      assert.ok(!palette.has(commandId), `${commandId} must not be in commandPalette`);
    }
  });

  test('contributes every registered public Agent API command', () => {
    const root = repositoryRoot();
    const registered = registeredAgentCommandIds(root);
    const contributed = new Set<string>(
      readPackageJson().contributes.commands
        .map((entry: { command: string }) => entry.command)
        .filter((command: string) => command.startsWith('1c-metadata-tree.agent.')),
    );

    assert.strictEqual(registered.size, 111, 'Includes the task, repository, role-rights, static-form, syntax-help, child-listing, source-address, native-form, duplicate-object, compare/merge, distribution, and debug measure commands.');
    assert.strictEqual(contributed.size, 111, 'Manifest must contribute exactly the documented Agent API.');
    assert.deepStrictEqual([...contributed].sort(), [...registered].sort());
  });

  test('contributes the CFE borrow Agent command with its stable title', () => {
    const command = readPackageJson().contributes.commands.find(
      (entry) => entry.command === '1c-metadata-tree.agent.cfe.borrowObject',
    );
    assert.deepStrictEqual(command, {
      command: '1c-metadata-tree.agent.cfe.borrowObject',
      title: 'Agent: Заимствовать объект в CFE',
      category: 'CDT 41 Agent',
    });
  });

  test('shows CFE project creation only for a base configuration root', () => {
    const explorer = readPackageJson().contributes.menus['view/item/context'] as Array<{
      command: string;
      when?: string;
    }>;
    assert.deepStrictEqual(
      explorer.find((entry) => entry.command === '1c-metadata-tree.cfe.createProject'),
      {
        command: '1c-metadata-tree.cfe.createProject',
        when: 'view == 1c-metadata-tree && viewItem =~ /(^|\\s)cfeBaseConfiguration(\\s|$)/',
        group: '3_extension@-1',
      },
    );
  });

  test('declares EPF/ERF UI and hidden Agent commands with exact Explorer routing', () => {
    const pkg = readPackageJson();
    const contributed = new Set<string>(
      pkg.contributes.commands.map((entry: { command: string }) => entry.command),
    );
    for (const command of [
      '1c-metadata-tree.dumpExternalProcessor',
      '1c-metadata-tree.buildExternalProcessor',
      '1c-metadata-tree.agent.dumpExternalProcessor',
      '1c-metadata-tree.agent.buildExternalProcessor',
    ]) {
      assert.ok(contributed.has(command), command);
    }
    const palette = pkg.contributes.menus.commandPalette as Array<{
      command: string;
      when?: string;
    }>;
    for (const command of [
      '1c-metadata-tree.agent.dumpExternalProcessor',
      '1c-metadata-tree.agent.buildExternalProcessor',
    ]) {
      assert.deepStrictEqual(
        palette.find((entry) => entry.command === command),
        { command, when: 'false' },
      );
    }
    const explorer = pkg.contributes.menus['explorer/context'] as Array<{
      command: string;
      when?: string;
      group?: string;
    }>;
    assert.deepStrictEqual(
      explorer.filter((entry) => entry.command.includes('ExternalProcessor')),
      [
        {
          command: '1c-metadata-tree.dumpExternalProcessor',
          when: 'resourceExtname == .epf || resourceExtname == .erf',
          group: '1c_tools@1',
        },
        {
          command: '1c-metadata-tree.buildExternalProcessor',
          when: 'resourceExtname == .xml',
          group: '1c_tools@2',
        },
      ],
    );
  });

  test('exposes empty EPF/ERF creation and embedded export from the intended tree surfaces', () => {
    const pkg = readPackageJson();
    const createCommand = '1c-metadata-tree.createExternalArtifactProject';
    const exportCommand = '1c-metadata-tree.exportEmbeddedArtifact';
    assert.ok(pkg.contributes.commands.some((entry) => entry.command === createCommand));
    assert.ok(pkg.contributes.commands.some((entry) => entry.command === exportCommand));
    assert.ok(!pkg.contributes.menus.commandPalette.some(
      (entry) => entry.command === createCommand && entry.when === 'false',
    ));
    assert.deepStrictEqual(
      pkg.contributes.menus['view/title'].find((entry) => entry.command === createCommand),
      { command: createCommand, when: 'view == 1c-metadata-tree', group: 'navigation@1' },
    );
    const welcome = pkg.contributes.viewsWelcome.find((entry) => entry.view === '1c-metadata-tree');
    assert.ok(welcome?.contents.includes(`command:${createCommand}`));
    assert.deepStrictEqual(
      pkg.contributes.menus.commandPalette.find((entry) => entry.command === exportCommand),
      { command: exportCommand, when: 'false' },
    );
    const contextMenu = pkg.contributes.menus['view/item/context'] as Array<{
      command: string;
      when?: string;
      group?: string;
    }>;
    assert.deepStrictEqual(contextMenu.find((entry) => entry.command === exportCommand), {
      command: exportCommand,
      when: 'view == 1c-metadata-tree && viewItem =~ /externalArtifactSource/',
      group: '1c_tools@3',
    });
  });

  test('registers test-only commands only in ExtensionMode.Test', () => {
    for (const mode of [vscode.ExtensionMode.Production, vscode.ExtensionMode.Development]) {
      resetVscodeTestState();
      registerLeadingCommands(mode);
      for (const commandId of TEST_COMMAND_IDS) {
        assert.ok(
          !vscodeTestState.registeredCommandIds.includes(commandId),
          `${commandId} unexpectedly registered in mode ${mode}`
        );
      }
    }

    resetVscodeTestState();
    registerLeadingCommands(vscode.ExtensionMode.Test);
    for (const commandId of TEST_COMMAND_IDS) {
      assert.ok(
        vscodeTestState.registeredCommandIds.includes(commandId),
        `${commandId} must be registered in test mode`
      );
    }
  });

  test('ships dist entrypoint while ignoring and excluding legacy build output and dist test artifacts', () => {
    const root = repositoryRoot();
    const pkg = readPackageJson();
    const gitignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf-8').split(/\r?\n/);
    const vscodeignore = fs.readFileSync(path.join(root, '.vscodeignore'), 'utf-8').split(/\r?\n/);

    assert.strictEqual(pkg.main, './dist/extension.js');
    assert.ok(gitignore.includes('build/'));
    assert.ok(vscodeignore.includes('build/**'));
    assert.ok(vscodeignore.includes('dist/**/test/**'), '.vscodeignore must exclude dist/**/test/**');
    assert.ok(vscodeignore.includes('dist/**/*.test.*'), '.vscodeignore must exclude dist/**/*.test.*');
  });
});

let manifestTreeViewId = 0;

function registerLeadingCommands(extensionMode: vscode.ExtensionMode): void {
  const extensionContext: vscode.ExtensionContext = {
    ...createFakeExtensionContext(),
    extensionMode,
  };
  const treeDataProvider = new MetadataTreeDataProvider();
  const treeView = vscode.window.createTreeView(`manifest-contracts-test-${manifestTreeViewId++}`, {
    treeDataProvider,
  });
  const propertiesProvider = new PropertiesProvider(
    extensionContext,
    treeDataProvider,
    new TypeEditorProvider(extensionContext),
  );
  const fixture = createExtensionStateFixture({ treeDataProvider, treeView, propertiesProvider }, extensionContext);
  registerUtilityCommandsLeading({
    state: createUtilityCommandsContext(fixture.state),
    loadMetadataTree: async () => undefined,
    extensionContext,
  });
}

function readPackageJson(): PackageManifest {
  return JSON.parse(fs.readFileSync(path.join(repositoryRoot(), 'package.json'), 'utf-8')) as PackageManifest;
}

function repositoryRoot(): string {
  return path.resolve(__dirname, '../../..');
}

function registeredAgentCommandIds(root: string): Set<string> {
  const registrySources = [
    path.join(root, 'src', 'agent', 'agentCommands.ts'),
    path.join(root, 'src', 'agent', 'agentSkdCommands.ts'),
    path.join(root, 'src', 'agent', 'agentCompareCommands.ts'),
    path.join(root, 'src', 'agent', 'agentDistributionCommands.ts'),
    path.join(root, 'src', 'agent', 'agentDebugMeasureCommands.ts'),
    path.join(root, 'src', 'agent', 'agentCfeProjectOperations.ts'),
    path.join(root, 'src', 'agent', 'agentSupportOperations.ts'),
  ];
  return new Set(registrySources.flatMap((sourcePath) => {
    const source = fs.readFileSync(sourcePath, 'utf8');
    return [...source.matchAll(/['"](1c-metadata-tree\.agent\.[A-Za-z0-9_.-]+)['"]/g)]
      .map((match) => match[1]);
  }));
}
