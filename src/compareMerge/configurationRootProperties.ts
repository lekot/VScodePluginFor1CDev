export {
  CONFIGURATION_ROOT_PROPERTIES_GROUP_ID,
  CONFIGURATION_ROOT_PROPERTIES_NODE_ID_PREFIX,
  isConfigurationRootPropertiesNodeId,
  projectConfigurationRootProperties,
} from './configurationRootPropertiesProjection';
export { configurationRootPropertyPolicies, getConfigurationRootPropertyPolicy, isConfigurationRootWritablePair } from './configurationRootPropertiesPolicy';
export { resolveConfigurationRootReference, selectedConfigurationRootMetadataDelta } from './configurationRootPropertiesReferenceResolver';
export type {
  ConfigurationRootKind,
  ConfigurationRootMetadataSelectionAction,
  ConfigurationRootMetadataSelectionDelta,
  ConfigurationRootPropertiesHostContext,
  ConfigurationRootPropertiesInput,
  ConfigurationRootPropertiesMaterializerInput,
  ConfigurationRootPropertiesOutput,
  ConfigurationRootPropertiesProjection,
  ConfigurationRootPropertiesSideSnapshot,
  ConfigurationRootPropertyPolicy,
  ConfigurationRootPropertySelection,
  ConfigurationRootReferenceCatalog,
  ConfigurationRootReferenceDescriptor,
  ConfigurationRootReferenceResolution,
  ConfigurationRootWritableField,
  ConfigurationRootWritablePair,
} from './configurationRootPropertiesTypes';
