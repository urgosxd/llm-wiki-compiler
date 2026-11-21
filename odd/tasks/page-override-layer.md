# Page override layer

Feature: a human override store keyed to a page, applied on top of the derived page and never written by a compile.
State: Phase 1 complete and ruled (L3, L4) — there is NO single page-serving seam; S14 was struck as unsatisfiable and is replaced by S14' (cross-consumer page-key-set parity per backend, plus cross-backend field parity or a declared, named difference).
T1 (the consolidation) is COMPLETE on branch `feat/page-override-layer`: six slices — U1, U2a, U2b, U3, U4, U5 — delivered, with the per-slice commit identifiers kept in the commit ledger under `## Tasks` (post-rebase) and the pre-rebase equivalents mapped in L12. What T1 found and what it left named is L9.
T2–T6 are deferred to a follow-up unit and are NOT delivered here: the compiled page-content hash, the override store, expiry semantics, visibility, and the acceptance suite remain unwritten.

## Specs

### S1 — The seam requirement, and its instruction

The whole design rests on one question: **"Is there a SINGLE seam through which a page is served to consumers?"** The answer must be delivered with `path:line`, or as a statement that there is none. The named consumers are: **"`read_page`, the answer-citation index, the viewer snapshot, and the export producers (GraphML, JSON-LD, OKF)."**

The instruction for the negative answer is exact: **"If it does not exist, report that and propose the smallest consolidation that creates one — do not apply the override in four places and call it done."**

If a single seam does exist, the second question still holds: **"If a single seam exists, where is it and can it carry an override without every caller knowing?"**

### S2 — The "two truths" failure mode

**"If each of them reads `wiki.pages` independently, then an override applied at one seam produces **two truths** — and that is the failure mode this repository keeps finding, one layer down."**

An override applied at one consumer while another consumer still reads the untouched derived row is the defect, not a partial delivery.

### S3 — THE INVARIANT: the derived row is NEVER mutated by an override

**"The invariant that makes it worth building: the derived row is NEVER mutated by an override."** **"That is exactly why a recompile cannot lose it — the compile has nothing to overwrite. If you implement this by merging into the page row, you have built a hybrid nobody wrote and a recompile will destroy it, which is the defect you were sent to fix."**

The override layer is **"a separate store, keyed to a page, holding the value a human chose, which the compile **never writes** and every reader **applies on top of** the derived page."**

### S4 — Page identity

**"What identifies a page stably?"** **"`(stack_id, page_directory, slug)` is the primary key. Confirm it with `path:line` and say whether anything else is more appropriate for this store."**

Nothing else is proposed here as a substitute key (see `### Premises verified (path:line)`, Q3), because the brief makes the confirmation the requirement.

### S5 — The override store

**"The store:** **a table separate from `wiki.pages`.** **Minimum: stack, the page key, the patch (per-field or per-fragment, whichever the seam can apply), the reason, the author, and `based_on_content_hash`.**"

### S6 — The write, and its refusals

**"`override_page(stackId, pageId, expectedContentHash, patch, reason)`** — **a write, and it must refuse:"**

- **"`page_changed`** when `expectedContentHash` no longer matches, **because MCP has no confirmation dialog and a stale intent must not land on a page that moved.**"
- **"`page_not_found`**, named, never a silent no-op."

### S7 — Expiry semantics

**"Expiry, and this is the heart of the design:"**

| The next compile produces… | Then |
|---|---|
| **the same page content hash the override was based on** | **the override stays in force** |
| **different content** | **the override is STALE: it is **reported as a finding**, and it is **neither silently applied nor silently dropped** |

**"A stale override is the honest failure mode, and it must be loud. A silent drop loses a human decision; a silent application hides the conflict."**

The hash this rule depends on is **"a hash of the **page content as compiled**"**; `source_compile_state.compiled_hash` is explicitly not it, **"that is the SOURCE's hash, not the page's."** **"If it does not exist, say so: it is the single field this whole design depends on and it may need to be added."**

### S8 — Visibility — non-negotiable

**"A page with an override in force must be **reportable as such**, and the overrides must be **listable**."** **"If nobody can list them, nobody can tell how much of the wiki is source-derived and how much is human decision — and that ratio is what makes the rest of the corpus trustworthy."**

**"Add it to the linter as an axis:** **pages with an override in force, and overrides that are stale.** **Report shape follows the established contract: count **plus** population, named items, and `no-verificado` where the axis cannot be measured. Do not add a correction path to the linter — the linter still only reports."**

### S9 — The four tests

**"Tests — the two that decide whether this unit is real"**

1. **"`override → recompile → the override survives, and the derived row is byte-identical to what the compile produced`.** **This is the acceptance test for the whole feature. Assert both halves: survival AND that the derived row was not mutated.**"
2. **"`override → source changes → recompile → the override is STALE, reported as a finding, and NOT applied`.** **Assert the report names it, and assert the page no longer shows the overridden value.**"
3. **"`override_page` with an outdated `expectedContentHash` → refused, and the store is unchanged.**"
4. **"Nothing else is touched: after a full override + recompile cycle, every other page, every other row and the source tables are byte-identical.**"

**"Every refusal asserts exit code, exact message, and unchanged state. Bisect each: a fixture with the override and one without."**

### S10 — Constraints

- **"Report every premise with `path:line`; an absence claim needs the command whose output was empty.** **Three briefs in this campaign carried invented paths, two with correct line numbers.**"
- **"`wiki ↔ kg` and `{wiki,kg} → api` stay forbidden.** **If the seam or an exporter on the other side of that boundary must change, stop and report.**"
- **"No `.env`, no keys, no credentials, no provider spend.** **No adopted test containers; `TESTCONTAINERS_REUSE_ENABLE=false`.**"
- **"Nothing pushed, no PR, no merge.** **Slices of ~400 authored lines; if a slice cannot fit, it is two commits, not one.**"
- **"`Risk: item 1 + item 3`** — a new store holding human decisions that nothing can reconstruct, and a page-serving contract every consumer passes through. **Say so on the commits that carry each.**"

### S11 — The problem, in the human's words

**"si se recompila pierde los cambios quirúrgicos"** — today a surgical change to a compiled page is destroyed by the next compile. **"And re-ingesting is not a repair: it re-chunks, re-embeds and re-extracts the whole document, so fixing one page rolls the dice on all of it."**

**"So: the repair must not pass through the extraction pipeline at all."**

The purpose of the whole delivery is stated as: **"Build the surgical repair layer: a human override that survives every recompile, because the compile is told to respect it instead of being re-rolled to hope."**

### S12 — The NULL hash trap: NULL is never "matches"

The page-content hash lives as a **column** on `wiki.pages`, not in a sidecar table: **"It is compile-derived state, so it belongs to the derived row. A sidecar table means a second place the compile must remember to write, and forgetting one is how the hash goes stale silently. Column."**

The trap, verbatim: **"The trap: existing rows have no hash, so the column is NULLABLE, and NULL must not be treated as "matches". If NULL behaves like a matching hash, then every override on a pre-existing page stays silently in force forever — which is the silent-application failure S7 forbids, arriving by a default instead of a decision. A NULL page hash is no-verificado, never "in force". Pin that with its own test."**

A NULL page hash is `no-verificado`; it is never "in force". This rule requires its own test.

### S13 — File-backed stacks: IN SCOPE for reading, OUT OF SCOPE for the override store

**"The override store is row-backed only. A file-backed stack with no wiki.pages rows has no page identity the store can key on, so overrides are not available there."**

**"That must be a stated limitation with a name, not a silent no-op. The axis reports no-verificado with the reason "this Stack is file-backed; overrides require rows". A silent no-op here is the same failure as rows-only-stack.ts:54 returning silently when no DB is reachable."**

**"And if a mixed Stack exists — rows present, file backend chosen — say so in the report and make it an error, because that is precisely the state where two truths become possible."**

Reading a file-backed stack stays in scope; only the override store is out of scope there.

### ~~S14 — T1's proof: the linter divergence must be pinned by an assertion~~

~~`linter/index.ts:298` and `linter/index.ts:313` must agree after the change, and that agreement is pinned by an assertion: **"One existing defect is in scope because it is the proof: linter/index.ts:298 vs :313 must agree after the change. Pin it. That single assertion is the difference between "I built a seam" and "the two truths are gone"."**~~

STRUCK — UNSATISFIABLE. This criterion required linter/index.ts:298 and :313 to agree, but :298 sits INSIDE `if (source === undefined)` — the file-backed branch (index.ts:287-299) — and the Stack branch has its OWN call at index.ts:317-319 that already hands the axis the rows read at :313. The two are in mutually exclusive branches, so "they must agree" is a tautology and the "fix" does not compile: substituting the unified form yields `packages/wiki/src/linter/index.ts(299,71): error TS18048: 'source' is possibly 'undefined'.` S14 was built on a control-flow claim that was never branch-quoted. Superseded by S14'.

### S14' — T1's exit criterion, both halves required:

(i) on ONE stack, every seam-served consumer (read_page's listing, the answer-citation index, the viewer snapshot, the export producers, the linter corpus) returns the SAME page-key set (page_directory + slug) from the SAME resolved backend — asserted per backend, file-backed and row-backed;

(ii) for each key, the SAME field values across the two backends — or a DECLARED, NAMED difference asserted explicitly.

Half (i) alone is insufficient: a key set is about WHICH pages, not about their values, so a test can pass green while the trim and the title->slug fallback still disagree.

### S15 — the two backends must map the same page to the same values

Today the disk reader trims body and falls back title->slug where the row mapping does not, and links are parsed from text on disk but read from a column in rows. This is a genuine cross-backend two-truths vector: a file-backed Stack and a row-backed Stack give DIFFERENT ANSWERS for the SAME page, with nobody having to make a mistake. The canonical side is decided BY EVIDENCE from the compiler's write path — which mapping agrees with what the compiler actually wrote — never by preference, and never by splitting the difference. If the evidence does not settle it, that is a REPORT of which side could not be adjudicated and why, not a choice. Risk: item 3; its own commit; the differential must show before and after for BOTH backends.

### Premises verified (path:line)

The facts below are the Phase 1 seam map, transcribed exactly.

Q1 SEAM: NO single seam. `packages/wiki/src/dimensions/wiki/page-source-seam.ts` (699 lines) is a FAMILY OF PER-CONSUMER HELPERS, not a funnel: withPageSource:142, withPageScan:167, withSourceDocuments:199, hasCompiledPages:229, withRawPageSource:261, regenerateIndices:292, withRegistrySource:317, withEmbeddingStoreSource:344, withPageRemover:379, interface PageSeams:414-464 (content?: PageContentSource at :416), resolvePageSeams:478, withPageSeams:553, withCategoryStore:600, readStateClassifiedFor:653, writeStateFor:682. Six separate row factories: createPageListingSource (page-write-sink.ts:135), createRawPageSource (page-scan-source.ts:268), createPageContentSource (page-scan-source.ts:365), createEmbeddingPageSource (page-scan-source.ts:408), createPageScanSource (page-scan-source.ts:78), createRegistryPageSource (page-registry-source.ts).
Q1 TWO BACKENDS: every consumer branches on `source === undefined` between DB rows (wiki.pages) and disk markdown (wiki/).
- read_page: mcp/wiki-read-tools.ts:353 calls withPageSource -> createPageListingSource -> listStoredPages (page-store.ts:228) / getStoredPage (:282); else readPageRecord (pages/read.ts:210) on disk.
- citation index: citations/answer-index.ts:149 source.collect(); retainedFromRawPages defined :104; disk walk collectRetainedDirectory :64, used :153-154.
- viewer: viewer/api-pages.ts:86-87 writePagesEnvelope(res, await stackSnapshot(...)); snapshot.ts:164 -> collectViewerPages -> viewer/collect.ts:56 `source === undefined ? collectRawWikiPages(root) : source.collect()`.
- exports: export/collect.ts:211 collectExportPages, branch :216, imports collectRawWikiPages from ../wiki/collect.js at :13; collectRawWikiPages defined wiki/collect.ts:380 (walks wiki/).
Q1 LIVE DIVERGENCE ALREADY IN THE CODE: linter/index.ts:298 calls collectExportPages(root, undefined, env) so that axis reads DISK on a Stack, while :313 feeds the rule corpus from ROWS.
Q1 NEAREST REAL CHOKE POINTS: row SELECTs in page-store.ts (228/257/282/335); disk readers collectRawWikiPages (wiki/collect.ts:380) and readPageRecord (pages/read.ts:210). That pair, not page-source-seam.ts, is the smallest place an override could be applied once per backend.
Q1 CALL SITES of withRawPageSource/createRawPageSource/PageSeams (production): linter/index.ts:287, commands/query.ts:230, commands/query-publication.ts:85, commands/export.ts:213 and :273, viewer/snapshot.ts:164, eval/graph-health.ts:97, export/okf/run.ts:19, compiler/delta.ts:77; createRawPageSource is called only at page-source-seam.ts:269; PageSeams consumers: compiler/index.ts:1223 and :1744, import/run.ts:97, import/okf-refresh.ts:45.
Q1 BLAST RADIUS: `grep -rn -E "createRawPageSource|listStoredPages" --include=*.ts --include=*.mjs .` -> 57 matches in 14 files (22 src / 35 test), 10 import lines (4 in src, all non-type), 47 call sites, 5 comments, 8 test files.
Q3 IDENTITY: primary key `(stack_id, page_directory, slug)` at packages/wiki/src/dimensions/wiki/schema.sql:106; the "no surrogate id" comment is schema.sql:59-60; WikiPageRow is page-store.ts:77-91. Full `create table if not exists wiki.pages` is schema.sql:71-107 with columns: stack_id uuid not null, page_directory text not null check in ('concepts','queries'), slug, title, source_identity text null, summary text not null default '', tags text[], links text[], body text not null default '', orphaned bool, archived bool, created_at, updated_at, aliases jsonb, attribution_gaps jsonb. There is NO surrogate id column and NO hash column. Per-field patch targets available: title, summary, body, tags, links, aliases, attribution_gaps, orphaned, archived.
Q4 HASH: source_compile_state DDL is schema.sql:321-373 with compiled_hash text not null at :328; it is assigned at compiler/deps.ts:424 `hash: contentDigest(result.sourceContent)` and contentDigest is deps.ts:456-457 sha256 of stableContent(sourceContent) — a hash of the SOURCE, confirmed. NO page-content hash is persisted anywhere. However a page-body hash FUNCTION exists and is the one to reuse: export/provenance.ts:34 hashPageBody(body) = sha256(body), used at export/collect.ts:193 `contentHash: hashPageBody(raw.body)`, typed ExportPage.contentHash at export/types.ts:151 — computed per export, NEVER persisted. No etag anywhere in src.
Q5 COMPILE WRITE: page-store.ts:433-458 upsertStoredPage = Postgres `insert into wiki.pages (...) values (...) on conflict (stack_id, page_directory, slug) do update set title/summary/tags/links/body/orphaned/archived/aliases/attribution_gaps = excluded.*, updated_at = now()`. It UPDATES IN PLACE — there is no delete-then-reinsert, so an override held in a separate table cannot be touched by a recompile. `delete from wiki.pages` appears only at page-store.ts:485 inside deleteStoredPage (:476), reached via the remove sink (page-apply.ts:317 and :363). allowOverwrite is compile-write.ts:101 in PageWriteContext and is consumed at page-apply.ts:267 `allowOverwrite: mutation.operation === "update"` inside assertFloorAtApply (:262) -> checkResourceLimit/checkFrontmatter (:275): it is the FILE trust floor, not an overwrite permission, and the row branch (page-apply.ts:369-370) skips it. Order: page-apply.ts:353 applyPageMutationLocked -> :361 confine -> :362 delete branch -> :368 floor -> :369/:416 storeRowLocked -> page-write-sink.ts:61 -> upsertStoredPage:426 -> withTenant:174 opens the tx and set_config('app.stack_id', ..., true) (page-source-seam.ts:522) -> single INSERT..ON CONFLICT -> :459 advanceStackEpoch. Batch atomicity via PageBatchTransaction.
Q6 BOUNDARIES: eslint.config.mjs (313 lines) holds WIKI_TO_KG :149, KG_TO_WIKI :173, WIKI_TO_API :189, KG_TO_API :223-229, composed as WIKI_BOUNDARY/KG_BOUNDARY :241-242. scripts/eslint-rules/dimension-boundary.mjs exists and reports the forms no-restricted-imports cannot see (dynamic import(), typeof import(), vi.mock).
Q6 LINTER AXIS CONTRACT: packages/wiki/src/linter/export-axis.ts (225 lines); the contract is at :215-224; the real shape is HealthAxisEntryV1 (health.ts:292) = HealthAxisMeasurementV1 {direction, count, population, populationLabel, items:{id,detail}[]} OR HealthAxisUnmeasurableV1 {unmeasurableReason} (health.ts:283-289); validity gate health.ts:324 requires population>0 and count<=population and (count===0 or items.length>0) and populationLabel.trim()!==""; an unmeasured axis renders no-verificado with count:0, population:0 plus a reason (health.ts:317). Imitate measureExportAgreement at export-axis.ts:205-224. The linter is report-only (file docstring :52-53).
Q6 MIGRATIONS: packages/wiki/src/dimensions/wiki/migration_wiki_<area>.sql (13 files) plus one outlier migration_page_embeddings.sql; kg uses packages/llmwiki-kg/db/migration_<area>.sql.
Q6 PACKAGES: packages/wiki (wiki dimension), packages/llmwiki-kg (kg), packages/api (the only joiner allowed to import both).
UNVERIFIED: the workspace has no node_modules and installs were not run, so typecheck and tests were NOT run in Phase 1.

## Tasks

| Task | What | Specs | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 (THIS UNIT) — consolidation: one page-content shape returning effective content for both backends, covering `read_page`, the answer-citation index, the viewer snapshot and the GraphML/JSON-LD/OKF export producers, plus the linter divergence | Create one page-content seam that both the row backend and the disk backend pass through, returning effective content, covering `read_page`, the answer-citation index, the viewer snapshot and the GraphML/JSON-LD/OKF export producers, and pin the approved exit criterion S14' (cross-consumer key-set parity per backend; cross-backend field parity or a declared named difference). | S1, S2, S14', S15 | gentle-ai-worker (high risk item 3: a page-serving contract every consumer passes through) | DONE — commit ledger below |
| T2 | Persist a compiled page-content hash at compile time. | S4, S7 | gentle-ai-worker | pending follow-up — moves to a new unit; not delivered here |
| T3 | Override store table + `override_page` write with the `page_changed` and `page_not_found` refusals. | S5, S6, S12 | gentle-ai-worker (high risk item 1: a new store holding human decisions nothing can reconstruct) | pending follow-up — moves to a new unit; not delivered here |
| T4 | Apply overrides at the seam + expiry semantics (a stale override is reported as a finding and NOT applied). | S3, S7 | gentle-ai-worker (high risk item 3) | pending follow-up — moves to a new unit; not delivered here |
| T5 | Visibility: list overrides + linter axis (in force / stale). | S8, S12, S13 | gentle-ai-worker | pending follow-up — moves to a new unit; not delivered here |
| T6 | Acceptance and isolation suite (survival + byte-identical derived row, stale-not-applied, stale write refused, nothing else touched). | S9 | gentle-ai-worker | pending follow-up — moves to a new unit; not delivered here |

Slice plan for T1, in order (S10 applies: ~400 authored lines per slice, or it is two commits):

1. U1 — the seam itself: one page-content shape over both backends (rows and disk) returning effective content, with parity tests; no consumer migrated yet.
2. U2a — migrate read_page (packages/wiki/src/mcp/wiki-read-tools.ts) onto the seam, removing the consumer-side backend branch, plus a tool-level test for the qualified title-shaped lookup that nothing pins today.
3. U2b — migrate the answer-citation index (packages/wiki/src/citations/answer-index.ts) onto the seam with onUnreadable: throw, which requires its four callers (citations/answer-report.ts, citations/answer-publication.ts, commands/query-citation-report.ts, commands/query-publication.ts) because collectAnswerCitationIndex(root, source?) carries no env/authority. Must prove citation output is unchanged. First establish whether those four callers DUPLICATE the backend-resolution logic or DELEGATE to one helper: if they delegate, the reach is mechanical and say so; if they duplicate it, consolidating those copies is part of this slice, because four copies of one decision is the same defect class as the five private verdictClause copies.
4. U3 — migrate the viewer snapshot and the export producers (GraphML, JSON-LD, OKF) onto the seam.
5. U4 — migrate the linter onto the seam and pin the exit criterion S14': cross-consumer page-key-set parity per backend, plus cross-backend field parity or a declared, named difference (S14', S15).
6. U5 — align the two backends' field mapping on the side the compiler's write path proves canonical (S15); its own commit, Risk: item 3, differential for both backends.

Commit ledger for T1, on branch `feat/page-override-layer`, base da749ef5:

- docs = 200c9496, bae107f8, f876c7e8
- U1 = 8c61753c
- U1 contract-fix = 81c5f02e (carries the read_page and citation fault contracts, L5)
- U2a = a4e2d3d7
- U2b = 4bcf6a34
- U3 = 212ef70d
- U4 = 81f08e7e
- U5 = aa469472

SHAs are post-rebase onto da749ef5; earlier equivalents are recorded in L12 and L13.

**The unit stops here: T1 is delivered, and branch `feat/page-override-layer` carries nothing else. T2–T6 open as a new unit.**

Each task carries its own focused tests, and no task may be checked off before its RED was observed.

## Log

### L1 — the project assignment brief (verbatim)

Build the surgical repair layer: a human override that survives every recompile, because the compile is told to respect it instead of being re-rolled to hope.

## The problem, in the human's words
**"si se recompila pierde los cambios quirúrgicos"** — today a surgical change to a compiled page is destroyed by the next compile. **And re-ingesting is not a repair: it re-chunks, re-embeds and re-extracts the whole document, so fixing one page rolls the dice on all of it.**

**So: the repair must not pass through the extraction pipeline at all.**

## What to build
**An `override` layer: a separate store, keyed to a page, holding the value a human chose, which the compile **never writes** and every reader **applies on top of** the derived page.**

**The invariant that makes it worth building: the derived row is NEVER mutated by an override.** **That is exactly why a recompile cannot lose it — the compile has nothing to overwrite. If you implement this by merging into the page row, you have built a hybrid nobody wrote and a recompile will destroy it, which is the defect you were sent to fix.**

## Phase 1 — the seam. Stop and report. No source writes except the feature document.
**The whole design rests on one question and I will not guess the answer:**

1. **Is there a SINGLE seam through which a page is served to consumers?** **Name it with `path:line`, or state that there is none.** **The consumers I know exist: `read_page`, the answer-citation index, the viewer snapshot, and the export producers (GraphML, JSON-LD, OKF).** **If each of them reads `wiki.pages` independently, then an override applied at one seam produces **two truths** — and that is the failure mode this repository keeps finding, one layer down.**
2. **If a single seam exists, where is it and can it carry an override without every caller knowing?** **If it does not exist, report that and propose the smallest consolidation that creates one — do not apply the override in four places and call it done.**
3. **What identifies a page stably?** **`(stack_id, page_directory, slug)` is the primary key. Confirm it with `path:line` and say whether anything else is more appropriate for this store.**
4. **Is there a content hash of a compiled page?** **The linter's freshness axis compares `source_compile_state.compiled_hash` against the source — that is the SOURCE's hash, not the page's.** **For expiry I need a hash of the **page content as compiled**. If it does not exist, say so: it is the single field this whole design depends on and it may need to be added.**
5. **What does the compile write, and in what order?** **`ON CONFLICT … DO UPDATE` was reported earlier.** **Confirm it and say whether the compile deletes and reinserts or updates in place — it decides whether an override keyed to a page survives at all.**

**Write `odd/tasks/page-override-layer.md` (§Specs, §Tasks, §Log with L1 = this brief verbatim). Report the map. Do not implement until I rule.**

## Phase 2 — on my ruling
**The store:** **a table separate from `wiki.pages`.** **Minimum: stack, the page key, the patch (per-field or per-fragment, whichever the seam can apply), the reason, the author, and `based_on_content_hash`.**

**`override_page(stackId, pageId, expectedContentHash, patch, reason)`** — **a write, and it must refuse:**

- **`page_changed`** when `expectedContentHash` no longer matches, **because MCP has no confirmation dialog and a stale intent must not land on a page that moved.**
- **`page_not_found`**, named, never a silent no-op.

**Expiry, and this is the heart of the design:**

| The next compile produces… | Then |
|---|---|
| **the same page content hash the override was based on** | **the override stays in force** |
| **different content** | **the override is STALE: it is **reported as a finding**, and it is **neither silently applied nor silently dropped** |

**A stale override is the honest failure mode, and it must be loud. A silent drop loses a human decision; a silent application hides the conflict.**

## Visibility — non-negotiable
**A page with an override in force must be **reportable as such**, and the overrides must be **listable**.** **If nobody can list them, nobody can tell how much of the wiki is source-derived and how much is human decision — and that ratio is what makes the rest of the corpus trustworthy.**

**Add it to the linter as an axis:** **pages with an override in force, and overrides that are stale.** **Report shape follows the established contract: count **plus** population, named items, and `no-verificado` where the axis cannot be measured. Do not add a correction path to the linter — the linter still only reports.**

## Tests — the two that decide whether this unit is real
1. **`override → recompile → the override survives, and the derived row is byte-identical to what the compile produced`.** **This is the acceptance test for the whole feature. Assert both halves: survival AND that the derived row was not mutated.**
2. **`override → source changes → recompile → the override is STALE, reported as a finding, and NOT applied`.** **Assert the report names it, and assert the page no longer shows the overridden value.**
3. **`override_page` with an outdated `expectedContentHash` → refused, and the store is unchanged.**
4. **Nothing else is touched: after a full override + recompile cycle, every other page, every other row and the source tables are byte-identical.**

**Every refusal asserts exit code, exact message, and unchanged state. Bisect each: a fixture with the override and one without.**

## Constraints
- **Report every premise with `path:line`; an absence claim needs the command whose output was empty.** **Three briefs in this campaign carried invented paths, two with correct line numbers.**
- **`wiki ↔ kg` and `{wiki,kg} → api` stay forbidden.** **If the seam or an exporter on the other side of that boundary must change, stop and report.**
- **No `.env`, no keys, no credentials, no provider spend.** **No adopted test containers; `TESTCONTAINERS_REUSE_ENABLE=false`.**
- **Nothing pushed, no PR, no merge.** **Slices of ~400 authored lines; if a slice cannot fit, it is two commits, not one.**
- **`Risk: item 1 + item 3`** — a new store holding human decisions that nothing can reconstruct, and a page-serving contract every consumer passes through. **Say so on the commits that carry each.**
- **If the answer to Phase 1 is that no single seam exists**, that is the most valuable thing you can report, and it means this feature needs a consolidation unit first. **Say it in the first paragraph, not the last.**

### L2 — Phase 1 outcome, recorded 2026-11-21

The answer to Phase 1 is that **no single seam exists**: `packages/wiki/src/dimensions/wiki/page-source-seam.ts` is a family of per-consumer helpers with six separate row factories, and every consumer branches on `source === undefined` between DB rows (`wiki.pages`) and disk markdown (`wiki/`) — `read_page` at `mcp/wiki-read-tools.ts:353`, the answer-citation index at `citations/answer-index.ts:149` versus the disk walk at `:64`, the viewer snapshot at `viewer/collect.ts:56`, and the exports at `export/collect.ts:216` versus `wiki/collect.ts:380`. The divergence is already live in the code: `linter/index.ts:298` reads DISK on a Stack while `:313` feeds the rule corpus from ROWS. Applying an override at any one of those points would produce exactly the "two truths" failure mode of S2. Therefore T1 — the consolidation that creates one page-content seam — is the prerequisite for the whole feature, and implementation is blocked on the Manager's ruling. Nothing has been implemented; this document is the only write.

### L3 — Manager ruling (verbatim)

## Ruling 1 — T1 scope: FULL CONSOLIDATION, and your recommendation is right
Apply-it-at-four-plus-two is forbidden: it is "apply it in four places" by another route, and it produces the two truths by construction.
The decisive argument for consolidation is not the override feature — it is the defect already shipped: linter/index.ts:298 exports from DISK on a Stack while :313 feeds the rule corpus from ROWS. That inconsistency exists today, without any override. So the consolidation has standalone value, and it must not be justified only by the feature that comes after it.

## Ruling 2 — the hash is a COLUMN on wiki.pages, with one trap named
It is compile-derived state, so it belongs to the derived row. A sidecar table means a second place the compile must remember to write, and forgetting one is how the hash goes stale silently. Column.
The trap: existing rows have no hash, so the column is NULLABLE, and NULL must not be treated as "matches". If NULL behaves like a matching hash, then every override on a pre-existing page stays silently in force forever — which is the silent-application failure S7 forbids, arriving by a default instead of a decision. A NULL page hash is no-verificado, never "in force". Pin that with its own test.

## Ruling 3 — file-backed stacks: IN SCOPE for reading, OUT OF SCOPE for the store
The override store is row-backed only. A file-backed stack with no wiki.pages rows has no page identity the store can key on, so overrides are not available there.
That must be a stated limitation with a name, not a silent no-op. The axis reports no-verificado with the reason "this Stack is file-backed; overrides require rows". A silent no-op here is the same failure as rows-only-stack.ts:54 returning silently when no DB is reachable.
And if a mixed Stack exists — rows present, file backend chosen — say so in the report and make it an error, because that is precisely the state where two truths become possible.

## Scope change — feat/page-override-layer now delivers T1 only, and stops
Measured blast radius (57 matches / 14 files, 22 src, 35 test, 47 call sites, 10 import lines) is not a ~400-line slice and it is not the first task of a feature unit — it is a unit on its own.
- Deliver the consolidation behind one page-content shape that returns effective content for both backends, covering the consumers enumerated. T2-T6 become a follow-up unit to be opened when this lands.
- The ## Tasks table keeps T2-T6 as pending follow-up, marked as moving to a new unit — do not delete them, and do not mark them done.
- One existing defect is in scope because it is the proof: linter/index.ts:298 vs :313 must agree after the change. Pin it. That single assertion is the difference between "I built a seam" and "the two truths are gone".
- If even T1 is too large for one reviewable delivery, split it into ordered units and report the split instead of absorbing it into one branch.

## Unchanged, and one addition
Nothing pushed, no PR, no merge. Slices of ~400 authored lines. Risk: item 3 on the commits that change the page-serving contract.
The Phase 1 evidence gap stays on the record: typecheck and tests were not runnable because the workspace has no node_modules. Phase 2 cannot ship unverified — install the workspace and run the gates before reporting Phase 2; a compile-verified refactor of 22 source files with no typecheck is not a delivery.
Report the new head SHA in full when T1 is done.

### L4 — campaign rule and correction (verbatim)

Any claim about which branch code sits in gets its branch quoted, not its line cited. A line number can be perfectly correct and the conclusion still be false, because a line does not say which `if` it lives in.

Recorded because a ruling was built on a control-flow claim that was never branch-quoted: linter/index.ts:298 was reported as a disk read on a Stack, and it sits inside the file-backed branch. The claim was settled mechanically, not by argument: substituting the unified form fails typecheck with `packages/wiki/src/linter/index.ts(299,71): error TS18048: 'source' is possibly 'undefined'.` A fix that cannot compile is not a design choice.

Also recorded: the first reconnaissance report carried 12 wrong line numbers out of 12 checked, caught by an independent second reader before any code was written. The second reader caught the line numbers and still let this control-flow conclusion through — which is why the branch-quoting rule exists.

### L5 — Lead decisions after the seam review (verbatim)

The seam carries its consumers' contracts (option A). The seam as committed could not reproduce two behaviours its consumers already have: read_page's disk body trim and title-shaped stem lookup (pages/read.ts:129 and the existing stem lookup), and the answer-citation index's propagation of EACCES/EIO plus AnswerCitationIndexUnreadableError, pinned by four tests. Declaring those behaviour changes away was rejected: the citation fault contract is what publication refuses on. The seam now carries both — an explicit onUnreadable policy (default skip for viewer and exports, throw for the citation index) and a disk get() reproducing read_page's trim and stem resolution — so U2 stays a zero-behaviour-change migration.

A commit message of mine asserted evidence that did not exist: 1a354ed5 claimed both remaining asymmetries were pinned by tests; that was true only for the row listing dropping body, and false for the body trim, which is not an asymmetry of the seam at all — it lives at pages/read.ts:129 in read_page's disk branch. It was corrected by a9192ecb, which states the falsehood explicitly. History was not amended: a wrong claim is worth more in the record than one that quietly changed.

Splitting again: U2 became U2a (read_page) and U2b (the answer-citation index plus its four callers), because collectAnswerCitationIndex(root, source?) carries no env/authority and its callers resolve the backend for it.

Recorded for later slices, not decided here: for a title-shaped stem the seam reports tags: [], orphaned/archived false because readPageRecord carries neither; the throw policy reproduces fault propagation but not the old citation walk's realpath and confinement behaviour, so U2b must reconcile retained ids and alias filtering and prove citation output unchanged; and a second page-content decision still exists in production at resolvePageSeams, building the compile-path bundle — outside T1's consumer list, recorded rather than silently changed.

Also recorded: the pre-commit hook reports 49 commits and 8586 authored lines on this branch since origin/main. That is pre-existing campaign lineage, not this unit; ~~T1's own commits are ~276, ~651 and ~304 authored lines, so the ~400-line slice rule is met per commit, not per branch.~~ CORRECTED — see L10: two commits exceeded the guidance and the claim that the rule was met was false.

### L6 — the second page-content decision that survives (verbatim)

The compile-stage bundle is the second page-content decision in production and it is left in place deliberately. resolvePageSeams (packages/wiki/src/dimensions/wiki/page-source-seam.ts:435-457) branches on the resolved backend kind and builds the content, scan, sink, remover and resolver ports for the compile path. It is not a reader: consolidating it would change what the compiler writes, which is Risk: item 1 and outside T1. Recorded so the next reader finds a named boundary instead of discovering an unexplained second decision. Two page-content decisions in production — one consolidated behind the seam, one named here — is an honest state; one consolidated and one silent is not.

### L7 — correction: the title-shaped read_page hazard is not reachable through the tool (verbatim)

The claim that a naive seam migration would have silently 404'd a page read_page resolves today is WRONG about the tool, and the correction matters more than the claim did. read_page's disk branch is unreachable in the product: every MCP tool carries a required stackId, and a caller-supplied Stack id is precedence 1 of resolveStackAuthority, so withRequestEnv always yields the row backend. Measured: a read_page call under file mode still resolved rows and failed with connect ECONNREFUSED 127.0.0.1:5432. The code-level difference is real — the seam's disk get() did not trim the body and did not title-shape-scan a bare slug the way readPageRecord does — but it could not have been observed through the tool, because that branch never runs. What survives the correction is narrower and still true: the seam could not have served a FILE-BACKED caller at all, which is why it was widened even though read_page could not reach the gap.
Two further facts recorded: the seam's disk get() is now a SUPERSET of the deleted branch (it title-shape-scans a bare slug and runs assertSafeSlug where readPageRecord did not), and read_page reuses assertSafeSlug so a degenerate slug keeps its 'slug must not be ...' refusal wording instead of degrading to 'Page not found: ..'. That degradation is what a naive migration would actually have caused, and it was caught before the commit.

### L8 — U2b takes option B, and the seam-hardening unit it defers (verbatim)

U2b takes option B — the seam's backend DECISION for citations, not its disk collector — and the reason is a boundary of the override design, not convenience. Replacing the citation index's disk walk with the seam's collect({onUnreadable:throw}) made 8 pinned tests fail: a page deleted mid-walk fails the whole citation report instead of being skipped; a directory named *.md raises EISDIR; readdir, realpath, open and read faults are swallowed instead of propagated; and the handle-bound TOCTOU parent-swap egress guard returns, because the seam's disk side does a plain readFile after a realpath check. The citation walk distinguishes ABSENT (ENOENT, ELOOP, non-regular, realpath drift) from UNAVAILABLE (EACCES/EIO) through utils/confined-read.ts, and the seam's onUnreadable policy has no expression for that distinction: it is both coarser and narrower than the contract it would replace.

So the citation index takes the decision from the seam — rows read through seam.collect(), and the file backend keeps today's confined walk, selected from the seam's already-taken decision by reading seam.backend. Reading the decision is allowed; resolving the authority a second time is the defect. This is sufficient for the override layer precisely because overrides are row-backed only: a file-backed Stack has no page identity the store can key on, so the disk path can never carry an override and nothing is lost by not routing it through the collector yet.

Deferred as its own named unit, not a slice: 'seam hardening: the disk scanner must carry the confined citation contract' — it needs the absent-vs-unreadable classification reused from utils/confined-read.ts inside the scanner, fault propagation for readdir, realpath, open and read, and the handle-bound read binding. It re-implements security-relevant machinery and does not belong inside a migration.

Also recorded, because the brief was wrong twice: of the four citation callers named as resolving a backend, three are pass-throughs with no decision at all and only one delegates to withRawPageSource; and there is a FIFTH resolution site at packages/wiki/src/commands/query.ts:230-231 that the four-caller list omitted.

### L9 — T1 delivered: what the consolidation found, and what it left named (verbatim)

T1 is delivered and its honest headline is the one the acceptance test produced: S14' was GREEN against the unchanged tree. The five consumers already agreed on WHICH pages they served and on WHICH backend each resolved; what T1 changed is that they now agree BY CONSTRUCTION — one resolver, one seam, read inside the call that owns the handle. This is consolidation, not repair, and any later report that claims T1 fixed a shipped divergence is wrong. The one divergence the campaign did believe in, linter/index.ts:298 versus :313, was struck as unsatisfiable in S14 and is recorded in L4.

The slices: U1 built the seam and one backend-resolution module and deleted a deliberate import cycle; U2a moved read_page onto it and, in doing so, found that a naive migration would have turned the refusals 'slug must not be ..' and 'slug must not be empty' into 'Page not found: ..', because the seam's row get() did not run assertSafeSlug and getPage did; U2b took the seam's backend decision for citations while leaving the confined disk walk in place, after measuring that routing it through seam.collect() broke 8 pinned tests (lost absent-versus-unreadable classification, lost handle-bound confinement proof, over-thrown ENOENT/EISDIR, swallowed readdir/realpath/open/read faults); U3 moved the viewer and the three export producers with a computed differential that makes GraphML and JSON-LD byte-identical and the OKF bundle identical file for file; U4 moved the linter, kept pinnedToPages so the A5 axis and the rule corpus still receive ONE array from ONE read, and wrote the exit criterion; U5 aligned the one field the evidence settles.

S15 closed exactly one difference. The row get() projection served the renderer's separator bytes while the disk projection served the authored body; parse(render(row)) == row proves the row faithful to the artifact, and pages/read.ts:129 recovers the text the compiler was given, so the authored body is canonical. The trim is applied in the SEAM, so page-store keeps the compiler's bytes verbatim and the seam serves effective content — the shape the override layer will attach to. The user-visible consequence is deliberate and named on the commit: read_page's wire body for a row-backed page loses its framing newline. Two frozen wire-shape captures had been pinning the separator bytes as if they were page text; they were corrected with their reasoning recorded, not silently updated.

Two differences the evidence does NOT settle remain declared and asserted rather than smoothed over. D2, the listing body: seam.list() carries text on disk and none on rows because PAGE_LISTING_COLUMNS selects no body; no production caller needs a listing body, adding body would widen every row for nobody, and nothing in the tree decides a canonical side, so neither side was changed. D3, the linter finding line: a row corpus reports the same finding two lines later than a file corpus because lintPageFromRaw REBUILDS markdown — it joins block and body with two newlines while the stored body already begins with one, and the rebuilt block always carries tags. That is corpus reconstruction, not a seam field mapping, it is real and user-visible as a number (the same broken wikilink at two lines depending on backend), and it is parked for a unit that owns reconstruction and decides which numbering is canonical. Fixing it inside the seam would have added a fourth unrelated rule.

Named boundaries left standing, so the next reader finds them instead of discovering them: the compile stage still decides page content independently at resolvePageSeams (page-source-seam.ts:435-457), which is not a reader and whose consolidation would change what the compiler writes; the compatibility arm in viewer/collect.ts and export/collect.ts survives because eval/graph-health.ts:97 and compiler/delta.ts:77 still pass an already-resolved file answer, and that arm INFERS 'file' from absence, which is safe only while those two callers sit inside a file branch; and the seam hardening unit is deferred, because the disk scanner still cannot carry the confined citation contract.

Reporting convention, because the pre-commit hook's figure misleads: the hook reports authored lines since origin/main, which on this branch is pre-existing campaign lineage, not this unit. ~~T1's own commits are ~276, ~651, ~304, ~297, ~258, ~380, ~117+474-test and ~173 authored lines.~~ CORRECTED — see L10: two commits exceeded the guidance and the claim that the rule was met was false. Report the branch diff against its own base 26d7c500.

### L10 — measured slice sizes: two commits broke the ~400-line rule and the record said otherwise (verbatim)

Measured per commit across the unit's own range (base 26d7c500..HEAD, 11 commits, 29 files, +2904/-243), added/deleted: 387f8746 276/0 docs; 1a354ed5 651/83; a9192ecb 304/29; 3684e375 297/53; 46820348 27/5 docs; 70310773 200/58; 493ed75c 380/19; 0480a058 10/0 docs; 0985d55a 694/79; 7edec899 173/51; fce6283f 30/4 docs.
TWO commits exceed the ~400 authored-line guidance and the earlier claim in L5 and L9 that the rule was met per commit was FALSE. 1a354ed5 is 651 added lines: the seam module 237, the resolver module 115, the page-source-seam rewrite and a 259-line test, which could have been a source commit and a test commit. 0985d55a is 694 added lines, of which test/t1-exit-criterion-parity.test.ts is 474, and the same split was available. Every other code and docs commit is at or under 380.
The rule this broke is S10: ~400 authored lines per slice, and if a slice cannot fit, it is two commits, not one. History was not rewritten to hide it, because rewriting is unavailable here and because the record is worth more than a tidy one. The two paths forward are a waiver from the Manager for these two slices or a split order for the next unit; the figures above are what either decision needs.
Also recorded from the same acceptance sweep: on HEAD the gates are green (tsc, typecheck:tests 1794 files/237 baseline, lint 1877 files/556 baseline, build, fallow:ci 0/0/0), the exit criterion test test/t1-exit-criterion-parity.test.ts passes 7/7 and asserts both halves of S14' plus the surviving D2 and D3 differences, the range touches no secret, credential or .env path, adds no wiki<->kg or {wiki,kg}->api import, was not pushed, and carries no attribution trailers. The decision count is what the unit was for: production sites that decide a PAGE-CONTENT backend went from six per-consumer dispatches to TWO, one being the seam runner reached only through withPageContentSeam, and the other the compile stage recorded in L6 — a writer, not a reader. Every reader consumer of the only backend that can carry an override (rows) reads through the seam, so the override layer has exactly one application point: the seam handed to the callback inside withPageContentSeam, decorated once for collect, get and list.

### L11 — the citation answer, the waiver, and the integration surface (verbatim)

The two sentences that a reader could quote in opposite directions are resolved here, per backend, with the branches quoted. For the CITATION INDEX the split is exact: on a ROW-backed Stack it reaches pages ONLY through the seam its caller's single withPageContentSeam call resolved — answer-index.ts:207-210 returns retainedFromRawPages(await content.seam.collect()), the seam arrives as a parameter (AnswerCitationContent, answer-index.ts:106-113), and the module imports TYPES ONLY from the seam module (answer-index.ts:62), so it cannot resolve a second time; the read happens inside the callback at query.ts:232-233 and query-publication.ts:87-89. An override decorator applied where withPageContentSeam constructs the seam therefore DOES apply to a cited page. On a DISK-backed Stack it does not: answer-index.ts:212-216 keeps its own confined walk through collectRetainedDirectory (answer-index.ts:114-130), which never touches the seam's scanner — the gap the module header records at answer-index.ts:33-53. So the deferred seam-hardening unit must give the disk arm the seam's scanner with the absent-versus-unreadable classification, the handle-bound confinement proof and fault propagation for readdir, realpath, open and read; until then a decoration of collect reaches row-backed citations and not disk-backed ones, which is sufficient for the override layer because overrides are row-backed only.
Two further precision points that the earlier summary blurred. pinnedToPages PRESERVES a decoration rather than bypassing it: the array it pins comes from seam.collect() at linter/index.ts:343, which is already decorated, and the helper at linter/index.ts:287-289 replaces collect with an accessor of that same array, so A5 and the row corpus both see the override. But on the FILE branch the linter's corpus bypasses the seam entirely — it is built from collectAllPages(root, scope) at linter/index.ts:323 while A5 still receives the decorated seam at :328 — so on a file-backed Stack an override would reach the axis and not the rule corpus. That asymmetry is another reason the override layer is scoped to rows.
The two oversize commits are WAIVED by the Manager, recorded rather than absorbed: 1a354ed5 at 651/83 and 0985d55a at 694/79, of which test/t1-exit-criterion-parity.test.ts is 474, leaving roughly 220 lines of behaviour. The refinement that follows is that authored changed lines are reported SPLIT BETWEEN TEST AND NON-TEST from now on, and a slice's NON-TEST figure is the one the ~400-line rule measures. The L10 table stays exactly as measured; this entry names the waiver beside it rather than editing the figures.

Integration surface against main 02dc51c8280f53120b67ba185dc571a8210ef127: 26d7c500 is an ancestor, the two units touch DISJOINT file sets — 29 paths changed by this unit, 24 by what landed after its base, intersection 0 by comm -12 — so the needed rebase is mechanical. The residual risk is not file-level: packages/foundation/package.json moved on their side, and packages/foundation/src/health-report.ts is a shape both the wiki health report and the kg health report flow through, so the rebase must be verified by the gates rather than by the overlap count alone. The rebase was NOT run here: it rewrites the SHAs the commit ledger above records, so it runs when the Manager calls for it and the ledger is updated in the same change.

### L12 — rebase onto 02dc51c8 (verbatim)

The branch was rebased onto main 02dc51c8 (18 commits landed after the old base 26d7c500) because the full-suite gate of record runs on final main and the override layer should build on a landed seam. File sets were disjoint — 29 changed by this unit, 24 by what landed meanwhile, intersection 0 — so the rebase was mechanical, which the replayed commit count and the re-run gates confirm. This entry records the old-to-new mapping so the pre-rebase identifiers in the slice narrative above remain findable: 387f8746 is the pre-rebase docs commit, 1a354ed5 the seam, a9192ecb the carried contracts, 3684e375 U2a, 70310773 U2b, 493ed75c U3, 0985d55a U4, 7edec899 U5, and 46820348 / 0480a058 / fce6283f / 3e95d4bc the documentation commits; their rebase equivalents are the ledger's current values. Nothing was pushed, nothing was merged, and the full suite remains the Manager's to run.

### L13 — the gate of record was red, and the red is not this branch's (verbatim)

The gate of record was RED on this branch at 46cc8ec5, and the RED does not belong to this branch. The command was the required form — turbo run test --filter=// with a per-run database, TESTCONTAINERS_REUSE_ENABLE=false and LLMWIKI_TEST_ALLOW_NO_DATABASE explicitly unset — and it collected 995 files and 7175 tests, strictly more than the 974/7061 baseline, with 2 failing files, 1 failing test, 19 skipped, in 9m46.552s, exit code 1, no cache hit, and turbo reporting 0 successful of 1 total. Those two facts are one fact: the single task ran and failed.
Both failing files trace to ONE root cause: typecheck:kg exceeds its own baseline by two untouched bindings — TS6133 'twoEntities' at packages/llmwiki-kg/ts/src/core/health/class-composition.test.ts:38 and TS6133 'index' at packages/llmwiki-kg/ts/src/core/health/health-harness.ts:226 — which surface as test/package-task-gate-parity.test.ts:143 and as the kg-mcp probe's npx tsc child failing. PROVEN PRE-EXISTING, not caused by this branch: the same two diagnostics and the same two failing test files reproduce on a scratch copy of the base 02dc51c8, and git diff --name-only 02dc51c8..HEAD contains no llmwiki-kg path at all. They live in the KG health suites that landed on main with that unit, whose typecheck ratchet baseline was not refreshed when it merged, so main was red on its own gate.
Recorded so that no reader attributes this red gate to the page-content seam. The numbers from the re-run after the fix lands on main belong beside this entry, and this branch is held until it does.

### L14 — second rebase, onto da749ef5, and the gate that follows (verbatim)

The branch was rebased a second time, onto da749ef5, after main repaired the two typecheck:kg diagnostics that made the first gate run red (L13). This entry exists so the numbers that follow have an attributable base: the rebase was mechanical — this branch's 29 changed paths and the fix unit's files are disjoint, and the comm -12 count was re-measured against the new base rather than carried over — and the commit identifiers above are the post-rebase ones, with the earlier equivalents in L12 and L13. The gate of record was then run on this exact tree in the required form, turbo run test --filter=//, with a per-run database and LLMWIKI_TEST_ALLOW_NO_DATABASE unset, and its six numbers are reported with this entry rather than against a prediction.

### L15 — the post-fix gate run: what cleared, what appeared, and the identifier chain (verbatim)

The gate of record was re-run on this branch after main repaired the two typecheck:kg diagnostics, on the tree that is committed here (ca154d5f), with the same required form and environment: turbo run test --filter=//, a per-run pgvector container created by the run itself, TESTCONTAINERS_REUSE_ENABLE=false, and LLMWIKI_TEST_ALLOW_NO_DATABASE confirmed unset. It collected 995 files and 7175 tests — 1 failed file, 1 failed test, 12 skipped — in 12m51.596s, exit code 1, no cache hit, turbo reporting 0 successful of 1 total, no stripped-environment warning, and no adopted container. Both numbers EQUAL the previous run's 995/7175: the suite collected the same population, and the difference is which test failed.
The two failures the previous run reported CLEARED, as intended: test/package-task-gate-parity.test.ts is green and the kg-mcp probe's tsc child no longer fails, so the two TS6133 bindings main repaired were the whole of that root cause.
A THIRD failure appeared, and it is a DIFFERENT defect, recorded rather than retried: test/module-graph-crawl.test.ts:228, 'completes the crawl well inside the execution-free budget', failed with expected 30426.245388 to be less than 30000 — a thirty-second wall-clock budget missed by 426 milliseconds, 1.4 percent, in a run that took 12m51s where the previous run took 9m46s. Neither this branch nor the fix unit touches that file: it is absent from both changed-file sets, git diff --stat da749ef5..HEAD over '*module-graph*' is empty, and its last change predates this campaign. It was NOT reproduced at baseline because re-running was out of scope for the run that reported it, so its status is UNRESOLVED, not cleared. It also violates a standing rule of this repository — tests must not depend on timing — which makes it a pre-existing test defect that load exposes rather than a diff regression.
The identifier chain is closed here so no commit in this unit is orphaned: the second rebase, onto da749ef5, renamed the commits L12 recorded. The pairs are 200c9496 was 7d32c38b, 8c61753c was 2d37cd73, 81c5f02e was 744cc225, a4e2d3d7 was 5b279491, bae107f8 was 4de55f76, 4bcf6a34 was 131db6f9, f876c7e8 was 588c66ed, 212ef70d was 4f120b07, 81f08e7e was e48c669a, a0fc7385 was 41377fa8, e60e9bc4 was 0de0bd96, 01f854be was c23a4ea7, aa469472 was f0924f2c, 9a11957e was e15c2849, 43191038 was 46cc8ec5, 5fa5e777 was b1154b8d. The intersection against the new base was re-measured rather than carried over: 29 paths changed here, 2 by the fix unit — the two health files named in L13 — and 0 in common.
