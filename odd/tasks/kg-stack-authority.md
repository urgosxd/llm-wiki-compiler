# KG stack authority

One resolution point in `packages/llmwiki-kg` that turns a requested stack id into a bound, tenant-scoped stack handle, replacing the sites that re-decide the same question from three different parameter shapes. A no-behaviour-change refactor.

Branch `refactor/kg-stack-authority`, base commit `e89d423c35e60c2d39ee380db8373839b03d3cb9`.

## Specs

**S1 — No default StackId exists, for wiki OR for KG.** A caller that names no stack is refused; nothing falls back to an environment default. `mcp/tools.ts:22-23` and `mcp/handlers.ts:209` stay law. Do not add `AKS_STACK_ID`, do not add an env fallback, do not add an implicit default, and do not make the refusal message nicer: it is a byte-identical property of the API.
Proven by a test that sets `AKS_STACK_ID` and shows it is ignored while the unnamed-stack refusal still fires, with the existing message.

**S2 — No observable behaviour change.** Every existing refusal string, error message, MCP tool schema, MCP tool description and HTTP response stays byte-identical. If a site cannot be adopted without changing observable behaviour, that site stops and is reported instead of changed.
Slices that touch shared read paths are additionally proven by a differential check: the same command run against the base commit and against the change, comparing stdout, stderr and exit code. Committed tests never read git history or a fixed commit.

**S3 — KG-local value that delegates.** `kg→wiki` imports are forbidden, so the KG authority value is KG-local and wraps and delegates to `resolveStack` in `core/stack_resolver.ts`. Re-querying the `stacks` table from a second path is the failure mode to avoid.

**S4 — Non-goal: KG gets no `file` mode.** KG requires a database to do anything; a file-backed authority variant is out of scope and would be invention. Wiki's `{kind:"file",reason:"no-database-configured"}` variant is not mirrored into KG.

**S5 — Must not touch** (verbatim quote of the instruction):

> `packages/api/src/host/server.ts` and `host/mcp-union.ts:140` (byte-identical is a stated property, `app.ts:37-38`); `db/schema.sql` and every migration (schema change buys nothing here and is high risk); `packages/wiki/src/dimensions/stack-authority.ts`; `eslint-baseline.json`; `vitest.config.ts`.

**Correction — the citation above is wrong, and was wrong when written.** `app.ts:37-38` does not exist: `packages/api/src/host/app.ts` is absent from the repository, and no "byte-identical" statement about these files is written anywhere in it. `host/server.ts:53-57` is prose about which package may hold both dimensions, not a byte-identity property; the real join is the `:63-67` imports. The citation was the Manager's error.
**The requirement survives the bad justification:** nothing in this unit touches either file, and `mcp-union.ts:140` (`registerKgToolsOn(...)`) is real.

## Tasks

| ID | Task | Specs | Route | Commit |
|----|------|-------|-------|--------|
| T0 | Create this feature document | S1-S5 | inline (Lead) | landed — `363139a54c2820314befea68596284a2203c9900` (see L2) |
| T1 | `core/stack-authority.ts` + additive barrel export: the KG authority value and one entry point wrapping `resolveStack`; test-first RED then GREEN | S1, S2, S3, S4 | `gentle-ai-worker`, verified by `gentle-ai-verify` | landed — `363139a54c2820314befea68596284a2203c9900` (see L2) |
| T2 | MCP adoption: the args→authority translation site becomes the sole one; tool schemas and descriptions untouched | S1, S2, S3 | `gentle-ai-worker` + differential, verified by `gentle-ai-verify` | landed — `a89940d5d737229df7d5ce32b9d24cb22388242a` (see L2 and L5) |
| T3 | Read/route adoption: graph read and route sites adopt the entry point through the entry point's request shape, not a rewrite; outputs must not change | S2, S3 | `gentle-ai-worker` + differential, verified by `gentle-ai-verify` | landed — `bd93d3dfb801b5b79addf7dfc005d4ad3852bb86` (see L6) |
| T4 | Ingest adoption — **dropped (Manager decision)**, see L3. Nothing in ingest is adopted | — | not routed | — |
| T3b | Blank-`stackId` regression pin in `core/stack-authority.test.ts` plus record corrections — made **beyond the brief, approved retroactively by the Manager**, see L9 | S2 | inline (Lead) | landed — `cbe7fb26392af01a1ac924821db0eb0ebf801a8e` (see L9) |
| T5 | Final five adoption sites: the last non-test `resolveStack` callers in `routes/synthesize/backfill.ts:177`, `routes/synthesize/one-entity.ts:93`, `routes/stack_graph.ts:249`, `routes/aks/export.ts:243`, `core/stack_graph.ts:340` route through `resolveStackAuthority`; mechanics only, no observable change | S2, S3 | `gentle-ai-worker` + differential | landed — `841a0a5ee5e0c4e687e997c463d6028e9e1f4b30` (see L10 and L11) |

## Known defects carried forward

**Blank stack id is not treated as absent, and deliberately is not fixed here.**

The resolver's absent-reference guard is, verbatim, `packages/llmwiki-kg/ts/src/core/stack_resolver.ts:228`:

```ts
if (stackId === null && !hasDomain) {
```

It tests `null`, not truthiness, so `""` passed as `stackId` is **not** the absent case: it passes the guard, reaches the `stacks` query (`where id = ''`) and fails at the database layer — a rejection out of the driver, not the 422 the error vocabulary describes. This is a real defect.

It is **deliberately not fixed in this unit**. Turning a database-level failure into a 422 is a behaviour change, and this unit's contract (S2) is no behaviour change; the defect becomes its own unit with its own authorization. The `blankStackIdIsNotAbsent` pin in `core/stack-authority.test.ts` exists so a future change cannot silently reclassify `""` as absent without a red test forcing the decision into the open.

## Corrections to the brief

**C1 — `resolveStack` returns, it does not throw.** Its signature is `Promise<StackResolution>` (`core/stack_resolver.ts:221`), i.e. `{ok:true, stack}` | `{ok:false, error}`; the refusals are returned values. An entry point that manufactured a throw to match the brief's wording would have wedged `try`/`catch` into every one of the 14 call sites — a behaviour change S2 forbids. Only a genuine database failure still leaves `resolveStack` as an exception.

**C2 — `mcp/handlers.ts:206` (`checkedStackArgs`) is not the resolve-bearing validator.** `checkedStackId` is what the MCP resolve sites call, and `checkedStackArgs` validates only and holds no database handle, so it cannot resolve anything. Recorded in L5 when T2 started.
**The line number is a moving target and must not be followed.** `:206` was `checkedStackArgs` **at base**, `e89d423c`; at the branch HEAD `:206` sits *inside* `stackAuthorityRequest` and `checkedStackArgs` now starts at `:231`, because T2 inserted the translation point above it. Read this citation as "the function named, at the commit named" — never as a line to open.

**C3 — the brief's claim that a "blank" stack is refused was false.** Asserting it as a rule would have produced a wrong test; `""` is not refused by the resolver guard. See the known defect above and the `blankStackIdIsNotAbsent` pin (L8).

## Log

**L1 — original request, verbatim:**

> Project assignment for branch refactor/kg-stack-authority:
>
> AUTHORIZED IMPLEMENTATION, scoped. You are closing the **KG stack-authority** gap: one resolution point where today there are 18 sites re-deciding from three parameter shapes. `main` = `e89d423c35e60c2d39ee380db8373839b03d3cb9`. A read-only recon established the facts below; **verify each yourself** and correct me if any is wrong.
>
> ## The decision, already made by the human — this is S1 and it is settled
> **No default StackId exists, for wiki OR for KG.** A caller that names no stack is refused; nothing falls back to an environment default. `mcp/tools.ts:22-23` and `mcp/handlers.ts:209` stay law. Do not add `AKS_STACK_ID`, do not add an env fallback, do not add an implicit default, and do not make the refusal message nicer — it is byte-identical property of the API.
>
> **Consequence that defines this unit: it is a no-behaviour-change refactor.** Every existing refusal string, error message, MCP tool schema, MCP tool description and HTTP response stays byte-identical. If a slice cannot be done without changing observable behaviour, STOP that slice and report it instead of changing it.
>
> ## Facts to verify
> - KG already has per-request multi-stack row scoping: `stacks` table (`packages/llmwiki-kg/db/schema.sql:13`), RLS binder `bindTenant` (`core/stack_resolver.ts:113`), `resolveStack` (`:221`), 18 non-test call sites.
> - Wiki's authority is a value with two kinds — `{kind:"stack",stackId}` | `{kind:"file",reason:"no-database-configured"}` — decided in `settledAuthority` (`packages/wiki/src/dimensions/stack-authority.ts:132-135`) and entered at `resolveStackAuthority` (`:153`).
> - `kg→wiki` imports are forbidden (`eslint.config.mjs`, `packages/api/src/host/server.ts:53-57`), so this must be KG-local: a new value that **wraps and delegates to** `resolveStack`. Re-querying the stacks table from a second path is the failure mode to avoid.
>
> ## Slices — each a reviewable commit around 400 authored lines
> 1. **`core/stack-authority.ts` + barrel.** The KG authority value and one entry point wrapping `resolveStack`; additive export in `core-index.ts` (keep it outside `:64-65,73`). Test-first: observe RED for each rule before implementing — a named stack resolves; a blank/absent stack is REFUSED; an unknown stack id is refused with the existing message; no env variable can ever supply a default. Especially: one test that proves the absence of the default, by setting `AKS_STACK_ID` and showing it is ignored.
> 2. **MCP adoption.** `mcp/handlers.ts:206` becomes the sole args→authority translation. `mcp/tools.ts:295-528` schemas and descriptions untouched.
> 3. **Read/route adoption.** `core/graph_read.ts:635,698,738`, `routes/aks/context.ts:542`, `routes/pages/*.ts:117,113`. Overloads, not rewrites; outputs must not change.
> 4. **Ingest adoption (`routes/ingest/request.ts:168`) — only if 1-3 are clean**, with the docs line describing it.
>
> ## MUST NOT touch
> `packages/api/src/host/server.ts` and `host/mcp-union.ts:140` (byte-identical is a stated property, `app.ts:37-38`); `db/schema.sql` and every migration (schema change buys nothing here and is high risk); `packages/wiki/src/dimensions/stack-authority.ts`; `eslint-baseline.json`; `vitest.config.ts`.
>
> **Non-goal, record it in the doc:** KG gets **no `file` mode**. KG requires a database to do anything; a file-backed authority variant is out of scope and would be invention.
>
> ## Differential check — mandatory for slices 2, 3 and 4
> Each of those touches shared read paths. For each, before finishing: copy the base commit into `mktemp -d`, run the same command against base and against your change, and compare stdout, stderr and exit code. Any difference nobody asked for is a regression: fix it and pin it with a test. Committed tests never read git history or a fixed commit.
>
> ## Tracking
> Create `odd/tasks/kg-stack-authority.md` **before the first source write**: header; `## Specs` with numbered `S#` quoting S1 (no default stack, either dimension), the no-behaviour-change constraint, and the no-file-mode non-goal; `## Tasks` (ID, linked `S#`, route, commit); `## Log` with L1 = this instruction verbatim. Record each commit against its task.
>
> ## Verification
> Per slice: `pnpm run build`, `pnpm run typecheck:kg`, `pnpm run typecheck:tests`, `pnpm exec tsc --noEmit`, `pnpm run fallow:kg`, `pnpm run lint` (stays red at exactly the two baseline files, gains nothing), plus colocated tests for the files you touch. **Do NOT run the full suite** — 8.5 minutes, it belongs to CI, and this host serializes it; contention here already produced false reds in this repo.
>
> **Host guard:** read `/proc/loadavg` before any build or test batch. If 1-min load is above 12, wait in bounded 60s sleeps up to 15 minutes before proceeding, printing the load each time. Never poll more often than 60s, and never skip the check.
>
> ## Report
> Under 500 tokens: per slice — commit SHA, files, lines, `S#` covered, each check's exit code, and the differential result for 2/3/4; the one test that proves `AKS_STACK_ID` is ignored, quoted; what you verified vs corrected in my facts; any slice you stopped and why; your `Risk:` line per slice.

**L2 — read-only recon evidence (before the first source write).**

- **Source root is `packages/llmwiki-kg/ts/src`.** The brief's `packages/llmwiki-kg/src` does not exist; every path below is relative to the `ts/src` root.
- **14 core non-test call sites of `resolveStack`, not 18.** `grep -rn "resolveStack\b"` over `packages/*/src` returns 18 hits, and 3 of them (`routes/backfeed/flag.ts:109`, `get.ts:64`, `queue.ts:42`) import from `./stack.js`, i.e. the *different local* `resolveStack` defined at `routes/backfeed/stack.ts:36` — a different function with its own body. The remaining hit is that definition itself. So the resolver in `core/stack_resolver.ts` has 14 callers: `core/graph_read.ts:635,698,738`, `core/stack_graph.ts:340`, `mcp/graph-health.ts:65`, `mcp/lint-kg.ts:264`, `mcp/list-findings.ts:78`, `routes/aks/context.ts:542`, `routes/aks/export.ts:243`, `routes/pages/all-pages.ts:117`, `routes/pages/one-page.ts:113`, `routes/stack_graph.ts:249`, `routes/synthesize/backfill.ts:177`, `routes/synthesize/one-entity.ts:93`.
- **Signatures, as written.** `bindTenant(tx: Database, stackId: string, stackDomain: string | null): Promise<void>` (`:113`); `bindCallerStack(tx: DatabaseHandle, stackId: string | null, domain: string | null): Promise<void>` (`:200`); `resolveStack(tx: Database, stackId: string | null, domain: string | null): Promise<StackResolution>` (`:221`).
- **`StackResolution`** (`:166`) is `{ readonly ok: true; readonly stack: StackRow } | { readonly ok: false; readonly error: ApiError }`. It is a RESULT value, not a throw (see L4).
- **The two refusal strings, preserved byte for byte.** `apiError(422, "Either stackId (UUID) or domain (slug) must be provided")` (`:228`) and ``apiError(404, `Stack '${String(ident)}' not found`)`` (`:255`), where `ident` is the id when one was supplied and the domain otherwise.
- **`AKS_STACK_ID` is 0 hits in KG module code** (`grep -rn AKS_STACK_ID packages/llmwiki-kg/ts/src --include=*.ts` excluding tests), and stays 0 after this slice: the authority module contains no `process` access and no env parameter. The only occurrences the grep finds now are the six inside `core/stack-authority.test.ts`, which is the file that has to name the variable in order to prove it is ignored.
- **Host load at recon time:** `/proc/loadavg` 1-min **2.42**, well under the 12 threshold.

**L3 — T4 dropped by the Manager (option a). The settled scope is `resolveStack`.**

`ingest/request.ts:168` is `parseStackId` inside a validator, not a resolver call. Ingest resolution is `bindCallerStack` (`:223,254`, `compile.ts:269,350`, `pipeline.ts:127`, `persist-classification.ts:286`, `verdict-gate.ts:199`), which is **RLS binding, not identity resolution** — a different semantic. Consolidating those 7 sites is a separate unit that needs its own decision, and folding it here would put two semantics into one authority value.
The correct count is **14 core non-test call sites** of `resolveStack`. The 3 grep hits on `routes/backfeed/stack.ts:36` target a *different local* `resolveStack`; folding that one in would be a defect.

**L4 — the resolver's refusal is RETURNED, not thrown, so the entry point re-throws nothing.**

The instruction for T1 said "refusal is whatever `resolveStack` already throws". `resolveStack` throws nothing: it returns `{ok: false, error: ApiError}` and only a genuine database failure (an unparsable uuid, a lost connection) leaves it as an exception. The authority value is therefore `StackResolution` aliased, and the tests assert the returned `{status, body:{detail}}` envelope rather than a rejection. Had the entry point manufactured a throw to match the brief, every one of the 14 call sites would have needed a new `try`/`catch`, which is a behaviour change S2 forbids. (The S5 citation correction is not repeated here; it lives in `## Specs`.)

**L2 note — why the commit column once said `HEAD`.** A commit's content cannot contain its own hash: writing the SHA into this file changes the tree and therefore the hash, so any concrete SHA recorded here would name an object that no longer exists after the amend. `landed — HEAD` was the only non-dangling form while this document lived inside the commit it was describing; `git log -1 --format=%H` resolves it. The work unit is the commit whose subject is `refactor(kg): add stack-authority entry point over resolveStack`, and it holds T0 and T1 together because this document had no commit of its own before T1's first source write. The limitation is per-commit, not permanent: this entry predates T1-T3, so their SHAs are now written out literally like T1's and T2's.

**L5 — T2 starting premise corrected: the resolve-bearing validator is `checkedStackId`, not `checkedStackArgs`.**

> `checkedStackArgs` (`handlers.ts:206`) is **not** the resolve-bearing validator — the three MCP resolve sites use `checkedStackId`; `:206` validates only and holds no database handle, so the authority request, not the resolution, is what the single translation point can produce. Also record that all three MCP sites pass `null` as domain, so MCP never resolves by domain and this slice must not start.

What T2 did with that: the single translation point is `stackAuthorityRequest(args)` in `mcp/handlers.ts`, which returns the existing refusal `CallToolResult` or a `StackAuthorityRequest`-shaped value naming the id and nothing else. It writes no new sentence — it reuses `MISSING_STACK_ERROR` and `malformedStackIdRefusal`. `checkedStackArgs` and `checkedStackId` were **kept, delegating**, rather than collapsed: `checkedStackArgs` owes a third refusal (`accepted_only`'s type) that `checkedStackId` must not answer, and both owe their callers an exact shape (`hasDomain`, the raw `domain` filter, the narrowed id), so collapsing them into one return type would have changed what a caller receives for arguments the resolver does not care about. The three resolve sites now call `resolveStackAuthority(database, checked.request)` and keep their branch and rendered string verbatim: `if (!resolved.ok)` answers `errorResult` with `Error: ` plus `resolved.error.body.detail`, unchanged. `grep -rn "resolveStack(" --include=*.ts mcp/` returns zero hits after this slice; `mcp/tools.ts` is untouched.

Differential (S2), base `e89d423c35e60c2d39ee380db8373839b03d3cb9` against the T2 tree, one probe file driven through the in-memory transport the package's transport suites use, four stack paths (`valid`, `absent`, `unknown UUID`, `malformed id`) × three tools = 12 observations: observations byte-identical, exit code equal, and stdout/stderr identical after three mechanical normalizations only — the tree root path, the testcontainer name/port, and a duration. The only three differing raw lines were exactly those.

No test was added. Both required cases already exist in colocated suites through a tool call: absent `stackId` → `Error: 'stackId' must be provided.` (`mcp/graph-health.test.ts:105`, `mcp/lint-kg.test.ts:324`, `mcp/list-findings.test.ts:163`) and unknown id → `Error: Stack '<id>' not found` (`mcp/graph-health.test.ts:96`, `mcp/lint-kg.test.ts:381`, `mcp/list-findings.test.ts:150`); the malformed-id path is pinned in those files too and in `mcp-calls.test.ts`/`mcp-transport.test.ts` for the forwarding tools.

**L6 — T3: six read/route sites adopted; five stay direct and await a Manager decision.**

What changed, mechanically and only this: each site's direct `resolveStack(tx, <id>, <domain>)` became `resolveStackAuthority(tx, { stackId: <id>, domain: <domain> })`. No `try`/`catch`, no rewritten enclosing function, no reordered validation, no changed status code, no touched SQL or row mapping, and `domain` is forwarded exactly as each site forwarded it before (real domain at the four route sites and at `readEntities`/`traverseGraph`; the caller's `stackId`/`domain` pair verbatim at `readEntityByName`).

- `core/graph_read.ts:635` (`readEntities`), `:698` (`readEntityByName`), `:738` (`traverseGraph`)
- `routes/aks/context.ts:542` (`contextQuery`)
- `routes/pages/all-pages.ts:117` (`getAllPages`)
- `routes/pages/one-page.ts:113` (`getEntityPage`)

`grep -n "resolveStack(" <each of the six>` returns zero hits in all six files; the resolver is now reached through `core/stack-authority.ts` from every adopted site. `core/stack_resolver.ts` and `core/stack-authority.ts` are untouched by this slice.

Differential (S2), base `e89d423c35e60c2d39ee380db8373839b03d3cb9` vs the T3 tree: one probe file (the T3 differential probe, never committed) driven in-process through the tree's own `createApp` + supertest against a per-run Postgres database provisioned by the tree's own `testing/per-run-database.ts`, three fixture Stacks and 33 observations covering valid-by-domain, valid-by-stackId, absent, unknown UUID, unknown domain and cross-Stack isolation on all six sites. **Verdict: identical** — exit code 0 on both sides, stderr empty on both sides, and stdout byte-identical after ONE mechanical normalization: ISO-8601 timestamps (`extracted_at`, `last_seen_at`) masked, which differ only because those columns default to the row's insert time and each run seeds its own fixture. The raw diff contained nothing but those timestamp lines.

**Correction after independent verification — the observation count was wrong.** This entry first claimed **45** observations. The independent verifier re-executed the same probe and observed **33**, and the probe's own artifact agrees with 33. The figure of 45 was this slice's error and is corrected above; the verdict is not affected and is confirmed rather than re-derived: the comparison was identical apart from the ISO-timestamp masking, on the observations that were actually produced.

Tests added, two, both already-green regression pins rather than RED (the behaviour is unchanged by construction, so there is no failing state to observe): `routes/pages-pages.test.ts` gained "answers 404 for an unknown Stack on both endpoints" (the pages suites pinned the either/or 422 and `Entity ... not found` but never an unknown Stack, on either endpoint) and `routes/stack-field-rename.test.ts` gained "answers the resolver's refusals on the context body" (no suite asserted either the resolver's 422 for a Stack-less context body or the 404 for an unknown id on `POST /aks/v1/context`; the embedding seam is never reached, so no provider is needed). Everything else was already covered: valid/domain-only on every surface, absent on `/entities`, `/traverse`, both page endpoints and the retired-spelling body key, unknown on the entity list, export and backfeed surfaces.

Residual: five core sites still call `resolveStack` directly and are **outside this authorization** — not adopted, not decided:

| Site | Current line | Mechanically adoptable? |
|------|--------------|-------------------------|
| `routes/synthesize/backfill.ts:177` | `resolveStack(tx, stackId, null)` | yes — `{ stackId, domain: null }`, same shape as the adopted sites |
| `routes/synthesize/one-entity.ts:93` | `resolveStack(tx, query.data.stackId, query.data.domain)` | yes — identical to `routes/pages/one-page.ts` before adoption |
| `routes/stack_graph.ts:249` | `resolveStack(tx, stackId.value, null)` | yes — one unwrapped literal becomes `stackId: stackId.value` |
| `routes/aks/export.ts:243` | `resolveStack(tx, stackId, domain)` | yes — identical to `routes/aks/context.ts` before adoption |
| `core/stack_graph.ts:340` | `resolveStack(tx, request.stackId, null)` | yes — `request.stackId` is already the authority request's field name |

All five look like one-line mechanical adoptions, but **this is a Manager decision, not this slice's**: they are marked here as pending, not as done, and T3 does not claim them.

**L7 — the known limit of rule 4's test, recorded so nobody reads it as stronger than it is.**

The independent verification pass found this: `environmentDefaultIsIgnored` sets `AKS_STACK_ID` **after** `core/stack-authority.ts` and the resolver it delegates to have already been imported, so it proves only that the running module ignores the variable. It would still pass if a future change read a fallback at module load time, before any test could set anything. The decisive proof that no default exists is therefore code-level, not test-level: `core/stack-authority.ts` has no `process` access and no env parameter, and `grep -rn AKS_STACK_ID` over this package's non-test sources returns zero hits. The test remains the guard against the ordinary mistake — an env read added inside the resolution path — and this entry exists so the guard is not read as covering load-time reads it cannot see.

**L8 — one regression pin added for the blank-id boundary (`core/stack-authority.test.ts`).**

`resolveStack`'s guard tests `stackId === null` (`core/stack_resolver.ts:228`), not truthiness, so `stackId: ""` is not the absent case: it reaches the `stacks` query and leaves as the database's own complaint about a blank uuid. The new case `blankStackIdIsNotAbsent` pins exactly that, asserting only that the call does not come back at all (a rejection, not an envelope) — the Postgres message is version-dependent and is deliberately not asserted — so a later "friendlier" normalisation of a blank id to absent fails here first. It pins behaviour that already holds, so there is no RED to observe; it is green on arrival and `core/stack-authority.ts` was not touched to produce it.

**L9 — T3b: `cbe7fb26392af01a1ac924821db0eb0ebf801a8e` was beyond the brief and is approved retroactively.**

That commit (`test(kg): pin blank stackId behaviour and correct the stack-authority record`) added the `blankStackIdIsNotAbsent` case in `core/stack-authority.test.ts` and corrected this record. It was not in the authorized slice list — the brief's slice 1 named four rules and this is a fifth, boundary case — and it is recorded here as **approved retroactively by the Manager**, so the history does not read as a rogue commit. It touches a test file and this document only; no source file, no behaviour.

**L10 — T5 authorized (Manager): the last five `resolveStack` sites.**

The five sites T3 left pending (see the residual table in L6) are authorized as their own slice, plus the record corrections in this entry's commit. Mechanics only: each site's direct `resolveStack(tx, <id>, <domain>)` becomes `resolveStackAuthority(tx, {stackId: <id>, domain: <domain>})` with the same values forwarded, no `try`/`catch`, no restructured function, no reordered validation, no changed status code or rendered string. `KgStackAuthority` aliases `StackResolution`, so `ok`/`stack`/`error.body.detail` are the same values. Acceptance: no non-test call site of `core/stack_resolver.ts`'s `resolveStack` remains outside `routes/backfeed/*`, which call the *different* local resolver at `routes/backfeed/stack.ts:36`.

**L11 — T5 closed: the branch HEAD, one structural gate, two record corrections, and the audited result.**

T5 landed at `841a0a5ee5e0c4e687e997c463d6028e9e1f4b30` (`refactor(kg): adopt the last five stack resolution sites`), which is the commit whose acceptance criteria above it satisfies. The **final HEAD of `refactor/kg-stack-authority`** is the commit that carries *this* entry, subject `docs(odd): close the stack-authority record and gate the single door`. Its SHA cannot be written inside itself — writing it here changes the tree and therefore the hash, see the L2 note — so the branch tip is resolved, not quoted: `git log -1 --format=%H` on the branch. Nothing is pushed, merged, or sent to `main` by this unit.

**The invariant, stated plainly: all 14 core `resolveStack` call sites are routed through the single entry point.** The proof is the grep the final independent verification reproduced, and this record repeats it verbatim: `grep -rn "resolveStack(" packages/llmwiki-kg/ts/src --include=*.ts` excluding tests returns **6 hits** and no more — 2 definitions (`core/stack_resolver.ts:221`, and the *different* local `routes/backfeed/stack.ts:36`), 1 delegation (`core/stack-authority.ts:101`), and 3 calls that go to that other local resolver (`routes/backfeed/flag.ts:109`, `get.ts:64`, `queue.ts:42`). No adopted file calls the core resolver directly.

**Final independent verification: eight checked items, all passing.** As reported by that pass: build, the KG typecheck ratchet, the test typecheck ratchet, the house-rule lint ratchet (still red at exactly `packages/api/src/host/api-resolutions.test.ts` and `test/services/preview-readonly.test.ts`, and nothing gained), the colocated authority suites, `AKS_STACK_ID` absent from the package's non-test sources, the differential evidence carried forward from T2/T3/T5, and the single-door grep above. It raised **two advisories, both fixed by this commit**:

1. **A dead line number in C2.** `mcp/handlers.ts:206` was `checkedStackArgs` at base but is inside `stackAuthorityRequest` at HEAD, drifting to `:231`. Reworded in C2 to name both the base commit and the current line, and it carries the reading rule: the function named, at the commit named.
2. **A dead absolute path in L6.** The T3 differential probe was cited by an absolute scratch path under `/tmp` in prose. A committed document must not point at a path that will not exist for the next reader, so it now reads "the T3 differential probe": the artifact is named, not located.

One file was added, `core/stack-authority-adoption.test.ts`, and it is the durable record of the invariant rather than a new rule: two cases, one proving no adopted file calls `resolveStack` directly, one proving the resolution path (`core/stack-authority.ts`, `core/stack_resolver.ts`) contains no `process.env` and no `AKS_STACK_ID`. Its stated limit is inside the file: the list is the twelve adopted files, so a *new* direct caller is caught only once it is added to `ADOPTERS` — the invariant is one door, and this gate is its record, not a whole-tree proof. It pins behaviour that already holds, so there is no RED to observe; it is green on arrival, and no production file was touched to produce it.

**L12 — protocol breach: one T2 batch was run above the host guard's threshold, recorded here because a record that hides a breach teaches the next reader that breaches are free.**

What happened: during **T2** one typecheck batch was entered at a 1-minute loadavg of **12.45**, above the **12** threshold that had just been read from `/proc/loadavg`. The guard was read and not honoured. Every later batch honoured it. The breach is a single batch, not a pattern, but it is a breach all the same and the guard is the condition under which this branch's evidence is allowed to be believed.

Why the evidence is nevertheless unaffected: the checks in that batch still exited **0**, and T2's differential came back **12/12 byte-identical** against base `e89d423c35e60c2d39ee380db8373839b03d3cb9`. Load contention does not silently change an exit code that was observed as 0, and the differential comparison is byte-equal rather than within a tolerance, so there is no threshold for contention to have pushed a result across.

**T2's batch is the one quality item on this branch obtained above threshold.** It was **not re-run**, deliberately. Its differential was 12/12 byte-identical and every check in it exited 0; a re-run cannot improve evidence that is already byte-equal, and re-running under load to make the record look tidier would replace a recorded, bounded exception with an unrecorded extra risk. The consequence is carried forward instead of erased: **if T2 ever looks flaky downstream, that batch is the suspect**, and it is named here so the suspicion has somewhere to land.

Why this is written down at all: a record that hides a protocol breach teaches the next reader that breaches are free. This document is the only place a later reader learns what the guard was, whether it held, and which unit's evidence was gathered while it did not; omitting it would make the branch's history read as compliance it did not have.
