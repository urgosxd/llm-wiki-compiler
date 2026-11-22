# wiki holds concepts only

Branch `feat/wiki-concepts-only`. The wiki dimension declares two page categories — `concepts` and `queries` — and the target state has one. Phase 1 (evidence map) is complete, S3, S4 and S6 are all RESOLVED by human/Manager ruling, and the implementation is in its closing slice: the saved-answer destination.

## Specs

**S1 — the requirement, verbatim.**
> "wiki maneja 2 entidades concepts y querys, solo quiero conceptos, delega"

**S2 — target state.** The wiki dimension holds exactly one page category, `concepts`. No `queries` category remains declared (SQL CHECK, `PageDirectory` unions, directory constants, profile default, reserved namespaces), produced (`query --save`, import/OKF mapping, compile writers), resolved (`read_page`, citation index, bare-slug fallback, retrieval namespaces), or exported (llms.txt, OKF index/type, GraphML, JSON-LD, viewer counts). A `queries` value is a **rejected input**, not an ignored one.

**S3 — RESOLVED (human ruling): existing `queries` pages are deleted, not reclassified.**
> "no importan las páginas queries elimínalas"

Existing `queries` rows are **deleted**. Not reclassified into `concepts`, not archived, not preserved behind a `deprecated` flag. There is no preservation obligation and no recovery requirement: the human has seen that cost and accepted it. A migration that reclassifies, archives, or flags those rows is out of scope and is rejected in review.

**S4 — RESOLVED (human ruling): a reference into the removed category reports `broken`, visibly.**
Deleting the category turns every reference that named a `queries/*` page into a broken link, and that is accepted by decision. What is not acceptable is silence: the citation index must report such a target as `broken` — retained in the report and counted, never dropped and never thrown — using the existing three-verdict vocabulary `resolved | pending | broken` (`packages/wiki/src/citations/answer-types.ts:27-29`). Pinned by a test: a body naming a now-nonexistent `queries/x` reports `broken`, stays in the count, and does not throw. This follows `fix/query-wiki-citations-row-backed-index`: an empty index and an empty Stack must remain different answers, so a deleted target must not collapse into "nothing to report".

**S5 — a contract S2 necessarily decides.** Validated answers currently publish *into* `queries`: the manifest requires `targetDirectory === "queries"` with `reviewMode === "forced"` (`packages/wiki/src/citations/answer-manifest.ts:83`), and the publication projection hardcodes `{ id: \`queries/\${slug}\`, pageDirectory: "queries" }` (`packages/wiki/src/citations/answer-publication.ts:50`). A `queries`-free wiki cannot keep publishing saved answers into `queries`; what `query --save` becomes is part of the ruling, not an implementation detail.

**S6 — RESOLVED (Manager ruling): `query --save` is REFUSED. It is NOT redirected to `concepts`.**
> "An answer is *derived*; a concept is *compiled source knowledge*."

Persisting answers under `concepts` would make generated material indistinguishable from
what a source actually said. So the save is refused, and **the refusal names why in one
sentence**: `query --save refused: the wiki stores concepts, and an answer is not one.`
The dead destination is REMOVED rather than orphaned — the `targetDirectory === "queries"`
requirement (`packages/wiki/src/citations/answer-manifest.ts:83`) and the `queries/${slug}`
identity minted by the publication projection (`packages/wiki/src/citations/answer-publication.ts:50`)
are deleted, so nothing points at a directory no producer fills. A persisted answer manifest
or review candidate written before the removal still PARSES: that is a tolerant reader for
stored bytes, never a producer. A refusal leaves no debris — no page, no index rebuild, no
embedding refresh, no row — which is what S6's proof asserts case by case.

## Tasks

| ID | Specs | Route | Work | Commit |
| --- | --- | --- | --- | --- |
| T1 | S2 | worker | Freeze the surface: one test file asserting the category set is `["concepts"]` across the declaration sites — RED before any edit | 4871bf3b |
| T2 | S2, S3 | worker | Narrow the SQL CHECK on `wiki.pages.page_directory` (and `wiki_candidates.target_directory`) in a new migration; shape fixed by the S3 ruling | 0cfabcf4 |
| T3 | S3 | worker | Row migration for existing `queries` rows — delete or reclassify, per the S3 ruling | 0cfabcf4 |
| T4 | S2, S5 | worker | Collapse the types and constants: `PageDirectory`, `AnswerCitation`/`okf/types`, `CompilePageNamespace`, `MarpSource`/`MARP_SOURCES`, `RESERVED_NAMESPACES`, the five directory arrays, `QUERIES_DIR`, profile default | 4871bf3b |
| T5 | S2 | worker | Producers stop minting `queries`: `commands/query-save.ts`, `import/run.ts` + `import/okf-map.ts`, the compile write sink | 0706000d |
| T6 | S2, S5 | worker | Answer pipeline: manifest, publication, and citation index stop requiring and retaining `queries` | cf697a9d |
| T7 | S2 | worker | Readers: `read_page` + MCP resources, llms.txt, OKF index/type, GraphML, JSON-LD, viewer counts, retrieval namespaces, freshness, embeddings tables, linter, indexgen/status | 4871bf3b + 19f32880 + 9afaffa5 + 5425892f (main's three new maintenance axes stop importing the retired constant, and their population sentences stop naming the category) |
| T8 | S2 | worker | Fixtures and goldens: the eight `queries` fixture builders and the four parity goldens holding `queries/what-is-alpha`; the pre-parity SQL snapshot keeps pinning the old constraint | 8637ef23 + 2f1c361d (main's maintenance corpus becomes four concept pages) + 4e62c880 (main's three page-seam corpora) + 5425892f (regenerated `sdk.lint.json`) |
| T9 | S4 | worker | Wikilink policy for the fifteen `[[queries/…]]` test bodies, per the S4 ruling | cf697a9d + 8637ef23 |
| T10 | S2 | worker | Docs: the `queries` text in README, `docs/concepts/wiki-model.mdx:38-39`, `docs/guides/open-knowledge-format.mdx` (4 `queries/` hits), the profiles docs, CHANGELOG | 03152a5f |
| T11 | S2 | worker | Gates: `tsc`, `typecheck:tests`, `build`, `test:affected`, `fallow:ci`, `lint` | gates:static all 6 PASS five times, latest at the fifth rebase (30.5 s); build PASS; test:affected exit 78 (full unit tier, ran nothing); gate of record at 093fb8dc: 969 files, 964 passed, 5 skipped, 0 failed, exit 0 (492 s) |
| T12 | S6 | worker | Saved-answer destination: `query --save` is REFUSED (not redirected), the destination requirement and the `queries/<slug>` id minting are deleted, and the refusal's four effects are asserted per case (exit code, exact message, byte-identical `wiki/` tree, unchanged row count) | c57cb511 + 093fb8dc (S6 refusal: message, code answers-not-persisted, no page, no row); 67df6dde holds the refusal itself |
| T13 | S2 | worker | Atlas index: drop the single `MCP resource: llmwiki://query/{slug}` entry from `docs/.atlas-analysis.json` by hand (the file has no generator), keeping its 29 other surface entries | bb32ed2c |

## Log

**L1 — the human's request, verbatim.**
> "wiki maneja 2 entidades concepts y querys, solo quiero conceptos, delega"

**L2 — Manager brief constraints (assignment, branch `feat/wiki-concepts-only`).** Report every premise with `path:line`; an absence claim needs the command and its empty output. Do not fabricate line numbers. No `.env`, no keys, no provider spend — stub any model and say the stub is what was proved. Do not adopt a pre-existing test container (`TESTCONTAINERS_REUSE_ENABLE=false`). Nothing pushed, no PR, no merge; work-unit commits on this branch only, ~400 authored lines per slice, Conventional Commits, a `Risk:` line on every one. `wiki ↔ kg` and `{wiki,kg} → api` stay forbidden — if removal needs a reach across that boundary, stop and report. Test-first: one RED test per rule, asserting every observable effect (exit code, exact output, and that a rejected input leaves stored rows unchanged). Every existing command or option the change touches gets one test proving its previous behavior still holds, and no other cases.

**L3 — Phase-1 evidence (command-backed, worktree clean before and after).**
- **Home:** `packages/wiki/src/dimensions/wiki/`; there is no root `src/`.
- **Direction of flow:** `packages/wiki/src/wiki/collect.ts:380-390` — `collectRawWikiPages` scans `CONCEPTS_DIR` and `QUERIES_DIR` and passes the literal to `scanToRawWikiPage(s, "queries")`; `RawWikiPage.pageDirectory` is documented at `collect.ts:63` as "which wiki/ subdirectory the page came from". The row path reads the column instead (`page-scan-source.ts:280`, `:311`). So the category is an **input directory name and a stored column**, never a profile-derived value: `profile/default.ts:20-21` only adds typed namespaces.
- **Declarations (5 kinds, 15 sites):** `schema.sql:73`; `export/types.ts:49`; `citations/answer-types.ts:11`; `export/okf/types.ts:13`; `compiler/compile-write.ts:55`; `export/types.ts:186,189`; `utils/constants.ts:329-330`; `profile/default.ts:20-21`; `utils/page-registry.ts:160`; `mcp/wiki-read-tools.ts:54`; `dimensions/wiki/page-store.ts:64`; `viewer/api-pages.ts:63`; `pages/list.ts:200`; `export/link-targets.ts:42`.
- **Readers that would break outright (yes on the break column):** `citations/answer-manifest.ts:43` (a `pageId` of `queries/*` becomes invalid) and `:83` (validated answers require the `queries` destination); `citations/answer-publication.ts:50`; `dimensions/wiki/page-write-sink.ts:157` (refuses a `queries` row).
- **Readers that degrade to empty/absent rather than throw:** `citations/answer-index.ts:123,154`; `export/llms-txt.ts:64`; `export/okf/index-log.ts:65`; `export/okf/mapping.ts:131`; `viewer/snapshot.ts:292`; `viewer/collect.ts:89,103-111`; `freshness/index.ts:46`; `compiler/indexgen.ts:58`; `status/collect.ts:275`; `compiler/link-repair.ts:302,342`; `compiler/resolver.ts:717`; `linter/corpus.ts:145`; `linter/rules.ts:164`; `mcp/resources.ts:203,213`; `search/retrieval.ts:340`; `utils/embeddings-load.ts:674`; `utils/embeddings-pages.ts:26-27`; `embeddings-collect.ts:119-120`; `export/graphml.ts`, `export/json-ld.ts` (node `@id` is `\`\${pageDirectory}/\${slug}\`\`).
- **Verdict vocabulary is three, not four:** `citations/answer-types.ts:26-29` — `resolved | pending | broken`; emitted at `answer-report.ts:35,40,41`. A reference into a removed category reports **`broken`**.
- **Data:** no committed seed, migration, or sample wiki holds `queries` rows; `examples/basic/` has `wiki/concepts/` only (`git grep -n "queries" -- 'examples/*'` → empty). Test-time builders create them: `test/fixtures/temp-root.ts:27`, `lint-temp-root.ts:36`, `fallback-stub.ts:48`, `mcp-test-env.ts:74`, `parity-corpus.ts:156`, `ranking-baseline.ts:88,117,119`, plus `test/answer-citation-row-source.test.ts:105`.
- **Committed parity goldens contain `queries/what-is-alpha`:** `test/parity/__golden__/ranking-baseline.json` (4), `sdk.exportOkf.json` (3), `sdk.exportJson.json` (1), `viewer.snapshot.json` (6).
- **Wikilinks:** `git grep -n "\[\[queries"` → 15 occurrences in 7 files, all test bodies or task prose (`answer-citation-targets.test.ts:172,269,271`, `answer-target-read-path.test.ts:166`, `qualified-link-targets.test.ts:94,103,115`, `test/compiler/link-gate.test.ts:195,199`, `test/mcp/read-page-links.test.ts:46,285,304`, plus `odd/tasks/` prose). `git grep -n "\]\[queries/" -- '*.md' '*.mdx'` → empty: **no committed wiki content links into the category**.
- **Gates/config:** `git grep -rn "queries" -- 'scripts/' 'eslint*' 'turbo.json' 'vitest.config.ts' 'tsconfig*.json' 'package.json'` → empty. No lint rule, tier, partition script, or turbo task names the category.
- **Freshly load-bearing:** `700ec9b1` "read the citation index through the page-source seam" and `2dd9599e` "pin disk and row citation verdicts to one answer"; `answer-index.ts:94-105` mints identity as `\`\${pageDirectory}/\${slug}\`\` because "a bare slug cannot name a page".

**L4 — the human's ruling on the data, verbatim.**
> "no importan las páginas queries elimínalas"

Constraints attached to that ruling by the Manager, verbatim in substance: existing `queries` pages are DELETED — no reclassification into `concepts`, no archive, no `deprecated` flag, no recovery requirement. Removing the category must happen where the category is **produced**, not by filtering at a read boundary. Ingest that derives the category from a source directory name loses that derivation as part of the change. `wiki ↔ kg` and `{wiki,kg} → api` stay forbidden — a consumer on the far side of that boundary stops the work and gets reported instead. Deleting the category makes every `queries/*` reference a broken link by decision, and the citation index must show it as `broken` rather than dropping it. `.env`, keys, provider spend, and an adopted test container (`TESTCONTAINERS_REUSE_ENABLE=false`) remain forbidden; nothing pushed, no PR, no merge. L1 is not rewritten.

**L5 — the Manager's ruling on the saved-answer destination, verbatim.**
> "An answer is *derived*; a concept is *compiled source knowledge*."

> "So: the save is refused, and the refusal names why in one sentence — the wiki stores
> concepts, and an answer is not one. Remove the destination requirement at
> `packages/wiki/src/citations/answer-manifest.ts:83` and the id minting at
> `packages/wiki/src/citations/answer-publication.ts:50` rather than leaving them pointing
> at a directory nothing produces."

Accepted field removals, verbatim: `WikiStatus.pages.queries` and `ProjectState.queryCount`
stay gone; "a constant `0` would state 'zero queries' when the truth is 'this dimension has
no query category'". The refusal's exact sentence is `query --save refused: the wiki stores
concepts, and an answer is not one.`, and the refusal code is `answers-not-persisted`.

The DEFERRED option: persisted answers, if wanted later, need their own category and their
own decision — this feature does not reserve a place for them.

**L6 — the branch rebased onto main (`26d7c500`), and the three main-side cases that rebase
leaves red.** The rebase itself is CONTENT-NEUTRAL: every commit keeps its message and its
diff, and only its parent chain and sha changed.
- **The real merge-base is `6b1144cc`, not the `d6d68c82` the brief named.**
  `git merge-base <pre-rebase tip bf1d5c75> main` → `6b1144cc5237f6713ddfbf5848bff288443c88a5`,
  and `git rev-parse --short 85b91a13^` → `6b1144cc`: the branch's first commit sat directly
  on it. `git merge-base --is-ancestor d6d68c82 6b1144cc` → no, so `d6d68c82` is not the
  fork point at all. main added 46 commits over that point.
- **A four-file intersection, and zero textual conflicts.** `comm -12` of
  `git diff --name-only 6b1144cc 26d7c500` (52 files) with the branch's own changed files is
  exactly `docs/guides/sdk.mdx`, `packages/wiki/src/linter/rules.ts`,
  `packages/wiki/src/mcp/wiki-read-tools.ts`, `test/mcp/retired-parity-payloads.test.ts`. The
  reflog records 13 `rebase (pick)` entries and the `rebase (finish)` — no conflict stop, no
  `rebase (continue)` — so nothing was hand-merged.
- **Three of main's new linter cases still failed on the rebased branch (`3 failed |
  8 passed`), and the cause is OURS, not main's.** main added suites for the health axes and
  for the generic rule corpus; S2 removed the second page category those cases were written
  against. Adapting them is what this slice does, in a NEW commit on top:
  1. `test/linter/freshness-axis.test.ts:299` — "counts concept pages only: a stale query page
     stays out of count and population" seeded its `queries` page through the write sink,
     which S2 refuses (`packages/wiki/src/dimensions/wiki/page-write-sink.ts:91`). The
     leftover file is now written straight to `wiki/queries/gamma.md`, which is what a
     project compiled before the removal holds; the count/population assertions are
     unchanged in meaning (1 stale of 2 compared, item `concepts/alpha`), and the case's
     "the run reads the query page" expectation is the truth now — the file is on disk and
     in NO finding.
  2. `test/linter/links-axis.test.ts:190` — "agrees with the existing broken-wikilink rule on
     the same concept pages" expected the generic rule corpus to read a `queries/` page and
     find one dangling link. It no longer reads it: `c2858d33` narrowed that corpus to
     `wiki/concepts` (`packages/wiki/src/linter/rules-shared.ts:116-117`). Same concept
     pages, same agreement (3 findings, population 4), and the leftover file's contribution
     is asserted ABSENT explicitly instead of the expectation being dropped.
  3. `test/linter/links-axis.test.ts:229` — "counts concept pages only: a dangling query link
     enters neither count nor population": same treatment — the count/population assertions
     kept (0 of 1), plus the explicit absence of any finding from the leftover file.
- **The residual surface main brought with it, fixed because S2 makes it false.**
  `packages/wiki/src/linter/health.ts` still declared one page category and gave `queries`
  as the excluded one. Now `excludedCategories` (field kept, shape kept as
  `readonly string[]`) is `[]`, and `HEALTH_SCOPE_STATEMENT` reads: "Health axes measure
  concept pages, which is every page of this wiki: concepts is its only page category, so
  no page falls outside an axis. The errors, warnings and info totals above come from the
  existing rules, which cover those same concept pages." `pageDirectoryOf` in
  `freshness-axis.ts` and `links-axis.ts` returns `PageDirectory | undefined` instead of
  `"concepts" | "queries"`, with the runtime filter unchanged: a `wiki-wide` run can still
  be handed a leftover `wiki/queries/*.md` file, and it still enters neither count nor
  population. The pins follow the truth rather than bending to it — `test/lint-health-report.test.ts`
  (scope block equals the statement with `excludedCategories: []`, and the statement names
  no second population), `test/lint-docs-contract.test.ts` (the guide carries the sentence
  verbatim and the sentence says "every page of this wiki"), the golden
  `test/parity/__golden__/sdk.lint.json` regenerated with `UPDATE_GOLDEN=1` through
  `test/parity/golden.ts` (the only changed golden, and the only changed lines in it are
  `excludedCategories` and `statement`), and `docs/guides/sdk.mdx:227-229`, whose
  auto-merged main hunk had re-introduced the `queries` prose T10 swept.
- **Verification of this slice:** the two linter files `3 failed | 8 passed` before and
  `11 passed` after; `test/lint-health-report.test.ts` + `test/lint-docs-contract.test.ts`
  RED (`2 failed | 8 passed`) before the `health.ts`/guide edit and `10 passed` after; the
  owned parity suites (`parity-default`, `parity-edge`, `ranking-baseline`) green with the
  regenerated golden; `gates:static` all 6 gates PASS, exit 0.
- **The labels told the same lie one field down, and are fixed in one text-only commit.**
  Three `populationLabel` sentences — A4 `links-axis.ts` ("even though the existing rules do
  report them"), A2 `freshness-axis.ts` ("and a query page are outside this denominator"), A5
  `export-axis.ts` ("mentions made by a query page's node") — plus four doc comments in those
  files still presented `queries` pages as a live category. Each now says the population is
  concept pages, which is every page of this wiki, and that a leftover `wiki/queries` file is
  not a page: counted nowhere, and the existing rules do not read it either. Every mechanic
  still true (what is counted, per occurrence, denominators, the `isBasedOn` exclusion) is
  byte-identical; no count, population, item or state moves. `pageDirectoryOf`'s runtime
  `queries` comparison stays: a wiki-wide run can still be handed a leftover file. Only the
  two labels the parity corpus carries (A4 and A5) moved in
  `test/parity/__golden__/sdk.lint.json`; A2 is `no-verificado` there and carries no label.
  Two suites were ALREADY red at `3762f350`, before this slice: `test/linter/export-axis.test.ts:179`
  (one case) and `test/lint-report-only.test.ts` (two cases) still assert that the existing
  rules read a `wiki/queries` file, which `c2858d33` made false.

**L7 — the branch rebased onto main a SECOND time (`da749ef5`), and the atlas ruling applied.**
- **Content-neutral, and the merge-base is `da749ef5` itself.** `git merge-base da749ef5 HEAD` →
  `da749ef5eb44572e05e74f782950e1149774d351` (`fix(kg): remove two unused bindings that only
  typecheck:kg sees`), which is `main`'s tip. The first rebase's base was `26d7c500`; main changed
  24 files over that span (`git diff --name-only 26d7c500 da749ef5 | wc -l` → `24`) and the
  intersection with THIS branch's changed files is ZERO:
  `comm -12 <(git diff --name-only 26d7c500 da749ef5 | sort) <(git diff --name-only da749ef5 HEAD | sort) | wc -l`
  → `0`. Main's additions between those two points are KG, foundation, api and docs only, so no
  textual conflict was even possible.
- **Zero conflicts, and the reflog proves it.** `git reflog`: `rebase (start): checkout da749ef5`
  (HEAD@{19}), then 17 `rebase (pick)` entries, then `rebase (finish)` (HEAD@{1}). No
  `rebase (continue)`, no conflict stop. Every commit kept its message and its diff; only the
  parent chain and the sha moved.
- **The post-rebase map, every pair verified by subject on BOTH sides** (`git log -1
  --format='%s' <sha>` for each, old and new, matching exactly):
  `2227f9cd → 9c26a4f9`, `aac1b476 → 2a3a317b`, `c2858d33 → 9ef6d8f1`, `f21d9840 → cdd3e6bf`,
  `a0795f5b → c0df4a76`, `f8ff7c35 → c86621ff`, `1c79e778 → 69276d3a`, `34ea8cd3 → 00c5cd52`,
  `f48f2734 → 3302985c`, `f576896b → 7b56b863`, `61adaeff → 8d312a50`, `234fe696 → e5fff1d8`,
  `426d4100 → 709676b9`, `3762f350 → d4933cb6`, `4da54f3a → f8bc89cf`, `ab69e399 → 07b87729`,
  `64865d8f → 79008d24`. The T-rows above carry the new side; the Log entries keep the shas they
  were RECORDED with, and this map is what makes every one of those recoverable.
- **The atlas ruling, applied.** `docs/.atlas-analysis.json` listed
  `MCP resource: llmwiki://query/{slug}` among its public API surface, and `9ef6d8f1` removed that
  resource, so the entry was false. It was dropped BY HAND in `1b1a029d` (`docs: drop the retired
  MCP resource from the atlas index`, one deletion) because the file has no generator:
  `git grep -ln "atlas-analysis"` finds nothing in the tree that writes it, and the file's own
  history is three hand edits — `777075a6`, `59513f4a`, `6496137b`. The file is KEPT rather than
  deleted: 29 `publicApiSurface` entries remain and 28 of them describe live behaviour, while
  `MCP tool: query_wiki` and `wiki.query(question, options?)` stay because asking a question is
  still supported — what the removal took away was saving the ANSWER into a page category.
  `navigation`, the 14 `keyFeatures` and the other top-level keys are untouched.
- **This slice closes the last live declaration.** `listPagesUnder`
  (`packages/wiki/src/mcp/resources.ts:278-281`) still typed its scheme `"concept" | "query"`,
  the one place a second page category remained DECLARED after `9ef6d8f1` unregistered the
  resource. `resources.ts:182` is the sole call site and passes `"concept"`, so the union now names
  the single value the code can pass. The belt is compile-time and no run can observe it —
  `tsc --noEmit` exits 0 with EITHER union, which is exactly why the value outlived the removal —
  so the pin went on the declaration itself (`wiki-page-categories.test.ts`, the file's only
  declaration pin, labelled as such): RED `1 failed | 8 passed`, GREEN `9 passed`.
- **This slice's commits:** `e45a7d8a` — `fix(mcp): drop the retired category from the resource
  listing type`; and the commit carrying this entry — `docs(odd): record the second rebase and the
  atlas ruling`, whose sha a commit cannot state about itself (`git log -1 --format='%h %s'` names
  it).
- **Verification of this slice.** `tsc --noEmit` exit 0 before and after the narrowing (no
  compile-time RED exists: a union that admits two values while receiving one is legal);
  `wiki-page-categories.test.ts` RED `1 failed | 8 passed` → GREEN `9 passed`; `test/mcp/`
  183 passed across 35 files; `test/answer-*.test.ts` 126 passed across 10 files; `gates:static`
  all 6 gates PASS in 39.9 s, exit 0. No full-suite run: this unit holds no gate slot.

**L8 — the branch rebased onto main a THIRD time (`a8100a5f`), under a MACHINE HOLD: 5 stops, 6
conflicted files, and every check the hold forbids is DEFERRED.**
- **Target, and the merge-base is the SECOND base itself.** `git fetch origin && git rev-parse main`
  → `a8100a5f84ed311b30dc3a7a113f0abf91ed1e9d` (`docs(odd): record the post-fix gate run, the third
  failure and the identifier chain`). `git merge-base HEAD a8100a5f` →
  `da749ef5eb44572e05e74f782950e1149774d351` — the previous rebase's own base — so the branch sat
  exactly on main's former tip. main added 20 commits over that point; the branch carried 20 of its
  own above it (`git rev-list --count da749ef5..c359b086` → `20`, the same count after the rebase;
  the brief said 19, and the measured figure is 20).
- **The intersection is 14 files, measured.** `comm -12` of the two changed-path sets
  (`wc -l` → ours 174 paths, main 29, intersection 14): `packages/wiki/src/citations/answer-index.ts`,
  `citations/answer-publication.ts`, `commands/export.ts`, `commands/query-publication.ts`,
  `commands/query.ts`, `export/collect.ts`, `mcp/wiki-read-tools.ts`, `viewer/collect.ts`,
  `viewer/snapshot.ts`, `wiki/collect.ts`, `test/answer-citation-row-source.test.ts`,
  `test/answer-citation-source-parity.test.ts`, `test/mcp/read-page-links.test.ts`,
  `test/mcp/retired-parity-payloads.test.ts`.
- **What a `comm -12` figure does and does not mean, verbatim from the brief:** `comm -12` compares
  changed-path **sets**; a zero means the diffs are disjoint and says **nothing** about whether the
  trees agree — a branch cut from an older base still carries the unfixed content of every path it
  never touched. Because the intersection here is 14 rather than zero, the caveat's worst case did
  not apply and could not be hidden by it: the branch sat on `da749ef5`, so main's whole
  `packages/wiki/` slice was applied first and our commits replayed on top of it. For the record,
  `git diff --stat da749ef5 a8100a5f -- packages/wiki/` → 17 files, 864 insertions, 223 deletions:
  the page-content seam (`dimensions/wiki/page-content-seam.ts` +397 new,
  `dimensions/wiki/page-backend-resolution.ts` +115 new, `page-source-seam.ts` 123 lines rewritten),
  the citation
  index/readers rewired onto it (`citations/answer-index.ts`, `commands/query*.ts`,
  `export/collect.ts`, `viewer/*`, `mcp/wiki-read-tools.ts`, `wiki/collect.ts`), plus the linter's
  rule-corpus seam. **Nothing under `packages/wiki/` that main changed was left with old content**:
  the three chains that could carry it — `collectRawWikiPages`, `validateCitationPublication`,
  `maybeSaveQueryPage` — are exactly the three that stopped.
- **5 conflict stops, 6 files, 12 conflicted regions**, each resolved by hand under the standing
  policy (main wins on shared shape; this branch wins on the category), never by taking one side whole:
  1. `packages/wiki/src/wiki/collect.ts` (commit `b74aec88`; 3 regions). *Main* added the
     `RawCollectOptions.onUnreadable` fault policy, `Promise.all` over a concepts+queries scan, and
     the ordering sentence "with concepts before queries". *We* deleted the queries scan and the
     second `scanToRawWikiPage` call. *Written*: main's `options: RawCollectOptions = {}` signature
     and its whole fault-policy paragraph, with the single `scanEntityDir(root, CONCEPTS_DIR,
     options)` and "Pages are returned in filesystem order". *Why*: the option is main's shared
     shape and nothing about it depends on a second directory; the scan loop is the category, and
     S2 deletes it.
  2. `packages/wiki/src/commands/query.ts` (commit `88a8202c`; 1 region). *Main* imported
     `withPageContentSeam` from the new seam module; *we* still imported `withRawPageSource` from
     `page-source-seam` and dropped `QUERIES_DIR`. *Written*: main's two imports minus
     `QUERIES_DIR`. *Why*: the seam is shared shape and the surrounding auto-merged body already
     called `withPageContentSeam`; `withRawPageSource` would have been a second backend decision.
  3. `test/answer-citation-row-source.test.ts` (commit `0e2d00d3`; 1 region). *Main* seeded
     `pageOf("beta", { pageDirectory: "queries" })` and asserted `pageId: "queries/beta"` through
     `withPageContentSeam`; *we* seeded `pageOf("beta")` (concepts) and asserted `"concepts/beta"`
     through `withRawPageSource`. *Written*: main's seam call verbatim (`withPageContentSeam(ENV,
     (seam, backend) => reportQueryAnswerCitations(root, "See [[beta]].", { seam, backend }), {
     root })`) with our `pageOf("beta")` and our `"concepts/beta"` expectation. *Why*: the fixture
     cannot seed a category the branch deletes, and the seam call is main's shape; **the assertion
     was not weakened to make a failure go away — the semantic expectation is the branch's own and
     is unchanged.** The other three assertions our side added (`[[queries/gone]]` and
     `[[queries/legacy]]` reporting `broken`, S4) merged untouched.
  4. `packages/wiki/src/mcp/wiki-read-tools.ts` (commit `c3728d62`; 1 region). *Main* rewrote the
     doc block to "## Why the seam, and not a backend of its own" and kept the stale sentence
     "`concepts` before `queries` for a BARE slug is the contract". *We* rewrote the same block to
     "the wiki holds ONE page category, `concepts`". *Written*: main's seam section verbatim, then
     our single-category paragraph replacing the `concepts`-before-`queries` sentence. *Why*:
     `READ_DIRECTORIES` is `["concepts"]` in both versions, so main's ordering sentence describes a
     two-element list that no longer exists — that is the category, and the branch wins it.
  5. `packages/wiki/src/citations/answer-publication.ts` (commit `4e50f207`; 3 regions). *Main* kept
     `projectPublishedQuery` (minting `{ id: \`queries/${slug}\`, pageDirectory: "queries" }`) and
     added the `AnswerCitationContent` seam parameter plus a `targetSlug` argument. *We* deleted the
     projection, the `targetSlug` parameter and the `queries/<slug>` identity (S6). *Written*: main's
     `content?: AnswerCitationContent` parameter, its imports narrowed to the three still used
     (`AnswerCitationReport`, `classifyAnswerCitations`, `collectAnswerCitationIndex` +
     `AnswerCitationContent`), and our projection-free body. *Why*: the seam content is shared
     shape; the projected `queries/<slug>` entry IS the category S6 forbids, so it stays deleted.
  6. `packages/wiki/src/commands/query-publication.ts` (commit `4e50f207`; 2 regions). *Main* kept
     the full save pipeline (mutation lock, profile gate, under-lock citation check,
     `saveQueryPageLocked`) now reading through `withPageContentSeam`. *We* replaced all of it with
     the synchronous `SAVED_ANSWER_REFUSAL` return. *Written*: our file, whole. *Why*: every step
     main keeps exists to write `wiki/queries/<slug>.md`; with the save refused there is no
     destination, no lock to take and no index to resolve, so main's pipeline has nothing left to
     do. `maybeSaveQueryPage` stays synchronous, and its one caller in `query.ts` calls it without
     `await` — main's `await` was on the async pipeline the refusal removed.
- **No test was adapted blind.** The hold forbids `vitest`, so no failure could be observed; the one
  test file this rebase touched was resolved as a *textual* conflict between two known shapes (item
  3), and not one assertion on our side changed meaning. Nothing else was edited to make a suspected
  failure go away.
- **The only signal the hold allows:** `pnpm exec tsc --noEmit` → **exit 0**. Its scope is a
  limitation, not a proof: the root `tsconfig.json` includes `packages/wiki/src/**`,
  `packages/api/src/**`, `packages/foundation/src/**` and **excludes `**/*.test.ts`**, so the test
  file resolved in item 3 is NOT covered by that number.
- **DEFERRED for the machine hold — named, not claimed green.** The full suite (`vitest run`), the
  test typecheck (`typecheck:tests`), `gates:static`, `pnpm run build`, `test:affected`, `fallow:ci`,
  `lint`, and every affected population: `test/answer-citation-row-source.test.ts` and the other
  row-backed suites (they need a database), the four parity goldens, `test/mcp/` (the `read_page`
  doc rewrite), and the linter axis suites. Any of them may be red; this entry does not say they
  are green.
- **The post-rebase map: 20 pairs, every one verified by subject with `git log -1 --format=%s` on
  BOTH sides** (`ok/0` mismatches): `9c26a4f9 → b74aec88`, `2a3a317b → 7eba76a1`,
  `9ef6d8f1 → 88a8202c`, `cdd3e6bf → 0e2d00d3`, `c0df4a76 → f77ca673`, `c86621ff → cfe393ec`,
  `69276d3a → c3728d62`, `00c5cd52 → 2ecf19a5`, `3302985c → 6db2854d`, `7b56b863 → 4e50f207`,
  `8d312a50 → ad90b9c7`, `e5fff1d8 → f130e4c9`, `709676b9 → 3213c047`, `d4933cb6 → 971aeda9`,
  `f8bc89cf → 4ab318af`, `07b87729 → 0379b979`, `79008d24 → aa908840`, `1b1a029d → f6a785bd`,
  `e45a7d8a → dbb3ee2f`, `c359b086 → 2429f0b9`. The T-rows above carry the NEW side; L6 and L7 keep
  the shas they were recorded with, and this map is what makes those recoverable.
- **SUSPECTED stale prose, reported and NOT fixed** (outside this slice's edit surface: conflict
  resolutions plus this file only): `packages/wiki/src/citations/answer-index.ts:2,155,197` and
  `packages/wiki/src/viewer/collect.ts:6,8,60` still describe a "concepts-then-queries" scan order
  and a `queries/<slug>` namespaced id. They are byte-identical at `da749ef5` AND at the pre-rebase
  tip `c359b086`, so the third rebase did not create them — they are the branch's own sweep gap,
  left for a later slice rather than edited blind under a hold.
- **This slice's commit:** `docs(odd): record the third rebase under the machine hold`, `Risk: none`
  — it records a rebase and touches no code. A commit cannot state its own sha.

**L9 — the branch rebased onto main a FOURTH time (`7a4ca774`): zero TEXTUAL conflicts, and one
conflict the replay could not see, because main's own new modules name the deleted constant.**
- **Target and merge-base.** `git fetch origin && git rev-parse main` →
  `7a4ca774d7b7ddae38907443d4788e9662ebcdf1`. `git merge-base HEAD 7a4ca774` →
  `a8100a5f84ed311b30dc3a7a113f0abf91ed1e9d` — the third rebase's own base, which was main's
  former tip. main added 52 commits over that point (`git rev-list --count a8100a5f..main` → `52`)
  and the branch carried 21 (`git rev-list --count a8100a5f..<pre-rebase tip ae18303b>` → `21`).
- **The replay stopped nowhere.** `git rebase 7a4ca774` → twenty-one picks and
  `Successfully rebased and updated refs/heads/feat/wiki-concepts-only`. `git reflog`:
  `rebase (start): checkout 7a4ca774` (HEAD@{22}), then 21 `rebase (pick)` entries, then
  `rebase (finish)` (HEAD@{0}). No `rebase (continue)`, no conflict stop, no `--skip`, no `-X`.
  **There is therefore no path · main wanted · we wanted · what I wrote table for a textual
  conflict: there was none to resolve, and inventing one would be a false report.**
- **Why "no textual conflict" is not "the trees agree".** The changed-path intersection is NINE
  files (measured: main 128 paths over the span, ours 174, `comm -12` → 9): `docs/guides/sdk.mdx`,
  `packages/wiki/src/linter/health.ts`, `packages/wiki/src/linter/rules.ts`,
  `packages/wiki/src/mcp/wiki-read-tools.ts`, `test/lint-docs-contract.test.ts`,
  `test/lint-health-report.test.ts`, `test/lint-report-only.test.ts`, `test/lint.test.ts`,
  `test/parity/__golden__/sdk.lint.json`. Git merged all nine. What it could not see is that main
  added three NEW modules over the same linter seam — `missing-link.ts` (+485),
  `orphan-concept.ts` (+239), `duplicate-title.ts` (+158) — and two of them import `QUERIES_DIR`,
  the constant `88a8202c` deleted. The replay is content-neutral per commit, so it kept the import
  and produced a tree that does not compile. `pnpm exec tsc --noEmit` named it exactly:
  `packages/wiki/src/linter/missing-link.ts(55,10): error TS2305: Module '"../utils/constants.js"'
  has no exported member 'QUERIES_DIR'.` and `packages/wiki/src/linter/orphan-concept.ts(36,10)`
  with the same code.
- **The six regions that were in substance conflicts, resolved by hand under the standing policy**
  (main wins on shared shape; this branch wins on the category). Every one is main-added or
  main-rewritten code meeting a value this branch deleted, and none was fixed by taking a side
  whole:
  1. `packages/wiki/src/linter/missing-link.ts` and `packages/wiki/src/linter/orphan-concept.ts`,
     `isConceptPage`. *Main* wanted `path.basename(path.dirname(filePath)) !==
     path.basename(QUERIES_DIR)`. *We* wanted no second category, and the constant is gone.
     *Written*: the same helper with the retired directory spelled `!== "queries"` and the doc
     block main wrote, plus the sentence this branch already uses in `links-axis.ts` and
     `freshness-axis.ts` ("the comparison survives the category's removal on purpose"). *Why*:
     `!== "queries"` is kept VERBATIM rather than narrowed to `=== "concepts"` so A6 and A7 still
     agree with A4 about every file a `wiki-wide` run hands them, `wiki/index.md` included — the
     doc comments in those very modules state that two axes over one corpus must not disagree —
     and a leftover `wiki/queries/*.md` file still enters neither count nor population.
  2. `missing-link.ts`, `MISSING_LINK_POPULATION_LABEL`. *Main*: "(query pages are outside every
     axis and are not counted here)". *We*: a payload sentence may not name the retired category
     (S2, and L6 already rewrote A2/A4/A5 for the same reason). *Written*: "(concepts is this
     wiki's only page category, so a leftover file in the retired wiki/queries directory is not a
     page and is counted nowhere)". *Why*: no count, population or item moves; only the sentence.
  3. `orphan-concept.ts`, `ORPHAN_CONCEPT_POPULATION_LABEL` and its module header. *Main*: "every
     page that is not a query page … (query pages are outside every axis …)" and a header saying
     the corpus "also carries query pages". *Written*: "every page of this wiki … (concepts is its
     only page category, so a leftover file in the retired wiki/queries directory is not a page and
     is counted nowhere)", with the header naming the leftover file instead of a second category.
  4. `duplicate-title.ts`, `DUPLICATE_TITLE_POPULATION_LABEL`, the `reportPath` doc block and the
     "concept-and-query scope" sentence. *Main*: "concept pages and query pages together", "reads
     BOTH directory families", and `wiki/queries/delta.md` as the example path. *Written*: "every
     page the run read … (concepts is this wiki's only page category, so a leftover file in the
     retired wiki/queries directory is not a page; …)", `reportPath` still derived from the path
     because a wide run can hand it any directory, and `wiki/concepts/delta.md` as the example.
     *Why*: the empty-title clause (L14) and the `count <= population` construction are untouched.
  5. `test/parity/__golden__/sdk.lint.json`. *Main*'s recording carried the three labels above and
     `A8`'s population `7`. *We* pin the one-category truth. *Written*: regenerated through the
     sanctioned path (`UPDATE_GOLDEN=1`, inside `test/parity/golden.ts`, never by hand) — four lines
     moved, the three labels and `7 → 6`, the seventh page having been the `queries` page the
     removed category used to bring to the parity corpus. **This is a baseline edit, and it is
     named here as one.**
  6. `test/fixtures/maintenance-checks.ts` and the five suites that read it or its constants.
     *Main*: a four-page corpus — `alpha`, `beta`, `gamma` in `concepts`, `delta` in `queries` — so
     the C3 title collision "crosses the `concepts`/`queries` boundary", seeded through the
     product's write sink on the row backend. *We*: `queries` is refused by that sink
     (`PageCategoryRefusedError: Page write refused: "queries" is not a wiki page category. The
     wiki holds one category, 'concepts', stored under wiki/concepts/; 'queries' was removed with
     it.`), and `f77ca673` deleted the `writeQuery` fixture helper two axis suites called.
     *Written*: four CONCEPT pages (every body byte-identical, `delta` moved directory and its
     summary sentence stopped calling itself the query half), `CONDITION_COUNTS` re-derived by hand
     from the new list — orphans `3/3 → 4/4`, missing links `1/6 → 1/12`, `info 4 → 5`, A8's `2` of
     `4` and the run's `2` errors unchanged — and the leftover-file case seeded the way this
     feature already seeds that shape (`wiki/queries/gamma.md` written straight to disk, L6 item 1).
- **RGB, observed, per adaptation and never blind.**
  - `test/linter/ test/lint-*.test.ts` RED before any test edit: `4 failed | 22 passed` files,
    `10 failed | 168 passed` tests — `lint-gate-invisibility` (4), `lint-report-only` (2),
    `linter/duplicate-title` (3, `TypeError: write is not a function`) and
    `linter/orphan-concept` (1, same). GREEN after: `26 passed` files, `178 passed` tests.
  - `pnpm run typecheck:tests` RED before the seam corpora moved: 5 files added to the allowance
    report, `234 → 242` diagnostics, six of them `TS2322: Type '"queries"' is not assignable to
    type '"concepts"'`. GREEN after: `1873 files checked; 234 baseline diagnostics in 85 files; no
    regression`.
  - The seam corpora told the truth the hand edit could not guess, in a second observed round:
    `3 failed | 201 passed` reporting the viewer's filesystem order (`alpha, beta, disk-only,
    vector-db`) and `counts.concepts` `3 → 4`. Both fixed from the run, then `26 passed`.
  - `test/parity-default.test.ts` RED on `sdk.lint` drift (three labels plus the A8 population),
    GREEN after the sanctioned regeneration; the coverage-gate case it also reddened was a
    consequence of the aborted capture, not a second defect.
- **Populations run, each its own command, with its scope named** (all
  `TESTCONTAINERS_REUSE_ENABLE=false`, Docker with `pgvector/pgvector:pg16`, never
  `LLMWIKI_TEST_DATABASE_URL`, never `LLMWIKI_TEST_ALLOW_NO_DATABASE=1` as evidence):
  `test/dimensions/` 96 files / 578 tests passed; `packages/wiki/src/citations/` 5 / 42;
  `test/answer-*.test.ts` 10 / 128; `test/query-*.test.ts` 16 / 74; `test/mcp/` 33 / 154;
  `test/viewer-*.test.ts test/viewer/` 75 / 805; `test/linter/ test/lint-*.test.ts` 26 / 178;
  `test/parity-default.test.ts test/parity-edge.test.ts test/ranking-baseline.test.ts` 3 / 10;
  `test/embeddings-*.test.ts` 27 / 232; `test/okf-*.test.ts test/export*.test.ts` 44 / 171;
  `test/indexgen.test.ts test/link-repair.test.ts test/page-*.test.ts` 7 / 59; main's health-shape
  pins as `git grep -ln "health-report" -- 'packages/**/*.test.ts' 'test/**/*.test.ts'` reports
  them (10 files) 10 / 69; main's twelve added test files over the span 10 / 56; and the nineteen
  branch-touched test files no named population covers (`test/freshness.test.ts`,
  `test/eval-*.test.ts`, `test/search-*.test.ts`, `test/compile-write.test.ts`,
  `test/mcp-server.test.ts`, `test/wiki-collect.test.ts`, `test/compounding.test.ts`,
  `test/context-pack.test.ts`, `test/project-state.test.ts`, `test/concepts-only-producers.test.ts`,
  `test/compiler/link-gate.test.ts`, `test/ranking-parity-v2-v3.test.ts`,
  `test/sdk/search-embedding-source.test.ts`,
  `packages/wiki/src/export/qualified-link-targets.test.ts`,
  `packages/wiki/src/wiki-page-categories.test.ts`) 19 / 215. Every one exit 0.
  **No population was sampled: each command names the glob or directory it ran.**
- **STEP 2.4's derivation is empty BY CONSTRUCTION and that is stated rather than papered over.**
  `git diff --name-only $(git merge-base HEAD 7a4ca774) 7a4ca774 -- packages/wiki/` → `0` paths,
  because the merge-base IS the target: main's whole `packages/wiki/` slice arrived with the
  rebase instead of sitting ahead of it. Substituted with the equivalent question — what main
  ADDED over the span — `git diff --name-only --diff-filter=A a8100a5f 7a4ca774 -- 'test/**'` → 12
  files, ten of them suites, all run above; main's added and changed `packages/wiki/` files are the
  fifteen in `git diff --stat a8100a5f 7a4ca774 -- packages/wiki/` (`1405 insertions, 97
  deletions`), whose readers are the linter, seam and parity populations listed above.
- **The metric the Manager asked for, in exactly the requested form.**
  `git diff --name-only main...HEAD | sort` → **184 paths**, and `git diff --stat main...HEAD` →
  `184 files changed, 4247 insertions(+), 1980 deletions(-)`. No two-range `comm -12` is offered:
  a changed-path set proves the two diffs do not overlap and **nothing** about whether the trees
  agree — the gates are what show that, and all six passed.
- **The post-rebase map: 21 pairs, every one verified by subject with `git log -1 --format=%s` on
  BOTH sides** (`git log --format=%H%x09%s` over `a8100a5f..ae18303b` and `7a4ca774..HEAD`,
  matched oldest to oldest: `0` mismatches): `b74aec88 → 25ec5774`, `7eba76a1 → dbb2c5b8`,
  `88a8202c → da992459`, `0e2d00d3 → 1edd2b67`, `f77ca673 → 17f41fdf`, `cfe393ec → 163bfc14`,
  `c3728d62 → 4a6982af`, `2ecf19a5 → cdaa3c33`, `6db2854d → 9b87505e`, `4e50f207 → b31ee09c`,
  `ad90b9c7 → d1efddb6`, `f130e4c9 → b43c98e9`, `3213c047 → 90cf338e`, `971aeda9 → 9a23e8c0`,
  `4ab318af → 5b318e38`, `0379b979 → b652b28a`, `aa908840 → 7d054245`, `f6a785bd → 2f4167d7`,
  `dbb3ee2f → 4840e97b`, `2429f0b9 → 1f557b7c`, `ae18303b → c00845c3`. The T-rows above carry the
  NEW side; L6, L7 and L8 keep the shas they were recorded with, and this map is what makes every
  one of those recoverable.
- **This slice's adaptation commits**, separate from the docs commit that records it:
  `b241ba03` — `fix(lint): stop main's new axes importing the retired page category` (the two
  `QUERIES_DIR` imports, the three population labels, the regenerated golden);
  `f0ac3ae1` — `test(lint): adapt main's maintenance corpus to the one page category`;
  `76b29881` — `test(parity): adapt the page-seam corpora to the single page category`. Every one
  carries `Risk: none` with its reason, and the hook's own `fallow` gate passed on each.
- **NOT run, explicitly.** The full suite in every form the hold names — `turbo run test --filter=//`,
  bare `vitest run` with no filter, `pnpm test` — and with it `test:affected`; `pnpm run build`;
  `pnpm run fallow:ci` and `pnpm run lint` as STANDALONE commands (both ran inside `gates:static`
  and passed there); and, as on every rebase before this one, an independent verifier. The
  concurrency-sensitive `test/module-graph-crawl.test.ts` was never selected by a named population.

**L10 — the branch rebased onto main a FIFTH time (`d27d6a2a`): zero conflicts, nothing broken,
one warning the next reader needs about this campaign's recon reports.**
- **Target and merge-base.** `git fetch origin && git rev-parse main` →
  `d27d6a2a7684a5abf00cbb5cbb480b8e11fd424d`. `git merge-base HEAD d27d6a2a` →
  `7a4ca774d7b7ddae38907443d4788e9662ebcdf1` — the FOURTH rebase's own base, which was main's
  former tip. main added 50 commits over that point (`git rev-list --count 7a4ca774..d27d6a2a` →
  `50`) and the branch carried 25 (`git rev-list --count 7a4ca774..b43dce6f` → `25`, unchanged
  after the rebase).
- **The replay stopped NOWHERE, and that is the whole conflict table.** `git rebase d27d6a2a` →
  twenty-five picks and `Successfully rebased and updated refs/heads/feat/wiki-concepts-only`.
  `git reflog`: `rebase (start): checkout d27d6a2a` (HEAD@{26}), then 25 `rebase (pick)` entries,
  then `rebase (finish)` (HEAD@{0}). No `rebase (continue)`, no conflict stop, no `--skip`, no
  `-X ours/theirs`, no whole-file `checkout --ours/--theirs`, no `--no-verify`. **There is
  therefore no path · main wanted · we wanted · WINNER · what I wrote table for this rebase:
  there was no conflict to resolve, and inventing one would be a false report.** The stated
  priority rule — the threat gate (`packages/wiki/src/dimensions/coordinator.ts`, `873f3dfd`) and
  the `holdForReview` / `suppressResolved` seams and pending-resolution record from `d27d6a2a`
  WIN, the concepts-only narrowing adapts to them, never the reverse, and `feat/kg-ontology-health`
  (`fa240cd2`) shape wins wherever it collides — was never invoked, because Git found no region
  where the two sides disagree. **It still holds for any later rebase.**
- **What main's slice actually is, and why it did not collide.** main's 50 commits are the
  threat-gate / resolution flow: `packages/wiki/src/dimensions/coordinator.ts`,
  `dimensions/review-hold.ts`, `services/resolution/*` (acceptance store, pending store,
  resolution actions, suppression, types), `services/ingest/service.ts`,
  `mcp/resolution-tools.ts`, `mcp/tool-names.ts`, `mcp/tools.ts`, `linter/{contradiction-key,
  finding-id,remediation,types}.ts`, `foundation/src/lint-{threat,verdict}.ts`, plus the api and
  kg counterparts. None of those files is one this branch edits.
- **The changed-path intersection is FOUR files, measured.** `comm -12` of
  `git diff --name-only 7a4ca774 d27d6a2a` (85 paths) with `git diff --name-only 7a4ca774
  b43dce6f` (184 paths) → `docs/guides/mcp-agent-integration.mdx`,
  `packages/wiki/src/utils/constants.ts`, `README.md`, `test/mcp-server.test.ts`. And a zero- or
  small-intersection figure means only that the diffs are disjoint per path — it does **not** mean
  the trees agree; the gates below are what say they do. `packages/wiki/src/utils/constants.ts` is
  the one that mattered: main appended `PENDING_RESOLUTIONS_DIR`, `PENDING_RESOLUTION_TTL_ENV_VAR`,
  `DEFAULT_PENDING_RESOLUTION_TTL_MS`, `ACCEPTANCES_FILE` and `MAX_ACCEPTANCES_BYTES` BELOW the
  region this branch trimmed, so both sides landed and no constant was resurrected. The README and
  docs hunks are main's two added pointers to `docs/high-threat-resolutions.md`.
- **The failure mode the fourth rebase found did NOT recur, and it was checked rather than
  assumed.** L9's defect was main adding modules that import a constant this branch deleted
  (`QUERIES_DIR`), which the content-neutral replay preserves into a tree that does not compile.
  So the same question was asked first this time, before any other check:
  `git diff --name-only --diff-filter=A 7a4ca774 d27d6a2a` → 37 added files, filtered through
  `grep -ln "QUERIES_DIR\|'queries'\|\"queries\""` → **no match**. No main-added file names the
  retired constant or the retired category. `pnpm exec tsc --noEmit` → **exit 0**, confirming it.
- **Nothing needed adapting, so there is no RGB of an adaptation to report — and no RED was
  invented.** The one thing that could have broken the category (`queries` reappearing as a
  declared category, a CHECK, a scan loop, a fixture seed, a payload sentence, a published id, or
  a save destination) was checked by grep over main's added files and by the compile, and it did
  not happen. **This entry claims no test passed because of a change made here: no source line was
  edited for this rebase.** The commit it adds is this document, plus the rewritten Commit cells.
- **Populations run, each its own command, scope named, `TESTCONTAINERS_REUSE_ENABLE=false`,
  Docker `pgvector/pgvector:pg16`, never `LLMWIKI_TEST_DATABASE_URL`, never
  `LLMWIKI_TEST_ALLOW_NO_DATABASE=1` as evidence.** `pnpm exec tsc --noEmit` exit 0.
  `pnpm run typecheck:tests` → `1904 files checked; 234 baseline diagnostics in 85 files; no
  regression`, exit 0. `pnpm run gates:static` → all 6 gates PASS in 30.5 s, exit 0 (tsc 7.8 s,
  typecheck:kg 8.2 s, typecheck:tests 19.9 s, fallow:ci 3.3 s, fallow:kg 1.1 s, lint 14.5 s).
  `test/linter/ test/lint-*.test.ts` 27 files / 185 tests passed — one file and seven tests above
  L9's 26/178, main's `test/lint-threat-blocking.test.ts` being new. `test/dimensions/` 96 / 578.
  `test/mcp/ test/mcp-server.test.ts` 34 / 178. `test/answer-*.test.ts test/query-*.test.ts
  packages/wiki/src/citations/` 31 / 244. `test/parity-default.test.ts test/parity-edge.test.ts
  test/ranking-baseline.test.ts test/parity/` 3 / 10 (the regenerated `sdk.lint.json` golden still
  matches). main's resolution and threat suites, which are the only place its slice meets this
  tree: `packages/wiki/src/services/resolution/ packages/wiki/src/dimensions/review-hold.test.ts
  packages/wiki/src/services/ingest/resolution-hold.test.ts
  packages/wiki/src/mcp/resolutions.test.ts` 7 / 80; and
  `packages/api/src/host/api-resolutions.test.ts packages/api/src/lint-threat-axis.test.ts
  packages/api/src/lint-verdict.test.ts packages/api/src/kg-lint-shape-compatibility.test.ts
  test/control-gates.test.ts packages/wiki/src/linter/` 8 / 94. This feature's own pins
  (`test/concepts-only-producers.test.ts`, `packages/wiki/src/wiki-page-categories.test.ts`,
  `test/wiki-collect.test.ts`, `test/compile-write.test.ts`) 4 / 43. Every one exit 0. **The full
  suite was NOT run** — it is the Lead's, on the head handed off.
- **STEP 2's conflicted-path derivation is empty BY CONSTRUCTION, stated rather than papered
  over.** `git diff --name-only $(git merge-base HEAD d27d6a2a) d27d6a2a` uses a merge-base that
  IS the target (`d27d6a2a`), so it returns 0 paths: main's entire slice arrived with the rebase
  instead of sitting ahead of it. Substituted with the equivalent question — what main added over
  the span, 37 files, none of them naming the retired constant or category (see above) — and with
  the four-file intersection that IS non-empty.
- **WARNING for the next reader: four recon reports in this campaign cited paths that do not
  exist, and the reports are unreliable.** The paths were `packages/viewer/path-safety.ts`,
  `packages/tonal/tonal-base/graph/knowledge-graph.ts`,
  `packages/query/tensordomain/sync-knowledge-graph.ts` and
  `packages/word/count/word-embedding.ts`; one of them carried plausible line numbers, which is
  what made it dangerous. All four are absent, verified here rather than remembered:
  `ls` on each returns `No such file or directory`, `git ls-files` over
  `packages/viewer/path-safety.ts packages/tonal/* packages/query/* packages/word/*` returns 0
  paths, and `ls packages/` lists exactly `api foundation llmwiki-kg wiki` — there is no `viewer`,
  `tonal`, `query` or `word` package in this tree at all. Every one of those claims was
  **discarded**, not reconciled. Treat any recon premise in this campaign as unverified until a
  command reproduces it, `path:line` or nothing.
- **The migration file, quoted for the record because it is the one artifact the data ruling
  rests on.** `packages/wiki/src/dimensions/wiki/migration_wiki_concepts_only.sql` is 141 lines,
  its last statement is `commit;` at line 141, and it is the file's only `commit;`
  (`grep -nc "commit;"` → `1`). It has **no `down` section anywhere**: `grep -ni "down"` → no
  match (exit 1), `grep -nc "rollback"` → `0`, and `grep -ni "down\|rollback\|restore"` matches
  only two PROSE lines, 67 and 122, both containing "restored" in the sense of row-level-security
  `FORCE` being put back inside the transaction — not a reversal step. There is no second phase,
  no revert path, and no target the file defines for undoing itself.
- **The post-rebase map: 25 pairs, every one verified by subject on BOTH sides.** Command:
  `paste <(git log --reverse --format='%h%x09%s' 7a4ca774..b43dce6f) <(git log --reverse
  --format='%h%x09%s' d27d6a2a..HEAD)`, matched oldest to oldest, `0` mismatches:
  `25ec5774 → 0706000d`, `dbb2c5b8 → 0cfabcf4`, `da992459 → 4871bf3b`, `1edd2b67 → cf697a9d`,
  `17f41fdf → 8637ef23`, `163bfc14 → 03152a5f`, `4a6982af → 19f32880`, `cdaa3c33 → 42dfcfbe`,
  `9b87505e → b3a753e6`, `b31ee09c → 67df6dde`, `d1efddb6 → c57cb511`, `b43c98e9 → 093fb8dc`,
  `90cf338e → 51f85e04`, `9a23e8c0 → 802e883b`, `5b318e38 → 31292eae`, `b652b28a → f34c0f20`,
  `7d054245 → 47fa3639`, `2f4167d7 → bb32ed2c`, `4840e97b → 9afaffa5`, `1f557b7c → 026d2108`,
  `c00845c3 → 33cf4a13`, `b241ba03 → 5425892f`, `f0ac3ae1 → 2f1c361d`, `76b29881 → 4e62c880`,
  `b43dce6f → a8a228b9`. **Every T-row Commit cell above was rewritten from this map**, and each
  pair was confirmed by comparing `%s` on both sides — the subject, not the sha, is the identity.
  L6–L9 keep the shas they were recorded with; this map is what makes every one recoverable.
- **This slice's commit:** `docs(odd): record the fifth rebase`, `Risk: none` — it records a
  rebase and rewrites a table, and touches no source. A commit cannot state its own sha.
- **NOT run, explicitly.** `turbo run test --filter=//` in every form, bare `vitest run` with no
  filter, `pnpm test`, `test:affected`, `pnpm run build`, and an independent verifier. The
  concurrency-sensitive `test/module-graph-crawl.test.ts` was not selected by any named
  population.
