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
| T1 | S2 | worker | Freeze the surface: one test file asserting the category set is `["concepts"]` across the declaration sites — RED before any edit | 1724f5a4 |
| T2 | S2, S3 | worker | Narrow the SQL CHECK on `wiki.pages.page_directory` (and `wiki_candidates.target_directory`) in a new migration; shape fixed by the S3 ruling | ac8970fc |
| T3 | S3 | worker | Row migration for existing `queries` rows — delete or reclassify, per the S3 ruling | ac8970fc |
| T4 | S2, S5 | worker | Collapse the types and constants: `PageDirectory`, `AnswerCitation`/`okf/types`, `CompilePageNamespace`, `MarpSource`/`MARP_SOURCES`, `RESERVED_NAMESPACES`, the five directory arrays, `QUERIES_DIR`, profile default | 1724f5a4 |
| T5 | S2 | worker | Producers stop minting `queries`: `commands/query-save.ts`, `import/run.ts` + `import/okf-map.ts`, the compile write sink | 85b91a13 |
| T6 | S2, S5 | worker | Answer pipeline: manifest, publication, and citation index stop requiring and retaining `queries` | 0b1e6e19 |
| T7 | S2 | worker | Readers: `read_page` + MCP resources, llms.txt, OKF index/type, GraphML, JSON-LD, viewer counts, retrieval namespaces, freshness, embeddings tables, linter, indexgen/status | 1724f5a4 + fc13dfea |
| T8 | S2 | worker | Fixtures and goldens: the eight `queries` fixture builders and the four parity goldens holding `queries/what-is-alpha`; the pre-parity SQL snapshot keeps pinning the old constraint | 6c04ef9d |
| T9 | S4 | worker | Wikilink policy for the fifteen `[[queries/…]]` test bodies, per the S4 ruling | 0b1e6e19 + 6c04ef9d |
| T10 | S2 | worker | Docs: the `queries` text in README, `docs/concepts/wiki-model.mdx:38-39`, `docs/guides/open-knowledge-format.mdx` (4 `queries/` hits), the profiles docs, CHANGELOG | 120a2e56 |
| T11 | S2 | worker | Gates: `tsc`, `typecheck:tests`, `build`, `test:affected`, `fallow:ci`, `lint` | gates:static all 6 PASS (27.6 s); build PASS; test:affected exit 78 (full unit tier, ran nothing); gate of record at 920389c5: 969 files, 964 passed, 5 skipped, 0 failed, exit 0 (492 s) |
| T12 | S6 | worker | Saved-answer destination: `query --save` is REFUSED (not redirected), the destination requirement and the `queries/<slug>` id minting are deleted, and the refusal's four effects are asserted per case (exit code, exact message, byte-identical `wiki/` tree, unchanged row count) | f233ca03 + 920389c5 (S6 refusal: message, code answers-not-persisted, no page, no row); 45b9cfba holds the refusal itself |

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
