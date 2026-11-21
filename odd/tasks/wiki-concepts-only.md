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
| T1 | S2 | worker | Freeze the surface: one test file asserting the category set is `["concepts"]` across the declaration sites — RED before any edit | c2858d33 |
| T2 | S2, S3 | worker | Narrow the SQL CHECK on `wiki.pages.page_directory` (and `wiki_candidates.target_directory`) in a new migration; shape fixed by the S3 ruling | aac1b476 |
| T3 | S3 | worker | Row migration for existing `queries` rows — delete or reclassify, per the S3 ruling | aac1b476 |
| T4 | S2, S5 | worker | Collapse the types and constants: `PageDirectory`, `AnswerCitation`/`okf/types`, `CompilePageNamespace`, `MarpSource`/`MARP_SOURCES`, `RESERVED_NAMESPACES`, the five directory arrays, `QUERIES_DIR`, profile default | c2858d33 |
| T5 | S2 | worker | Producers stop minting `queries`: `commands/query-save.ts`, `import/run.ts` + `import/okf-map.ts`, the compile write sink | 2227f9cd |
| T6 | S2, S5 | worker | Answer pipeline: manifest, publication, and citation index stop requiring and retaining `queries` | f21d9840 |
| T7 | S2 | worker | Readers: `read_page` + MCP resources, llms.txt, OKF index/type, GraphML, JSON-LD, viewer counts, retrieval namespaces, freshness, embeddings tables, linter, indexgen/status | c2858d33 + 1c79e778 |
| T8 | S2 | worker | Fixtures and goldens: the eight `queries` fixture builders and the four parity goldens holding `queries/what-is-alpha`; the pre-parity SQL snapshot keeps pinning the old constraint | a0795f5b |
| T9 | S4 | worker | Wikilink policy for the fifteen `[[queries/…]]` test bodies, per the S4 ruling | f21d9840 + a0795f5b |
| T10 | S2 | worker | Docs: the `queries` text in README, `docs/concepts/wiki-model.mdx:38-39`, `docs/guides/open-knowledge-format.mdx` (4 `queries/` hits), the profiles docs, CHANGELOG | f8ff7c35 |
| T11 | S2 | worker | Gates: `tsc`, `typecheck:tests`, `build`, `test:affected`, `fallow:ci`, `lint` | gates:static all 6 PASS (27.6 s); build PASS; test:affected exit 78 (full unit tier, ran nothing); gate of record at 234fe696: 969 files, 964 passed, 5 skipped, 0 failed, exit 0 (492 s) |
| T12 | S6 | worker | Saved-answer destination: `query --save` is REFUSED (not redirected), the destination requirement and the `queries/<slug>` id minting are deleted, and the refusal's four effects are asserted per case (exit code, exact message, byte-identical `wiki/` tree, unchanged row count) | 61adaeff + 234fe696 (S6 refusal: message, code answers-not-persisted, no page, no row); f576896b holds the refusal itself |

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
