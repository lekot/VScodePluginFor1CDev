# CF root BSL module compare

## Scope

Compare the four Configuration-root Designer modules in CF↔CF configuration compare:

- `Ext/ManagedApplicationModule.bsl`
- `Ext/OrdinaryApplicationModule.bsl`
- `Ext/SessionModule.bsl`
- `Ext/ExternalConnectionModule.bsl`

Use an explicit target/source Configuration-root role pair. The pair is proven by each side's actual, valid `Configuration.xml` descriptor, not by matching root Name or UUID. Keep this proof outside the generic metadata index, manifest, and matcher. Root properties remain out of scope.

## Contracts and data flow

- `ConfigurationRootModulesContext` contains the validated target/source root descriptor snapshots and four exact-path module snapshots per side. A module snapshot records physical path, presence, and raw hash; paired files also retain the captured source text needed by the BSL parser.
- Root proof requires a parseable `MetaDataObject` and exactly one `Configuration` owner in the canonical MDClasses namespace. The owner must have one readable `Properties/Name` and a valid UUID. CFE purpose/adoption evidence cannot establish a CF root pair.
- Capture only the four standard root paths. Do not scan the root filesystem. Ignore unknown paths and nested lookalikes; reject root `Ext` junctions/symlinks, exact module-file links, traversal, and non-regular module files. If every exact root-module path is absent on both sides, missing `Configuration.xml` produces no new diagnostic. Otherwise, a missing/invalid root descriptor blocks root-module actions and reports a diagnostic without aborting ordinary configuration comparison.
- Paired root modules receive BSL identities with `metadataType: Configuration`, the actual side's Configuration Name as `objectName`, and stable `moduleId: Configuration.<exactModuleKind>`. Index only paired-present modules, including equal modules, through the existing BSL source parser and routine diff pipeline.
- Unpaired modules are whole-file operations through the existing file artifact adapter; do not index or parse their BSL source. Preserve original bytes, including BOM. Keep missing-target CAS behavior.
- Every root-module candidate carries compare-time hash witnesses for both physical `Configuration.xml` files. Verify descriptor hashes before preview and again before execute. Never write either root descriptor in this tranche.

### Same-file routine composition

- The shared BSL composer may combine homogeneous, validated `logicalRoutine` insert plans with independent `bslRoutine` `insertRoutine` candidates for the same module file. Apply the logical plans to the captured target baseline, then apply the independent routine insertions, and emit one captured `fileWrite` candidate.
- Composite inputs must refer to the same module path, module identity, source snapshot, and target hash. Reject duplicate or overlapping routine identities. Preserve target-only code, target BOM and line endings, and union module-source plus owner-descriptor witnesses. Existing target/source drift checks remain active before preview and execute.
- Mixed delete/replace operations remain explicitly blocked in this tranche. They do not get converted into composite writes.
- Cover the accepted combination through the public compare service for Object, Common, and Configuration modules. Include negative collision, mismatched snapshot/hash, and delete/replace mixtures.

## Implementation boundaries

1. Add the bounded root-module capture and identity helper, and extend the central standard-module registry for the three missing Configuration kinds. Keep root-module admission separate from metadata discovery.
2. Integrate the paired-module identities and root-owned file artifacts into configuration compare, then attach descriptor witnesses to routine and file-operation candidates. Reuse the current parser, routine diff, file adapter, preview, and mutation engine.
3. Add a focused `Configuration root modules` suite block to the registered `configurationCompareService.test.ts`, covering four module kinds, differing root Name/UUID, routine union/conflict/equality, unpaired exact-byte file operations, source/target preservation, path/root proof failures, and descriptor drift before preview and execute. Extend `standardModuleRegistry.integration.test.ts` for central registry completeness.
4. When the local 1C toolchain is available, use an isolated fixture through import → compare/merge → check/re-export. Generated output must have owner-scoped `finally` cleanup.

`.gitignore` has an explicit exception for this design note beneath the `docs/design/*` rule. Tests create owner-scoped temporary directories under the operating system temp directory; they do not add test artifacts under the repository.

## Verification status

- Implemented the four exact-path Configuration-root modules, descriptor witnesses, paired BSL identity, unpaired whole-file handling, and shared same-file routine composition described above. Root properties remain a follow-up tranche.
- Focused runtime suites passed after a fresh `npx tsc -p tsconfig.test.json`: `configurationCompareService.test.js` root/composer filters — 12 passing, 1 pending because Windows refused junction/symlink creation; `standardModuleRegistry.integration.test.js` — 4 passing; logical guard — 12 passing; merge executor — 14 passing; merge executor XML/file operations — 19 passing. The anchor fail-closed RED/GREEN cases and public preview guard are included. The root-level production compile and architecture checks remain for Quality Gate.
- Native acceptance passed on the existing isolated test infobase using ibcmd 8.3.27.1859. ManagedApplicationModule, OrdinaryApplicationModule, SessionModule, and ExternalConnectionModule were each selected as a logical routine insertion plus a separate routine insertion, imported, checked, and re-exported with the merged code present in all four exports. The run selected nine candidates and produced five file operations (four root BSL writes plus one Catalog write); the existing destructive confirmation guard counted the four root file writes as destructive and was explicitly confirmed.
- The native runner first stopped at that required confirmation guard before importing any configuration. After fixing the test harness to pass the explicit confirmation, the native run completed. Both source root descriptors and source BSL modules stayed byte-exact; target root descriptors stayed byte-exact through compare/merge. The checked-in fixture hash was unchanged. The original infobase baseline was restored, its CDT336B test extension returned to `active=yes` and passed its extension check, and the owner-marked scratch directory was removed.
- The four root file writes are currently counted as destructive because each replaces an existing module file. Any change to that classification is a separate UX/operation-classification follow-up; this tranche keeps the existing confirmation guard.
