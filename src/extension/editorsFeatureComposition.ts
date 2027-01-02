import * as vscode from 'vscode';
import type { ExtensionState } from '../state/extensionState';
import type { ExtensionRuntimeHandles } from '../state/extensionStateComposition';
import { TypeEditorProvider } from '../providers/typeEditorProvider';
import { RolesRightsEditorProvider } from '../rolesEditor/rolesRightsEditorProvider';
import { CompositionEditorProvider } from '../compositionEditor/compositionEditorProvider';
import { SubsystemStrategy } from '../compositionEditor/strategies/subsystemStrategy';
import { ExchangePlanStrategy } from '../compositionEditor/strategies/exchangePlanStrategy';
import { CommonAttributeStrategy } from '../compositionEditor/strategies/commonAttributeStrategy';
import { FunctionalOptionStrategy } from '../compositionEditor/strategies/functionalOptionStrategy';
import { FilterCriterionStrategy } from '../compositionEditor/strategies/filterCriterionStrategy';
import { SubsystemCommandInterfaceProvider } from '../subsystemCommandInterfaceEditor';
import { XdtoPackageEditorProvider } from '../xdtoPackageEditor';
import { HttpServiceEditorProvider } from '../httpServiceEditor';
import { WebServiceEditorProvider } from '../webServiceEditor';
import { IntegrationServiceEditorProvider } from '../integrationServiceEditor';
import { ExternalDataSourceEditorProvider } from '../externalDataSourceEditor';
import { BusinessProcessEditorProvider } from '../businessProcessEditor';
import { TaskEditorProvider } from '../taskEditor';
import { LocalizationEditorProvider } from '../localizationEditor';
import { PropertiesProvider } from '../providers/propertiesProvider';
import { FormEditorProvider } from '../formEditor/formEditorProvider';
import { MxlPreviewProvider } from '../mxlPreview/mxlPreviewProvider';
import {
  TEMPLATE_EDITOR_VIEW_TYPE,
  TemplateEditorProvider,
} from '../templateEditor/templateEditorProvider';
import { registerTemplateDiffCommands } from '../templateEditor/templateDiffPanel';
import { registerFormDiffCommands } from '../formEditor/formDiffPanel';
import { MetadataType } from '../models/treeNode';
import { Logger } from '../utils/logger';

export interface EditorsFeatureCompositionDependencies {
  readonly context: vscode.ExtensionContext;
  readonly state: ExtensionState;
  readonly loadMetadataTree: () => Promise<void>;
  readonly invalidateTreeCacheOnly: (configPath: string) => Promise<void>;
  readonly registerDisposable: (name: string, disposable: vscode.Disposable) => void;
  readonly publish: (partial: Partial<ExtensionRuntimeHandles>) => void;
}

/** Instantiates and registers all metadata, custom, and specialized editors beside the composition root. */
export function createEditorsFeatureComposition(deps: EditorsFeatureCompositionDependencies): void {
  const { context, state, registerDisposable, publish } = deps;
  const registerHandle = <K extends keyof ExtensionRuntimeHandles>(
    key: K,
    instance: NonNullable<ExtensionRuntimeHandles[K]> & vscode.Disposable,
  ): void => {
    registerDisposable(String(key), instance);
    publish({ [key]: instance } as Partial<ExtensionRuntimeHandles>);
  };

  const compositionDeps = {
    loadMetadataTree: deps.loadMetadataTree,
    invalidateTreeCacheOnly: deps.invalidateTreeCacheOnly,
  };

  registerHandle('typeEditorProvider', new TypeEditorProvider(context));
  registerHandle('rolesRightsEditorProvider', new RolesRightsEditorProvider(context));
  registerHandle('subsystemCompositionEditorProvider', new CompositionEditorProvider(context, compositionDeps, SubsystemStrategy));
  registerHandle('exchangePlanCompositionEditorProvider', new CompositionEditorProvider(context, compositionDeps, ExchangePlanStrategy));
  registerHandle('commonAttributeCompositionEditorProvider', new CompositionEditorProvider(context, compositionDeps, CommonAttributeStrategy));
  registerHandle('functionalOptionCompositionEditorProvider', new CompositionEditorProvider(context, compositionDeps, FunctionalOptionStrategy));
  registerHandle('filterCriterionCompositionEditorProvider', new CompositionEditorProvider(context, compositionDeps, FilterCriterionStrategy));
  registerHandle('subsystemCommandInterfaceProvider', new SubsystemCommandInterfaceProvider(context));
  registerHandle('xdtoPackageEditorProvider', new XdtoPackageEditorProvider(context));
  registerHandle('httpServiceEditorProvider', new HttpServiceEditorProvider(context));
  registerHandle('webServiceEditorProvider', new WebServiceEditorProvider(context));
  registerHandle('integrationServiceEditorProvider', new IntegrationServiceEditorProvider(context));
  registerHandle('externalDataSourceEditorProvider', new ExternalDataSourceEditorProvider(context));
  registerHandle('businessProcessEditorProvider', new BusinessProcessEditorProvider(context));
  registerHandle('taskEditorProvider', new TaskEditorProvider(context));
  registerHandle('localizationEditorProvider', new LocalizationEditorProvider(context));

  const propertiesProvider = new PropertiesProvider(
    context,
    state.treeDataProvider!,
    state.typeEditorProvider!,
    (payload) => {
      state.formEditorProvider?.applySelectionPropertyChange(payload);
    },
    (payload) => {
      state.formEditorProvider?.gotoEventHandler(payload);
    },
    (payload) => {
      state.formEditorProvider?.createEventHandler(payload);
    },
  );
  registerDisposable('propertiesProvider', propertiesProvider);
  publish({ propertiesProvider });

  if (state.treeView) {
    const treeSelectionDisposable = state.treeView.onDidChangeSelection(async (e) => {
      if (e.selection.length > 0) {
        const selectedNode = e.selection[0];
        Logger.debug(`Tree selection changed: ${selectedNode.name}`);

        if (selectedNode.type === MetadataType.Role && selectedNode.filePath) {
          if (state.rolesRightsEditorProvider?.isOpen()) {
            await state.rolesRightsEditorProvider.updateIfOpen(selectedNode);
          }
        } else if (state.propertiesProvider?.isOpen()) {
          await state.propertiesProvider.updateIfOpen(selectedNode);
        }
      }
    });
    registerDisposable('treeSelectionDisposable', treeSelectionDisposable);
  }

  const formEditor = new FormEditorProvider((payload) => {
    if (state.propertiesProvider) {
      void state.propertiesProvider.showFormSelectionProperties(payload);
    }
  });
  registerDisposable('formEditorProviderInstance', formEditor);
  publish({ formEditorProvider: formEditor });
  registerDisposable(
    'formEditorProvider',
    vscode.window.registerCustomEditorProvider('1c-form-editor', formEditor, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  const mxlPreview = new MxlPreviewProvider();
  registerDisposable(
    'mxlPreviewProvider',
    vscode.window.registerCustomEditorProvider('1c-mxl-preview', mxlPreview, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: true,
    }),
  );
  publish({ mxlPreviewProvider: mxlPreview });

  registerDisposable(
    'templateEditorProvider',
    vscode.window.registerCustomEditorProvider(
      TEMPLATE_EDITOR_VIEW_TYPE,
      new TemplateEditorProvider(context.extensionUri),
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
  );
  for (const disposable of registerTemplateDiffCommands(context.extensionUri)) {
    registerDisposable('templateDiffCommand', disposable);
  }
  for (const disposable of registerFormDiffCommands(context.extensionUri)) {
    registerDisposable('formDiffCommand', disposable);
  }
}
