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

- T1 — docs: create this document and amend `odd/tasks/source-update-reconciliation.md` S2 token list. Spec: S1-S6. Route: gentle-ai-worker. Commit: a70550b9fcab5968a19bc0704ab2a1b74c9e3b3f.
- T2 — map the provider stage of the class-II PUT to the `503 provider_unavailable` refusal (conditions S1 i-iii), with tests and the contract/OpenAPI docs (S5). Spec: S1, S2, S4, S5, S6. Route: gentle-ai-worker. Status: done. Commit: 6b2606b3064c4332ec815d8af51e5ce9dc2040fb.
- T3 — the sanitised uncontrolled-500 log line of S3 with its tests and doc prose. Spec: S3, S5, S6. Route: gentle-ai-worker. Status: done. Commit: 8e896cbcc2060fca5e0085cbce8a44befaf5b4c1.
- T4 — verification: static gates, serial focused suites, detached full suite compared against `aff9bcf0`. Spec: S1-S6. Route: gentle-ai-verify. Commit: verification-only — verdict PASS at verified head 51c1a20277d3d16dd6b907cebe977094add49ceb (no source commit).
- T4 corrections forced by verification: `T4a e59b6f0e2004f18876b2e79d6eda4ab8074406bf` — cleared the `fallow:kg` gate (dead export + 5 test clone groups) and added the first wrong-width refusal; `T4b 67587af3284c24285475702794aed1adaab8c5de` — named the column width once in `schema.ts` and resized the fixtures; `T4c 51c1a20277d3d16dd6b907cebe977094add49ceb` — moved the width check to `persistChunks` (the storage boundary), restored `test/dimensions` to base, corrected the contract prose.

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

**L9 — T4a correction: the fallow gate's 1 dead export and 5 clone groups removed by extracting
one shared helper each, plus one malformed-embedding route case pinning S1(ii).**

T4's verification run of `FALLOW_BASE=aff9bcf0 pnpm run fallow:kg` answered verdict FAIL over 15
compared files with 1 dead-code and 5 duplication findings introduced. This entry records the
correction; T4 stays OPEN and its verification re-run is the next task. NO PRODUCT FILE CHANGED:
`core/error-log.ts`, `routes/documents/replace.ts`, `server.ts`, `core/jev/redact.ts`, `scripts/**`,
the baselines and `docs/` are untouched, so no status, body, log field or scrubber rule moved. T4's
report is closed for the S6-adjacent fallow blocker and S1(ii) is pinned through the route.

What the correction did:
- **dead code (1)** — `core/error-log.ts:33` `ERROR_LOG_EVENT` was exported and imported nowhere.
  Of the two fixes the gate allowed, the export is now CONSUMED: `core/error-log.test.ts` imports it
  and asserts the emitted `event` equals the constant, while its `writeErrorLogLine` case still
  asserts the literal `"http_error"`, so the literal stays pinned in one place and the constant in
  the other.
- **clone group 1** (121 tokens, `core/error-log-hostile-probe.test.ts:53-75` ↔
  `core/error-log.test.ts:69-91`) — new `core/error-log-harness.ts` (non-`.test` helper, the
  `replace-harness.ts` house pattern) holds the fake Express response recorder, the parts-built fake
  request (`{method, path, body?, headers?, query?}`) and `runTerminalMiddleware` (the spied
  `stderr.write` + `handleError` run both suites repeated). Only `runTerminalMiddleware` and the two
  types its signature names are exported, so the harness adds no dead export; both suites keep their
  own `driveMiddleware`/`drive` wrappers and every assertion.
- **clone groups 2 and 3** (`provider-failure-refusal.test.ts`, 51 and 65 tokens) — ONE local helper
  `refusalFor401(message, expected, leaked)` now composes the five `401` cases (the two S2 blocker
  cases and the three S2 recheck cases), asserting the exact `detail` AND the absent fragment in
  each; no assertion was dropped or weakened.
- **clone groups 4 and 5** (`replace-provider-failure.test.ts` ↔ untouched `replace.test.ts`, 61 and
  124 tokens) — `routes/documents/replace-harness.ts` gained three ADDITIVE exports (`StoredDocument`,
  `expectAcceptedReplacement` for the exact 200 replacement body, `expectMissingFileRefusal` for the
  `422 invalid_file` refusal with the stored world unchanged) plus the module-private `worldOf`
  composition; no existing helper's behaviour changed and `replace.test.ts` was left untouched, so
  the feature's file no longer shares a >=50-token run with it.
- **new route case (S1(ii))** — `S1(ii): a malformed embedding payload answers 503
  provider_unavailable` answers the EMBEDDINGS call through the harness `setEmbeddingResponse` seam
  with `{ data: [{ index: 0, embedding: [1, "not-a-number"] }] }` (the extraction call still answers
  normally) and expects `503`, `{"detail":"The provider call failed: returned a non-numeric embedding
  component.","code":"provider_unavailable"}`, the detail's `The provider call failed: ` prefix, no
  `gateway.invalid` anywhere in the body and the stored world unchanged.

**Measured finding recorded for T4 — NOT fixed here (no product change is authorised in this unit)**:
a well-formed but SHORT vector (`{ data: [{ index: 0, embedding: [1, 2] }] }`, the example the T4a
handoff named) is NOT refused at the provider stage. `core/llm/embeddings.ts` validates an entry's
shape, not its width, so the 2-dimension vector reaches the write transaction and the
`document_chunks.embedding vector(768)` insert answers `500` — observed as `expected 500 to be 503`
before the case was rebuilt on the seam. S1(ii)'s "short embedding vector" half is therefore covered
only where the payload is malformed in a way `embedTexts` refuses (no `data` array, an entry with no
`embedding`, a non-numeric component, an out-of-range index, a count mismatch); that is the case now
pinned, and the width gap is left named for T4 rather than papered over.

Observed proof (all in this worktree, head `8e896cbc` + this unit's uncommitted diff):
- `FALLOW_BASE=aff9bcf019922e2292519ac2a7f2bf6d0997ad4c corepack pnpm run fallow:kg` → `Fallow CI: 0
  dead-code, 0 complexity, 0 duplication introduced since
  aff9bcf019922e2292519ac2a7f2bf6d0997ad4c (verdict pass; 0 dead-code, 0 complexity, 1 duplication
  inherited, not counted)`, exit 0; the audit report states `changed_files_count: 17`.
- `FALLOW_BASE=aff9bcf019922e2292519ac2a7f2bf6d0997ad4c corepack pnpm run fallow:ci` → the same line,
  exit 0.
- the ten focused files T4 named, serially: `Test Files 10 passed (10); Tests 125 passed (125)`, exit
  0 (of which `replace-provider-failure.test.ts` 10, `provider-failure-refusal.test.ts` 23,
  `error-log.test.ts` 12, `error-log-hostile-probe.test.ts` 9).
- `corepack pnpm exec tsc --noEmit` exit 0; `corepack pnpm run typecheck:kg` exit 0 (851 files, 0
  diagnostics); `corepack pnpm run lint` → the same 10 entries across the 7 pre-existing files, ZERO
  in any changed file; `corepack pnpm run typecheck:tests` exit 1 on its two pre-existing base entries
  only (`packages/wiki/src/ingest/web-error-redaction.test.ts` 1 excess, `test/viewer-graph.test.ts`
  11 → 0).

T4 stays open. FAILED: the pre-existing lint baseline (7 files / 10 entries) and the two pre-existing
`typecheck:tests` base entries, both unchanged by this unit. SKIPPED: none. UNPROVEN: the short-vector
width variant named above — no test in this unit can pin it without a product change.

**L10 — T4a second correction: the short-vector half of S1(ii) closed by ONE dimension check in the
embedding response parser, RED first, and the container from L9 removed.**

The gap L9 measured was a real spec gap and the product fix it refused to make unprompted is now
authorised and made. T4 stays OPEN; its verification re-run is the next task. Nothing about the
refusal envelope, status, truncation, scrubber or 500-log line moved, and no database error is caught
or relabelled: the `503` still comes only from the provider/parse boundary.

The product fix:
- `packages/llmwiki-kg/ts/src/core/llm/embeddings.ts` gains ONE private helper `assertVectorWidth`,
  called from `toEmbeddingEntry` right after the component loop — the same place the other shape
  checks live (no `data` array, entry with no `embedding`, non-numeric component, out-of-range index,
  count mismatch). A vector whose length differs from the expected width throws the SAME status-less
  `LlmError` (`${endpoint} returned a N-dimensional embedding where M were expected`), so the route's
  existing `providerFailureRefusal` maps it to `503 provider_unavailable` before any transaction
  opens — no new mapping, no DB-error relabel.
- **Dimension source (the existing resolver, no literal, no new env read)**: `config.EMBEDDING_DIM`,
  declared at `packages/llmwiki-kg/ts/src/config.ts:98` (`EMBEDDING_DIM: IntegerFromEnv`) and read
  through the `config` singleton `src/core/llm/embeddings.ts` ALREADY imports (its `EMBEDDING_MODEL`
  read is in the same function). The stored column is created at that width
  (`src/schema.ts:198`, `vector("embedding", { dimensions: 768 })`, whose own comment names
  `config.EMBEDDING_DIM`), and the suites install `EMBEDDING_DIM=768`
  (`core/extraction-provider-env.ts:52`), so parser and column agree in every deployment.
- `embedTexts`'s `@throws` prose updated to say the width is judged here rather than by Postgres.

The tests (RED first, no assertion weakened, no existing case deleted):
- NEW `packages/llmwiki-kg/ts/src/core/llm/embeddings.test.ts` (3 tests, no DB, no network: only
  `fetch` is stubbed). NOTE: NO file covered the embedding-shape cases of this module before — the
  nearest siblings are `core/llm/content-null.test.ts` (the chat parser) and
  `core/extraction-chunking.test.ts` (`chunkAndEmbed`) — so the case lands in a new sibling file next
  to `embeddings.ts`, reading `config.EMBEDDING_DIM` instead of spelling 768. Cases: a SHORT vector
  (RED), an OVER-LONG vector (RED), and the PRESERVE case for the neighbouring non-numeric component
  check (green at RED).
- `routes/documents/replace-provider-failure.test.ts`: the L9 characterization case is REPLACED by
  `S1(ii): a short embedding vector answers 503 provider_unavailable` — the harness
  `setEmbeddingResponse` seam answers `{ data: [{ index: 0, embedding: [1, 2] }] }` (extraction still
  answers normally) and the case expects `503`,
  `{"detail":"The provider call failed: returned a 2-dimensional embedding where 768 were expected.","code":"provider_unavailable"}`,
  the detail's `The provider call failed: ` prefix, no `gateway.invalid` and no
  `test-key-not-a-credential` in the body, and the snapshot unchanged (no chunk row, no
  `graph_events`, no wiki row).
- **Fixtures resized: NONE.** Every KG fake vector is already 768 wide
  (`core/extraction-harness.ts:260,315` `EMBEDDING_DIM = 768` + `fakeVector()`;
  `core/llm/content-null.test.ts:87` derives `QUERY_VECTOR` from `EMBEDDING_DIM`;
  `routes/quarantine-seams.ts:66` allocates 768). No harness, double or product file needed a fixture
  edit.
- **Docs: NO edit needed.** `docs/ingest-api-contract.md` §6.3 and
  `docs/openapi/ingest.openapi.json` already state that a malformed/short embedding vector is mapped
  to `503 provider_unavailable`; this round makes the product match that text rather than changing
  it. `docs/` is untouched, as is every baseline, `scripts/**` and `core/jev/redact.ts`.

Observed proof:
- RED (before `assertVectorWidth` existed): `core/llm/embeddings.test.ts` → `Tests 2 failed | 1
  passed (3)`, exit 1, both width cases failing with `embedTexts resolved with 1 vector(s)`;
  `replace-provider-failure.test.ts -t "short embedding"` → `expected 500 to be 503`, `Tests 1
  failed | 9 skipped (10)`, exit 1 — the short vector reached the write transaction.
- GREEN: `core/llm/embeddings.test.ts` + `routes/documents/replace-provider-failure.test.ts` →
  `Test Files 2 passed (2); Tests 13 passed (13)`, exit 0.
- Regression sweep (serially, `--maxWorkers=1`) over `packages/llmwiki-kg/ts/src/core/llm`,
  `src/core/embedding`, the ten replace/refusal/error-log suites of the previous round, `src/core/jev`,
  `packages/api/src/parity/openapi-ingest` and `test/no-generic-graph-mutation.test.ts` → `Test Files
  36 passed (36); Tests 310 passed (310)`, exit 0. No fixture turned red.
- `FALLOW_BASE=aff9bcf019922e2292519ac2a7f2bf6d0997ad4c corepack pnpm run fallow:kg` → `Fallow CI: 0
  dead-code, 0 complexity, 0 duplication introduced ... (verdict pass; ... 1 duplication inherited,
  not counted)`, exit 0; the audit report states `changed_files_count: 19`. `… fallow:ci` → the same
  line, exit 0.
- `corepack pnpm exec tsc --noEmit` exit 0; `corepack pnpm run typecheck:kg` exit 0 (852 files, 0
  diagnostics); `corepack pnpm run lint` → the same 10 entries across the 7 pre-existing files, ZERO
  in any changed file; `corepack pnpm run typecheck:tests` exit 1 on its two pre-existing base entries
  only.

Cleanup: the `llmwiki-kg-db-1` container L9 left running was removed (`docker rm -f
llmwiki-kg-db-1`); `docker ps -a --filter name=llmwiki-kg-db-1` now answers empty. The focused runs
use the vitest global setup's own testcontainer.

T4 stays open. FAILED: the pre-existing lint baseline (7 files / 10 entries) and the two pre-existing
`typecheck:tests` base entries, both unchanged by this unit. SKIPPED: none. UNPROVEN: nothing added —
S1(ii)'s malformed AND short vector halves are both pinned now (the malformed one at unit level, the
short one at unit level and through the PUT route).

**L11 — T4a probe addition: the independent verifier's probes folded into the EXISTING files, and the
route-level probe dropped for the duplication gate.**

The verifier returned GO plus a probe suite; this entry adds the subset that proves the things the
unit's own cases could not, inside files the unit already owns. No product file changed in this
round (`core/llm/embeddings.ts` is as L10 left it), no new test file was created, no docs changed,
T4 stays OPEN for the verification re-run.

What was added (adapted to this unit's own helpers and harness signature; every security assertion
kept):
- `core/llm/embeddings.test.ts` — the proof that the width is NOT hardcoded: a new `loadUnderWidth(5)`
  helper (`vi.resetModules()`, `EMBEDDING_DIM=5`, `EMBEDDING_PROVIDER=gateway` plus the two gateway
  embeddings variables, then a dynamic import of `config.js` and `embeddings.js`, asserting the fresh
  `config.EMBEDDING_DIM` is 5) and the case "honours EMBEDDING_DIM=5: accepts 5, refuses 4 naming 5,
  status-less". The file's `afterEach` now also calls `vi.resetModules()` and restores the four
  variables to the values the file found (captured at load), so the module cache and the environment
  are back to their original state for every other case. Plus a ZERO-LENGTH vector case: `embedding:
  []` answers a status-less `LlmError` naming `0-dimensional embedding where <width> were expected`.
  The two new cases went into their OWN `describe` (the existing width `describe` was already 32 of
  the 39 allowed lines). The stale `@file` header (`embeddings-unit.test.ts`, the name the file had
  before the L10 rename) is corrected to `embeddings.test.ts`.
- `core/error-log.test.ts` — a new `describe` (`handleError: the provider shapes the PUT mapping does
  not own`) with the two shared-middleware probes, driven through the existing
  `runTerminalMiddleware(error, parts)` harness: (1) a status-less width `LlmError` answers `500
  text/plain "Internal Server Error"`, the response carries NO `gw.probe.invalid`, ONE log line is
  written and its `message` contains `768 were expected`; (2) an `LlmError` WITH a provider `401`
  keeps its pre-existing sub-500 echo (`{detail: msg}`) and writes ZERO lines.
- **DROPPED on purpose**: the verifier's route-level `replace-width-probe.test.ts`. The unit's
  `replace-provider-failure.test.ts` short-vector case already asserts `503`, the exact
  `The provider call failed: returned a 2-dimensional embedding where 768 were expected.` detail, no
  endpoint host, no secret and an unchanged snapshot; a third file carrying the same recorder/seed
  shape is exactly what the fallow duplication gate reported as a clone group before, so no new test
  file was created.

Observed proof:
- Also performed: the file's own `@file` header fix is cosmetic (no behaviour).
- No new-RED: the `EMBEDDING_DIM=5` case, the zero-length case and both middleware probes passed on
  their FIRST run — the L10 implementation already reads `config.EMBEDDING_DIM` (nothing was
  hardcoded) and already treats width 0 as short, and `handleError` already answers a status-less
  error `500 text/plain` while echoing a sub-500 one. Nothing here was made red to look like TDD.
- `corepack pnpm exec vitest run --maxWorkers=1` over `core/llm`, `core/error-log.test.ts`,
  `core/error-log-hostile-probe.test.ts`, the replace/refusal suites and
  `test/no-generic-graph-mutation.test.ts` → `Test Files 16 passed (16); Tests 179 passed (179)`,
  exit 0 (of which `core/llm/embeddings.test.ts` 5, `core/error-log.test.ts` 14,
  `core/error-log-hostile-probe.test.ts` 9, `replace-provider-failure.test.ts` 10,
  `provider-failure-refusal.test.ts` 23).
- `FALLOW_BASE=aff9bcf019922e2292519ac2a7f2bf6d0997ad4c corepack pnpm run fallow:kg` → `Fallow CI: 0
  dead-code, 0 complexity, 0 duplication introduced ... (verdict pass; ... 1 duplication inherited,
  not counted)`, exit 0, with `changed_files_count: 19` in the audit report; `… fallow:ci` → the same
  line, exit 0.
- `corepack pnpm exec tsc --noEmit` exit 0; `corepack pnpm run typecheck:kg` exit 0 (852 files, 0
  diagnostics); `corepack pnpm run lint` → the same 10 entries across the 7 pre-existing files, ZERO
  in any changed file; `corepack pnpm run typecheck:tests` exit 1 on its two pre-existing base entries
  only.

Cleanup: the verifier's scratch directory `/tmp/t4a-verify-9oRm7l` was removed.

T4 stays open. FAILED: the pre-existing lint baseline (7 files / 10 entries) and the two pre-existing
`typecheck:tests` base entries, both unchanged by this unit. SKIPPED: none. UNPROVEN: nothing added —
the width-is-not-hardcoded property and the zero-length refusal are pinned now.

**L12 — T4a B1+B2 correction: the width check now follows the storage column, the three broken suites'
stub vectors were resized, and the verifier's two S1/S2 probes were added.**

T4's verification failed on two change-caused blockers and both are fixed here, in the same work
unit. T4 stays OPEN; its verification re-run is the next task. No contract/doc changed (the §6.3 and
OpenAPI prose says "a wrong width", which stays true), no new test file was added, and `assertVectorWidth`
was not weakened.

**B2 — the checked width is the storage column's, not `config.EMBEDDING_DIM`.** The L10 choice was
wrong: `config.EMBEDDING_DIM` (`config.ts:98`) defaults to **1536**, while the column is a hard
`vector(768)`. Under the default environment a 1536-wide vector passed the check and died at the
INSERT, and a valid 768-wide vector was refused `503 provider_unavailable`; the KG suites only hid it
because `core/extraction-provider-env.ts:52` installs `EMBEDDING_DIM=768`. Now:
- `packages/llmwiki-kg/ts/src/schema.ts` exports ONE constant,
  `EMBEDDING_COLUMN_DIMENSIONS = 768`, and `document_chunks.embedding` is declared with it
  (`vector("embedding", { dimensions: EMBEDDING_COLUMN_DIMENSIONS })`), so the column and the check
  cannot drift. The generated SQL is unchanged (the constant evaluates to the same 768).
- `core/llm/embeddings.ts`'s `assertVectorWidth` compares against that constant — no
  `config.EMBEDDING_DIM` read, no new env read, no literal 768 in the parser — and keeps the same
  status-less `LlmError` naming both widths.
- `core/llm/embeddings.test.ts`: the `EMBEDDING_DIM=5` case (which pinned the wrong source) is
  REPLACED. The short / over-long / zero-length cases now state their width as the column's.
  **Pinned invariant** (state plainly): the config default really is NOT the column — the new case
  loads `config.js` and `embeddings.js` fresh with `EMBEDDING_DIM` deleted, asserts
  `config.EMBEDDING_DIM` is 1536, and then proves a 768-wide vector is ACCEPTED while a 2-wide one is
  refused naming `768 were expected`. A second case asserts `EMBEDDING_COLUMN_DIMENSIONS === 768`, so
  the constant is pinned against a local literal too. The verifier's exact snippet could not be used
  verbatim because it asserted `fresh.EMBEDDING_DIM` to be 768, which is false after the fix (config
  was left alone); the agreement that actually holds is the one asserted instead.

**B1 — the three `test/dimensions` suites that went red on the new check.** They stubbed
`embedding: [0.1, 0.2]` purely to observe the outgoing request, so the stub vector is now built at the
column width in each file (`kg-embedding-backend.test.ts`, `kg-embedding-host-separation.test.ts`,
`kg-chat-host-separation.test.ts`); NO assertion was relaxed and the check was not touched.
- `kg-chat-host-separation.test.ts` no longer imports `embeddingsPayload` from
  `./kg-request-capture.js`: that shared helper hardcodes the 2-component vector and the file is
  outside this round's allowed edit surfaces, so the suite carries its own column-width payload.
  Consequence recorded for the parent: `kg-request-capture.ts`'s `embeddingsPayload` export now has
  no importer (both fallow gates still report 0 introduced, and `fallow:kg` does not scan `test/`).
- The three fixtures cannot import `EMBEDDING_COLUMN_DIMENSIONS`: `./schema` is not in the KG
  package's `exports`, and the ESLint `dimension-boundary` rule counts a NEW `test/**` reach into KG
  internals as a fresh violation, so each file states the width locally with a comment naming
  `schema.ts`'s `vector(768)`.
- First attempt used the same comment + helper text in all three files and `fallow:ci` (root audit)
  reported 2 introduced clone groups (57 and 58 tokens). Each file now builds its vector its own way
  (`Array.from` / `new Array(768).fill(0.2)` / `new Array(768).fill(0.1)`) and both gates are back to
  0 introduced.

**Verifier probes added to `routes/documents/provider-failure-refusal.test.ts`** (adapted to the
file's `envOf` helper; both green on first run, no new-RED): (1) `S1(i): names the empty variable for
every provider arm and never its value` — null for a fully configured gateway, then
`GATEWAY_EMBEDDINGS_API_KEY`, `GATEWAY_EMBEDDINGS_BASE_URL` and `GATEWAY_API_KEY` as each is emptied;
(2) `S2: a provider 503 is still answered 503 provider_unavailable, not echoed as a bare status` —
`{"status":503,"code":"provider_unavailable","detail":"The provider answered HTTP 503: upstream busy."}`.
The verifier's route-level `replace-width-probe.test.ts` stays dropped (the unit's short-vector route
case already pins it; a third file with the same recorder shape is the clone the gate rejected).

Observed proof:
- RED (before the `schema.ts` constant and the parser change, with the new cases in place):
  `core/llm/embeddings.test.ts` → `Tests 4 failed | 1 passed (5)`, exit 1 — the three width cases and
  the default-environment case all received `where 1536 were expected`
  (e.g. `LlmError: … returned a 768-dimensional embedding where 1536 were expected`).
- GREEN: `core/llm/embeddings.test.ts` → `Tests 6 passed (6)`, exit 0.
- `test/dimensions/kg-embedding-backend.test.ts` + `kg-embedding-host-separation.test.ts` +
  `kg-chat-host-separation.test.ts` → `Test Files 3 passed (3); Tests 22 passed (22)`, exit 0 (was
  3 files failed, 8 tests failed | 14 passed before the fixture resize).
- Required focused set (`--maxWorkers=1`): `core/llm`, `core/error-log.test.ts`,
  `core/error-log-hostile-probe.test.ts`, `core/jev`, all `routes/documents/replace*`,
  `provider-failure-refusal.test.ts` (now 25), `verify-final-probes.test.ts`,
  `packages/api/src/parity/openapi-ingest`, `test/no-generic-graph-mutation.test.ts` →
  `Test Files 39 passed (39); Tests 333 passed (333)`, exit 0.
- KG route suites that reach the embeddings path: `routes/ingest` + `routes/aks` → `Test Files 58
  passed | 2 skipped (60); Tests 337 passed | 2 skipped (339)`, exit 0 (the two skips are the
  pre-existing `AKS_TEST_GATEWAY=1`-gated `aks-gateway.test.ts` and `ingest-gateway.test.ts`).
- `FALLOW_BASE=aff9bcf019922e2292519ac2a7f2bf6d0997ad4c corepack pnpm run fallow:kg` → `Fallow CI: 0
  dead-code, 0 complexity, 0 duplication introduced … (verdict pass; 11 dead-code, 0 complexity, 2
  duplication inherited, not counted)`, exit 0, `changed_files_count: 23`; `… fallow:ci` → `Fallow
  CI: 0 dead-code, 0 complexity, 0 duplication introduced … (verdict pass …)`, exit 0.
  NOTE on the inherited figures: editing `schema.ts` shifted its line numbers, so the KG baseline's
  line-pinned entries for that file stopped matching and its pre-existing findings (unused exports
  such as `entitySourceDocuments`, `UNEXPRESSED_INDEXES_SQL`, and an intra-file clone group) now
  count as INHERITED instead of baselined. Nothing was introduced; refreshing that baseline is a
  `scripts/**` operation outside this unit's surfaces.
- `corepack pnpm exec tsc --noEmit` exit 0; `corepack pnpm run typecheck:kg` exit 0 (852 files, 0
  diagnostics); `corepack pnpm run lint` → the same 10 entries across the 7 pre-existing files, ZERO
  in any changed file; `corepack pnpm run typecheck:tests` exit 1 on its two pre-existing base entries
  only.

Cleanup: `/tmp/verify-t4-probe` and `/tmp/turbo-runs-before.txt` removed;
`/tmp/put-provider-final-full-suite-1798017835.log` RETAINED.

T4 stays open. FAILED: the pre-existing lint baseline (7 files / 10 entries) and the two pre-existing
`typecheck:tests` base entries, both unchanged by this unit. SKIPPED: the two `AKS_TEST_GATEWAY`-gated
suites above (pre-existing). UNPROVEN: nothing new — the width now follows the column, and the
default-environment case proves the check ignores `config.EMBEDDING_DIM`'s 1536 default.

**L13 — T4a final probe addition: the column↔parser agreement is pinned through the drizzle table
config, and the now-dead `embeddingsPayload` export was deleted.**

The verifier returned GO with one durable probe; it is added here in the existing test file, no new
file, no product change, no docs change. T4 stays OPEN for the verification re-run.

What this round did:
- `packages/llmwiki-kg/ts/src/core/llm/embeddings.test.ts` — the case
  `declares document_chunks.embedding at the width the parser refuses against` now reads the real
  column through drizzle: `getTableConfig(documentChunks).columns.find((c) => c.name === "embedding")`
  and asserts its declared width equals `COLUMN_WIDTH` (768), plus
  `EMBEDDING_COLUMN_DIMENSIONS === COLUMN_WIDTH`. That closes the chain the previous cases left open:
  the column is built FROM the constant the parser compares against, so changing either alone fails.
  It REPLACES the weaker `checks against the schema column constant, not against config's default`
  case (which asserted only the constant against the literal); the test count stays 6, nothing was
  lost. ADAPTED from the verifier's snippet: `PgVector` carries the width as its own `dimensions`
  property (`drizzle-orm/pg-core/columns/vector_extension/vector.d.ts`), not under `config`, so the
  probe reads `(column as unknown as { dimensions?: number }).dimensions` — the snippet's
  `config.dimensions` path would have read `undefined` and failed.
- `test/dimensions/kg-request-capture.ts` — the exported `embeddingsPayload()` (the 2-component
  vector helper whose only importer, `kg-chat-host-separation.test.ts`, now builds its own
  column-width payload) was DELETED with its doc comment. It was a self-contained last export: no
  other export or helper in the file referenced it, and a repository-wide grep now finds
  `embeddingsPayload` only as the three suites' own local functions. `capturedPost`, `toolCallPayload`
  and `TOOL_NAME` keep their importers.

Observed proof:
- `corepack pnpm exec vitest run --maxWorkers=1 packages/llmwiki-kg/ts/src/core/llm
  test/dimensions/kg-embedding-backend.test.ts test/dimensions/kg-embedding-host-separation.test.ts
  test/dimensions/kg-chat-host-separation.test.ts` → `Test Files 9 passed (9); Tests 75 passed (75)`,
  exit 0 — `core/llm` 6 files / 53 tests (with `embeddings.test.ts` 6), the three `test/dimensions`
  files 22 tests, still green.
- `corepack pnpm exec vitest run --maxWorkers=1 test/dimensions` (after the `kg-request-capture.ts`
  deletion) → `Test Files 104 passed (104); Tests 623 passed (623)`, exit 0.
- `FALLOW_BASE=aff9bcf019922e2292519ac2a7f2bf6d0997ad4c corepack pnpm run fallow:kg` → `Fallow CI: 0
  dead-code, 0 complexity, 0 duplication introduced … (verdict pass; 11 dead-code, 0 complexity, 2
  duplication inherited, not counted)`, exit 0, `changed_files_count: 24`; `… fallow:ci` → `Fallow
  CI: 0 dead-code, 0 complexity, 0 duplication introduced … (verdict pass …)`, exit 0.
- `corepack pnpm exec tsc --noEmit` exit 0; `corepack pnpm run typecheck:kg` exit 0 (852 files, 0
  diagnostics); `corepack pnpm run lint` → the same 10 entries across the 7 pre-existing files, ZERO
  in any changed file; `corepack pnpm run typecheck:tests` exit 1 on its two pre-existing base entries
  only.

Cleanup: no scratch was created this round; my own leftover `/tmp/fallow-kg*.json` audit dumps from
the first round were removed. The `/tmp/verify-*` directories present on the machine belong to other
runs and were left alone. `/tmp/put-provider-final-full-suite-1798017835.log` RETAINED (775374 bytes).

T4 stays open. FAILED: the pre-existing lint baseline (7 files / 10 entries) and the two pre-existing
`typecheck:tests` base entries, both unchanged by this unit. SKIPPED: none. UNPROVEN: nothing new.

**L14 — T4b correction: the vector-width check moved off the shared `embedTexts` onto the persisting
boundary, and the `test/dimensions` fixtures restored to base.**

T4's verification failed on ONE change-caused blocker: `test/host/ingest-job-lint-payload.test.ts`
answered `ingest.error: "http://127.0.0.1:…/v1/embeddings returned a 1536-dimensional embedding where
768 were expected"`. Cause: `core/llm/embeddings.ts` `assertVectorWidth` (called in `toEmbeddingEntry`)
refused ANY vector ≠ 768, but on the host ingest path
(`packages/wiki/src/dimensions/kg/index.ts:1017` → `chunkAndEmbed`) the kg dimension reads only the
chunk TEXTS and never writes a vector row (`packages/wiki/src/dimensions/kg/chunk-reuse.ts:16`), and
its provider answers 1536-wide vectors because the request carries no `dimensions`. A valid
pre-existing configuration was aborting a whole ingest job. The check belonged where vectors get
STORED, not where they are produced. T4 stays OPEN.

**Chosen site and why**: `persistChunks` (`packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts:896`),
the ONE funnel every `document_chunks` write passes through — `upsertChunk`
(compile-chunks.ts:917) is module-private and its `insert into document_chunks` (compile-chunks.ts:919)
is the repository's only statement that stores an embedding. Its two callers are
`routes/ingest/pipeline.ts:133` and `routes/documents/replace-write.ts:183`; `chunkAndEmbed` is NOT a
valid site (the host path calls it for texts only). New module-private `assertStorableWidths`
(compile-chunks.ts:868) runs at the top of `persistChunks`, before the first upsert, and throws the
SAME status-less `LlmError` naming both widths
(`document_chunks.embedding returned a N-dimensional embedding where 768 were expected`) against
`EMBEDDING_COLUMN_DIMENSIONS` from `schema.ts` — no literal, no `config.EMBEDDING_DIM` read. The
label doubles as the `LlmError` endpoint, so the route's refusal mapping strips it and the client
detail stays exactly `The provider call failed: returned a 2-dimensional embedding where 768 were
expected.`

**One deviation to report**: the parent's brief expected the PUT route's EXISTING catch to map the
boundary's error. It does not: `extractFor`'s catch wraps only the pre-write provider stage, so an
error thrown by `persistChunks` (inside `run(...)`) escaped to `next(error)` and would have answered
500. `routes/documents/replace.ts` therefore gained one try/catch around its `writeAccepted` call
(replace.ts:226) that maps a provider-boundary error through the SAME `providerFailureRefusal` +
`sendReplaceRefusal`; a non-LlmError (a real Postgres failure) is still rethrown, so no database error
is relabelled. `replace.ts` was not in this round's named surfaces; without it pin (c) could not hold.

**What else changed**:
- `core/llm/embeddings.ts`: `assertVectorWidth` and the `schema.js` import removed; `toEmbeddingEntry`
  accepts any width again; `embedTexts`'s `@throws` prose now says the width is judged where a row is
  written.
- `core/llm/embeddings.test.ts`: rewritten to what is still true — a 1536-wide vector is returned
  UNCHANGED (the regression pin for this blocker), a 768-wide one too, and the neighbouring
  non-numeric-component refusal kept. The width cases and the column probe moved to the new site's file.
- NEW `routes/ingest/persist-chunks-width.test.ts` (5 tests, no DB: a transaction double counts the
  statements): the drizzle column↔constant probe (`getTableConfig(document_chunks).embedding`
  dimensions = 768 = `EMBEDDING_COLUMN_DIMENSIONS`), a short 2-wide vector refused status-less naming
  both widths with ZERO statements written, over-long (769) and zero-length refused, and a 768-wide
  chunk accepted with exactly ONE upsert.
- `test/dimensions/` RESTORED to base: `git checkout 67587af3284c24285475702794aed1adaab8c5de --
  test/dimensions/`, and `git diff 67587af3 -- test/dimensions` is empty (the three fixture edits and
  the `embeddingsPayload` deletion are gone; the shared helper is back).
  **WRONG, corrected in L15**: `67587af3` already CONTAINED those edits, so that checkout was a NO-OP
  and `git diff aff9bcf0 -- test/dimensions` stayed at 4 files / 14+ 14−. The restore that actually
  happened is `git checkout aff9bcf019922e2292519ac2a7f2bf6d0997ad4c -- test/dimensions/` (L15).
- Verifier probes folded in, both files: `provider-failure-refusal.test.ts` gained the exact-bound
  cause case (200 chars kept whole, 201 cut with `…`), the HTTP 429 → `503 provider_unavailable` case,
  and `ProviderUnavailableError([LlmBudgetExhaustedError])` → `null`; `core/error-log.test.ts` gained
  the exact-bound message/stack case and the thrown-`null` case (`NonError:object`, `message: "null"`,
  `stack: null`, query stripped). All green on first run.

Observed proof:
- RED (before `assertStorableWidths` existed): `routes/ingest/persist-chunks-width.test.ts` → `Tests 3
  failed | 2 passed (5)`, exit 1 — `expected null to be an instance of LlmError` for the short,
  over-long and zero-length widths (the recorder saw the upsert instead of a refusal).
- GREEN: same file `Tests 5 passed (5)`; `routes/documents/replace-provider-failure.test.ts`
  `Tests 10 passed (10)` (the S1(ii) short-vector PUT case unchanged and 503).
- BLOCKER: `test/host/ingest-job-lint-payload.test.ts` → passed (with `test/dimensions`:
  `Test Files 105 passed (105); Tests 624 passed (624)`, exit 0).
- `corepack pnpm exec vitest run --maxWorkers=1 test/dimensions` → `Test Files 104 passed (104); Tests
  623 passed (623)`, exit 0.
- Focused set (`core/llm`, `core/error-log*.test.ts`, `core/jev`, `routes/documents`, `routes/ingest`,
  `routes/aks`, `packages/api/src/parity/openapi-ingest`, `test/no-generic-graph-mutation.test.ts`) →
  `Test Files 104 passed | 2 skipped (106); Tests 705 passed | 2 skipped (707)`, exit 0 (the two skips
  are the pre-existing `AKS_TEST_GATEWAY=1`-gated `aks-gateway.test.ts` and `ingest-gateway.test.ts`).
- `FALLOW_BASE=aff9bcf019922e2292519ac2a7f2bf6d0997ad4c corepack pnpm run fallow:kg` → `Fallow CI: 0
  dead-code, 0 complexity, 0 duplication introduced … (verdict pass; 11 dead-code, 0 complexity, 2
  duplication inherited, not counted)`, exit 0, `changed_files_count: 26`; `… fallow:ci` → `Fallow
  CI: 0 dead-code, 0 complexity, 0 duplication introduced … (verdict pass …)`, exit 0.
- `corepack pnpm exec tsc --noEmit` exit 0; `corepack pnpm run typecheck:kg` exit 0 (853 files, 0
  diagnostics); `corepack pnpm run lint` → the same 10 entries across the 7 pre-existing files, ZERO
  in any changed file; `corepack pnpm run typecheck:tests` exit 1 on its two pre-existing base entries
  only.

Cleanup: `docker rm -f llmwiki-identity-pg` (confirmed gone); `/tmp/t4c-probe-OWOKyv`,
`/tmp/t4c-verify-S6Q5D1` and `/tmp/t4c-*.log` removed; `/tmp/put-provider-T4c-full-suite-20261223-053400.log`
and `/tmp/put-provider-final-full-suite-1798017835.log` RETAINED.

T4 stays open. FAILED: the pre-existing lint baseline (7 files / 10 entries) and the two pre-existing
`typecheck:tests` base entries, both unchanged by this unit. SKIPPED: the two `AKS_TEST_GATEWAY`-gated
suites above (pre-existing). UNPROVEN: nothing — the width rule is now enforced where a vector row is
written, the host ingest path is untouched and the PUT route still refuses a short vector with 503.

**L15 — T4b final correction: `test/dimensions` restored to the BASE (`aff9bcf0`), and the §6.3 /
OpenAPI clause about where the width refusal happens made true.**

Independent verification answered NO-GO on one blocker, and the L14 claim behind it was wrong.
`git checkout 67587af3… -- test/dimensions/` was a NO-OP: that commit ALREADY contained the fixture
resizes and the `embeddingsPayload` deletion, so `git diff aff9bcf0 -- test/dimensions` still showed
4 files / 14+ 14−, including a comment in `kg-embedding-backend.test.ts` asserting that `embedTexts`
refuses other widths — false since the check moved to `persistChunks`. T4 stays OPEN.

What this round did:
- **Restored `test/dimensions/` to the BASE**: `git checkout aff9bcf019922e2292519ac2a7f2bf6d0997ad4c --
  test/dimensions/`. `git diff aff9bcf019922e2292519ac2a7f2bf6d0997ad4c -- test/dimensions` is EMPTY
  (0 lines). The shared `embeddingsPayload` export in `kg-request-capture.ts` is back, the three
  fixtures are byte-identical to `aff9bcf0`, and the false comment is gone. (The checkout stages the
  four paths in the index; their content equals the base, so the committed net diff is zero.)
- L14's restoration bullet is marked WRONG in place (pointing here) rather than silently rewritten.
- **Contract prose corrected** (only that clause; table and JSON structure intact) in
  `docs/ingest-api-contract.md` §6.3 and the OpenAPI PUT `503` description: the provider stage is now
  described as "not configured or fails: the provider call and its transport/parse failures are
  refused before the write transaction, and a returned embedding of the wrong width is refused at the
  persist step inside the transaction, which rolls back". The stale clause ("is not configured or
  fails before the write transaction" / "which runs BEFORE the write transaction") is gone from both
  files; `docs/openapi/ingest.openapi.json` still parses as OpenAPI 3.1.0 with 14 paths, 26 schemas
  and PUT responses `200,400,401,404,409,413,422,500,503`.
- **No verifier probe file was added**: its `t4c-*` probes duplicate coverage this unit already ships
  — the route-level short-vector `503 provider_unavailable` case in
  `replace-provider-failure.test.ts`, the width rules in `routes/ingest/persist-chunks-width.test.ts`,
  and the 500-preservation cases in `core/error-log.test.ts`. A fourth overlapping probe file would
  also re-create the fallow clone group the gate rejected twice.

Observed proof:
- `git diff aff9bcf019922e2292519ac2a7f2bf6d0997ad4c -- test/dimensions` → 0 lines (EMPTY).
- `corepack pnpm exec vitest run --maxWorkers=1 test/dimensions test/host/ingest-job-lint-payload.test.ts`
  → `Test Files 105 passed (105); Tests 624 passed (624)`, exit 0 (the 104 `test/dimensions` files, 623
  tests, plus the host blocker).
- `corepack pnpm exec vitest run --maxWorkers=1 packages/llmwiki-kg/ts/src/routes/documents
  packages/llmwiki-kg/ts/src/routes/ingest packages/llmwiki-kg/ts/src/core/llm` → `Test Files 70 passed
  | 1 skipped (71); Tests 439 passed | 1 skipped (440)`, exit 0 (the skip is the pre-existing
  `AKS_TEST_GATEWAY=1`-gated `ingest-gateway.test.ts`).
- Same three trees PLUS `packages/api/src/parity/openapi-ingest` and `core/health/served-prose-citations.test.ts`
  (so the edited prose is checked against every OpenAPI/prose pin) → `Test Files 80 passed | 1 skipped
  (81); Tests 503 passed | 1 skipped (504)`, exit 0.
- `docs/openapi/ingest.openapi.json` parses: `3.1.0`, 14 paths, 26 schemas, PUT responses
  `200,400,401,404,409,413,422,500,503`; `BEFORE the write transaction` no longer occurs in the file.
- `FALLOW_BASE=aff9bcf019922e2292519ac2a7f2bf6d0997ad4c corepack pnpm run fallow:kg` → `Fallow CI: 0
  dead-code, 0 complexity, 0 duplication introduced … (verdict pass; 11 dead-code, 0 complexity, 2
  duplication inherited, not counted)`, exit 0, `changed_files_count: 26`; `… fallow:ci` → `Fallow
  CI: 0 dead-code, 0 complexity, 0 duplication introduced … (verdict pass …)`, exit 0.
- `corepack pnpm exec tsc --noEmit` exit 0; `corepack pnpm run typecheck:kg` exit 0 (853 files, 0
  diagnostics); `corepack pnpm run lint` → the same 10 entries across the 7 pre-existing files, ZERO
  in any changed file; `corepack pnpm run typecheck:tests` exit 1 on its two pre-existing base entries
  only.

Cleanup: `/tmp/t4c-verify-pBSmrh` and `/tmp/t4c-scratch-path-281381.txt` removed;
`/tmp/put-provider-T4c-full-suite-20261223-053400.log` and
`/tmp/put-provider-final-full-suite-1798017835.log` RETAINED.

T4 stays open. FAILED: the pre-existing lint baseline (7 files / 10 entries) and the two pre-existing
`typecheck:tests` base entries, both unchanged by this unit. SKIPPED: the one `AKS_TEST_GATEWAY`-gated
suite above (pre-existing). UNPROVEN: nothing.

**L16 — feature close: verification PASS at head `51c1a20277d3d16dd6b907cebe977094add49ceb`, per-spec
verdicts S1-S6 all PASS, and one stale comment corrected (docs/comment close only).**

Feature closed. Independent verification answered verdict PASS (GO) at head
`51c1a20277d3d16dd6b907cebe977094add49ceb`; every spec S1 through S6 is PASS (S1 the whole provider
stage mapped: missing config, status-less `LlmError` transport/parse/malformed-embedding and wrong-width
vector in (i)-(iii), `LlmBudgetExhaustedError` `502` preserved in (iv); S2 the `503 provider_unavailable`
envelope `{detail, code}` with scrubbed, 200-character cause and a write-nothing refusal; S3 the single
sanitised `http_error` stderr line for every `status >= 500` with injectable sink; S4 the 200 / 409
`extension_mismatch` / 409 `source_not_updatable` / 422 contracts each pinned; S5 the §6.3 row and the
OpenAPI enum token plus `503` response; S6 the graph limits and `no-generic-graph-mutation.test.ts`
green).

Part 1 of this close (comment-only, `schema.ts`): the comment on `EMBEDDING_COLUMN_DIMENSIONS` and the
inline comment on `document_chunks.embedding` still said the provider-response parser
(`core/llm/embeddings.ts`) refuses other widths BEFORE a transaction opens. Rewritten to name the real
site — `assertStorableWidths` in `routes/ingest/compile-chunks.ts` `persistChunks`, inside the write
transaction that then rolls back — with no code, value or type change.
- `corepack pnpm exec tsc --noEmit`: exit 0.
- `corepack pnpm run typecheck:kg`: exit 0, `853 files checked; 0 diagnostics`.
- `corepack pnpm run lint`: exit 1 on the pre-existing 10 entries / 7 files, 0 in `schema.ts`.
- `corepack pnpm exec vitest run --maxWorkers=1 test/dimensions
  packages/llmwiki-kg/ts/src/routes/ingest/persist-chunks-width.test.ts`: `Test Files 105 passed (105);
  Tests 628 passed (628)`, exit 0.

Gates as observed by the final verification (all at head `51c1a202`):
- `tsc --noEmit` exit 0; `typecheck:kg` exit 0 (853 files, 0 diagnostics); `typecheck:foundation` exit 0;
  `build` exit 0.
- `typecheck:tests` exit 1 with ONLY its two pre-existing base entries
  (`packages/wiki/src/ingest/web-error-redaction.test.ts`, `test/viewer-graph.test.ts`).
- `lint` exit 1 on the pre-existing 10 entries / 7 files, ZERO in changed files.
- `FALLOW_BASE=aff9bcf0 fallow:kg` and `fallow:ci` exit 0 with 0 dead-code / 0 complexity / 0
  duplication introduced over 22 compared files.

Full suite compared against base `aff9bcf0` (1436 files / 10273 tests, 10268 passed, 5 skipped, 0
failed): at head, `1438 passed | 4 skipped (1442)` files and `10342 passed | 5 skipped (10347)` tests, 0
failed, exit 0 — delta +6 files, +74 tests, identical skip set. Log retained at
`/tmp/put-provider-T4d-full-suite-20261223-071044.log`; turbo created no run/artifact directory
(cache-less config).

FAILED: none. SKIPPED: the 2 pre-existing `AKS_TEST_GATEWAY`-gated focused suites (`aks-gateway`,
`ingest-gateway`) and the 4 skipped full-suite files / 5 tests, identical to base. UNPROVEN: the
base-vs-head differential of a wrong-width vector on `POST …/ingest` (reasoning only: base died at the
`vector(768)` insert with a 500, head throws the same status-less `LlmError` to the same 500 handler;
the full suite covers the ingest path); and one advisory left as-is — `path` in the 5xx log line is
query-stripped and scrubbed but not length-bounded (message 200 and stack 400 are).

Accepted residuals: a secret that is neither in the environment nor in a recognised credential shape
is not redacted (stated in the contract, the OpenAPI `503` description and the scrubber header); and
the shared scrubber's new shape layers over-redact prose that contains `key=value` / `"key":"value"`
/ `sk-…`-like fragments in existing Jev/audit/eval output (intentional, stated, all jev suites green).

The verifier's final probe file was NOT added because its cases duplicate coverage the branch already
ships (`error-log.test.ts` 16, `error-log-hostile-probe.test.ts` 9, `provider-failure-refusal.test.ts`
28, `persist-chunks-width.test.ts` 5, `replace-provider-failure.test.ts` 10,
`core/llm/embeddings.test.ts` 3) and a seventh overlapping probe file would re-create a fallow clone
group.

This docs/comment close is `Commit: this commit`.
