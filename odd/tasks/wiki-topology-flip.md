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

**Amendment (T2 convention gate, measured).** The edge constructor is `buildEdges` at
`packages/wiki/src/viewer/graph.ts:149`; the `:134` cited above lands inside
`buildGhostDisplayMap` (`:131-139`). Two further body-derived quantities are graph membership and are
covered by this spec: `buildNode` (`graph.ts:201`) computes `outDegree` from
`page.outgoingLinks.filter(...)`, and `graph.ts:156-159` emits ghost edges from
`page.danglingLinks`. `collect.ts:200-203` KEEPS its assignment: `outgoingLinks` has non-graph
consumers (`viewer/api-pages.ts:468`, `viewer/server.ts:506`) and five parity pins, and this spec's
subject is GRAPH membership, not the page payload.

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

**S15 — The user-facing consequence of the flip is declared, not absorbed.** The wiki graph's edges
come from the log; a checkout with no Stack has no log. In that state the viewer graph reports an
explicit unavailable signal and NEVER renders a body-derived graph. Measured convention behind this
rule (T2 convention gate): `viewer/snapshot.ts:122` `index: { available: false, href: INDEX_HREF,
body: "", outgoingLinks: [] }` with its own rule "that is the honest classification of a state that
was never read … and NO read is performed", and `eval/stats.ts:29-32` "reports available: false — a
DISTINCT degrade signal, never silently 0".
The documented Stack-less viewer therefore loses its page graph: `docs/introduction.mdx:47`,
`docs/guides/clp/build-your-first-profile.mdx:20-22`, `docs/troubleshooting/faq.mdx:151`. T9 updates
those statements in the same change that changes them (S12).
If this consequence is rejected, the feature stops: the only alternative is a body fallback, which S2
forbids, and a fallback reachable only in one backend is a flag by another name.

## Compared surface — S5 declaration (T1)

Measured at `65667714` by read-only inspection; every path:line here was observed, not inferred.

### 1. What the flip displaces, measured

The assignment names the read as `wiki.pages.links` / `wiki.curated_links`. The measurement does
not confirm that shape, and the correction is recorded because S2's deletion target depends on it:

- production input: `buildGraphData` (`packages/wiki/src/viewer/graph.ts:95`) -> `buildEdges`
  (`:134`) over `DefaultViewerPage.outgoingLinks` and `.danglingLinks`;
- `outgoingLinks` is ASSIGNED at `packages/wiki/src/viewer/collect.ts:202` from
  `extractWikilinkSlugs(page.body)` resolved against in-memory shells; `danglingLinks` at
  `:203` from `extractWikilinkTargets(page.body)`;
- the `wiki/index.md` page is assigned the same way at `packages/wiki/src/viewer/snapshot.ts:235`;
- neither path issues SQL. The edge set is derived from PAGE BODIES AT READ TIME.
  `packages/wiki/src/pages/list.ts:219` (`links: extractWikilinkSlugs(body)`) fills
  `wiki.pages.links` from the same parse, so that column is the same authority wearing a different hat.

So the authority the log must displace is THE MARKDOWN BODY PARSED AT READ TIME. Deleting a SQL read
would have flipped nothing.

### 2. What the log carries today

`LinkEstablishedPayload = { fromPageId, toPageId }` and `LinkWithdrawnPayload = { fromPageId,
toPageId }` (`topology-events.ts:174`, `:182`); node payloads carry one `pageId` (`:154`,
`:168`), `ConceptMergedPayload` two (`:160`). Emitters: `topology-emission.ts:746` and `:910`.

No payload distinguishes a curated link from a body wikilink, and
`packages/wiki/src/compiler/curated-links-apply.ts` emits no topology fact at all (measured: zero
matches for emit, append, graph_events or topology). No column is minted by this feature: curated
links were never in the viewer graph either (see 4).

### 3. Compared surface

Surface A -- `wiki.page_links` (`migration_wiki_page_links.sql:43`)
key: (`stack_id`, `from_page_id`, `to_page_id`). Compared: row presence, and `valid_to is null`.
Excluded on purpose: the VALUES of `valid_from` and `valid_to` -- timestamps are not content, and
comparing them would make the number depend on the wall clock (S9). `stack_id` selects the
population; it is not content.

Surface B -- `wiki.page_nodes` (`migration_wiki_page_nodes.sql:53`)
key: (`stack_id`, `page_id`). Compared: row presence, and `retired_at is null`. Excluded for the
same reason: the VALUES of `declared_at` and `retired_at`.

### 4. Population, derived and named

`P_stack` is derived by a predicate fixed BEFORE the comparison runs: every row of Surface A and
Surface B for one stack whose `from_page_id` / `page_id` satisfies `isWikiPageId`
(`topology-projection.ts:214`), the same predicate the projector uses to decide what it can
address. Rows failing it are excluded because no event kind can name them, so no log could
reconstruct them; including them would measure the vocabulary rather than the projection.

The count is NOT stated here. T6 states it with the query that produced it.

Exclusions, each of which must be SHOWN TO BITE -- an assertion that the number would change if the
exclusion were lifted, or a stated count the exclusion removes:

- curated links (`wiki.curated_links`): excluded because they were never in this graph. Bite: a
  fixture carrying curated rows whose edge set differs from the body's.
- `danglingLinks` ghosts: not yet excluded -- see 5.

### 5. Known open, decided by measurement and never by quiet exclusion

Three populations can make the number non-zero, and none may be absorbed silently:

1. ghost/dangling edges -- `graph.ts:142` emits edges to ids that have no page; the log's
   membership rule may be unable to express them;
2. pages edited by post-sea repair (`packages/wiki/src/compiler/index.ts:2032`,
   `repairAndApplyLinks`, no topology port) -- recorded by the predecessor's F10 measurement, not
   re-measured in T1;
3. OKF import (`okf-refresh.ts:46`, no topology port) -- same provenance as 2.

Each ends WIDENED (emission added, the criterion loosened toward truth) or NAMED EXCLUDED with its
measured count. A third ending -- excluding it because the number was embarrassing -- is S7's RED.

## Tasks

| ID | Serves | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T0 | S9 (enabling) | worker | pending | n/a — gitignored install |
| T1 | S2, S5, S6 | verify + worker (doc edit) | done | this commit (docs-only: the declaration above) |
| T2 | S3, S5 | worker | done | pending close-out |
| T3 | S2, S15 | worker | pending | pending close-out |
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

T2 — The projection read port. A row store under `packages/wiki/src/dimensions/wiki/` that reads
`wiki.page_links` (`valid_to is null`) and `wiki.page_nodes` (`retired_at is null`), shaped like
`CuratedLinkStorePort` (`packages/wiki/src/compiler/curated-links.ts:130`) and living beside its
siblings. It is the FIRST production reader of those tables, so it has an analogy, not an ancestor.
It returns VALUES; it never hands a port to the graph.

T3 — Repoint the graph onto those values and delete body-derived membership. The edge input to
`buildGraphData` is REQUIRED: an optional input is the forbidden flag (`graph.ts:66-70` documents
"when ABSENT … byte-identical to the wikilink-only graph"). `buildEdges`, body-derived `outDegree`
(`graph.ts:201`) and body-derived ghost edges (`graph.ts:156-159`) all go; a missing projection yields
the explicit unavailable signal of S15. RED tests: (i) a body edge absent from the projection must
VANISH from the graph; (ii) a projected edge absent from the body must APPEAR; (iii) degree comes from
the projection; (iv) no projection yields unavailable and never the body. The ghost population is
measured and reported here, decided in T6.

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

**L2** (T1, measured at `65667714`): the pre-flip surface was measured read-only. Finding that
changes the feature's premise: `buildGraphData` reads no SQL; its edges are assigned from the page
BODY at `packages/wiki/src/viewer/collect.ts:202` (`extractWikilinkSlugs`), so the authority being
displaced is body-parsed-at-read-time membership, not a table read. No column is minted: no payload
distinguishes curated from body wikilinks and `curated-links-apply.ts` emits no topology fact. The
S5 declaration above records the compared surface, the derived population `P_stack`, and three
known-open populations that must end widened or named-excluded. Evidence: `grep -rn outgoingLinks
packages/wiki/src`, `sed -n '145,180p' topology-projection.ts`, both projection migrations, the six
payload types, `grep -n curated-... topology-events.ts`. Next: T2 repoints production edges onto the
projection and REPORTS divergence; zero is T6's business, not T2's claim.

**L3** (T2): the row store exists — `packages/wiki/src/dimensions/wiki/topology-rows.ts` (new;
`readWikiTopologyRows(db, stackId)` returning `{ edges: WikiTopologyEdge[]; pageIds: string[] }`, both
ordered and both read-only) with `test/dimensions/wiki-topology-rows.test.ts` (new, 6 cases). It is
the FIRST production reader of `wiki.page_links` / `wiki.page_nodes`; header names the writer
(`topology-projection.ts`, `projectWikiTopology` / `rebuildWikiPageLinks`) and says so. Serves S3
(derived state readable, log untouched) and S5 (Surface A and Surface B exactly as T1 declared).

SQL issued, verbatim (both inside ONE `withTenant` transaction, so the two halves are one instant):

```sql
select from_page_id, to_page_id from wiki.page_links
 where stack_id = $1 and valid_to is null
 order by from_page_id asc, to_page_id asc;

select page_id from wiki.page_nodes
 where stack_id = $1 and retired_at is null
 order by page_id asc;
```

`valid_to is null` / `retired_at is null` are IN the statements and there is no parameter that can
widen them back to dead rows (S2). Neither mark is SELECTed, so no timestamp is content (S5's
exclusion). Ids come back exactly as stored (`concepts/<slug>`); no normalizer minted. Decisions
recorded: (a) ONE entry point for both surfaces, copying `rebuildWikiPageLinks`'s one-table-pair
reason; (b) values only — no port, no handle, no callback — so tenancy stays decided in this layer
(`curated-links-row-store.ts` header `## Tenancy` copied, `where stack_id = ...` stated in the
statement as well as by RLS); (c) no `isWikiPageId` filter here: that predicate defines T6's derived
population `P_stack`, and narrowing a reader to it would be a delete of rows the surface declares
compared. Nothing reads this module yet — T3 does the repoint.

Checks actually run, exact commands and observed results:

- RED (test written first, module absent):
  `pnpm exec vitest run test/dimensions/wiki-topology-rows.test.ts` -> exit 1,
  `Error: Cannot find module '../../packages/wiki/src/dimensions/wiki/topology-rows.js'`,
  `Test Files 1 failed (1)`, `Tests no tests`.
- GREEN (same command, after the module): exit 0, `Test Files 1 passed (1)`,
  `Tests 6 passed (6)`, `[test-database] started pgvector/pgvector:pg16 container` (no opt-out env
  set; a container of the pinned image was started by the run itself).
- `pnpm exec tsc --noEmit`: exit 0, no diagnostics. Scope note: the root `tsconfig.json` EXCLUDES
  `**/*.test.ts`, so that run covers the module and not the new test file. The test tree's own
  project, `tsc --noEmit -p tsconfig.test.json`, reports 235 pre-existing errors across the repo and
  NONE whose path contains `wiki-topology-rows`, so the new test type-checks clean against its
  existing baseline.

Not run, declared rather than implied: the full-suite gate (T10's, not this task's), any mutation
pin (T7's; this task's rules are not comparisons), and any consumer wiring (T3's).

The work unit also carries three probe tests returned by the independent verifier after its PASS — a
no-timestamp payload (the value is exactly the key columns, no validity mark anywhere in it), no
reader-level narrowing (a row whose id is outside `isWikiPageId`'s page directory still comes back,
because narrowing belongs to T6's `P_stack` derivation and not to this read), and no include-expired
switch (a third argument cannot widen the read back to dead rows) — together with a CORRECTED tenancy
claim: the earlier draft said a statement that forgot the bind "would see no rows rather than another
Stack's", which the verifier measured to be unobservable in this suite because the harness role
bypasses RLS; the header now states the policy's real reach (FORCE RLS plus `tenant_isolation` for the
app role), that the suite cannot demonstrate it, and that the explicit `where stack_id` predicate is
LOAD-BEARING there and is what the tenant case pins. With the three probes the test file is 9 cases,
the file is under 400 lines and every case is under 40 lines.
