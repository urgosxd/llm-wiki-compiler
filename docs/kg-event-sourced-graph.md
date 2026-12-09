# The KG graph on the event log

`docs/graph-event-store.md` records the shared log itself: one append-only `graph_events` for both
graphs, its two time axes, its stream-identity encoder, its append-only barriers, and what a replay
can answer in the abstract. This page records the **KG dimension's** own state on this branch: what
it writes, what reads still answer from, the measurement that says the log is faithful — over B1's
population, one Stack and four documents, and NOT over the four other production writers of the same
two tables — and the decisions the flip is waiting on. It does not restate the store; where a fact
lives there, this page names it instead of repeating it.

Nothing here is a proposal. It records what is in the tree at this branch and the parts that are
deliberately not built yet. The page is repo-facing (plain `.md`, like `docs/graph-event-store.md`
and `docs/fallow-gates.md`) and is not published on the Mintlify site.

## It emits; it does not read

The KG graph is in **phase 1 of S6's migration order: emission in shadow.** The SQL write path is
unchanged — every `insert` and `update` in `core/document-consolidation.ts` is the statement it was,
including the `greatest(confidence)` upsert and `ACCEPTED_WINS_SET` — and each statement
*additionally* appends the events that state the same fact, **on the caller's transaction**. That
last clause is the whole guarantee: if the ingest commits, the rows and the log both exist; if it
rolls back, neither does.

| The statement | The events appended beside it |
| --- | --- |
| `insertEntity` | `NodeDeclared` (with the class the INSERT bound, hence the verdict the row will read) + `DocumentAttached` |
| `updateEntity`, new contribution | `DocumentAttached` + `NodeCorroborated` (the incoming confidence, the description candidate) + the class the UPDATE bound |
| `updateEntity`, replayed document | nothing — no statement ran |
| a free edge slot | `EdgeDeclared` + `DocumentAttached` |
| a colliding edge slot, new support row | `EdgeCorroborated` + `DocumentAttached` |
| a relationship pass holding no document | nothing — the vocabulary has no form for an unknown source |

The vocabulary is S3's nine names in `kg-events/vocabulary.ts` (ten payload types, because
`NodeTypeClassified` and `NodeTypeRejected` are two names for one conceptual verdict), the stream
each payload belongs to is derived from the payload through the shared `nodeStreamKey` /
`edgeStreamKey`, and the fold lives in `kg-events/` as the pure projector `kgGraphProjector`
(`name: "kg-graph"`). `apply(state, event)` takes two arguments and reads no table, which is the
signature-level half of "a replay never reads a read model".

**The emitter seeds versions per transaction, and that is not an optimization.** `EventStore.append`
joins the caller's transaction, but a store's *reads* run on the handle the store was built over —
in production the pool — which cannot see this transaction's uncommitted appends. A version derived
from those reads would therefore state `1` twice. `kg-events/emitter.ts` owns the caller's `tx` and
a `Map<stream, nextVersion>`, and seeds a stream's first version for this transaction with
`select coalesce(max(stream_version), 0) + 1` **read on the same `tx`**. Inside one transaction the
map answers every version after the first, so a suite that only ever appends twice in one
transaction cannot see the seed at all; `emitter-versions.test.ts` covers the cross-transaction case
and was proved by mutating the seed to `return 1;`, which turned exactly that case red.

## Reads still answer from the tables, and the log has one consumer

`public.ontology_entities`, `public.ontology_relationships`, `entity_source_documents` and
`relationship_source_documents` answer **every** read in the tree. Searching the package for
`graph_events` outside `kg-events/` finds three comment lines — two in
`core/document-consolidation.ts` and one in `core/kg-merge-rule-cases.ts` — and no statement:
nothing on a read path opens the log, and no health axis, lint rule, MCP tool or route folds it.

So today the log has a producer and exactly **one consumer**, and that consumer is a measurement,
not a read path: `kg-events/shadow-diff.ts` folds the log and compares it against the live tables
from inside a test. The tables are the source of truth; the log is a record that is *shown* to be
faithful, by a test, on ONE corpus — B1's population and not every writer of these tables. That is
the distance the acceptance criterion asked to close and the flip has not closed.

## The acceptance criterion, as measured

**Scope first, so the numbers below are not read as more than they are: this criterion measures
B1's population.** It says the log rebuilds the graph the document-extraction path wrote; it says
nothing about the four other production writers of the same tables (see "Why the flip is not in
this branch").

S7 asks for two things: a shadow projection rebuilt from the log that `EXCEPT`s empty against the
live tables **in both directions**, and a replay twice that is byte-identical. Both are measured by
`kg-events/shadow-diff.test.ts`, which materializes the fold into four `pg_temp` tables
(`on commit drop`) inside one transaction and diffs on B2's four surfaces: nodes keyed on
`identity_key`, edges on `(from identity_key, to identity_key, type, polarity, modality)`,
attribution on `(identity_key, document source_hash)`.

The suite prints the measurement it asserts:

```text
shadow-diff: events=48 nodes=5 edges=3 entity-attribution=12 edge-attribution=5
nodes: log-not-in-table=0 table-not-in-log=0
edges: log-not-in-table=0 table-not-in-log=0
entity-attribution: log-not-in-table=0 table-not-in-log=0
edge-attribution: log-not-in-table=0 table-not-in-log=0
shadow-diff: empty=true
```

Eight zeros on four surfaces. The second criterion is `canonicalJson` equality between two complete
folds of the same 48-event log, plus **a fold resumed from the midpoint** landing on the same bytes
while the midpoint prefix alone does not — so the assertion is about continuing a fold, not about
two empty states agreeing.

**The comparison is proven able to fail, per surface, as a committed case rather than a one-off
injection.** `oneTamperedSubject` moves one node's confidence by `0.01`, appends `" tampered"` to one
edge's predicate, and drops one attribution from each side, and the diff then reports `1/1`, `1/1`,
`0/1`, `0/1` on nodes, edges, entity-attribution and edge-attribution respectively. A diff that
returned `0/0` no matter what would make the eight zeros above worthless; this case is what makes
them a measurement.

**The corpus is one Stack and four documents — deterministic, not a fuzz.** `origin`,
`corroborator`, `replayed` and `retyped`, written in that order through `registerDocumentRow` →
`consolidateEntityRows` → `consolidateRelationshipRowsDetailed` with no clock and no random value.
It reaches R1, R2, R4, R5 (refused→accepted and refusal-upgraded), R6's predicate collision, the
`+0.05` bump, a replay that states nothing for nodes, and a re-typed edge that opens a NEW stream
(S14). Four documents and 48 events are enough to falsify the projector on every rule it implements
and are not evidence about any corpus it did not see.

**Two limits of the criterion, stated rather than discovered.** First, B2's excluded columns —
`id`, the four clock columns, `verified`, `proposed_type`, `classification_state`,
`extracted_by_model`, `source_kind`, `pipeline` — are **invisible to the diff**: a log that rebuilt
them wrongly would still `EXCEPT` empty, so the criterion says nothing about them. Second, the
population is B1's: the document-extraction write path only. A corpus that a KV-writing route had
also touched would be red for a reason the log never claimed to answer, and that boundary is
MEASURED rather than described, so it cannot pass silently: `shadow-diff-boundary.test.ts` ingests
two nodes, forgets the source through `forgetDocumentRows`, and asserts the entities are gone, the
log's length is unchanged, no event ends in `Retired`, and the diff reports
`nodes.logNotInTable.count === 2` with `empty === false`. That case is green while the vocabulary
has no delete event and is the alarm for the day it gains one.

## The confidence caveat: `real` against float64

`ontology_entities.confidence` and `ontology_relationships.confidence` are `real` (float4), while
the fold's arithmetic is float64. **Measured: a stored `0.44999998807907104` live against `0.45`
folded.** A diff that compares raw doubles would report that pair as a difference, and the
acceptance criterion would call a correct projection broken.

The harness therefore compares through `real` **on both sides**: the temp column is declared `real`,
so the fold's value is rounded by the column's own precision on the way in rather than by hand, and
the live side is cast `::real` so the intent is visible at the comparison instead of implied by the
DDL. Rounding by hand, dropping the column or widening the temp table to `double precision` would
each replace this with something that can no longer see a confidence defect.

**A reader who rebuilds this diff without that cast will see a red that is not a defect.** That is
the whole reason both sides carry it.

## The two vocabulary gaps, and why the answer was payload fields

S3's event list cannot express two facts S3's own rules require. Both were carried as **payload
fields on the existing events**, and neither added an event name:

1. **A declaration carries the declaring document's ontology class.** The INSERT writes the row's
   class, type, rejection reason and offending column in one statement, and `ACCEPTED_WINS_SET` must
   not then be applied to the declaration itself. Without the field, a first document that *refused*
   an identity would read as accepted (the column default), and a later admission would keep the
   refused type instead of replacing it — so the pinned case "a stored node refusal is upgraded when
   a later ingest admits the identity" could not end as `COMPANY`.
2. **An edge assertion carries its own class.** S3 gives verdict events for **nodes only**
   (`NodeTypeClassified` / `NodeTypeRejected`), while R5's verdict precedence applies to both tables
   and B2's compared surface includes the edges' `ontology_verdict`,
   `ontology_rejection_reason` and `ontology_offending_type`. With no edge verdict event, an edge
   refusal would be a fact the log cannot carry at all, and three pinned `R5` cases would be
   inexpressible.

Making the vocabulary symmetric — `EdgeTypeClassified` / `EdgeTypeRejected` — is a **Spec change
nobody has authorized**, so it is reported and not made. The asymmetry is visible in the tree: node
writes emit a verdict event, edge writes state the class on the edge event.

## Why the flip is not in this branch

S13 requires exactly one writer per projection after the flip. **Five PRODUCTION writers touch these
two tables today**, and the set is measured, not counted by hand: `kg-events/verdict-writers.test.ts`
scans `packages/llmwiki-kg/ts/src` (skipping suites, `testing/` and the six `*-harness.ts` files that
also write these tables) and fails if this table's population drifts.

| Writer | What it really writes | What the log cannot state |
| --- | --- | --- |
| `core/document-consolidation.ts` | the document-extraction path: the rows AND the three verdict columns, and the only writer that emits | nothing; it emits today |
| `core/consolidation.ts` | backfeed approval: `insert`/`update` of `confidence`, `description`, `verified`, `last_seen_at` (`:150`, `:175`, `:228`) | a corroboration with **no source document** — no `DocumentAttached`, and no event at all |
| `routes/synthesize/description.ts` | `update ontology_entities set description, updated_at` (`:193`) | a description written with no source document |
| `routes/ingest/persist-classification.ts` | the CLASSIFICATION columns — `classification_state`, `canonical_type`, `support_state`, `compatibility`, `jev_*`, `catalog_version`, `classifier_version`, `classification_updated_at` (`:200-215`, `:241-252`) — and **not** the verdict columns | **a coverage gap, not a vocabulary gap**: no event carries any of those columns, and none of them is on B2's compared surface |
| `core/source-forget.ts`, composed by `forgetDocumentRows` | `delete from ontology_entities` / `ontology_relationships` | a hard DELETE: no event in S3 states one |

Two of these are present-tense **vocabulary** gaps that block the flip: a source-less description
(`routes/synthesize/description.ts:193` — and `description` IS on B2's compared surface, so this one
sits inside the criterion's own column set) and a source-less corroboration from backfeed
(`core/consolidation.ts:150`, `:175`, `:228`). The third is a different KIND of gap — a **coverage**
gap: the classification columns `persist-classification.ts` really rewrites are carried by no event
and are, separately, outside B2's surface. The fourth is the hard DELETE carried above by follow-up
1. None of them is missing effort; each is a vocabulary or coverage decision to make first.

**The edge-verdict gap is not on this list, and an earlier revision of this record put it here by
mistake.** No production writer outside `core/document-consolidation.ts` names a verdict column at
all — measured, see the same suite — and that one writer states the edge's class on the edge event
itself, which is the payload field recorded above. So nothing is waiting for an `EdgeTypeRejected`
to become emittable; what waits is a classification writer with no column set in the vocabulary.

**S7 is not met over this table's population; it is met over B1's population.** That sentence is the
deliverable, not a caveat: the criterion measures a faithful log over the document-extraction path,
and the four writers above are the measured distance between that path and `graph_events` being the
source of truth. Nothing about the eight zeros claims more than the corpus it ran on.

## The `typecheck:kg` gate, and why it is red here

`pnpm run typecheck:kg` (`node scripts/kg-typecheck.ts`) exits 1 on this branch with two diagnostics,
both inside the shared package: `packages/foundation/src/graph-events/event-store.ts:452` (TS2375)
and `replay.ts:200` (TS2379). They are **branch-local**, and the mechanism is this feature's own
import: `packages/llmwiki-kg/ts/src/core/kg-events/streams.ts:28` imports value symbols from
`@repo/foundation/graph-events`, which brings foundation's files into the **kg** TypeScript program
for the first time, and `packages/llmwiki-kg/ts/tsconfig.json` sets `exactOptionalPropertyTypes`
while the root program does not — the pass through the root program is exactly what hid them until
now. `main` at `a75a7ae0` is **green** on that gate (`693 files checked; 0 diagnostics baselined
across 0 entries; no regression`, exit 0), and this branch added no allowance to hide them:
`kg-typecheck-baseline.json` is byte-identical to `a75a7ae0`'s and its `counts` is empty. They are
real, correctly located, and a defect in the shared contract's **compile coverage** rather than in
this feature's work — the values at fault are genuinely `string | undefined` where the target type
declares an optional `string` property, and `exactOptionalPropertyTypes` is what refuses the
substitution. `packages/foundation/` is untouched on this branch, which is what S20e of the
feature's task record requires, and the gates above used **no cast, no `@ts-expect-error` and no
tsconfig change** to get past these two; the fix is upstream on `fix/foundation-typecheck-kg`, which
also adds a strict check so the class cannot recur. This branch therefore expects to merge `main`
once that fix lands, and until then the gate must be read as a diagnostic LIST — green means "exactly
those two branch-local diagnostics, and zero from this feature's files" — never as an exit code.

## Named follow-ups

1. **The forget path, and the retirement events nothing produces.** `forgetDocumentRows` /
   `core/source-forget.ts` DELETE rows, and no event in S3's vocabulary states a hard delete, so the
   path emits nothing; if its facts must be in the log, `NodeRetired` / `EdgeRetired` close validity
   instead and that is a vocabulary decision, not a patch. And per S14's second half, which is
   unproduced for the same reason: **`EdgeRetired` has no producer anywhere in the tree.** Re-typing
   an edge correctly opens a NEW stream (`EdgeDeclared`, measured in the corpus), so the pair S14
   asks for is emitted one half at a time — the old stream is never closed, which a reader of the
   log would see as two live claims rather than a correction. **The gap is scheduled, not permanent:
   T11**, this branch's own task row for the forget path, gives both kinds a producer by making
   `core/source-forget.ts` emit `NodeRetired` / `EdgeRetired` in place of its DELETE, so an old stream
   is closed when the source that alone supported it is forgotten — not at the moment of the re-typing
   itself.
2. **The KV-writing routes outside B1.** `routes/ingest/persist-classification.ts`,
   `routes/reclassify/*`, `routes/synthesize/description.ts` and backfeed approval write KV rows the
   log does not carry yet; each needs its event (see the table above) before it can be in the
   population.
3. **The raw `23505` a realistic concurrent ingest still hits.** Two ingests of one identity race on
   `unique_identity_per_stack` **before any event is appended**, so the loser fails with the driver's
   own SQLSTATE `23505` on `ontology_entities`. The typed `ConcurrencyError` is real but **narrow**:
   it covers a race on a *stream version*, not the entity-row uniqueness race that dominates real
   concurrency. The typed error is not the general outcome of a concurrent ingest, and this record
   says so before a reader assumes otherwise.
4. **The gate-coverage gap that hid a served-string pin.** `routes/stack-graph-health.test.ts` holds
   a verbatim copy of a served string and is in none of this feature's gate commands (one gate runs
   `src/core/`, another ran `src/routes/ingest/`), so it stayed invisible until it was run by name.
   A served string's pins are spread across `src/core/health/` and `src/routes/`, and no single gate
   covers both; the gate that runs the **whole** routes tree is the fix, and it is what this
   feature's verification commands use.
5. **The `db/schema.sql` citation drift in `core/lint/axis-identity.ts`.** `DUPLICATE_ENTITY_REASON`
   cited four lines that were already stale at the branch base, and its verbatim copy in
   `core/lint/duplicate-entity-axis.test.ts` cited the same four; both are re-pointed on this branch
   (digits only, one act) to the homonym comment `526-528`, `unique_identity_per_stack` `531-532`,
   the `lower(btrim(name))`-when-empty derivation `607-608`, and the `fill_identity_key` trigger
   `626-627`. The bare `db/schema.sql:605` for the `candidate_kind` CHECK, in
   `core/health/staleness.ts` and `core/health/report-scope-truth.test.ts`, is now
   `valid_evidence_candidate_kind` at `697` and is re-pointed with it.
   **One wording nuance is recorded here and NOT edited into the served string:** the
   `fill_identity_key` trigger is `before insert` only now, and an UPDATE that changes or clears
   `identity_key` is refused by the `identity_key_is_fixed` guard (`schema.sql:665-669`) instead of
   filled. The served sentence "sets that key to `lower(btrim(name))` whenever a writer leaves it
   empty" is therefore exact for an INSERT and silent about an UPDATE, and rewording a served string
   is not a citation repair.

   **The same four anchors are stale in four more places, outside this repair's surface and left
   untouched:** `core/lint/duplicate-entity-axis.ts:9-10` (`524-525`, `572-574`),
   `testing/kg-axis-suite.ts:26` (`572-574`), `core/identity/block-entity-name.ts:8` (`524-525`,
   `:610`) and `docs/kg-mcp.md:207` (`519-521`). They are comments, not served strings, so no pin
   fails on them; re-pointing them is the same digits-only act and a follow-up of its own.

   **And the probe that now carries the flip table's claim has a limit worth knowing:**
   `kg-events/verdict-writers.test.ts` matches the write keyword against an UNQUALIFIED table name
   (`insert|update|delete … ontology_entities|ontology_relationships`), so a write spelled
   `update public.ontology_entities …` would slip past it. No such writer exists on this branch, so
   the claim above holds today — but the probe's guarantee is exactly "every writer of these tables
   is spelled like today's five", not "no other spelling could write them". Whoever qualifies a
   table name should extend the pattern in the same act.
6. **The engineering-records index row.** `docs/graph-event-store.md`'s follow-up 1 refers to "the
   engineering-records table" in `docs/README.md`. **That table does not exist:** `docs/README.md` on
   this branch is a short workflow index (`When docs must change`, `Where changes belong`, the two
   checklists) with no table and no `| \`file\` |` rows at all. Both records are therefore indexed
   nowhere, and adding the table is a decision about `docs/README.md`, not a row to be appended to a
   table that is not there.
