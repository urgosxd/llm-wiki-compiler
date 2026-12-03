# Retraction deletes its pages, and leaves a record

Base `781f737f` (`test/by-id-delete-regression-pins`), branch `feat/retraction-deletes-its-pages`. Human product decision, already taken: on retraction the pages whose last owner died are removed, not marked.

## Specs

S1 — The action changes; the reach is NARROWED to one cause (rewritten by L5, decision D1). Only a RETRACTED identity removes its pages. The split is by CAUSE — not a toggle, not a backend switch:

```
last owner is a RETRACTED identity   → delete the page, and record it
last owner vanished any other way    → mark as base did (orphaned: true), unchanged
```

The population is the one `markOrphaned` (`packages/wiki/src/compiler/orphan.ts`) already visits, driven from `compiler/index.ts` over `buckets.deleted` and keyed on the retracted-identity set the Stack records in `wiki.source_documents.retracted_at`. A file that moved is not a retracted source, and the destruction has no restore: `rm`, `mv` and a selection change must keep marking. The split itself carries an assertion in both directions, because a `mv` that deletes and a retraction that only marks would both be silent failures. Both halves must go for the retraction cause: the row in `wiki.pages` AND the `.md` artifact. The order of the two removals is stated in the code with the reason the intermediate state is not observable from a named surface; a row-first order is only admissible with evidence that page reads resolve the row and not the artifact.

S2 — A page with another live owner is NOT deleted. Losing the LAST owner is the condition, exactly as `findSharedConcepts` (`deps.ts`) already decides it, and that rule must survive the change of action. A page still owned by a live source is untouched, byte for byte: same row, same artifact bytes.

S3 — The deletion must LEAVE A RECORD, and this is the hard one. A page that vanished with its source and a page that was never compiled must not look identical from any surface. Form: a durable ledger table `wiki.removed_pages` written in the same transaction as the row removal, carrying `stack_id`, `page_directory`, `slug`, `source_identity` (the retracted identity), `reason`, `removed_at`. Named surface: the status read `collectStatus` → `WikiStatus.removedPages` (entries carrying slug + source identity + removedAt) plus `WikiStatus.removedCount`, served by the existing `wiki_status` MCP tool (`registerStatusTool`, `packages/wiki/src/mcp/wiki-read-tools.ts`) and by the existing SDK `status` read (`packages/wiki/src/sdk/core.ts:190`). There is no status HTTP route (`packages/wiki/src/viewer/server.ts:313-316`), so none is named. Requirements, non-negotiable:
```
it is READABLE from a NAMED surface — name the surface, and prove it with a literal read
it survives the process: a record that only exists in a log line is the defect we have
  fixed three times today (an unread count, a frozen stage, a comment promising a mark)
it carries the identity of what was removed, and a count a health axis or a status read
  can return without guessing
a comment is NOT a record; a field that exists to carry this carries a VALUE
```
No new health axis: the eight axes in `packages/wiki/src/linter/health.ts:63-71` are a closed published contract and a record needs a read, not a measurement. `orphanedPages`/`orphanedCount` stay, because other populations still mark.

S4 — Evidence, literal, on a scratch stack, after a retraction: `read_page` on the slug returns nothing (literal response); `search_pages` does not reach it (literal result); the `wiki.pages` row is gone (count before and after); the `.md` artifact is gone (the check run and its output); the record from S3 is readable with its literal value and count; the job's terminal tuple is stage/status/message, naming what was removed.

S5 — Tests that assert the OLD behaviour (the page survives with a mark) are updated, and each one is named with what it asserted and what it asserts now. Deleting an assertion without saying so is a lost contract; nothing may be silently satisfied by a weaker check.

S6 — Scope. This is the retraction/compile page path and its tests. NOT the panel. NOT the unowned-page question: an unattributable page is outside this change and a green suite must not imply otherwise. NOT the superseded-alias orphan path (`orphanSupersededAliasPages`, `orphan.ts`): different population, different reason, must keep marking, byte-identical.

## Tasks

| ID | Specs | Route | Commit |
|----|-------|-------|--------|
| T1 | S1-S6 | worker: feature document + test changes, observe RED | pending |
| T2 | S1-S4 | worker: removal action, ledger + status read, focused GREEN | tip of `feat/retraction-deletes-its-pages` (this commit; sha in the delivery report) |
| T3 | S4 | worker: literal evidence on a scratch stack into `RETRACTION-DELETES-PAGES.log` | done — tip of `feat/retraction-deletes-its-pages` after T2 (sha in the T3 delivery report) |
| T4 | S1-S6 | gentle-ai-verify: independent per-`S#` verdict | done — S2-S6 PASS, S1 FAIL on REACH; recorded in L4 |
| T5 | S3 | worker: correct S3's surface names, make the `wiki_status` description true, record the two verified defects unfixed | done — sha in the T5 delivery report |
| T6 | S1, S2, S5, S6 | worker: narrow the removal to retracted identities, split by cause, pin both directions | done — sha in the T6 delivery report |

## Literals (S4, measured on a scratch stack)

Obtained ONCE, on a real scratch stack: real host (`startHost`), real testcontainer Stack, real
`POST /api/ingest` with `compile: true`, real `DELETE /stacks/:stackId/sources/:documentId` naming the
sole row on `gamma.md`, job settled through the public `GET /api/ingest/jobs/:id`. The instrument was
a throwaway file under the gitignored `.llmwiki/`, deleted before the commit. The full transcript is
`RETRACTION-DELETES-PAGES.log`, `## T3`.

**1. `read_page` on the slug** — the actual tool (`packages/wiki/src/mcp/wiki-read-tools.ts:324`):

```
BEFORE {"slug":"gamma","title":"Gamma","summary":"Gamma summary.","body":"Generated page.","links":[]}
AFTER  Page not found: gamma        (the tool's own rejection, wiki-read-tools.ts:364)
```

**2. `search_pages`** — REFUSED on the provider guard, and what runs past it does not discriminate:

```
ambient env, before AND after:
  Anthropic credentials are required for the "anthropic" provider.
    Set one of: export ANTHROPIC_API_KEY=<your-key> OR export ANTHROPIC_AUTH_TOKEN=<your-token>
with LLMWIKI_PROVIDER=offline (a provider needing no credential, provider-guard.ts:57), the tool RUNS:
  {"pages":[],"refs":[],"warnings":[{"code":"embedding-index-outdated","message":"No embedding index found."}]}
  — identical BEFORE and after. ollama has nothing listening (curl localhost:11434 → 000);
  claude-agent has no CLI (`which claude` → nothing).
```

The truthful reading, and the one this document stands on: **refused, then non-discriminating.**
`search_pages does not reach it` is NOT established here — that would be a credential refusal dressed
as evidence. What discriminates is bullet 3.

**3. The provider-free reads that DO discriminate:**

```
GET /api/pages    (packages/wiki/src/viewer/api-pages.ts:78)   ["gamma"] → []
wiki.pages rows   (raw count)                                  1 → 0
read_page         (bullet 1)                                   served → "Page not found: gamma"
```

`GET /api/search?q=gamma` (`packages/wiki/src/viewer/server.ts:636`) is provider-free but searches the
STARTUP snapshot, so it answers `{"results":[],"count":0}` before AND after: not evidence, and not
quoted as any.

**4. The `.md` artifact** — MEASURED on a Stack after T6, by planting the leftover artifact a
project migrated off the file backend really has (`plantLeftoverArtifact`,
`api-source-retraction-document-id-marks.test.ts:207`); `unlinkRemovedArtifacts` is the only code that
can take it away, because every page read resolves from rows:

```
case-1-removes {"pageRows":[1,0],"artifact":[true,false],"removedCount":1,"readPage":{"served":false,"body":null},…}
```

Falsified, so it is not a vacuous check: with the unlink skipped, the same run printed
`"artifact":[true,true]` and the assertion failed (`expected true to be false`).

T2's file-backed deselection literal is **withdrawn** — a deselection is not a retraction (L5), so it
no longer proves the artifact half of a removal. The same test now measures the opposite and correct
fact: `after-deselect {"ls":["c-only-topic.md","exclusive-topic.md","shared-topic.md"],"exclusiveTopicArtifact":true}`,
the marked page keeping its bytes.

**5. The record** — `wiki_status` (`packages/wiki/src/mcp/wiki-read-tools.ts:411`, read at `:438` →
`collectStatus`, `packages/wiki/src/status/collect.ts:398`, members at `:491-493`); over HTTP the same
handler is mounted at `/mcp` (`packages/api/src/host/mcp-http.ts:92`) — there is no separate status
route, so `wiki_status` is the named surface:

```
before {removedPages: [], removedCount: 0, orphanedPages: []}
after  {removedPages: [{"slug":"gamma","sourceIdentity":"/tmp/gpsDz3Sn/t3-evidence-EgEh4g/gamma.md",
        "removedAt":"2026-12-03T07:11:53.291684Z"}], removedCount: 1, orphanedPages: []}
```

**6. The job's terminal tuple** — `GET /api/ingest/jobs/:id`
(`packages/wiki/src/viewer/api-ingest-jobs.ts:53-56`) and the `ingest_job_status` tool
(`packages/wiki/src/mcp/job-tools.ts:65`) agree:

```
{"stage":"embeddings","status":"succeeded","message":"Removed 1 page whose last owner was deleted: gamma.md.","ingestStatus":"unchanged"}
```

**7. The two distinction reads that make S3 meaningful:**

```
(a) a retraction that removes NOTHING:  removedCountBefore 1 → removedCountAfter 1,
    removedPages still exactly [{gamma, …}]; job message "Nothing to remove: no page lost its last
    source, so the wiki already matched the removal."
(b) a page NEVER COMPILED (row seeded, never ingested, then deleted): removedCount 1, slugs ["gamma"]
    — delta absent, so "removed with its source" and "never existed" are distinguishable.
```

**Scope:** S3 is Stack-only, confirmed at `packages/wiki/src/dimensions/wiki/page-source-seam.ts:663-668`
(a file authority returns `undefined`, so there is no ledger and no named read) and
`packages/wiki/src/status/collect.ts:491-493` (both keys are OMITTED, never `[]`).

## Log

L1 — the user's original request, verbatim:

````text
# On retraction, the pages that point to the retracted source are DELETED, not marked

Base: `test/by-id-delete-regression-pins` @ `781f737f`. Branch: `feat/retraction-deletes-its-pages`.

**This is a human product decision, already taken. Build exactly it. Do not substitute marking, do not soften it, and do not leave both behaviours switchable.**

## 1. The action changes; the reach does not
On retraction, **delete the pages whose owning source is the retracted identity** — **the same population `markDeletedAsOrphaned` (`packages/wiki/src/compiler/orphan.ts:52-70`) already visits.** Do not widen the reach. Only the action changes, from flag to removal.

**Both halves must go: the row in `wiki.pages` AND the `.md` artifact.** A deleted row with a surviving file is an orphan file nothing knows about; a deleted file with a surviving row is a page that reads as live and does not exist. **Say which order you delete in and why the intermediate state is not observable.**

## 2. A page with another live owner is NOT deleted
Losing the **last** owner is the condition. That rule already exists in the marking path (`findSharedConcepts`); **it must survive the change of action.** A page still owned by a live source is untouched, byte for byte.

## 3. The deletion must LEAVE A RECORD — and this is the hard one
**A page that vanished with its source and a page that was never compiled must not look identical from any surface.** Tombstone row, deleted-pages ledger, or a count the health axes can read — your choice of form, **but a reader must be able to tell 'removed with its source' from 'never existed'. That distinction is the whole of today in one sentence.**

**Requirements on the record, not negotiable:**
```
it is READABLE from a NAMED surface — name the surface, and prove it with a literal read
it survives the process: a record that only exists in a log line is the defect we have
  fixed three times today (an unread count, a frozen stage, a comment promising a mark)
it carries the identity of what was removed, and a count a health axis or a status read
  can return without guessing
a comment is NOT a record; a field that exists to carry this carries a VALUE
```

## 4. Evidence, literal — on a scratch stack, after a retraction
Print each of these, verbatim:
```
read_page on that slug            → returns nothing (show the literal response)
search_pages                      → does not reach it (show the literal result)
the wiki.pages row                → gone (count before and after)
the .md artifact                  → gone (the check you ran, and its output)
the record from (3)               → readable, with its literal value and count
the job's terminal tuple          → stage/status/message, naming what was removed
```

## 5. Tests that assert the OLD behaviour must be updated, and each one named
`781f737f` contains pins that assert the page **survives with a mark**. Those now contradict the decision. **List every test you changed, what it asserted, and what it asserts now.** Deleting an assertion without saying so is a lost contract; leave nothing silently satisfied by a weaker check.

## Method and scope
- **Test-first: observe RED** for the new behaviour, and report the RED verbatim.
- **Scope: the retraction/compile page path and its tests.** **Not the panel.** **Not the unowned-page question** — that page is unattributable and this change does not touch it; do not let a green suite imply it does.
- Do **not** convert the superseded-alias orphan path (`orphan.ts:133-146`) — different population, different reason.
- Run `pnpm exec vitest related <changed files>`, `tsc --noEmit`, `typecheck:tests`, `pnpm run lint`, `fallow:ci`. **Do not run the full suite** — CI is the gate of record; say so.
- Write literal readings to `RETRACTION-DELETES-PAGES.log` **as you obtain them**, and put the load-bearing literals in the feature document too, because the document is what survives the worktree.
- **No push.** Commit on the branch.

## Report
Diff size and branch sha. What deletes what, with `path:line`. The record's form **and the named surface that reads it**, with a literal read. Every test changed and its old vs new assertion. Every check with its scope. Anything not established → `unknown`. A **Risk** line per the repository's high-risk list — **and note this diff deletes stored data, so expect item 1.**
````

L2 — T2 evidence (design decisions taken by the parent, and the literals that stand behind them).

Action: `markOrphaned` now REMOVES the exclusively-owned page instead of marking it; the
shared-owner `continue` is untouched. The removal runs through the existing primitive
(`applyApprovedMutationsLocked` → `deletePageLocked` → `pageRemover`), and the ledger row is written by
a `recordingRemover` INSIDE the same batch transaction, so the row delete and the record commit
together. Order is row → artifact, admissible because no named surface resolves an artifact without
its row.

Record: `wiki.removed_pages` (new durable table, `schema.sql`), `(stack_id, page_directory, slug)`
primary key, carrying `source_identity`, `reason`, `removed_at`. Named surface: `collectStatus` →
`WikiStatus.removedPages` / `removedCount`, served unchanged by the `wiki_status` MCP tool and the
status HTTP route (both already call `collectStatus`). Literal read after a retraction:

```
removed=[{"slug":"gamma","sourceIdentity":"/tmp/…/gamma.md","removedAt":"2026-12-03T06:40:16.070390Z"}]
removedCount=1   pageRows 1 → 0   artifact false (guard: a Stack-backed compile writes no .md)
```

Artifact half, measured on the file-backed compile (`test/recursive-source-compile.test.ts`):

```
before-deselect {"ls":["c-only-topic.md","exclusive-topic.md","shared-topic.md"],"exclusiveTopicArtifact":true}
after-deselect  {"ls":["c-only-topic.md","shared-topic.md"],"exclusiveTopicArtifact":false,"survivorBytesIdentical":true,…}
```

Terminal message: `Removed 1 page whose last owner was deleted: gamma.md.` The empty population keeps
`NOTHING_RECONCILED` verbatim (its only pin sits outside T2's edit surfaces; it does not claim a
removal). Correction to the task's map: `packages/wiki/src/compiler/page-apply.ts` and
`packages/wiki/src/compiler/compile-half.ts` do not exist — the real paths are
`packages/wiki/src/trust/page-apply.ts` and
`packages/wiki/src/services/ingest/jobs/compile-half.ts` (the latter needs no change).

Surface note (approved by the parent during T2, and only these three): a NEW table in `schema.sql`
fires two repo invariants, so the DDL was mirrored into
`packages/wiki/src/dimensions/wiki/migration_wiki_removed_pages.sql` (where an EXISTING database gets
it) and registered in `scripts/apply-schemas.sh` (`SCHEMA_FILES` + `REQUIRED_TENANT_TABLES`); and the
new status members are recorded in the whole-payload pin at
`test/mcp/retired-parity-payloads.test.ts` (`removedPages: []`, `removedCount: 0`), which is also the
evidence that `wiki_status` is a PUBLISHED payload shape — so this change adds members to a consumed
contract as well as deleting stored data. Measured before the approval:
`db-parity-migration` → `"missing": ["wiki.removed_pages"]`; `tenant-registration-coverage` →
`expected [ 'wiki.removed_pages' ] to deeply equal []`; `retired-parity-payloads` →
`+ "removedCount": 0, + "removedPages": []`.

L3 — T3 evidence and the last wording (S4, and the `NOTHING_RECONCILED` leftover).

The literal readings are in the `## Literals (S4, measured on a scratch stack)` section above and in
`RETRACTION-DELETES-PAGES.log` `## T3`; both were measured in one run on a scratch stack, and the
instrument (a throwaway file under the gitignored `.llmwiki/`) was deleted before the commit.

The leftover closed: `NOTHING_RECONCILED` (`packages/api/src/host/api-source-retraction.ts`) said
`Nothing to mark: …` on a path that no longer marks anything. It now says
`Nothing to remove: no page lost its last source, so the wiki already matched the removal.`, and its
single pin in `api-source-retraction-reconciliation-claim.test.ts` moved in the same change — still
one exact `toBe` against the whole sentence, so the check did not weaken, and the sentence still
claims no removal happened. The old sentence remains quoted, correctly, in `RECONCILE-CLAIM.log` and
`odd/tasks/by-id-delete-marks-ledger.md`: those are records of what was observed at the time.

What S4 could NOT establish, stated rather than papered over: `search_pages` is refused on the
provider guard in this environment (verbatim in the log), and forced past the guard with
`LLMWIKI_PROVIDER=offline` it runs but ranks nothing — the same empty answer before and after. It is
therefore **refused / non-discriminating**, not "does not reach it"; the discriminating reads are
`GET /api/pages` (`["gamma"]` → `[]`), the `wiki.pages` count (`1` → `0`) and `read_page`
(served → `Page not found: gamma`). `GET /api/search` is provider-free but reads the startup
snapshot, so it is not evidence either. Two more scope facts, so a green suite cannot imply more than
was measured: a Stack-backed compile writes no `.md` (the artifact check is a guard, and the artifact
proof of record is T2's file-backed literal), and S3 is Stack-only by construction
(`page-source-seam.ts:663-668`, `status/collect.ts:491-493`).

L4 — T5: S3's surface names corrected, the `wiki_status` description made true, and two verified
defects recorded WITHOUT being fixed. Source: `result:t4-independent-verify#1` (the independent
per-`S#` verdict). No behaviour changed by this entry's task.

**The surface naming in S3 was wrong.** It said the record is "served by the existing `wiki_status`
MCP tool and the existing status HTTP route". There is no status HTTP route: the viewer registers
`/api/pages`, `/api/health`, `/api/graph`, `/api/reviews` and nothing under `/api/status`
(`packages/wiki/src/viewer/server.ts:313-316`). S3 now names the two surfaces that exist — the
`wiki_status` MCP tool (`registerStatusTool`, `packages/wiki/src/mcp/wiki-read-tools.ts`) and the SDK
`status` read (`packages/wiki/src/sdk/core.ts:190`). The REQUIREMENT did not weaken: still readable
from a named surface, durable, carrying the identity of what was removed plus a count, carrying a
value. Only the names moved; the four non-negotiable bullets are untouched.

**The surface S3 rests on was describing itself untruthfully.** `packages/wiki/src/mcp/wiki-read-tools.ts`
told callers `orphanedPages` lists "concept slugs whose every owning source was deleted", and its
capping note enumerated only stale/orphaned/pending, omitting `removedPages`/`removedCount`
entirely — false for the retraction population and silent about the member S3 depends on. The
description now states that a page removed at retraction is in `removedPages` with its source
identity, is NOT in `orphanedPages` (that list holds the still-present marked populations),
that `removedCount` is the true figure while `removedPages` is capped, and that both are OMITTED,
never `[]`, when there is no ledger to read. No test pinned that string, so no pin moved.

**Recorded, not fixed — because both are open human decisions.** Quoted from
`result:t4-independent-verify#1`:

1. **S1 reach verdict: FAIL.** Same probe, same inputs, file backend, no API retraction, no
   deselection — only `rm sources/only/a.md` and then a plain `compileAndReport`:
   base `{"pageBefore":true,"pageAfter":true,"markedAfter":true,"conceptsDir":["exclusive-topic.md"]}`
   vs HEAD `{"pageBefore":true,"pageAfter":false,"conceptsDir":[]}`. Producers of the
   `buckets.deleted` bucket that drives the removal: `packages/wiki/src/compiler/index.ts:463-468`
   (`status === "deleted"`), fed by `hasher.ts:43` `detectChanges` → `:74` `findDeletedFiles`
   (file key vanished, or `reason:"deselected"`, `hasher.ts:185-195`) / `:75`
   `findDeletedDocuments` (row identity gone, `:172-177`). Consequence, plainly: `rm`, `mv` or a
   deselection of a source file now **permanently deletes** its page, and on the file backend
   **nothing records it**.
2. **The file-backend S3 hole.** On the file backend `readRemovedPagesFor` returns `undefined`
   (`packages/wiki/src/dimensions/wiki/page-source-seam.ts:663-668`), so a page that vanished with
   its source and a page that was never compiled are **indistinguishable** there — a distinction the
   base branch DID have (`orphaned: true` in the page bytes). This doc does not soften it: S3's
   named read exists only on a Stack.

Not implemented, by instruction: no scoping change, no file-backend record store, no
backend-dependent deletion. Each of those would pre-empt the human's decision.

Two mechanical notes for the same entry. The `rm` probe above was **re-derived** here, not copied:
re-run in the verifier's own `/tmp/gv-probe-Jg49WD` copies, base answered
`{"pageBefore":true,"pageAfter":true,"markedAfter":true,"bytesIdentical":false,"conceptsDir":["exclusive-topic.md"]}`
and HEAD answered `{"pageBefore":true,"pageAfter":false,"markedAfter":null,"bytesIdentical":false,"conceptsDir":[]}`
— the verifier's literals, reproduced. And the longer description pushed `registerStatusTool` past
the `max-lines-per-function` ratchet, so the string moved to a module-level
`STATUS_TOOL_DESCRIPTION`; the emitted text is byte-identical and the baseline was not refreshed.

L5 — the Manager's ruling on T4's S1 REACH FAIL, recorded verbatim. This decision REPLACES S1's
"the reach does not" wording; the affected spec was rewritten in place (see S1 above), no other spec
changed.

> D1 — NARROW IT. Retracted identities and only retracted identities. `buckets.deleted` is fed by
> `findDeletedFiles`, so `rm`, `mv` and a selection change would permanently destroy pages. Nobody decided that. A file that moved is not a retracted source, and the destruction has no restore. Thread the retracted-identity set in and delete only for those. The other producers must go back to what they did at base — mark, do not delete:
> ```
> last owner is a RETRACTED identity   → delete the page, and record it
> last owner vanished any other way    → mark as base did (orphaned: true), unchanged
> ```
> That split is by CAUSE, not a toggle, and you must name it as such — and the split itself gets an assertion in both directions, because a `mv` that deletes and a retraction that only marks would both be silent failures.

What T6 built from it, and the one consequence the ruling implies for T7: the FILE backend has no
retraction concept at all (retraction is `wiki.source_documents.retracted_at`, written only by
`markSourceRetracted` and only through `DELETE /stacks/:stackId/sources/:identity`; `resolvePageSeams`
returns `{}` for a file authority, `page-source-seam.ts:493`), so **after this narrowing the file
backend never deletes a page** — it always marks, and it needs no removal ledger because the mark in
the page's bytes is its own record. The ledger and `removedPages` remain Stack-only.

Where the split lives now: decision site `reconcileDeletedSources`
(`packages/wiki/src/compiler/index.ts:1461`, split at `:1470`), the removal at
`removeRetractedSourcePages` (`packages/wiki/src/compiler/orphan.ts:134`) and the mark at
`markOrphaned` (`orphan.ts:83`, base's body), both over the shared population rule
`exclusivelyOwnedSlugs` (`orphan.ts:176`). The retracted set is read once per compile from the seam
(`page-source-seam.ts:500`), and its ABSENCE means "cannot name a retraction", which means MARK.

Tests, both directions: `test/compile-source-file-vanished-removal.test.ts` (new: `rm`, `mv` inside
the corpus, `mv` out of the corpus → the page SURVIVES marked and is still listed),
`test/recursive-source-compile.test.ts` (deselection → marked), `test/compile-reroute-phases.test.ts`
(base's mark assertions and H3 mark-once restored), and the retraction direction in
`api-source-retraction-document-id-marks.test.ts` (page removed, recorded, artifact measured from
`true` to `false` on a planted leftover). Full evidence, including the three states of every changed
test, in `RETRACTION-DELETES-PAGES.log` `## T6`.
