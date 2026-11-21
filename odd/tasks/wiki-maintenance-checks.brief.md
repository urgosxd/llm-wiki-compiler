<!-- Assignment brief as received; the verbatim source for the L1 and S1 pins. Do not edit. -->
Three deterministic maintenance checks added to the existing wiki linter. No model, no embeddings, no spend. Contradiction is explicitly a separate future unit.

## The requirement, from the human
**"adoptá lo que dijiste, y si queremos contradiction, será un fix aparte"**

**So: exactly three checks, and nothing else. No contradiction detection, no NLI, no DeBERTa, no Ragas, no MiniCheck, no embeddings, no threshold, no provider call.** **Do not scaffold for any of them.** **Name them as deferred with the reason and stop.**

## The three, and each one's honest limit
**C1 — Orphan concept.** **A concept with no connections to other concepts.** **Tier `info`.** **Esta campaña ya decidió que huérfano NO es un defecto** — **Wikipedia está llena de artículos huérfanos.** **So it is a maintenance observation, never an error, and never something the lint gate fails on.**

**C2 — Missing link.** **On a concept page, a mention of another existing concept that is not linked.** **Tier `info` or `warning`, your call with the reason stated.** **Deterministic v1: lexical matching over concept names and aliases — the repository already has full-text search; reuse it rather than adding one. No embeddings, no model to disambiguate.**

**C3 — Concept duplication, EXACT ONLY.** **Tier `warning`.**
**And here is a thing to verify before you promise it: the primary key is `(stack_id, page_directory, slug)` (`schema.sql:106`), so duplicate **slug** is impossible by construction.** **Confirm that with `path:line`.** **If it is true, the only exact duplication left is by **title**, normalized for case and surrounding whitespace — and possibly across directories.** **Report what is actually checkable instead of building a check that can never fire.**
**The semantic half — "two articles explain essentially the same concept" — is OUT.** **It needs embeddings and a declared threshold, and a threshold is a magic number nobody can defend.** **Named deferred, with that reason.**

## What the map must establish before you write any check
**1. Where do links come from?** **A `links text[]` column on `wiki.pages` exists, and the body is also parsed for wikilinks.** **These two can disagree — another unit is currently measuring exactly that divergence between the row mapping and the disk reader.** **So: for C1 and C2, establish which source of truth `checkBrokenWikilinks` already uses (`rules.ts:89`) and use **the same one**.** **Two checks in one report that disagree about what a link is would be the defect this campaign keeps finding, inside a single report.**
**2. What is a "concept name" for C2?** **`slug`, `title`, `aliases jsonb`.** **Which of those are searchable today, and how?** **Say it with `path:line`.**
**3. How does the existing report shape take a new axis?** **`feat/wiki-health-lint` merged at `main` = `26d7c500e1964251494a1eadac2fc43fc4abacda`.** **Read its axis contract (`linter/health.ts`, `linter/export-axis.ts`) and follow it exactly: count **plus** population, named items, `no-verificado` where unmeasurable, scope stated in words.** **Do not invent a second report shape.**
**4. Is the tier enum extensible, or does adding a tier break a consumer?** **`LintTierV1` is a closed union — adding one is a contract change.** **Say which it is before choosing tiers.**

**Write `odd/tasks/wiki-maintenance-checks.md` (§Specs, §Tasks, §Log with L1 = the human's sentence verbatim). Report the map. Do not implement until I rule.**

## Phase 2 — on my ruling
**Extend the existing lint surface.** **No new endpoint, no new MCP tool, no CLI.**

**Every finding must carry what produced it.** **For these three that is the rule name and the matcher's parameters (for C2: the normalization and the minimum name length).** **Do NOT add a `judged` field today — all three are measured, and a field with one possible value is speculation.** **But record in the document that `judged` is where a model-derived finding will live, so the place exists before something needs it.**

## Tests — the ones that decide whether this is real
**C2 is the check that will produce garbage if done carelessly.** **So it gets the false-positive test: a concept whose name is a common word appearing in many bodies must NOT be reported for every occurrence.** **Name the normalization and the minimum length you choose, and assert a known false positive is absent.** **An `info` axis that fires on everything is not an axis.**

**And one test per check, bisected: a fixture carrying the condition produces the finding with its population; a clean fixture produces silence with its population.**

**And the report-only pin, on the existing precedent: after every check runs over a fixture, stored rows and on-disk pages are byte-identical.**

## Constraints
- **Report every premise with `path:line`; an absence claim needs the command whose output was empty.** **And: any claim about which branch code sits in gets its branch quoted, not its line cited.** **A line number can be correct and the conclusion false.** **This campaign has already shipped one ruling on that mistake.**
- **`wiki ↔ kg` and `{wiki,kg} → api` stay forbidden.**
- **No `.env`, no keys, no credentials, no provider spend, no adopted test containers (`TESTCONTAINERS_REUSE_ENABLE=false`).**
- **Nothing pushed, no PR, no merge.** **Slices of ~400 authored lines.**
- **`Risk:` line on every commit.** **A new `info`-tier axis is additive and consumer-visible only if the report shape changes — decide honestly and state the reasoning, not just the verdict.**