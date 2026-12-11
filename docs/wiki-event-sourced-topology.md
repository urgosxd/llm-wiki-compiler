# The wiki's event-sourced topology, in shadow

Maintainer reference. Repo-facing plain `.md`, not part of the published Mintlify site (`docs.json`
untouched, as for `docs/graph-event-store.md` and `docs/turborepo.md`). Code locations are cited as
`path:line`; where a claim rests on a revision it names **a sha and a tree**, because a branch is a
movable pointer and neither a sha nor a tree is.

This is **phases 1 and 2 only** of the wiki half of the event-sourced migration: shadow emission
beside the existing wiki write path, and a shadow topology projected from the log and diffed against
what the link resolver produces today. `public.graph_events` is consumed exactly as
`docs/graph-event-store.md` describes it and is never modified; the wiki contributes a vocabulary, a
projector, and two projection tables — and **nothing in production reads those tables or writes them
outside a test**. **The flip is deferred** and §"What is deferred, and why" states the reason.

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
   narrowing exists — `test/fixtures/wiki-topology-diff.ts` — and it IS NOT EXECUTED: its three debts
   are owed, stated below. The backstop cannot repair this either: it is not a disagreement about the
   log.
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
  `grep -c "Failed Tests"` both return **0**;
- **the population against the reference run**: files match exactly, tests exceed by exactly **one**,
  and the excess is accounted for — the certified diff adds the F14 case to
  `test/index-membership-f12.test.ts`, which runs 6 tests instead of 5;
- **the five skips** are named with their own opt-in conditions (four skip sites: two pages-gateway
  tests, one ingest-gateway test, one aks-gateway test, one hatch-worker probe), so the list agrees in
  reason and not only in number;
- **the breadth population**: `vitest related` over the two changed sources reaches **332 test files /
  1831 tests**, and that is a **count, not a verdict** — the verdict was already had on the full run.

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

## What is certified and what is NOT

**NOT certified: the wiki dimension has no production pages-side comparison, and will not have one
until the flip.** Nothing reads `wiki.page_links` or `wiki.page_nodes` in production;
`buildGraphData` (`packages/wiki/src/viewer/graph.ts:95`) still reads `wiki.pages.links`; and the
byte-identity proof of the markdown cannot be re-run through a new read path because that path does not
exist yet. The edge and node diffs that ARE certified compare the log against the resolver's index, and
the pages side against `wiki.pages.links` **inside tests**.

**NOT certified: F13's three debts are OWED, not paid.** The F13 instrumentation —
`test/fixtures/wiki-topology-diff.ts`, one `comparePagesTopology`, target narrowing only — exists and
**has never been executed**: RED unobserved, GREEN unobserved, and the source-narrowing mutation RED
unobserved. Read the repair as repaired BY CONSTRUCTION with its evidence owed.

**`bc764650` carries `Risk: item 6` because three runs were owed when it was committed — RED, GREEN and
the mutation RED — and item 6 is literally "no test would catch a regression in what changes", which is
exactly the state of a change whose runs are owed; what discharges it is the commit that lands the
window's evidence, so UNTIL THAT COMMIT EXISTS THE RISK LINE STANDS UNRESOLVED.**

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

## A repetition is read by which world it landed in, not by the count of greens

**A repeated run answers a narrower question than it looks like it does: THREE PASSES ARE A FAILURE TO
REPRODUCE, NOT A PROOF OF DETERMINISM** — a test that fails one run in ten passes three of three most of
the time, so "all three green" means "not reproduced in three runs", never "the file is fine". A
reconciliation must therefore **NAME WHICH OF THREE WORLDS** it landed in, because the consequences
differ: **(a) DETERMINISTIC-PASS**, where the contrary observation was contention or environment;
**(b) DETERMINISTIC-FAIL**, where the gate of record's zero-failure line is contradicted; and
**(c) NON-DETERMINISTIC**, where **BOTH runs were true** and the suite carries a test whose verdict moves
while the code does not.

Two refinements make those distinguishable. **(i) IF THE REPETITION COMES BACK GREEN, THE NEXT STEP IS A
READ AND NOT MORE RUNS** — look at that test for wall-clock dependence, ordering dependence, and
dependence on shared database state left behind by another file, because a flake that will not reproduce
under repetition is usually one that needs a resource somebody else was holding. **(ii) EVERY RUN IN A
REPETITION MUST CARRY ITS OWN BRACKETED HOST READING**, because that is what separates a flaky test from
a contended one: if the repetitions pass on a bracketed quiet host while the failing observation came
from an unbracketed run, **CONTENTION IS THE LEADING HYPOTHESIS over a defect**, and the two have
completely different consequences for what happens next.

**The operative consequence: IF A GATE-OF-RECORD LINE IS EVER CONTRADICTED OR FOUND UNSTABLE, THE CAVEAT
GOES ON THAT LINE ITSELF — THE SUITE CONTAINS A TEST WHOSE VERDICT IS NOT STABLE ACROSS RUNS ON THE SAME
CODE — and it is a finding about the repository rather than about the feature that happened to measure
it.** It does not get absorbed into a skip, a footnote, or a rerun.

**One file's verdict, from another branch, is recorded here as measurements first and a hypothesis
second.** The same file, **byte-identical at `81bcfec6`, `aae2521b` and commit
`58d47638e17eda03a734df0dd9aee55987c440c0` with an identical selector config**, PASSES ALONE **3/3 (exit
0, 6.17 s)** against a database **the harness STARTED and whose SCHEMA IT REPLAYED**; the full-suite gate
of 1362 files passed over it; and another branch's run fails it
**3/3 deterministically with a database attached**. **Two candidate explanations were REFUTED BY MEASUREMENT
rather than left unsupported:** a genuinely unstable verdict (it passes alone, cleanly), and dependence
on state left by other test files (it passes alone at all). **The leading hypothesis, in one sentence:
THE VERDICT DEPENDS ON THE PROVENANCE OF THE DATABASE THE RUN ASSERTED AGAINST — STARTED AND
SCHEMA-REPLAYED VERSUS ADOPTED — and not on which other files ran.** The precedent sits inside the
harness: `test/fixtures/testcontainers-postgres.ts:74` states that **the reuse path skips
`org.testcontainers.session-id`**, while the reusable container `pensive_lalande` **CARRIES that label**
(`session-id=c6d2122f…`) — and **an adoption path disagreeing with its own documentation is exactly the
shape this hypothesis describes.** Status: **UNCONFIRMED**, and the read that would settle it is the
other run's `[test-database]` line — **started, adopted, or unavailable, and if adopted, whether the
schema was replayed.** It is not a conclusion and is not to be read as one.

**IF the provenance line lands as ADOPTED WITHOUT REPLAY, THEN THE BLAST RADIUS IS NOT ONE FILE:** a
suite that is only green against a started-and-replayed database means **EVERY GREEN OBTAINED ON AN
ADOPTED CONTAINER ACROSS THE REPOSITORY IS UNVERIFIED** — so the caveat belongs on the gate-of-record
line as a statement about the **HARNESS** rather than as a note about one test, and it becomes **its own
fix branch**. The boundary travels with it: **neither this feature nor the other waits for that fix once
the attribution is settled.** The `if` and the `then` are load-bearing: none of this is established until
that line is read.

## What is deferred, and why: the flip

Moving the readers onto `wiki.page_links` and leaving `wiki.pages.links` as the compiler's artefact is
**the flip, and it is not in this delivery**. The reason is a **user constraint fixed at the start** —
the scope of this work is phases 1 and 2 — and not a judgement taken here. It is therefore **the first
obligation of the next wiki feature**, and the byte-identity re-proof **moves with it**, because that
proof has no new read path to run through until the flip exists.

A flip would need, each named: F13's three debts closed and its target narrowing accepted as the
comparison's rule; F11's post-seam population measured; F7's provenance-and-cadence question answered;
and the viewer moved off `pages.links` (F1), since `buildGraphData` is the one production consumer whose
shape the flip changes.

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

## Named follow-ups

1. **F1 — move the viewer off `pages.links`.** `buildGraphData`, `packages/wiki/src/viewer/graph.ts:95`.
   Deliberately unchanged in this delivery; it is part of the flip.
2. **F5 — `SourceAttached` is the only declared event type with no producer.** Five of the six declared
   types are produced; the type union is not a coverage guarantee, and a reader must never infer
   coverage from it.
3. **F7 — the provenance-and-cadence question.** Once the source states the facts, the open question is
   whether reconcile must run on every emitting run or can become a periodic repair. Recorded, not
   answered.
4. **F11 — the post-seam population is UNMEASURED.** Pages edited after the resolution seam hold edges
   only the next run's backstop states; how often that happens has no number.
5. **F13's three debts** — RED, GREEN and the source-narrowing mutation RED — plus the coverage ledger
   above. This is what stands between a repair and an observation.
6. **The two instrument defects** — the fallow base label and the missing `pre-merge-commit` hook.
   Neither is fixed here and neither belongs to this feature.

## What this record does not claim

No behaviour described here was observed in production. The event log has a producer and, for the wiki,
no production consumer; the topology tables are written by a projector and read by tests; the pages-side
comparison is repaired and **unexecuted**; and the acceptance criterion's pages half is therefore
REPAIRED BY CONSTRUCTION WITH ITS EVIDENCE OWED, not satisfied. The certificate in "What the gate of
record certified" covers the tree it names and nothing else.
