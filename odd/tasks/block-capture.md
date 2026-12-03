# Capture fenced blocks in the markdown phase

Branch `feat/block-capture-phase-1`, base `main` @ `7d7860e1`. Phase 1 only: extract fenced code blocks from a document's markdown **before** the wiki chunker alters them, and store each block as a row under the stable key `(stack, source, content_hash, occurrence)`.
The design is CLOSED and recorded in `docs/fenced-blocks.md`. Read that file first; it is the authority for every S below.

## Specs

**S1 — extraction happens in the markdown phase, BEFORE the wiki chunker.** The assignment, verbatim:

> "**Extraction in the markdown phase, BEFORE the wiki chunker** (`packages/wiki/src/utils/retrieval.ts:37-38` `splitIntoChunks` → `:87-90`, `:56`, `:101`, `:110`, `:119-126`), because that chunker **alters** fenced content: it trims per paragraph, collapses interior blank lines, turns newlines into spaces, and `hardCut` slices mid-fence. **After it, the bytes are already lost.**"

The line ranges in that quotation are approximate. Verified on this branch: `splitIntoChunks` `packages/wiki/src/utils/retrieval.ts:37`; `extractParagraphs` `:86`–`:91` (blank-line split `:88`, per-paragraph trim `:89`); `appendParagraph` rejoin `:56`; sentence split `:101`; space rejoin `:110`; `hardCut` `:119`–`:126` (the slice is `:123`); trailing-fragment merge `:73`–`:82`. The markdown phase produces the document at `packages/wiki/src/services/ingest/document.ts:76` (`buildDocument`, return at `:96`), and the body is produced from that markdown by frontmatter parsing at `packages/wiki/src/utils/markdown.ts:117` (`parseFrontmatterStatus`, body bound at `:141`). Capture reads the body parsed from the document; it never reads a chunker's output.

**S2 — the key is `(stack, source, content_hash, occurrence)`.** Verbatim from the closed design:

> "the key is `(stack, source, content_hash, occurrence)`"

> "**the page is an ATTRIBUTE of the block, not part of its identity**; a block that moves between pages **keeps its key**"

`source` is the ingest identity — `wiki.source_documents.source_identity`, unique per Stack (`packages/wiki/src/dimensions/wiki/schema.sql:280`, primary key `:325`) — and the block row references it, so a block cannot outlive the source it came from. Nothing in the key names a page.

**S3 — occurrence is stored, monotonic, max+1; a LIVE occurrence is reused on recompile; a hole is never refilled.** Verbatim:

> "occurrence is **stored, monotonic, max+1, and a LIVE occurrence is reused on recompile while a hole is never refilled**"

The removal of a block is recorded (a removed block is not deleted evidence), which is what makes pin 2 below satisfiable at all.

**S4 — the artifact is a ROW: DDL, migration, and registration in BOTH `scripts/apply-schemas.sh` and `REQUIRED_TENANT_TABLES`.** Verbatim:

> "**the artifact as a ROW** (DDL + migration + registration in `scripts/apply-schemas.sh` and `REQUIRED_TENANT_TABLES` so an existing database gets it, not only a fresh install)"

The DDL home, from the conventions read on this branch: `packages/wiki/src/dimensions/wiki/schema.sql` plus a new `packages/wiki/src/dimensions/wiki/migration_wiki_<topic>.sql` — the pattern every wiki migration already follows (`migration_wiki_sources.sql`, `migration_wiki_log.sql`, `migration_wiki_concepts_only.sql`, …), with the table declared in BOTH files because `schema.sql` is a fresh volume's only script and the migration is what an existing database gets (the reason stated in `migration_wiki_sources_retraction.sql:13`–`:17`). Registration is two entries in one file: the new file in `SCHEMA_FILES` (`scripts/apply-schemas.sh:77`) and `wiki.<table>` in `REQUIRED_TENANT_TABLES` (`:221`). Registration only passes `--check` when the table enables row-level security, because `check_tenant_isolation` (`:368`–`:383`) fails a registered table whose `relrowsecurity` is not set; the shape to copy is `wiki.pages`' own triple — `enable` `schema.sql:251`, `force` `:254`, `create policy tenant_isolation` `:258` — with the `stack_id = nullif(current_setting('app.stack_id', true), '')::uuid` predicate (`:258`–`:259`). `test/schema/tenant-registration-coverage.test.ts` pins both directions of that list, so a table created by a registered file but absent from the list — or listed but created by no file — is a red gate, not a silent omission.

**S5 — invisibility.** Verbatim:

> "**Explicitly NOT in phase 1:** no placeholder token, **no change to any text handed to anything**, no embeddings decision, no KG entities, no page-body change, no read-path change. **Phase 1 must be invisible to every existing reader.**"

And the gate is a measurement, not a promise:

> "**The existing suite must pass unchanged.** No existing test may be edited to accommodate phase 1. If one fails, phase 1 is visible and that is the finding."

**S6 — one chunker path is hooked, and the other is explicitly left alone.** Verbatim:

> "**Name which chunker path you hook and what you do about the other.** The recon found two: `packages/wiki/src/utils/retrieval.ts` and `packages/llmwiki-kg/ts/src/core/chunking.ts`. If phase 1 captures on one only, **say so and say why** — do not leave it implicit."

Phase 1 captures on the wiki path only — `splitIntoChunks` (`packages/wiki/src/utils/retrieval.ts:37`), whose input is a wiki page body at all five call sites. The KG chunker `splitText` (`packages/llmwiki-kg/ts/src/core/chunking.ts:262`) is untouched: its input is raw document text chunked with token overlap (`DEFAULT_CHUNK_SIZE = 1024` `:23`, `DEFAULT_CHUNK_OVERLAP = 200` `:26`) and every chunk trimmed in `postprocessChunks` (`:241`, trim at `:244`), so capturing there would record mangled bytes twice for one source. The reasons are recorded in `docs/fenced-blocks.md` §"The decided seam: capture on the source markdown".

**S6 corrected by L3/L4 (the number of sites stands, the placement does not).** Capture is
not placed inside the wiki chunker path at all: it is placed on the SOURCE markdown at the
ingest seam (`docs/fenced-blocks.md`, "The decided seam"), because the chunker's input is a
compiled page body and a page body is model output. What this spec still fixes is the
COUNT: phase 1 has exactly ONE capture site, and
`packages/llmwiki-kg/ts/src/core/chunking.ts` is not hooked because a second capture site
would create a second owner of the same rows for one source. The refutation is recorded in
`docs/fenced-blocks.md` under "REFUTED".

**S7 — pin A, RENAMED by the Manager (L4): "A NECESSITY - the chunker destroys these
bytes".**

The old framing — "capture precedes the chunker" — is trivially true once the chunker is
known never to receive source markdown, so it proves nothing (see the refutation recorded
in `docs/fenced-blocks.md`, "REFUTED"). The pin now proves NECESSITY: the same source bytes
are run through `splitIntoChunks` and its output is asserted to DIFFER from the captured
artifact — the interior blank line collapsed, the newlines turned into spaces, `hardCut`
slicing mid-fence. All three cases stay, the byte-identical assertion on the extracted
block stays, and the test must read as "the chunker destroys these bytes, therefore
capture must not happen downstream of it". The Manager's original wording is kept verbatim
below; its name and framing are what changed.

```
A  CAPTURE PRECEDES THE CHUNKER - prove it with a fenced block the current chunker
   WOULD have mangled. Use cases: an interior blank line that collapses, a block long
   enough that hardCut cuts mid-fence, and a multi-line block whose newlines the
   sentence-split turns into spaces. Assert the stored artifact is byte-identical to
   the source while the chunker's own output is NOT.
```

**S8 — pin B, verbatim.**

```
B  KEY STABILITY - recompile unchanged input twice -> the key set is identical
```

**S9 — pin C, verbatim.**

```
C  ROUND TRIP at THREE positions: a fence as the FIRST byte of the body, as the LAST
   byte, and in the middle (the control). The trim only bites at boundaries, so a
   middle-only assertion measures everything except what breaks.
```

**S10 — the method that applies to every task below.** Verbatim:

> "**Test-first: observe RED** for pins A and B, and report the RED verbatim."
> "Run `pnpm exec vitest related <changed files>`, `tsc --noEmit`, `typecheck:tests`, `pnpm run lint`, `fallow:ci`. **Do not run the full suite** — CI is the gate of record; say so."
> "**No push.** Commit in reviewable units on the branch."
> "Anything not established → `unknown`."

Each phase-1 test asserts every observable effect of the rule it covers (exit code, exact stdout and stderr, and that a rejected input leaves stored rows and counters unchanged), covers the cases the rule itself names, and checks through the public interface, never internal storage.

**S11 — the historical absence is attributed, not assumed away.** Decision (L4): a
deterministic, provider-free, idempotent **backfill** over the existing
`wiki.source_documents.content`, plus a **capture marker** on the source row
(`wiki.source_documents.fenced_blocks_captured_at`, `timestamptz null`). With capture only at
`saveSourceDocument`, every already-ingested document would show zero blocks, and an empty
store is then indistinguishable from "there are no blocks" — **that state is not
accepted**. The marker makes the two states separable: marker `null` = not captured yet
(unverified); marker set with zero rows = **a measured zero**. Publication is a count
query over those states, kept SEPARATE and never summed; the reference query is written
into `docs/fenced-blocks.md` ("The historical absence is attributed").

**S12 — the phase-2 substitution point, recorded here as a note and NOT as phase-1 work.**
Phase 1 stores the bytes and substitutes nothing, so *the text that reaches a model
contains no blocks* is NOT satisfied by phase 1: the source still reaches a model through
`buildBudgetedCombinedContent` (`packages/wiki/src/compiler/extraction-merge.ts:149`),
which builds `entry.combinedContent` for the page-rendering prompt. The token substitution
must therefore happen in `buildBudgetedCombinedContent` **as well as** in chunk text,
because that is the path that sends source content to a model; implementing it at only one
point leaves the guarantee half-built. Phase 1 implements neither and must not.

## Tasks

| ID | Specs | Route | Work | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1-S6, S10 | Lead | The design document `docs/fenced-blocks.md` (closed design, verbatim literals, damage mechanism with verified `path:line`, the two chunker paths, the phase-1 boundary) and this feature document | done (uncommitted) |
| T2 | S1, S2, S7, S8 | Writer | Fenced-block extraction in the markdown phase plus the stable key, with RED observed for pin A (byte-identical artifact vs. a mangled chunker output) and pin B (key set identical across two compiles of unchanged input) | in progress |
| T3 | S4 | Writer | The artifact row: DDL in `packages/wiki/src/dimensions/wiki/schema.sql`, a new `migration_wiki_<topic>.sql`, registration in `SCHEMA_FILES` and `REQUIRED_TENANT_TABLES`, RLS + policy so `--check` passes for an existing database as well as a fresh one | pending |
| T4 | S3, S9 | Writer | The store: live-reuse / max+1 occurrence with a hole never refilled, and pin C's round trip at three positions (fence as FIRST byte, as LAST byte, and in the middle as the control) | done (`7f685f7e`) |
| T5 | S5, S10 | Lead | The gates: `pnpm exec vitest related`, `tsc --noEmit`, `typecheck:tests`, `pnpm run lint`, `fallow:ci` — plus the invisibility measurement S5 and the report demand (the existing-suite result stated as a number, files/tests, and confirmation that no existing test was edited), taken from the gate of record rather than by running the full suite here | pending |
| T6 | S11 | Writer | The historical absence: the deterministic, provider-free, idempotent backfill over the existing `wiki.source_documents.content` plus the `fenced_blocks_captured_at` capture marker on the source row, so a zero block count is a MEASURED zero and never "nobody looked"; publication is three separate counts, never a sum | pending |

- **Slice boundary.** The block-capture capture phase closes at commit `d456cbfc`; the fenced-block planner middle-hole defect fix is a SEPARATE slice on its own branch `fix/block-planner-middle-hole`, carrying its discriminating three-copy pin test and the fix; the trailing-hole and kind/lang items are in NO slice because the frozen DDL has no column for them, so they are open decisions and not deferred work.

## Open decisions — recorded, not fixed

- The TRAILING hole: CLOSED by `26462eb3` — a removal is recorded as a row in `wiki.removed_fenced_blocks` and the capture read path feeds `highestAssigned` from live rows plus those records, so a removed occurrence number stays permanently empty
- kind / lang: CLOSED by `220410a1` — the `kind` and `lang` columns, and the classification rule that fills them, in `fenced-block-classification.ts`
- A COMBINED edit (insert a paragraph above AND delete the middle of three in one save) plans occurrences `[2,3]` where the design states `[1,3]`, and neither reaches it — OPEN — needs a decision
- MULTI-ROW deletion (two middle rows of four) plans `[1,3]` where byte-consistency says `[1,4]` — OPEN — needs a decision

## Log

**L1 — the Manager's phase-1 assignment, verbatim.**

~~~markdown
# PHASE 1 ONLY: capture fenced blocks in the markdown phase, before the wiki chunker

Base `main` @ `7d7860e1`. Branch `feat/block-capture-phase-1`.

**The design conversation is closed. Do not reopen it, do not improve it, and do not build any part of a later phase.**

## Deliverable 1 — the design document, FIRST, before any code
`docs/fenced-blocks.md` carrying the decided design **verbatim**. These sentences are the load-bearing ones and a future reader cannot reconstruct them:
```
'the text that reaches a model contains no blocks', NOT 'the text contains no blocks'
'a token that is stripped is registered; a token that is resolved is resolved by key
 and by stack'

THE THREE LEGS, none of which depends on someone remembering:
  TWO TEXTS — the model's text contains no blocks; the rendered text keeps them
  ATTRIBUTION OF EVERY DISCARD — a measured zero, never an absent field;
    reasons kept SEPARATE and never summed
  INHERITED LIFECYCLE — blocks die with their source, in the same transaction as its pages

THE FIVE IDENTITY PINS (the contract for the key):
  1 recompiling an unchanged document twice → the key set is IDENTICAL
  2 deleting one of two identical blocks → the survivor KEEPS its key, removal recorded
  3 inserting a DIFFERENT block above → no key below changes
  4 inserting an IDENTICAL block → a new key at max+1, no live key changes
  5 one content_hash with two live occurrences → two keys, each pointing at its position
```
Also record: the key is `(stack, source, content_hash, occurrence)`; **the page is an ATTRIBUTE of the block, not part of its identity**; a block that moves between pages **keeps its key**; occurrence is **stored, monotonic, max+1, and a LIVE occurrence is reused on recompile while a hole is never refilled**; the two migration costs (model text changes invalidate stored vectors and nothing fails → version-stamp and exclude, publish the count; reads read the FILE and trim, so the artifact needs the read path or a fence-aware trim); and the ordering (capture before the altering chunker, invalidation before cosmetics, KG last).
**And record where the retraction coupling lands:** the retraction work lives on `feat/retraction-deletes-its-pages`, **not on this base**; blocks-as-rows makes that lifecycle transactional, and phase 1 must not assume it is merged.

## Deliverable 2 — phase 1, capture only
**Extraction in the markdown phase, BEFORE the wiki chunker** (`packages/wiki/src/utils/retrieval.ts:37-38` `splitIntoChunks` → `:87-90`, `:56`, `:101`, `:110`, `:119-126`), because that chunker **alters** fenced content: it trims per paragraph, collapses interior blank lines, turns newlines into spaces, and `hardCut` slices mid-fence. **After it, the bytes are already lost.**

**Scope, exactly:** extraction of fenced blocks · the stable key `(stack, source, content_hash, occurrence)` with the live-reuse / max+1 rule · **the artifact as a ROW** (DDL + migration + registration in `scripts/apply-schemas.sh` and `REQUIRED_TENANT_TABLES` so an existing database gets it, not only a fresh install).

**Explicitly NOT in phase 1:** no placeholder token, **no change to any text handed to anything**, no embeddings decision, no KG entities, no page-body change, no read-path change. **Phase 1 must be invisible to every existing reader.**

**Name which chunker path you hook and what you do about the other.** The recon found two: `packages/wiki/src/utils/retrieval.ts` and `packages/llmwiki-kg/ts/src/core/chunking.ts`. If phase 1 captures on one only, **say so and say why** — do not leave it implicit.

## The gate that proves invisibility — not a promise
**The existing suite must pass unchanged.** No existing test may be edited to accommodate phase 1. If one fails, phase 1 is visible and that is the finding.

## Phase 1's own pins, three of them
```
A  CAPTURE PRECEDES THE CHUNKER — prove it with a fenced block the current chunker
   WOULD have mangled. Use cases the recon named: an interior blank line that
   collapses, a block long enough that hardCut cuts mid-fence, and a multi-line block
   whose newlines the sentence-split turns into spaces. Assert the stored artifact is
   byte-identical to the source while the chunker's own output is NOT.
B  KEY STABILITY — recompile unchanged input twice → the key set is identical
C  ROUND TRIP at THREE positions: a fence as the FIRST byte of the body, as the LAST
   byte, and in the middle (the control). The trim only bites at boundaries, so a
   middle-only assertion measures everything except what breaks.
```

## Method
- **Test-first: observe RED** for pins A and B, and report the RED verbatim.
- Write findings to `BLOCK-CAPTURE-PHASE1.log` as you obtain them, and put the load-bearing literals in the feature doc `odd/tasks/block-capture.md` too — the document survives the worktree.
- Run `pnpm exec vitest related <changed files>`, `tsc --noEmit`, `typecheck:tests`, `pnpm run lint`, `fallow:ci`. **Do not run the full suite** — CI is the gate of record; say so.
- **No push.** Commit in reviewable units on the branch.

## Report
The design doc's path. What captures what, with `path:line`. The artifact row's DDL and where it is registered. Pins A/B/C with their literal assertions and the RED. **The existing-suite result stated as a number** (files/tests) and whether any test needed editing — the answer must be 'none'. Every check with its scope. Anything not established → `unknown`. A **Risk** line — a new table and a migration are a delivery surface.
~~~

**L2 — the design conversation is CLOSED.** `docs/fenced-blocks.md` reproduces the decided design faithfully: it is not a proposal, it is not improved here, it does not extend the design, and it does not design any part of a later phase. A later worker who believes the design is wrong reports the finding to the Manager; the worker does not reopen it, does not "fix" it, and does not implement around it. Phase 1 is capture only, and it must be invisible to every existing reader.

**L3 — the seam decision: capture on the SOURCE markdown, not in the page pipeline.**
Capturing "in the markdown phase" cannot mean capturing inside the page pipeline. The wiki
chunker's input is a **compiled page body** (`compiler/review-pipeline.ts:68` →
`compiler/page-renderer.ts:121-127` → `page-store.ts:426` writes `wiki.pages.body`), and a
page body is model output, not a copy of the source, so a source fence does not
deterministically reach it. The capture point is therefore
`services/ingest/document.ts:76` `buildDocument` → `services/ingest/source-documents-store.ts:256`
`saveSourceDocument` (transaction joined at `:266`, insert at `:281`), upstream of both
chunkers by construction. Phase 1 builds a PURE module for that body string (extraction and
the write plan, no I/O, no database import); **T3** wires it into source ingest and **T4**
adds persistence. T2 wires nothing.

The seam protects two constraints, and both are the reason it was chosen:

1. **Block bytes stay byte-identical.** The source body is the only text in the pipeline
   that no model and no splitter has rewritten, so the captured slice can equal the source
   slice exactly. Any later stage has already lost that property.
2. **Blocks belong to a source, so the lifecycle can be a real cascade.** The row hangs off
   `(stack_id, source_identity)` → `wiki.source_documents`, which makes "blocks die with
   their source" a foreign key rather than a sweep someone has to remember. The design had
   already made `source` part of the key; the seam is what makes that key physically owned.

**L4 — the Manager reviewed L3, approved the seam, and added five binding corrections.**
Recorded here in the order they were received:

1. **Pin A is renamed and reframed: "A NECESSITY - the chunker destroys these bytes".**
   "Capture precedes the chunker" is now trivially true, so it proves nothing. The pin
   proves necessity instead: the same bytes run through `splitIntoChunks` produce output
   that DIFFERS from the captured artifact — interior blank line collapsed, newlines turned
   into spaces, `hardCut` cutting mid-fence. All three cases stay, and the byte-identical
   assertion on the extracted block stays. S7 is retitled accordingly and its original
   verbatim wording is preserved below it; nothing is described as an ordering proof again.
2. **The refutation is recorded in `docs/fenced-blocks.md`** ("REFUTED"), with the
   measurement: the chunker never receives source markdown, its five call sites consume
   page bodies, pages are MODEL OUTPUT (`compiler/review-pipeline.ts:68` →
   `compiler/page-renderer.ts:121-127` with `entry.combinedContent` → `page-store.ts:426` →
   `wiki.pages.body`, `schema.sql:96`), source content reaches the MODEL through
   `compiler/extraction-merge.ts:149` `buildBudgetedCombinedContent`, two of the five call
   sites read file bytes untrimmed and one reads the DB body already trimmed. Conclusion: a
   source fence does not deterministically reach any text the chunker sees, so the capture
   point cannot be placed by inserting a step into the page pipeline.
3. **Phase 1 does not achieve the model-facing property** and the phase-2 substitution
   point is recorded as a note (`buildBudgetedCombinedContent` **as well as** chunk text,
   because that is the path that sends source content to a model). That is S12, and it is
   NOT phase-1 work.
4. **The historical absence is attributed** — the decision was taken: a deterministic,
   provider-free, idempotent backfill over the existing `wiki.source_documents.content`
   plus a capture marker on the source row, so zero blocks is a MEASURED zero. Publication
   is three separate counts, never a sum. That is S11 and task T6.
5. **The cascade on `(stack_id, source_identity)` is INERT on this base** — sources are
   never deleted here; retraction only sets `retracted_at` (`schema.sql:313`) from
   `packages/api/src/host/api-retraction.ts:247` and `api-source-retraction.ts:301`. It
   becomes a real lifecycle guarantee only once `feat/retraction-deletes-its-pages` lands,
   and phase 1 does not assume that branch is merged.

The Manager's decisive line, quoted so it is not softened by paraphrase:

> "Lo que no se acepta es el estado intermedio: blocks: 0 cuando en realidad significa
> 'nadie miró'."

**L5 — `7f685f7e` is PUBLISHED, and its "do not merge" subject was a WIP marker, not a
verdict.** `7f685f7e` is PUBLISHED on `origin/main` as of `e2f4c614`. Its subject, verbatim:

```
wip: capture fenced blocks in the source transaction (gates not green, do not merge)
```

That subject was a WIP marker written before the work was finished, **NOT a verdict about
the merged commit**. The fenced-block work continued past it, and the commits that finished
the work are `d456cbfc`, `43d11ba1`, `26462eb3`, `220410a1`, `953a02d6`, `e31c62a3`,
`78e0d977`, `eccc63aa`, `82c6ca90`; its gates went green at `3268983f`. Amend and rebase
are barred, so this correction goes forwards: this entry records how the published subject
should be read. It does not restate, soften or delete any earlier entry.
