# Wiki maintenance checks — three deterministic lint axes

Feature: three deterministic maintenance checks added to the existing wiki lint surface.
Scope: exactly three checks. Contradiction detection is a separate future unit (S1).
Document state: Phase 1 map complete, implementation gated on the Manager's ruling.

## Specs

**S1 — Exactly three checks, nothing else.**
Human requirement, verbatim: "adoptá lo que dijiste, y si queremos contradiction, será un fix aparte"
Deferred, named, and NOT scaffolded: contradiction detection, NLI, DeBERTa, Ragas, MiniCheck, embeddings, similarity thresholds, any provider call. No code may anticipate them; reasons are recorded in §Deferred.
Acceptance: no source file added by this feature mentions contradiction, NLI, embedding, similarity scoring, or a provider call.

**S2 — C1: orphan concept, severity info.**
Definition: a concept page with no connections to other concepts — neither an outgoing wikilink to another concept nor an incoming one.
Campaign ruling, verbatim: "Esta campaña ya decidió que huérfano NO es un defecto"
Requirement, verbatim: "So it is a maintenance observation, never an error, and never something the lint gate fails on."
Acceptance: the rule's severity is "info", and no lint path can turn a C1 finding into a failure. Verified in L6: the repository has NO lint exit-status site at all; the summary counts severities separately (packages/wiki/src/linter/index.ts:135-143), aggregation filters to error or warning (packages/wiki/src/linter/cache.ts:145), and no consumer reads the info count. T5 therefore pins this over the summary, not over a process exit code.

**S3 — C2: missing link, severity info, deterministic v1.**
Definition: on a concept page, a mention of another existing concept that is not linked.
Assigned as "info or warning, your call with the reason stated". Ruling: info. Reason: a lexical matcher over names cannot disambiguate homonyms, so a hit is an observation, not a defect claim.
No embeddings, no model to disambiguate.
Requirement, verbatim: "a concept whose name is a common word appearing in many bodies must NOT be reported for every occurrence."
Declared matcher parameters, stated in the finding message and in the axis scope:
- normalization: Unicode lowercase, trim, collapse internal whitespace runs to one space
- minimum normalized name length: 4 characters; shorter names are never matched
- matching: whole-word boundary on the normalized body text
- exclusions: the YAML frontmatter block and fenced code blocks (backtick fences and tilde fences) are not searched
- dedup: one finding per (page, concept) pair, carrying the occurrence count
- population: candidate pairs examined — one concept page paired with one other concept that has at least one normalized name of the minimum length. Count is a subset of population by construction (see S5a).

**S3a — C2 must not inherit the linter's pattern blindness (Manager ruling L4).**
Requirement, verbatim: "C2 strips the |display half before comparing, and pins it with its own test — a page linking [[concepto|texto]] must not be reported as missing that link."
Rule: when a candidate link target contains a pipe, only the part before the first pipe is normalized and compared. Pinned by its own test in T3.
Verbatim rationale: "If a page links a concept as [[concepto|texto visible]], the unsplit pattern yields concepto|texto visible as the target, which resolves to nothing — and C2 would report the concept as unlinked when it is linked." Verbatim: "That is the minimal correct fix and it changes no shipped rule."

Names to match, per page: slug, title, and every alias (S10 evidence table).

**S4 — C3: exact duplication only, severity warning.**
Definition: two pages whose titles are equal after normalization for case and surrounding whitespace.
Premise confirmed: packages/wiki/src/dimensions/wiki/schema.sql:106 — primary key (stack_id, page_directory, slug). Duplicate slug is impossible by construction, so a slug check could never fire and is not built. Reported, not promised.
No UNIQUE constraint and no unique index on title exists (grep 'UNIQUE' in schema.sql returned no matches), so title collision is representable, both inside one directory and across concepts/queries. The check runs across the lint scope and states its scope in words.
Semantic half, verbatim: "two articles explain essentially the same concept" — OUT. Reason, verbatim: it needs embeddings and a declared threshold, and a threshold is a magic number nobody can defend.

**S4 amendment (L12, owner ruling) — the axis does not compare titles, it measures.**
The definition above is HISTORY and stays verbatim. C3 is no longer a rule: A8 measures the findings of the shipped `duplicate-concept` rule (packages/wiki/src/linter/rules.ts:193-224), and that rule owns the comparison semantics (lowercase, trim) and the severity (error). Verbatim: "the axis does not compare titles at all. It measures the findings of the rule that does." Consequences that now hold: `checkDuplicateTitles`, the rule id `duplicate-title` and every title comparison in packages/wiki/src/linter/duplicate-title.ts are deleted; the module exposes one measurement over the run's findings, which selects the ones whose rule is `duplicate-concept`; one item per page implicated with the count derived from the items, so count <= population holds by construction; and the population stays what it measures — pages the run examined whose title is not empty after normalization, used as a per-page guard and never as a comparison.

**S5 — One report shape, extended by axes.**
Follow the existing axis contract exactly: count, population, named items, no-verificado when the population is empty, scope stated in words. No second report shape, no new endpoint, no new MCP tool, no new CLI flag.
Report entry fields, from packages/wiki/src/linter/health.ts:52-60: axis, state, direction?, count, population, populationLabel?, reason?, items.
New axis ids join the closed union HealthAxisIdV1 (health.ts:61-70). Adding members to that exported union is additive but consumer-visible: the serialized report gains entries and the golden snapshot test/parity/__golden__/sdk.lint.json must be regenerated (UPDATE_GOLDEN=1). Recorded honestly: no report field changes, the report's content does.

**S5a — count must be a subset of population.**
The substrate refuses a measurement whose count exceeds its population: packages/wiki/src/linter/health.ts:324-325 states the invariant, and the axis renders no-verificado when it fails. An axis population therefore counts the THINGS EXAMINED, never the pages: the shipped A4 counts references examined (packages/wiki/src/linter/links-axis.ts), and A7 counts candidate (page, concept) pairs. Found in independent verification of T3, where three pages each mentioning the other two produced 6 findings over a population of 3 — an axis that goes dark exactly when it finds something. Pinned by a test asserting count <= population on that fixture.

**S6 — Every finding carries what produced it.**
LintResult (packages/wiki/src/linter/types.ts:6-18) carries rule — the rule name. The S3 matcher parameters live in the finding message and in the axis scope/label, because no parameter field exists on LintResult and none is added.
No judged field today: all three checks are measured, and a field with one possible value is speculation. Recorded here for the future: judged is where a model-derived finding will live when one exists.

**S7 — One notion of a link inside this report.**
Source of truth: the one checkBrokenWikilinks already uses — disk content via readLintPages (packages/wiki/src/linter/rules-shared.ts:104) and WIKILINK_PATTERN (packages/wiki/src/linter/rules.ts:58) through findMatchesInContent. Not the wiki.pages.links column.
Requirement, verbatim: "Two checks in one report that disagree about what a link is would be the defect this campaign keeps finding, inside a single report."
Divergence recorded, not fixed here: WIKILINK_PATTERN is /\[\[([^\]]+)\]\]/g and does not split [[target|display]], while WIKILINK_RE in packages/wiki/src/wiki/collect.ts:38 does. C1/C2 follow the linter's pattern because they live in the linter's report; changing it is a separate unit. The divergence is therefore a named follow-up (see §Follow-ups), not a fix in this feature: verbatim, "do not fix it here, because changing the pattern changes what the shipped A4 reports."

**S8 — Tests.**
Bisected pair per check: a fixture carrying the condition produces the finding with its population; a clean fixture produces silence with its population. Plus the S3 false-positive test: a name that a declared guard suppresses must be asserted absent. Plus the report-only pin, on the existing precedent (test/fixtures/report-only.ts:4, test/lint-report-only.test.ts): after every check runs over a fixture, stored rows and on-disk pages are byte-identical.
Explicitly unverified, stated as such: the lint gate's exit-status semantics were NOT established reliably in the Phase 1 map — two exploration passes disagreed and neither produced a quoted decision site. The exit status is therefore a tested requirement in T5, never a cited premise.

**S9 — Constraints.**
wiki to kg and {wiki,kg} to api stay forbidden. No .env, no keys, no credentials, no provider spend. Nothing pushed, no PR, no merge. Work-unit slices of about 400 authored lines. A Risk: line on every commit.

**S10 — Evidence obligations.**
Every premise with path:line. An absence claim carries the command whose output was empty. A claim about which branch code sits in quotes the branch, not a line.

### Phase 1 evidence table

| Premise | Evidence |
| --- | --- |
| Lint link source of truth is disk, not the links column | packages/wiki/src/linter/rules.ts:95-101 (readLintPages + findMatchesInContent), schema.sql:90 links text[] |
| Linter wikilink pattern differs from collect.ts | linter/rules.ts:58 vs wiki/collect.ts:38 |
| Lint page reader returns content only | linter/rules-shared.ts:104 signature |
| Frontmatter reader reuse | packages/wiki/src/utils/markdown.ts parseFrontmatter -> { meta, body }; keys incl. title, slug, aliases |
| Full-text search does not cover slug or aliases | schema.sql:125-129 (gin_trgm on title and summary only); no tsvector anywhere |
| Duplicate slug impossible | schema.sql:106 primary key (stack_id, page_directory, slug) |
| No uniqueness on title | grep 'UNIQUE' schema.sql -> no matches |
| orphan.ts is a different notion | packages/wiki/src/compiler/orphan.ts:34-38 (source-ownership, frontmatter orphaned, schema.sql:92) |
| curated-links is model-derived, not reused | packages/wiki/src/compiler/curated-links.ts:434, :278-285 |
| Severity vocabulary already has info | packages/wiki/src/linter/types.ts:6-9 |
| LintTierV1 is provenance, not severity | packages/wiki/src/linter/tiers.ts:46 |
| Axis contract fields | packages/wiki/src/linter/health.ts:52-60 |
| no-verificado needs empty population | packages/wiki/src/linter/health.ts:397-400 |
| A4 precedent: axis summarizes a rule's findings | packages/wiki/src/linter/links-axis.ts:144-148 |
| Axis list is pinned by tests | test/linter/health-builder.test.ts:249, test/lint-health-report.test.ts:72 |
| Report-only precedent exists | test/fixtures/report-only.ts:4, test/lint-report-only.test.ts:165 |
| Branch of this worktree | .git -> gitdir .../worktrees/feat-wiki-maintenance-checks, HEAD = ref: refs/heads/feat/wiki-maintenance-checks |

## Tasks

Each task carries its own Allowed edit surfaces. Tests come with their behavior; docs with the surface they describe.

- T1 — Pin LintPage verbatim and add one deterministic page-identity helper (filePath + raw content to slug, title, aliases; reuse parseFrontmatter). Specs S3, S7. Surfaces: packages/wiki/src/linter/, test/linter/. T1 landed as packages/wiki/src/linter/page-identity.ts plus test/linter/page-identity.test.ts; LintPage is defined in packages/wiki/src/linter/corpus.ts:41 and readLintPages in rules-shared.ts:104. Done in commit 9e1a1ab.
- T2 — C1: orphan-concept rule (severity info) plus axis A6 over the disk link graph that checkBrokenWikilinks uses. Specs S2, S5, S7. Surfaces: packages/wiki/src/linter/, test/linter/. Done in commit b2ab5144.
- T3 — C2: missing-link rule (severity info) plus axis A7, with the S3 matcher, the frontmatter/fence exclusions, per-pair dedup, and the false-positive test. Specs S3, S6. Surfaces: packages/wiki/src/linter/, test/linter/. Plus the S3a display-half test: a page linking a concept as [[concepto|texto]] must NOT be reported as missing that link. Delivered as packages/wiki/src/linter/missing-link.ts plus test/linter/missing-link.test.ts: rule missing-link, axis A7-missing-link, 14 tests, population counted in candidate pairs examined (S5a). The frontmatter half of the exclusion reuses parseFrontmatter rather than a second stripper, per S7. Done in commit 942002ae.
- T4 — C3: normalized-title duplication rule (severity warning) plus axis A8, scope across concepts and queries stated in words. Spec S4. Surfaces: packages/wiki/src/linter/, test/linter/. Guard the empty normalized title: a whitespace-only title normalizes to an empty string, and two such pages must not be reported as duplicates of each other. Delivered as packages/wiki/src/linter/duplicate-title.ts plus test/linter/duplicate-title.test.ts: rule duplicate-title, axis A8-duplicate-title, 6 tests. One finding per page of a colliding group, the comparison crosses page directories by construction, and a page whose normalized title is empty is removed before grouping and before counting.
- T4 amendment (L12, owner ruling; supersedes the T4 shape above) — C3 is a MEASUREMENT, not a rule. `checkDuplicateTitles`, the `duplicate-title` rule id and the module's own title comparison are deleted; the registry entry goes with them. What remains is `measureDuplicateTitles(pages, findings)`: it selects the run's `duplicate-concept` findings, one item per reported page with count derived from the items, and its population is the pages the run examined whose title is not empty after normalization (a per-page guard, not a comparison). An item outside that population is not counted on the axis; the run's severity totals still carry it. The axis test suite reads the PUBLIC report and asserts no title comparison of its own. The shipped rule's comparison gains the shared normalizer in the second commit of this unit (L12, L13).
- T5 — Integration and consumer-visible surfaces: axis union and dispatch, scope statements, docs describing the axes, golden snapshot regeneration, the gate-invisibility test proving these findings never reach the summary's error count or an aggregation path (there is no lint exit-status site: see S2 and L6), and the report-only pin extension. Specs S5, S6, S8. Surfaces: packages/wiki/src/linter/, docs/, test/, test/linter/, test/fixtures/. T5a landed: A6/A7/A8 in the union, HEALTH_AXIS_IDS and AXES_NEEDING_RECORDED_SOURCES, the three rules registered, the three measurements dispatched through the A4 shape, the golden regenerated, and test/lint.test.ts's clean-wiki fixture moved to two mutually linked pages because under S2 a lone page is an observed orphan.
- T6 — Close the feature: full gate set per Pre-Commit Checks, deferred list re-verified against the code (nothing scaffolded), release notes line if the repo keeps them. Spec S1, S9. Surfaces: packages/wiki/src/linter/, docs/, test/.

## Slices

Slice size is reported with the test / non-test split, measured from the commit diffs: a size that counts tests and prose as if they were behavior hides what a reviewer actually has to read.

| slice | commit | non-test code lines | test lines | doc/snapshot lines |
| --- | --- | --- | --- | --- |
| 1 | 65e4953e | 125 | 125 | 123 doc |
| 2 | 8fe82204 | 350 | 342 | 6 doc |
| 3 | b21ca2dd | 485 | 316 | 12 doc |
| 4 | c059197b | 322 | 252 | 6 doc |
| 5 | 88431d6b | 88 | 464 | 6 doc + 67 golden snapshot |
| 6 | this commit | 1 | 567 | 15 doc |

Slice size is measured on non-test authored lines; only slice 3 exceeds 400, and its 485 lines include the module's comments, which is why the 400-line house rule (excluding comments) passes it.

## Follow-ups

- WIKILINK_PATTERN does not split the display half: packages/wiki/src/linter/rules.ts:58 (/\[\[([^\]]+)\]\]/g captures target and display together) versus packages/wiki/src/wiki/collect.ts:38 (/\[\[([^\]|]+)(?:\|([^\]]+))?\]/g splits them). Corrected during T2: the pattern is blind but its consumer is not — the shipped rule already stripped the display half itself. The strip now lives in one exported place, packages/wiki/src/linter/link-resolution.ts (linkTargetSlug: split on the pipe, trim, then slugify), which checkBrokenWikilinks, C1 and C2 all call, so no check can inherit the blindness and none can drift. The pattern itself is still NOT changed: verbatim, "do not fix it here, because changing the pattern changes what the shipped A4 reports."
- API/packaging/API-runtime performance issues: none recorded in this feature.

## Deferred — named, with the reason, nothing scaffolded

- Contradiction detection: a separate future unit, per the human's sentence. No NLI, no DeBERTa, no Ragas, no MiniCheck.
- Semantic duplication ("two articles explain essentially the same concept"): needs embeddings plus a declared threshold, and a threshold is a magic number nobody can defend.
- Disambiguation of homonyms in C2: needs a model; out of scope today, which is why C2 is info.
- Slug-level duplication: impossible by construction under schema.sql:106; nothing to build.
- judged field on a finding: reserved for a model-derived finding; a field with one possible value today would be speculation.

## Log

L1 — Human, verbatim: "adoptá lo que dijiste, y si queremos contradiction, será un fix aparte" Pinned against the committed brief: grep -F 'adoptá lo que dijiste, y si queremos contradiction, será un fix aparte' odd/tasks/wiki-maintenance-checks.brief.md exits 0. A digest over a slice of a file is evidence about the window, not the content, so the pin is a diff-able file and an exact-string search, never a hash.

L2 — Manager assignment, verbatim scope lines: "**So: exactly three checks, and nothing else. No contradiction detection, no NLI, no DeBERTa, no Ragas, no MiniCheck, no embeddings, no threshold, no provider call.** **Do not scaffold for any of them.** **Name them as deferred with the reason and stop.**"

L3 — Phase 1 map closed and reported to the Manager. Rulings taken in this document, all reversible before implementation is ruled on: severities (C1 info, C2 info, C3 warning) with the reasoning written into S2-S4; C2 matcher parameters and minimum name length declared in S3; the link source of truth fixed to the linter's disk reader in S7; LintTierV1 left untouched because it is a provenance tier, not a severity; the axis contract reused rather than a second shape invented; the lint exit-status premise recorded as unverified and converted into a test obligation in S5/S8; duplicate-slug infeasibility recorded so no check is written that can never fire.

L4 — Manager ruling, verbatim: "**Map approved, with one addition that your own finding forces.**" Approved as proposed: "**Severities: C1 info, C2 info, C3 warning, with your reasons.**" "**The matcher parameters: lowercase + trim + collapse, minimum 4, whole-word, no frontmatter, no code fences, and one finding per (page, concept) with an occurrence count.**" "**The report shape: reuse measureBrokenWikilinks's rule+eje pattern (links-axis.ts:144-148). No second shape.**" Addition, verbatim: "**But C2 cannot inherit that blindness.** **If a page links a concept as [[concepto|texto visible]], the unsplit pattern yields concepto|texto visible as the target, which resolves to nothing — and C2 would report the concept as unlinked when it is linked.**" "**So: C2 strips the |display half before comparing, and pins it with its own test — a page linking [[concepto|texto]] must not be reported as missing that link.**" Follow-up instruction, verbatim: "**Two notions of link in one repo — report it as a named follow-up with path:line and do not fix it here, because changing the pattern changes what the shipped A4 reports.**" Exit-status corollary, verbatim: "**if the test reveals that a warning fails the gate, report it, do not lower C3 to fit. A severity chosen to keep a test green is a severity that means nothing.**" Instruction, verbatim: "**Proceed to T1. First commit carries the document with L4 appended plus the first task. Nothing pushed, no PR, no merge.**"

L5 — Link resolution became shared code during T2. checkBrokenWikilinks' private resolution was not exportable, and re-deriving it inside C1 would have created the second notion of a link that S7 forbids. Ruling taken here: extract linkTargetSlug and pageSlugSet into packages/wiki/src/linter/link-resolution.ts and have the shipped rule call them, behavior unchanged. Preserved and measured, not asserted: the four suites that pin that rule (test/lint.test.ts, test/linter/a4-occurrences.test.ts, test/linter/tiered-check.test.ts, test/pending-target-lint.test.ts) returned 41/41 before the move and 41/41 after it, and test/lint.test.ts:81-88 already pins [[slug|Display Text]]. This touches the body of a rule the request did not name, so the slice carries Risk: item 3 and an independent verification, not Risk: none.

L6 — Independent verification of slice 2 (gentle-ai-verify, read-only, did not write the code) returned commit-as-is. Behavior preservation was proved, not asserted: a differential probe ran a ten-case matrix through the shipped rule before and after the move and diffed its stdout — IDENTICAL — and the four suites that pin that rule returned 41/41 both times. The check matches the axis contract exactly (count, population, populationLabel, items; direction correctly omitted). Two advisories were raised and both are closed in this slice: a factually wrong docstring example in link-resolution.ts, and a self-link guard that no test pinned (an independent mutation deleted it and all six cases still passed). One premise changed: the repository has no lint exit-status site, so the gate requirement is testable only over the summary's severity counts — S2 and T5 were rewritten accordingly rather than restated as an exit-code assertion that could never exist.

L7 — T3 delivered. The declared matcher was implemented literally and the false-positive case earned its place immediately: the GREEN run reported a concept whose every name was shorter than the minimum, because an all-filtered name list produced an empty alternation that matches the empty string at every word boundary — the acronym false positive the minimum exists to stop, reintroduced one layer below it. The absence assertion caught it; the fix is an explicit empty-name guard, documented in the module. Choices taken where S3 was silent: the message quotes the name the page actually wrote (a page may mention a concept only through an alias), the alternation is sorted longest-first so a name that prefixes another cannot double count, an unterminated fence excludes to the end of the text as markdown does, and the "already linked" key is the lowercased file stem resolved through linkTargetSlug — the same key the shipped rule and C1 use — while a frontmatter slug contributes only a searchable name.

L8 — Independent verification of T3 found a blocking design defect before the axis was wired, and it was in the CONTRACT, not the code: a population counted in pages cannot hold a count counted in pairs, and the substrate refuses count > population, so A7 would have rendered no-verificado precisely when it had findings. The fix is the denominator, and the shipped precedent already had it right — A4 counts references examined, not pages. S5a now states the invariant for all three axes: a population counts things examined. Two further gaps were closed in the same slice: Unicode word-boundary awareness was unpinned (an ASCII \b treats an accented name's boundary wrongly) and the closing condition of a fence was exercised by no test. One equivalent mutant survives by construction and is recorded rather than papered over: hard-coding the minimum length in the message is unobservable while the constant holds that same value, so the test now derives its expected suffix from the constant.

L9 — T4 delivered. Exact equality only, on the one shared normalizer, with no slug check because the primary key makes a duplicate slug unrepresentable. Two traps closed by asserting numbers rather than silence: a whitespace-only title is dropped before grouping AND before counting (the case writes three pages and asserts a population of 1 with a count of 0, so the two excluded pages are provably out of the denominator rather than merely absent from a silent result), and a concept page and a query page sharing a title are reported, which pins that the comparison is not scoped per directory — the schema allows the same title in two directories precisely because no unique constraint on title exists. Slices so far: 9e1a1ab (plan and page identity), b2ab5144 (shared link resolution and C1), 942002ae (C2), this commit (C3).

L10 — T5a wired the three checks into the report and an independent read-only verification passed every item. The decisive question was whether the golden's four new orphan findings are true positives: the verifier materialised the parity corpus and listed every wikilink in it — the four pages carry none, nothing reaches them, and the corpus's only concept-to-concept link resolves to beta. The baseline was therefore accepted rather than frozen on the author's word. Containment was measured: errors and warnings unchanged, the five pre-existing axis entries byte-identical, and the single deletion is the info count moving 0 to 4. A7's denominator was re-derived from the fixtures (5 eligible concepts x 4 others plus the one page whose names are too short to be anyone's candidate, 25) instead of being taken on trust. Three surprises in the shipped shape, all of them now known: wiring one axis means three edit sites, not one — the union, an exhaustive record whose false entry decides whether an axis renders unmeasurable on a source-less stack, and a measurement carried through two interfaces; and an axis wired without its rule registered measures zero over a real population forever, which is the clean zero this substrate exists to prevent. Slices, corrected: 65e4953e (plan and page identity), 8fe82204 (shared link resolution and C1), b21ca2dd (C2), c059197b (C3), this commit (wiring). Still open under T5b: the docs describing the axes, the report-only pin extension, and the gate-invisibility test.

L11 — Two standards adopted campaign-wide and applied here: slice size is reported with the test/non-test split, and a verbatim pin is a committed file plus an exact-string search, never a digest over a window. One finding raised rather than absorbed: rule duplicate-concept (packages/wiki/src/linter/rules.ts:193-224) already emits an ERROR on a verbatim title collision, so C3 is the less severe, wider-normalized observation beside a shipped error rather than the discovery of a new category. C3 stands as a warning because the Manager ruled the severity, but no reader should now think A8 replaced the error-level rule. Also closed here: the lint_wiki tool description still advertised five axes to every agent that read it, and a description that is false is a defect in the same report.

L12 — Owner ruling, verbatim: "delete C3's rule entirely. C3 becomes an axis over duplicate-concept's findings, the same way A4 is an axis over checkBrokenWikilinks's. One detector, one severity, one set of findings, one measurement." And: "the axis does not compare titles at all. It measures the findings of the rule that does." The owner ruled the C3 defect structural, not theoretical: a second detector beside a shipped detector is the bug, and the campaign's pattern for it was already in this tree — A4 measures checkBrokenWikilinks' findings and therefore cannot double-report with it. So C3's rule is deleted; A8 is now a measurement over duplicate-concept's findings. The comparison semantics (case, surrounding whitespace) stay where they already lived. The one real delta, collapsing INTERNAL whitespace, moves into that shipped rule's normalizer as its own commit carrying Risk: item 3, because it makes an existing error rule fire on inputs it currently misses and a green lint can turn red.

Measured in the restructure commit: the rule, its registry entry and its rule id are gone, and A8 selects `duplicate-concept` findings instead of producing its own. The shipped rule emits ONE FINDING PER PAGE of a colliding group (`for (const file of files)`), not one per pair, so no collapsing was needed; the axis still deduplicates by page so a future per-pair rule could not inflate the count. The report-only and gate-invisibility suites' numbers moved as a direct consequence: the condition fixture's `Shared Title` / `Shared  Title` pair is reported by nothing after this commit (the shipped rule compares lowercased and trimmed only), so its A8 entry is 0 of 4 and the run carries 0 warnings, 0 errors and 4 info findings. The golden snapshot did not move — the parity corpus has no title collision either before or after, so A8 stays 0 of 7 — and the axis population label was kept byte-identical on purpose so the frozen bytes would not churn for a wording change nobody asked for.

L13 — The delta landed ALONE, inside the shipped rule's comparison: `checkDuplicateConcepts` now normalizes titles with `normalizeForMatching` (`packages/wiki/src/linter/page-identity.ts`) instead of `title.toLowerCase().trim()`, so `Shared Title` and `Shared  Title` are one title to it. Nothing else in that rule changed — same message, same severity (`error`), same scope, same reader — and no third comparison was written. MEASURED before and after by running `lint()` over both corpora in file mode, from the fixture builders the suites already use, with temp roots in the system temp dir removed after each run: maintenance fixture 0 errors / 0 `duplicate-concept` findings BEFORE, 2 errors / 2 findings AFTER (A8 0 of 4 before, 2 of 4 after); parity corpus 0 errors / 0 findings BEFORE, 0 errors / 0 findings AFTER — exactly ZERO new errors there, because no pair in that corpus differs only in an internal whitespace run, so it says nothing about whether the gap is hit and is not offered as evidence that it is. Numbers that moved as a consequence: the fixture's `errors` 0 -> 2, its A8 entry 0 of 4 -> 2 of 4, its warnings stay 0 (the old `duplicate-title` warning is gone, and the shipped rule's finding is an error), and the golden did not move (regenerated with UPDATE_GOLDEN=1, empty diff). Regression test: `checkDuplicateConcepts > detects a collision that differs only in an internal whitespace run` (`test/lint.test.ts`), observed RED against the previous comparison (0 findings) and GREEN after; the pre-existing case-insensitive case stays as the preserve pin. SHAs: e2e0038d is the restructure (C3 reduced to a measurement), and this commit is the delta.
