# blocks: [] in production — no block returns from a real ingest

Base `main` @ `bf2a62ff`. Branch `fix/block-extraction-empty`. ODD feature document.
Risk: item 1 (index/stored rows) + item 3 (search contract consumed by the MCP tool).

## Specs

S1 — Reproduction must use a real file and the real ingest path, never a fixture that seeds rows. The file contains, verbatim:

````
a prose paragraph

```mermaid
graph TD; A-->B;
```

another paragraph
````

Ingest it through the REAL ingest path, compile, then call `search_pages` with a query that matches the diagram's content. The reproduced response must be reported in full, including `discards`.

S2 — Distinguish the two signatures before fixing anything:
- `blocks: []` AND `discards.block_chunks.vector_missing > 0` -> the rows EXIST and their `vector` is NULL; the cosine ranking filters them all out. Look at whether the embedding pass actually runs on the ingest/compile path.
- `blocks: []` AND every discard bucket is zero -> the rows DO NOT EXIST for that source; capture never wrote them, or the read is scoped wrong (stack, source_identity, or the page attribute).

S3 — Diagnose with evidence, not a guess (whichever signature was observed):
````
a  are there rows in wiki.fenced_blocks for that source_identity? count them
b  are there rows in wiki.fenced_block_chunks? count them, and count where vector is null
c  what is the block's kind -- `diagram` for a mermaid fence, per the classification rule
d  does the embedding pass run on this path at all? name the function and the call site,
   and say whether it runs before or after the transaction that wrote the rows
e  if the rows are missing entirely: does capture run for the ingest path (not just the
   backfill script)? name where saveSourceDocument calls it, and whether the ingest route
   reaches that function
````

S4 — Root cause stated in one sentence with `path:line`. If the evidence supports two causes, say both — do not pick the tidier one.

S5 — Fix the cause, not the symptom:
````
Do NOT make the ranking tolerate NULL vectors to get a non-empty answer: that returns
  arbitrary rows ranked by nothing. If vectors are the cause, the fix makes them exist
  on the path a real ingest takes.
Do NOT seed rows in the fix. Do NOT special-case mermaid.
If the cause is that capture never runs on ingest, that is the fix -- and it must land in
  the same transaction the source row is written in.
````

S6 — E1: ingest a .md containing a ```mermaid fence, compile, search -> a block comes back, with kind `diagram`, its lang, and its source. This is the test whose absence was the bug.
S7 — E2: the same for a ```ts fence -> kind `code`.
S8 — E3: the fence's text arrives UNBROKEN: the returned block text contains the full diagram body, byte for byte — the page chunker's trim/hard-cut damage must not be what a model receives.
S9 — E4: a file with NO fence produces no blocks and does not fail.
S10 — E5: retracting the source removes its blocks from search results.
S11 — Each of E1-E5 must FAIL on the current tree. If one passes, say so and say why it is not a pin.
S12 — E1-E5 run through the same public surface production uses — the ingest route and the MCP tool — not through internal helpers.

## Tasks

| ID | Specs | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1-S5 | Inline in the primary session: reproduce, distinguish, diagnose with `path:line` evidence. Repro instruments lived OUTSIDE the worktree (`/tmp/block-repro-H4Zzuk/`) and were never committed. | none — produced no in-tree file |
| T2 | S6-S12 | `packages/api/src/host/blocks-end-to-end.test.ts` — NEW test-only file, 302 lines, no production code, no config. | holds this work unit: `test(blocks): pin end-to-end block search across ingest, compile and search_pages`. Git cannot write a commit's own sha into a file that commit carries, so the sha is stated in the assignment handoff. |
| T3 | S5 (with S2-S3 as its evidence base) | `packages/wiki/src/dimensions/wiki/source-documents-store.ts` — `readStoredSourceState` reads the capture marker in the statement it already issues, and the identical-bytes branch captures a row no capture has ever measured; NEW test `packages/api/src/host/blocks-capture-on-unchanged.test.ts` drives a reconstructed pre-capture source through `POST /api/ingest` and the MCP `search_pages` tool. Cause 2 (the compile-only vector pass) is deliberately NOT fixed: it is a product decision (see L3). | holds this work unit: `fix(blocks): capture fenced blocks on the unchanged re-ingest path`. Git cannot write a commit's own sha into a file that commit carries, so the sha is stated in the assignment handoff. |

| T4 | S5, as documentation of the behaviour T3 measured (no S# rewritten) | `docs/fenced-blocks.md` — prose only: "The decided seam" states that capture is not a side effect of the write, and "The historical absence is attributed" states the marker as the license for an unchanged re-ingest and the backfill as no longer the only remedy. No code, no test, no config. | holds this work unit: `docs(blocks): state the unchanged re-ingest capture contract`. Git cannot write a commit's own sha into a file that commit carries, so the sha is stated in the assignment handoff. |

No further task exists: T2 measured E1-E5 GREEN (see L2), T3 fixes cause 1 only, T4 documents the contract T3 measured, and cause 2 stays a product decision (see L3).

## Log

L1 — original assignment: "`search_pages` returns `blocks: []`. The block pipeline shipped in three phases (capture -> index -> embeddings -> KG entity -> tool wiring) and in production no block comes back. Every unit test passed. That is the defect: no test ever went from a real ingest of a markdown file containing a fence to a returned block." Reproduce, distinguish, diagnose with path:line evidence, fix the cause, pin E1-E5 test-first.

L2 — T2 measured the E-cases through the real surfaces, and they PASS. Surface (S12): a markdown file written into a scratch root, `POST /api/ingest?stackId=…` with `{source, compile: true}`, then the MCP `search_pages` tool through `searchPagesPayload`, then for E5 the real `DELETE /stacks/:stackId/sources/:identity` plus the job read a poller uses. Doubles confined to the model TRANSPORTS, using the mechanisms the tree already ships for a real compile: `stubCompileProvider` and `vi.spyOn(embeddingProvider, "getEmbeddingProvider")`. One Stack per case. Measured: E1 PASS (`kind: diagram`, `lang: mermaid`, `sourceIdentity`, score 1), E2 PASS (`kind: code`, `lang: ts`), E3 PASS (the returned `text` equals the fence byte for byte), E4 PASS (zero blocks, `warnings: []`, every discard bucket 0, and the ingest reported `compiled: 1` so the zero is measured), E5 PASS (the block is served before the retraction; after the DELETE route and its compile, `blocks: []` and `block_chunks` all zero because the rows were deleted). Counts: `1 file passed, 5 tests passed (5)`, 18.90 s. ALSO MEASURED in the same file under `LLMWIKI_EMBEDDINGS=false` (a one-off env override, no file change): `5 failed (5)` — E1/E2/E3/E5 answer `blocks: []` and E4 gains warnings — so the five cases discriminate; they are simply satisfied by the code on this tree. Per S11: all five PASS, so none of them is a pin; they stand as regression pins over the behaviour the diagnosis already found working. No S# above was rewritten and no earlier Log entry was touched.

L3 — T3: cause 1 fixed, cause 2 deliberately NOT. NEW test file `packages/api/src/host/blocks-capture-on-unchanged.test.ts` (test-only, 249 lines, one scenario) reconstructs a pre-capture row through the real surface: a real markdown file with the S1 mermaid fence is ingested through `POST /api/ingest?stackId=…` with `{source, compile: true}`, then ONLY that source's artifacts are removed (its `wiki.fenced_block_chunks` and `wiki.fenced_blocks` rows deleted, its `fenced_blocks_captured_at` marker nulled, `content` and `content_hash` untouched), then the SAME bytes are re-ingested through the SAME route and the MCP `search_pages` tool is asked. RED before the fix (`1 test failed (1)`, 16.56 s): assertion 1 failed three times — `expected [] to have a length of 1 but got +0`, `expected undefined to match object {…}`, `expected undefined to be '```mermaid\ngraph TD; A-->B;\n```'`; assertion 4 failed — `expected null not to be null`; assertion 5 failed — `expected { marker: null, blocks: 0, chunks: 0, nullVectors: 0 }`. Assertion 3 (`writeStatus: unchanged`) PASSED before the fix, which is the point of a preserve assertion. Assertion 2 (`discards` equals the nothing-discarded shape, `warnings: []`) also PASSED, and not by accident: zero block rows is exactly signature 2 of S2, so the absence of discards and warnings is a property of the DEFECT. It therefore cannot fail pre-fix; it is the assertion that would catch a fix which withheld rows instead of writing them. FIX (`packages/wiki/src/dimensions/wiki/source-documents-store.ts` only): `readStoredSourceState` now reads `fenced_blocks_captured_at is null as capture_pending` in the SAME statement, transaction and tenant binding it already used, and `StoredSourceState` gained `capturePending`; the body is parsed ONCE and used by both branches; the identical-bytes branch returns through `reportUnchanged`, which captures ONLY when `capturePending` — a null marker means nobody ever measured these bytes, while a stamped marker with zero rows is a measured zero and is left alone. No source text is written (`captureSourceBlocks` only reads the body), the marker is stamped inside that same transaction, capture stays idempotent and provider-free, and no seeding, mermaid special-case, ranking change or model call was added — which is what S5 requires and why cause 2 has no fix here. A RETRACTED source never reaches the branch at all (`!stored.retracted` fails), so it keeps today's behaviour: it takes the update path, clears the mark and captures. GREEN (re-measured after the pre-commit fallow gate flagged the harness as a copy of T2's, which is why this file now owns a narrower harness: no DELETE, no job poll, one boot-and-ingest helper): `1 file passed (1)`, `1 test passed (1)`, 18.03 s; `vitest related --run packages/wiki/src/dimensions/wiki/source-documents-store.ts` → `Test Files 534 passed | 1 skipped (535)`, `Tests 3125 passed | 1 skipped (3126)`, exit 0; `packages/api/src/host/blocks-end-to-end.test.ts` → `5 passed (5)`, exit 0. CAUSE 2 WAS NOT FIXED, ON PURPOSE: `packages/wiki/src/compiler/index.ts:913-914` runs the block vector pass on COMPILE only, so an ingest that never compiles leaves `vector` NULL (`blocks: []` with `vector_missing > 0`). Moving that model call into the ingest transaction is exactly what `packages/wiki/src/utils/block-chunk-embeddings.ts:6-20` forbids and S5 forbids tolerating NULL vectors in ranking, so it is a PRODUCT DECISION and not a bug-shaped subset. No S# above was rewritten and no earlier Log entry was touched.

L4 — T4 (documentation only, no behaviour change). Four places stated or implied the pre-`6a77bc5a` capture contract: three in `docs/fenced-blocks.md` and one in the header of `scripts/block-capture-backfill.ts`; nothing else in `docs/`, the READMEs, `CHANGELOG.md` or `SOURCES_CONTRACT.md` describes when capture runs. STALE, now edited: (a) "The decided seam: capture on the source markdown" said capture happens "inside the ingest transaction that writes the source row", which after T3 is incomplete — capture also runs where nothing is written; it now states that an unchanged re-ingest writes no source text and still captures in the same transaction when the marker is `null`, and that a stamped marker is never re-captured. (b) The arrow in that section carried the line pins `source-documents-store.ts:257` / `:267` / `:288`; the fix moved them, and they are cited by name instead, per the no-line-pin rule. (c) "The historical absence is attributed" described the consequence of "capture only at `saveSourceDocument`" and said the marker is "written by the backfill task", which together read as "the backfill is the only remedy"; the section now states that a `null` marker licenses capture on an unchanged re-ingest, that a stamped marker with zero rows is a measured zero left alone by every later re-ingest, that only the marker is newly stamped (`content`, `content_hash` and `changed_at` are untouched), and that the backfill stays available but is no longer the only way. The marker contract was not weakened — it is stated as the license for capture. STILL CORRECT, left untouched: the mid-fence chunker measurement, the REFUTED section, "Phase 1 captures at ONE site" (both branches live in `saveSourceDocument`), the phase-1 scope-boundary bullet that names the backfill as a phase-1 deliverable, and `docs/mcp-payload-pins.md`'s `vector_missing` note (capture still writes `vector` NULL and a later pass fills it). REPORTED, NOT EDITED (out of scope: prose inside a `.ts` source): the header of `scripts/block-capture-backfill.ts` still says capture "runs in exactly one place", "This script closes that gap", and pins `source-documents-store.ts:311` (now `:361`) — accurate about what the script does, stale about being the only path; its `captureOneSource` comment ("a save-path ingest … may have captured it") remains correct. No S# above was rewritten and no earlier Log entry was touched.

L5 — T5 (comment text only, no behaviour change): the header debt L4 reported, repaid. `scripts/block-capture-backfill.ts` header, two stale sentences rewritten and nothing else in the file touched (`git diff` shows only ` * ` docstring lines, all above the `*/` at `:73`): (a) "Capture runs in exactly one place … `source-documents-store.ts:311`" became a NAMED citation — capture is decided in `saveSourceDocument` (`packages/wiki/src/dimensions/wiki/source-documents-store.ts`) and always on the same transaction that writes the source row; the measured call sites in this tree are `:361` (update path) and `:280` inside `reportUnchanged` (declared `:274`), reached from the identical-bytes branch at `:333`, so a line pin would already be ambiguous between two sites in one function. (b) "This script closes that gap for the rows that already exist" is no longer stated as the only remedy: the header now says the NULL marker is the whole condition and that a re-ingest clears it too, through `reportUnchanged`. The two invariants were stated, not loosened, and both are readable in the code: a STAMPED marker is left alone by both paths because zero rows under a stamp is a MEASURED zero (`capturePending` doc, `:213`; the single `if (stored.capturePending)` at `:280`), and a retracted source never reaches the unchanged branch at all (`:333` requires `!stored.retracted`, so it takes the update path) — that is pre-existing behaviour, unchanged by `6a77bc5a`. Nothing unmeasured was added: no count, no changelog, no claim about a line number. Checks: `corepack pnpm exec tsc --noEmit` exit 0, no output; the suite was NOT run (comment-only diff, and the parent's verification contract for this task names tsc alone). No S# above was rewritten and no earlier Log entry was touched.
