# markdown-ingest-collapse — branch fix/markdown-ingest-collapse
Status: open — every spec is now recorded, none is merely claimed. S1 and S2 are measured in `## Measurements` (T1, T2); S3's site and both newline counts are there too (T3); S4 is done (T4 9758c1ea, extended by T7 2d7a0b39, narrowed by T8 81623f6e); S5 is done (T5 491279f6); S6 is done (the gap list below, T6 2a6bb1e6). What is still open: the gaps themselves, which are named there rather than fixed, and T5's reviewer note that the two ingest suites still carry their own loopback servers (a shared `test/fixtures/loopback-markdown-server.ts` needs an edit surface no task had). T9 (2274db63, plus this document) fixed the record itself and added the two missing pins; it changed no production source.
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
| T1 | S2 | gentle-ai-explore | recorded in `## Measurements` |
| T2 | S1 | gentle-ai-verify | recorded in `## Measurements` |
| T3 | S3 | gentle-ai-explore | recorded in `## Measurements` |
| T4 | S4 | gentle-ai-worker | 9758c1ea |
| T5 | S5 | gentle-ai-worker | 491279f6 |
| T6 | S6 | gentle-ai-worker | 2a6bb1e6 |
| T7 | S4 (extended) | gentle-ai-worker | 2d7a0b39 |
| T8 | S4 (narrowed) | gentle-ai-worker | 81623f6e |
| T9 | S1, S2, S3 (record); S4 (pins) | gentle-ai-worker | 2274db63 (tests), this document (the record) |

- T1 — Step 0 verdict: where fenced_blocks rows, fenced_block_chunks rows and vector writes happen, with path:line; verdict on the "compile has no block stage" premise.
- T2 — measure the four DB counts (fenced_blocks and fenced_block_chunks, collapsed-source vs multiline-source) on a scratch stack built through the project's own pipeline; paste the scratch-stack recipe.
- T3 — locate the escaping/collapsing site with path:line and measure stored newline counts for the deployment-shaped route vs the local-file route.
- T4 — test-first fix upstream of blocks so a `.md` is stored byte-faithful, with the faithful-ingest pin (source line count equals file line count; a real span resolves).
- T5 — end-to-end pin through real ingest and real MCP `search_pages` on a mermaid fence (block rows, chunk rows, considered > 0, kind "diagram", lang "mermaid", byte-identical text) plus the deliberate-collapse negative that must fail.
- T6 — named gap list in this document: every ingest route still escaping/collapsing markdown, and every surface that cannot report fenced_blocks when only fenced_block_chunks is published.
- T7 — extend `servedAsMarkdown` so a `.md`/`.markdown` path whose media type is absent or exactly `application/octet-stream` is stored byte-faithfully, provided the body does not open as HTML; new RED-first cases through the real URL route, the four PRESERVE cases, and the two test-hardening fixes an independent verifier found.
- T8 — close the one change-caused difference an independent verifier measured (an empty or whitespace-only body at an unlabelled `.md` path must keep the baseline `Could not extract readable content from <url>` failure, not the downstream minimum-content one), pin CRLF bodies byte-identically, and correct three Gaps imprecisions (G4's rule count, G2b's uniform "collapses", L5's line numbers). Re-measured with a differential that INCLUDES empty and whitespace-only bodies.
- T9 — make this document's own record true for S1 and S2: measure the four counts on a scratch stack and write the S1 recipe and the S2 sites down with re-checked `path:line`, correct the Status line and the task rows that said `—`, fix the `web.ts` citations that had drifted, mark L3's stack frame as historical, and add the two pins the existing tables left out (the fourth empty-body shape, and an upper-case `.MD` path). No production source.

- **T7 exists because T4 was incomplete.** An independent verifier measured, on T4's own tree, that a `.md` served as `application/octet-stream` and a `.md` served with NO `Content-Type` BOTH still collapsed to 0 newlines. A raw-file endpoint and an object-store download answer exactly like that, so the ruling that "a `.md` must be stored byte-faithful" (S4) had a hole in the deployment shape it was written for. S4 is therefore not satisfied by T4 alone.

## Measurements

S1 and S2 were measured before the fix landed and then never written down here, so for a while this
document said they were unmeasured while T1 and T2 carried a bare `—`. That is a false record, not a
missing one, and this section replaces it. Everything below was measured on this branch at
`81623f6e`, and every `path:line` was re-read against the current tree while writing it: line numbers
drift, and a citation that no longer resolves is the same defect as an unmeasured claim.

### S1 — the four counts, measured

**The scratch-stack recipe, copy-pasteable.** Nothing below touches an operator database, and no
temporary file lands in the worktree:

```bash
# 1. A scratch copy of the tree. `.git` and `.llmwiki` are excluded on purpose: the second
#    holds a previous run's database pointer, and the whole point is to provision a fresh one.
SCRATCH=$(mktemp -d /tmp/t9-s1-XXXXXX)
tar --exclude=./.git --exclude=./.llmwiki -cf - . | (cd "$SCRATCH" && tar xf -)

# 2. `node_modules` is REUSED from a sibling worktree with the identical pnpm-lock.yaml, so
#    nothing is installed and no network is touched.
ln -s "$PWD/node_modules" "$SCRATCH/node_modules"

# 3. Every cache and every temp file is redirected INSIDE the scratch copy.
mkdir -p "$SCRATCH/.home" "$SCRATCH/.tmp" "$SCRATCH/.ncc"
cd "$SCRATCH"
export HOME="$SCRATCH/.home" TMPDIR="$SCRATCH/.tmp" NODE_COMPILE_CACHE="$SCRATCH/.ncc"

# 4. Direct invocation. NOT `pnpm exec vitest`: pnpm's corepack shim fetches its pinned package
#    manager over the network and prunes packages as a side effect of doing so.
node node_modules/vitest/vitest.mjs run test/ingest/<probe>.test.ts
```

`LLMWIKI_TEST_DATABASE_URL` stays unset, so `test/global-setup.ts` (through
`test/fixtures/testcontainers-postgres.ts`) provisions its OWN `pgvector/pgvector:pg16` container on a
random port and refuses any server it did not start. The run says which one it started:
`[test-database] started pgvector/pgvector:pg16 container … on postgres://test:test@localhost:33655/test`.
Provisioning publishes `.llmwiki/test-database.json` wherever it runs, which is the second reason the
scratch copy exists.

The probe is a throwaway file that lives only in the scratch copy and is never committed. It is
`test/ingest/markdown-block-search-pin.test.ts`'s harness verbatim — `useSearchStackFixture`, one real
loopback `node:http` server per document, the real `ingestSource` — plus the two columns S1 needs and
S5 never read: the capture marker and the chunk vector. **DOC-A** is the collapsed literal S5's
negative already uses (escaped `\#`, escaped backticks, `\*\*`, the fence mid-line, one line);
**DOC-B** is the same document with real newlines. Both are served as `text/markdown`, so the
response's own label is the only thing that makes them markdown.

**The four counts.** "body newlines" is the stored body with the pipeline's frontmatter removed
(`buildDocument` writes the frontmatter, then a blank line, then the body, then one trailing newline,
so the envelope and that trailing newline are both stripped), which is why DOC-A reads 0 and not 1.

| source | body bytes | body newlines stored | `wiki.fenced_blocks` | `wiki.fenced_block_chunks` | chunks with `vector` NULL | `fenced_blocks_captured_at` |
| --- | --- | --- | --- | --- | --- | --- |
| DOC-A collapsed (0 newlines, mid-line fence, escaped) | 360 | **0** | **0** | **0** | 0 | **STAMPED** |
| DOC-B faithful (same fences, real newlines) | 195 | **10** | **1** | **1** | **1** | **STAMPED** |
| DOC-B through the file route (control) | 195 | 10 | 1 | 1 | 1 | STAMPED |

The one block row DOC-B wrote is the fence and nothing else, and its single chunk row carries the same
text with `vector` still NULL:

````text
block: kind=diagram  lang=mermaid  block="```mermaid\ngraph TD\n  Alpha --> Beta\n```"
chunk: text = that same fence, vector is null
````

The marker is STAMPED on the COLLAPSED source — a timestamp with zero
rows — which is the measured zero the column exists for: `markCaptured`
(`packages/wiki/src/utils/fenced-blocks-store.ts:413`, its `set fenced_blocks_captured_at = now()` at
`:416`) runs at the end of every capture.

**The SQL.** The scoping columns are read from the catalogue rather than assumed:

```sql
select table_name, column_name from information_schema.columns
where table_schema = 'wiki' and table_name in ('fenced_blocks', 'fenced_block_chunks')
order by table_name, ordinal_position;
```

Both tables open with `stack_id` and `source_identity` — `fenced_blocks`
(`id, stack_id, source_identity, content_hash, occurrence, position, block, kind, lang, created_at, updated_at`)
and `fenced_block_chunks`
(`stack_id, source_identity, content_hash, occurrence, chunk_index, text, vector, created_at, updated_at`) — so the pair
below is a real column on both, not a guess. They are declared at
`packages/wiki/src/dimensions/wiki/migration_wiki_fenced_blocks.sql:77` (`stack_id`) and `:82`
(`source_identity`), and at
`packages/wiki/src/dimensions/wiki/migration_wiki_fenced_block_chunks.sql:84` (`stack_id`) and `:87`
(`source_identity`).

```sql
select d.source_identity,
       length(d.content) - length(replace(d.content, chr(10), ''))  as newlines,
       d.fenced_blocks_captured_at::text                           as marker,
       (select count(*) from wiki.fenced_blocks b
         where b.stack_id = d.stack_id and b.source_identity = d.source_identity)         as blocks,
       (select count(*) from wiki.fenced_block_chunks c
         where c.stack_id = d.stack_id and c.source_identity = d.source_identity)         as chunks,
       (select count(*) from wiki.fenced_block_chunks c
         where c.stack_id = d.stack_id and c.source_identity = d.source_identity
           and c.vector is null)                                                         as null_vectors
from wiki.source_documents d
where d.stack_id = :stack_id
order by d.source_identity;
```

**What it selected.** This is the FIRST of Step 1's three branches: both counts zero on the collapsed
source, rows on the faithful one, with the capture marker stamped. It rules out "capture never ran on
this path" — the marker is written only by a capture that completed — and it rules out "blocks
written without chunks" — the faithful source wrote one block and one chunk in the same call, and the
collapsed one wrote both as zero. The defect is therefore upstream: the fence detector cannot see a
fence that is not at line start, and the collapse that put it mid-line happened before the body was
stored.

### S2 — where each of the three rows is written

Re-checked on the current tree, function by function. The `vector` column is not a third writer of
rows: it is an `UPDATE` that can only fill rows ingest already created.

| Row | Written by | `path:line` | When |
| --- | --- | --- | --- |
| `wiki.fenced_blocks` block rows | `applyWrite`'s `insert` (the fresh-occurrence branch) | `packages/wiki/src/utils/fenced-blocks-store.ts:237`, in `applyWrite` (`:220`), from `captureSourceBlocks`' write loop (`:91`, loop `:101-104`) | INGEST |
| `wiki.fenced_block_chunks` chunk rows | `writeBlockChunks`' `insert`, with `vector` bound as the literal `null` | `packages/wiki/src/utils/fenced-blocks-store.ts:286` (the `null` at `:289`), in `writeBlockChunks` (`:277`), from the same loop (`:103`) | INGEST, same transaction |
| `wiki.fenced_block_chunks.vector` | `writeBlockChunkVectors`' `update` | `packages/wiki/src/utils/block-chunk-embeddings.ts:151-152`, in `writeBlockChunkVectors` (`:135`), from `refreshBlockChunkEmbeddings` (`:167`) via `safelyRefreshBlockChunkEmbeddings` (`:208`), called by the compile's embeddings stage at `packages/wiki/src/compiler/index.ts:914` | COMPILE, after `finalizeWiki` returns |

`captureSourceBlocks` runs on the SAME transaction that writes the source row: `saveSourceDocument`
(`packages/wiki/src/dimensions/wiki/source-documents-store.ts:304`) calls it at `:361`, inside the
`runInScope` transaction it opened at `:318`. The measured consequence is S1's `vector` NULL column:
immediately after ingest the chunk row exists with `vector IS NULL` (`null_vectors = 1`), and the only
statement in the tree that fills it matches `(stack_id, source_identity, content_hash, occurrence,
chunk_index, text)` — a key it must already find in order to update anything.

**Step 0's verdict, in one line.** The prior report's claim that "the compile has no block extraction
stage, therefore no stage writes `block_chunks`" is **REFUTED**: the compile's dimension list is
`["wiki", "kg"]` and nothing else (`packages/wiki/src/dimensions/activation.ts:128`,
`KNOWN_DIMENSIONS`), it reports the dimensions that COMPILE rather than the stages that exist, so the
absence of a block dimension is a reporting artefact and not a missing stage — and adding one would
not have fixed this, because the compile's block pass can only fill `vector` on rows ingest already
wrote.

### Step 2 evidence — the escaping/collapsing site, and both newline counts

The site is the HTML pipeline reached from `ingestWeb`. **Pre-fix** (`f38dd104`, the merge-base)
`ingestWeb` (`packages/wiki/src/ingest/web.ts:105`) called `response.text()` at `:107` with no look at
the response's content type and handed the body unconditionally to `extractReadableContent`
(Readability, defined `:76`) at `:108` and `convertToMarkdown` (Turndown, defined `:94`) at `:109` —
Readability + Turndown applied to markdown, which is exactly `\#`, `\*`, escaped backticks and every
newline collapsed. **Post-fix** (current tree) the same module reads the label at `:227`, returns a
markdown body unchanged at `:230`, and only a non-markdown body reaches `extractReadableContent`
(`:232`) and `convertToMarkdown` (`:234`); the decision is `servedAsMarkdown` (`:125`), whose third
rule's `return` is `:131`.

**The stored newline counts, both routes, measured.** Served document: 10 newlines.

| route | before the fix | on this tree |
| --- | --- | --- |
| URL route (`ingest_source` on an http/https URL) | **0** (T4's RED, quoted in L2: `[S3] served markdown: 10 newlines; URL route stored: 0; file route stored: 10`) | **10** (L5's S3 print, and measured again in the probe above) |
| local-file route (`ingest_source` on an absolute path) | 10 (L2) | 10 (L2, and the third row of the S1 table) |

The deployment's route is the URL route: `ingest_source`'s source string is a URL or an absolute path
(`packages/wiki/src/mcp/tools.ts:83`), the http/https branch goes to `fetchContent` and then
`ingestWeb`, and the file branch never did this damage.

## Gaps

Named rather than silently omitted (S6). Each entry says what it is, why it survives, where the
code is, and how a reader hits it. "Reachable" is judged against the MCP tool that is this
deployment's only route: `ingest_source`'s `source: z.string()` is described as
"URL (http/https) or absolute path to a .md/.txt file" (`packages/wiki/src/mcp/tools.ts:83`),
and every route below is one of those two things.

The T4 fix, T7's extension of it and T8's narrowing of that extension are unchanged by this
section. `servedAsMarkdown` (`packages/wiki/src/ingest/web.ts:125`) decides on four rules and
nothing else: a declarative markdown media type (`web.ts:40`), `text/plain` at a markdown path
(`web.ts:43`, `:46`), a markdown path whose media type is absent or `application/octet-stream`
and whose body neither opens as HTML nor trims to nothing (`web.ts:52`, `:85`, `:102`, `:131`),
and everything else takes the HTML path. That allowlist IS the boundary of what G1-G6 below
cover.

### 1. Ingest routes that can still escape or collapse markdown

**G1 — `text/plain` at a path that is not `.md`/`.markdown` still escapes and collapses.**
STILL TRUE AFTER T7, and deliberately untouched by it. A raw-file endpoint serving markdown
with no extension, or a `/notes.txt` whose body is markdown, is `text/plain`; the second rule
requires `extname(...)` to be one of the two markdown extensions, so `servedAsMarkdown` returns
false and the body takes `extractReadableContent` (Readability, defined `web.ts:190`) then
`convertToMarkdown` (Turndown, defined `web.ts:208`), called at `web.ts:232-234` — the pre-T4
damage. T7 cannot reach it: its fourth rule reads ONLY an absent or octet-stream media type, so
a response that says `text/plain` never consults it. Measured on this tree before T7, not
inherited: a one-off `tsx` script calling `ingestWeb` against a loopback `node:http` server that
answers `text/plain; charset=utf-8` at `/notes.txt` with a mermaid document containing real
newlines returned

```text
/notes.txt -> "\\# Café \\`\\`\\`mermaid graph TD Alpha --> Beta \\`\\`\\`"
```

Every line lost, every metacharacter escaped, the fence mid-line, and even the fence body's two
leading spaces gone — so no fence is captured and no `^[notes.txt:NN]` span past line 1
resolves. **T7 did not move this route:** the 252-cell differential recorded in L5 (4 bodies ×
9 media types × 7 paths, pre-T7 module against the changed one) reports every `text/plain` cell
byte-identical in both, `/notes.txt` included. **Reachable from `ingest_source`:** yes, any
http/https URL.

**G2 — the octet-stream hole T7 closed, and the two boundaries that remain.**
The reported hole is CLOSED: a `.md`/`.markdown` path (lowercased, query and fragment stripped)
whose media type is absent or exactly `application/octet-stream`, carrying a body that neither
opens as HTML nor trims to nothing, is stored byte-faithfully — the third rule at `web.ts:131`,
pinned by
`test/ingest/markdown-unlabelled-md-path.test.ts` through `ingestSource` on a loopback server
(byte equality, plus newline count). Object stores and download endpoints routinely label every
file that way, which is why this belonged in the fix rather than in this list. What STILL holds
after T7 is narrower, and is named here in two parts:

- **G2a — the same unlabelled body at a path that is NOT `.md`/`.markdown` still converts.**
  `/download`, `/notes`, an extension-less route: `MARKDOWN_PATH_EXTENSIONS` (`web.ts:46`) is a
  precondition of the third rule, so an octet-stream markdown document at such a path takes
  Readability + Turndown exactly as before — one collapsed escaped line. Pinned as PRESERVE in
  the same file rather than fixed. Measured on this tree: the same mermaid document served at
  `/download` with `application/octet-stream` returns the byte-for-byte same escaped one-line
  string as G1. A caller who cannot put an extension on the route is still exposed.
  **Reachable from `ingest_source`:** yes, any http/https URL.
- **G2b — an unlabelled `.md` whose body OPENS AS HTML is still extracted, and it does not fail
  the same way twice.** This is the body-sniff (`looksLikeHtml`, `web.ts:85`) paying for itself
  in both directions. An HTML page served at a `.md` path with no label must not be stored as
  raw markup, and it is not (the PRESERVE case in the same file). The cost: a markdown document
  whose FIRST non-whitespace character is `<` is read as HTML, because nothing in the response
  distinguishes it from a page. Measured on this tree — one-off `tsx` script, real `ingestWeb`,
  loopback server, no `Content-Type`, path `/doc.md` — the damage is NOT uniform, so both halves
  are named instead of one being smoothed into a single "collapses":

  - **The better half — an HTML block that CLOSES before the prose keeps its line structure.**
    A body opening `<div align="center">` and closing it before the markdown arrives
    (`<div align="center">\n\n# Title\n\n</div>\n\nProse paragraph after the div.\n`) is
    stored as `"\\# Title\n\nProse paragraph after the div."` — **2 newlines**, so the paragraph
    boundary survives and only the metacharacters are escaped. A `div` holding an image and
    closing there keeps 2 newlines as well, with the image kept and the heading and prose
    merged onto one line.
  - **The worse half — an opening construct that never closes LOSES its content.**
    `<!-- comment -->\n\n# Title\n\nProse paragraph.` and
    `<https://example.com>\n\n# Title\n\nProse paragraph.` both store
    `"\\# Title Prose paragraph."` — **0 newlines, and the opening line is simply gone**: the
    autolink's URL and the comment's payload never reach the source, so no citation can point at
    them and no reader can recover them from the stored document. An unclosed
    `<div align="center">` behaves the same way (0 newlines, `"\\# Title Prose paragraph."`,
    everything the div would have wrapped either merged into the line or dropped).

  So "a body that opens with `<` collapses" is the wrong shape of statement: some of those
  bodies keep their paragraph breaks under an escaped heading, and the ones whose opening
  construct does not close lose that construct's text outright. Both are real, and the second
  is the one a reader must not be told to ignore. Every HTML DOCUMENT opens with `<!doctype`,
  `<html`, or a tag, so the sniff is sound for the case it was written for; a body that opens
  with prose before its markup is the shape it misses, and at an unlabelled `.md` path the
  extension is better evidence than a text-with-markup fragment.
  **Reachable from `ingest_source`:** yes, any http/https URL.

**G3 — markdown mislabelled `text/html` is converted, and that is correct by design.**
A server that answers a markdown document with `text/html` gets the HTML pipeline, because the
response's own declaration decides and the extension does not. Listed here so no reader files it
as a defect: the fix's whole premise is that the label is authoritative (`Web` header comment,
`web.ts:1-22`), and reversing that for `text/html` would run the HTML extractor's job over
arbitrary pages. The third rule deliberately does not read `text/html`, so a `.md` path served
as `text/html` keeps the extraction pipeline byte for byte. **Reachable from `ingest_source`:**
yes, but this is the intended behaviour.

**G4 — markdown media types outside the two-entry allowlist are converted.**
`MARKDOWN_CONTENT_TYPES` (`web.ts:40`) is a closed set of `text/markdown` and `text/x-markdown`;
any other textual type a server uses for a markdown body (`application/markdown`, for one) is
claimed by NONE of the three markdown rules — not the declarative allowlist (`web.ts:40`), not
`text/plain` (`web.ts:43`), not the path-based unlabelled rule (`web.ts:131`) — so it reaches
the fourth rule, which is the HTML path, and takes Readability + Turndown. With four rules and a
fallback there is no third outcome: every response is claimed by one of the first three or is
HTML as far as this module is concerned. The closed set is read from code and is
verified; which alias names actually occur in the wild is **not measured here** — no test in
this tree serves an alias other than `text/x-markdown`
(`test/ingest/markdown-url-faithful.test.ts:96`). **Reachable from `ingest_source`:** yes,
whenever a server picks an unlisted label.

**G5 — a non-UTF-8 body is decoded as UTF-8, whatever the declared charset says.**
`ingestWeb` reads the body with `response.text()` (`web.ts:226`) and `mediaTypeOf` deliberately
strips `; charset=…` before matching (`web.ts:69`, documented at `web.ts:60-70`), so a markdown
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

- Case 1, `returns the fence as a diagram block through the tool, byte for byte` — **the
  independent verifier RAN it on the baseline `f38dd104` and it FAILS there with
  `expected 0 to be greater than 0`**; it was not run on the baseline in this task's own
  session, which is what this line originally said. It is green on this branch because of
  **T4**, not because of T5: T4's own RED on that commit measured `URL route stored: 0`
  newlines, so the fence sat mid-line, capture found no block and `considered` was 0. So it
  is a genuine two-sided pin — failing on the pre-fix commit, passing after T4 — and it says
  nothing new about the defect only in the sense that T4 already covers the cause.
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

**That frame is HISTORICAL.** Its line numbers are the file as it stood at commit `491279f6`, not
addresses that resolve at HEAD: L5 narrowed this negative's matcher and later edits moved every line
below the header, so `:217` and `:116` no longer name this call site and a reader must not be told
they do. L3's substance -- the mechanism, the literal, and what it is not byte-exact about -- is
unchanged by the drift. The reproducible verbatim quote is L6's: its RED block was taken on
`81623f6e`, where the unlabelled-`.md` suite's own failure reads `:276:11` and `inServed:123`; on T9's
tree those same two calls sit at `:297` and `:132`, because T9 added 21 lines above them. Every
test-file line number in L4-L6 is a position in the file at its own commit, and none of them is
offered as an address at HEAD.

That failure is the pre-fix MECHANISM, reproduced without reverting anything — **same mechanism,
not byte-exact**, and the difference is measurable. The collapsed literal is NOT what the
pre-fix URL route actually stored: it wraps the arrow's operands in escaped backticks
(`\`Alpha\` --> \`Beta\``), it carries an extra `\*\*emphasis\*\*` sentence, and it is ONE line
where the deployment's own source had NINE. What it reproduces is the shape — escaped
metacharacters, every newline collapsed, the fence mid-line — which is what `assertPin` reacts
to (its first assertion is the block population `> 0`, and a mid-line fence yields no block at
all). The literal is written out in the file and never produced by calling a production
conversion, so the negative cannot drift with the code it tests; the byte-exact pre-fix body
is measured by T4's RED (`URL route stored: 0` newlines), not by this literal.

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

### L5 — T7 delivered: the unlabelled `.md` route, and two test-hardening fixes

Commit `2d7a0b39`. `fix(ingest): store an unlabelled .md download byte-faithfully`.

**Why T4 was not enough.** An independent verifier measured on T4's own tree that a `.md`
served as `application/octet-stream` AND a `.md` served with no `Content-Type` at all both
stored 0 newlines with the fence mid-line — the reported defect, still reachable through the
two routes an object store and a bare raw-file endpoint answer with. S4 ("a `.md` must be
stored byte-faithful") was therefore not satisfied.

**The rule, as implemented.** `servedAsMarkdown(contentType, url, body)`
(`packages/wiki/src/ingest/web.ts:106-112`) keeps its shape and gains one clause:

```ts
const mediaType = mediaTypeOf(contentType);
if (MARKDOWN_CONTENT_TYPES.has(mediaType)) return true;
const atMarkdownPath = MARKDOWN_PATH_EXTENSIONS.has(extname(safePathname(url)).toLowerCase());
if (mediaType === PLAIN_TEXT_CONTENT_TYPE) return atMarkdownPath;
return atMarkdownPath && UNLABELLED_MEDIA_TYPES.has(mediaType) && !looksLikeHtml(body);
```

with three named constants — `UNLABELLED_MEDIA_TYPES` = `{"", "application/octet-stream"}`
(`web.ts:51`), `HTML_OPENING` = `"<"` (`web.ts:54`), `BYTE_ORDER_MARK` = `"\uFEFF"` (`web.ts:57`) —
and one small predicate, `looksLikeHtml(body)` (`web.ts:84`): strip one optional leading BOM,
`trimStart()`, then test the first character against `HTML_OPENING`. Declared markdown types
are unchanged; `text/plain` is unchanged; `text/html` and every other type never reach the new
clause, so they keep Readability + Turndown byte for byte. Function is 7 lines, every helper
well under 40, no `any`.

**RED, verbatim — 3 failed / 3 passed** on `test/ingest/markdown-unlabelled-md-path.test.ts`
(new file) before the change. Line numbers are the ones reproducible in the file as T8 commits it
(they were `:201`, `:210`, `:218`, `:226` and `inServed:112` at `2d7a0b39`, before T8's header note
shifted the file by 11 lines):

```text
 FAIL  test/ingest/markdown-unlabelled-md-path.test.ts > T7: a markdown document whose response does not label it > stores a .md path served as application/octet-stream byte-faithfully
AssertionError: expected +0 to be 11 // Object.is equality

- Expected
+ Received

- 11
+ 0

 ❯ expectStoredAsServed test/ingest/markdown-unlabelled-md-path.test.ts:212:33
    212|   expect(countNewlines(stored)).toBe(countNewlines(DOC));
 ❯ test/ingest/markdown-unlabelled-md-path.test.ts:221:9
 ❯ inServed test/ingest/markdown-unlabelled-md-path.test.ts:123:5

 FAIL  test/ingest/markdown-unlabelled-md-path.test.ts > T7: … > stores a .markdown path with NO Content-Type byte-faithfully
AssertionError: expected +0 to be 11 // Object.is equality
 ❯ expectStoredAsServed test/ingest/markdown-unlabelled-md-path.test.ts:212:33
 ❯ test/ingest/markdown-unlabelled-md-path.test.ts:229:9

 FAIL  test/ingest/markdown-unlabelled-md-path.test.ts > T7: … > stores a .md path with NO Content-Type byte-faithfully
AssertionError: expected +0 to be 11 // Object.is equality
 ❯ expectStoredAsServed test/ingest/markdown-unlabelled-md-path.test.ts:212:33
 ❯ test/ingest/markdown-unlabelled-md-path.test.ts:237:9

 Test Files  1 failed (1)
      Tests  3 failed | 3 passed (6)
```

Which cases failed: the three new T7 cases (octet-stream at `/download.md`, no-`Content-Type` at
`/notes.markdown`, no-`Content-Type` at `/notes.md`) — each on the newline-count assertion, so
each is a genuine RED, not a case that was passing already. The three cases that passed are the
PRESERVE ones, exactly as designed: they pin behaviour that must not move, so they pass on both
sides of the change.

**GREEN, verbatim — 6 passed / 6:** `Test Files 1 passed (1)`, `Tests 6 passed (6)`, 643 ms.

**The four PRESERVE results, one case each** (`test/ingest/markdown-unlabelled-md-path.test.ts`,
`PRESERVE: the unlabelled-.md rule does not widen to anything else`):

1. HTML body at a `.md` path with NO `Content-Type` → still Readability + Turndown
   (`## Downloaded Heading`, no `<h1>`). This is the body-sniff doing its job; passing on both
   sides, as a preserve case must.
2. HTML at a `.md` path as `text/html` → already covered by
   `markdown-url-faithful.test.ts`'s `/html-at-md.md` case; NOT duplicated here, and confirmed
   green in that suite's 12/12 run below.
3. `.md` path served `text/plain` → still raw (`expectStoredAsServed`), unchanged by the new
   clause, which reads only an unlabelled media type.
4. `application/octet-stream` at a NON-markdown path (`/download`) → still converts: `stored`
   is not the served bytes, 0 newlines, leading `\#`. This pins the extension precondition —
   it is the cell a rule without `atMarkdownPath` would claim — and records G2a as still true.

**Test hardening (the verifier's defects 2 and 6).**

- `test/ingest/markdown-url-faithful.test.ts` gains three matrix rows, all passing on both sides
  by design (a regression guard, not a RED): `Text/Markdown; charset=utf-8` at `/cased.md`,
  `text/plain` at `/UPPEREXT.MD`, and `text/plain` at `/doc.MD?token=x`. They exist so a
  refactor that compared the raw header, or called `extname` on the whole URL, cannot regress
  silently. The suite then ran `12 passed / 12` (was 9), with S3's own measurement printed:
  `[S3] served markdown: 10 newlines; URL route stored: 10; file route stored: 10`.
  The query-string row is keyed in the suite's `SERVED` map by PATH only (`/doc.MD`), because
  the suite looks responses up by `pathname` — the first attempt keyed it by `/doc.MD?token=x`
  and the case failed with a 404 from its own server, which is a test bug and not a defect
  signal; it was fixed before the run that is recorded here.
- `test/ingest/markdown-block-search-pin.test.ts`: the negative's `toThrow()` is now
  `toThrow(/to be greater than 0/)`, so it can never pass on an unrelated throw from further
  down `assertPin`. Confirmed green (`2 passed / 2`), and the L3 note about "the `toThrow()`
  wrapper" now means this narrowed matcher.

**`vitest related --run packages/wiki/src/ingest/web.ts`: green, 161 files / 800 tests passed**
(167 s), after the focused runs above. `pnpm exec tsc --noEmit` clean; `pnpm run lint` clean
(`no regression`); the pre-commit fallow gate passed with `0 duplication introduced`.

**One differential check, because the change touches a shared helper.** `servedAsMarkdown` is
reached by every web ingest, so the pre-T7 module (`git show HEAD:...web.ts`, copied to a
`mktemp -d` scratch outside the worktree with `node_modules` symlinked) and the changed module
were run side by side over 4 bodies × 9 media types × 7 paths = **252 cells**, comparing title,
newline count, length and the body prefix. Result: **9 differences, all intended** — the
markdown body under `(no header)`, `""` and `application/octet-stream` at `.md`, `.markdown` and
`.MD`, each from `0 newlines / escaped` to `7 newlines / byte-faithful`. Every other cell was
identical, including HTML at a `.md` path with no label (sniffed), `application/json`,
`text/html`, `text/plain` at every path, and a markdown body that OPENS with `<div align=…>`
(see G2b — still converted, before and after). Scratch directory removed.

**Gaps updated, and why.** G1 (`text/plain` at a non-markdown path) still holds and now says so
explicitly, with the reason T7 cannot reach it (the fourth rule reads only an absent or
octet-stream media type) and the differential cell that proves its behaviour did not move. G2 is
rewritten: the octet-stream/absent-label `.md` hole is recorded as CLOSED with the pin that
holds it (a Gaps entry claiming a fixed gap would be a lie in the other direction), and what
still holds is named as G2a (the same body at a NON-markdown path — the surviving gap the
parent's instruction named) and G2b (the body-sniff boundary: an unlabelled `.md` whose body
opens as HTML is extracted, and so is markdown that opens with an HTML block, measured in the
differential as unchanged). Every `web.ts` line reference in `## Gaps` was re-pointed at the
post-T7 file, and the intro paragraph now says four rules rather than three.

**L3 corrected (the verifier's defects 3 and 4).** Its negative was described as a byte-exact
reproduction of the pre-fix stored body; it is not — it adds `\`Alpha\` --> \`Beta\`` and an
emphasis sentence, and is 1 line where production reported 9 — so L3 now says "same mechanism,
not byte-exact". And its claim that the S5 happy path "was never run" on the baseline is
corrected: the verifier ran it there and it fails `expected 0 to be greater than 0`. The pin
itself is untouched.

**Body-sniff soundness, stated rather than hidden.** The heuristic is sound for the case it was
written for: an HTML document opens with `<!doctype`, `<html`, or a tag, after at most a BOM and
whitespace. Its known boundary is G2b — a markdown document that OPENS with an HTML block, and a
body that opens with prose before its markup, are read the other way. Neither is the reported
defect, both are recorded, and neither is silently assumed away.

**Commit-slice advisory (for the parent).** The pre-commit report says `1402 authored changed
lines in 7 commits since origin/main` — the branch's accumulated divergence, not this slice
(T7 is one source file plus three test files, ~230 effective lines). The slice-boundary decision
and whether to run native review on `2d7a0b39` remain the parent's.

### L6 — T8: the empty-body difference closed, CRLF pinned, three doc corrections

Commit `81623f6e` (code + tests); this log entry and the three Gaps/Log corrections are the
docs commit. An independent verifier measured, on T7's own tree, one UNREQUESTED behaviour change and
three documentation imprecisions. Both were reproduced here before anything was touched.

**D1, reproduced first.** An EMPTY or whitespace-only body at an unlabelled `.md` path moved the
error a caller sees. Pre-T7 (`9758c1ea`) the body reached Readability and the ingest threw
`Could not extract readable content from <url>`; after T7 the rule claimed the body, returned
zero bytes of "markdown", and the ingest died on the downstream minimum-content guard,
`No readable content could be extracted from the source.` (`services/ingest/document.ts:61`).
Both fail and write 0 rows, so nothing was lost — but the message is part of the behaviour and
nobody asked for it to move.

**The fix, one line of predicate.** `carriesContent(body)` (`web.ts:102`), `body.trim() !== ""`,
is now a precondition of the third rule only:

```ts
if (!atMarkdownPath || !UNLABELLED_MEDIA_TYPES.has(mediaType)) return false;
return carriesContent(body) && !looksLikeHtml(body);
```

An empty body therefore takes the pre-existing extraction path, and fails there exactly as it did
before T7. No error message changed, `document.ts` was not touched, and the declared-markdown and
`text/plain` rules are unchanged by construction — they return before this clause is reached.

**D1 RED, verbatim — 3 failed / 7 passed** on `test/ingest/markdown-unlabelled-md-path.test.ts`,
before the fix. The three failing cases are the new T8 ones; the failure is the message, not the
rejection:

```text
 × T8: a body with no content keeps the pre-T7 extraction failure > rejects an empty body with NO Content-Type at a .md path with the baseline message 33ms
   → expected a thrown error to be Error: Could not extract readable content…
 × … > rejects an empty body served as application/octet-stream at a .md path with the baseline message 26ms
 × … > rejects a whitespace-only body with NO Content-Type at a .md path with the baseline message 27ms
AssertionError: expected a thrown error to be Error: Could not extract readable content…

- Expected
+ Received

  Error {
-   "message": "Could not extract readable content from http://127.0.0.1:37963/empty.md",
+   "message": "No readable content could be extracted from the source.",
  }

 ❯ test/ingest/markdown-unlabelled-md-path.test.ts:276:11
 ❯ inServed test/ingest/markdown-unlabelled-md-path.test.ts:123:5
```

Which assertion failed: the `rejects.toThrow(new Error(\`Could not extract readable content from
${url}\`))` matcher, i.e. the message equality. Each case's trailing `sourceRowCount` assertion
(0 rows) was never reached on the red run; it runs and passes after the fix.

**GREEN, verbatim — 10 passed / 10:** `Test Files 1 passed (1)`, `Tests 10 passed (10)`,
881 ms. The three T8 cases now throw the baseline message AND leave `wiki.source_documents`
empty for the Stack, and the seven T7/PRESERVE cases are unchanged.

**CRLF pinned, and it is a genuine RED before T7.** New case `stores a CRLF body at a .md path
with its terminators intact`: the same 12-line document with `\r\n` terminators served at
`/crlf.md` with no `Content-Type` must be stored byte-identically, terminators included. It passes
on the T8 tree, and it FAILED before T7 — not inherited from the verifier, measured here in the
differential below: the pre-T7 module stored `nl=0 len=109` for the CRLF body (collapsed and
escaped, the `\r`s gone with the newlines), while the T8 module stores `nl=10 len=118` — exactly
the 10 extra bytes the 10 `\r` terminators account for.

**The differential, re-run with the bodies the previous matrix missed.** Pre-T7 module
(`git show 9758c1ea:packages/wiki/src/ingest/web.ts`), the pre-fix module (`9a1a26d1`) and the
T8 module, each copied into a `mktemp -d` scratch outside the worktree with `node_modules`
symlinked, called through the real `ingestWeb` against a loopback `node:http` server:
**8 bodies × 6 media types × 6 paths = 288 cells**, comparing title, newline count, length, a
content hash, and the thrown message with the URL normalised. The bodies now include `empty` and
`whitespace` (`" \n\t\n"`) — the hole that let D1 through — plus the LF and CRLF markdown
documents, three bodies that open as HTML (`<div align="center">`, `<!-- comment -->`,
`<https://example.com>`), and the HTML page. Media types: no header at all (`""`),
`application/octet-stream`, `APPLICATION/OCTET-STREAM`, `text/markdown`, `text/plain`,
`text/html`; paths: `/doc.md`, `/doc.markdown`, `/DOC.MD`, `/doc.Md?token=x`, `/download`,
`/notes.txt`.

- **pre-T7 → pre-fix HEAD: 48 changed cells.** 24 are the intended markdown-fidelity
  conversions (LF and CRLF bodies, 3 unlabelled labels × 4 markdown paths) and **24 are the D1
  regression**: bodies `empty` and `whitespace` × 3 unlabelled labels × 4 markdown paths, each
  moving from `throw "Could not extract readable content from <url>"` to
  `ok title=… nl=… len=0` (an empty body returned as markdown).
- **pre-T7 → T8 tree: 24 changed cells, all in ONE class** — markdown-fidelity conversions.
  `markdown` and `markdown-crlf`, under `(no header)`, `application/octet-stream` and
  `APPLICATION/OCTET-STREAM`, at `/doc.md`, `/doc.markdown`, `/DOC.MD` and `/doc.Md?token=x`:
  `nl=0 len=109 md5=cf34c361` → `nl=10 len=108` (LF) or `nl=10 len=118` (CRLF). Every other cell
  of the 288 — all 264 — is byte-identical, including `text/plain` at `/notes.txt`, `text/html`
  anywhere, the upper-case media type at the non-markdown paths, the HTML page at a `.md` path
  (sniffed), and all three HTML-opening markdown bodies.
- **No unrequested cell survives.** The D1 class is gone from the T8 column, and the changed set
  is exactly the profile S4 asked for.

**Doc correction A1 — G4 counted two rules.** It said an unlisted markdown type "misses both
rules". There are four (three claims and the HTML fallback), so G4 now says such a type is
claimed by none of the three markdown rules and reaches the fourth, and that with four rules
there is no third outcome. Its `MARKDOWN_CONTENT_TYPES` reference moved `:39` → `:40` and its
`text/x-markdown` test reference `:95` → `:96`, both shifting because of the new predicate.

**Doc correction A2 — G2b said "collapses" as if uniformly.** Measured on this tree, an
HTML-opening body separates into two behaviours: one whose opening block CLOSES before the prose
keeps its paragraph breaks (2 newlines with `\#`; a `div` holding an image keeps 2 as well, image
kept, heading and prose merged), while one whose opening construct never closes — `<!-- comment
-->`, `<https://example.com>`, an unclosed `<div>` — stores 0 newlines **and loses that
construct's content outright**: the autolink's URL and the comment's payload never reach the
source. G2b now names both halves and says which one a reader must not be told to ignore.

**Doc correction A3 — L5's RED line numbers were from an intermediate file.** L5 cited
`:190:33 / :199 / :207 / :215`; the file as committed at `2d7a0b39` has `:201 / :210 / :218 /
:226` and `inServed:112`, and T8's header note shifts those to `:212:33 / :221 / :229 / :237` and
`inServed:123`. L5 now quotes the reproducible numbers and states the `2d7a0b39` set beside them.
The message and `expected +0 to be 11` are verbatim, untouched.

**Verification.** `node node_modules/vitest/vitest.mjs run
test/ingest/markdown-unlabelled-md-path.test.ts` — 10 passed / 10;
`node node_modules/vitest/vitest.mjs related --run packages/wiki/src/ingest/web.ts` — green;
`pnpm exec tsc --noEmit` clean; `pnpm run lint` clean (`no regression`). `web.ts` is 235 lines,
`carriesContent` is one expression, every function and test well under the ceilings, no `any`.

**Commit-slice advisory (for the parent).** The pre-commit report says `1675 authored changed
lines in 9 commits since origin/main` — the branch's accumulated divergence, not this slice: T8
itself is one source file plus one test file, 93 changed lines. The boundary decision and whether
to run native review on `81623f6e` remain the parent's.

### L7 — T9: the record made true, two citations fixed, two pins added

Commit `2274db63` (the two tests) and this document (the record). No production source was touched.

**The defect was in the record, not in the work.** An independent verifier reported, correctly, that
this document still said `S1-S2 unmeasured`, that T1 and T2 carried a bare `—`, and that no section
anywhere stated S2's three writer sites or S1's recipe — while S2's sites had already been established
by T1 (U4 leaned on its verdict) and S1's counts already existed as observations inside L2 and L3/T5.
A reader would have concluded two specifications were unstarted. `## Measurements`
is now the section that holds both, before `## Gaps`, so the order is Specs, Tasks, Measurements,
Gaps, Log.

**S1 was re-measured for this record rather than copied forward.** The scratch-stack recipe and the
four counts are in `## Measurements`. Two things there are new observations, not inherited ones: the
capture marker is STAMPED on the collapsed source (a timestamp with zero rows), and the faithful
source's chunk row holds `vector IS NULL` immediately after ingest, which is the insert writing `null`
rather than a claim about it. The frontmatter the pipeline wraps around every source was measured and
subtracted, so "0 newlines" means the served body and not the envelope.

**S2's three sites were re-read on this tree, line by line.** The brief's descriptions held; the only
number it supplied was the compile's dimension list, which is `["wiki", "kg"]` at
`packages/wiki/src/dimensions/activation.ts:128`. Everything else in the S2 table was re-checked
against the files today, and the two worth naming because they moved under earlier tasks are the
capture call (`source-documents-store.ts:361`, inside the transaction opened at `:318`) and the
compile's embeddings stage (`compiler/index.ts:914`), which fills `vector` with an `UPDATE` keyed on
the row's full primary key and therefore cannot create one.

**Two citation defects, both confirmed.** Gaps and G2 called the third rule's decision
`web.ts:130`; `:130` is the guard (`if (!atMarkdownPath || !UNLABELLED_MEDIA_TYPES.has(mediaType))
return false;`) and the decision `return` is `:131`. Fixed there, in G4, which had the same error, and
in the Gaps intro. One more was off: G3 cited the module's header comment as `web.ts:1-23`, and the
comment ends at `:22`. Every other `web.ts:` reference in `## Gaps` was re-read and is correct.
References inside L2 and L5 are left alone on purpose: they describe the file at their own commit, and
rewriting them would make the log claim a tree it never saw.

**L3's stack frame is now labelled historical.** L5 narrowed the negative's matcher and later edits
moved every line, so `markdown-block-search-pin.test.ts:217` / `:116` no longer name L3's call site.
L3 says so, keeps its substance, and points at L6's verbatim RED quote for the reproducible form. That
also lets L6's own numbers be read correctly: T9 added 21 lines above them, so `:276` / `inServed:123`
are positions at `81623f6e` and `:297` / `:132` are the same two calls today.

**T3's row carried `—` too.** The brief named T1 and T2; T3 was the same false signal for the same
reason, so it now points at `## Measurements` as well.

**The two missing pins** (`test/ingest/markdown-unlabelled-md-path.test.ts`, 360 lines, every test far
under 40):

1. `a whitespace-only body served as application/octet-stream at a .md path` — the fourth shape of the
   empty-body table, which named both labels for an EMPTY body and only one for a WHITESPACE-only one.
   It asserts the baseline `Could not extract readable content from <url>` and zero source rows. Not a
   RED on this tree: it guards T8's `carriesContent` narrowing, and that it does so was measured, not
   assumed — run against `2d7a0b39`'s `web.ts` (T7 without T8) the case FAILS with the downstream
   `No readable content could be extracted from the source.` instead.
2. `stores an upper-case .MD path with NO Content-Type byte-faithfully` — nothing pinned that
   `extname(...).toLowerCase()` is what makes `/NOTES.MD` the same document as `/notes.md`. Also a
   guard, and measured as one: against `9758c1ea`'s `web.ts` (pre-T7) it FAILS with
   `expected +0 to be 11 // Object.is equality`, the collapse the fix removed.

Both runs happened in the same `mktemp -d` scratch copy as S1's measurement, with `node_modules`
reused, `HOME`/`TMPDIR`/`NODE_COMPILE_CACHE` redirected inside it, and the harness's own pgvector
container; the scratch copy and `/tmp/verify-final-ktYHrg` were removed afterwards.

**Verification.** `node node_modules/vitest/vitest.mjs run test/ingest/markdown-unlabelled-md-path.test.ts` —
12 passed / 12 (was 10);
`node node_modules/vitest/vitest.mjs related --run packages/wiki/src/ingest/web.ts` — 161 files, 806
tests passed; `pnpm exec tsc --noEmit` — exit 0, no output; `pnpm run lint` — `no regression`
(2415 files, 550 baseline violations).

**Commit-slice advisory (for the parent).** The pre-commit report counted `1851 authored changed
lines in 11 commits` for this branch, which is the accumulated divergence from `f38dd104` and not T9:
T9 is 21 test lines plus this document. Whether to run native review on `2274db63`, and where the
slice boundary belongs, remain the parent's decisions.
