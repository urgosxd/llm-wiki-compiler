# markdown-ingest-collapse — branch fix/markdown-ingest-collapse
Status: open — S1-S2 unmeasured, S3 measured, S4 done (T4 committed), S5 done (T5 committed), S6 not started
This document is the specification subagents read; its `## Specs` are authoritative over any handoff summary.

## Specs

**S1** The two counts from Step 1, measured, pasted, with the scratch-stack recipe.

**S2** Where block rows, block chunk rows and vectors are each written, with `path:line`, and a one-line verdict on Step 0's premise.

**S3** The escaping/collapsing site, with `path:line`, and the stored newline counts for both routes.

**S4** The fix, upstream of blocks, with the faithful-ingest pin (line count + a span that resolves).

**S5** The end-to-end pin from Step 3, plus its deliberate-collapse negative that must fail.

**S6** A named gap list, not silent omissions: any ingest route that still escapes or collapses markdown, and any surface that cannot report `fenced_blocks` when only `fenced_block_chunks` is published — the deployment above had to infer this from `considered: 0`, and one more count would have said it outright.

## Tasks

| ID | Linked S# | Route (agent) | Commit |
| --- | --- | --- | --- |
| T1 | S2 | gentle-ai-explore | — |
| T2 | S1 | gentle-ai-verify | — |
| T3 | S3 | gentle-ai-explore | — |
| T4 | S4 | gentle-ai-worker | 9758c1ea |
| T5 | S5 | gentle-ai-worker | 491279f6 |
| T6 | S6 | gentle-ai-worker | — |

- T1 — Step 0 verdict: where fenced_blocks rows, fenced_block_chunks rows and vector writes happen, with path:line; verdict on the "compile has no block stage" premise.
- T2 — measure the four DB counts (fenced_blocks and fenced_block_chunks, collapsed-source vs multiline-source) on a scratch stack built through the project's own pipeline; paste the scratch-stack recipe.
- T3 — locate the escaping/collapsing site with path:line and measure stored newline counts for the deployment-shaped route vs the local-file route.
- T4 — test-first fix upstream of blocks so a `.md` is stored byte-faithful, with the faithful-ingest pin (source line count equals file line count; a real span resolves).
- T5 — end-to-end pin through real ingest and real MCP `search_pages` on a mermaid fence (block rows, chunk rows, considered > 0, kind "diagram", lang "mermaid", byte-identical text) plus the deliberate-collapse negative that must fail.
- T6 — named gap list in this document: every ingest route still escaping/collapsing markdown, and every surface that cannot report fenced_blocks when only fenced_block_chunks is published.

## Log

### L1 — user request (verbatim)

Project assignment for branch fix/markdown-ingest-collapse:

# Why a mermaid fence produced zero blocks — reproduce, split the two possible causes, fix the real one

A real deployment reports `blocks: []` on a Stack whose source **contains a mermaid fence in its page body**. The production payload is unambiguous:

```
blocks: []
population.block_chunks: { considered: 0, returned: 0 }
discards.block_chunks:   all four buckets 0
warnings:                no block-search-unavailable
```

**That combination means the index was read successfully and holds no row for this Stack.** It is not a ranking miss, not a NULL vector, not a failed read. Nothing was written.

**The same job's lint repeats, dozens of times:** `Claim-level span ^[test.md:127] is out of bounds (source has only 9 lines)`. The markdown arrived **escaped** (`\#`, `\*\*`, escaped backticks) **and collapsed**: the entire document is 9 very long lines with the fence buried mid-line.

## Step 0 — one correction to the report you were handed, verify it, do not trust it

That report concludes "the compile route for this Stack has no block extraction stage, therefore no stage writes `block_chunks`". **Check that against source before building anything.** My reading is the opposite and it changes the whole fix: block rows are captured **at ingest**, inside `saveSourceDocument`'s source-row transaction (`packages/wiki/src/dimensions/wiki/source-documents-store.ts`, the call to `captureSourceBlocks`), while the compile's `dimensions` list only ever reports the dimensions that compile — so **`kg` and `wiki` and nothing else is expected, and its absence is not evidence of a missing stage.** The compile's embeddings pass fills `vector`; it does not create rows.

If that holds, **adding a block dimension to the compile would not fix this**, and a fix built on that premise would be aimed at the wrong file. Report what you measured: where block **rows** are written, where block **chunk rows** are written, and which pass fills `vector`, each with `path:line`.

## Step 1 — split the ambiguity before touching code

Two counts decide everything, and only one of them is currently published:

- **`wiki.fenced_blocks` rows for the Stack** — were blocks captured at all?
- **`wiki.fenced_block_chunks` rows for the Stack** — were chunk rows written?

Build a scratch stack through the project's own pipeline, ingest a `.md` whose content is **exactly** the pathological shape (one long line, escaped backticks, no newlines) and another whose content is **the same fences with real newlines**, and paste all four numbers. Then the diagnosis is a fact, not a hypothesis:

- both 0 on the collapsed source, rows on the multiline source → **the fence detector cannot see a mid-line fence, and the collapse is upstream**
- `fenced_blocks > 0` but `fenced_block_chunks = 0` in either → **capture writes blocks and fails to write chunks** — a different bug, and name it
- zero on **both** sources → capture never ran on this path at all; find out which path the deployment used

## Step 2 — find where the source was escaped and collapsed, and fix THAT

This is the root cause and it is two defects wearing one coat: **newlines lost** and **markdown metacharacters escaped**. Both are the signature of a document-extraction step designed for binary formats (PDF/DOCX) being applied to plain markdown. Find it with `path:line`, and prove it by ingesting the same bytes through the deployment's route and through the local-file route and printing the stored `content`'s **newline count** for each.

The fix is upstream of blocks: a `.md` must be stored byte-faithful. **Do not make the block detector tolerate a mid-line fence** — a fence that is not at line start is not a fence, and a detector that accepts it manufactures blocks out of prose. Fix the collapse, not the detector.

**And pin the collateral damage with the same test:** the ~200 `span out of bounds` lint findings are the same defect. Assert that after a faithful ingest, a span referencing a line the document really has resolves, and that the source's line count equals the file's.

## Step 3 — the end-to-end pin that would have caught this

One test, through the real ingest route and the real MCP `search_pages` tool, on a `.md` with a ```mermaid fence: block rows exist, chunk rows exist, `population.block_chunks.considered > 0`, and the returned block carries `kind: "diagram"`, `lang: "mermaid"`, and text byte-identical to the fence. Then the same document **with the pathological collapse injected deliberately** must fail that same test — the pin has to be able to distinguish its two sides, or it is a pin on the happy path only.

## Specs

**S1** The two counts from Step 1, measured, pasted, with the scratch-stack recipe.
**S2** Where block rows, block chunk rows and vectors are each written, with `path:line`, and a one-line verdict on Step 0's premise.
**S3** The escaping/collapsing site, with `path:line`, and the stored newline counts for both routes.
**S4** The fix, upstream of blocks, with the faithful-ingest pin (line count + a span that resolves).
**S5** The end-to-end pin from Step 3, plus its deliberate-collapse negative that must fail.
**S6** A named gap list, not silent omissions: any ingest route that still escapes or collapses markdown, and any surface that cannot report `fenced_blocks` when only `fenced_block_chunks` is published — the deployment above had to infer this from `considered: 0`, and one more count would have said it outright.

## Environment and rules

- One vitest at a time: `pgrep -af '[v]itest'` must print nothing immediately before **every** run (the bracket stops it matching itself). A second concurrent run shares `.llmwiki/test-database.json` and manufactures a false red.
- **Do not run the full suite**; targeted tests plus `vitest related` on touched files. The Manager runs the gate of record on the merged tree.
- **Database preflight:** use `docker inspect` or `docker ps --filter name=`. `grep -i pgvector` and `--filter ancestor=pgvector/pgvector:pg16` both return **false negatives on this host** (the image carries no repo tag). The harness provisions its own container on a random port and refuses a foreign server, so `llmwiki-kg-db-1` on 5434 proves nothing either way.
- Test-first per S#: paste RED verbatim before the fix, and say per case whether it actually failed. A test that passes on both sides is not the RED.
- **Commit authorization granted.** One commit per task, Conventional Commit, tests and docs with the behaviour. No `--no-verify`, no amend, no rebase, no push, no force. `git status --short` empty at the end.
- Files under 400 effective lines, functions and tests under 40, no `any`, `pnpm run lint` and `pnpm exec tsc --noEmit` clean.
- English throughout.

## Report back

The four counts from Step 1 and what they decided; Step 0's verdict with `path:line`; the escaping site and both newline counts; RED/GREEN per S#; the end-to-end pin with its failing negative; any route still escaping markdown; and the commits. If Step 2's cause cannot be found, say so and deliver Steps 1 and 3 as diagnosis plus a pin, rather than inventing a fix for the wrong layer.

### L2 — T4 (S4) delivered, plus S3's second number

Measured with `test/ingest/markdown-url-faithful.test.ts` against a real Stack from the
per-run database harness, a real loopback HTTP server on an ephemeral port, and the REAL
route (`ingestSource` → `fetchContent` → `ingestWeb`). The served document is 11 lines,
10 newlines, with a ```mermaid fence on lines 5-8.

**S3's second number.** Printed by the S3 case in the same file, both routes on one
Stack: `[S3] served markdown: 10 newlines; URL route stored: 0; file route stored: 10`.
The URL route collapsed the whole document to one line; the file route stored it
byte-identically, before and after the fix.

**The site.** `packages/wiki/src/ingest/web.ts:163-173` (pre-fix `:105-112`): `ingestWeb`
called `fetchAndParse` and then `response.text()` with no look at the response's content
type, and fed the body to `extractReadableContent` (Readability, `:76`) and
`convertToMarkdown` (Turndown, `:94`, `new TurndownService({ headingStyle: "atx" })`).
Readability+Turndown applied to markdown is exactly the reported damage: `\#`, `\*`,
escaped backticks, newlines collapsed.

**RED (before the fix), 5 failed / 4 passed:**

- `stores text/markdown byte-faithfully, with its lines, its span and its fence` —
  `AssertionError: expected +0 to be 10` on `newlines(stored)`; the byte, span and
  block-row assertions behind it were skipped by that first failure. The bytes it stored
  were `\# Diagram Source Prose before the fence. \`\`\`mermaid graph TD Alpha --> Beta
  \`\`\` Prose after the fence.`
- `keeps text/markdown with a charset parameter raw too`, `keeps text/x-markdown raw
  too`, `keeps text/plain at a .md path raw too`, `keeps text/plain at a .markdown path
  raw too` — each failed `expected '\# Diagram Source Prose before the fe…' to be '# Diagram
  Source\n\nProse before the …'`.
- The 4 passing cases were the S3 measurement (the file route is already faithful) and
  the three PRESERVE cases, which is what they are for: they pin the HTML pipeline that
  must not move, so they pass on both sides.

**GREEN (after the fix), 9 passed / 9:** the same URL route now stores 10 newlines, the
body byte-identical to the served bytes, `^[test.md:5-8]` resolving through the linter's
own `parseCitationLineRanges` and its `range.end <= lines` bound, and
`wiki.fenced_blocks` = 1 row (`kind: diagram`, `lang: mermaid`, the fence byte for byte)
with `wiki.fenced_block_chunks` = 1 row.

**The fix.** `servedAsMarkdown(contentType, url)` (`web.ts:66`) beside three named
constants (`:33` markdown content types, `:36` the one path-dependent type, `:39` the
markdown path extensions) and `mediaTypeOf` (`:50`, strips `; charset=…` and lowercases).
A markdown response returns the decoded body unchanged with the URL path as its title;
everything else takes the existing Readability+Turndown path unchanged. Nothing was
loosened in the fence detector, and no content type other than the three rules above
changed route.

**Still going through the old path, named for S6:** `text/plain` at a non-markdown path
(e.g. `/notes.txt` holding markdown, or a raw endpoint that serves markdown with no
extension), any server that mislabels a markdown document as `text/html`, and every
non-UTF-8 charset (the body is decoded with `response.text()`'s own charset handling, not
re-encoded). Also unaddressed: `application/octet-stream`, which some object stores answer
for a `.md` download.

### L3 — T5 (S5) delivered: the end-to-end pin, and its negative failing it

`test/ingest/markdown-block-search-pin.test.ts` — a new file, 224 lines (97 effective),
2 cases, inside the house ceilings. Commit `491279f6`.

**The route under test.** Both cases serve ONE document from a loopback
`node:http` server on an ephemeral port, at the extensionless path `/doc`, with
`Content-Type: text/markdown` — so the response's own label is the only thing that makes it a
markdown document (T4's rule) and not a filename convention. The document is ingested by the
real `ingestSource` (`services/ingest/service.ts:902`), which selects `web` and reaches
`ingestWeb` through `fetchContent`. The server is scoped to the case
(`withServedDocument(body, run)`), so neither case can answer the other's body.

**The tool.** `search_pages` is registered and called exactly as the other MCP search suites
do it — `searchPagesPayload(root, stackId, question)` (`test/fixtures/mcp-test-env.ts:264`),
which is `buildServer` over the production `registerWikiTools` plus `callTool` on the
registered handler, returning `structuredContent.result`. Nothing about the tool is faked.

**Envelope fields actually asserted**, quoted from `SearchPagesPayload`
(`packages/wiki/src/mcp/search-pages-payload.ts:39`) and the types it names:

- `population.block_chunks.considered` (`StorePopulation.considered`,
  `utils/search-discards.ts:75`) — asserted `> 0` on the faithful side, `=== 0` on the
  collapsed side;
- `population.block_chunks.returned` — asserted `0` on the collapsed side;
- `blocks` (the `BlockHit[]` field) — length 1 with `kind`, `lang`, `text`; empty on the
  collapsed side;
- `blocks[0].kind === "diagram"`, `blocks[0].lang === "mermaid"`, and
  `blocks[0].text === FENCE` where `FENCE` is the fence byte for byte, both fence lines and
  the two-space indentation included — the one assertion that a capture reading the fence but
  mangling the body could not satisfy;
- the two row counts beside the envelope, from `wiki.fenced_blocks` and
  `wiki.fenced_block_chunks` for the Stack: `{ blocks: 1, chunks: 1 }` faithful,
  `{ blocks: 0, chunks: 0 }` collapsed. Both are read, because "blocks captured, chunks not
  written" is a different defect from "capture never ran".

`assertPin(payload)` holds exactly the envelope assertions and is synchronous, so the
negative can hand it to `expect(() => …).toThrow()`.

**Per case: did it fail, and on which side.**

- Case 1, `returns the fence as a diagram block through the tool, byte for byte` — **did not
  fail on `f38dd104` in this run and was never run there.** It is green on this branch
  because of **T4**, not because of T5: T4's own RED on that commit measured
  `URL route stored: 0` newlines, so the fence sat mid-line, capture found no block and
  `considered` was 0. This case would have failed at `assertPin`'s FIRST assertion on the
  pre-fix commit; it says nothing new about the defect and is a pin against a regression.
- Case 2, `throws the SAME pin on the document collapsed the way the deployment received it`
  — **this is where S5's real RED lives**, and it was observed by calling `assertPin` directly
  on the collapsed side before the `toThrow()` wrapper was put back. Verbatim:

```
 ❯ test/ingest/markdown-block-search-pin.test.ts (2 tests | 1 failed) 374ms
   ✓ … returns the fence as a diagram block through the tool, byte for byte 230ms
   × … throws the SAME pin on the document collapsed the way the deployment received it 142ms
     → expected 0 to be greater than 0
⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯
 FAIL  test/ingest/markdown-block-search-pin.test.ts > S5: … > throws the SAME pin on the document collapsed the way the deployment received it
AssertionError: expected 0 to be greater than 0
 ❯ assertPin test/ingest/markdown-block-search-pin.test.ts:191:54
    191|   expect(payload.population.block_chunks.considered).toBeGreaterThan(0…
       |                                                      ^
    192|   expect(payload.blocks).toHaveLength(1);
    193|   expect(payload.blocks[0].kind).toBe("diagram");
 ❯ test/ingest/markdown-block-search-pin.test.ts:217:7
 ❯ withServedDocument test/ingest/markdown-block-search-pin.test.ts:116:5
```

That failure IS the pre-fix failure, reproduced without reverting anything: the collapsed
literal is the shape T4's RED measured the pre-fix URL route storing, so the same pin that
fails on this literal would have failed on the faithful document through the pre-fix route.
The literal is written out in the file and never produced by calling a production conversion,
so the negative cannot drift with the code it tests.

**GREEN, with the `toThrow()` wrapper in place:** `Test Files 1 passed (1)`,
`Tests 2 passed (2)` (7.25s).

**Gate friction worth recording.** The file first wrote its own suite-level server and the
pre-commit fallow gate failed the commit with one NEW clone group:
`test/ingest/markdown-block-search-pin.test.ts:105-130` vs
`test/ingest/markdown-url-faithful.test.ts:107-132` (26 identical lines). The codebase's own
answer to that finding is a shared fixture (see `stack-harness.ts` and `mcp-test-env.ts`
headers, both extracted for the same reason), but `test/fixtures/**` is outside T5's allowed
edit surfaces, so the server was re-scoped per case instead: `withServedDocument` serves one
body for the duration of one case, with no path map and no suite-level lifecycle. That is a
different contract from T4's eight-path suite server, not the same block re-worded, and the
gate then reported `0 duplication introduced`. **Reviewer note:** extracting a shared
`test/fixtures/loopback-markdown-server.ts` used by both ingest suites remains the tidier end
state and needs an edit surface this task did not have.

**Commit-slice advisory.** The pre-commit run reported `766 authored changed lines in 3
commits on fix/markdown-ingest-collapse since origin/main`. That is the branch's accumulated
divergence (`f38dd104` is the merge-base), not this slice: T5 itself is one new test file. The
slice-boundary decision belongs to the parent.

**What `search_pages` still cannot report, handed to T6 (S6).** The tool publishes
`population.block_chunks` (`considered`, `returned`) and `discards.block_chunks` (four
reasons), and `returned` is rows ADMITTED TO RANKING, not hits — but there is **no
`fenced_blocks` count anywhere on the envelope**. The block ROW count (the table above the
chunks) is unpublished, so `blocks captured > 0` with `chunks = 0` is indistinguishable from
`capture never ran`: both answer `considered: 0`. That is exactly the inference the deployment
had to make, and one more count would have said it outright. Nothing in this pin changes that.
