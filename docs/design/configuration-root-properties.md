# Configuration root properties compare and merge

## Status

Accepted and implemented design for the initial field matrix, exact hooks, implementation-safety refinements, and CFE root text-fidelity refinement. The latest combined targeted run across five suites reports 263 passing and 1 pending; production compile, lint, and architecture guards are green. CI status is tracked on PR #415 for each exact head SHA. The bounded native evidence below predates the latest `DefaultRoles` removal and `LocalString` display fixes and has not been rerun for them. No claim is made for all versions or the full merger matrix.

### Latest validation follow-up

- A selected `DefaultRoles` removal applies to the exact captured target item. Its `Role.<Name>` need not remain in the resulting target metadata, while the stable item key, root hashes, and patch preconditions remain required. Additions still require a proven resulting-target reference.
- A target-only CFE `LocalString` language appears once as retained, read-only, and non-destructive, with exact whitespace content preserved. Source-only languages remain addable; empty source content for an existing language is an update, not a language removal.
- The Sonar S5332 false positive is excluded only for fixed 1C XML namespace/schema URIs. Canonical path comparison uses resolved paths with case normalization and no regex suffix trimming.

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
- **CF cross-version pairs:** the local specification establishes the CF field schema window and says the root `Properties` set is identical across `2.17`–`2.21`; it does not establish every source/target format pair. The matrix does not silently treat the range as a Cartesian product. Each pair must be explicit in `writablePairs`; unreviewed cross-version pairs remain read-only pending pair-admission review and native proof.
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
| `DefaultRoles` | Metadata-reference collection; required in CF `2.17`–`2.21`, optional in CFE `2.17`. | Each documented `xr:Item` is an `xr:MDObjectRef`; target type `Role`; key `Role.<Name>`. | Additive union retains target-only roles. Additions must resolve in the resulting target state. An explicit removal applies to its exact captured target item and does not require that role to survive in the resulting state; stable item-key mapping, root hashes, and patch preconditions remain required. Removals are separate destructive actions. No reorder operation unless a native proof establishes order semantics. |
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

## Runtime probe evidence and implementation gate

A direct-node probe against the current `out` build used format `2.17`, CF↔CF, CFE↔CFE, and mixed pairs, with virtual source root `Name`/UUID alignment. It used no fixtures, made no repository changes, and did not run a native import. These are observations of the generic adapter, not accepted root-property behavior:

| Probe | Generic result | Root-policy consequence |
| --- | --- | --- |
| `Comment` | Ready. | A host allowlist must decide whether a generic candidate is exposed. Its dependencies are the root descriptors only. |
| `Synonym` with `ru` and `en` | Two ready `v8:content` leaves, both labeled `v8:content`. | A narrow root `LocalString` profile is required; user-facing leaf labels must identify `ru` and `en`, not show bare `v8:content`. |
| `BriefInformation` with valid `LocalString` shape | Read-only as `unsupportedComplexShape`; zero candidate factories. | Add a narrow profile for the six documented root `LocalString` fields. Do not enable all complex XML by local element name. |
| `DefaultLanguage = Language.Ghost` | Generic result is ready with no diagnostic. | A root reference catalog and result-state validation are mandatory before exposing a factory. |
| Mixed-root `ObjectBelonging` | Generic result is ready and has a candidate factory. | The root policy must keep this identity field read-only at the host selection boundary. Hiding it in the UI is insufficient; a hostile node ID must not resolve to an executable factory. |

`AdapterCompareInput` in `src/compareMerge/adapters/mergeAdapter.ts:117–154` exposes generic semantic reference and linked-designer contexts but no root-property profile. In `metadataXmlAdapter`, `knownComplexElement` special-cases `Content` only under `Subsystem/Properties` and `Item` only under `Content`; it does not establish a `Configuration/Properties` root schema boundary.

Root Spec Review accepted the field matrix and the hook, dataflow, and type contracts below for the initial scope. Implementation remains pending.

- Reuse the existing CF/CFE root capture and derive a small detached root-property snapshot/profile. Do not build or retain a new full `Configuration`/`Properties`/`ChildObjects` semantic diff to support scalar fields.
- Give the host selection/factory map only allowlisted root property leaf IDs. Selection must reject an unlisted or hostile ID even when the webview does not render its node.
- Scope the `LocalString` profile to the six documented root fields in the matrix. Project language leaves with `ru`/`en` labels; do not change generic behavior globally by local element name.
- Validate `DefaultLanguage` and `DefaultRoles` additions against the resulting target metadata, proven base, and selected additions before creating executable candidates. `Language.Ghost` must block. A `DefaultRoles` removal is bound to the exact existing target item and may remove its reference even when the role is absent from the resulting target state. Attach descriptor witnesses only for references used by the selected root action.
- Keep ordinary scalar `Comment`/`Vendor` candidates free of metadata inventory witnesses. Preserve root `Name`/UUID identity rules and the CFE/mixed `NamePrefix` constraint.
- Reuse the existing XML DOM, semantic adapter, and `applySelectedXmlPatches`; do not introduce another XML engine.

The direct-node probe was not an acceptance gate. Implementation and targeted verification are complete; the final bounded native evidence is recorded in `suite-reports/configuration-root-properties-native-acceptance-final.json`.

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

## Accepted hooks and data flow for the initial scope

This section freezes the implementation boundary for review. It does not approve implementation. The accepted matrix remains unchanged.

| Path | Capture hook | Projection/materialization hook |
| --- | --- | --- |
| CF | `captureRootConfigurationSnapshot()` in `linkedDesignerRootConfiguration.ts` already captures both raw files and hashes and parses each target root for registrations. Extend that same DOM pass with raw identity extraction and a synthetic adapter view. Construct only a shallow `MetaDataObject/Configuration` shell and clone the direct `Properties` node with `cloneXmlElement()`; serialize the shell with `serializeXmlElement()`. | `configurationCompareService.ts` adds root property nodes and a separate root-property selection map. `linkedDesignerMaterializer.ts` / `linkedDesignerPackageWrites.ts` apply root registration mutations first, then call the shared root-property composer before the existing single `createCapturedOutputCandidate()` for `Configuration.xml`. |
| CFE | `probeRoot()` in `extensions/extensionMetadataIndex.ts` already retains `configurationContent`, `configurationHash`, format version, root UUID/name, CFE markers, and direct root fields. From its existing `XmlParser.parseString()` object, copy only the `MetaDataObject` attributes, `Configuration` attributes, and direct `Properties` value into a synthetic wrapper, then serialize it with the existing `XmlParser.objectToXml()`. Do not retain `ChildObjects`. | `projectExtensionSemanticNodes()` in `extensionSemanticProjection.ts` adds root property nodes and a separate selection map. `extensionCompare.ts` passes the map into `materializeExtensionSelection()`. `extensionMaterializer.ts` builds registration bytes, invokes the existing `buildRootPurposeConfigurationOutput()` when selected, then invokes the shared root-property composer and creates one captured `Configuration.xml` write. |

The CF capture already uses `xmlDom.parseXmlDocument()` in `readRootRegistrations()`. Its synthetic wrapper copies the raw `MetaDataObject` format/version and in-scope namespace declarations, the raw `Configuration` UUID and namespace declarations, and a clone of only the direct `Properties` node. The CFE root probe already uses `XmlParser.parseString()` and holds one transient parsed object; it builds the same wrapper from those existing parsed values with `XmlParser.objectToXml()`, copying all in-scope `xmlns` attributes onto the corresponding wrapper elements. This uses the current parser and builder, with no second full-document parser or retained AST. In both paths, reparse the small serialized wrapper with existing `parseXmlDocument()` and accept it only if the root names, `Configuration` attributes, direct `Properties` namespace, and every recorded expanded name match the original parsed root. If prefix/namespace preservation fails, mark root property actions read-only; do not fall back to a generic full-document diff. The retained field is `adapterViewXml`: synthetic `MetaDataObject/Configuration/Properties` XML, raw identity, raw descriptor hash/content reference, the direct property namespace bindings, and the stable local-name pointer base `/MetaDataObject[0]/Configuration[0]/Properties[0]`. It has no `ChildObjects` node.

For source-side semantic comparison, clone only the detached projection and align its root `Configuration` UUID attribute and direct `Properties/Name` value to the target raw identity. Keep target and source raw identity values, content, and hashes unchanged in their side snapshots. Compare identity fields separately as read-only nodes. Resolve candidate pointers against the detached view's local-name path and require every candidate path to remain directly within the exact policy-approved root field. Each adapter factory's `expectedOldHash` must equal `target.adapterViewHash`, which is recorded as `targetAdapterViewHash` in the host selection. At materialization, validate the raw target/source hashes and adapter-view hash, rebase each approved patch's `expectedOldHash` to the current full `Configuration.xml` bytes (after root registration and, for CFE, the existing purpose output), run `applySelectedXmlPatches()`, and emit no candidate if any selected patch fails.

### Adapter extension boundary

Keep `metadataXmlAdapter` behavior global and unchanged. A root-specific wrapper calls the existing exported `buildXmlAdapterResult()` with `semanticKind: 'metadataXml'`, a synthetic one-object `ConfigurationInventory` per side, and a scoped `XmlAdapterProjectionOptions` profile. Do not pass either full metadata inventory to the root adapter: its generic source-witness builder must see only the root object and root descriptor. The typed root-reference catalog is built once outside the adapter; selected reference witnesses are added only by the root materializer. Extend that options boundary only with these optional callbacks, passing them to the existing child indexing and node-label code:

```ts
interface XmlAdapterProjectionOptions {
  readonly adapterKind: string;
  readonly rootLabel: string;
  readonly rootKind: string;
  readonly nodeIdPrefix: string;
  readonly targetFilePath: string;
  readonly sourceFilePath?: string;
  readonly semanticKind?: SemanticXmlKind;
  readonly elementKind?: (input: XmlElementKindInput) => string;
  readonly knownComplexElement?: (input: XmlElementKindInput) => boolean;
  elementIdentityKey?: (input: XmlElementKindInput) => string | undefined;
  elementLabel?: (input: XmlElementKindInput) => string | undefined;
}
```

The callbacks apply only when the element's ancestor chain is rooted at the exact direct `MetaDataObject/Configuration/Properties` boundary, including nested descendants such as `v8:item` and `v8:content`, and its namespace matches the closed field policy. A direct root field must also be allowlisted before any descendant callback can run. When provided, `elementIdentityKey` takes precedence over the generic key only for that root-scoped element; otherwise the existing key behavior applies. The root profile supplies `knownComplexElement` only for the six matrix `LocalString` fields and the explicitly supported collection rows. Its `elementIdentityKey` returns `lang=<language>` for `v8:item`, `Role.<Name>` for a `DefaultRoles` item, the enum literal for a `UsePurposes` item, and the functionality enum name for a `UsedMobileApplicationFunctionalities` item. Duplicate keys and malformed item shape are rejected before adapter projection because the generic adapter's index is map-based. `elementLabel` labels LocalString content leaves with their language (`ru`, `en`, and any other valid language code); it does not change the generic label policy. The existing XML address builder already uses local-name paths, so the detached and raw target pointers map without depending on a namespace prefix spelling.

Do not send root adapter factories into the shared metadata candidate map. The root host map contains only selections created from the writable matrix. `ObjectBelonging`, `Name`, UUID, CFE/mixed `NamePrefix`, `ConfigurationExtensionPurpose`, unlisted fields, and hostile IDs never resolve through the root map. A node whose reserved root-property ID is absent from that map is rejected before ordinary metadata selection fallback.

Reserve the node prefix `configurationRootProperties` for this host map. Pair collection nodes by the policy key before building candidate addresses. A positional selector may appear only as an address into the captured target XML after pairing; it is never an item identity or a source/target pairing key.

The compare result adds `selectionsByNodeId.keys()` to `mergeableNodeIds` but keeps root-property factories out of the shared `candidateFactories` map. Both CF and CFE materializers route reserved-prefix IDs through `rootProperties.selectionsByNodeId` before ordinary row/semantic selection handling.

### Type contracts

The following are the exact proposed types and signatures. Their names are implementation contracts for the next review; no implementation is implied.

```ts
type ConfigurationRootKind = 'cf' | 'cfe';
type ConfigurationRootWritableField =
  | 'Comment' | 'Vendor' | 'Version' | 'NamePrefix'
  | 'UpdateCatalogAddress' | 'AdditionalFullTextSearchDictionaries'
  | 'Synonym' | 'BriefInformation' | 'DetailedInformation' | 'Copyright'
  | 'VendorInformationAddress' | 'ConfigurationInformationAddress'
  | 'IncludeHelpInContents' | 'UseManagedFormInOrdinaryApplication'
  | 'UseOrdinaryFormInManagedApplication' | 'ScriptVariant'
  | 'DataLockControlMode' | 'ObjectAutonumerationMode' | 'ModalityUseMode'
  | 'SynchronousPlatformExtensionAndAddInCallUseMode' | 'DatabaseTablespacesUseMode'
  | 'MainClientApplicationWindowMode' | 'DefaultLanguage' | 'DefaultRoles'
  | 'UsePurposes' | 'UsedMobileApplicationFunctionalities';

interface ConfigurationRootPropertiesSideSnapshot {
  readonly sourceId: string;
  readonly side: 'target' | 'source' | 'base';
  readonly filePath: string;
  readonly rootKind: ConfigurationRootKind;
  readonly formatVersion: string;
  readonly rawHash: string;
  readonly rawContent: Buffer;
  readonly rawIdentity: {
    readonly name?: string;
    readonly uuid?: string;
    readonly objectBelonging?: string;
  };
  readonly adapterViewXml: string;
  readonly adapterViewHash: string;
  readonly namespaceBindings: readonly { readonly prefix: string; readonly uri: string }[];
}

interface ConfigurationRootWritablePair {
  readonly targetKind: ConfigurationRootKind;
  readonly targetFormat: string;
  readonly sourceKind: ConfigurationRootKind;
  readonly sourceFormat: string;
}

interface ConfigurationRootPropertyPolicy {
  readonly name: ConfigurationRootWritableField;
  readonly shape: 'scalar' | 'LocalString' | 'reference' | 'referenceCollection' | 'enum' | 'enumCollection' | 'keyedCollection';
  readonly writablePairs: readonly ConfigurationRootWritablePair[];
  readonly operations: readonly ('replace' | 'add' | 'update' | 'remove')[];
  readonly stableItemKey?: 'languageCode' | 'qualifiedMetadataName' | 'enumValue' | 'functionalityName';
  readonly referenceTargetType?: 'Language' | 'Role';
  readonly enumValuesByRootKind?: Partial<Readonly<Record<ConfigurationRootKind, readonly string[]>>>;
}

interface ConfigurationRootReferenceDescriptor {
  readonly qualifiedName: string;
  readonly metadataType: 'Language' | 'Role';
  readonly sourceId: string;
  readonly relativePath: string;
  readonly expectedHash: string;
  readonly proofWitnesses?: readonly MergeFileWitness[];
}

interface ConfigurationRootReferenceCatalog {
  readonly target: ReadonlyMap<string, readonly ConfigurationRootReferenceDescriptor[]>;
  readonly provenBase: ReadonlyMap<string, readonly ConfigurationRootReferenceDescriptor[]>;
  readonly incoming: ReadonlyMap<string, readonly ConfigurationRootReferenceDescriptor[]>;
}

type ConfigurationRootReferenceResolution =
  | { readonly status: 'resolved'; readonly descriptor: ConfigurationRootReferenceDescriptor; readonly witnesses: readonly MergeFileWitness[] }
  | { readonly status: 'missing' | 'removed' | 'wrongType' | 'ambiguous'; readonly reason: string };

interface ConfigurationRootMetadataSelectionDelta {
  readonly additions: readonly ConfigurationRootReferenceDescriptor[];
  readonly removals: readonly ConfigurationRootReferenceDescriptor[];
}

interface ConfigurationRootMetadataSelectionAction {
  readonly nodeId: string;
  readonly operation: 'add' | 'remove';
  readonly descriptor: ConfigurationRootReferenceDescriptor;
}

interface ConfigurationRootPropertySelection {
  readonly nodeId: string;
  readonly property: ConfigurationRootWritableField;
  readonly operation: 'replace' | 'add' | 'update' | 'remove';
  readonly itemKey?: string;
  readonly targetRawHash: string;
  readonly sourceRawHash: string;
  readonly targetAdapterViewHash: string;
  readonly candidateFactory: ExecutableCandidateFactory;
}

interface ConfigurationRootPropertiesProjection {
  readonly nodes: readonly CompareTreeNode[];
  readonly selectionsByNodeId: ReadonlyMap<string, ConfigurationRootPropertySelection>;
  readonly target: ConfigurationRootPropertiesSideSnapshot;
  readonly source: ConfigurationRootPropertiesSideSnapshot;
  readonly references: ConfigurationRootReferenceCatalog;
  readonly diagnostics: readonly CompareMessage[];
}

interface ConfigurationRootPropertiesHostContext {
  readonly target: ConfigurationRootPropertiesSideSnapshot;
  readonly source: ConfigurationRootPropertiesSideSnapshot;
  readonly references: ConfigurationRootReferenceCatalog;
  readonly selectionsByNodeId: ReadonlyMap<string, ConfigurationRootPropertySelection>;
  readonly metadataActionsByNodeId: ReadonlyMap<string, ConfigurationRootMetadataSelectionAction>;
}

interface ConfigurationRootPropertiesOutput {
  readonly content: Buffer;
  readonly sourceWitnesses: readonly MergeFileWitness[];
}

interface ConfigurationRootPropertiesInput {
  readonly target: ConfigurationRootPropertiesSideSnapshot;
  readonly source: ConfigurationRootPropertiesSideSnapshot;
  readonly references: ConfigurationRootReferenceCatalog;
  readonly policies: readonly ConfigurationRootPropertyPolicy[];
  readonly session: CompareSession;
  readonly strategy: CompareJoinStrategy;
}

interface ConfigurationRootPropertiesMaterializerInput {
  readonly target: ConfigurationRootPropertiesSideSnapshot;
  readonly source: ConfigurationRootPropertiesSideSnapshot;
  readonly contentAfterRootMutations: Buffer;
  readonly selections: readonly ConfigurationRootPropertySelection[];
  readonly references: ConfigurationRootReferenceCatalog;
  readonly selectedMetadataDelta: ConfigurationRootMetadataSelectionDelta;
}

function projectConfigurationRootProperties(
  input: ConfigurationRootPropertiesInput
): Promise<ConfigurationRootPropertiesProjection>;

function buildConfigurationRootPropertiesOutput(
  input: ConfigurationRootPropertiesMaterializerInput
): Promise<ConfigurationRootPropertiesOutput | { readonly diagnostic: CompareMessage }>;

function resolveConfigurationRootReference(input: {
  readonly qualifiedName: string;
  readonly targetType: 'Language' | 'Role';
  readonly catalog: ConfigurationRootReferenceCatalog;
  readonly selectedMetadataDelta: ConfigurationRootMetadataSelectionDelta;
}): ConfigurationRootReferenceResolution;

function selectedConfigurationRootMetadataDelta(input: {
  readonly selectedNodeIds: readonly string[];
  readonly metadataActionsByNodeId: ReadonlyMap<string, ConfigurationRootMetadataSelectionAction>;
}): ConfigurationRootMetadataSelectionDelta;
```

Add `readonly rootProperties?: ConfigurationRootPropertiesHostContext` to both the existing `LinkedDesignerMaterializerContext` and `ExtensionMaterializerInput`. The top-level compare builds `metadataActionsByNodeId` only for concrete Language/Role add/remove actions whose descriptor path and hash are already captured. The materializer derives the delta from the selected IDs; an action with no captured descriptor proof is rejected.

`ConfigurationRootPropertyPolicy.writablePairs` lists exact ordered kind/version tuples, never a Cartesian format expansion. Initial CF admission is the same-version tuple for each format in the field's documented range (`2.17→2.17` through `2.21→2.21`, omitting versions outside that field's range). Initial CFE new-field admission is `2.17→2.17`. Initial mixed admission is only for common fields at CF `2.17` ↔ CFE `2.17` in either target/source orientation. Cross-version CF tuples remain read-only in this initial scope until separate pair-admission proof and review; this is an explicit initial policy, not a conclusion drawn from `validateSemanticXmlMerge()` and not a permanent platform restriction. The current validator's format check compares a document under validation with its `baselineSource`; that output-version guard does not establish root-property pair admission. There is no generated fallback policy. Root `Name`, UUID, kind, and `ObjectBelonging` do not appear in `ConfigurationRootWritableField`. `ConfigurationExtensionPurpose` continues to use the existing `ExtensionRootPurposeSelection` type and version admission.

`ConfigurationRootMetadataSelectionDelta` is built by `selectedConfigurationRootMetadataDelta()` from the same selected node IDs being materialized and a host-created node-ID-to-metadata-action map. Its `additions` and `removals` both contain selected metadata actions; the resolver excludes selected removals from the resulting target set, then admits additions only when their metadata output is selected in this preview. It canonicalizes `qualifiedName` with the existing semantic reference normalization, checks exact target type, rejects duplicate/ambiguous matches and add+remove of the same identity, then resolves in order from surviving target objects, a separately proven base, and selected additions. `DefaultLanguage` replacements and `DefaultRoles` additions must resolve in that resulting state. A `DefaultRoles` removal instead acts on the exact captured target item: the role need not survive the resulting-state check, but its node/action mapping, stable item key, root hashes, and patch preconditions remain mandatory. The resolver returns the exact descriptor witnesses used by the selected root action. If the existing selection plan cannot prove a required delta, that root reference action is blocked; it is never inferred from a scalar property or by rescanning the inventory. The generic adapter validation context receives only the root reference names needed to compare/validate the detached root projection; it never receives a per-property copy of the full metadata inventory. The root reference resolver remains the validity gate.

### Root file composition

- **CF:** the existing root writer verifies the captured target hash, applies `RootObjectConfigurationMutation[]` to the captured raw target bytes, then calls `buildConfigurationRootPropertiesOutput()` with those intermediate bytes. The shared composer validates each selected factory's node ID, file URI, `metadataXml` patch kind, direct root-property pointer, policy row, raw root hashes, and reference delta. It rebases only approved root patches to the intermediate full-file hash and applies them with `applySelectedXmlPatches()`. The existing captured output candidate is created once.
- **CFE:** the existing extension materializer validates/serializes selected registration mutations. If selected, it next calls the existing `buildRootPurposeConfigurationOutput()` with the unchanged `ExtensionRootPurposeSelection` contract; that function retains current purpose admission and witness behavior. The resulting bytes go to `buildConfigurationRootPropertiesOutput()`. The root-property composer then validates and applies only the new allowlisted patches. `extensionMaterializer.ts` creates one final captured `Configuration.xml` write after both phases succeed. The purpose patch is never routed through the new field policy.
- A BSL selection remains a separate file candidate. Root-property or registration failure returns diagnostics for the complete selection and creates no partial `Configuration.xml` candidate.

### Reference and collection rules

- Build the typed reference catalog once per compare from existing CF `ConfigurationInventory` descriptor artifacts or CFE `ExtensionMetadataIndex.objects`, plus only proven base inventories. Normalize each qualified-name key once with the existing NFC/case-fold reference normalizer and retain duplicate descriptor arrays under that key; catalog resolution uses direct map lookup, never a per-reference scan of every descriptor. Resolve only the qualified names actually read from root properties and attach witnesses only for references used by a selected root action.
- `DefaultLanguage` resolves exactly one `Language.<Name>` in the resulting target state. `DefaultRoles` additions resolve in that same state. An explicit `DefaultRoles` removal is keyed to the exact captured target item and does not require its role to survive in the resulting state; the stable key and captured root/patch preconditions still apply. A missing, selected-removed, wrong-type, or ambiguous reference blocks actions that require a surviving reference. Selected additions in the same preview are valid only with their descriptor/hash proof.
- Scalar `Comment` and `Vendor` candidates carry the target and source root `Configuration.xml` hashes only. Do not attach any metadata inventory witnesses to ordinary scalar fields. CFE/mixed `NamePrefix` stays read-only; the future own-name dependency remains limited to exact retained/add/remove own-object descriptors.
- `LocalString` key is language code. Preserve target-only languages during union; show each once as read-only and non-destructive, preserve exact content whitespace, and expose no delete candidate. A source-only language is addable, and empty content for an existing language is an update. `DefaultRoles` and CF `UsePurposes` additions use their declared keys and preserve target-only members by default. Any permitted removals remain individual destructive selections; `DefaultRoles` removal is bound to the exact target item without requiring the role to remain in the resulting metadata set. `UsedMobileApplicationFunctionalities` matches by functionality enum name; updating its `use` value is separate from removing that key. No collection uses ordinal/index pairing or implicit whole-list replacement.
- Compare/preview/execute verify raw target/source root hashes and the selected reference descriptor witnesses. The generic preview/executor continues to verify the captured write's target precondition. Drift blocks the complete approved selection.

## Safety and compatibility

- Root kind, CFE `ObjectBelonging`, root UUID, and root `Name` remain explicit read-only identity fields. The source identity normalization is temporary and applies only to the parse copy used for other properties.
- Retain both raw root descriptors and their compare-time hashes. Verify root and used-reference witnesses before preview and again before execution. Drift at either point blocks the complete approved output set.
- Respect the existing BOM and line-ending policy. Do not alter the source descriptor.
- A wrong root kind or unsupported format version makes the affected property read-only. A property present only on the source can be selected only when its field policy proves support for the target kind and version.
- An unexpected namespace, duplicate root property, duplicate or ambiguous collection item, unsupported shape, or overlapping patch blocks affected root selections. Root-file composition is atomic: emit no partial `Configuration.xml` candidate.
- Capture root identity, registrations, and the new detached root-property view in one root capture parse per side. The semantic adapter parses only the detached projection for this feature; existing purpose behavior stays on its current path. Build the reference inventory once per compare, with no whole-inventory scan per scalar property.

## Implementation plan

### Commit 1 — Capture and project closed root properties

**Files**

- `src/compareMerge/configurationRootProperties.ts` — define the approved field policy, detached projection types, root identity nodes, reference catalog shape, and `projectConfigurationRootProperties()` contract.
- `src/compareMerge/linkedDesignerRootConfiguration.ts` and `src/compareMerge/linkedDesignerTypes.ts` — extend the captured CF root snapshot with the detached `Properties` view and raw identity while preserving the single root parse; carry `ConfigurationRootPropertiesHostContext` separately from generic candidate factories.
- `src/compareMerge/extensions/extensionMetadataIndex.ts` — retain the same detached view and namespace bindings from the existing CFE root probe.
- `src/compareMerge/adapters/semanticXml/semanticXmlAdapter.ts`, `src/compareMerge/adapters/semanticXml/semanticXmlAdapterUtils.ts`, and `src/compareMerge/adapters/semanticXml/semanticXmlAdapterNodes.ts` — add optional scoped element-key and display-label callbacks; leave generic adapter defaults unchanged.
- `src/compareMerge/configurationCompareService.ts`, `src/compareMerge/extensions/extensionSemanticProjection.ts`, and `src/compareMerge/extensions/extensionCompare.ts` — attach CF/CFE root property nodes and keep root selections in a separate host-owned map.
- `src/compareMerge/extensions/extensionTransfer.ts` — add `ConfigurationRootPropertiesHostContext` to `ExtensionMaterializerInput`, separate from `semanticSelections` and `rootPurposeSelection`.
- `test/suite/compareMerge/configurationCompareService.test.ts`, `test/suite/compareMerge/extensionCompare.test.ts`, and `test/suite/compareMerge/semanticXmlDeepMerge.test.ts` — extend existing registered suites for matrix projection, identity display, exact language/item keys, labels, hostile IDs, and unchanged generic adapter behavior. Do not add a suite or edit suite registration.

**Changes**

Implement exactly the writable and read-only rows in the field matrix. Build only the detached direct `Properties` projection, align source identity only in its virtual copy, and host only allowlisted property factories. Keep CFE/mixed `NamePrefix` read-only and keep the existing purpose path separate. No new field, enum value, item key, target type, root pair, or version pair may be inferred during implementation.

**Contracts**

Use the exact `ConfigurationRootPropertyPolicy`, `ConfigurationRootPropertySelection`, `ConfigurationRootPropertiesProjection`, and `projectConfigurationRootProperties(input)` definitions above. Keep `ExtensionRootPurposeSelection` unchanged.

### Commit 2 — Validate selections and compose one root write

**Files**

- `src/compareMerge/configurationRootPropertiesMaterializer.ts` — validate root selections, resolve reference actions from the captured catalog/delta, add only selected-reference witnesses, and apply approved root patches.
- `src/compareMerge/linkedDesignerMaterializer.ts` and `src/compareMerge/linkedDesignerPackageWrites.ts` — pass selected root properties and metadata delta through CF registration composition and create one captured root write.
- `src/compareMerge/extensions/extensionMaterializer.ts` — pass selected root properties and metadata delta through the existing registration and purpose composition, then create one captured root write.
- `src/compareMerge/configurationCompareService.ts` and `src/compareMerge/extensions/extensionTransfer.ts` — provide the selected metadata additions/removals from the same host selection request; reject unresolved delta mapping.
- `test/suite/compareMerge/configurationCompareService.test.ts`, `test/suite/compareMerge/extensionCompare.test.ts`, `test/suite/compareMerge/extensionRootPurposeMerge.test.ts`, and `test/suite/compareMerge/semanticXmlDeepMerge.test.ts` — cover public compare/materialization behavior in existing registered suites.

**Changes**

Validate `DefaultLanguage` replacements and `DefaultRoles` additions against surviving target metadata, a separately proven base, and selected additions. A `DefaultRoles` removal applies to the exact selected target item and does not require the removed role in the resulting metadata set; preserve its stable item key and root/patch preconditions. Reject missing, wrong-type, removed, or ambiguous references for actions that require a surviving reference. Preserve target-only collection members unless an individual destructive action is selected. Rebase selected root-property patches after root registrations and the existing CFE purpose output, then emit one captured `Configuration.xml` write with the root hashes and only witnesses used by selected reference actions. Keep purpose admission/version behavior unchanged.

**Contracts**

Use the exact `ConfigurationRootPropertiesMaterializerInput`, `ConfigurationRootPropertiesOutput`, and `buildConfigurationRootPropertiesOutput(input)` contracts above. `applySelectedXmlPatches(sourceText, patches)` remains the patch executor. The root composer returns one complete buffer or one blocking diagnostic, never a partial file.

### Commit 3 — Complete drift and native acceptance checks

**Files**

- `test/suite/compareMerge/configurationCompareService.test.ts`, `test/suite/compareMerge/extensionCompare.test.ts`, `test/suite/compareMerge/extensionRootPurposeMerge.test.ts`, and `test/suite/compareMerge/semanticXmlDeepMerge.test.ts` — finish malformed namespace/duplicate handling, target-only preservation, root/reference witness drift, and one-write composition in the existing registered suites.
- `docs/design/configuration-root-properties.md` — record the verified field matrix and actual acceptance results after implementation.

**Changes**

Cover the documented scalar/localized/collection/reference policy; `Language.Ghost`; target, proven-base, selected-addition, selected-removal, wrong-type, and ambiguous reference cases; read-only identity and hostile `ObjectBelonging` IDs; scalar root-only witnesses; mixed schema intersection; malformed namespace and duplicate fields/items; source preservation; root/reference drift before preview and execution; and registration + purpose + property composition into one root write alongside separate BSL output. Run native import, check, and re-export for representative CF and CFE cases on the existing infobase, with owner-scoped cleanup in `finally`.

**Contracts**

No new public contract. Acceptance requires one complete captured `Configuration.xml` output, unchanged source bytes, preserved target identity, and blocking behavior for all specified unsafe or drifted cases.

### Native restore comparison boundary

Native restore validation compares every file under the original and restored CF/CFE roots by exact relative path and bytes first. A restore is not accepted when any file other than `ConfigDumpInfo.xml` differs; this includes `Configuration.xml`, metadata descriptors, roles, modules, forms, sidecars, and BSL.

`ConfigDumpInfo.xml` is compared structurally, not blanket-ignored. The original and restored documents must have identical element names and namespaces, `name`/`id` and every other non-stamp attribute, child order/count, and text. The only permitted difference is `configVersion`, and only for the exact set of captured `Metadata/@name` entries whose stamp changed during native import/check/re-export. Each such delta must be reported by metadata name and old/new value. This exception does not permit arbitrary version changes elsewhere or missing/extra metadata entries.

The current restore audit found byte equality for all non-`ConfigDumpInfo.xml` files; CF had 23 and CFE had 3 native-generated `configVersion` deltas, with zero other DOM differences. Bounded native evidence from baseline `72825cbf` reports CF and CFE native checks passed for the tested cases on 1C 8.3.27.1859: CF 2.20 selected `Comment`, `Vendor`, `Version`, `ScriptVariant`, `Synonym` ru/en retention, existing `DefaultRoles`, and `UsePurposes` union; CFE input 2.17 scalar fields with explicit 2.20 re-export normalization. This evidence predates the later `DefaultRoles` removal and `LocalString` display fixes; they have targeted test proof but no new native import/check/re-export. The native evidence is bounded and does not claim all versions or the full merger matrix. Canonical/default-namespace root registration passed; namespace-prefixed root envelopes remain blocked by the existing root-registration updater and are a documented limitation. See `suite-reports/configuration-root-properties-native-acceptance-final.json`.

## Review status

Accepted by Root Spec Review and implemented for same-version CF pairs `2.17→2.17` through `2.21→2.21` within each field's range, CFE new-field pair `2.17→2.17`, and mixed common-field pairs CF `2.17` ↔ CFE `2.17`. The exact hooks, dataflow, and type contracts above are accepted for that initial scope. Cross-version CF tuple admission remains pending separate proof and review and does not block this implementation. This acceptance does not change the existing root purpose API or its version behavior.

- One approach is selected and the two rejected approaches have explicit trade-offs.
- The plan describes changes in words and contains no implementation code.
- Planned tests use only existing registered suites; no new test suite or registry edit is planned.
- The field matrix and proposed selection/output contracts are explicit; their integration points were checked against the current CF/CFE capture and materializer paths.
- Root identity, source preservation, reference targets, enum domains, collection keys, atomic output, and native proof requirements are explicit.
- Implementation and targeted tests exist; native restore evidence is recorded separately under `suite-reports/`. Full native acceptance remains limited to the explicitly reported cases and does not include blocked canonical registration aliases.

## Implementation-safety clarifications

Root Spec Review accepted these refinements as the implementation boundary for the matching mechanics above.

### Hashes, semantic pairing, and XML addresses

- `ConfigurationRootPropertiesSideSnapshot.rawHash` is the SHA-256 of the captured raw `Configuration.xml` bytes. `adapterViewHash` is `hashXmlText(adapterViewXml)`, using the existing XML-text hash that normalizes CRLF and CR to LF. Keep these hashes independent: adapter factories use the detached view hash; raw root witnesses and drift checks use the captured byte hash. Do not add a generic raw-hash field to shared adapter inputs.
- The scoped `elementIdentityKey` callback supplies only the semantic pair key used by `indexChildren()`. It does not change an XML address selector or patch pointer. Preserve the existing `getXmlElementIdentityKey()` selector and ordinal fallback so executor-supported target addresses remain intact; do not add root-specific selectors.
- For scalar fields such as `Comment` and `Vendor`, run the adapter with the synthetic root-only inventory and captured root witnesses. The root descriptor is the only semantic inventory witness. Do not pass the full metadata inventory or add metadata-reference witnesses to ordinary scalar factories.

### Strict presence and unordered collections

- If a direct root property is absent on either side, keep that property read-only. This applies both to malformed required CF properties and optional CFE properties. Generic element insertion/deletion is not enough to authorize a root-property presence transition; such a transition needs a field policy and native proof.
- Union source-only members only inside a `LocalString` or collection container that already exists on both sides and whose row permits that operation. Preserve target-only `LocalString` languages and expose no deletion for them. Preserve target-only `DefaultRoles` and enum values by default; each permitted role or enum removal must be a separate explicit destructive selection. Never implement these rows as whole-list replacement.
- `DefaultRoles`, `UsePurposes`, and `UsedMobileApplicationFunctionalities` are unordered for this policy. Preserve target order and append a source-only item when the adapter finds no existing native-identity anchor. A generic `hasReorder()` result must not suppress neighboring safe add/update candidates. The root wrapper may filter the service-generated read-only order node for these exact policy fields; do not add a global ignore-order callback or semantic policy, and leave generic adapter defaults unchanged.

### Reference descriptor proof and action mapping

- Build the typed `Language`/`Role` reference catalog once per compare from existing CF inventory descriptor artifacts, CFE `ExtensionIndexedObject` entries, and separately proven base inventories. Resolve only the qualified names actually read from root properties. Keep the full inventory out of the root adapter and add witnesses only for references used by a selected root action.
- A reference descriptor hash may be absent when an identity is known but its artifact was deferred. In CF, `LinkedRootObjectCopyRecipe.sourceDescriptorHash` is optional for this case; the recipe alone is not descriptor proof. For a referenced descriptor with no existing captured hash, capture and hash that exact path once with the existing merge snapshot facility, retain a raw file witness, and validate that it is a regular in-root file. Reuse a per-compare cache keyed by source ID and canonical relative path. Do not rehydrate the full inventory, parse the descriptor XML again, or rescan once per root property. Use the existing CFE `descriptorHash` when present; apply the same bounded one-capture rule if a referenced CFE descriptor has no hash.
- `metadataActionsByNodeId` must bind the real node ID of a CF whole-object copy recipe or CFE transfer row for the referenced `Language`/`Role` to that descriptor proof. Build the selected delta from the same selected node-ID list used by materialization. Do not infer additions or removals from names, property values, or an arbitrary candidate factory. If identity-to-action mapping is missing or ambiguous, or descriptor proof cannot be captured, block the dependent root reference action. The ordinary object remains owned by its existing materializer; the root candidate gains only the exact reference witnesses its selected action uses.

### Root writer trigger

- The CF captured root writer must run when either root registrations or root properties are selected, including a root-properties-only selection with no registration mutation. Apply registration mutations first, then compose the selected root properties into the same single captured `Configuration.xml` write.
- The CFE captured writer must run when registrations, the existing purpose selection, or new root properties are selected. Keep the existing purpose path and admission unchanged for CFE `2.17`–`2.21`, including `2.20`; the initial new CFE property matrix remains `2.17` only, CF starts at same-version pairs `2.17`–`2.21`, and mixed common fields remain `2.17` only.

## CFE root text-fidelity refinement

The existing `XmlParser.parseString()` uses `trimValues: true`. Re-serializing its result for the detached CFE root view would erase meaningful leading/trailing spaces in `Comment`, `Vendor`, and `LocalString` content before semantic comparison. Raw file witnesses cannot recover text already lost in the adapter view.

- Add a cached `XmlParser.parseStringPreservingText(xmlString)` entry point using the same `fast-xml-parser` engine and XML options with `trimValues: false`. Keep `parseString()` and its existing trimming behavior unchanged. A shared private parse helper may remove duplicate error handling.
- Use the preserving entry point only in the existing CFE `Configuration.xml` root probe, then build the synthetic `MetaDataObject/Configuration/Properties` wrapper from that one parse. Do not use it for CFE metadata object descriptors or other existing parser call sites. The normal root identity and purpose readers already trim the individual identifier text values, so their current behavior stays the same; the root property projection retains the exact string values.
- Reparse and validate only the small synthetic wrapper as already specified. Add regression coverage for meaningful leading/trailing spaces, whitespace-only scalar/localized values, `ru`/`en` content, CDATA/entities, and pretty indentation/`ChildObjects`; also verify ordinary `parseString()` still trims and existing root identity, purpose, and UUID behavior is unchanged.

Root Spec Review accepted this narrow parser boundary. Implementation and its regression tests are in progress.

## Proven target-base reference evidence

Root Spec Review accepted this reference-proof refinement for the initial implementation.

- Only a proven target-base CF inventory can supply a base `Language` or `Role` that satisfies the resulting target state. An incoming-base-only object does not satisfy a target root reference; the reference stays unresolved unless the object is already in the target or selected for addition in the same preview.
- Build `provenBase` from the single target-base index. Do not union the incoming-base index into it. This also avoids treating two side-specific source IDs for the same target-base path as two distinct references.
- A proven-base `ConfigurationRootReferenceDescriptor` may carry `proofWitnesses?: readonly MergeFileWitness[]`. For a base `Role` or `Language`, include the exact target-base `Configuration.xml` witness whose valid CF root registration proves that metadata type and qualified name, alongside the descriptor witness when that reference is selected. Populate this only from a valid registered CF target base; an unregistered descriptor file is not proof.
- A resolved base reference returns both its exact descriptor witness and these registration proof witnesses. Ordinary scalars and references resolved from the target inventory do not receive unrelated base witnesses. A changed root registration or descriptor therefore blocks the dependent root action at preview or execution.
- Duplicate qualified names inside the target-base index remain ambiguous and block dependent root references.

## Script workspace lifecycle

Native acceptance removes its owned scratch after verified restoration. The offline continuation `node scripts/test-configuration-root-properties-native.cjs --finalize-restoration <absolute-attempt-report.json>` performs the same production verification, persists a separate receipt, and cleans only the recorded marker-owned scratch without invoking `ibcmd`; the original attempt report remains unchanged. Recovery extraction and apply use a unique owned workspace: transient patches are removed in `finally`, successful apply plus caller-supplied validation removes staging, and failure or missing validation retains a checkpoint. Explicit persistent output is never removed automatically. `recovery-apply.ps1 -FinalizeLegacy` additionally requires a completed commit, clean tracked targets, successful validation, and exact Git/ZIP provenance before deleting the two explicitly supplied legacy copies; durable Git and ZIP sources remain. `npm run test:script-cleanup` checks these cleanup and refusal paths in CI.
