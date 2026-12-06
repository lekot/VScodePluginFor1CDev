# HTTP and Web Service module comparison

## Scope

Admit the Designer BSL modules owned by HTTPService and WebService metadata objects:

- `HTTPServices/<name>/Ext/Module.bsl`
- `WebServices/<name>/Ext/Module.bsl`

Use the existing paired BSL parser, routine diff, candidate composer, whole-file artifact adapter, preview, and mutation pipeline. The 1C object-format specification documents `Ext/Module.bsl` for HTTPService and WebService handlers (§24.2 and §25.2 of `1c-config-objects-spec.md`). Do not change metadata matching, UUID behavior, EDT paths, or CFE-specific sparse-owner/indexing logic in this tranche.

## Repository facts

- `HTTPServices` and `WebServices` are already metadata types with `debug-path` capability. The generic metadata locator accepts hierarchical object paths and resolves `Ext/<file>` against the central standard-module registry.
- Designer tree projection and debug forward resolution also consume the central registry. The debug forward resolver reads the owning metadata XML UUID and uses the registered module kind's existing property ID.
- The registry currently has no HTTPService or WebService `Module.bsl` descriptors. Its `CommonModule` kind can be reused for both because the BSL file and debug property ID are the same.
- The primary debug-server property-ID mapping returns the existing `COMMON_MODULE.id` for `CommonModule`, `WEBServiceModule`, and `HTTPServiceModule`; reverse dispatch selects the actual module type from the owner metadata type. See [`ModulePropertyId.java` at the verified revision](https://github.com/yukon39/bsl-debug-server/blob/28af7dbb52c8f5b12097ad31923ad56f01fb5e96/src/main/java/com/github/yukon39/bsl/debugserver/context/ModulePropertyId.java).
- The BSL indexer routes the `commonModule` locator subpath through the registered-module pipeline, but its suffixless identity currently hardcodes `CommonModule.<name>`. Admitting both service types without correcting this makes same-named CommonModule, HTTPService, and WebService owners collide.
- The local ConfigDumpInfo specification describes metadata names and module ID suffixes, but contains no confirmed HTTPService/WebService module-name example. The reverse debug resolver currently understands only `CommonModule.*` for the `CommonModule` property ID. Do not infer a service reverse-name format or add a platform property ID without a generated dump sample.

## Decision

Add two central registry descriptors, both with `kind: CommonModule`, `fileName: Module.bsl`, and `label: Модуль`, keyed by `MetadataType.HTTPService` and `MetadataType.WebService`. Preserve the existing `CommonModule.<name>` identity exactly for `MetadataType.CommonModule`; use `<metadataType>.<name>` for the newly admitted suffixless service modules. Keep `metadataType` and `objectName` set to the actual owning service on each side.

The registry remains the only source for tree, locator, and debug forward module admission. The standard kind and existing debug property ID remain unchanged. Reverse debug lookup stays unchanged until a real ConfigDumpInfo export establishes the service module `Metadata/@name` convention.

## Alternatives considered

| Option | Trade-off | Decision |
| --- | --- | --- |
| Reuse `CommonModule` kind with two metadata-type registry records and owner-qualified identities | Uses the existing parser and pipeline; fixes the collision at its source with two focused production changes. | Selected |
| Add separate HTTPServiceModule and WebServiceModule kinds | Adds distinct types despite sharing the physical filename, parser behavior, and debug property ID; would require additional exhaustive handling across consumers. | Rejected |
| Add a service-specific BSL parser and compare route | Duplicates established paired parsing, routine composition, and whole-file handling while bypassing the canonical registry. | Rejected |

## Contracts and data flow

- Registry lookup accepts only `HTTPServices/<object>/Ext/Module.bsl` for HTTPService and `WebServices/<object>/Ext/Module.bsl` for WebService. Unsupported filenames and nested lookalikes remain unsupported.
- A paired module uses `moduleKind: CommonModule`, the real `metadataType` and `objectName`, and a stable local `moduleId`: `CommonModule.<name>` for CommonModule, `HTTPService.<name>` for HTTPService, and `WebService.<name>` for WebService. Existing extension qualification is preserved.
- Same-named CommonModule, HTTPService, and WebService owners produce distinct module identities and therefore cannot hide one another's BSL differences.
- Paired modules, including equal files, use the existing BSL parser and diff pipeline. Safe logical insertions and independent routine insertions in one file use the already approved shared composer and produce one captured file write.
- A module file present on only one side is a whole-file artifact only when its metadata owner is paired. It preserves exact source bytes and does not invoke the BSL routine parser. Existing missing-owner, CAS, preview, and execute guards remain in force.
- Debug forward resolution uses the owning service XML UUID and the existing `CommonModule` property ID. Reverse resolution remains unsupported for unverified service dump-name forms; this tranche does not claim a round trip.
- No new public API is required. The internal suffixless module identity rule changes only for newly admitted metadata types; `CommonModule.<name>` remains byte-for-byte stable.

## Implementation plan

### Commit: `feat(compare): include HTTP and Web service modules`

**Files**

- `src/constants/metadataModuleDescriptors.ts`
- `src/compareMerge/bsl/bslModuleIndexer.ts`
- `test/suite/metadataFileLocator.test.ts`
- `test/suite/standardModuleRegistry.integration.test.ts`
- `test/suite/compareMerge/bslModuleIndexer.cooperative.test.ts`
- `test/suite/compareMerge/configurationCompareService.test.ts`
- `.gitignore`
- `docs/design/http-web-service-module-compare.md`

**Changes**

- Register the HTTPService and WebService modules under the existing `CommonModule` kind and standard `Module.bsl` filename.
- Preserve the legacy CommonModule ID and make service module IDs include their actual metadata type.
- Add exact-path locator coverage, registry/tree/debug-forward integration coverage, and same-name identity collision coverage for all three owner types.
- Add public compare-service coverage for paired safe logical plus independent routine insertion, and for unpaired whole-file byte preservation with zero BSL parser calls.

**Contracts**

- Existing `CommonModule.<name>` IDs and its RDBG property ID do not change.
- New service IDs are `<metadataType>.<name>` before the existing extension qualification.
- Service `Module.bsl` files are admitted only by their exact registered metadata type and path.
- Paired files use existing BSL parsing/composition; unpaired files use the existing owner-paired whole-file operation and retain raw bytes.
- The reverse debug API and all CFE-specific source files remain unchanged.

## Acceptance

- Both registered service paths are visible in the Designer tree, locate as `commonModule`, index with their actual owner type, and resolve forward in the debug adapter using the service owner's UUID.
- CommonModule, HTTPService, and WebService modules with the same object name have three distinct IDs; the legacy CommonModule ID is unchanged.
- Public compare produces the expected paired routine candidates for both service types and composes a safe logical insertion with an independent routine insertion into one file write.
- An unpaired module under a paired owner is copied byte-for-byte, including BOM, without calling the routine parser.
- Unknown filenames, wrong type-folder combinations, and nested path lookalikes remain unadmitted. Existing locator, registry, indexer, debug, and compare-service suites stay green.
- No ConfigDumpInfo reverse mapping is added until a native export confirms its exact service module naming.

## Implementation status

- Implemented the two service descriptors and metadata-type-qualified suffixless BSL identities while preserving `CommonModule.<name>`.
- The shared `npx tsc -p tsconfig.test.json` passed with code 0. Targeted runtime suites passed: `standardModuleRegistry.integration.test.js` — 4 passing; service locator/indexer/public-compare filters — 4 passing. These cover exact module admission, Designer tree and debug-forward resolution, three-way same-name identity separation, paired logical plus independent routine composition through preview/execute, and unpaired BOM/CRLF byte-preserving copy without routine parsing.
- Native 1C import/check/re-export has not been run for these service modules. Reverse debug resolution remains unchanged because a native `ConfigDumpInfo.xml` module-name sample has not been confirmed.
