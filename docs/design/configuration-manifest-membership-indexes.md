# Lazy configuration manifest membership indexes

## Scope

Defer construction of the two membership indexes exposed by `ConfigurationFileManifest`:

- `entriesByRelativePath: ReadonlyMap<string, readonly ConfigurationFileManifestEntry[]>`
- `directoryPathsByRelativePath: ReadonlySet<string>`

Keep manifest enumeration, owner/path indexes, entry and directory arrays, subtree count views, selected-package filesystem checks, and public TypeScript types unchanged. This change moves two allocations from compare-time manifest construction to first membership-property access; it does not promise to reduce memory after a selected package has materialized both indexes.

## Repository facts

- `buildConfigurationFileManifest` currently constructs `entriesByRelativePath` and `directoryPathsByRelativePath` eagerly in `buildManifestTreeIndexes`, then returns them on the manifest object. The manifest remains captured by the compare workspace/materializer lifetime.
- The two manifest membership properties are consumed in production only by `packageTreeMatchesManifest` in `linkedDesignerPackageHydration.ts`, during selected linked-package preflight. It checks every current package file against the file map and every current package directory against the directory set.
- The sibling `subtreeFileCountsByDirectory` and `subtreeDirectoryCountsByDirectory` are independent eager readonly views built by `buildSubtreePathCountViews`; this tranche does not defer or replace them.
- The membership key protocol is `metadataManifestRelativePathKey`: convert backslashes to `/`, remove trailing `/` code units, and lowercase. It does not collapse repeated separators. The file map stores every entry in input order under its canonical key, including arrays when multiple entries share that key; the directory set deduplicates keys in first-seen order. Lookup remains the native Map/Set protocol and is exact on the already-canonical query key.
- The controlled UH report [`configuration-compare-memory-countviews-20261206-113851.json`](../../suite-reports/configuration-compare-memory-countviews-20261206-113851.json) completed both manifests with 50,217 objects, 125,422 entries, and 115,951 directories per side, then stopped before hydration. Sampled self-size attributed 86,007,608 B to `indexEntriesByRelativePath` and 36,449,216 B to the directory-index population stack. Both hydration calls were cancelled before useful work (about 14 KB and 8 KB heap deltas). These profiler values are sampling estimates, not exact retained sizes.
- `scripts/benchmark-configuration-compare-memory.cjs` reads `directoryPathsByRelativePath.size` for its counts-only telemetry. Under this contract that read materializes the directory Set by design. Do not change the probe to avoid this access for a lower-looking profile; report this observer effect. The probe does not otherwise need to materialize the file map.

## Decision

Add a small internal `lazyManifestMembershipIndexes.ts` helper. It receives the existing manifest entry array and `directoriesByOwnerObjectId` map without enumerating either at helper creation. Its two property getters each build their respective native Map or Set on first access, cache the instance, and return that same instance on every later access.

`buildConfigurationFileManifest` returns the existing manifest fields and installs explicit forwarding getters for these two properties. Do not spread or eagerly read an intermediate lazy-index object while constructing the manifest. Build the two indexes independently: reading the file map alone must not construct the directory Set, and vice versa. The helper iterates the existing entry array or owner-directory map only when the matching getter is first read and does not retain an extra flattened directory array.

## Alternatives considered

| Option | Trade-off | Decision |
| --- | --- | --- |
| Lazily build and cache native Map/Set instances on first property access | Small internal change, preserves exact Map/Set behavior and defers work until linked-package preflight. Memory is still retained after first selected access; count-only telemetry materializes the Set. | Selected |
| Replace membership indexes with compact custom hash/trie views | Could reduce representation cost, but changes Map/Set protocol and broadens the surface around a currently narrow consumer. | Rejected |
| Scan manifest entries and directories for each selected package | Avoids retaining the indexes, but repeated full-manifest scans grow with manifest size times selected-package count. | Rejected |

## Contracts and data flow

- The `ConfigurationFileManifest` interface and property types do not change. Before a membership property is accessed, its Map/Set has not been allocated.
- First access to `entriesByRelativePath` returns a real native `Map`; first access to `directoryPathsByRelativePath` returns a real native `Set`. Each getter caches independently, and repeated reads return the same instance.
- The file map keeps duplicate canonical keys as ordered value arrays; repeated `get` calls return the same stored array. Map key iteration order and directory Set insertion order remain unchanged.
- Canonical key creation continues to use `metadataManifestRelativePathKey`. No query normalization is added to native `.get` or `.has`; callers keep their current normalization responsibility.
- Snapshot inputs are treated as immutable by the existing host contract. No Map or Set custom class, proxy, hash table, or custom `ReadonlyMap` implementation is added for these membership views.
- Subtree count views and all other manifest data remain eager. No filesystem traversal or compare-to-preview/execute guard changes.
- When a selected package is validated, the existing preflight reads the file map and directory set and compares the current path set against the compare-time manifest. These materialized instances remain reachable for the manifest/workspace lifetime.
- This tranche postpones membership-index allocation. It does not claim to reduce the memory cost of selected package hydration, the subtree count views, or the full compare workflow.

## Implementation plan

### Commit: `perf(compare): defer manifest membership indexes`

**Files**

- `src/compareMerge/inventory/lazyManifestMembershipIndexes.ts`
- `src/compareMerge/inventory/configurationFileManifest.ts`
- `test/suite/compareMerge/configurationInventory.test.ts`
- `test/suite/compareMerge/linkedDesignerPackages.test.ts`
- `scripts/benchmark-configuration-compare-memory.cjs`
- `docs/design/configuration-compare-memory-diagnostic.md`
- `.gitignore`
- `docs/design/configuration-manifest-membership-indexes.md`

**Changes**

- Start with a registered `configurationInventory` RED that spies on `Map.prototype.set` and `Set.prototype.add`, filtered to known fixture relative paths and manifest-entry value shape. Assert zero membership population during manifest build, one population on first access to each property, and no additional population on repeated access. Restore both prototypes in `finally`.
- Add direct helper coverage with counting entry/directory iterables to prove no dependency enumeration before the corresponding getter is accessed. Also check independent first access, cached native Map/Set identity, duplicate canonical file keys and stable ordered value arrays, canonical directory Set order, exact Map/Set query behavior, and key normalization through the existing key helper.
- Extend the registered linked-package path-set guards to rename one source leaf file and one empty source directory after compare while keeping each corresponding file/directory count unchanged. Selected preview must still fail closed when the canonical membership `.has` checks run; target bytes and the remaining source bytes must stay unchanged.
- Integrate the helper with explicit getters on the returned manifest object. Leave count-view construction and linked-package preflight checks unchanged.
- Add the helper's emitted JavaScript file as the eighth entry in the diagnostic script's compiled-file fingerprint. Keep existing JSON reports unchanged.
- After the agreed bounded UH measurement, append the actual result and limitations to `configuration-compare-memory-diagnostic.md`, including the telemetry observer effect. Do not infer retained-size or end-to-end improvement from sampled self-size alone.

**Contracts**

- Internal helper contract: `createLazyManifestMembershipIndexes(entries, directoriesByOwnerObjectId)` exposes readonly-typed `entriesByRelativePath` and `directoryPathsByRelativePath` properties backed by independently cached native Map/Set instances.
- Manifest public shape remains unchanged; only the runtime property descriptors for these two values become getters.
- Existing entry/directory order, duplicate handling, canonical keys, values, and Map/Set query semantics remain stable.
- Selected package preflight still validates the entire observed file/directory path set against compare-time membership before preview. Existing CAS, source/target snapshot, and execution guards are untouched.

## Verification and resource boundary

- The public population-spy RED failed before the helper existed: it observed the file Map population during manifest construction, and the direct helper import was unavailable. After implementation, shared `npx tsc -p tsconfig.test.json` completed with code 0; `configurationInventory` passed 18 tests and `linkedDesignerPackages` passed 32 tests. After strengthening the direct helper case to access the Set first, test-only transpilation succeeded and `configurationInventory` passed 18 tests again.
- Root acceptance passed production compilation, strict ESLint, the LOC guard, and scoped diff checks. A fresh local run passed 47 cases; three filesystem cases exceeded Mocha's default two-second timeout and passed unchanged on a targeted retry with a 15-second timeout.
- After CFE released the native slot, the bounded UH probe used the transferred private baseline rooted at `fd2d1bde` with three emitted overlays. It completed both manifests and stopped before hydration. The report, eight fingerprints, memory observations, and limitations are recorded in [`configuration-compare-memory-diagnostic.md`](configuration-compare-memory-diagnostic.md#uh-capture-lazy-manifest-membership-indexes-2026-12-06).
- The diagnostic script's `.size` telemetry access intentionally forces the directory Set to build. This run confirms that observer effect in the sampled stacks; it does not measure the selected-package preview that materializes the file Map and does not represent a no-membership-allocation run.
