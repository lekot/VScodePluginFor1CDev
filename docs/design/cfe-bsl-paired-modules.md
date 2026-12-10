# CFE paired BSL module compare

## Scope and admission

Add deep comparison for paired non-Configuration CFE BSL modules under paired metadata owner rows. Resolve module paths and kinds from the canonical standard-module registry; cover Common, Object, Manager, RecordSet, and ValueManager kinds. Derive the stable module ID from the host-proved owner row plus module kind, never from the physical CFE directory name or basename alone. Configuration-root modules remain in the CF-side compare slice by format boundary.

The next narrow increment adds only the root `CommandModule.bsl` for a paired `CommonCommand` owner. Both roots must be CFE roots, both owners must be `CommonCommand`, and the row must prove an own/own exact metadata type, qualified name, and local UUID match with `action: 'full-copy'` and no blocking reason. Resolve the exact path as `<owner sidecar>/Ext/CommandModule.bsl`; require exactly one captured file per side. Use a local routine descriptor with `kind: 'CommandModule'` and the BSL indexer's real `Command` kind. Do not add `CommandModule` to `CfeModuleKind`, the standard module registry, or module property-state handling.

Parse every present/present command module, including equal files, and emit the usual paired routine nodes, snapshots, and raw target/source/owner witnesses through the shared routine projection and materializer. This increment creates no whole-module selections. If either file is absent, keep the existing CommonCommand owner/package route unchanged and emit no command routine candidates. Adopted/adopted, mixed-ownership, mismatched identity, and blocked owner rows remain read-only or on their current routes; they do not gain command routine nodes. Selecting a full owner row and a child routine together is rejected by the existing pre-preview overlap guard.

For the standard module kinds, parse every present/present paired module, including equal modules. If either side lacks such a module, do not parse routines: expose a module-only whole-file candidate with captured byte preservation and existing target/source guards. Deletion remains an explicit destructive manual choice and is excluded from bulk selection. An unpaired owner keeps the existing whole-object route. In format 2.19+, physical module-file presence is the active-property signal; an absent `PropertyState` does not block import or comparison. When an unpaired adopted module is added and the target descriptor lacks its state, coalesce the file write with the minimal target owner descriptor update to `Extended`. Preserve the target UUID, anchor, and other descriptor fields; leave source bytes/XML untouched. An existing valid `Extended` state leaves target XML bytes unchanged. A malformed, duplicate, or explicitly non-`Extended` state for that module blocks the operation. For formats before 2.19, no state edit is needed.

Own/own pairing requires the existing exact type, qualified name, and local UUID proof. Adopted/adopted pairing additionally requires the existing exact common-CF configuration and owner-anchor proof; writes go only to the target CFE module and preserve its local adopted UUID. Cross-ownership pairs remain manual/read-only. Namespace and NamePrefix checks come from the already validated owner/root identity and canonical registry path.

An own CFE owner is not borrowed from CF. Its target CFE module is the logical baseline even when an unrelated CF owner happens to share its UUID; own/own projection does not scan base-owner rows or attach CF witnesses. A compare-scoped lazy index is used only for adopted base-owner proofs. It keys exact metadata type plus case-folded UUID, retains duplicate identities as ambiguous, and is discarded with the compare snapshot.

Routine identity is `(moduleId, decorator kind, normalized decorated target method, normalized routine name)`; un-decorated routines use an empty decorator/target component. A normalized-name fallback detects changed decorators and creates a manual conflict rather than a delete-plus-insert. The decorator and its complete routine body are one semantic range. Strings and comments do not create decorators. Parse failures and ambiguous identities block only the affected module/routine.

## Merge contracts

- Equal routines are represented as equal nodes; module equality requires the parsed routine set and non-routine module content to be equal.
- Source-only ordinary routines may be inserted using the existing BSL routine range capture and merge candidate guards. Changed existing logic is auto-mergeable only through the existing logical insertion planner; unsupported edits, deletion, and decorator drift remain explicit manual conflicts. Never silently replace a whole procedure.
- Interceptor collision checks use `(decorator kind, normalized target method)` in addition to the local routine identity. Incoming routines already blocked by the shared conditional-context guard do not poison otherwise selectable incoming handlers. Target collision checks count every retained target handler, including handlers inside conditional branches, because their compiled presence depends on platform flags. Ambiguous affected keys require manual resolution while unrelated keys remain selectable.
- The shared conditional-context guard applies to added and changed incoming routines. Auto candidates require a proven ordinary context (`''`) on both sides; conditional or missing context blocks the candidate. Equal routines remain read-only. CFE projection must honor the diff’s `mergeBlockReason` for every executable status.
- For adopted ordinary methods, a proven shared configuration/owner plus real matching base-file witnesses is sufficient even when both base modules are absent. A base module present on only one side blocks automatic candidates. Raw base-module and unique method proof is reserved for the ChangeAndValidate follow-up.
- Group selected module edits into one deterministic target-file write. Preserve every non-selected byte, including BOM and line endings. Coalesce a selected owner copy with child module/routine changes into one output per path or reject the combination before creating candidates.
- Every candidate binds compare-time target, source-module, owner-descriptor, and (for adopted pairs) common-base witnesses. Candidate creation rechecks snapshots before preview; preview approval and execution validate all witnesses again.
- Keep hash domains explicit: file snapshots and compare witnesses use raw-byte SHA-256; BSL routine/candidate `expectedOldHash` and `newHash` remain normalized semantic hashes. After the raw snapshot guard, composition compares a candidate's semantic old hash with `hashText` of the captured target text. No generic candidate hash field is needed.
- Routine ranges split CRLF, CR, and LF without rewriting source bytes. Derived non-routine/conditional fingerprints normalize line endings; interceptor spans retain atomic decorator/comment/body ranges. Materialization preserves the target's original BOM and line ending.
- C&V is visible as a paired routine but manual in the first tranche. Keep the materializer guard with a proof-required diagnostic; do not claim that the platform rejects the decorator.

## Follow-up C&V proof

The follow-up parser uses a balanced stack for `#Вставка/#КонецВставки` and `#Удаление/#КонецУдаления`, supporting nesting and alternation. It proves each deletion segment against a unique exact span of the corresponding common-base method after EOL normalization. Its witness includes the raw base module hash and unique base method hash/signature, in addition to the adopted owner/common-configuration proof. Malformed markers, unmatched or ambiguous segments, a missing base, or unproven base identity fail closed without a candidate; manual resolution cannot bypass this proof. A whole-procedure take-source choice is available only when both C&V blocks and their shared base proof are valid, and the atomic annotation-plus-body candidate carries target, source, owner, and base witnesses.

## Implementation order

1. Extend the existing paired CFE BSL projector with a locally described `CommonCommand.CommandModule` case, gated by paired own/own owner proof and exact captured sidecar paths.
2. Reuse immutable routine selections, target/source/owner witnesses, and the existing logical routine planner/materializer. Keep whole-module selections and property-state contracts limited to `CfeModuleKind`; do not widen the standard registry or `extensionSemanticProjection.ts` wiring.
3. Preserve existing full-owner and linked package behavior for absent command modules and all unpaired owners. Reuse the current pre-preview overlap rejection for owner plus routine selections.
4. Keep C&V proof-required until the follow-up marker parser is implemented.
5. Add targeted public compare/materialize regressions first, demonstrate Red, then implement and prove Green. Verify equal deep projection, safe insertion and logical change with target-only routine retention, raw target/source/owner drift guards, identity/ownership blocking, absent-file orientations, and owner/routine overlap rejection.

## Explicit remaining matrix

This tranche does not claim complete CFE BSL coverage. The paired own/own `CommonCommand` root command module is covered by the narrow increment above. Nested `Command` package transfer and Form modules retain their current linked designer handling; they do not gain paired CFE routine projection. Unpaired CommonCommand owners retain their whole-owner route. Configuration-root modules remain CF-side because the CFE format has no root `Ext` module area. C&V remains proof-gated pending the marker parser and base method witness.

The no-routine-parse guarantee applies to module-only whole-file copies beneath a paired owner. A full-owner copy still runs `unsupportedExtensionInterceptReason` over its BSL sidecars; recognized Before/After/Instead decorators may call the structural interceptor scanner there. A separate follow-up must add a parser-call invariant for full-owner unpaired files while preserving the lexical C&V proof gate.

## Acceptance evidence

The paired-module tranche passed a fresh test TypeScript build and 139 targeted runtime tests covering routine parsing, conditional-context diffing, interceptor spans, public CFE comparison/materialization, LF/CRLF/CR with and without BOM, and real target-byte drift. Production compile, lint, and architecture guards passed on the same source snapshot.

Native acceptance used the existing owned CDT336B test infobase. Public compare → preview → approval → execute selected a safe logical insertion into `T336_Before` and an independent `T336_After` interceptor; `T336_TargetOnly` remained intact and unselected. Import, configuration check, apply, and re-export succeeded. The re-exported module and owner retained the merged BSL bytes, local UUID, base anchor, and `Extended` state. CF exports matched before and after the merge and restoration; no CF import/apply ran.

The original CFE export was re-imported, activated, checked, and applied. Its subsequent raw export was not byte-identical and its ibcmd hash-sum changed. Strict XML comparison found the sole file difference in `ConfigDumpInfo.xml`: only `configVersion` changed for `CommonModule.T336_Feature.Module`, `CommonModule.тестМодуль.Module`, and `Configuration.CDT336B`. All IDs, names, other attributes, nodes, order, and text matched; the other six CFE files were byte-identical. The CFE owner descriptor remained byte-identical with the same local UUID, base anchor, and module `Extended` state. Treat this as semantic restoration with regenerated dump versions; do not describe the entire CFE export or binary hash as byte-exact.

Detailed evidence is in `suite-reports/cfe-public-merge-native-supplemental.json`; the original strict byte-restore failure remains in `suite-reports/cfe-public-merge-native-last.json`.

## Next bounded increment: paired own/own CommonForm

### Scope and contracts

Extend the existing `projectExtensionFormEventHandlers` entry point for the
exact `CommonForm` own/own row: same type, qualified name and local UUID,
unqualified `full-copy`, and exactly one canonical
`CommonForms/<name>/Ext/Form.xml` plus exactly one
`CommonForms/<name>/Ext/Form/Module.bsl` on both sides. Missing, adopted,
nested, mixed-identity and unsupported rows retain event-only behaviour; no
generic CFE module registry entry is added.

The branch consumes already captured Form.xml and Module.bsl bytes and their
indexes/decorator maps from the existing full branch. No new capture helper
files are needed, and legacy parsing remains unchanged. It must not recapture
or parse a side twice. It reuses `buildExtensionBslRoutineNodes` and the existing linked composer for safe
routine/logical insertions, while XML selection remains a separate candidate.
Event capabilities and event nodes use the same routine selection and candidate
maps, snapshots and module ID; a selected event+routine+logical set creates one
deterministic physical Module.bsl write with no duplicate candidate IDs.

Snapshots retain raw target/source hashes and bytes, both Configuration.xml
witnesses, both owner descriptors, both Form.xml files and both module files.
The common materializer revalidates witnesses before preview; execution rechecks them under its lease. Target
unselected bytes, BOM and EOL remain unchanged; source files are immutable.
Unique target-handler proof, conditional/decorator/C&V guards, XML-only handler
selection and row/routine overlap guards remain fail-closed.

### Implementation plan (single commit)

**Commit: `feat: project paired own CommonForm BSL modules`**

* `src/compareMerge/extensions/extensionLinkedDesignerBsl.ts` — dispatch the
  exact CommonForm branch and share its captured module selection maps with
  existing event projection; preserve the legacy route for every other row.
* `src/compareMerge/extensions/extensionBslModuleTypes.ts` — keep the local
  Form descriptor union only; do not widen `CfeModuleKind` or claim that
  `ExtensionBslModuleSnapshotKind` includes Form.
* `src/compareMerge/linkedDesignerTypes.ts` — add the complete-analysis flag
  to `LinkedFormModuleSnapshot`; `extensionCompare.ts` consumes it for canonical
  Form module grouping/presentation.
* `src/compareMerge/extensions/extensionMaterializer.ts` — include
  `sourceWitnesses` and `xmlPatch.sourceWitnesses` in the common witness
  collector and deduplicate once before preview; execution rechecks the same
  witnesses after approval.
* `test/suite/compareMerge/extensionCompare.test.ts` — 5–8 focused cases for
  complete/equal and changed paired modules, combined event/logical/routine
  selection with one write, XML handler guard, raw drift, identity/ownership,
  conditional/decorator safety and sibling independence.
* `docs/design/cfe-bsl-paired-modules.md` — this bounded scope and contracts.

### Quality gate

Add one positive test first and demonstrate RED. The legacy guard remains on
the captured routine envelope, not on the whole module. The lexical C&V gate
was removed only from generated `out` during an independent mutation check and
the exact gate was restored; that mutation regression is distinct from the
original implementation TDD. Full test-suite, smoke, matrix and native
acceptance are outside this increment.

The paired own/own `CommonCommand` acceptance slice was verified separately: the TypeScript check exited 0; five focused regressions were first demonstrated as 1 passing and 4 failing, then passed after implementation; the broader `extensionCompare`/`linkedDesignerPackages` run completed with 124 passes and one default-2000 ms timeout. The previously failing `CF↔CFE copies registered own Form packages...` test passed when rerun alone with a 10000 ms timeout (1811 ms). Local production compile, strict lint, and architecture guards were green. No native CommonCommand import was tested. The native CommonModule evidence above is a separate acceptance record and must not be attributed to CommonCommand.

The CommonForm focused acceptance slice passed local production compile, strict lint, and architecture guards; `npx tsc` tests were green. The focused `CommonForm|CommonCommand|FormEvent|malformed paired BSL` run passed 15 tests, including equal full CommonForm projection, combined XML + logical + new standalone + handler selection with one Module.bsl write and one XML write, raw preview drift, six post-approval drift cases, negative admission, malformed BSL/non-routine diagnostics, and a C&V ordinary sibling. With the lexical gate removed from generated output, the missing-target-module mutation test failed with `actual true !== false`; exact output restoration then passed the test. No native CommonForm import was tested. The two broader targeted suites reported 133 passes and one contradictory healthy-fixture assertion; after removing that redundant scenario, the corrected diagnostic test and all 15 focused regressions passed. Production compile, strict lint, architecture guards and a fresh test TypeScript build passed on the final source. CI validation remains tied to the resulting commit.
