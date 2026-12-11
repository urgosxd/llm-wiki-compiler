# The wiki's event-sourced topology, in shadow

Maintainer reference. Repo-facing plain `.md`, not part of the published Mintlify site (`docs.json`
untouched, as for `docs/graph-event-store.md` and `docs/turborepo.md`). Code locations are cited as
`path:line`; where a claim rests on a revision it names **a sha and a tree**, because a branch is a
movable pointer and neither a sha nor a tree is.

This record was written for **phases 1 and 2 only** of the wiki half of the event-sourced migration:
shadow emission beside the existing wiki write path, and a shadow topology projected from the log and
diffed against what the link resolver produces. **The flip has since LANDED**, so the shadow
arrangement most sections below describe is **history, kept at its own tense**, and
§"The flip: the graph reads its own projection" is the current-state description and the place to read
first. `public.graph_events` is consumed exactly as `docs/graph-event-store.md` describes it and is
never modified; the wiki contributes a vocabulary, a projector, and two projection tables — and, since
the flip, **production reads those tables for its graph, and nothing writes them but the projector**.
(The title's "in shadow" is the name of the delivery this record began as; it is not a description of
the code at this commit.)

Markdown on disk and git remain the source of truth for page text. The event store never governs
`wiki.pages.body`, and that exclusion is what makes the feature viable at all: `wiki.pages` is written
by the markdown compiler, so a second writer on the same table would make the result depend on order.

## The identity decision: one rule, applied where it is not the same question

The rule is two fields and it is stated once, in `packages/wiki/src/compiler/index-membership.ts`:

```ts
export function isIndexMember(page: IndexMemberCandidate): boolean {
  return page.title.length > 0 && page.orphaned !== true;
}
```

A page is a wikilink TARGET when it carries a title and is not ORPHANED. Orphaning is how this wiki
retires an identity that was merged away — the alias page is kept and flagged, never deleted — so
`orphaned !== true` is the retired-identity test and "row absent" is not. An untitled page cannot be
named by a mention, and a mention naming a retired identity resolves to nothing: **an unresolved
mention is not an edge**.

It is applied in exactly two places, and neither is a caller-supplied set:

- **where the index is built** — `indexFromSource`
  (`packages/wiki/src/compiler/resolver.ts:249`) filters the corpus through `isIndexMember`, so the
  index and the emitter's facts describe the same wiki;
- **where a post-seam rewrite is judged** — the port loads the membership itself, lazily and at most
  once per emission scope, through `createIndexMembershipSource`
  (`packages/wiki/src/dimensions/wiki/page-scan-source.ts`), which reads the SAME rows the index is
  built from, UNFILTERED, and narrows them through the same rule.

`PageTopologyRewrite` has no `known` field: `link-repair` and `link-review` pass no membership, so a
site cannot supply a different one because it never has one. Two sets that agree today are the defect
one level up, and the fix is the absence of the second set rather than its derivation being repeated.

Two claims a reader must not merge, because they are the same call answering different questions —
`resolver.ts:249` narrows a SOURCE population and is **correct and necessary** there (it decides who
can be resolved), while narrowing the source population of the COMPARISON is a **defect** (it decides
who can be compared, and would make the check agree with itself). The F13 repair narrows TARGETS only.

An ambiguous display name — two pages claiming one name — designates **nothing**, inherited verbatim
from `uniqueTitleMap` (`packages/wiki/src/compiler/link-anchoring.ts`), because a winner chosen by read
order is a winner a replay cannot reproduce. Ambiguity suppresses the DESIGNATION, never the NODE: both
pages stay in the log.

## The two projection tables, and what owns each

| Object | What it holds | Who owns it |
| --- | --- | --- |
| `wiki.pages` | page rows, body, and `links` as a denormalised `text[]` | the markdown compiler, single writer `upsertStoredPage` |
| `wiki.pages.links` | the compiler's **rendered artefact**: every slug a body mentions, replaced whole on each compile | the compiler, and nothing else |
| `wiki.page_links` | the **topology edges**: `(stack_id, from_page_id, to_page_id)` with `valid_from` / `valid_to` | the projector (`topology-projection.ts`) |
| `wiki.page_nodes` | the **topology nodes**: which page identities exist, with `declared_at` / `retired_at` | the same projector, on the same replay |
| `wiki.curated_links` | a row set with identity and provenance | its own writer; an input, never consulted as truth |

The event is authoritative and both tables are projections of it. `wiki.page_links` is not
`wiki.pages`: a topology table with `(from, to)` and validity keeps ONE writer per table, which is the
whole reason the projection is a new table rather than a column set on the page row.

The projector is `packages/wiki/src/dimensions/wiki/topology-projection.ts`. `projectWikiTopology`
folds the log into nodes and edges; `rebuildWikiPageLinks` writes **both** tables on the caller's
transaction, delete-then-insert, so a rebuild is idempotent and a rollback moves neither. Both tables
carry the same tenancy shape — RLS enabled AND forced, one `ALL` `tenant_isolation` policy carrying
both `using` and `with check` on the same `app.stack_id` predicate, their own grant, and an entry
APPENDED at the end of `REQUIRED_TENANT_TABLES` in `scripts/apply-schemas.sh` with no existing entry
reordered.

Two consequences stated because a later reader will question them:

- **A row is the CURRENT state, not one row per validity interval.** A withdrawal stamps `valid_to`; a
  re-establishment clears it. A row per interval would be a second copy of the log, hence a second
  authority. `page_links_vigencia_check` and `page_nodes_vigencia_check` refuse `valid_to = valid_from`,
  so an event whose instant equals the row's `valid_from` SKIPS the interval instead of writing a
  zero-length one.
- **They are not append-only.** `APPEND_ONLY_RELATIONS` did not grow: both are mutable projections,
  judged by the ordinary INSERT+UPDATE rule and proved by mutation rather than by reading. A
  `ConceptMerged` or a `ConceptDeprecated` retires a node, and `retireNode` closes every interval
  incident to that identity **only when there is an interval to end** — an unconditional close is the
  divergence in the other direction.

## The flip: the graph reads its own projection

**The flip has landed.** The wiki graph's edge set is the topology projection and the body parse is gone
from graph membership. Everything above and below that states the shadow arrangement is kept at its own
tense; this section is the current state, and the only section that describes the flipped behaviour.

### What the graph reads, and what was deleted

`buildGraphData` (`packages/wiki/src/viewer/graph.ts`) takes the edge set as a **required positional
parameter** — `buildGraphData(pages, edges, opts?)` — so no caller can omit it and no option, flag,
default or environment variable can put a body-derived edge back in. The edges come from
`readWikiGraphEdges` (`packages/wiki/src/viewer/snapshot.ts`), built on the ONE resolver plus
`readWikiTopologyRows(db, stackId)` (`packages/wiki/src/dimensions/wiki/topology-rows.ts`): two
statements, `wiki.page_links` where `valid_to is null` and `wiki.page_nodes` where `retired_at is null`.
`eval/graph-health.ts` calls the same helper, so the viewer and the eval cannot judge two different
graphs. NODE membership stays the page set (the node residual below); EDGE membership is the
projection's.

**The deleted thing is body-derived graph membership, and only that.** `viewer/collect.ts` still assigns
`outgoingLinks` (`:202`) and `danglingLinks` (`:203`) from the page body, deliberately: those fields have
non-graph consumers (`viewer/api-pages.ts`, `viewer/server.ts`) and five parity pins. The grep that states
the deletion is empty — `grep -rn "outgoingLinks\|danglingLinks\|extractWikilinkSlugs"
packages/wiki/src/viewer/graph.ts packages/wiki/src/eval/graph-health.ts` returns nothing — while
`collect.ts` keeps its assignment.

**For the next maintainer, as an instruction: do NOT delete `collect.ts`'s body-derived link fields as a
"cleanup".** They are kept ON PURPOSE as the instrument the flip's comparison is taken with — the
pre-flip right-hand side of that comparison exists nowhere else, so deleting them destroys the only
surface the number can be re-checked against, and the comparison would then have to be rebuilt from git
history. If they are ever to go, re-source the comparison's right-hand side in the same change and
re-take the number.

**When there is no projection, the graph is UNAVAILABLE, never re-derived from bodies.** A Stack-less run
reports `{ available: false, nodes: [], edges: [] }` (`unavailableGraphData()`, the one producer of that
shape) and `graphSummary()` publishes the same `available` flag beside its three counts, so a metric that
was never computed is never published as a zero. The viewer CLIENT has no affordance for that flag yet:
the dashboard still prints `0 nodes · 0 edges` and the canvas stays empty. That display gap is recorded on
the published pages (`docs/introduction.mdx`, "What llmwiki gives you"; `docs/troubleshooting/faq.mdx`,
the viewer remote-server accordion; `docs/guides/clp/build-your-first-profile.mdx`, "Custom Profiles in
This Build") rather than repaired here.

### Who writes the projection, and from where

`topology-projection.ts` is the only writer: `projectWikiTopology` folds the log and
`rebuildWikiPageLinks` delete-then-inserts both tables on the caller's transaction, so a rebuild is
idempotent and a rollback moves neither. A test, not the DDL, is what keeps a second writer out —
`test/dimensions/wiki-projection-sole-writer.test.ts` declares the writer inventory as data and compares
it against a fresh scan, because both migrations grant the application role all four privileges and no
trigger refuses a statement from another module.

**Before this flip nothing in production materialized the projection, and that gap was measured rather
than assumed:** with a 3-row wiki log and no rebuild call, `buildViewerSnapshot` returned
`available: true` with zero edges, and `grep -rn "rebuildWikiPageLinks"` over `packages/` found no
production caller — only doc-block mentions and test call sites. It is closed at THREE seams, each at the
END of its own batch and inside the transaction that batch already holds:

- **the compile's resolution seam** — `resolveAndApplyLinks` (`packages/wiki/src/compiler/resolver.ts`)
  runs `reconcile`, then every handed page's facts, then `topology.materialize()`, inside the one
  `transaction(...)` it opened;
- **the repair stage** — `repairAndApplyLinks` (`packages/wiki/src/compiler/link-repair.ts`) materializes at
  the end of its batch, after `stateRepairs`;
- **the review stage** — `reviewEarlierPages` (`packages/wiki/src/compiler/link-review.ts`) materializes at
  the end of its batch, after its facts loop.

So a compile that only REPAIRS or only REVIEWS no longer leaves the log ahead of the tables. `materialize`
is a REQUIRED member of `PageTopologyEmitter` (`packages/wiki/src/trust/page-apply.ts`), takes NO
arguments, and THROWS when there is no ambient page-batch transaction instead of opening one or quietly
doing nothing: an optional capability is an implementation that silently omits the write side, which is
the defect the capability exists to repair. The fold reads through `createEventStore(tx)` — the store
built ON the ambient transaction — because a pooled fold cannot see the facts this unit of work just
stated and would write tables that lag the log by exactly one compile. There is no guard, no flag, no
"facts were emitted" condition: the rebuild is delete-then-insert from the log, so building it
unconditionally is what lets a stale projection heal.

**The cost, measured rather than implied**, on the 399-fact / 200-page corpus: ONE materialization is `5`
statements (1 log fold, 2 deletes, 2 chunked inserts) and `399` rows written, and a compile that
resolves, repairs and reviews pays three of them — `15` statements and `1197` rows — on a log that did
not change. That is the price of the single-transaction property: there is no instant, not even a
crash-bounded one, in which the log is ahead of `wiki.page_links`.

### The number: ZERO divergence over `P_stack`

`test/topology-flip-divergence.test.ts` takes the comparison over a population fixed BEFORE it ran.
`P_stack` is the predicate the surface declaration fixed BEFORE the comparison ran — a row whose
`from_page_id` / `page_id` satisfies `isWikiPageId` — applied to every surface the comparison reads, and
excluded rows are RETURNED and printed rather than dropped. `isWikiPageId` is the projector's own
guard, EXPORTED and imported rather than restated, so the population cannot drift from the rule that
decides what the projector can address. Two corpora, each
staged through the production sink and the production resolution seam with the real emitter, printed and
asserted SEPARATELY and never summed:

```text
[POPULATION CORPUS-1 PRE-FLIP BODIES] edges 4 nodes 4 excluded edges 0 excluded nodes 1
[POPULATION CORPUS-1 LOG FOLD] edges 2 nodes 3 excluded edges 0 excluded nodes 0
[POPULATION CORPUS-2 PRE-FLIP BODIES] edges 25 nodes 22 excluded edges 0 excluded nodes 0
[POPULATION CORPUS-2 LOG FOLD] edges 19 nodes 20 excluded edges 0 excluded nodes 0
```

CORPUS-1 is **five** staged pages — a three-page chain, one ghost mention, one retired page, and one page
whose id the qualified grammar cannot spell (the single excluded node, `concepts/Ratio 3:1`, which no
event kind can name). CORPUS-2 is **twenty-two** staged pages — a twenty-page chain, four ghosts, two
retired identities, and no `P_stack` exclusion.

**The right-hand side is NARROWED by a rule that already existed, not by an exclusion chosen after the
number was seen.** The pre-flip body surface is narrowed on the TARGET of a resolved mention only,
through `index-membership.ts` (`isIndexMember`: title non-empty and `orphaned !== true`), because a
retired identity is not topology — a rule `resolvedTargets` already enforces on the log side, so making
the log state those edges instead would be the forbidden widening. The removed population is printed
before the number: **1 edge** on CORPUS-1 (`concepts/beta-topic -> concepts/retired-note`, 4 narrowed to
3) and **2 edges** on CORPUS-2 (`page-04 -> retired-handbook`, `page-13 -> retired-appendix`, 25 narrowed
to 23). No SOURCE id is narrowed anywhere; narrowing a source is the defect, and two pinned arms hold
that apart.

**ONE declared exemption, GHOSTS, with its count and its bite:** `1` edge on CORPUS-1 and `4` on
CORPUS-2 — a mention of a page that does not exist, which no event kind can state because the emitter
keeps only slugs the index membership holds. Lifting it moves the EDGE divergence by exactly its count,
asserted as a set equality, and the nodes it reports are asserted `0` so it cannot be covering a node by
accident.

**THE NUMBER, edges, both directions, over the narrowed surface:**

```text
[NUMBER CORPUS-1 EDGES] bodies_not_in_log edges 0 nodes 0 [] | log_not_in_bodies edges 0 nodes 0 []
[NUMBER CORPUS-2 EDGES] bodies_not_in_log edges 0 nodes 0 [] | log_not_in_bodies edges 0 nodes 0 []
```

ZERO on both corpora, in both directions, with the population and the narrowing counts printed beside it.
**AND WHAT IT PROVES IS AGREEMENT, NEVER SUFFICIENCY (S8): under the flip both sides of the boundary are
the projection, so this diff proves the log and the tables AGREE — it does not prove the log is complete,
because a log missing every fact and a log holding all of them can both agree with the bodies.**
`log_not_in_bodies` being empty is one measured direction, not a completeness claim. That the instrument
can FAIL was taken separately, by breaking production on a scratch copy: dropping `page-03 -> page-04`
reddened `bodies_not_in_log` by exactly one, and fabricating `page-08 -> page-19` reddened
`log_not_in_bodies` by exactly one, each with the other direction staying zero and the untouched corpus
staying green in the same run.

**Two consequences of the identity rule reaching the graph, and neither is a new defect.** The graph no
longer shows GHOST NODES derived from page bodies: `graph.ts` used to synthesise one from a dangling
wikilink's typed label, and a ghost now exists only where the PROJECTION names a target no page backs,
labelled with the slug its id names ("ghost", not the author's "Ghost Page"). And the graph shows NO
EDGE INTO a RETIRED identity, because the emitter never states one — F13's ruled semantics arriving in
the graph rather than a regression in it.

### The node residual, and why it stays OPEN

```text
[NODE RESIDUAL CORPUS-1] bodies_not_in_log edges 0 nodes 1 ["concepts/retired-note"] | log_not_in_bodies edges 0 nodes 0 []
[NODE RESIDUAL CORPUS-2] bodies_not_in_log edges 0 nodes 2 ["concepts/retired-appendix","concepts/retired-handbook"] | log_not_in_bodies edges 0 nodes 0 []
```

One and two retired identities, NAMED and asserted as EXACTLY the retired identities inside the
population rather than absorbed into a count. **This is OPEN, and it is explicitly NOT an exclusion:
node membership is the PAGE SET by design.** The graph builds a real node from every page the viewer
lists, so a retired page still RENDERS as a node, and narrowing nodes to the log is a separate decision
that no ruling settles. What the residual measures is the log's node fold being narrower than the page
set — not a graph that lost a node.

**One limit, named and not claimed:** a retired page's own OUTGOING links are outside this comparison's
sight — neither corpus retires a page that links anywhere, and narrowing a source is forbidden.

## The reconcile backstop, and where it stops

Emission is the resolver's, at the moment it resolves a mention to a destination. The source compares
each page it is **handed** against the edges the log already states for it — the fact decision and the
write decision are separate — so a link a later compile stage typed or dropped is stated by the stage
that owns the gate's verdict, in the same run, unflagged.

`reconcile` is the **backstop**, and it is not the reason the source is complete: one fold, one
anti-join per direction, edges established where the log is silent and withdrawn where the log holds
an edge the index no longer justifies, including a vanished page's; plus a NODE sweep that states a
backfilled `ConceptDeprecated` for each node stream the index does not justify, reading ONE
`readStream` per candidate so a merged-away alias is never restated. Facts it derives carry
`genesis: true`, so a fact backfilled from the tables is always distinguishable from a fact observed in
a run. In steady state it emits **zero facts / one statement**.

**Measured cost** (`test/topology-cost-bound.test.ts`, a 200-page / 399-fact corpus): 0 facts / 1
statement in sync; exactly 1 fact on each gap population measured alone; and roughly **+60 to +120 ms
against the pre-backstop emission, i.e. 0.3–0.6 ms per page per emitting run**. The bound is **linear in
the log plus the page set**, and at ten thousand pages it costs a few seconds on every emitting run.
The distinction the numbers carry: the backstop pays its comparison even when it emits nothing, so the
zero facts are the EMISSION and not the price.

**Where it stops, each named rather than softened:**

1. **A link to a retired identity lives in `pages.links` and never in the log** (F13), by design, so
   the pages-side comparison must narrow TARGETS or S7's pages half has to say render-only. The
   narrowing exists — `test/fixtures/wiki-topology-diff.ts` — and it HAS NOW BEEN EXECUTED, once at
   `89190a2a`, when its two named pins were still unreported; **they REPORT as of `9e8aff47`, each failing
   inside its own file (stated below)**. The backstop cannot repair this either: it is not a
   disagreement about the log.
2. **A page no stage hands over in a given run** is the backstop's to state, and how often that happens
   is **UNMEASURED** (F11). No number exists for that population, so no reader may substitute one.
3. **It pays for its comparison whether or not it emits**, so the honest question is no longer whether
   it is cheap but **whether it must run on every emitting run or can become a periodic repair** (F7).

One dependency rather than an invariant: a `ConceptMerged` closes its incident edges in the scope's
held state and a `ConceptDeprecated` does not, and that asymmetry rests on **when each arrives** — a
merge precedes the resolution seam, a deprecation arrives mid-pass and its edges are that pass's own
business. Any change to that ordering must re-open the asymmetry deliberately.

## What the gate of record certified

- **certified commit** `aae2521b7be782132984bed36fa3dbcf48ad7195`, **tree**
  `c2afc7e4a2a56ef0322228eae086fb69c3f3b6cd`, on frozen main `32b23e74` with **containment proven**
  (`git merge-base <frozen main> <certified commit>` prints frozen main's own sha);
- **the result**: `Test Files 1358 passed | 4 skipped (1362)`, `Tests 9567 passed | 5 skipped (9572)`,
  `GATE_EXIT=0`, and zero failures checked rather than assumed — `grep -c "FAIL "` and
  `grep -c "Failed Tests"` both return **0**; **BOTH COUNTS ARE UNSUPPORTED BY ARTIFACT** — the log they
  were read from was distilled to a 36-line summary and then removed, which is this record's own retention
  failure, so they are **reproducible only by re-running the full suite**, and the file half alone is
  corroborated on disk by the arithmetic against `vitest.config.ts` below. **THE NEXT FULL-SUITE GATE'S LOG
  IS THE ARTIFACT THAT WILL SUPERSEDE THEM, so that gate's output is written to the committed summary path
  the retention section below defines and cited there** — otherwise the same failure is paid a third time;
- **the population against the reference run**: files match exactly, tests exceed by exactly **one**,
  and the excess is accounted for — the certified diff adds the F14 case to
  `test/index-membership-f12.test.ts`, which runs 6 tests instead of 5;
- **the five skips** are named with their own opt-in conditions (four skip sites: two pages-gateway
  tests, one ingest-gateway test, one aks-gateway test, one hatch-worker probe), so the list agrees in
  reason and not only in number;
- **the breadth population**: `vitest related` over the two changed sources reaches **332 test files /
  1831 tests**, and that is a **count, not a verdict** — the verdict was already had on the full run. **THE
  QUALIFIER IS KEPT AND THE COUNTS ARE UNSUPPORTED BY ARTIFACT:** the log they came from is
  `/tmp/f14-related.log`, an ephemeral path that is nobody's evidence a session later, and they are
  reproducible only by re-running that selection — which is a suite run, not a cheap command. **THE NEXT
  FULL-SUITE GATE'S LOG IS THE ARTIFACT THAT WILL SUPERSEDE THEM, written to the committed summary path and
  cited there.**

**What a certificate is judged by, now stated as three clauses:** a gate-of-record claim names a sha
AND a tree; a citation names the sha AND the tree it was read at; and **the invalidation test is the
TREE DIFF between the two trees, where any non-`.md` path invalidates the claim**. Not the commit
count, and never "main has not moved". Read today, the certified tree `c2afc7e4` and the cited tree
`e2eaf6ab` (commit `f7ac34cb`, the last state whose claim is valid) differ in **2 paths, both `.md`, 0
non-`.md`**: `git diff --name-only c2afc7e4 e2eaf6ab`. So the claim is VALID and **no re-gate is
required**. The commit count is bookkeeping, stated as "since the gated COMMIT `aae2521b`", never
"since the gated main".

**The gate's file count has an arithmetic, and the arithmetic is the audit.** At `81bcfec6` the tree
holds **1363 test files**; the single configured exclusion — `vitest.config.ts:78-83`, which overrides
`exclude` only and sets no `include`, so `packages/**` is collected wholesale by vitest's default —
removes exactly `test/sdk/packaging.test.ts`; and **1363 - 1 = 1362, which is the gate of record's file
count exactly.** At commit `58d47638e17eda03a734df0dd9aee55987c440c0`, tree
`04023042fb455f058c114e7e61973c15938a9ecb`, the same arithmetic gives **1364 - 1 = 1363**, which
`vitest list` returned, and that list names
`packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts` at line 1018.
**The rule it yields: ANY FUTURE "WAS THIS FILE EVEN COLLECTED" QUESTION IS ANSWERED BY ARITHMETIC
AGAINST THE CONFIG AND THE POPULATION COUNT, NOT BY A RUN** — tree test count, minus the configured
exclusions, must equal the gate's file count. It matters because the question "is this path in the
population at all" was answered without executing a single test.

**The log that count came from is gone, and that yields the retention rule.** This gate's directory was
distilled to a **36-line summary** and then removed; the summary carried the aggregate counts and the
`[test-database]` lines, and it answered the question we had — **and it could not answer the question we
got**, whether one named file was in the 1362, so a per-file question had to be settled by arithmetic
instead. **The rule, in these words: A GATE LOG IS RETAINED UNTIL THE CLAIM IT SUPPORTS IS RETIRED, OR
DISTILLED WITH PER-FILE LINES PRESERVED.** A summary that answers the question you had is not the same
artifact as the one that answers the question you get.

**THE RULE HAS NOW BEEN PAID TWICE, SO THE THIRD RUNG IS NAMED — AND THE THIRD RUNG IS NOT A DIRECTORY.**
Work that is still being done needs somewhere to put what it measures, and `.llmwiki/` is the RIGHT MIDDLE
RUNG: better than `/tmp`, because it survives a reboot and sits inside the project; weaker than the
repository, because `.llmwiki/` is GITIGNORED and dies with the worktree. **FOR A FIGURE LIKE THE
`typecheck:tests` SCAN THAT RUNG IS ENOUGH**, because the figure is reproducible with one cheap command —
which is exactly why this record spends that artifact and refuses to spend the next one the same way.

**BUT THE GATE OF RECORD'S LOG IS DIFFERENT IN KIND.** It is the artifact the certificate's central claim
rests on, and **THE FIRST RETENTION FAILURE IN THIS RECORD WAS EXACTLY THIS ARTIFACT** — distilled to a
36-line summary and then removed. **A PATH THAT DIES WITH THE WORKTREE IS NOT DURABILITY FOR THE ONE FILE
THE CLAIM DEPENDS ON; IT IS THE SAME FAILURE WITH BETTER BOOKKEEPING.**

**THEREFORE: THE GATE'S SUMMARY BLOCK GETS COMMITTED** — a ~40-line Markdown file under `odd/` or `docs/`,
carrying **the counts** (files and tests, passed / skipped / failed), **the names of every skip**, **the
`[test-database]` container line**, **the duration**, and **the worker-cap evidence** — **cited by PATH AND
BY COMMIT**, so a future reader needs neither this worktree nor a re-run to check the claim.

**AND IT IS AFFORDABLE RATHER THAN CEREMONIAL:** Markdown is exempt from this repository's size rules,
documentation is consult-only and gates nothing, so a forty-line file costs nothing to land — while its
absence has already cost two investigations in this record.

**THE DIVISION, stated so neither rung is asked to do the other's job: `/tmp` and `.llmwiki/` remain for the
RAW logs and the JSONs, NAMED AS EPHEMERAL IN THE CITATION ITSELF; the COMMITTED summary is what the claim
cites.** This passage does not claim that a gate has run and does not certify a tree; it fixes what the next
gate must produce, which is the only form in which the rule can stop being re-learned.

**The same rule was exercised a second time within the hour, and the nail is sharper: THE FILE THAT WOULD
HAVE NAMED A COPY'S TREE TRAVELLED WITH THE COPY BY CONSTRUCTION, AND IT WAS SCRATCH.** The build stamp's
hash covers `src`, `packages` and `scripts` (`scripts/build-stamp.ts:52`/`:55`), so **`packages/wiki` IS
INSIDE IT**: a copy taken from the kg worktree carries **THAT worktree's stamp** (`edd857cb…`), whose hash
**cannot** match `81bcfec6`'s. So the one artifact that would have answered "which tree is this" was copied
along with the tree it described, and then deleted with it in tidy-up. **RULE: AN ARTIFACT A CLAIM DEPENDS
ON IS EVIDENCE, NOT SCRATCH** — and today **it was destroyed twice, the distilled gate log and the deleted
copies, both by tidy-up**, both while a live question depended on them.

**The attribution that closes it, recorded as two facts because they answer two questions.** **THE MANAGER
NAMED THE KG WORKTREE AND THE RETIREMENT-PATH FILES, AND BOTH WERE CONFIRMED.** Separately, the
`chore/merge-kg-slice-3` worktree at `81bcfec6` has **all eight retirement-path blobs BYTE-IDENTICAL to
`58d47638`**, which settles a **DIFFERENT** question — whether the tree the gate measured could explain the
failure — **and it could not.** **Two facts, two questions, not one sentence:** the first names WHERE the
failures ran, the second clears WHERE the gate ran.

**Beside that rule, and not merged with it, sits the second lesson: KEEP YOUR ARTIFACTS, AND PREFER A
FINDING THAT DOES NOT DEPEND ON THEM.** The mechanism recorded below was established by **the diff being the
retirement write itself**, so it holds **even where the copy's identity could not have been recovered at
all**: the retention rule bit — the stamp that named the tree was destroyed with the copy — and the finding
survived anyway.

**And today's staleness is the rule's THIRD FORM, which is the one that COMPLETES it.** A section of the
feature document asserted that the pages-side comparison **had never been executed**, quoting this record's own
sentence; the window then executed it, and the assertion became false **while nobody had done anything wrong** —
the writer could not have caught it, because the window's results were not yet anywhere that writer could read.
**THE RULE THEREFORE COMPLETES ITSELF: KEEP THE ARTIFACT, PREFER A FINDING THAT DOES NOT DEPEND ON IT, AND PUT
THE RESULT WHERE THE NEXT READER READS IT.** The sharp consequence, in one sentence: **AN ARTIFACT ON DISK THAT
THE RECORD HAS NOT ABSORBED IS, TO THE NEXT WORKER, AN ARTIFACT THAT DOES NOT EXIST.**

## What is certified and what is NOT

**NOT certified for THAT delivery, and kept at that tense: the wiki dimension had no production
pages-side comparison, and would not have one until the flip.** Nothing read `wiki.page_links` or
`wiki.page_nodes` in production; `buildGraphData` (`packages/wiki/src/viewer/graph.ts`) read
`wiki.pages.links` through the page bodies; and the byte-identity proof of the markdown could not be
re-run through a new read path because that path did not exist yet. The edge and node diffs that ARE
certified compare the log against the resolver's index, and the pages side against `wiki.pages.links`
**inside tests**.

**CORRECTED, because the flip has landed:** production DOES read the projection — the viewer graph and
`eval/graph-health.ts` read it through `readWikiGraphEdges` → `readWikiTopologyRows` — and
`buildGraphData` takes its edge set as a REQUIRED parameter and reads no page body for membership; see
§"The flip: the graph reads its own projection". What is still not certified is the half the flip did
not change: the pages-side comparison remains a TEST instrument over `wiki.pages.links`, and the
byte-identity proof of the markdown text is still not re-run through a new read path, because the flip
moved the graph's EDGE source and not the page-text path.

**OBSERVED: the F13 instrumentation HAS RUN.** One `comparePagesTopology` in
`test/fixtures/wiki-topology-diff.ts`, target narrowing only, executed at branch tip `89190a2a` on a database the harness STARTED and whose SCHEMA IT REPLAYED: `[test-database] started
pgvector/pgvector:pg16 container determined_goldwasser on postgres://…/test; … schema replayed`. **GREEN:
`test/topology-comparison-coverage.test.ts` 3/3 passed** — CASE 1, the store's mapping and the raw column state
the same edges, read BOTH ways; CASE 2, the orphaned-page rule plus the SQLSTATE `23514` refusal; CASE 3, the
qualified-target passthrough.

**RED: the cross-check BITES, and its blast radius is the whole file rather than the case that states the
rule.** A one-line reshape of the store mapping (`[from, asPageId(target)]` → `[from, target]`) reddened CASE 1
with *"the store's mapping and the raw column state the SAME edges, so a mapping that dropped or reshaped a
link moves one side and not the other"* — **and reddened CASES 2 and 3 with it: 3 failed of 3.**

**THE SOURCE-NARROWING MUTATION FIRED AND WAS MISATTRIBUTED — a deficit of the REPORT and not of the pin,
and a record of the state AT `89190a2a`, BEFORE THE SPLIT.** On the then-single
`test/topology-reconcile-vs-projection.test.ts` it produced **1 failed / 6 passed**, and the failing
assertion was `unnarrowed.differences` at **:694** — evaluated BEFORE `narrowed.differences` (**:699**) and
`narrowed.log` (**:701**), so vitest aborted there and **NEVER REACHED the two named pins** (the feature
document's `L31(d)`). **The pin was real even though it could not report, measured through the suite's own
print:** under the mutation `narrowed.log` was ONE edge and `rows=[]`; after the byte-exact revert `log` was
TWO edges and `rows` one `log_not_in_pages` row.

**THE SPLIT HAS LANDED, AND THE SHADOWING OBSTRUCTION IS GONE WITH IT — measured rather than argued.**
Commit **`9e8aff4774b79060cb96a31ae1311ade2c97c7bf`**, **tree `ee514a5cbd900c5703573db04677b9d5a67baa0f`**.
After it the three assertions live in DIFFERENT FILES: `unnarrowed.differences` at
**`test/topology-projection.test.ts:218`** (verify), `narrowed.log` at **`test/topology-reconcile.test.ts:231`**
(verify) and `narrowed.differences` at **`test/topology-reconcile.test.ts:249`** (verify). **AND THE SPLIT IS
PROVEN BY THE MUTATION RATHER THAN BY THE FILE MOVE:** under the exact same log-narrowing mutation the
reconcile file gave **2 failed / 3 passed** and the projection file **1 failed / 4 passed** — the two named
pins failing in their OWN cases, with their OWN messages, and `unnarrowed.differences` a **THIRD, INDEPENDENT
FAILURE** instead of the shadow that used to swallow them. **A pin that reports is not a pin that is
satisfied:** what the split bought is the REPORT, and the reason S7 stays obstructed is not this one.

**BYTE-EXACT REVERT, proved as a DIGEST rather than as a green:**
`sha256sum test/fixtures/wiki-topology-diff.ts` prints
`e4910e622ab7a3236ef583eea7d60d07211b6706b4b237192804ac5fb53d3ae3`, `git status --porcelain` is empty and
`git diff --stat` is empty; post-revert `test/index-membership-f12.test.ts` is **6/6** and
`test/topology-reconcile-vs-projection.test.ts` is **7/7** — **THAT `7/7` IS THE STATE AT `ee16794e`, AND THE
FILE IT WAS MEASURED IN NO LONGER EXISTS:** `test/topology-reconcile-vs-projection.test.ts` was DELETED in
`9e8aff47`, and its two halves are now `test/topology-projection.test.ts` and
`test/topology-reconcile.test.ts`, **5 cases each**. The sentence keeps its tense and gains its location,
because **a record of a past state is kept and a record of a current fact is corrected.**

**AND ONE MEASUREMENT OF NOTHING, kept as the class it is:** `test/index-membership-f12.test.ts` was **6/6
GREEN UNDER the mutation because it does not import `comparePagesTopology` at all** — the same defect as a gate
that compared zero files, arriving through a suite assignment rather than through a tool.

**WHAT REMAINS OWED, stated so no reader can turn this into a green.** **THE TWO NAMED PINS ARE OBSERVED, as
of `9e8aff47` (tree `ee514a5c`):** the split landed, the mutation now reddens each pin inside its own file
(reconcile **2 failed / 3 passed**, projection **1 failed / 4 passed**), and the shadowing that kept their
report unread is **STRUCTURALLY GONE** rather than worked around. **The coverage ledger's uncovered rules are
UNCHANGED** — GONE-1's and GONE-2's settle cases and GONE-3's second reader are what they were; and **the
cross-check's mutation is NOT isolated**, so an edit that reshapes the mapping fails three cases and names no
rule. **ONE reason stood between this and a proof, and it was not a fixable defect: THE ABSENT PRODUCTION
CONSUMER**, which no run closes (the paragraph above). **The split therefore CONVERTED a TWO-REASON debt into
a ONE-REASON debt, and the one that was left was a SCOPE LIMIT rather than a defect** — the flip removed it,
not a worker: production reads the projection since §"The flip: the graph reads its own projection", so this
paragraph is the state BEFORE the flip and is kept at that tense.

**REPORTING A DEFECT IS NOT THE SAME AS APPLYING THE STANDARD TO YOUR OWN EVIDENCE.** The mutation was run, it
failed on the assertion that does not name the rule, **the misattribution was reported accurately — and the
conclusion the exercised-versus-proven definition forces was not drawn.** **DESCRIBING THE WORLD AND JUDGING
YOUR OWN CLAIM AGAINST THE WORLD ARE DIFFERENT ACTS, AND THE SECOND ONE IS THE ONE THAT COSTS SOMETHING.** The
definition lives where it was written, in `odd/tasks/wiki-event-sourced-topology.md`, `## S7 …` §3, and it has
three clauses: the rule is exercised when the comparison runs over a corpus; it is proven when it was observed
**to be able to fail**, on a named population, **with the red naming the rule**. **The third clause is the one
that failed AT `89190a2a`, so S7 was EXERCISED AND NOT PROVEN there** — and **it is SATISFIED as of
`9e8aff47`**, so what kept S7 unproven THEN was neither a clause of the definition nor a missing run: it was
the absent production reader, which the flip has since supplied.

**`bc764650` carries `Risk: item 6` because three runs were owed when it was committed — RED, GREEN and
the mutation RED — and item 6 is literally "no test would catch a regression in what changes". Those three
runs NOW EXIST and are quoted above; what is still missing is the commit that lands them with this record — and
**the two named pins that were still owed INSIDE them are now OBSERVED (`9e8aff47`, above), so the residual is
no longer the shadowing.** So the line reads: `Risk: item 6` STANDS UNRESOLVED UNTIL THAT COMMIT EXISTS, and
its residual is the absent production consumer rather than an unrun instrument or an unreachable pin. **That
residual was the absent production consumer, and the flip has since supplied it; the line is kept as the
state at `bc764650`.**

**THE DEBTS WERE ALWAYS THERE; WHAT CHANGED IS THAT THEY ARE NAMED — a branch with ONE UNNAMED DEBT is
worse than a branch with FIVE NAMED ONES, because the first cannot be discharged in a window and the
second can.** The consequence is that the debt count rising while the code shrinks is **not a
regression**: it is the difference between a number and a list, and the measurement getting sharper.

**The consolidation's coverage delta, as a ledger.** Four queries used to compute the pages side. One
line each, with where its assertion lives now:

| Deleted | What it asserted | Where that assertion lives NOW |
| --- | --- | --- |
| Suite A's `EXCEPT` query (`topologyDiff`, two `EXCEPT`s over `unnest(p.links)`) | both directions — `log_not_in_pages` and `pages_not_in_log` | **IN `comparePagesTopology`**, and asserted by suite A's `expectEmptyDiff`, by suite B's `intact` / `broken` / `healed` comparisons, and by the F13 pin |
| Suite A's totals query (`topologyTotals`) | both edge counts as a PAIR, and per-corpus emptiness across every existing corpus | **IN `comparePagesTopology`** (`PagesSideTopology.links` counts every link BEFORE narrowing) and asserted as the pair `{ pagesEdges, logEdges }` in `expectEmptyDiff` |
| Suite B's `pageEdges()` | that every link `wiki.pages.links` holds reaches the comparison, so a phantom could not pass silently | **IN THE NEW PIN** — `expect(intact.pages.excluded, "no link here names a retired identity, so the narrowing removed nothing")`, which is stronger than the count it replaced: an exclusion is now a named value |
| Suite B's `pagesDiff()` | the two directions with the pages side narrowed by hand, and target narrowing as a VALUE | **IN THE NEW PIN** — the set the one implementation returns WITH the rule and WITHOUT it, the excluded edges by name, and `narrowed.log` asserting the log side was never narrowed |

**Then the GONE items, each a decision with the instruction that would settle it:**

- **(a) The pages-side from-filter (`page_directory = 'concepts'`, `orphaned = false`) and the
  qualified-target passthrough: GONE BUT PRE-EXISTING.** The same two rules existed in the deleted SQL
  with **no corpus exercising either**, so this is an UNCOVERED rule that moved into TypeScript, not
  coverage that was lost. **Settle it by** staging an orphaned `concepts` page that HOLDS a link (its
  edge must be absent), a page in another directory holding a link (same), and a target stored already
  qualified (`concepts/x`, whose prefix must not be applied twice).
- **(b) The raw-SQL-versus-store read of `wiki.pages.links`: GONE, ADVISORY.** The fixture reads the
  column through `listStoredPagesUnfiltered`, so the page store's own mapping is now the SOLE reader in
  both suites — and a mapping that dropped or reshaped a link would move both sides of the comparison
  the same way. **Settle it by** reading one row BOTH ways in one case (the store's `links` and a raw
  `unnest(p.links)`) and asserting the two edge sets are equal.
- **(c) The two INDEPENDENT READERS becoming one: a design property lost on purpose.** A SQL `EXCEPT`
  and an in-memory set difference were two ways to compute the same pages side, and their agreement was
  a cross-check; a defect inside `comparePagesTopology` is now invisible to BOTH suites at once. That is
  the price of one implementation, and what still holds the comparison honest is that neither side is
  computed by the suite that asserts it: the read model comes from the store, the membership from the
  rule module, and each suite's log side from its own independent reader.

**Why the ledger belongs beside the certificate:** "no suite reads `wiki.pages.links` any more" is a
statement about the **RULE**, while the ledger of what the four deleted queries measured is a statement
about **COVERAGE** — and **only the second can regress without anyone noticing.** A rule that changes
shape is visible in the diff; coverage that quietly stopped being asserted is not, which is why the
traded-away coverage and what would buy it back are written down here rather than left in a commit body.

## Two instrument defects found while certifying, neither fixed here

1. **The fallow base label.** `scripts/fallow-ci.sh` renders its verdict parenthetical as
   `(the merge-base with ${BASE_REF})` **unconditionally** (`:62` binds `BASE_REF` from `FALLOW_BASE`;
   `:87` then computes a merge-base), so the message reads identically whether the base was SUPPLIED by
   the caller or DERIVED as a merge-base — an instrument whose output describes a different computation
   than the one the caller chose. **The standing rule:** every fallow verdict written into any record
   states which form was used, and **never quote that parenthetical as evidence of how the base was
   chosen.**
2. **No `pre-merge-commit` hook.** Git dispatches `pre-merge-commit` for merge commits, and this
   repository's `.husky` holds `commit-msg`, `lib`, `pre-commit` and `pre-push` — no
   `pre-merge-commit`, no `post-merge`. So `fallow:ci`, `tsc --noEmit` and `typecheck:foundation` **do
   not vet a merge commit at all**, and a merge is where two histories combine.

Both are the same class the certification produced repeatedly: **a check that appears to cover a step
and does not.** Neither is this feature's and neither is fixed here; each needs the owner of that gate
surface.

## A hook is a sequence, so citing it requires naming which gates ran

**"hook green" is ambiguous, because a hook is not one check.** `.husky/pre-commit` runs three gates
**in order** under `sh -e` — `fallow:ci`, then `tsc --noEmit`, then `typecheck:foundation` — and `sh -e`
aborts on the first non-zero exit, so an abort at gate one leaves the other two **UNREACHED, not
passed.**

**The concrete case that produced the rule.** The first attempt to commit the coverage checkpoint was
blocked by `fallow:ci` on an introduced duplication. "The hook passed types" would have been **false in
a way nobody could see**, because `tsc` and `typecheck:foundation` were never reached. The retry ran all
three, and **THAT** is why the second attempt can be cited.

**The requirement, in one operative sentence: WHENEVER A HOOK IS CITED AS EVIDENCE, SAY WHICH GATES
EXECUTED AND WHICH WERE NEVER REACHED.**

## A ratchet's output names what crossed the line, not what it scanned

**A RATCHET'S OUTPUT NAMES WHAT CROSSED THE LINE, NOT WHAT IT SCANNED.** `typecheck:tests` scanned **86
distinct paths and 235 diagnostics, of which EXACTLY ONE was above baseline**, and **the gate printed ONE
line** — the path and count of that one diagnostic. So the report is silent about the other 234 diagnostics:
the stored allowance holds **234 across 85 paths** (`test-typecheck-baseline.json`), and the live scan
returned 235 across 86, one of them above. A reader who takes that one printed line for a summary of the
codebase has inferred health from a report that never claimed it.

**THAT FIGURE IS NOW SUPPORTED BY ARTIFACT RATHER THAN BY ARITHMETIC, AND THE ARTIFACT EXISTS BECAUSE THE
RULE ABOVE WAS WRITTEN AN HOUR BEFORE THE FIGURE WAS RE-DERIVED.** Three files under
`/home/urgosxd/.herdr/worktrees/llm-wiki-compiler/feat-wiki-topology-delegated/.llmwiki/evidence/`, all at
commit `9e8aff47`: `typecheck-tests-9e8aff47.log` is the ratchet's own run — exit **1**, its one printed
line naming `packages/wiki/src/ingest/web-error-redaction.test.ts: 1 diagnostics exceeds baseline 0`, which
is the pre-existing red of F2; `typecheck-tests-rebaseline-dryrun-9e8aff47.log` is the ratchet's own
**dry run** (`--rebaseline` without `--confirm`, which writes nothing) reporting `ADDED: 1 file`, `REMOVED:
0 files`, `INCREASED: 0`, `DECREASED: 0` and **`Total errors: 234 -> 235`**; and
`typecheck-tests-population-9e8aff47.log` is the live set — **2427 files checked, 86 paths with a
diagnostic, 235 diagnostics**, one line per path. The allowance side is `test-typecheck-baseline.json` read
directly: **85 paths, 234 diagnostics**, configuration `64ed8f76…` on TypeScript `5.9.3` on both sides, which
is why the two runs are comparable at all. **`.llmwiki/` IS GITIGNORED: these are durable on disk and they
die with the worktree, which is stated here rather than implied away**, and it is why the retention section
above puts the gate of record's summary on the COMMITTED rung instead.

**AND THE IRONY HAS CHANGED OBJECT RATHER THAN DISAPPEARED:** this section demands that a ratchet be cited
with its scanned population, and the one figure in this record whose population had no saved artifact is now
the figure whose population was saved — not because anyone grew more careful, but because the sentence above
was already written when the figure was re-derived.

**THE COROLLARY, IN THE IMPERATIVE: WHENEVER A RATCHET IS CITED, STATE THE SCANNED POPULATION ALONGSIDE THE
CROSSED COUNT.** The reason is one sentence long: **"235 diagnostics scanned, 1 above baseline" is a sentence
about the CODE, while "one type error" is a sentence about the REPORT.** The scanned count is what makes the
crossed count's denominator visible, and a crossed count without it is a fraction with the bottom line torn
off.

**AND THE ONLY CLAIM WORTH MAKING ABOUT A RATCHET YOU HAVE JUST FAILED is that the defect was FIXED rather
than MOVED, stated with the population and the allowance in the same sentence.** The lint evidence for the
cap fix in the shared fixture reads, verbatim: **`2547 files scanned; 550 baseline violations in 392 files
across 417 rule/file entries; no regression`**, exit **0**. **550 in 392 across 417 is the stored allowance,
and it is the figure the feature document quotes at every earlier checkpoint of the feature**, so the
`max-lines-per-function` excess came out of the function and did not go into the baseline. **A ratchet that
turns green because the allowance grew is a gate that was paid, not passed.**

## The window rule, and the fifth clause it was missing

A run is evidence only if the host could have served it, so the rule states five clauses. Four of them are
instruments: **CPU idle ≥ 50%** read from the `id` column of the same 10 s `vmstat` sample (the direct
measurement `loadavg` stood in for), **swap ACTIVITY near zero** (`si`/`so`, never occupancy), **memory
reported and not thresholded**, and **a bracketed window** — one reading before and one after, with the
gap between the first FAILING read and the opening read declared. The fifth was missing until a near miss
supplied it.

**The fifth clause, adopted: A SUITE'S PRESENCE MAKES A READING VALID AT A BRACKETED INSTANT, BUT
OWNER-SESSION LIVENESS IS THE FACT THAT OUTLIVES THE PROCESS.** The reason is `tinypool` churn — four pids
appeared and two exited between two scans taken seconds apart — so "zero vitest processes" is **transient
by construction** and answers *is anything running now*, never *will anything finish*. And the operative
sentence for any future classification: **WHEN CLASSIFYING A SUITE, THE QUESTION IS NOT 'IS A VITEST
RUNNING' BUT 'IS THE SESSION THAT ASKED FOR IT STILL ALIVE', AND THE ANSWER LIVES IN THE PI/HERDR PARENT,
NOT IN THE COVERED PROCESS'S ppid.**

**The instrument that makes the fifth clause usable** is a BOUNDED POLL with a `kill -0` guard —
`for i in 1..34; do if ! kill -0 <pid>; then break; fi; sleep 10; done` — because `kill -0` tests
EXISTENCE rather than ancestry, which is precisely the property a REPARENTED process no longer carries.

**The near miss, and what reaping the process tree would have destroyed.** The host was occupied by a
long-running suite: **PID 3503944 held two refused window readings**. That pid then EXITED and a new suite
appeared as **PID 3888046, in a different worktree**
(`/home/urgosxd/.herdr/worktrees/llm-wiki-compiler/feat-kg-event-sourced-graph`), whose parent chain
terminates at `systemd --user` with **ppid 1 — which is exactly the shape of a dead-session orphan.**
**Had anyone reaped on the process-tree evidence, they would have killed 3888046: another branch's
CERTIFICATE CAPTURE, the one measurement in this project that cannot be re-created afterwards.** Liveness
was established from elsewhere instead — a live `pi` process (pane `wF0:p2V`,
`PI_HERDSMAN_LABEL=kg-cert-capture`) with a shell child running the bounded poll above. **THE PARENT LINK
BROKE; THE OWNER DID NOT.** The difference between waiting four minutes and destroying the only
irreversible artifact in the feature was establishing liveness from the live owner session rather than
from the covered process's ppid.

**Every reading carries its own provenance, one line, mandatory from here on: a window reading states its
PIDS OBSERVED, THE OWNER SESSION AND PANE THAT IS ALIVE, and THE EVIDENCE USED for that liveness.** The
reason in one sentence: a reading whose validity depends on an unrecorded liveness check is a reading
nobody can audit — the same defect as a count whose population is unstated.

**THE SIXTH CLAUSE, EARNED BY A COLLISION THAT BOTH BOUNDARY SAMPLES MISSED: THE CONTAMINATION CHECK IS
POST-HOC OVER THE RUN'S [START, END] INTERVAL, BY `lstart`, NOT ONLY AT ITS TWO BOUNDARIES.** It JOINED
the fifth rather than replacing it: the fifth was earned by a boundary that was MISSING, and this sixth was
earned LATER, by a collision BOTH boundary samples missed — so the title above still describes how the rule
BEGAN, and the sixth arrived after that rule had already been used. A boundary
reading answers a question about an INSTANT; the run it brackets is an INTERVAL, and **a boundary check
cannot see a process that starts between the reading and the launch.** So every process visible at the
close is checked against the run's interval, and **ANY PROCESS WHOSE `lstart` FALLS INSIDE THAT INTERVAL
DISQUALIFIES THE RUN — EVEN IF BOTH BOUNDARY SAMPLES WERE CLEAN.** The sample proves the instant it was
taken; the interval is proved by `lstart` compared against it, and nothing else in the window's instrument
set can prove it.

**AMENDED BY ITS FIRST REAL APPLICATION: THE INTERVAL CHECK MUST USE ONE TIME BASE, AND THAT BASE IS `/proc` START TICKS BY DEFAULT — NEVER `lstart` AGAINST `date -u`.** `ps lstart` prints LOCAL TIME while `date -u` prints UTC, so on any host that is not UTC the comparison is **WRONG BY THE UTC OFFSET** — five hours on the host that found this — and wrong in the direction that **STILL PRINTS A CLEAN RESULT for any process whose start fell inside the shifted window.** A clause written as "by `lstart`" therefore named an instrument whose two readings were not in the same units. The instrument this rule names from now on is `btime` from `/proc/stat` plus field 22 of `/proc/<pid>/stat` divided by `getconf CLK_TCK`: **a MONOTONIC EPOCH COMPARISON with no locale, no DST and no `LC_TIME` dependency, and `getconf CLK_TCK` making the scale explicit.** If `lstart` is used at all, **its interval must be computed in the same local base and its parse pinned with `LC_ALL=C`** — because `lstart` is **BOTH local-time AND locale-formatted**, so `date -d "$lstart"` can silently parse differently under a different `LC_TIME`. **The timezone was the SMALLER half of that defect.**

**AND THE REASON, WRITTEN WHERE THE CLAUSE IS, BECAUSE IT IS THE SENTENCE THAT MAKES IT STICK: A CHECK CAN BE WRONG IN THE DIRECTION THAT STILL PRINTS CLEAN.** It is the same shape as the rule recorded below — a wrong reading that prints absurdity gets questioned, and a wrong reading that prints cleanliness gets signed — arriving this time through units rather than through timing.

**AND THE READ THAT MAKES THE CLAUSE HOLD: RE-READ THE CONTAMINATING PID AFTER THE RUN.** A killed parent
can leave **POOL CHILDREN THAT RE-PARENT AND OUTLIVE THE KILL** — the same reparenting shape the `kill -0`
guard above was written for — so **A PARENT THAT IS GONE IS NOT A SUITE THAT IS GONE.** A close that reads
the contaminating pid once, finds it dead and files the run as clean has measured the parent rather than
the workload; the post-run read is the only thing that tells those two facts apart, and it is the one step
that would let this collision survive the clause above.

**THE INCIDENT THAT WROTE THE CLAUSE, with the numbers that make it memorable: the opening `ps` read ZERO
vitest, turbo and tsup processes at 08:20:2x, the contaminating suite's `lstart` is 08:20:23Z, and the gate
started at 08:20:33Z.** So **the opening sample was TRUE and USELESS** — one or two seconds early, ten
seconds ahead of the launch — and **the closing reading plus `lstart` is what proved the overlap end to
end: ELEVEN vitest processes, swap 4095/4095 MB, `loadavg` 45.83.** **THE ELEVEN AND THE 45.83 ARE NOW RECORDED
EXACT IN THAT ARTIFACT, ADDED AS EXACT FIGURES RATHER THAN AS A TIGHTER BAND OF THE `45–55` IT ALREADY CARRIED** —
because **A RANGE IS NOT THE ABSENCE OF PRECISION, IT IS PRECISION'S ALIBI: a figure recorded as a band becomes
uncheckable while still looking documented**, and the band it sat inside contained it without recording it. Under
that pressure the run aborted on
`ERR_IPC_CHANNEL_CLOSED` **before vitest printed any summary**
(`odd/tasks/gate-of-record-c584484.md:10`, `:38-44`), so it had **NO POPULATION, NO SKIP LIST and NO BUILD
DECISION** — and **its tree remains UNGATED.** The provenance is `odd/tasks/gate-of-record-c584484.md`, whose
window and sibling line the same numbers carry at `:4` and `:38`: a run that is **neither a pass nor a
fail** is the cheapest kind of contamination to inherit, because nothing in it contradicts anything.

**AND THE LINE RECORDED VERBATIM, because it is a rule about instruments rather than about hosts: A WRONG
READING GETS QUESTIONED AND A TRUE READING GETS BELIEVED — WHICH IS WHY A TEN-SECOND GAP IS MORE DANGEROUS
THAN AN OBVIOUSLY BROKEN INSTRUMENT.** A zero that is wrong is caught by its own absurdity; **a zero that
is right is signed without a second look**, and the ten seconds between that signature and the launch are
exactly the window no one reopens.

**THE COROLLARY, STATED AS A RULE BECAUSE IT WILL RECUR: A STATE CHANGE IS NOT A READING.** A supervisor
may relay that a workload was stopped, and **THE DETERMINATION THAT THE HOST IS CLEAR BELONGS TO THE
SESSION TAKING THE SAMPLE, FROM ITS OWN SAMPLE, BY THIS CLAUSE** — because **a relayed "the host is
clear" is the same true-and-useless input arriving through an authority instead of through a timing gap.**
An authority reports an ending; only a post-hoc `lstart` over the interval reports whether the interval was
clean.

## The window's evidence dies with the worktree, and the rules it earned

**THE EVIDENCE THAT DIES: the window's 13 artifacts live at `.llmwiki/window-evidence/` and `.llmwiki` IS
GITIGNORED** (`.gitignore:10`), so they are **durable ON DISK ONLY, dying with the worktree.** Nothing
retains them: no commit carries them, and the retention rule stated above for the gate log applies here
without being satisfiable yet, because a worktree removed by tidy-up takes all thirteen with it.

**WHICH OF THE THIRTEEN A FUTURE READER ACTUALLY NEEDS: three. The other ten are working files.**
`coverage-GREEN.log` (**the three cases plus the `[test-database] started … schema replayed` line**),
`mutation-RED.log` (**the mutation's effect**), and `pins-restored.log` (**the loop closed by a value**). The
rest — the three readings, `coverage-RED.log`, `phase0-baseline.log`, the four mutation/revert diff logs and
`SUMMARY.md` — are the working files that produced those three, and a reader who cites one of them without
noticing that the three carry the measurements has quoted an instrument rather than a result.

**THE RULE, IN THE IMPERATIVE: BEFORE SPECIFYING A SUITE FOR A MUTATION TEST, CONFIRM IT IMPORTS THE SYMBOL
UNDER TEST.** The finding that earned it: **the suite named for the pin mutation does not import
`comparePagesTopology` at all** — `grep -c` over `test/index-membership-f12.test.ts` returns **0** — and its
**6/6 green UNDER THE MUTATION WAS A MEASUREMENT OF NOTHING**: the same defect as a gate that compared zero
files, arriving this time through an **INSTRUCTION** rather than through a tool. **One grep would have
caught it**, and the run that actually held the pins had to be named by the worker instead.

**THE STANDARD, as a standard rather than an incident: AN INSTRUCTION THAT DESCRIBES A WORLD THAT DOES NOT
EXIST IS SATISFIED BY ITS INTENT, WITH THE MISMATCH REPORTED — NEVER BY MANUFACTURING THE ARTIFACT THE
INSTRUCTION ASSUMED.** The instance: a printed diagnostic was expected in a suite that emits none, and the
correct handling was to **report the absence and quote the print from the file that does emit it** — the
`[topology-diff] F13:` line in `test/topology-projection.test.ts`, which carries the values.

**ONE WINDOW-RULE CLAUSE EARNED BY MEASUREMENT: `vmstat`'s FIRST data row is the since-boot CUMULATIVE
average, so the window is judged on the INTERVAL row.** That first row is **identical in every reading** —
`si 63 / so 122` in all three, against an uptime of **102892 s** — which is what identifies it as cumulative:
the same figures three times running cannot be an interval's activity. A literal reading of the first row
would **fail every window forever**, which is the rule made unfalsifiable in the wrong direction: a clause
that never passes is a clause that never tells you anything.

## The branch lands atomically, or not at all

**THE BRANCH LANDS ATOMICALLY OR NOT AT ALL.** Its own commits change its own tests and its own fixtures,
so a **PARTIAL** landing — a cherry-pick of one commit, a merge of some but not all of them — can leave a
tree in which files that passed on the full branch are **red**. **The landing is ONE fast-forward of the
whole branch, verified by a bracketed host reading, with main's sha read AT THAT MOMENT.** No partial
merges, no cherry-picks, no "just the feature commit".

**This is a correctness constraint rather than a convenience**, and the reason is one sentence long:
**the branch's tests and the fixtures those tests read move together.** A tree assembled from part of the
branch is a tree **no run in this record ever measured**, so its greens would be borrowed from a measurement
of a different set of paths — the same asymmetry the certificate section already states for trees, applied
to landings: **a claim is valid for the tree it was read at, so a landing that produces a THIRD tree inherits
no claim at all.**

**AND WHY THE LANDING IS INDEPENDENT OF THAT FAILURE, which is a stronger statement than "probably fine".**
**`81bcfec6` IS AN ANCESTOR OF `58d47638`**, the gate of record measured **`aae2521b`, INSIDE that
ancestry**, and **`main` IS that ancestry** — so a **sibling-provenance error** of the kind recorded in this
file, whose four failing runs measured a tree outside all three, **CANNOT REACH any of them.** That is why the landing is
**unaffected** rather than merely unalarming: no run cited for the landing read the tree those failures read,
and the certificate's own invalidation test — the tree diff — never sees it. **And being unaffected by a failure
is not being measured: `main`'s current tree is UNGATED, and those are two different facts.**

## A repetition is read by which world it landed in, not by the count of greens

**A repeated run answers a narrower question than it looks like it does: THREE PASSES ARE A FAILURE TO
REPRODUCE, NOT A PROOF OF DETERMINISM** — a test that fails one run in ten passes three of three most of
the time, so "all three green" means "not reproduced in three runs", never "the file is fine". A
reconciliation must therefore **NAME WHICH OF THREE WORLDS** it landed in, because the consequences
differ: **(a) DETERMINISTIC-PASS**, where the contrary observation was an environment that has since
changed and the failure does not reproduce; **(b) DETERMINISTIC-FAIL**, where the gate of record's
zero-failure line is contradicted; and **(c) NON-DETERMINISTIC**, where **BOTH runs were true** and the
suite carries a test whose verdict moves while the code does not.

**All three worlds rest on ONE PRECONDITION that this investigation examined LAST and should have examined
FIRST: that the runs being compared measured THE SAME TREE.** It was false for the length of the hour — the
passing run executed here and the four failing runs executed a copy of another worktree's content, recorded
in §"The mechanism: the copy's tree, established by reflog and by the diff itself" — so **the rule is
stated as a rule: BEFORE NAMING A WORLD, ESTABLISH THAT THE RUNS SHARED A TREE, by sha AND by what each run
actually resolved**, because a repetition across two trees is not a repetition at all. It contradicts
nothing and confirms nothing: neither run was the other's contrary observation.

Two refinements make the worlds usable. **(i) IF THE REPETITION COMES BACK GREEN, THE NEXT STEP IS A READ
AND NOT MORE RUNS** — look at that test for wall-clock dependence, ordering dependence, and dependence on
state left behind by another file, **and read the assertion's own sentence first**, since that sentence
ended this investigation rather than opening it. **(ii) EVERY RUN IN A REPETITION MUST CARRY ITS OWN
BRACKETED HOST READING**, and that instrument earned its place by being what let the alarms be killed: the
readings existed, they bracketed every run, and they are what made a load story **testable instead of
merely tellable**. **A bracketed reading does not license a contention explanation; it is the input to one,
and here it was measured AGAINST the failure rather than assumed in its favour.**

**The operative consequence: IF A GATE-OF-RECORD LINE IS EVER CONTRADICTED OR FOUND UNSTABLE, THE CAVEAT
GOES ON THAT LINE ITSELF — THE SUITE CONTAINS A TEST WHOSE VERDICT IS NOT STABLE ACROSS RUNS ON THE SAME
CODE — and it is a finding about the repository rather than about the feature that happened to measure
it.** It does not get absorbed into a skip, a footnote, or a rerun. **The condition inside that sentence is
load-bearing and this investigation is the case that exercises it: the caveat is owed for a contradiction ON
THE SAME CODE, so a contradiction later shown to have been measured on TWO TREES puts no caveat on any
line.**

## The database-provenance hypothesis is refuted by the other branch's own logs

**One file's verdict, from another branch, is recorded here as measurements first and a REFUTATION
second.** The same file, **byte-identical at `81bcfec6`, `aae2521b` and commit
`58d47638e17eda03a734df0dd9aee55987c440c0` with an identical selector config**, PASSES ALONE **3/3 (exit
0, 6.17 s)** against a database **the harness STARTED and whose SCHEMA IT REPLAYED**; the full-suite gate
of 1362 files passed over it; and another branch's run fails it
**3/3 deterministically with a database attached**. **Two candidate explanations were REFUTED BY MEASUREMENT
rather than left unsupported:** a genuinely unstable verdict (it passes alone, cleanly), and dependence
on state left by other test files (it passes alone at all).

**The hypothesis that survived those two is kept, because a reader deserves to know it was TESTED rather
than forgotten: THE VERDICT DEPENDS ON THE PROVENANCE OF THE DATABASE THE RUN ASSERTED AGAINST — STARTED
AND SCHEMA-REPLAYED VERSUS ADOPTED — and not on which other files ran.** It was a serious hypothesis and its
precedent sits inside the harness: `test/fixtures/testcontainers-postgres.ts:74` states that **the reuse path
skips `org.testcontainers.session-id`**, while the reusable container `pensive_lalande` **CARRIES that
label** (`session-id=c6d2122f…`) — and **an adoption path disagreeing with its own documentation is exactly
the shape that hypothesis described.**

**IT IS REFUTED BY THE OTHER BRANCH'S OWN LOGS, and by five of them.** All **FIVE** runs of the same file
print the SAME line at line 4: `[test-database] started pgvector/pgvector:pg16 container <name> on
postgres://…; schema replayed`. **FIVE DISTINCT CONTAINERS AND PORTS** — `pedantic_bose`/34034,
`goofy_heisenberg`/34028, `quirky_heyrovsky`/34029, `ecstatic_goldberg`/34030, `jolly_gates`/34032 — **and
NOT ONE of the seven logs contains the words `adopt` or `reuse`.** The harness's own declared semantics say
the same thing independently: `test/fixtures/testcontainers-postgres.ts:84` states that an UNSET reuse
switch means a run **"starts a container of its own and replays the schema on it"**, so five containers is
exactly what an uninstructed run of that harness does.

**RULE: THE DATABASE-PROVENANCE HYPOTHESIS IS REFUTED BY THE OTHER BRANCH'S OWN LOGS. Every run started its
own container and replayed its own schema, so the ADOPTED-WITHOUT-REPLAY conditional HAS NO ANTECEDENT, and
no green on an adopted container was ever at stake in this file.**

**The blast radius, kept as a conditional whose antecedent was MEASURED AND FOUND FALSE** — kept, in its own
words, because the next reader deserves to know it was tested rather than forgotten: **IF the provenance
line had landed as ADOPTED WITHOUT REPLAY, THEN the blast radius is not one file** — a suite that is only
green against a started-and-replayed database would mean **EVERY GREEN OBTAINED ON AN ADOPTED CONTAINER
ACROSS THE REPOSITORY IS UNVERIFIED**, the caveat would belong on the gate-of-record line as a statement
about the **HARNESS** rather than as a note about one test, and it would become **its own fix branch**.
**The antecedent is false on the measured evidence, so no green cited in this record rests on an adopted
container and no fix branch is owed for it** — a refuted conditional is retained precisely so the next
investigation does not have to re-derive its refutation.

## The determinism alarms, in the order they died

**The error that made these refutations necessary: A FAILURE THAT REPRODUCES IS NOT A FAILURE WHOSE CAUSE IS
INDEPENDENT OF THE CONDITIONS IT REPRODUCED IN.** Four runs — three plus a fourth identical — **all shared
ONE environment**, and **determinism across runs in the same conditions is fully consistent with a stable
ENVIRONMENTAL cause, and says nothing about independence from those conditions.**

**THE RULE: REPRODUCIBILITY IS EVIDENCE ABOUT A RESULT'S STABILITY, NOT ABOUT ITS INDEPENDENCE FROM THE
CONDITIONS IT WAS REPRODUCED IN.** A reproduction rules out flakiness; **it does not rule out the environment
the reproductions shared.** What follows is the order in which the alarms raised under that rule died.

**1. CONTENTION: REFUTED BY WALL TIME THAT MOVED WHILE THE FAILURE DID NOT.** Two runs fail at **16.64 s**,
two fail at **6.20 s and 6.69 s** — and **all four with the IDENTICAL `AssertionError` at `:322`, `:338` and
`:356` of the test file.** **WALL TIME MOVED 2.7x AND THE FAILURE NEVER MOVED**, which is the one outcome a
load hypothesis cannot produce. And the 16.64 s is not test time at all: **the tests bucket is 266-274 ms,
and roughly 11 s sits OUTSIDE the printed buckets, in container and `globalSetup` cost** — so the number that
looked like a starved assertion was the price of starting a database.

**2. TIMEOUT: EXCLUDED BY DECLARATION, NOT BY ARGUMENT.** `vitest.config.ts:4-5` declare
`TEST_TIMEOUT_MS = 30_000` and `HOOK_TIMEOUT_MS = 60_000`, applied at `:45`/`:46`. **The worst single case is
107 ms and the worst run 16.64 s**, against a 30 s case budget and a 60 s hook budget. **RULE: A RECITED
DEFAULT LOST TO A DECLARED VALUE** — vitest's 5 s default was quoted from memory while the project declares
30 s **in the file that configures the very run being explained** — **and this time the recitation produced a
hypothesis instead of a note, which is worse.**

**3. REBUILD: EXCLUDED BY ARITHMETIC.** `tsup` costs **~42 s**, and three of the four failing runs were
**16.64 s, 6.20 s and 6.69 s IN TOTAL** — **A SIX-SECOND RUN CANNOT CONTAIN A FORTY-SECOND BUILD.**

**4. THE READ LIST CAME BACK EMPTY OF SUSPECTS, AND THAT IS A RESULT rather than a failure to find.**
`test/setup/test-database-url.ts` sets exactly **two env vars** (`:139`, `:140`) and **no pool, connection,
statement or idle timeout**; the test has **NO `beforeAll` and NO `beforeEach`**; there is **NO retry
construct** — `:354` is a second straight-line call after a **SYNTHETIC throw at `:307`**, so **THE TEST
CONSTRUCTS ITS OWN FAILURE MODE** and there is nothing for contention to amplify; **no advisory lock, no
`FOR UPDATE`, no `lock_timeout`, no `sleep`** anywhere in the path; and **pool arithmetic is irrelevant
because the three cases are sequential on one harness.** A read that returns no suspects is evidence about
the CLASS, and it is what moved the investigation off the harness and onto the code.

## Every alarm died by reading, and the run still queued was cancelled as redundant

**EVERY ONE OF THE FIVE ALARMS DIED BY READING AND NONE BY A RUN** — database provenance, rebuild,
contention, timeout, tree difference. That is the strongest statement this investigation can make, and it is
a statement about METHOD rather than about luck: each alarm had a command that could have tested it, and each
was killed by a document, a log line, a blob hash or a config value that already existed. **And the one run
still queued — the file executed ALONE at `81bcfec6` on a bracketed clean host — WAS CANCELLED AS REDUNDANT
once the reflog and the diff established the mechanism. A RUN THAT WOULD RE-MEASURE AN ANSWERED QUESTION IS
NOT DILIGENCE.**

## The mechanism: the copy's tree, established by reflog and by the diff itself

**The four failing runs executed from `/tmp` COPIES** — `/tmp/gpcqihnG/kg-wiki3-hYOFFw` and
`/tmp/gpsDmRq2/kg-forced-BYWUYb`, **both since deleted** — **and the passing run executed from this worktree
at `58d47638`.**

**The copy's tree is established by REFLOG, not by inference.** The kg worktree's HEAD was `338665c7` from
**01:12:31 until 01:29:20**, and `git diff --stat 338665c7 b4041d44` is
`odd/tasks/kg-event-sourced-graph.md | 12 +++++` — **a DOCS FILE ONLY, every code, fixture and test blob
identical.** HEAD was on that content **BEFORE the first copy at 01:28**, so this is **DECISIVE, not
suggestive.**

**THE DIFF THAT MATTERS IS THE RETIREMENT WRITE ITSELF.**
`packages/llmwiki-kg/ts/src/core/source-forget.ts` is `5361752e` in that tree against `036d9e43` here,
landing at `9c8ed978` on **2026-12-10 22:51:15** (`feat(kg): make the projector the writer of the graph
tables`) — **TWO HOURS AND THIRTY-SEVEN MINUTES BEFORE THE FIRST FAILING COPY.** The
`update ontology_entities set retired_at = now() … returning identity_key` is **REPLACED by a plain
`select` plus `stateRetirements(...)`**, with the same split on the edge half, so **THE MARK IS WRITTEN ONLY
BY THE PROJECTION: a removal batch whose projection is not materialized leaves `retired_at` NULL AND THE
ENTITY SERVED. THAT IS VERBATIM THE FAILING ASSERTION'S SENTENCE.**

**Also different there:** `topology-emission.ts` `9d9e853f` against `e1004c38`, `topology-events.ts`
`b8323f08` against `a0b6a47e` — and `git merge-base --is-ancestor 226e170e b4041d44` **EXITS 1**, so **THE
F14 FIX IS ABSENT FROM THAT HISTORY.**

**And ONE TREE ACCOUNTS FOR THE WHOLE RUN.** At that tree the test file is `a133887f` and `stack-harness.ts`
`2837fe23`, `kg-postgres.ts` `c5bfacc9`, `test-database.ts` `7fee34fb`, `vitest.config.ts` `b510d144`,
`page-source-seam.ts` `9afaa575`, `orphan.ts` `996a9a64` — **ALL byte-identical to the blobs this branch runs
with.** The harness, the database fixture, the config, the seams and the page-removal path were therefore the
SAME CODE in the passing and the failing runs, and the member that differs is the module that decides who
writes `retired_at`.

**CONCLUSION: THE FOUR FAILURES MEASURED A TREE THAT IS NOT `81bcfec6`, AND NEITHER THE GATE OF RECORD NOR
`main` WAS EVER RED — a sentence that clears a FAILURE and certifies no green: `main`'s current tree is
UNGATED.**

**And the assertion was the evidence, and it was the last thing anyone read.** "still served, `retired_at` is
null" is a statement about **WHICH CODE RAN**, not about timing, load or provenance. **Every hypothesis
chased for an hour was an attempt to explain ENVIRONMENTALLY a sentence that described a CODE STATE. RULE:
THE ASSERTION TEXT IS THE FIRST LINE OF A DIAGNOSIS, NOT THE LAST LINE OF A FAILURE.**

## What the failing test encodes, and whose change it is

**`packages/wiki/src/dimensions/wiki/page-removal-retires-graph.test.ts` ENCODES THE PRE-FLIP CONTRACT — it
asserts that THE REMOVAL PATH writes `retired_at`** — while **the kg slice deliberately moves that writer into
the projector.** Its three cases read the result back through `observed()`, which serves entities and parent
links through the predicate every graph reader splices (`retired_at is null`, `:241`/`:247`), and assert the
retired shape at `:322`, `:338` and `:356`. **So what the four failing runs exposed is NOT A REGRESSION IN
THAT BRANCH but THE CONTRACT CHANGE BECOMING VISIBLE**, and **THE TEST UPDATE BELONGS TO THE KG LANDING, IN
THE SAME CHANGE as that move** — with the record saying **THE CONTRACT CHANGED rather than that a test was
fixed.**

**And the boundary for that branch, stated so nobody crosses it: WIKI'S BRANCH DID NOT CARRY THE FLIP AT
THAT POINT, AND WAS NOT ASKED TO RECONCILE IT** — the flip has since landed in a feature of its own, which
changed no KG contract. Reconciling another slice's contract in the wiki's change would have put two
landings' semantics in one change and made neither readable. **ANY PROPOSAL TO TOUCH THAT TEST IN THE
WIKI'S FLIP IS THE WRONG CHANGE.**

## The input set includes what the module resolver does, not only what the import graph names

**The first audit compared the IMPORTS, and AN IMPORT CLOSURE IS NOT THE SET OF INPUTS THAT DETERMINE A
TEST'S BEHAVIOUR.** That first comparison measured the test file plus its **ten direct imports**, **two
fixture children**, and the `@repo/kg` package entry resolved through
`packages/llmwiki-kg/ts/package.json` — **14 blobs, ALL IDENTICAL at `58d47638`, `81bcfec6` and
`aae2521b`.** It is a real measurement of a real set, and it is the wrong set: files **no import statement
names** can change behaviour — `setupFiles` and `globalSetup` from the config, the fixtures tree,
`tsconfig`, and the build/stamp logic.

**So the wider set was measured at all three trees, and every member was IDENTICAL.** The members are
`vitest.config.ts`'s own path-naming keys, quoted from the file — `setupFiles`
`./test/setup/test-database-url.ts` (`:44`), `globalSetup` `./test/global-setup.ts` (`:87`), the
`resolve.alias` target `packages/wiki/src/index.ts` (`:31-34`), and the excluded-but-named
`test/sdk/packaging.test.ts` (`:78-84`) — plus every tsconfig and vitest config (root, test,
foundation-strict, kg, engine-e2e, vendor, vendor-e2e, and the kg package's own), `package.json`,
`pnpm-workspace.yaml`, `test/fixtures/test-database.ts`, and the alias target itself.

**THE FIXTURE TREE DOES DIFFER, and it was the one member expected to.** `58d47638` holds **218 files** and
`81bcfec6` holds **217**; **215 are identical**; the two that differ are
`test/fixtures/wiki-topology-diff.ts` (**ADDED** on the branch) and `test/fixtures/wiki-case.ts` (the branch
adds `RefusalOutcome` and `captureRefusal`). **The rule: A BRANCH THAT ADDS OR HOISTS A FIXTURE IS A BRANCH
WHOSE FIXTURE TREE DIFFERS, SO THE FIXTURE TREE IS AN INPUT SET A COMPARISON MUST MEASURE** — and here it
differs in exactly the two files whose own importing tests also differ, **so it names a set that the import
graph already named.**

**The build/stamp logic was read rather than assumed.** `scripts/build-stamp.ts:52` hashes `INPUT_DIRS`
`['src','packages','scripts']` and `:55` `INPUT_FILES` `['tsup.config.ts','tsconfig.json','package.json']`,
and **`TEST/` IS NOT HASHED**, so a fixture change never moves the hash — and that whole input set is
byte-identical between the two trees (**1642 entries, empty diff**), so **no rebuild could have differed
between the runs.**

**THE DECISIVE STRUCTURAL FACT: `81bcfec6` IS AN ANCESTOR OF `58d47638`**, so between those two the failing
tree is an **EARLIER** tree, not a sibling — the passing tree contains the failing tree's code, its test file
and every input that test names, byte for byte, plus additions elsewhere. **AND THE FOUR FAILING RUNS DID NOT
EXECUTE EITHER OF THOSE TREES**, which is what that fact — true, and decisive about the pair — could not
decide: their tree shares the test file, the harness, the database fixture, the seams, the config and the
page-removal path with this branch byte for byte, and differs in the one module that decides who writes the
mark. **A COMPARISON OF THE RIGHT MEMBERS OF THE WRONG TREE IS STILL THE WRONG TREE.**

**What that narrows and what it does not.** It excludes the two trees' own files as the explanation for the
verdict difference — and the verdict difference turned out to be a THIRD tree rather than either of them, so
this audit's value is the boundary it draws rather than the answer it was taken for. **The provenance
question it left open is not open: it was settled by five log lines rather than by this audit, in §"The
database-provenance hypothesis is refuted by the other branch's own logs".**

**RULE: THE INPUT SET OF A TEST INCLUDES WHAT THE MODULE RESOLVER DOES, NOT ONLY WHAT THE IMPORT GRAPH
NAMES.** The blob audit was **CORRECT AND INSUFFICIENT** — fourteen identical blobs, every config identical,
and **the module that actually got loaded came from another tree.** This is the same error in its **THIRD
form**: **first FILE for TREE** (one file's verdict read as a verdict about a tree), **then IMPORTS for INPUT
SET** (an import closure read as the set of inputs), **and now PATHS-INSIDE-A-TREE for
RESOLUTION-ACROSS-TREES** (a directory tree read as the set of modules that can be loaded). **Each is an
audit of the right KIND carried one level too narrowly, and each was believed because it was measurable.**

## Two traps for the next investigation

**A COPY'S GIT IDENTITY IS MISLEADING, AND THE MISTAKE LOOKS LIKE EVIDENCE.** `.git` travels as a FILE —
`gitdir: /home/urgosxd/Desktop/ofk/llm-wiki-compiler/.git/worktrees/<name>` — so **inside a copy `git`
reports the SOURCE worktree's branch, commit and timestamps.** **A forensic pass run there would name a
commit it never executed, with an authoritative-looking date, and it would do so exactly when somebody is
already confused** — which is the moment an authoritative-looking wrong answer costs the most. A copy's
content is not what `git` in the copy answers; the tree has to be placed from the source worktree's own
records, which is what the reflog recorded below did.

**`dist/` AND THE BUILD STAMP TRAVEL TOGETHER, AND A MATCHED STAMP SERVES THE SOURCE WORKTREE'S COMPILED
OUTPUT.** **Harmless in THIS file**, because `vitest.config.ts:32` aliases `llm-wiki-compiler` to
`packages/wiki/src/index.ts`, so the suite under investigation never reads the travelled `dist/` — **and it
is precisely the mechanism that would explain a stale-output failure in any CLI-SUBPROCESS suite that reads
`dist/`.** A stamp that matches inside a copy is not evidence of a fresh build; it is evidence that the copy
explained itself with the tree it came from.

## What was deferred, and why: the flip

**THIS SECTION IS THE DEFERRAL, AT ITS OWN TENSE.** It records why the flip was not in the shadow
delivery, and **the flip has since landed** — §"The flip: the graph reads its own projection" states what
it does now and what it measured.

Moving the readers onto `wiki.page_links` and leaving `wiki.pages.links` as the compiler's artefact was
**the flip, and it was not in that delivery**. The reason was a **user constraint fixed at the start** —
the scope of that work was phases 1 and 2 — and not a judgement taken here. It was therefore **the first
obligation of the next wiki feature**, and the byte-identity re-proof **moved with it**, because that
proof had no new read path to run through until the flip existed. **That re-proof is still not taken:**
the flip moved the graph's EDGE source, and page text still has one writer, so no new read path for the
markdown exists to re-run it through.

The four obligations the deferral named, and where each stands at this commit: F13's remaining debt —
the two named pins were reported after the split by concern, and target narrowing is the comparison's
rule; F11's post-seam population is **still UNMEASURED**; F7's provenance-and-cadence question is
**still unanswered**; and the viewer's move off `pages.links` (F1) is **DONE**, so `buildGraphData` reads
no page body (F1 below, and §"The flip: the graph reads its own projection").

## The index row, and why the two counts are checkable

This record was missing until its close-out, which is why its index row was owed for the length of the
feature. Two counts keep that map honest, and both are stated so a reader can re-run them:

- **rows of the index table** in `docs/README.md`: **21**
- **engineering records** — `docs/*.md` excluding `README.md` and `AGENTS.md`: **21**

```bash
rows=$(grep -c '^| `' docs/README.md)
docs=$(ls docs/*.md | grep -v -e '/README.md$' -e '/AGENTS.md$' | wc -l)
test "$rows" -eq "$docs" && printf 'bijection ok: %s index rows = %s records\n' "$rows" "$docs"
```

The command is the point and the numbers are not: **two numbers that agree today are not a bijection,
while a command that exits non-zero when they diverge is.** Nothing here gates anything — the root
`AGENTS.md` explains why certifying a document's form is worse than leaving it unverified — so this is
a check a reader runs, not a check CI runs.

## The landing owes a gate, and main's green is two landings old — UNGATED

**THE LANDING IS A FACT, and it is one atomic fast-forward.** `main` moved from
`f7ac34cb084822508ccdf1b40d8cc8dec040861e` to `ee16794e5f713b301c14b4be5abd1a11887bbda1`, **tree
`2faf8c227c13d485b54cc5fccf13ce7a4f961a08`**, in **ONE** operation gated **six ways on the right
question**: **(a)** main's sha read **at that instant**; **(b)** `git merge-base --is-ancestor main HEAD`
exit 0; **(c)** **the merge-base itself equal to main's sha, exit 0** — **ancestry**, rather than "the
history passes through"; **(d)** main's worktree clean; **(e)** main checked out on branch `main`; and
**(f)** `merge --ff-only` exit 0. **NOTHING WAS FORCED, NOTHING WAS CREATED, NOTHING WAS PUSHED** — this
checkout has **no remotes** (`git remote -v` prints nothing) — so the landing is a local fast-forward and
nothing more.

**THE 8-FILE FACT, WITH ITS REASON, because it is the shape that would otherwise be read as a smuggled
change.** main was **BEHIND the branch's previous tip**, so the fast-forward legitimately carried **the
whole branch — SEVEN commits, not one**: `bc764650` (one pages-side comparison, narrowed on targets only),
`0688b1ec` (the record, the task rows, the coverage ledger), `7760d6bd` (the comparison's restored
cross-checks and the fifth window clause), `58d47638` (the hook-sequence rule and the named-debts
principle), `e05ce13e` (the population arithmetic, the log-retention rule, the database-provenance
hypothesis), `89190a2a` (the environment hypotheses replaced by what the measurements established), and
`ee16794e` (the ordering hazard, and the rules the window earned). The landing diff is therefore **8 files,
1704 insertions, 118 deletions** (`git diff --shortstat f7ac34cb ee16794e`), **while the final commit
alone touches two files** — `docs/wiki-event-sourced-topology.md` and
`test/topology-reconcile-vs-projection.test.ts`. **THE WIDTH IS NOT A DISCREPANCY TO EXPLAIN AWAY: gates
(b) and (c) proved main a FULL ANCESTOR of the branch tip, so NOTHING WAS SKIPPED, REORDERED OR CREATED**
— a fast-forward from a full ancestor carries every commit in between by construction, which is the same
fact the atomic-landing rule above turns into a prohibition on partial landings.

**THE TRUE SENTENCE, stated plainly and kept: MAIN'S GREEN IS CURRENTLY A CLAIM ABOUT A TREE TWO LANDINGS
OLD.** The certificate of record is valid for **`aae2521b`**, **tree `c2afc7e4`**; main is **`ee16794e`**,
**tree `2faf8c22` and UNGATED**; and the BRANCH TIP is now **`9e8aff4774b79060cb96a31ae1311ade2c97c7bf`**,
**tree `ee514a5cbd900c5703573db04677b9d5a67baa0f`**; **clause (iii) of the drift rule invalidates the
claim for the tree that landed**, and
the measurement is mechanical rather than argued — `git diff --name-only c2afc7e4 2faf8c22` returns **9
paths, 5 of them NOT `.md`** (`test/fixtures/wiki-case.ts`, `test/fixtures/wiki-topology-diff.ts`,
`test/topology-comparison-coverage.test.ts`, `test/topology-projection-diff.test.ts`,
`test/topology-reconcile-vs-projection.test.ts`), and **one non-`.md` path is enough**. The atomic-landing
rule above already named the consequence for exactly this case, so the two rules agree rather than
compound: **A THIRD TREE INHERITS NO CLAIM AT ALL.**

**AND THE TIP IS THE FOURTH TREE, so the delta is stated rather than left to be inferred:**
`git diff --stat 2faf8c22 ee514a5c` prints **9 files, 1390 insertions, 746 deletions** — the record and the
feature document, the new shared rig `test/fixtures/topology-window-suite.ts`, the deleted comparison suite
and its two successor files, two small test edits, and **ONE SOURCE COMMENT** in
`packages/wiki/src/dimensions/wiki/topology-events.ts`, whose single changed line renames the file a comment
cites. **So main's tree `2faf8c22` remains UNGATED, and the tip's tree `ee514a5c` is ALSO UNGATED — ungated
for a DIFFERENT and LATER reason:** main's tree is ungated because it postdates the certified tree, and the
tip's tree is ungated because it postdates main's, adds non-`.md` paths the certificate never covered, and
is waiting on the ONE full-suite gate this section names. **Neither qualifier is a formality and neither one
is inherited from the other.**

**WHY NO GATE WAS RUN AT THE LANDING is a reason and not an omission: A GATE MEASURES A TREE, AND D4 AND
D7 CAN STILL CHANGE THIS ONE** — so gating now would pay twice for the same population and buy a claim the
next commit voids. **What was measured instead was THREE FOCUSED FILES, AND THREE FOCUSED FILES ARE NOT A
POPULATION:** the window's coverage suite **3/3**, `test/index-membership-f12.test.ts` **6/6**, and
`test/topology-reconcile-vs-projection.test.ts` **7/7** — **measured at `ee16794e`, the tree this landing
created, in a file DELETED at `9e8aff47` whose two halves now hold 5 cases each, so that third claim is a
record of a past state and not a claim about the tip.** **THOSE ARE THREE FILE CLAIMS.** The gate of
record's count is **1362 files**, and no run cited for this landing measured anything of that size — a
green whose scope excludes the code that changed is a statement about the excluded scope.

**THE RULE, in the imperative: A LANDING OWES A GATE ON THE RESULTING TREE BEFORE THE NEXT CLAIM IS MADE
ABOUT IT.** It stays affordable because it is not owed **per landing**: **SEVERAL LANDINGS FOLLOWED BY ONE
GATE IS PERMITTED, PROVIDED NOBODY CLAIMS THE INTERMEDIATE TREES ARE GATED** — and because the certificate
that follows **names THAT sha and THAT tree**, which is the only form in which a gate spanning more than
one landing can be honest. **The negative half is what does the work: the intermediate trees are STATED AS
UNGATED, not left unmentioned.** **THE RULE, IN THESE WORDS: AN UNMENTIONED TREE READS AS A CERTIFIED ONE**, and
the reason is one clause long — **SILENCE ABOUT A TREE IS INDISTINGUISHABLE FROM A CLAIM ABOUT IT TO ANYONE WHO
WAS NOT PRESENT.** Its consequence is a discipline rather than a warning: **EVERY PLACE THE RECORD MENTIONS
`main` MUST SAY UNGATED** — the same discipline as naming the population of a count, and it costs one word.

**THE OBLIGATION, named concretely so that it is a debt rather than an absence: ONE FULL-SUITE GATE ON THE
FINAL TIP, AFTER D4, D7 AND ANY FIXES THEY FORCE.** **THE KG LANDING JOINS THAT SAME SINGLE GATE RATHER
THAN OWING ITS OWN**, because two gates over two trees that will both be superseded is precisely the
doubled payment the rule exists to prevent. **And the shape of the claim that follows is fixed before it is
earned: the certificate names the FINAL sha and the FINAL tree, and EVERY INTERMEDIATE LANDING IS STATED AS
UNGATED** — `ee16794e` and tree `2faf8c22` among them, and the branch tip `9e8aff47` with tree `ee514a5c`
beside them, which is why this section exists at all.

**THAT GATE HAS SINCE RUN, ON A TREE LATER THAN THAT TIP, AND IT DISCHARGED THE OBLIGATION FOR ITS OWN TREE AND
FOR NO OTHER.** The two sections that follow state what it measured, what the delta against the certificate is, and
**what it does not licence** — and neither of them certifies a tree named above.

## The gate has now run, and it gates ONE tree — the two before it stay UNGATED

**THE OBLIGATION ABOVE IS DISCHARGED FOR ONE TREE AND NOT RETROACTIVELY FOR ANY OTHER.** The full suite ran on
**commit `d2ddc3cf6d58fc7834b912863907e614d8b1db08`, tree `7686e37b8a597c34ce47dd75c8f4bf4174bb5da5`**, and **that
tree is GATED**. `main`'s tree **`2faf8c22` remains UNGATED** and the tip's tree **`ee514a5c` remains UNGATED**;
this gate postdates both, so it certifies neither, and **no sentence above is retracted by it.**

- **window**: `2026-12-11T08:38:38.893Z → 08:54:15.556Z`, **15m36.663s wall**, turbo `Time: 15m35.884s`.
- **population, verbatim**: `Test Files  1360 passed | 4 skipped (1364)` · `Tests  9574 passed | 5 skipped (9579)` ·
  `Duration  934.53s`. **Split: passed 9574 · skipped 5 · FAILED 0.**
- **turbo, verbatim**: `Tasks:    1 successful, 1 total` · `Cached:    0 cached, 1 total`. **NOTHING WAS CACHED**, so
  **no green in this run is a cache hit** — the zero cached line is quoted beside the population rather than assumed.
- **container, verbatim**: `[test-database] started pgvector/pgvector:pg16 container intelligent_hypatia on
  postgres://test:test@localhost:34130/test; fsync=off synchronous_commit=off full_page_writes=off
  wal_level=minimal max_wal_senders=0; schema replayed` — **STARTED and replayed, not adopted**, which is the
  shape §"The database-provenance hypothesis…" requires before a green on that harness is quotable.
- **post-hoc contamination check CLEAN over the interval**: no vitest, turbo or tsup process alive at check time; the
  known contaminant **pid 1555207 is DEAD**; the sibling worktree's only live processes are a `zsh` and a `pi` whose
  `lstart` is **Dec 9**, **OUTSIDE the interval**. The sixth clause was applied **to an interval** and not only to
  its two boundaries, which is the whole of what that clause asks for.
- **build decision UNOBSERVABLE from the log**, and stated as such rather than as "stamp held":
  `.llmwiki/build-stamp.json` mtime **07:49:42Z** and `dist/api.js` **07:49:33Z** both predate START, and those
  mtimes are labelled **INFERENCE, not evidence** — the same label the aborted run's note carries.
- the claim cites `odd/tasks/gate-of-record-d2ddc3cf.md`, the ~45-line summary the retention section above demands on
  the COMMITTED rung — **and it HAS LANDED, in commit `9357de33ca9171edc8649f6f823ae05018683ce8` (tree
  `544e771c`), so the citation is BY PATH AND BY COMMIT rather than by path alone: the path
  `odd/tasks/gate-of-record-d2ddc3cf.md` at commit `9357de33` resolves, and the 45 lines are inside that commit
  rather than only in this worktree.**

**THE DURATION, STATED AS A FACT AND NOT AS AN EXPLANATION: THIS RUN TOOK 15m37s AGAINST A 23m23s REFERENCE**
(`odd/tasks/kg-event-sourced-graph.md`, run 3 at `23m23.207s`). **THAT IT WAS FASTER IS A FACT; THAT CONTENTION
EXPLAINS THE REFERENCE IS AN INFERENCE, AND IT STAYS ONE** — labelled exactly as the stamp and `dist` mtimes are.
It is not adopted, and it is not discarded either: the reference states a `--maxWorkers=2` cap it marks **"stated,
NOT verified"** while this run ran the config's own `maxWorkers: 4` (`vitest.config.ts:73`), so **two variables moved
at once and the faster wall time cannot be assigned to either.**

**THE POPULATION RECONCILIATION, HONESTLY: +2 FILES AND +7 TESTS, SIX ACCOUNTED FOR AND ONE THAT IS NOT.** The
certificate of record measured **1362 files / 9572 tests** at `aae2521b`; this run measures **1364 / 9579**, a delta
of **+2 files and +7 tests**.

**THE FILE DELTA IS RECONCILED, and the arithmetic closes on the run's own number:** the tree holds **1365**
`*.test.ts` paths (`git ls-tree -r --name-only 7686e37b | grep -cE '\.test\.ts$'` prints it), the single configured
exclusion `test/sdk/packaging.test.ts` (`vitest.config.ts:78-82`) removes one, and **1365 - 1 = 1364 is this run's file
count exactly**; and the tree diff `c2afc7e4 → 7686e37b` over test files is **three additions and one deletion** —
`test/topology-comparison-coverage.test.ts` (added at `7760d6bd`), `test/topology-projection.test.ts` and
`test/topology-reconcile.test.ts` (both added at `9e8aff47`, in place of the deleted
`test/topology-reconcile-vs-projection.test.ts`) — which is **net +2**: **the coverage suite (+1) and the
split, one file into two (+1).**

**THE TEST DELTA IS RECONCILED ONLY IN PART: +3 AND +3 IS +6 OF +7.** **+3** is the coverage suite's three cases
(`test/topology-comparison-coverage.test.ts:114`, `:140`, `:173`); **+3** is the split's seven becoming ten
(`test/topology-projection.test.ts:56`, `:75`, `:111`, `:176`, `:206` plus `test/topology-reconcile.test.ts:65`,
`:116`, `:172`, `:217`, `:237`, against the seven `it.skipIf(!reachable)(` cases the deleted file carried at
`ee16794e`). **THE REMAINING +1 IS UNRECONCILED, AND IT IS FLAGGED RATHER THAN ROUNDED AWAY:** no path in the delta
accounts for it, and the honest form is the flag — **a delta whose parts do not sum is a measurement with a hole in
it, and +6 of +7 stated as +7 would be a total no file supports.** The counts on both sides are **READS OF THE FILES
(case declarations), not per-file runs**, so the arithmetic is structural and is named as structural.

**WHAT THIS GATE LICENCES, AND THE ONE THING IT DOES NOT: THE BASELINE, NOT AN ATTRIBUTION.** **This run licences
one sentence — "these failures are not explained by this commit"** — **and it does NOT licence "a later gate's
failures belong to another branch".** Attribution is a **THREE-PART ARGUMENT**: this tree green on a clean interval,
that tree's run clean **on ITS OWN interval**, and **the only delta between the two being the other branch** — and
**ONE GATE SUPPLIES ONE CONJUNCT.** **What exists now is THE BASELINE; the licence is produced later or it is not
produced at all**, and no sentence in this record may be read as if the other two conjuncts had been measured.

**AND NONE OF THIS MOVES S7** (the state at that gate): a full-suite population is not a production consumer, so
**S7 was OBSTRUCTED with ONE reason**, the absent production reader, which no run closes — and which the flip,
not a run, has since supplied (§"The flip: the graph reads its own projection").

## `main` moved, and its tree's label is MEASURED MODULO AN `.md`-ONLY DELTA — not "gated"

**THE RECORD KEEPS BOTH STATES, EACH AT ITS OWN TENSE.** The sentences above that call `main`'s tree **`2faf8c22`
UNGATED** were true when they were written and are kept as history: that tree, behind commit
`ee16794e5f713b301c14b4be5abd1a11887bbda1`, was never measured by the gate of record, and no later gate reaches back
to certify it. What changed is the pointer and the tree behind it; **a record of a past state is kept, and a record
of a current fact is corrected** — this section is the correction, and it deletes none of the history. **A SUPERSEDED
STATE IS HISTORY; ONLY A FALSE STATE IS PROSE TO BE REPLACED** — so "`ee16794e` WAS UNGATED" stays a true sentence
about a past state, and rewriting it into the past perfect of a system that always knew better would destroy the
record of what was actually true when.

**THE MOVEMENT, MEASURED AT THE INSTANT RATHER THAN RECONSTRUCTED AFTERWARDS: `main` went from
`ee16794e5f713b301c14b4be5abd1a11887bbda1` (tree `2faf8c22…`) to
`9357de33ca9171edc8649f6f823ae05018683ce8` (tree `544e771c07b25e216928f7fd019e600503967679`), by ONE
fast-forward**, and six predicates were satisfied in that order, at that instant: **`main`'s sha read AT THAT
MOMENT**, **the branch tip**, `git merge-base --is-ancestor` exit **0**, `git merge-base` **EQUALS** `main`'s sha —
exit **0** — **`main`'s worktree clean on `main`**, and the `git merge --ff-only` exit **0**. Six predicates for one
landing is the atomicity the section above demands, discharged rather than asserted.

**THE GATED TREE IS `7686e37b8a597c34ce47dd75c8f4bf4174bb5da5`, AND `main`'s TREE DIFFERS FROM IT BY EXACTLY
THREE `.md` PATHS.** One command states it, and that command IS the invalidation test:

```text
$ git diff --stat 7686e37b 544e771c
 docs/wiki-event-sourced-topology.md  | 111 ++++++++++++++++++++++++++++++++++-
 odd/tasks/gate-of-record-c584484.md  |   6 +-
 odd/tasks/gate-of-record-d2ddc3cf.md |  45 ++++++++++++++
 3 files changed, 158 insertions(+), 4 deletions(-)
```

**EVERY PATH IN THAT DELTA IS MARKDOWN, so the tree diff that invalidates a gate claim is EMPTY on every non-`.md`
path** — and that empty set is why **the gate of record on `7686e37b` SURVIVES the commit that landed it.** **Two
readings of the same command, stated so neither is mistaken for the other:** the per-file column above is
**insertions PLUS deletions** (`108 + 3 = 111`), so the same delta read as numstat is `108/3`, `5/1` and `45/0`
over the three paths — **"+111/−1" for one path is a misreading of `--stat`, not a second measurement.**

**THEREFORE THE HONEST LABEL FOR `main`'s TREE IS *MEASURED MODULO AN `.md`-ONLY DELTA*, AND IT IS NOT "GATED".**
The distinction is not pedantry: "gated" names a tree a run read, `7686e37b` is that tree, and `544e771c` is a
different tree that **no run in this record has read**. What the diff licenses is narrower and sufficient for its
purpose — **Markdown did not change the population the gate measured**, so the claim travels with the tree; what it
does not license is a certificate, a second gate's worth of authority, or a green on `main`'s own tree.

**THE SHAPE OF THE CLAIM `main` NOW CARRIES, in one sentence: the population of `1364` files / `9579` tests with `0`
failed and `0` cached was measured on `7686e37b` (commit `d2ddc3cf`), and the distance from that tree to `main`'s is
three Markdown files, checkable with one command — `git diff --stat 7686e37b 544e771c`.**

**AND THE CLOSING STATEMENT OF WHAT `main` NOW CARRIES IS THE WEAKEST SENTENCE THAT IS FULLY TRUE, WHICH IS WHY IT
SURVIVES A REVIEWER: THIS TREE'S NON-MARKDOWN CONTENT WAS MEASURED ON A CLEAN INTERVAL AT `7686e37b`; THE DISTANCE
FROM THAT TREE TO THIS ONE IS THREE MARKDOWN PATHS GENERATED BY GIT; AND THE FIXES' REACH IS THAT RUN'S REACH RATHER
THAN ANYTHING RE-VERIFIED SINCE.** Every clause is checkable and none claims more than the evidence — **non-Markdown
content** measured rather than the whole tree, **at a named tree** rather than at `main`, the distance **named as
three paths GENERATED BY GIT** rather than asserted, and the reach **bounded to that run** rather than extended by
hope. **"Gated" would be false and "measured" alone would hide the delta; this sentence pays for both and buys
nothing on credit.**

**THE TREE-DIFF NOTE, KEPT SO THE SURVIVAL IS NOT READ BROADER THAN IT IS: THE SURVIVAL ASSERTED ABOVE IS ASSERTED
AGAINST THE TREE DIFF OF THIS COMMIT ONLY** — the three `.md` paths of `7686e37b → 544e771c` — **and the reach of
the EARLIER code and test commits is covered by that run and is NOT re-verified here.** The note therefore answers
exactly one question (did landing THIS commit change what the gate measured), and it answers it from the diff: it
does not re-open the gate, and it is not a second reading of the tree.

**AND NO ATTRIBUTION IS TAKEN FROM ANY OF IT.** A later gate on a later tree supplies **one conjunct** of the
three-part argument stated above, so nothing here turns `main`'s movement into a licence to call another branch's
failures its own. **S7 was OBSTRUCTED with ONE reason — the absent production consumer, which no run closes —
and that landing did not touch it:** a population is not a reader, and a fast-forward is not a consumer. The
flip, not a run, supplied the reader; this sentence is the state at `9357de33`.

## One candidate, two findings: a suite that cannot describe what it did

**THE HARNESS MUST BE ABLE TO SAY WHAT IT DID NOT DO.** Two gaps in this record are **ONE DEFECT WITH TWO FACES**,
and they are named as **one candidate rather than two** because **each half alone looks like a small tooling fix**,
while **a reviewer can see they are one problem** — **the harness has no obligation to report its own coverage** — and
the remedy is the same for both: give it one.

- **THE `typecheck:tests` HOLE HIDES A FAILURE — a GREEN THAT IS NOT GREEN.** The ratchet is red on a pre-existing
  diagnostic (`packages/wiki/src/ingest/web-error-redaction.test.ts`, `1 diagnostics exceeds baseline 0`, F2), and
  **the only thing that would execute it is a workflow this checkout cannot trigger**:
  `.github/workflows/typecheck-tests.yml:25` runs `pnpm run typecheck:tests -- --base-ref …` on `push` and
  `pull_request` to `main`, and **this checkout has no remotes** (`git remote -v` prints nothing, as the landing
  section records) — so a red gate nobody executes moves nothing about the repository's stated health.
- **THE SKIP HOLE HIDES AN ABSENCE — a POPULATION THAT IS NOT A POPULATION.** This run published **five skips and no
  reason text**: `test/fixtures/hatch-worker-env-probe.test.ts` (1), and
  `packages/llmwiki-kg/ts/src/routes/aks-gateway.test.ts` (1), `ingest-gateway.test.ts` (1) and
  `pages-gateway.test.ts` (2). **FIVE SKIPS EXIST IN THIS GATE WHOSE JUSTIFICATION CANNOT BE OBTAINED FROM THE LOG,
  AND AN UNEXPLAINED SKIP IS AN UNCHECKED CLAIM ABOUT UNTESTABILITY.** The reporter publishes file-level `↓` lines
  only, so the five are auditable **only by reading the guards in source — which is context, not log evidence.**

**AND SOURCE GUARDS CANNOT DISTINGUISH "THIS ENVIRONMENT DOES NOT SUPPORT IT" FROM "SOMEBODY DID NOT SET AN ENV
VAR", WHICH IS NOT ONE GAP BUT TWO DIFFERENT CLAIMS WEARING THE SAME GLYPH: a CAPABILITY SKIP says something about
THE WORLD, a CONFIGURATION SKIP says something about US — AND THE SECOND IS THE DANGEROUS ONE, because A MISSING ENV
VAR MASQUERADING AS AN UNSUPPORTED CAPABILITY IS EXACTLY HOW A SUITE GOES GREEN WHILE TESTING LESS THAN IT APPEARS
TO.** The guard these skips stand behind states both halves in one condition —
`describe.skipIf(state.skipReason !== false || process.env["AKS_TEST_GATEWAY"] !== "1")`
(`packages/llmwiki-kg/ts/src/routes/aks-gateway.test.ts:32`, `ingest-gateway.test.ts:27`,
`pages-gateway.test.ts:65`) — so the two halves print identically, and one skip line carries either meaning. **Named
as its own candidate, not fixed in this unit, and no remedy proposed here beyond the obligation itself.**

## Named follow-ups

1. **F1 — move the viewer off `pages.links`.** `buildGraphData`, `packages/wiki/src/viewer/graph.ts`.
   **CLOSED by the flip:** the edge set is a required parameter supplied from the projection, and the
   body-derived edge, degree and ghost paths are deleted (§"The flip: the graph reads its own projection").
2. **F5 — `SourceAttached` is the only declared event type with no producer.** Five of the six declared
   types are produced; the type union is not a coverage guarantee, and a reader must never infer
   coverage from it.
3. **F7 — the provenance-and-cadence question.** Once the source states the facts, the open question is
   whether reconcile must run on every emitting run or can become a periodic repair. Recorded, not
   answered.
4. **F11 — the post-seam population is UNMEASURED.** Pages edited after the resolution seam hold edges
   only the next run's backstop states; how often that happens has no number.
5. **F13's remaining debt** — the coverage ledger above, plus the cross-check's mutation not being isolated.
   **The two named pins are no longer part of it:** the split by concern LANDED at `9e8aff47` (tree
   `ee514a5c`), the mutation now reddens each pin inside its own file (reconcile 2 failed / 3 passed,
   projection 1 failed / 4 passed), and the shadowing is structurally gone. RED, GREEN and the mutation's run
   are observations now, and the report they were missing exists.
6. **The two instrument defects** — the fallow base label and the missing `pre-merge-commit` hook.
   Neither is fixed here and neither belongs to this feature.

## What this record does not claim

**Most of this record describes a phase that ran in shadow, and that qualifier is spent where the flip
landed.** Production now serves the wiki graph from the topology projection (§"The flip: the graph reads
its own projection"), so "the event log has a producer and, for the wiki, no production consumer" is
FALSE at this commit and survives here only as the state the shadow delivery measured. What remains
true and unclaimed: page text is still written only by the markdown compiler and the event store still
never governs `wiki.pages.body`, and the pages-side comparison is still a TEST instrument; that
comparison is repaired and **ran ONCE, over one file, at `89190a2a`; its source-narrowing pins reported
nowhere until `9e8aff47` split the file, and since then each one fails inside its own case (above)**; and the
acceptance criterion's pages half is therefore OBSERVED AT INSTRUMENTATION SCOPE and not satisfied as a
property of production. The certificate in "What the gate of record certified" covers the tree it names and
nothing else — **`main`'s tree `2faf8c22` is UNGATED and the branch tip's tree `ee514a5c` is UNGATED too, for
a later reason and not a better one** — so this record certifies no tree it has not measured. **ONE TREE HAS SINCE
BEEN MEASURED — tree `7686e37b` at commit `d2ddc3cf`, in §"The gate has now run, and it gates ONE tree" — and
neither of the two named here is it.**
