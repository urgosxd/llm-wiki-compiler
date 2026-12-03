# Retraction deletes its pages, and leaves a record

Base `781f737f` (`test/by-id-delete-regression-pins`), branch `feat/retraction-deletes-its-pages`. Human product decision, already taken: on retraction the pages whose last owner died are removed, not marked.

## Specs

S1 — The action changes; the reach does not. On retraction, delete the pages whose owning source is the retracted identity: the same population `markOrphaned` (`packages/wiki/src/compiler/orphan.ts`) already visits, driven from `compiler/index.ts` over `buckets.deleted`. Do not widen the reach. Only the action changes, from flag to removal. Both halves must go: the row in `wiki.pages` AND the `.md` artifact. The order of the two removals is stated in the code with the reason the intermediate state is not observable from a named surface; a row-first order is only admissible with evidence that page reads resolve the row and not the artifact.

S2 — A page with another live owner is NOT deleted. Losing the LAST owner is the condition, exactly as `findSharedConcepts` (`deps.ts`) already decides it, and that rule must survive the change of action. A page still owned by a live source is untouched, byte for byte: same row, same artifact bytes.

S3 — The deletion must LEAVE A RECORD, and this is the hard one. A page that vanished with its source and a page that was never compiled must not look identical from any surface. Form: a durable ledger table `wiki.removed_pages` written in the same transaction as the row removal, carrying `stack_id`, `page_directory`, `slug`, `source_identity` (the retracted identity), `reason`, `removed_at`. Named surface: the status read `collectStatus` → `WikiStatus.removedPages` (entries carrying slug + source identity + removedAt) plus `WikiStatus.removedCount`, served by the existing `wiki_status` MCP tool and the existing status HTTP route. Requirements, non-negotiable:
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
| T3 | S4 | worker: literal evidence on a scratch stack into `RETRACTION-DELETES-PAGES.log` | pending |
| T4 | S1-S6 | gentle-ai-verify: independent per-`S#` verdict | pending |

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
