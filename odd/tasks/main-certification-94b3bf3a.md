# Main certification — `main` @ `94b3bf3a`

Record of the root gate of record run on `main`'s tip `94b3bf3a` (`fix(api): house the retraction harness beside the host suites`), written from branch `docs/fallow-honesty-and-cors`.
It certifies population and behaviour, not code health, and it names the two new-only health gates that are false-green by default.

## What the run was

`turbo run test --filter=//` — the root gate of record — on `94b3bf3a`, the tip of `main`.

| measure | value |
| --- | --- |
| test files | 1209 |
| tests | 8516 |
| skipped | 5 |
| turbo tasks | `1 successful` |
| exit | 0 |

Both tiers were genuinely exercised against a real pgvector container, so the database-backed suites ran rather than skipped.

## What that certifies, and what it does not

It certifies POPULATION AND BEHAVIOUR: that many files containing that many tests, that many of them skipped, and that one task green at exit 0.
It does **NOT** certify code health. A green suite measures nothing about dead code, complexity, or duplication, and this record does not claim otherwise.

## Both new-only health gates are false-green by default

Neither gate refused on its default path. Both were green over zero compared files, which is the defect this record exists to name.

`fallow:ci` (`package.json:44` -> `scripts/fallow-ci.sh`) resolves its base to `main` (`scripts/fallow-ci.sh:45`) and diffs HEAD against `git merge-base main HEAD` (`scripts/fallow-ci.sh:56`). At `main`'s own tip that merge-base IS HEAD, so the default path prints a warning (`scripts/fallow-ci.sh:95`) and lets the audit run, reporting `changed_files_count: 0` as a vacuous pass. It exits 2 only under the strict variable `FALLOW_CI_REQUIRE_DISTINCT_BASE=1` (`scripts/fallow-ci.sh:91-95`, inside the guard opened at `:86`), which CI does set (`.github/workflows/ci.yml:279`). So: green over zero compared files unless the strict variable is set.

`fallow:kg` (`package.json:45`) passes no base at all — no `--base`, no `--changed-since` — so on a branch it can only compare the tree with itself, `changed_files_count: 0` by construction. Also a vacuous pass.

## The health of the delta, measured separately

Because neither gate above can make the measurement, it was taken with the base named explicitly: `fallow audit --changed-since a64161dc` over `94b3bf3a` reports **59 changed files, 0 dead-code, 0 complexity, 0 duplication introduced**. It also reports 1 inherited dead-code finding and 74 inherited duplication groups; none of them belongs to these commits.

**RETRACTED — forward correction.** The sentence above is left as written; its figure of **0 dead-code, 0 complexity, 0 duplication introduced** is **RETRACTED**: `dead-code-baseline.json` and `dupes-baseline.json` were both modified inside `a64161dc..94b3bf3a`, by `93d6ced8`, so the delta was measured against baselines the measured range itself wrote. The defence — that the three added entries are re-keys of findings that already existed at the base under shifted coordinates, and that the base does carry their sibling keys — is probably correct and still does not save the figure: a coordinate-keyed baseline cannot mechanically distinguish a re-key from a new finding, and an instrument that cannot distinguish something cannot certify it. A re-measurement against the baselines as they stood at `a64161dc` is in progress; **until its result lands, the health of this delta is NOT MEASURED.** The third baseline, `health-baseline.json`, whose last writer on this lineage is `c04205cd`, an ancestor of the base, and every selecting path, the `package.json:45` flag set with `.fallowrc.json` naming no baseline at all, are frozen before the range, so the defect is confined to the two baselines that decide the dead-code and duplication counts.

**Measured.** The re-measurement announced above is in: the same range `a64161dc..94b3bf3a`, KG gate, `--changed-since a64161dc`, `--no-cache`, with the three baselines extracted by `git show a64161dc:<path>` to absolute paths outside the tree, reports **59 changed files, 1 dead-code introduced (1 inherited), 0 complexity (0), 2 duplication (74 inherited) — 3 introduced, exit 1, verdict fail**. The control run, identical but for in-tree baselines, reports **0 dead-code, 0 complexity, 0 duplication, exit 0, verdict pass**. The same range measured by the same tool twice yields **0 and 3**, and the difference is entirely the provenance of the artifact the tool is handed: **an instrument whose answer is decided by the artifact's history rather than by the code is not measuring.**

The three are not new findings: they are the three entries `93d6ced8` added, string for string. Its change to the two baselines is `2 files changed, 3 insertions(+)` — zero deletions — and a genuine re-key must remove the old key and add the new one, which this did neither of. The pre-shift donor keys are still in the baseline and match no current clone group, so the re-key defence was never implemented as a re-key, and the artifact was never given the chance to distinguish the two cases.

One of the three is provable pre-existing debt rather than introduced work: `TEST_SERVER_URL` was exported from both files at `a64161dc` (`documents-harness.ts:39`, `ingest-harness.ts:54`), its key is coordinate-free so no shift story applies, and the base baseline never recorded it as a duplicate export — it lists the export eight times under `unused_exports`, but its `duplicate_exports` array holds four entries and this is none of them — so `--gate new-only` labelled a pre-existing duplicate as introduced work. The duplication baseline is largely inert for the same reason: 184 of its 186 entries match no current clone group, and the only two that suppress anything are the two `93d6ced8` wrote inside the measured range, which makes the circularity structural rather than formal. The delta therefore most likely introduces **no genuinely new defect**, and **no route to that conclusion is currently provable**: the health of this range is **UNMEASURED**, and **3 is the only publishable figure**, because it is the one a frozen artifact produces.

The figure is reproducible only with its root, its configuration and its baselines named: `fallow --root packages/llmwiki-kg/ts -c packages/llmwiki-kg/ts/.fallowrc.json audit --format json --gate new-only --dead-code-baseline baselines/dead-code-baseline.json --health-baseline baselines/health-baseline.json --dupes-baseline baselines/dupes-baseline.json --changed-since a64161dc` — `fallow:kg`'s own flag set (`package.json:45`) with the one base it never passes added, the three baseline paths written relative to `--root` because that is where the tool resolves them, and the files themselves sitting in `packages/llmwiki-kg/ts/baselines/`. Those inputs decide the answer: without the three baseline flags the same base over the same root reports 52 inherited dead-code findings and 76 duplicate clone groups and fails the gate, counting 1 dead-code and 2 duplication findings as introduced, where this configuration reports 1 and 74 and passes; and run at this record's own commit rather than at `94b3bf3a` the same command reports `changed_files_count: 60` instead of 59, the extra file being this document.

## Log

- **L1** — the owner's instruction, verbatim:

```markdown
Create `odd/tasks/main-certification-94b3bf3a.md` as a standalone document. Reason: a certification is a property of `main`, not of E7. Burying it in the E7 log makes it unfindable for the next certification and gives no precedent for where the next one goes. Follow the repo's ODD shape (header, `## Specs` or an equivalent section, `## Log` last with L1 = the owner's instruction verbatim). It is a new file; nothing existing is rewritten.
State in it: population and behaviour (1209 files / 8516 tests, 5 skipped, task 1 successful, both tiers genuinely exercised against a real pgvector container), and that it does NOT certify code health.
```

- **L2** — correction from verification, accepted by the owner:

```markdown
You are right: it does not refuse locally. It **warns and passes vacuously at `changed_files_count: 0`**, and exits 2 only under `FALLOW_CI_REQUIRE_DISTINCT_BASE=1` (`scripts/fallow-ci.sh:89-95`).
That makes the record MORE severe, not less: **both gates were false-green by default**, not one false-green and one refusing. Write it that way — 'green over zero compared files unless the strict variable is set' is the defect. Do not describe the default path as a refusal.
```

- **L3** — correction on this document's own existence: the original instruction assumed an existing certification record to amend, but a history-wide search (`git log --all -S"94b3bf3a"`, empty) proved none was ever written, so this document creates one rather than amending one.
