# wiki-health-lint — health checks for the wiki linter (report only, concepts only)

Status: Phase 1 complete (map + task list). No implementation until the Manager rules.
Branch: `feat/wiki-health-lint` · Evidence pinned to commit `d6d68c829d92d771e163fed1ba4a25d1fdc26542`

## Specs

**S1 — Scope is concept pages only; `queries` is not counted, not reported, not mentioned.**
Human, verbatim: "ya hagamos ese linter que quedamos, recuerda no contar queries, solo concepts, solo debe reportar entonces no corregir". A branch in flight (`feat/wiki-concepts-only`) is deleting the query category. These checks must not depend on whether that branch has landed and must produce the same report either way.

**S2 — Report only; never correct.**
Human, verbatim: "solo debe reportar entonces no corregir". No `--fix`, no repair flag, no hidden normalisation, no "safe" redirect rewrite, no page rewritten as a side effect of being checked. If a page is written, the wrong thing was built.

**S3 — Five health axes.** The wiki is a compiler — sources in, pages out — so its health is the fidelity of that compilation, not the density of its links.
- **A1 Coverage.** A concept page with no source; a source that produced no concept page. Measured in both directions: a page invented from nothing and a source silently dropped look identical to "nothing to report".
- **A2 Freshness.** The page was compiled from content the source no longer has. The most dangerous of the five: the page looks healthy, its links resolve, and it answers confidently with something stale.
- **A3 Fake source.** The page's source reference does not resolve at all. Distinct from A2: A2 is "stale but real", A3 is "does not exist".
- **A4 Broken wikilink.** A link whose target page does not exist in that Stack. Do not attempt to resolve intent.
- **A5 Link-graph integrity.** Derived views disagree with what they derive from: duplicate or colliding node ids, an export minting an IRI no node declares, backlinks that contradict forward links. Report if cheap; if it belongs to a producer bug rather than a checkable state, say so and name it out of scope rather than faking a check.

**S4 — Orphan-ness is not a finding.**
No backlinks, no categories, no links at all — silent. There is no "link density" axis and there must not be one.

**S5 — Report shape, per axis.**
- the absolute count **and** the population it was measured against — "0 broken links" out of 3 pages is a different fact from 0 out of 3000;
- the named items, not only the number: which page has no source, which is stale, which target did not resolve;
- a third state, `no-verificado`, when the axis could not be measured at all — a Stack with no recorded sources has UNKNOWN coverage, not perfect coverage; a green that proves nothing is the failure mode this repository keeps finding;
- for A4, name the unresolved target verbatim. A link into a category that was deliberately removed must be visible as that target, not silently suppressed and not counted as a defect of the page that linked it.

**S6 — Extend the existing surface; do not add a parallel one.**
"One transport, or none." If `lintByTier` is where findings live, the new checks are tiers of it, not a second endpoint that a consumer has to discover separately.

**S7 — Tests.**
One test per axis, each bisected: a fixture Stack carrying that specific defect produces the finding, and a clean fixture produces silence. A test that a `queries` page present in the fixture produces no finding and no count in any axis. A test proving nothing is written: after running every check over a fixture, the stored rows and the on-disk pages are byte-identical to before — the pin for S2 that would catch a future `--fix` smuggled in.

**S8 — Constraints.**
Node 24 for every command. Never `--no-verify`, never `HUSKY=0`. No `.env`, no keys, no credentials, no provider spend. `TESTCONTAINERS_REUSE_ENABLE=false`. `wiki ↔ kg` and `{wiki,kg} → api` stay forbidden. Nothing pushed, no PR, no merge. Work-unit commits of ~400 authored lines each, split rather than bundled.

**S9 — A5 is in scope: narrow, read-only, touching no exporter.**
Manager ruling: "Include it as a reporter that reads the export document and compares declared against referenced IRIs." "Touch no exporter." It must exist as a check and not only as a test, because `packages/wiki/src/export/qualified-link-targets.test.ts:116-123` passes because its **fixture** is clean, not because a real Stack is: a test that fails at CI is not a check a user can run against their own data, and the human's requirement is a report they can read.

**S10 — The report states its scope in words; the new axes are concept-only.**
Manager ruling: "Do not touch the 15 existing rules." The new axes measure concept pages and are silent on `queries`. Because `lint_wiki` still sweeps query pages through those existing rules, a reader cannot otherwise tell which population a number describes: "A route that legitimately excludes a dimension must SAY so" — silence is what made the human believe a running dimension did not exist. An axis that could not be measured over the stated population reports `no-verificado`.
Named dependency, recorded so the split is not re-litigated later: the branch `feat/wiki-concepts-only` is deleting the `queries` category outright, so once it lands there are no query pages for either path to report.

**S11 — No gate, stated in those words.**
"This linter reports and provably cannot fail a build." Report-only was the human's requirement; a gate would be a separate unit and a separate decision. Corollary: `deterministicErrors` (`packages/wiki/src/linter/tiers.ts:77`) is computed and consumed by nobody, so it is either surfaced in the report this unit builds or deleted. "Do not leave a computed verdict that nothing reads — that is the same defect class as the linter that guarantees nothing."

**S12 — A1 must not be a false-positive machine.**
`wiki.pages.source_identity` NULL is deliberate, and the schema says so in words (`packages/wiki/src/dimensions/wiki/schema.sql:87`). A1 reports a NULL page only when it can distinguish a deliberate NULL from a reference that fails to resolve, and that second case is A3, not A1. "If the distinction is not measurable, the axis reports `no-verificado`, not a count of NULLs."

**S13 — Coverage is primary-source-only, and the report says so.**
Only the primary source is relational (`wiki.pages.source_identity`); additional sources live inside `wiki.pages.attribution_gaps` JSON and are relationally invisible. That limit is stated as a sub-dimension carrying its own `no-verificado`: "primary-source coverage measured; additional attribution unverified."

**S14 — Named, deliberately out of scope.**
- `lintByTier` is computed (`packages/wiki/src/linter/index.ts:162`) and surfaced by no MCP tool: a tiered report nothing can read. Surfacing it is not part of this unit; it is named here as the standing defect it is.
- No HTTP route is added. `lint_wiki` is the one transport; new axes ride inside it.

## Tasks

- **T1** — S5, S6, S10, S11, S13 — **Load-bearing: runs first and alone, before any axis rides on it.** Per-axis report substrate carrying the absolute count, the population it was measured against, and a third `no-verificado` state; an explicit scope statement in words naming which population each number describes; a file-backed Stack (`packages/wiki/src/linter/index.ts:269-283`) produces `no-verificado` rather than a zero; `deterministicErrors` surfaced here or deleted. No new tool, no new endpoint. — commit: b5e1cfaa, 9dfed6cc
- **T2** — S3 (A1), S12, S1 — A1 direction 1: concept page with no source, under the NULL discipline (deliberate NULL versus an unresolvable reference; the unresolvable case belongs to A3 in T4). — commit: 3d217ee2
- **T3** — S3 (A1), S1, S5 — A1 direction 2: a compiled source document that produced no concept page. Population is source documents that HAVE a `wiki.source_compile_state` row; a source with no compile-state row was never compiled and is not counted. The finding is made in SQL on the concept side of the join, because `concept_slugs` may name a query page (the direction-1 fixture names one): a source whose every slug resolves to a query page, or to no page at all, produced no concept page. Empty population (nothing compiled) is demoted to `no-verificado` by the substrate. — commit: 8d35e69b
- **T4** — S3 (A3), S1 — A3 fake source: a `wiki.pages.source_identity` with no matching row in `wiki.source_documents`. Landed in `packages/wiki/src/linter/coverage.ts` as `conceptPagesNamingSource` + `fakeSourceMeasurement`, riding the SAME `readCoverage` resolution as A1 (`measurePageSourceAxes` returns both axes), with the reference named verbatim in each item's detail. — commit: 047546e7
- **T5** — S3 (A2), S5 — A2 freshness: reuse the existing content-hash staleness detection unchanged; add population and named items to the report. Landed as `packages/wiki/src/linter/freshness-axis.ts`, consuming the SAME `FreshnessSnapshot` object `checkStalePages` consumed in that run (built once in `collectGroupsInScope`), with an agreement test against the existing rule. — commit: b27260c5
- **T6** — S3 (A4), S5 — A4 broken wikilink: reuse the existing check; name the unresolved target verbatim; add population. — commit: pending
- **T7** — S9 — A5: read the export document and report declared-versus-referenced IRI disagreement. Touches no exporter. — commit: pending
- **T8** — S13 — Primary-source-only coverage sub-dimension, carrying its own `no-verificado`. — commit: pending
- **T9** — S7 — Report-only pin, sequenced immediately after T1 and extended as each axis lands: run every axis over a fixture and assert the stored rows and the on-disk pages are byte-identical, and assert a `queries` page produces no finding and no count in any axis. Built on the `test/ask-no-mutation.test.ts` precedent, so that a future `--fix` smuggled in must fail it. — commit: 0b95315f
- **T10** — S6, S14 — Documentation and the `lint_wiki` tool description updated to the new report shape; `lintByTier`'s unsurfaced state recorded as a standing defect. — commit: pending

## Log

**L1 — human, verbatim:**
"ya hagamos ese linter que quedamos, recuerda no contar queries, solo concepts, solo debe reportar entonces no corregir"

**L2 — Phase 1 evidence map (read-only, audited twice, pinned to `d6d68c82`).**
- Registry: `packages/wiki/src/linter/index.ts:79` `RULES_WITHOUT_SCHEMA` (13 rows), `:102` `RULES_WITH_SCHEMA` (1), `:107` `RULES_WITH_FRESHNESS` (1) = **15 rules**; `declaredRuleTiers()` at `:276`.
- Tiers: `packages/wiki/src/linter/tiers.ts:40` `LintTierV1 = "deterministic" | "provider-judgement" | "derived-view"`.
- Finding: `packages/wiki/src/linter/types.ts:7-20` `LintResult { rule; severity: "error"|"warning"|"info"; file; message; line?; entityType? }`. Result: `types.ts:22-27` `LintSummary { errors; warnings; info; results }`. Tiered: `tiers.ts:33-38` `TieredLintReportV1 { deterministic; providerJudgement; derivedView; deterministicErrors }`.
- Entry points: facade `packages/wiki/src/sdk/core.ts:205,207`; MCP tool `lint_wiki` `packages/wiki/src/mcp/wiki-read-tools.ts:370`, handler `:386-388`, sole parameter `stackId`; **no HTTP route** (`packages/api/src` has zero lint routes; siblings `api.ts:865` `/api/ingest`, `:870` `/api/compile`, MCP mount `/mcp`).
- Nothing fails on a finding: the only CI lint gate is the ESLint house-rule ratchet (`.github/workflows/ci.yml:114` → `scripts/lint-ratchet.ts`). No script or workflow consumes wiki lint.
- No denominator exists anywhere: `LintRuleAggregate` (`packages/wiki/src/linter/cache.ts:34-48`) carries numerators only.
- Sources: `wiki.source_documents` (`schema.sql:270`) with `source_identity` `:275`, `content` `:286`, `content_hash` `:290`; `wiki.source_compile_state.concept_slugs text[]` (`:332`) and `compiled_hash`; `wiki.pages.source_identity text null` (`:87`, NULL is deliberate and documented) and `wiki.pages.attribution_gaps jsonb` (`:104`). No page-to-source join table exists.
- A2 already exists and compares content hashes, not timestamps: `packages/wiki/src/freshness/index.ts:55` `if (live.some((o) => o.currentHash !== o.recordedHash)) return "stale";`.
- A4 already exists whole: `checkBrokenWikilinks` `packages/wiki/src/linter/rules.ts:89`, tier `deterministic`, severity `"error"`.
- A1, A3 and A5 have no rule today: `grep` for `source_identity`, `concept_slugs`, `attribution_gaps` and `wiki.source_documents` inside `packages/wiki/src/linter/` returns 0 hits for each.
- `checkOrphanedPages` (`rules.ts:128`) reads only a frontmatter flag `meta.orphaned === true` and emits `rule: "orphaned-page"`, `severity: "warning"`. It counts no links and no categories, so S4 is not violated by the existing surface.
- Page IRIs are minted entirely inside `packages/wiki` (`export/link-targets.ts:55`, `export/json-ld.ts:21,32`); `packages/llmwiki-kg` contains no IRI code (`\biri\b`, `\bIRI\b`, `@id` all return 0), so an A5 check crosses no forbidden boundary.
- No test pins "lint writes nothing": no lint test mentions `git status`, `porcelain` or storage immutability. Only a comment at `linter/index.ts:244-245` asserts lint is read-only, and a precedent for such a pin exists at `test/ask-no-mutation.test.ts`.

**L3 — Manager rulings, Phase 2 (verbatim on the decisive lines).**
- A5: "A5 is IN, narrow, read-only" — "Include it as a reporter that reads the export document and compares declared against referenced IRIs." "Touch no exporter." Reason it must be a check and not only a test: "export/qualified-link-targets.test.ts:116-123 passes because its **fixture** is clean, not because a real Stack is." "A test that fails at CI is not a check a user can run against their own data — and the user's requirement is a report they can read."
- Query pages: "Do not touch the 15 existing rules." "New axes are concept-only and silent on `queries`." Condition: "the response must state its scope in words." "A route that legitimately excludes a dimension must SAY so" — "silence is what made the human believe a running dimension did not exist." Recorded: "`feat/wiki-concepts-only` is deleting the `queries` category outright, so once it lands there are no query pages for either path to report."
- Gate: "no gate: accepted, and say it in the document" — "This linter reports and provably cannot fail a build." "`deterministicErrors` is computed at `tiers.ts:77` and consumed by nobody. Either surface it in the report you are building, or delete it. Do not leave a computed verdict that nothing reads — that is the same defect class as the linter that guarantees nothing."
- A1: "A1 must not be a false-positive machine." "If the distinction is not measurable, the axis reports `no-verificado`, not a count of NULLs."
- Coverage: "Coverage is primary-source-only, and the report says so" — "primary-source coverage measured; additional attribution unverified."
- Substrate: "T1 is load-bearing and I want it first and alone." "A count without a population is a metric that lies by omission, and a file-backed Stack must produce `no-verificado` rather than a zero."
- Pin: "The report-only pin is the deliverable's spine." "A future `--fix` smuggled in must fail that test."
- Out of scope: "`lintByTier` is computed and surfaced by no MCP tool. Do not build its surfacing in this unit. Name it in the document as the standing defect it is: a tiered report nothing can read." "Do not add an HTTP route. `lint_wiki` is the one transport; new axes ride inside it."
- Slicing: "Slices of ~400 authored lines; if T1 plus an axis cannot fit one, they are two commits."

**L4 — Spanish-string re-verification.**
All three strings MATCH the expected values character for character, checked before any edit.

**L5 — T9 pinned; and a population now says what it counted.**
- T9 (S7/S2) landed as commit `0b95315f`: `test/fixtures/report-only.ts` and `test/lint-report-only.test.ts`, 356 authored test lines, no source line. T9's task line above carries that SHA.
- S5 amended in the substrate, at the Manager's instruction: `HealthAxisReportV1` gained `populationLabel`, REQUIRED when `state` is `measured` and absent on a `no-verificado` axis, and `buildHealthReportV1` refuses a measurement whose population nobody labelled with its own reason — the same runtime guard that already refuses "0 of 0", "9 of 2" and "3 findings, none named". Rationale: a count with no population lies by omission, and a population with no label lies the same way in the other direction — "0 of 300" over concept pages and "0 of 300" over concept pages AND query pages are the same digits over different facts.
- `test/parity/__golden__/sdk.lint.json` is UNCHANGED by that amendment, and the reason is the point: no axis is measured yet, a `no-verificado` axis carries no label, so no new key exists to serialize. Regenerated with `UPDATE_GOLDEN=1` and the file stayed byte-identical to HEAD.
- The commit carrying this entry is `daf6d3b0`; a commit cannot name its own SHA, so it is recorded here.

**L6 — T2 blocked on a schema premise, awaiting the Manager's ruling. T2 stays `pending`.**
The instruction for A1 direction 1 assumes `wiki.pages.compiled_hash`. That column does not exist on that table. Evidence, from `packages/wiki/src/dimensions/wiki/schema.sql`:
- `create table if not exists wiki.pages (` — `:71`
- its columns: `stack_id` `:72`, `page_directory` `:73`, `slug` `:74`, `title` `:75`, `source_identity text null` `:87`, `summary` `:88`, `tags` `:89`, `links` `:90`, `body` `:91`, `orphaned` `:92`, `archived` `:93`, `created_at` `:94`, `updated_at` `:95`, `aliases` `:101`, `attribution_gaps` `:104`, `primary key (stack_id, page_directory, slug)` `:106`. No `compiled_hash`, and no other compilation marker.
- `compiled_hash` exists once in the whole file, on a DIFFERENT table: `wiki.source_compile_state.compiled_hash text not null` — `:328`. It is per SOURCE DOCUMENT, not per page.
- The page path column is `page_directory` (`:73`, closed set `('concepts', 'queries')`) plus `slug` (`:74`); there is no path column, so "path under the concepts directory" is `page_directory = 'concepts'`.
- `grep -n "compiled_hash" packages/wiki/src/dimensions/wiki/schema.sql` → exactly one hit, `328:    compiled_hash text not null,`.
So the population "concept pages that claim a compilation (`compiled_hash IS NOT NULL`)" has no column to read, and the deliberate-NULL exclusion it depends on cannot be applied as written. No code was written for T2; the axis still reports `no-verificado` and no label.
- Correction recorded so nobody re-derives the false premise: **A1 direction 1 therefore reads `wiki.source_compile_state.concept_slugs`** — the compile's own record of the pages it produced (`schema.sql:332`) — and **`wiki.pages.compiled_hash` DOES NOT EXIST** on this schema at all. Any later brief that says otherwise is wrong.

**L7 — Manager ruling on T2, and what landed.**
- Ruling, verbatim: "**option (a)**. `wiki.source_compile_state.concept_slugs` is the compile's OWN record of which pages it produced, so 'this page claims a compilation' has a real signal behind it — unlike anything inferable from `wiki.pages`, which records no compilation marker at all."
- Conditions, all honored: (1) `populationLabel` names the JOIN — "concept pages named by a source's compile state: pages under wiki/concepts whose slug appears in some wiki.source_compile_state.concept_slugs row of this Stack (a page nothing recorded as produced by a compile — an authored page, for example — is outside this denominator by design)"; (2) an empty population is passed to the substrate untouched, which demotes it to `no-verificado` through its own empty-population invariant — pinned by a test that seeds a recorded source and NO compile state; (3) `page_directory = 'concepts'` in the query, so a named query page enters neither count nor population; (4) the INNER join keeps a named slug with no page out (direction 2 / A3 territory) and an empty `concept_slugs` contributes nothing (T3); (5) one SELECT, no INSERT/UPDATE/DELETE, and the report-only pin still passes with A1 `measured`.
- Where: `packages/wiki/src/linter/coverage.ts` (new; the query and the label), `packages/wiki/src/linter/index.ts` (`measureCoverage` rides into `buildHealthReportV1`'s `measured` on the Stack path only), `packages/wiki/src/linter/health.ts` (A1's `UNMEASURED_AXIS_REASONS` entry deleted; a fallback reason for an axis with no entry), `test/linter/coverage-axis.test.ts` (new; four bisected cases).
- File-backed runs are unchanged: `measureCoverage` answers `undefined` there, so A1 keeps reporting the no-recorded-sources reason verbatim, and `test/parity/__golden__/sdk.lint.json` stays byte-identical.

**L8 — T3: A1's second direction, and the one substrate change it needed first.**
- **Substrate, before the axis (commit `471f8e52`)**: `HealthAxisReportV1` gained `readonly direction?: string`, and `HealthRunV1.measured` now accepts a LIST of measurements per axis, so an axis with several directions reports one entry each. The ordering contract is stated in `HEALTH_AXIS_IDS`'s doc comment and pinned by tests: A1's entries are adjacent and page-side first, then A2..A5 once each. An entry that states no direction on a multi-direction axis is refused through the substrate's own refusal path (`directionReason`), and each direction is judged SEPARATELY, so half an axis being unmeasurable does not erase the half that was measured. `test/lint-health-report.test.ts`'s ordering assertion became "the five ids in order, with adjacent repeats collapsed" — order and adjacency both still fail if broken, and it is not a set comparison.
- **Schema verified, with `path:line`** (`packages/wiki/src/dimensions/wiki/schema.sql`): `create table if not exists wiki.source_compile_state (` `:321`; `stack_id uuid not null references stacks(id) on delete cascade` `:322`; `source_identity text not null` `:323`; `compiled_hash text not null` `:328`; `concept_slugs text[] not null default '{}'` `:332`; `compiled_at timestamptz not null default now()` `:334`. `wiki.source_documents` supplies the human-facing label: `source_identity text not null` `:275`, `title text not null` `:280`, `filename text not null` `:281`.
- **Direction 2 as built** (`packages/wiki/src/linter/coverage.ts`): one SELECT over `wiki.source_compile_state`, LEFT joined to `wiki.source_documents`, with an `exists` subquery asking whether ANY slug the source produced resolves to a page under `wiki/concepts`. That subquery is why array-emptiness is NOT the test: `concept_slugs` may name a query page, so "the array is empty" would under-report a source that compiled only onto a query page, and a named slug that backs no page at all is also "no concept page". Population = every `source_compile_state` row of this Stack; findings = the rows where the subquery is false; `count` is derived from `items`.
- **Read-only**: SELECTs only, no INSERT/UPDATE/DELETE in either direction, and `test/lint-report-only.test.ts` still passes (8/8) with A1 now reporting two entries.
- **One access point, not two** (`packages/wiki/src/linter/coverage-store.ts`, new): both directions resolve the Stack through `readCoverage(env, read)`, which owns `isDatabaseConfigured` → `createDimensionsDatabase` → `resolveStackAuthority` → `withTenant`. Recorded explicitly, for whoever re-litigates the split later: **a future seam in `dimensions/wiki/page-source-seam.ts` should absorb this file** — that module owns the canonical resolver `withResolvedBackend`, but it is private to it and exposes no seam for a compile-state ⋈ pages join, and it is outside this unit's edit surfaces.
- **Golden**: `test/parity/__golden__/sdk.lint.json` is UNCHANGED by this unit too, for the same structural reason: a file-backed run measures no axis (`readCoverage` answers `undefined`), so no direction and no second entry exists to serialize. Regenerated with `UPDATE_GOLDEN=1` and `git diff` printed nothing.
- **Commits**: `471f8e52` is the substrate (one axis, several directions) and `8d35e69b` is T3 itself; both are recorded here by the doc-only commit that follows, because a commit cannot name its own SHA.

**L9 — the brief for Direction 2, verbatim (decisive lines).**
"A1 direction 2 answers: a compiled source that produced no concept page." "Population = source documents that have a compile-state row (i.e. were compiled), for this Stack." "No compile state at all ⇒ population 0 ⇒ `no-verificado` through the substrate's own refusal, asserted by a test. Never a clean zero." "Concept-only in the sense that matters here: this direction counts SOURCES, so a source whose `concept_slugs` names only query pages counts as producing no concept page." "Filter on the concept side of the array, not on a page directory — and if that cannot be done in SQL, do it on the returned rows and say so." (It was done in SQL; see L8.) "If T3 would duplicate that resolution a second time, extract ONE linter-local access point (e.g. `coverage-store.ts`) used by both directions."

**L10 — T4: A3 reports a reference that resolves to nothing.**
- **Population and finding, and why they are the complement of A1's.** Population = concept pages whose `wiki.pages.source_identity` is NOT NULL (`schema.sql:87`); finding = of those, the pages whose identity matches NO row in `wiki.source_documents` of the same Stack. A page naming no source has no reference that could fail to resolve, so it belongs to A1's population (direction 1) and not here — reporting it as a fake source would be the false-positive machine S12 forbids. The label says exactly that, in words, including whose population it is: "concept pages that name a source: pages under wiki/concepts whose wiki.pages.source_identity is not NULL (a page that names no source at all is not counted here — its NULL is deliberate and belongs to A1's population, not to A3's)".
- **Each item names the page AND the reference verbatim.** `id: concepts/<slug>`, `detail: wiki/concepts/<slug>.md names source <identity>, which resolves to no source document in this Stack` — the identity exactly as stored, untruncated, so a reader can grep for it. Pinned with a long path-shaped identity that a truncation would betray.
- **One resolution, not two.** A3 rides the SAME `readCoverage` transaction as A1: `measurePageSourceAxes` (renamed from `measureCoverage`) returns `{ coverage, fakeSources }` from one Stack resolution and three SELECTs, so an A1 count and an A3 count in ONE report cannot describe two different Stacks. `coverage-store.ts` was enough as it stood — no second access point was added.
- **Read-only**: three SELECTs, no INSERT/UPDATE/DELETE, and `test/lint-report-only.test.ts` still passes (8/8) with A3 now `measured` on a Stack.
- **Empty population** (no concept page names a source) goes through the substrate's own empty-population refusal as `no-verificado` — pinned, not special-cased.
- **Concept-only**: `page_directory = 'concepts'` in the SQL, so a query page naming a dead reference enters neither count nor population (pinned both ways: two rows carrying one dead identity, one finding, one page in the denominator).
- **Golden**: `test/parity/__golden__/sdk.lint.json` UNCHANGED, and the reason is structural rather than luck — a file-backed run measures no Stack-resolved axis (`readCoverage` answers `undefined`), so A1/A3 are demoted by `AXES_NEEDING_RECORDED_SOURCES` before any measurement is consulted. Regenerated with `UPDATE_GOLDEN=1`; `git diff` printed nothing.
- **Deleted entry**: A3's row in `UNMEASURED_AXIS_REASONS` (`packages/wiki/src/linter/health.ts`), and the fallback it leaves reachable is CONFIRMED rather than assumed — `test/linter/health-builder.test.ts` pins that an axis with no entry and no measurement reports `no check registered a measurement` and never a zero.



**L11 — T5: A2 freshness as an axis over the EXISTING comparison.**
- **The detection is reused, not reimplemented.** `checkStalePages` (`packages/wiki/src/linter/rules.ts:157`) delegates to `computeFreshness`, and the comparison is `currentHash !== recordedHash` (`packages/wiki/src/freshness/index.ts:55`). The axis (`packages/wiki/src/linter/freshness-axis.ts`) calls the SAME `computeFreshness` for every verdict and derives BOTH numbers from it: `population` = the pages whose status came out `fresh` or `stale` (the two answers only the hash comparison gives), `count` = the subset that came out `stale`. Nothing here compares hashes of its own.
- **One build, two consumers.** The snapshot is built ONCE in `collectGroupsInScope` (`const freshness = await buildProjectFreshnessSnapshot(root, classified, undefined, env)` — the same line the rules use) and the SAME object is handed to `RULES_WITH_FRESHNESS` and to `measureFreshness`. Two builds in one run could legitimately disagree if the tree changed between them, and two answers for one run is the defect already fixed once for `env`.
- **Population, in words** (the label the substrate requires): "concept pages this run compared against the sources that produced them: pages under wiki/concepts that at least one recorded source of this Stack names in its compile state, where at least one of those sources still exists and its recorded and current content hashes were compared (a page nothing produced, a page whose every source was deleted, and a query page are outside this denominator)".
- **The page-directory derivation is the rule's own** (`path.basename(path.dirname(filePath)) === "queries"`, `rules.ts:170`), reused deliberately: a page the rule calls a concept page must be a page this axis measures, or the two disagree about the population while agreeing about the defect.
- **Agreement, measured**: one fixture with a stale concept page, a fresh one and a stale QUERY page gives A2 `count = 1` over `population = 2`, and exactly one `stale-page` finding on the concept side — the case `agrees with the existing stale-page rule on the same concept pages` asserts `a2.count === reported.length` over that same fixture. `computeFreshness` answers `unverified` for a query page on its own, so the axis's concept-only filter agrees with the classifier instead of fighting it; the query case still proves the run READS that page (the existing rules report it).
- **Empty population** (a recorded source whose compile state names no page) goes through the substrate's own empty-population refusal as `no-verificado` — pinned, not special-cased.
- **Golden**: `test/parity/__golden__/sdk.lint.json` UNCHANGED, for the same structural reason as A1/A3 — a file-backed run has `hasRecordedSources: false`, so A2 is demoted by `AXES_NEEDING_RECORDED_SOURCES` before any measurement is consulted. Regenerated with `UPDATE_GOLDEN=1`; `git diff` printed nothing.
- **Deleted entry**: A2's row in `UNMEASURED_AXIS_REASONS`, and the fallback is pinned for BOTH A2 and A3 (`test/linter/health-builder.test.ts`): an axis with no entry and no measurement reports `no check registered a measurement`, never a zero.
- **Read-only**: `test/lint-report-only.test.ts` still passes (8/8) with A2 now `measured` on a Stack.
