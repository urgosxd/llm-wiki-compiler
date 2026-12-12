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

**Amendment (T3, measured).** The declared consequence extends to the surfaces that READ the graph:
`viewer/api-pages.ts:307` `graphSummary()` publishes `available` beside its three counts, so a
Stack-less dashboard never reports a metric it never computed as a silent zero; and
`buildContextPack` (`context/build.ts:195`, `:336`, `:348`) derives graph-neighbour annotation and
neighbour expansion from `snapshot.graph`, so a Stack-less pack carries no graph-neighbour reasons.
Both keep working wherever a projection exists; neither may be repaired from page bodies.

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
3. OKF import (`packages/wiki/src/import/okf-refresh.ts:46`, no topology port) -- same provenance as 2.

Each ends WIDENED (emission added, the criterion loosened toward truth) or NAMED EXCLUDED with its
measured count. A third ending -- excluding it because the number was embarrassing -- is S7's RED.

## Tasks

| ID | Serves | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T0 | S9 (enabling) | worker | done | `65667714f12180deaa29aa3eaac2751ea1ff70f0` — the feature's opening contract commit; T0's install itself committed nothing (gitignored `node_modules`) |
| T1 | S2, S5, S6 | verify + worker (doc edit) | done | `a6ec8a1214afd5173727ccb63db0d93a6f60e207` (the surface declaration above), then `a3d32d6e29bff8876685975135179f1640592554` (S15 declared, T2/T3 re-sliced — record-only follow-ups, no code) |
| T2 | S3, S5 | worker | done | `6abcc4772bdb2cb7db1a51ed131404eb305510ce` |
| T3 | S2, S15 | worker | done | `592153079b5ea62aa8fd01e82caa0359e7560b09` |
| T4 (T4a) | S3 | worker | done | `17d00558727a5e0ecc8bae8b12626d2de1fae00e` |
| T4b | S4 | worker | done | `b76b79e75e29100a78f0211d2f121a72e258754a` |
| T5 | S7 | worker | done | `0596bbbbf22e16f89c2835c450a9e2048d1d5dfe` |
| T6a | S5, S6 | worker | done | `75d69079c3e2d946b84ecbcfc30a7cd5ed2718cb` |
| T6b | S1, S6, S8 | worker | done | `16543e6f75082dc5910b4dadf19b8be5a8046324` |
| T6c | S2, S15 | worker | done | `1fe82fcdaa0b4fe2b6f0b0191726f978605c37f3` |
| T7 | S10 | worker | done | `7737967d72231c17c0b9e53f8e32cbc3b485924a` |
| T8 | S11 | worker (route changed from `verify (read-only)` — see L12) | done | `86f64583c9757682c3bc89a591a023b5e3513968` |
| T9 | S12 | worker | done | `897e387b7e8b6aa344c0389a68ff83b01b8bb0e0` |
| T10 | S13 | verify (read-only) | **done** — the gate of record took FIVE runs of `turbo run test --filter=//` over five trees and the FIFTH is GREEN on the FINAL tree `73c0f67a0895b14fb26f60aa4968cf7bc94b315f`: exit 0, population 1379 files / 9657 tests with 9652 passing, number ZERO, contamination HOLDS; the gate directories are retained (`/tmp/gate2-1797035104-941224`, `/tmp/gate3-2991079-1797045416`, `/tmp/gate4-6D1fh91Z`, `/tmp/gate5-1PLBKOZS`) and run 1's raw logs are NOT. See L23 §2 | no commit — a verification task's evidence is its verdict and the verified head, not a diff |
| T11 | S3, S15 | worker | done | `9acff80830d24ee238e7d75f85053cf5d14a5293` |
| T12 | S3, S15 | worker | done | `fd13f1046bf340f8ae07da4fb9f5f3101ee35722` |
| T13 | S5, S6, S11 | worker | done | `eb8670eb199a5b7e562de67638f405bab279cc00` — see L16 |
| T14 | S2, S3, S13, S15 | worker | done | `391798f85ccb0ff0443a22a0cbf9afa8ffc10a57` — see L17 |
| T15 | S13 (the gate) | worker | **done** — its premise was FALSIFIED BY ITS OWN MEASUREMENT (L18): the ten added suites report 3,344 ms of a 923.96 s gate = 0.36%, create seven per-run databases in total rather than one per case (~0.1 s per schema replay), and the residual the differential attributed to them is not a per-file cost. The one surviving slice shipped: per-case Stack waste removed, 373 ms -> 67-185 ms over three runs | `c96b31f41839c6cdedf5822ae572dcfa0cd5a7aa` — see L18 |
| T16 | S9 (linked: S13's diagnosis-free red is the symptom, not the subject) | worker | done — see L19 | `cc9e03d4ff40788816e66a936ef0c0095c884163` |
| T17 | S13 (two stated rules; test-only — linked to S9, whose instrument it freezes) | worker | done — see L20 | `f1336deb07464b526dcc49f99f1b9935b1dc4d94` |
| T18 | S13 (the gate's shape, over the population the census prints; test-only — linked to S9) | worker | done — see L21 | `73c0f67a0895b14fb26f60aa4968cf7bc94b315f` |
| T18b | S13 (the pre-commit gate must PASS and must not be suppressed; test-only — linked to S9) | worker | done — see L22 (the scanner moved out, `fallow:ci` is clean, the header names the real gate home, and the pin's package-selection bucket moved orphan -> meta as a DECREASE, granted union-path edit) | `73c0f67a0895b14fb26f60aa4968cf7bc94b315f` |
| T19 | S1–S15 (the close-out record: the commit map, the gate of record, the readiness finding, the corrections and the hand-back pile) | worker (doc edit) | done — see L23 | `1b200f4c95ce0547f89e41d3724a05d5947dc877` — the close-out edit, docs-only, made after the gate, its parent being the gate tree `73c0f67a0895b14fb26f60aa4968cf7bc94b315f`; this row's OWN SHA is intentionally unnamed for the same reason, since a commit cannot name itself |

T0 — Install the workspace so any test can run at all: `corepack pnpm install --frozen-lockfile`
(no `node_modules` exists in this worktree in any of the three locations checked). Nothing is
committed; the tree stays clean. **Done, and observed rather than assumed (L16, F5):** the install was
satisfied by the repository's pre-commit hook, and the resulting install was measured — `.pnpm`
present, `.package-lock.json` absent, four `@repo` links in `node_modules`, `pnpm-lock.yaml`
byte-identical to the committed one. Fourteen suites have run against it since.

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

T4 — RE-SLICED at L5, and the split is recorded rather than absorbed: the assignment named one task
for two changes with different risks, so it is **T4a** (this row, done) and **T4b** (the next row).
T4a is the SOLE-WRITER PIN: the projector is the only writer of the graph surface, asserted over the
production tree as a set of files and a count of statements, with a declared inventory shaped like
the KG dimension's `writer-inventory.ts`. The claim it pins is an INVARIANT THIS FEATURE ENFORCES,
not a schema constraint: both migrations grant the application role write privilege on both tables
and no trigger refuses a second writer, so the pin is the only thing that keeps a stage out.

T4b — NO STAGE SUPPLIES A MEMBERSHIP (S4), and it is a SEPARATE unit because it changes an interface
rather than adding a check. Scope, exactly: remove the ABSOLUTE link set a stage hands the port.
`PageTopologyPageFacts.links` (`trust/page-apply.ts:141`, doc block `:128-140`) is returned VERBATIM
by `approvedLinks` (`topology-emission.ts:838`, doc block from `:819`) — `if (request.links !== undefined)
return new Set(request.links)` — so a caller states a page's whole edge set and the emitter compares
it as given; and on the reconcile path `PageTopologyIndexEntry.links` (`page-apply.ts:233`) carries
the same absolute set, filled verbatim from the caller's `handed.links` at `resolver.ts:478`. T4b
replaces both with BODIES/DELTAS, so `approvedLinks` can no longer return a caller's set verbatim and
the wrong shape becomes unrepresentable rather than validated against — the `PageTopologyRewrite`
losing its `known` field is the precedent. Two inputs are ALREADY correct and must not move in that
change: `held` (the edges the log currently holds, the comparison's left side) and `known` (the
port's index membership, which decides what a mention NAMES). The declared
`established`/`withdrawn` delta stays only where no body exists to derive from (S4's RED is a caller
stating a membership, not a fixture declaring a delta).

T5 — Narrowing on targets only through `index-membership.ts`, with a RED test proving a
source-narrowing shape is refused (S7).

T6 — RE-SLICED (L8), and the split is recorded rather than absorbed: the assignment's T6 was TWO
changes — CAPTURE the surfaces the number is taken over, and TAKE the number — so it is **T6a** (this
row, done: the three surfaces, normalized, with `P_stack` and its exclusions) and **T6b** (the
rebuild-from-the-log-alone comparison itself: scratch schema, derived and NAMED population, zero
divergence, exemptions declared and each shown to bite). T6a asserts no divergence at all: taking it
before its exemptions exist is the shape S6 forbids.

T6c — The THREE witnesses T3 relocated and still owes, which cannot be closed before T6b because they
need the projection-backed Stack fixture T6b now builds: (a) a GHOST NODE for a dangling wikilink over
`/api/graph` (`test/viewer-server.test.ts`, formerly "includes a ghost node for a dangling wikilink");
(b) BUDGET TRIMMING dropping a connected primary peer
(`test/context-audit-regressions.test.ts`, formerly "removes graph-neighbor when budget trimming drops
the connected primary peer"); (c) the POSITIVE `graph-neighbor` annotation over two linked primaries
(`test/context-pack.test.ts`, formerly "two primary pages connected by a wikilink each gain
`graph-neighbor` as an additional reason"). Each is a witness of S2 (membership is the projection's,
never the body's) and of S15 (the surfaces that READ a graph: `graphSummary`'s `available`, and the
context pack's neighbour reasons) and each must be staged over a Stack that HAS a projection, not in
file mode. T6b's fixture is the rig: `stageFlipCorpus` writes a corpus and runs the production sink and
emitter over it, so a suite can hand `readWikiGraphEdges`'s inputs a real projection.

T7 — The mutation pin: the comparison observed able to fail on that named population, byte-exact
restore, digest recorded.
T8 — Reversibility check: before/after state and the exact restore command.

T9 — The engineering record updated to describe the flipped behaviour.

T10 — The gate of record on the final tree, inside an agreed window, reporting every item S13 names.
STILL PENDING, on purpose and not by omission: the gate is commissioned separately and it MUST run on
the FINAL tree, so running it from this row — with T13's own edits landing after it — would produce a
verdict about a tree nobody will ship. Nothing in this feature may report T10 as done by proxy.

T11 — THE FLIP'S MISSING WRITE SIDE, added after an independent verifier CONFIRMED by demonstration
that the projection had no production materializer: with a 3-row wiki log and no rebuild call,
`buildViewerSnapshot` returned `{"available":true,"nodes":[2 pages],"edges":[]}`, an explicit
`rebuildWikiPageLinks` produced the 1 edge, and `grep -rn "rebuildWikiPageLinks"` over `packages/`
found NO production caller — only doc-block mentions and test call sites. The compile seam
(`resolver.ts`) called `topology.reconcile({ pages })` and the per-page emissions and NOTHING
afterwards materialized the projection, so after T3 every surface that READS it degraded to an empty
graph in every real Stack (viewer graph, `graphSummary()`, `buildContextPack`'s `graph-neighbor`), and
the witnesses could not see it because `test/fixtures/wiki-flip-surfaces.ts` called the rebuild by
hand. The fix is the seam calling the projector AFTER the emissions and INSIDE the same transaction,
so the derived tables and the log facts are ONE unit of work — no window where the log is ahead of
the tables, no second transaction — and the fixture stops doing production's job. Serves S3 (`the graph
surface is derived state written ONLY by the projector`) and S15 (`keep working wherever a projection
exists` — on a real Stack, that must be always). See L13.

T13 — THE CLOSE-READ'S TWO BLOCKERS AND THREE ADVISORIES, closed in one slice because they are five
statements about ONE instrument and the record that describes it. F1 (S11): the restore procedure in
L12 was measured before T12 changed two more production files, so re-measured at HEAD it missed
`packages/wiki/src/compiler/link-repair.ts` and `link-review.ts` and left T12's `materialize()` calls
against a restored-away port member. F2 (S5): the curated-links exclusion's stated bite — "a fixture
carrying curated rows whose edge set differs from the body's" — had no witness anywhere. F3: the
number-carrying cases were `it.skipIf(!harness.reachable)`, so a Docker-less run was green, printed no
number, and asserted nothing. F4: the comparison's right-hand membership was the DECLARED corpus's,
not the resolver's index's, so drift between them could narrow the bodies side into agreement. F5: the
table above still showed T0 and T10 pending. This task changes NO production file: two test files, one
fixture, and this record. See L16.

T14 — THE TWO FAILURES THE GATE OF RECORD FOUND AT `eb8670eb`, repaired by measurement and by RULING.
F1 (S13): the frozen orphan ratchet fired on this feature's own T4a pin — the pin existed and nothing
reached it. F2 (S15): the `viewer.snapshot` parity golden held a populated graph the flipped viewer no
longer serves in file mode, and F3 (the parity coverage gate) was F2's cascade, not a second defect.
F1's fix is ONE `FROZEN_ORPHANS` row carrying the contract's own justification, ruled as option 1
because a row is that contract's mechanism for an INVESTIGATED orphan while pasting a name is what it
forbids; reachability by relocation or by a minted production inventory module was RULED OUT, not
skipped. F2's fix is a golden recording the honest `available: false` graph, with the coverage that
surface loses named, since the capture runs in the named no-database mode and has no log to read. No
production file changed: two test files and one golden. See L17.

T15 — THE SUITE COST OF THIS BRANCH'S OWN TEN ADDED TEST FILES, measured before anything was changed.
The assignment's differential (full suite at `391798f8` with the ten files moved aside: 923.96 s ->
778.31 s, -15.76%) defines the task; the measurement below does not change it and does not re-run it.
What the measurement does is state WHERE those ten files' cost is, and it is not where a per-file
change could reach: their own reported test time is 3,344 ms of the run's 923.96 s (0.36%), each one
creates a per-run database AT MOST ONCE per process and seven of them create one at all, and a schema
replay measures ~0.1 s. One file did carry per-case waste and it is gone (373 ms -> 67-185 ms across
three runs). No production file changed: one test file and this record. See L18.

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

**L4** (T3, worker): the graph's edges are the topology PROJECTION's and the body-derived source is
DELETED, not disabled. Serves S2 (the table read deleted, no flag restores it) and S15 (a run with
no projection reports an explicit unavailable graph and never renders a body-derived one); S3's
consequence is that the graph now reads the derived state the projector writes.

The new signature, verbatim:

```
export function buildGraphData(
  pages: DefaultViewerPage[],
  edges: readonly GraphTopologyEdge[],
  opts?: GraphBuildOptions,
): GraphData
```

The edge input is REQUIRED and POSITIONAL — no field, option, default or environment variable can
supply edges besides this parameter, which is the OPPOSITE of the deleted doc claim that an absent
input yielded "byte-identical to the wikilink-only graph". Deleted outright: the edge constructor
that walked the collector's body-parsed link fields, the ghost-label map taken from the body's typed
text, and the `ghostId` synthesis (nothing is left to synthesise: a projected target already is a
`concepts/<slug>` id). `buildNode`'s out-degree now comes from `buildOutDegreeMap` over the SUPPLIED
edges, keeping the old rule verbatim — only an edge that lands on a real page counts, so a ghost
out-edge does not inflate its source. Ghost nodes are derived from supplied edges whose target is no
page. `GraphData` gained `available: boolean` and `unavailableGraphData()` is the ONE producer of
`{ available: false, nodes: [], edges: [] }` (called by `unresolvedStackSnapshot` and by the
no-projection arm of the snapshot builder).

`viewer/collect.ts` was deliberately NOT touched: its body-parsed link fields have non-graph
consumers (`viewer/api-pages.ts:468`, `viewer/server.ts:506`) and five parity pins, and S2's subject
is GRAPH membership, not the page payload. The flip is that the GRAPH stops reading them, which is
why the grep over `graph.ts` / `graph-health.ts` is empty while `collect.ts` still assigns them.

Wiring: `buildViewerSnapshot` reads the edges through `readWikiGraphEdges(env, authority)` — exported
from `viewer/snapshot.ts`, built on the ONE resolver `withResolvedBackend` plus
`readWikiTopologyRows(db, stack.stackId)`, i.e. the same resolved Stack and handle the sibling
snapshot reads take, so the graph cannot describe a different Stack than the pages it is built over.
`eval/graph-health.ts` calls the SAME helper, and `evaluateGraphHealthOver(pages, edges)` is its pure
half so a file-mode suite can judge a supplied graph.

Checks actually run, exact commands and observed results:

- RED (tests written BEFORE the implementation):
  `node node_modules/vitest/vitest.mjs run test/viewer-graph.test.ts test/eval-graph-health.test.ts`
  -> exit 1, `Test Files 2 failed (2)`, `Tests 5 failed | 23 passed (28)`. The five:
  (R1) "yields NO edge and degree 0 for a body link the projection does not carry" — the old
  `buildGraphData` still returned `[{source: concepts/a, target: concepts/x}]`;
  (R2) "surfaces a projected edge the page body does not contain" — the supplied edge was ignored;
  (R3) "takes out-degree from the projection: three body links, one projected edge" — the old
  `buildEdges` returned all three body edges and degree 3;
  (R4) "reports an unavailable graph and reads no body for edges when no projection exists" —
  `expected { nodes: [ …(2) ], …(1) } to deeply equal { available: false, nodes: [], …(1) }`, i.e. a
  file-mode snapshot still served the body-derived graph;
  (eval) "reports the graph as not measurable instead of reading the bodies" — `evaluateGraphHealth`
  returned a result over the bodies instead of null.
- GREEN (same command, after the implementation): exit 0, `Test Files 2 passed (2)`,
  `Tests 29 passed (29)`.
- `node node_modules/vitest/vitest.mjs run test/viewer-graph.test.ts test/eval-graph-health.test.ts
  test/viewer-collect.test.ts test/context-graph-relations.test.ts` -> exit 0, `Test Files 4 passed
  (4)`, `Tests 48 passed (48)` (the collector untouched and still green).
- `node node_modules/vitest/vitest.mjs run test/viewer-*.test.ts test/eval-*.test.ts` -> exit 0,
  `Test Files 87 passed (87)`, `Tests 917 passed (917)`.
- `node node_modules/vitest/vitest.mjs run test/context-*.test.ts test/mcp-context.test.ts
  test/freshness-context.test.ts` -> exit 0, `Test Files 8 passed (8)`, `Tests 110 passed (110)`.
- `node node_modules/typescript/bin/tsc --noEmit` -> exit 0, no diagnostics.
- `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.test.json`: no error attributable to any
  file this task touched; `test/viewer-graph.test.ts` went from its 11-error baseline to 0 (the
  fixture now builds a complete `DefaultViewerPage`), and every other touched test file sits at or
  below its recorded baseline (`context-audit-regressions` 4 = 4, `context-pack` 8 = 8, the rest 0).
- `grep -rn "outgoingLinks\|danglingLinks\|extractWikilinkSlugs" packages/wiki/src/viewer/graph.ts
  packages/wiki/src/eval/graph-health.ts` -> no output, exit 1 (empty, verbatim).

The ghost population that LEFT the graph, measured: over `examples/basic` (7 pages),
`edgesFromBodies: 28` (outgoing + dangling, i.e. every edge the old builder emitted),
`danglingDerivedEdges: 2`, `ghostNodesDerivedFromBodies: 2` (`concepts/concept-name`,
`concepts/target-page`); re-run after the re-pins, identical. The script is inlined HERE, and not
cited by a scratch path, because a measurement must be reproducible from the repository alone and the
original `/tmp` copy is gone. Save it at the REPOSITORY ROOT (its import is relative to the file, so a
copy under `/tmp` cannot resolve `./packages/...`), run it, then delete it. It re-states the DELETED
arithmetic over the collector fields that are
body-derived and DELIBERATELY KEPT — they no longer feed the graph, which is exactly why the pre-flip
edge set stays measurable; a future "cleanup" deleting them would silently destroy the only
right-hand side the T6 comparison has.

```ts
// Reproduces the ghost population recorded in L4. Run from the repository root:
//   node_modules/.bin/tsx <this file> examples/basic
// The script is inlined here because its original scratch path was deleted; a
// measurement must be reproducible from the repository, not from /tmp.
import { collectViewerPages } from "./packages/wiki/src/viewer/collect.js";
const root = process.argv[2] as string;
const pages = await collectViewerPages(root);
const pageIds = new Set(pages.map((p) => p.id as string));
const derived: string[] = [];
for (const page of pages) for (const { slug } of page.danglingLinks ?? []) derived.push(`concepts/${slug}`);
const ghosts = [...new Set(derived.filter((id) => !pageIds.has(id)))];
console.log(JSON.stringify({
  corpus: root,
  pages: pages.length,
  edgesFromBodies: pages.reduce((n, p) => n + p.outgoingLinks.length + (p.danglingLinks ?? []).length, 0),
  danglingDerivedEdges: derived.length,
  ghostNodesDerivedFromBodies: ghosts.length,
  ghostIds: ghosts,
}, null, 2));
```

Read the numbers as a per-corpus measurement of what a body used to contribute, NOT as a claim about
any Stack: where a projection exists, a ghost is whatever `wiki.page_links` names that no page backs.

PRESERVE: every pre-existing node/edge expectation in `test/viewer-graph.test.ts` now passes its
edges explicitly and keeps its assertions (one-edge/outDegree, mutual links, dangling ghost with
real-node degree not inflated, frontmatter.kind defaulting, the seven typed-entity/relation cases,
and "opts empty is byte-identical"), except ONE assertion that could not survive by construction: the
ghost label. It pinned `title: "Ghost Page"` — the author's typed text, which lived on the body field
this graph no longer reads — and now pins `title: "ghost"`, the slug the projection's target carries.
`test/eval-graph-health.test.ts` keeps every judgement (unreferenced count, bidirectional links, hubs,
components, dangling, avgIndegree, tie-break, namespaced ids) and now states the projection each one
is judged over, plus one new case proving a body claim the projection omits changes nothing.

Decisions taken (each is a choice, not a consequence):

1. Ghost labels are slugs. The typed text existed only on the body field, so keeping the label would
   have kept a body read. Consequence recorded above.
2. `evaluateGraphHealth` returns `null` when no projection is readable. `GraphHealthResult` has no
   availability field and `eval/types.ts` is outside this task's surfaces, so null — the harness's
   documented "not measurable" signal, never a silent zero — is the only honest answer; the
   alternative (empty graph ⇒ zero counts) is exactly the "0 that was never measured" `eval/stats.ts`
   forbids.
3. `evaluateGraphHealthOver` is exported as the pure half: without it a file-mode suite could judge
   nothing, and the alternative — an injectable edge option on `evaluateGraphHealth` — would be the
   flag shape this task deletes.
4. `readWikiGraphEdges` lives in `viewer/snapshot.ts` and is exported, rather than duplicated in the
   eval module: one helper, so the two graph consumers cannot drift on which backend supplies edges.
5. `available: false` is only ever paired with two empty collections, and the type doc says so. A
   producer that holds content but read no projection must NOT mint `false`; it either makes no
   availability claim at all or narrows its declared type. That rule is why `ResolutionGraph =
   Pick<GraphData, "nodes" | "edges">` exists in `context/resolve-target.ts` and why
   `idGraph`/`LinkPageSet.graph`/`LinkAnchoringIndex.graph` were narrowed to it: the link index is
   built from a page listing, so it makes no claim rather than a false one. Nothing in link anchoring
   mints an availability.

Adaptations outside the original surface, approved as mechanical consequences of the two design
decisions (a required positional edge input, a required `GraphData.available`): the link-index
narrowing and `graphSummary`'s `available` field above; the arity fix at
`test/context-graph-relations.test.ts:36` (`buildGraphData([], [], { … })`, 6 tests green again);
`available: true` in `test/fixtures/graph-data.ts` and `test/context-audit-regressions.test.ts`
(fixtures standing in for a graph a run serves); and `unavailableGraphData()` in
`test/answer-citation-viewer-stack.test.ts` (a snapshot stub that read no projection, conforming by
construction).

Four Stack-less witnesses had to be RE-PINNED rather than repaired, because a file-mode run no longer
has a graph to witness: `test/viewer-server.test.ts` "/api/graph returns nodes and edges arrays" now
asserts `available: false` with two empty arrays (it fails again the moment a body falls back into
the payload); its dangling case now asserts the body's `[[missing-page|Custom Label]]` yields NO
ghost and no `Custom Label` title (it fails again if a body-derived ghost reappears);
`test/viewer-envelope.test.ts` asserts `available: false` and `danglingCount: 0` where it pinned
`> 0`; `test/viewer-typed-pages-default-parity.test.ts` pins `available: false, nodeCount: 0,
edgeCount: 0`; `test/context-audit-regressions.test.ts` and `test/context-pack.test.ts` assert both
linked primaries stay and carry NO `graph-neighbor` reason (they fail again if the annotation is
re-derived from the bodies). No assertion was deleted or weakened: each keeps its subject and asserts
the new truth.

RELOCATION OBLIGATION for T6/T9, recorded rather than absorbed — three witnesses can no longer be
produced in file mode and need a Stack-backed fixture with a real projection: (a) a ghost node for a
dangling wikilink over `/api/graph` (`test/viewer-server.test.ts`, formerly "includes a ghost node for
a dangling wikilink"); (b) budget trimming dropping a connected primary peer
(`test/context-audit-regressions.test.ts`, formerly "removes graph-neighbor when budget trimming
drops the connected primary peer"); (c) the POSITIVE `graph-neighbor` annotation over two linked
primaries (`test/context-pack.test.ts`, formerly "two primary pages connected by a wikilink each
gain `graph-neighbor` as an additional reason").

Size: every function this task added or changed is under 40 lines. `wc -l`: `graph.ts` 350,
`types.ts` 378, `eval/graph-health.ts` 191, `context/resolve-target.ts` 116, `viewer-graph.test.ts`
269, `eval-graph-health.test.ts` 173, `fixtures/graph-data.ts` 49, `context-graph-relations.test.ts`
110, `context-audit-regressions.test.ts` 142, `answer-citation-viewer-stack.test.ts` 35,
`viewer-envelope.test.ts` 106, `viewer-typed-pages-default-parity.test.ts` 198 — all under 400.
FOUR files are over 400 and were ALREADY over 400 before this task: `snapshot.ts` 475 (base 418, +57
here), `link-anchoring.ts` 764 (base 758), `api-pages.ts` 503 (base 481), `context-pack.test.ts` 524
(base 520); no split was attempted, because shrinking them is a refactor of surfaces this task does
not own.

Not run, declared rather than implied: the full-suite gate (T10's, and it needs the Manager's window),
the mutation pin (T7's; this task's rules are not comparisons), the reversibility check (T8's), and
the engineering-record/docs update (T9's, which S12 requires in the same change that changes them —
still outstanding).

Nothing was committed. Reversibility of the read change itself: the pre-flip behaviour lived entirely
in `buildGraphData`'s deleted functions; restoring it means reverting these four production files
(`git checkout <base> -- packages/wiki/src/viewer/graph.ts packages/wiki/src/viewer/types.ts
packages/wiki/src/viewer/snapshot.ts packages/wiki/src/eval/graph-health.ts`), and no stored data,
counter or row was touched by this task, so there is nothing else to restore.

**L4 addendum (T3, after independent verification).** The task's independent verifier returned
BLOCKER on ONE item — the lint ratchet — and PASS on everything else, including that all SIX
re-pinned witnesses were mutation-proven to BITE: each re-pinned case was observed to FAIL when the
flipped behaviour was reverted, so none of them is a vacuous zero. The six, per case:
`test/viewer-server.test.ts` "returns nodes and edges arrays" and "gives a dangling wikilink no ghost
node without a projection"; `test/viewer-envelope.test.ts` graph-summary case;
`test/viewer-typed-pages-default-parity.test.ts` pinned envelope;
`test/context-audit-regressions.test.ts` two-connected-primaries case;
`test/context-pack.test.ts` no-`graph-neighbor`-without-a-projection case.

The BLOCKER: `corepack pnpm run lint` failed because this task removed the last violation of
`max-lines-per-function` in `packages/wiki/src/eval/graph-health.ts` (splitting `judgeGraph` out of the
entry point), leaving an allowance in `eslint-baseline.json` that nothing spends — the ratchet reports
`violations decreased from 1 to 0; drop the allowance with pnpm run lint:update`. CLEARED with the
sanctioned writer only: `corepack pnpm run lint:update` (`node scripts/lint-ratchet.ts --update`;
`eslint-baseline.json` was never hand-edited). That command is REDUCTION-ONLY by construction
(`applyUpdate`): it drops dead allowances and never records an excess, so it exited 1 while dropping
the key, because TEN PRE-EXISTING excesses exist at the base commit and are inherited, not caused by
this feature. `git diff -- eslint-baseline.json` shows exactly one line removed — the
`packages/wiki/src/eval/graph-health.ts max-lines-per-function` entry — and nothing rewritten or
reordered. After the update, `corepack pnpm run lint` still exits 1, and the graph-health drift line
is GONE (zero matches for `graph-health` in the run); the ten inherited excesses remaining are, for
the Manager and not this feature's to fix:

```
packages/llmwiki-kg/ts/src/core/document-consolidation.ts:214 max-lines-per-function Async function 'consolidateEntityRows' has too many lines (46). Maximum allowed is 39. (packages/llmwiki-kg/ts/src/core/document-consolidation.ts max-lines-per-function: 2 exceeds baseline 0; no frozen allowance for max-lines-per-function in this file); if this is deliberate, refresh with pnpm run lint:update
packages/llmwiki-kg/ts/src/core/document-consolidation.ts:427 max-lines-per-function Async function 'consolidateRelationshipRowsDetailed' has too many lines (41). Maximum allowed is 39. (packages/llmwiki-kg/ts/src/core/document-consolidation.ts max-lines-per-function: 2 exceeds baseline 0; no frozen allowance for max-lines-per-function in this file); if this is deliberate, refresh with pnpm run lint:update
packages/llmwiki-kg/ts/src/core/kg-events/flip-certificate.ts:641 max-lines File has too many lines (416). Maximum allowed is 399. (packages/llmwiki-kg/ts/src/core/kg-events/flip-certificate.ts max-lines: 1 exceeds baseline 0; no frozen allowance for max-lines in this file); if this is deliberate, refresh with pnpm run lint:update
packages/llmwiki-kg/ts/src/core/kg-events/flip-certificate.ts:494 max-lines-per-function Function 'compareCaptures' has too many lines (58). Maximum allowed is 39. (packages/llmwiki-kg/ts/src/core/kg-events/flip-certificate.ts max-lines-per-function: 1 exceeds baseline 0; no frozen allowance for max-lines-per-function in this file); if this is deliberate, refresh with pnpm run lint:update
packages/llmwiki-kg/ts/src/core/kg-events/live-projection.test.ts:182 max-lines-per-function Async arrow function has too many lines (40). Maximum allowed is 39. (packages/llmwiki-kg/ts/src/core/kg-events/live-projection.test.ts max-lines-per-function: 1 exceeds baseline 0; no frozen allowance for max-lines-per-function in this file); if this is deliberate, refresh with pnpm run lint:update
packages/llmwiki-kg/ts/src/core/kg-events/verdict-writers.test.ts:126 max-lines-per-function Arrow function has too many lines (45). Maximum allowed is 39. (packages/llmwiki-kg/ts/src/core/kg-events/verdict-writers.test.ts max-lines-per-function: 1 exceeds baseline 0; no frozen allowance for max-lines-per-function in this file); if this is deliberate, refresh with pnpm run lint:update
packages/llmwiki-kg/ts/src/core/source-forget.test.ts:610 max-lines File has too many lines (471). Maximum allowed is 399. (packages/llmwiki-kg/ts/src/core/source-forget.test.ts max-lines: 1 exceeds baseline 0; no frozen allowance for max-lines in this file); if this is deliberate, refresh with pnpm run lint:update
packages/llmwiki-kg/ts/src/core/source-forget.test.ts:431 max-lines-per-function Async function 'declareSeededRows' has too many lines (58). Maximum allowed is 39. (packages/llmwiki-kg/ts/src/core/source-forget.test.ts max-lines-per-function: 1 exceeds baseline 0; no frozen allowance for max-lines-per-function in this file); if this is deliberate, refresh with pnpm run lint:update
packages/llmwiki-kg/ts/src/routes/reclassify/reclassify.test.ts:541 max-lines File has too many lines (404). Maximum allowed is 399. (packages/llmwiki-kg/ts/src/routes/reclassify/reclassify.test.ts max-lines: 1 exceeds baseline 0; new violation in an existing file); if this is deliberate, refresh with pnpm run lint:update
packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts:475 max-lines-per-function Arrow function has too many lines (44). Maximum allowed is 39. (packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts max-lines-per-function: 1 exceeds baseline 0; no frozen allowance for max-lines-per-function in this file); if this is deliberate, refresh with pnpm run lint:update
```

The ratchet prints its success triple ONLY on a passing run (`successLine` runs after
`assertNoRegression`, `scripts/lint-ratchet.ts:409-424`), so with the ten inherited excesses standing
the run cannot print it and the triple is DERIVED, with the arithmetic shown rather than asserted:
the post-reduction baseline holds 416 entries / 549 violations over 391 files, and the ten reported
excesses add 10 violations across 9 rule/file entries and 6 files that carry no allowance at all
(`document-consolidation.ts`, `flip-certificate.ts`, `live-projection.test.ts`,
`verdict-writers.test.ts`, `source-forget.test.ts`, `page-removal-retires-graph.test.ts`; only
`reclassify.test.ts` is already baselined) — so live violations 549+10 = **559**, entries 416+9 =
**425**, files 391+6 = **397**, which agrees exactly with the verifier's independent pre-clearance
measurement of the live tree. The scanned-file count was not printed and is therefore NOT claimed; the
verifier measured 2558 before the new witness file below existed.

The verifier's durable probe was added as `test/viewer-graph-unavailable.test.ts`, verbatim as
supplied: it is the ONE witness that asserts both halves of S2+S15 at once — a Stack-less snapshot
reports `{ available: false, nodes: [], edges: [] }` while the SAME page's payload still carries
`outgoingLinks: ["concepts/beta"]`. That pairing is the whole flip in one assertion pair: the collector
still parses the body (its non-graph consumers need it) and the graph still refuses to read it. Run:
`node node_modules/vitest/vitest.mjs run test/viewer-graph-unavailable.test.ts` -> exit 0,
`Test Files 1 passed (1)`, `Tests 1 passed (1)`. It would FAIL if a body-derived graph returned in
EITHER of two ways: the graph arm would no longer be the unavailable value (`available` would be
`true` and `nodes`/`edges` non-empty for a corpus whose bodies link), and the payload arm would break
if the collector stopped resolving the body's wikilinks — so the two arms fail for opposite reasons
and neither can pass by the other's accident.

Verifier advisory, recorded and NOT absorbed: a Stack-less viewer client still renders "0 nodes · 0
edges" with no affordance, even though the payload now says `available: false`. Declared for T9 (S12);
a client banner is UI work outside this feature's scope, and building one here would be this feature
answering a question it is only obliged to state.

**L4 addendum 2 (T3, pre-commit gate).** `scripts/fallow-ci.sh` refused the commit with
`warn — 1 duplication introduced`, naming a 5-line clone between the edge-construction case
(`test/viewer-graph.test.ts:104-108`) and the projected-authority case (`:226-228`); it was removed by
factoring that pair's shared arrange+build+the-single-edge-set-assertion into one local helper
(`graphOverOneEdge`), so the assertion is stated once and executed by BOTH cases, and the
authority case was made STRONGER rather than merely different — its page body now links to a third
page (`concepts/c`) while the projection names `concepts/b`, so it additionally asserts that the
body's own target keeps degree 0. No expectation was deleted or softened: the construction case keeps
out-degree 1 / in-degree 1, the authority case keeps both degrees and gains the third, and no
`toEqual` became a `toMatchObject`. `./node_modules/.bin/fallow --root . audit --gate new-only` → exit
0, "No issues in 22 changed files", clone group gone.

**L5** (T4a, worker): S3's exclusivity is now a TEST rather than a schema claim, and the assignment's
false sentence about the DDL is corrected. T4 was RE-SLICED here: **T4a** (this entry, the
sole-writer pin) and **T4b** (the removal of the stage-supplied absolute membership, pending, scope
stated under `## Tasks`). The split is recorded in the table and in T4/T4b's paragraphs, not absorbed
into one commit that would have mixed a new check with an interface change.

The pin: `test/dimensions/wiki-projection-sole-writer.test.ts` (new, 259 lines, 4 cases, longest case
16 lines) declares `SOLE_WRITER_INVENTORY` as DATA — one row carrying the file, its statement COUNT
and what those statements do — and compares a fresh scan of the production roots against it. The KG
dimension's precedent was read first: `packages/llmwiki-kg/ts/src/core/kg-events/writer-inventory.ts`
is a PRODUCTION module whose scan lives in `writer-scan.ts`, because TWO suites share that scan
(`verdict-writers.test.ts` and `writer-inventory.test.ts`). Here one suite asks, so the scan stays in
the test file and no production module was minted to hold it; what generalises — a declared inventory
checked against a fresh scan, with the count beside the file so an added statement in the SAME file is
noticed — is what the file keeps.

The observed scan, verbatim from the failure-message channel and from the measurement:

```
scanned 518 production files, skipped 47 test-shaped ones
observed writer set ["packages/wiki/src/dimensions/wiki/topology-projection.ts"] holding 4 write statements
statements: ["delete wiki.page_links", "delete wiki.page_nodes", "insert wiki.page_links", "insert wiki.page_nodes"]
```

The declared roots are `packages/wiki/src` and `src`; the repository has NO root `src` in this
checkout (measured: `ls -d src` → `ls: cannot access 'src': No such file or directory`), so that root
is skipped while absent and scanned the day it appears. A read-only measurement over the three real
package source roots (`packages/wiki/src`, `packages/llmwiki-kg/ts/src`, `packages/foundation/src`;
1316 files) found the SAME four statements in the SAME one file; it is reported as context and is not
asserted, because the population this pin declares is the two roots above.

WHY TEST-ONLY WRITERS ARE OUT OF SCOPE, stated here as the doc comment states it: S3 speaks of
production stages, and five suites legitimately insert or delete these rows
(`test/topology-projection-diff.test.ts:504`, `test/topology-node-diff.test.ts:375`,
`test/fixtures/topology-window-suite.ts:233-234`, `test/dimensions/wiki-topology-rows.test.ts:60`,
`test/dimensions/wiki-page-links-vigencia.test.ts:160`). Counting a fixture as a writer would either
red the pin on every new fixture — to be "fixed" by allowlisting test files, which is an inventory
that grows to match whatever appears rather than a pin — or require the scan to tell a fixture from a
witness, which no source scan can decide. The exclusion is therefore three named test shapes
(`.test.ts`, a `testing/` segment, `-harness.ts`) and the number it removes is ASSERTED non-zero, so
it is a filter that ran rather than a filter that happened to remove nothing.

NO NATURAL RED, and none was fabricated: this is a test of an ABSENCE — the first run over a tree that
already satisfies S3 is green, and any red would have been a wrong test written on purpose. Its
substitute is the MUTATION, taken read-only-by-copy in `mktemp -d /tmp/sole-writer-mutation-XXXXXX`
(`/tmp/sole-writer-mutation-JCij7r`, `rsync` of the worktree minus `node_modules`/`.git`/`dist` with
`node_modules` symlinked to the worktree's, so nothing in the real tree could be touched), running
ONLY this file against the copy with `node node_modules/vitest/vitest.mjs run
test/dimensions/wiki-projection-sole-writer.test.ts`:

1. a `delete from wiki.page_nodes` statement appended to another production module
   (`packages/wiki/src/dimensions/wiki/page-store.ts`) → `Test Files 1 failed (1)`, `Tests 2 failed |
   2 passed (4)`. Verbatim:
   `AssertionError: observed writer set ["packages/wiki/src/dimensions/wiki/page-store.ts","packages/wiki/src/dimensions/wiki/topology-projection.ts"] holding 5 write statements (declared: ["packages/wiki/src/dimensions/wiki/topology-projection.ts:4"]); statements: ["delete from wiki.page_nodes where stack_id = ${stackId}::uuid","delete from wiki.page_links where stack_id = ${stackId}::uuid","delete from wiki.page_nodes where stack_id = ${stackId}::uuid","insert into wiki.page_links (stack_id, from_page_id, to_page_id, valid_from, valid_to)\n    values ${values}\n  ","insert into wiki.page_nodes (stack_id, page_id, declared_at, retired_at)\n    values ${values}\n  "]: expected [ …(2) ] to deeply equal [ Array(1) ]`
   — the extra file is NAMED in the message, which is the whole point of reporting the set — and the
   count case failed beside it: `AssertionError: observed 5 statements: ["delete wiki.page_nodes","delete
   wiki.page_links","delete wiki.page_nodes","insert wiki.page_links","insert wiki.page_nodes"]:
   expected 5 to be 4`.
2. `page-store.ts` restored byte-exactly (`cmp` clean), then a FIFTH statement added INSIDE the
   projector (`update wiki.page_links set valid_to = null …`, after the two deletes) → `Test Files 1
   failed (1)`, `Tests 1 failed | 3 passed (4)`. Verbatim:
   `observed 5 statements: ["delete wiki.page_links","delete wiki.page_nodes","update
   wiki.page_links","insert wiki.page_links","insert wiki.page_nodes"]: expected 5 to be 4 //
   Object.is equality`. The FILE-set case stayed GREEN, which is exactly why the count is asserted:
   a fifth write in the sole writer moves no file, so only the count and the tally can see it.

Digests of the real tree across both mutations, identical before and after:
`sha256 448d6f407f797922b3bcf6ef5b1992bdcae3c5bff0a56b4b591561803ad2c334
test/dimensions/wiki-projection-sole-writer.test.ts` and `sha256
4cc9adc6b97caf47307783361e22468cc951b65384d5a7e44dbe2354899d56fe
packages/wiki/src/dimensions/wiki/topology-projection.ts`. The copy was removed in the same command
that took the second digest (`rm -rf /tmp/sole-writer-mutation-JCij7r`, no path left under
`/tmp/sole-writer-mutation-*`).

THE CORRECTED CLAIM (`topology-projection.ts`, COMMENT ONLY — no code, no SQL, no signature changed;
the file's digest moved from `4cc9adc6…` to `106cb417d73d26d2f4ff639ba84aaece5b3608ebd5eda132d07a3890f44337e8`
because of that comment edit and nothing else). Deleted sentence, verbatim: `Nothing else may write
`wiki.page_links`, and the DDL says so.` It is false: `migration_wiki_page_links.sql:80` and
`migration_wiki_page_nodes.sql:83` merely `grant select, insert, update, delete on … to llmwiki_app`
(the grant a table created after `migration_rls_tenancy.sql` has to make for itself), and no trigger
refuses a statement from another module. The replacement states what is true — the exclusivity is a
PROJECTION INVARIANT enforced by `test/dimensions/wiki-projection-sole-writer.test.ts`, so a stage
that starts writing the projection is caught by a red test and not by a rejected statement — and names
both tables. Nothing about the delete's safety changed: the rows it removes are still its own.

Checks actually run, exact commands and observed results:

- `node node_modules/vitest/vitest.mjs run test/dimensions/wiki-projection-sole-writer.test.ts` → exit
  0, `Test Files 1 passed (1)`, `Tests 4 passed (4)` (GREEN; the four cases are the population and its
  filter, the file set, the statement count and tally, and the pattern's own reach on multi-line /
  upper-case writes and on reads).
- the two mutation runs above → the failures quoted verbatim.
- `node node_modules/typescript/bin/tsc --noEmit` → exit 0, no diagnostics. Scope note, unchanged from
  L3/L4: the root `tsconfig.json` EXCLUDES `**/*.test.ts`, so this run covers the comment change and
  not the new test file; the test tree's own project (`tsconfig.test.json`) is reported in L4 as
  carrying a pre-existing error baseline and was not re-run here, so the new file's typing under that
  project is NOT claimed.
- `./node_modules/.bin/fallow --root . audit --gate new-only` → exit 0, `✓ No issues in 24 changed
  files` (0 introduced; the pre-commit gate the Manager named).
- `wc -l test/dimensions/wiki-projection-sole-writer.test.ts` → `259`; per-case sizes 12, 9, 16 and 12
  lines, all under 40.
- `git status --short` → exactly three paths: `M odd/tasks/wiki-topology-flip.md`, `M
  packages/wiki/src/dimensions/wiki/topology-projection.ts`, and the new
  `test/dimensions/wiki-projection-sole-writer.test.ts` (untracked).

Reversibility (S11 context, T8's task): nothing stored, no counter and no row was touched by T4a — the
production change is a comment — so the restore is `git checkout <base> --
packages/wiki/src/dimensions/wiki/topology-projection.ts` plus deleting the new test file.

Not run, declared rather than implied: the full-suite gate (T10's, and it needs the Manager's agreed
window), T7's mutation pin on the T6 comparison (T4a carries no comparison; its mutations substitute
for the absence's RED, they are not T7's evidence), the `tsconfig.test.json` typecheck of the new file
(see above), and T9's documentation update (S12: still outstanding for this feature, and
`docs/wiki-event-sourced-topology.md` does not yet describe the sole-writer pin).

Nothing was committed; every task row above keeps `pending close-out`.

**L6** (T4b, worker; surfaces extended by the Manager's ruling during the task): NO STAGE SUPPLIES A
MEMBERSHIP, and the wrong shape is UNREPRESENTABLE rather than validated. Serves S4.

THE SHAPE REMOVED, verbatim from the interfaces before this change:

- `PageTopologyPageFacts.links?: readonly string[]` (`trust/page-apply.ts:141`), whose only reader was
  `approvedLinks`'s first branch `if (request.links !== undefined) return new Set(request.links);`
  (`topology-emission.ts:843`) — a stage's ABSOLUTE edge set, returned VERBATIM and bypassing the
  port's own rule and the log's `held`.
- `PageTopologyIndexEntry.links: readonly string[]` (`page-apply.ts:233`), the same absolute set on the
  reconcile path, filled verbatim at `resolver.ts:478-479` and consumed at `topology-emission.ts:675`
  (`edgesResolvedBy`) and `:741` (`pageFacts`).

Neither survives in ANY form: no validation, no default, no legacy branch, no `links` key left in
`packages/wiki/src/trust/page-apply.ts` at all. What replaced them, verbatim as the interfaces now
read (doc blocks abridged; the fields are the claim):

```
export interface PageTopologyPageFacts {
  readonly slug: string;
  readonly created: boolean;
  readonly body?: string;        // FINAL, gate-approved body, frontmatter stripped
  readonly rewrite?: PageTopologyRewrite;
  readonly established?: readonly string[];
  readonly withdrawn?: readonly string[];
}

export interface PageTopologyIndexEntry {
  readonly slug: string;
  readonly created: boolean;
  readonly body: string;         // the body the page's CURRENT bytes hold
  readonly sourced?: boolean;
}
```

THE PRODUCERS THAT MOVED, and to what. Only ONE production producer ever set `links`:

- `resolver.ts` `linkFactsOf` (`:693`) — the resolution seam. It holds the gate-approved body at
  `:687` (`validated.body`), so it now hands `{ slug, created, body: linked }`. Nothing is fabricated:
  the bytes it hands are the bytes the write will store.
- `resolver.ts` `indexTopology` (`:478-479`) — reconciliation's index. A HANDED page's entry now carries
  the approved body (`handed.body`) and every other page's entry the body the rows hold
  (`page.originalBody ?? page.body`).

The remaining producers are UNCHANGED because they never carried a membership:
`link-repair.ts:511` and `link-review.ts:601` state `rewrite: { before, after }` (the two bodies), and
`established`/`withdrawn` stays as the declared-delta residual exactly where no body exists — the
T4b paragraph's own sentence. NOTE for the record: the assignment's surface named
`packages/wiki/src/dimensions/wiki/link-repair.ts`, which does not exist; the real producer is
`packages/wiki/src/compiler/link-repair.ts` and it needed no edit.

HOW THE PORT DERIVES THE SET, and why no extra statement is charged. `approvedLinks` resolves the body
with `resolvedTargets` narrowed by the membership IN FORCE for the emission scope: the slugs of the
index the scope reconciled against, or — before any reconcile, i.e. for a post-seam `rewrite` — the
port's own rows (`createIndexMembershipSource`), which is the rule `PageTopologyRewrite` already
stated. This is a DELIBERATE DEVIATION from the Manager's wording (`await scope.known()` on the
index side), recorded rather than absorbed, and the DECISIVE reason is MEASURED, not argued: repoint
`known` at the rows source and the cost-bound corpus states **200 declarations instead of 399** and
two reconcile cases fail (`test/topology-reconcile.test.ts`'s F10 volume case, and the reconcile half
of `test/genesis-emission.test.ts`). The cost-bound corpus is written through the emitter alone — it
has no `wiki.pages` row at all — so a rows-derived membership is EMPTY there, and probe A below is
the witness that this is the corpus's own property rather than an accident of the measurement.

The reason I first gave is MECHANICALLY TRUE BUT INERT, and the independent verifier measured that:
the emitter's connection cannot see rows the ambient transaction has not committed, but that state has
NO OCCASION IN PRODUCTION — generation's page rows are committed before `finalizeWiki` runs the
resolution seam, and `withTenant` opens its OWN transaction, under which BOTH reads are blind if
anything were uncommitted. So the uncommitted-row argument decides nothing and is not the argument;
it is recorded here as inert so a later reader does not inherit it as the justification.

THE EQUIVALENCE, established by the verifier rather than assumed: the reconciled index IS
`buildTitleIndex` over the same `concepts` rows, narrowed by the same `isIndexMember` predicate — and
NO PAGE-ROW WRITE SEPARATES THE TWO READS, so the derived set and the port's own rows source agree by
construction as well as in practice. `indexTopology` maps a title index that is already
`isIndexMember`-filtered, so `new Set(pages.map(p => p.slug))` IS `indexMembershipOf(titleIndex)`; the
derivation is therefore not a weaker answer, it is the same answer reached without a statement.

TWO RESIDUES THE VERIFIER NAMED, recorded rather than defended away:

(i) THE DECLARED DELTA IS APPLIED TO `held` WITH NO NARROWING, so for a page the log holds nothing for
it is EFFECTIVELY AN ABSOLUTE SET — a caller can state `established: [anySlug]` and get the edge. That
is sanctioned by S4's own sentence and by the T4b ruling (`The declared established/withdrawn delta
stays only where no body exists to derive from`), and it has NO PRODUCTION CALLER: `link-repair.ts:508`
and `link-review.ts:599` pass `rewrite` (bytes), the resolver passes `body`, and only fixtures state a
delta. The residual is in the fixtures' hands, and a future production caller of it would be the
regression this residual exists to be watched for.

(ii) A CALLER SUPPLIES BYTES, so a LYING CALLER CAN FABRICATE A BODY — a body that does not match the
bytes the write stores. That is not a membership (S4 is met: the port still decides which mentions are
edges, over which pages) but it is a trust boundary that moved rather than closed: the port trusts the
caller's prose, where it used to distrust the caller's edge set. Recorded as the boundary's true shape,
not as a hole this task fixed.

WHAT THE STOP CONDITION NEARLY CAUGHT, and where. The STOP was taken BEFORE any write, and it was
right: removing the two fields required edits OUTSIDE the granted surfaces —
`test/fixtures/topology-window-suite.ts:337-339` (`stageCorpus`), `:90-105` (`POST_MERGE_INDEX`,
`STAGED_INDEX`), `:145` (`indexEdges`), `:490-492` (`stageRetirementCorpus` — MISSED by my first
sweep and found by a failing case), `test/topology-projection.test.ts:83`, and
`test/topology-cost-bound.test.ts:222/238/267`. The Manager granted all four paths and ruled the
split that governs them: A DELTA IS NOT A MEMBERSHIP, so a fixture that holds ONLY a target set
states `established`/`withdrawn`, and one that holds bodies states the body. Applied exactly:
`stageCorpus` (no markdown anywhere) → delta; `stageRetirementCorpus` → delta, because its PAGE
bytes name the phantom the log must NOT state (handing the body would state it);
`topology-projection.test.ts:83` → delta; `POST_MERGE_INDEX`/`STAGED_INDEX`/`bigIndex`/`indexOf` →
bodies, each chosen so the derived set EQUALS the links it declared before.

`POST_MERGE_INDEX` was the sharp one, as the Manager said: it keeps the alias ABSENT so nothing
resolves into it. Its bodies avoid naming the alias (`\"Embedding Index cites [[vector-database]].\"`,
`\"\"`) and the entry list is unchanged, so the derived set is the one edge `KEEPER -> CANONICAL`
and the alias stays out of the population. `indexEdges` now derives its expectation from the bodies
with `resolvedTargets` — the SAME function the port applies, imported rather than re-implemented — so
the asserted edge sets are byte-identical to before.

CHECKS ACTUALLY RUN, exact commands and observed results.

- RED, at the pre-change code WITH the new cases present (scratch copy of the worktree in
  `mktemp -d /tmp/t4b-red-XXXXXX`, `node_modules` symlinked, the three production files written back
  from `git show HEAD:<path>`, run there so the real tree was never touched; copy removed, no path
  left under `/tmp/t4b-red-*`):
  `node node_modules/vitest/vitest.mjs run test/genesis-emission.test.ts` → exit 1,
  `Test Files 1 failed (1)`, `Tests 4 failed | 10 passed (14)`, and the three new cases fail with
  `TypeError: page.links is not iterable` at `edgesResolvedBy (topology-emission.ts:675)` — the
  deleted shape, named by the failure. (The fourth red is the pre-existing race case, whose fixture
  now states a body: the same TypeError, so that fixture edit is not vacuous.)
- GREEN, same file, on the real tree: exit 0, `Test Files 1 passed (1)`, `Tests 14 passed (14)`.
- `node node_modules/vitest/vitest.mjs run test/resolver-emission.test.ts test/topology-reconcile.test.ts
  test/topology-projection-diff.test.ts test/genesis-emission.test.ts test/index-membership-f12.test.ts
  test/topology-node-diff.test.ts test/topology-comparison-coverage.test.ts` → exit 0,
  `Test Files 7 passed (7)`, `Tests 53 passed (53)`.
- `node node_modules/vitest/vitest.mjs run test/topology-cost-bound.test.ts` → exit 0,
  `Tests 1 passed (1)`, and the numbers are the ones the record already holds, verbatim:
  `emitting run: 399 fact(s)`, `in-sync pass: 1 statement(s), 0 fact(s)`,
  `generation-typed pass: 1 statement(s), 1 fact(s)` (`gen-p001 -> gen-p003`),
  `generation-dropped pass: 1 statement(s), 1 fact(s)` (`gen-p000 -> gen-p001`), `settled 0`,
  `200 pages, log 399 rows`. NO statement was added by the membership derivation.
- `node node_modules/vitest/vitest.mjs run test/viewer-graph.test.ts
  test/viewer-graph-unavailable.test.ts test/dimensions/wiki-topology-rows.test.ts
  test/dimensions/wiki-projection-sole-writer.test.ts` → exit 0, `Test Files 4 passed (4)`,
  `Tests 32 passed (32)` (the flip's own suites).
- COVERAGE OF THE ONES THE NAMED LIST MISSES — every suite that calls the resolver seam or a
  post-seam producer, run because the resolver's request shape moved:
  `node node_modules/vitest/vitest.mjs run test/resolver-dollar-patterns.test.ts
  test/compile-marker-ordering.test.ts test/embeddings-v3-flip.test.ts test/okf-run-import.test.ts
  test/okf-refresh-drains-pending.test.ts test/post-seam-emission.test.ts
  test/compile-fault-injection.test.ts test/compiler/link-review-candidates.test.ts
  test/compiler/wiki-stability.test.ts test/compiler/link-gate.test.ts
  test/compiler/link-review.test.ts` → exit 0, `Test Files 11 passed (11)`, `Tests 53 passed (53)`.
- `node node_modules/typescript/bin/tsc --noEmit` → exit 0, no diagnostics (scope note unchanged: the
  root project EXCLUDES `**/*.test.ts`, so the test files are not covered by this run).
- `./node_modules/.bin/fallow --root . audit --gate new-only` → exit 0, `✓ No issues in 32 changed
  files`. It first reported `warn — 1 duplication introduced` (a 9-line clone between my two new
  cases' arrange blocks, `test/genesis-emission.test.ts:326-334` vs `:355-363`), which under
  `scripts/fallow-ci.sh` REFUSES a commit; cleared by extracting the shared arrange into
  `scopeOverTwoPages`, with every assertion kept verbatim.
- `grep -rn "request.links\|links?" packages/wiki/src/trust/page-apply.ts
  packages/wiki/src/dimensions/wiki/topology-emission.ts` → NO OUTPUT, exit 1.
- `grep -rn "links:" packages/wiki/src/trust/page-apply.ts` → NO OUTPUT, exit 1 (neither interface
  declares a membership).
- `git status --short` → exactly the 8 paths this task touched, every one inside the granted set:
  `M packages/wiki/src/compiler/resolver.ts`, `M packages/wiki/src/dimensions/wiki/topology-emission.ts`,
  `M packages/wiki/src/trust/page-apply.ts`, `M test/fixtures/topology-window-suite.ts`,
  `M test/genesis-emission.test.ts`, `M test/topology-cost-bound.test.ts`,
  `M test/topology-node-diff.test.ts`, `M test/topology-projection.test.ts` (plus this document).

PRESERVE, one assertion per touched behaviour that had one: the declared-delta form is unchanged and
still pinned by `test/topology-projection-diff.test.ts:488-489` (establish, then withdraw) and
`test/genesis-emission.test.ts:298` (an OBSERVING run declares a node); the `rewrite` form is
unchanged and still pinned by `test/index-membership-f12.test.ts` R1/R2 (an orphaned target states NO
edge; the membership stays the port's); every reconcile/projection edge set is asserted unchanged
(`currentOf`, `indexEdges`, `diffOf`, the F13 narrowed-vs-unnarrowed sets), and `POST_MERGE_INDEX`'s
alias-absent property is still pinned by `test/topology-reconcile.test.ts`'s first case.

Diffstat (`git diff --stat`, this task's 8 files): 376 insertions, 198 deletions — `resolver.ts` 141,
`topology-emission.ts` 141, `page-apply.ts` 109, `topology-window-suite.ts` 54,
`genesis-emission.test.ts` 89, `topology-cost-bound.test.ts` 25, `topology-node-diff.test.ts` 9,
`topology-projection.test.ts` 6. Most of the volume is doc blocks that stated the DELETED rule
(\"the link set is the whole set\", \"the resolver always does\") and would otherwise have described
behaviour the code no longer has.

Not run, declared rather than implied: the full-suite gate (T10's, and it needs the Manager's agreed
window), the mutation pin (T7's; this task's rules are not comparisons), the reversibility record
(T8's), `tsconfig.test.json`'s typecheck of the moved test files (reported in L3/L4 as carrying a
pre-existing baseline), and `pnpm run lint` (red at the base with ten inherited excesses; the
`max-lines` ceiling was not re-measured for the moved test files).

**L6 addendum (T4b, after independent verification: PASS — S4 met).** Two durable probes added and the
causal emphasis corrected; nothing else changed.

PROBE A — `test/topology-cost-bound.test.ts`, inside `measureCost` immediately after
`const inSync = await measurePass(index);` (lines 263-266), verbatim:

```ts
  expect(
    await db.execute(sql`select 1 from wiki.pages where stack_id = ${stackId}::uuid and slug like 'gen-p%'`),
    "S4: the corpus holds no wiki.pages row, so the reconciled index is the only membership in force",
  ).toHaveLength(0);
```

It pins the FACT the deviation rests on: the 200-page measured corpus has no `wiki.pages` row, so on
that population the reconciled index is the ONLY membership that could be in force — the measurement
above cannot be passing because a rows read quietly supplied the same answer.

PROBE B — `test/genesis-emission.test.ts`, a new case `states NO edge for an INDEX body's mention that
names no page the index holds (S4)`, using that file's own `indexEntry`/`inBatch`/`counts`/`rows`
helpers with the supplied assertions unchanged: reconciliation of an index whose `alpha` body names
`[[gamma|Gamma Concept]]` states TWO declarations and ZERO `LinkEstablished`. It is the INDEX-side
counterpart of the handed-page narrowing — the residual (ii) boundary's other half — and it fails if
the entry-body narrowing is dropped.

THE DIFFERENTIAL the verifier ran, recorded: `17d00558` vs this tree — all six `[topology-diff]` lines
and all three `[reconcile]` lines BYTE-IDENTICAL, with three asserted cases ADDED and zero removed or
renamed. So the change is behaviour-preserving on every printed population and strictly additive on
the assertions.

THE INSTRUMENT'S DEFECT, advisory and NOT REPAIRED HERE: the in-sync STATEMENT COUNTER IS BLIND TO
READS ISSUED INSIDE `db.transaction` — `timeSelection` wraps only `handle.execute`
(`test/topology-cost-bound.test.ts:402-409`), so a read that reaches the database through a transaction
handle is not counted. `reconciliation adds no statement of its own` is therefore TRUE IN THE CODE and
NOT PROVEN BY THAT COUNT; probe A narrows the gap for this population by showing there is no page row
to read, and it does NOT close it. The counter is a limitation of the measuring instrument, and
repairing the instrument is not this task's and not this feature's — it is recorded so the next reader
of `1 statement(s)` reads it as a count of what the handle saw, not as a bound.

Checks actually run for the addendum, exact commands and observed results:

- `node node_modules/vitest/vitest.mjs run test/genesis-emission.test.ts
  test/topology-cost-bound.test.ts test/topology-reconcile.test.ts test/topology-projection.test.ts
  test/resolver-emission.test.ts test/index-membership-f12.test.ts test/topology-node-diff.test.ts
  test/topology-comparison-coverage.test.ts` → exit 0, `Test Files 8 passed (8)`, `Tests 52 passed
  (52)`. Per file: `genesis-emission` 15 (was 14), `topology-cost-bound` 1, `topology-reconcile` 5,
  `topology-projection` 5, `resolver-emission` 11, `index-membership-f12` 6, `topology-node-diff` 6,
  `topology-comparison-coverage` 3. The assignment PREDICTED 53 (51 + 2); the measured baseline for
  these eight files is 50, so the two probes land at 52 — the arithmetic, not the probes, was off, and
  no case is missing: 50 + 2 = 52 checks out against the per-file counts above.
- `node node_modules/vitest/vitest.mjs run test/viewer-graph.test.ts
  test/viewer-graph-unavailable.test.ts test/dimensions/wiki-topology-rows.test.ts
  test/dimensions/wiki-projection-sole-writer.test.ts` → exit 0, `Test Files 4 passed (4)`,
  `Tests 32 passed (32)`.
- `node node_modules/typescript/bin/tsc --noEmit` → exit 0, no diagnostics.
- `./node_modules/.bin/fallow --root . audit --gate new-only` → exit 0, `✓ No issues in 32 changed
  files` (no clone: probe A is four statements and probe B is a case, neither duplicating an existing
  block).
- `wc -l` → `651 test/genesis-emission.test.ts`, `482 test/topology-cost-bound.test.ts`; the house
  `max-lines` rule skips comments and blank lines, and on that measure they are 380 and 242, both under
  399. Case sizes: probe B is 16 lines (5 of them comment), probe A is 4 statements — both far under
  40. NO other case was compressed to make room.
- `git status --short` → the same NINE paths as before this addendum (the eight of L6 plus this
document); nothing outside the granted set.

T4b stays `done` on the evidence above; `Commit: pending close-out`, and nothing was committed.

Nothing was committed. Reversibility (S11 context): no stored data, row or counter was touched — the
change is two interfaces, their consumers and their fixtures — so the restore is `git checkout <base>
-- packages/wiki/src/trust/page-apply.ts packages/wiki/src/dimensions/wiki/topology-emission.ts
packages/wiki/src/compiler/resolver.ts` plus the five test paths, and the log and tables are
untouched by construction.

T4b is marked done on the evidence above; `Commit: pending close-out`.

**L7** (T5, worker): S7's rule is now TWO pinned arms rather than one claim, and NO production file
needed to move — the rule already holds, so this task is a PIN and the substitution for a RED is the
MUTATION (S10) below, not a fabricated failure. Serves S7, verbatim: `narrowing happens on TARGETS
through index-membership.ts and NEVER on source; narrowing source is a RED`. The measured seam was
re-read before writing anything: `index-membership.ts` exports `isIndexMember(page)`
(`title.length > 0 && orphaned !== true`) and `indexMembershipOf(pages)`; `resolved-targets.ts`
(`resolvedTargets(body, known)`) maps each mention through `pageSlugOfTarget` and keeps it only when
`known.has(slug)` — it narrows the TARGET set and touches no source id.

THE TWO CASES, each able to fail on its own (`test/index-membership-f12.test.ts`, appended before the
R1/R2 summary case, sharing one `stageT5Corpus`/`emitBody` pair):

1. `states a NON-MEMBER source's edge, because the membership never narrows the SOURCE (S7)` — 18
   lines. `retired-source` is a stored row whose identity was ORPHANED (D3, the realistic way a page
   is absent from the membership while still existing as a row and a body), `live-target` is live. The
   case asserts the PREMISE it depends on rather than assuming it —
   `expect([membership.has(NON_MEMBER_SOURCE), membership.has(MEMBER_TARGET)]).toEqual([false, true])` —
   then emits that page's body through the PRODUCTION port inside a tenant-bound page batch and
   asserts the log's edge facts are exactly
   `[["LinkEstablished", "concepts/retired-source -> concepts/live-target", false]]`.
2. `states NO edge to a NON-MEMBER target, while the SAME body's member mention is stated (S7)` — 19
   lines. One body carries TWO mentions, `[[live-target|Live Target]]` and
   `[[retired-target|Retired Target]]`, and the case asserts the membership of both
   (`[false, true]`). The expected fact set is the member's edge ALONE, which is deliberately the
   non-vacuous shape: the same body's member mention being stated proves the bytes were read, so the
   absent fact cannot be a body that stated nothing at all. The `toEqual` on the whole edge-fact list
   also states that no other row, counter or fact moved for the rejected mention.

WHY THE SPLIT IS REAL, and not two names for one behaviour: each mutation below is GREEN on the other
arm. Mutation 1 (source narrowing) leaves arm 2 green; mutation 2 (no target narrowing) leaves arm 1
green. One arm alone would be "no narrowing at all"; the other alone is the phantom edge this feature
exists to delete.

THE MUTATION EVIDENCE (read-only by copy, `mktemp -d /tmp/t5-mutation-XXXXXX` →
`/tmp/t5-mutation-Ka6rej`, `rsync` of the worktree minus `.git`/`node_modules`/`dist`/`.turbo` with
`node_modules` SYMLINKED to the worktree's, so no write could reach the real tree). A baseline run of
the UNMUTATED copy was taken first — `Test Files 1 passed (1)`, `Tests 8 passed (8)` — so a later red
is attributable to its mutation and not to the copy.

1. SOURCE narrowing added in the copy's `packages/wiki/src/dimensions/wiki/topology-emission.ts`
   (`emitPageFacts`: `const facts = known.has(request.slug) ? decided :
   decided.filter((fact) => fact.type !== "LinkEstablished")`) → arm 1 FAILS, arm 2 PASSES,
   `Test Files 1 failed (1)`, `Tests 1 failed | 7 passed (8)`. Verbatim:
   `AssertionError: the page STATES the edge its body approves, whatever its own identity is: expected
   [] to deeply equal [ [ 'LinkEstablished', …(2) ] ]`, with the diff removing
   `["LinkEstablished", "concepts/retired-source -> concepts/live-target", false]` and receiving `[]`.
2. The mutated module was restored from the worktree (`cmp` clean: "restored byte-exactly") and TARGET
   narrowing dropped in the copy's `packages/wiki/src/compiler/resolved-targets.ts`
   (`known.has(slug)` → no membership test at all) → arm 2 FAILS, arm 1 PASSES,
   `Test Files 1 failed (1)`, `Tests 5 failed | 3 passed (8)`. Verbatim:
   `AssertionError: the body states the member's edge and NEVER the non-member's: expected [ [
   'LinkEstablished', …(2) ], …(1) ] to deeply equal [ [ 'LinkEstablished', …(2) ] ]`, with the diff
   ADDING `["LinkEstablished", "concepts/live-source -> concepts/retired-target", false]`. The other
   four reds in that run are the pre-existing cases that also ride target narrowing (both F12 cases,
   F14, and R1) — reported rather than suppressed, and the reason arm 1's own green there matters:
   dropping target narrowing does not touch the source rule.

Digests of the REAL tree, identical before and after both mutations (`diff` of the before/after
`sha256sum` output: no output, exit 0):

```
6132856d80a7a81f25f678148dbd3f7b4c86f913658bed65b4dd0bcc446eb3ca  test/index-membership-f12.test.ts
d59c6e865bffa2b70abebd6d60bb040ff918a25a75ba069473424c84e0b52470  packages/wiki/src/dimensions/wiki/topology-emission.ts
e9d4227d3b52a7c14408b45bf61ee7cf7dba0b4387baa9de7e0e2c54e6015577  packages/wiki/src/compiler/resolved-targets.ts
```

The scratch copy and this task's `/tmp` logs were removed in the same step
(`rm -rf /tmp/t5-mutation-Ka6rej /tmp/t5-digests-*.txt /tmp/t5-mutation2.log`; `ls -d
/tmp/t5-mutation-*` → no such path), and the copy's test file was `cmp`-identical to the worktree's
before removal, so the copied pristine file was the file measured.

THE GREP READING the Manager asked for as one quotable line. Exact command:
`grep -rn "isIndexMember\|indexMembershipOf\|\.has(" packages/wiki/src/compiler
packages/wiki/src/dimensions/wiki | head -30` — its first 30 hits are ALL plain `.has(` membership
queries against collections that are not the index (`sharedSlugs`, `ownedSlugs`, `bySlug`,
`skippedIdentities`, `written`, `seen`, `skippedKeys`, `retained`, `liveSlugs`, `retracted`,
`rebuildSlugs`, `seenSlugs`, `frozenSlugs`/`affected`, `pageSlugs`, `live`, `requested`, `slugs`,
`statusSet`, `excluded`, `visited`, `deletedFiles`, `compiledFiles`, `extractedBy`,
`reconciliation.replaced`, `oldConcepts`, `excludeSets`), so the 30-line window does not reach the
membership seam at all; the narrowed sweep that does, run as
`grep -rn "isIndexMember\|indexMembershipOf" packages/wiki/src` plus
`grep -rn "known\.has\|membership()\|scope.known" packages/wiki/src`, yields exactly these readers
and my reading of each:

- `index-membership.ts:46`, `:60-61` — the DEFINITION (`isIndexMember`, `indexMembershipOf`); consumes
  a page's own `title`/`orphaned` to classify it AS an index entry, not to decide whether it may
  state anything.
- `resolver.ts:54` import, `:248` `.filter((page) => isIndexMember({ slug, title }))` — which pages
  ARE the resolver's index, i.e. its own corpus. Named by the assignment as the one site that is not a
  narrowing of sources, and the reading agrees: the filter builds the population, it does not gate a
  statement.
- `page-scan-source.ts:31` import, `:227` `indexMembershipOf(...)` — the same classification over the
  scan listing, producing the membership a post-seam rewrite is judged against.
- `topology-emission.ts:495` `known: async () => scope.reconciled ?? (rows ??= membership())`, `:528`
  the field's doc, `:802-804` `await scope.known()` — the port ASKS for the membership; no id of its
  own is ever compared to it.
- `topology-emission.ts:699`, `:770`, `:876`, `:878`, `:909-910`, `:941` — the only CONSUMERS. Every
  one passes a body (`page.body`, `request.body`, `rewrite.before`/`.after`) to
  `resolvedTargets(..., known)`, so the value is applied to MENTION slugs.
- `resolved-targets.ts:43` `known.has(slug)` where `slug` is a `pageSlugOfTarget` result derived from
  `extractWikilinkSlugs(body)` — a TARGET slug. `request.slug`, `page.slug` and `fromSlug` never reach
  this predicate anywhere in the package (verified by the consumer list above: the four `fromSlug`
  uses in this module are the fold's edge keys and the withdrawal sweep, none of them membership
  tests).
- adjacent `known.has(...)` hits with a set that is NOT index membership, named so the sweep is
  complete rather than convenient: `link-anchoring.ts:262` (a `Map` memo of link target identities),
  `curated-links.ts:329` and `curated-links-row-store.ts:155` (curated links' `stableKey`
  deduplication), `version-report.ts:354` (`known` = "Every page slug the wiki stores", refusing an
  `unknown-page` RECOMPILE REQUEST), `dimensions/kg/index.ts:1027` (`chunk.contentHash`), and
  `export/qualified-link-targets.test.ts:106-107` (a test's own set).

So the quotable one-liner: **no site in `packages/wiki/src` consults `known`, `isIndexMember` or
`indexMembershipOf` on a SOURCE id — every consumer applies the membership to bodies' mention slugs
(`resolved-targets.ts:43`), and the two sites that use `isIndexMember`/`indexMembershipOf`
(`resolver.ts:248`, `page-scan-source.ts:227`) use it to build the index, never to refuse a page the
right to state its own edges.**

CHECKS ACTUALLY RUN, exact commands and observed results:

- `node node_modules/vitest/vitest.mjs run test/index-membership-f12.test.ts` → exit 0,
  `Test Files 1 passed (1)`, `Tests 8 passed (8)`: the SIX pre-existing cases by name (both F12 cases,
  F14, R1, R2, and the R1/R2 membership-fold summary) plus the two new arms. The database line,
  verbatim: `[test-database] started pgvector/pgvector:pg16 container <name> on
  postgres://test:test@localhost:<port>/test; fsync=off synchronous_commit=off full_page_writes=off
  wal_level=minimal max_wal_senders=0; schema replayed` (each run starts its own container; the
  container name and port differ per run and are not asserted).
- `node node_modules/vitest/vitest.mjs run test/genesis-emission.test.ts
  test/topology-reconcile.test.ts test/resolver-emission.test.ts test/topology-cost-bound.test.ts` →
  exit 0, `Test Files 4 passed (4)`, `Tests 32 passed (32)` (genesis 15, reconcile 5, resolver-emission
  11, cost-bound 1). The cost bound prints the numbers the record already holds, unchanged:
  `emitting run: 399 fact(s) stated`, `in-sync pass: 1 statement(s), 0 fact(s) emitted`, `200 pages,
  log 399 rows`, `settled pass after both: 0 fact(s)`.
- `node node_modules/typescript/bin/tsc --noEmit` → exit 0, no diagnostics. Scope note unchanged from
  L3-L6: the root `tsconfig.json` EXCLUDES `**/*.test.ts`, so this run does not cover the test file
  this task edited; nothing in `packages/` changed here, so nothing new is left uncovered by it.
- `./node_modules/.bin/fallow --root . audit --gate new-only` → exit 0,
  `✓ No issues in 33 changed files (2.31s)` (no clone: the two cases share `stageT5Corpus` and
  `emitBody` instead of repeating their arrange blocks, and the shared parts assert nothing).
- `wc -l test/index-membership-f12.test.ts` → `493`. HONEST CORRECTION to the expected shape: the
  file was ALREADY over 400 by `wc -l` before this task (`403`, measured at the start), because its
  header is a long doc block; this task added 90 lines, all of them comments, helpers and the two
  cases (`git diff --stat` → `90 insertions(+)`, 0 deletions). The house rule is what the gate
  enforces and it skips comments and blanks — `max-lines: { max: 399, skipComments: true,
  skipBlankLines: true }` (`eslint.config.mjs:277`) — and on THAT measure the file is 273 code lines
  before this task and **324** after, under the ceiling. Per-case sizes: 18 and 19 lines, both under
  40; the two shared helpers are 5 and 3 statements.
- `git status --short` → exactly two paths, both inside the granted surfaces: `M
  test/index-membership-f12.test.ts` and `M odd/tasks/wiki-topology-flip.md`. No scratch path, cache
  or temporary directory remains in the worktree.

NO PRODUCTION CHANGE WAS NEEDED, which was the STOP condition: had either arm failed on the current
code the answer would have been a report, not a pin written to match broken behaviour. Arm 1 cannot be
RED against this tree because the rule genuinely holds — `approvedLinks` resolves a body against
`known` and never looks at `request.slug` — so the mutation above substitutes for the RED and the
record says so rather than claiming an unobserved failure (S9's honesty rule, L5's precedent).

Not run, declared rather than implied: the full-suite gate (T10's, and it needs the Manager's agreed
window), T7's mutation pin on the T6 COMPARISON (these mutations substitute for an absent RED; they
are not that comparison's evidence), the reversibility record (T8's — nothing stored is changed by
this task beyond the scratch Stack each case builds and the harness discards), `tsconfig.test.json`'s
`--noEmit` of the edited test file (reported in L3/L4 as carrying a pre-existing repo-wide baseline),
and `pnpm run lint` (red at the base with ten inherited excesses, L4 addendum; the new case bodies are
18 and 19 lines, so no `max-lines-per-function` exposure was added).

Nothing was committed; the row keeps `Commit: pending close-out` and no SHA is invented.

**L8** (T6a, worker): the THREE SURFACES the zero-divergence number will be taken over are captured
from ONE staged compile, normalized, and asserted for SHAPE only. The number itself is T6b's, and
this entry deliberately does not state it. Serves S5 (the declared surface, with every population the
comparison will not look at NAMED) and S6 (a derived, named population). T6 was RE-SLICED into
**T6a** (this row, done) and **T6b** (pending), recorded in the table and in T6's paragraph.

WHAT EXISTS. `test/fixtures/wiki-flip-surfaces.ts` (new, 354 lines) captures the three surfaces of one
run; `test/topology-flip-surfaces.test.ts` (new, 185 lines, 6 cases) states every claim.

- **BODIES** — `collectViewerPages(root)` over the corpus's markdown root, i.e. the pre-flip
  authority the S5 declaration measured (the body parsed at READ TIME). `outgoingLinks` are edges;
  `danglingLinks` are GHOSTS, returned as their OWN population and never merged into the edge set.
- **FOLD** — `projectWikiTopology(createEventStore(db), stackId)`, `links` filtered to
  `validTo === null` and `nodeRows` to `retiredAt === null`. This IS "rebuilt from the log alone":
  `rebuildWikiPageLinks` computes exactly this fold before inserting.
- **TABLES** — `wiki.page_links` / `wiki.page_nodes` for the Stack, current rows only, read on the
  HARNESS connection, which BYPASSES the policy (it connects as a superuser) — the same caveat the
  sibling fixture states for its fingerprint read, so this surface says what was STORED and nothing
  about what a tenant-bound reader would see.

ONE RUN, staged exactly as `test/fixtures/topology-window-suite.ts` stages its corpora: the corpus is
written to the markdown root FIRST, then the pages go through the PRODUCTION sink
(`createPageWriteSink`) and the run through the PRODUCTION seam (`resolveAndApplyLinks`) with the REAL
emitter (`createPageTopologyEmitter`). No log row is inserted by hand and no projection is
hand-built. TWO decisions the fixture records and the reason for each:

1. The TABLES surface is MATERIALIZED by the projector (`rebuildWikiPageLinks`, the one function S3
   names as both tables' writer) on a tenant-bound transaction, exactly as the sibling fixture's
   `rebuild()` does. A derived surface nothing ever wrote would make the agreement case compare a
   real fold against an empty table — which is what the first run of this file OBSERVED, and it is
   recorded below as the agreement case's own RED.
2. No resolver `source` is handed: in file mode `buildTitleIndex` reads the markdown directory and
   DROPS a page whose frontmatter retires it, so one set of bytes feeds the run AND the bodies
   surface. A caller-supplied page list could not carry the retirement flag (`ResolverPage` has no
   `orphaned`), and stating the index a second way is the shape S4 deletes.

THE CORPUS, and why each element is there. Nothing was chosen after seeing a divergence.

- ORDINARY population: `alpha-topic -> beta-topic -> gamma-topic`, the chain all three surfaces
  describe.
- GHOST: alpha mentions `[[quantum-foam]]`, which no page backs, so the ghost population is
  measurably separate (`concepts/quantum-foam`).
- ORPHANED page: `retired-note` exists as a page and a body but is retired (frontmatter
  `orphaned: true`, the file-mode spelling of D3), so `beta-topic`'s mention of it is a real BODY
  edge the index — and therefore the log — cannot state.
- A page whose IDENTITY THE QUALIFIED GRAMMAR CANNOT EXPRESS: `Ratio 3:1`. A colon is an ordinary
  title character, the file backend keeps filename stems VERBATIM, and the id it forms
  (`concepts/Ratio 3:1`) is rejected by `parseQualifiedPageId` (a page part may not contain `:`), so
  `isWikiPageId` is false for it. That row is what the declaration's exclusion exists for — `no
  event kind can name them, so no log could reconstruct them` — and it is retired too, so it never
  enters the resolver's index and the emitter is never asked to key an identity the store would
  refuse. **This element is the one addition to the corpus the assignment named, and the reason is a
  correction it makes to the record: the assignment expected the ORPHANED page to give `P_stack`
  something to exclude, and it does not.** The orphaned page's id is `concepts/retired-note`, which
  satisfies the predicate; its effect is a DIVERGENCE between BODIES and FOLD (one edge and one node
  present on one side only), not an exclusion. Measured: the exclusion is non-empty only because of
  the page whose id the grammar cannot spell.

NORMALIZATION. Every surface is reduced to the same canonical pairs — edges `[fromPageId, toPageId]`,
nodes as page-id strings — both SORTED, so two surfaces compare structurally and never by Map or read
order. NO TIMESTAMP IS CONTENT: validity is compared as `is null`, the two validity marks are
filtered in SQL without being SELECTed, and no surface carries a `Date` or a key naming one.

`P_stack` (`pStackOf`) is the predicate the T1 declaration fixed: a row whose `from_page_id` /
`page_id` satisfies `isWikiPageId`. It returns `{ kept, excluded, counts }` — the excluded rows are
RETURNED, never dropped, because `Anything the comparison does not look at must be named as excluded,
on purpose, in the record`. The declaration narrows `from_page_id`/`page_id` only; the projector
guards BOTH ends when it writes, which is why a row with a foreign target can never come from it, and
this reads the population that was DECLARED rather than a stricter one nobody declared.
`isWikiPageId` is PRIVATE in `topology-projection.ts:214`, so the fixture RESTATES it from the same
primitives (`pageDirectoryFromPageId`, `slugFromPageId`, `WIKI_PAGE_DIRECTORY`); the restatement is
the drift risk this fixture carries, named in its doc comment.

THE THREE PRINTED COUNT LINES, verbatim, one labelled line each so no reader can sum them:

```
[BODIES] edges 3 nodes 5 ghosts 1
[FOLD] edges 2 nodes 3
[TABLES] edges 2 nodes 3
```

THE AGREEMENT LINE, verbatim — labelled in the assertion's own message as
`AGREEMENT (materialization is faithful), never SUFFICIENCY of the log`, and in the case title
`AGREEMENT, never sufficiency: ...`, per S8:

```
[AGREEMENT, not sufficiency] fold vs tables: {"edges":2,"nodes":3,"same":true}
```

THE `P_stack` POPULATION, verbatim — these are the numbers T6b will state BEFORE the divergence:

```
[P_stack BODIES] edges 3 nodes 4 excluded edges 0 excluded nodes 1 named concepts/Ratio 3:1
[P_stack FOLD] edges 2 nodes 3 excluded edges 0 excluded nodes 0 named none
[P_stack TABLES] edges 2 nodes 3 excluded edges 0 excluded nodes 0 named none
```

So: `P_stack` keeps 3 edges / 4 nodes on BODIES, 2 / 3 on FOLD and 2 / 3 on TABLES, and excludes 1
node on BODIES (`concepts/Ratio 3:1`) and nothing on FOLD or TABLES — an exclusion the projector
cannot produce, because it guards both ends before writing. The ghost population is 1
(`concepts/alpha-topic -> concepts/quantum-foam`), separate from BODIES' 3 edges.

WHAT THE TEST ASSERTS, and what it refuses to. Six cases: (1) the three surfaces of ONE staged run,
one labelled count line each, every surface non-empty so no equality below compares two empty sets;
(2) FOLD equals TABLES, titled and messaged AGREEMENT-not-sufficiency; (3) BODIES' ghost population is
non-empty, no ghost edge appears in the edge set and no ghost is a node; (4) `P_stack` PARTITIONS
every surface — kept plus excluded equals every row, three surfaces, and the excluded rows are
EXACTLY `surface.filter(row => !isWikiPageId(...))`, never a set chosen after the fact — plus the
non-emptiness assertion and the excluded id; (5) no validity instant appears in any captured payload
(no ISO-shaped instant, no `valid_from`/`valid_to`/`declared_at`/`retired_at` key anywhere in the
serialized capture); (6) `P_stack` BITES: a row in another directory (`queries/legacy`,
`entities/acme`) lands in `excluded` and is never silently kept, so the predicate is not a constant
that happens to keep everything.

**The divergence between BODIES and FOLD is deliberately NOT asserted — zero or non-zero.** That is
T6b's number, and taking it here, before its exemptions exist, would be building the answer. The
counts above are printed precisely so T6b can state it over a population that was fixed first.

CHECKS ACTUALLY RUN, exact commands and observed results:

- RED (test file written BEFORE the fixture existed):
  `node node_modules/vitest/vitest.mjs run test/topology-flip-surfaces.test.ts` -> exit 1,
  `Error: Cannot find module './fixtures/wiki-flip-surfaces.js'`, `Test Files 1 failed (1)`,
  `Tests no tests`.
- A SECOND, REAL RED observed during development, and the reason the agreement case is not vacuous:
  with the fixture present but BEFORE the projector materialized the tables, the run reported
  `Tests 2 failed | 4 passed (6)` — `AssertionError: TABLES holds edges: expected 0 to be greater
  than 0` and `AGREEMENT ...: expected { edges: [ …(2) ], …(1) } to deeply equal { edges: [], nodes:
  [] }`. The agreement case caught a surface nothing had written, which is exactly the failure a
  tables-vs-fold equality exists to catch.
- GREEN (same command, after the projector call):
  `Test Files 1 passed (1)`, `Tests 6 passed (6)`, and the printed lines above.
- `node node_modules/vitest/vitest.mjs run test/topology-window-suite.ts 2>/dev/null || node
  node_modules/vitest/vitest.mjs run test/topology-reconcile.test.ts test/topology-projection.test.ts
  test/genesis-emission.test.ts` -> exit 0, `Test Files 3 passed (3)`, `Tests 25 passed (25)` (the
  fallback arm ran: `topology-window-suite.ts` is a fixture, not a test file, so the first arm
  matches no test). The suites whose corpus and seams this capture reuses are green.
- `node node_modules/typescript/bin/tsc --noEmit` -> exit 0, no diagnostics. Scope note unchanged
  from L3-L7: the root `tsconfig.json` EXCLUDES `**/*.test.ts`, so that run covers the fixture (which
  is not `.test.ts`) and NOT the new test file; `tsconfig.test.json` carries a pre-existing repo-wide
  error baseline (L3) and was not re-run, so the test file's typing under that project is NOT claimed.
- `./node_modules/.bin/fallow --root . audit --gate new-only` -> exit 0,
  `✓ No issues in 35 changed files (2.23s)`; no clone and no new issue.
- `wc -l` -> `354 test/fixtures/wiki-flip-surfaces.ts`, `185 test/topology-flip-surfaces.test.ts`,
  both under 400. Largest function `pStackOf` 18 lines; largest case 30 lines; every function and
  every case under 40.
- `git status --short` -> exactly two untracked paths, both inside the granted surfaces:
  `?? test/fixtures/wiki-flip-surfaces.ts`, `?? test/topology-flip-surfaces.test.ts`, plus this
  document. No scratch path, cache or temp directory remains in the worktree; the corpus root is
  `mkdtemp` under the system temp directory and `useWikiCase`'s teardown removes it per case.

TEST-FIRST DISCLOSURE: the first RED was the missing module, not a behavioural failure, so the
behavioural RED is the SECOND one quoted above (tables never materialized). No mutation pin is
claimed here: T6a's rules are not comparisons against a named population — the comparison is T6b's —
and case 6 is the substitute for an absent corpus row, proving the predicate's reach rather than the
corpus's content.

Not run, declared rather than implied: the full-suite gate (T10's, and it needs the Manager's agreed
window), the mutation pin (T7's), the reversibility record (T8's — this task writes no production
file and stores nothing beyond the scratch Stack each case builds and the harness discards), the
`tsconfig.test.json` typecheck of the new test file (see above), `pnpm run lint` (red at the base with
ten inherited excesses, L4 addendum; the largest new function is 18 lines, so no
`max-lines-per-function` exposure was added), and the engineering-record update (T9's).

Nothing was committed; the T6a row keeps `Commit: pending close-out` and no SHA is invented.

**L9** (T6b, worker): THE NUMBER, re-taken under the Lead's ruling. Serves S1 (the objective, stated
as one number), S6 (zero over a population DERIVED and NAMED, every mechanism measured) and S8 (a diff
proves agreement, never sufficiency). Nothing was committed; the row keeps `Commit: pending
close-out` and no SHA is invented.

**THE RULING, verbatim.** This entry supersedes the first version of it, which had declared RETIRED
IDENTITIES a second exemption; the Lead refused that and the refusal is the whole difference between a
measurement and a defect:

> **RETIRED IDENTITIES is NOT an exemption. Apply F13's ruled narrowing to the RIGHT-HAND SIDE
> instead.** S7 quotes the ruling verbatim: "narrowing happens on TARGETS through index-membership.ts
> and NEVER on source". A retired identity is not topology: `isIndexMember` (`orphaned !== true`) and D3
> already decide that, which is exactly why `resolvedTargets` never lets such a mention become an edge.
> The LOG is behaving as ruled; the pre-flip body surface is the outlier for still counting those
> mentions. Widening the log so retired mentions become edges is F13's RED, so narrowing the RHS is the
> only conformant option — but it is CONFORMANCE WITH A RULING, not an exclusion chosen after seeing the
> number, and the record must say so in exactly those terms.
>
> The difference is the whole point: naming a population by a rule that already exists is a
> measurement; declaring an exclusion because the number was not zero is the defect the brief forbids.

**CHANGE 0 — ONE PREDICATE, NOT TWO SPELLINGS** (unchanged by the ruling, and left exactly as it was:
`git diff` on the file is still `1 insertion(+), 1 deletion(-)`). `isWikiPageId`
(`packages/wiki/src/dimensions/wiki/topology-projection.ts:214`) gained `export` and nothing else. The
fixture IMPORTS it and re-exports it, so the sibling T6a suite reads the same single predicate, and
T6a's restatement is deleted: `P_stack` is the projector's own guard, not a copy free to drift.

**THE COMPARISON, and where the ruling lands.** `divergenceOf(left, right)` reports BOTH directions
(`bodies_not_in_log`, `log_not_in_bodies`) for edges AND nodes, each with the offending ids named, and
the two are never netted. The left side is the topology the viewer rendered before the flip — the
body's resolved edges PLUS its `danglingLinks` — and it is then NARROWED by the ruled rule, through the
existing seam and not a new one: `indexMembershipOf(corpus)` (`packages/wiki/src/compiler/
index-membership.ts`, i.e. `isIndexMember`: title non-empty AND `orphaned !== true`) consulted on the
TARGET of a resolved mention only (`narrowedTargetsOf`). No SOURCE id is tested anywhere in the file,
which is S7's RED and is already pinned by T5's two arms. A ghost target names no page at all, so it is
never a membership candidate: it is the GHOSTS exemption's population, which is why the two mechanisms
cannot overlap and why each can be counted separately below.

**POPULATION FIRST, ALWAYS** (quoted verbatim, in the order `linesOf` prints it):

```
[POPULATION CORPUS-1 PRE-FLIP BODIES] edges 4 nodes 4 excluded edges 0 excluded nodes 1
[POPULATION CORPUS-1 LOG FOLD] edges 2 nodes 3 excluded edges 0 excluded nodes 0
[POPULATION CORPUS-2 PRE-FLIP BODIES] edges 25 nodes 22 excluded edges 0 excluded nodes 0
[POPULATION CORPUS-2 LOG FOLD] edges 19 nodes 20 excluded edges 0 excluded nodes 0
```

CORPUS-1 is the shape corpus T6a stages (5 pages: chain, ghost, retired page, and the page whose id the
qualified grammar cannot spell); its ONE excluded node is `concepts/Ratio 3:1`, asserted by T6a's own
case. CORPUS-2 is the larger one: 22 staged pages, a chain `page-01 -> … -> page-20` (nineteen edges),
four ghosts, two retired identities, and no `P_stack` exclusion. Both corpora are staged through the
production sink and emitter by `stageFlipCorpus` and the tables are materialized by the projector. The
two numbers are printed and asserted SEPARATELY and never summed.

**THE RULED NARROWING, with its counts and its ids** — the population it removes, printed before the
number:

```
[NARROWING CORPUS-1 RHS TARGETS] edges removed 1 ["concepts/beta-topic -> concepts/retired-note"] -> narrowed edges 3 | membership ["alpha-topic","beta-topic","gamma-topic"] | rule index-membership.ts isIndexMember (title non-empty, orphaned !== true), applied to the TARGET of a resolved mention only — a source id is NEVER narrowed (S7)
[NARROWING CORPUS-2 RHS TARGETS] edges removed 2 ["concepts/page-04 -> concepts/retired-handbook","concepts/page-13 -> concepts/retired-appendix"] -> narrowed edges 23 | membership ["page-01",…,"page-20"] | rule …the same rule…
```

and it BITES as a value, not as prose: with the narrowing NOT applied the edge number is exactly the
rows it removes —

```
[LIFTING THE RULED NARROWING CORPUS-1] bodies_not_in_log edges 1 nodes 1 ["concepts/beta-topic -> concepts/retired-note","concepts/retired-note"] | log_not_in_bodies edges 0 nodes 0 []
[LIFTING THE RULED NARROWING CORPUS-2] bodies_not_in_log edges 2 nodes 2 ["concepts/page-04 -> concepts/retired-handbook","concepts/page-13 -> concepts/retired-appendix","concepts/retired-appendix","concepts/retired-handbook"] | log_not_in_bodies edges 0 nodes 0 []
```

**RAW DIVERGENCE, both directions, over the NARROWED surface:**

```
[RAW CORPUS-1] bodies_not_in_log edges 1 nodes 1 ["concepts/alpha-topic -> concepts/quantum-foam","concepts/retired-note"] | log_not_in_bodies edges 0 nodes 0 []
[RAW CORPUS-2] bodies_not_in_log edges 4 nodes 2 ["concepts/page-02 -> concepts/ghost-alpha","concepts/page-05 -> concepts/ghost-beta","concepts/page-07 -> concepts/ghost-gamma","concepts/page-17 -> concepts/ghost-delta","concepts/retired-appendix","concepts/retired-handbook"] | log_not_in_bodies edges 0 nodes 0 []
```

`log_not_in_bodies` is EMPTY on both corpora and in both kinds: the log states no edge and no node the
pre-flip bodies did not have. That is a measured zero, and the instrument's own case shows the
direction reporting a fact when one exists.

**GHOSTS — the SOLE declared exemption, with its measured count and its bite:**

```
[EXEMPTION CORPUS-1 GHOSTS] edges 1 nodes 0 | a mention of a page that does not exist: resolvedTargets(body, known) keeps only slugs the index membership holds and a non-existent page is never a member, so no event kind can state this edge (T3 measured it leaving the graph)
[EXEMPTION CORPUS-2 GHOSTS] edges 4 nodes 0 | …
[LIFTING GHOSTS CORPUS-1] bodies_not_in_log edges 1 nodes 1 ["concepts/alpha-topic -> concepts/quantum-foam","concepts/retired-note"] | log_not_in_bodies edges 0 nodes 0 []
[LIFTING GHOSTS CORPUS-2] bodies_not_in_log edges 4 nodes 2 ["concepts/page-02 -> concepts/ghost-alpha","concepts/page-05 -> concepts/ghost-beta","concepts/page-07 -> concepts/ghost-gamma","concepts/page-17 -> concepts/ghost-delta","concepts/retired-appendix","concepts/retired-handbook"] | log_not_in_bodies edges 0 nodes 0 []
```

Lifting GHOSTS makes the EDGE divergence equal EXACTLY its count (1 and 4), asserted as a set
equality; the nodes in those lines are the OPEN node residual below and are untouched by the exemption
(`measured.nodes` is asserted empty, so the exemption cannot be covering a node by accident).

**THE NUMBER, for edges:**

```
[NUMBER CORPUS-1 EDGES] bodies_not_in_log edges 0 nodes 0 [] | log_not_in_bodies edges 0 nodes 0 [] (AGREEMENT between the log and the NARROWED pre-flip body-derived topology over this population, NEVER sufficiency: a complete log and an incomplete one can both agree with the bodies (S8))
[NUMBER CORPUS-2 EDGES] bodies_not_in_log edges 0 nodes 0 [] | log_not_in_bodies edges 0 nodes 0 [] (…the same sentence…)
```

ZERO, in both directions, on both corpora, over `P_stack` narrowed by the ruled rule minus the one
declared exemption — asserted as an exact `toEqual` against two empty directions, with the population
and the narrowing counts printed beside it. **This proves AGREEMENT between the log and the NARROWED
pre-flip body-derived topology over that population, NEVER that the log is complete** (S8): under the
flip both sides of the boundary are the projection, so a log missing every fact and a log holding all of
them can both agree with the bodies, and nothing in this number can tell them apart. The sentence is in
the printed line, in the residual assertion's message and in the case title.

**THE NODE RESIDUAL — NAMED and OPEN, explicitly NOT an exclusion:**

```
[NODE RESIDUAL CORPUS-1] bodies_not_in_log edges 0 nodes 1 ["concepts/retired-note"] | log_not_in_bodies edges 0 nodes 0 [] (OPEN, and NOT an exclusion: node membership is the PAGE SET by T3's decision; narrowing nodes to the log is a separate decision that no ruling settles)
[NODE RESIDUAL CORPUS-2] bodies_not_in_log edges 0 nodes 2 ["concepts/retired-appendix","concepts/retired-handbook"] | log_not_in_bodies edges 0 nodes 0 [] (…)
```

The counts are 1 and 2, the ids are named, and the assertion pins them as EXACTLY the retired identities
inside the population (`retiredPageIdsOf(corpus)` filtered by `isWikiPageId`, since a retired identity
`P_stack` excludes is not part of the comparison at all) — not as something absorbed. This residual is
NOT narrowed, because T3 decided `node membership stays the page set in this slice; that narrowing is
measured in T6, not performed here`, and because no ruling settles whether the graph SHOULD narrow nodes
to the log: that is T3's decision and a separate one, recorded here as open rather than answered.
Consequence stated so it is not misread: the flipped graph still shows a retired page as a NODE
(`buildGraphData` builds real nodes from `pages`, `graph.ts:130-134`); what this residual measures is the
log's node fold being narrower than the page set, not a graph that lost a node.

**ONE LIMIT, named and NOT claimed.** A retired page's OWN OUTGOING links are not measured by this
instrument: neither corpus retires a page that links anywhere, and F13 forbids narrowing a source, so a
retired page's outgoing edges are outside this comparison's sight. Named as a gap; not covered.

**CHECKS ACTUALLY RUN, exact commands and observed results.**

- RED (the ruled narrowing present in the TEST's declarations but NOT in the code — one line changed to
  `const keptByRule = true;` and restored afterwards by reverting that single line):
  `node node_modules/vitest/vitest.mjs run test/topology-flip-divergence.test.ts` -> exit 1,
  `Test Files 1 failed (1)`, `Tests 4 failed | 1 passed (5)`. The printed number was NON-ZERO and equal
  to exactly the rows the rule removes: `[NARROWING CORPUS-1 RHS TARGETS] edges removed 0 [] -> narrowed
  edges 4`, `[NUMBER CORPUS-1 EDGES] bodies_not_in_log edges 1 nodes 0 ["concepts/beta-topic ->
  concepts/retired-note"]`, `[NUMBER CORPUS-2 EDGES] bodies_not_in_log edges 2 nodes 0
  ["concepts/page-04 -> concepts/retired-handbook","concepts/page-13 -> concepts/retired-appendix"]`, and
  the assertion `expected [ [ 'concepts/beta-topic', …(1) ] ] to deeply equal []`. That is the
  comparison OBSERVED able to fail on a named population, which is the evidence T7's pin formalises.
- GREEN: `node node_modules/vitest/vitest.mjs run test/topology-flip-surfaces.test.ts
  test/topology-flip-divergence.test.ts` -> exit 0, `Test Files 2 passed (2)`, `Tests 11 passed (11)`
  (T6a's 6 unchanged plus this file's 5). `[test-database]` line, verbatim from one run:
  `[test-database] started pgvector/pgvector:pg16 container <name> on
  postgres://test:test@localhost:<port>/test; fsync=off synchronous_commit=off full_page_writes=off
  wal_level=minimal max_wal_senders=0; schema replayed`.
- The emission suites stay green: `node node_modules/vitest/vitest.mjs run
  test/topology-reconcile.test.ts test/topology-projection.test.ts test/genesis-emission.test.ts
  test/resolver-emission.test.ts` -> exit 0, `Test Files 4 passed (4)`, `Tests 36 passed (36)`.
- `node node_modules/typescript/bin/tsc --noEmit` -> exit 0, no diagnostics. Scope note unchanged from
  L3-L8: the root `tsconfig.json` EXCLUDES `**/*.test.ts`, so this run covers the projector's `export`
  and the fixture, and NOT the new test file; `tsconfig.test.json` carries a pre-existing repo-wide
  baseline (L3) and was not re-run, so the new file's typing under that project is NOT claimed.
- `./node_modules/.bin/fallow --root . audit --gate new-only` -> exit 0,
  `✓ No issues in 36 changed files (1.62s)` (the 36 includes the new untracked test file, so it was
  audited; no clone, no new issue).
- `wc -l` -> `653 test/topology-flip-divergence.test.ts`, `379 test/fixtures/wiki-flip-surfaces.ts`,
  `596 packages/wiki/src/dimensions/wiki/topology-projection.ts` (the SAME count as before this task —
  the production change is one keyword on one line; that file was ALREADY over 400 at the base, declared
  rather than reflowed here). The ENFORCED measure is what the gate reads, and it is measured rather than
  claimed: `eslint --rule '{"max-lines":["error",{"max":0,"skipComments":true,"skipBlankLines":true}]}'`
  reports `File has too many lines (292)` for the new test file and `(161)` for the fixture, both far
  under the house 399. Largest function is `linesOf` at 27 lines (measured the same way, limit 39) and
  the largest case is 17 lines; every function and case under 40.
- `git status --short` -> exactly the four granted paths: `M
  packages/wiki/src/dimensions/wiki/topology-projection.ts`, `M test/fixtures/wiki-flip-surfaces.ts`,
  `?? test/topology-flip-divergence.test.ts`, `M odd/tasks/wiki-topology-flip.md`. No scratch path,
  cache or temporary directory remains in the worktree: every corpus root is `mkdtemp` under the system
  temp directory and `useWikiCase`'s teardown removes it per case.

THE DOC BLOCKS ARE HOUSE-STYLE AND THE ENFORCED LIMIT IS COMMENT-EXEMPT: `eslint.config.mjs` sets
`max-lines: { max: 399, skipComments: true, skipBlankLines: true }` and `AGENTS.md` states code files
must be under 400 lines EXCLUDING COMMENTS, so this file's `wc -l` of 653 is expected and buys nothing
legal; the 292 non-comment lines beside it are the only count the gate reads. An earlier draft of this
entry compressed helper doc blocks to reach a `wc -l` of 399 — an instruction the Lead has since ruled
wrong as applied — so every collapsed `/** … */` on `narrowedTargetsOf`, `preFlipSurfaceOf`,
`rowsMissingFrom`, `coveredBy`, `ghostExemptionOf`, `residualOf`, `rowsOf`, `countOf`, `divergenceLine`,
`linesOf`, `printNumber`, `takeNumber` and the five expectation helpers was restored to the multi-line
form the sibling fixtures use, with the `@param`/`@returns` each one warrants. NO assertion, printed
line, printed order, helper behaviour or case structure changed: a diff of the file's non-comment lines
before and after is EMPTY (`diff` of both filtered copies: no output, exit 0), which is the check that
this was documentation and nothing else. `test/fixtures/wiki-flip-surfaces.ts` was NOT collapsed for
that reason and is untouched in this round — its one-line `/** … */` comments on type declarations
predate T6b and came with T6a.

CHECKS RUN FOR THE DOCUMENTATION RESTORE: `./node_modules/.bin/fallow --root . audit --gate new-only`
-> exit 0, `✓ No issues in 36 changed files (1.79s)`; `corepack pnpm run lint` -> exit 1 with EXACTLY the
ten inherited excesses L4's addendum names and NOTHING attributable to these two files (`grep -nE
"topology-flip-divergence|wiki-flip-surfaces"` on the run's log: no output); `node
node_modules/vitest/vitest.mjs run test/topology-flip-surfaces.test.ts
test/topology-flip-divergence.test.ts` -> exit 0, `Test Files 2 passed (2)`, `Tests 11 passed (11)` with
every printed line byte-identical to the groups quoted above; `node node_modules/typescript/bin/tsc
--noEmit` -> exit 0.

DEVIATIONS FROM THE FORMAT, recorded rather than hidden: the first run of the new import failed with
`Cannot find module '../packages/wiki/src/compiler/index-membership.js'` because this test lives at
`test/` while the fixture lives at `test/fixtures/` (one `../` difference); it was a wiring error, fixed
before the RED quoted above, and it is not counted as evidence.

PRESERVE, one assertion per touched behaviour that had one: T6a's suite is UNCHANGED and green (6
cases) reading `isWikiPageId` through the fixture's re-export; `pStackOf`'s partition and non-empty
exclusion are unchanged; T6a's three count lines still print `[BODIES] edges 3 nodes 5 ghosts 1`,
`[FOLD] edges 2 nodes 3`, `[TABLES] edges 2 nodes 3`; `stageFlipCorpus` gained only an OPTIONAL `corpus`,
so its existing caller passes what it passed before; and `countLineOf`, `captureSurfaces` and
`retiredPageIdsOf` keep their shapes.

Not run, declared rather than implied: the mutation pin as T7 defines it (the RED above is a real
observed non-zero and not that pin), the reversibility record (T8's), the engineering-record update
(T9's; `docs/wiki-event-sourced-topology.md` does not yet describe the flip's number), `pnpm run lint`
(red at the base with ten inherited excesses, L4 addendum), and the full-suite gate (T10's, which needs
the Manager's agreed window).

Reversibility of Change 0: it is a keyword, so the restore is `git checkout <base> --
packages/wiki/src/dimensions/wiki/topology-projection.ts`; the fixture and the new test file are the
other two edits, and no row, counter or stored datum was touched by this task.

**L10** (T6c, worker): THE THREE WITNESSES T3 RELOCATED ARE STACK-BACKED, and the file-mode re-pins
REMAIN. Serves S2 (membership is the projection's, never the body's) and S15 (the surfaces that READ a
graph keep working wherever a projection exists). Nothing was committed; the row keeps `Commit:
pending close-out` and no SHA is invented.

THE DEVIATION, recorded rather than absorbed: the three witnesses live in ONE new file,
`test/topology-flip-witnesses.test.ts` (3 cases), and not in the three suites T3 took them out of. The
Lead's surfaces granted exactly that file, and the three original suites keep their re-pinned cases
untouched and green (measured below). The re-pins witness the ABSENCE (a Stack-less run serves no graph
and derives none from bodies); these witness the PRESENCE (a projection-backed run serves the graph and
the annotation). BOTH ARE TRUE AND NEITHER REPLACES THE OTHER: deleting the re-pins because these pass
would delete the only witness of S2's deletion, and deleting these because the re-pins pass would leave
S15's "both keep working wherever a projection exists" unwitnessed.

THE MECHANISM, one for all three: `buildViewerSnapshot(root, env, authority)` with the harness's OWN
Stack — `ENV = { AKS_STACK_ID, AKS_DATABASE_URL }` and `AUTHORITY = { kind: "stack", stackId }` — so the
graph's edges come from `readWikiGraphEdges` -> `readWikiTopologyRows` and the pages from the row seam.
The state under each case is staged by `stageFlipCorpus` (production sink + `resolveAndApplyLinks` with
`createPageTopologyEmitter`, tables materialized by `rebuildWikiPageLinks`), which is T6a's rig. No
hand-built graph, no hand-built fold, no row inserted to make an assertion pass. Two cases build the
pack through `buildContextPack({ root, env, … })`, which resolves the Stack from that same `env` and
builds its own snapshot through `buildViewerSnapshot` — so the pack's graph is the projection's and
there is no option through which a caller could hand one in. `topChunks: 0` keeps semantic retrieval out
of the pack (it returns before touching any store), so no embedding file and no provider can move a
token count; no assertion depends on the wall clock.

THE GHOST WITNESS — `serves a dangling node titled by the projection for an edge whose target page row
is gone`. One line: `snapshot.graph.available === true`; `nodes.filter(isDangling)` is EXACTLY
`["concepts/beta-topic"]`; the node matches `{ kind: "dangling", title: "beta-topic", slug:
"beta-topic", directory: "concepts" }`; and the surviving page's PAYLOAD still carries its own reading
of the same target (`danglingLinks` entry with `display: "Beta Topic"`). That payload IS what
`/api/graph` serves — the route serializes the frozen `snapshot.graph` with no re-computation — and the
case says so in its doc comment. The state is the one a REMOVAL leaves: the corpus is staged through the
production seam first, then `stageOrphanedTargetState` removes `beta-topic`'s `wiki.pages` row with the
production `deleteStoredPage`, so `wiki.page_links` still holds `alpha-topic -> beta-topic` and the
ghost exists because the PROJECTION names a target no page backs. The label is the discriminator, and
it is asserted on both sides at once: a body-derived ghost carried the author's typed text ("Beta
Topic"), the projected one carries the slug its id names. PRODUCTION CHANGE THAT BREAKS IT:
`buildGhostNodes` deriving its population or its label from the page bodies again
(`page.danglingLinks`) — the label assertion is the first to go, the population assertion the second.

THE POSITIVE WITNESS — `tags BOTH connected primaries with graph-neighbor over a real projection`. One
line: `graph.available === true`; `graph.edges` is exactly `[["concepts/alpha",
"concepts/alpha-beta-two"]]`; the pack ranks those two pages and BOTH entries' `reasons` contain
`graph-neighbor`. This is the case no file-mode fixture can produce: in file mode there is no
projection, so the annotation has no graph to be earned from and the re-pinned case correctly asserts
its absence. PRODUCTION CHANGE THAT BREAKS IT: `annotateGraphNeighbors` returning `primary` unchanged
(or `finalizeBudget` handing it `graph: null`).

THE TRIMMING WITNESS — `drops the connected peer and its graph-neighbor reason when the budget admits
only one`. One line: at the pack's OWN estimate (`roomy.budget.estimatedTokens`, measured from a
`50_000`-token build of the same pack) BOTH peers are present, nothing is trimmed and both carry
`graph-neighbor`; at that estimate MINUS 16 tokens exactly ONE primary survives,
`budget.trimmedSections` contains `"primary"`, and the survivor's `reasons` do NOT contain
`graph-neighbor`. The premise is asserted INSIDE the case, so it cannot pass by never annotating; the
16-token margin is larger than the budget block's own digit-count adjustment and far smaller than one
primary entry weighs, and a margin that stopped trimming fails the "peer is absent" assertion loudly.
PRODUCTION CHANGE THAT BREAKS IT: `reconcileGraphNeighborReasons` leaving the reason behind after
`trimToBudget` removed the peer.

THE FIXTURE CHANGE T6c NEEDED, and why it is the rig rather than an assertion:
`test/fixtures/wiki-flip-surfaces.ts` now writes EVERY corpus page's row through the production sink
(`createPageWriteSink`, fed the same markdown the file holds) BEFORE the resolution seam runs, and gains
`stageOrphanedTargetState` (stage, then `deleteStoredPage`). The first version of this file measured
why: the seam writes a row only for a page whose bytes it CHANGED, so a corpus of five left the Stack
holding ONE page and every other page was reachable only as a ghost — the node membership a viewer
witness needs was simply not staged. Writing the rows first is also production's own ORDER
(`resolver.ts` states it: generation's page rows are committed before the resolution seam runs). It
moves no surface T6a/T6b measure (bodies are the disk, the fold is the log, the tables are the
projector's) and the numbers T6b took are UNCHANGED — all five printed groups above were re-read after
the change and are byte-identical, including `[POPULATION CORPUS-2 PRE-FLIP BODIES] edges 25 nodes 22`
and `[NUMBER CORPUS-2 EDGES] … edges 0 nodes 0 []`.

TEST-FIRST, what was actually observed. The file was written BEFORE the fixture export it needs, and its
first run was RED 3/3: `TypeError: (0 , stageOrphanedTargetState) is not a function` for the ghost case,
plus two BEHAVIOURAL reds found in the same run and fixed by correcting the RIG rather than the
assertions — (i) `expected [] to deeply equal [["concepts/alpha", …]]`, the single-row Stack above; (ii)
`expected ['concepts/beta-topic', …(1)] to deeply equal ['concepts/beta-topic']`, the second ghost being
gamma for the same missing-row reason. Two further reds were earned by facts this file discovered and
the record now holds: the resolver's link GATE demotes a piped link whose visible text does not name its
target (`0 kept, 1 demoted (1 unanchored)`), which is why the linked pair's display text is the target's
own title, and a title that is a PREFIX of another page's title is auto-linked into a second edge
(`[[alpha|Alpha Beta]] Two`), which is why the pair's titles are mirrored ("Alpha Beta" / "Beta Alpha")
and neither body spells the other's title. Named because both are production behaviour a future corpus
must not trip over, not defects.

THE MUTATIONS (S10's substitute, and the reason each case is not vacuous): a scratch copy of the worktree
in `mktemp -d /tmp/t6c-mutation-XXXXXX` (`/tmp/t6c-mutation-vN6OcH`; `rsync` minus `.git`/`node_modules`/
`dist`/`.turbo`, `node_modules` SYMLINKED to the worktree's), one production mutation at a time, each
run of `node node_modules/vitest/vitest.mjs run test/topology-flip-witnesses.test.ts`:

1. `buildGraphData` passing an EMPTY edge list to `buildGhostNodes` (`packages/wiki/src/viewer/graph.ts`)
   -> `Tests 1 failed | 2 passed (3)`, ONLY the ghost case red:
   `the ghost is the PROJECTION's target: the edge page_links still holds: expected [] to deeply equal [
   'concepts/beta-topic' ]`.
2. `graph.ts` restored byte-exactly (`cmp` clean, "graph.ts restored byte-exactly"), then
   `annotateGraphNeighbors` returning `primary` immediately
   (`packages/wiki/src/context/build.ts`) -> `Tests 2 failed | 1 passed (3)`: the positive case red on
   its own message `each connected primary carries the reason the graph earns it: expected [ false,
   false ] to deeply equal [ true, true ]`, and the trimming case red at its PREMISE
   `the reason was there to be dropped, so this case cannot pass by never annotating: expected false to
   be true` — which is the premise doing its job. The ghost case stayed GREEN, so dropping the
   annotation does not touch it.
3. `build.ts` restored byte-exactly (`cmp` clean), then `reconcileGraphNeighborReasons` returning `pack`
   immediately -> `Tests 1 failed | 2 passed (3)`, ONLY the trimming case red:
   `the annotation follows the graph: the survivor has no connected peer left to justify it: expected [
   'exact-title', …(2) ] to not include 'graph-neighbor'`.

Digests of the REAL tree, identical before and after all three mutations (`diff` of the two
`sha256sum` outputs: no output, exit 0):

```
37533416c90100f39e10d4d115a89405fdfb423a5e0a9aae83a9a7aa10491ba6  packages/wiki/src/viewer/graph.ts
8a174a8e3ee251e59865e00d17272f4e2fefbff570a3508bfd76c9ed179c9cb5  packages/wiki/src/context/build.ts
4ffa5d8af4d74e51322c320699466b393f62771ec08c1846afd81c21755ba9ca  test/topology-flip-witnesses.test.ts
044da95a62d0b4194bde64e7a4c35cea4f0b39bcf34e0d2ca7f4dcdcb4979767  test/fixtures/wiki-flip-surfaces.ts
```

The copy was removed in the same command that printed the second digest set (`rm -rf
/tmp/t6c-mutation-vN6OcH`; `ls -d /tmp/t6c-mutation-*` -> no such path), together with that task's
`/tmp` digest logs.

CHECKS ACTUALLY RUN, exact commands and observed results.

- RED (file written first, fixture export absent): `node node_modules/vitest/vitest.mjs run
  test/topology-flip-witnesses.test.ts` -> exit 1, `Test Files 1 failed (1)`, `Tests 3 failed (3)`; the
  three failures are quoted above.
- GREEN (same command, after the fixture work): exit 0, `Test Files 1 passed (1)`, `Tests 3 passed (3)`.
  The database line, verbatim from one run: `[test-database] started pgvector/pgvector:pg16 container
  <name> on postgres://test:test@localhost:<port>/test; fsync=off synchronous_commit=off
  full_page_writes=off wal_level=minimal max_wal_senders=0; schema replayed` (each run starts its own
  container; name and port differ per run and are not asserted).
- THE RE-PINNED FILE-MODE CASES STAY GREEN: `node node_modules/vitest/vitest.mjs run
  test/viewer-server.test.ts test/viewer-envelope.test.ts test/context-pack.test.ts
  test/context-audit-regressions.test.ts test/viewer-typed-pages-default-parity.test.ts
  test/viewer-graph-unavailable.test.ts` -> exit 0, `Test Files 6 passed (6)`, `Tests 80 passed (80)`.
  Nothing in those six files was edited by this task.
- THE FLIP'S OWN SUITES: `node node_modules/vitest/vitest.mjs run
  test/topology-flip-surfaces.test.ts test/topology-flip-divergence.test.ts test/viewer-graph.test.ts
  test/dimensions/wiki-topology-rows.test.ts test/dimensions/wiki-projection-sole-writer.test.ts` ->
  exit 0, `Test Files 5 passed (5)`, `Tests 42 passed (42)`, with T6a's and T6b's printed numbers
  byte-identical to the ones L8/L9 record.
- `node node_modules/typescript/bin/tsc --noEmit` -> exit 0, no diagnostics. Scope note unchanged from
  L3-L9: the root `tsconfig.json` EXCLUDES `**/*.test.ts`, so this run covers the fixture (not
  `.test.ts`) and NOT the new test file; `tsconfig.test.json` carries a pre-existing repo-wide error
  baseline (L3) and was not re-run, so the new file's typing under that project is NOT claimed.
- `./node_modules/.bin/fallow --root . audit --gate new-only` -> exit 0, `✓ No issues in 37 changed
  files (3.66s)`. No clone: the two pack cases share `stageLinkedPair` and `packOverLinkedPair`, and the
  shared parts assert nothing.
- The ENFORCED measure, read through the same instrument L9 used:
  `eslint --rule '{"max-lines":["error",{"max":0,"skipComments":true,"skipBlankLines":true}],
  "max-lines-per-function":[…]}]'` reports `File has too many lines (108)` for
  `test/topology-flip-witnesses.test.ts` and `(178)` for `test/fixtures/wiki-flip-surfaces.ts`, both far
  under the house 399. `wc -l` is `239` and `426`. Case sizes, same instrument: 24, 17 and 23 lines; the
  three helpers are 5, 5 and 3; the fixture's new `stageOrphanedTargetState` is 7. Every function and
  every case is under 40.
- `git status --short` -> exactly the three granted paths: `M test/fixtures/wiki-flip-surfaces.ts`,
  `M odd/tasks/wiki-topology-flip.md`, and the new `?? test/topology-flip-witnesses.test.ts`. No scratch
  path, cache or temporary directory remains in the worktree: every corpus root is `mkdtemp` under the
  system temp directory and `useWikiCase`'s teardown removes it per case.

What a reader must NOT conclude from this entry: nothing here says the log is COMPLETE (S8) — a witness
that the graph is the projection's says which authority the graph obeys, not that the log holds every
fact the bodies did; T6b's number is where that is measured, and L9 says what it proves.

Not run, declared rather than implied: the full-suite gate (T10's, and it needs the Manager's agreed
window), T7's mutation pin on the T6 COMPARISON (the three mutations above substitute for these cases'
absent behavioural RED — they are not that comparison's evidence), the reversibility record (T8's —
nothing stored, no counter and no row is changed by this task beyond the scratch Stack each case builds
and the harness discards), the `tsconfig.test.json` typecheck of the new test file (see above), `pnpm
run lint` (red at the base with the ten inherited excesses L4's addendum names; the largest new function
is 7 lines, so no `max-lines-per-function` exposure was added), and T9's documentation update (S12:
still outstanding for this feature).

Nothing was committed; the T6c row is marked done on the evidence above and keeps `Commit: pending
close-out`.

**L11** (T7, worker): THE NUMBER IS PROVEN ABLE TO FAIL IN BOTH DIRECTIONS, on a named population, by
breaking PRODUCTION on a scratch copy — never the real tree. Serves S10, verbatim: `the rule is
EXERCISED when a code path implementing it runs over a corpus; it is PROVEN when that comparison was
OBSERVED, on a NAMED POPULATION, TO BE ABLE TO FAIL. Restore byte-exactly and record the digest.` T7
changed NO production and NO test file: the only repository path this task edits is this document.

**THE POPULATION, named, with the counts T6b printed and re-observed here.** Both mutations target
**CORPUS-2**, the larger corpus, chosen because it is cheaper to reason about: it is the chain
`page-01 -> … -> page-20` plus four ghosts and two retired identities, with NO `P_stack` exclusion, so a
count that moves is a real row moving and never an exclusion interaction. Counts, verbatim from the
pre-mutation baseline run of the unmutated copy:

```
[POPULATION CORPUS-2 PRE-FLIP BODIES] edges 25 nodes 22 excluded edges 0 excluded nodes 0
[POPULATION CORPUS-2 LOG FOLD] edges 19 nodes 20 excluded edges 0 excluded nodes 0
[NARROWING CORPUS-2 RHS TARGETS] edges removed 2 ["concepts/page-04 -> concepts/retired-handbook","concepts/page-13 -> concepts/retired-appendix"] -> narrowed edges 23 | membership ["page-01",…,"page-20"] | rule index-membership.ts isIndexMember (title non-empty, orphaned !== true), applied to the TARGET of a resolved mention only — a source id is NEVER narrowed (S7)
[RAW CORPUS-2] bodies_not_in_log edges 4 nodes 2 ["concepts/page-02 -> concepts/ghost-alpha","concepts/page-05 -> concepts/ghost-beta","concepts/page-07 -> concepts/ghost-gamma","concepts/page-17 -> concepts/ghost-delta","concepts/retired-appendix","concepts/retired-handbook"] | log_not_in_bodies edges 0 nodes 0 []
[EXEMPTION CORPUS-2 GHOSTS] edges 4 nodes 0 | a mention of a page that does not exist: resolvedTargets(body, known) keeps only slugs the index membership holds and a non-existent page is never a member, so no event kind can state this edge (T3 measured it leaving the graph)
[NUMBER CORPUS-2 EDGES] bodies_not_in_log edges 0 nodes 0 [] | log_not_in_bodies edges 0 nodes 0 [] (AGREEMENT between the log and the NARROWED pre-flip body-derived topology over this population, NEVER sufficiency: a complete log and an incomplete one can both agree with the bodies (S8))
[NODE RESIDUAL CORPUS-2] bodies_not_in_log edges 0 nodes 2 ["concepts/retired-appendix","concepts/retired-handbook"] | log_not_in_bodies edges 0 nodes 0 [] (OPEN, and NOT an exclusion: node membership is the PAGE SET by T3's decision; narrowing nodes to the log is a separate decision that no ruling settles)
```

So the population the number is taken over is **22 staged pages / 25 pre-flip body edges (after the
ruled narrowing: 23) / 19 log-fold edges / 20 log-fold nodes**, with the GHOSTS exemption covering 4
edges and the node residual standing at 2 ids. These are L9's numbers, re-observed, not restated.

**THE MECHANISM.** Scratch copy: `mktemp -d /tmp/t7-mutation-XXXXXX` → `/tmp/t7-mutation-jwxIyq`,
`rsync -a --exclude=.git --exclude=node_modules --exclude=dist --exclude=.turbo --exclude='*.log' ./
"$SCRATCH"/`, and `node_modules` **symlinked** to the worktree's — no write of any kind could reach the
real tree, and no copy of `node_modules` was made. Every run below is the exact command
`node node_modules/vitest/vitest.mjs run test/topology-flip-divergence.test.ts`, executed INSIDE the
copy, in the foreground. The one production file either mutation touches is
`packages/wiki/src/dimensions/wiki/topology-emission.ts`, at the single append seam `appendFacts`, so a
mutation removes/adds a fact where the log is written and nowhere else; the projector, the fixture and
the test file were not touched by either mutation.

**MUTATION A — the log is MISSING an edge the bodies have.** What changed in the copy, verbatim (the
`appendFacts` head and tail; `inputs` replaced by the filtered list in BOTH the append and
`stateAppended`, so the scope's fold cannot believe a dropped fact was stated):

```ts
  const dropped = inputs.filter((fact) => !(fact.type === "LinkEstablished"
    && fact.from === "page-03" && fact.to === "page-04"));
  if (dropped.length === 0) return;
…
    facts: dropped.map(wikiTopologyFact),
  });
  stateAppended(folded, dropped);
```

`page-03 -> page-04` is a link the chain's bodies state and every surface described before the mutation,
so production dropping THAT fact is exactly the defect the number exists to catch. Observed, verbatim:

```
exit status 1
[NUMBER CORPUS-2 EDGES] bodies_not_in_log edges 1 nodes 0 ["concepts/page-03 -> concepts/page-04"] | log_not_in_bodies edges 0 nodes 0 [] (AGREEMENT between the log and the NARROWED pre-flip body-derived topology over this population, NEVER sufficiency: a complete log and an incomplete one can both agree with the bodies (S8))
AssertionError: CORPUS-2: AGREEMENT between the log and the NARROWED pre-flip body-derived topology over this population, NEVER sufficiency: a complete log and an incomplete one can both agree with the bodies (S8): expected [ [ 'concepts/page-03', …(1) ] ] to deeply equal []
AssertionError: CORPUS-2: LIFTING GHOSTS must leave exactly its 4 rows: expected [ [ 'concepts/page-02', …(1) ], …(4) ] to deeply equal [ [ 'concepts/page-02', …(1) ], …(3) ]
 Test Files  1 failed (1)
      Tests  2 failed | 3 passed (5)
```

The log-fold population printed `edges 18 nodes 20` where it printed `19 / 20` intact — the dropped fact
is visible in the population line too, not only in the number. `bodies_not_in_log` is **1** with the
edge's ids named, `log_not_in_bodies` stays **0**, and the second failure is the GHOSTS bite moving by
the same one row, i.e. the exemption's arithmetic follows the divergence instead of hiding it.
**CORPUS-1 printed `edges 0 nodes 0 [] | edges 0 nodes 0 []` and stayed GREEN in this same run**: the
untouched corpus is the within-run control that the failure is the mutation's and not the rig's.

Digest pair for the mutated file, before / after the byte-exact restore (`cp` from the worktree then
`cmp`, which printed `restored byte-exactly`), identical:

```
d59c6e865bffa2b70abebd6d60bb040ff918a25a75ba069473424c84e0b52470  packages/wiki/src/dimensions/wiki/topology-emission.ts
d59c6e865bffa2b70abebd6d60bb040ff918a25a75ba069473424c84e0b52470  packages/wiki/src/dimensions/wiki/topology-emission.ts
```

**MUTATION B — the log holds an edge NO body has.** Restore FIRST (mutation A's file was `cmp`-identical
to the worktree's before this one was written), then one fabricated fact, verbatim as inserted:

```ts
  const fabricated: WikiTopologyInput[] = inputs.some((fact) =>
    fact.type === "LinkEstablished" && fact.from === "page-08")
    ? [{ type: "LinkEstablished", from: "page-08", to: "page-19" }]
    : [];
  const stated = [...inputs, ...fabricated];
  if (stated.length === 0) return;
…
    facts: stated.map(wikiTopologyFact),
  });
  stateAppended(folded, stated);
```

The guard makes it EXACTLY ONE extra fact (the append that states `page-08`'s own edge), and
`page-08 -> page-19` is named by no page's prose: `page-08` names `page-09`, `page-19` names `page-20`.
Observed, verbatim:

```
exit status 1
[NUMBER CORPUS-2 EDGES] bodies_not_in_log edges 0 nodes 0 [] | log_not_in_bodies edges 1 nodes 0 ["concepts/page-08 -> concepts/page-19"] (AGREEMENT between the log and the NARROWED pre-flip body-derived topology over this population, NEVER sufficiency: a complete log and an incomplete one can both agree with the bodies (S8))
AssertionError: CORPUS-2: AGREEMENT between the log and the NARROWED pre-flip body-derived topology over this population, NEVER sufficiency: a complete log and an incomplete one can both agree with the bodies (S8): expected [ [ 'concepts/page-08', …(1) ] ] to deeply equal []
AssertionError: expected [ [ 'concepts/page-08', …(1) ] ] to deeply equal []
 Test Files  1 failed (1)
      Tests  2 failed | 3 passed (5)
```

The log-fold population printed `edges 20 nodes 20` where it printed `19 / 20` intact. This is the
MIRROR of mutation A: `log_not_in_bodies` is **1** with the fabricated edge named and `bodies_not_in_log`
stays **0**, so the two directions are separately observable and neither can pay for the other. The
second failure is the `expectGhostsBite` line's `lifted.logNotInBodies` arm, i.e. the exemption's
arithmetic sees the extra row as well. **CORPUS-1 stayed GREEN in this run too.**

Digest pair, before / after the byte-exact restore (`cmp` printed `mutation B restored byte-exactly`):

```
d59c6e865bffa2b70abebd6d60bb040ff918a25a75ba069473424c84e0b52470  packages/wiki/src/dimensions/wiki/topology-emission.ts
d59c6e865bffa2b70abebd6d60bb040ff918a25a75ba069473424c84e0b52470  packages/wiki/src/dimensions/wiki/topology-emission.ts
```

and the three files this task did NOT mutate were hashed before the first mutation and after the last
restore, unchanged in both readings:

```
5c64a19dd655ca6240d520d9181871d8423b7131f73e3eebc94c161df23bd8bb  test/topology-flip-divergence.test.ts
044da95a62d0b4194bde64e7a4c35cea4f0b39bcf34e0d2ca7f4dcdcb4979767  test/fixtures/wiki-flip-surfaces.ts
e93ab3f39c512014e97186df528d1a22a7789ec3bc509ecf4bc50391e2c755f3  packages/wiki/src/dimensions/wiki/topology-projection.ts
```

**THE CONTROL RUN, after the last restore, on the SAME copy**: `node node_modules/vitest/vitest.mjs run
test/topology-flip-divergence.test.ts` → exit 0, `Test Files 1 passed (1)`, `Tests 5 passed (5)`, and the
number is GREEN again in both directions over CORPUS-2. The printed lines are byte-identical to L9's,
measured rather than asserted: a fixed-string count of each documented line against the control run's own
output returned **2** occurrences for every one of them (one per case that takes that corpus's number) —
the four `[POPULATION …]` lines, both `[NUMBER … EDGES]` lines, `[NARROWING CORPUS-2 RHS TARGETS] …
narrowed edges 23`, `[RAW CORPUS-2] … 4 nodes 2 [ … ghost-delta, retired-appendix, retired-handbook ]`,
and both `[NODE RESIDUAL …]` lines. Where L9 abbreviates a line with `…` (the trailing reason on
`[EXEMPTION CORPUS-2 …]`, the parenthetical on `[NUMBER CORPUS-2 …]`, the `membership` array on
`[NARROWING CORPUS-2 …]`), the compared prefix is everything through that abbreviation and the full text
is the same constant sentence L9 quotes unsplit for CORPUS-1. The database line, verbatim:

```
[test-database] started pgvector/pgvector:pg16 container fervent_golick on postgres://test:test@localhost:34381/test; fsync=off synchronous_commit=off full_page_writes=off wal_level=minimal max_wal_senders=0; schema replayed
```

**WHAT THIS PROVES, AND WHAT IT DOES NOT.** It proves the instrument can DETECT a log that is missing an
edge and a log that holds an extra edge over this named population — each direction observed failing on
its own, with the offending ids printed and the other direction staying zero — and it does NOT prove the
log is complete (S8: a complete log and an incomplete one can both agree with the bodies), and it does
NOT close the node residual, which stays OPEN at the 2 named retired identities.

**CHECKED AND CLEANED.** `ls -d /tmp/t7-mutation-*` → `No such file or directory` and the control log
`/tmp/t7-control.log` was removed in the same command that printed the final digests (no scratch path,
cache or temporary directory left anywhere). `git status --short` in the worktree: **EMPTY** before this
entry was written — no production file, no test file, no fixture was changed, and the mutation never ran
against the real tree. After the bookkeeping edit below the only path the worktree shows is this
document.

Not run, declared rather than implied: the full-suite gate (T10's, and it needs the Manager's agreed
window), the reversibility record (T8's — this task stored nothing beyond the scratch Stack each case
builds and the harness discards, and the copy is gone), the engineering-record update (T9's), `pnpm run
lint` (red at the base with the ten inherited excesses L4's addendum names, and this task changed no
source), and the `tsconfig.test.json` typecheck (nothing in the test tree was edited).

T7 is marked done on the evidence above; `Commit: pending close-out`, and nothing was committed.

**L12** (T8, worker): **ROUTE CHANGED, and the change is recorded rather than absorbed**: this row
was written as `verify (read-only)`, but S11 requires the restore command to be WRITTEN INTO THE
RECORD, and a read-only verifier writes nothing. The measurement is a verifier's job; the record is
a writer's, so the route is `worker` and the whole of this task's only repository edit is this
document. Serves **S11**, verbatim: `Anything that changes what production reads is restorable: the
state before and after are recorded, and the command that restores the previous state is written into
the record.` T8 changed NO production file and NO test file.

**PART 1 — WHAT PRODUCTION READS, AND THE COMMAND THAT PUTS IT BACK.** The feature's production
surface, verbatim from `git diff --name-only 9af40d05 HEAD -- packages src` (**13 paths**, RE-MEASURED
at `897e387b` — see the correction below; `9af40d05` is confirmed the merge-base: `git merge-base
9af40d05 HEAD` printed `9af40d0575cd2b9c5a142bd371d00c858ad01271`):

```
packages/wiki/src/compiler/link-anchoring.ts
packages/wiki/src/compiler/link-repair.ts
packages/wiki/src/compiler/link-review.ts
packages/wiki/src/compiler/resolver.ts
packages/wiki/src/context/resolve-target.ts
packages/wiki/src/dimensions/wiki/topology-emission.ts
packages/wiki/src/dimensions/wiki/topology-projection.ts
packages/wiki/src/dimensions/wiki/topology-rows.ts
packages/wiki/src/eval/graph-health.ts
packages/wiki/src/trust/page-apply.ts
packages/wiki/src/viewer/api-pages.ts
packages/wiki/src/viewer/graph.ts
packages/wiki/src/viewer/snapshot.ts
packages/wiki/src/viewer/types.ts
```

That is FOURTEEN paths, and `git diff --name-status 9af40d05 HEAD -- packages src` classifies them as
THIRTEEN `M` plus ONE `A` (`packages/wiki/src/dimensions/wiki/topology-rows.ts`); zero `D`, zero `R`.
One further changed path is DECLARED OUTSIDE this restore set on purpose: `eslint-baseline.json`, a
lint baseline. It is not something production reads at runtime — restoring it would change no
behaviour — and the restore set below is exactly what the assignment named (`packages src`). A person
who also wants the lint gate at its pre-feature shape restores it separately and knows they are
restoring a check, not behaviour.

**CORRECTION AT HEAD (T13, F1).** This procedure was first measured at `7737967d` and its set said
ELEVEN `M` + ONE `A` (twelve paths). T12 (`fd13f104`) then changed TWO MORE production files —
`packages/wiki/src/compiler/link-repair.ts` and `packages/wiki/src/compiler/link-review.ts`, which now
call `topology.materialize()` after their writes — and the recorded set was never re-measured. Applying
the twelve-path version at HEAD therefore left those two files at their HEAD state against a
`PageTopologyEmitter` restored to the base, and `tsc --noEmit` failed. The failure and its repair were
BOTH observed on a scratch clone, in the foreground, at `897e387b`:

```
$ git checkout 9af40d05 -- <the ELEVEN M paths of the old set> && git rm -q …/topology-rows.ts
checkout exit 0, git rm exit 0
$ node node_modules/typescript/bin/tsc --noEmit
packages/wiki/src/compiler/link-repair.ts(505,20): error TS2339: Property 'materialize' does not exist on type 'PageTopologyEmitter'.
packages/wiki/src/compiler/link-review.ts(613,20): error TS2339: Property 'materialize' does not exist on type 'PageTopologyEmitter'.
tsc exit status: 2
$ git checkout 9af40d05 -- packages/wiki/src/compiler/link-repair.ts packages/wiki/src/compiler/link-review.ts
checkout exit 0
$ node node_modules/typescript/bin/tsc --noEmit
tsc exit status: 0
$ git diff --stat 9af40d05 -- packages src
(EMPTY)
$ git diff --name-status 9af40d05 -- packages src | wc -l
0
```

So the two missing paths were the ONLY difference: adding them alone made the same clone compile and
its production tree byte-identical to `9af40d05`.

**THE COMMAND, in the paste-able form that was MEASURED TO APPLY AT HEAD.** The single-list form the
assignment proposed — `git checkout 9af40d05 -- <all fourteen paths>` — **DOES NOT APPLY**, and that
measurement is why this record does not simply write it down: `git checkout` is all-or-nothing over
its pathspec list, and `topology-rows.ts` DOES NOT EXIST at `9af40d05`, so the whole command refuses
and restores NOTHING. Observed verbatim, in the scratch copy at `7737967d`:

```
$ git checkout 9af40d05 -- packages/wiki/src/compiler/link-anchoring.ts … packages/wiki/src/viewer/types.ts
error: pathspec 'packages/wiki/src/dimensions/wiki/topology-rows.ts' did not match any file(s) known to git
exit status 1
$ git status --short
?? node_modules
```

Nothing was restored by that run — the only `git status` line is the scratch copy's own symlinked
`node_modules`. The restore is therefore TWO statements, because a file ADDED by the feature is not
restored by a checkout, it is restored by its ABSENCE:

```bash
# 1. the THIRTEEN files the feature MODIFIED go back to 9af40d05, byte for byte
#    (re-measured at HEAD 897e387b; link-repair.ts and link-review.ts joined the set in fd13f104/T12)
git checkout 9af40d05 -- \
  packages/wiki/src/compiler/link-anchoring.ts \
  packages/wiki/src/compiler/link-repair.ts \
  packages/wiki/src/compiler/link-review.ts \
  packages/wiki/src/compiler/resolver.ts \
  packages/wiki/src/context/resolve-target.ts \
  packages/wiki/src/dimensions/wiki/topology-emission.ts \
  packages/wiki/src/dimensions/wiki/topology-projection.ts \
  packages/wiki/src/eval/graph-health.ts \
  packages/wiki/src/trust/page-apply.ts \
  packages/wiki/src/viewer/api-pages.ts \
  packages/wiki/src/viewer/graph.ts \
  packages/wiki/src/viewer/snapshot.ts \
  packages/wiki/src/viewer/types.ts

# 2. the ONE file the feature ADDED is deleted, because at 9af40d05 it does not exist
git rm -q packages/wiki/src/dimensions/wiki/topology-rows.ts
```

**PROVED AT HEAD, on a scratch clone, not asserted.** A fresh clone at `897e387b`
(`mktemp -d /tmp/t13-f1b-XXXXXX` → `git clone -q --no-tags --single-branch --branch
feature/wiki-topology-flip <worktree> <scratch>/repo`, `node_modules` SYMLINKED and never copied) was
put through exactly the two statements above, in the foreground, inside the copy:

```
$ node node_modules/typescript/bin/tsc --noEmit      # BASELINE, copy at 897e387b, before any revert
tsc exit status: 0
$ <statement 1, the thirteen paths>
checkout exit status: 0
$ <statement 2, git rm -q>
git rm exit status: 0
$ git diff --stat 9af40d05 -- packages src
(EMPTY — the production tree is byte-identical to 9af40d05)
$ git diff --name-status 9af40d05 -- packages src | wc -l
0
$ node node_modules/typescript/bin/tsc --noEmit      # AFTER the revert
tsc exit status: 0
```

So: baseline `0`, checkout `0`, `git rm` `0`, an EMPTY diff against `9af40d05`, and `tsc` `0` with the
production tree reconstructed at `9af40d05` — the revert COMPILES, with no diagnostic to report.

**WHAT THAT RESTORES, stated plainly.** Three production reads move, and all three are named:

1. **The graph's edge source goes back to the BODY PARSE.** `buildGraphData` stops taking a required
   positional edge list and reads `DefaultViewerPage.outgoingLinks` / `.danglingLinks` again, both
   assigned in `viewer/collect.ts` from `extractWikilinkSlugs(page.body)` / `extractWikilinkTargets`
   — measured at the base: `git show 9af40d05:packages/wiki/src/viewer/graph.ts` gives `outgoingLinks`
   at `:152` and `:201` (body-derived `outDegree`) and `danglingLinks` at `:134` and `:155`, and the
   reverted tree has no `unavailableGraphData` at all (`grep -c` → `0`). The projection-backed read
   `readWikiTopologyRows` loses its only production consumer with `viewer/snapshot.ts` restored, and
   the module itself is gone (`topology-rows.ts` deleted).
2. **The emitter's facts path goes back to ACCEPTING AN ABSOLUTE MEMBERSHIP.** At the base,
   `approvedLinks` returns a caller's whole set verbatim — `git show`
   `9af40d05:packages/wiki/src/dimensions/wiki/topology-emission.ts` `:843` `if (request.links !==
   undefined) return new Set(request.links);` — and `PageTopologyPageFacts.links`
   (`page-apply.ts:141`) / `PageTopologyIndexEntry.links` (`:233`) carry that absolute set again. That
   is S4's RED shape still present, which is exactly what "restore the previous state" means: the
   wrong shape becomes expressible again.
3. **THE MATERIALIZATION SEAM GOES AWAY WITH THE PORT MEMBER IT CALLS.** T11 and T12 made the compile
   seam, the repair stage and the review stage call `topology.materialize()`; restoring
   `trust/page-apply.ts`, `topology-emission.ts`, `resolver.ts`, `link-repair.ts` and
   `link-review.ts` together removes the member AND every call to it in one step. That "together" is
   the whole of F1: restoring four of those five files left `link-repair.ts(505,20)` and
   `link-review.ts(613,20)` naming a member the restored port does not have, which is why
   `tsc --noEmit` exited `2` until the two paths were added. Nothing downstream of the log depends on
   the seam: with it gone the derived tables simply stop being rebuilt, and `rebuildWikiPageLinks`
   remains callable exactly as PART 3 describes.

**HOW THE COPY IS MADE, and why a clone.** A copy WITHOUT `.git` cannot run a checkout, and a copied
`.git` FILE would point back at the real repository's `gitdir` — a `git checkout` run through that
could have moved the REAL index. So the isolation used is a clone, which is idle toward the source:

```
mktemp -d /tmp/t13-f1b-XXXXXX
git clone -q --no-tags --single-branch --branch feature/wiki-topology-flip \
  /home/urgosxd/.herdr/worktrees/llm-wiki-compiler/feature-wiki-topology-flip \
  <scratch>/repo                                        # exit 0
cd <scratch>/repo && git log --oneline -1               # 897e387b (the HEAD this procedure is valid at)
ln -s <worktree>/node_modules ./node_modules            # symlinked, never copied
```

The measurement taken this way at `7737967d` (eleven `M` + one `A`, `tsc` `0`, empty diff) is
SUPERSEDED by the one quoted above, which is the same procedure re-measured and re-proved at
`897e387b`; both ran in the FOREGROUND, INSIDE the copy, and neither wrote to the worktree. The
`7737967d` run is not repeated here because a proof of a procedure the tree has outgrown is the exact
defect F1 found.

**THE HONEST LIMIT, in one sentence.** Reverting PRODUCTION ALONE leaves the tests at HEAD asserting
the FLIPPED behaviour, and they will fail against the reverted code, so the tests follow the behaviour
and a full revert is production PLUS tests together. Measured rather than asserted: in the reverted
copy `test/dimensions/wiki-topology-rows.test.ts:46` still imports
`../../packages/wiki/src/dimensions/wiki/topology-rows.js` (the file step 2 deleted) and
`test/answer-citation-viewer-stack.test.ts:7` still imports `unavailableGraphData` (count `0` in the
reverted `graph.ts`). The full-revert form, for the record, is the same two steps over the whole
diff — `git checkout 9af40d05 -- $(git diff --diff-filter=M --name-only 9af40d05 HEAD)` plus
`git rm -q` of the TWELVE files the feature added outside this document
(`packages/wiki/src/dimensions/wiki/topology-rows.ts` and eleven new `test/` files, enumerated at HEAD
by `git diff --diff-filter=A --name-only 9af40d05 HEAD`, whose thirteen lines are this document plus
those twelve).

**PART 2 — WHETHER ANY STORED STATE CHANGED. IT DID NOT.**

- Migrations and schema, verbatim command and observed output:
  `git diff --name-only 9af40d05 HEAD -- db packages/wiki/src/dimensions/wiki/migration_wiki_page_links.sql packages/wiki/src/dimensions/wiki/migration_wiki_page_nodes.sql packages/wiki/src/dimensions/wiki/schema.sql`
  → **EMPTY** (exit 0). All three files exist at both ends (`git cat-file -e` on each → `present` at
  `9af40d05` and at `HEAD`), and there is no `db/` directory at the base at all. The data SHAPE did
  not move, so there is no migration to undo.
- Data writes, verbatim command:
  `git diff 9af40d05 HEAD -- packages | grep -nE "^\+.*(insert into|update |delete from)" | head -20`
  → **EMPTY**. Repeated case-insensitively (`-niE "^\+.*(insert into|update .* set|delete from)"`) →
  **EMPTY**. Widened once more to any added line mentioning one of those words at all
  (`git diff 9af40d05 HEAD -- packages | grep -niE "^\+.*\b(insert|delete|update)\b"`) → exactly TWO
  hits, both PROSE and neither a statement: the
  `rebuildWikiPageLinks` doc block's "The delete is safe because this projection is both tables' ONLY
  writer" and the same block's quotation of `migration_wiki_page_nodes.sql:83`'s
  `grant select, insert, update, delete on … to llmwiki_app`. Classification: **pre-existing-moving =
  none, new = none.**
- Therefore, stated in the record as S11 asks: **this feature migrates nothing, backfills nothing, and
  rewrites no stored row.** Nothing was found that would contradict it, so the stop condition did not
  fire.

**PART 3 — THE DERIVED STATE'S OWN RECOVERABILITY, its dividend and its hazard.**

1. **The transaction contract is the CALLER's, and the function says so.**
   `rebuildWikiPageLinks(store, tx: DatabaseHandle, stackId)` takes the transaction as a PARAMETER and
   never opens one; its doc block, verbatim: "The delete and the insert are one unit on `tx`, so a
   failure leaves the previous projection untouched and a commit moves both tables to exactly what the
   log states." WHEN THIS ENTRY WAS MEASURED (`7737967d`) the only callers were tests and fixtures —
   **no production caller** — and the reader side was already wired (`viewer/snapshot.ts:55` imports
   `readWikiTopologyRows`), so production READ a projection whose rebuild nothing invoked. **That half
   of the measurement is SUPERSEDED at `897e387b`:** T11 and T12 gave the projection a production
   caller, `topology.materialize()` on the compile, repair and review seams
   (`topology-emission.ts:503` → `materializeProjection` → `rebuildWikiPageLinks`), so production now
   both reads and rebuilds it. What this PART still establishes — and the only thing the restore
   depends on — is unchanged: `rebuildWikiPageLinks` takes its transaction as a PARAMETER, no CLI ships
   it, and the derived tables are reconstructible from the log through the harness seam below rather
   than through a command an operator runs.
   The fixture's `rebuild()` opens the transaction like this, verbatim
   (`test/fixtures/topology-window-suite.ts:299-301`):

   ```ts
     /** Rebuild BOTH projection tables from the log, on a tenant-bound transaction. */
     async function rebuild(): Promise<WikiTopologyProjection> {
       return await inScope((tx) => rebuildWikiPageLinks(createEventStore(db), tx, stackId));
     }
   ```

   and `inScope` is `inTenantScope` (`test/fixtures/wiki-case.ts:89`), which — as the production seam
   builds it — drops to the application role, binds the tenant with
   `select set_config('app.stack_id', …, true)` and runs the work inside
   `withPageBatchTransaction(handle, () => work(handle))`
   (`packages/wiki/src/dimensions/wiki/page-batch-transaction.ts:48`).
2. **What a failure mid-rebuild leaves behind.** INSIDE a transaction, nothing: the two deletes and
   the chunked inserts roll back together and the previous projection is untouched. OUTSIDE one, a
   TRUNCATED PROJECTION — both tables deleted for the stack with only the chunks that ran re-inserted,
   which is a projection that exists and is wrong, not a projection that is missing.
3. **Why the restore for this surface is a COMMAND and not a backup.** The log is the write model and
   the tables are its read model, so re-running `rebuildWikiPageLinks` on a tenant-bound transaction
   reconstructs both tables exactly from `public.graph_events`, and no stored snapshot need be kept.
4. **The dependency, stated and not glossed.** That command is only a restore while the LOG IS INTACT:
   a rebuild replaces the tables with what the log states, so over a truncated, lost or
   partially-rolled-back log the "restore" shrinks a correct projection to match a damaged source, and
   the delete makes the loss unrecoverable from that source. **The tables are therefore NEVER safe to
   truncate in general — only with the log intact** — and per S8 the agreement such a rebuild can be
   checked against is agreement, never sufficiency.

**CHECKED AND CLEANED.** The scratch copy was deleted in the same command that took the final checks
(`rm -rf /tmp/t8-revert-rhQUJb`, with the scratch path file `/tmp/t8-scratch-path.txt`), and
`git status --short` in the worktree shows ONLY `M odd/tasks/wiki-topology-flip.md`. No production
file, no test file, no fixture, no cache and no scratch path was left behind, and the revert never ran
against the real tree.

Not run, declared rather than implied: any test execution — the `tsc` pair above is the verification
this assignment named, and the focused suites' verdicts belong to the tasks that own those rules; the
full-suite gate (T10's, and it needs the Manager's agreed window); `pnpm run lint` (red at the base
with the inherited excesses L4's addendum names, and this task changed no source); the
`tsconfig.test.json` typecheck; and the engineering-record update (T9's).

T8 is marked done on the evidence above; `Commit: pending close-out`, and nothing was committed.

**L13** (T11, worker): THE FLIP HAS A WRITE SIDE. The compile seam now materializes the projection it
emits facts into, in the SAME transaction and AFTER the facts, and the fixture that used to do
production's job stops doing it. Serves **S3** (`For the wiki dimension the log is the write model and
the graph surface is derived state … written ONLY by topology-projection.ts`) and **S15** (`keep
working wherever a projection exists` — on a real Stack, that must be always).

**THE FINDING, verbatim from the independent verifier that confirmed it by demonstration.** With a
3-row wiki log and no rebuild call: `buildViewerSnapshot` returns `{"available":true,"nodes":[2
pages],"edges":[]}`. After an explicit `rebuildWikiPageLinks`: 1 edge. `grep -rn
"rebuildWikiPageLinks"` finds NO production caller — only `test/fixtures/*` and test files. The
compile seam (`packages/wiki/src/compiler/resolver.ts:904-910`) called `topology.reconcile({ pages })`
and then the per-page emissions, and NOTHING after that materialized the projection. Consequence:
after T3 the viewer graph, `graphSummary()` and `buildContextPack`'s `graph-neighbor` all degraded to
an empty graph in every real Stack. The witnesses could not see it because
`test/fixtures/wiki-flip-surfaces.ts` called the rebuild by hand — which is exactly why this task is
two changes and not one: the production gap, and the fixture that hid it.

**THE WIRING POINT, and why it was NOT in `resolver.ts` alone — the STOP that asked for a ruling.**
Part 1 (the RED) landed first and inside the granted surfaces; Part 2 could not, and the reason is
structural rather than stylistic, quoted with its anchors:

- `resolver.ts:886-897` — `resolveAndApplyLinks`'s entire parameter list is `root, env, changedSlugs,
  newSlugs, source?, sink?, remover?, transaction?, gate?, curatedStore?, topology?`. There is no
  database handle and no Stack id in that scope, so `rebuildWikiPageLinks(createEventStore(db), tx,
  stackId)` has nothing to be called WITH.
- `packages/wiki/src/trust/page-apply.ts:314-321` — the port's own contract: `the resolver depends on
  this module and the trust path must stay usable with no database at all. The row owner supplies the
  implementation (createPageTopologyEmitter, which holds the Stack and the handle), and nothing on
  this side learns where a fact is stored`.
- `packages/wiki/src/dimensions/wiki/page-source-seam.ts:436` — `The resolver receives it as a
  structural function type and never learns what a database is.`

So the seam could only reach the projector by importing `@repo/foundation/graph-events` and
`topology-projection.ts` INTO the compiler seam — contradicting both sentences and dragging the
foundation package into that seam's DTS graph — or by the port carrying the capability. The Lead's
ruling was **A**: the port. Restated as the reason, not as a preference: a row owner adds a WRITE
capability to the port; the compiler seam keeps knowing nothing about databases; wiring it into the
`PageBatchTransaction` instead (option C) would have rebuilt on every page batch — removal, repair,
review — burying the placement rule this task exists to establish. Surfaces extended by that ruling,
exactly: `packages/wiki/src/trust/page-apply.ts` and
`packages/wiki/src/dimensions/wiki/topology-emission.ts`.

**THE PORT CONTRACT, verbatim as it is now declared** (`page-apply.ts`, beside `PageTopologyMerge` and
`PageTopologyReconcile`):

```ts
export type PageTopologyMaterialize = () => Promise<void>;
```

and, on `PageTopologyEmitter`, beside `merge` and `reconcile`:

```ts
  /**
   * Materialize the projection this port's facts are derived from.
   *
   * Called AFTER the facts — reconciliation and every handed page — and INSIDE the same transaction,
   * so the derived tables and the log facts are one unit of work. …
   */
  readonly materialize: PageTopologyMaterialize;
```

REQUIRED, never optional, and the doc block states why: `An optional capability is an implementation
that silently omits the write side, which is the defect this capability exists to repair, one level
up`. It takes NO arguments, for the same reason `merge` and `reconcile` take none: the Stack, the
handle and the transaction are the IMPLEMENTATION's, and a caller that had to hand a handle in would be
the caller that knows what a database is. The placement sentence the Lead asked for is in that block:
`THE PROJECTION IS DERIVED FROM THE FACTS, so it is materialized AFTER they are appended and INSIDE the
same transaction: … there is therefore no window in which the log is ahead of what the read model
shows.` There is exactly ONE production implementer (`createPageTopologyEmitter`), so no other
implementer had to state anything; no test double implements the port anywhere in the tree (measured:
`grep -rn "PageTopologyEmitter = "` over `packages` and `test` returns only `: PageTopologyEmitter`
parameter and field declarations, every one of them fed by `createPageTopologyEmitter`).

**THE IMPLEMENTATION, and the ONE deviation from the ruling's literal wording.** The Lead's sentence
was `rebuildWikiPageLinks(scope.store, activePageBatchTransaction(), stackId)`. `scope.store` is
`createEventStore(db)` — the store the scope APPENDS through, built on the POOLED handle — and the fold
inside the rebuild reads through it. A pooled connection cannot see rows the ambient transaction has
not committed, so folding there rebuilds the projection from the log as it was BEFORE this run and
writes tables that lag by exactly one compile. So the implementation is
`rebuildWikiPageLinks(createEventStore(tx), tx, stackId)` — the store built ON the transaction, so the
fold reads what this unit of work stated, committed or pending. That is not an interpretation, it is
measured; mutation 1 below is the measurement. The emitted function, verbatim:

```ts
async function materializeProjection(stackId: string): Promise<void> {
  const tx = activePageBatchTransaction();
  if (tx === undefined) {
    throw new Error(
      "wiki topology materialization ran outside a page batch transaction — the projection would be " +
        "rebuilt from a log this unit of work has not committed, beside the facts it derives from",
    );
  }
  await rebuildWikiPageLinks(createEventStore(tx), tx, stackId);
}
```

NO AMBIENT TRANSACTION THROWS, and the error names the condition, matching the sibling seam in the same
file (`appendFacts`, which throws in the same shape for the same reason rather than opening a
transaction of its own). A materialize that quietly did nothing would be the silent zero this task
repairs, wearing a different mask.

NO GUARD, NO FLAG, NO OPTION, NO ENV VAR and no "facts were emitted" condition, in the code or beside
it; the doc block says so in one sentence and gives the reason the type demands: the rebuild is
delete-then-insert from the log, so it is idempotent, and rebuilding on EVERY compile is what makes a
previously stale projection self-heal — a condition would skip exactly the Stack this exists to repair.
The projector stays the SOLE writer (S3): the seam calls it, it does not write `wiki.page_links` or
`wiki.page_nodes` itself, and T4a's pin stays at 4 statements because a call site adds no statement to
the projector.

**THE CALL SITE.** `resolver.ts` runs, inside the one `transaction(...)`: `resolveLinkWrites`, then
`stateFactsAndMaterialize(topology, pages, facts)`, then the page writes. The sequence is a NAMED helper
rather than three statements at the call site for two reasons: the order IS the contract (reconciliation
first, because it states where the pages are and leaves every handed page to its own facts; the handed
pages' facts next; the projection last, because it is derived from them), and the function was at 39
code lines with the call inlined — the house `max-lines-per-function` ceiling is 39
(`eslint.config.mjs:278`, `skipComments: true`), so a future reflow would have tripped it. The helper's
body is `reconcile`, then the loop, then `materialize()` — nothing else.

**PART 3 — THE FIXTURE STOPS DOING PRODUCTION'S JOB.** `test/fixtures/wiki-flip-surfaces.ts`'s
`stageFlipCorpus` no longer calls `rebuildWikiPageLinks`. It stages the corpus, writes every page's row
through `createPageWriteSink`, and runs `resolveAndApplyLinks` with `createPageTopologyEmitter` and a
tenant-bound batch — the production path and nothing else. The hand rebuild is not kept "for one suite":
every suite that stages through this function (T6a, T6b, T6c, and the new file) now exercises the
production materialization, and mutation 2 below is the proof that they lose their projection the
moment production stops materializing. `stageOrphanedTargetState` is unchanged and still works (it
stages through `stageFlipCorpus`, then removes a page row with `deleteStoredPage`), which the ghost
witness re-asserts.

**ACCEPTANCE — the numbers are byte-identical to L9's, and that equality IS the proof.** Measured by
diff, not by eye: a clone of this branch at `86f64583` (the commit BEFORE this task, i.e. the fixture's
hand rebuild still doing the work) and this tree were both run over the three flip suites and their
`[`-prefixed output compared. `diff` of the two sorted captures (the `[test-database]` container line
excluded, since its name and port differ per run and are never asserted) → **EMPTY**. Verbatim from the
run, the six lines L8 records for T6a/T6b plus the agreement line:

```
[BODIES] edges 3 nodes 5 ghosts 1
[FOLD] edges 2 nodes 3
[TABLES] edges 2 nodes 3
[POPULATION CORPUS-1 PRE-FLIP BODIES] edges 4 nodes 4 excluded edges 0 excluded nodes 1
[POPULATION CORPUS-1 LOG FOLD] edges 2 nodes 3 excluded edges 0 excluded nodes 0
[POPULATION CORPUS-2 PRE-FLIP BODIES] edges 25 nodes 22 excluded edges 0 excluded nodes 0
[POPULATION CORPUS-2 LOG FOLD] edges 19 nodes 20 excluded edges 0 excluded nodes 0
[NARROWING CORPUS-2 RHS TARGETS] edges removed 2 ["concepts/page-04 -> concepts/retired-handbook","concepts/page-13 -> concepts/retired-appendix"] -> narrowed edges 23 | membership ["page-01",…,"page-20"] | rule index-membership.ts isIndexMember (title non-empty, orphaned !== true), applied to the TARGET of a resolved mention only — a source id is NEVER narrowed (S7)
[RAW CORPUS-2] bodies_not_in_log edges 4 nodes 2 ["concepts/page-02 -> concepts/ghost-alpha","concepts/page-05 -> concepts/ghost-beta","concepts/page-07 -> concepts/ghost-gamma","concepts/page-17 -> concepts/ghost-delta","concepts/retired-appendix","concepts/retired-handbook"] | log_not_in_bodies edges 0 nodes 0 []
[NUMBER CORPUS-1 EDGES] bodies_not_in_log edges 0 nodes 0 [] | log_not_in_bodies edges 0 nodes 0 []
[NUMBER CORPUS-2 EDGES] bodies_not_in_log edges 0 nodes 0 [] | log_not_in_bodies edges 0 nodes 0 []
[NODE RESIDUAL CORPUS-2] bodies_not_in_log edges 0 nodes 2 ["concepts/retired-appendix","concepts/retired-handbook"] | log_not_in_bodies edges 0 nodes 0 []
[AGREEMENT, not sufficiency] fold vs tables: {"edges":2,"nodes":3,"same":true}
```

`[TABLES] edges 2 nodes 3` and `[AGREEMENT … "same":true` are the acceptance in one line each: the
TABLES surface is now written by PRODUCTION, and it equals the fold, over the same population, with the
same number. `P_stack` is unchanged (`[P_stack TABLES] edges 2 nodes 3 excluded edges 0 excluded nodes
0 named none`).

**THE COST, as a number** (the Lead's third condition). On the cost corpus's shape — 200 pages, one
link each, 399 log facts — measured on a statement-counting handle around `rebuildWikiPageLinks`, on a
probe OUTSIDE the worktree (removed after the run; the repository gained no file for it):

```
{ "corpus": "200 pages, one link each", "logFacts": 399, "pageLinksRows": 199, "pageNodesRows": 200,
  "rebuildStatements": 5, "rebuildCurrentEdges": 199, "rebuildCurrentNodes": 200 }
```

So each compile pays **5 statements** — 1 log fold (`select … seq > 0 order by seq`), 2 deletes (one per
table) and 2 chunked inserts (199 edge rows and 200 node rows, each under `INSERT_CHUNK = 200`) — and
**399 rows written** (199 + 200), i.e. the whole Stack's derived state is rewritten on every compile.
That is the price of the self-healing rule, stated rather than smoothed. The probe is not a test: the
cost suite's own counter cannot see this work, because `timeSelection` counts only `handle.execute` and
everything the rebuild issues goes through the transaction handle (L6's addendum, same blind spot), and
`test/topology-cost-bound.test.ts` is outside this task's surfaces — so the number above comes from a
counting handle of the same kind, wrapping the pooled handle, which is exactly what the rebuild's
statements reach when it is called directly. Scaled with the log and the tables, not with the page set:
the arithmetic in `rebuildWikiPageLinks` is `1 + 2 + ceil(edges/200) + ceil(nodes/200)` statements.

**MUTATION 1 — the fold MUST read the ambient transaction.** On a scratch copy of the worktree
(`mktemp -d /tmp/t11-mutation-XXXXXX`, `rsync` minus `.git`/`node_modules`/`dist`/`.turbo`, `node_modules`
SYMLINKED), `materialize` was changed to the ruling's literal `scope.store` form —
`rebuildWikiPageLinks(createEventStore(db), activePageBatchTransaction()!, stackId)` — and the new file
run there: `Test Files 1 failed (1)`, `Tests 1 failed (1)`, verbatim
`AssertionError: the seam materialized the projection it emitted facts into: a current row for every
edge the log states: expected 0 to be greater than 0`. The pooled fold sees nothing this transaction
wrote, so the tables lag by one compile — with no error and no red anywhere else.

**MUTATION 2 — the fixture can no longer hide a missing materialization.** The copy's
`topology-emission.ts` was restored from the worktree (`cmp` clean, `restored byte-exactly`), then the
`await topology.materialize();` line was DELETED from the copy's `resolver.ts` and the four-file command
run there: `Test Files 3 failed | 1 passed (4)`, `Tests 6 failed | 9 passed (15)`, with the printed
population moving in the same run — `[TABLES] edges 0 nodes 0` and
`[AGREEMENT, not sufficiency] fold vs tables: {"edges":2,"nodes":3,"same":false}` — and these failures:

```
AssertionError: TABLES holds edges: expected 0 to be greater than 0
AssertionError: AGREEMENT (materialization is faithful), never SUFFICIENCY of the log: expected … to deeply equal { edges: [], nodes: [] }
AssertionError: the ghost is the PROJECTION's target: the edge page_links still holds: expected [] to deeply equal [ 'concepts/beta-topic' ]
AssertionError: the wikilink the pages' bodies state is the one edge the projection holds: expected [] to deeply equal [ [ 'concepts/alpha', …(1) ] ]
AssertionError: the reason was there to be dropped, so this case cannot pass by never annotating: expected false to be true // Object.is equality
AssertionError: the seam materialized the projection it emitted facts into: a current row for every edge the log states: expected 0 to be greater than 0
```

Three of the four files fail and the FOURTH (`test/topology-flip-divergence.test.ts`) stays green — and
that is information, not luck: T6b compares the log FOLD against the pre-flip bodies and never reads the
tables, so it could not have caught this defect, which is the reason the new file exists.

Both copies were removed and the real tree's five files hashed before the mutations and after the last
restore, identical in both readings (`sha256sum -c` → five `OK` lines, then `rm -rf` of the copy and of
this task's `/tmp` files; `ls -d /tmp/t11-*` → no such path).

**TEST-FIRST, what was actually observed.** `test/wiki-topology-materialized-by-production.test.ts` (new,
81 lines, 1 case of 37 code lines — measured, under the house 39) stages T6a's corpus through the
PRODUCTION seam only and asserts two
things: at least one CURRENT `wiki.page_links` row for the Stack, and a `buildViewerSnapshot` graph with
at least one edge. Both are `> 0` and never exact, because the exact population is T6a's and T6b's claim;
what this file owns is whether the materialization HAPPENS. RED, before the wiring, both halves observed
in one run each:

```
AssertionError: the seam materialized the projection it emitted facts into: a current row for every
edge the log states: expected 0 to be greater than 0          (rows observed: 0)
AssertionError: and the edge the log states is the edge the graph serves, with no fixture between
them: expected 0 to be greater than 0                          (edges observed: 0, graph available: true)
```

The second was observed by softening the first assertion for one run and restoring it immediately (the
file is byte-identical to the one that is green now); `available: true` with zero edges IS the finding,
since that is a viewer claiming a graph it cannot fill.

**CHECKS ACTUALLY RUN, exact commands and observed results.**

- `node node_modules/vitest/vitest.mjs run test/wiki-topology-materialized-by-production.test.ts` (RED,
  before the wiring) → exit 1, `Test Files 1 failed (1)`, `Tests 1 failed (1)`, quoted above. (GREEN,
  after: exit 0, `Test Files 1 passed (1)`, `Tests 1 passed (1)`.)
- `node node_modules/vitest/vitest.mjs run test/wiki-topology-materialized-by-production.test.ts
  test/topology-flip-surfaces.test.ts test/topology-flip-divergence.test.ts
  test/topology-flip-witnesses.test.ts` → exit 0, `Test Files 4 passed (4)`, `Tests 15 passed (15)`
  (1 + 6 + 5 + 3), every printed line byte-identical to L8/L9's (diff against `86f64583`: empty).
- `node node_modules/vitest/vitest.mjs run test/topology-reconcile.test.ts test/topology-projection.test.ts
  test/topology-projection-diff.test.ts test/topology-node-diff.test.ts test/genesis-emission.test.ts
  test/resolver-emission.test.ts test/index-membership-f12.test.ts test/topology-cost-bound.test.ts
  test/dimensions/wiki-projection-sole-writer.test.ts` → exit 0, `Test Files 9 passed (9)`,
  `Tests 63 passed (63)`. The cost numbers are the record's, UNCHANGED: `emitting run: 399 fact(s)`
  stated, `in-sync pass: 1 statement(s), 0 fact(s) emitted`, `200 pages, log 399 rows`,
  `generation-typed pass: 1 statement(s), 1 fact(s) emitted`, `generation-dropped pass: 1 statement(s),
  1 fact(s) emitted`, `settled pass after both: 0 fact(s)`. Neither moved, and the reason is structural:
  the rebuild runs on the TRANSACTION handle, and this suite's counter only sees `handle.execute` —
  the same blind spot L6's addendum records. So `1 statement(s)` remains a count of what the handle saw
  and NOT a bound, and the rebuild's real 5 statements are reported above rather than hidden behind it.
  The sole-writer pin is green, so the projector still holds exactly 4 write statements: a call site
  adds none.
- COVERAGE OF THE SUITES THE NAMED LIST MISSES, run because the PORT's interface gained a required
  member and every emitter consumer is downstream of it: `node node_modules/vitest/vitest.mjs run
  test/concept-merged-emission.test.ts test/markdown-byte-identity.test.ts
  test/resolver-dollar-patterns.test.ts test/compile-marker-ordering.test.ts test/compiler/link-gate.test.ts
  test/compiler/link-review.test.ts test/compiler/link-review-candidates.test.ts` → exit 0,
  `Test Files 7 passed (7)`, `Tests 36 passed (36)`.
- `node node_modules/typescript/bin/tsc --noEmit` → exit 0, no diagnostics. Scope note unchanged from
  L3-L12: the root `tsconfig.json` EXCLUDES `**/*.test.ts`, so the fixture is covered and the new test
  file is not.
- `node_modules/.bin/eslint` over the five files this task edited → exit 0, NO OUTPUT: no
  `max-lines-per-function` (limit 39, skipped comments) and no unused import. `resolveAndApplyLinks` is
  28 code lines after the extraction; `stateFactsAndMaterialize` is 9 (3 statements);
  `materializeProjection` is 6 statements; `createPageTopologyEmitter`'s `Object.assign` argument gained
  one line.
- `./node_modules/.bin/fallow --root . audit --gate new-only` → exit 0, `✓ No issues in 38 changed
  files`.
- `git status --short` → exactly the six granted paths: `M packages/wiki/src/compiler/resolver.ts`,
  `M packages/wiki/src/dimensions/wiki/topology-emission.ts`, `M packages/wiki/src/trust/page-apply.ts`,
  `M test/fixtures/wiki-flip-surfaces.ts`, `?? test/wiki-topology-materialized-by-production.test.ts`,
  `M odd/tasks/wiki-topology-flip.md`. No scratch path, cache or temporary directory remains in the
  worktree; every corpus root is `mkdtemp` under the system temp directory and `useWikiCase`'s teardown
  removes it per case.

PRESERVE, one assertion per touched behaviour that had one: the file-mode re-pins are untouched and
still green (T6c's suite is in the 15 above, and the emission suites in the 63), so the ABSENCE (a
Stack-less run serves no graph and derives none from bodies) is still witnessed beside the PRESENCE T6c
asserts; `stageOrphanedTargetState` still stages-then-removes and the ghost witness still passes; the
no-port branch of `resolveAndApplyLinks` is unchanged and its suites are green; `pStackOf`,
`countLineOf`, `captureSurfaces` and `retiredPageIdsOf` keep their shapes and every T6a/T6b number is
byte-identical.

Not run, declared rather than implied: the full-suite gate (T10's, and it needs the Manager's agreed
window); the engineering-record update (T9's — `docs/wiki-event-sourced-topology.md` does not yet say
that the seam materializes, and S12 owes it in the change that changes the behaviour, which is this
one); `pnpm run lint` (red at the base with the ten inherited excesses L4's addendum names — the two
files edited here are clean under `eslint`, measured above); and the `tsconfig.test.json` typecheck
(reported in L3/L4 as carrying a pre-existing repo-wide baseline).

Reversibility (S11 context, T8's row): the change alters what production WRITES, not the schema — the
two derived tables and their migrations are untouched, and no stored row, counter or migration is
rewritten by it. Restoring the previous behaviour is `git checkout 86f64583 --
packages/wiki/src/compiler/resolver.ts packages/wiki/src/trust/page-apply.ts
packages/wiki/src/dimensions/wiki/topology-emission.ts test/fixtures/wiki-flip-surfaces.ts` plus
deleting the new test file; the derived tables need no restore, because the projector reconstructs them
from the log on the next compile (and, before the next compile, they hold exactly what the last
materialization folded — the same rows the hand rebuild used to write).

T12 — THE MATERIALIZATION FOLLOWS THE RESOLUTION, AND THE COMPILE HAS THREE STAGES. T11's seam-level
materialization fires only where `resolveAndApplyLinks` runs with its batch transaction, while
`compiler/link-repair.ts:501-514` (`stateRepairs`, called at `:490` on the ambient batch) and
`compiler/link-review.ts:586-608` (`writeAndState`, called at `:535`) append wiki facts and never
materialize. `finalizeWiki` runs resolution → repair → review (`compiler/index.ts:2023`, `:2032`, and
`:2052` inside the `!regenerateOnly` guard), so a compile that REPAIRS or REVIEWS leaves the served
graph missing exactly those edges until the next compile that resolves at least one page. THIS ROW IS
THE FIX, and it is not implemented here: first DEMONSTRATE it on a Stack-backed fixture (a compile
whose repair — or review — stage appends an edge the log holds and `wiki.page_links` does not), then
close it with ONE materialization at the END of the compile's stage sequence rather than one per
stage, joining the transaction that stage sequence already holds, and say which one that is. The
demonstration comes first because a fix for an unmeasured gap is a guess: the assertion that must go
RED before the fix is `wiki.page_links` missing a row the log states, over a staged repair.

T11 is marked done on the evidence above; `Commit: pending close-out`, and nothing was committed.

**L13 addendum (T11, after independent verification: PASS — no blocker).** The verifier confirmed the
write side, confirmed the cost INDEPENDENTLY at **5 statements and 399 rows**, and left two probes plus
one advisory. Both probes are now durable repository cases; the advisory is NOT absorbed as a footnote —
it becomes **T12**, a row of its own.

THE TWO PROBES, ported from the verifier's scratch copies
(`/tmp/t11-verify-cPxeI3/test/t11-probe-throw.test.ts`, `t11-probe-cost.test.ts`, still present when this
addendum was written) and adapted to the rigs their siblings already use:

- **`test/wiki-topology-materialize-requires-batch.test.ts`** (54 lines, 1 case of 11 code lines). Asserts
  the premise — `activePageBatchTransaction()` is `undefined` in the case's scope — builds the PRODUCTION
  port with `createPageTopologyEmitter({} as never, "<uuid>")` (no connection, so the case needs no
  database at all), and asserts
  `await expect(emitter.materialize()).rejects.toThrow("wiki topology materialization ran outside a page
  batch transaction")`. The message is asserted as a SUBSTRING: the first clause is the condition, and the
  rest is an explanation a later writer may sharpen without turning the case into a copy of a sentence.
  It BITES, measured on a scratch copy (`mktemp -d /tmp/t11-probe-mut-XXXXXX`, `rsync` minus
  `.git`/`node_modules`/`dist`/`.turbo`, `node_modules` symlinked) with the guard turned into
  `if (tx === undefined) return;` — `Test Files 1 failed (1)`, `Tests 1 failed (1)`, verbatim
  `AssertionError: promise resolved "undefined" instead of rejecting`. A materialize that SKIPS is
  exactly the silent zero this task repairs, so the case that forbids it must be able to see it; the
  copy was removed in the same command that printed the failure.
- **`test/wiki-topology-materialize-cost.test.ts`** (157 lines, 1 case of 13 code lines, beside two
  arrange helpers of 12 and 11). Stages 200
  one-link pages through the PRODUCTION seam, asserts the premise (`399` facts in the log), then calls
  `rebuildWikiPageLinks` on a COUNTING handle that wraps the very tenant-bound transaction the rebuild
  issues through — the counter the sibling suite cannot use, since its own sits on the pooled handle and
  is blind to work inside `db.transaction` (L6's addendum) — and asserts `statements === 5` and
  `projection.links.length + projection.nodeRows.length === 399`. No clock, no `console.log`: the
  numbers are asserted, in the header's own arithmetic (`1 + 2 + ceil(edges/200) + ceil(nodes/200)`).
  The first draft of this file carried its own `beforeEach`/`afterEach`/`afterAll` and batch helpers and
  the gate reported `✗ 86 lines (0.0%) duplicated across 3 files` against
  `test/concept-merged-emission.test.ts` and `test/topology-cost-bound.test.ts`; it was rewritten onto
  the sibling rig (`useWikiCase`, `inTenantScope`) instead of being allowed to stand as a third copy of
  the same scaffolding, and the gate now reports `✓ No issues in 40 changed files`.

THE ADVISORY, recorded with its measured consequence rather than as a caveat: **the materialization is
guaranteed only on `resolveAndApplyLinks`' batch branch.** Three measured facts fix its reach.

1. `resolveAndApplyLinks` has TWO branches. The batch branch (`sink`, `topology` and `transaction` all
   present) is where `materialize()` runs — and it is the branch every production caller takes, because
   `resolvePageSeams` supplies all three from one bundle (`page-source-seam.ts`), which is why
   `okf-refresh.ts:53-55` is covered too. The OTHER branch — a port without a transaction — wraps the
   sink with `emittingSink` and emits per page; it does not materialize, and no production shape reaches
   it.
2. `compiler/link-repair.ts:501-514` (`stateRepairs`, invoked at `:490` on the ambient batch) and
   `compiler/link-review.ts:586-608` (`writeAndState`, invoked at `:535`) append wiki facts through the
   same port and never materialize. Both are legitimate emitters under S3: they state facts, and the
   projector is not theirs to call.
3. `finalizeWiki` runs the three stages in order: resolution `compiler/index.ts:2023`, repair `:2032`,
   review `:2052` (inside the `!regenerateOnly` guard) — all inside `if (allChangedSlugs.length > 0)`, so
   a compile that resolves nothing runs none of them and changes nothing either way.

So the consequence, in both halves and without softening: a compile that REPAIRS or REVIEWS pages leaves
the SERVED graph missing exactly the edges those stages just stated — bounded, because the next compile
that resolves at least one page materializes the whole projection idempotently (a full delete-then-insert
from the log, so the missing rows are not merely added, they are recomputed), and UNBOUNDED in wall-clock
time if no further compile ever runs, in which case the tables stay behind the log indefinitely. Composed
honestly with the baseline: this is strictly better than the state T11 repaired, where NOTHING was ever
materialized and every real Stack served an empty graph forever; it is a freshness regression against the
PRE-FLIP graph for repaired and reviewed edges only, and for those edges alone.

T12 owns the closure and does not implement it here, because a fix for an unmeasured gap is a guess:
first demonstrate the gap on a Stack-backed fixture (a repair — or review — stage that appends an edge
the log holds and `wiki.page_links` does not, which is the assertion that must go RED), then materialize
ONCE at the END of the compile's stage sequence instead of once per stage, joining the transaction that
sequence already holds, and name which transaction that is. The row is `pending`; nothing about it is
claimed here.

CHECKS RUN FOR THIS ADDENDUM, exact commands and observed results.

- `node node_modules/vitest/vitest.mjs run test/wiki-topology-materialize-requires-batch.test.ts
  test/wiki-topology-materialize-cost.test.ts` → exit 0, `Test Files 2 passed (2)`, `Tests 2 passed (2)`,
  with the cost case's own line `✓ costs 5 statements and 399 rows to materialize the projection of a
  200-page, 399-fact log  394ms` (the duration is printed by the runner, never asserted).
- the four flip suites: `node node_modules/vitest/vitest.mjs run
  test/wiki-topology-materialized-by-production.test.ts test/topology-flip-surfaces.test.ts
  test/topology-flip-divergence.test.ts test/topology-flip-witnesses.test.ts` → exit 0,
  `Test Files 4 passed (4)`, `Tests 15 passed (15)`.
- the nine emission/projection suites: `node node_modules/vitest/vitest.mjs run
  test/topology-reconcile.test.ts test/topology-projection.test.ts test/topology-projection-diff.test.ts
  test/topology-node-diff.test.ts test/genesis-emission.test.ts test/resolver-emission.test.ts
  test/index-membership-f12.test.ts test/topology-cost-bound.test.ts
  test/dimensions/wiki-projection-sole-writer.test.ts` → exit 0, `Test Files 9 passed (9)`,
  `Tests 63 passed (63)`, and the cost numbers unchanged: `emitting run: 399 fact(s) stated`,
  `in-sync pass: 1 statement(s), 0 fact(s) emitted`, `200 pages, log 399 rows`.
- `node node_modules/typescript/bin/tsc --noEmit` → exit 0, no diagnostics. `node_modules/.bin/eslint`
  over the two new files → exit 0, no output, and the same rule at the house limit
  (`--rule '{"max-lines-per-function":["error",{"max":39,"skipComments":true,"skipBlankLines":true}]}'`)
  → exit 0: case sizes 11 and 13 code lines, helpers 12, 11, 10, 3, all under 39.
- `./node_modules/.bin/fallow --root . audit --gate new-only` → exit 0, `✓ No issues in 40 changed
  files` (after the duplication above was cleared).
- `git status --short` → exactly the eight granted paths: the six of T11 (`M resolver.ts`,
  `M topology-emission.ts`, `M page-apply.ts`, `M test/fixtures/wiki-flip-surfaces.ts`,
  `?? test/wiki-topology-materialized-by-production.test.ts`, `M this document`) plus the two new probes
  (`?? test/wiki-topology-materialize-cost.test.ts`,
  `?? test/wiki-topology-materialize-requires-batch.test.ts`). No scratch path remains: the two
  `/tmp/t11-…` copies created for the addendum's mutations were removed in the commands that used them.

The T11 row stays `done` on the evidence above; T12 is `pending`, `Commit: pending close-out` on both,
and nothing was committed.
**L14** (T12, worker): THE DERIVATION NOW FOLLOWS THE REPAIR AND THE REVIEW TOO. Both stages
materialize the projection inside the SAME batch that states their facts, so no compile leaves the log
ahead of what this Stack's read model shows. Serves **S3** (`wiki.page_nodes` / `wiki.page_links` are
derived state written ONLY by the projector — nothing may state a fact and leave the derivation
behind) and **S15** (`keep working wherever a projection exists` — after a compile that repaired or
reviewed something, the served graph must hold it).

**PART 1 — THE GAP DEMONSTRATED BEFORE IT WAS CLOSED.** `test/wiki-topology-repair-materializes.test.ts`
(new, 216 lines, 2 cases) stages a corpus through the PRODUCTION seam the sibling flip suites use (the
production sink, `resolveAndApplyLinks`, `createPageTopologyEmitter` — no fixture-side rebuild anywhere
in the file), then runs the stage `finalizeWiki` calls at `index.ts:2032` / `:2052`: `repairAndApplyLinks`
and `reviewEarlierPages`, with the seams the compile supplies them. The repaired edge is one only a
repair can state: `deployment` cites `[[Argo CD]]`, which is neither an existing slug nor a page title,
so resolution states nothing for it — asserted as a PREMISE before the stage runs, so the case cannot
pass by some earlier stage having stated the edge. RED, observed before any production change:

```
AssertionError: and the derivation followed the fact: a current row with no explicit rebuild anywhere: expected [] to include 'concepts/deployment -> concepts/argo-…'
```

i.e. `wiki.page_links` was EMPTY for the Stack (`expected [] to include …`) while the log held the edge
— the gap, over a real corpus, with no rebuild call in the file. The REPAIR arm and the REVIEW arm are
both asserted after the fix.

**THE REVIEW ARM'S PREMISE, measured rather than assumed.** The first draft of the review case put the
mention in the body during staging, and it failed its own premise:
`expected [ Array(1) ] to not include 'concepts/caching -> concepts/vector-db'` — the RESOLUTION seam
resolves an inbound mention of a changed page itself ("Resolved links in 1 page(s)"), so the review found
nothing to add. The case now writes the mentioning body through the PRODUCTION sink AFTER the resolution
seam, which writes a page and states no fact, so the review is the only stage of that case that can state
anything. That is also the production shape the stage documents: `The pages it edits are ones the run
never handed the resolver`.

**THE SHAPE — (b), and (a) was MEASURED impossible, with its anchors.** (a) was "one materialization at
the end of the compile's stage sequence, joined to the SAME transaction as the last stage that appended
facts", and its condition was that `finalizeWiki` can reach a handle and a Stack id AND join the last
stage's batch. The first half holds: `finalizeWiki` (`index.ts:2019-2057`) holds `seams.topologyEmission`
(the port, whose `materialize()` takes no arguments precisely so the Stack, the handle and the
transaction stay the implementation's) and `seams.transaction`, both from the ONE bundle
`resolvePageSeams` built (`page-source-seam.ts:533`), so no second backend resolution is needed. The
second half does not: each stage opens and closes its OWN batch — `link-repair.ts:484`,
`link-review.ts:593`, and resolution's in `resolver.ts` — and `seams.transaction` is
`createPageBatchTransaction` (`page-source-seam.ts:621`), which ALWAYS opens a NEW
`handle.transaction` and binds the tenant in it; it never joins an ambient one. A `finalizeWiki` call
would therefore be a SECOND unit of work after the last stage committed, i.e. exactly the window
`T11` closed (`there is therefore no window in which the log is ahead of what the read model shows`).
Reaching the stage's batch from there would mean merging the stages' transactions, which changes failure
semantics the task did not ask for. So the shape is (b): `await topology.materialize()` at the end of
`repairAndApplyLinks`' transaction (after `stateRepairs`, `link-repair.ts:505`) and at the end of
`writeAndState`'s transaction (after the facts loop, `link-review.ts:613`). Both are the SAME port the
resolution seam uses (`PageTopologyEmitter.materialize`), no second call site outside it, no flag, no
env var, no "facts were emitted" guard — the rebuild is delete-then-insert from the log, so it is
idempotent and rebuilding unconditionally is what lets a stale projection heal.

`packages/wiki/src/compiler/index.ts` was granted and needed NOTHING: under (b) every fact-appending
stage owns its derivation, so there is no compile-level call to place. Stated rather than passed over.

**THE COST, measured on the 399-fact corpus, and it is the price (b) charges.** A probe in a scratch
copy of the worktree (`mktemp -d /tmp/t12-cost-XXXXXX`, `rsync` minus `.git`/`node_modules`/`dist`/
`.turbo`, `node_modules` symlinked, removed after the run; the repository gained no file for it) staged
200 one-link pages through the production seam and then ran `repairAndApplyLinks` on a counting batch
that wraps the ambient transaction the fold reads. Verbatim:

```
[PROBE] repair stage: statements 5 rows 399 facts 399 edges 199 nodes 200
```

So ONE stage's materialization is the same 5 statements and 399 rows T11 measured, and a compile that
resolves, repairs and reviews now pays **THREE folds — 15 statements, 1197 rows** — where T12's extra is
two folds: **+10 statements and +798 rows**, on a log that did not change. The single-transaction
property is what that buys: the facts and the derived rows commit or roll back together at every stage,
so there is no instant, not even a crash-bounded one, in which the log is ahead of `wiki.page_links`.
The Lead's premise `a compile that appends nothing pays one cheap fold` is FALSE under this shape and is
recorded as measured: the repair stage opens its batch whenever a port and a transaction are supplied,
so a row-mode compile with nothing to repair pays TWO folds (resolution's and repair's). Suppressing
that would need the "only if facts were emitted" guard the task forbids, so it is not suppressed.

**COUNTS.** The four flip suites plus this task's file:
`test/wiki-topology-repair-materializes.test.ts test/wiki-topology-materialized-by-production.test.ts
test/topology-flip-surfaces.test.ts test/topology-flip-divergence.test.ts
test/topology-flip-witnesses.test.ts` → exit 0, `Test Files 5 passed (5)`, `Tests 17 passed (17)`
(2 + 1 + 6 + 5 + 3), and every printed population is the record's, BY DIFF rather than by eye: the three
suites that print them were run on a `git archive 86f64583` copy (node_modules symlinked) and on this
tree, their `[`-prefixed lines sorted and compared with the `[test-database]` line excluded (its container
name and port differ per run and are never asserted) → **DIFF EMPTY**, `Test Files 3 passed (3)`,
`Tests 14 passed (14)` on both sides. The lines this run printed verbatim:

```
[BODIES] edges 3 nodes 5 ghosts 1
[FOLD] edges 2 nodes 3
[TABLES] edges 2 nodes 3
[POPULATION CORPUS-1 PRE-FLIP BODIES] edges 4 nodes 4 excluded edges 0 excluded nodes 1
[POPULATION CORPUS-1 LOG FOLD] edges 2 nodes 3 excluded edges 0 excluded nodes 0
[POPULATION CORPUS-2 PRE-FLIP BODIES] edges 25 nodes 22 excluded edges 0 excluded nodes 0
[POPULATION CORPUS-2 LOG FOLD] edges 19 nodes 20 excluded edges 0 excluded nodes 0
[NARROWING CORPUS-1 RHS TARGETS] edges removed 1 [...] -> narrowed edges 3
[NARROWING CORPUS-2 RHS TARGETS] edges removed 2 [...] -> narrowed edges 23
[RAW CORPUS-1] bodies_not_in_log edges 1 nodes 1 [...] | log_not_in_bodies edges 0 nodes 0 []
[RAW CORPUS-2] bodies_not_in_log edges 4 nodes 2 [...] | log_not_in_bodies edges 0 nodes 0 []
[NUMBER CORPUS-1 EDGES] bodies_not_in_log edges 0 nodes 0 [] | log_not_in_bodies edges 0 nodes 0 []
[NUMBER CORPUS-2 EDGES] bodies_not_in_log edges 0 nodes 0 [] | log_not_in_bodies edges 0 nodes 0 []
[NODE RESIDUAL CORPUS-1] bodies_not_in_log edges 0 nodes 1 ["concepts/retired-note"] | ...
[NODE RESIDUAL CORPUS-2] bodies_not_in_log edges 0 nodes 2 ["concepts/retired-appendix",...] | ...
[P_stack TABLES] edges 2 nodes 3 excluded edges 0 excluded nodes 0 named none
[AGREEMENT, not sufficiency] fold vs tables: {"edges":2,"nodes":3,"same":true}
```

The compile suites: `node node_modules/vitest/vitest.mjs run test/compiler/ test/compile-*.test.ts` →
exit 0, `Test Files 64 passed (64)`, `Tests 271 passed (271)` (30 files under `test/compiler/` and 34
`test/compile-*.test.ts`, i.e. every compile stage, the link gate, the review, the curated overlay and
the write backends). The named extras plus T11's two probes:
`test/topology-cost-bound.test.ts test/genesis-emission.test.ts test/resolver-emission.test.ts
test/dimensions/wiki-projection-sole-writer.test.ts test/wiki-topology-materialize-cost.test.ts
test/wiki-topology-materialize-requires-batch.test.ts` → exit 0, `Test Files 6 passed (6)`,
`Tests 33 passed (33)`, and every cost number is UNCHANGED and unmoved:
`emitting run: 399 fact(s) stated`, `in-sync pass: 1 statement(s), 0 fact(s) emitted`,
`200 pages, log 399 rows`, `generation-typed pass: 1 statement(s), 1 fact(s) emitted`,
`generation-dropped pass: 1 statement(s), 1 fact(s) emitted`, `settled pass after both: 0 fact(s)`,
`✓ costs 5 statements and 399 rows to materialize the projection of a 200-page, 399-fact log`. They did
not move because that suite's counter sits on the POOLED handle and only sees `handle.execute`, while
both new folds issue on the transaction handle — the blind spot L6's addendum and L13 record, which is
why the real number is the probe above and not that `1 statement(s)`.

**THE REVIEW ARM PROVEN ABLE TO FAIL, and restored byte-exactly.** On this tree, with the materialize
line DELETED from `link-review.ts` (line 613 removed, nothing else), the review case: `Test Files 1
failed (1)`, `Tests 1 failed | 1 skipped (2)`, verbatim
`AssertionError: and the derivation followed the compile's LAST fact, with no explicit rebuild anywhere:
expected [] to include 'concepts/caching -> concepts/vector-db'`. The file was then restored from a copy
taken before the mutation and `sha256sum -c` over the two production files printed two `OK` lines. The
repair arm's RED is the Part 1 run above, observed before the fix existed.

**`tsc`, the gate and the tree.** `node node_modules/typescript/bin/tsc --noEmit` → exit 0, no
diagnostics (scope note unchanged: the root `tsconfig.json` EXCLUDES `**/*.test.ts`, so the new test file
is not covered by it). `node_modules/.bin/eslint` over the two production files and the new test file →
exit 0, NO OUTPUT. `./node_modules/.bin/fallow --root . audit --gate new-only` → exit 0,
`✓ No issues in 43 changed files (3.14s)`. `git status --short` → exactly the four paths this task
touched: `M packages/wiki/src/compiler/link-repair.ts`, `M packages/wiki/src/compiler/link-review.ts`,
`?? test/wiki-topology-repair-materializes.test.ts`, `M odd/tasks/wiki-topology-flip.md`. No scratch
path, cache or temporary directory remains: the probe copy and the `git archive` copy were removed with
the `/tmp/t12-*` files in the command that used them, and every corpus root is `mkdtemp` under the system
temp directory with `useWikiCase`'s teardown removing it per case.

PRESERVE, one assertion per touched behaviour that had one: the no-port / no-transaction branches of both
stages are untouched and their suites are in the 64 files and 271 tests above (`test/compiler/link-gate`,
`link-review`, `link-review-candidates`, `link-review-compile`, `curated-links`, `curated-link-overlay`
among them), so a file-mode wiki still writes pages and states no facts; T11's resolution-seam
materialization and its fixture are unchanged and their suites are green; the sole-writer pin is green,
so the call sites added no write statement to the projector.

Not run, declared rather than implied: the full-suite gate (T10's, and it needs the Manager's agreed
window); `pnpm run lint` (red at the base with the inherited excesses L4's addendum names — the three
files here are clean under `eslint`, measured above); the `tsconfig.test.json` typecheck (a pre-existing
repo-wide baseline, reported in L3/L4); and the engineering-record update, which S12 owes in the change
that changes the behaviour and which is T9's row — `docs/wiki-event-sourced-topology.md` still describes
the seam's materialization but not the repair's or the review's.

Reversibility (S11 context, T8's row): nothing here changes what is STORED or what production READS; it
adds a derivation after two existing batches. Restoring the previous behaviour is
`git checkout 9acff808 -- packages/wiki/src/compiler/link-repair.ts packages/wiki/src/compiler/link-review.ts`
plus deleting the new test file, and the derived tables need no restore because the projector rebuilds
them from the log on the next compile.

The T12 row is `done` on the evidence above, `Commit: pending close-out`, and nothing was committed.

**L15** (T9, worker): THE RECORD AND THE PUBLISHED PAGES NOW DESCRIBE THE FLIPPED BEHAVIOUR. Serves **S12**
(`A behaviour change updates the record that describes it, in the same change`) and **S15** with its
amendments. No source, no test, no gate and no `docs/docs.json` navigation line was touched: the three
published pages this task edits are already listed in `docs/docs.json` (`introduction` — line 25;
`guides/clp/build-your-first-profile` — line 80; `troubleshooting/faq` — line 91), so nothing needed
publishing and nothing was added.

**THE RECORD'S NEW SECTION, and it is ONE section as the task required.** `docs/wiki-event-sourced-topology.md`
gained `## The flip: the graph reads its own projection`, placed after §"The two projection tables, and
what owns each", in four subsections that state, each from a measured fact rather than from intent:

1. **What the graph reads, and what was deleted.** `buildGraphData(pages, edges, opts?)` takes the edge set
   as a REQUIRED positional parameter; the edges come from `readWikiGraphEdges`
   (`viewer/snapshot.ts`) → `readWikiTopologyRows(db, stackId)` (`dimensions/wiki/topology-rows.ts`, two
   statements with `valid_to is null` / `retired_at is null`), and `eval/graph-health.ts` calls the SAME
   helper. The body parse is deleted **for graph membership only**: `viewer/collect.ts` still assigns
   `outgoingLinks` (`:202`) / `danglingLinks` (`:203`) for non-graph consumers, and the grep over
   `viewer/graph.ts` + `eval/graph-health.ts` is empty. A Stack-less run yields
   `{ available: false, nodes: [], edges: [] }` from the one producer of that shape.
2. **Who writes the projection, and from where.** The projector only; the sole-writer PIN is what keeps a
   second writer out because the DDL does not (both migrations grant all four privileges, no trigger
   refuses). The measured gap that preceded the fix — `available: true` with zero edges on a 3-row log, and
   no production caller of `rebuildWikiPageLinks` — and its closure at the THREE seams, each at the end of
   its own batch: `resolveAndApplyLinks` → `topology.materialize()`, `repairAndApplyLinks` after
   `stateRepairs`, `reviewEarlierPages` after its facts loop. `materialize` is REQUIRED on
   `PageTopologyEmitter`, takes no arguments, folds on `createEventStore(tx)`, and throws outside a page
   batch instead of skipping. The measured cost is stated rather than smoothed: 5 statements / 399 rows per
   materialization, 15 / 1197 for a compile that resolves, repairs and reviews.
3. **The number.** `P_stack` on two corpora; the four `[POPULATION …]` lines quoted verbatim (CORPUS-1,
   five pages, 4 edges / 4 nodes pre-flip vs 2 / 3 folded, 1 excluded node; CORPUS-2, twenty-two pages,
   25 / 22 vs 19 / 20, no exclusion); the narrowed right-hand side with its counts (1 edge on CORPUS-1, 2 on
   CORPUS-2) and the rule named as an EXISTING rule (`index-membership.ts` `isIndexMember`, applied to the
   TARGET only), not as an exclusion chosen after the number; the GHOSTS exemption with its count (1 and 4)
   and its set-equality bite; `[NUMBER … EDGES]` zero in BOTH directions on BOTH corpora; and, in the same
   paragraph, **S8's sentence — agreement between log and projection, NEVER sufficiency.** The mutation
   evidence is stated as TWO directions observed able to fail (`page-03 -> page-04` dropped; `page-08 ->
   page-19` fabricated), each moving only its own direction.
4. **The node residual, left OPEN on purpose.** 1 and 2 retired identities by name, asserted as exactly the
   retired identities inside the population, NOT narrowed and NOT called an exclusion — with the reason:
   node membership is the page set by design, a retired page still renders as a node, and narrowing nodes to
   the log is a decision no ruling settles. Plus the named gap this instrument does not cover: a retired
   page's own OUTGOING links.

**THE RECORD'S FALSE PRESENT-TENSE STATEMENTS, each corrected in place** (section named, not line number,
because these are living paragraphs):

| Section | What it said (false) | What it says now |
| --- | --- | --- |
| Header (§ the record's scope) | "phases 1 and 2 only … **nothing in production reads those tables** … **The flip is deferred**" | the record was written for those phases, the flip has since LANDED, production reads the tables and nothing writes them but the projector; the title's "in shadow" is named as the delivery's name, not a description of this commit |
| §"What is certified and what is NOT", opening | "**NOT certified … will not have one until the flip.** Nothing reads `wiki.page_links` or `wiki.page_nodes` in production; `buildGraphData` … **still reads `wiki.pages.links`**" | kept at the tense it was true in, plus a CORRECTED paragraph: production DOES read the projection through `readWikiGraphEdges`, and `buildGraphData` reads no body for membership; what is still uncertified is the pages-side comparison (a test instrument) and the markdown byte-identity re-proof |
| same section, "WHAT REMAINS OWED" | "ONE reason stands … THE ABSENT PRODUCTION CONSUMER" | past tense, plus the reason it stopped standing: the flip supplied it |
| same section, S7 definition paragraph | "what keeps S7 unproven **now** … the absent production reader" | "what kept S7 unproven **THEN** … which the flip has since supplied" |
| same section, `bc764650` paragraph | residual "is the absent production consumer" | kept as the state at `bc764650`, with the residual named as since discharged |
| §"What the failing test encodes, and whose change it is" | "WIKI'S BRANCH **DOES NOT CARRY THE FLIP**" | "DID NOT CARRY THE FLIP AT THAT POINT", plus: the flip has since landed in a feature of its own and changed no KG contract |
| §"AND NONE OF THIS MOVES S7" (gate section) | "**S7 stays OBSTRUCTED** … the absent production reader" | the state at that gate, past tense, with the flip — not a run — named as what supplied the reader |
| §"AND NO ATTRIBUTION IS TAKEN FROM ANY OF IT" | same sentence, second occurrence | same correction, and the commit it is a state of (`9357de33`) |
| §"What is deferred, and why: the flip" | present tense: the flip "is not in this delivery", "the first obligation of the next wiki feature", and a list of what "a flip would need" | retitled **"What was deferred, and why"**, opened with THIS SECTION IS THE DEFERRAL, AT ITS OWN TENSE, and the four named obligations resolved one by one (F13 pins reported; F11 still UNMEASURED; F7 still unanswered; F1 DONE). Also states that the markdown byte-identity re-proof is **still not taken**, because the flip moved the graph's EDGE source and page text still has one writer |
| §"Named follow-ups" F1 | "Deliberately unchanged in this delivery; it is part of the flip" | **CLOSED by the flip**, with where the deletion lives |
| §"What this record does not claim" | "No behaviour described here was observed in production. The event log has a producer and, for the wiki, **no production consumer**; the topology tables are written by a projector and read by tests" | the shadow qualifier is named as spent where the flip landed, the false sentence is QUOTED and marked FALSE, and what remains true and unclaimed is stated (page text has one writer; the pages-side comparison is a test instrument; the certificate clauses are untouched) |

**TWO DECLARATIONS THE RECORD OWED, both discharged inside the new section rather than as footnotes.** (a)
The graph no longer shows GHOST NODES derived from page bodies — a ghost now exists only where the
PROJECTION names a target no page backs, labelled with the slug its id names ("ghost", not "Ghost Page") —
and it shows NO EDGE INTO a RETIRED identity, which is F13's ruled semantics reaching the graph and not a
new defect. (b) `viewer/collect.ts`'s body-derived link fields are KEPT ON PURPOSE, addressed to the next
maintainer **as an instruction**: do not delete them as a "cleanup", because they are the instrument the
flip's comparison is taken with and the pre-flip right-hand side exists nowhere else; if they ever go,
re-source that side in the same change and re-take the number.

**`docs/graph-event-store.md`: the false sentence replaced, the true ones kept.** Its section heading
"It is additive, and it is not the source of truth yet" became **"It is additive, and it is the write model
for both graphs now"**, and the paragraph is now per dimension rather than one claim: **for the WIKI the log
IS the write model** (`wiki.page_links` / `wiki.page_nodes` written only by `topology-projection.ts`,
materialized at the end of each fact-stating compile stage, read through `readWikiTopologyRows`;
`wiki.pages.links` is the compiler's rendered artefact and no longer an edge source; page TEXT is still the
markdown compiler's). **For KG, only what is true at THIS HEAD, measured here rather than inherited:** the KG
HAS flipped too — `packages/llmwiki-kg/ts/src/core/kg-events/live-projection.ts` is the ONE writer of
`ontology_entities` / `ontology_relationships` and the two attribution tables, folding the Stack's log on the
caller's transaction, with `projectStack` called from the ingest, reclassify, description-synthesis and
consolidation paths, and `core/document-consolidation.ts` deciding from that fold instead of writing rows.
The two dimensions' difference is stated rather than flattened: the wiki rebuild is delete-then-insert (a row
the log does not state is REMOVED), the kg projector never deletes (absence of a fact is not a fact). The
additivity sentence stays true for the MIGRATION and its old corollary — "revertible by not reading the log"
— is named as no longer available for either dimension. Three further present-tense claims in the same file
were corrected because they state the same status and would otherwise contradict the section above: the
intro's identification of the wiki graph's tables (now `wiki.page_links` / `wiki.page_nodes`, with
`wiki.pages` holding text and `wiki.curated_links` holding curated links); §"What a replay can and cannot
answer today"'s "no projector for a real dimension yet"; and follow-up 3's "No per-dimension projector is
wired". **A STALE SIBLING NAMED RATHER THAN SILENTLY CORRECTED:** `docs/kg-event-sourced-graph.md` still
describes the kg dimension's emission-only phase — it is outside this task's surfaces, so the record now
says that page is stale at this commit and that the corrected paragraph, not that page, is what holds for
kg.

**The published pages, in each page's own voice and register, and NEVER a client affordance that does not
exist.** The payload carries `available: false`, the dashboard caption still prints `0 nodes · 0 edges`
(`viewer-dashboard.js` `panel-caption`), and the canvas stays empty — measured in the tree, not assumed:
`/api/graph` writes `snapshot.graph` verbatim (`server.ts:513`) and NO client asset reads a graph
`available` flag. Each page now says exactly that, as a **known display gap**:

- `docs/introduction.mdx` (§"What llmwiki gives you", the "A local web viewer" bullet) — the ONE page of
  the three that actually promised a graph on a hand-written checkout: "a force-directed page graph". The
  bullet keeps the promise for a compiled Stack and adds the gap for a hand-written `wiki/` with no Stack.
- `docs/guides/clp/build-your-first-profile.mdx` (§"Custom Profiles in This Build"): **the promised graph is
  NOT FOUND** — the page's viewer bullet (`:20-22`) names the host mode and the `startViewer` constructor
  and never mentions a graph. The gap is still stated, in one sentence beside that bullet, because the page
  teaches exactly the hand-written `wiki/concepts/` workflow that hits it.
- `docs/troubleshooting/faq.mdx` (§ the "viewer won't open on a remote server" accordion, the former `:151`
  the feature doc cited): **the promised graph is NOT FOUND** — that sentence says the viewer "renders your
  local source files and wiki pages", and the page's only other graph mention is OBSIDIAN's own graph view
  over `wiki/MOC.md` (`:101`), a different renderer this change does not touch. The gap is stated in one
  sentence there for the same reason as the guide. **Reported rather than papered over: the assignment's
  premise that all three pages promise a graph holds for ONE of them.**

**`docs/README.md`: one index row, changed because it had become false.** The
`wiki-event-sourced-topology.md` row ended "… and the flip this delivery deliberately does not take"; it now
names the flip, the three materializing seams, the zero-divergence number and the one open node residual.
The `graph-event-store.md` row was left alone — it was and is true. No row was added, and the
rows-equals-records arithmetic in the record is unaffected (21 rows, 21 records, no file added).

**THE FEATURE DOCUMENT'S OWN CITATION, fixed as instructed:** the T1 declaration's third open population
read `okf-refresh.ts:46` without its directory; it now reads
`packages/wiki/src/import/okf-refresh.ts:46`. Nothing else in the declaration was re-measured or
re-argued — it is a record of the T1 measurement, and the only change is where the file resolves.

**VERIFICATION, and the instruction's own grep, BEFORE and AFTER.** Exact command:
`grep -rn 'deferred\|out of scope\|is not the source of truth\|still reads' docs/wiki-event-sourced-topology.md docs/graph-event-store.md`.

BEFORE (4 hits, all false as present-tense claims):

```
docs/wiki-event-sourced-topology.md:13:outside a test**. **The flip is deferred** and §"What is deferred, and why" states the reason.
docs/wiki-event-sourced-topology.md:251:`buildGraphData` (`packages/wiki/src/viewer/graph.ts:95`) still reads `wiki.pages.links`; and the
docs/wiki-event-sourced-topology.md:848:## What is deferred, and why: the flip
docs/graph-event-store.md:7:## It is additive, and it is not the source of truth yet
docs/graph-event-store.md:11:**`graph_events` is not the source of truth for either graph.** …
```

AFTER (1 hit, and it is a DELIBERATE survival; the line number is the final tree's — the four BEFORE
lines above carry the PRE-edit numbers, which is what that run printed):

```
docs/wiki-event-sourced-topology.md:1025:## What was deferred, and why: the flip
```

Why that one stays: it is a section TITLE naming a past event, in the past tense, over a section whose first
sentence now says `THIS SECTION IS THE DEFERRAL, AT ITS OWN TENSE` and points at the landed flip. Deleting
the heading would delete the record of the deferral the record exists to explain. The other three words are
gone from both files: no `out of scope` anywhere, no `is not the source of truth`, no `still reads`. A second
sweep for the same class — `grep -rn 'no production consumer\|nothing in production reads\|not the source of
truth' docs/wiki-event-sourced-topology.md docs/graph-event-store.md` — returns ONE hit, and it is my own
correction QUOTING the false sentence inside a paragraph that marks it FALSE.

**What was judged HISTORY rather than a claim, and left untouched** (each a statement about a state that was
true when written, at its own tense, and none of them about the flip's present status): the entire
§"What the gate of record certified" section and its certificate at `aae2521b` / tree `c2afc7e4`; the
`89190a2a`, `9e8aff47`, `ee16794e`, `2faf8c22`, `7686e37b`, `544e771c`, `9357de33` and `d2ddc3cf`
measurements and the UNGATED labels on the trees behind them; the atomic-landing section and the eight-file
fact; the window rules (five and six clauses), the repetition/worlds section, the database-provenance
refutation, the determinism-alarm deaths, the copy's-tree forensics and the two traps; the coverage ledger of
the four deleted queries; the two instrument defects; the `typecheck:tests` and skip-hole candidate; and, in
`docs/graph-event-store.md`, the migration/convergence section, the two time axes, stream identity, provenance
and versioning, the append-only barriers, two-projections-and-one-checkpoint, exactOptionalPropertyTypes and
follow-ups 1, 2 and 4. Two further sentences were checked against the tree and deliberately kept because they
are STILL TRUE: "a link to a retired identity lives in `pages.links` and never in the log" (it is the log's
rule, and `resolvedTargets` still enforces it), and the coverage-ledger line that "no suite reads
`wiki.pages.links` any more" is a statement about the RULE rather than about coverage.

**Checks actually run, exact commands and observed results.**

- `grep -rn 'deferred\|out of scope\|is not the source of truth\|still reads' …` → BEFORE 5 lines / AFTER 1,
  both quoted above.
- `grep -rn 'no production consumer\|nothing in production reads\|not the source of truth' …` → 1 hit, the
  quoted false sentence inside its correction.
- `grep -n 'introduction\|build-your-first-profile\|faq' docs/docs.json` → `25`, `80`, `91`: all three edited
  pages are already published, so **no navigation line was changed and none was needed**.
- `grep -rn 'available' packages/wiki/src/viewer/assets/*.js` → no client asset reads a graph availability
  flag (`viewer-access-detail.js` and `viewer-connections.js` hits are their own unrelated strings), and
  `grep -n 'panel-caption' packages/wiki/src/viewer/assets/viewer-dashboard.js` → the
  `${plural(nodeCount,"node")} · ${plural(edgeCount,"edge")}` caption, which is what prints `0 nodes ·
  0 edges` on a Stack-less run.
- `git status --short` → exactly the seven granted paths: `M docs/README.md`, `M docs/graph-event-store.md`,
  `M docs/guides/clp/build-your-first-profile.mdx`, `M docs/introduction.mdx`, `M
  docs/troubleshooting/faq.mdx`, `M docs/wiki-event-sourced-topology.md`, `M
  odd/tasks/wiki-topology-flip.md`. No source, no test, no gate, no cache and no scratch path.

**NO TEST RUN, and that is the correct scope rather than an omission.** These are documentation files; the
directory contract makes them consult-only, and `AGENTS.md` and `docs/README.md` both forbid a gate, a content
pin or a CI check that fails because a record drifted — so there is no runnable check for this task and none
was invented. Nothing in this task can change a verdict, because no code path reads these files: the record
and the pages are read by humans and agents. The behaviour they describe was measured by T3, T6b, T7, T11 and
T12 and is cited from their entries rather than re-measured here; this entry claims no new number of its own,
and the two numbers it repeats (zero divergence; 1 and 4 ghosts, 1 and 2 residual nodes) are theirs.

Not run, declared rather than implied: the full-suite gate (T10's, and it needs the Manager's agreed window),
and any docs preview (`cd docs && npx mint dev` is a network-and-browser step the task did not authorize).

Reversibility (S11 context): documentation only, so the restore is `git checkout fd13f104 --
docs/wiki-event-sourced-topology.md docs/graph-event-store.md docs/README.md docs/introduction.mdx
docs/guides/clp/build-your-first-profile.mdx docs/troubleshooting/faq.mdx` (`fd13f104` is this branch's tip
before this task — the last commits to touch those paths are `b070ceb1` (the record) and `0688b1ec` (the
five others), both ancestors of it — so that checkout returns all six byte-exactly), and no stored row,
counter or derived table is touched by it.

The T9 row is `done` on the evidence above, `Commit: pending close-out`, and nothing was committed.

**L16** (T13, worker): THE CLOSE-READ'S TWO BLOCKERS AND THREE INSTRUMENT ADVISORIES, closed. Serves
**S5** (a declared exclusion shown to BITE), **S6** (zero over a derived population whose exemptions
are each exercised) and **S11** (a restore procedure valid at HEAD). **No production file changed**:
the whole task is two test files, one fixture (`test/fixtures/wiki-flip-surfaces.ts`, inspected and
left BYTE-IDENTICAL — its digest below is the digest it had before this task), and this record. The
close-read's five findings are taken in its own order.

**F1 (blocker, S11) — THE RESTORE PROCEDURE IS RE-MEASURED AND NOW VALID AT HEAD.**
`git diff --name-status 9af40d05 HEAD -- packages src` at `897e387b` answers `13 M + 1 A` = FOURTEEN
paths, not the twelve (eleven `M` + one `A`) L12 recorded: `packages/wiki/src/compiler/link-repair.ts`
and `packages/wiki/src/compiler/link-review.ts` joined the set in `fd13f104` (T12), after L12 was
measured at `7737967d`, and the record was never re-measured. The blocker was real and was REPRODUCED
before it was repaired, on a scratch clone (`mktemp -d /tmp/t13-f1-XXXXXX`, `git clone --no-tags
--single-branch --branch feature/wiki-topology-flip`, `node_modules` symlinked):

```
$ git checkout 9af40d05 -- <the ELEVEN M paths the record listed>   # exit 0
$ git rm -q packages/wiki/src/dimensions/wiki/topology-rows.ts      # exit 0
$ node node_modules/typescript/bin/tsc --noEmit
packages/wiki/src/compiler/link-repair.ts(505,20): error TS2339: Property 'materialize' does not exist on type 'PageTopologyEmitter'.
packages/wiki/src/compiler/link-review.ts(613,20): error TS2339: Property 'materialize' does not exist on type 'PageTopologyEmitter'.
tsc exit status: 2
$ git checkout 9af40d05 -- packages/wiki/src/compiler/link-repair.ts packages/wiki/src/compiler/link-review.ts
$ node node_modules/typescript/bin/tsc --noEmit                        # exit 0
$ git diff --stat 9af40d05 -- packages src                             # EMPTY
```

So the two missing paths were the ONLY difference. L12 was then rewritten with the corrected
procedure and proved STANDING ALONE on a FRESH clone (`/tmp/t13-f1b-XXXXXX`) put through exactly the
two statements it now records — THIRTEEN `M` paths, then `git rm -q` of the one `A` path:

```
$ node node_modules/typescript/bin/tsc --noEmit     # baseline, copy at 897e387b: exit 0
$ <statement 1: git checkout 9af40d05 -- 13 paths>  # checkout exit 0
$ <statement 2: git rm -q …/topology-rows.ts>       # git rm exit 0
$ git diff --stat 9af40d05 -- packages src          # EMPTY
$ git diff --name-status 9af40d05 -- packages src | wc -l   # 0
$ node node_modules/typescript/bin/tsc --noEmit     # after the revert: exit 0
```

Three further statements inside L12 were corrected in the same edit, because a restore record that is
right in its command and wrong around it is still wrong: the proof block taken at `7737967d` is marked
SUPERSEDED and not repeated (a proof of a procedure the tree has outgrown is the defect F1 found); the
full-revert form's added-file count moved from EIGHT to TWELVE (`topology-rows.ts` plus eleven `test/`
files, enumerated at HEAD); and PART 3's "no production caller" measurement is marked superseded at
`897e387b`, since T11/T12 gave `rebuildWikiPageLinks` a production caller through
`topology.materialize()` — the part the restore depends on (the function takes its transaction as a
PARAMETER and no CLI ships it) stands unchanged. PART 1 also gained item 3: what restoring the port
member's five call sites TOGETHER restores, and why restoring four of the five was F1's failure.

**F2 (blocker, S5) — THE CURATED-LINKS EXCLUSION NOW BITES, through the PRODUCTION store.**
`grep -rin curated test/topology-flip-* test/fixtures/wiki-flip-surfaces.ts` had zero matches: the
declaration promised "a fixture carrying curated rows whose edge set differs from the body's" and no
case carried any. The rows are now written by `createRowCuratedLinkStore(harness.db, stackId).record(…)`
— the exact call `link-review.ts:552` makes — with records built by `createCuratedLink`, production's
own constructor and key, and a FIXED `createdAt` so nothing in the case reads a clock. No SQL is
written by the test and no column is invented. The two edges are `gamma-topic -> alpha-topic` and
`gamma-topic -> beta-topic`, declared BEFORE the number is seen, and no body of the corpus states
either. The state is production's own DEAD-RECORD state, named in the row store's header: the anchor
mention has gone from the body, `drop` is the operation that would remove the row, and the file-backed
seam this fixture builds never reaches the row store. Asserted, in this order: the store HOLDS the
rows (`recorded` = 2 and a `load` returns both pairs); NO captured surface carries either edge —
`bodies edges`, `bodies ghosts`, `log fold edges`, `materialized table edges` each asserted
SEPARATELY, so a failure names the surface that leaked; the real number's edges are ZERO; and the SAME
corpus against the SAME log, compared WITH those rows, reports them — printed for the record:

```
[WITH THE CURATED TABLE COMPARED CORPUS-1] bodies_not_in_log edges 2 nodes 1 ["concepts/gamma-topic -> concepts/alpha-topic","concepts/gamma-topic -> concepts/beta-topic","concepts/retired-note"] | log_not_in_bodies edges 0 nodes 0 []
```

The `narrowed` surface became a field of `CorpusNumber` so the synthetic comparison is built from the
very surface the number is taken over rather than from a reconstruction, and the comparison's nodes
are asserted unchanged: a curated EDGE adds no node, so the open node residual is the same retired
identities.

**F3 (advisory) — NO SILENT SKIP. THE NUMBER IS ASSERTED OR THE RUN IS RED.** The four
number-carrying cases were `it.skipIf(!harness.reachable)`: a Docker-less run was GREEN with four
skips, printed no number, and nothing asserted that a number had ever been taken. Each is now a plain
`it` whose first statement is `requireDatabase()`, which asserts `harness.reachable === true` with the
witnesses suite's own sentence and fails BEFORE any assertion. NO case in the file legitimately
tolerates an absent database — every one of them exists to assert a number — so the header says so and
carries no exception. Evidence: no EXECUTABLE `it.skipIf` survives — `grep -c "it\.skipIf"` answers `1`
and that single occurrence is the literal inside the header paragraph above — and the run reports
`Tests 22 passed (22)` with no `skipped` line.

**F4 (advisory) — THE COMPARISON'S MEMBERSHIP IS ASSERTED EQUAL TO THE RESOLVER'S INDEX.**
`expectMembershipIsTheResolverIndex` runs in BOTH corpus number cases and compares
`number.narrowing.membership` (what `numberFor` derived via `indexMembershipOf(corpus)`, i.e. the
DECLARED corpus) with `createIndexMembershipSource(harness.db, stackId).membership()`: the resolver's
own index membership, its rows read UNFILTERED and then narrowed by `isIndexMember` — the predicate
`resolver.ts:248` applies to every entry of the title index. That seam is the one REACHABLE from a
suite: `buildTitleIndex` is not exported, and a second spelling of its file-system filter inside a
test would be the very drift the assertion exists to catch. One equality, both directions: a change to
the corpus declaration or to the index's rule fails it.

**F5 (advisory) — THE ROWS.** T0 is `done` on MEASURED evidence, taken now rather than inherited:
`node_modules/.pnpm` present, `node_modules/.package-lock.json` ABSENT, `node_modules/@repo` holding
four links (`api`, `foundation`, `kg`, `wiki`), and `pnpm-lock.yaml` byte-identical to the base
(`git diff --name-only 9af40d05 HEAD -- pnpm-lock.yaml` → 0 paths). T10 stays `pending`, with the note
the row now carries: the gate is commissioned separately and must run on the FINAL tree.

**The close-read's three durable probes.** (a) APPLIED: `SCAN_ROOTS` is now `['packages/wiki/src',
'packages/llmwiki-kg/ts/src', 'packages/foundation/src', 'src']` — the regex, the inventory and the
statement count are untouched, so only the population the same claim is measured over grew, and the
widened walk still finds exactly the projector with its four statements
(`grep -rniE "(insert|update|delete)\s+(into\s+|from\s+)?wiki\.page_(links|nodes)" --include=*.ts
packages/ src` → four hits, all in `topology-projection.ts`). Measured population: 860 production files
scanned, 456 test-shaped skipped, `src/` absent and therefore skipped. (b) APPLIED:
`expectARealPopulationFirst` no longer reads fixed indices; it locates each of the six labels
(`POPULATION`, `NARROWING`, `RAW`, `EXEMPTION`, `NUMBER`, `NODE RESIDUAL`) and asserts the pairwise
ORDER, so inserting a line can no longer move an index and leave an unordered document green. (c)
nothing was duplicated: (a) is a widening of the existing pin and (b) is a rewrite of the existing
helper, and neither F2's bite nor F4's equality restates either.

**CHECKS ACTUALLY RUN, exact commands and observed results.**

- The six-file comparison suite, BEFORE any edit (`/tmp/t13-before/run.log`): exit 0,
  `Test Files 6 passed (6)`, `Tests 21 passed (21)`, 41 `[`-prefixed lines.
- The same command AFTER every edit: exit 0, `Test Files 6 passed (6)`, `Tests 22 passed (22)`, 42
  `[`-prefixed lines. `diff` of the two `[`-only captures → exactly TWO differences: the
  `[test-database]` container line (its generated name and port differ per run and are asserted
  nowhere) and the ONE new `[WITH THE CURATED TABLE COMPARED CORPUS-1]` line quoted above. Every
  pre-existing population, narrowing, raw, exemption, number and node-residual line is BYTE-IDENTICAL
  and in the same order.
- MUTATION (i), on the scratch clone with final content: the bodies surface made to READ
  `wiki.curated_links` (`bodiesSurfaceOf` loads the row store and appends its pairs) →
  `FAIL … corpus 1: the CURATED-LINKS exclusion BITES …` with
  `AssertionError: the CURATED edge reached the bodies edges surface, so the exclusion that declares it
  out of the compared surface is a fiction: expected [ …(2) ] to deeply equal []`, `Tests 1 failed |
  5 passed (6)`. Fixture restored byte-exactly; `sha256` before and after both
  `61c99ec6f297a994d7fa7897ec143cd207bda3277606071064d6df09ce119ba8`, and the re-run is
  `Tests 6 passed (6)`.
- MUTATION (ii), same clone: `numberFor`'s membership narrowed away from the resolver's index
  (`indexMembershipOf(corpus)` filtered to drop `gamma-topic`) →
  `FAIL … corpus 1: population, ruled narrowing …` with
  `AssertionError: CORPUS-1: the membership the comparison narrows with must BE the resolver's index
  membership. compared ["alpha-topic","beta-topic"] resolver ["alpha-topic","beta-topic","gamma-topic"]`,
  `Tests 3 failed | 3 passed (6)`. Restored byte-exactly; `sha256` both before and after
  `7f3ef1b70dde2a84d8fcbc97dd712fd229c631b3616081cd35c79e1c5e91e205`, re-run `Tests 6 passed (6)`.
- `node node_modules/typescript/bin/tsc --noEmit` → exit 0, no diagnostics.
  `tsc --noEmit -p tsconfig.test.json` reports 0 errors attributable to either touched test file (the
  tree's pre-existing baseline is unchanged by this task).
- `./node_modules/.bin/fallow --root . audit --gate new-only` → exit 0,
  `✓ No issues in 49 changed files (2.82s)`; scope note, declared rather than glossed: the tool printed
  `Audit scope: 49 changed files vs main (897e387b..HEAD)`, i.e. it measured the branch range and not
  the uncommitted working tree.
- `corepack pnpm run lint` was ALSO run, though the assignment did not name it, because a new
  `max-lines-per-function` violation on the new case was observed and had to be cleared: the first run
  reported `test/topology-flip-divergence.test.ts:777 max-lines-per-function … (43). Maximum allowed is
  39`, then `max-lines File has too many lines (400). Maximum allowed is 399` after the first fix. Both
  are cleared by splitting the case into three helpers rather than by loosening anything: re-run →
  ZERO lines mention either touched file, and the ten inherited excesses L4's addendum names are the
  only ones left (still red at the base, still not this feature's to fix).
- `git status --short` → exactly three paths, all inside the allowed surfaces:
  `M odd/tasks/wiki-topology-flip.md`, `M test/dimensions/wiki-projection-sole-writer.test.ts`,
  `M test/topology-flip-divergence.test.ts`. The fixture is byte-identical and does not appear.

**NOT RUN, declared rather than implied.** The full-suite gate (`turbo run test --filter=//`) is
T10's and needs the Manager's window; the mutation pins above are focused, not the gate of record.
`tsconfig.test.json`'s full run has a pre-existing baseline this task did not move. No production file
was touched, so no behaviour changed and there is nothing to re-pin: the flip's own witnesses stand
exactly as L4, L10, L13 and L14 recorded them.

**SCRATCH, and it was removed.** Six directories were created OUTSIDE the worktree and all six were
deleted in the same command that took the last checks: `/tmp/t13-before/` and `/tmp/t13-after/` (the
two suite logs the byte comparison quotes above), `/tmp/t13-scratch/` (the clone that carried both
mutations and their digests), the two F1 clones `/tmp/t13-f1-vd6IsL/` (the reproduced blocker and
its one-step repair) and `/tmp/t13-f1b-zKvDy5/` (the corrected procedure proved standing alone), and
`/tmp/t13-mut-OGQLv4/` (both mutations repeated against the final content).
Both mutations were then REPEATED against the FINAL byte content of the two files — the case was
refactored twice to clear the lint ratchet after the first pair of runs — in a fresh clone
(`/tmp/t13-mut-OGQLv4`), with the same two failures observed verbatim and the same two digests
(`7f3ef1b7…` for the test, `61c99ec6…` for the fixture) verified before and after restoration.
`ls -d /tmp/t13-*` now answers nothing.

T13 is `done` on the evidence above, `Commit: pending close-out`, and nothing was committed.

**L17** (T14, worker): THE TWO FAILURES THE GATE OF RECORD FOUND AT `eb8670eb`, EACH REPAIRED BY
WHAT DECIDED IT — a MEASUREMENT for one, a RULING for the other. Serves **S13** (the gate's findings
are the deliverable here; T10 stays pending because the gate must be re-run on the final tree in a new
window), **S15** (the surface's honest unavailable signal, recorded rather than absorbed), **S2** (no
body-derived graph is reintroduced to keep a golden populated) and **S3** (the sole-writer pin that
raised F1 stays, attributed and justified). **No production file changed**: two test files, one golden
and this record. The gate reported three failures and there are TWO defects: F3 is F2's cascade.

**F1 (blocker, S13) — THE ORPHAN RATCHET FIRED ON THIS FEATURE'S OWN T4a PIN, AND THE DISPOSITION IS
THE CONTRACT'S OWN MECHANISM FOR AN INVESTIGATED ORPHAN.**
`test/package-selection-union.test.ts` reported `expected [ …(41) ] to deeply equal [ …(40) ]` with the
received-only row `+ "test/dimensions/wiki-projection-sole-writer.test.ts"`, and the partition census
printed `orphan=41 uncovered=0 collected=1378 distinct=1378`. MEASURED: the pin imports `node:fs`,
`node:path`, `node:url` and `vitest` and nothing else (`:55-59` of the file), reading the production
tree as TEXT, so its import closure is empty and it lands in `orphan` by construction — no `@repo/*`
filter can follow a module it never imports.

The ratchet's own contract, verbatim (`test/package-selection-union.test.ts:78-82`): *"THE DIRECTION
MATTERS. A NAME APPEARING HERE IS A REGRESSION TO INVESTIGATE, not a line to paste: it means a test
reached no package source root and no meta root, which is exactly the hole this guard exists to catch,
so find out why it stopped being attributed before touching this list. A name DISAPPEARING is a
decrease — delete its entry. Never regenerate the list to make a red test pass."* And `:69-71`: *"the
leftover bucket must be empty. A name appearing there now fails the run instead of needing to be added
to a list, so a new unreachable test cannot be absorbed by editing this constant."*

Three repairs were considered against evidence and TWO WERE RULED OUT by the Manager rather than
skipped by this task: (2) RELOCATING the pin under `packages/wiki/src` so the directory clause
attributes it to `@repo/wiki` — refused because the pin censuses FOUR production roots across three
packages, so one package's filter would run an assertion about the other three, which is the false
attribution `scripts/package-selection.ts:147` names (*"contorting a test to satisfy a census, which
widens a ratchet instead of answering it"*) pointed the other way; (3) MINTING
`packages/wiki/src/dimensions/wiki/writer-inventory.ts` as production data imported by the pin —
refused because it creates production code to satisfy a census and overturns the pin's own recorded
decision (its `:51`, *"no production module is minted to hold it"*); (4) leaving it red — refused
because it reports a defect where there is a legitimately orphan repository-wide pin. The RULING is
option (1): one row is not a widening, since the ratchet's subject is UNREVIEWED orphans and its
prohibition is against pasting a name, while the row is exactly how it records an investigated one —
the precedent being `test/artifact/kg-container-entry.test.ts`, a repository-level text probe with an
empty closure.

What was written: ONE entry in `FROZEN_ORPHANS`, in the existing shape and position (alphabetical,
between `test/dimensions/kg-config-laziness.test.ts` and the `test/engines-node-range.test.ts` block),
carrying its investigation and naming all three things the ruling requires — (a) that the pin reads
the tree as text so its closure is empty BY DESIGN and not by accident; (b) that its subject spans
four production roots across three packages, so the repository-wide test tree is its correct home and
it must not be relocated under one of the packages it censuses; (c) that it is LIVE coverage and not
dead weight — MEASURED, no second witness asserts that `wiki.page_links` / `wiki.page_nodes` have
exactly one production writer holding exactly four statements — MEASURED: `grep -rn
"sole-writer|SOLE_WRITER|sole writer"` over `test/ packages/ src/ scripts/` answers this test file's
own declaration (`:111`, `:240`, `:255`) plus THREE POINTERS TO IT and no second assertion
(`topology-projection.ts:105` and `topology-emission.ts:524` name it in their doc blocks, and
`test/fixtures/wiki-flip-surfaces.ts:300` says the sole-writer rule is untouched by the row it
removes) — while the other suites that touch the two tables are fixtures and diff/vigencia cases for
their own rules — so retiring this file would retire S3's exclusivity claim in silence. There is
nothing to fix; a repository-wide text census lands here by construction.
`git diff --numstat test/package-selection-union.test.ts` answers `16 0` — SIXTEEN INSERTIONS, ZERO
DELETIONS: no threshold, no clause, no `META_ROOTS` entry, no second list member, nothing else in that
file moved.

**F2 (blocker, S15) — THE PARITY CAPTURE HAS NO LOG, SO THE GOLDEN RECORDS THE HONEST
`available: false`, WITH THE COVERAGE IT LOSES NAMED.**
The gate reported `Golden drift for surface "viewer.snapshot"` with `+ "available": false, + "edges":
[], + "nodes": []` where the golden held a populated graph. MEASURED BEFORE DECIDING, and the answer
is that no log is reachable at that surface: `test/parity-default.test.ts:52` calls `useFileMode()`,
whose hook (`test/fixtures/file-mode.ts:124`) deletes every database variable the resolver reads as
well as the test channel's, so the capture runs in the NAMED NO-DATABASE MODE its own header declares
(`:42-47`, *"Every surface captured below reads the parity corpus from DISK … the file's mode is the
named no-database mode"*). With no database there is no Stack, therefore no topology log:
`buildViewerSnapshot` reads its edges at `packages/wiki/src/viewer/snapshot.ts:179` through
`readWikiGraphEdges`, whose file arm is `:253` `file: async () => undefined`, and `:204` hands that to
`buildSnapshotGraph` (`:221`), whose whole rule is `:225` `edges === undefined ? unavailableGraphData()
: buildGraphData(pages, edges)`. `available: false` is therefore the HONEST answer there, and blessing
a populated golden would have required exactly the body-derived graph S2 deletes.

MEASURED, and stated rather than assumed: NO PRODUCTION CALLER SUPPLIES THE EDGES, so there was no
unwired call site to repair. The edge read is INSIDE `buildViewerSnapshot` (`:179`), so every
production caller (`viewer/server.ts:149`, `viewer/api-pages.ts:297`, `context/build.ts:129`,
`api/src/main.ts:337`, `api/src/host/running-host.ts:57`, `api/src/host/recovery-host.ts:92`,
`api/src/host/tenants.ts:95`) receives the same log read and NONE of them passes a membership; the
`undefined` arm is the file mode itself and not a caller's omission.

What the surface now says that it did not before, and what that costs — THE RECORD WORD FOR WORD:
**the `viewer.snapshot` parity surface no longer covers graph CONTENT, by construction: it is a
no-database capture, so its graph is `{ available: false, nodes: [], edges: [] }` and it pins the
honest unavailable signal (plus the `available` field the pre-flip golden predates) instead of a
populated graph. Graph content is still pinned, and this is where: `test/wiki-topology-materialized-by-production.test.ts:76-80` (a real Stack, the production seam only: `available === true` and
`edges.length > 0`), `test/viewer-graph.test.ts:232-272` (`buildGraphData` over a supplied projection:
a body edge absent from the projection vanishes, a projected edge absent from the body appears,
out-degree comes from the projection) and `test/topology-flip-witnesses.test.ts:158,191` (the
projection-backed witnesses: the ghost node over `/api/graph`, and the positive `graph-neighbor`
annotation).** `test/viewer-graph-unavailable.test.ts:15-16` already pinned this exact unavailable
shape in file mode, so the new golden AGREES with a standing pin rather than minting a new claim.

The golden change is the graph block and nothing else: `git diff --numstat
test/parity/__golden__/viewer.snapshot.json` answers `3 56` — three lines in, fifty-six out, every
other captured field (`counts`, `index`, `pages`, `project`, `recentPages`, `root`, `sourceFilenames`,
`stateStatus`) byte-identical, and every other surface (`sdk.status`, `sdk.lint`, `sdk.exportJson`,
`sdk.listPages`, `sdk.getPage`, `sdk.exportOkf`, `mcp.resources`) reproducing its stored golden with no
diff at all. A 13-line comment at the capture (`test/parity-default.test.ts:234-246`) states why the
golden holds no graph, names the three suites that still pin the content, and says that
hand-deriving nodes and edges here is the flag S2 deletes — written so the next reader does not
"repair" a golden that is telling the truth.

**F3 (cascade) — GONE WITH F2, NOT PAPERED OVER.** The coverage gate failed because the capture
THREW, so `viewer.snapshot` never joined `captured`; with the golden honest the case passes, the
surface is recorded, and `parity coverage gate > captured every deterministic surface (minus justified
deferrals)` passes with `captured` equal to `DETERMINISTIC_SURFACES` minus an empty deferral list.

**CHECKS ACTUALLY RUN, exact commands and observed results.**

- BOTH FAILURES OBSERVED FIRST, at `eb8670eb` with no edit in the tree (`/tmp/t14-red/before.log`):
  `node node_modules/vitest/vitest.mjs run test/package-selection-union.test.ts test/parity-default.test.ts`
  → exit 1, `Test Files 2 failed (2)`, `Tests 3 failed | 14 passed (17)`; the three failures byte-for-byte
  as the gate reported them, including the received-only orphan row and the three-line `+ "available":
  false, + "edges": [], + "nodes": []` drift.
- AFTER the golden edit and before the ruling (`/tmp/t14-red/after.log`): same command → exit 1,
  `Test Files 1 failed | 1 passed (2)`, `Tests 1 failed | 16 passed (17)` — `test/parity-default.test.ts`
  fully green (F2 and F3 closed), the ratchet still red pending the ruling.
- AFTER the ruling's row: `node node_modules/vitest/vitest.mjs run test/package-selection-union.test.ts`
  → exit 0, `Test Files 1 passed (1)`, `Tests 12 passed (12)`, census
  `selection buckets: @repo/foundation=899 @repo/wiki=821 @repo/kg=1030 @repo/api=76 meta=83 orphan=41 uncovered=0 collected=1378 distinct=1378 multiPackage=891`.
- THE ASSIGNMENT'S OWN TWO-FILE COMMAND, final tree: `node node_modules/vitest/vitest.mjs run
  test/package-selection-union.test.ts test/parity-default.test.ts` → exit 0, `Test Files 2 passed (2)`,
  `Tests 17 passed (17)`.
- THE FLIP'S OWN SIX SUITES, final tree: `test/topology-flip-divergence.test.ts
  test/topology-flip-surfaces.test.ts test/topology-flip-witnesses.test.ts
  test/wiki-topology-materialized-by-production.test.ts test/wiki-topology-repair-materializes.test.ts
  test/dimensions/wiki-projection-sole-writer.test.ts` → exit 0, `Test Files 6 passed (6)`,
  `Tests 22 passed (22)`, `[test-database] started pgvector/pgvector:pg16 container determined_davinci
  on postgres://test:test@localhost:34522/test … schema replayed`. The printed lines were compared
  against the ones this record carries, line by line with `grep -Fx`: `[POPULATION CORPUS-1 PRE-FLIP
  BODIES] edges 4 nodes 4 excluded edges 0 excluded nodes 1`, `[POPULATION CORPUS-1 LOG FOLD] edges 2
  nodes 3 excluded edges 0 excluded nodes 0`, `[POPULATION CORPUS-2 PRE-FLIP BODIES] edges 25 nodes 22
  excluded edges 0 excluded nodes 0`, `[POPULATION CORPUS-2 LOG FOLD] edges 19 nodes 20 excluded edges
  0 excluded nodes 0`, `[NUMBER CORPUS-1 EDGES] bodies_not_in_log edges 0 nodes 0 [] |
  log_not_in_bodies edges 0 nodes 0 []`, `[NODE RESIDUAL CORPUS-1] … nodes 1
  ["concepts/retired-note"]` — every one IDENTICAL to its recorded copy. The single line that is not
  byte-identical is `[NODE RESIDUAL CORPUS-2]`, whose numeric and identity content is identical
  (`edges 0 nodes 2 ["concepts/retired-appendix","concepts/retired-handbook"] | log_not_in_bodies
  edges 0 nodes 0 []`) and whose trailing parenthetical this record abbreviates as `(…)`; nothing in
  the measurement moved. THE SOLE-WRITER COUNT stood: four statements in one writer file
  (`packages/wiki/src/dimensions/wiki/topology-projection.ts`), tally `delete wiki.page_links`,
  `delete wiki.page_nodes`, `insert wiki.page_links`, `insert wiki.page_nodes`
  (`test/dimensions/wiki-projection-sole-writer.test.ts:265`).
- `node node_modules/typescript/bin/tsc --noEmit` → exit 0, no diagnostics (the root program excludes
  `**/*.test.ts`, so this covers the tree the golden and the record describe, not the two test files;
  neither test file gained a type error — the comment and the row are not type-bearing).
- `corepack pnpm run lint` → exit 1 with the TEN INHERITED EXCESSES and ZERO lines naming this task's
  files (`test/parity-default.test.ts`, `test/parity/__golden__/viewer.snapshot.json`,
  `test/package-selection-union.test.ts`): `document-consolidation.ts:214` and `:427`,
  `flip-certificate.ts:641` and `:494`, `live-projection.test.ts:182`, `verdict-writers.test.ts:126`,
  `source-forget.test.ts:610` and `:431`, `reclassify.test.ts:541`,
  `page-removal-retires-graph.test.ts:475`.
- `git status --short` → exactly FOUR paths, all inside this task's allowed surfaces:
  `M odd/tasks/wiki-topology-flip.md`, `M test/package-selection-union.test.ts`,
  `M test/parity-default.test.ts`, `M test/parity/__golden__/viewer.snapshot.json`.

**NOT RUN, declared rather than implied.** The gate of record: **T10 STAYS PENDING** — the gate must
be re-run on the FINAL tree, in a new window, after this row closes, and nothing in this task may
report it as done by proxy. No mutation pin: F1 is an attribution pin and F2 a frozen-byte capture, so
neither rule is the comparison S10 is about; F1's own reach was measured by the census above
(`orphan=41`, the row observed as received-only) rather than asserted from a list. No production file
changed, so no behaviour changed and no witness needed re-pinning.

T14 is `done` on the evidence above, `Commit: pending close-out`, and nothing was committed. The
scratch that took these logs (`/tmp/t14-red/before.log`, `after.log`, `flip.log`, `lint.log`,
`union-after.log`, `both-after.log`) lives OUTSIDE the worktree and was left in place for the reader;
the parent removes it.

**L18** (T15, worker): THE TEN ADDED SUITES' OWN COST, MEASURED BEFORE IT WAS TOUCHED. Serves **S13**
(the gate's wall time is the subject) and **S9** (a duration may be PRINTED, and nothing here asserts
one). **No production file changed**: one test file and this record. The differential that defines the
task is taken as given and was NOT re-run — the full suite is not this row's to run (T10 stays
pending).

**1. Per-file cost at HEAD, from the retained gate of record** (`/tmp/gate2-1797035104-941224/gate.log`,
read only, not modified). Every duration below is that log's own `✓ test/… (N tests) XXXXms`:
`test/dimensions/wiki-topology-rows.test.ts` 373 ms, `test/topology-flip-divergence.test.ts` 694 ms,
`test/topology-flip-witnesses.test.ts` 649 ms, `test/topology-flip-surfaces.test.ts` 411 ms,
`test/wiki-topology-materialize-cost.test.ts` 596 ms, `test/wiki-topology-repair-materializes.test.ts`
338 ms, `test/wiki-topology-materialized-by-production.test.ts` 248 ms,
`test/viewer-graph-unavailable.test.ts` 24 ms, `test/wiki-topology-materialize-requires-batch.test.ts`
5 ms, `test/dimensions/wiki-projection-sole-writer.test.ts` 6 ms. **Sum 3,344 ms = 0.36% of the run's
923.96 s.** For context, the run's four slowest files are `test/package-selection-union.test.ts`
91,091 ms, `test/viewer-host.test.ts` 84,344 ms, `packages/api/src/host/stacks-declaration.test.ts`
79,941 ms and `test/package-task-gate-parity.test.ts` 73,918 ms — each one of them alone is 22x to 27x
the whole of the ten files together.

**2. Schema replays: SEVEN, none of them per case.** No file in the ten calls `createSuiteDatabase`
directly. Each of the seven database-backed files reaches it through ONE hoisted call: `kg-postgres.ts`
runs `await perRunDatabase()` at module scope (`test/fixtures/kg-postgres.ts:77`), the test-side
`perRunDatabase` forwards to the package `test/fixtures/per-run-database.ts:89`, `perRunDatabase` is
MEMOISED per server per process (`packages/llmwiki-kg/ts/src/testing/per-run-database.ts:590-608`,
`ownSuites.get` -> `ownSuites.set`), and `createSuiteDatabase` — the unmemoised one
(`:570`) — replays the schema through `withClient(url, (client) => applySchema(client))` (`:576`,
`applySchema` `:399`). So the count of `createSuiteDatabase` calls is: `wiki-topology-rows` 1,
`topology-flip-divergence` 1, `topology-flip-surfaces` 1, `topology-flip-witnesses` 1,
`wiki-topology-materialize-cost` 1, `wiki-topology-materialized-by-production` 1,
`wiki-topology-repair-materializes` 1; TOTAL 7. The other three create NONE:
`wiki-projection-sole-writer` reads the production tree as text, `viewer-graph-unavailable` runs in the
named file mode, `wiki-topology-materialize-requires-batch` asserts a refusal with a handle that never
issues a statement. One replay measures ~0.1 s (`wiki-topology-materialized-by-production` imports the
harness, creates its database, replays fifteen schema files and runs its case in 162-183 ms), so the
seven together are well under a second of the 923.96 s.

**3. What `createKgPostgresHarness` costs, and what it does NOT do.** It never creates a database: it
reads the process's memoised `DATABASE_URL` and inserts one `stacks` row
(`test/fixtures/kg-postgres.ts:235-258`). So `withStack` per case (`test/fixtures/stack-harness.ts:38`)
was ten pool creations and ten stack rows, never ten schema replays — the premise that a per-case
harness replays the schema does not hold in this tree.

**4. The one per-case waste, removed.** `test/dimensions/wiki-topology-rows.test.ts` provisioned a Stack
per case — ten `withStack` calls across nine cases, each a new connection pool against a database
that already existed. Isolation there is `stack_id`, and what a case needs from the previous one is
only that its rows are gone, so the file now provisions TWO harnesses in `beforeAll` (the second Stack
is not spare: the tenancy case needs two live identities) and empties the two surfaces it writes
(`wiki.page_links`, `wiki.page_nodes`) in `beforeEach`. The narrowing is deliberate: `clearStackTables`
(`test/fixtures/stack-tables.ts:30`) empties thirteen tables, and this file never writes a page row.
**Not one assertion, message, timeout or recorded line changed** — the ten cases still insert the same
rows and assert the same full equalities, including the one that must not narrow to `isWikiPageId`.

**5. Before -> after, from vitest's own output** (before = the gate log above; after = THREE full runs of
the ten paths on this host, the third one being the verification run quoted below):
`wiki-topology-rows` 373 -> 127 / 67 / 185 ms; `topology-flip-divergence` 694 -> 779 / 835 / 671;
`topology-flip-surfaces` 411 -> 417 / 458 / 369; `topology-flip-witnesses` 649 -> 732 / 756 / 592;
`wiki-topology-materialize-cost` 596 -> 537 / 576 / 475; `wiki-topology-repair-materializes` 338 -> 215 /
226 / 253; `wiki-topology-materialized-by-production` 248 -> 183 / 178 / 216;
`viewer-graph-unavailable` 24 -> 18 / 30 / 21; `wiki-topology-materialize-requires-batch` 5 -> 4 / 2 / 3;
`wiki-projection-sole-writer` 6 -> 5 / 4 / 5.
**Sum 3,344 -> 3,017 / 3,132 / 2,790 ms (-327 / -212 / -554 ms, -9.8% / -6.3% / -16.6%).** Only ONE of
those deltas is causal: `wiki-topology-rows` fell by 2x to 5.5x, reproduced in isolation (372 and 383 ms
before the change; 96, 127, 67 and 185 ms after). The rest is file-to-file noise of the same order as
the change: an isolated run of the untouched `topology-flip-divergence` took 762 ms against the gate
log's 694 ms, a 1.10x spread on a file nobody edited, and its three after-runs span 671-835 ms.

**6. THE FINDING, and it is why this row is not marked done.** The ten files' own work cannot be the
145 s. Three other gates of record on THIS host over essentially the same population (9,254-9,595
tests, logs `/tmp/gate-of-record.log`, `/tmp/gate-253061bc.log`, `/tmp/gate-b5c13a30.log`, 834.28 s,
941.92 s and 1,072.30 s) show that, over the SAME 1,317 test files present in all of them, the summed
per-file test time is 1,204,268 ms in one run and 1,761,668 ms in another — a **1.46x spread between
two runs of unchanged files**, which is larger than the 15.8% the differential attributes to the ten.
And an isolated A/B on this tree — a fixed control of `test/viewer-host.test.ts` plus
`packages/api/src/host/stacks-declaration.test.ts`, run alone and then co-scheduled with all ten files
— moved those two files by +2.2 s and +2.4 s and the whole run by +3.1 s of wall (15.66 s -> 18.75 s).
So the ten files' marginal cost is seconds on a quiet host, and the mechanism that could turn seconds
into 145 s is not inside the files: it is TEN MORE WORKER PROCESSES each importing the production
compiler graph, under the swap pressure this host showed during that gate (`viewer-host`'s 30 s
timeout fired at an attributed 44,365 ms, and tests that normally take 200 ms reported 25,599 ms).
Removing that means fewer FILES, and merging them is barred by this row's own verification, which names
all ten paths. The residual is therefore returned as a decision rather than absorbed: this row records
what the ten files cost and what was removed, and the manager owns the lever that would reach the rest.
A restructure of `topology-flip-divergence` was CONSIDERED and RULED OUT, not skipped: it re-stages
corpus 1 in each number-carrying case, so one shared staging would save ~0.3-0.4 s, and it would spend
the independence of the feature's central instrument to buy 0.1% of a gate.

**Verified, on the changed tree.** `node node_modules/vitest/vitest.mjs run` over the ten paths ->
`Test Files 10 passed (10)`, `Tests 34 passed (34)`, exit 0. **All 32 recorded lines are byte-identical
and in the same order**: their tagged output (`[POPULATION`, `[RAW`, `[NARROWING`, `[EXEMPTION`,
`[LIFTING`, `[NUMBER`, `[NODE RESIDUAL`) was extracted from the run and from the record's own copy
(`/tmp/gate2-1797035104-941224/number.log`) and `diff` reported no difference — the node-residual lines
are compared in FULL, not abbreviated. The bite, the `requireDatabase` refusals and the
membership-equality assertion are untouched, and each still runs. `node node_modules/typescript/bin/tsc
--noEmit` -> exit 0. `corepack pnpm run lint` -> exit 1 with the same ten inherited excesses L17 lists
and ZERO lines naming this task's file (`document-consolidation.ts:214` and `:427`,
`flip-certificate.ts:641` and `:494`, `live-projection.test.ts:182`, `verdict-writers.test.ts:126`,
`source-forget.test.ts:610` and `:431`, `reclassify.test.ts:541`,
`page-removal-retires-graph.test.ts:475`). **NOT RUN, declared rather than implied:** the full suite —
the gate of record is commissioned separately and **T10 stays pending**. Scratch left OUTSIDE the
worktree for the reader (`/tmp/ten-before.json`, `ctl-a.json`, `ctl-b.json`, `all_durations.txt`,
`t15-after.log`, `t15-after2.json`, `record-lines.txt`, `after-lines.txt`, `t15-lint.log`); the parent
removes it. Nothing was committed and no SHA is invented.

**L19** (T16, worker): THE READINESS WAIT NOW REPORTS ITS OWN EXPIRY, SO A SLOW CHILD SAYS HOW SLOW IT
WAS INSTEAD OF DYING AS A BARE `Test timed out in 30000ms`. Serves **S9** (a failed run has to be
recorded and readable; no wall-clock ASSERTION is added anywhere — every number below is PRINTED,
never asserted, and both fixtures' new budgets are ceilings, not expectations). Linked to **S13**
only as the origin of the symptom: two gate runs of this leg produced a diagnosis-free red.
**T10 STAYS PENDING** and nothing here reports the gate by proxy. **Test infrastructure only:** no
production file, no test in the ten topology files, no assertion, no pin and no timeout ceiling
changed in any direction — the only numbers that moved are budgets, and they moved DOWN.

**1. WHY THE OLD PAIR COULD NOT REPORT: THE TWO DEADLINES WERE EQUAL, SO THEY RACED — not "one
outlasted the other".** `vitest.config.ts:4` is `const TEST_TIMEOUT_MS = 30_000;` and
`vitest.config.ts:45` is `testTimeout: TEST_TIMEOUT_MS,`. The readiness wait's budget was the same
number, in both fixtures that carry one.

| value | BEFORE (base c96b31f4) | AFTER (this tree) |
| --- | --- | --- |
| governing test timeout | `vitest.config.ts:4` = 30 000 ms, assigned at `vitest.config.ts:45` | unchanged, 30 000 ms |
| readiness budget, CLI-server fixture | `test/fixtures/run-cli-server.ts:63` `const DEFAULT_READY_TIMEOUT_MS = 30_000;`, defaulted at `:140` and `:160` | `test/fixtures/run-cli-server.ts:108` `const DEFAULT_READINESS_BUDGET_MS = 25_000;`, defaulted at `:209` and `:231`; governing number restated at `:126` and the pairing guarded at `:128` |
| readiness budget, launcher harness | `test/fixtures/launcher-harness.ts:55` `const HOST_DEADLINE_MS = 30_000;` | `test/fixtures/launcher-harness.ts:78` `const READINESS_BUDGET_MS = 20_000;`; governing number restated at `:102`, pairing guarded at `:104` |
| per-case listener budget, the other victim | none: base `packages/api/src/host/stacks-declaration.test.ts:128` waited through the shared 30 000, once per wait, and the case waits TWICE | `packages/api/src/host/stacks-declaration.test.ts:249` `const LISTENER_BUDGET_MS = 20_000;`, spent PER CASE (`remainingListenerBudget`, `:268`), with `STOP_BUDGET_MS` 5 000 at `:256` |

Two deadlines of 30 000 expire at the same instant, so WHICH ONE FIRES IS A RACE rather than a
designed distinction — and a race is worse than an overrun: an overrun is deterministic and names the
budget that ran out, while a coincidence reports either the runner's generic line or the child's own
diagnosis depending on which timer the event loop reaches first, with nothing in the output saying
which happened. **The margins are stated at the constants and measured, not guessed:** 5 000 ms in
the CLI-server fixture (slowest case in the verifying run: 1,658 ms end to end, boot included) and
10 000 ms in the harness (2,117 ms for the first case, 3,343 ms for "SEEDS ONLY" with both boots and
the database provisioning). Each constant carries the sentence that its number and `testTimeout` are
A PAIR, so raising one alone restores the race.

**2. CALL-SITE CENSUS: NO LARGER CALL-SITE TIMEOUT — NOT FOUND.** Read call site by call site, in
both fixtures. `startViewerCLI`: `test/viewer-server.test.ts:276`, `:282`,
`packages/api/src/main-subcommand-flags.test.ts:154` (two arguments); `test/host/ingest-job-lint-payload.test.ts:218`
passes an explicit `undefined`, i.e. the default; every `useViewerProcessLifecycle()` caller passes no
budget at all. `startQuickstartCLI` has NO caller outside the fixture. `waitForReady` has twelve call
sites and exactly one passes a budget — `packages/api/src/host/stacks-declaration.test.ts:129` — and
what it passes is SMALLER (what is left of the 20 000 ms case budget). So `testTimeout` is the
governing number for every case that waits through either helper, `hookTimeout`
(`vitest.config.ts:46`) never applies because every caller awaits readiness inside a case body and
never in a hook, and the one explicit override in `viewer-host.test.ts` — `CLI_REJECTION_TIMEOUT_MS`,
defined at `:33`, used at `:91` — is `exec`'s own `timeout` inside the wildcard-rejection case, not an
`it` timeout, and that case never waits for readiness. No margin had to be widened for a call site.

**3. PART 2 VERDICT: THE OTHER VICTIM IS THE SAME SHAPE, AND IT IS FIXED THE SAME WAY.** The case at
`packages/api/src/host/stacks-declaration.test.ts:310` ("SEEDS ONLY …", base `:209`) sets no per-case
`it(...)` timeout, so `testTimeout` governs it; it makes TWO readiness waits, one per boot (`:315`
and `:325`), after provisioning a throwaway database — so its waiting alone could not fit inside one
case even when each wait was individually "allowed". That is one defect with two instances: equal
budget, same expiry path, same silence. It is fixed by making the budget PER CASE and strictly below
the governing timeout, and by giving the expiry the same rich diagnosis. **Two adjacent unbounded
waits are REPORTED, NOT FIXED, and they are a different fact:** `createSuiteDatabase`
(`packages/llmwiki-kg/ts/src/testing/per-run-database.ts:570`) runs `reapStalePerRunDatabases` and
then an open-ended `withClient` (`:168`), whose only timeout is the socket close
(`client.end({ timeout: 10 })`, `:173`) — a blocking wait with NO budget at all, and that file is
outside this task's edit surfaces; and `runToExit` (`test/fixtures/launcher-harness.ts:232-238`,
awaited at `packages/api/src/host/stacks-declaration.test.ts:341` and `:369`) returns
`launch(...).exited`, also unbudgeted, which is left alone because no observed failure took it, the
only authorising check for changing it would be a suite outside this grant, and `STOP_DEADLINE_MS`
(`test/fixtures/launcher-harness.ts:91`, still 30 000, i.e. still coincident with `testTimeout`) is
reached only through `spawnHostToExit`, whose single caller is `packages/api/src/main.test.ts:305` —
recorded in the constant's own comment as a census finding rather than tightened under a task that
does not own it.

**4. THE FORCED EXPIRY, AND IT FIRES WITH EVERY FIELD THE DIAGNOSIS OWES.** On a SCRATCH COPY outside
the worktree (`/tmp/t16-scratch-dPDyFl`, rsync of this tree with `node_modules` symlinked,
`dist/api.js` replaced by a stub that writes one line to stderr and then sleeps forever, and the three
budgets lowered to 1 500 ms THERE ONLY — `diff` against this tree shows the three constants as the
sole code difference, plus one message-word change on a path the proof does not take). Stub digest
`8d8a5d7d6cd811d841efc6246757bfd3`, unchanged before and after both runs. `node
node_modules/vitest/vitest.mjs run test/viewer-host.test.ts -t "accepts Host header"`:

```
Error: viewer never printed its readiness line: measured 1501ms of readiness wait, against a 1500ms readiness budget and a 30000ms test timeout
waited for: Host ready at http:\/\/(?:\[([^\]]+)\]|([^\s:]+)):(\d+)
spawned: node /tmp/t16-scratch-dPDyFl/dist/api.js host --no-graph --allow-lan --host ::1 --port 0
child stdout (last 2000 chars at most, 0 in total):
<<<stdout

stdout>>>
child stderr (last 2000 chars at most, 47 in total):
<<<stderr
stub: launched, will never announce a listener

stderr>>>
```

and `node node_modules/vitest/vitest.mjs run packages/api/src/host/stacks-declaration.test.ts -t "SEEDS ONLY"`,
which also shows the per-case subtraction working (1 500 ms budget minus the 297 ms the case had
already spent):

```
Error: the host never printed its readiness line: measured 1205ms waiting, against a 1203ms readiness budget and a 30000ms test timeout
waited for: ^Host ready at (http:\/\/\S+)$
spawned: /home/urgosxd/.local/share/pi-node/node-v22.23.2-linux-x64/bin/node /tmp/t16-scratch-dPDyFl/dist/api.js host --port 0 --stacks-declaration /tmp/gpUzNNrZ/api-stacks-declaration-aNAdUO/stacks.json
child stdout (last 2000 chars at most, 0 in total):
<<<stdout

stdout>>>
child stderr (last 2000 chars at most, 47 in total):
<<<stderr
stub: launched, will never announce a listener

stderr>>>
```

The two runs exit 1 with `Tests 1 failed` each — the diagnosis is the FAILURE, not the runner's line.
The first scratch attempt is worth recording because it proves the number is a MEASUREMENT: it fired
at `measured 1502ms … against a 1500ms readiness budget` against the REAL bundle (a cold boot that
had printed nothing yet, tail `0 in total` on both streams), because the scratch budgets were made
tight enough to catch a real slow child too. **Restored byte-exactly:** the worktree was never touched by the proof, and `sha256sum` of the
three changed files is IDENTICAL immediately before and immediately after the scratch work —
`test/fixtures/run-cli-server.ts` `35c947342f06ae780f823062ab8efa5be950711346a0bd6644aebf0a0617f05e`,
`test/fixtures/launcher-harness.ts` `982af0420fc8770b619d99b28e4ff6280a29e86df4c51c214f6a503593d956dc`,
`packages/api/src/host/stacks-declaration.test.ts` `70e17f843fd1c79cad6ce6cbd223f9fb0e575f94c9224507c83f1898f3a28b03`.
The audit corrections that followed changed COMMENT text only, no code path the proof exercised, and
this tree — the one this entry describes — is
`67003ffed76f6a06e460030f19e75e54d05697a86e4aea689309aebfd5acb928`,
`019c3f32d5be778638964006a1ddab8f98438245bd216ac9c1bf5fc3d21f8f88` and
`e5e108e7e724e7b5c589abc54583f6f041563b54029e74387c4cd20f57f67f9b` respectively. A filtered `diff`
of the scratch copy against this tree shows the three budget constants — and one message-wording line
on a path the proof does not take — as the ONLY non-comment differences, so the quoted errors above are
the final error-building code with a smaller budget, not an earlier draft of it.
**Green control after it:** `Test Files 2 passed (2)`, `Tests 13 passed (13)`, exit 0.

**5. WHAT A SLOW CHILD WILL NOW SAY, in my own words.** Before this change a child that never
announced its listener died in a silence that had two possible parents — its own 30 000 ms budget and
the runner's 30 000 ms deadline expired at the same instant, and whichever timer the event loop
reached first decided what the operator saw, so the common case was the runner's single sentence with
no number in it, no command line, and none of the child's output. Now the wait owns its own deadline
and it is strictly inside the runner's, so its expiry always wins the race and always speaks: it says
how long it actually waited and against which budget, quotes the runner's own timeout so the reader
sees the margin that was spent, quotes the exact argv that was spawned and the pattern it was waiting
for, and prints the last two thousand characters of stdout and stderr with the byte counts and clear
delimiters, so a child that was stuck on a lock, a crash loop, or a database that never answered
leaves its own words behind instead of an absence.

**6. VERIFIED, on the tree this entry describes.** `node node_modules/vitest/vitest.mjs run
test/viewer-host.test.ts packages/api/src/host/stacks-declaration.test.ts` → `Test Files 2 passed
(2)`, `Tests 13 passed (13)`, exit 0, `[test-database] started pgvector/pgvector:pg16 container …;
schema replayed`. `node node_modules/typescript/bin/tsc --noEmit` → exit 0. `corepack pnpm run lint` →
exit 1 with EXACTLY the TEN INHERITED EXCESSES L18 lists (`document-consolidation.ts:214` and `:427`,
`flip-certificate.ts:641` and `:494`, `live-projection.test.ts:182`, `verdict-writers.test.ts:126`,
`source-forget.test.ts:610` and `:431`, `reclassify.test.ts:541`,
`page-removal-retires-graph.test.ts:475`) and ZERO lines naming any file this task changed.
**ONE EXTRA CHECK, declared rather than implied:** `corepack pnpm run typecheck:tests` (read-only
default mode, writes nothing) because `tsc --noEmit`'s root program EXCLUDES `**/*.test.ts`
(`tsconfig.json`), which would have left the two fixtures with no type evidence at all. It exits 1
with TWO PRE-EXISTING reports in files this task does not touch —
`packages/wiki/src/ingest/web-error-redaction.test.ts` 1 diagnostic over its baseline of 0, and
`test/viewer-graph.test.ts` decreased 11 → 0 and needing a baseline refresh — and ZERO diagnostics in
any changed file. That check is also what caught the interrupted earlier attempt's real defect:
`launch()` returned no `argv` while `Running` required it (TS2741), now `argv: captured.argv`.
`git status --short` → exactly the granted paths: `M packages/api/src/host/stacks-declaration.test.ts`,
`M test/fixtures/launcher-harness.ts`, `M test/fixtures/run-cli-server.ts`,
`M odd/tasks/wiki-topology-flip.md`.

**7. STATE OF THE TREE WHEN I STARTED, and what I did with it.** HEAD was `c96b31f4` as briefed, and
three paths were ALREADY modified — exactly the ones this task may touch, i.e. an interrupted earlier
attempt at T16. I named it, read all of it, built on it instead of reverting it, and corrected three
defects in it: the missing `argv` on `launch()` (a type error nothing in the reported checks would
have seen, since `tsc --noEmit` skips test files); a NEW eleventh lint excess, `max-lines-per-function`
on `awaitReadiness` at 44 counted lines, fixed by extracting `expireWatch`
(`test/fixtures/run-cli-server.ts:325`) so the state machine is back under the ratchet with the
expiry in one shape; and a claim in the `STOP_DEADLINE_MS` comment that no covered case waits on it,
replaced with the verified truth that `spawnHostToExit` has exactly one caller, outside these files.
Two required fields were also missing from both expiry messages — the governing test timeout and, in
the CLI-server fixture, the awaited pattern — and both are now quoted (`run-cli-server.ts:372`,
`launcher-harness.ts:288`). **Every `path:line` in the new comments and in this entry was re-read from
the file in this session and the line pasted next to it**; the assignment's own anchors
(`stacks-declaration.test.ts:209`, `run-cli-server.ts:140/:160`) were re-derived rather than copied,
and where a citation drifted after an edit it was corrected (`:310`/`:315`/`:325`/`:268`).

**NOT RUN, declared rather than implied.** The full suite: barred by this task's brief for the
instrument-noise reason, and the gate of record is commissioned separately — **T10 stays pending**.
No mutation pin: no rule here is a comparison, so S10 does not apply; the visible RED is the
forced-expiry proof above, which is an OBSERVED failure on a NAMED population (a stub child that never
prints readiness, in two suites), followed by the observed GREEN. No production file changed, so no
behaviour changed and no witness needed re-pinning. Budget moves affect other consumers of the two
fixtures by LOWERING a ceiling only (25 000/20 000 against 30 000), and no base-versus-change
differential over those suites was run for that reason: every observed boot in the focused runs took
1.3-1.8 s, and the check that would prove it exhaustively is the gate T10 owns. The scratch directory
`/tmp/t16-scratch-dPDyFl` (238 MB, outside the worktree, with the lowered budgets and the stub
`dist/api.js`) is LEFT IN PLACE for the reader; the parent removes it, along with
`/tmp/t16-digest-before.txt`, `/tmp/t16-digest-after.txt`, `/tmp/t16-scratch-path.txt` and
`/tmp/t16-stub-path.txt`.

T16 is `done` on the evidence above, `Commit: pending close-out`, and nothing was committed. No SHA was
invented and T10 was not touched.

**L20** (T17, worker): THE READINESS-EXPIRY DIAGNOSIS AND ITS BUDGET GUARD ARE NOW PINNED, so the
mechanism cannot regress into the silence three gate runs were spent learning to hear. Serves **S13**
(the green that a diagnosis-free run produces is worth exactly as much as the diagnosis's
persistence, and nothing asserted it); linked to **S9** because the instrument it freezes is the one
S9's failed-run record is read with. **T10 STAYS PENDING** and nothing here reports the gate by
proxy. **Test-only:** one new test file, two fixture seams, no production file, no assertion in the
ten topology suites touched.

**1. WHY A PIN WAS OWED AND NOT A COMMENT.** `cc9e03d4` made a slow child report its own expiry, and
the flip's gate then went green with nothing fired. A payload nobody asserts is a payload the next
edit may delete while every suite stays green — the mechanism would still be *described* by the
fixtures' doc blocks and no longer *exist*. So both rules are asserted in a file that can FAIL:

1. **THE EXPIRY PAYLOAD.** `readinessBudgetExpired` in `test/fixtures/launcher-harness.ts` and its
   CLI-server counterpart in `test/fixtures/run-cli-server.ts` must build text carrying ALL of: the
   MEASURED milliseconds, the BUDGET in ms, `waited for:`, `spawned:`, `<<<stdout`, `<<<stderr`. The
   assertion is on the BUILT STRING (`harnessExpiry({…}).message`), with a SYNTHETIC measurement
   passed in, so there is no spawned process, no timer and no wall clock anywhere in the file; and
   because the measurement is a parameter, two different measurements must yield two different
   messages, each printing its own number and neither printing the other's.
2. **THE GUARD.** A readiness budget greater than or equal to the governing test timeout is
   UNREPRESENTABLE. Both fixtures now expose the pairing as
   `readinessBudgetBelowTestTimeout(budgetMs, governingTestTimeoutMs)`, which THROWS when
   `budgetMs >= governingTestTimeoutMs` and returns the budget unchanged otherwise; each fixture
   calls it at import with the numbers it actually ships. The file asserts the refusal for the EQUAL
   case (`30 000` against `30 000`) and the ABOVE case (`REAL_TEST_TIMEOUT_MS + 1`), the admission
   and unchanged return for a strictly smaller budget, and that each fixture's SHIPPED budget
   (`20 000` launcher, `25 000` CLI-server) is admitted against the timeout vitest really applies.

**2. THE SEAM, AND WHY IT IS A FUNCTION AND NOT A KNOB.** The check used to be an anonymous
`if (!(BUDGET < GOVERNING)) throw` at module scope, which nothing could exercise: a test cannot
re-import the module with a bad pairing without an injection point, and an injection point that
overrode the budget would be exactly the shape that restores the race the budget prevents. Extracting
it keeps the refusal (the message bytes are the base's, with the parameter names in place of the
constants) and makes it callable. Two exports per fixture are new — `GOVERNING_TEST_TIMEOUT_MS` and
the shipped budget constant — and the budget constants are now the guard's **RETURN** rather than
literals, so a pairing that inverted could not be written without also not loading. The builders
gained `export` only; their code is unchanged. Nothing in either fixture gained an option, argument,
environment variable or default: **the wrong pairing still cannot be expressed, and no new way to
state a budget exists.**

THE PIN'S OWN LIMIT, stated rather than implied: deleting the module-level CALL while keeping the
literal `20 000` is not observable from a test without that forbidden knob. What IS observable, and
what mutation (b2) below demonstrates, is that the refusal is live on the import path — a fixture
shipping `30 000` fails to load with the guard's own message — and mutation (b) demonstrates that
deleting the refusal itself fails this file.

**3. RED, OBSERVED BEFORE THE SEAM EXISTED.** `node node_modules/vitest/vitest.mjs run
test/readiness-expiry-diagnosis.test.ts` → exit 1, `Test Files 1 failed (1)`, `Tests 8 failed (8)`:

```
TypeError: (0 , readinessBudgetExpired) is not a function
TypeError: (0 , readinessBudgetBelowTestTimeout) is not a function
AssertionError: expected 'admit is not a function' to contain 'the readiness budget (30000ms)'
→ expected [Function] to not throw an error but 'TypeError: admit is not a function' was thrown
AssertionError: expected undefined to be 30000 // Object.is equality
```

The last line is the pin working on the runner itself: the test reads the REAL `testTimeout` from
`vitest.config.ts` (`import vitestConfig from "../vitest.config.js"`, value `30 000`) precisely
because both fixtures restate that number, and a restatement that drifts would let a budget equal to
the real deadline pass a guard comparing against a stale one. **GREEN** after the seam: same command
→ exit 0, `Test Files 1 passed (1)`, `Tests 8 passed (8)`.

**4. THE MUTATIONS — each on a SCRATCH COPY outside the worktree, each restored byte-exactly.** The
copy is `/tmp/t17/scratch-5t6ZAn` (rsync of this tree with `node_modules` symlinked; the worktree was
never mutated). Digests of the two fixtures in the WORKTREE, taken before any mutation and identical
afterwards and in the restored copy (`sha256sum`):

```
687182ea62ca8d10c1785572215a7a28aa9278a877e059b2d12826a40eabba53  test/fixtures/launcher-harness.ts
c9bcb0daf9d8395cf7cb7d69db8a42ef045c6fe94f8e6fbc047e07855ac7d793  test/fixtures/run-cli-server.ts
```

**(a) DROP THE BUDGET FROM THE MESSAGE** — `, against a ${budgetMs}ms readiness budget and a` →
` and a`, in BOTH builders. `Tests 2 failed | 6 passed (8)`:

```
FAIL … > the readiness-expiry payload > names the measured wait, the budget, the pattern, the command line and both delimited streams
AssertionError: expected 'the host never printed its readiness …' to contain 'a 1500ms readiness budget'
FAIL … > the readiness-expiry payload > carries the same six fields in the CLI-server fixture's voice, labelled with what waited
AssertionError: expected 'viewer never printed its readiness li…' to contain 'a 1500ms readiness budget'
```

**(b) DELETE THE GUARD** — the `if (…) throw` body removed from `readinessBudgetBelowTestTimeout` in
BOTH fixtures, leaving `return budgetMs`. `Tests 2 failed | 6 passed (8)`:

```
FAIL … > the readiness budget guard > refuses a budget EQUAL to the governing test timeout
Error: expected the readiness-budget guard to refuse this pairing, but it admitted it
FAIL … > the readiness budget guard > refuses a budget ABOVE the governing test timeout
Error: expected the readiness-budget guard to refuse this pairing, but it admitted it
```

**(b2) THE IMPORT-TIME REFUSAL IS LIVE** — both fixtures made to ship a `30 000` budget through the
guard. `Test Files 1 failed (1)`, `Tests no tests`:

```
Error: the readiness budget (30000ms) must be strictly below the test timeout that governs a case (30000ms, vitest.config.ts:4), or the wait can never report before the runner kills the case
```

**Restore and green control:** the two files were copied back from the worktree into the scratch copy,
their `sha256sum` re-checked against the digests above (identical), and the same command re-run there
→ `Test Files 1 passed (1)`, `Tests 8 passed (8)`.

**5. THE CENSUS RECONCILIATION — NO COUNT AND NO ORPHAN ROW WAS EDITED, and that is a finding, not an
omission.** `node node_modules/vitest/vitest.mjs run test/package-selection-union.test.ts`, before and
after the new file, verbatim:

```
before: selection buckets: @repo/foundation=899 @repo/wiki=821 @repo/kg=1030 @repo/api=76 meta=83 orphan=41 uncovered=0 collected=1378 distinct=1378 multiPackage=891
after:  selection buckets: @repo/foundation=900 @repo/wiki=822 @repo/kg=1031 @repo/api=76 meta=83 orphan=41 uncovered=0 collected=1379 distinct=1379 multiPackage=892
```

Both runs PASS (`Test Files 1 passed (1)`, `Tests 12 passed (12)`), so neither of the two failures the
assignment anticipated occurred: the contract asserts its population against the freshly collected
list rather than a literal, and the new file is **not an orphan** — its import closure reaches
`@repo/wiki` through `test/fixtures/launcher-harness.ts`'s
`packages/wiki/src/dimensions/activation.js`, and the four package surfaces each claim it
(foundation 899→900, wiki 821→822, kg 1030→1031, multiPackage 891→892). `orphan` stayed at 41 and
`uncovered` at 0, so **`test/package-selection-union.test.ts` was not touched at all** — no threshold
widened, no `FROZEN_ORPHANS` row minted, no bare filename pasted. The population delta the assignment
asked for: **files 1378 → 1379**.

**6. WHY THE FILE LIVES AT THE ROOT OF `test/`.** Its subject is TEST INFRASTRUCTURE shared across
trees that no package owns: the launcher harness serves `packages/api/src/main.test.ts` and
`packages/api/src/boot-review-surfaces.test.ts`, the CLI-server fixture serves
`test/viewer-server.test.ts` and `packages/api/src/host/stacks-declaration.test.ts`. Under any one
package the assertion about the harness would be handed to that package's filter; at the root it is
attributed by its import closure like every other cross-cutting pin (`test/hooks-wiring.test.ts`,
`test/vendor-preflight-failfast.test.ts`). `test/readiness-expiry-diagnosis.test.ts`: **196 lines**,
every function and every case under the ratchet's 39.

**7. CHECKS ACTUALLY RUN, with their scope.** All on this tree, none in the background:

- `node node_modules/vitest/vitest.mjs run test/viewer-host.test.ts packages/api/src/host/stacks-declaration.test.ts test/topology-flip-divergence.test.ts test/topology-flip-surfaces.test.ts test/topology-flip-witnesses.test.ts test/wiki-topology-materialized-by-production.test.ts test/wiki-topology-repair-materializes.test.ts test/dimensions/wiki-projection-sole-writer.test.ts test/dimensions/wiki-topology-rows.test.ts`
  → exit 0, `Test Files 9 passed (9)`, `Tests 44 passed (44)`. Every recorded number line is
  BYTE-IDENTICAL to the record: `[POPULATION CORPUS-1 PRE-FLIP BODIES] edges 4 nodes 4 excluded edges
  0 excluded nodes 1`, `[POPULATION CORPUS-1 LOG FOLD] edges 2 nodes 3 excluded edges 0 excluded nodes
  0`, `[POPULATION CORPUS-2 PRE-FLIP BODIES] edges 25 nodes 22 excluded edges 0 excluded nodes 0`,
  `[POPULATION CORPUS-2 LOG FOLD] edges 19 nodes 20 excluded edges 0 excluded nodes 0`, both
  `[NUMBER … EDGES]` lines at `bodies_not_in_log edges 0 nodes 0 [] | log_not_in_bodies edges 0 nodes
  0 []`, `[NARROWING CORPUS-1 RHS TARGETS] … edges removed 1 … narrowed edges 3` and
  `[NARROWING CORPUS-2 RHS TARGETS] … edges removed 2 … narrowed edges 23`.
- `node node_modules/typescript/bin/tsc --noEmit` → exit 0, no diagnostics.
- `corepack pnpm run typecheck:tests` → exit 1 with the SAME TWO pre-existing reports L19 recorded and
  NOTHING else: `packages/wiki/src/ingest/web-error-redaction.test.ts: 1 diagnostics exceeds baseline
  0` and `test/viewer-graph.test.ts: diagnostics decreased from 11 to 0; update the baseline`. This
  file does not appear in that log at all: **0 diagnostics**, which is the only status it can have.
- `corepack pnpm run lint` → exit 1 with EXACTLY the ten inherited excesses L18 lists
  (`document-consolidation.ts:214` and `:427`, `flip-certificate.ts:641` and `:494`,
  `live-projection.test.ts:182`, `verdict-writers.test.ts:126`, `source-forget.test.ts:610` and
  `:431`, `reclassify.test.ts:541`, `page-removal-retires-graph.test.ts:475`) and ZERO lines naming
  `test/readiness-expiry-diagnosis.test.ts`, `test/fixtures/launcher-harness.ts` or
  `test/fixtures/run-cli-server.ts`. Declared beyond the contract because the diff moves code in two
  SHARED fixtures: the guard's per-function length and the two files' non-comment line counts are
  inside the ratchet, which is why the ratchet reports nothing about them.
- THE DIFFERENTIAL OVER EVERY CONSUMER OF THE TWO FIXTURES, because the moved guard is shared code
  the request did not name. Every file that imports `fixtures/launcher-harness` or
  `fixtures/run-cli-server` was run: the required nine (above, 44), the viewer/host batch
  (`viewer-envelope`, `viewer-fonts`, `viewer-health`, `viewer-pages-stack-scope`,
  `viewer-query-frontmatter`, `viewer-reviews-api`, `viewer-server-security`, `viewer-server`,
  `commands/host-command`, `packages/api/src/main-subcommand-flags` → `Test Files 10 passed (10)`,
  `Tests 90 passed (90)`), the api batch (`packages/api/src/main`, `boot-review-surfaces`,
  `first-stack-acceptance`, `serve-bind`, `test/host/ingest-job-lint-payload` → `Test Files 5 passed
  (5)`, `Tests 24 passed (24)`) and the mcp batch (`mcp-auth-policy`, `no-graph-inventory`,
  `one-image-both-mcp-surfaces`, `stdio-closed-stdin-lg-call`, `stdio-database-handle-lifecycle`,
  `stdio-self-served-kg`, `test-partition` → `Test Files 7 passed (7)`, `Tests 36 passed (36)`). Four
  batches, 31 existing suites, 194 cases, all green — no consumer's stdout, stderr or exit code moved,
  so the seam is behaviour-neutral for every suite that was already waiting on these budgets.

**NOT RUN, declared rather than implied.** The full suite: barred by this task's brief (a window is
commissioned separately) and the gate of record is T10's, which stays pending. No production file
changed, so no reversibility run and no production witness re-pinning was owed: the only state these
two fixtures carry is a constant, and `git checkout -- test/fixtures/launcher-harness.ts
test/fixtures/run-cli-server.ts` plus deleting the new test file restores the base exactly.

**RISKS, stated rather than hidden.** (1) The guard is now a duplicated function in two sibling
fixtures instead of two duplicated `if` blocks — the same duplication in a new shape, deliberately
kept because a fixture that imported its sibling would couple two independent spawn stories; the
duplication MEASUREMENT (fallow) was not run, because no authorized command covers it. (2) The pin
constrains the payload's FIELDS, not their wording beyond the six the rule names: a future edit may
reword a sentence and stay green, and that is the rule as given. (3) The scratch copy
`/tmp/t17/scratch-5t6ZAn` (237 MB, with `node_modules` symlinked and the mutated files restored) is
LEFT IN PLACE for the reader, along with `/tmp/t17/digest-before.txt`,
`/tmp/t17/scratch-path.txt`, `/tmp/t17/nine-suites.log`, `/tmp/t17/typecheck-tests.log` and
`/tmp/t17/lint.log`; the parent removes them.

`git status --short` → exactly the granted paths: `M test/fixtures/launcher-harness.ts`,
`M test/fixtures/run-cli-server.ts`, `?? test/readiness-expiry-diagnosis.test.ts`,
`M odd/tasks/wiki-topology-flip.md`. **T10's row is untouched**, as directed. T17 is `done` on the
evidence above, `Commit: pending close-out`, and nothing was committed. No SHA was invented.

**L21** (T18, worker): THE SILENT NO-DATABASE SKIP IS NOW UNREACHABLE IN THE FLIP'S OWN SUITES AND
REFUSED TREE-WIDE, so the defect this feature declared fixed twice cannot come back by the route it
came back the first time. Serves **S13** (the gate of record is worth what its population is worth,
and a population that silently skips its number-carrying cases is a gate that reports a green nobody
measured); linked to **S9**, whose instrument it freezes. **Test-only:** two test files and this
record. No production file changed, no assertion in the ten topology suites touched, **T10 stays
pending** and nothing here reports the gate by proxy.

**Part 1 — the five conversions, before and after, verbatim.** T13 converted
`test/topology-flip-divergence.test.ts` and left its SIBLING alone: five `it.skipIf(!harness.reachable)`
in `test/topology-flip-surfaces.test.ts` at `:58`, `:76`, `:88`, `:109`, `:140`. Each one is now the
same shape the divergence suite uses (`requireDatabase()` at the top of the case, `:87` there and
`:98` in `test/topology-flip-witnesses.test.ts`), and no case, assertion, printed line or ordering
moved:

| was | is | case |
| --- | --- | --- |
| `it.skipIf(!harness.reachable)(` `:58` | `it(` + `requireDatabase();` at `:88` | `produces the three surfaces of ONE staged run, one labelled count line each` |
| `it.skipIf(!harness.reachable)(` `:76` | `it(` + `requireDatabase();` at `:107` | `AGREEMENT, never sufficiency: the log's fold and the materialized tables hold the same topology` |
| `it.skipIf(!harness.reachable)(` `:88` | `it(` + `requireDatabase();` at `:120` | `reports BODIES' ghost population separately from its edges, and it is non-empty here` |
| `it.skipIf(!harness.reachable)(` `:109` | `it(` + `requireDatabase();` at `:142` | `P_stack partitions every surface, and the excluded rows are the ones the predicate names` |
| `it.skipIf(!harness.reachable)(` `:140` | `it(` + `requireDatabase();` at `:174` | `keeps no validity instant in any captured payload, because a timestamp is not content` |

The added gate, verbatim (`test/topology-flip-surfaces.test.ts:72-76`):

```
function requireDatabase(): void {
  expect(harness.reachable, "no database reached this worker: the captured surface is void").toBe(
    true,
  );
}
```

The sixth case (`P_stack BITES`) legitimately needs no database — it takes a hand-built surface — so
it stays ungated and the file's header now says so in a `## No case tolerates an absent database
(F3, completed by T18)` section. `git diff --numstat test/topology-flip-surfaces.test.ts` answers
`37 5`: five heads replaced, five `requireDatabase();` lines added, one doc section and one function.

**Part 2 — the guard's HOME, and why it is the second-best one rather than the preferred one.**
`test/package-selection-union.test.ts` was the preferred home and it was MEASURED and refused, not
skipped. Two reasons, in the order the record owes them:

1. **Its contract is the union guarantee, not the content of a test file.** Its own words
   (`:2-3`): *"Pin the union guarantee: every collected test belongs to a task surface"*, asserted as
   `packages`/`meta`/`orphan`/`uncovered` buckets plus disjointness between them. Everything it
   asserts is about ATTRIBUTION; nothing in it is a statement about what a test file contains.
2. **The mechanical obstacle is harder than the subject mismatch.** `max-lines` is 399 non-comment
   lines (`eslint.config.mjs:277`), that file already measures **290**, and this gate costs 135 lines
   of scanner plus a 77-entry frozen inventory: with the scanner and an EMPTY inventory the file
   already reported `test/package-selection-union.test.ts:702:1 error File has too many lines (425).
   Maximum allowed is 399 max-lines` — an ELEVENTH excess, where this feature may inherit ten and add
   none. Compacting the inventory to a digest still lands at 427, so there is no version of this gate
   that fits there without shrinking the union guard itself, which is a refactor of a surface this
   task does not own. The census file was therefore restored and is **byte-identical to HEAD**
   (`sha256 06d0509553f4bf4256289ba39e56017937fe00db564b025dbc82a24f04dc315c`, `git diff --quiet`
   agrees, `git status --short` does not list it).

So the guard lives in `test/dimensions/wiki-projection-sole-writer.test.ts` — the repository's other
TEXT-CENSUS pin — as a new `describe` block appended after S3's. Its population is the same one the
census prints, taken from the runner itself: `corepack pnpm exec vitest list --filesOnly --json`,
**1379 files**, never a glob, for the reason the census file gives about its own universe
(`vitest.config.ts` decides what a run executes, and a scan that described a different tree would
describe a tree nobody runs). The census is taken ONCE (`SKIP_CENSUS`) and every case reads it.

**What the census SEES, verbatim from the block's own `## The forms this SEES`:**

1. the literal form — `.skipIf(!harness.reachable)` on any receiver (`it`, `test`, `describe`, or an
   alias of one) and any negation of a `.reachable` property: `!env.reachable`,
   `!provisionEnvStack(...).reachable`;
2. the same predicate spelled through an identifier the file binds itself — the
   `const { db, reachable } = harness` shape `test/resolver-emission.test.ts` uses — because each
   `const` binding is substituted into the condition before it is judged, transitively and to a depth
   of three;
3. a call to a reachability probe by that name, e.g. `skipIf(!(await wikiReachable("label")))`,
   because the substituted condition carries `reachable` in any casing;
4. `it.skipIf` as well as `test.skipIf` and `describe.skipIf`: the receiver is not part of the
   pattern, only the `.skipIf(` call is.

Comments are STRIPPED before the scan (comment bytes replaced one-for-one with spaces, so line numbers
survive), so the doc blocks that QUOTE the deleted shape are prose and not uses. That is not cosmetic:
without it the census would forbid writing the defect down, and it is why this run's number is 265
rather than the 272 a naive `grep` finds — the difference is exactly seven prose mentions, one of them
`test/topology-flip-divergence.test.ts:22`, whose `## No case tolerates an absent database (F3)`
section has to be able to say what the four cases USED to be.

**What it CANNOT see, declared rather than implied** (quoted from the block's `## The forms this
CANNOT see`):

- a condition computed AWAY from its binding: `describe.skipIf(skipped !== "")` in
  `test/compile-pending-embeddings-resolved.test.ts` and
  `test/compile-candidate-seam-resolved.test.ts`, where `skipped` comes from a probe helper the scan
  cannot follow;
- a computed alias of the GATE rather than of its condition: a `const dbIt = it.skipIf(...)`, a helper
  that wraps that call and is invoked under another name, or `it.skip` chosen by a ternary on
  reachability — none of those contains a `.skipIf(` call site at all;
- reachability spelled without the word: `skipIf(!up)`, `skipIf(probe() === false)`;
- a `//` inside a regex literal truncates the rest of that line, which could hide a site on it.

**The frozen inventory, and its direction.** The tree already carries the shape at **265 sites across
77 collected files**; repairing them is a repository-wide conversion of gate call sites, which this
feature neither asked for nor may absorb, and leaving the census out is what let the shape come back
twice. So the existing sites are frozen per file and count, with the direction the orphan ratchet in
the other file states: a NEW site or a RAISED count is the defect ARRIVING and the repair is
`requireDatabase()` in that file, never a new row; a LOWER count is a decrease and the row must be
lowered. Both directions are asserted (`skipDrift`), so a stale entry fails too. The three flip suites
are additionally named in `NO_DATABASE_SKIP_FORBIDDEN_IN` and asserted to hold ZERO, so no refresh of
the inventory can re-admit them — that is the half that makes the shape unreachable rather than merely
unused. One detail worth recording because it would otherwise look like a bug: the reach case builds
its probe call from `SKIP_NAME` (`it.${SKIP_NAME}(...)`) so the HOST FILE does not spell the shape it
censuses; a literal probe would make the census report its own file as an undeclared offender.

**RED 1 — the guard FAILS on the shape, naming the file and the line.** On a scratch copy
(`/tmp/t18/scratch-IJsdMd`, rsync of this tree with `node_modules` symlinked; the worktree was never
mutated), `it.skipIf(!harness.reachable)(` was re-inserted into `test/topology-flip-surfaces.test.ts`
at `:85`, and the guard's file was run. Two cases failed, both quoting the offender:

```
 FAIL  test/dimensions/wiki-projection-sole-writer.test.ts > the no-database skip census — a test may not hide behind an absent database > measures a real population and prints it, and the flip's own suites carry no site
AssertionError: the flip's own suites may not gate a case on the database's reachability: expected [ Array(1) ] to deeply equal []
+ [
+   "test/topology-flip-surfaces.test.ts:85 :: !harness.reachable",
+ ]

 FAIL  test/dimensions/wiki-projection-sole-writer.test.ts > ... > refuses a site that is not in the frozen inventory, and refuses to let the inventory go stale
AssertionError: a no-database skip in a file that never had one: convert it to requireDatabase(), not a new row: expected [ Array(1) ] to deeply equal []
+ [
+   "test/topology-flip-surfaces.test.ts:85 :: !harness.reachable",
+ ]

 Test Files  1 failed (1)
      Tests  2 failed | 5 passed (7)
```

The scratch copy needed one env pair to run at all, recorded because it is a property of the guard
rather than of the copy: the census spawns `corepack pnpm exec vitest list`, and a copied tree makes
pnpm 11 decide its dependencies are stale (`[ERROR] Command failed with exit code 1: … pnpm.mjs
install`, from `runDepsStatusCheck`). With `COREPACK_ENABLE_PROJECT_SPEC=0
npm_config_verify_deps_before_run=false` the spawn answers `1379` files and the guard runs. In the
worktree, where `node_modules` is real, no env is needed.

**RED 2 — the DEFECT itself, reproduced on the HEAD version of the file, under a forced-unreachable
database.** `git show HEAD:test/topology-flip-surfaces.test.ts` written into the scratch copy and run
with `LLMWIKI_TEST_ALLOW_NO_DATABASE=1 LLMWIKI_TEST_DATABASE_URL=postgresql://test:test@127.0.0.1:1/none`
(the documented opt-out plus the address nothing listens on):

```
[test-database] LLMWIKI_TEST_DATABASE_URL is set; no container started
test/fixtures/kg-postgres.ts: this process's per-run database: every case in this file will be skipped.
 ✓ test/topology-flip-surfaces.test.ts (6 tests | 5 skipped) 6ms
 Test Files  1 passed (1)
      Tests  1 passed | 5 skipped (6)
```

Exit 0, five skips, and NOT ONE `[BODIES]`/`[FOLD]`/`[TABLES]`/`[P_stack …]` line printed: the green
that asserts nothing, which is the defect T13 fixed in the sibling and T18 fixes here.

**RED 3 — the same run over the CONVERTED file, same env, is loud.** `Tests 5 failed | 1 passed (6)`,
each failure the same assertion reached from a different case:

```
 FAIL  test/topology-flip-surfaces.test.ts > produces the three surfaces of ONE staged run, one labelled count line each
AssertionError: no database reached this worker: the captured surface is void: expected false to be true // Object.is equality
 ❯ requireDatabase test/topology-flip-surfaces.test.ts:73:94
 ❯ test/topology-flip-surfaces.test.ts:88:5
```

and the four others at `:107`, `:120`, `:142`, `:174` — the five converted cases, each able to fail for
its real reason instead of skipping. The one that passes is `P_stack BITES`, which needs no database by
construction.

**GREEN controls, and the byte-exact restoration.** With a database the converted file is `Test Files 1
passed (1)`, `Tests 6 passed (6)`, and its recorded numbers are byte-identical to the HEAD version's:
both runs were captured to `/tmp/t18/printed-head.txt` and `/tmp/t18/printed-converted.txt` and
`diff` between them, with the `[test-database]` line excepted because it carries a per-run container
name and port, is EMPTY —

```
[BODIES] edges 3 nodes 5 ghosts 1
[FOLD] edges 2 nodes 3
[TABLES] edges 2 nodes 3
[AGREEMENT, not sufficiency] fold vs tables: {"edges":2,"nodes":3,"same":true}
[P_stack BODIES] edges 3 nodes 4 excluded edges 0 excluded nodes 1 named concepts/Ratio 3:1
[P_stack FOLD] edges 2 nodes 3 excluded edges 0 excluded nodes 0 named none
[P_stack TABLES] edges 2 nodes 3 excluded edges 0 excluded nodes 0 named none
```

Restoration is by construction here and therefore needs no revert command: every mutation lived in
the scratch copy, so nothing in the worktree was ever changed and then restored. The digests of the two
touched files in the WORKTREE, taken at the end of the task and identical across every run above
(`sha256sum`):

```
262e5a0ce9c758d83c3207aace21dbaf53a9588dd906de698f33073894810741  test/topology-flip-surfaces.test.ts
fe28c552bc70ed71ce8afa63b11ea0b72db6b30621d93ddbbd811813e641635b  test/dimensions/wiki-projection-sole-writer.test.ts
06d0509553f4bf4256289ba39e56017937fe00db564b025dbc82a24f04dc315c  test/package-selection-union.test.ts (== HEAD)
```

**The census line, verbatim, proving the population did not move** (this gate describes the population
the other file just described, so a movement here would invalidate both):

```
selection buckets: @repo/foundation=900 @repo/wiki=822 @repo/kg=1031 @repo/api=76 meta=83 orphan=41 uncovered=0 collected=1379 distinct=1379 multiPackage=892
```

`collected=1379` — unchanged, because this task ADDS NO TEST FILE: the guard lives inside an existing
one, so the population it censuses is the population it just measured. The guard's own line, printed
on every run:

```
no-database skip census: files=77 sites=265
```

Checks actually run, exact commands and observed results:

- `node node_modules/vitest/vitest.mjs run test/topology-flip-surfaces.test.ts
  test/package-selection-union.test.ts test/topology-flip-divergence.test.ts
  test/topology-flip-witnesses.test.ts test/wiki-topology-materialized-by-production.test.ts
  test/wiki-topology-repair-materializes.test.ts test/viewer-graph-unavailable.test.ts
  test/readiness-expiry-diagnosis.test.ts` -> exit 0, `Test Files 8 passed (8)`,
  `Tests 39 passed (39)`, with the two census lines above printed.
- `node node_modules/vitest/vitest.mjs run test/dimensions/wiki-projection-sole-writer.test.ts` -> exit
  0, `Test Files 1 passed (1)`, `Tests 7 passed (7)` (the guard's home, run separately because it is
  not in the list above).
- `node node_modules/typescript/bin/tsc --noEmit` -> exit 0, no diagnostics.
- `corepack pnpm run typecheck:tests` -> the TWO pre-existing reports and nothing else:
  `packages/wiki/src/ingest/web-error-redaction.test.ts: 1 diagnostics exceeds baseline 0` and
  `test/viewer-graph.test.ts: diagnostics decreased from 11 to 0; update the baseline`. Neither
  touched file is named.
- `corepack pnpm run lint` -> exit 1, exactly the TEN inherited excesses, unchanged
  (`document-consolidation.ts` ×2, `flip-certificate.ts` ×2, `live-projection.test.ts`,
  `verdict-writers.test.ts`, `source-forget.test.ts` ×2, `reclassify.test.ts`,
  `page-removal-retires-graph.test.ts`). `node node_modules/eslint/bin/eslint.js` over the two touched
  files alone -> exit 0. The sole-writer file measures 368 of the 399 counted lines.

Not run, declared rather than implied: T10's gate of record (it must run on the FINAL tree, in a
window the Manager agrees, and nothing here reports it by proxy), any mutation pin over a COMPARISON
(this task's rule is a census, and its ability to fail was observed by RED 1 rather than by a pin), and
the full suite (`turbo run test --filter=//`).

`git status --short` -> exactly the granted paths: `M test/topology-flip-surfaces.test.ts`,
`M test/dimensions/wiki-projection-sole-writer.test.ts`, `M odd/tasks/wiki-topology-flip.md`;
`git rev-parse HEAD` = `f1336deb07464b526dcc49f99f1b9935b1dc4d94`. Scratch left in place for the parent
to remove: `/tmp/t18` (the scratch copy `/tmp/t18/scratch-IJsdMd`, the captured runs, the generated
inventory and the scan prototype). T18 is `done` on the evidence above, `Commit: pending close-out`,
and nothing was committed. No SHA was invented.

**L22** (T18b, worker): THE T18 SCANNER FAILED THE PRE-COMMIT GATE, AND ONE COMMENT NAMED THE WRONG HOME.

The gate that blocked the close-out, verbatim, before any change:

```
Fallow CI: 0 dead-code, 3 complexity, 0 duplication introduced since 9af40d0575cd2b9c5a142bd371d00c858ad01271 (verdict fail; 0 dead-code, 0 complexity, 0 duplication inherited, not counted)
```

All three findings were NEW and all three were T18's census helpers in
`test/dimensions/wiki-projection-sole-writer.test.ts`. Measured per function with
`./node_modules/.bin/fallow --root <a tree holding only the pre-move file> health`:

```
    :493 withoutComments CRITICAL
          17 cyclomatic   23 cognitive   30 lines
         306.0 CRAP
    :465 firstArgument CRITICAL
          12 cyclomatic   16 cognitive   19 lines
         156.0 CRAP
    :525 bindingsOf CRITICAL
          11 cyclomatic   12 cognitive   13 lines
         132.0 CRAP
```

The cyclomatic and cognitive figures are the gate's; the CRAP figures come from that isolated tree,
where the file's exports have no references, and the changeset audit is what counts.

NO SUPPRESSION. `// fallow-ignore-next-line complexity` was rejected on the rule that a bypass in
reviewed material is worse than the finding, so every number above was lowered by writing a smaller
function:

- `withoutComments` (17 cyclomatic, 23 cognitive) was a hand-rolled character loop doing three jobs:
  quote state, `//` to end of line, and `/* */` blanking. It is DELETED, not moved: the repository
  already had `test/fixtures/strip-comments.ts` (used by `test/genericity-grep-gate.test.ts` and
  `test/profile-posix-path-gate.test.ts`) doing exactly this with one regex and a length-preserving
  blank, so the scanner imports that instead of carrying a second copy — which is also what keeps the
  move clear of a duplication finding.
- `firstArgument` (12 cyclomatic, 16 cognitive) walked one character at a time and asked "are you a
  quote, an opener or a closer?" for every character, including inside strings. It is now
  `firstArgumentOf`: a sticky `TOKEN` regex consumes a whole quoted literal or one bracket, the loop
  falls back to a single character only where nothing token-shaped starts, and the depth is updated in
  two early-returning branches. Measured after: 6 cyclomatic, 9 cognitive.
- `bindingsOf` (11 cyclomatic, 12 cognitive) held two regex passes AND the destructuring-entry parser
  AND the binding loop. The entry parser is now `destructuredName`, the pattern-to-bindings mapping is
  `destructuredBindings` (map/filter/map over the split entries), and `bindingsOf` only collects.
  Measured after: 8 cyclomatic, 8 cognitive — lowered a second time after the first version landed at
  9, because "inside the threshold" is not the same as "well under it".
- The census itself is a pipeline of small names instead of one loop with a nested `if`:
  `skipCallSites` maps every `.skipIf(` match to a site, `lineOf` answers where it is, `expandOnce` is
  one substitution round and `substituted` is the three-round fixed point with an early break.
  `noDatabaseSkips` is three lines: strip the comments, take the sites, keep the ones whose
  substituted condition says `reachable`.

THE EXTRACTION. The scanner — with the `SkipSite` type, the gate pattern, the reachability word, the
binding patterns and the runner-population query — lives in the NEW non-test module
`test/fixtures/no-database-skip-census.ts`, 121 counted non-comment lines. A fixture module is not
COLLECTED, so the population it measures is unchanged: `vitest list --filesOnly --json` prints 1379
before and after. The pin file keeps the frozen per-file inventory assertion in both directions, the
forbidden-in assertion for the three flip suites, the reach case, and the blind-spot declaration; it
drops from 368 to 259 of the 399 counted lines and no longer needs `node:child_process`. The writer
scan (`SCAN_ROOTS`, `WRITE`, `walkDir`, `writeStatements`, `scanProduction`, `isProductionSource`)
was not touched. The blind-spot declaration now exists twice ON PURPOSE: authoritative beside the
scanner's forms-seen list, and restated in the pin so a reader of the pin never has to trust a file it
does not open.

NOTHING T18 CLAIMED IS IN DOUBT, AND NO BEHAVIOUR CHANGED IN THE MOVE. The evidence is not a reading of
the diff: the census prints the same two numbers it printed before (`files=77 sites=265`), the pin's
seven cases pass, its reach case still recognises all four seen forms and still refuses an unrelated
gate, a prose mention and a read of the flag, and the guard's ability to FAIL was re-proved from a
scratch copy (below) against the MOVED scanner, naming the same shape. The one behavioural difference
introduced is named rather than absorbed: a file with an UNTERMINATED block comment is left as-is by
the shared helper instead of being blanked to end-of-file, which can only make the census see more
text, never less.

THE ACCURACY DEFECT (part 2). The header section added to `test/topology-flip-surfaces.test.ts` said
`test/package-selection-union.test.ts` gates the census shape tree-wide. It does not. The gate is in
`test/dimensions/wiki-projection-sole-writer.test.ts`, and the comment now names that file and says in
one clause why the union file does not hold it: that file guards the union of task surfaces and
asserts nothing about what a test file CONTAINS, and a scanner placed there made it 425 lines against
the 399 counted-line limit — an eleventh `max-lines` excess this feature may not add.

THE HOOK ITSELF, observed and not proxied: `bash scripts/fallow-ci.sh` run to completion in the
foreground. Verdict line verbatim:

```
Fallow CI: 0 dead-code, 0 complexity, 0 duplication introduced since 9af40d0575cd2b9c5a142bd371d00c858ad01271 (verdict pass; 0 dead-code, 0 complexity, 0 duplication inherited, not counted)
```

Zero dead-code, zero complexity, zero duplication introduced: the finding count is 0. A whole-tree
`fallow --root . health` separately names none of the three touched files as a complexity hotspot.

THE GUARD CAN STILL FAIL, re-proved on a scratch copy (`/tmp/t18b-YoBgMz/tree`, a copy of this
worktree) with ONE line re-inserted into a collected flip suite,
`it.skipIf(!harness.reachable)("RED PROBE - removed again after this run", () => {});`, at line 80 of
`test/topology-flip-surfaces.test.ts`:

```
+   "test/topology-flip-surfaces.test.ts:80 :: !harness.reachable",
```

named twice: once by the forbidden-in case (`the flip's own suites may not gate a case on the
database's reachability`) and once by the undeclared-file case (`a no-database skip in a file that
never had one: convert it to requireDatabase(), not a new row`). Restored by copying the untouched file
back and verified byte-exactly: sha256
`d33ffee36ccbc51b11f36c9fda9b65e92ffc76a11bccf4a5e41c5263afafb280` before and after, and the re-run
prints `files=77 sites=265` with 7/7 cases green.

OPEN, AND OUTSIDE THIS TASK'S EDIT SURFACES. The extraction has a consequence T18 did not have to
face: the pin file now IMPORTS a module under `test/fixtures/`, one of `META_ROOTS` in
`scripts/package-selection.ts`, so the selection classifies it as `meta` instead of `orphan`.
`test/package-selection-union.test.ts` still lists it in `FROZEN_ORPHANS`, and its ratchet case
therefore fails:

```
FAIL  test/package-selection-union.test.ts > freezes the orphan ratchet so a new unreachable test cannot slip in silently
   -   "test/dimensions/wiki-projection-sole-writer.test.ts",
selection buckets: @repo/foundation=900 @repo/wiki=822 @repo/kg=1031 @repo/api=76 meta=84 orphan=40 uncovered=0 collected=1379 distinct=1379 multiPackage=892
```

The repair is one removal from that frozen list — the pin's entry plus the twenty-line comment that
explains it as "LEGITIMATELY ORPHAN ... its import closure is empty BY DESIGN" — and that file was NOT
granted. It is reported, not worked around: no import indirection was introduced to keep a bucket
label the tree no longer earns, because a dodge that preserves a stale claim is the same defect as a
suppression. `test/fixtures/no-database-skip-census.ts` is not collected, so `collected` is 1379 in
both runs, and this is the ONLY failure in the focused command.

Checks actually run, exact commands and observed results:

- `bash scripts/fallow-ci.sh` -> verdict pass, line quoted above, 0 findings.
- `node node_modules/vitest/vitest.mjs run test/dimensions/wiki-projection-sole-writer.test.ts
  test/topology-flip-surfaces.test.ts test/package-selection-union.test.ts
  test/topology-flip-divergence.test.ts test/topology-flip-witnesses.test.ts
  test/readiness-expiry-diagnosis.test.ts` -> `Test Files 1 failed | 5 passed (6)`,
  `Tests 1 failed | 41 passed (42)`; the single failure is the union ratchet recorded above, and the
  same run prints `collected=1379 distinct=1379`. The guard's own line, verbatim:
  `no-database skip census: files=77 sites=265`.
- THE CENSUS POPULATION: `node node_modules/vitest/vitest.mjs list --filesOnly --json` -> 1379 files
  before the extraction and 1379 after (the helper is not a test).
- `node node_modules/typescript/bin/tsc --noEmit` -> exit 0, no diagnostics.
- `corepack pnpm run typecheck:tests` -> exit 1 with the TWO pre-existing reports and nothing else
  (`packages/wiki/src/ingest/web-error-redaction.test.ts: 1 diagnostics exceeds baseline 0`,
  `test/viewer-graph.test.ts: diagnostics decreased from 11 to 0; update the baseline`).
- `corepack pnpm run lint` -> exit 1, exactly the TEN inherited excesses and NONE of the three touched
  files. Directly over the three, `node node_modules/eslint/bin/eslint.js` -> exit 0. Counted
  non-comment lines, measured with `max-lines` set to 1 over each file:
  `test/dimensions/wiki-projection-sole-writer.test.ts` 259 (was 368),
  `test/fixtures/no-database-skip-census.ts` 121, `test/topology-flip-surfaces.test.ts` 125 — every one
  under 399.

Not run, declared rather than implied: T10's gate of record (it must run on the FINAL tree, in a window
the Manager agrees), and the full suite (`turbo run test --filter=//`).

`git status --short` -> only the granted paths plus the one new helper:
`M odd/tasks/wiki-topology-flip.md`, `MM test/dimensions/wiki-projection-sole-writer.test.ts`,
`MM test/topology-flip-surfaces.test.ts`, `?? test/fixtures/no-database-skip-census.ts`.
`git rev-parse HEAD` = `f1336deb07464b526dcc49f99f1b9935b1dc4d94`. Scratch left in place for the parent
to remove: `/tmp/t18b-YoBgMz` (the copied worktree under `tree/`, the digest record, and the pre/post
health trees). T18b is `done` on the evidence below, `Commit: pending close-out`, and nothing was
committed. No SHA was invented.

**RULING APPLIED (owner, option a).** The `FROZEN_ORPHANS` entry for
`test/dimensions/wiki-projection-sole-writer.test.ts` is retired as a DECREASE, not a relaxation: the
pin gained a REAL import edge into a `META_ROOTS` directory (`test/fixtures/`), so `meta` — the bucket
that exists for "a test of the tooling" — is now the honest attribution, and the ratchet's own contract
says a name DISAPPEARING is the decrease direction, "delete its entry". Nothing else in
`test/package-selection-union.test.ts` changed: no threshold, no other entry, no `META_ROOTS`, no
`UNATTRIBUTABLE`. The rationale that entry also carried is NOT lost — that a FOUR-roots census must
not be relocated under one of the packages it censuses, or `turbo run test --filter=@repo/wiki` would
run an assertion about kg and foundation — it moved into the pin file's own header, beside the thing
it constrains, in the entry's own words.

The census shift, verbatim, observed on both sides of the extraction:

```
before: selection buckets: @repo/foundation=900 @repo/wiki=822 @repo/kg=1031 @repo/api=76 meta=83 orphan=41 uncovered=0 collected=1379 distinct=1379 multiPackage=892
after:  selection buckets: @repo/foundation=900 @repo/wiki=822 @repo/kg=1031 @repo/api=76 meta=84 orphan=40 uncovered=0 collected=1379 distinct=1379 multiPackage=892
```

orphan 41 -> 40, meta 83 -> 84, and `collected` STILL 1379 with `distinct` 1379 and `uncovered` 0: the
shift is one file's ATTRIBUTION, not a change in the population. `test/package-selection-union.test.ts`
-> `Test Files 2 passed (2)`, `Tests 19 passed (19)` run together with the pin, and 12/12 in its own
file; the pin still asserts ONE production writer holding exactly FOUR write statements over the four
declared roots and still refuses a fifth in the same file, and its census line is still
`files=77 sites=265`.

Final state of every check after the ruling:

- `bash scripts/fallow-ci.sh` -> verdict pass, `0 dead-code, 0 complexity, 0 duplication introduced`
  (the union file is inside the changeset now and contributes nothing).
- the six-file focused command -> `Test Files 6 passed (6)`, `Tests 42 passed (42)`, printing
  `no-database skip census: files=77 sites=265` and the `meta=84 orphan=40 collected=1379` line above.
- `node node_modules/eslint/bin/eslint.js` over all four touched files -> exit 0; `tsc --noEmit` -> exit
  0; `corepack pnpm run typecheck:tests` -> the TWO pre-existing reports and nothing else;
  `corepack pnpm run lint` -> the TEN inherited excesses, none of them in a touched file.
- Counted non-comment lines, measured with `max-lines` set to 1: pin 259, helper 121,
  `test/topology-flip-surfaces.test.ts` 125, `test/package-selection-union.test.ts` 289 — all under 399.
- `git status --short` -> the granted paths, which now include the union file:
  `MM odd/tasks/wiki-topology-flip.md`, `MM test/dimensions/wiki-projection-sole-writer.test.ts`,
  ` M test/package-selection-union.test.ts`, `MM test/topology-flip-surfaces.test.ts`,
  `?? test/fixtures/no-database-skip-census.ts`.
- Not run, unchanged: T10's gate of record and the full suite (`turbo run test --filter=//`).

T18b is `done`, `Commit: pending close-out`, nothing committed, no SHA invented.

**L23** (T19, worker): THE CLOSE-OUT RECORD. ONE file — this document — and nothing else: no production
file, no test, no fixture, no gate run. It serves the whole feature by closing its record: every Commit
cell names the commit that holds it, the gate of record is written down with all five of its runs, and
the findings this feature produced but does NOT own are named and handed over instead of absorbed.
Nothing below is claimed from memory. Every `path:line` was re-opened at `73c0f67a` in this session and
confirmed; the SHAs were copied from `git log`; each gate figure was re-read from the retained log that
contains it. `git status --short` after this edit shows exactly one path, this file.

**1. THE COMMIT MAP — 22 COMMITS CARRY THE FEATURE'S WORK UP TO `73c0f67a`, THE TREE THE FINAL GATE VERIFIED, TREE `25c69d94`. THE GATE DID NOT RUN ON THE CLOSE-OUT EDIT THAT FOLLOWS IT: THAT IS A 23RD COMMIT, `1b200f4c`, DOCS-ONLY, MADE AFTER THE GATE AND CHANGING NO BEHAVIOUR, SO THE GATE CONTINUES TO DESCRIBE THE CODE.**

AS-OF-THE-GATE MEASUREMENTS, pinned to the gate tree by name rather than to a moving HEAD:
`git rev-list --count 9af40d05..73c0f67a` -> **22**. `git rev-parse 73c0f67a` ->
`73c0f67a0895b14fb26f60aa4968cf7bc94b315f`, whose tree is
`git rev-parse --short=8 73c0f67a^{tree}` -> `25c69d94`. The close-out edit that followed the gate is
`1b200f4c95ce0547f89e41d3724a05d5947dc877`, docs-only; this correction is a further docs-only commit,
also made after the gate. THE RECORD DOES NOT NAME ITS OWN COMMIT, and the reason is structural rather
than modest: a commit cannot name itself, so any document that wrote its own SHA or its own count would
be wrong the instant it was written. The gate ran on neither docs commit — they change no behaviour — so
it continues to describe the code of `73c0f67a`, and no figure above moves when a docs commit lands on
top of it.
The map below is those 22 commits in the order they landed, so the feature reads as a sequence rather
than as twenty-two unrelated hashes. Every row of the task table carries the full SHA it landed in,
except T19's own row, which cannot name the commit that carries it.

| # | Commit | Subject | Holds |
| --- | --- | --- | --- |
| 1 | `65667714f12180deaa29aa3eaac2751ea1ff70f0` | `docs(odd): open the wiki topology flip contract` | T0 — the contract, 14 specs, 11 tasks |
| 2 | `a6ec8a1214afd5173727ccb63db0d93a6f60e207` | `docs(odd): declare the wiki topology compared surface (T1)` | T1 — the S5 declaration |
| 3 | `a3d32d6e29bff8876685975135179f1640592554` | `docs(odd): declare the Stack-less graph consequence and re-slice T2-T3` | S15 declared, T2/T3 re-sliced (record only) |
| 4 | `6abcc4772bdb2cb7db1a51ed131404eb305510ce` | `feat(wiki): read wiki topology rows from the projection` | T2 |
| 5 | `592153079b5ea62aa8fd01e82caa0359e7560b09` | `feat(wiki): flip the graph's edge authority onto the topology projection` | T3 — Risk item 3 |
| 6 | `17d00558727a5e0ecc8bae8b12626d2de1fae00e` | `test(wiki): pin the projection as the sole writer of the graph surface` | T4a |
| 7 | `b76b79e75e29100a78f0211d2f121a72e258754a` | `refactor(wiki): remove the stage-supplied membership from the topology emitter` | T4b — Risk item 3 |
| 8 | `0596bbbbf22e16f89c2835c450a9e2048d1d5dfe` | `test(wiki): pin that membership narrows targets and never sources` | T5 |
| 9 | `75d69079c3e2d946b84ecbcfc30a7cd5ed2718cb` | `test(wiki): capture the three surfaces the flip's number is taken over` | T6a |
| 10 | `16543e6f75082dc5910b4dadf19b8be5a8046324` | `test(wiki): take the flip's number over a derived population` | T6b — THE NUMBER |
| 11 | `1fe82fcdaa0b4fe2b6f0b0191726f978605c37f3` | `test(wiki): witness the presence of the flipped graph, Stack-backed` | T6c |
| 12 | `7737967d72231c17c0b9e53f8e32cbc3b485924a` | `docs(odd): pin that the flip's comparison can fail in both directions (T7)` | T7 |
| 13 | `86f64583c9757682c3bc89a591a023b5e3513968` | `docs(odd): record the flip's reversibility, including what it cannot restore (T8)` | T8 |
| 14 | `9acff80830d24ee238e7d75f85053cf5d14a5293` | `feat(wiki): materialize the topology projection in the compile seam` | T11 — Risk item 3 |
| 15 | `fd13f1046bf340f8ae07da4fb9f5f3101ee35722` | `feat(wiki): materialize the projection from the repair and review stages too` | T12 — Risk item 3 |
| 16 | `897e387b7e8b6aa344c0389a68ff83b01b8bb0e0` | `docs: record the wiki topology flip, and the display gap it leaves` | T9 — the record and the published pages |
| 17 | `eb8670eb199a5b7e562de67638f405bab279cc00` | `test(wiki): close the close-read's blockers — the curated bite and a HEAD-valid restore` | T13 — gate run 1 |
| 18 | `391798f85ccb0ff0443a22a0cbf9afa8ffc10a57` | `test(wiki): repair the two failures the gate of record found` | T14 — gate run 2 |
| 19 | `c96b31f41839c6cdedf5822ae572dcfa0cd5a7aa` | `perf(test): one harness per file in the topology-rows suite` | T15 |
| 20 | `cc9e03d4ff40788816e66a936ef0c0095c884163` | `test(harness): a readiness wait that reports its own expiry` | T16 — gate run 3 |
| 21 | `f1336deb07464b526dcc49f99f1b9935b1dc4d94` | `test(harness): pin the readiness diagnosis and its guard` | T17 — gate run 4 |
| 22 | `73c0f67a0895b14fb26f60aa4968cf7bc94b315f` | `refactor(test): make the skip census simple by construction, not by suppression` | T18 and T18b — gate run 5 |

THREE OF THE TWENTY-TWO CARRY NO `Risk:` LINE, and the reason is the KIND of commit each one is
rather than an omission: `65667714`, `a6ec8a12` and `a3d32d6e` are DOCS-ONLY CONTRACT commits — the
document opens, the compared surface is declared, the Stack-less consequence is declared and T2/T3 are
re-sliced — and not one of them changes a byte that any program reads. Observed, not assumed:
`git log -1 --format=%B <sha> | grep -c '^Risk:'` -> `0`, `0`, `0`, while each of the other nineteen
answers `1`.

`897e387b`'s SUBJECT CARRIES NO SCOPE — `docs: record the wiki topology flip, and the display gap it
leaves` — and that is recorded rather than quietly normalised, because it is the one subject in the
twenty-two that omits `(scope)`. Nothing depends on it: that commit is T9's record and it changed the
record and the published pages only.

**2. THE GATE OF RECORD — FIVE RUNS, ONE COMMAND, EACH WITH ITS VERDICT.**

The command never changed: `turbo run test --filter=//` (never bare `pnpm test`), detached into a
scratch log, a window taken first, and a post-hoc contamination check by /proc start ticks over the
run's [START, END] interval. What changed is the TREE, because each red was repaired and the gate
re-taken.

| Run | Tree | Verdict | Population | What it said |
| --- | --- | --- | --- | --- |
| 1 | `eb8670eb` | RED | 3 tests in 2 files | figures are a TRANSCRIPTION — see below |
| 2 | `391798f8` | RED | 1378 files / 9646 tests, 2 failed | two 30 s timeouts, window HELD, contamination HOLDS, number ZERO |
| 3 | `cc9e03d4` | GREEN | 1378 files / 9646 tests (9641 passed, 5 skipped) | both victims passed, readiness NOTHING FIRED, number ZERO |
| 4 | `f1336deb` | GREEN | 1379 files / 9654 tests (9649 passed, 5 skipped), exit 0 | number ZERO, margins 15589 / 14446 ms |
| 5 | `73c0f67a` | GREEN | 1379 files / 9657 tests (9652 passed, 5 skipped) | number ZERO, margins 15547 / 15320 ms, guard line at `gate.log:8592` |

**RUN 1'S FIGURES ARE A TRANSCRIPTION, AND THE RECORD SAYS SO.** Its raw logs were DELETED by hygiene
after the run, so "3 tests in 2 files" is a claim AT DISTANCE ONE — a figure carried from a report
nobody can re-open — and not an artifact. It is written down because a five-run record that skips its
first run is worse than one that labels it, and it is labelled because a figure nobody can re-open is
not evidence. No log of run 1 survives among the retained directories; the four that do hold runs 2-5.

**RUN 2** (`391798f8`) — the red that named both victims, with its artifacts retained. Verbatim from
`/tmp/gate2-1797035104-941224/gate.log:8842` and `:8855`:

```
 FAIL  test/viewer-host.test.ts > server — IPv6 ::1 bind > rejects a mismatched Host header even when bound to ::1
Error: Test timed out in 30000ms.
 FAIL  packages/api/src/host/stacks-declaration.test.ts > SEEDS ONLY: an existing domain keeps the row it already has, and gains no second one
Error: Test timed out in 30000ms.
 Test Files  2 failed | 1372 passed | 4 skipped (1378)
      Tests  2 failed | 9639 passed | 5 skipped (9646)
```

The window HELD (`window_out.txt`: `WINDOW_OK sample=2`, after sample 1 was refused at `idle_pct=82.34`
with `pswpout_delta_MB=2.8555`). Contamination HOLDS, and the reason it does is the (a1)/(a2)
amendment in §5: 38 processes started inside the window and every one is a kernel worker. The number
was ZERO on both corpora (`number.log`, four `NUMBER CORPUS-` lines, two per corpus, all
`edges 0 nodes 0`).

**RUN 3** (`cc9e03d4`) — the first green, and the one that withdrew a conclusion. Reported duration
`794.77s` (`/tmp/gate3-2991079-1797045416/gate.log:8763`), 1378 files
(`Test Files 1374 passed | 4 skipped (1378)`), 9646 tests (`9641 passed | 5 skipped`), both victims
passing — `packages/api/src/host/stacks-declaration.test.ts` 13660 ms (`:500`) and
`test/viewer-host.test.ts` 14673 ms (`:476`) — number ZERO, and the readiness diagnosis
**NOTHING FIRED**.

**RUN 4** (`f1336deb`) — second green. Exit 0 (`/tmp/gate4-6D1fh91Z/exit.txt`), 1379 files
(`gate.log:8778`), 9654 tests (`9649 passed | 5 skipped`, `:8779`), number ZERO, margins
`test/viewer-host.test.ts` **15589 ms** (`:206`) and `packages/api/src/host/stacks-declaration.test.ts`
**14446 ms** (`:200`).

**RUN 5** (`73c0f67a`) — the gate of record on the FINAL tree. `Tasks:    1 successful, 1 total`
(`gate.log:8814`), `Test Files  1375 passed | 4 skipped (1379)` (`:8808`),
`Tests  9652 passed | 5 skipped (9657)` (`:8809`), the re-taken number exited 0 (`marks.txt`:
`NUMBER_EXIT=0`) and is ZERO on both corpora, margins `test/viewer-host.test.ts` **15547 ms** (`:130`)
and `packages/api/src/host/stacks-declaration.test.ts` **15320 ms** (`:148`), and the guard's number is
IN THE GATE LOG at `:8592`:

```
//:test: no-database skip census: files=77 sites=265
```

Run 5's contamination verdict is HOLDS, taken by the gate owner over
[START_GATE=`1797050605`, END_GATE=`1797051427`] (`marks.txt`) from the retained `/proc` snapshots
(`pre.log`, `post_gate.log`). The QUANTITY analysis itself is not among the retained files, so this
record carries the verdict and the artifacts it rests on rather than a re-derivation it did not do.

**3. THE READINESS TREND — THE FINDING, NOT THE NUMBER.**

The three greens are three points, and the points have a slope. Both victims wait on a readiness budget
of **20 000 ms** — the `20_000` inside `test/fixtures/launcher-harness.ts:119`, which is the guard's
RETURN rather than a bare literal — and the headroom is what is left of it after the measured wait:

| Run | stacks-declaration | headroom | viewer-host | headroom |
| --- | --- | --- | --- | --- |
| 3 (`cc9e03d4`) | 13660 ms | 6340 ms = **32%** | 14673 ms | **27%** |
| 4 (`f1336deb`) | 14446 ms | 5554 ms = **28%** | 15589 ms | **22%** |
| 5 (`73c0f67a`) | 15320 ms | 4680 ms = **23.4%** | 15547 ms | **22.3%** |

The stacks-declaration headroom falls MONOTONICALLY, 32% -> 28% -> 23.4%: 786 ms and then 874 ms of
headroom gone, roughly 0.8 s per gate and ~1.7 s across the two intervals — and it ends 320 ms inside a
quarter of the budget (4680 ms left where a quarter is 5000 ms). The first victim went 27% -> 22% ->
22.3%: flat-ish, which is the point — one of these is drifting and one is not. The arithmetic is printed
here so the slope can be checked rather than taken on trust; it is not the two seconds per gate an
earlier reading of the same three numbers suggested.

**THE FINDING, verbatim:**

> Five greens with no diagnosis firing is evidence that the mechanism is silent, not evidence that the
> boot is cheap.

**THE BASELINE THE NEXT RUN MUST BE COMPARED AGAINST: 15547 ms and 15320 ms.** A threshold says "still
fine"; a baseline says "worse than last time". Only one of those two notices a drift, and the threshold
is the one that does not — at 23.4% the stacks-declaration wait is comfortably inside its budget right
up until the gate where it is not.

**THE NAMED WATCH ITEM.** If boot cost tracks suite size, the next feature that adds files consumes the
remaining headroom and the diagnosis fires on someone who did not cause it. That risk belongs to the
unit that owns the fixtures — the boot path, the readiness budgets and the database provisioning — and
NOT to this feature, which reports it here and hands it over in §6.

**4. THREE MORE FINDINGS.**

**(a) THE SKIP SOURCES ARE NOW KNOWN, AND STILL UNPRINTED — the defect is unchanged and the record is
richer, by READING rather than guessing.** Run 5 is the first run that can say WHY the five tests skip,
because the reasons were read from source at `73c0f67a`: `it.skipIf(expectation === "")` at
`test/fixtures/hatch-worker-env-probe.test.ts:59`, and
`describe.skipIf(state.skipReason !== false || process.env["AKS_TEST_GATEWAY"] !== "1")` at
`packages/llmwiki-kg/ts/src/routes/aks-gateway.test.ts:32`,
`packages/llmwiki-kg/ts/src/routes/ingest-gateway.test.ts:27` and
`packages/llmwiki-kg/ts/src/routes/pages-gateway.test.ts:65`. That is four configuration skips — the
probe waits for a parent that asks it something, the three gateway suites wait for a live gateway — and
now the record knows each one by shape and by line. BOTH HALVES MATTER: the RUNNER STILL PRINTS NONE OF
IT (`5 skipped` with no reason anywhere in `gate.log`), so the defect S13 was written about is exactly
where it was; what changed is that this record no longer guesses at a cause it can read.

**(b) THE BUILD SPLIT, verbatim: "root distribution build UNOBSERVABLE, package builds inside the suite
OBSERVED".** `//#build` is UNREACHABLE from `turbo run test --filter=//` because
`turbo.json:101`-`:104` declares the `test` task as `"dependsOn": []` with `"cache": false`, so the
gate orders no build ahead of itself and a root distribution build is not something this command can
show. WHILE in-suite builds DID run: `packages/llmwiki-kg/ts/dist/*` mtimes are `1797050729`-`1797050730`,
INSIDE [START_GATE=`1797050605`, END_GATE=`1797051427`], so the tree was rebuilt during the gate; the
two probes report `packageBuildMs` **8403** (`kg-lint-probe`, `gate.log:115`) and **10112**
(`kg-mcp-e2e`, `:185`); and the three ratchet suites that drive typecheck builds passed
(`scripts/lint-ratchet.test.ts` 10 tests, `test/test-typecheck-ratchet.test.ts` 5,
`test/kg-typecheck-ratchet.test.ts` 5 — `:223`, `:8630`, `:8686`). Declared UNOBSERVABLE where it is
unobservable, and observed where it was observed.

**(c) THE GUARD'S NUMBER IS NOW IN THE GATE LOG, WHICH IS THE RIGHT PLACE FOR IT.**
`//:test: no-database skip census: files=77 sites=265` at `gate.log:8592`. A frozen count that exists
only in a test's own stdout is a count nobody reads; in the gate log it sits beside the suite that
prints it and can be diffed against the next gate.

**5. THE CORRECTIONS THIS RECORD OWED, EACH WITH ITS REASON.**

**A1 — THE RESTORE PROCEDURE'S ENUMERATION IS ONE PATH SHORT, AND THE MISSING PATH IS A TEST FILE.** L12
enumerates 14 paths: 13 in the `git checkout` statement plus the `git rm` of the one added file. At HEAD,
`git diff --name-status 9af40d05 HEAD -- packages src` answers **15** lines (14 `M` + 1 `A`) —
`git diff --name-only 9af40d05 HEAD -- packages src | wc -l` -> `15`. The fifteenth is
`packages/api/src/host/stacks-declaration.test.ts`, and it moved for a reason that is not a defect in
L12's method but in its TIMING: T16 (`cc9e03d4`) touched that file AFTER L12 re-measured its set at
`897e387b`. So the enumeration was correct when taken and is one path stale at HEAD. **The repair is the
path plus this reason** — and the clause that keeps the correction honest: the procedure still COMPILES
and still WORKS, because the fifteenth path is a `.test.ts` that nothing imports (`grep` over the tree
finds it only in doc comments, at `test/fixtures/launcher-harness.ts:100`, `:104`,
`test/fixtures/run-cli-server.ts:133` and `test/readiness-expiry-diagnosis.test.ts:30`), so leaving it
unrestored changes no production byte and no diagnostic. **What the enumeration no longer does is
reproduce verbatim** — which is precisely the failure L12 exists to prevent — so a re-measurement alone
would go stale again the next time a test file moves, and the enumeration needs the REASON beside it,
not just the extra line.

**THE WITHDRAWN ATTRIBUTION — "the load is this branch's tests" IS WITHDRAWN, not softened.** The split
differential moved the ten files aside and measured 923.96 s (run 2's `Duration`, `gate.log:8872`) ->
778.31 s, -15.76%, and concluded that the load was the branch's own tests. **Run 3 kept ALL TEN FILES**
and reported 794.77 s: about sixteen seconds from the light cluster that had them REMOVED, against a
differential that claimed 145 s. The 145 s was therefore CONFOUNDED, and the confound is measurable
inside a single arm: the "files present" arm alone reads 923.96 s (run 2) and 794.77 s (run 3) — a 16%
spread inside one arm, against a 19% difference between arms, with NO between-arm error bar. What
survives is the measurement and not the story: two clusters about 19% apart, cause UNATTRIBUTED, and
performance UNANSWERABLE with this instrument — anyone who needs the answer needs a controlled A/B with
repeats, not another single gate.

**CORRECTED ANCHORS — and the two lessons that earn them.**

- **S7** of the testcontainers record is at `odd/tasks/testcontainers-test-infra.md:48`-`:61`
  (`S7. CI NEVER STARTS A CONTAINER; THE CONTAINER IS THE LOCAL PATH.`). `:44`-`:46` is **S6**
  (reuse, cleanup label, teardown) — the same topic in the same voice, which is why a phrase search
  lands on it.
- **the `73 distinct per-run databases across 57 distinct pids, peak 9 concurrent` census** is at
  `odd/tasks/test-database-isolation.md:52`-`:54`. `:168` is **BLANK** — the file steps from the T11
  checklist row at `:167` to a blank line and then a note at `:169`. (`:156` restates the same figures
  inside a table cell; the MEASUREMENT is `:52`-`:54`.)
- **`docs/README.md`'s `Twenty-one`** is at `:27`, not `:25`; `:25` is the `## The engineering records`
  heading.

**TWO UNITS AGREEING ON A `path:line` IS NOT CORROBORATION.** Both can be wrong the same way — by
searching for a phrase and reporting the offset the search preferred, or by copying a citation forward —
and only READING THE LINE settles it. This feature's record has already been burned once by an anchor
that a content check passed and the file did not; every anchor in this entry was re-opened at
`73c0f67a`, and the ones that could not be confirmed were dropped rather than carried.

**THE (a1)/(a2) CONTAMINATION AMENDMENT, tightened — and EARNED by a counter-example, not
pre-existing.**

- **(a1) EXECUTING** means node processes EXECUTING a test runner, a build, or a compiler toolchain,
  PLUS container starts, installs, or saturating processes. **The interpreter is how you RECOGNISE such
  a process, never WHY it disqualifies.**
- **(a2) READING** means greps and file reads, and processes competing for nothing — DISCLOSED, COUNTED
  and NAMED rather than assumed absent.

The counter-example that earned it is in this feature's own artifacts: run 2's post-hoc read found **38
processes that started inside [START_GATE, END_NUMBER]**, and every one of them is a kernel worker
(`kworker/*` — `contamination_read.txt`, QUANTITY 1). A rule written as "any process created inside the
window disqualifies the run" would have thrown a clean gate away over kernel housekeeping; a rule
written as "the interpreter is the disqualifier" keeps it, because none of those 38 can execute our
suite. The wording above is what is left after that measurement — which is why it is an amendment with
an author rather than a convention that was always there.

**THE BASE RUN'S RETAINED `snapshot.sh` IS DEFECTIVE, AND ITS START-TIME COLUMN IS WORTHLESS.** The
script is `/tmp/base-diff-9af40d05-DKqmlg/run/snapshot.sh` and `:12` reads `ppid=$2; st=$20`. In shell,
`$20` is `${2}0` — the ppid followed by the character `0` — not the twentieth positional parameter, so
the column it wrote is `ppid+"0"`. The retained `pre-snapshot.tsv` shows exactly that: `00` for pid 1
(ppid 0), `20` for pid 10 (ppid 2), and so on. Consequences, both stated: the base contamination verdict
**HOLDS**, because it rested on PID PRESENCE (membership of a pid in the pre-snapshot and the
end-snapshot), never on tick ordering, so the defective column was never load-bearing — and the column
is now LABELLED defective so no later reader derives an ordering from it. Its build claim — "the base
built inside 773.75 s" — is **UNVERIFIABLE**: the tree it would be read from was deleted by hygiene (the
scratch now holds `home/`, `nc/`, `run/`, `tmp/` and no repository), so no `dist` mtime survives; 773.75 s
survives only as that run's vitest `Duration` (`base-gate.log:8642`).

**THE PIN'S LIMIT IS A REVIEW OBLIGATION, NOT A TEST GAP.** L20 stated that deleting the module-level
CALL while keeping a literal `20 000` is not observable from a test without the forbidden knob. That is
now weaker than the tree: each budget constant is the guard's **RETURN** —
`test/fixtures/launcher-harness.ts:119` `export const READINESS_BUDGET_MS =
readinessBudgetBelowTestTimeout(20_000, GOVERNING_TEST_TIMEOUT_MS);` — so there is **no bare literal left
to keep**. A bypass therefore requires TWO edits in ONE hunk: delete the call AND inline a number in its
place. That is still not test-observable, and it does not need to be: it is a hunk a reviewer cannot
miss, so the obligation moves to review, where it belongs — the record should say that rather than imply
a test covers it.

**THE `eleven` THAT SHOULD BE `ten`.** `test/dimensions/wiki-topology-rows.test.ts:43` says "eleven
provisions across nine cases". The measurement is TEN: at `c96b31f4^` the file held nine cases and ten
`withStack(...)` call sites (the tenancy case nests two Stacks), and nothing else provisioned. The
correction belongs to that file, which is outside this task's edit surface, so it is recorded here: the
comment over-counts by one and the number that belongs there is `ten`.

**`/tmp/t14-red` NO LONGER EXISTS.** T14's red was staged there and hygiene destroyed it after the T14
commit — `ls /tmp/t14-red` -> `No such file or directory`. Anything that wants T14's red has to re-take
it, which is why the record keeps the SHAPE of the failure rather than a path that is gone.

**THE CENSUS FILE'S BUDGET, MEASURED NOW rather than quoted.** `test/package-selection-union.test.ts` is
limited to 399 counted lines (`eslint.config.mjs:277` `"max-lines": ["error", { max: 399,
skipComments: true, skipBlankLines: true }]`). Measured with `max-lines` forced to 1:
`File has too many lines (289)` — so **289 of its 399**, with 110 to spare. A 425-line scanner could not
have lived there: that would have been an ELEVENTH `max-lines` excess, which is the reason the census
guard lives in `test/dimensions/wiki-projection-sole-writer.test.ts` instead.

**6. THE HAND-BACK PILE — NAMED, NOT ABSORBED.**

Each item below is a finding this feature produced, measured, and does NOT own. None is repaired here;
each is handed to the unit that owns it, with the evidence that makes it actionable.

1. **FIVE REASON-LESS SKIPS, whose reasons now exist in this record and nowhere in the output.** The
   runner prints `5 skipped` and no reason (§4a). The fix belongs to the runner's reporting, not to
   this feature's seams.
2. **`//#build` IS UNREACHABLE FROM THE GATE** — `turbo.json:101`-`:104` `"dependsOn": []` — so a root
   distribution build is UNOBSERVABLE from `turbo run test --filter=//` (§4b). Whether the gate SHOULD
   observe it is a task-graph decision, and it belongs to the unit that owns `turbo.json`.
3. **EVERY TAGGED BLOCK IS EMITTED TWICE** — observed: `[NUMBER CORPUS-1 EDGES]` at `gate.log:5138` and
   again at `:5153`, `[NUMBER CORPUS-2 EDGES]` at `:5181` and `:5205`, byte-identical, four lines for two
   numbers; `[LIFTING GHOSTS ...]` likewise at `:5157` and `:5209`. With two corpora in the gate, the log
   is an INVITATION TO SUM TWO CORPORA — and to sum each of them twice. The print lives in the
   divergence suite; the decision belongs to whoever owns that print.
4. **`docs/turborepo.md:47`-`:51` CONTRADICTS THE TREE ON HOW THE DATABASE IS PROVISIONED.** The record
   says every `test` task runs against **one** database provisioned once by `test/global-setup.ts` and
   seeded per worker; the tree provisions a throwaway database per test file/process
   (`odd/tasks/test-database-isolation.md:52`-`:54`: 73 distinct per-run databases, 57 pids, peak 9
   against `maxWorkers: 4` at `vitest.config.ts:73`). One of the two documents is wrong and neither is
   this feature's.
5. **THE RECORD COUNT DISAGREES WITH ITSELF:** `docs/AGENTS.md:24` says **nineteen** internal records,
   `docs/README.md:27` says **twenty-one**, and the index at `docs/README.md:36`-`:56` has **21 rows**
   (23 top-level `docs/*.md` files minus `README.md` and `AGENTS.md` = 21). The stale number is the
   nineteen.
6. **NO RECORD STATES WHY THERE IS ONE CONTAINER RATHER THAN ONE PER WORKER.** Searched for, not
   assumed: `git log --all --format='%H %s%n%b' | grep -ci 'one container per worker'` -> `0` over
   **2871** commits reachable from `--all` (`git rev-list --all --count`; `HEAD` alone is 2661). The
   tree's documents state one container and state `maxWorkers: 4`; not one of them explains the
   relationship between the two numbers, and that is a record gap whatever the answer turns out to be.
7. **PEAK-9 CONCURRENT DATABASES VERSUS `maxWorkers: 4` IS UNEXPLAINED**
   (`odd/tasks/test-database-isolation.md:52`-`:54` against `vitest.config.ts:73`). Nine is more than
   twice the worker cap, so either a second axis of concurrency exists or the census counts something
   other than live suites. Nobody has established which.
8. **`createSuiteDatabase` / `withClient` HAVE NO CONNECT OR STATEMENT BUDGET** —
   `test/fixtures/per-run-database.ts:57` (`createSuiteDatabase`) and the `withClient` helpers at
   `test/fixtures/per-run-database.test.ts:67` and `test/fixtures/adopted-container-schema.test.ts:63`
   open a pool and a client with no ceiling and no deadline, so a hung server is a hung suite.
9. **`runToExit` AWAITS `launch().exited` UNBUDGETED** — `test/fixtures/launcher-harness.ts:256`. The
   readiness wait was given a budget by T16; the exit wait was not, so the next deadline a case meets can
   again be the runner's own.
10. **THE 265-SITE NO-DATABASE SKIP RATCHET IS ITS OWN WORK LIST** — `265 sites in 77 files, four
    declared shapes the scanner cannot see` (`gate.log:8592`, and the blind-spot declaration's own
    words in `test/dimensions/wiki-projection-sole-writer.test.ts`). A frozen count is not a fix; the
    sites are.
11. **TWO PROBES THE VERIFIER OFFERED AND NOBODY TOOK:** a GRAPH-AUTHORITY TEXT SCAN (a grep-level rule
    that no viewer or eval module reads body-derived membership, complementary to the behavioural
    witnesses) and a NUMBER-IS-REQUIRED PIN (the divergence suite must FAIL rather than print nothing
    when no number was taken). Both are cheap, both are outside this feature's surfaces.

**7. WHAT THIS TASK DID NOT DO.** No suite was run: T19 is a record edit, and the gate of record it
writes down is run 5 on `73c0f67a`. No production file, test, fixture or lint baseline was touched, so
there is no RED to observe and none is claimed: the verification this task owes is structural — one path
modified, the table complete with a full SHA in every Commit cell (T10's documented exception is a
verdict instead of a diff, T19's is this uncommitted edit), and every anchor re-read rather than
inherited. Nothing was committed and no SHA was invented.
