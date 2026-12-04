# Fenced blocks: the decided design, and phase 1's boundary

This file records a **CLOSED** design conversation. It is not a proposal, not an
invitation to improve the design, and not a place to design a later phase. What is
written here was decided; phase 1 implements capture only, and every sentence below
that reaches past phase 1 exists so a later reader cannot silently re-decide it.

## The two literals a future reader cannot reconstruct

```
'the text that reaches a model contains no blocks', NOT 'the text contains no blocks'
'a token that is stripped is registered; a token that is resolved is resolved by key
 and by stack'
```

The first distinction is the whole design: the *model's* text is the text that has had
blocks removed. "The text" — the body stored, the body rendered, the body a human
reads — keeps them. A change that empties the stored or rendered body because the model
should not see a block is a change to the wrong text.

The second sentence is the rule that makes the first safe. Stripping is not a loss: it
is a registration. A stripped token is registered so that something can resolve it
later, and resolution is answered by key (which block) **and** by stack (whose block) —
never by position alone, never by a global namespace shared across tenants.

## The three legs

```
THE THREE LEGS, none of which depends on someone remembering:
  TWO TEXTS — the model's text contains no blocks; the rendered text keeps them
  ATTRIBUTION OF EVERY DISCARD — a measured zero, never an absent field;
    reasons kept SEPARATE and never summed
  INHERITED LIFECYCLE — blocks die with their source, in the same transaction as its pages
```

None of the three is a convention that a reviewer has to recall. Each is a structural
property: two texts means the pipeline holds the block-bearing text and the
block-free text as different values, not as the same value at different times.
Attribution means every discard is *counted* — a zero is measured and stored, so "no
blocks were discarded here" and "nobody recorded whether anything was discarded" are
different answers. Summing the reasons would destroy exactly that difference, so the
reasons are kept separate and are never added together. Inherited lifecycle means a
block is not garbage-collected by a background sweep that might never run: it dies with
its source, inside the same transaction that removes that source's pages.

## The five identity pins

These are the contract for the key. A later change that breaks one of them is a
different design, not an optimization.

```
THE FIVE IDENTITY PINS (the contract for the key):
  1 recompiling an unchanged document twice → the key set is IDENTICAL
  2 deleting one of two identical blocks → the survivor KEEPS its key, removal recorded
  3 inserting a DIFFERENT block above → no key below changes
  4 inserting an IDENTICAL block → a new key at max+1, no live key changes
  5 one content_hash with two live occurrences → two keys, each pointing at its position
```
**The key contract of phase 1 has NO CONSUMER until phase 2** -- nothing reads an occurrence, a kind or a removal record yet -- so a regression in occurrence assignment would be **silent in production**. The property pins are the only protection there is, which is why the pins are the deliverable and the passing tests are not.

Pin 1 is recompile stability. Pin 2 is the one that separates identity from counting: a
keyed identity that renumbers when a neighbour disappears is an offset, not a key. Pin 3
is the same property against an insertion: nothing below moves. Pin 4 states the
consequence of having identical content twice — the second one is a *new* key, because
identity includes which occurrence it is. Pin 5 states the same fact as a rule about the
data: one content hash with two live occurrences yields two keys, each naming its own
position, and neither collides with the other.

## The key

The key is `(stack, source, content_hash, occurrence)`.

- **stack** — whose block. Two stacks holding byte-identical blocks hold two blocks.
- **source** — which document stated it. Identity starts at the source, not at a page.
- **content_hash** — which bytes. The block's own text, hashed.
- **occurrence** — which occurrence of those bytes within that source.

The **page is an ATTRIBUTE of the block, NOT part of its identity**. A block that moves
between pages **keeps its key**. This follows from the key: nothing in it names a page,
so a later compile that reproduces the same source block on a different page changes an
attribute and leaves identity untouched. A page-keyed design would mint a new identity
every time the compiler changed its mind about which page a snippet belongs on, and
pins 1 to 5 could not hold.

**Occurrence is stored, monotonic, max+1, and a LIVE occurrence is reused on recompile
while a hole is never refilled.** Stored, because it is part of the key and must survive
a restart. Monotonic and max+1, because a new identical block takes the next number
above the highest one that source has ever used. A live occurrence is *reused* on
recompile, which is what makes pin 1 true across runs. A hole is *never* refilled: when
occurrence 2 of three goes away, occurrence 3 stays 3, which is what makes pin 2 true —
the survivor keeps its key, and the removal is recorded rather than absorbed by
renumbering.

**The limit:** the rule decides only while the context distinguishes which occurrence went;
three identical blocks separated by IDENTICAL text make deleting the middle one byte-identical
to truncating the last, so the planner produces whichever of the two its input allows.

## The two migration costs, paid once and named here

Both are consequences of blocks existing at all, and both are recorded so nobody
discovers them in production.

**(a) The model text changes, and stored vectors silently do not care.** Removing blocks
from the text that reaches a model changes the text that was embedded. Every stored
vector produced from a text that still contained blocks is now a vector of text nobody
sends. **Nothing fails**: cosine search keeps answering, the answers simply describe
bytes the model no longer sees. The cost is not an error, it is a quiet mismatch, so the
migration must **version-stamp and exclude** — stamp the embedding inputs with the
version of the text contract that produced them, exclude every vector whose stamp
predates the change, and **publish the count** of excluded vectors. A count is the only
evidence that the exclusion happened at all.

**(b) Reads read the FILE and trim, so the artifact needs the read path or a fence-aware
trim.** Today's readers take the markdown file and trim the body before using it
(`packages/wiki/src/pages/read.ts:131` — `const trimmedBody = body.trim();`;
`packages/wiki/src/dimensions/wiki/page-registry-source.ts:230` —
`body: (page.body ?? "").trim()`). A block whose fence sits at the first or the last
byte of the body is exactly what a blanket trim damages. So the artifact cannot be
assumed to survive a round trip through the naive read path: either the read path learns
to serve the stored artifact, or the trim becomes fence-aware. This is a cost of the
design that is paid deliberately, not a bug to be discovered later.

## The ordering

**Capture on the source markdown, invalidation before cosmetics, KG last.**

- *Capture on the source markdown* — capture reads the text where the bytes still exist.
  This is **not** an ordering claim about the chunker: the chunker never receives source
  markdown at all (see "REFUTED" below), so "before the chunker" is not what places the
  seam and must not be used as its justification. Every text derived from the source — a
  page body, a chunk, a prompt — has already been rewritten by a model or a splitter.
- *Invalidation before cosmetics* — the embedding invalidation above is a correctness
  step and lands before any presentation work; a pretty rendering on top of vectors of
  text nobody sends is cosmetics over a lie.
- *KG last* — the knowledge-graph side consumes the same sources but is not the subject
  of this design; it moves after the wiki path is correct.

## Where the retraction coupling lands

The retraction work lives on the branch `feat/retraction-deletes-its-pages`, **not on
this base**. Blocks-as-rows makes that lifecycle transactional: a block row hanging off
its source row dies in the same transaction as the pages that source owned, so there is
no window where a source is gone and its blocks are not, and no sweep that has to
remember them. **Phase 1 must not assume that branch is merged.** Phase 1 builds the row
and its key; the transactional coupling is what the two branches make possible together,
and phase 1's own guarantees must hold with that branch absent.

## The measurement: what the chunker does to these bytes

Every citation below is from `packages/wiki/src/utils/retrieval.ts` as read on this
branch, in `splitIntoChunks` (`:37`) and its helpers.

1. **The per-paragraph trim.** `extractParagraphs` maps every paragraph through
   `p.trim()` (`:89`). Leading and trailing whitespace inside a fence region is gone
   before anything else looks at it.
2. **The interior blank-line collapse.** The same function splits the body on
   `/\n{2,}/` (`:88`) and drops empty pieces (`:90`). A blank line *inside* a fenced
   block — the normal separator between two code paragraphs — is a paragraph boundary to
   this chunker: the block is cut in two at that line, and the pieces are later rejoined
   with exactly `\n\n` (`:56`) or emitted as separate chunks. The fence is no longer one
   thing, and a chunk can hold an opened fence that nothing closes.
3. **Newlines turned into spaces.** `splitOversizedParagraph` splits an over-long
   paragraph on `/(?<=[.!?])\s+/` (`:101`) and rebuilds sentences with a single space,
   `${buffer} ${sentence}` (`:110`), trimming each piece (`:107`, `:114`). A multi-line
   block whose lines end in `.`, `!` or `?` has its line breaks replaced by spaces: the
   indentation and the line structure that *are* the block are destroyed, and the content
   survives as prose.
4. **The mid-fence hard cut.** `hardCut` slices at fixed offsets,
   `text.slice(start, start + CHUNK_MAX_CHARS)` (`:123`), applied to every piece
   (`:115`). A block longer than the cap is cut at an arbitrary byte, mid-fence and
   mid-line, with no fence awareness at all.
5. **The trailing-fragment merge** (for completeness, since it moves fence bytes too):
   `mergeTrailingFragment` glues a too-small trailing chunk onto its predecessor with
   `\n\n` (`:73`–`:82`, the `merged.push` at `:81`), so a short block at the end of a
   body can stop being a chunk of its own.

The consequence is one sentence: **after it, the bytes are already lost.** No
reconstruction downstream can distinguish a line break the chunker replaced with a space
from a space the author wrote, so an artifact produced from a chunk could never be
byte-identical to the source.

That measurement is what pin A states, and **pin A's name is
"A NECESSITY — the chunker destroys these bytes"**, not "capture precedes the chunker".
The ordering reading proved nothing once the refutation below landed: the chunker does not
see source markdown, so "before it" is trivially true. The necessity reading proves the
thing that matters: run the same source bytes through `splitIntoChunks` and assert its
output differs from the captured block — the interior blank line collapsed, the newlines
turned into spaces, the fence cut mid-line. Each pin A case asserts both sides: the
extracted block byte-identical to the source slice, and the chunker's own output differing
from it.

## REFUTED: "capture before the chunker" is not why the seam sits where it does

This section exists so no future reader re-derives "before the chunker" as the reason for
the capture point. The claim is refuted by measurement, not by preference.

**The chunker never receives source markdown.** All five call sites of `splitIntoChunks`
(`packages/wiki/src/utils/retrieval.ts:37`) consume a **page body**:
`packages/wiki/src/utils/embeddings-chunks.ts:48`,
`packages/wiki/src/utils/embeddings-collect.ts:135`,
`packages/wiki/src/utils/page-registry.ts:322`,
`packages/wiki/src/dimensions/wiki/page-registry-source.ts:419`,
`packages/wiki/src/utils/embeddings-load.ts:825`.

**And a page body is model output, not a copy of the source.** The write path is
`packages/wiki/src/compiler/review-pipeline.ts:68` → `liveWrite.body` →
`packages/wiki/src/compiler/page-renderer.ts:121-127` `callClaude`, prompted with
`entry.combinedContent` (`:119`); the prose the model returns is what
`packages/wiki/src/dimensions/wiki/page-store.ts:426` (`upsertStoredPage`, column write
`:440`) stores in `wiki.pages.body` (`packages/wiki/src/dimensions/wiki/schema.sql:96`, a
separate authored value, not a copied one).

**Source content reaches the MODEL, not the chunker**: through
`buildBudgetedCombinedContent` (`packages/wiki/src/compiler/extraction-merge.ts:149`),
which builds `entry.combinedContent` for the page-rendering prompt.

**Where each call site gets its bytes from:** TWO read file bytes UNTRIMMED —
`packages/wiki/src/utils/page-registry.ts:302-317` (`buildEntryFromContent` over
`readConfinedPage`) and `packages/wiki/src/utils/embeddings-pages.ts:70-83`
(`readConfinedPageRecord`) — and one reads the DB body ALREADY TRIMMED,
`packages/wiki/src/dimensions/wiki/page-registry-source.ts:230`
(`body: (page.body ?? "").trim()`).

**Conclusion.** A source fence does not deterministically reach any text the chunker
sees, so the capture point **cannot** be placed by inserting a step into the page
pipeline: there is no stage there whose input is guaranteed to contain the source bytes.
The seam has to be where the source bytes exist.

## The decided seam: capture on the source markdown

Capture happens on the SOURCE markdown, inside the ingest transaction that decides the
source row:

`packages/wiki/src/services/ingest/document.ts:76` `buildDocument` (returns at `:96`) →
`packages/wiki/src/dimensions/wiki/source-documents-store.ts` `saveSourceDocument`
(joins the caller's transaction, inserts the row for a changed source) →
`wiki.source_documents.content` (`packages/wiki/src/dimensions/wiki/schema.sql:291`),
written intact.

That site is upstream of both chunkers **by construction**: the stored source body is the
text both chunkers' inputs are derived from, so nothing has altered it yet. Capture stores
the bytes and changes no text — the document written is the document written today.

**Capture is not a side effect of the write.** An ingest of bytes the source row already
holds writes no source text, and it still runs capture in that same transaction when the
row's capture marker is `null` — see "The historical absence is attributed" below, where
the marker is the license. A stamped marker is never re-captured: those bytes were
measured, and an unchanged re-ingest has nothing new to measure.

**Phase 1 captures at ONE site.** The second chunker,
`packages/llmwiki-kg/ts/src/core/chunking.ts` (`splitText`, `:262`), is **not hooked**: a
second capture site would create a second owner of the same rows for one source, with two
lifecycles to keep in step and two places to get the occurrence rule right. Its own
mechanics also work against capture — token overlap (`DEFAULT_CHUNK_OVERLAP = 200`, `:26`)
presents one block twice, and `postprocessChunks` (`:241`) trims every chunk (`:244`) — but
ownership is the reason that binds: one source, one owner of its blocks.

Path A (`splitIntoChunks`) is untouched and remains downstream. It receives exactly the
page bodies it receives today.

## The cascade is inert on this base

The block row's foreign key `(stack_id, source_identity)` → `wiki.source_documents` with
`on delete cascade` is the right shape, and it fires **nothing** on this base: sources are
never deleted here. Retraction only sets `retracted_at`
(`packages/wiki/src/dimensions/wiki/schema.sql:313`) from
`packages/api/src/host/api-retraction.ts:247` and
`packages/api/src/host/api-source-retraction.ts:301`, and a source row disappears only
through the `stacks` cascade. So the block cascade becomes a real lifecycle guarantee once
`feat/retraction-deletes-its-pages` lands, and **phase 1 does not assume that branch is
merged**: phase 1's own guarantees hold with only the stack-level cascade live.

## The recognition contract

These rules are the contract. `packages/wiki/src/utils/fenced-blocks.ts` implements them
and `packages/wiki/src/utils/fenced-blocks.test.ts` pins them.

- **Opening fence**: at a line start, up to 3 leading spaces, then at least 3 identical
  backtick or tilde characters, then an optional info string to end of line.
- **Closing fence**: at a line start, up to 3 leading spaces, the same fence character, a
  run at least as long as the opening run, followed only by whitespace.
- **The captured block bytes** are the exact source slice from the first fence character of
  the opening line through the last fence character of the closing line, inclusive. No
  trailing newline is added and nothing is trimmed.
- **An unclosed fence is not a block.** Phase 1 records nothing for it, and scanning
  resumes on the next line so one unterminated fence cannot hide the blocks that follow.
- **`position` is a UTF-16 code-unit index** (a character index) of the opening fence's
  first character within the body string — **not a byte index**. A document with an astral
  character above the fence shifts every byte offset but not this one.
- **`contentHash` is lowercase sha256 hex over the block bytes**, the full 64 characters.
  It is computed with `node:crypto` directly: the repository's existing helper,
  `hashChunkText` (`packages/wiki/src/utils/retrieval.ts:25`), truncates its digest to 16
  hex characters, which is fine for change detection in one chunk table and wrong for a
  value that is part of a durable key.
- **Out of scope, nothing recorded**: inline code spans, 4-space indented code blocks, and
  fences inside HTML. The HTML case is an over-approximation on purpose — a line at indent
  ≤ 3 that opens an HTML block suppresses capture until the next blank line, which is
  CommonMark's own terminator for the block-level container types and, for the
  tag-delimited ones, can only ever suppress a capture CommonMark also would not treat as
  code.

## The tables phase 1 creates

`wiki.fenced_blocks` is the capture artifact, so T3 has a contract. Its columns are
`id uuid` (a surrogate primary key — the identity is the unique constraint below, not this
one), `stack_id uuid`, `source_identity text`, `content_hash text`, `occurrence integer`,
`position integer`, `block text`, and `created_at` / `updated_at timestamptz` for when the
row was written and last rewritten. Two of them classify the block, added by
`packages/wiki/src/dimensions/wiki/migration_wiki_fenced_blocks_classification.sql`. `kind text not null
default 'code'` says what the block IS, from a closed set of two that `valid_block_kind`
refuses to contradict (`kind in ('code', 'diagram')`): `'diagram'` for a `mermaid` fence
and `'code'` for everything else — which is also the default, because every row the table
already held was captured as code. `lang text` is the fence's language tag **exactly as
the opening line wrote it**, and it is **nullable with no default on purpose**: the
recognition contract above makes the info string optional, so a fence that carries no tag
has no language, and NULL is how that absence is recorded — a default of `''` would spell
it with a zero-length tag no reader could tell from a fence whose tag really was empty.
The constraints are the key itself, unique `(stack_id, source_identity, content_hash,
occurrence)`; the two domain checks, `occurrence >= 1` and `position >= 0` (`position`
allows zero because a fence at the first character of the body is a real position); the
deliberate surrogate reference target `unique (id, stack_id)`; and a foreign key
`(stack_id, source_identity)` referencing `wiki.source_documents` on delete cascade (inert
on this base — see above), which is the primary key it depends on
(`packages/wiki/src/dimensions/wiki/schema.sql:325`). The table carries row-level security
with a `tenant_isolation` policy on `stack_id`, matching the triple `wiki.pages` uses
(`packages/wiki/src/dimensions/wiki/schema.sql:251`, `:254`, `:258`).

**`wiki.fenced_blocks` is not the only table phase 1 creates.**
`wiki.removed_fenced_blocks`, created by
`packages/wiki/src/dimensions/wiki/migration_wiki_removed_fenced_blocks.sql`, records the
occurrences that were live and are gone — the same `(stack_id, source_identity,
content_hash, occurrence)` plus a `removed_at
timestamptz` — so a removed number is never reissued: a record with no live row is a
normal hole, and a key both live and recorded is a defect, asserted rather than made
impossible by a single-table constraint.

Registration goes in both `SCHEMA_FILES` (`scripts/apply-schemas.sh:77`) and
`REQUIRED_TENANT_TABLES` in the same file, because a registered table without
`relrowsecurity` fails `check_tenant_isolation` in `scripts/apply-schemas.sh`.
`scripts/apply-schemas.sh` grows by about two lines every time a table is registered, so a
line number into it is not a stable anchor.

**`position` carries a character index, not a byte offset**, and the unit is part of the
contract rather than an implementation detail: it is the **UTF-16 code-unit index** of the
opening fence's first character within the body string. The consumer is what decides the
unit — phase 2 applies this number to a JavaScript string, whose offsets are code units,
so a byte offset would land in the wrong place the moment a document holds anything above
the BMP (an emoji is 4 UTF-8 bytes but 2 code units: `extractFencedBlocks` reports `4` for
a body where the fence follows one — `packages/wiki/src/utils/fenced-blocks.ts:251`,
pinned at `packages/wiki/src/utils/fenced-blocks.test.ts:212`–`:217`). The column comment
in `schema.sql` and in the migration says the same thing for the same reason. Nothing
else about the column changes: it stays `integer not null` with `position >= 0`.

## Phase 1 does not achieve the model-facing property

Phase 1 stores the bytes and substitutes nothing, so the first literal above — *the text
that reaches a model contains no blocks* — is **not** satisfied by phase 1. The source
still reaches a model: `buildBudgetedCombinedContent`
(`packages/wiki/src/compiler/extraction-merge.ts:149`) builds `entry.combinedContent` for
the page-rendering prompt, blocks included.

**The note for phase 2, stated explicitly:** the token substitution must happen in
`buildBudgetedCombinedContent` **as well as** in chunk text, because that is the path that
sends source content to a model. Implementing it at only one point leaves the guarantee
half-built — a caller would read a block-free chunk while the model still receives the
whole block.

## The historical absence is attributed

Decision: a deterministic, provider-free, idempotent **backfill** over the existing
`wiki.source_documents.content`, plus a **capture marker** on the source row.

Without the marker or the backfill, every document ingested before capture shipped would
show zero blocks, and an empty store is then indistinguishable from "there are no
blocks". **That state is not accepted.** The marker separates the two states, and it is
what licenses a capture where nothing else changes:

- marker `null` → **not captured yet** (unverified, nothing claimed) — an ingest of these
  same bytes captures, inside the transaction it already has;
- marker set with zero rows → **a measured zero** — left alone by every later re-ingest,
  because there is nothing left to measure.

Re-ingesting a source with unchanged bytes is therefore enough to repair it: the row keeps
its `content`, `content_hash` and `changed_at`, and only the marker is newly stamped. The
backfill below stays available, and it is no longer the only way to close the gap — it is
the remedy for the sources no re-ingest will reach.

Publication is a count query over those states, kept **separate and never summed**. With
the marker as `wiki.source_documents.fenced_blocks_captured_at` (`timestamptz null`,
`packages/wiki/src/dimensions/wiki/schema.sql:323`, stamped by capture itself — the save
path and the backfill alike), the reference figure is:

```sql
select
  count(*) filter (where d.fenced_blocks_captured_at is null)             as sources_unverified,
  count(*) filter (where d.fenced_blocks_captured_at is not null
                     and coalesce(b.block_count, 0) = 0)                  as sources_measured_zero,
  count(*) filter (where d.fenced_blocks_captured_at is not null
                     and coalesce(b.block_count, 0) > 0)                  as sources_with_blocks
from wiki.source_documents d
left join (
  select stack_id, source_identity, count(*) as block_count
  from wiki.fenced_blocks
  group by stack_id, source_identity
) b on b.stack_id = d.stack_id and b.source_identity = d.source_identity;
```

Three counts, no total: a summed figure would erase exactly the distinction the marker
exists to publish.

## Phase 1 scope boundary

**IN phase 1:**

- Fenced-block **extraction** on the source markdown, at the ingest seam above.
- The stable **key** `(stack, source, content_hash, occurrence)`, with the live-reuse /
  max+1 occurrence rule (a live occurrence reused on recompile; a hole never refilled).
- The artifact **as a row**: the table's DDL, a migration for a database that already
  exists, and registration in **both** `scripts/apply-schemas.sh` (its `SCHEMA_FILES`
  list) and `REQUIRED_TENANT_TABLES`, so an existing database gets the table — not only
  a fresh install.
- **The historical absence attributed**: the deterministic, provider-free, idempotent
  backfill over `wiki.source_documents.content` plus the capture marker, so zero is a
  measured zero and never "nobody looked" (section above).

**OUT of phase 1:**

- No placeholder token. Nothing is substituted into any text.
- No change to any text handed to anything — not to a model, not to a chunker, not to a
  reader. The substitution point `buildBudgetedCombinedContent` is a phase-2 note, not
  phase-1 work.
- No embeddings decision: no invalidation, no version stamp, no re-embed, no count
  published. Migration cost (a) above is recorded here and paid in a later phase.
- No KG entities, and no second capture site. Path B is untouched (above).
- No page-body change: the stored and rendered page body keeps every block it has today.
- No read-path change: no reader learns about blocks, and the naive trim stays naive.

**The consequence, stated once:** phase 1 must be **invisible to every existing reader**.
The existing suite passes unchanged — not one existing test edited to accommodate phase 1
— and if one fails, phase 1 is visible and that failure is the finding.
