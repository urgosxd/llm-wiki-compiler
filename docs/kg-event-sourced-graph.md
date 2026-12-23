# The KG graph on the event log

`docs/graph-event-store.md` records the shared log itself: one append-only `graph_events` for both
graphs, its two time axes, its stream-identity encoder, its append-only barriers, and what a replay
can answer in the abstract. This page records the **KG dimension's** own state on this branch: what
it writes, what reads still answer from, the measurement that says the log is faithful — over B1's
population EXTENDED by S20b to every writer of the two tables, one Stack and a five-writer corpus, with
the validity marks among the compared columns (S22) — and the decisions the flip is still waiting on.
It does not restate the store; where a fact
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
nothing about the three production writers of the same tables that still emit nothing, nor about the
forget writer's attribution half (see "Why the flip is not in this branch").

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
48-event corpus's population is B1's: the document-extraction write path only. A corpus that a
KV-writing route had also touched would be red for a reason the log never claimed to answer, and
that boundary is MEASURED rather than described, so it cannot pass silently:
`shadow-diff-boundary.test.ts` ingests two nodes, forgets the source through `forgetDocumentRows`,
and asserts what a forget now is. **All four surfaces are green.** The graph rows survive with
`retired_at` set, the document row survives with `forgotten_at` set, the attribution rows survive
with `detached_at` set, the log gains `EdgeRetired`, two `NodeRetired` and one `DocumentDetached` per
closed attribution, and the measurement prints
`entity-attribution=0 edge-attribution=0` with `empty=true`. **`empty=true` is not a surface that
stopped being measured**: the comparator still runs both directions on both attribution surfaces and
still materializes the fold into `pg_temp` beside the live tables — the two sides now agree about the
CLOSURE ITSELF (`detached=true` on both, S22), where an earlier revision of this comparator dropped
closed rows on both sides at once and so could not have disagreed about a mark it never compared.
The per-surface tamper case in `shadow-diff.test.ts` — and, for the marks,
`shadow-diff-validity.test.ts` — is what keeps "empty" from being a claim about a comparator that
stopped looking.

## The validity columns, compared (S22)

**The blocker slice 2 hit was a criterion gap, not only a code bug.** `NodeApproved` does not re-open a
retired row where `updateEntity` does, and the boundary could not see it: `retired_at` was not a
compared column, so a divergence the flip would make permanent had no number. The same shape had been
met four times already — a criterion met over a population it cannot actually fail on — so the marks
became columns BEFORE anything is flipped, which is what `kg-events/shadow-surfaces.ts` now does. Five
columns, on B2's existing identity surface, each as a BOOLEAN (`is not null`): a rebuild can know THAT
a row is closed and never WHEN, and asking it to reproduce a clock is the reason `created_at` is
excluded here at all.

| Surface | Column (live) | Projection fact |
| --- | --- | --- |
| nodes | `ontology_entities.retired_at` | `retired` |
| edges | `ontology_relationships.retired_at` | `retired` |
| node attribution | `entity_source_documents.detached_at` | `detached` |
| edge attribution | `relationship_source_documents.detached_at` | `detached` |
| node + edge attribution | `stack_documents.forgotten_at` | `forgotten`, from `DocumentForgotten` — the document's own fact (S23), not the closure one level out |

**Both scopes are measured, so the widening's effect is a number and not a claim.** `narrow` is B2's
surface as it stood; `widened` is S22's. Over the acceptance corpus — all five writers, 71 events, the
one `DocumentForgotten` included — the answer is the one the flip needs:

```text
shadow-diff: events=71 nodes=9 edges=5 entity-attribution=12+2 closed edge-attribution=5+1 closed
narrow (B2, before S22):
nodes: log-not-in-table=0 table-not-in-log=0
edges: log-not-in-table=0 table-not-in-log=0
entity-attribution: log-not-in-table=0 table-not-in-log=0
edge-attribution: log-not-in-table=0 table-not-in-log=0
widened (S22, validity compared):
nodes: log-not-in-table=0 table-not-in-log=0
edges: log-not-in-table=0 table-not-in-log=0
entity-attribution: log-not-in-table=0 table-not-in-log=0
edge-attribution: log-not-in-table=0 table-not-in-log=0
shadow-diff: empty=true narrow-empty=true
```

**Empty today, and that is a gate rather than a coincidence: it is proven able to fail, per column.**
Each case forges ONE disagreement in a scratch Stack and reads the answer — `retired_at = null` on the
node the log retired gives `nodes: 1/1` widened against `0/0` narrow; the same on the edge slot gives
`edges: 1/1`; `detached_at = null` on a closed attribution gives `1/1` on the mark where B2 could only
see a row appear; setting `detached_at` on an open one reds it in the other direction; and
`forgotten_at = null` on a forgotten document gives `entity-attribution 2/2` and
`edge-attribution 1/1` while B2's surface stays `0/0`. A comparator that never read the marks would
print zeros for all five.

**The fifth column was the one the log could not state, and S23 minted the fact that states it.**
`stack_documents.forgotten_at` is a compared column, and the projection used to hold only the
attribution CLOSURE: the equality held while the two statements moved together and broke the moment they
did not, because nothing in the vocabulary stated a document-level fact. `DocumentForgotten` now does,
stated once per document by the same statement that marks the row
(`kg-events/attribution-detach.ts`'s `markDocumentsForgotten`), so the fold holds the departures itself
and the surface compares the table's mark against them — two facts at two grains, neither inferred from
the other. What still is NOT compared is a document that supported nothing: it has no attribution row,
so it is on neither side of a surface keyed on `(subject, document)`. That is a limit of the KEY, not
of the fact — the log states the departure (one event, one marked row, every surface empty), and it is
measured rather than asserted in `document-forget.test.ts`. The one-writer guard lives beside it:
closing the attribution and marking the document DIRECTLY, with no `DocumentForgotten`, reds the
`forgotten` column alone while `detached` agrees on both sides.

```text
entity-attribution: log-not-in-table=2 table-not-in-log=2
  identity_key="halved one", document_hash="588535c4…", detached=true, forgotten=true
  identity_key="halved two", document_hash="588535c4…", detached=true, forgotten=true
  identity_key="halved one", document_hash="588535c4…", detached=true, forgotten=false
  identity_key="halved two", document_hash="588535c4…", detached=true, forgotten=false
shadow-diff: empty=false narrow-empty=true
```

The `detached` column agrees on both sides; the disagreement is the DOCUMENT's mark and nothing else.
That mutation is the reason the fifth column is a rebuilt fact and not an invariant about the closure:
since S23 the `forgotten` cell comes from the fold's own `forgottenDocuments` set, so a red there means
the log and the tables disagree about a document's departure — not that two marks drifted. The column
is pinned from both directions (`shadow-diff-validity.test.ts` clears the mark on a forgotten document,
`document-forget-boundary.test.ts` sets it on one the log never forgot), and the one-writer guard
measures the second path that would make the collection lie. The remaining limit is the KEY's: a
forgotten document that supported NOTHING has no attribution row, so there is no cell to compare —
while the log now carries its `DocumentForgotten` and the row carries its mark.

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

## The identity a forget must not fork

A retirement filter belongs on reads that SERVE a graph, never on a lookup that decides which fact a
write states: a filtered lookup answers "unknown" for a subject the Stack still holds, the resolver
then mints a second identity, and the forget has forked the stream instead of closing a validity.
T11 removed that filter from two write-decision lookups — `loadKnownIdentities`
(`routes/ingest/request.ts`) and `core/consolidation.ts`'s backfeed lookups — and the SHAPE of stored
key that makes the filter fatal is a measurement, not an assertion in a header.

**The discriminating shape is a stored key that is not the derivation of its own name.** A row held
under `acme corp` for the name `Acme Corporation` — what a rename produces under S4, where the key is
fixed at declaration and nothing recalculates it — is forgotten and the mention resolved the way
`compile-chunks` resolves it. With the filter removed the resolution is
`{"resolution":"matched","written":"acme corp","rows":[{"subject":"acme corp","retired":false}]}`:
one row, open. With the filter restored the same case ends with TWO rows, `acme corp` still closed
beside a live `acme corporation`, and the write side reports `expected 'acme corporation' to be 'acme
corp'`.

**A `#ctx:`-disambiguated key does NOT discriminate, and saying so is part of the finding.** A row
held as `jordan#ctx:legal`, forgotten, and then mentioned with the same mention context answers
`matched` / `jordan#ctx:legal` without the filter and `new` / `jordan#ctx:legal` with it — and lands
on the stored row and revives it **either way**, because a disambiguated mention re-derives its own
key and the write path finds the row by the very key it derives. So the fix protects **renames and
keys the name no longer derives**, not disambiguated identities: an earlier reading of this record
implied the `#ctx:` case was the risk, and it is the case that cannot fail.

Both files are in the tree and are read differently on purpose.
`source-forget-revival.test.ts` pins the OUTCOME of the discriminating shape — the single row that
must survive, plus the revivals, the occupied slot, the backfeed writer, and the read filters that
must stay minimal. `source-forget-fork-shape.test.ts` is the DIFFERENTIAL: both shapes, each printing
the resolution and the resulting rows, so "shape B cannot discriminate" is observed rather than
argued. Its two printed lines are the measurement quoted above.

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

## What the delete was quietly discharging, and why the ruling was worth its cost

S21's ruling turned a document delete into a FACT: the attributions it supported are CLOSED and kept,
the `document_id` keys are `restrict`, and the document row is marked instead of erased. The argument
for it was replayability. The COST was not one defect fixed but five obligations that had been
discharged silently by the `on delete cascade`, each of which became its own defect the moment the
cascade stopped doing it. That is worth recording in this form, because "remove the cascade" sounds
like a one-line DDL change and was not one:

| The obligation the cascade discharged for free | The defect that appeared when it stopped | How it was found |
| --- | --- | --- |
| **Removal itself** — the attribution rows simply went away | two delete paths now hit `23503` (`DELETE /stacks/:stackId/documents/:doc_id` answered **500** where the baseline answered **204**, and `api-source-retraction`'s row-scoped form the same), because `restrict` refuses what the cascade used to erase | driving the real routers |
| **Privacy** — a forgotten source's words left the system with its rows | `GET /aks/v1/link-candidates` served `LinkCandidate.anchorText`, i.e. `kg_evidence.evidence_text` VERBATIM from a document the Stack no longer holds; `core/lint/missing-relation.ts` turned the same mentions into a finding no live source supports | a probe that printed the list the endpoint publishes |
| **Uniqueness** — a re-upload of forgotten bytes could not collide because the row was gone | `findExistingUpload` answered `404` for a re-upload of bytes the Stack had forgotten, so the same content could become a SECOND document; it now RE-OPENS the row (`forgotten_at = null … returning`) and answers `201` with the same id | `documents-upload.test.ts` |
| **Count correctness** — `2` attributions and `1` document stopped existing together, so any count agreed with any other | `documentRowById` / `countDocuments` counted CLOSED rows, so a repeat id-form retraction re-marked and reported a second removal (`expected 409 to be 404`) and a source whose only live row was the last one still looked shared | running the one package no gate named |
| **Branch decisions** — "is this source shared?" was answered by whether rows existed | `findDocument` treated a closed document as ABSENT for a command, so a re-ingest corroborated served rows from closed text; and `source-forget.ts` counted a CLOSED attribution as support, so the second of two forgets answered `nodesRetired 0` and left the node served | the forget's own multi-source case |

**Every one of those was found by driving a real route or a real statement, and NONE by a double.**
That is the part worth keeping: 1,495 green unit tests could not see any of the five, because each was
a consequence of the mechanism rather than of the rule — the mocks agreed with the code about a row
that no longer existed. The measured proof of the fix is `2` present and closed, `1` present and
closed, a replay that reproduces the closed state, and an as-of read before the forget that still sees
the attachment open; a `DELETE` that reached zero rows would have been the defect, not the evidence.

**The argument for the ruling, in one sentence, is the first column of that table.** A cascade
discharges five obligations without stating any of them; each one is then invisible until something
else changes, and when the change comes it arrives as five defects at once, in code that was green the
whole time. Stating the facts costs five pieces of work and buys a log a rebuild can follow — and, in
this branch, five measured defects found before the flip rather than after it.

## Why the flip is not in this branch

S13 requires exactly one writer per projection after the flip. **Five PRODUCTION writers touch these
two tables today**, and the set is measured, not counted by hand: `kg-events/verdict-writers.test.ts`
scans `packages/llmwiki-kg/ts/src` (skipping suites, `testing/` and the six `*-harness.ts` files that
also write these tables) and fails if this table's population drifts.

| Writer | What it really writes | What the log cannot state |
| --- | --- | --- |
| `core/document-consolidation.ts` | the document-extraction path: the rows AND the three verdict columns, and the writer that emits the declaration, corroboration, verdict and attribution kinds | nothing; it emits today |
| `core/consolidation.ts` | backfeed approval: `insert`/`update` of `confidence`, `description`, `verified`, `last_seen_at` (`:150`, `:175`, `:228`) | nothing, since T12's first slice: `NodeDeclared` (with `documentId: null` and the review `provenance`), `NodeApproved` for the `+0.1` arm, `EdgeDeclared` / `EdgeCorroborated` per slot. The kinds are minted ones, because a source-less approval is not a document's corroboration (S20d) |
| `routes/synthesize/description.ts` | `update ontology_entities set description, updated_at` (`:193`) | nothing, since T12's first slice: `NodeDescriptionSynthesized`, an UNCONDITIONAL replacement read back from the statement's own `returning` — a different rule from R4's longer-wins candidate |
| `routes/ingest/persist-classification.ts` | the CLASSIFICATION columns — `classification_state`, `canonical_type`, `support_state`, `compatibility`, `jev_*`, `catalog_version`, `classifier_version`, `classification_updated_at` (`:200-215`, `:241-252`) — and **not** the verdict columns | nothing from the log's point of view since T12's first slice (`NodeClassificationRecorded`, `EdgeClassificationRecorded`), but it is still a **coverage gap in the DIFF**: none of those columns is on B2's compared surface, so the acceptance suite asserts the event set separately instead of pretending `EXCEPT` sees them |
| `core/source-forget.ts`, composed by `forgetDocumentRows` | the two closures, `retireGraphRowsOnlySupportedBy` / `retireRelationshipsOnlySupportedBy`: `update … set retired_at = now()` for the subjects this source alone supported, **and** the attributions it closes (`detached_at`, stated as `DocumentDetached`) **and** the document rows it marks (`forgotten_at`, stated as `DocumentForgotten`, S23) | nothing: every one of those facts is stated. The document's own mark was the last one that was not, and S23 minted the kind that states it — one `DocumentForgotten` per marked row, from the same statement's transaction, with the clearing side (a re-ingest) stated one grain up by `DocumentAttached`. The rows are PRESERVED, measured across one forget as `entityAttribution 2 → 2 (2 closed)`, `edgeAttribution 1 → 1 (1 closed)`, `documents 1 → 1 (1 closed)`, with the graph rows `2 → 2 retired` and `1 → 1 retired` beside them — the inverted numbers the `2 → 0` / `1 → 0` cascade used to produce |

Two of these were present-tense **vocabulary** gaps that blocked the flip: a source-less description
(`routes/synthesize/description.ts:193` — and `description` IS on B2's compared surface, so this one
sits inside the criterion's own column set) and a source-less corroboration from backfeed
(`core/consolidation.ts:150`, `:175`, `:228`). **Both are CLOSED as of T12's first slice: every one of
the five writers now states its fact**, and the mapping is the vocabulary extension S20 ruled —
`NodeApproved`, `NodeDescriptionSynthesized`, `NodeClassificationRecorded`, `EdgeClassificationRecorded`
and `DocumentDetached`, each minted only where no existing kind carried the fact. The third is a
different KIND of gap — a **coverage** gap that survives on purpose: the classification columns
`persist-classification.ts` rewrites ARE now stated by events, but they remain outside B2's compared
surface, so the acceptance suite asserts their event set separately rather than pretending the diff
sees them. The fourth was the **attribution half of the forget**, and it is CLOSED: the attribution
rows are closed and stated, the document row is marked instead of deleted, and the two `restrict` keys
make an erasing delete impossible rather than merely unused (follow-up 1 records what that costs the
two remaining delete statements).

**The edge-verdict gap is not on this list, and an earlier revision of this record put it here by
mistake.** No production writer outside `core/document-consolidation.ts` names a verdict column at
all — measured, see the same suite — and that one writer states the edge's class on the edge event
itself, which is the payload field recorded above. So nothing is waiting for an `EdgeTypeRejected`
to become emittable; what waited was a classification writer with no column set in the vocabulary,
and that is the kind S20d's ruling produced.

**S7 is met over the population S20b defines, and over nothing wider.** The acceptance corpus is
written by all five writers (71 events, 9 nodes, 5 edges) and every surface is `0/0` in both
directions, with the validity marks now among the compared columns (see "The validity columns,
compared"). What no measurement here covers is still named rather than implied: the classification
family is inside the LOG and outside the DIFF, the `test/` tier was never run, and the document
mark's own non-derivability is recorded above with its own numbers. **The flip is blocked on decisions,
not on silence** — which is the opposite of the state this section described when it was first written.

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

## The resolution event: declared, folded, and produced (T2, T5)

The resolution half's first piece is a seventeenth member of `KgEventPayload`,
`ResolutionRecorded`, declared in `core/kg-events/vocabulary.ts` and minted rather than reused: S20d's
reuse test fails because `EdgeRetired` states that a claim was FALSE, while a resolution states a
DECISION about a pair with its reason, its time and its actor (S2). Its fields are the finding that
reported the pair, the PAIR as one or two sides (`rowKind` of `entity` or `relationship` plus a
`rowId`), the decision (`justified` or `rejected`, the existing block-answer vocabulary of
`BLOCK_RESOLUTIONS` — Q4 makes the resolution event the block answer, one act one record), the
free-text reason, and the caller-supplied actor. The time is the envelope's `occurredAt`, supplied by
the caller; no time field was added to the payload and `SCHEMA_VERSION` did not move.

**The pair is ONE or TWO sides (T5).** A production HIGH finding names one stored row (a node's
entity row, `affectedRowsOfNodePair`) or two distinct relationship rows (an edge pair,
`affectedRowsOfPair`, folded to one when identical). An exactly-two rule would have left every
entity block unanswerable — the deadlock S5 forbids — so `ResolutionSides` is a one-side or two-side
tuple and the builder refuses zero and three-or-more, naming the count it expects, rather than
padding or truncating a pair nobody decided.

**The actor is PROVIDED, NOT VERIFIED, and both the reason and the actor are log-only.** Q1 fixes the
actor as a caller-supplied label: no transport carries an authenticated identity, so the log records
who SAID they acted and cannot prove it. `docs/kg-mcp.md` (§"No `resolved_by`, and the absence is a
decision") and `db/schema.sql:1108-1110` still record the absence of an authenticated actor; that
record is unchanged, because no column was added. The reason and the actor stay out of every live
table for the same reason the policy gives for `superseded_reason`: free text is refused as a column
(`column-policy.ts`). There is no `schema.sql` edit, no migration and no `resolved_by` column.

**The projection derives the decided record, and no live row is written.** `core/kg-events/folds.ts`
carries `recordResolution`, which writes one collection field on `KgGraphState` — `resolutions`, a
`Map` keyed by the finding id holding the decision, reason, actor, sides and the fact's `occurredAt`.
No `now()` is read. A second resolution for a pair that already has one is IGNORED rather than
overwritten, matching the block rule that refuses a second answer with `already_resolved`. The arm
writes nothing into `state.touched`, so the S32 cross-check reads "no record" and stays satisfied;
`changedSubjectOf` names a truthful `resolution` arm (never `document`), `subjectIdentity` answers
null for it, and `previousRecordOf` and `stampClocks` handle it without dating any node or edge clock.
`resolutions` is in `initialKgState`, `cloneKgState`, and the canonical form `canonicalJson`
serialises, so the replay-twice byte-determinism claim covers it; it is off every compared surface
because no live column exists to compare against.

**Wiring, and the producer the block answer became.** `streamOf` files a resolution on a prefixed
identity on the node axis (`resolution:` plus the finding id), with the same namespace-convention
caveat the `document:` prefix carries: the shared contract declares only `node` and `edge`.
`pass-outcome.ts` answers `none` on `AXIS_OF` (a resolution names no ontology class), `projector.ts`
dispatches it through its own `resolution` family, and `fixtures.ts` covers it with a sample built by
the public builder `resolutionRecorded` (`core/kg-events/emissions.ts`). That builder is pure and
refuses a blank finding id, reason, actor or side row id, or a side count other than one or two,
naming the missing part.

**The block answer and the refutation are the producers (T5).** Both append through ONE helper,
`appendResolutionRecorded` (`core/lint/contradiction-quarantine-store.ts`), which builds the payload
with `resolutionRecorded` — the sides derived from `kg_contradiction_affected_rows` for the finding,
the decision, the reason, the actor and the envelope's `occurredAt` — and appends it through
`createKgEmitter`. `resolveContradictionBlock` (same file) then folds the event through the
projector's own `recordResolution` arm and projects the folded resolution onto
`kg_contradiction_blocks`: `status` is the recorded decision and `resolved_at` is the recorded
instant, one-way where the block is still `open`. So `justified` lifts the quarantine through the
unchanged predicate and `rejected` keeps the hold, with no second decision mechanism. The `refuted`
verdict (`core/lint/contradiction-refutation.ts`) appends ONE `ResolutionRecorded` with decision
`rejected` beside its `EdgeRetired` events, and it never calls `projectResolution`: a refutation
writes no `kg_contradiction_blocks` row and leaves an open block open, so the log is the evidence.
The reason and the actor stay in the log only: `note` is never written, `graph_events` is
append-only, and neither producer issues a write of its own to a row of `ontology_entities` or
`ontology_relationships` (the refutation's edge marks arrive through `EdgeRetired` and the single
projector). The block answer adds NO MCP tool, NO graph-mutation operation, and no `schema.sql` edit:
there is still no `resolved_by` column.

Because it is produced, `ResolutionRecorded` left `UNPRODUCED_KINDS` (`writer-inventory.ts`). It is
NOT a row of `WRITER_INVENTORY`: that inventory measures writers of the four projection tables and
`projectStack` stays the only one, so the block store is named in
`PRODUCED_OUTSIDE_WRITERS` instead — produced, with its producer named, and the accounting of every
vocabulary kind still closed. `fixtures.ts` and the `## Writer inventory` table in
`odd/tasks/kg-event-sourced-graph.md` are left as they stand: that table asserts inventoried kinds,
not the produced-outside or unproduced lists.

**The override path retires an edge by event (T4).** `EdgeRetired` already had a producer — the
source-forget closure in `core/source-forget.ts` (`retireRelationshipsOnlySupportedBy`) — and now
has a named pure builder and a decision path beside it. `edgeRetirement` in
`core/kg-events/emissions.ts` returns the `EdgeRetiredPayload` for one `EdgeClaim` AND its ground,
refusing a blank or absent `from`, `to`, `type`, `reason` or `actor` by name
(`EdgeRetired requires a <part>`, `an actor` for the article) and admitting the force through
`claimForceOf` (an absent force is legal; a half-stated or unadmitted one throws
`UnadmittedForceError`). Both producers now build through it. The new decision path is the narrow
MCP tool `retire_relationship` (`mcp/retire-relationship.ts`) and its HTTP twin
`POST /stacks/:stackId/relationships/:relationshipId/retire`
(`routes/stacks-relationship-retirement.ts`): it takes a required non-blank `reason` and `actor`
beside the two ids, locks and READS the live `ontology_relationships` row, appends ONE `EdgeRetired`
event through `createKgEmitter`, folds it through the projector's own `retireEdge` arm, and calls
`projectStack`, which writes `retired_at` as the one projector. No statement of that path writes
`ontology_relationships`, no event is updated or deleted, and the row is MARKED rather than deleted.
`WRITER_INVENTORY` is unchanged: `EdgeRetired` was already an inventoried kind, and the projector
remains the only writer of the four projection tables.

**The retirement grounds itself in the log (U2).** `EdgeRetiredPayload` carries the caller-supplied
`reason` and `actor` — the why free text and log only (never a live column), the actor PROVIDED, NOT
VERIFIED as a LIMIT, exactly as `EdgeSuperseded` states its own ground. The builder requires the
ground; the payload's two fields are OPTIONAL because historical `EdgeRetired` records exist without
them, and absence stays absent: `retireEdge` is unchanged, the ground is log-only, and a record
written before the fields existed folds to `retired: true` and projects `retired_at` with nothing
invented. `source-forget` supplies its own ground (`reason: "sources alone supported this edge"`,
`actor: "source-forget"`) because the path has no caller identity and states itself; `genesis`
leaves the fields ABSENT, because an estate row carries only its `retired_at` mark and no ground
exists there. `KgEdgeState`, `canonicalJson`, `live-rows.ts`, `clock-projection.ts` and
`column-policy.ts` gained nothing: no column is written for the ground.

**The supersession mark has a writer (T8, S11).** `EdgeSuperseded` is the eighteenth member of
`KgEventPayload` (`core/kg-events/vocabulary.ts`), minted rather than reused because Q5 keeps the two
acts apart: `EdgeRetired` states that a claim was FALSE, while `EdgeSuperseded` states that it was
TRUE and is REPLACED. Its payload extends `EdgeClaim` with the opaque reference `supersededBy`
(deliberately not a foreign key), the caller-supplied `reason` and the caller-supplied `actor` — the
actor PROVIDED, NOT VERIFIED, stated as a LIMIT exactly as `ResolutionRecorded` does — and its time is
the envelope's `occurredAt`, with no time field of its own and no `SCHEMA_VERSION` bump. The named
pure builder `edgeSupersession` (`core/kg-events/emissions.ts`) sits beside `edgeRetirement`: it
refuses a blank or absent `from`, `to` or `type` with `EdgeSuperseded requires a <part>`, admits the
force through `claimForceOf`, refuses blank or absent `supersededBy`, `reason` or `actor` by name, and
stores `reason` and `actor` verbatim.

The fold arm `supersedeEdge` (`core/kg-events/folds.ts`) is ONE-WAY like `recordResolution`: it marks
`superseded` and `supersededBy` on the edge, ignores a second supersession for an edge already marked,
changes nothing for an edge the state does not hold, and `clock-projection.ts` dates `supersededAt`
from the event's `occurredAt` exactly as it dates `retired_at` (never a clock read). `live-rows.ts`'s
`edgeRow` carries `superseded_at` and `superseded_by`, so the single writer `projectStack` projects
them through `writtenColumns`; `superseded_reason` is NOT projected, because the why lives in the
log — `column-policy.ts` labels `superseded_at` and `superseded_by` `folded-state` and leaves
`superseded_reason` the sole `ceases-to-be-stored` member. The new kind answers every exhaustive site
as its `EdgeRetired` sibling does: `streamOf` files it on the edge stream, `projector.ts` dispatches it
through the edge family, `pass-outcome.ts` answers `edge` on `AXIS_OF`, `changedSubjectOf` names the
edge record, and `canonicalEdge` carries `superseded`/`supersededBy` on the canonical form while
leaving them off B2's keyed surface, following `retired`'s documented rule. `writer-inventory.ts`
names `EdgeSuperseded` (minted) in `WRITER_INVENTORY`'s single writer row, `fixtures.ts` covers it with
`KG_EVENT_SAMPLES.EdgeSuperseded`. What T8 delivered was the EDGE axis: `stack_documents.superseded_*`
kept no writer then, and the document axis recorded below gives it one through the
`DocumentSuperseded` decision path (`supersede_document`).

The two served health sentences that said "no statement in this codebase marks a row superseded" are
corrected in the same act (`core/health/report.ts`, `core/health/staleness.ts`, with their frozen
pins): they now state that a relationship row's supersession has a writer — an `EdgeSuperseded`
event states it and the single projector writes `superseded_at` and `superseded_by` on
`ontology_relationships`, while `superseded_reason` is never written — leaving the document row
unmarked at that point; the document axis below states the designation it now has, and
`superseded_reason` is still never written on either table, with nothing deriving a designation.
The decision path that appends it is the narrow MCP tool `supersede_relationship`
(`mcp/supersede-relationship.ts`) and its HTTP twin
`POST /stacks/:stackId/relationships/:relationshipId/supersede`
(`routes/stacks-relationship-supersession.ts`): it locks and READS the live `ontology_relationships`
row, refuses `already_retired` for an edge that was FALSE and `already_superseded` for one already
marked, appends ONE `EdgeSuperseded` event through `createKgEmitter` on one clock instant, folds it
through the projector's own `supersedeEdge` arm and calls `projectStack`; the row still exists
afterwards, and no statement of that path writes `ontology_relationships`.
`core/health/served-prose-citations.test.ts` accounts for every production source that names the
designation and extends its write-dialect rules with the row-builder key form `superseded_at:` /
`superseded_by:`, asserting the exact writer population that scan produces.

**The document axis of the same act has a writer too (T10, S12).** `DocumentSuperseded` is the
nineteenth member of `KgEventPayload` (`core/kg-events/vocabulary.ts`), minted for S20d's reason: S11
marked a CLAIM and S12 marks a `stack_documents` row, so `EdgeSuperseded` cannot state it. Its payload
names the `documentId`, the opaque reference `supersededBy` (deliberately not a foreign key), the
caller-supplied `reason` and the caller-supplied `actor` — PROVIDED, NOT VERIFIED, stated as a LIMIT —
and its time is the envelope's `occurredAt`, with no time field of its own and no `SCHEMA_VERSION`
bump. The named pure builder `documentSupersession` (`core/kg-events/emissions.ts`) refuses a blank or
absent `documentId`, `supersededBy`, `reason` or `actor` with `DocumentSuperseded requires a <part>`
(`an actor` for the article) and stores the reason and actor verbatim.

The fold arm `supersedeDocument` (`core/kg-events/folds.ts`) is ONE-WAY like `supersedeEdge`: it writes
`supersededDocuments` in `KgGraphState` — the reference and the event's instant, dated from the
envelope because a document has no clock record and `clock-projection.ts` short-circuits for one — and
ignores a second mark for a document already marked. `canonical.ts` carries the collection so a replay
reproduces the decided record, off every compared surface (mirroring `forgottenDocuments` and
`resolutions`). The new kind answers every exhaustive site as its `DocumentForgotten` sibling does:
`streamOf` files it on the document stream, `projector.ts` dispatches it through the document family,
`pass-outcome.ts` answers `none` on `AXIS_OF`, `changedSubjectOf` names `{ kind: "document" }`,
`fixtures.ts` covers it with `KG_EVENT_SAMPLES.DocumentSuperseded`, and `writer-inventory.ts` names it
(minted) in `WRITER_INVENTORY`'s single writer row without adding a second row.

`stack_documents` is NOT one of the four tables `column-policy.ts` polices and `projectStack` projects,
so no projector arm writes the mark: the command that appends the fact writes it in the same
transaction, mirroring `core/kg-events/attribution-detach.ts`'s `markDocumentsForgotten` — and NOT its
`now()`: one instant is minted, the event's `occurredAt` and the row's `superseded_at` are that same
instant, and `superseded_by` is the caller's reference. `superseded_reason` is never written: the why
lives in the log. The command is the narrow MCP tool `supersede_document`
(`mcp/supersede-document.ts`) and its HTTP twin
`POST /stacks/:stackId/documents/:documentId/supersede`
(`routes/stacks-document-supersession.ts`): it locks and READS the live row, refuses `document_not_found`
for an absent or forgotten row and for a non-uuid id before any query, refuses `already_superseded`, and
appends the event before the row mark so an update that unexpectedly touched nothing throws and rolls
the append back with it. The same transaction then reconciles the superseded document's subjects
through the shared per-document reconciliation (`core/document-reconciliation.ts`) in its
whole-document mode: every open attribution this document held is closed, an entity or relationship
whose ONLY live attribution was this document is retired by an `EdgeRetired` / `NodeRetired` event
carrying the act's `reason` and `actor`, and a subject another document still attributes keeps
living on that attribution. No row is deleted and no other document's graph is touched. A
superseded document therefore stops feeding served edges because of that retirement, not because
the served read looks at `superseded_at` — `retired_at is null` stays the only served-read filter.
The document row still exists afterwards. `core/health/served-prose-citations.test.ts` accounts for the three production
sources the document axis adds and asserts the writer population EXACTLY as two paths —
`core/kg-events/live-rows.ts` for the claim axis and `mcp/supersede-document.ts` for the document axis.

The two served health sentences are corrected again in this act: what was "no statement in this
codebase marks a document row superseded, so every version of a document stays designated current" is
now that the designation is written ONLY when a caller states a supersession and nothing derives it,
that this axis reads no designation at all, and that nothing forbids two never-superseded rows being
designated current at once — so a predicate saying this evidence was produced before the document's
current version still cannot be written. The verdict stays `no-verificado`.

## An index re-exports only what a consumer imports through it

The rule this feature's barrel broke, and the reason it is recorded as prose rather than as a check:
**an index re-exports only what a consumer imports through it, and adding a name to it requires a
consumer.** `core/kg-events/index.ts` is a door, and a door is worth its width only if something
walks through it. A name re-exported because it looked useful, because a sibling might want it
later, or because the module "should" publish its whole vocabulary is a re-export with no caller —
and a re-export with no caller is not a contract, it is a floor under a part of the module nobody
has decided to depend on. The set of names in an index is therefore whatever its consumers' import
statements name; it is measured from them, never chosen.

The barrel had 81 unused re-exports against a base where the package was green: the whole
vocabulary, every emission builder, every merge helper, every writer-inventory row. Trimming it to
the 23 names its importers actually name — `core/document-consolidation.ts` for the eight write-path
symbols, and `shadow-emission-harness.ts` plus the sibling suites for the fifteen fold, stream,
state and comparison symbols — left the definitions behind those re-exports `export`ed while nothing
imported them, which is the second half of the same violation and the reason 30 definitions lost
their `export` keyword in the same act. Direct is the healthy shape: a sibling that needs
`applyKgEvent` names `projector.ts`, and a reader can see where the code lives.

**The enforcement is the gate that counts unused exports, and it now runs.** `pnpm run fallow:kg`
reports a name added to that file without a consumer, naming the line, so the rule does not depend
on this paragraph being read. What it deliberately does NOT have is a test: not a snapshot of the
export list, not a drift check, not a `docs` probe. Documentation in this repository is consult-only
— a test that fails when a record and the code disagree certifies the record's form and not its
truth, and it makes every later honest edit pay for the last dishonest one. Where a rule can be
gated, the gate is the enforcement; where it can only be explained, the explanation is the
enforcement.

## A refusal that changes nothing is run telemetry, not a fact

`disagreements` — `verdict_disagreements` in the ingest audit — is the one counter this feature
deliberately does NOT mint an event for, and the reason is its lifetime rather than its truth.
`noteRefusal` counts the identities one run REFUSED while the graph already stored them `accepted`, so
the number describes **the run's relationship to stored state**, not a fact about the graph. Its
authoritative record is the audit key written in the same transaction as the rows, and the writer
REMOVES a previous run's key, because a record surviving a run that agreed everywhere would be false.

**A refusal that changes nothing is reported as run telemetry and deliberately not minted, because its
consumer deletes it next run.**

Two ways of "fixing" that are both wrong, and the reason is the same for both. Minting a fact for a
refusal that changed nothing puts an event in the log whose only consumer deletes it on the next run —
a fact whose lifetime is one audit key is not a fact about the graph. And dropping the count loses a true
statement — the stored acceptance really was refused by this run and really is kept — to fix a
representation problem rather than a semantic one.

What made the choice decidable was that `disagreements` was never a projection output. It is computed
from (this run's input verdicts) × (the stored row's class), and BOTH are available at the command layer
under the flip: the input is in hand, and the stored class is in the projection because the log states
the acceptance. `kg-events/pass-outcome.ts`'s `recomputedDisagreements` is that derivation, and
`pass-outcome.test.ts` measures it against the number the run recorded — `recomputed=1` where
`recorded=1` and the log's own arm answers `0`, on the pass that writes nothing. The count comes from the
SELECT and the input, NOT from the write's return; `graph-support.ts` said otherwise in one sentence and
that sentence is corrected beside the field it describes.

## The relationship list a consumer reads

`GET /stacks/:stackId/relationships` (`routes/stacks-relationships-list.ts`) publishes the half of a
relationship the graph payload withholds: the edge identity — `type`, `polarity`, `modality` — beside
the retire and supersede state. It is READ-ONLY: one statement over `ontology_relationships` in the
request's own transaction, no repository layer, and no write of any kind, so a client that lists the
rows and then calls `POST /stacks/:stackId/relationships/:relationshipId/retire` or its supersede
sibling can name the exact row it means.

The contract, exactly as the route serves it:

- **Response 200.** `{ "relationships": [ { relationshipId, fromEntityId, toEntityId, fromLabel,
  toLabel, type, polarity, modality, retiredAt, supersededBy } ] }` — one array, every row carrying
  all ten keys, in that order. `relationshipId`, `fromEntityId`, `toEntityId`, `type` are strings;
  `fromLabel` and `toLabel` are strings or `null`; `polarity` (`positive` | `negative`) and `modality`
  (`asserted` | `possible` | `required` | `prohibited`) are strings or `null`; `retiredAt` is the
  ISO-8601 instant the column holds or `null`; `supersededBy` is the opaque reference or `null`. A
  Stack that holds no relationship answers `{"relationships":[]}`.
- **Field casing is a deliberate deviation.** These keys are camelCase, not the snake_case `/stacks`
  resource uses, because the consumer UI is built against the key names the feature spec spells.
  The stored columns keep their own names and one mapping function states the translation.
- **`include_retired`.** Absent, `true`, or any textual form `pydanticBoolean` accepts as true
  (`1`, `on`, `t`, `y`, `yes`, case-insensitive, trimmed) includes the retired rows; `false` (or `0`,
  `off`, `f`, `n`, `no`) excludes them; a value that cannot mean either boolean is refused **422** on the
  `query` axis with the sibling routes' body, `{"detail":[{"type":"bool_parsing",
  "loc":["query","include_retired"],"msg":"Input should be a valid boolean, unable to interpret
  input","input":"<value>"}]}`. The parameter is read with `readQuery` and parsed by
  `pydanticBoolean().default(true)`, so the accepted spellings are the contract's own and not this
  route's invention.
- **Retirement is the only filtered axis.** `retirementClause` (`core/retirement-filter.ts`) is
  spliced only for `include_retired=false`, and never into the two endpoint label joins. Supersession
  is a separate axis: a superseded row whose `retired_at` is null is served under either setting,
  with `supersededBy` non-null, because the UI has to show what was superseded.
- **Labels are joined.** Both endpoints resolve their `name` through a `left join
  ontology_entities`, so an edge whose endpoint entity is retired is still served and
  `fromLabel`/`toLabel` are `null` only when the entity row is absent. The ids are always present
  regardless.
- **Ordering is deterministic.** `order by r.type, r.id` — independent of the retirement filter and
  of the order the rows were stored in.
- **404 and 422 before the domain.** A `:stackId` the `stacks` table does not carry answers the
  sibling routes' **404** with `{"detail":"Stack '<uuid>' not found"}`, from `stackNotFound()` and
  `apiError(404, ...)`; a malformed path UUID answers **422** on the `path` axis through
  `boundStackId` before any SQL runs. `stack_not_found` stays the MCP reason vocabulary name for the
  same condition.
- **No OpenAPI entry.** `docs/openapi/ingest.openapi.json` is pinned by
  `packages/api/src/parity/openapi-ingest/route-coverage.test.ts` to set-equality over the host `/api`
  surface plus declared mount exclusions, and it also carries three host-dispatched `/stacks` ingest
  paths; this route adds no OpenAPI entry.
- **It is declared out of flow.** `packages/api/src/parity/flow-surface-http-direction.test.ts`
  enumerates every live route of the graph app, so the route is registered in
  `KG_OUT_OF_FLOW_ROUTE_GROUPS` (`mcp/flow-surface-out-of-flow.ts`) with a reason that cites the
  handler module — an unregistered route fails that suite by name.

## Named follow-ups

1. **A forget is a fact on every layer it touches, and the two delete statements it replaced.**
   `forgetDocumentRows` and `core/source-forget.ts` no longer DELETE anything. The two closures set
   `retired_at` and the path emits `NodeRetired` / `EdgeRetired`; the attribution rows keep their
   `contributed_at` and gain `detached_at`, stated one `DocumentDetached` per closed attribution; and
   the document rows keep theirs and gain `forgotten_at`. The two `document_id` foreign keys are
   `on delete restrict`, so the erasure the cascade performed is not merely unused — it is refused
   (`23503`), which is why `DELETE /stacks/:stackId/documents/:doc_id` and the retraction's
   row-scoped form now route through the same fact-stating path (`forgetDocumentRow`) and answer the
   baseline's `204`. All four compared surfaces are empty in both directions
   (`shadow-diff-boundary.test.ts`, `empty=true`), and every read that lists, serves or counts a
   document, a chunk or an attribution filters the mark it belongs to.

   **What that costs, stated rather than discovered.** A `documentsRemoved` number is now a
   difference of the SERVED population (`forgotten_at is null`), not of raw rows: counted raw it
   would be `0` forever and would tell a client that nothing left the Stack while a source stopped
   being served. The member KEEPS that definition — one number, no second `documentsForgotten` member,
   because two numbers for one question is a contract a caller has to guess at. And the reads that
   decide what a WRITE states — the ingest's own document lookup (which treats a closed document as
   ABSENT, so a re-ingest answers the baseline's `404`), the chunk compile and the reclassify
   selection — still read the rows without the mark, for the reason `loadKnownIdentities` records:
   a write decision made blind to a row the Stack still holds is how an identity forks.

   Re-typing an edge is still ONE event at re-typing time, and the reason is narrower than "nothing
   produces `EdgeRetired`": the producers that exist are the forget's (`core/source-forget.ts`,
   through `edgeRetirement` in `core/kg-events/emissions.ts`) and the override decision path
   (`mcp/retire-relationship.ts`, through the same builder). A re-typing opens a NEW stream
   (`EdgeDeclared`, measured in the corpus) and closes nothing at the moment of the re-typing, so a
   reader of the log sees two live claims until a forget of the source that alone supported the old
   edge closes it. Closing the old stream AT the re-typing is a command-layer decision, and it is not
   what T11's half did.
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

   **The same gap had a second, worse instance, and it is now recorded where gate SELECTION is
   decided:** `packages/api/src/host/` — 48 files, 217 tests — was in no gate either, and running it
   by name surfaced two defects in the forget's own work. `docs/turborepo.md`'s "Named gap 10" carries
   the sentence this belongs to ("Gates named by directory exclude whatever sits beside them"), the two
   defects, and why the durable answer is a gate named by a QUESTION rather than by a directory. Not
   restated here: a cross-reference is the point.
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
