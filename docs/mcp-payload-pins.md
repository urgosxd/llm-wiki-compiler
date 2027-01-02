# MCP payload shapes: optional fields, link sources, and pins

Maintainer reference. Repo-facing (plain `.md`, not published on the Mintlify site),
like `fallow-gates.md`: it records decisions the code cannot state where a reader would
look for them.

Adding a key to an MCP payload is a contract change, and each of the notes below exists
because a future reader would otherwise "fix" something that is deliberate.

## An optional field means "unknown", never zero

`SelectedPageRef.score` is OPTIONAL, and `search_pages` OMITS the key on
`kind: "index"` refs. That is the whole contract, not an oversight, and it must not be
"tidied" into a default.

The index fallback selects pages with an LLM over the wiki index. It computes no
similarity for anything, so at that construction site there is no score to report. A
fabricated `0` would be a CLAIM — "this page has zero similarity to the query" — about a
ref whose similarity was never computed. An agent that thresholds on scores would then
rank a page it has no measurement for as the worst possible match, and act on a number
the retrieval never used.

`NULL`/absent means unknown. `""` or `0` is a claim. The distinction is the entire
reason the key is omitted, so:

- do not write `score: hit.score ?? 0` — that converts "not measured" into a measured
  zero, and it typechecks, which is exactly why it will be proposed;
- do not write `score: 0` on the index branch "for shape stability";
- if a caller needs a uniform shape, the caller decides how to treat an absent score,
  and the tool description says which refs carry one and which do not.

A synthetic zero against index-fallback refs would have been worse than absent: it would have been a
confident wrong number on every result.

## A NULL anchor has two meanings, and one field cannot carry both

`list_contradiction_verdicts` and its HTTP twin, `GET /stacks/:stackId/contradiction-verdicts`,
serve five ADDED keys about the claims a verdict was formed on: `claimAnchor`, `claimAId`,
`claimBId`, `claimA` and `claimB`. Nothing existing was renamed, removed or restructured.

A verdict records what a judgement was about, and for the relationship pass that is two
`ontology_relationships` rows — `kg_contradiction_verdicts.claim_a_id` / `claim_b_id`, filled at the
write site from the candidate's own two edges. Those columns are bare `text` with NO foreign key and
NO check, deliberately: a verdict must outlive the row it judged, so `on delete cascade` would erase
the record of a judgement when the assertion retires and `on delete restrict` would block retiring a
contradicted edge. Nothing at the database would refuse a value that names no relationship at all.

Only one pass may carry an anchor, and the node pass — plus the historical `node-node` kind stored
before `odd/tasks/node-pass-cull.md` S1 removed it — must carry `NULL`:

- `edge-pair` compares two relationship rows, so `claimAId` / `claimBId` are their ids, in the order
the candidate held them (the touched edge first). They are not sorted here — the registry's
`contradiction_cases` is what canonicalises a pair, and this column records which rows were judged.
- `node-node` (HISTORICAL: no current pass produces it; rows stored before
`odd/tasks/node-pass-cull.md` S1 stay readable) compared two `ontology_entities` rows. An ENTITY id
in this column would join to no relationship: it would render as a claim that does not exist, which
is the "absence as a fact" defect wearing the opposite costume.
- `node-ontology` compares one entity against the literal `class:<Name>` of its declared class, which
is not a row of any table.

Because both of those are `NULL`, `claimAId: null` alone is ambiguous, and these are two DIFFERENT
facts rather than one blank:

| state | `kind` | `claimAnchor` | meaning |
| --- | --- | --- | --- |
| a recorded pair | `edge-pair` | `claim-pair` | the two rows that were compared |
| not a claim at all | `node-ontology`, historical `node-node` | `not-a-claim` | a STATED fact: this judgement was never about a claim |
| never recorded | `edge-pair` | `unrecorded` | an UNKNOWN: every row written before the anchor existed |

A NULL anchor is never rendered as an absent or empty claim. `claimA` / `claimB` are `null` unless
the verdict names a claim, and where one does they carry their own `resolution`:

- `stated` — the anchored row is still there, and `statement`, `polarity` and `modality` are what the
claim projection reads off it. Both force axes travel and there is NO scalar confidence beside them:
"a model that was unsure" and "a deterministic rule that was wrong" both produce `0.6`, so one number
cannot tell them apart.
- `unknown` — the anchored row answers nothing. That verdict is still SERVED, with that claim
`unknown` and the other one whatever it is: a judgement does not stop having happened when the row it
judged is retired, and a claim reported as absent would be a measurement nobody took.

The force served is the claim's RESOLVED force, the one the classifier read — a row that states no
force reads as a plain positive assertion, which is the normalizer's own answer for it. Serving the
raw column instead would put a second reading of absence on the wire.

One edit produces both transports: there is no second mapper for this payload. The producer is
`asStoredVerdict` in `packages/llmwiki-kg/ts/src/core/lint/contradiction-verdict-store.ts`, and the
HTTP route serialises the same rows the tool does. Every exact pin on the shape carries all five keys
with their real values: the `VERDICT_KEYS` list and its assertion in
`packages/llmwiki-kg/ts/src/mcp/contradiction-verdicts.test.ts`, and the twin equality in
`packages/llmwiki-kg/ts/src/routes/stacks-contradiction-verdicts.test.ts`. Neither was relaxed.

## ABSENCE IS UNKNOWN, NEVER "UNSUPPORTED": a claim's evidence is a named state and a list

The same two payloads — `list_contradiction_verdicts` and
`GET /stacks/:stackId/contradiction-verdicts` — gained ONE more ADDED key, on each claim object:
`evidence`, holding `resolution` (`"stated"` or `"unknown"`) and `documents` (a list of
`{ documentId, filename, storagePath, sizeBytes, contentType }`, or `null`). Nothing existing was
renamed, removed or restructured, and no verdict-level key was added: the evidence belongs to the
CLAIM, because the attribution it reads is edge level.

`relationship_source_documents` is keyed `(relationship_id, document_id)`, so ONE claim may cite MANY
documents. The value is therefore a COLLECTION and never a single document field — a `document`
field would answer one source for a claim two sources stated, which is the same class of defect as
this section's next paragraph.

The rule is the schema's own, and it is quoted rather than paraphrased: `A ROW HERE IS EVIDENCE OF
SUPPORT. ABSENCE IS UNKNOWN, NEVER "UNSUPPORTED".` Every edge written before that table existed has
ZERO rows there, and so does every row a path that holds no document wrote (a backfeed, a
consolidation, a repair). An unmeasured claim must therefore render as a NAMED unknown —
`resolution: "unknown"` with `documents: null` — and never as `[]`, as `0`, as `"none"` or as
"unsupported". An empty array for an unmeasured edge is a RED in review, not a style question: it
is a count nobody took, wearing the shape of a measurement, and it is precisely the false green this
feature exists to remove. That is why the discriminator sits BESIDE the items and why `documents`
is withheld (`null`) rather than emptied: `evidence.documents ?? []` in a future caller converts
"not measured" into "measured zero", and it typechecks, which is exactly why it will be proposed.

The two states are INDEPENDENT of the claim's own `resolution`, and that is the point of the key. A
claim the graph still states reads `claimA.resolution: "stated"` while its `evidence.resolution` is
`"unknown"` whenever the attribution was never recorded — a measured assertion with unmeasured
support. A claim the graph no longer answers reads `unknown` for both, and never inherits its
sibling's documents as a partial answer.

A document whose attribution was CLOSED is not evidence either. Forgetting a document sets
`detached_at` on its attribution rows and keeps them, so the read splices the same
`detached_at is null` predicate the retirement rule uses (`core/source-forget.ts`) instead of
re-spelling it. A claim whose only attribution row is closed therefore reads UNKNOWN, not `[]`.

Every exact pin carries the new key with its REAL value, and none was relaxed: the two claim key
lists and both claim objects in `packages/llmwiki-kg/ts/src/mcp/contradiction-verdicts.test.ts`, the
claim objects in `packages/llmwiki-kg/ts/src/mcp/contradiction-verdict-claims.test.ts`, the twin
equality in `packages/llmwiki-kg/ts/src/routes/stacks-contradiction-verdicts.test.ts`, and the new
`packages/llmwiki-kg/ts/src/mcp/contradiction-verdict-evidence.test.ts`, which asserts the unknown
state as `{ resolution: "unknown", documents: null }` so a `?? []` default fails it. No
`toMatchObject`, no `objectContaining`, no `expect.anything()`, no `expect.any(Array)`.

## A mark that asserts one state, and a summary that names a judgement instead of a row

`GET /domain/kg/stacks/{stackId}/graph` serves the render payload, and it gained two members: one on
each edge (`contested`) and one on the envelope (`withheld`). Nothing existing was renamed, removed
or restructured, and both are derived at read time — no column stores either of them.

**`contested` is an assertion, and it is the only one this payload makes.** The state is named
rather than flagged because two of its three readings are not a fact about the edge:

| state | when | meaning |
| --- | --- | --- |
| `{ resolution: "contested", rules }` | a stored verdict classified a pair this edge belongs to as contradictory | an ASSERTION: a judgement contested this row |
| `{ resolution: "unknown" }` | no verdict row names the edge | the system cannot tell "never considered" from "considered and found compatible" |
| `{ resolution: "unknown" }` | verdict rows name it and none asserts a conflict | one compatible PAIR is not a clean EDGE: every other pair is still unevaluated |

`"uncontested"` is never emitted, and an `edge.contested ?? { resolution: "uncontested" }`
default is a RED in review rather than a convenience: a verdict row exists only for the candidate
pairs the linter PAID to evaluate, so the absence of a row is not evidence that a judgement was
made. `0` and `"unknown"` are not interchangeable in either direction here — an invented clean bill
of health and an invented contradiction are the same defect wearing opposite costumes.

The source is `kg_contradiction_verdicts`, the table the compile writes, matched by
`claim_a_id = <edge id>::text OR claim_b_id = <edge id>::text` in ONE statement for the whole page,
scoped by `stack_id`, with the cast on the UUID side so `idx_verdicts_claim_a` / `idx_verdicts_claim_b`
stay usable and a stored value that is not a uuid cannot throw. NODES CARRY NO MARK: a verdict
anchors relationship rows only, so an entity mark would be a claim the data does not contain.

**`withheld` is answerable, not visible.** Its shape is
`{ nodes: { count, reasons }, edges: { count, reasons } }`, where one reason is
`{ finding_id, rule, count }`. The two kinds are separate because the graph serves both and
`row_kind` already distinguishes them.

- The count is computed by the SAME predicate that hides the rows — the same three tables, the same
  `finding_id` join and the same `status <> 'justified'` — and the two must stay in step. A summary
  counted by a different query is free to disagree with the filter, and then the number is a lie
  rather than a measurement. `<> 'justified'` also means an uninterpretable status stays HIDDEN and
  is still COUNTED, which is the only reading that keeps the summary honest about rows this build
  cannot explain.
- A reason names the FINDING and never the ROW. The finding id is opaque, so a client can take it to
  `list_contradiction_blocks` and ask what is being held; the payload itself carries no id, no label
  and no type of anything it withheld. That is the line: absence stops being silent without becoming
  a disclosure.
- `count` is DISTINCT ROWS while a reason is per judgement, so the reasons out-sum the count when one
  row is held by two findings. The row was withheld once and is attributable twice; stating how many
  and stating why are different questions and the shape answers both.
- A zero is a MEASUREMENT. The summary is built inside the request transaction after the Stack
  resolver succeeded, so an unread Stack answers that resolver's `404` and never reaches the object;
  a served Stack always comes from a statement that ran. Nothing here is optional, because an
  optional field would make `0` and "not measured" one value again.

The graph is unchanged in what it SERVES: a held row still hides. What the payload adds is the count
of rows the STACK is holding — Stack-wide and per kind, so it can exceed what one filtered page
would have carried — and the judgement responsible for each, never the row.

**The two new keys are REQUIRED members, and requiredness is not the point.** `edges[].contested`
and `withheld` are members of every response rather than optional additions, and the reason is the
one stated above: both come from the same read that serves the page, so a member that could be
absent would put "not judged" and "not answered" back on one footing. What follows from that is
narrower than it looks. Optionality does NOT protect a closed-schema consumer: a consumer that
validates against a CLOSED schema rejects ANY key it does not know, through
`additionalProperties: false`, whether that key is required or optional. Requiredness decides only
whether the producer may omit the key; it decides nothing about a rejection. The risk is therefore
the KEY itself, and nothing in this repository validates this payload against a closed schema — the
closed schema vendored here is the AKS 0.1.0 oracle
(`packages/llmwiki-kg/ts/oracle/aks-specification-v0.1.0/SCHEMA.json`), which describes the AKS
bundle and not the render payload this section is about — so the exposure is entirely OUT OF REPO,
and it is OURS to state rather than to leave to discovery: **an out-of-repo consumer that validates
against a closed schema must be told before it reads this stack.** That is an obligation on this
repository, not a defect in the payload, and no test in this tree can discharge it: a validator
that does not live in this tree is invisible to every suite in it.

## A view that states its population, and refuses a population of zero

`contradiction_veracity` (MCP) and its twin `GET /stacks/:stackId/contradiction-veracity` serve one
DERIVED document per Stack:

```text
{ stackId,
  population: { table, verdictRowsRead, label },
  byClassification, bySeverityBand, byRule,
  anchors: { nullAnchor, notEdgePair, recordedPair } }
```

It is a new payload rather than an added key, so no existing pin was touched — but every decision in
it is the kind a future reader would otherwise "fix", so they are recorded here.

**The population is part of the answer, not a decoration.** `population` names the table read
(`kg_contradiction_verdicts`), the number of its rows for this Stack the answer was formed over, and
what that number counted in words. `count` without a denominator is uninterpretable, and here the
denominator is also the thing that makes the three breakdowns checkable: they must sum to
`verdictRowsRead`, which is why the NULL judgement columns are counted under the bucket `unanswered`
rather than dropped. Dropping them would make the buckets under-sum the population they sit beside
— a silent subtraction, which is the same defect class as the zero below.

**A Stack with zero verdict rows is REFUSED, never answered zeroed.** `Zero rows read is not zero
contradictions.` A table of zeros cannot distinguish "this Stack was read and holds no judgement"
from "nothing was read at all", so the tool answers `isError: true` with the sentence
`No contradiction verdict rows were read for Stack '<id>' in kg_contradiction_verdicts: zero rows
read is not zero contradictions.` and the HTTP twin answers `409` carrying that same sentence in
`detail`. `409` rather than `404` because the Stack exists and the ROWS are what refuse the answer,
and rather than `200` because a zeroed document is exactly the false green this surface forbids. An
ABSENT Stack keeps the resolver's own sentence (`404`, `Stack '<id>' not found`): "there is no such
Stack" and "there is nothing to count" are two facts and must stay distinguishable. Do not
"improve" the refusal into a document with zeros, and do not merge it with the `404`.

**No scalar confidence, not even an average.** The document carries neither `confidence` nor
`sufficiency` anywhere. One number cannot tell "a model that was unsure" from "a deterministic
rule that was wrong" — both produce `0.6` — so the distribution over the existing `classification`
is the answer, and an "average confidence" field would be a number nobody gave over rows whose
`confidence` may be NULL. The tests pin the WHOLE key set at every level and separately assert the
serialised document contains neither word, so such a field cannot arrive unnoticed.

**`anchors` keeps the three readings of an anchor apart, as counts.** `recordedPair` is the
`edge-pair` rows whose two anchors are stored, `notEdgePair` is the node pass plus the historical
`node-node` rows — anchorless BY DESIGN, because a node pass has no claim to name — and `nullAnchor`
is every row without a recorded
pair. So `nullAnchor - notEdgePair` is the part whose anchor was never recorded (every row written
before the anchor existed), and `nullAnchor + recordedPair` is the population. Half a pair is not a
pair, exactly as the verdict reader decides it.

The exact pins are the two new suites — `packages/llmwiki-kg/ts/src/mcp/contradiction-veracity.test.ts`
and `packages/llmwiki-kg/ts/src/routes/stacks-contradiction-veracity.test.ts` — plus the tool-NAME
censuses the new tool joins: `packages/llmwiki-kg/ts/src/mcp-tools.test.ts`,
`packages/llmwiki-kg/ts/src/mcp-transport.test.ts`, `packages/llmwiki-kg/ts/src/kg-app.test.ts`,
`test/mcp/union-inventory.ts` and `test/mcp/no-graph-inventory.test.ts`. The twin equality is
`expect(response.body).toEqual(twin)`. No `toMatchObject`, no `objectContaining`, no
`expect.anything()`, no `expect.any()`.

## A block hit is its own field, and the discard record gained a third store

`search_pages` returns `{ pages, refs, blocks, warnings, discards, population }`. `blocks` is an ADDED key:
nothing existing was renamed, removed or restructured, and every exact pin on the old shape was
updated with the new key's real value rather than relaxed.

A block hit is not a page and must not be squeezed into one. Its identity is the block's --
`(stack, source, content_hash, occurrence)` extended by the chunk ordinal -- and nothing in it
names a page: the page is an ATTRIBUTE of a block, so a compile that reproduces the same source
block on a different page changes an attribute and leaves identity untouched. A page-shaped
carrier would therefore have to invent a `slug` and a `pageId` for something that has neither.

What makes a hit READABLE travels with it:

- `kind` is `code` or `diagram` (`wiki.fenced_blocks`' own closed set, enforced by
  `valid_block_kind`), and `lang` is the fence's language tag exactly as the source wrote it, or
  `null` when it named none. Without them a model holds a fragment with no way to tell a `ts`
  snippet from a prose page -- and it will paraphrase code as prose.
- `score` is the cosine similarity between the SAME query embedding the page ranking used, in
  `-1..1`. One embedding per search, shared: the page index and the block index are separate
  tables with separate vectors, so ranking both against one question means embedding that
  question once. Two independent embeddings would bill two provider requests and, with a provider
  that is not deterministic, compare two stores against slightly different questions.

`discards` gained the store `block_chunks` beside `page_body` and `search_index`, and the reason
`vector_missing` beside `unknown_key`, `source_retracted` and `stale_entry`. Both are ADDITIVE
members of an already-FULL record: every store still carries every reason at zero, nothing is
summed into a total, and an empty bucket is still present.

`vector_missing` exists because the block index writes `vector` NULL at capture (a model call
cannot run inside the capture transaction) and an embedding pass fills it later. A servable row
that has no vector yet cannot be ranked, and returning only the embedded rows would leave it in
neither the answer nor a count. So the count says how many rows are waiting for that pass -- and
the read does not embed the query AT ALL when no row has a vector, because a corpus with nothing
to score must not cost a provider request.

Why the store is named `block_chunks` and not `search_index`: the two existing names are the noun
for what the store HOLDS (`page_body` the page bodies, `search_index` the embedding index), and
these are fenced-block index rows. Attributing them to `search_index` reported a drop from a
store the block read never touches.

`discards` attributes what was DISCARDED, so it carries no denominator: four zeros over zero rows
read are byte-identical to four zeros over a store that was never asked. `population` is the
sibling that closes that hole, and it is a SIBLING rather than a member of `discards` because a
consumer already reads `discards` bucket by bucket and re-nesting anything under it breaks that
read. Only `block_chunks` carries a measured denominator, and only when the block source was
consulted; `page_body` and `search_index` report `{ considered: null, returned: null }` because
this read owns no candidate population for them (`page_body` counts keys a selector invented, and
`search_index`'s `stale_entry` term comes from a different walk over a population the search does
not own). `null` -- never `0`, never an absent key -- is the only spelling that cannot be read as
"measured zero".

An empty `blocks` has FIVE situations behind it, and all five are distinguishable from the
payload:

| # | state | `population.block_chunks` | warning |
| --- | --- | --- | --- |
| i | the block index was read and holds no row for this Stack | `{ considered: 0, returned: 0 }` | none |
| ii | it was read and every row was attributed to a discard reason | `{ considered: n, returned: 0 }` | none |
| iii | the read FAILED | `{ considered: null, returned: null }` | `block-search-unavailable` |
| iv | no block index was consulted at all | `{ considered: null, returned: null }` | none |
| v | a rankable row the similarity read did not answer | `{ considered: n, returned: r }`, 0 < r | none |

State (v) is a RANKING-stage drop, not a store discard, and it gets no bucket of its own: the row
passed attribution and was admitted to ranking, and the ranking keeps only the rows the similarity
statement answered. Producing it needs a write BETWEEN the two statements of one search --
`searchBlockChunks` reads the candidates, then `readSimilarities` reads the ranking -- so no
single read can produce it. It IS identifiable, though: the shipped path ranks at most the fixed
`BLOCK_TOP_K` (10, `packages/wiki/src/utils/constants.ts:860`), so slicing a non-empty scored set
always yields at least one entry, which makes `blocks: []` with `returned > 0` reachable only when
every admitted row went unanswered by the ranking. Giving it a sixth reason key was rejected: S4
guarantees those four names to existing consumers, and a state reachable only by a concurrent
write does not justify breaking that guarantee.

A failure of the block read itself (a database error, or an embedding provider that cannot
answer) is still not a failed search: a block hit is an ADDITION to a result whose primary
contract is its pages, so failing the whole search over the additive source would be a regression
for every existing consumer. What it does instead is leave the population unmeasured and append
`block-search-unavailable`, which is the pair that says the store was never successfully read.

`returned` is the rows that survived every attribution rule AND were admitted to ranking -- never
"the rows that came back in `blocks`". It is deliberately NOT `blocks.length`, for two reasons.
The ranking keeps at most the fixed top-K limit this tool applies (`BLOCK_TOP_K`,
`packages/wiki/src/utils/constants.ts:860`; `search_pages` takes no limit argument of its own), so
`blocks` may hold fewer entries than `returned`; and a rankable row the similarity read does not
answer is dropped there without a bucket. Neither is a row the store discarded, and counting hits
as `returned` would make the partition close at one limit and break at another.

## A page's outgoing links are its body wikilinks, not `wiki.curated_links`

When `read_page` reports the links a page carries, the source is the page BODY, parsed
by `extractWikilinkTargets` (`packages/wiki/src/wiki/collect.ts`) — the same extractor
behind `Page.links`. The row store selects `wiki.pages.links` (`text[]`), which holds a
normalized wikilink target — a bare slug, or a qualified `<namespace>/<slug>` id when
the body named one that way. That is the column's settled shape and it is
AUTHORITATIVE: the value is a page reference, not a page name, and a bare slug cannot
be one because `primary key (stack_id, page_directory, slug)`
(`packages/wiki/src/dimensions/wiki/schema.sql:106`) keys a page by its directory AND its
slug rather than by the slug alone. `Page.links` is built from the body, so exposing labelled refs costs no extra
query, and the export writers resolve every target against the `(page_directory, slug)`
pair (`packages/wiki/src/export/link-targets.ts`) instead of against a set of slugs. The
wire `links[].slug` of `read_page` carries that same normalized target — a bare slug, or
a qualified page id — and `read_page` ACCEPTS BOTH: a bare slug resolves in `concepts`,
the wiki's only page category, and a qualified id searches only the namespace it names. That
is a contract EXTENSION, not a change: every bare-slug caller answers as it always did.

`wiki.curated_links` is **not** that source and is the wrong one for a per-page
outgoing-link view. It is the curated overlay: rows scoped by `source_page_id` and
`target_page_id`, holding the links a review step added to already-written pages, with
their anchors and provenance. Two consequences follow, and both are reasons not to use
it here:

- its edge set is different — curated-only, so a page's own wikilinks would be missing
  from a view built on it;
- it needs page IDS. `Page` exposes none, so using it would mean plumbing page identity
  into a reader that deliberately works from slugs.

Producing the labelled refs from `extractWikilinkTargets` reuses the extractor instead
of writing a second wikilink regex. A second parser is a second answer to "what counts
as a link", and the two drift.

## The two ref producers disagree about `score`, and that is deliberate

`search_pages` refs carry `score`. The two selection producers behind `query` and
`query_wiki` — `packages/wiki/src/commands/query-selection.ts:193` (page-level) and
`:278` (`collapseToRefs`, chunk-level) — build refs WITHOUT one.

Leaving them alone is a decision, not an omission: `query_wiki` returns an ANSWER, not
a list of refs, so those refs are not on the agent surface an MCP client sees, and
giving them a score nobody consumes would be a field to keep correct for no reader. If
`query_wiki` ever exposes those refs — for instance if `debug: true` starts returning
them — the inconsistency is KNOWN, and the fix is to copy the score those producers
already hold at their construction sites, exactly as `search_pages` does. It is not a
discovery to be re-investigated.

In practice `search_pages` now ranks from the embedding store in both configurations — the on-disk
store and a Stack's row store — so the refs it scored carry `score`, and `kind:"index"` refs carry
none. Reaching the row store introduced one
failure mode; the section below records it. The asymmetry above is about the two `query` producers,
not about what the tool reaches.

## Former defect, fixed: `search_pages` used to rank without embeddings

`pickSearchRefs` used to be called with `registrySource` only, at
`packages/wiki/src/mcp/wiki-read-tools.ts` and `packages/wiki/src/sdk/core.ts`, so it never received
`embeddingStoreSource` and always ranked from the on-disk store, falling to the index path when that
store was empty. On a Stack-backed corpus every ref was therefore `kind:"index"` and every `score`
absent, whatever the database held, while `query_wiki` passed both sources.

The signature of that defect, kept because it is what an operator actually saw: a Stack-backed corpus
could hold a fully populated embedding store — measured on one: 21 page embeddings and 114 chunk
embeddings, paid for with 40 provider requests — and `search_pages` still answered `kind:"index"`
with `warnings: [{"code":"embedding-index-outdated"}]`, because ranking fell to the on-disk store,
which does not exist for a Stack-backed corpus. The embed rung was never reached, not missing.

Both call sites now pass `embeddingStoreSource`, so `search_pages` ranks from the Stack's row store
and the refs that path scores carry `score`, while `kind:"index"` refs carry none. That is the
current behaviour; the paragraph above is history.

### The failure mode reaching the row store introduced

Handing `pickSearchRefs` an `embeddingStoreSource` makes the Stack's row store reachable, and the
store load refuses a store built in a different embedding space before any ranking runs. The refusal
is `refuseSpaceMismatch` in `packages/wiki/src/utils/embeddings-load.ts`, which throws
`EmbeddingSpaceMismatchError` from both entry points the tool can take: the header-only load for a
source that can rank without a store, and the materializing load otherwise. Both are reached from the
store load inside `pickSearchRefs`, in `packages/wiki/src/search/retrieval.ts`, which runs BEFORE
`selectViaEmbeddings` is entered — so for a store whose header already disagrees, the load refuses
first, and the rethrows inside `selectViaEmbeddings` are not the deciding site.

The symptom from outside is not a degraded answer. A Stack whose stored vectors were built by another
embedding configuration makes `search_pages` FAIL: the MCP client receives `isError: true` whose text
begins `Embedding space mismatch:` and names the stored model and dimensions against the active
embedding configuration. The tool handler has no `catch`, so the message is all the client sees — no
class name, and no `kind:"index"` refs to fall back on.

This is intended, and it is not a defect in either change. Refusing beats answering confidently
wrong: a partial answer computed across two incomparable vector spaces is noise wearing the shape of
a result. The refusal is also not new in kind — it already fires for a file-backed wiki whose store
was built in another space. What is new is that a Stack-backed corpus reaches it at all: before, that
corpus never loaded a store, so it degraded to index refs and never had a space to disagree about.

An operator who meets `Embedding space mismatch:` from `search_pages` on a Stack should rebuild the
index with the `compile_wiki` tool, or restore the embedding configuration the store was built with.
Both are named in the error's own remedy text.

## An exact whole-object pin on a payload that is meant to grow costs every file that pins it

`test/mcp/retired-parity-payloads.test.ts` and the `readPageRecord` case in
`test/mcp-server.test.ts` assert payloads with `toEqual` on the WHOLE object. That is
the point: a whole-object assertion is the only kind that notices a REMOVED or RENAMED
key, so it is what freezes a wire shape.

The cost is that an additive change is not a one-file edit and not even reliably a
two-file edit: it is the producer plus EVERY exact pin that covers that shape. Adding
`links` to `read_page` touched four files — the producer (`pages/read.ts` and the
tool's serializer) and two frozen values, `retired-parity-payloads.test.ts` and
`mcp-server.test.ts`, and each additional pin on the same shape adds one more. Pay it.
Add the new key with its REAL expected value in every one of them and keep each
assertion exact.

Do not relax the pin to `toMatchObject`, `objectContaining`, `expect.anything()` or
`expect.any(Array)`. A relaxed pin stops protecting the shape it was written for the
first time someone adds a key, and it does so silently: the diff looks like a passing
test. An updated exact pin is a record of an intentional change; a relaxed one is a
record of a change nobody noticed.

## A relayed `path:line` is not evidence

Every range below arrived in a handoff where the surrounding claim was true. Both looked
right, and both were wrong in the same way: measured somewhere else, quoted here.

- **A range is only valid for the tree it was derived on.** Three citations were relayed
  from a measurement taken on `main`. The `pickSearchRefs` call in `registerSearchTool`
  sits at a different line on every tree — the `search_pages` description it follows has
  changed length more than once — so no numeric offset for it is quoted here; the
  `readPageBySlug` projection the relayed ranges were
  meant to identify **is not cited in this document at all** — cite it by symbol instead,
  as the return projection of `readPageBySlug` in
  `packages/wiki/src/mcp/wiki-read-tools.ts`.
  Re-deriving every citation against this branch found the numeric offsets this bullet used to
  quote were wrong on the tree that shipped them, so they are gone rather than corrected.
  The same re-derivation did find two other defects in the
  surrounding prose: a file count of "three" where the change touched four, and the
  false absolute corrected in the section above.
- **A confidence-shaped absolute is a claim to check, not a sentence to copy.** One
  relayed sentence read "every ref is therefore `kind:"index"` and every `score` is
  absent, whatever the database holds". It was false: when no embedding source is passed
  the ranking always comes from the on-disk store and falls to the index path only when
  that store is empty, so a file-backed wiki holding a local embedding store does return
  `chunk`/`page` refs **with** scores. It was corrected rather than pasted, and the
  corrected version is the one that shipped.

**Rule:** re-derive the range with `sed -n '<start>,<end>p'` against **the tree you are
writing about**, read the output back, and treat a relayed absolute as an assertion to
verify. This holds for a teammate, a subagent, and a manager alike — the origin of a
range says nothing about the tree it applies to. Nine relayed ranges were checked while
producing this document; the ones that mattered were the ones re-derived.

## A retired relationship's force is the row's force, and null is not a default

`retire_relationship` and its HTTP twin `POST /stacks/:stackId/relationships/:relationshipId/retire`
serve `{ outcome: "retired", relationshipId, from, to, type, polarity, modality, retiredAt, message }`.
The two force keys are NULLABLE on the wire for the same reason they are nullable on the row: an
edge that stated no force stores `null` in both `polarity` and `modality`, and the payload echoes
the row's identity verbatim rather than inventing one.

Do not "normalize" an absent force to `positive`/`asserted` in this payload. That pair is the
READ-side default (`storedForceOf` in `core/claim-force.ts`), a legacy reading applied when a
claim's force is interpreted; a writer that defaulted the two columns would be fabricating a claim
the source never stated (`claimForceOf` refuses a half-stated or unadmitted force and passes an
absent one through). The same applies to a refusal payload: `{ outcome: "refused", relationshipId,
reason, message }` is a domain answer with `isError` unset, and its three `reason` codes
(`stack_not_found`, `edge_not_found`, `already_retired`) are the only ones the tool answers.

`retiredAt` is the appended `EdgeRetired` event's `occurredAt` as the fold derived it; the live
`ontology_relationships.retired_at` is projected from that value by `projectStack`, never read off a
clock at request time.

**The retirement event records its ground, and the payload does not echo it.** The appended
`EdgeRetired` payload is `{ eventType: "EdgeRetired", from, to, type, polarity, modality, reason,
actor }`: `reason` is the why, free text and log only (no live column stores it), and `actor` is the
caller's actor verbatim — PROVIDED, NOT VERIFIED, because no transport carries an authenticated
identity. The success payload keeps its nine keys exactly
(`{ outcome: "retired", relationshipId, from, to, type, polarity, modality, retiredAt, message }`)
and does NOT echo `reason` or `actor`; do not add them.

**`reason` and `actor` are REQUIRED non-blank inputs and OPTIONAL payload fields.** The tool
(`retire_relationship`) and the route body (`{ reason, actor }` beside the two path ids) require both
as non-blank strings, refused before any write — over MCP as
`Error: '<field>' must be provided.` / `must be a string.` / `must not be blank.`, over HTTP as
`422` on the `body` axis. On `EdgeRetiredPayload` the two fields are optional, because historical
`EdgeRetired` records exist without them: absence stays ABSENT and the fold invents no ground for a
record written before the fields existed.

## A superseded relationship's mark is the event's instant, and the reference is opaque

`supersede_relationship` and its HTTP twin
`POST /stacks/:stackId/relationships/:relationshipId/supersede` serve
`{ outcome: "superseded", relationshipId, supersededBy, supersededAt, message }`. The payload is
deliberately NARROWER than the retirement payload: it echoes the reference the caller stated
(`supersededBy`) and the instant the fold derived, and it does NOT echo the row's five-part identity
or its force — the identity the event carries is the one the server read from the live row, and the
force keys are not part of this answer.

Do not "helpfully" add `from`/`to`/`type`/`polarity`/`modality` to it, and do not default an absent
force while doing so: a supersession states that the claim was TRUE and is REPLACED, and the
replacement it names is an opaque reference, deliberately not a foreign key
(`supersededBy` is recorded verbatim in the log). `supersededAt` is the appended `EdgeSuperseded`
event's `occurredAt` as the fold derived it; the live `ontology_relationships.superseded_at` is
projected from that value by `projectStack`, never read off a clock at request time, and
`superseded_by` is projected from the same fold. `superseded_reason` stays NULL in every case: the
`reason` the caller stated lives in the log only.

A refusal payload is `{ outcome: "refused", relationshipId, reason, message }` — a domain answer with
`isError` unset — and its four `reason` codes (`stack_not_found`, `edge_not_found`,
`already_superseded`, `already_retired`) are the only ones the tool answers. `already_retired` is
the second act's rule, not a second spelling of `already_superseded`: a retired edge was FALSE, and a
false claim is retracted, never superseded.

## A superseded document's mark carries the event's instant and a five-key payload

`supersede_document` and its HTTP twin `POST /stacks/:stackId/documents/:documentId/supersede`
serve `{ outcome: "superseded", documentId, supersededBy, supersededAt, message }`. The success
payload has exactly those five keys and no more: it names the document the caller asked about, the
reference the caller stated (`supersededBy`), and the instant the appended `DocumentSuperseded`
event carries as its `occurredAt`. Do not add the document's `filename`, `storage_path` or
`source_hash` to it, and do not add a `reason` key: the `reason` the caller stated lives in the log
only, and `stack_documents.superseded_reason` stays NULL in every case.

`supersededAt` is the ONE instant the command minted for both sides — the event's `occurredAt` and
the row's `superseded_at` — never a second clock read and never the database's `now()`
(`column-policy.ts`'s event-clock rule; the document mark is written by the command that appends the
fact, in the same transaction, because `stack_documents` is not one of the four tables `projectStack`
projects). `superseded_by` is the caller's reference verbatim, an opaque reference deliberately not
a foreign key.

The supersession's reconciliation does NOT widen this payload. In the same transaction the act
retires the entities and relationships whose only live attribution is the superseded document —
through `EdgeRetired` / `NodeRetired` events on their own streams — and that effect is observed on
the graph, not in this answer: no `retiredEdges`, `retiredNodes`, `reason` or `actor` key is added
to `{ outcome: "superseded", documentId, supersededBy, supersededAt, message }`.

A refusal payload is `{ outcome: "refused", documentId, reason, message }` — a domain answer with
`isError` unset — and its three `reason` codes (`stack_not_found`, `document_not_found`,
`already_superseded`) are the only ones the tool answers. `document_not_found` covers an absent row,
a forgotten row (`forgotten_at is not null`) and a `documentId` that is not a uuid, which is
answered before any query so raw SQL never leaks as an internal error.

## The `replace_document` payload and refusal contract

`replace_document` is the MCP twin of `PUT /stacks/:stackId/documents/:documentId` and calls the
SAME shared core (`routes/documents/replace-core.ts`), so its accepted body and its refusal
vocabulary are the PUT's own rather than a second contract. Two things are MCP-only and therefore
pinned here: the JSON argument translation (including the 25 MiB content cap) and the refusal
envelope shape.

**The accepted body is the complete `DocumentReplaceResponse` in its declared key order:**

```text
{ documentId, sourceHash, chunks, retiredEdges, wikiSourceUpdated, wikiSource, assessment? }
```

Do not add `filename`, `storagePath`, `reason` or `actor` to it, and do not reorder its keys:
`documentId` is the SAME id the caller named (a replacement never mints a second document),
`sourceHash` is the SHA-256 of the stored bytes, `chunks` is the chunk count the body reports,
and `retiredEdges` is the relationships this act retired in the reconciliation's order (`[]` on
most answers). `wikiSource` is the tri-state `updated | not_linked | unchanged`, and
`wikiSourceUpdated` stays beside it as a boolean that is ALWAYS `wikiSource === "updated"` — an
earlier contract named it, and it is not redundant for a client that already branches on it.
`unchanged` is the same-hash no-op alone: it runs no provider, retires nothing and reports the
current stored chunk count.

**`assessment` is OPTIONAL and LAST.** It is present only when the Class II post-commit step
measured something, and its own optional fields keep the absence-means-unknown rule: `status` is
`succeeded` or `failed`, `findingsCreated` is absent when no engine ran (never `0` for a
measurement nobody took), and `error` appears only on the `failed` arm. The same-hash no-op — which
runs neither the assessment nor the classification — and a deployment that configured neither
runtime omit the member entirely, keeping the body byte-identical to the one earlier clients were
built against. Do not make it required, and do not default `findingsCreated` to zero.

**The refusal payload is a domain answer, not an `isError` argument error:**

```text
{ outcome: "refused", documentId, reason, message }        (isError unset)
```

plus `existingDocumentId` on `hash_conflict` ALONE. `reason` is the PUT's machine token — one of
`stack_not_found`, `document_not_found`, `already_superseded`, `extension_mismatch`,
`hash_conflict`, `source_not_updatable`, `invalid_file`, `payload_too_large` or
`provider_unavailable` — and `message` is the PUT's own `detail` sentence for that refusal. Do not
rename `message` to `detail`, do not add `existingDocumentId` to any other refusal, and do not
collapse the argument errors into this shape: a missing, non-string or blank argument is an
`isError: true` result naming the field (`Error: '<field>' must be provided.` / `must be a
string.` / `must not be blank.`). A non-UUID `documentId` answers `document_not_found` before any
query, as `supersede_document` does. An empty `content` string is a valid argument shape whose
refusal is the shared core's `invalid_file` (`Uploaded file is empty`).

**`payload_too_large` is measured over UTF-8 bytes against 25 MiB.** The UI's BFF refuses
uploads above 25 MiB with `payload_too_large`; the MCP tool has no BFF, so it enforces the same cap
itself on the UTF-8 bytes of `content` (`MCP_REPLACE_MAX_BYTES = 25 * 1024 * 1024` in
`packages/llmwiki-kg/ts/src/mcp/replace-document.ts`) and answers `payload_too_large` with the PUT
detail `File exceeds 26214400 byte limit` before any query. Exactly 25 MiB of ASCII and exactly
25 MiB of multibyte UTF-8 both pass the cap and reach the core, because the bound is on bytes and
not on JavaScript string length. The engine's own upload bound for the HTTP route stays 50 MiB;
the MCP cap is additive and the HTTP PUT contract is unchanged.

**`filename` is extension classification only; `reason` and `actor` default to the route's act.**
Omitting `filename` means the `.md` extension (normalised like HTTP, so `.MD` and `.markdown` count
as `.md`); a supplied name is classified the same way and never rewrites the stored filename or
`storage_path`. When `reason` / `actor` are omitted, the reconciliation events record
`source_replaced` / `documents-api`; when supplied, they record the caller's values verbatim, with
`actor` PROVIDED, NOT VERIFIED.

**The tool does NOT auto-compile.** It performs the replacement, re-chunk, re-extract, graph
reconciliation and live wiki corpus update and stops: no page compile and no graph compile runs.
Like the UI, the caller runs `compile_wiki` (wiki MCP) or the compile-kg route afterwards when the
compiled view should follow. No response key reports a compile, and the tool description says so.

**Every exact pin on the shape carries the real values, and none was relaxed.**
`packages/llmwiki-kg/ts/src/mcp/replace-document.test.ts` pins the exact key order and the whole
accepted body, the same-hash no-op body (`wikiSource: "unchanged"`), and the default and
overridden `reason`/`actor` retirement events; `packages/llmwiki-kg/ts/src/mcp/replace-document-class2.test.ts`
pins the Class II body, the exact refusal payloads and the rollback;
`packages/llmwiki-kg/ts/src/mcp/replace-document-refusals.test.ts` pins every argument error, every
domain refusal payload with its stored world unchanged, and the 25 MiB boundary;
`packages/llmwiki-kg/ts/src/routes/documents/replace-core-put-parity.test.ts` pins that the HTTP
PUT body and key order are unchanged; and `packages/api/src/host/mcp-replace-document.test.ts` pins
the one-image union wiring that updates `wiki.source_documents` and answers `updated` with no
auto-compile. The assertions are `toEqual` on the whole payload — no `toMatchObject`,
`objectContaining` or `expect.any()` on these shapes.

## The `compile_kg` payload and refusal contract

`compile_kg` is the MCP face of TWO existing routes and drives each route's OWN exported handler,
so its accepted bodies and refusal tokens are the routes' own rather than a second contract:

- with only `stackId` it mirrors `POST /stacks/:stackId/compile-kg` (`createCompileKgHandler`,
  `packages/llmwiki-kg/ts/src/routes/ingest/compile-kg.ts`) and compiles every live document of
  the Stack sequentially;
- with `documentId` it mirrors `POST /stacks/:stackId/documents/:doc_id/compile`
  (`createCompileHandler`, `packages/llmwiki-kg/ts/src/routes/ingest/compile.ts:762`) and compiles
  that one document.

**Arguments are strict and optional only where the routes support them.** `stackId` is required;
`documentId`, `dryRun` and `mode` are optional. A present `documentId` must be a non-blank
canonical UUID — a non-string, blank or non-UUID value is an `isError` argument error
(`Error: 'documentId' must be a string.` / `Error: 'documentId' must not be blank.` /
`Error: 'documentId' must be a UUID.`), never a route refusal token. A present `dryRun` must be a
JSON boolean — `"false"` as text is an `isError` argument error (`Error: 'dryRun' must be a
boolean.`), never coerced. A present `mode` must be the string `all` or `changed` — a non-string
is an `isError` argument error (`Error: 'mode' must be a string.`), and any other string is
refused with the enum idiom (`Error: 'mode' must be one of all, changed.`).

**`mode` is `changed` (the default) or `all` on BOTH branches.** The KG default moved from `all`
to `changed` (deliberate contract change): absent `mode` behaves as `changed`, the incremental
compile. Explicit `all` is the full compile: it re-extracts every chunk of every live document the
branch compiles and neither reads nor writes the document compile ledger or the L2 chunk extraction
cache (`public.chunk_extractions`). `changed`: an L1-unchanged document
(a ledger row matching its chunk state and version identity) skips description synthesis and
semantic assessment; when its chunks also all have a usable cached raw answer it skips extraction
too (the whole-stack body reports it `skipped` with `reason: "unchanged"`; the `documentId` branch
answers a zero-counter `CompileResultDto`), re-folds the cached answers through the same parse/fold,
still runs consolidation/verdict/audit (cached raw extractions are re-folded and replayed through
consolidation idempotently: rows upsert, the observable snapshot stays unchanged) and leaves its
existing findings persisted. A document with NO L1 ledger hit extracts only chunks missing from L2
(each fresh answer is cached unless it failed or was shape-mangled), runs description synthesis
when requested and semantic assessment as today even when every chunk was replayed from L2 — so a
previously withheld document is assessed again and still withheld on retry — and compiles and
records its ledger row in the compile's commit transaction only when the compile was clean and not
withheld. The mode is never echoed as a key in a response body; the key sets stay the same whatever mode was requested and the additive counters report what the mode did. Over HTTP the whole-stack route answers
`400 invalid_request` in its `{error:{code,message}}` envelope for a value outside `all`/`changed`;
the per-document route appends `?mode=` after `?dry_run=` and answers `422 literal_error` at
`["query","mode"]` (`Input should be 'all' or 'changed'`). The MCP guard runs before either route
call.

**`dryRun` applies ONLY with `documentId`.** The Stack-level route accepts no `dry_run`; only the
per-document route parses it (`parseDryRun`), and `dry_run: true` is the spend brake that returns
the plan and writes nothing. `dryRun: true` without `documentId` is therefore refused with the
MCP-only guard below, reusing the routes' own `invalid_request` token (no new token is minted);
`dryRun: false` without `documentId` is ignored and behaves exactly as absent (the Stack-level
compile).

**The accepted bodies are the answered route's 200 bodies UNMODIFIED, per branch.**

```text
{ stackId, documents, totals }
```

with each `documents` entry in its declared key order:

```text
{ documentId, filename, status, findingsCreated?, edgesRetired?, concepts?, durationMs?, error?, reason? }
```

and `totals`:

```text
{ documents, compiled, skipped, failed, findingsCreated, durationMs, reusedChunks, extractedChunks, skippedDocuments }
```

Do not wrap it in `outcome` or any discriminator, and do not rename or reorder a key: the MCP
result is one text block over the body the route's own `CompileKgResult.parse` validated. The
three additive counters are unconditional integers, present in every mode (`0` in explicit `mode: "all"`
and on an empty Stack): `reusedChunks` counts chunks whose extraction was NOT requested from the
provider (L2 cache hits plus every stored chunk of an L1-skipped unchanged document),
`extractedChunks` counts chunks for which one provider extraction call was made within a compiled
or unchanged-skipped document (retries do not inflate it; a document that failed mid-compile
contributes no tally, so its chunks are not counted), and `skippedDocuments` counts documents
skipped for reason `unchanged` — a named
subset of `totals.skipped`, which stays the total including `no_chunks` and `no_document_row`.
`chunks_read` equals `reusedChunks + extractedChunks` for every compiled or unchanged-skipped
document. `reason` appears only on a `skipped` entry (`no_chunks`, `no_document_row` or
`unchanged`), `error` only on a `failed` entry, and a withheld contradiction on this branch is
NOT a refusal: it is a `status: "failed"` entry carrying its `error` sentence inside this 200
body. `unchanged` appears only on a `mode: "changed"` call (the default, explicit or absent): the document compile ledger matches
the document's `chunks_hash` and version tuple and every chunk has a usable raw answer in
`public.chunk_extractions`, so extraction, description synthesis and semantic assessment are
skipped (zero provider calls), the cached answers are re-folded through the same parse/fold,
consolidation/verdict/audit still run with cached raw extractions re-folded and replayed through
consolidation idempotently (rows upsert; the observable snapshot stays unchanged);
`totals.skipped` counts it and `totals.skippedDocuments` names that subset while `reusedChunks`
covers its chunks and `extractedChunks` stays `0`. A missing or malformed cache row falls back to
extraction and answers `compiled` rather than `unchanged` (synthesis and semantic assessment stay
skipped for an L1-unchanged document). A document with no L1 ledger hit is not `unchanged`: it is
assessed and synthesized as today even when every chunk was replayed from L2, so a previously
withheld document is assessed again and still withheld on retry. On the `documentId`
branch an unchanged `mode: "changed"` compile answers a `CompileResultDto` with
`reused_chunks = chunks_read`, `extracted_chunks = 0`, zero extraction counters
(`chunks_read` = stored chunk count, `extraction_pending: false`,
`contradiction_assessment: "not-assessed"`, `contradiction_reason: null`).

The version tuple's `prompt_version` hashes the prompt/schema identities plus the chunk metadata
framing template (`PROMPT_CHUNK_METADATA_TEMPLATE`) and the resolved generation knobs — effective
max tokens, sampling temperature, reasoning effort and the resolved OpenRouter provider block —
so changing any of them invalidates the ledger row and every L2 row. The extraction prompt
carries no `chunk_index`, so identical chunk bytes at any position share one `prompt_version` and
re-folded cached answers are attributed to the current chunk index.

With `documentId` and `dryRun` absent or `false` the body is `CompileResultDto`, fifteen keys in
this declared order:

```text
{ document_id, chunks_read, entities_extracted, entities_in_stack, relationships_extracted, relationships_written, relationships_in_stack, descriptions_synthesized, extraction_pending, contradiction_assessment, contradiction_findings, contradiction_reason, contradiction_detail, reused_chunks, extracted_chunks }
```

The last two are the same additive integers the Stack-level `totals` report: `reused_chunks` is
`0` and `extracted_chunks` equals `chunks_read` in `mode: "all"`; in `mode: "changed"` they come
from the chunk extraction seam's own reuse/extraction tally, and `chunks_read` equals their sum.

With `documentId` and `dryRun: true` the body is `CompilePlan`, six keys in this declared order
and snake_case spelling:

```text
{ dry_run, planned_chunks, planned_chat_requests, cap, would_refuse, reused_chunks }
```

`dry_run` is the literal `true` (never `false`), `cap` is the bound in force, and `would_refuse`
is the spend brake's own answer, so a plan is never mistaken for a compile result (it carries no
`chunks_read` and no compile-result counters; `reused_chunks` is a reuse counter, not a compile
counter). `planned_chunks` and `planned_chat_requests` count the chunks that would be sent to the
extraction provider: every stored chunk in `mode: "all"`; in `mode: "changed"` the L2 cache
misses found by the read-only preflight for every chunk, including a document the L1 ledger marks
unchanged — an all-warm unchanged document therefore plans `0`, while missing or corrupt L2 rows
plan their misses and are still bounded by the brake. `reused_chunks` counts the chunks that
preflight finds warm in L2 (`0` in `mode: "all"`). `would_refuse` is computed on the planned
cache-miss chat requests, so a fully cached document never answers `would_refuse: true`. In `mode: "changed"` the spend brake bounds those cache-miss
extraction requests; a dry run is never refused for cost (an over-cap plan answers 200 with
`would_refuse: true`), writes nothing (no ledger row, no cache row) and calls no provider. `mode`
is a request selector and is never a key in any of these bodies: `CompileKgResultDto`,
`CompileResultDto` and `CompilePlan` keep the same key sets whatever mode was requested; the
mode changes what the additive counters and the plan's planned/reused numbers report, never the
key sets.

**A route refusal is a domain answer, not an `isError` argument error.** Three shapes coexist and
none is collapsed into another:

- a tokenised `{error:{code,message}}` route envelope on the Stack-level branch becomes

  ```text
  { outcome: "refused", reason, message }        (isError unset)
  ```

  keys in that exact order. `reason` is the route envelope's own `error.code` token — one of
  `invalid_request`, `unknown_stack`, `stack_inactive`, `stack_lookup_failed`, `busy`,
  `provider_unavailable` or `internal_error` — and `message` is that envelope's own `error.message`
  sentence verbatim. Do not add `documentId`, `stackId` or any other key to this Stack-level
  payload, and do not rename `message` to `detail`;
- a tokenised refusal on the `documentId` branch carries `documentId` after `outcome`:

  ```text
  { outcome: "refused", documentId, reason, message }        (isError unset)
  ```

  keys in that exact order. The route's `409 busy` envelope
  (`{error:{code:"busy",message}}`) becomes this payload with `reason: "busy"` and the route's
  own message sentence unchanged (`another compile is in progress`), and the `409` withheld refusal
  (`{code:"compile_withheld_by_contradiction",message,pending}`) becomes

  ```text
  { outcome: "refused", documentId, reason: "compile_withheld_by_contradiction", message, pending }
  ```

  keys in that exact order, keeping the route's `pending` object WHOLE — `tokens`, `findingIds`
  and `nextStep` travel unchanged and unreduced. Do not flatten `pending`, drop `findingIds`, or
  move the token out of the payload: an open block is answered by its `res_` token;
- a tokenless `{detail}` body (404 unknown document, 409 no stored chunks, 409 verdict, 413 over
  cap, 500 cap defect) becomes `errorResult("Error: " + <detail sentence>)` — `isError: true`,
  preserving the HTTP sentence verbatim and inventing no new token. A non-string `detail` (the 422
  validation array) becomes `errorResult("Error: " + JSON.stringify(body))`, and a plain-text body
  becomes `errorResult("Error: " + body)`. That serialization is the mapping's one decision for a
  body with no sentence, pinned by `packages/llmwiki-kg/ts/src/mcp/compile-kg-mapping.test.ts`;
- argument errors — a missing, non-string or blank `stackId`; a non-string, blank or non-UUID
  `documentId`; a non-boolean `dryRun` — are `errorResult` results with the established sentences
  (`Error: 'stackId' must be provided.` / `must be a string.` / `must not be blank.`;
  `Error: 'documentId' must be a string.` / `must not be blank.` / `must be a UUID.`;
  `Error: 'dryRun' must be a boolean.`). A non-blank `stackId` that is not a UUID is NOT an argument
  error: it is forwarded to the route (Stack-level: tokenised `invalid_request` refused payload;
  document branch: the route's 422 validation envelope mapped to an `errorResult`).

**The MCP-only `dryRun`-without-`documentId` guard.** Because no Stack-level dry run exists, the
combination is refused before any route call with the routes' own `invalid_request` token:

```text
{ outcome: "refused", reason: "invalid_request", message: "`dryRun` requires `documentId`: the Stack-level compile-kg route has no dry run, so only the per-document compile route can plan one." }        (isError unset)
```

**It is KG-only.** The tool compiles the Stack's knowledge graph and never compiles the wiki
(that is `compile_wiki`); it calls the configured extraction provider for every live document the
whole-Stack branch compiles (or for the named document on the `documentId` branch), a `dryRun`
plan calls none, and a refused call writes nothing.

**Every exact pin on the shape carries the real values, and none was relaxed.**
`packages/llmwiki-kg/ts/src/routes/ingest/compile-kg-mcp-parity.test.ts` pins that the Stack-level
MCP accepted body equals the HTTP route's 200 body with only `durationMs` normalized, and that a
withheld contradiction stays a successful body;
`packages/llmwiki-kg/ts/src/routes/ingest/compile-kg-mcp-document-parity.test.ts` pins that
`compile_kg({stackId, documentId})` equals the HTTP per-document 200 `CompileResultDto` body,
`dryRun: true` equals the HTTP `?dry_run=true` `CompilePlan`, the withheld payload keeps `pending`
whole, `busy` carries `documentId`, and the tokenless 404/409/413/422 bodies map to `errorResult`;
`packages/llmwiki-kg/ts/src/mcp/compile-kg-refusals.test.ts` pins the argument errors, the refused
payloads for `invalid_request`, `unknown_stack`, `stack_inactive`, `busy`,
`provider_unavailable` and the `dryRun`-without-`documentId` guard, and that each refused call
leaves the stored world unchanged;
`packages/llmwiki-kg/ts/src/mcp/compile-kg-mapping.test.ts` pins the tokenless `{detail}`,
non-string detail and non-JSON mapping; `packages/llmwiki-kg/ts/src/mcp/compile-kg-mode.test.ts`
pins the mode guards, the mode parity with HTTP on both branches, the changed default for an absent
mode and that no response body echoes `mode`;
`packages/llmwiki-kg/ts/src/routes/ingest/compile-mode-default.test.ts` pins that a warm unchanged
document costs zero extraction calls under the default on both routes and over MCP, that explicit
`mode:"all"` re-extracts everything, that a default dry run plans L2 misses only, and that a cold
compile is identical under the default and explicit `all`; `packages/llmwiki-kg/ts/src/routes/ingest/compile-counts-plan.test.ts`
pins the additive counters (`reusedChunks`, `extractedChunks`, `skippedDocuments`,
`reused_chunks`, `extracted_chunks`) and the changed-mode `CompilePlan` and spend brake;
`packages/llmwiki-kg/ts/src/mcp/compile-kg-probes.test.ts` pins the empty-Stack totals and the
changed-mode MCP/HTTP parity including the new totals keys; `packages/llmwiki-kg/ts/src/mcp/compile-kg-mode-forwarding.test.ts`
pins that the adapter forwards `mode` in the route query on both branches; and
`packages/llmwiki-kg/ts/src/mcp/compile-kg.test.ts` pins the schema (including the `mode` enum and
description) and description. The assertions are `toEqual` on the whole payload — no
`toMatchObject`, `objectContaining` or `expect.any()` on these shapes.

## The `compile_wiki` payload and mode contract

`compile_wiki` is the MCP face of `POST /api/compile`: it runs the wiki compile through
`compileAndReport` (`packages/wiki/src/mcp/tools.ts`) with the per-request Stack environment and
returns the `CompileResult` JSON unmodified. The HTTP twin and its query settlement are documented
in `docs/ingest-api-contract.md` §5.2.

**Arguments: `stackId` is required, `mode` is an optional `changed` | `all` enum (default
`changed`).** The enum comes from the wiki-owned `COMPILE_MODES` (`@repo/wiki/utils-types`), so the
wiki surface validates its own vocabulary and never imports the knowledge graph's. The schema is a
zod enum registered with the MCP SDK, so a value outside it is refused by the SDK before the handler
runs: `isError: true` carrying `MCP error -32602: Input validation error: Invalid arguments for tool
compile_wiki: Invalid option: expected one of "changed"|"all" at mode` — no compile, no lock, no
state write, no provider call. `changed` (the default) is the source-level incremental compile: only
new, changed and deleted sources are processed, unchanged sources are skipped and the run exits
early when nothing changed. `all` is the forced full compile: every source is treated as changed,
re-extracted and re-rendered, bypassing the extraction snapshot cache; `augmentWithAffectedSources`
and the changed-mode early exit are unchanged.

**An omitted `mode` forwards NO `mode` key.** The tool hands `compileAndReport` the same options
object it always did (`{ env }`), and the compiler resolves its own `changed` default. An explicit
`mode` is forwarded verbatim.

**The response echoes the resolved mode as an ADDITIVE `mode` key — the deliberate divergence from
`compile_kg`.** The KG contract never echoes `mode` in any response body (`compile_kg` keeps the same
key sets whatever mode was requested). The wiki does: `CompileResult` carries `mode` as the mode the
run RESOLVED to (`"changed"` or `"all"`, filled on every result including early exits, lock-busy
and recompile refusals), and both `compile_wiki` and `POST /api/compile` spread that result
unmodified. Do not drop the key to "match KG", and do not add it to the KG bodies: the two
dimensions settled this difference on purpose (S3). The rest of the payload is the `CompileResult`
keys the tool has always returned:

```text
{ compiled, skipped, deleted, concepts, pages, errors, mode }
```

plus `busy: true` on a lock-busy result (still a JSON payload, not an `isError`; HTTP answers 409 for
the same outcome) and `orphanedPages` only when the run removed pages. `mode` is never omitted and
never `null`.

**Pins.** `test/mcp/compile-wiki-mode.test.ts` pins the `tools/list` schema and description, the
omitted-vs-explicit forwarding, and the SDK `-32602` refusal through a real client;
`test/mcp/tools-list-requires-stack.test.ts` pins the required `stackId` and the shared description
phrases; `test/compiler/compile-mode.test.ts` and `test/compiler/compile-mode-probes.test.ts` pin the
compiler's `changed`/`all` behaviour and resolved `mode`;
`packages/api/src/host/api-compile-mode.test.ts` pins the HTTP query settlement; and
`packages/api/src/host/compile-dimension-report.test.ts` pins the `POST /api/compile` 200 key set
including `mode`.

## The `compile_job_create` payload and refusal contract

`compile_job_create` is the MCP face of `POST /api/compile/jobs`: it creates the Stack's
recompile-all compile job (the five ordered steps `wiki`, `kg`, `lintKg`, `lintCorpus`, `prose`)
through the host's `acceptCompileJob` seam and returns the route's bare `CompileJobAccepted`
body — `{jobId, kind, stackId, status, mode, createdAt, steps}` — never wrapped in an envelope.
It is a WRITE tool, and deliberately not an `async` parameter on `compile_wiki` or `compile_kg`:
those stay synchronous for wiki-only, kg-only and single-document compiles, which are not this
job model.

**Arguments: `stackId` is required, `mode` is an optional `changed` | `all` enum (default
`changed`).** The enum comes from the wiki-owned `COMPILE_MODES` (`@repo/wiki/utils-types`), so a
value outside it is refused by the SDK before the handler runs with the same `-32602` input
validation error `compile_wiki` answers, and no port call or job row happens. An omitted `mode`
forwards NO `mode` key to the port, leaving the acceptance seam to persist its `changed` default
and echo `mode: "changed"` in the accepted body; explicit `all` persists and echoes `all`.

**Domain refusals are the JSON payload `{ outcome: "refused", reason, message }` with `isError`
unset**, carried in the wiki `jsonResult` envelope (text JSON plus `structuredContent.result`):
`reason` is the seam's own token — `busy` when another compile holds the Stack compile lock (no
job row is created) or `jobs_unavailable` when the host has no compile-job store or runner (no
port injected, or an unwired host). The `jobs_unavailable` message is the single
`COMPILE_JOBS_UNAVAILABLE_MESSAGE` declaration in
`packages/wiki/src/services/compile-jobs/messages.ts`, shared with the HTTP `503` bytes.
An unknown or malformed `stackId` is not a domain refusal: the shared `withRequestEnv` tenant
check answers the plain-text `isError: true` refusal naming the Stack, before the port is called.
Guard order mirrors the route — unwired/absent port, then Stack, then the seam lock. The tool is
always registered so `tools/list` stays static; only its answer changes when unwired.

**Pins.** `test/mcp/compile-job-create-surface.test.ts` pins the `tools/list` description and
schema; `test/mcp/compile-job-create.test.ts` pins the accepted/refused envelopes and malformed
Stack refusal; `test/mcp/compile-job-create-store.test.ts` pins the unknown Stack refusal, the
absent-port refusal leaving the store unchanged and the SDK `-32602` invalid-mode refusal through
a real client; `packages/api/src/host/compile-jobs/compile-job-mcp-port.test.ts` pins the port
over the real seam (exact accepted body, changed default and explicit `all`, detached runner
launch and lock release, busy and unavailable refusals creating no row, union forwarding and
file-mode port absence).

## A refuted finding names its retired edges, and a refusal never closes a block

`list_contradictions` and its HTTP twin `GET /stacks/:stackId/contradictions` serve the finding DTO
with three keys APPENDED after `lastSeenAt`: `documentId`, `affectedRelationshipIds` and
`refutedRelationshipIds`. Do not reorder them, do not drop them when empty, and do not re-derive
them per reader: one store read (`readContradictionFindings` in
`core/lint/contradiction-store.ts`) produces all three, and the two arrays are derived by ONE
statement per read call — never one query per finding.

`documentId` is the persisted `kg_contradiction_findings.document_id` verbatim — a string or `null`.
`null` means the write carried NO provenance, and it is never `""` and never an omitted key. Do not
"helpfully" fall back to `""` or to the first affected document: no provenance is a real state the
assessment can be in.

The two arrays carry two different questions and must not be collapsed. `affectedRelationshipIds` is
EVERY relationship side the finding names (`kg_contradiction_affected_rows` where
`row_kind = 'relationship'`, with NO retired filter); `refutedRelationshipIds` is the subset of
those whose `ontology_relationships.retired_at` is not null. Both are sorted by code unit and are
`[]` when none — `[]` means "none", never "not measured", which is why the key is present on every
row rather than omitted. A consumer offering which side to refute reads `affectedRelationshipIds`;
one showing what was retired reads `refutedRelationshipIds`.

`resolve_contradiction` and `POST /stacks/:stackId/contradictions/:findingId/resolve` accept
`{ status, reason?, actor?, refutedBy? }`. `reason` and `actor` are REQUIRED non-blank ONLY when
`status` is `refuted`; for the other six statuses they stay optional and ignored, and that asymmetry
is deliberate — the log is the only place they live. A missing or blank one when `refuted` is a
refusal that changes nothing: over MCP an `isError` argument error (`Error: '<field>' must be
provided.` / `must be a string.` / `must not be blank.`), over HTTP the route's `422` validation
envelope on `["body", "reason"]` or `["body", "actor"]`.

A refusal is never a partial write, and its HTTP status follows what the refusal depends on. `404`
`stack_not_found` and `finding_not_found`; `409` `already_resolved` and `no_refutable_claim` (a
`refuted` verdict on a finding whose affected rows name zero relationship sides — a refutation with
no retired edge cannot stand); `422` body shape (unknown `status`, a missing or blank `reason` or
`actor` when `refuted`, a `refutedBy` that is not an array of strings) and the two domain refusals
decided against the row's sides (`not_an_affected_relationship`, `refuted_by_required`). The split
is deliberate: row-dependent argument refusals answer `422`, state refusals answer `409`. Over HTTP the body
stays the router's `{detail: message}` envelope and the message contains the code verbatim; over MCP
a domain refusal is a payload with `isError` unset and `reason` equal to the code, while an argument
error is an `isError` `errorResult`.

The resolve answer is `{ outcome, findingId, status, reason, resolvedAt, message,
refutedRelationshipIds, refutedSourceDocumentIds }`: the seven existing keys keep their names and
order and `refutedSourceDocumentIds` is LAST on EVERY answer — `refutedRelationshipIds` keeps the
stored finding's derived retired subset when a row exists and `[]` when no row carries the id (do not
make it conditional on a recorded verdict: a refusal about a row that exists carries that row's
retired subset too), while `refutedSourceDocumentIds` names the source documents that backed the
refuted claims on a recorded verdict. For a KG finding it is the deduplicated, code-unit-sorted
`document_id` set of the OPEN `relationship_source_documents` rows of the finding's own
`refutedRelationshipIds`, scoped to the Stack by both `support.stack_id` and `document.stack_id`;
for a prose finding it is `[prose.documentId]` when non-null and `[]` otherwise. The refusal
builders carry `[]`: a call that recorded nothing named no source document. `[]` means "none",
never "not measured" — the key is always present and has no unknown state.

Refuting a claim NEVER closes an open `HIGH` block. The `refuted` act does not call
`projectResolution` and never writes `kg_contradiction_blocks`: an open block on the same finding
stays open — and its rows stay withheld — until someone answers it through
`resolve_contradiction_block`. The historical evidence of a refutation is the event log (`EdgeRetired`
plus one `ResolutionRecorded` with decision `rejected`) and the finding's own `status`/`resolved_at`.

**The `prose` key is appended LAST and only when non-null.** A prose finding adds one more key after
`refutedRelationshipIds`: `prose`, an object whose six fields are all optional — `documentId`, `page`,
`line`, `claim`, `citation` and `fragment`. Do not move it among the 21 keys above and do not emit it
on a KG finding: the key is ABSENT whenever the stored `prose` jsonb is null, which is every KG row,
so their payload stays byte-identical in the order pinned above. The server validates the stored jsonb
on read and keeps only those six known, well-typed fields; a stored value that is not an object, or
that keeps none of them, drops the key rather than failing the read. `documentId` is a string or
`null` (the `stack_documents` row the cited source resolved to, `null` when it did not).

**A prose finding is the one exception to the refuted rule above.** The prose shape is
`rule: "prose-contradiction"`, `class: "prose"`, `tier: "provider-judgement"`,
`classification: "contradicted"`, `threat: "MEDIUM"` and `severityBand: "moderate"`, and it names
no `ontology_relationships` row (`affectedRelationshipIds: []`). `refuted` on a prose finding records
`status: "refuted"` and `resolved_at` and NOTHING else: it appends no `ResolutionRecorded` event and
retires no `EdgeRetired` edge, and `reason`/`actor` are verified in the request body only and never
persisted for prose. `refutedBy` does not apply to prose (a non-empty one is refused `422
not_an_affected_relationship`) and the 409 `no_refutable_claim` does not apply to a prose finding.
The `auto_retired` sweep never retires a prose finding: it considers only a reported finding whose
affected rows are exactly two relationship rows, and a prose finding carries none. The resolve answer
keeps its eight keys for every finding, prose included; a prose refutation answers
`[prose.documentId]` in `refutedSourceDocumentIds` when non-null and `[]` otherwise.
