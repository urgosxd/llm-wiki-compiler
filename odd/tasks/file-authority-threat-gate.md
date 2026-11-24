# Feature: file-authority threat gate

The last ingest route with no threat gate: `packages/wiki/src/services/ingest/service.ts`
`writeToDimensions` returns to `ingestAsFiles` on `authority.kind === "file"` BEFORE any threat
classification, while the classifier default (`coordinatorOptions`) sits after that early return, so
a file-authority ingest bypasses threat classification entirely.

## Specs

**S1 — Classify threats on the file-authority path, with the same classifier, over the same
documents, with the same `MEDIUM`-only posture.** Verbatim: "wiki cannot emit `HIGH` and cannot block
(`BLOCKING_DIMENSIONS = ["kg"]`)". "Do not give this route a blocking capability it does not have
today." "The goal is that the same document produces the same observation whichever authority wrote
it."

**S2 — Prove the two authorities agree.** Verbatim: "One document, ingested once by each route, must
produce byte-identical lint observations and the same `verdict`. That is the assertion; a diff of the
two payloads is the evidence."

**S3 — Delete the `S13` label.** Verbatim: "Delete the `S13` label", replacing it "with a statement
of what is now true", and "say in the handoff whether anything else in the tree cites `S13`".

**S4 — A differential check that the file route's behaviour changed only by gaining a lint block.**
Verbatim: "Everything else — rows written, counters, document count, served strings — must be
identical to base."

**S5 — Verification constraints.** Verbatim: "`pnpm exec tsc --noEmit` DOES NOT type-check
`packages/llmwiki-kg`"; use `typecheck:kg` and `typecheck:tests` or `gates:static` and state which
ran. Population accounting is mandatory: "Base is 1111 passed files / 8009 passed tests at
`874c8d8b`. Attribute every file and every test that appears or disappears."

**S6 — Out of scope.** Verbatim: `A10`/`A8` tiers, the semantic engine, retrieval; "`deriveFindingId`,
and any rule's `message` or `class`"; "Giving the file route a blocking capability"; documentation;
the two named follow-ups (the 36 duplicated fixture lines between `accept-finding-ambiguous.test.ts:59-86`
and `accept-finding.test.ts:102-137`, and the stale `subject_ambiguous` reference at
`compile-verdict-escape.test.ts:21`); `eslint-baseline.json`.

## Tasks

- T1 — S1–S6 — author this feature document before the first source write — route: gentle-ai-worker — commit:
- T2 — S1 — classify on the file-authority branch through the same single-sourced classifier selection, deriving the observation from the coordinator's own derivation — route: gentle-ai-worker — commit:
- T3 — S2 — parity: one document ingested once by each authority, byte-identical `lint` payloads and the same verdict — route: gentle-ai-worker — commit:
- T4 — S3 — delete the `S13` label from `service.ts` and the false pin in `resolution-hold.test.ts`; report every remaining `S13` site — route: gentle-ai-worker — commit:
- T5 — S4 — differential check against a copy of base `874c8d8b` in a `mktemp -d` scratch dir: the file route changed only by gaining a lint block — route: gentle-ai-worker — commit:
- T6 — S5 — focused tests plus `tsc --noEmit`, `typecheck:tests`, `typecheck:kg`, `lint`, `gates:static` — route: gentle-ai-worker — commit:
- T7 — S5 — population accounting against 1111 passed files / 8009 passed tests at `874c8d8b` — route: gentle-ai-worker — commit:
- T8 — S1, S2 — review corrections: restore `ReviewedFindings.eligible` (base object shape, `docs/high-threat-resolutions.md` true again with zero doc edits), tolerate a classifier that answers `undefined` on the file branch as the row branch does, and pin classification-before-write — route: gentle-ai-worker — commit:

## Log

L1 — the human's original request, verbatim:

Project assignment for branch feat/file-authority-threat-gate: close the last ingest route that has no threat gate. `packages/wiki/src/services/ingest/service.ts` labels the path `S13: THIS PATH HAS NO GATE AT ALL, and that stays true here.`, and returns before any threat classification (`if (authority.kind === "file") return await ingestAsFiles(root, input);`), while the classifier default sits after that early return, so an ingest whose authority is a file bypasses threat classification entirely. In scope: classify threats on the file-authority path with the same classifier, over the same documents, with the same MEDIUM-only posture (wiki cannot emit HIGH and cannot block; `BLOCKING_DIMENSIONS = ["kg"]`), without giving this route a blocking capability it does not have today, so that the same document produces the same observation whichever authority wrote it; prove the two authorities agree, with one document ingested once by each route producing byte-identical lint observations and the same verdict; delete the `S13` label and replace it with a statement of what is now true, reporting whether anything else in the tree cites `S13`; and run a differential check that the file route's behaviour changed only by gaining a lint block, everything else identical to base, against a copy of the base commit in a `mktemp -d` scratch dir, never committing a test that reads git history. Out of scope: `A10`/`A8` tiers, the semantic engine, retrieval; `deriveFindingId` and any rule's `message` or `class`; giving the file route a blocking capability; documentation; `eslint-baseline.json`; and the two named follow-ups. Constraints: `pnpm exec tsc --noEmit` does not type-check `packages/llmwiki-kg`, so `typecheck:kg` and `typecheck:tests` must run; the two guard counts stay live; the population accounting table is mandatory against 1111 passed files / 8009 passed tests at `874c8d8b`; the `Risk` line is mandatory; the gate of record runs alone on the host later, with nothing committed after it and no uncommitted file left in the worktree; `vendor-contract.test.ts` will SKIP without `TYPESAFE_API_KEY` and is UNVERIFIED, not passed.

L2 — S2 measured, and the one field that cannot be byte-identical (gentle-ai-worker, this session).
The two payloads, one document ingested once by each authority, same absolute source path:

`{"decision":"proceed","findings":[{"rule":"malformed-claim-citation","severity":"error","file":"…/inbox/marked.md","message":"Malformed claim citation ^[source.md:abc] — expected file.md, file.md:N-N, file.md:N,N-M,…, or file.md#LN-LN","line":8,"dimension":"wiki"}]}` (file authority)

`{…same six fields…,"id":"wf:d65c7c325d930144"}]}` (row-backed authority)

The diff is ONE key: `id`. VERIFIED MECHANISM (independent verification, corrected citation):
`deriveLintFindingId` hashes `JSON.stringify([stackId, finding.rule, finding.severity,
finding.file, finding.message, finding.line ?? null, finding.entityType ?? null, occurrence])` —
eight elements, `stackId` FIRST — at `packages/wiki/src/linter/finding-id.ts:115-125` (`:117` is
literally `stackId,`), hashed by `createHash("sha256")` at `:136-143`, and stamped onto each finding
by `stampLintFindingIds` (`:157-169`). An acceptance is recorded against a Stack, and the file
authority has no Stack at all — that IS its mode: `packages/wiki/src/dimensions/stack-authority.ts:75`
(`| { readonly kind: "file"; readonly reason: FileBackedReason };`), `:19-20` ("Never `undefined`,
never `\"\"`"), `:138` (`if (!isDatabaseConfigured(env)) return { kind: "file", reason:
NO_DATABASE_CONFIGURED };`). A different first array element is a different SHA-256 prefix, so a
Stack-less authority cannot mint the same `id`. CORRECTED: this row previously cited
`packages/wiki/src/services/ingest/stack-authority.ts`, which does not exist; the file is
`packages/wiki/src/dimensions/stack-authority.ts`.

So the two payloads cannot carry the same `id` without either stripping
the id from the row path's observation (a change to a route this task does not name) or minting a
synthetic Stack for a stackless wiki (refused by the authority). Decision: the file route reports no
id, and the parity test asserts byte identity on every field the DOCUMENT determines — strict
`JSON.stringify` equality on the whole payload for a document that earns nothing, and field-for-field
equality with the withheld `id` named per case for one that earns a finding. Verified: nothing in
production reads `IngestLintObservation.findings`' ids; `jobs/run.ts` counts threats only.

L3 — review decision: three required corrections accepted and applied (gentle-ai-worker, this
session, on independent verification's findings). No `S#` changed; the requirements are the same and
the implementation now meets them without a documentation edit.

F1 (serves S2, and restores S4's "everything else identical"): `ReviewedFindings.eligible` is back.
The extraction had removed the field and recomputed the blockable part inside `observationOf`, which
orphaned `docs/high-threat-resolutions.md:31`, `:36` and `:251` — all three still write
`lintVerdict(reviewed.eligible)`. Documentation is out of scope, so the CODE was restored instead:
both branches of `reviewedFindings` populate `eligible` with the shared `eligibleOf`, `observationOf`
reads `reviewed.eligible` exactly as base did, and `classifierLintObservation` supplies
`eligible: eligibleOf(report)`. `eligibleOf` remains the ONE rule; the row path's object shape and
verdict derivation are base semantics again.

F2 (serves S1, the parity bug): `writeAsFiles` called the classifier with no fallback while the row
path applies `?? []`, so a caller whose `classifyThreats` answered `undefined` got a `TypeError` on
the file route and a clean pass on the row route — the divergence S1 forbids. The file branch now
applies the same `?? []`. The row path's own default is untouched.

F3 (serves S1, pinning the ordering): one case added to `authority-lint-parity.test.ts` — a
throwing classifier rejects the ingest with ITS OWN error, leaves `sources/` empty and `log.md`
unchanged. Observed to bite by an inverse edit (classification moved after the projection) →
`expected [ 'clean.md' ] to deeply equal []`; the edit was reverted byte-identically.
