# wiki-topology-flip

Flip the WIKI dimension's topology onto its event log. `public.graph_events` (graph_kind='wiki')
becomes authority for graph membership; `wiki.page_nodes` / `wiki.page_links` become derived state
written only by the projector; the read of `wiki.pages.links` / `wiki.curated_links` as the source
of graph membership is DELETED. The "+1" (reconciliation accounting) is NOT this feature.

## Specs

**S1 — The request, verbatim.** The objective sentence, exactly as it reached this assignment:

> `hagamos el flip de wiki para eliminar la asimetria y el +1`

The human's full turn is quoted verbatim in L1; it adds the leading instruction `delega y haz push y`
and does not alter the objective. This feature serves the FLIP and the removal of the asymmetry only.
The `+1` belongs to a separate unit; S14 governs what that means here.

**S2 — THE TABLE READ IS DELETED, NOT MADE RARER.** Verbatim:
`THE TABLE READ IS DELETED, NOT MADE RARER. A read path kept behind a flag is not flipped.`
After this feature no code path may derive wiki graph node/edge membership from
`wiki.pages.links` or `wiki.curated_links`, and no flag, option, environment variable or
configuration may restore that derivation. The surface as measured before the feature starts:
`buildGraphData` (`packages/wiki/src/viewer/graph.ts:95`) builds edges in `buildEdges`
(`:134`) from `DefaultViewerPage.outgoingLinks` and `.danglingLinks`, and is called from
`packages/wiki/src/viewer/snapshot.ts:196` and `packages/wiki/src/eval/graph-health.ts:100`.
Which reader populates `outgoingLinks` is MEASURED first and stated in the record; it is not
assumed by this spec.

**S3 — For the wiki dimension the log is the write model and the graph surface is derived state.**
`public.graph_events` rows with graph_kind='wiki' are authority for membership.
`wiki.page_nodes` and `wiki.page_links` are written ONLY by
`packages/wiki/src/dimensions/wiki/topology-projection.ts` (`projectWikiTopology` :478,
`rebuildWikiPageLinks` :511). No compiler, resolver, curated-links or ingest stage writes them.

**S4 — NO STAGE SUPPLIES A MEMBERSHIP.** Verbatim:
`Make the wrong shape unrepresentable rather than validated against — the precedent is
PageTopologyRewrite losing its known field.`
Any caller-supplied membership or `known`-shaped input to the projection is REMOVED, so that the
wrong shape cannot be expressed. Validating such a field, defaulting it, or reading it "safely" is
not a substitute and is a RED.

**S5 — THE COMPARED SURFACE IS DECLARED BEFORE IT IS MEASURED.** Verbatim:
`A COLUMN MINTED AND LEFT OUTSIDE THE COMPARED SURFACE IS BUILDING THE ANSWER AND NOT THE CHECK.
Anything the comparison does not look at must be named as excluded, on purpose, in the record.`
Before the comparison is written, this feature publishes a surface declaration naming each table,
its key, the compared columns, and every exclusion with the reason it is excluded. Any column this
feature mints is either inside that surface or named as an exclusion with a reason. The existing
shape to copy: `packages/llmwiki-kg/ts/src/core/kg-events/compared-columns.ts:203`
(`COMPARED_SURFACES`), `flip-capture.ts:160` (`ExemptionDeclaration`),
`flip-stability.ts:501` (`exemptDeclarations`).

**S6 — Zero divergence is the objective, stated as one number.** Verbatim:
`The wiki topology rebuilt FROM THE LOG ALONE must diverge from the current live topology by ZERO
over a population you DERIVE and NAME. Not "closer". Not "the same on the cases we sampled". Zero,
over a stated population, with the derivation in the record.`
Every exemption applied to that number is shown to BITE: an assertion that the comparison FAILS
without it. A comparison whose exemptions have never been observed biting has not been exercised.

**S7 — WIDEN THE CRITERION, NEVER NARROW IT.** Verbatim:
`And rule F13 stands as ruled, Option A: narrowing happens on TARGETS through index-membership.ts
and NEVER on source; narrowing source is a RED. resolved-targets.ts and index-membership.ts are the
existing seam.`
A change that narrows source, or that fails to widen where widening is required, is a RED and is not
committed.

**S8 — The projection is a read model, and agreement is not sufficiency.** Verbatim:
`Under the flip both sides of the boundary are the projection, so a diff between log and tables
proves AGREEMENT, NEVER SUFFICIENCY`.
Any record quoting the zero-divergence number says at that point that it proves agreement between
log and projection, not that the log is complete. It is never presented as sufficiency.

**S9 — Test-first.** One RED test per rule this feature states, observed RED before implementation and
GREEN after, with the focused output recorded. For every existing command or option this change
touches, one test proves its previous behaviour still holds. No wall-clock assertions: counts may be
asserted, durations may be printed. Tests must not depend on timing or external services.

**S10 — The mutation pin is mandatory where a rule is a comparison.** Verbatim:
`the rule is EXERCISED when a code path implementing it runs over a corpus; it is PROVEN when that
comparison was OBSERVED, on a NAMED POPULATION, TO BE ABLE TO FAIL. Restore byte-exactly and record
the digest.`

**S11 — Reversibility.** Anything that changes what production reads is restorable: the state before
and after are recorded, and the command that restores the previous state is written into the record.

**S12 — Documentation moves with behaviour.** The engineering record that describes this behaviour
(`docs/wiki-event-sourced-topology.md`) is updated in the same slice that changes it, per
`AGENTS.md` "A behaviour change updates the record that describes it, in the same change".

**S13 — Gate of record.** The final tree owes ONE full-suite gate run by hand, detached into a scratch
log: `turbo run test --filter=//` — never bare `pnpm test`. It is taken inside a window agreed
with the Manager, with a POST-HOC contamination check by /proc start ticks over the run's
[START, END] interval. The report names the population, EVERY SKIPPED TEST BY NAME with its printed
reason or the words "not printed", the turbo summary WITH its cached-versus-executed split, the build
decision observed or declared UNOBSERVABLE, and the `[test-database]` line verbatim. If it aborts
or is disqualified there is NO VERDICT, and no population is synthesised by tallying check marks.

**S14 — The "+1" is not repaired here.** Verbatim:
`A count that failed to reconcile must not be repaired by the change that alters the thing being
counted.`
A reconciliation discrepancy found while taking this feature's measurements is REPORTED as a finding
with its evidence and left unrepaired. No accounting, counter or tally is changed by this feature.

## Tasks

| ID | Serves | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T0 | S9 (enabling) | worker | pending | n/a — gitignored install |
| T1 | S2, S5, S6 | verify + worker (doc edit) | pending | pending close-out |
| T2 | S2, S3 | worker | pending | pending close-out |
| T3 | S2 | worker | pending | pending close-out |
| T4 | S3, S4 | worker | pending | pending close-out |
| T5 | S7 | worker | pending | pending close-out |
| T6 | S1, S6, S8 | worker | pending | pending close-out |
| T7 | S10 | worker | pending | pending close-out |
| T8 | S11 | verify (read-only) | pending | pending close-out |
| T9 | S12 | worker | pending | pending close-out |
| T10 | S13 | verify (read-only) | pending | pending close-out |

T0 — Install the workspace so any test can run at all: `corepack pnpm install --frozen-lockfile`
(no `node_modules` exists in this worktree in any of the three locations checked). Nothing is
committed; the tree stays clean.

T1 — MEASURE, do not implement. Produce the pre-flip surface record: which reader populates
`DefaultViewerPage.outgoingLinks`; the verbatim columns of `WikiPageLinkRow` /
`WikiTopologyProjection` and of `wiki.page_links` / `wiki.page_nodes`; the six wiki event
payload types; and therefore whether a curation/kind field must be minted for the projection to
carry the edge set that `wiki.pages.links` carries today. Output is the S5 surface declaration,
returned as text by the read-only verifier and appended to this document by a worker; the verifier writes nothing.

T2 — Repoint production graph edges onto the projected surface, test-first, with the existing viewer
graph behaviour pinned by a test that proves the previous behaviour still holds.

T3 — Delete the table read: remove the derivation of graph membership from
`wiki.pages.links` / `wiki.curated_links`, with a structural test that no such read path
remains (not a flag, not a fallback).

T4 — The projector is the only writer of the graph surface, and no stage supplies a membership: drop
any caller-supplied `known`-shaped input rather than validating it (S4).

T5 — Narrowing on targets only through `index-membership.ts`, with a RED test proving a
source-narrowing shape is refused (S7).

T6 — The rebuild-from-the-log-alone comparison: scratch schema, derived and NAMED population, zero
divergence, exemptions declared and each shown to bite.

T7 — The mutation pin: the comparison observed able to fail on that named population, byte-exact
restore, digest recorded.

T8 — Reversibility check: before/after state and the exact restore command.

T9 — The engineering record updated to describe the flipped behaviour.

T10 — The gate of record on the final tree, inside an agreed window, reporting every item S13 names.

## Log

**L1** (human, verbatim): `delega y haz push y hagamos el flip de wiki para eliminar la asimetria y el +1`
