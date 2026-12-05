# markdown-ingest-collapse — branch fix/markdown-ingest-collapse
Status: open — S1-S2 unmeasured, S3 measured, S4 done (T4 committed), S5 done (T5 committed), S6 done (gap list written, T6 committed at 2a6bb1e6)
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
| T6 | S6 | gentle-ai-worker | 2a6bb1e6 |

- T1 — Step 0 verdict: where fenced_blocks rows, fenced_block_chunks rows and vector writes happen, with path:line; verdict on the "compile has no block stage" premise.
- T2 — measure the four DB counts (fenced_blocks and fenced_block_chunks, collapsed-source vs multiline-source) on a scratch stack built through the project's own pipeline; paste the scratch-stack recipe.
- T3 — locate the escaping/collapsing site with path:line and measure stored newline counts for the deployment-shaped route vs the local-file route.
- T4 — test-first fix upstream of blocks so a `.md` is stored byte-faithful, with the faithful-ingest pin (source line count equals file line count; a real span resolves).
- T5 — end-to-end pin through real ingest and real MCP `search_pages` on a mermaid fence (block rows, chunk rows, considered > 0, kind "diagram", lang "mermaid", byte-identical text) plus the deliberate-collapse negative that must fail.
- T6 — named gap list in this document: every ingest route still escaping/collapsing markdown, and every surface that cannot report fenced_blocks when only fenced_block_chunks is published.

## Gaps

Named rather than silently omitted (S6). Each entry says what it is, why it survives, where the
code is, and how a reader hits it. "Reachable" is judged against the MCP tool that is this
deployment's only route: `ingest_source`'s `source: z.string()` is described as
"URL (http/https) or absolute path to a .md/.txt file" (`packages/wiki/src/mcp/tools.ts:83`),
and every route below is one of those two things.

The T4 fix is unchanged by this section. `servedAsMarkdown`
(`packages/wiki/src/ingest/web.ts:66`) decides on three rules and nothing else: a declarative
markdown media type (`web.ts:33`), `text/plain` at a markdown path (`web.ts:36`, `:39`), and
everything else takes the HTML path. That allowlist IS the boundary of what G1-G5 below cover.

### 1. Ingest routes that can still escape or collapse markdown

**G1 — `text/plain` at a path that is not `.md`/`.markdown` still escapes and collapses.**
A raw-file endpoint serving markdown with no extension, or a `/notes.txt` whose body is
markdown, is `text/plain`; the third rule requires `extname(...)` to be one of the two markdown
extensions, so `servedAsMarkdown` returns false and the body takes `extractReadableContent`
(Readability, `web.ts:129-131`) then `convertToMarkdown` (Turndown, `web.ts:147-148`) at
`web.ts:171-173` — the pre-T4 damage, unchanged. Measured on this tree, not inherited: a
one-off `tsx` script calling `ingestWeb` against a loopback `node:http` server that answers
`text/plain; charset=utf-8` at `/notes.txt` with a mermaid document containing real newlines
returned

```text
/notes.txt -> "\\# Café \\`\\`\\`mermaid graph TD Alpha --> Beta \\`\\`\\`"
```

Every line lost, every metacharacter escaped, the fence mid-line, and even the fence body's two
leading spaces gone — so no fence is captured and no `^[notes.txt:NN]` span past line 1
resolves. **Reachable from `ingest_source`:** yes, any http/https URL.

**G2 — `application/octet-stream` answering a `.md` download still goes through the HTML path.**
Object stores and download endpoints routinely label every file `application/octet-stream`
whatever its name. That media type is neither in `MARKDOWN_CONTENT_TYPES` (`web.ts:33`) nor
`text/plain`, so `servedAsMarkdown` returns false at its first branch and the markdown body is
run through Readability + Turndown. Measured on this tree: the same mermaid document served at
`/download` with `application/octet-stream` returned the byte-for-byte same escaped one-line
string as G1. The `.md` in the URL is never consulted, because `MARKDOWN_PATH_EXTENSIONS`
(`web.ts:39`) is only reachable from the `text/plain` rule. **Reachable from `ingest_source`:**
yes, any http/https URL pointing at such an object.

**G3 — markdown mislabelled `text/html` is converted, and that is correct by design.**
A server that answers a markdown document with `text/html` gets the HTML pipeline, because the
response's own declaration decides and the extension does not. Listed here so no reader files it
as a defect: the fix's whole premise is that the label is authoritative (`Web` header comment,
`web.ts:1-13`), and reversing that for `text/html` would run the HTML extractor's job over
arbitrary pages. **Reachable from `ingest_source`:** yes, but this is the intended behaviour.

**G4 — markdown media types outside the two-entry allowlist are converted.**
`MARKDOWN_CONTENT_TYPES` (`web.ts:33`) is a closed set of `text/markdown` and `text/x-markdown`;
any other textual type a server uses for a markdown body (`application/markdown`, for one)
misses both rules and takes Readability + Turndown. The closed set is read from code and is
verified; which alias names actually occur in the wild is **not measured here** — no test in
this tree serves an alias other than `text/x-markdown`
(`test/ingest/markdown-url-faithful.test.ts:95`). **Reachable from `ingest_source`:** yes,
whenever a server picks an unlisted label.

**G5 — a non-UTF-8 body is decoded as UTF-8, whatever the declared charset says.**
`ingestWeb` reads the body with `response.text()` (`web.ts:165`) and `mediaTypeOf` deliberately
strips `; charset=…` before matching (`web.ts:50`, documented at `web.ts:44-49`), so a markdown
body labelled `charset=iso-8859-1` still takes the byte-faithful route. But `Response.text()`
decodes UTF-8 and drops invalid bytes: measured on this tree, a latin-1 `é` at `/latin1.md`
served as `text/markdown; charset=iso-8859-1` came back with U+FFFD replacement characters.
The line structure and the fence SURVIVE here — the damage is character-level, not the collapse
G1/G2 cause — but the stored body is no longer byte-identical to what was served, which breaks
the same `contentHash` and citation-span premise T4 established. **Reachable from
`ingest_source`:** yes, any URL whose bytes are not UTF-8.

**G6 — the `.txt` file route wraps the whole body in a fence, so a fence inside it is demoted.**
A `.txt` holding markdown, whose first 2048 bytes carry no speaker tags and fewer than three
timestamps, is not a transcript (`packages/wiki/src/services/ingest/source-detection.ts:153-155`)
and lands on the `file` adapter, which wraps it: `wrapPlainText`
(`packages/wiki/src/ingest/file.ts:34`) emits ```` ```\n<body>\n``` ````, applied at
`file.ts:134`. Block capture then reads that WRAPPER as the fence and the document's own closing
fence as its close — legitimate under the detector's rules, because a closing fence carries no
info string (`parseClosingFence`, `packages/wiki/src/utils/fenced-blocks.ts:241`, tail test
`CLOSING_TRAILER`, `:89`), so a ```` ```mermaid ```` line is content and the next bare
```` ``` ```` terminates. Measured on this tree by calling the real `extractFencedBlocks`
(`fenced-blocks.ts:127`) on the exact bytes the adapter stores, with a document whose only fence
is ```` ```mermaid ````: **capture DOES see it, and sees it wrong** —

```text
stored:   "```\n# Diagram\n\nProse before the fence.\n\n```mermaid\ngraph TD\n  Alpha --> Beta\n```\n\nProse after the fence.\n```"
captured: 1 block, kind "code", lang null,
          block = "```\n# Diagram\n\nProse before the fence.\n\n```mermaid\ngraph TD\n  Alpha --> Beta\n```"
.md control: 1 block, kind "diagram", lang "mermaid"
```

The `mermaid` label is consumed as content, the block is classified `code` with no lang, its
`text` is prose + fence rather than the fence, and the prose plus wrapper close after it produce
no block at all. The rows ARE written and `fenced_blocks_captured_at` IS stamped, so
`search_pages` on that source answers a `code` block that is mostly prose — a worse answer than
no block. **Reachable from `ingest_source`:** yes, an absolute `.txt` path.

**Checked and deliberately not listed.** The `.txt` transcript route returns the body as
`raw.trim()` (`packages/wiki/src/ingest/transcript.ts:128-130`): no escaping, no line loss, fences
intact. It trims the ends of the body, which is not this defect, and the `.md` file route stores
bytes unchanged (`file.ts:134`, measured in L2 as `file route stored: 10` newlines on both sides
of the fix). Neither is a gap.

### 2. Surfaces that cannot report `fenced_blocks`

**U1 — `search_pages` publishes the chunk population and nothing above it.**
The envelope carries exactly two block-related keys: `discards: SearchDiscardCounts`
(`packages/wiki/src/mcp/search-pages-payload.ts:49`) with its three stores — `page_body`,
`search_index`, `block_chunks` (`packages/wiki/src/utils/search-discards.ts:64`, none of them a
block-row store) — and `population: SearchStorePopulations`
(`search-pages-payload.ts:65`), each a `StorePopulation` of `considered`/`returned`
(`search-discards.ts:73-78`). Every one of those numbers counts `wiki.fenced_block_chunks`
rows. Nothing on the envelope counts `wiki.fenced_blocks` rows, the table above them.
Precisely why that blinds the caller: `returned` counts rows **admitted to ranking**, not hits
(`search-discards.ts:77`, restated at `packages/wiki/src/search/retrieval.ts:183-189`), so it can
ever only answer whether the CHUNK store held and ranked rows. "Capture wrote block rows and
chunk rows were never written" and "capture never ran on this path" therefore produce the SAME
payload — `{ considered: 0, returned: 0 }` with four zero discard buckets and no warning — which
is exactly the payload the deployment received.

**U2 — the tool's own description enumerates five states and cannot name the sixth.**
`search_pages`' description (`packages/wiki/src/mcp/wiki-read-tools.ts:141-155`) lists five
situations behind an empty `blocks`, and all five are states of the chunk store. State (i),
"the block index was read and holds no row for this Stack", merges the two states a reader must
tell apart. The documentation is therefore not merely incomplete: written against today's
fields it cannot be made correct, and a caller who trusts it concludes the body held no fence
when the body may have held one and capture never ran on it.

**U3 — the datum that separates those two states is already STORED, and already READ, just not
published.** `wiki.source_documents.fenced_blocks_captured_at` exists
(`packages/wiki/src/dimensions/wiki/migration_wiki_fenced_blocks.sql:144`, with the
measured-zero rationale at `:136-143`) and is stamped unconditionally by `markCaptured`
(`packages/wiki/src/utils/fenced-blocks-store.ts:413-417`), called at the end of every capture
(`fenced-blocks-store.ts:106`) inside the transaction that writes the source row
(`packages/wiki/src/dimensions/wiki/source-documents-store.ts:361`) — so a body with no fence
gets a timestamp and zero rows, and only a never-measured source keeps NULL. Production code
already consumes it: it is selected as `capture_pending` and used to decide whether to re-capture
(`source-documents-store.ts:213-219`, `:242`, `:250`, `:280`). Measured in L2/T5: the collapsed
source had 0 block rows and 0 chunk rows WITH a stamped marker. **The missing thing is
publication of an existing column, not a new measurement** — and it is the one field that would
have made the deployment's diagnosis a read instead of an inference.

**U4 — no other surface publishes a block count either, so there is nowhere to fall back to.**
`grep -rn "fenced_blocks" packages/wiki/src/services packages/wiki/src/commands
packages/wiki/src/mcp packages/wiki/src/linter packages/api/src/host/api.ts` returns no
non-test production hit: the compile report, the CLI and the HTTP host say nothing about blocks.
The compile's `dimensions` list reports only the dimensions that compile (`kg`, `wiki`), which
T1's verdict established is not evidence of a missing stage and still publishes no block count.
The lint that produced the deployment's ~200 findings prints the collateral measurement and not
the cause — `Claim-level span ^[…:NNN] is out of bounds (source has only ${lineCount} lines)`
(`packages/wiki/src/linter/rules-citations.ts:184`) reports the mangled source's line count but
no fence count, so it shows the collapse and cannot name it.

**One closing line.** A single additional published field — the `wiki.fenced_blocks` row count
beside `population.block_chunks`, plus the `fenced_blocks_captured_at` marker already stored for
that source — would have told the deployment outright that capture HAD run and found no fence in
the body, sending the reader straight to the collapsed source, instead of leaving that inference
to be made from `considered: 0`.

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

### L4 — T6 (S6) delivered: the named gap list

`## Gaps` written above, doc-only, no source or test touched. Six ingest entries (G1-G6), four
surface entries (U1-U4) and one closing line.

**Verified against the CURRENT tree, not inherited.** T4's commit `9758c1ea` is the tree these
claims are read from, and four of them were measured live rather than read off a comment:

- G1 (`text/plain` at `/notes.txt`) and G2 (`application/octet-stream` at `/download`): a
  one-off `tsx` script calling the real `ingestWeb` against a loopback `node:http` server
  returned the escaped one-line body for both, quoted in G1.
- G5 (declared charset ignored): same script, `text/markdown; charset=iso-8859-1` carrying a
  latin-1 `é`, came back with U+FFFD replacements. The fence survived — the gap is
  character-level, and the entry says so rather than overclaiming a collapse.
- G6 (`.txt` wrapper fence): called the real `extractFencedBlocks`
  (`packages/wiki/src/utils/fenced-blocks.ts:127`) on the exact bytes `wrapPlainText`
  (`file.ts:34`) produces. Result quoted in G6: one block, `kind: "code"`, `lang: null`, text =
  prose + fence; the `.md` control on the same document yields `diagram`/`mermaid`.

U1-U4 are code-verified: `search-pages-payload.ts:49`/`:65`, `search-discards.ts:64`/`:73-78`,
`wiki-read-tools.ts:141-155`, `migration_wiki_fenced_blocks.sql:144`,
`fenced-blocks-store.ts:106`/`:413-417`, `source-documents-store.ts:213-219`/`:242`/`:250`/`:280`/`:361`.
The `grep` behind U4 (no non-test production hit for `fenced_blocks` outside `dimensions/` and
`utils/`) was run on this tree.

**Inherited from L2/L3, and labelled as such in the entry that leans on it.** The one measured
datum `## Gaps` relies on without re-measuring it is U3's "the collapsed source had 0 block rows
and 0 chunk rows WITH a stamped marker": it needs a live Stack and a database run, which T6's
tool constraints (no vitest; another agent holds that slot) do not allow. The column, the
unconditional stamp and the fact that production reads it back as `capture_pending` were all
re-verified in code here.

**Dropped from L2's "still going through the old path" list:** nothing named there turned out to
be already fixed — all four survivors (G1, G2, G5 and the `text/html` case) are still true, and
the `text/html` one is recorded as correct-by-design (G3) rather than as a defect. One wording
correction: L2 described the non-UTF-8 case as "`response.text()`'s own charset handling", which
reads as though the declared charset is honoured. It is not — measured here, the bytes are UTF-8
decoded and invalid ones become U+FFFD — so G5 states the gap as it actually behaves.
**Added that
L2/L3 did not have:** G4 (the allowlist is closed, so any unlisted markdown media type converts —
with the honest note that the alias names are not measured here), G6 in full (the `.txt` wrapper
fence, its measured misclassification and truncation), U2 (the tool's description cannot be made
correct against today's fields), and U4 (no other surface publishes a block count, so there is no
fallback).
