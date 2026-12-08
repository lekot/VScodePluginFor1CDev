# CFE paired BSL module compare

## Scope and admission

Add deep comparison for paired non-Configuration CFE BSL modules under paired metadata owner rows. Resolve module paths and kinds from the canonical standard-module registry; cover Common, Object, Manager, RecordSet, and ValueManager kinds. Derive the stable module ID from the host-proved owner row plus module kind, never from the physical CFE directory name or basename alone. Keep Configuration root modules in their separate compare slice.

Parse every present/present paired module, including equal modules. If either side lacks the module, do not parse routines: expose a module-only whole-file candidate with captured byte preservation and existing target/source guards. Deletion remains an explicit destructive manual choice and is excluded from bulk selection. An unpaired owner keeps the existing whole-object route. In format 2.19+, physical module-file presence is the active-property signal; an absent `PropertyState` does not block import or comparison. When an unpaired adopted module is added and the target descriptor lacks its state, coalesce the file write with the minimal target owner descriptor update to `Extended`. Preserve the target UUID, anchor, and other descriptor fields; leave source bytes/XML untouched. An existing valid `Extended` state leaves target XML bytes unchanged. A malformed, duplicate, or explicitly non-`Extended` state for that module blocks the operation. For formats before 2.19, no state edit is needed.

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

1. Add a CFE BSL pairing/projection helper and host-owned immutable module/routine selections.
2. Connect it to `extensionSemanticProjection.ts`, `extensionCompare.ts`, and `extensionTransfer.ts` without changing `configurationCompareService.ts` or the central module registry.
3. Add a CFE-specific routine/file materializer path that reuses range captures and captured-file candidates, handles unpaired modules without routine parsing, and enforces owner/module candidate coalescing.
4. Keep C&V proof-required until the follow-up marker parser is implemented.
5. Add targeted public compare/materialize regressions first, demonstrate Red, then implement and prove Green. Verify equality, ownership, decorator identity, byte preservation, no-parse unpaired modules, and snapshot drift across preview/approval/execution.

## Explicit remaining matrix

This tranche does not claim complete CFE BSL coverage. Command and Form modules remain on their existing linked-module paths until they are explicitly integrated with the paired module helper. Configuration-root modules remain in their separately owned CF compare slice. C&V remains proof-gated pending the marker parser and base method witness.

The no-routine-parse guarantee applies to module-only whole-file copies beneath a paired owner. A full-owner copy still runs `unsupportedExtensionInterceptReason` over its BSL sidecars; recognized Before/After/Instead decorators may call the structural interceptor scanner there. A separate follow-up must add a parser-call invariant for full-owner unpaired files while preserving the lexical C&V proof gate.

## Acceptance evidence

The paired-module tranche passed a fresh test TypeScript build and 139 targeted runtime tests covering routine parsing, conditional-context diffing, interceptor spans, public CFE comparison/materialization, LF/CRLF/CR with and without BOM, and real target-byte drift. Production compile, lint, and architecture guards passed on the same source snapshot.

Native acceptance used the existing owned CDT336B test infobase. Public compare → preview → approval → execute selected a safe logical insertion into `T336_Before` and an independent `T336_After` interceptor; `T336_TargetOnly` remained intact and unselected. Import, configuration check, apply, and re-export succeeded. The re-exported module and owner retained the merged BSL bytes, local UUID, base anchor, and `Extended` state. CF exports matched before and after the merge and restoration; no CF import/apply ran.

The original CFE export was re-imported, activated, checked, and applied. Its subsequent raw export was not byte-identical and its ibcmd hash-sum changed. Strict XML comparison found the sole file difference in `ConfigDumpInfo.xml`: only `configVersion` changed for `CommonModule.T336_Feature.Module`, `CommonModule.тестМодуль.Module`, and `Configuration.CDT336B`. All IDs, names, other attributes, nodes, order, and text matched; the other six CFE files were byte-identical. The CFE owner descriptor remained byte-identical with the same local UUID, base anchor, and module `Extended` state. Treat this as semantic restoration with regenerated dump versions; do not describe the entire CFE export or binary hash as byte-exact.

Detailed evidence is in `suite-reports/cfe-public-merge-native-supplemental.json`; the original strict byte-restore failure remains in `suite-reports/cfe-public-merge-native-last.json`.
