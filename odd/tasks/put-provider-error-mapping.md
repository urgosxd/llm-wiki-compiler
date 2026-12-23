# PUT provider error mapping (class-II source replacement)

Every provider-stage failure on the class-II `PUT /stacks/:stackId/documents/:documentId` path answers one
explicit refusal instead of a generic 500, and an uncontrolled 500 on the KG Express surface writes one
sanitised server-side log line.

Base: main @ aff9bcf019922e2292519ac2a7f2bf6d0997ad4c. Branch: `fix/put-provider-error-mapping`. No push. No prod DB.
Extends `odd/tasks/source-update-reconciliation.md` S2 (the PUT refusal vocabulary).

## Specs

**S1 — the whole provider stage of the class-II PUT is mapped, not only a missing key.** The synchronous
extraction/embeddings stage of the class-II PUT (the provider call that runs before the write transaction)
covers these conditions, each of which currently escapes as a generic 500 or leaks the provider's own HTTP
status:
- (i) **missing provider configuration** — the refusal detail names the empty variable (the NAME only, never
  its value);
- (ii) **`LlmError` without a status** — a provider transport failure and a malformed/short embedding vector;
- (iii) **provider HTTP non-2xx** — normalised: the provider's status code is never answered to the client as
  the response status; it may appear as text inside the refusal detail;
- (iv) **`LlmBudgetExhaustedError`** — keeps today's `502 {"detail": ...}` from the terminal error middleware
  (`packages/llmwiki-kg/ts/src/server.ts`, `handleError`), unchanged and documented here, so the same error
  has one shape.

**S2 — the refusal contract.** Status `503`, code `provider_unavailable`, in the existing KG refusal
envelope `{"detail": "<message>", "code": "provider_unavailable"}` (no new body field). `detail` is a fixed
sentence plus a sanitised, truncated cause: which provider configuration variable is empty, or the provider
failure (its HTTP status as text, or its message). Every cause passes through the repository's single
scrubber `packages/llmwiki-kg/ts/src/core/jev/redact.ts` (`redactEnvSecrets`) and is truncated to 200
characters; `detail` never carries a secret value, a credential-bearing URL, an endpoint URL, or a provider
body beyond the truncated fragment. **A refusal writes NOTHING**: stored bytes, the `stack_documents` row,
`document_chunks`, the projection, `graph_events` and the `wiki.source_documents` row are unchanged.

**S3 — the uncontrolled-500 log line.** The KG Express terminal error middleware writes ONE sanitised line to
stderr for a response it answers with `status >= 500`: one JSON object per line carrying `event`, `method`,
`path` (route path only, never the query string), `status`, `errorName`, a sanitised truncated `message` and
a sanitised truncated `stack`. It never logs a request body, a header, an authorization value, a token or a
credential-bearing URL; every string goes through the same scrubber and is truncated; the write must never
throw. The sink is injectable so a test can assert the line.

**S4 — existing contracts stay intact.** An accepted replacement stays `200`; `409 extension_mismatch`, `409
source_not_updatable` and the `422` validation refusal keep their exact status and body. One test each.

**S5 — documentation.** `docs/ingest-api-contract.md` §6.3 gains the `503 provider_unavailable` refusal row
(code, condition, effect Nothing), and `docs/openapi/ingest.openapi.json` gains the token in the
`KgReplaceRefusal.code` enum plus the operation's `503` response with its prose. No test in this repository
may be made to fail because a document drifted; only the structural OpenAPI guarantees remain contracts.

**S6 — graph limits.** No `addNode`/`addEdge`/`removeNode`/`removeEdge`/`updateEdge`;
`test/no-generic-graph-mutation.test.ts` stays green; `graph_events` stays append-only; no direct CRUD on
`ontology_*`.

## Tasks

- T1 — docs: create this document and amend `odd/tasks/source-update-reconciliation.md` S2 token list. Spec: S1-S6. Route: gentle-ai-worker. Commit: pending close-out.
- T2 — map the provider stage of the class-II PUT to the `503 provider_unavailable` refusal (conditions S1 i-iii), with tests and the contract/OpenAPI docs (S5). Spec: S1, S2, S4, S5, S6. Route: gentle-ai-worker. Status: done. Commit: pending close-out.
- T3 — the sanitised uncontrolled-500 log line of S3 with its tests and doc prose. Spec: S3, S5, S6. Route: gentle-ai-worker. Status: done. Commit: pending close-out.
- T4 — verification: static gates, serial focused suites, detached full suite compared against `aff9bcf0`. Spec: S1-S6. Route: gentle-ai-verify. Commit: verification-only (verdict + verified head).

## Log

**L1 — the assignment, verbatim:**

```
Project assignment for branch fix/put-provider-error-mapping:

Small diagnostic/robustness unit on the class-II `PUT` path. Base `main` @ `aff9bcf019922e2292519ac2a7f2bf6d0997ad4c`, own branch/worktree off it, no push, do not touch the primary checkout / `main`; never touch `test-wiki-agent` (5322f43), `pairs/llmwiki-agentdoc`, `AgentDocumentor`, `evidence/`, no prod DB.

What to build: (1) map provider configuration/call errors on the class-II PUT path to an explicit refusal with a sanitised, truncated detail, deciding and documenting the status and code, carrying the reason — which env var is missing, or what the provider returned — never a secret value or a credential-bearing URL, using the repo's KG refusal shape `{detail, code}`; a refusal writes NOTHING (bytes, row, chunks, projection, graph_events, wiki corpus row unchanged). (2) A server-side log for uncontrolled 500s on the PUT route: ONE sanitised line with method/path/status plus error name/message and a truncated stack — no secrets, no bodies, no tokens, no credential-bearing URLs — using the logging facility the repo already uses. (3) Deterministic tests, RED first: provider with no key, provider returning an error, an unexpected 500 emitting a sanitised log line, and one test each keeping the existing 200 / 409 extension_mismatch / 409 source_not_updatable / 422 contracts intact. Docs: `docs/ingest-api-contract.md` §6.3, `docs/openapi/ingest.openapi.json`, the feature document under `odd/tasks/`.
```

**L2 — the Manager's follow-up, verbatim (four provider-failure conditions the unit must cover):**

```
DATOS NUEVOS del segundo recon (put-class2-5xx-b, sobre aff9bcf0):
- `server.ts:329-347` + `errorStatus :376-384`: un error sin `.status` -> 500 text/plain. `LlmError` SI lleva el status del provider (`core/llm/errors.ts:18-29`, seteado en `core/llm/json.ts:93-99`): provider 401 -> HTTP 401 JSON; `LlmBudgetExhaustedError` -> 502; `LlmError` SIN status (falla de transporte `json.ts:87-89`, vectores malformados/cortos `embeddings.ts:39,44,53,72,118,121`) -> 500.
- El provider corre ANTES de la write-tx: `replace.ts:182` `await extractFor(...)` -> `replace-extraction.ts:78-88` `chunkAndEmbed` + `extractGraphFromChunks` -> `core/embedding.ts:34-58` -> `core/llm/embeddings.ts:106-110` -> `postJson` (`core/llm/json.ts:74-100`). Preflight de config SOLO al arrancar (`index.ts:31-37`, `config.ts:351-388`), sin 4xx por request.
- compose (`docker-compose.yml:140-159`) deja `GATEWAY_EMBEDDINGS_BASE_URL:-` y `GATEWAY_EMBEDDINGS_API_KEY:-` VACIAS por default con `EMBEDDING_PROVIDER:-gateway` -> falla de transporte/parse probable.
- Antes del provider, `hasLiveSourceDocument` (`source-document-content.ts:55-68`) corre en la read-tx; error Postgres ahi (tabla/columna wiki faltante, RLS bindStack) -> error plano -> 500 text/plain.

EL MAPEO DEBE CUBRIR: cualquier fallo de la etapa de provider en el PUT clase II -> refusal consistente, p.ej. 503 `provider_unavailable`, con detalle saneado: (i) config faltante (que env falta), (ii) `LlmError` sin status (transporte/parse), (iii) provider HTTP no-2xx (hoy propaga el status del provider, p.ej. 401 -> 401 al cliente: decidir si se normaliza a 503 provider_unavailable con el status upstream en el detalle — recomendado, para que el cliente no vea codigos del provider), (iv) `LlmBudgetExhaustedError` (hoy 502: mantenerlo 502 o normalizarlo, documentar). En TODOS: refusal con detalle truncado/saneado, sin secretos, y CERO cambios en DB. Tests: cada una de esas cuatro condiciones (stub del provider/embeddings) -> refusal mapeado y DB intacta; mas el log del 500 inesperado. Docs/openapi con el codigo nuevo.
```

**L3 — T1 closed: this feature document created, and `source-update-reconciliation.md` S2 token list amended.**

T1 (S1-S6, docs-only) closed. This slice is the whole of T1: no source code, no tests, no `docs/` file
touched, so it opens no behaviour slice and closes none beyond the tracking edit itself.

What this unit did:
- Created `odd/tasks/put-provider-error-mapping.md` with the header, `## Specs` S1-S6, `## Tasks` T1-T4 and
  this `## Log` (L1 and L2 verbatim from the assignment, L3 here).
- Amended `odd/tasks/source-update-reconciliation.md` S2 in ONE targeted edit: the closed refusal-token
  enumeration now adds `provider_unavailable` (503) and points at this document as the contract's home; no
  other word of that document changed. A second targeted edit appended L10 to its `## Log`, recording the
  vocabulary extension, the S2 amendment and that this file owns the new behaviour. No task row was added
  there and its other specs, tasks and earlier log entries were left as they were.

Observed proof (docs-only, no runner):
- `git status --short` → the two allowed paths only.
- `git diff --stat` → `odd/tasks/source-update-reconciliation.md` carries the two targeted edits and the new
  document is untracked with the Specs/Tasks/Log sections present.

T1 stays `Commit: pending close-out` in the task list until the real SHA exists. FAILED: none. SKIPPED: none.
UNPROVEN: nothing to run — the task is documentation; T2, T3 and T4 are untouched and open.

**L4 — T2 closed: the provider stage of the class-II PUT answers `503 provider_unavailable` (S1, S2, S4, S5, S6).**

T2 closed. This slice is the whole of T2: one new pure refusal helper, its two new test files, the
route wiring, the `ReplaceRefusalCode` token and the two contract docs. T3 (the S3 log line) and T4
(verification) are untouched and open; this slice closes no part of them.

What this unit did:
- New `packages/llmwiki-kg/ts/src/routes/documents/provider-failure-refusal.ts`: `MAX_PROVIDER_CAUSE_LENGTH`
  (200), `missingProviderEnv(env)` (resolves the bridged environment through `parseConfig` and
  `resolveGatewayEmbeddings` — the SAME resolvers the provider stage reads — and names the first
  empty variable, embeddings side first), `providerConfigRefusal(variable)` and
  `providerFailureRefusal(error, env)`. `LlmBudgetExhaustedError` returns `null` (it keeps the
  terminal middleware's `502 {"detail"}`); any other `LlmError`, and the `ProviderUnavailableError`
  the retry policy raises when every chunk failed, answer `{status: 503, code:
  "provider_unavailable", detail}`; anything else returns `null`. The cause goes through
  `redactEnvSecrets`, loses the endpoint and any absolute URL, and is truncated to 200 characters plus
  `…` (the house truncation style, `audit.ts:409`).
- `replace.ts` wraps its provider call site (`extractFor`) so a missing provider variable is refused
  BEFORE the call and a provider failure AFTER it, both through `sendReplaceRefusal`; an unmapped
  error still propagates to `next(error)`. `replace-error.ts` gains the `provider_unavailable` token;
  the refusal body stays `{detail, code}`.
- New tests: `replace-provider-failure.test.ts` (route: S1 i-iii, the 502 exception, and the S4
  200/409/422 preservation cases) and `provider-failure-refusal.test.ts` (pure composition rules).
- Docs: `docs/ingest-api-contract.md` §6.3 gained the `503 provider_unavailable` refusal row and one
  sentence recording the `502` exception; `docs/openapi/ingest.openapi.json` gained the token in the
  `KgReplaceRefusal.code` enum and the PUT's `503` response (and its `500` description no longer
  calls a mapped provider failure a 500).

Observed proof:
- RED (before implementation): `replace-provider-failure.test.ts` answered `200` (empty key), `500`
  (provider 500 and transport), `401` (provider 401 leaked through) instead of `503`; the unit file
  could not resolve `./provider-failure-refusal.js`. `Test Files 2 failed (2); Tests 4 failed |
  5 passed (9)`, exit 1.
- GREEN: `Test Files 2 passed (2); Tests 25 passed (25)`, exit 0.
- `corepack pnpm run lint` still red on the 7 pre-existing files / 10 entries, none of them touched by
  this unit; `tsc --noEmit` exit 0; `typecheck:kg` exit 0 (847 files, 0 diagnostics); the sibling
  replace suites plus `test/no-generic-graph-mutation.test.ts`: `Test Files 6 passed (6); Tests 71
  passed (71)`.

T2 stays `Commit: pending close-out` until the real SHA exists. FAILED: the pre-existing lint baseline
(7 files / 10 entries, unchanged). SKIPPED: none. UNPROVEN: nothing — T3 and T4 remain open.

**L5 — T2 blocker from the independent verifier fixed in the same work unit (S2): a token-shaped
secret not present in the environment reached the refusal detail.**

Same T2 work unit, same contract, no new task: the verifier reproduced two leaks through
`providerFailureRefusal` because `core/jev/redact.ts`'s shape rules only knew env values, `Bearer`,
`authorization`/`api-key`/`x-api-key` headers, URL userinfo and `?param=` query values — so a
vendor-token-shaped secret the gateway echoes back in a 401 body, and a bare `token=` value outside a
URL or header, both passed through verbatim.

What this slice did (the repository's single-scrubber rule: extended `redact.ts`, no second scheme in
the route helper):
- `core/jev/redact.ts` gained two shape layers before the by-value loop: `VENDOR_TOKEN`
  (`sk-`, `ghp_`, `xox[baprs]-`, `AIza` prefixes, anchored with `\b` so `task-management-system` is
  not touched) and `BARE_CREDENTIAL_ASSIGNMENT` (`\b(token|api[_-]?key|key|secret|password)=<value>`,
  name kept, value replaced). The file's JSDoc header now states the fourth layer.
- `provider-failure-refusal.ts`: the URL strip is scheme-agnostic (`postgres://user:pw@host/db` is
  removed whole), and the sentence no longer doubles or dangles its final period — empty cause →
  `The provider call failed.`, cause already ending in `.`/`!`/`?`/`…` keeps its own (a truncated
  cause now ends with `…` instead of `….`).
- Tests: the two verifier probes verbatim in `provider-failure-refusal.test.ts`, plus one case for a
  credential-bearing `postgres://` URL and one for the empty provider message; two direct cases for
  the new layers in `core/jev/redaction.test.ts`.

Observed proof:
- RED (before the redact.ts change): `redaction.test.ts` × 2 (vendor-token shape, bare `token=`) and
  `provider-failure-refusal.test.ts` × 4 (the two blocker probes, the `postgres://` URL, the empty
  message) failed: two files, `Failed Tests 6`, exit 1 (the suite line above listed the two files and
  the six cases; count stated from the failure header, not from a summary line). The blocker probes
  showed `{"status":503,...}` still containing `sk-proj-UNKNOWN999` / `abc123secret`.
- GREEN: `provider-failure-refusal.test.ts` (20 tests), `replace-provider-failure.test.ts` (9 tests)
  and all 11 `core/jev` suites (`redaction.test.ts` 18 tests among them):
  `Test Files 13 passed (13); Tests 115 passed (115)`, exit 0 — no existing redact caller's
  expectation broke.
- `corepack pnpm run lint` unchanged: 7 pre-existing files / 10 entries, zero in any changed file;
  `corepack pnpm exec tsc --noEmit` exit 0.

T2 stays `Commit: pending close-out` until the real SHA exists. FAILED: the pre-existing lint baseline
(7 files / 10 entries, unchanged). SKIPPED: none. UNPROVEN: nothing added — T3 and T4 remain open.

**L6 — T2 second and final blocker round: three residual redaction shapes fixed, and the S2 prose made
honest about what the scrubber actually guarantees.**

Same T2 work unit, same contract, no new task. The re-verification found three shapes the L5 layers
missed, and the contract prose promised more than any pattern scrubber can deliver.

What this round did:
- `core/jev/redact.ts` (the single scrubber, still the only home of the rules):
  - `VENDOR_TOKEN` gained the `i` flag (`SK-proj-…` / `Sk-proj-…` are the same refused key) and its
    leading `\b` became `(?<![A-Za-z])`, so a token glued to `_`, `-`, `/`, `=`, a quote or
    punctuation (`prefix_sk-proj-…`) matches while `task-management-system` (letter `a` before
    `sk-`) still does not — the existing guard case is unchanged and still green.
  - One new layer `JSON_CREDENTIAL_ASSIGNMENT`:
    `("(?:token|api[_-]?key|key|secret|password)"\s*:\s*")(?:[^"]*)` → `$1[REDACTED]`, so
    `{"token":"opaque123secret"}` becomes `{"token":"[REDACTED]"}` (name and quoting kept).
  - The file's JSDoc now states five layers and, added in the same header, the stated limitation.
- Tests: the three recheck probes verbatim in `provider-failure-refusal.test.ts` (with exact-detail
  assertions) and matching `redactSecrets` cases in `core/jev/redaction.test.ts` (uppercase prefix,
  glued prefix, JSON assignment — moved into their own `describe` so the shape-layers block stays
  under the house function limit).
- Contract prose made honest (S2): `docs/ingest-api-contract.md` §6.3's `503` row and the OpenAPI
  `503` description (and the helper's own header) no longer claim the cause "carries no secret
  value". They now state the actual guarantee: the cause passes the repository's single scrubber
  `redactEnvSecrets` — every configured credential value from the environment plus credentials in
  header positions, `Bearer` tokens, URL userinfo, query parameters, common vendor token prefixes
  (`sk-`, `ghp_`, `xox[baprs]-`, `AIza`) and `key=value` / `"key":"value"` assignments — with the
  endpoint and any absolute URL removed, truncated to 200 characters plus `…`.

**Accepted limitation, recorded as instructed**: a secret that is NOT in the environment AND not in
any of the shapes above is not redacted. No further patterns were chased; the remaining exotic shape
is accepted and documented in §6.3 and in the OpenAPI `503` description instead of promised away.

Observed proof:
- RED (before this round's `redact.ts` change): `Failed Tests 5` — the three recheck probes
  (`UNKNOWN999` under `SK-proj-…` and under `prefix_sk-…`, `opaque123secret` in JSON) plus the two
  `redactSecrets` shape cases; `Test Files 2 failed | 10 passed (12); Tests 5 failed | 105 passed`,
  exit 1. The `task-management-system` guard was green at RED and stayed green at GREEN.
- GREEN: `provider-failure-refusal.test.ts` (23 tests), `replace-provider-failure.test.ts` (9 tests)
  and all 11 `core/jev` suites (`redaction.test.ts` 19 tests): `Test Files 13 passed (13); Tests 119
  passed (119)`, exit 0.
- `corepack pnpm run lint`: 7 pre-existing files / 10 entries, zero in any changed file (one
  `max-lines-per-function` violation my new `redaction.test.ts` cases introduced was fixed by moving
  them into their own `describe`). `corepack pnpm exec tsc --noEmit` exit 0; `corepack pnpm run
  typecheck:kg` exit 0 (847 files, 0 diagnostics).
- Sibling replace suites + `test/no-generic-graph-mutation.test.ts`: `Test Files 6 passed (6); Tests
  71 passed (71)`. `docs/openapi/ingest.openapi.json` still parses: `3.1.0`, 14 paths, 26 schemas,
  PUT responses `200,400,401,404,409,413,422,500,503`.

T2 keeps `Status: done` and `Commit: pending close-out`. FAILED: the pre-existing lint baseline (7
files / 10 entries, unchanged). SKIPPED: none. UNPROVEN: nothing added — T3 and T4 remain open.

**L7 — T3 closed: the KG terminal error middleware writes ONE sanitised line to stderr for every
response it answers with `status >= 500` (S3, S5, S6).**

T3 closed. This slice is the whole of T3: one new pure log module, its new test file, the two
middleware call sites and the two doc sentences. T4 (verification) is untouched and open.

What this unit did:
- New `packages/llmwiki-kg/ts/src/core/error-log.ts`: `ERROR_LOG_EVENT = "http_error"`,
  `MAX_LOG_MESSAGE_LENGTH = 200`, `MAX_LOG_STACK_LENGTH = 400`, `ErrorLogInput`
  (`{method, path, status, error, env?}` — `env` injectable, defaults to `process.env`),
  `formatErrorLogLine(input)` and `writeErrorLogLine(input, sink?)`. One JSON line, no embedded
  newline, keys in a fixed order: `event`, `method`, `path`, `status`, `errorName`, `message`,
  `stack`. `errorName` is the error's constructor name or `NonError:<typeof>`; `stack` is `null`
  when the thrown value carries none; `path` loses everything from `?` on inside the formatter;
  every string passes the repository's single scrubber `redactEnvSecrets(text, env)`; `message`
  and `stack` are cut to their bounds with a trailing `…`. The thrown value is read only through
  `name`/`message`/`stack` — no request body, header, authorization value or token is an input.
  `writeErrorLogLine` writes `line + "\n"` through `sink` (default `process.stderr.write`) and
  wraps the whole call in a try/catch that swallows, so neither a failing sink nor a failing
  formatter can turn the 500 it reports into a crashed request.
- `packages/llmwiki-kg/ts/src/server.ts`: `handleError` now takes `req` and adds ONE
  `writeErrorLogLine({method: req.method, path: req.path, status, error})` call to each 5xx branch
  — the `LlmBudgetExhaustedError` `502` and the `errorStatus(err) >= 500` branch. The sub-500
  `{detail}` branch is NOT logged. No response status or body changed.
- New `packages/llmwiki-kg/ts/src/core/error-log.test.ts` (12 tests, no DB, no HTTP): the field
  contract and single-line guarantee, a planted `GATEWAY_API_KEY` secret and a `sk-live-…` vendor
  token scrubbed, 5 000-character message and stack bounded by the constants plus `…`, the query
  string stripped and its value absent, a throwing sink swallowed, a non-Error thrown value still
  producing one valid JSON line, and the real `handleError` driven with a fake request/response for
  the generic `500` (one line, request body absent), the provider `401` (zero lines, JSON kept) and
  `LlmBudgetExhaustedError` (`502` plus one line).
- Docs: `docs/ingest-api-contract.md` §6.3 gained the paragraph **Server-side log for an
  uncontrolled `5xx`** (table untouched); `docs/openapi/ingest.openapi.json`'s PUT `500` description
  gained one sentence about the same line.

Observed proof:
- RED (before `error-log.ts` existed): `Test Files 1 failed (1); Tests no tests`, exit 1 —
  `Cannot find module './error-log.js'`.
- GREEN: `Test Files 1 passed (1); Tests 12 passed (12)`, exit 0.
- Sibling replace suites + `test/no-generic-graph-mutation.test.ts`:
  `Test Files 11 passed (11); Tests 119 passed (119)`, exit 0. `core/jev` suites:
  `Test Files 11 passed (11); Tests 87 passed (87)`, exit 0. `packages/api/src/parity/openapi-ingest`:
  `Test Files 9 passed (9); Tests 48 passed (48)`, exit 0.
- `corepack pnpm exec tsc --noEmit` exit 0; `corepack pnpm run typecheck:kg` exit 0 (849 files, 0
  diagnostics); `corepack pnpm exec tsc -p tsconfig.foundation-strict.json --noEmit` exit 0.
- `corepack pnpm run lint`: 10 entries across the 7 pre-existing files, ZERO in any changed file
  (two `max-lines-per-function` violations my test file introduced were fixed by splitting its
  `describe` blocks).
- `docs/openapi/ingest.openapi.json` still parses: `3.1.0`, 14 paths, 26 schemas, PUT responses
  `200,400,401,404,409,413,422,500,503`.

T3 keeps `Status: done` and `Commit: pending close-out` until the real SHA exists. FAILED: the
pre-existing lint baseline (7 files / 10 entries, unchanged). SKIPPED: none. UNPROVEN: nothing —
T4 remains open.

**L8 — T3 addition after the independent verifier's GO: the durable hostile-input probe suite ships
inside the same work unit (S3).**

Same T3 work unit, same contract, no new task and no product-code change. The verifier wrote a
hostile-input probe suite and asked for it to ship with this unit.

What this addition did:
- New `packages/llmwiki-kg/ts/src/core/error-log-hostile-probe.test.ts` (9 tests), the verifier's
  probes verbatim in their assertions, adapted only to this module's signatures: `ErrorLogInput`
  objects instead of `as never` casts, a typed response recorder, a module-level `drive` helper,
  `describe` blocks split so every function stays under the 40-line limit, and one typing fix the
  KG typecheck caught (`const e = new Error("plain") as Error & Record<string, unknown>` — the same
  own-property probe, only typed). No assertion was weakened and no product file changed: every
  probe passed on its first run, so there is no RED for this file and no leak to report.
- The probes pin: credential header positions quoted in a message, env secrets plus URL userinfo
  and `?api_key=`/`?token=` in message AND stack, a 1 000 000-character message bounded to 201
  characters with `…` on one line, no cause chain and no own enumerable `token`/`authorization`/
  `body` property, a non-Error thrown string scrubbed with `NonError:string` and `stack: null`, a
  credential-bearing path scrubbed (`https://[REDACTED]@gw/v1`, `/documents/[REDACTED]`) and
  query-free, a pathological `toString`/`message` accessor producing zero lines and no throw, a
  throwing sink swallowed, and the real `handleError` driven with a request carrying a body,
  `authorization`/`x-api-key` headers and a query: exactly one line for `500`/`503`, zero for
  `400`/`418`, response status and body unchanged, and `NonError:object` for a thrown plain object.

Observed proof:
- Probe file alone: `Test Files 1 passed (1); Tests 9 passed (9)`, exit 0 — passed immediately
  (no RED: the T3 implementation already satisfied every probe).
- Probe + `error-log.test.ts` + sibling replace suites + `provider-failure-refusal.test.ts` +
  `verify-final-probes.test.ts` + all 11 `core/jev` suites + `test/no-generic-graph-mutation.test.ts`
  serially: `Test Files 24 passed (24); Tests 227 passed (227)`, exit 0.
- `corepack pnpm exec tsc --noEmit` exit 0; `corepack pnpm run typecheck:kg` exit 0 (850 files, 0
  diagnostics); `corepack pnpm run typecheck:tests` exit 1 on its two pre-existing base entries
  only (`packages/wiki/src/ingest/web-error-redaction.test.ts` 1 excess, `test/viewer-graph.test.ts`
  decreased 11 → 0), ZERO diagnostics in any file of this unit (the one probe typing error was
  fixed before this run); `corepack pnpm run lint` — the same 10 entries across the 7 pre-existing
  files, ZERO in any changed file.

Scratch cleanup: the verifier's `/tmp/verify-put-3077459-Xc7SDT`, `/tmp/verify-final-QXQYQt` and
`/tmp/verify-recheck-pYaei1` were removed; `/tmp/verify-putprovider-2899869` did not exist. No other
`/tmp/verify-*` directory was touched.

T3 keeps `Status: done` and `Commit: pending close-out` until the real SHA exists. FAILED: the
pre-existing lint baseline (7 files / 10 entries) and the two pre-existing `typecheck:tests` base
entries, all unchanged by this unit. SKIPPED: none. UNPROVEN: nothing — T4 remains open.
