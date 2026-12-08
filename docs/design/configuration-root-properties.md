# Configuration root properties compare and merge

## Status

Accepted design for the initial field matrix; implementation pending. No implementation, tests, or native round-trip checks are claimed for this documentation task.

## Scope

Add explicit comparison and selective merge for the `Properties` directly owned by the root `Configuration` in `Configuration.xml`.

- Support CF↔CF and CFE↔CFE pairs. Permit mixed CF↔CFE comparison only for properties proven to belong to the schema intersection for the target root kind and format version. A property that does not apply to one side remains visible as read-only.
- Keep root kind, CFE `ObjectBelonging`, root UUID, and root `Name` visible as identity fields. They remain read-only in this tranche; root renaming and UUID migration are separate work.
- Compare root identity fields from the raw snapshots. Normalize source `Name` and UUID only in a virtual parse copy used to compare other root properties. Retain the original target and source bytes, hashes, and witnesses for materialization and drift checks.
- Compare scalar values directly and compare/union `LocalString` values by language, retaining target-only languages. CF `NamePrefix` is a scalar replacement with ordinary schema validation; CFE and mixed-root `NamePrefix` stay read-only until the own-object naming dependency below is validated. Permit other collection and reference changes only for closed, field-specific policies backed by the local format specifications. Unknown properties, shapes, and namespace forms stay read-only.
- Keep EDT excluded.
- Keep the existing `ConfigurationExtensionPurpose` mapping on its current `ExtensionRootPurposeSelection` API and admission/version path. The new CFE `2.17` field window must not gate or narrow that existing behavior, including native CFE `2.20` and its existing tests.

The properties `DefaultLanguage`, `DefaultRoles`, `Content`, `UsePurposes`, and `StandaloneConfigurationRestrictionRoles` currently lack root-property validation in the generic reference scanner. Their policy is fixed below: `UsePurposes` is an enum collection, while only `DefaultLanguage` and `DefaultRoles` are metadata references. `Content` and `StandaloneConfigurationRestrictionRoles` stay read-only until their exact item schema is proven.

## Initial field matrix

### Format envelope

- **CF:** the local configuration specification documents and verifies root property behavior for format versions `2.17`–`2.21`, and states that the root `Properties` set is identical across that window. Earlier formats `2.13`–`2.16` are outside this initial writable window because their root schema was not fully studied.
- **New CFE root fields:** the local extension specification covers format `2.17` on platforms `8.3.17`–`8.3.24`. No later CFE window is claimed for the new field policy.
- **Existing purpose lane:** this new-field window does not change the current CFE format admission or purpose behavior. The current extension index accepts formats `2.17`–`2.21`; `ConfigurationExtensionPurpose` remains governed by that existing path, including format `2.20`.
- **Mixed CF↔CFE:** initially writable only for a field in the documented common schema at CF `2.17` ↔ CFE `2.17`. Other cross-version pairs remain read-only until the exact pair is proven by native import/check/re-export.
- An absent optional CFE element is preserved as absent. Creating or deleting an optional root property requires an explicit field policy and native proof for that presence transition.

### Existing purpose lane (unchanged)

`ConfigurationExtensionPurpose` is excluded from the new root-property field matrix. It continues through `projectExtensionRootPurpose` and `ExtensionRootPurposeSelection`, with its current CFE-only behavior and valid values `Customization`, `Patch`, and `AddOn`. Do not impose the new-property `2.17` window on this lane. The current extension index accepts CFE formats `2.17`–`2.21`, and the existing `extensionRootPurposeMerge` fixtures default to `2.20`; both that path and its tests remain unchanged.

### Writable initial matrix

| Field names | Shape and applicability | Stable key, target type, or enum values | Allowed operation and constraints |
| --- | --- | --- | --- |
| `Comment`, `Vendor`, `Version` | `xs:string`; CF `2.17`–`2.21`, CFE `2.17` | No item key or reference target. | Selective scalar replacement. Mixed pairs only at CF `2.17` ↔ CFE `2.17`. These ordinary scalars need root descriptor witnesses only, not metadata inventory witnesses. |
| `NamePrefix` | `xs:string`; CF `2.17`–`2.21` only. | No item key or reference target. | CF↔CF scalar replacement with ordinary schema validation. CFE and all mixed pairs are read-only in the initial matrix because CFE own-object transfer validates names against the target prefix. |
| `UpdateCatalogAddress`, `AdditionalFullTextSearchDictionaries` | `xs:string`; CF `2.17`–`2.21`; absent from CFE root schema. | No item key or reference target. | Selective scalar replacement for CF↔CF only. |
| `Synonym`, `BriefInformation`, `DetailedInformation`, `Copyright`, `VendorInformationAddress`, `ConfigurationInformationAddress` | `LocalString`; CF `2.17`–`2.21`, CFE `2.17` | `v8:lang` language code. | Compare and union per language; retain target-only languages. Select changed languages individually. |
| `IncludeHelpInContents`, `UseManagedFormInOrdinaryApplication`, `UseOrdinaryFormInManagedApplication` | `xs:boolean`; CF `2.17`–`2.21`; absent from CFE. | Exact values `true` and `false`. | Selective scalar replacement for CF↔CF only. |
| `ScriptVariant` | Enum; CF `2.17`–`2.21`, CFE `2.17` | `Russian`, `English`. | Selective scalar replacement. |
| `DataLockControlMode` | Enum; CF `2.17`–`2.21` only. | `Managed`, `Automatic`. | Selective scalar replacement for CF↔CF only. |
| `ObjectAutonumerationMode` | Enum; CF `2.17`–`2.21` only. | `NotAutoFree`, `AutoFree`. | Selective scalar replacement for CF↔CF only. |
| `ModalityUseMode` | Enum; CF `2.17`–`2.21` only. | `DontUse`, `Use`, `UseWithWarnings`. | Selective scalar replacement for CF↔CF only. |
| `SynchronousPlatformExtensionAndAddInCallUseMode` | Enum; CF `2.17`–`2.21` only. | `DontUse`, `Use`. | Selective scalar replacement for CF↔CF only. |
| `DatabaseTablespacesUseMode` | Enum; CF `2.17`–`2.21` only; the local version history places its introduction somewhere in `2.13`–`2.16`, but does not identify the exact step. | `DontUse`, `Use`. | Selective scalar replacement only inside the verified CF window; earlier formats remain read-only. |
| `MainClientApplicationWindowMode` | Enum; CF `2.17`–`2.21` only. | `Normal`, `Fullscreen`, `Kiosk`. | Selective scalar replacement for CF↔CF only. |
| `DefaultLanguage` | Single metadata reference; required in CF `2.17`–`2.21`, optional in CFE `2.17`. | Target type `Language`; canonical key `Language.<Name>`. | Replace the single reference only when it resolves in the resulting target metadata, proven base, or same-preview additions. Reject missing, removed, or ambiguous targets. Preserve optional CFE absence unless a proven policy allows a presence transition. |
| `DefaultRoles` | Metadata-reference collection; required in CF `2.17`–`2.21`, optional in CFE `2.17`. | Each documented `xr:Item` is an `xr:MDObjectRef`; target type `Role`; key `Role.<Name>`. | Additive union retains target-only roles. Validate every selected reference in the resulting target state. Individual removals are separate destructive actions. No reorder operation unless a native proof establishes order semantics. |
| `UsePurposes` | Enum collection; required in CF `2.17`–`2.21`, optional in CFE `2.17`. It is not a metadata-reference collection. | CF values: `PlatformApplication`, `MobilePlatformApplication`. CFE local root table names `PlatformApplication`; `MobilePlatformApplication` is not admitted for CFE without native proof. Key is the enum value. | CF: additive union, retain target-only values, and make removals separate destructive actions. CFE: keep read-only until native root fixture confirms the item serialization and full enum domain. Mixed: only values writable on both sides, after CFE proof. No reorder operation. |
| `UsedMobileApplicationFunctionalities` | Collection of `app:functionality` records with an `app:functionality` enum name and `app:use` boolean; CF `2.17`–`2.21` only. | Stable key is the functionality enum name. The closed domain is listed immediately below; `TextToSpeech` is available only in format `2.20` and later. Unknown names are not admitted. | Add by functionality name; replace the `use` boolean for an existing key; removals are separate destructive actions. No positional pairing or reorder. Reject a source-only `TextToSpeech` value for CF formats below `2.20`. |
### Explicitly read-only initial matrix

| Field names | Shape and applicability from local specification | Why no write is allowed yet |
| --- | --- | --- |
| Root tag/kind, root `Name`, root UUID attribute; CFE `ObjectBelonging` | Root identity; CFE specifies `ObjectBelonging = Adopted`. | Identity fields are explicit and visible, but immutable in this tranche. |
| `DefaultRunMode` | Enum; CF and CFE documented. The local tables name `ManagedApplication`. | The full enum value set is not established. |
| `CompatibilityMode`, `InterfaceCompatibilityMode` | Enum; CF root. The local tables give `Version8_3_24` for `CompatibilityMode`, and `Taxi` / `TaxiEnableVersion8_2` for CF `InterfaceCompatibilityMode`; the CFE sample gives `TaxiEnableVersion8_2`. | Full enum domains and any target-version gates are not established. |
| `ConfigurationExtensionCompatibilityMode` | Enum; CF and CFE documented. Examples include `Version8_3_17` and `Version8_3_24`; the local configuration specification records platform-dependent serialization. | Value set is not closed and the emitted value changes with the exporting platform. Keep read-only to avoid platform-only diffs. |
| `KeepMappingToExtendedConfigurationObjectsByIDs` | `xs:boolean`; CFE `2.17` only. | The field is documented, but its mapping consequences are not proven by the local spec. Require native acceptance before enabling writes. |
| `NamePrefix` on CFE `2.17` and in any mixed CF↔CFE pair | `xs:string`; the field exists in both root schemas. | No item key or metadata-reference target. | Read-only in the initial matrix because `src/compareMerge/extensions/extensionTransfer.ts:449–452` requires each own incoming object name to start with `target.namePrefix`. A changed prefix can invalidate retained own objects or selected additions. This is a code-level naming dependency, not a claimed platform prohibition. |
| `CommonSettingsStorage`, `ReportsUserSettingsStorage`, `ReportsVariantsStorage`, `FormDataSettingsStorage`, `DynamicListsUserSettingsStorage`, `URLExternalDataStorage` | Metadata references; CF `2.17`–`2.21` only. | The local root table does not provide a complete target-type and reference-shape contract for each field. Keep read-only until field-specific target types and witness rules are proven. |
| `DefaultReportForm`, `DefaultReportVariantForm`, `DefaultReportSettingsForm`, `DefaultReportAppearanceTemplate`, `DefaultDynamicListSettingsForm`, `DefaultSearchForm`, `DefaultDataHistoryChangeHistoryForm`, `DefaultDataHistoryVersionDataForm`, `DefaultDataHistoryVersionDifferencesForm`, `DefaultCollaborationSystemUsersChoiceForm`, `DefaultConstantsForm`, `DefaultInterface`, `DefaultStyle` | Metadata references; CF `2.17`–`2.21` only. | Exact target metadata type and/or version domain is not closed for every field in the local root table. Keep read-only until each field has an explicit reference policy. |
| `Content` | Collection; CF root only. The local configuration specification says it is usually empty and used with extensions, but does not specify root item shape or key. | Read-only until exact root item schema, key, and native behavior are documented. Not the `Content` of a nested metadata object. |
| `StandaloneConfigurationRestrictionRoles` | Collection; CF root only. CFE explicitly omits the property. | The local configuration specification does not provide item encoding, stable key, or reference validation details. Read-only until exact spec/native proof. |
| `RequiredMobileApplicationPermissions`, `MobileApplicationURLs`, `AllowedIncomingShareRequestTypes` | Collections; CF root only. `AllowedIncomingShareRequestTypes` is present from `2.17`, but its item shape/domain is not specified here. | Read-only until item shape, key, version domain, and any reference or enum set are closed. |
| `ConfigurationExtensionPurpose` on CF; `CompatibilityMode`, `DataLockControlMode`, `ObjectAutonumerationMode`, `ModalityUseMode`, `SynchronousPlatformExtensionAndAddInCallUseMode`, `DatabaseTablespacesUseMode`, `MainClientApplicationWindowMode`, `UpdateCatalogAddress`, `IncludeHelpInContents`, `UseManagedFormInOrdinaryApplication`, `UseOrdinaryFormInManagedApplication`, `Content`, `StandaloneConfigurationRestrictionRoles` on CFE | Absent from that root-kind schema per local specifications. | Read-only and not synthesized for the inapplicable root kind. |
| `MainClientApplicationWindowInterfaceVariant`, `ClientApplicationTheme`, `ClientApplicationWindowsOpenVariant`, `Version85InterfaceMigrationMode`, `Caption`, `ShortCaption`, and the eight `Auxiliary*Form` properties | Introduced in CF format `2.21`; local version notes list names but do not close all types, enum domains, or reference targets. | Read-only pending exact field schemas and native round-trip proof. |
| Any unlisted property, unknown namespace, duplicate property, or unknown collection item | Unknown. | Read-only; no fallback to generic subtree copy. |

The local configuration specification lists these known `UsedMobileApplicationFunctionalities` keys: `Biometrics`, `Location`, `BackgroundLocation`, `BluetoothPrinters`, `WiFiPrinters`, `Contacts`, `Calendars`, `PushNotifications`, `LocalNotifications`, `InAppPurchases`, `PersonalComputerFileExchange`, `Ads`, `NumberDialing`, `CallProcessing`, `CallLog`, `AutoSendSMS`, `ReceiveSMS`, `SMSLog`, `Camera`, `Microphone`, `MusicLibrary`, `PictureAndVideoLibraries`, `AudioPlaybackAndVibration`, `BackgroundAudioPlaybackAndVibration`, `InstallPackages`, `OSBackup`, `ApplicationUsageStatistics`, `BarcodeScanning`, `BackgroundAudioRecording`, `AllFilesAccess`, `Videoconferences`, `NFC`, `DocumentScanning`, `SpeechToText`, `Geofences`, `IncomingShareRequests`, `AllIncomingShareRequestsTypesProcessing`, and `TextToSpeech` (format `2.20`+). The writable policy is intentionally closed to this list; the source describes the entries as known, not exhaustive. Any value outside it stays read-only until specified or proven natively.

### Future CFE `NamePrefix` contract (outside the initial writable matrix)

Before CFE or mixed-root `NamePrefix` can become writable, validate the proposed prefix against the resulting CFE own-object names: target own objects retained after selected removals plus own objects from selected additions. Exclude adopted/borrowed objects, matching the existing transfer rule. Every resulting own name must satisfy `startsWith(proposedPrefix ?? '')`; otherwise block the prefix action and its dependent selected additions. Require native/tool proof of the complete compare-to-preview-to-execute behavior before changing the read-only row. The name-set check is specific to `NamePrefix`; it does not add metadata inventory witnesses to ordinary scalar fields such as `Comment` or `Vendor`. If implemented later, witness only the root hashes and the exact target/source object descriptors used to establish the resulting own-name set.

## Current code and format facts

- `extensionRootPurpose.ts` compares only CFE root purpose. It creates a virtual source copy with root `Name` and UUID aligned to the target, then delegates semantic XML comparison to `metadataXmlAdapter`. It has no new-field `2.17` gate; the extension index currently accepts formats `2.17`–`2.21`.
- `extensionRootPurposeMaterializer.ts` accepts only the purpose patch, rebases it on the captured target bytes, and applies it with `applySelectedXmlPatches`. `extensionMaterializer.ts` already combines CFE registration mutations and the purpose patch into one captured `Configuration.xml` write.
- `metadataXmlAdapter` already supplies the semantic XML tree, identity checks, patch candidates, and source witnesses. Its current root-property use does not provide the required closed root field policy or full root reference validation.
- In the ordinary CF path, `linkedDesignerPackageIndex.ts` captures both root descriptors and registration state. `linkedDesignerMaterializer.ts` collects selected registrations, and `linkedDesignerPackageWrites.ts` builds one captured root configuration write. `configurationCompareService.ts` is the compare integration point for CF root nodes and candidates.
- `applySelectedXmlPatches` accepts a batch of non-overlapping XML patches. The root-property design should reuse the current DOM, semantic adapter, patch, preview, and executor primitives.
- `configuration-root-modules.md` owns CF root BSL modules and explicitly leaves root properties to this tranche.

The local specifications `C:\reps\cc-1c-skills\docs\1c-configuration-spec.md` and `C:\reps\cc-1c-skills\docs\1c-extension-spec.md` are authoritative for field names and shapes. If a field's applicability, optionality, collection identity, or target-version behavior is not explicit there, require a native import/check/re-export proof before adding it to the writable policy. Until then it remains read-only.

## Design decision

Use an explicit Configuration root-property policy with the existing semantic adapter and XML patch execution. Keep root properties in the root-specific compare and materialization path; do not broaden generic metadata XML rules by local name.

| Option | Trade-off | Decision |
| --- | --- | --- |
| A. Treat the entire `Properties` subtree as a generic patch | Small apparent change, but root references, schema applicability, identity, and unknown shapes are not guarded. | Reject. |
| B. Add a separate root XML parser, diff engine, and writer | Could encode root rules independently, but duplicates DOM, semantic comparison, patch, and witness behavior. | Reject. |
| C. Add a closed root-field policy and reuse the semantic adapter and captured patch execution | Adds explicit schema and reference policy while reusing established XML, preview, and write behavior. | Choose. |

### Data flow

```mermaid
flowchart LR
  A[CF or CFE compare] --> B[Capture raw Configuration.xml snapshots]
  B --> C[Validate root kind, namespace, identity, and format version]
  C --> D[Build virtual source copy with target Name and UUID]
  D --> E[Closed root-property policy and metadataXmlAdapter]
  E --> F[Property nodes and host-owned patch selections]
  F --> G[Validate references against target, proven base, and selected additions]
  G --> H[Compose selected root patches with root registration mutations]
  H --> I[One captured Configuration.xml candidate]
  I --> J[Preview and execute with root and used-reference witnesses]
```

## Contracts

These are the proposed boundaries; implementation must preserve the existing adapter and materializer contracts.

- `ConfigurationRootPropertyPolicy` identifies the exact property name, applicable root kinds and format versions, value shape (`scalar`, `LocalString`, `reference`, or `collection`), and the allowed merge operation. Every collection policy declares a stable item key. No positional pairing is permitted.
- `ConfigurationRootPropertySelection` carries a compare-time node ID, target and source root hashes, the applicable root kinds and versions, and a host-created `ExecutableCandidateFactory`. A webview selection never supplies XML paths, patch payloads, reference inventories, or identity values.
- `ConfigurationRootPropertiesProjection` returns root identity/property nodes, the host-owned selections keyed by node ID, and diagnostics. Unsupported or ambiguous fields appear read-only with a blocking reason when selected.
- `ConfigurationRootPropertiesOutput` contains the resulting `Configuration.xml` bytes and the deduplicated `MergeFileWitness` set.
- `projectConfigurationRootProperties(input: ConfigurationRootPropertiesInput): Promise<ConfigurationRootPropertiesProjection>` is the shared root-field projection boundary. It dispatches only fields admitted by the closed policy and delegates XML semantics to `metadataXmlAdapter`.
- `buildConfigurationRootPropertiesOutput(input: ConfigurationRootPropertiesMaterializerInput): Promise<ConfigurationRootPropertiesOutput | { diagnostic: CompareMessage }>` is the root-file composition boundary. It receives the captured target bytes, selected root-property patches, any selected root registration mutations, the reference catalog, and the existing CFE purpose selection when applicable. It emits one root output or a diagnostic; it never emits a partial root file.
- Existing `ExtensionRootPurposeSelection` behavior and tests remain supported. Purpose stays a distinct existing API selection and is composed with the new root-property patches in the same root output.

### Reference and collection rules

- Build a reference catalog once per comparison side. Resolve each selected reference in the resulting target state using target metadata, a separately proven base, and additions selected in the same preview. Exclude metadata removed by the selected operation. Missing, removed, and ambiguous target references block the affected root action.
- Attach both compare-time `Configuration.xml` hashes to root candidates; these hashes also guard the root registrations. Add metadata descriptor witnesses only for references actually used by a selected root-property action. Ordinary scalar properties such as `Comment` and `Vendor` do not acquire witnesses for the full metadata inventory. A future writable CFE `NamePrefix` action has its own exact own-name descriptor dependency.
- Pair collection items only by the stable key declared for that property. Additive union preserves target-only members. Deletion and reorder actions are independently selectable and use the existing destructive confirmation behavior. Whole-list replacement is not the safe default.
- Apply all selected non-overlapping root property patches and root registration changes against the captured target descriptor, then produce exactly one captured `Configuration.xml` write. If the same batch contains BSL changes, BSL files remain their own artifacts; they do not create extra root descriptor writes.

## Safety and compatibility

- Root kind, CFE `ObjectBelonging`, root UUID, and root `Name` remain explicit read-only identity fields. The source identity normalization is temporary and applies only to the parse copy used for other properties.
- Retain both raw root descriptors and their compare-time hashes. Verify root and used-reference witnesses before preview and again before execution. Drift at either point blocks the complete approved output set.
- Respect the existing BOM and line-ending policy. Do not alter the source descriptor.
- A wrong root kind or unsupported format version makes the affected property read-only. A property present only on the source can be selected only when its field policy proves support for the target kind and version.
- An unexpected namespace, duplicate root property, duplicate or ambiguous collection item, unsupported shape, or overlapping patch blocks affected root selections. Root-file composition is atomic: emit no partial `Configuration.xml` candidate.
- Parse each root descriptor once per side. Build the reference inventory once per compare, with no whole-inventory scan per scalar property.

## Implementation plan

### Commit 1 — Add the closed root-property projection

**Files**

- `src/compareMerge/configurationRootProperties.ts` — define the root field policy, identity projection, virtual source alignment, and shared projection contract.
- `src/compareMerge/configurationCompareService.ts` — add CF root property nodes and host-owned candidates to the existing compare projection.
- `src/compareMerge/extensions/extensionSemanticProjection.ts` — expose CFE and permitted mixed-root property nodes while retaining the existing purpose node.
- `src/compareMerge/extensions/extensionTransfer.ts` and `src/compareMerge/linkedDesignerTypes.ts` — carry the host-owned selection contracts to each existing materializer.
- `test/suite/compareMerge/configurationCompareService.test.ts`, `test/suite/compareMerge/extensionCompare.test.ts`, `test/suite/compareMerge/extensionRootPurposeMerge.test.ts`, and `test/suite/compareMerge/semanticXmlDeepMerge.test.ts` — extend the existing registered suites for policy, projection, purpose compatibility, and patch composition. Do not add a new suite or change suite registration.

**Changes**

Implement exactly the writable rows and read-only rows in the new-field matrix. Its CFE `2.17` window does not apply to the existing purpose lane. Do not add property names, enum values, item serializers, target types, root-kind pairs, or format pairs beyond the matrix. Keep CFE and mixed-root `NamePrefix` read-only until its separate future contract is proven and reviewed. Change the matrix only when the local specification or native import/check/re-export provides evidence; any such expansion requires a new Root Spec Review. Verify scalar comparison, per-language `LocalString` comparison and union, source-only field handling, root identity display, CF↔CF and CFE↔CFE behavior, and mixed-root schema intersection.

**Contracts**

`ConfigurationRootPropertyPolicy`, `ConfigurationRootPropertySelection`, `ConfigurationRootPropertiesProjection`, and `projectConfigurationRootProperties(input)` as defined above. Existing `ExtensionRootPurposeSelection` remains unchanged.

### Commit 2 — Compose root properties with registrations and references

**Files**

- `src/compareMerge/configurationRootPropertiesMaterializer.ts` — validate selected root properties and compose their XML patches into one root output.
- `src/compareMerge/linkedDesignerMaterializer.ts` and `src/compareMerge/linkedDesignerPackageWrites.ts` — compose CF root-property changes with selected root registrations.
- `src/compareMerge/extensions/extensionMaterializer.ts` and `src/compareMerge/extensions/extensionRootPurposeMaterializer.ts` — compose CFE root-property changes, registrations, and the existing purpose selection into one root output.
- `src/compareMerge/adapters/metadataReferenceContext.ts` — extend or expose only the root-specific reference catalog needed by this policy; do not make local-name rules global.
- `test/suite/compareMerge/configurationCompareService.test.ts`, `test/suite/compareMerge/extensionCompare.test.ts`, `test/suite/compareMerge/extensionRootPurposeMerge.test.ts`, and `test/suite/compareMerge/semanticXmlDeepMerge.test.ts` — cover public compare/materialization behavior in existing registered suites.

**Changes**

Validate resulting target references against target metadata, proven base metadata, and same-preview additions. Reject missing, removed, or ambiguous targets. Preserve target-only collection members during additive union; expose deletions and reorders as separate selectable actions. Rebase selected patches on the captured target content and emit one captured root write with only required witnesses.

**Contracts**

`ConfigurationRootPropertiesMaterializerInput` and `ConfigurationRootPropertiesOutput`; `buildConfigurationRootPropertiesOutput(input)` returns either the complete root output or one blocking diagnostic. Existing `applySelectedXmlPatches(sourceText, patches)` remains the patch executor.

### Commit 3 — Close drift and native acceptance coverage

**Files**

- `test/suite/compareMerge/configurationCompareService.test.ts`, `test/suite/compareMerge/extensionCompare.test.ts`, `test/suite/compareMerge/extensionRootPurposeMerge.test.ts`, and `test/suite/compareMerge/semanticXmlDeepMerge.test.ts` — cover malformed namespace, duplicate property/item, target-only preservation, overlap, witness drift, and patch composition in the existing registered suites.
- `docs/design/configuration-root-properties.md` — record the verified field matrix and actual acceptance results after implementation.

**Changes**

Cover scalar values and per-language `LocalString` comparison/union; CF `NamePrefix` scalar replacement and read-only CFE/mixed `NamePrefix`; `DefaultRoles` metadata-reference union; `UsePurposes` enum-collection handling (never metadata-reference handling); supported source-only fields and wrong-kind/version rejection; `DefaultLanguage` and `DefaultRoles` references backed by target, proven base, and same-preview additions; missing, removed, and ambiguous references; read-only identity fields and source preservation; target-only collection preservation; CF↔CF, CFE↔CFE, and mixed schema intersection; malformed XML; and root and used-reference witness drift before preview and before execute/after approval. Verify that fields in the read-only matrix never create candidates. Verify that multiple selected root patches plus root registration, in a batch that also selects BSL changes, produce exactly one captured `Configuration.xml` write. Run native import, check, and re-export for representative CF and CFE cases on the existing infobase, with owner-scoped cleanup in `finally`.

**Contracts**

No new public contract. Acceptance requires one complete captured `Configuration.xml` output, unchanged source bytes, preserved target identity, and blocking behavior for all specified unsafe or drifted cases.

## Review status

Accepted by Root Spec Review for the remaining initial matrix. CFE and mixed-root `NamePrefix` are explicitly read-only pending the separate naming-dependency contract. Implementation remains pending. The acceptance does not change the existing root purpose API or its version behavior.

- One approach is selected and the two rejected approaches have explicit trade-offs.
- The plan describes changes in words and contains no implementation code.
- Planned tests use only existing registered suites; no new test suite or registry edit is planned.
- The field matrix, selection/output contracts, and inspected CF/CFE materializer paths agree.
- Root identity, source preservation, reference targets, enum domains, collection keys, atomic output, and native proof requirements are explicit.
- No implementation, tests, compile, runtime suite, or native round-trip was run for this documentation task.
