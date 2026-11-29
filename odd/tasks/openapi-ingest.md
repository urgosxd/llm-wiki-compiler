# openapi-ingest

A machine-readable OpenAPI 3.1 document for the ingest flow on the host listener, plus a drift test that turns red when the document stops matching the code. Branch `docs/openapi-ingest`, base commit `1e46a0d2`. One Manager assignment; the documentary half is one unit (T1) and the executable half is four.

## Specs

S1 — The spec is generated or verified against the code, never hand-written and trusted. A third hand-written copy of this surface is worse than none: the repo already has two declarations that drift (get_entities disagrees on four fields between HTTP and MCP) and one test that *encodes* the drift. So: write the drift test first, watch it fail, then make the spec satisfy it. For each documented path and operation, the test must confirm the path exists in the live route table (enumerate it — a recent enumeration found 26 routes no report had listed) and that the request body's required fields and bounds match the Zod schema at its path:line.

S2 — Every schema field traces to a source location. Add an x-source: "path:line" extension on each schema and operation pointing at the Zod schema or route registration. A field with no x-source is an invented field and must not ship.

S3 — The honest caveats belong in the spec, as description text, not only in prose elsewhere. Specifically: no production rule emits HIGH and no production caller supplies classifyThreats (coordinator.ts:777), so the 409 refusal is unreachable in production today — a client should implement it and must not expect it. And maintenance prune is dry-run by default on both transports with confirm required for destruction.

S4 — Do not model operations that cannot fire. contradiction_cases and page_override have no implementation. If you include them, mark them deprecated: true with the reason; better, leave them out and say so in the spec's description.

S5 — Errors are part of the contract. Every operation documents: 422 with the pydantic-shaped detail array, 409 blocked, 500 with its body (including the empty-body fallback), 404. For each, whether a client branches or treats it as fatal.

S6 — The drift test must be shown RED before GREEN. Report the RED output verbatim. A drift test that never failed is not a pin — this repo has already shipped an Object.keys assertion that could not fail and a cp -a that moved a worktree.

S7 — Job status. The full lifecycle: create, poll, every status value, every terminal state, and how failure is reported. Quote the state names from the code, do not invent them. A client must be able to render a stepper from the spec alone.

S8 — The linter's state within the job. A client needs to know, from the job response, whether linting ran, what it found, and whether it blocked. If the job response does not currently carry that, say so explicitly and mark it as a gap rather than modelling a field that does not exist.

S9 — The questions. The pending-resolution flow: list pending, justify, reject. The 409 blocked-ingest body must be documented so a client can read the pending id and the per-finding remediation from a refusal. Quote the exact JSON.

## Tasks

- T1 — S1-S9 (evidence base + this document) — route: worker — commit: 818c4600 — done
- T2 — S1, S6 (drift pin at `packages/api/src/parity/openapi-ingest/`, 9 files / 62 tests, RED observed before the document existed) — route: worker — commit: c8744657, c4 — done
- T3 — S1-S5, S7-S12 (the OpenAPI 3.1 document at docs/openapi/ingest.openapi.json, 12 paths / 13 operations, 20 schemas, redocly valid) — route: worker — commit: c8744657 — done
- T4 — S1, S6 (static gates, build, affected tier, work-unit commits c1-c3) — route: worker — commit: 92392610 — done
- T5 — S1, S6, S2 (verifier findings, whole-document x-source pin, gate of record) — route: worker — commit: c4 — done

## Evidence

Every claim below was read in the working tree at `1e46a0d2` with `read`/`sed -n`; every `path:line` was confirmed by `grep -n` on the literal quoted. Where the two explorer reports disagree with the code, the code is quoted and the false claim is named in §11.3.

### 1. Route table — who serves the ingest surface, and is it enumerable

**One process, one listener, three mounts.** `packages/api/src/host/server.ts:628-651`:

```ts
    if (mcp !== undefined && isMcpHttpPath(req.url)) {                 // :628
    if (graph !== undefined && isGraphPath(req.url)) {                 // :632
    if (projectRoot !== undefined) {                                   // :642
      handleApiRequest(projectRoot, req, res, apiDeps)                 // :643
        .then((handled) => {
          if (handled) return;
          viewer(req, res).catch(() => writeFallbackError(res));       // :646
```

**Host `/api` mount — an imperative dispatcher, NOT a route table.** `packages/api/src/host/api.ts:873`:

```ts
export async function handleApiRequest(
```

It is an ordered `if` list returning `Promise<boolean>` ("claimed / not claimed"):

```ts
  if (req.method === "POST" && pathname === "/api/ingest") {                       // :880
  if (req.method === "POST" && pathname === "/api/compile") {                      // :885
  if (await claimLintRoute(root, req, res, pathname, deps)) return true;           // :893
  if (isResolutionRequest(req, pathname)) {                                        // :896
  return handleRecoveryRoute(root, req, res, pathname, deps);                      // :901
```

**Viewer mount — registered path sets, but module-private.** `packages/wiki/src/viewer/server.ts:323` `const REGISTERED_EXACT_PATHS: ReadonlySet<string> = new Set([` (contains `INGEST_JOBS_PATH`), `:342` `const REGISTERED_PATH_PREFIXES: readonly string[] = [` (contains `INGEST_JOBS_PREFIX`), `:365` `function isRouteRegistered(...)`, dispatch at `:269-271`:

```ts
  if (isIngestJobsPath(parsedUrl.pathname)) {
    return await handleApiIngestJobs(res, parsedUrl, deps);
  }
```

**Is the table enumerable at test time? Split answer, and both halves are already proven by the repo.**

- **Not as an exported inventory.** Neither module exports one, and a test pins that limit: `packages/api/src/parity/flow-surface-http-direction.test.ts:239-252` asserts `expect(exportedInventories(wikiHostApi)).toEqual([])` and states at `:239` that "Exporting either inventory fails this test". So a drift test for the host surface must prove a path **by REQUEST** — start the listener and assert a non-404 — exactly as `flow-surface-parity.test.ts` does.
- **The KG Express app IS enumerable.** `flow-surface-http-direction.test.ts:153-160` walks `createApp().router.stack` with `collectLiveRoutes(stack, "", found, mounts)`; `packages/llmwiki-kg/ts/src/http-contract.ts:291` `export function resolveMethod(stack, path, method)` reports `kind === "full"` for an exact `(method, path)` match.
- **The machine-readable declaration that exists today** is the pair of flow registers: `packages/wiki/src/mcp/flow-surface.ts:322` `export const WIKI_FLOW_SURFACE: FlowSurfaceRegister = {` and `packages/llmwiki-kg/ts/src/mcp/flow-surface.ts:311` `export const KG_FLOW_SURFACE`. Each operation carries `http: { kind: "present", routes: [{ method, path }] }` — see `flow-surface.ts:390` for `GET /api/ingest/resolutions`. The parity suite compares those declarations against the real surface in both directions (`packages/api/src/parity/flow-surface-parity.test.ts:1-40`).

**Files a drift test would import:** `packages/api/src/host/server.ts` (`startHost`), `packages/api/src/host/api.js` (`handleApiRequest`, the exported claim function), `packages/wiki/src/viewer/api-ingest-jobs.ts` (`INGEST_JOBS_PATH` `:53`, `INGEST_JOBS_PREFIX` `:56`, both exported), `packages/api/src/host/api-resolutions.ts` (`isResolutionRequest` `:299`, `handleResolutionRequest` `:312` — exported; `RESOLUTIONS_PATH` `:52` is **not** exported), `packages/wiki/src/mcp/flow-surface.ts` and `packages/llmwiki-kg/ts/src/mcp/flow-surface.ts` (the declarations), `packages/llmwiki-kg/ts/src/http-contract.ts` (`resolveMethod`).

### 2. Per operation — exact literal, claim site, handler, and the validation that ACTUALLY exists

Path literals are quoted exactly as the code spells them. No path uses a `:param` name in the dispatcher: job and token segments are sliced out of the pathname by hand.

| # | Literal in code | Served as | Claimed at | Handler | Validation |
| --- | --- | --- | --- | --- | --- |
| 1 | `"/api/ingest"` | `POST /api/ingest` | `api.ts:880` | `handleIngest`, `api.ts:263` | hand-rolled |
| 2 | `"/api/compile"` | `POST /api/compile` | `api.ts:885` | `handleCompile`, `api.ts:494` | hand-rolled (query only) |
| 3 | `"/api/lint"` | `POST /api/lint` | `api.ts:586` (`claimLintRoute`) | `claimLintRoute`, `api.ts:585` | none (no body read) |
| 4 | `INGEST_JOBS_PATH` = `"/api/ingest/jobs"` (`api-ingest-jobs.ts:53`) | `GET /api/ingest/jobs` | viewer `server.ts:269-271`, registration `:323` | `handleApiIngestJobs`, `api-ingest-jobs.ts:220` | hand-rolled |
| 5 | `INGEST_JOBS_PREFIX` = `"/api/ingest/jobs/"` (`:56`) | `GET /api/ingest/jobs/:id` | viewer `server.ts:269-271`, prefix `:342` | `writeOneJob`, `api-ingest-jobs.ts:331` | hand-rolled |
| 6 | `JOB_PATH_PREFIX` = `"/api/ingest/jobs/"` (`api.ts:604`) | `DELETE /api/ingest/jobs/:jobId` | `api.ts:854`, `handleRecoveryRoute` `:847` | `handleJobDelete`, `api.ts:752` | hand-rolled |
| 7 | `JOB_PATH_PREFIX + RETRY_PATH_SUFFIX` (`api.ts:607` `"/retry"`) | `POST /api/ingest/jobs/:jobId/retry` | `api.ts:854`, `:858` | `handleJobRetry`, `api.ts:804` | hand-rolled |
| 8 | `RESOLUTIONS_PATH` = `"/api/ingest/resolutions"` (`api-resolutions.ts:52`) | `GET /api/ingest/resolutions` | `isResolutionRequest` `:300` | `handleList`, `api-resolutions.ts:198` | hand-rolled (query) |
| 9 | `${RESOLUTIONS_PATH}/${token}/${DECISIONS}` `:55` `["justify","reject"]` | `POST /api/ingest/resolutions/:token/justify` | `isResolutionRequest` `:301`, `decisionOf` `:173-184` | `handleDecision`, `api-resolutions.ts:271` | hand-rolled |
| 10 | same | `POST /api/ingest/resolutions/:token/reject` | same | `handleDecision`, `api-resolutions.ts:271` | hand-rolled |

**Is any of it validated by a Zod schema? NO — not one operation on the host `/api` surface.** `grep -rn "zod" packages/api/src` returns nothing; `api.ts` imports no schema library. What exists is a bounded JSON reader plus hand-rolled guards:

- Body reader: `api-resolutions.ts:89-109`, cap `MAX_BODY_BYTES = 1024 * 64` (`:49`), oversized → `{ ok: false, status: 413, message: "body exceeds 65536 bytes" }` (`:98`); empty body → `{ ok: true, value: undefined }` (`:103`); unparseable → `400 "body is not valid JSON"` (`:107`).
- `POST /api/ingest`: `api.ts:297` `const request = body.value as IngestRequest | undefined;` — a **cast, not a parse**; the only inspected member is `source`, guarded at `:299` `if (typeof source !== "string" || source.trim() === "")` → `400` `"body must be {\"source\": \"<url-or-path>\"}"` (`:300`). `compile`/`async` are compared to the literal `false`/`true` only (`:213`, `:271`). Request type at `api.ts:118` `interface IngestRequest {`.
- `stackId`: query wins over body — `api.ts:388-393` `function resolveRequestStack(...)` → `const fromQuery = new URL(req.url ?? "/", "http://localhost").searchParams.get("stackId"); return fromQuery ?? request?.stackId;`. Shape checked by `stackIdProblem` (`@repo/foundation`), then the tri-state Stack lookup `stackRefusalFor` (`api.ts:361`).
- `POST /api/compile` and `POST /api/lint`: no body at all; only `?stackId=` via `queryStackOf` (`api.ts:541`).
- Jobs reads: `jobRequest` (`api-ingest-jobs.ts:309-318`) — `stackIdProblem` on the query, `decodeURIComponent(remainder)` for the id (`:316`).
- Job recovery: `jobIdFromPath` (`api.ts:623-628`) — `if (raw === "" || raw.includes("/") || raw.includes("%")) return undefined;` (so a `%`-escaped id is **not** this mount's request, while the viewer's read decodes it).
- Resolutions decision body: `motiveOf` (`api-resolutions.ts:160-165`) — non-object/array body or non-blank-string `motive` → `undefined` → `400` `'body must be {"motive": "<why this decision>"}'` (`:246`). Token grammar checked **before** the body is read: `TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/` (`:61`), gate at `:277`.

**Where Zod actually lives on this flow:** the KG Express surface. `packages/llmwiki-kg/ts/src/routes/classification-log/router.ts:114` `const PruneQuery = z.object({ ... })`; `packages/llmwiki-kg/ts/src/errors.ts:44-46` re-exports `pydanticString/Int/Float/Boolean/Dict` built on Zod (`pydantic/primitives.ts`); the MCP tools declare Zod input schemas (`packages/wiki/src/mcp/job-tools.ts`, `resolution-tools.ts`, `packages/llmwiki-kg/ts/src/mcp/kg-maintenance.ts`). **None of those are on the documented host surface.**

### 3. Response shapes — authored as a validator, or only as a type/literal?

**Only as TypeScript types and object literals. There is no response validator on the host `/api` surface.**

| Operation | Written by | Authored as |
| --- | --- | --- |
| ingest sync | `writeJson(res, 200, { ...ingested, compiled, compileBusy: compiled.busy === true })` `api.ts:442` | literal + `IngestResult` type (`@repo/wiki/utils-types`) |
| ingest async | `writeJson(res, 202, accepted)` `api.ts:240`, `accepted: IngestJobAccepted` (`api.ts:233-239`) | literal; type `types.ts:326-332` |
| compile | `writeJson(res, 200, { ...result, dimensions: compileReportOf(result) })` `api.ts:522` | literal |
| lint | `writeJson(res, 200, await lint(root, buildIngestEnv(named.value)))` `api.ts:591` | `LintSummary`, `packages/wiki/src/linter/types.ts:75-89` |
| jobs list | `writeJson(res, 200, { jobs: await collectionJobs(reads) })` `api-ingest-jobs.ts:268` | literal holding `readonly unknown[]` |
| one job | `writeJson(res, 200, withStatusReason(job, reads.status))` `api-ingest-jobs.ts:343` | literal |
| delete | `writeJson(res, 200, { deleted: true, jobId })` `api.ts:778` | literal |
| resolutions list | `writeJson(res, 200, { pending: await listPendingResolutionsForStack(root, stackId) })` `api-resolutions.ts:209` | literal; `PendingResolutionView[]` |
| justify/reject | `writeJson(res, 200, { outcome: …, ...outcome })` `api-resolutions.ts:253` | literal; `JustifyOutcome`/`RejectOutcome` |

The spec must therefore not claim validation on responses; it can only claim the shape the type/literal produces.

### 4. Job lifecycle (S7)

`packages/wiki/src/services/ingest/jobs/types.ts:75-80`:

```ts
export type IngestStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "unchanged"
  | "failed";
```

`:90-97`:

```ts
export type IngestStage =
  | "detecting"
  | "fetching"
  | "extracting"
  | "preparing"
  | "committing"
  | "projecting"
  | "journaling";
```

`:100-106`:

```ts
export type CompileStatus =
  | "skipped"
  | "busy"
  | "queued"
  | "running"
  | "succeeded"
  | "failed";
```

`:116-121`:

```ts
export type CompileStage =
  | "detect_changes"
  | "extraction"
  | "page_generation"
  | "finalize"
  | "embeddings";
```

**Terminality is one predicate, not a per-status claim** — `packages/wiki/src/services/ingest/jobs/registry.ts:59` `const SETTLED_INGEST = new Set(["succeeded", "unchanged", "failed"]);` and `:74-77`:

```ts
export function isSettled(job: IngestJob): boolean {
  if (!SETTLED_INGEST.has(job.ingest.status)) return false;
```

The job is settled when the ingest status is terminal **and** the compile status is one of `skipped | succeeded | failed | busy` (same function, `:78-81`). `busy` is settled-but-retryable and never transitions onward; `unchanged` is a distinct terminal state, not success (`types.ts:32-37`).

**Creation and transitions.** `POST /api/ingest` with `"async": true` → `acceptAsyncIngest` (`api.ts:206`), `const job = registry.create(source, new Date(), stackId);` (`:232`), `202` at `:240`, work detached `void runIngestJob({...})` at `:244`. Every later transition is a `patchIngest`/`patchCompile` on the registry, mirrored to storage by `saveIngestJob`.

**The job store is a DB table, not memory** — `packages/wiki/src/dimensions/wiki/migration_wiki_jobs.sql:34-54`:

```sql
create table if not exists wiki.ingest_job (
    stack_id uuid not null references stacks(id) on delete cascade,
    job_id text not null,
    source text not null,
    ingest_status text not null,
    compile_status text not null,
    payload jsonb not null,
    created_at timestamptz not null,
    updated_at timestamptz not null,
```

written by `packages/wiki/src/services/ingest/jobs/job-store.ts:97-115` (`insert into wiki.ingest_job (stack_id, job_id, source, ingest_status, compile_status, payload, created_at, updated_at)` … `where ingest_job.updated_at <= excluded.updated_at`). Row-level security at `migration_wiki_jobs.sql:67-68`. A host with **no** database keeps jobs in process memory only and recovery answers `503 jobs_unavailable` (`api.ts:661`, `NO_STORE_MESSAGE` at `:641`).

**How failure is reported, verbatim** — `types.ts:161-176`:

```ts
export interface IngestDimensionState {
  readonly status: IngestStatus;
  readonly stage?: IngestStage;
  readonly startedAt?: string;
  readonly endedAt?: string;
  readonly attempts: readonly AttemptRecord[];
  readonly message?: string;
  readonly error?: string;
}
```

and `types.ts:179-220` for the compile half (`status`, `stage`, `startedAt`, `endedAt`, `progress: JobProgress | null`, `detail?`, `message?`, `error?`, `retryable?`). `IngestJob` (`types.ts:236-302`) adds `id`, `source`, `createdAt`, `updatedAt`, `dimensions?`, `statusReason?` (`{reason, kind: "observed" | "derived"}`, `:313-318`), `stalledSince?`, `abandonedAt?`. `IngestJobAccepted` (`:326-332`) is the 202 body: `jobId`, `status`, `stage`, `ingest`, `compile`.

### 5. Linter inside the job (S8) — counts in the response, never a finding

**`wiki` contributes findings to the ingest and still cannot block.** Measured: `wiki` contributes
dimension-stamped findings through the threat classifier (`CLASSIFIER_DIMENSION`,
`packages/wiki/src/dimensions/blocking-eligibility.ts:60`), it has no linter of its own, and
`BLOCKING_DIMENSIONS` is `["kg"]` (`dimensions/blocking-eligibility.ts:40`) — so a wiki `HIGH`
reaches the fold, is counted, and the run still commits. Two claims that used to stand here are now
false: `grep -rn "lint" packages/wiki/src/services/ingest/jobs/run.ts` no longer answers **0 matches**
(that file reduces the job-level lint record, `lintStateFor`, `run.ts:566-588`), and the doc comment
this section used to cite at `coordinator.ts:147-151` no longer exists. The rule it stated survives at
`packages/wiki/src/dimensions/coordinator.ts:200-216`: the wiki dimension reports this document's lint
from its own `commit`, after its compile (`:200-204`), and the report is REPORT-ONLY (`:206-216`):

```
   * REPORT-ONLY, and that is the human's rule rather than a present gap: a classifier is the wiki
   * linter's output, so what it returns is wiki-origin ({@link CLASSIFIER_DIMENSION}), and a
   * wiki-origin finding is reported and can never form a blocking verdict. A `HIGH` it declares
   * therefore reaches the fold, is counted in the observation the run carries out
   * ({@link IngestLintObservation}), and the run still commits.
   *
   * No production wiki rule declares `HIGH` today (the threat axis reads `LOW` at every severity,
   * because a deterministic finding asks nobody), so what a classifier returns proceeds; the
   * fixtures in `test/lint-threat-blocking.test.ts` are the suppliers that declare one, which is how
   * the report-only rule is observable at all. An absent field means `[]`, and an empty report adds
   * nothing to the fold.
```

What the linter *does* produce, when something calls it — `packages/wiki/src/linter/types.ts:34-73`:

```ts
export interface LintResult {
  rule: string;
  severity: "error" | "warning" | "info";
  file: string;
  message: string;
  line?: number;
  entityType?: string;
  readonly threat?: Threat;
  readonly contradiction?: Contradiction;
}
```

Severity values: `"error" | "warning" | "info"` (`:36`). Threat values: `packages/foundation/src/lint-threat.ts:63` `export type Threat = "HIGH" | "MEDIUM" | "LOW";`. Default mapping `info -> LOW`, `warning -> MEDIUM`, `error -> MEDIUM` (`lint-threat.ts:89-97`) — so no shipped rule reaches `HIGH`.

Blocking rule — `packages/foundation/src/lint-verdict.ts:116-120`:

```ts
export const lintVerdict = <T extends ThreatBearing>(findings: readonly T[]): LintVerdict<T> => {
  const [cause, ...rest] = findings.filter((finding) => threatOf(finding) === "HIGH");
  if (cause === undefined) return { decision: "proceed", causes: [] };
  return { decision: "review", causes: [cause, ...rest] };
};
```

**The S8 gap, narrowed to findings:** the job response is `IngestDimensionState` + `CompileDimensionState` (`types.ts:161-220`) + `IngestJob` (`:388-467`), quoted in full in §4 above. No field of any of them carries a lint **finding** — no `rule` string, no `message`, no `file`/`line`, no per-rule count — and `LintResult`, `LintSummary` and `LintVerdict` appear **nowhere** in `types.ts`. What the response does carry is **counts**: `IngestJob.lint?: JobLintState` (`types.ts:411`) = `verdict`, `findingsByThreat`, `findingCount`, `blocked`, plus the additive optional `byDimension` and `unstampedCount`. **The finding is NOT PRESENT; the counts are.** The spec must model the counts and must not model a finding field. Outside a job, `POST /api/lint` (`api.ts:585-595`) is a separate request, not a job field.

### 6. Pending resolutions (S9)

List / justify / reject as in §2 rows 8-10. Shared status table `api-resolutions.ts:70-77`:

```ts
const REFUSAL_HTTP: Record<ResolutionRefusalReason, number> = {
  "malformed-token": 400,
  "missing-motive": 400,
  "unresolvable-record": 404,
  expired: 409,
  "not-pending": 409,
  "missing-fingerprint": 409,
};
```

Stored record — `packages/wiki/src/services/resolution/types.ts:65-105`:

```ts
export interface PendingResolution {
  readonly token: string;
  readonly stackId: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly status: PendingResolutionStatus;
  readonly resolutionKeys: readonly string[];
  readonly evidenceFingerprints: readonly string[];
  readonly findingIds: readonly string[];
  readonly remediation: readonly FindingRemediation[];
  readonly artifact: StoredWikiWrite;
}
```

with `PendingResolutionStatus = "pending" | "resolved" | "rejected" | "expired";` (`:44`).

The listing strips the artifact — `PendingResolutionView` `resolution-actions.ts:192-207` (`token`, `stackId`, `createdAt`, `expiresAt`, `resolutionKeys`, `findingIds`, `remediation`), built by `viewOf` and filtered to `status === "pending"` and unexpired in `listPendingResolutionsForStack` (`:484-497`).

Per-finding remediation — `packages/wiki/src/linter/remediation.ts:65-73`:

```ts
export interface FindingRemediation {
  /** The stamped finding identity (`wf:`) this text is about. */
  readonly findingId: string;
  /** The defect this rule detected in THIS finding's document. */
  readonly whatIsWrong: string;
  /** The edit to that document which would clear the finding. */
  readonly whatMustChange: string;
}
```

Success bodies: `{"outcome":"justified", token, stackId, artifactPath, writeStatus, accepted[], findingIds[]}` (`JustifyOutcome`, `resolution-actions.ts:154-167`, spread at `api-resolutions.ts:253`) and `{"outcome":"rejected", token, stackId, resolutionKeys[], findingIds[], remediation[], nextStep}` (`RejectOutcome`, `:170-185`; `nextStep` constant at `:105-107`).

### 7. The 409 body, and its reachability

`packages/api/src/host/api-resolutions.ts:117-125`, verbatim:

```ts
function writeBlockedByThreat(res: ServerResponse, error: IngestBlockedByThreat): void {
  writeJson(res, 409, {
    code: "ingest_blocked_by_threat",
    message: error.message,
    // `null`, never omitted: a client that read a missing field as "approved" would believe an
    // unpublished document had been published.
    pending: error.pending ?? null,
  });
}
```

`pending`'s type — `packages/wiki/src/dimensions/review-hold.ts:176-177`:

```ts
export type ReviewHoldPending = Pick<ReviewHold, "resolutionKeys" | "remediation"> &
  Pick<ReviewHoldResult, "token">;
```

built at `packages/wiki/src/dimensions/coordinator.ts:641-646` (`{ token: held.token, resolutionKeys: hold.resolutionKeys, remediation: hold.remediation }`), thrown by `blockOnVerdict` (`:616-647`). The message constant is `packages/wiki/src/dimensions/coordinator.ts:254-255`:

```ts
export const INGEST_BLOCKED_BY_THREAT_MESSAGE =
  "ingest blocked: a high threat requires human review";
```

**How a client reads it:** the pending id is `pending.token` — pass it verbatim as the `:token` segment of `/api/ingest/resolutions/:token/justify|reject`; the per-finding remediation is `pending.remediation[]`, each `{findingId, whatIsWrong, whatMustChange}`. `pending` may be `null`, and the 409 is real in that case too.

**Reachability evidence.** The call site is `packages/wiki/src/dimensions/coordinator.ts:777`, verbatim:

```ts
    findings = options.classifyThreats?.(input) ?? [];
```

The assignment's `coordinator.ts:777` is **correct**. The declaration and its justification are `:161` (`readonly classifyThreats?: (input: DimensionInput) => readonly LintResult[];`) and `:147-151` (quoted in §5).

**Who supplies `classifyThreats`:** only tests, plus one pass-through seam that forwards an option nobody sets.

- `test/lint-threat-blocking.test.ts:195`, `:218`, `:235` — a fixture rule declares the `HIGH` threat; `:286-289` builds the options.
- `packages/wiki/src/services/resolution/resolution-hold.test.ts:350`, `packages/wiki/src/services/resolution/suppression.test.ts:195`, `packages/wiki/src/dimensions/review-hold.test.ts:211`, `:312`, `:323`, `:339`, `:410`, `:422`, `:439`.
- `packages/wiki/src/services/ingest/service.ts:569-571` **forwards** `runOptions.classifyThreats` to the coordinator — a seam, not a supplier.

No production call site passes a classifier: `ingestSource` (used by `POST /api/ingest`) and `runIngestJob` both call the service without `runOptions`. **No production rule emits `HIGH` either** — `HIGH` is reachable only by an explicit `threat` declaration (`lint-threat.ts:41-44`, `:115-116`), and `threatOf` is the one place the default is filled. So the `409` refusal cannot fire in production today; it is proven only by fixtures. S3's caveat, restated: a client must implement it and must not expect it.

### 8. Error shapes as they ACTUALLY are — the S5 conflict

**The pydantic-shaped `422` is NOT PRESENT anywhere on the host `/api` surface.** `grep -rn "422\|pydantic" packages/api/src packages/wiki/src/viewer` → **0 matches**. The host envelope is `packages/wiki/src/viewer/respond.ts:28-35`:

```ts
export function writeJsonError(
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
): void {
  writeJson(res, status, { error: { code, message } });
}
```

So on `/api` every route-written error is `{"error":{"code":"…","message":"…"}}`, and a client branches on `error.code`. There is **no `detail` array** and no `loc`/`msg`/`type`/`input` members on this surface.

**The pydantic `422` DOES exist in the repo — on the KG Express surface.** `packages/llmwiki-kg/ts/src/routes/ingest/response.ts:15-20`:

```ts
export function sendValidationFailure(
  res: Response,
  detail: ValidationFailure["body"]["detail"],
): void {
  res.status(422).json({ detail });
}
```

Callers: `packages/llmwiki-kg/ts/src/routes/ingest/request.ts:35`, `:44`, `:193`; `routes/ingest/compile.ts`; `routes/reclassify/router.ts:113`; `routes/classification-log/router.ts:264`. Mapper: `packages/llmwiki-kg/ts/src/errors.ts:51` `export { toFastApiValidationError } from "./pydantic/mapper.js";`, which turns a `ZodError` into the FastAPI body (`pydantic/wire.ts` `PydanticErrorDetail`). This is the one place the two explorers were most wrong (§11.3).

**`500` with its body** — `api-resolutions.ts:146-147`:

```ts
  const message = error instanceof Error ? error.message : String(error);
  writeJsonError(res, 500, "internal_error", message);
```

Lock contention is `409 busy` instead (`:138-140`).

**`500` with the empty-body fallback** — `packages/api/src/host/server.ts:699-702`:

```ts
function writeFallbackError(res: ServerResponse): void {
  if (!res.headersSent) res.statusCode = 500;
  res.end();
}
```

Reached from `:621`, `:623`, `:629`, `:646`, `:648`, `:651` — including every path through the viewer (`:646`) and the mutation mount (`:648`). **Zero bytes on the wire, no `Content-Type`, no `error.code`:** a fatal, opaque answer.

**`404`** — `packages/api/src/host/api.ts:816`:

```ts
      writeJsonError(res, 404, "job_not_found", `No ingest job '${jobId}' for this Stack.`);
```

and the viewer's read: `api-ingest-jobs.ts:333` (`"no ingest job ''"` for an empty id), `:340` (`` `no ingest job '${jobId}'` ``). Other `404`s on this surface are the Stack refusals `unknown_stack` / `stack_inactive` (`packages/wiki/src/viewer/respond.ts:86`, `:90`) and `409 stack_unnamed` (`:64`), `503 stack_lookup_failed` (`:107`). Note the two job-404 messages differ in wording between the two mounts — the spec must not pick one for both.

### 9. `maintenance` prune on BOTH transports

**HTTP — `POST /stacks/:stackId/classification-log/prune`**, registered `packages/llmwiki-kg/ts/src/routes/classification-log/router.ts:261`:

```ts
  router.post("/stacks/:stackId/classification-log/prune", createClassificationLogPruneHandler(deps));
```

Request fields, Zod-validated at `:114-124`:

```ts
const PruneQuery = z.object({
  retentionDays: z
    .coerce.number()
    .int()
    .min(1)
    .max(MAX_CLASSIFICATION_FAILURE_RETENTION_DAYS)
    .optional(),
  confirm: z.enum(CONFIRM_VALUES).optional(),
});
```

`CONFIRM_VALUES = ["true", "false"] as const` (`:106`); defaults applied at `:166` (`retentionDays: query.data.retentionDays ?? DEFAULT_CLASSIFICATION_FAILURE_RETENTION_DAYS`, `confirm: query.data.confirm === "true"`). Auth: router-level `X-API-Key` (`:260`). Body (no request body — query only): success `200` with exactly five keys `{dryRun, retentionDays, cutoff, matchedCount, deletedCount}` (`responseBody`, `:202-211`; sent at `:233`). Errors: `422` (pydantic `detail`), `401`, `500` (`IngestWiringError`); the file states at `:70` "There is no `404`: this is a bounded operation over a set, not a lookup".

**Dry-run default, both transports — one rule, in the storage layer** — `packages/llmwiki-kg/ts/src/routes/classification-log/prune.ts:272`:

```ts
  const dryRun = request.confirm !== true;
```

so destruction requires `confirm === true` literally, and anything else is a dry run.

**MCP — `kg_maintenance`**, `packages/llmwiki-kg/ts/src/mcp/kg-maintenance.ts`: `:86` `export const MAINTENANCE_MODES = ["reclassify", "prune", "synthesize"] as const;`, `:122-124` `function confirmed(args) { return args["confirm"] === true; }`, `:108-111` refuses a non-boolean `confirm` by name (`"Error: 'confirm' must be a boolean."`), and the mode table at `:20-23` maps `prune` to `pruneClassificationFailures(run, request)` — **the same core function the HTTP route calls**, which is what makes "dry-run by default on both transports" one rule rather than two.

### 10. `contradiction_cases` and `page_override`

**`contradiction_cases`: the TABLE is implemented; no transport serves the operation.**

- Table: `packages/llmwiki-kg/db/schema.sql:760` `create table if not exists contradiction_cases (`; migration `packages/llmwiki-kg/db/migration_contradiction_registry.sql:84`.
- Storage code: `packages/llmwiki-kg/ts/src/core/registry/case-store.ts:86` `insert into contradiction_cases`, `case-rows.ts:195-199` (select) and `:284` (`update contradiction_cases set state = …`), with six validated states (`case-rows.ts:122`).
- Transport: **none.** `packages/wiki/src/mcp/flow-surface.ts:456` is the `page_override` entry; the `contradiction_cases` entry carries `http: { kind: "absent", reason: NO_CONTRADICTION_CASE_TRANSPORT }` and the same for `mcp`, with the reason string at `:260-267` ("the persisted case rows have no route and no tool"). The parity guard hardcodes the closed set at `packages/api/src/parity/flow-surface-parity.test.ts:132`: `const NOT_IMPLEMENTED_ANYWHERE = new Set<string>(["contradiction_cases", "page_override"]);`.
- **Verdict: DECLARED-ONLY as a flow operation** (storage implemented, no route, no tool). A client cannot reach a case; it can only see the lint finding that would create one.

**`page_override`: DECLARED-ONLY, no store at all.** Declared in the operation union at `packages/wiki/src/mcp/flow-surface.ts:82` and `packages/llmwiki-kg/ts/src/mcp/flow-surface.ts:81`; entry at `wiki/…/flow-surface.ts:456` with `reachableToday: false` and `reason: NO_PAGE_OVERRIDE_STORE` (`:273-279`: "Page overrides are unwritten … no PUT or PATCH route exists on any transport of either dimension"). `grep -rn "page_override" packages/api/src/host/mcp-union.ts` → **NOT FOUND** (that file does not mention it; the explorer's `mcp-union.ts:75` is wrong).

### 11. Agreement with the prose contract (`docs/ingest-api-contract.md`)

I compared §2 (surface decision), §3.1-§3.4 (counts), §4 (endpoint index), §5.1-§5.9 (per-endpoint contracts), §7 (adjacent routes), §8 (threat tiers), §9 (job model) and §10 (gaps) against the code at `1e46a0d2`.

#### 11.1 The doc records its own measurement head — and it is not ours

`docs/ingest-api-contract.md:18`: "Commit | `ad8013c0e9c6d3022853d505f9986b92ff5701c0`". `git merge-base --is-ancestor ad8013c0 HEAD` succeeds, so the doc is an ancestor-state description: it is **behind** the code by design, and it warns so at `:30-32`.

#### 11.2 Where the code disagrees with the doc

1. **`POST /api/lint` is missing entirely.** `grep -n "api/lint" docs/ingest-api-contract.md` → **0 matches**. The code claims and answers it at `packages/api/src/host/api.ts:585-595` (`claimLintRoute`), dispatched at `:893`. Consequence: the doc's host count is **9** (`:323`, `:411`) where HEAD serves **10**, and §3.3's totals (`:413` `11`, `:415` `12` ingest-capable paths) are each one short. Cause: commit `76cd94a2` "feat(host): expose the wiki linter over the HTTP API" is **after** `ad8013c0` (`git merge-base --is-ancestor ad8013c0 76cd94a2` succeeds). The doc's own derivation greps (`:326` `grep -rn '"/api/ingest\|"/api/compile'`, `:348` `grep -rn '"/api/.*\(job\|resolution\|threat\)'`) could not have matched `pathname !== "/api/lint"` even if it had been present — so this is a method gap, not only a stale snapshot.
2. **§4's handler anchors for the two recovery routes are stale by +62 lines.** Doc rows 5 and 6 (`:466-467`) cite `handleJobDelete, packages/api/src/host/api.ts:690` and `handleJobRetry, …:742`; HEAD has `handleJobDelete` at `api.ts:752` and `handleJobRetry` at `api.ts:804`. Rows 1 and 2 (`:462-463`) cite `:261` and `:492`; HEAD has `:263` and `:494`.
3. **§3.1's dispatch anchors are stale.** `:328` cites `api.ts:542` (`JOB_PATH_PREFIX`); HEAD has `:604`. `:338` cites `api.ts:545` (`RETRY_PATH_SUFFIX = "/retry"`) and the method switch at `api.ts:792-797`; HEAD has `:607` and `:854-858`. `:329-330` cite `api.ts:818` and `:823` for the two dispatch branches, and §2.1 repeats them at `:129-130`; HEAD has `:880` and `:885`.
4. **Viewer registration anchors are off by 8 and 1.** `:341` and §9.3 (`:1397`) cite `REGISTERED_EXACT_PATHS` at `server.ts:331`; HEAD has `:323`. `:341` cites the prefix registration at `server.ts:343`; HEAD has `:342`. (The `server.ts:269-271` dispatch citation at `:341` and `:1397` is still exact.)
5. **The drift is not a single uniform offset.** §5.2 (`:703`) cites `api.ts:522-525` for the compile `409 busy`; HEAD has it at `:515` — off by **−7** while the neighbours documented at `:328` are off by **+62**. Every line citation in §2.1, §3, §4, §5.1 and §9 must be re-verified individually; the doc cannot be trusted as a line map, only as a shape map.
6. **§5.1's small anchors are off by 2-4:** `readIngestRequest` cited at `api.ts:286-312` (`:524`) is at `:288-320`; the `source` guard cited at `:295-300` (`:539`) and the cast `api.ts:295` (`:546`) are at `:297-301` and `:297`; the `IngestRequest` interface cited at `:115-137` (`:525`) is at `:118-142`; the `writeFallbackError` citation `server.ts:698-702` (`:500`, `:705`, `:756`, `:773`) is `:699-702`.

**Everything else I compared agrees with the code**, including: the two-surface decision and `GRAPH_PATH_PREFIXES` re-serving (§2), the 12th path `/mcp` (§3.4), the per-endpoint request fields and hand-rolled validation (§5.1, §5.7-§5.9), the `409` body and `ReviewHoldPending` (§5.9.1 — byte-identical to `api-resolutions.ts:117-125` and `review-hold.ts:176-177`), `OntologyError` not being special-cased (§5.9.2 vs `api-resolutions.ts:137-148`), the adjacent-route table including prune at `router.ts:261` (§7), the threat and verdict unions (§8.1-§8.2), the `409`-unreachable caveat (§8.4), and the whole job model incl. `isSettled`, `dimensions[]` and `statusReason` (§9.3). **Its line citations inside `api-resolutions.ts`, `resolution-actions.ts`, `respond.ts` and `api-ingest-jobs.ts` are still exact.**

#### 11.3 Explorer claims I found FALSE (the reports are hypotheses, not evidence)

Both reports are attached as `result:explore-routes-schemas#1` and `result:explore-job-lifecycle#1`.

| Explorer claim | Reality |
| --- | --- |
| Seven routes "claimed at `api.ts:847`, `api-resolutions.ts:847`, `api.rs:847`" | `api-resolutions.ts` has **324 lines** (`wc -l`); `api.rs` does not exist (`find`); the host claim sites are `api.ts:880`, `:885`, `:893`, `:896`, `:901` and viewer `server.ts:269-271`. `/847` on `api.ts` is a line inside `handleRecoveryRoute`'s doc comment. |
| "`handleIngest` at `api.ts:261`" | `api.ts:263`. |
| "`handleCompile` at `api.ts:492`" | `api.ts:494`. |
| "`handleJobDelete` at `api.ts:690` / `handleJobRetry` at `api.ts:742`" | `api.ts:752` / `:804`. (Copied from the prose contract's stale §4, not read from the code.) |
| "`GET /api/ingest/jobs` claimed at `packages/wiki/src/viewer/server.ts:847`" | `packages/wiki/src/viewer/server.ts` has **643 lines**; the claim is `:269-271`, registrations `:323`/`:342`. |
| "KG ingest routes at `ingest/router.ts:285-308` and `:310-335`" | `packages/llmwiki-kg/ts/src/routes/ingest/router.ts:185` and `:189`. |
| "prune at `classification-log/router.ts:204-236`, `:294`, `:847`" | Registered at `:261`; handler `createClassificationLogPruneHandler` at `:218`; `:847` does not exist in the file. |
| "**Zod: NOT FOUND** — no Zod anywhere on this surface" | Half right, wholly misleading. Zod is **absent from the host `/api` surface** (true and important) but **present** on the KG surface (`classification-log/router.ts:114`, `errors.ts:44-46` + `pydantic/primitives.ts`) and in the MCP tool declarations. Saying "NOT FOUND" hides the only Zod that exists. |
| "`IngestRequest` uses a hand-rolled `readIngestRequest` at `api-resolutions.ts:87-95`" | `readIngestRequest` is in **`api.ts:288`**; `api-resolutions.ts:89-109` is `readJsonBody`. |
| "`motivation` is defined by `motiveOf` at `api-resolutions.ts:158-168`" | Field is `motive`, not `motivation`; `motiveOf` is `:160-165`, body refusal `:246`. |
| "`IngestResult` interface at `api.ts:150-152`" | Imported from `@repo/wiki/utils-types` (`api.ts:93`); no such declaration in `api.ts`. |
| "`IngestStatus` at `types.ts:71` / `CompileStatus` at `:82`" | `types.ts:75-80` / `:100-106`. |
| "job store SQL at `job-store.ts:17-46` with `on conflict` at `:18`" | Header comment there; `saveIngestJob` is `:91-117`, SQL `:97-115`, `on conflict` `:106`. |
| "`409` body at `api-resolutions.ts:32-42`" | `:117-125`. |
| "`404` at `api.ts:816-819`" | The retry route's 404 is `api.ts:816` (one line); the delete route's is table-driven (`DELETE_REFUSAL_HTTP`, `:610-614`). |
| "empty-body 500 at `server.ts:700-703`" | `:699-702`. |
| "`JustifyRequest` is a Zod schema (`resolution-actions.ts:75-80`)" | A plain `interface` at `resolution-actions.ts:210-220`. |
| "`PendingResolution` at `resolution-actions.ts:300-324`" | `resolution/types.ts:65-105`. |
| "`FindingRemediation` at `resolution-actions.ts:17-24`, from `linter/remediation.ts:17-30`" | `linter/remediation.ts:65-73`; `resolution/types.ts:55` re-exports it. |
| "`contradiction_cases` schema at `db/schema.sql:760-782` and 'states detected → review → resolved…'" | Table at `schema.sql:760` is right; the **state vocabulary is the case store's six validated states** (`case-rows.ts:122`), and the flow operation has **no transport**. Reporting it as a schema with transitions overstates implementation. |
| "`page_override` declared at `mcp-union.ts:75`" | `grep` on `mcp-union.ts` → **NOT FOUND**. Declared at `wiki/mcp/flow-surface.ts:82`/`:456` and `kg/mcp/flow-surface.ts:81`/`:487`. |
| "`NOT_IMPLEMENTED_ANYWHERE` at `flow-surface-parity.test.ts:131`" | `:132`. |
| "the fixture rule that produces `HIGH` lives at `coordinator.ts:1191-1262`, asserted at `:1205`" | `coordinator.ts` has **808 lines**. The fixture is `test/lint-threat-blocking.test.ts:195-289`. |
| "`maintenance` prune dry-run is `wiki/src/services/ingest/jobs/run.ts:139-144`" | That is the **ingest** dry-run (`config.dryRun`), unrelated to prune. The prune rule is `classification-log/prune.ts:272`; the MCP twin is `kg-maintenance.ts:122-124`. |
| "`writeJsonError` returns `{error: {code, message}}`" — correct; "therefore the repo does not emit a pydantic 422 at all" | The envelope is right; the conclusion is **false**. `sendValidationFailure` (`routes/ingest/response.ts:15-20`) emits `{"detail":[…]}` on the KG surface. |
| "`classifyThreats` documented at `coordinator.ts:135-161`" | Declaration `:161`; the caveat prose `:147-151`; the use `:777`. The range is not wrong so much as unpinned; `:777` is the line that matters and it **is** correct in the assignment. |

### 12. The Manager's requirement change (S10-S15) — five claims measured

The Manager states the flow as "ingest → compile → lint → if HIGH block → ask → justify persists, or correct means back to the start". Each claim below is theirs, not a fact; each is answered against the file.

**(a) Does any job/ingest RESPONSE carry the compiled artifact before the decision? NOT CARRIED.**

- The async job response is `IngestJob` (`packages/wiki/src/services/ingest/jobs/types.ts:236-302`): `id`, `source`, `createdAt`, `updatedAt`, `ingest`, `compile`, and the optional `dimensions`, `statusReason`, `stalledSince`, `abandonedAt`. No pages, no findings, no preview, no diff.
- The compile half carries COUNTS, never content — `CompileDimensionState` (`types.ts:179-220`) has `progress: JobProgress | null` and `readonly detail?: CompileDetail` (`types.ts:228-233`, i.e. `{chunks?, requests?}`).
- The 409 carries remediation TEXT, not the artifact — `pending` is `ReviewHoldPending` = `Pick<ReviewHold, "resolutionKeys" | "remediation"> & Pick<ReviewHoldResult, "token">` (`packages/wiki/src/dimensions/review-hold.ts:176-177`), whose `remediation[]` is `{findingId, whatIsWrong, whatMustChange}`.
- The artifact EXISTS before the decision but is persisted, not carried: `readonly artifact: StoredWikiWrite;` (`packages/wiki/src/services/resolution/types.ts:103-104`), and the listing deliberately strips it (`PendingResolutionView`, `resolution-actions.ts:192-207`). An artifact path reaches a client only AFTER the commit (`JustifyOutcome.artifactPath`, `resolution-actions.ts:154-167`); the KG compile answers `res.status(200).json(compiled.committed)` (`packages/llmwiki-kg/ts/src/routes/ingest/compile.ts:606`) — after the write.
- Reachable before the decision, honestly: the extraction PLAN (`if (sendPlanOrRefusal(res, read.chunks.length, request.dryRun, …))`, `compile.ts:591`) and the findings themselves via `POST /api/lint` (`packages/api/src/host/api.ts:591`). Neither is the compiled artifact.

**(b) The real order. Two different orders, and they disagree.**

- KG — the gate runs BEFORE the first write and before the provider: `const verdict = await readBoundVerdict(run, readFindings, params.stackId);` (`packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts:295`), `refuseUnlessClear(verdict, …)` (`:296`), `extractAndSynthesize` (`:299`), `prepareIngest` — the first write — (`:302`), commit last. The file says why at `:291-294`: "a refusal after `prepareIngest` would leave committed graph rows behind while telling the caller the ingest did not complete".
- Wiki — the lint runs BETWEEN preparation and commit: `await prepareEveryDimension(runs, input);` (`packages/wiki/src/dimensions/coordinator.ts:770`), `findings = options.classifyThreats?.(input) ?? [];` (`:777`), `lintVerdict` (`:789`), `blockOnVerdict` (`:796`), `commitOrReport` (`:799`).
- So the human's mental model ("compile, then lint") is the WIKI dimension's order, not the KG's. A client may rely on "nothing is committed when you get a refusal" on both; it may NOT rely on "the lint ran after the compiled output existed" on the KG.

**(c) Nothing written before a refusal. The phrase "database fingerprint" is NOT FOUND; the code's own proof is a transaction boundary.**

- `grep -rn "database fingerprint"` over `packages/` → no match. The only fingerprint in this flow is `evidenceFingerprint` (`ev1:`), which describes an evidence set, not database state (`packages/wiki/src/dimensions/review-hold.ts`, `packages/wiki/src/services/resolution/types.ts:86-98`).
- The wiki proof: no transaction is opened before the verdict — `coordinator.ts:790-795` ("No transaction is opened, so there is nothing for Postgres to undo either"), and `blockOnVerdict` discards what `prepare` allocated before it throws (`coordinator.ts:628-632`).
- The KG proof: the gate is the first statement of `compileChunks` (`compile-chunks.ts:295-296`), above `extractAndSynthesize` (`:299`) and `prepareIngest` (`:302`).

**(d) Persistence on both transports. Present on both; the sibling claim is code-level only.**

- Wiki: `commitHeldWikiArtifact` (`resolution-actions.ts:410`), one `acceptKey` per resolution key (`:418`), then `markPendingResolutionStatus(root, record.token, "resolved")` (`:420`). The stored acceptance is `AcceptanceRecord` — `{resolutionKey, stackId, motive, acceptedAt, evidenceFingerprint}` (`packages/wiki/src/services/resolution/types.ts:121-139`) — written by `recordAcceptance` (`acceptance-store.ts:124-132`), which upserts by key (`upsertRecord`, `:247`).
- KG: `accept_finding` → `acceptFinding` (`packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:599`), stored as `kg_finding_acceptances (stack_id, finding_id, rule)` and consulted by the compile gate (`verdict-gate.ts:14`, `:200`).
- "The finding is gone while its siblings of the same rule remain": the mechanism is per-key, not per-rule — `resolutionKeyOf` returns the per-finding `wf:` id for anything that is not a contradiction (`review-hold.ts:196-198`), so a sibling carries a different key and is not suppressed. **NOT FOUND as an asserting test**: `grep -rn "sibling" packages/wiki/src/services/resolution/suppression.test.ts` → no match. The behaviour is entailed by the key derivation and pinned by nothing.

**(e) The file-authority ingest path has no gate. Correct.**

`packages/wiki/src/services/ingest/service.ts:521`:

```ts
      if (authority.kind === "file") return await ingestAsFiles(root, input);
```

It returns BEFORE `ingestDimensions` (`:620`), which is the only caller of the gate, and the file says so at `:517-520`: "S13: THIS PATH HAS NO GATE AT ALL, and that stays true here. Covering it means building a classification stage where none exists". A file ingest therefore cannot be blocked by any `HIGH`.

## Log

L1: Project assignment for branch docs/openapi-ingest:

Produce a machine-readable OpenAPI 3.1 document for the ingest flow, and — this is the part that makes it worth having — a test that turns red when it drifts from the code. Create the spec plus the drift test. Do not push, do not merge.

## What already exists, and read it first
docs/ingest-api-contract.md (1551 lines, merged at d49e43a8) is the prose contract, derived from code and provenance-labelled per section. Your OpenAPI must agree with it, and where it disagrees the code wins — say which you found and why. docs/ingest-api-contract.md §2 already establishes which surface a frontend targets: /api/ingest, /api/compile, /api/ingest/resolutions…, /api/ingest/jobs… on the host listener. The KG POST /stacks/:stackId/documents/:doc_id/{ingest,compile} routes are internal.

## The three things the human asked to see, and they are the substance
1. Job status. The full lifecycle: create, poll, every status value, every terminal state, and how failure is reported. Quote the state names from the code, do not invent them. A client must be able to render a stepper from the spec alone.
2. The linter's state within the job. A client needs to know, from the job response, whether linting ran, what it found, and whether it blocked. If the job response does not currently carry that, say so explicitly and mark it as a gap rather than modelling a field that does not exist.
3. The questions. The pending-resolution flow: list pending, justify, reject. The 409 blocked-ingest body must be documented so a client can read the pending id and the per-finding remediation from a refusal. Quote the exact JSON.

## Hard constraints
S1–S6 as recorded in ## Specs above (the spec is generated or verified against the code, never hand-written and trusted; every schema field traces to a source location via x-source; the honest caveats belong in the spec as description text; do not model operations that cannot fire; errors are part of the contract — 422/409/500/404; the drift test must be shown RED before GREEN).

## Environment and gate
Node 24 only, PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH". No --no-verify, no HUSKY=0 — if you use either, report it as a violation, do not conceal it. One gate run at a time. Gate of record on the handed-off head: turbo run test --filter=//, numeric $? from an unpiped invocation, TESTCONTAINERS_REUSE_ENABLE unset, nothing committed after the gate. Base 1e46a0d2 = 1084 passed + 5 skipped files / 7944 passed + 12 skipped tests. Account for every delta per test file with its count and state which half is git-verified and which is arithmetic — and name the base you measured from, not just the number.

Validate the finished document with a parser (e.g. npx @redocly/cli lint or a JSON-Schema meta-validation) and quote the result. An OpenAPI file that no tool accepts is a JSON file with a schema-shaped comment.

---

## Deliverable and report
Write the file. Then report, in your answer:
- which S# your work covers (expect S1-S9 for the documentary half);
- every explorer claim you found FALSE, with the real path:line;
- every point where the code disagrees with docs/ingest-api-contract.md;
- the ONE recommendation on what the drift test must compare request bodies against (Zod, hand-rolled parser, or nothing), with the evidence that decides it;
- anything you could not establish, as NOT FOUND, rather than a guess.

Do not write the spec, do not write the test, do not commit.

L2: S1 names "the Zod schema at its path:line" as the comparison target, and on the documented surface **there is no Zod schema to name**. Evidence: `grep -rn "zod" packages/api/src` → 0; the ingest body is a cast (`api.ts:297`), not a parse. Zod exists on the KG Express surface (`classification-log/router.ts:114`) and in the MCP tool declarations, none of which the frontend targets. This does not change what S1 requires (a drift test that fails on divergence); it changes *what the test compares against*, and that choice is the Lead's. Evidence for the decision is in §2.

L3: S5 requires every operation to document "422 with the pydantic-shaped detail array". On the host `/api` surface **no route emits a 422 at all** and there is no `detail` array (§8). The 422 exists only on the KG Express surface (`routes/ingest/response.ts:15-20`). S5 as written cannot be satisfied per-operation without either (a) documenting `422` as not applicable on `/api` and present on the KG surface, or (b) documenting the real envelope (`{"error":{"code","message"}}`) as the only error shape on the frontend surface. The spec-vs-brief conflict is recorded here; the resolution is the Lead's.

L4: S8 asks whether the job response carries lint state. It does not (§5), so S8's own instruction applies: say so and mark it as a gap. Additionally, `POST /api/lint` exists (`api.ts:585-595`) and is absent from the prose contract (§11.2 item 1), so the OpenAPI document is the first machine-readable place the lint step appears on the documented surface. Whether the lint operation belongs in the document is a scope call for the Lead, not an inference this unit may take.

L5 (Lead, decisions on the three conflicts you raised):
  (a) The drift test compares request bodies against the REAL validation, which on /api is the hand-rolled guard, not Zod. Zod is absent from the host /api surface (grep packages/api/src -> 0 matches); a documented request field or bound therefore carries x-source pointing at the line that guards or reads it (api.ts:297 cast, api.ts:299 source, api-resolutions.ts:49 64 KiB cap, api-resolutions.ts:160-165 motive guard, api-resolutions.ts:61 token grammar, api.ts:623-628 jobIdFromPath), and the test pins those guard lines by content, not by memory. Where nothing validates a field, the operation must SAY SO in its description instead of implying a schema. Recorded because S1 named Zod: the code wins, and the divergence is reported to the Manager, not silently smoothed.
  (b) S5's 422: the pydantic-shaped detail array exists only on the KG internal surface (routes/ingest/response.ts:15-20). No /api operation emits a 422. The document therefore documents the pydantic 422 on the KG internal operations where it is real, and for every /api operation its description states the error surface that actually exists (the real envelope and the 404/409/500 bodies). A 422 invented on /api would be exactly the invented field S2 forbids.
  (c) POST /api/lint is IN SCOPE although the prose contract never documented it (grep "api/lint" docs/ingest-api-contract.md -> 0 matches; the live route at api.ts:585-595, dispatched at :893). Rationale: the human's second substance item is the linter, and a route the prose contract omits is precisely what a machine-readable, drift-pinned document is for.

L6: Requirement change from the Manager, the human's words verbatim:
"el usuario ingesta, al finalizar la compilación se corre el linter, si hay errores HIGH se bloquea y hace preguntas, si el user responde una justificación concluye todo y se guarda la justificación, si decide que debe corregir se hará el rollback de todo y se volverá a un estado inicial"

S10 — Reachability labelling. The document models the flow as the human describes it — compile, then lint, then the questions, then persistence — and labels every step with whether it can fire TODAY. A stepper whose step cannot fire must say so in the document itself.
S11 — The compile-then-lint order is the human's mental model, not the implementation's. Where the code runs the gate before the first write (KG) or the lint between preparation and commit (wiki), the document states the real order at the operation that carries it, and states which order a client may rely on.
S12 — The compiled artifact question. Does the job response expose the compiled artifact — pages, findings, or a preview — BEFORE the resolution decision? If it does not, the document marks that absence as a gap with the words "not carried", and no field is modelled for it. The client cannot show a user what they are being asked about, and that is a finding, not a design detail.
S13 — Reject is a discard, not a rollback. The reject path documents that the refusal precedes the write, that the artifacts are discarded, and that returning to the start means re-ingesting fresh. No rollback endpoint is modelled. The document states the honest cost: for the KG a fresh start re-extracts, and re-extraction runs the model again.
S14 — Justification persistence is observable. The justify response shows what was persisted, and the second run shows the finding gone while its siblings of the same rule remain.
S15 — Two named blockers the UI will hit: (a) classifyThreats is never supplied in production (coordinator.ts:777), so the HIGH branch cannot fire today and the UI can be built but not end-to-end tested; (b) the file-authority ingest path has no gate at all, so a file ingest cannot be blocked by any HIGH. Both are named in the document.

Measured in §12. S12's answer is NOT CARRIED; S13's "rollback" is a discard with no endpoint; S14's sibling behaviour is entailed by the key derivation and asserted by no test; S15(a) and S15(b) both hold, with S15(b) cited at service.ts:521.

L7: T3 closed the pin's first GREEN, and it caught a defect in the pin itself.

The document is docs/openapi/ingest.openapi.json (12 paths, 13 operations, 20 component schemas). The suite reports `Test Files 8 passed (8) / Tests 60 passed (60)`, exit 0. `npx @redocly/cli lint` reports "Woohoo! Your API description is valid." with no warnings, after `security`/`license` were added.

ONE PIN WAS WRONG ABOUT THE CODE, AND IT WAS MINE, NOT THE DOCUMENT'S. The mutation "remove the required field" stayed GREEN: `request-pins.test.ts` read `IngestRequest.required` and verified that every name in it had a schema and an x-source, so DELETING a name passed. That is the `Object.keys` assertion that cannot fail which S6 names. Fixed by deriving the list instead of trusting it: `requiredFromCode` marks a property required when its own cited guard line rejects absence or blankness (`=== ""`, `!== "string"`, `=== undefined`), and the document's `required` must equal that set. No assertion was relaxed; one was added. The same mutation now fails with `#/paths/~1api~1ingest/post marks ["compile"] required but the cited guards make ["source"] required`.

Example-file formatting aside, the document also had to satisfy redocly's `security-defined` rule on all 13 operations. Fixed by declaring the real story rather than an empty one: the ten /api operations carry `security: []` and `x-security: origin-policy` (no credential — the origin policy guards them), and the three /stacks operations carry the `kgApiKey` scheme (X-API-Key, fail-open when unset).

STILL STATED AS GAPS IN THE DOCUMENT, not modelled as fields: the job response carries no lint result (S8) and the compiled artifact is not carried before the decision (S12). Both are description text on the IngestJob schema, pinned by phrase. The S14 sibling behaviour is described as a code-level guarantee only, because no test asserts it.

L8: The work-unit commits, and the gate result as PENDING.

c1 = 818c4600 `docs(odd): add the openapi-ingest feature document with its evidence base` — odd/tasks/openapi-ingest.md only, 1 file, 621 insertions.
c2 = c8744657 `test(api): pin the ingest OpenAPI document to the live route table` — packages/api/src/parity/openapi-ingest/** (16 files) AND docs/openapi/ingest.openapi.json together, 17 files, 4240 insertions. One commit deliberately: the pin is red without the document, so a bisect must never land between them.

SLICE BOUNDARIES, recorded because the commit hook reports it: the branch carries two slices of this feature — 621 lines (document of record) and 4240 lines (one contract: the pin plus the document it pins). The second is larger than the ~400-line guidance and is not separable without breaking a bisect; the split by CONTRACT is the delivery strategy here, not by line count.

STATIC GATES, before any commit, all 6 PASS: tsc ok, typecheck:kg ok, typecheck:tests ok, fallow:ci ok, fallow:kg ok, lint ok (`static gates: all 6 passed in 31.2 s`, exit 0). `pnpm run build` exit 0.

fallow:ci FAILED on the first run and the fix re-opened T3 inside its own allowed surface. It reported 11 unused exports and 5 duplication clone groups, all in the new pin. Fixed, not suppressed: (1) the shared lookups (`descriptionOf`, `operationAt`, `schemaAnchored`, the job-schema scan) moved to `selectors.ts`, and `assertNoForbiddenJobProperties` now carries the non-vacuity guard the two callers had asked for separately; (2) the 11 internal constants and helpers stopped being exported; (3) one dead import (`anchorString`) removed; (4) two in-file clones collapsed into `compareList` (state-pins) and `xSourceProblems` (x-source). No assertion changed meaning, and the suite stayed 60/60 through every step.

`pnpm run test:affected` exits 78 verbatim: "affected: scope resolves to the full unit tier; run what CI runs instead". The suite-wide reach is real, so the gate of record covers it and it is NOT claimed as run.

GATE OF RECORD: PENDING. `turbo run test --filter=//` has NOT been run on this head; it runs once, next, and nothing may be committed after it.

L9: The verifier's FAIL closed, and the pin now covers the whole document.

THE FINDING. An independent audit walked all 132 x-source nodes and found 102 resolved by the pin, 30 not: 21 `parameters/*` and 9 response content schemas. All three drifted citations lived in that blind spot — the two `/api/ingest/jobs/{jobId}` `jobId` parameters cited `api.ts:626`, a COMMENT line, for a guard that is `api.ts:628`; the prune `stackId` parameter cited `router.ts:150`, the function signature, for a guard at `router.ts:151`. A pin that resolves the nodes its author thought of protects the nodes its author thought of.

THE FIX, test-first. `x-source-scope.test.ts` descends every object and array and takes a node into scope iff it carries an `x-source`, so adding a parameter or a response schema adds it to the pin automatically. It was written against the three wrong citations and run first: `Test Files 1 failed`, one assertion naming EXACTLY those three pointers, and the run before that proved the file itself had to be fixed (a `*/` inside its own JSDoc closed the comment — a syntax error, not a proof, so it was corrected and the RED re-taken). Then the three citations were fixed and the suite went 9 files / 62 tests green. A deliberate three-line shift on the prune `retentionDays` parameter reddened the same pin and was reverted.

THE ADVISORIES. The `## Tasks` table now records 818c4600 and c8744657 and marks each task's true state; T2's stale `test/docs/openapi-ingest/` path and 42-test figure are corrected to `packages/api/src/parity/openapi-ingest/` at 9 files / 62 tests; 13 pin files had the same stale `@file` path and were corrected (the two remaining mentions in `locator.test.ts` are the migration note and the assertion that the old location is gone — deliberately kept). The `meansanother` typo in the `/api/compile` 409 description is fixed.

CHECKS BEFORE c4, all green: `pnpm run gates:static` — all 6 passed (36.2 s); `vitest run …/openapi-ingest/` — 9 files / 62 tests; `node scripts/test-partition.ts integration` — 0 files from this suite, so it stays unit-tier; `npx @redocly/cli lint` — "Woohoo! Your API description is valid."

c4 = the commit that carries this entry. Its SHA cannot appear inside itself; the handed-off head is the SHA the gate of record ran on. THE GATE OF RECORD RESULT IS RECORDED IN THE HANDOFF, NOT HERE, because nothing may be committed after the gate starts.
