# Ingest HTTP API contract

The contract a frontend author builds an ingest client against: which surface to call, every
route, every request field, every response status and body, and how the async job model works.

**Read-derived, not executed.** `node_modules` is absent in the worktree this document was
measured in, so no live server was started and no endpoint was curled. Every endpoint in this
document carries a `Provenance:` line, and all of them read `Provenance: read from code`.
Anything that could not be established from code is marked `UNVERIFIED` in
[§10 Gaps](#10-gaps-and-unverified-items) together with the exact command that came back empty.

---

## 1. Head measured at

| Fact | Value | How |
| --- | --- | --- |
| Commit | `ad8013c0e9c6d3022853d505f9986b92ff5701c0` | `git rev-parse HEAD` |
| Branch | `docs/ingest-api-contract` | `git branch --show-current` |
| Date (UTC) | 2026-11-23 | `date -u` → `Mon Nov 23 06:49:25 PM UTC 2026` |
| Node | `v24.21.0` | `node -v` |
| `node_modules` | absent | `ls -d node_modules` → no output |

`git branch -a --list '*flow-surface-parity*'` printed exactly:

```
+ feat/flow-surface-parity
```

**`feat/flow-surface-parity` is in flight** (the leading `+` means it is checked out in another
worktree). It may change this surface. **This document must be re-verified after that branch
lands**; treat every statement below as true only at the commit above.

**Every citation below was re-derived at `5fdf398d`, and what moved them was later commits rather
than a correction.** The lines as the record cited them were exact about the code they then
described; the code is what moved. `16630f78` added the read-only preview to
`api-resolutions.ts` (an import block above the module's constants and body reader, and the preview
itself below the decision routes), `859fc333` edited comments inside that block, and main's
`76cd94a2` added `POST /api/lint` to `api.ts`. So a line number here that disagrees with a copy of
this document is a construct that moved, not a claim that was wrong when it was written. Where a
later commit REPLACED a construct instead of moving it, the passage says so rather than quietly
re-pointing: §3.1 records that the preview route exists because `16630f78` added it, and §5.2 names
`queryStackOf` where the compile route used to call `resolveRequestStack` itself.

---

## 2. The surface decision — read this before writing a client

There are **two** HTTP surfaces with different prefixes. They are served by **one process, one
listener, one port**, and a client reaches them with the same base URL. They are not the same
contract:

| | **Host/viewer surface** | **KG service surface** |
| --- | --- | --- |
| Prefix | `/api/ingest…`, `/api/compile` | `/stacks/:stackId/documents/:doc_id/ingest`, `…/compile` |
| Owner | `packages/api/src/host/api.ts`, `api-resolutions.ts`, `packages/wiki/src/viewer/api-ingest-jobs.ts` | `packages/llmwiki-kg/ts/src/routes/ingest/router.ts` |
| Trust boundary | Origin / `Sec-Fetch-Site`, **fail-CLOSED (403)** | `X-API-Key`, **fail-OPEN when unset** |
| Error envelope | `{"error": {"code", "message"}}` | FastAPI `{"detail": …}` |
| **Frontend contract?** | **YES — target this one** | **NO — internal service surface** |

The trust-boundary and envelope split is stated by the host itself, verbatim
(`packages/api/src/host/server.ts:11-15`):

```
 * | | viewer | knowledge graph |
 * | --- | --- | --- |
 * | Trust boundary | Origin / Sec-Fetch-Site, fail-CLOSED (403) | X-API-Key, fail-OPEN when unset |
 * | `/health` shape | rich counts (`/api/health`) | pinned `{status, service, version}` |
 * | Error envelope | `writeJsonError(code, message)` | FastAPI `{detail}` |
```

and named as a decision at `packages/api/src/host/server.ts:22-28`:

```
 * The chosen boundary is fail-open for the graph routes and fail-closed for the
 * viewer. That is expressed by WHERE each policy runs: the viewer handler applies
 * its origin check to every request it receives, and the graph app is mounted
 * under a path prefix that the viewer never sees.
```

**A frontend client targets `/api/ingest…` and `/api/compile`.** The KG `/stacks/.../ingest`
and `/stacks/.../compile` routes are the knowledge-graph service's own API (a fidelity port of a
Python reference server); they are reachable through the same listener because the host
re-serves the whole graph sub-app, but they are not the frontend contract and they answer a
different, larger, `X-API-Key`-shaped API.

### 2.1 `GRAPH_PATH_PREFIXES`, verbatim, and how the host re-serves a KG path

`GRAPH_PATH_PREFIXES` in `packages/api/src/host/server.ts` (730-738):

```ts
const GRAPH_PATH_PREFIXES = [
  "/domain",
  "/health",
  "/stacks",
  "/aks",
  "/documents",
  "/ingest",
  "/synthesize",
] as const;
```

The predicate that consumes it, `isGraphPath` in `packages/api/src/host/server.ts` (741-747):

```ts
function isGraphPath(url: string | undefined): boolean {
  if (url === undefined) return false;
  const pathname = url.split("?")[0] ?? "/";
  return GRAPH_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}
```

The dispatcher hands any matching request to the graph sub-app, with two exceptions claimed ahead of
that hand-off: `DELETE /stacks/:stackId/sources/:identity` is the compiler's own mutation route, and
`GET /stacks/:stackId/sources` is the source-identity read (§5.10). The listener claims BOTH by
METHOD and PATH SHAPE before the graph app sees them
(`packages/api/src/host/api-source-retraction.ts:154`, the removal's own claim, asked first by
`packages/api/src/host/api-source-identity-read.ts:140`, called from
`packages/api/src/host/server.ts:660`). Every other `/stacks` request still reaches the graph app
(`packages/api/src/host/server.ts:633-638`):

```ts
    if (graph !== undefined && isGraphPath(req.url)) {
      // The graph app is a full Express app; handing it the request keeps its
      // middleware order (cors, 405 shim, json parser) exactly as tested.
      graph(req, res);
      return;
    }
```

and the graph sub-app is `createApp()` from the KG package, constructed with **no arguments**
(`packages/api/src/host/server.ts:578-580`):

```ts
function createGraphApp(): GraphApp {
  return createApp();
}
```

Because matching is on **segment boundaries** (`prefix/`), `/api/ingest` does **not** match the
`/ingest` graph prefix — the leading segment is `api`, not `ingest`. It therefore falls through
to the mutation mount:

- `packages/api/src/host/api.ts:880-883` — `POST /api/ingest`
- `packages/api/src/host/api.ts:885-888` — `POST /api/compile`
- `packages/api/src/host/api-resolutions.ts:60` — `/api/ingest/resolutions`
- `packages/wiki/src/viewer/api-ingest-jobs.ts:53,56` — `GET /api/ingest/jobs` and `GET /api/ingest/jobs/:id`

### 2.2 Both surfaces are the SAME process and the SAME port

One `http.createServer` handler answers everything, dispatching per request
(`packages/api/src/host/server.ts:853-869`, one listener), bound once
(`packages/api/src/host/server.ts:875`):

```ts
  await listenOn(server, port, host);
```

Dispatch order inside that one handler: tenant prefix → MCP → graph (`isGraphPath`) → `/api`
mutation mount → viewer. The `/api` mount is conditional
(`packages/api/src/host/server.ts:642-650`):

```ts
    if (projectRoot !== undefined) {
      handleApiRequest(projectRoot, req, res, apiDeps)
        .then((handled) => {
          if (handled) return;
          viewer(req, res).catch(() => writeFallbackError(res));
        })
        .catch(() => writeFallbackError(res));
      return;
    }
```

> **Consequence for a client:** if the host was started **without a project root**, the `/api`
> mutation mount is absent entirely and `/api/ingest` falls through to the viewer, which answers
> its own 404 — `{"error":{"code":"not_found","message":"POST /api/ingest"}}`
> (`packages/wiki/src/viewer/server.ts:228-231`). A frontend must treat "`POST /api/ingest` returns
> a viewer `not_found`" as "this server was not started to mutate a project", not as "wrong path".

Bind defaults and how they are set:

| Setting | Default | Source |
| --- | --- | --- |
| Host address (library default) | `127.0.0.1` | `packages/api/src/host/server.ts:106-107` (`DEFAULT_HOST_ADDRESS`) |
| Port (library default, only when `port` is `undefined`) | `4173` | `packages/api/src/host/server.ts:104-105` (`DEFAULT_HOST_PORT`) |
| CLI host default | `127.0.0.1` (`LOOPBACK_HOST`) | `packages/api/src/serve-bind.ts:27`, `:62` |
| CLI port default when `--port` is absent | `0` → **OS-assigned ephemeral port** | `packages/api/src/serve-bind.ts:101-108` |
| CLI wiring | `resolveBindConfig` → `startHost({host, port})` | `packages/api/src/main.ts:372`, `:406-409` |
| Container port | `4173` unless `LLMWIKI_PORT` overrides it | `docker/entry.sh:81` |
| Container host | `LLMWIKI_HOST`, else the container's default-route IPv4 (else `127.0.0.1`) | `docker/entry.sh:82`, `default_route_host` at `:56-72` |

**The TypeScript library reads no environment variable for host or port.**
`grep -rn "LLMWIKI_HOST\|LLMWIKI_PORT" --include=*.ts packages/api/src` returns nothing, and the bind
comes from the `host --host/--port` flags (`--host` must be paired with `--allow-lan`,
`packages/api/src/serve-bind.ts:68-74`).

**A container does, through two shell variables that become those flags.** `docker/entry.sh:80-89`
resolves them before it execs the host (`docker/entry.sh:81-82`, quoted):

```bash
  port="${LLMWIKI_PORT:-4173}"
  host="${LLMWIKI_HOST:-$(default_route_host)}"
```

So `LLMWIKI_PORT` **defaults to `4173`**, and `LLMWIKI_HOST` defaults to the container's own
non-internal IPv4, preferring the Docker `eth*` interface and falling back to `127.0.0.1` when no
address resolves (`docker/entry.sh:56-72`). An empty resolved host is the one branch that drops both
`--host` and `--allow-lan` (`docker/entry.sh:83-87`). The compose files forward the same two names:
`LLMWIKI_HOST: ${LLMWIKI_HOST:-127.0.0.1}` (`docker-compose.yml:167`), `LLMWIKI_PORT:
${LLMWIKI_PORT:-4173}` (`docker-compose.hub.yml:71`), `LLMWIKI_HOST` again at
`docker-compose.hub.yml:75`.

> **A frontend cannot hardcode a port.** The CLI's default is an ephemeral port; the readiness
> line printed at startup (`buildReadyUrl`, `packages/api/src/serve-bind.ts:95-98`) is the base URL
> to use. Wildcard binds are rejected (`packages/api/src/serve-bind.ts:77-83`).

### 2.3 Does the first-party frontend call `/api/ingest`? **No.**

The bundled viewer UI does **not** call `/api/ingest` or `/api/compile`. The evidence:

```
$ grep -rn "api/ingest\|api/compile" packages/wiki/src/viewer/assets packages/wiki/src/viewer/shell.ts
(exit 1 — no matches)
```

What the viewer assets do call instead (`grep -rn "fetch(\"/api\|fetch('/api\|fetch(\`/api" packages/wiki/src/viewer/assets/*.js`):

```
packages/wiki/src/viewer/assets/viewer-connections.js:69:    const response = await fetch("/api/graph");
packages/wiki/src/viewer/assets/viewer-graph.js:743:    const res = await fetch('/api/graph', { credentials: 'same-origin' });
```

The viewer's own registered read routes are `/api/pages`, `/api/index`, `/api/health`,
`/api/search`, `/api/graph`, `/api/reviews`, plus the prefix routes `/api/page/`, `/api/source/`
and `/api/ingest/jobs` (`packages/wiki/src/viewer/server.ts:313-317`, `:323-332`, `:342-344`).
Only the job **reads** are ingest-related; nothing in the UI posts an ingest.

**Explicitly stated, because it matters to a client author:** in this repository the first-party
browser UI never posts an ingest. The `/api/ingest` mutation surface has no in-repo browser
caller; its in-repo consumers are the CLI/MCP paths and the test harnesses
(`packages/api/src/host/recovery-host.ts` is a **test-only** HTTP client — every importer of it is
a `*.test.ts` under `packages/api/src/host/`). A frontend built against this document is the
first browser client of that surface, which is exactly why this contract has to be explicit.

### 2.4 Does the re-served KG ingest route enforce `X-API-Key` through the host?

**Yes structurally, but it is fail-OPEN unless `AKS_API_KEY` is set in the process environment.**

The ingest router mounts auth for the whole router (`packages/llmwiki-kg/ts/src/routes/ingest/router.ts:190`):

```ts
  router.use(deps.apiKey);
```

`deps.apiKey` defaults to the process-wide `requireApiKey`
(`packages/llmwiki-kg/ts/src/routes/ingest/router.ts:114-119`, `DEFAULT_DEPENDENCIES`), and the
host constructs the graph app with no overrides (`packages/api/src/host/server.ts:578-580`). The
header name and the comparison (`packages/llmwiki-kg/ts/src/auth.ts:33-40`, `:56-64`):

```ts
function readApiKey(req: Request): string | undefined {
  const value = req.headers["x-api-key"];
```
```ts
    if (readApiKey(req) !== cfg.AKS_API_KEY) {
      res.status(UNAUTHORIZED_STATUS).json({ detail: INVALID_API_KEY_DETAIL });
      return;
    }
```

The open mode is explicit (`packages/llmwiki-kg/ts/src/auth.ts:52-56` — "Pass-through mode —
server is open") and driven by one env var: `AKS_API_KEY` with default `""` and
`authEnabled = AKS_API_KEY !== ""` (`packages/llmwiki-kg/ts/src/config.ts:92-94`, `:332`).

**How a client supplies it:** header `X-API-Key: <raw AKS_API_KEY value>`, no `Bearer` prefix,
compared by exact equality (`packages/llmwiki-kg/ts/src/auth.ts:58-62`). Failure is `401` with
`{"detail": "Invalid or missing API key. Provide it in the X-API-Key header."}`
(`packages/llmwiki-kg/ts/src/auth.ts:20-21`, `:63`).

### 2.5 CORS on each surface

**KG service surface: CORS is configured.** A Starlette-compatible middleware runs first
(`packages/llmwiki-kg/ts/src/server.ts:189-192`):

```ts
function installMiddleware(app: Express): void {
  app.use(cors);
  app.use(createMethodNotAllowed(app));
  app.use(express.json({ strict: false }));
}
```

with `Access-Control-Allow-Origin: "*"` on any request carrying `Origin`
(`packages/llmwiki-kg/ts/src/server.ts:85-87`) and a full preflight answer listing
`ALL_METHODS = "DELETE, GET, HEAD, OPTIONS, PATCH, POST, PUT, QUERY"`
(`packages/llmwiki-kg/ts/src/server.ts:30`, `:126-158`).

**Host/viewer surface (`/api/…`): CORS is NOT configured.** The command that came back empty:

```
$ grep -rn "Access-Control" --include=*.ts packages/wiki/src packages/api/src | grep -v "\.test\."
(no output)
```

Instead of CORS, this surface applies the viewer's hardening headers and a **fail-closed origin
policy** (`packages/api/src/host/api.ts:465-472`):

```ts
function passesOriginPolicy(req: IncomingMessage, res: ServerResponse, deps: ApiDeps): boolean {
  applySecurityHeaders(res);
  if (deps.viewerConfig === undefined) return true;
  if (validateOriginHeaders(req, deps.viewerConfig)) return true;
  writeJsonError(res, 403, "forbidden", "rejected by origin policy");
  return false;
}
```

`validateOriginHeaders` rejects a mismatched `Host`, a cross-origin `Origin`, or
`Sec-Fetch-Site: cross-site` (`packages/wiki/src/viewer/server.ts:388-398`).

> **Consequence, and it is the most likely first integration failure:** a browser client served
> from a different origin than the host gets **403 `forbidden`** on every `/api` mutation, and
> there is no CORS preflight answer on that surface. Serve the frontend from the host's own origin
> (same `Host` and `Origin`, and not `Sec-Fetch-Site: cross-site`).

Also relevant: a body from a `text/plain` content type is still parsed by the bounded reader, but
the origin policy is what gates it — this is stated as a fixed defect in the module header
(`packages/api/src/host/api.ts:29-35`).

---

## 3. How this list was derived, and the counts

Two independent enumerations, one per surface, both from route registrations and dispatch tables
— never from a remembered list.

### 3.1 Host/viewer surface — 10 ingest-related routes

```
$ grep -rn '"/api/ingest\|"/api/compile' --include=*.ts packages/api/src/host packages/wiki/src/viewer --exclude='*.test.ts'
packages/api/src/host/api-resolutions.ts:60:const RESOLUTIONS_PATH = "/api/ingest/resolutions";
packages/api/src/host/api.ts:604:const JOB_PATH_PREFIX = "/api/ingest/jobs/";
packages/api/src/host/api.ts:880:  if (req.method === "POST" && pathname === "/api/ingest") {
packages/api/src/host/api.ts:885:  if (req.method === "POST" && pathname === "/api/compile") {
packages/wiki/src/viewer/api-ingest-jobs.ts:53:export const INGEST_JOBS_PATH = "/api/ingest/jobs";
packages/wiki/src/viewer/api-ingest-jobs.ts:56:export const INGEST_JOBS_PREFIX = "/api/ingest/jobs/";
```

Six path literals from that grep, re-run at `5fdf398d` (only their line numbers moved — the same
six literals), plus the one literal such a grep cannot see (`PREVIEW_PATH_SUFFIX`), expanded
through the dispatch tables into **10 (method, path) pairs**:

- `api.ts:880` → `POST /api/ingest`; `api.ts:885` → `POST /api/compile`
- `JOB_PATH_PREFIX` (`api.ts:604`) + `RETRY_PATH_SUFFIX = "/retry"` (`api.ts:607`) + the method
  switch at `api.ts:854-859` → `DELETE /api/ingest/jobs/:jobId`, `POST /api/ingest/jobs/:jobId/retry`
- `INGEST_JOBS_PATH` / `INGEST_JOBS_PREFIX` (`api-ingest-jobs.ts:53,56`) + the viewer's dispatch
  (`packages/wiki/src/viewer/server.ts:269-271`, registration at `:331`, `:343`) →
  `GET /api/ingest/jobs`, `GET /api/ingest/jobs/:jobId`
- `RESOLUTIONS_PATH` (`api-resolutions.ts:60`) + `DECISIONS = ["justify", "reject"]`
  (`api-resolutions.ts:63`) + `isResolutionRequest` (`:485-488`) → `GET /api/ingest/resolutions`,
  `POST /api/ingest/resolutions/:token/justify`, `POST /api/ingest/resolutions/:token/reject`
- `RESOLUTIONS_PATH` (`api-resolutions.ts:60`) + `PREVIEW_PATH_SUFFIX = "/preview"`
  + `isResolutionRequest` (`:485-488`) →
  `POST /api/ingest/resolutions/:token/preview`

Cross-check that no ingest-related path was missed on this side
(`grep -rn '"/api/.*\(job\|resolution\|threat\)' --include=*.ts packages/api/src/host packages/wiki/src/viewer --exclude='*.test.ts'`,
re-run at `5fdf398d`): the matches are still exactly the four literals listed above, i.e.
`/api/ingest/jobs`, `/api/ingest/jobs/`, `/api/ingest/resolutions`.
**There is no `/api/threat…` route.**

**What that cross-check then measured was accurate, and it was never sufficient.** The grep reads
one line at a time and matches a literal that spells `/api/…` and then `job`, `resolution` or
`threat`; a route this module composes as `RESOLUTIONS_PATH` plus a suffix carries neither, so the
grep returns those same four lines whether that route exists or not — and it returns them today,
with `/preview` in the code. The omission is therefore **drift, not a claim that was false when it
was written**: at the head measured in §1 the preview route did not exist at all
(`git show ad8013c0:packages/api/src/host/api-resolutions.ts` contains no `preview`, and
`docs/openapi/ingest.openapi.json` is not in that tree), and `16630f78` added the route, the handler
and the OpenAPI path. A re-run of the documented grep could not have caught it; the tenth pair above
had to be read out of the module's own `previewTokenOf`.

### 3.2 KG service surface — 46 routes in `createApp()`, 3 ingest-related

```
$ grep -rnE 'router\.(get|post|put|patch|delete|all)\(' --include=*.ts packages/llmwiki-kg/ts/src/routes --exclude='*.test.ts' | wc -l
45
```

The count was re-measured at the head of this revision: the documented grep prints **45**
registrations across eleven route modules (base `abc9c53f` measured 43, since joined by
`POST /stacks/:stackId/compile-kg` §6.4 on `createIngestRouter` and
`POST /stacks/:stackId/contradictions/prose-audit` §6.5 on `createStacksRouter`; the
`PUT /stacks/:stackId/documents/:documentId` §6.3 joined the documents router earlier). The
per-mount rows below are the derivation as this section first recorded it; the enumeration has
grown since (45 registrations now), and the count and the two ingest-router rows were re-read
here. A full per-router re-enumeration is owed by whoever next edits this section.

Output, with the mount prefix from `packages/llmwiki-kg/ts/src/server.ts:222-243` applied:

| Mount | Prefix | Registrations |
| --- | --- | --- |
| `createStacksRouter` | `/stacks` | `POST /`, `GET /`, `GET /:stackId`, `PATCH /:stackId`, `DELETE /:stackId` |
| `createStackGraphRouter` | root | `GET /domain/kg/stacks/{stackId}/graph`, `…/graph/health` (`routes/stack_graph.ts:274-275`) |
| `createAksRouter` | `/aks/v1` | `GET /entities`, `GET /entities/:name`, `GET /traverse`, `POST /context`, `GET /export` (`routes/aks.ts:65-69`) |
| `createPagesRouter` | `/aks/v1/pages` | `GET /:entity_name`, `GET /` (`routes/pages/router.ts:53-54`) |
| `createBackfeedRouter` | `/aks/v1/backfeed` | `POST /flag`, `GET /queue`, `POST /approve`, `POST /reject`, `GET /:item_id` (`routes/backfeed/router.ts:52-57`) |
| `createDocumentsRouter` | root | `POST /stacks/:stackId/documents`, `GET /stacks/:stackId/documents`, `GET …/documents/:doc_id`, `DELETE …/documents/:doc_id`, **`PUT …/documents/:documentId`** (`routes/documents/router.ts:84-114`) |
| **`createIngestRouter`** | root | **`POST /stacks/:stackId/documents/:doc_id/ingest`** (`routes/ingest/router.ts:192`), **`POST /stacks/:stackId/documents/:doc_id/compile`** (`routes/ingest/router.ts:196`), **`POST /stacks/:stackId/compile-kg`** (`routes/ingest/router.ts:199`) |
| `createSynthesizeRouter` | root | `POST /stacks/:stackId/synthesize-descriptions`, `POST /aks/v1/entities/:name/synthesize-description` (`routes/synthesize/router.ts:52-56`) |
| `createReclassifyRouter` | root — mounted **inside** `createIngestRouter`, **not** by `createApp()` (`router.use(createReclassifyRouter(…))`, `routes/ingest/router.ts:190-199`) | `POST /stacks/:stackId/reclassify` (`routes/reclassify/router.ts:167`) |
| `createClassificationLogRouter` | root — mounted **inside** `createIngestRouter`, **not** by `createApp()` (`router.use(createClassificationLogRouter(…))`, `routes/ingest/router.ts:200-207`) | `POST /stacks/:stackId/classification-log/prune` (`routes/classification-log/router.ts:261`) |

**Two of those rows are nested, and the mount column says so.** `installRouters` makes exactly
eight `app.use` calls (`packages/llmwiki-kg/ts/src/server.ts:222-243`); the reclassify and
classification-log routers are mounted by `createIngestRouter` on itself
(`routes/ingest/router.ts:190-207`), so no root-level mount exists for either. That is routing
only — both still answer at the absolute paths they declare, because each module carries its full
path.

**The arithmetic.** The `45` the grep prints is **45 registrations, one per matched line**; the
multi-line `router.post(` at `routes/synthesize/router.ts:53` is its own registration (its path is
on `:54`, and `:52` is a second, separate one written on a single line), so nothing is
double-counted and nothing has to be subtracted. Then add the one route a `router.*` grep cannot
see:

**45 router registrations + `app.get("/health")` (`packages/llmwiki-kg/ts/src/server.ts:196-204`)
= 46 routes mounted by `createApp()`.**

`createKgApp` — the KG package's own standalone app — adds a 47th route *on top of those*,
`app.all(MCP_HTTP_PATH, …)` → `/mcp` (`packages/llmwiki-kg/ts/src/app.ts:81-87`). That belongs to
the KG process's own listener (`packages/llmwiki-kg/ts/src/index.ts:41`), **not to this host**: the
host builds `createApp()` directly (`packages/api/src/host/server.ts:578-580`) and serves its own
`/mcp` (§3.4).

**Ingest-related subset: 3.** Routes whose path contains `ingest`, `compile`, `job`, `resolution`
or `threat`:

```
$ grep -rnE 'router\.(get|post|put|patch|delete|all)\(\s*"[^"]*(threat|job|resolution)' --include=*.ts packages/llmwiki-kg/ts/src/routes --exclude='*.test.ts' | wc -l
0
```

Zero: the KG service has **no** job route, **no** resolution route and **no** threat route. Its
only path-keyword ingest routes are the three pipeline routes registered by `createIngestRouter`:
the two per-document phases and the whole-stack `compile-kg` compile (§6.4).

### 3.3 Totals

| Surface | Ingest-related endpoints |
| --- | --- |
| Host/viewer `/api` (REST) | **10** |
| KG service `/stacks/.../documents/...` and `/stacks/:stackId/compile-kg` | **3** |
| **Total in this contract** | **13** |
| Host `/mcp` — MCP/JSON-RPC transport (§3.4): reachable and ingest-capable, **not** this contract | **1** |
| **Ingest-capable request paths on the host's one port** | **14** |

Five more routes are *adjacent* (document upload, source replacement, reclassify,
classification-log prune, synthesize) and are listed in
[§7](#7-adjacent-routes-documented-but-not-part-of-the-contract) so nothing is hidden, but they are
not part of the 13.

### 3.4 The ingest entry point that is **not** REST: `/mcp`

The host's listener serves one further ingest-capable request path. It is in this population
**only so the list is complete**: it is a **JSON-RPC/MCP transport, not part of this REST
contract**, and **a frontend client must not target it** — its bodies are MCP protocol frames, not
resources, and nothing a browser needs lives behind it.

**Registration.** One constant, so the mount and the path test cannot drift:
`export const MCP_HTTP_PATH = "/mcp";` (`packages/api/src/host/mcp-http.ts:91-92`), with its
predicate beside it (`isMcpHttpPath`, `mcp-http.ts:125-130`).

**Mount.** Built only when the host serves a project *and* an MCP server factory was supplied —
`createMcpHttpHandler(options.mcpServerFactory, host, boundPortHolder)`
(`packages/api/src/host/server.ts:845-852`), handed to the dispatcher at `:864`, and **claimed
before the graph and before the viewer** (`packages/api/src/host/server.ts:626-631`), because the
viewer registers no `/mcp` and would otherwise answer its own 404. Without a project root the route
is simply absent; `/mcp` then falls through to the viewer's `404`
(`packages/wiki/src/viewer/server.ts:228-231`).

**Why it counts as ingest-capable.** The tool union it serves names the ingest tools themselves —
`ingest_source`, `compile_wiki`, `ingest_jobs_list`, `ingest_job_status`, `ingest_job_delete`
(`WIKI_MCP_TOOL_NAMES`, `packages/wiki/src/mcp/tool-names.ts`), registered in
`packages/wiki/src/mcp/tools.ts` (`registerIngestTool` for `ingest_source`,
`registerCompileTool` for `compile_wiki`), and
composed into the union server. An `ingest_source`
call reaches the same service `POST /api/ingest` reaches; it is a different **transport**, not a
different capability.

**What it answers, stated so nobody mistakes it for REST.** `GET` and `POST` reach the transport;
`DELETE` answers `405` with `Allow: GET, POST` (`packages/api/src/host/mcp-http.ts:240-247`). The
body is bounded at 1 MiB (`mcp-http.ts:95-101`), and an absent or unparseable JSON body answers
`400` with the JSON-RPC parse error
`{"jsonrpc":"2.0","error":{"code":-32700,"message":"Parse error: body must be a JSON object"},"id":null}`
(`mcp-http.ts:103-108`, `:217-222`). Its policy is the **graph's** `X-API-Key`, not the viewer's
origin policy — fail-open when `AKS_API_KEY` is unset (`mcp-http.ts:59-74`, `:143-144`, `:236-238`).

---

## 4. Endpoint index

| # | Surface | Method | Path as written in code | Effective served path | Handler | Purpose |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | host | POST | `"/api/ingest"` | `POST /api/ingest` | `handleIngest`, `packages/api/src/host/api.ts:263` | Ingest one source **and** compile the wiki in one call (or queue it with `async:true`) |
| 2 | host | POST | `"/api/compile"` | `POST /api/compile` | `handleCompile`, `packages/api/src/host/api.ts:494` | Compile the wiki from `sources/` without ingesting; query-string only, optional `?mode=changed\|all` (default `changed`, `all` full; any invalid or blank value answers `400 invalid_request`) (§5.2) |
| 3 | host | GET | `INGEST_JOBS_PATH` | `GET /api/ingest/jobs` | `handleApiIngestJobs`, `packages/wiki/src/viewer/api-ingest-jobs.ts:220` | List ingest jobs this host knows |
| 4 | host | GET | `INGEST_JOBS_PREFIX` | `GET /api/ingest/jobs/:jobId` | `writeOneJob`, `packages/wiki/src/viewer/api-ingest-jobs.ts:331` | One job's state, with a derived `statusReason` |
| 5 | host | DELETE | `JOB_PATH_PREFIX` | `DELETE /api/ingest/jobs/:jobId` | `handleJobDelete`, `packages/api/src/host/api.ts:752` | Clear a settled job row |
| 6 | host | POST | `JOB_PATH_PREFIX + "/retry"` | `POST /api/ingest/jobs/:jobId/retry` | `handleJobRetry`, `packages/api/src/host/api.ts:804` | Re-run a settled job's source as a **new** job |
| 7 | host | GET | `RESOLUTIONS_PATH` | `GET /api/ingest/resolutions?stackId=` | `handleList`, `packages/api/src/host/api-resolutions.ts:206` | List the blocked ingests waiting on a human |
| 8 | host | POST | `${RESOLUTIONS_PATH}/:token` + `PREVIEW_PATH_SUFFIX` | `POST /api/ingest/resolutions/:token/preview` | `handlePreview`, `packages/api/src/host/api-resolutions.ts:462` | Read what a held artifact **would** commit, without committing it: the pending question, the evidence each key stands on, the per-finding `remediation`, and the held write as `{slug, writeStatus}`. **No request body is read and nothing is written** — a refusal reuses §5.8's `resolution_refused` envelope |
| 9 | host | POST | `${RESOLUTIONS_PATH}/:token/justify` | `POST /api/ingest/resolutions/:token/justify` | `handleDecision`, `packages/api/src/host/api-resolutions.ts:279` | Accept the block: publish the held artifact |
| 10 | host | POST | `${RESOLUTIONS_PATH}/:token/reject` | `POST /api/ingest/resolutions/:token/reject` | `handleDecision`, `packages/api/src/host/api-resolutions.ts:279` | Refuse the block, name the change |
| 11 | KG | POST | `"/stacks/:stackId/documents/:doc_id/ingest"` | `POST /stacks/:stackId/documents/:doc_id/ingest` | `createIngestHandler`, `packages/llmwiki-kg/ts/src/routes/ingest/router.ts:192` | Phase one: chunk + embed a stored document |
| 12 | KG | POST | `"/stacks/:stackId/documents/:doc_id/compile"` | `POST /stacks/:stackId/documents/:doc_id/compile` | `createCompileHandler`, `packages/llmwiki-kg/ts/src/routes/ingest/router.ts:196` | Phase two: extract the graph from stored chunks; optional `?mode=changed\|all` (default `changed`, `all` full; invalid answers `422 literal_error` at `["query","mode"]`) (§6.2) |
| 13 | host — MCP transport | GET, POST | `MCP_HTTP_PATH` | `GET /mcp`, `POST /mcp` | `handleMcpHttp`, `packages/api/src/host/mcp-http.ts:231` | **JSON-RPC/MCP over HTTP — NOT this contract; a frontend must not target it** (§3.4). `DELETE` → `405` |
| 14 | host — compiler mount | DELETE | `RETRACTION_PATH` | `DELETE /stacks/:stackId/sources/:identity` | `handleSourceRetractionRequest`, `packages/api/src/host/api-source-retraction.ts:251` | Remove a source from **both** dimensions — its graph rows and its `stack_documents` row are deleted, and the wiki dimension's own source row is marked retracted so it stops being listed — and enqueue the reconciliation compile: `202` with `{deleted, jobId}`. `:identity` is **either** the verbatim `storage_path` — a path two rows share still answers `409 ambiguous_source`, and nothing it answers today changed — **or** one `documentId` from §5.10, which names exactly one row, deletes that row alone, and can never answer `409`. **One additive member, and only in one case.** A `documentId` removal that hits a `storage_path` shared with another row cannot narrow the chunk ledger to the row it deletes, so the ledger is deliberately left alone, and the `202` body carries `notCleaned` — an array of `{table, source, rows, reason}` — so the body is `{"deleted":"<documentId>","jobId":"…","notCleaned":[{"table":"wiki.kg_extracted_chunks","source":"<storage_path>","rows":<n>,"reason":"the chunk ledger is keyed by (stack_id, source, content_hash) and carries no document row id, so the marks of one row cannot be separated from the surviving row's; they are left in place"}]}`: `table` names `wiki.kg_extracted_chunks`, `source` is the shared `storage_path`, `rows` is the real count of ledger rows for that `(stack, source)` left in place, and `reason` is that sentence verbatim. In **every other case** — the locator form and a sole-row `documentId` — the member is **absent, not an empty array**: the body is exactly `{deleted, jobId}` and a client branches on absent-versus-present, never on the array's length |
| 15 | host — compiler mount | GET | `READ_PATH` | `GET /stacks/:stackId/sources` | `claimSourceRoutes`, `packages/api/src/host/api-source-identity-read.ts` | Read one entry per document row the Stack holds: `200` with `{sources:[{documentId,storagePath,sourceIdentity,state}]}`, where `storagePath` is the verbatim stored value the removal route takes as its input, and both ledger members are `null` for an upload. A host with no database answers the removal route's existing `503 retraction_requires_stack`, never an empty array (§5.10) |
| 16 | KG | PUT | `"/stacks/:stackId/documents/:documentId"` | `PUT /stacks/:stackId/documents/:documentId` | `createReplaceHandler`, `packages/llmwiki-kg/ts/src/routes/documents/router.ts:105` | **Adjacent, not part of the 13**: replace a source in place (new bytes, same `documentId`), reconcile the graph subjects the document no longer states, and update the matching `wiki.source_documents` row in the same transaction (§6.3) |
| 17 | KG | POST | `"/stacks/:stackId/compile-kg"` | `POST /stacks/:stackId/compile-kg` | `createCompileKgHandler`, `packages/llmwiki-kg/ts/src/routes/ingest/router.ts:199` | Whole-stack compile: every live document of the Stack, sequentially, under the compile lock; optional `?mode=changed\|all` (default `changed`, `all` full; invalid answers `400 invalid_request`), answering the `{error:{code,message}}` contract envelope (§6.4) |
| 18 | host | POST | `"/api/compile/jobs"` | `POST /api/compile/jobs` | `claimCompileJobRoutes` → `handleCompileJobCreate`, `packages/api/src/host/compile-jobs/compile-job-routes.ts:118` (accepted through `acceptAsyncCompile`, `api-compile-jobs.ts:267`) | Accept a whole-Stack recompile as a durable compile job: optional `?mode=changed\|all` (default `changed`, invalid `400 invalid_request`), `202` with five queued steps, `409 busy` without creating a job, `503 jobs_unavailable` unwired (§5.11) |
| 19 | host | GET | `"/api/compile/jobs"` | `GET /api/compile/jobs` | `handleCompileJobList`, `packages/api/src/host/compile-jobs/compile-job-routes.ts:171` | List a Stack's compile jobs, newest transition first, capped at 50 (§5.11) |
| 20 | host | GET | `COMPILE_JOB_PATH_PREFIX` (`"/api/compile/jobs/"`, `compile-job-routes.ts:37`) | `GET /api/compile/jobs/:jobId` | `handleCompileJobRead`, `packages/api/src/host/compile-jobs/compile-job-routes.ts:195` | One compile job's derived view, with `statusReason`/`stalledSince` attached on read (§5.11) |

---

## 5. Host surface (`/api/…`) — the frontend contract

Most responses on this surface are written by `writeJson` / `writeJsonError`
(`packages/wiki/src/viewer/respond.ts:21-35`):

```ts
export function writeJson(res: ServerResponse, status: number, body: unknown): void {
```
```ts
export function writeJsonError(
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
): void {
  writeJson(res, status, { error: { code, message } });
```

So when a **route** answers an error itself, the envelope is
`{"error":{"code":"…","message":"…"}}` — not the FastAPI `{"detail": …}` shape the KG surface
uses. A client must branch on `error.code`. There is exactly ONE exception on this surface: an
invalid `?ontology_contract=` on `POST /api/ingest` answers `422` with the graph package's own
`{"detail": […]}` body, because the two surfaces must not grow two rules for the same parameter
(§5.1).

**One response on this surface is not written that way, and a client must be ready for it.**
`writeFallbackError` (`packages/api/src/host/server.ts:698-702`) answers a bare `500` with an
**empty body** and no `Content-Type`:

```ts
function writeFallbackError(res: ServerResponse): void {
  if (!res.headersSent) res.statusCode = 500;
  res.end();
}
```

It is the dispatcher's catch-all, used on every path a handler can throw through
(`packages/api/src/host/server.ts:621`, `:623`, `:629`, `:646`, `:651`), and it is **reachable from
the ingest surface**: the jobs reads rethrow anything that is not the host's own unnamed-Stack
refusal (`packages/wiki/src/viewer/api-ingest-jobs.ts:272-275`), and any viewer-path throw lands
here too. **A `500` with zero bytes on the wire is therefore a real answer.** Treat it as a fatal,
opaque server fault: there is no `error.code` to branch on, so none of the per-endpoint tables below
can describe its body.

### 5.1 `POST /api/ingest`

`Provenance: read from code`

**Request.** Validated by **hand-rolled parsing, not a Zod schema**: `readJsonBody`
(`packages/api/src/host/api-resolutions.ts:93-115`) then `readIngestRequest`
(`packages/api/src/host/api.ts:320-354`). The accepted shape is the `IngestRequest` interface
(`packages/api/src/host/api.ts:120-159`), quoted:

```ts
interface IngestRequest {
  readonly source: string;
  /** Set false to ingest without compiling; defaults to compiling. */
  readonly compile?: boolean;
  readonly async?: boolean;
  readonly stackId?: string;
  /**
   * Retract an already-ingested source: see the removal branch of `handleIngest`.
   *
   * Typed `unknown` on purpose: the HANDLER validates it, because a retraction REFUSES input it
   * cannot apply rather than rebuilding it the way `compile` and `async` rebuild a request.
   */
  readonly retract?: unknown;
  /**
   * The EFFECTIVE ontology contract this run's graph extraction obeys.
   *
   * Settled from the `ontology_contract` query parameter (`./api-ontology-contract.ts`) and
   * carried here so both the async and the sync path read one value. Optional because a caller
   * that constructs a request without one — the retry of a legacy row — takes the default, which
   * is today's persist-equivalent behaviour.
   */
  readonly ontologyContract?: IngestOntologyContract;
}
```

| Field | Type | Required | Default | Bounds / validation | Source |
| --- | --- | --- | --- | --- | --- |
| `source` | string | **yes** | — | must be a string; `trim() !== ""`; otherwise `400` | `api.ts:297-302` |
| `compile` | boolean | no | `true` (compiles) | only `false` is meaningful (`request.compile === false`) | `api.ts:213`, `:432-436` |
| `async` | boolean | no | `false` (synchronous) | only `true` is meaningful (`request.async === true`) | `api.ts:289-292` |
| `stackId` | string | conditional | none | shape-checked by `stackIdProblem` → `400`; with a database configured, a request that names **no** Stack is refused `409` | `api.ts:331-343`, `:361-375` |
| `retract` | `unknown`, and only the boolean `true` retracts | no | absent (ingests) | `absent` and `false` select the ORDINARY ingest; every other value selects the REMOVAL branch (`request.retract !== undefined && request.retract !== false`, `api.ts:285-288`), which then refuses anything but the boolean `true` with `400 invalid_request` — `"retract" must be the boolean "true"; received a "<typeof>".` (`api-retraction.ts:106-108`, `:179-186`) and also refuses `async` and `compile: false` (§5.1.1). The type is validated rather than read leniently **because the ordinary ingest does the opposite**: it would re-ingest the source and clear its mark | `api.ts:148`, `:285-288`, `api-retraction.ts:106` |

**Query parameter `ontology_contract`.** Beside the body, the endpoint reads ONE query parameter —
the admission contract the graph extraction runs under — and validates it with the knowledge-graph
package's own object schema (`settleOntologyContract`,
`packages/api/src/host/api-ontology-contract.ts:89-103`):

| Parameter | Type | Required | Default | Bounds / validation | Source |
| --- | --- | --- | --- | --- | --- |
| `ontology_contract` | `"open" \| "strict" \| "persist"` | no | `"persist"` — the host's own default, see below | closed enum; a repeated parameter takes the **last** occurrence; any other value, the empty string included, is refused `422` | `api-ontology-contract.ts:59`, `:67`, `:76-79`, `:89-103` |

What the three values do to the extraction:

- `open` takes the extractor's open path (`interpretOpenChunk`,
  `packages/llmwiki-kg/ts/src/core/chunk-extraction-cache-replay.ts:172`): the Stack's
  declaration orients the model instead of admitting, so a candidate outside it is admitted with
  the type and predicate the model proposed. The open prompt renders the same *Type guidance
  (when to use each declared type)* block and *Examples* block the `strict` prompt renders,
  from the resolved ontology: a declared description prevails, a default entity type the
  declaration leaves silent gains the default vocabulary's guidance at read time, and silent
  custom entity types or relationship types render no line. The type positions stay free
  strings. A relationship type the declaration lists in `antisymmetricRelationshipTypes` and
  describes also carries the generated direction sentence `subject happens BEFORE / precedes
  object` — emitted only for described antisymmetric types, and only when the description does
  not already state it.
- `strict` enforces the declaration and DROPS a refused triplet at the admission seam
  (`admittedExtraction`, `packages/wiki/src/dimensions/kg/index.ts:1046`).
- `persist` enforces the declaration and KEEPS the refused triplet carrying its class; the
  extraction reports it and the run stores it.

**An absent parameter means today's behaviour, and the EFFECTIVE contract published is
`persist`.** The host path enforced the Stack's declaration and kept what it refused before this
parameter existed, so `persist` IS that behaviour under its name; the 202 body and the job snapshot
report `persist` when you send no parameter. **This is a deliberate divergence from the graph
package, whose per-document routes resolve an absent contract conditionally — `open` for a Stack
that declares an ontology and `strict` for one that declares none**
(`packages/llmwiki-kg/ts/src/routes/ingest/ontology-contract.ts:50`, §6.1): the host settles the
contract before any Stack lookup, so it keeps one value for every caller, because a changed default
would alter every existing caller's graph unasked and "identical to today" wins. Ask for `open`
explicitly with `?ontology_contract=open`.

**An invalid value answers `422`, and it is the ONE `422` on this mount.** An unknown value or an
empty one (`?ontology_contract=`) is refused with the graph package's own validation body
(`toFastApiValidationError`, `api-ontology-contract.ts:101-102`) rather than the
`{"error":{"code","message"}}` envelope every other refusal here uses — the two surfaces must not
grow two rules for the same parameter. For `?ontology_contract=bogus` the body is:

```json
{
  "detail": [
    {
      "type": "literal_error",
      "loc": ["query", "ontology_contract"],
      "msg": "Input should be 'open', 'strict' or 'persist'",
      "input": "bogus",
      "ctx": { "expected": "'open', 'strict' or 'persist'" }
    }
  ]
}
```

The refusal happens while the request is read, BEFORE any Stack lookup, job or row: no job is
created, no stored row changes, and nothing is accepted under a contract you did not ask for.

**Unknown fields are silently ignored, not rejected.** The handler *casts* the parsed body instead
of validating it — `const request = body.value as IngestRequest | undefined`
(`packages/api/src/host/api.ts:329`) — and spreads the object into the request as it stands at
`:353`. Only the five fields above are ever read from the **body**, each against the one value it
means (`typeof` for `source`, `===`/`!==` for the four flags and ids, plus the `typeof` refusal a
non-boolean `retract` earns); the cast keeps every unknown field in the object, unread. So
`{"Source": "https://…"}` is a `400` for a missing `source`, while
`{"source": "https://…", "extra": 1}` is a normal `200` with `extra` never read. `ontologyContract`
is the one other member of `IngestRequest`, and the body never sets it: `readIngestRequest` settles
it from the `ontology_contract` query parameter and writes that value into the returned object
(`packages/api/src/host/api.ts:337-338`, `:353`), so a body carrying `"ontologyContract"` is
overwritten, never obeyed. **The body contract is the five fields above, and only those five are
read.**

Bounds a frontend must know before it hits them:

- **Body size cap: 65 536 bytes.** `MAX_BODY_BYTES = 1024 * 64` (`api-resolutions.ts:57`), enforced
  at `:103-107` → `413` `{"error":{"code":"invalid_request","message":"body exceeds 65536 bytes"}}`.
- **Content type is irrelevant to parsing** — `readJsonBody` parses the raw stream
  (`api-resolutions.ts:103-114`); the origin policy is the gate (see §2.5).
- `stackId` may also be supplied as a **query parameter**, and the query wins:
  `resolveRequestStack` returns `fromQuery ?? request?.stackId` (`api.ts:388-394`). This exists so
  write and read use one shape (`api.ts:380-387`).

**Success — synchronous (default): `200`**

Body is `IngestResult` spread plus `compiled` (`packages/api/src/host/api.ts:437`, `:442`).
`IngestResult` is `packages/wiki/src/utils/types.ts:522-532`:

| Field | Type | Note |
| --- | --- | --- |
| `filename` | string | path of the written source, relative to `sources/` |
| `charCount` | number | characters ingested |
| `truncated` | boolean | content exceeded the ingest limit |
| `source` | string | the source you sent |
| `sourceType` | string? | `"web" \| "file" \| "image" \| "pdf" \| "docx" \| "transcript"` (`utils/types.ts:517`); absent on legacy results |
| `writeStatus` | `"created" \| "updated" \| "unchanged"` | `utils/types.ts:520` |
| `compiled` | `CompileResult \| null` | `null` only when you sent `"compile": false` (`api.ts:435-438`) |
| `compileBusy` | boolean | present on the non-null-compile path; `true` when the compile never started because another mutation held the lock (`api.ts:439-443`) |

`CompileResult` (`packages/wiki/src/utils/types.ts:193-210`): `compiled` (number), `skipped`
(number), `deleted` (number), `concepts` (string[]), `pages` (string[]), `errors` (string[]),
`busy` (`true`, optional).

*Shape derived from code, values illustrative:*

```json
{
  "filename": "2026-11-23-example.md",
  "charCount": 4821,
  "truncated": false,
  "source": "https://example.com/article",
  "sourceType": "web",
  "writeStatus": "created",
  "compiled": {
    "compiled": 3,
    "skipped": 0,
    "deleted": 0,
    "concepts": ["Example Concept"],
    "pages": ["wiki/example-concept.md"],
    "errors": []
  },
  "compileBusy": false
}
```

**Success — asynchronous (`"async": true`): `202`**

`IngestJobAccepted` (`packages/wiki/src/services/ingest/jobs/types.ts:1494-1508`, written at
`packages/api/src/host/api.ts:264`):

```ts
export interface IngestJobAccepted {
  readonly jobId: string;
  readonly status: IngestStatus;
  readonly stage: IngestStage | "queued";
  readonly ingest: IngestDimensionState;
  readonly compile: CompileDimensionState;
  readonly ontologyContract: IngestOntologyContract;
}
```

`ontologyContract` is the **EFFECTIVE** contract — `persist` when you sent no
`?ontology_contract=`, the value you sent otherwise, never a raw echo — and it is REQUIRED on this
body, so the accept itself tells you how the run will treat the ontology.

```json
{
  "jobId": "ing_01JEXAMPLE0000000000000000",
  "status": "queued",
  "stage": "queued",
  "ingest": { "status": "queued", "attempts": [] },
  "compile": { "status": "queued", "progress": null },
  "ontologyContract": "persist"
}
```

**Every error status on this endpoint**

| Status | Body | Emitted at | Branch or fatal? | Written server-side before the status? |
| --- | --- | --- | --- | --- |
| `413` | `{"error":{"code":"invalid_request","message":"body exceeds 65536 bytes"}}` | `api-resolutions.ts:103-107` via `api.ts:293-296` | **Fatal** for this request; the request was never parsed | Nothing |
| `400` | `{"error":{"code":"invalid_request","message":"body is not valid JSON"}}` | via `api.ts:293-296` | **Fatal** | Nothing |
| `400` | `{"error":{"code":"invalid_request","message":"body must be {\"source\": \"<url-or-path>\"}"}}` | `api.ts:298-302` | **Fatal** | Nothing |
| `400` | `{"error":{"code":"invalid_request","message":"<stackIdProblem text>"}}` | `api.ts:336-342` | **Fatal** (fix the id) | Nothing |
| `422` | `{"detail":[{"type":"literal_error","loc":["query","ontology_contract"],"msg":"Input should be 'open', 'strict' or 'persist'","input":"<the sent value>","ctx":{"expected":"'open', 'strict' or 'persist'"}}]}` | `api-ontology-contract.ts:101-102`, called from `api.ts:337-338` | **Fatal** for this request (fix the value) — the ONE `422` on this mount, and its body is the graph package's, not `{error:{code,message}}` | Nothing — no job is created and no stored row changes |
| `403` | `{"error":{"code":"forbidden","message":"rejected by origin policy"}}` | `api.ts:465-472` | **Fatal** — the client is misdeployed (see §2.5) | Nothing |
| `409` | `{"error":{"code":"stack_unnamed","message":"This request named no Stack, and a database is configured: name one with ?stackId=."}}` | `packages/wiki/src/viewer/respond.ts:61-67`, written by `writeStackRefusal` (`respond.ts:113-115`) from `api.ts:312-315` | **Must branch** — add `?stackId=` (or `stackId` in the body) and retry | Nothing |
| `404` | `{"error":{"code":"unknown_stack","message":"No Stack '<id>' exists."}}` | `respond.ts:81-91` | **Must branch** — a wrong Stack id, not a retry | Nothing |
| `404` | `{"error":{"code":"stack_inactive","message":"Stack '<id>' exists but is inactive, so it cannot serve this request."}}` | `respond.ts:83-89` | **Must branch** — pick another Stack | Nothing |
| `503` | `{"error":{"code":"stack_lookup_failed","message":"Could not verify Stack '<id>': <detail>"}}` | `respond.ts:103-110` | **Must branch** — retryable infrastructure failure | Nothing |
| `500` | `{"error":{"code":"internal_error","message":"<error.message>"}}` | `respondToThrow`, `api-resolutions.ts:145-156` | Fatal (surface the message) | **Possibly yes** — this is the generic catch; a failure after `ingestSource` began may have written the source file. Ingest is `writeStatus`-idempotent (`created`/`updated`/`unchanged`), so a retry is safe |
| `409` | `{"error":{"code":"busy","message":"another mutation holds the lock for <root>; retry"}}` | `api-resolutions.ts:146-149` | **Must branch** — retryable lock contention | Nothing |
| `409` | `{"code":"ingest_blocked_by_threat","message":"<sentence>","pending":{…}\|null}` | `api-resolutions.ts:125-133` | **Must branch** — a non-null `pending` is answerable (§5.9.1, §8.4); `null` is the STRUCTURAL refusal and carries no token | **Nothing** — the coordinator discards prepared writes before throwing (`packages/wiki/src/dimensions/coordinator.ts#block-on-verdict`) |
| `503` | `{"error":{"code":"jobs_unavailable","message":"this host does not track ingest jobs"}}` | `api.ts:212-218` | **Must branch** — only on `async:true`, when no job registry is mounted | Nothing |
| `500` | `{"error":{"code":"internal_error","message":"<MissingDimensionsPortError message>"}}` | `api.ts:227-233` via `respondToThrow` | Fatal — a wiring defect | Nothing |

The `413`/`400`-on-body cases share one reader, which is why the messages come from
`api-resolutions.ts` and are re-wrapped by `api.ts`.

### 5.1.1 `POST /api/ingest` with `retract: true` — retracting an ingested source

`Provenance: read from code`

A removal is expressed through the SAME endpoint, in the endpoint's own vocabulary (S1 of
`odd/tasks/source-removal-via-ingest.md`: the owner's words are "se hará una compilación para
remover, usará la misma vía endpoint como ingestar"). There is no second endpoint family and no
second deletion routine.

**Request.** `IngestRequest` as it now stands (`packages/api/src/host/api.ts:119-150`), quoted:

```ts
interface IngestRequest {
  readonly source: string;
  /** Set false to ingest without compiling; defaults to compiling. */
  readonly compile?: boolean;
  /**
   * Answer 202 with a job id immediately, and run the work in the background.
   */
  readonly async?: boolean;
  readonly stackId?: string;
  /**
   * Retract an already-ingested source: see the removal branch of `handleIngest`.
   */
  readonly retract?: unknown;
}
```

`retract` is typed `unknown` because the removal branch VALIDATES it (`unsupportedFieldMessage`,
`packages/api/src/host/api-retraction.ts:179-186`) instead of reading it the lenient way `compile`
and `async` are read.

`source` keeps its existing meaning: **the identity the client ingested with**, which is the key of
`wiki.source_documents`. `retract: true` selects the removal branch; `retract` absent or `false`
selects the ordinary ingest, unchanged in every field and every status. Any OTHER value — `"true"`,
`1`, `null` — reaches the removal branch, which refuses it by name with `400 invalid_request`
(§5.1.1's table), because the ordinary ingest would re-ingest the source and clear its mark.

**Success — `200`, `status: "removed"`:**

```json
{
  "retraction": {
    "source": "https://example.com/article",
    "status": "removed",
    "documentsRemoved": 1,
    "entitiesRemoved": 3,
    "relationshipsRemoved": 1
  },
  "compiled": {
    "compiled": 0,
    "skipped": 0,
    "deleted": 1,
    "concepts": [],
    "pages": [],
    "errors": []
  }
}
```

`compiled` is the `CompileResult` (§5.1) of the run that applied the removal, and it is the SAME
compile `POST /api/compile` runs. All three counts are MEASURED against the database, on one
Stack-bound transaction (`countRows`, `packages/api/src/host/api-retraction.ts:324-340`), and never
read off a return value — but they are not all the same KIND of number, and the difference is
deliberate.

`documentsRemoved` is a **difference**: `stack_documents` rows whose `storage_path` is the source,
counted before and after the run. The document table is the one thing this route can count directly
on both sides.

`entitiesRemoved` and `relationshipsRemoved` are **EXACT predicate counts**: the number of rows this
retirement WILL retire, read before the compile from the very predicates the deletion splices
(`countEntitiesRetiredBy` / `countRelationshipsRetiredBy`, `core/source-forget.ts:182` and `:213`,
both sharing one fragment per kind with `retireGraphRowsOnlySupportedBy` and
`retireRelationshipsOnlySupportedBy`). They are not a Stack-wide before/after difference, and that is
why: a compile that wrote rows of its own would move such a difference and hide the retirement behind
the rows it added, while the predicate cannot see those rows at all. `relationshipsRemoved` counts
both ways a retirement removes an edge — the edges this source alone stated, and the edges its
solely-supported entities carried out through the `on delete cascade` — so the number is never less
than what disappeared.

**Success — `200`, `status: "already_retracted"`:**

```json
{
  "retraction": {
    "source": "https://example.com/article",
    "status": "already_retracted",
    "documentsRemoved": 0,
    "entitiesRemoved": 0,
    "relationshipsRemoved": 0
  },
  "compiled": {
    "compiled": 0,
    "skipped": 0,
    "deleted": 0,
    "concepts": [],
    "pages": [],
    "errors": []
  }
}
```

**A retraction ALWAYS compiles**, so the two `200` bodies have the SAME shape: this branch was already
marked retracted, and `compiled` is still the run that just executed. That is the self-heal, and it
is the reason the early return this shape used to carry is gone: the mark alone removes nothing, so a
request that marked a source and then died before its compile (a crash between the two, or the
retryable `409 busy`) leaves a marked row beside every `stack_documents`, `ontology_entities` and
`ontology_relationships` row it was supposed to retire. Answering such a retry with `200` and
`compiled: null` would confirm a removal that never happened, and this endpoint would never apply it.
So the retry compiles too, and the removal the first attempt marked is applied. It stays idempotent
in the only sense that matters: a retry AFTER the removal landed **moves no row** — the compile state
no longer lists the identity and the reconcile finds nothing to forget, so `documentsRemoved` reads
`0` as a difference over an empty set and the two graph numbers read `0` from predicates that match
no row — while a retry after an attempt that marked and never compiled reports the rows it actually
retires, because the graph numbers are what the retirement's own predicate answers rather than a
measurement the failed attempt never took. Removing the same source twice is not an error (S4): the
answer states which of the two removals this was.

**How the deletion is applied.** The request writes a RETRACTION MARK on the source's row in
`wiki.source_documents`, removes the projected `sources/<slug>.md` when this project has one (an
absent file is not an error), and then runs the ORDINARY compile. The deletion is applied by that
ordinary compile through the EXISTING reconciler: the compiler's change detector stops listing a
retracted row, the identity therefore counts as a deleted source, and the reconcile path already in
`packages/wiki/src/compiler/index.ts:1249-1258` and `:1598` orphans the pages the source alone owned
and asks the `kg` dimension to `forget` it. No new deletion logic is reachable from this route.

**What a removal retires.** Both graph kinds, each on its own attribution. An entity this source
alone supports is deleted, and its edges leave with it through the `on delete cascade` on
`ontology_relationships`. A relationship this source alone STATED is deleted too, whatever became of
its endpoints: `relationship_source_documents` attributes each edge to the documents that stated it,
written at the same seam as the edge itself (`recordRelationshipSupport`,
`packages/llmwiki-kg/ts/src/core/graph-support.ts:110`, called from
`consolidateRelationshipRowsDetailed`), and the retirement reads that attribution BEFORE the entity
delete removes it. So an edge between two entities that BOTH SURVIVE is retired when this source was
its only witness. What this paragraph said before — that such an edge is always kept because
`kg_evidence.candidate_ref` for a relationship is a run-scoped text key and not the row's UUID — is no
longer true, and the run-scoped key is no longer what bounds a removal.

**The declared limitation: an edge with no attribution at all is UNKNOWN and is never retired.** That
is the retirement rule, stated in its own right and not as a defect: absence of attribution is not
ownership, and a rule that read it as ownership would delete the whole pre-existing graph on the first
retraction. The consequence is explicit: edges that predate this change survive a retraction, because
every edge written before `relationship_source_documents` existed carries no attribution row — and so
does any edge a path holding no document wrote (a backfeed, a consolidation, a repair). Only an edge
that HAS attribution and loses its last supporting document is retired. Coverage therefore starts at
the first compile that writes an edge after the attribution table exists; nothing reconstructs it for
older rows from `kg_evidence.candidate_ref`, which stays a run-scoped key for a different purpose.

**Every status this branch can answer**

| Status | Body | Emitted by | Branch or fatal? | Written server-side before the status? |
| --- | --- | --- | --- | --- |
| `200` | `{"retraction":{…,"status":"removed"},"compiled":{…}}` | `applyRetraction`, `packages/api/src/host/api-retraction.ts:233-255` | Success | The mark, the file removal and the compile |
| `200` | `{"retraction":{…,"status":"already_retracted"},"compiled":{…}}` | same | **Success, and idempotent** — do not retry-loop on it; the compile ran and moved no row | The file removal and the compile; the mark changes no row because it already holds |
| `400` | `{"error":{"code":"invalid_request","message":"`retract` must be the boolean `true`; received a string."}}` | `retractTypeRefusal`, `api-retraction.ts:106-108`, reached from `unsupportedFieldMessage` `:179-186` | **Fatal** — send the boolean `true`, or omit `retract` (or send `false`) to ingest | Nothing: refused before the marker, the file removal and the compile |
| `400` | `{"error":{"code":"invalid_request","message":"a retraction is synchronous: it compiles before answering, so `async` cannot be set"}}` | `unsupportedFieldMessage`, `api-retraction.ts:180-186` | **Fatal** — drop `async` | Nothing: refused before the marker exists |
| `400` | `{"error":{"code":"invalid_request","message":"a retraction is applied by a compile: `compile` cannot be false"}}` | same | **Fatal** — drop `compile: false` | Nothing |
| `404` | `{"error":{"code":"source_not_ingested","message":"Stack <id> holds no ingested source with the identity <source>, so there is nothing to retract."}}` | `notIngestedMessage`, `api-retraction.ts:263-269` | **Must branch** — this Stack never held that source | Nothing |
| `409` | `{"error":{"code":"retraction_requires_stack","message":"a retraction is recorded per Stack; this host has no database, so there is nothing to mark a source retracted."}}` | `retract`, `api-retraction.ts:200-220` | **Fatal for this deployment** — a file-backed host has no per-Stack record to mark | Nothing |
| `409` | `{"error":{"code":"busy","message":"the source is marked retracted, but another mutation holds the lock, so the compile that applies the removal did not start. Retry: the next compile applies it."}}` | `applyRetraction`, `api-retraction.ts:248-251` | **Must branch** — retryable; the MARK is already durable, and the retry compiles | The mark and the file removal, NOT the compile |
| `409` `404` `503` `403` `500` | the Stack refusals, the origin refusal, `invalid_request` on a malformed body and `internal_error` (§5.1's table) | inherited unchanged | as §5.1 | as §5.1 |

**No token, ever.** A retraction compiles, and a compile does not mint a hold: the hold is minted by
the ingest service's `holdForReview` (`packages/wiki/src/services/ingest/service.ts:279`, wired at
`:641` into `ingestDimensions`, whose only caller is `:720`), and `compileAndReport` reaches neither
the coordinator nor a verdict fold. So a `retract: true` answer never carries `pending` and never a
`res_` token (S5): there is nothing a client could be handed and unable to honour.

### 5.1.2 What an ingest writes: the document is addressed by its source identity

`Provenance: read from code`

A compiled ingest registers **one `stack_documents` row per source identity** and addresses it by
`(stack_id, storage_path)`, the identity being the source string verbatim (`registerDocumentRow`,
`packages/llmwiki-kg/ts/src/core/document-consolidation.ts:567`). Re-ingesting the SAME source
therefore updates that row in place — `source_hash`, `size_bytes`, `content_type`, `truncated`,
`original_length` and `filename` become what an insert of the same input would have written, and
`ingested_at` and `storage_path` are left alone. It does not insert a second document, so a
re-ingest cannot fork a second row at one path.

A compiled ingest also persists the chunks it computed into `public.document_chunks`, in the SAME
transaction as that `stack_documents` row (`persistHostChunks`,
`packages/wiki/src/dimensions/kg/chunk-persist.ts`, called from `writeGraphRows` in
`packages/wiki/src/dimensions/kg/index.ts`). The rows are the output of the pure section composer
`composeSectionChunks` (`packages/llmwiki-kg/ts/src/core/section-chunking.ts`, beside the
behaviorally unchanged `splitText`). Markdown is parsed line by line for ATX headings
(`^#{1,6}\s`) with a heading stack and split into one section per heading — the heading line
stays inline at the top of its section — and the existing 1024/200 sentence-strategy chunker
runs inside each section body. Every section chunk is then composed by prepending the bounded
header `CHUNK_HEADER_TEMPLATE` = `document: {document}\nsection: {section}\ncontext: {context}\n\n{body}`
before the composed text is trimmed, hashed and embedded:

- `document:` is the stored filename / host title (existing data — no new column and no served
  field).
- `section:` is the heading path, entries joined by ` > ` (for example
  `Épicas > E3 · Horarios`), or `—` (U+2014) when no heading applies. The header is
  deterministic: the same input yields the same chunks and the same hashes.
- `context:` is a deterministic preamble bounded to `CHUNK_CONTEXT_MAX_TOKENS` (300) tokens: the
  frontmatter `description:` scalar when present, else the leading prose with frontmatter and
  heading lines removed and whitespace normalized, else the title.

The stored `content_hash` is the SHA-256 hex digest of the composed chunk text including the
header; `token_count` is `countTokens` of the composed chunk and therefore includes the header
(the chunker's 1024-token accounting refers to the SECTION BODY, not to the stored row);
`chunker_strategy` stays `"sentence"`. Rows are written one statement per row with
`on conflict (document_id, chunk_index) do update`, so re-ingesting the same source rewrites its
rows in place and never duplicates them. `embedding` is written `NULL`: the host path stores no
vector, so vector readers (`where embedding is not null`) keep their current view. A body that is
empty or whitespace-only yields no chunks, and a compile with no chunks writes no document row.

**Rollout — stored chunks are not re-chunked by a compile.** `mode=all` re-extracts the STORED
chunks and does NOT re-chunk, so documents ingested before this chunk content landed keep their
header-less rows and their old `content_hash` values until they are re-ingested (or replaced
through `replace_document` / `PUT /stacks/:stackId/documents/:documentId`). The ERP prod document
(8 stored chunks) requires re-ingest or backfill; no backfill tool was built.

A document ingested BEFORE this write existed holds no `document_chunks` rows; the two compile
routes heal it lazily (`readForCompileWithHeal`, backed by `planChunkHeal` and `writeChunkHeal`, in
`packages/llmwiki-kg/ts/src/routes/ingest/heal-chunks.ts`; see §6.2 and §6.4). The heal is not a second ingest writer: it reads the document's live
`wiki.source_documents` row joined on `storage_path = source_identity` (same `stack_id`, live rows
only, no hash match), composes the recovered body through the same `composeSectionChunks` entry
with `wiki.source_documents.title` as the `document:` title, writes the composed `content_hash`
and `token_count` with `embedding` NULL, and calls no provider.

`source_hash` is a **content-derived column, not the identity**, and its preimage still differs
between the producers that write it: the compiler hashes `source | NUL | body`, while upload (§6) and
`PUT` (§6.3) hash the raw bytes. Neither digest addresses anything.

The branches:

- **A forgotten row** at that path (`forgotten_at is not null`) is revived by the same UPDATE, which
  clears the mark — re-ingesting a retracted source is how a source comes back.
- **A superseded row** at that path (`superseded_at is not null`) is never resurrected: the write
  throws before any statement that could write, the whole compile transaction rolls back, and the
  caller reads a message leading with the token the `PUT` surface already publishes —
  `already_superseded: <documentId>`. This surface has no `code` member to carry it, so the refusal
  reaches a client as the compile's own error text (§9.3).
- **A digest that already belongs to ANOTHER row** of the Stack — forgotten and superseded rows
  included, because `unique(stack_id, source_hash)` covers every row — is refused the same way, with
  a message leading `hash_conflict: <existingDocumentId>`. A raw `23505` never escapes into that
  text.
- **More than one live row** at that path is legal residue (see §5.10); the newest `ingested_at`
  wins, then the smaller `id`, so the pick is deterministic.
- **A row carrying an older formula's digest** is still found by its path and healed by the ordinary
  write. There is no migration and no backfill.

### 5.2 `POST /api/compile`

`Provenance: read from code`

**Request: query string only, no body.** What this paragraph said until main's `76cd94a2` moved that
call was accurate for the code it then described: this route read `?stackId=` by calling
`resolveRequestStack(req, undefined)` itself. It now calls `queryStackOf`
(`packages/api/src/host/api.ts:573-580`), which asks the same question one level down through
`namedStackOf` (`:360-371`) — query first, and the body it does not carry second. The module comment
states why: "a compile carries no body to put a Stack or a mode in" (`api.ts:524-528`). The optional
`mode` query parameter is settled first (`settleCompileMode`,
`packages/api/src/host/api-compile-mode.ts:91-100`, called at `api.ts:528-529`), before the Stack, so
an invalid value answers `400` even when the request also names no Stack. A repeated parameter takes
its last occurrence.

| Field | Type | Required | Default | Bounds | Source |
| --- | --- | --- | --- | --- | --- |
| `stackId` (query) | string | conditional | none | `stackIdProblem` → `400`; `409 stack_unnamed` when a database is configured and none is named | `api.ts:573-580`, `:360-371` |
| `mode` (query) | string | no | `changed` | `changed` or `all` (wiki-owned `COMPILE_MODES`); any other value, including blank, → `400 invalid_request`; repeated parameter takes its last occurrence; absent forwards no `mode` key so the compiler resolves its default | `api-compile-mode.ts:91-100`, called at `api.ts:528-529` |

The wiki compile is incremental by default: `mode` names that behaviour `changed`, and explicit `all`
forces a full compile that re-extracts and re-renders every source. The KG compile default moved from
`all` to `changed` (deliberate contract change), so both wiki and KG now default to `changed` and
`all` forces a full compile.

**Success `200`:** `CompileResult` spread plus a `dimensions` report
(`packages/api/src/host/api.ts:554`): `{...result, dimensions: compileReportOf(result)}`.
Keys: `compiled`, `skipped`, `deleted`, `concepts[]`, `pages[]`, `errors[]`, the additive `mode`
key — the resolved compile mode (`"changed"` or `"all"`, filled by the compiler on every result;
an absent `?mode=` resolves to `"changed"`) — plus the additive `dimensions` key
(`api.ts:539-554`). `mode` is echoed here and on the MCP `compile_wiki` result; `compile_kg` never
echoes `mode` (`docs/mcp-payload-pins.md`, "The `compile_wiki` payload and mode contract").

`dimensions` is an **array, never an object**: `compileReportOf` returns
`readonly DimensionOutcome[]` (`packages/api/src/host/compile-report.ts:79-85`). It always carries
one entry per known dimension, in canonical order — `wiki` then `kg` (`KNOWN_DIMENSIONS`,
`packages/wiki/src/dimensions/activation.ts:128`). This route composes `wiki` only, so `wiki` is
`succeeded` with a summary built from the run's own counts (`compile-report.ts:61-67`) and `kg` is
`skipped` / `not-in-route` (`packages/wiki/src/dimensions/report.ts:108`).

*Shape derived from code, values illustrative:*

```json
{
  "compiled": 0,
  "skipped": 2,
  "deleted": 0,
  "concepts": [],
  "pages": [],
  "errors": [],
  "mode": "changed",
  "dimensions": [
    {
      "name": "wiki",
      "status": "succeeded",
      "summary": "wiki: compiled=0 skipped=2 deleted=0 concepts=0 pages=0 errors=0"
    },
    { "name": "kg", "status": "skipped", "reason": "not-in-route" }
  ]
}
```

**Errors**

| Status | Body | Emitted at | Branch or fatal? | Written server-side? |
| --- | --- | --- | --- | --- |
| `400` | `{"error":{"code":"invalid_request","message":"<stackIdProblem>"}}` | `api.ts:530-531`, `:367-369` | Fatal | Nothing |
| `400` | `` {"error":{"code":"invalid_request","message":"`mode` must be one of changed, all; any other value names no compile mode, so nothing was compiled."}} `` | `api-compile-mode.ts:98` via `api.ts:528-529` | Fatal — validated before Stack settlement, so it also wins over a missing or malformed `stackId` | Nothing |
| `403` | origin policy | `api.ts:490-496` | Fatal | Nothing |
| `409` | `stack_unnamed` / `404` `unknown_stack` / `404` `stack_inactive` / `503` `stack_lookup_failed` | `respond.ts:61-110` via `api.ts:530-531`, `:573-580` | **Must branch** | Nothing ("a refused compile takes no lock, passes no journal gate, reads no page and writes no artifact" — `api.ts:512-513`) |
| `409` | `{"error":{"code":"busy","message":"another compile is in progress"}}` | `api.ts:546-549` | **Must branch** — retryable, the compile never started | Nothing |
| `500` | `internal_error` | `api.ts:555-557` | Fatal | Possibly (a compile that began may have written pages; compile is repeatable) |
| `500` | **empty body — 0 bytes, no `Content-Type`** | `writeFallbackError`, `packages/api/src/host/server.ts:698-702`, reached through the dispatcher's catch (`:646`, `:651`) | Fatal, opaque — nothing to parse, no `error.code` | Possibly |

### 5.3 `GET /api/ingest/jobs`

`Provenance: read from code`

**Request:** optional `?stackId=`. `namedIdOf` reads and trims it (`api-ingest-jobs.ts:295-297`);
`jobRequest` shape-validates it (`:309-318`). No body.

| Field | Type | Required | Default | Bounds | Source |
| --- | --- | --- | --- | --- | --- |
| `stackId` (query) | string | no | host's own view | `stackIdProblem` → `400 invalid_stack_id` | `api-ingest-jobs.ts:231-234`, `:310-311` |

**Success `200`:** `{"jobs": [<IngestJob>…]}` (`api-ingest-jobs.ts:268`). Durable listings are
capped at **50** rows: `DURABLE_LIST_LIMIT = 50` (`api-ingest-jobs.ts:50`), newest transition
first (`:357-370`). Live entries win over durable ones with the same id (`:346-370`).

`IngestJob`: `id`, `source`,
`createdAt`, `updatedAt`, `ingest`, `compile`, optional `dimensions`
(`readonly DimensionOutcome[]`, `types.ts:265` — element shape in [§9.3](#93-the-job-model)), optional
`ontologyContract`, optional
`statusReason`, optional `stalledSince`, optional `abandonedAt`. `ontologyContract` is the
EFFECTIVE contract the run obeys (`"open" | "strict" | "persist"`, `types.ts:1379`, `:1395`) and is
absent only on a row stored before the field existed (§5.4). `statusReason` is `{reason, kind}`
with `kind: "observed" | "derived"` (`types.ts:313-318`) and is attached **by the read**, never
stored (`status.ts:257-270`).

*Shape derived from code, values illustrative:*

```json
{
  "jobs": [
    {
      "id": "ing_01JEXAMPLE0000000000000000",
      "source": "https://example.com/article",
      "ontologyContract": "persist",
      "createdAt": "2026-11-23T18:30:00.000Z",
      "updatedAt": "2026-11-23T18:31:02.000Z",
      "ingest": { "status": "succeeded", "stage": "journaling", "attempts": [], "endedAt": "2026-11-23T18:30:41.000Z" },
      "compile": { "status": "busy", "progress": null, "retryable": true, "message": "Another compile holds the lock; retry." },
      "statusReason": { "reason": "Compile did not start: the lock was held by another mutation.", "kind": "observed" }
    }
  ]
}
```

**Errors**

| Status | Body | Emitted at | Branch or fatal? | Written server-side? |
| --- | --- | --- | --- | --- |
| `503` | `{"error":{"code":"jobs_unavailable","message":"this host does not track ingest jobs"}}` | `api-ingest-jobs.ts:225-229` | **Must branch** — this host keeps no jobs; stop polling | Nothing |
| `400` | `{"error":{"code":"invalid_stack_id","message":"<stackIdProblem>"}}` | `api-ingest-jobs.ts:230-234` | Fatal | Nothing |
| `403` | `{"error":{"code":"forbidden","message":"rejected by origin policy"}}` | `packages/wiki/src/viewer/server.ts:222-226` (policy at `:388-398`) | Fatal | Nothing |
| `409`/`404`/`404`/`503` | `stack_unnamed` / `unknown_stack` / `stack_inactive` / `stack_lookup_failed` | `api-ingest-jobs.ts:235-241`, `respond.ts:61-110` | **Must branch** | Nothing |
| `409` | `{"error":{"code":"stack_unnamed","message":…}}` | `api-ingest-jobs.ts:261-275` (host's own view with an unnamed authority) | **Must branch** — poll with `?stackId=` | Nothing |
| `500` | **empty body — 0 bytes, no `Content-Type`** | `writeFallbackError`, `packages/api/src/host/server.ts:698-702`. `answerJobRead` rethrows anything that is not the unnamed-Stack refusal (`packages/wiki/src/viewer/api-ingest-jobs.ts:272-275`), and the viewer's dispatch catches it (`server.ts:646`) | Fatal, opaque — there is no `error.code` | Nothing |

### 5.4 `GET /api/ingest/jobs/:jobId`

`Provenance: read from code`

**Request:** path `:jobId` (decoded, `api-ingest-jobs.ts:316`), optional `?stackId=`.

**Success `200`:** one `IngestJob`, itself — not wrapped in `jobs` (`api-ingest-jobs.ts:343`).
The snapshot publishes the EFFECTIVE `ontologyContract` the job runs under: `persist` for a job
started with no `?ontology_contract=`, the value you sent otherwise. The field is **optional** on
this read — the store persists the record whole as `jsonb`, so a row written before the field
existed reads back with no key — and a row that carries none runs, and retries under, `persist`
(§5.6).

**Errors**

| Status | Body | Emitted at | Branch or fatal? | Written server-side? |
| --- | --- | --- | --- | --- |
| `404` | `{"error":{"code":"job_not_found","message":"no ingest job '<jobId>'"}}` | `api-ingest-jobs.ts:339-342` | **Must branch** — stop polling, this id is gone | Nothing |
| `404` | `{"error":{"code":"job_not_found","message":"no ingest job ''"}}` (empty id) | `api-ingest-jobs.ts:332-335` | Fatal | Nothing |
| `503`, `400`, `403`, stack refusals | as §5.3 | `api-ingest-jobs.ts:225-241` | as §5.3 | Nothing |
| `500` | **empty body — 0 bytes, no `Content-Type`** | `writeFallbackError`, `packages/api/src/host/server.ts:698-702`: this route shares `answerJobRead`, which rethrows everything but the unnamed-Stack refusal (`packages/wiki/src/viewer/api-ingest-jobs.ts:272-275`) | Fatal, opaque — there is no `error.code` | Nothing |

> **Read asymmetry to know:** with a named `?stackId=`, the **live** registry is deliberately not
> consulted — only durable rows, because the registry is stack-agnostic
> (`api-ingest-jobs.ts:323-325`, `:336-338`). A host with no database and a named Stack therefore
> 404s a job it is running.

### 5.5 `DELETE /api/ingest/jobs/:jobId`

`Provenance: read from code`

**Request:** path `:jobId`; `?stackId=` **required when a database is configured**
(`api.ts:656-679`). No body.

**Success `200`:** `{"deleted": true, "jobId": "<id>"}` (`api.ts:775-778`).

**Errors**

| Status | Body | Emitted at | Branch or fatal? | Written server-side? |
| --- | --- | --- | --- | --- |
| `503` | `{"error":{"code":"jobs_unavailable","message":"this host tracks ingest jobs in memory only, so there is no stored job to recover"}}` | `api.ts:659-662` (`NO_STORE_MESSAGE`, `:640-642`) | **Must branch** — no database, nothing durable to delete | Nothing |
| `400`/`403`/stack refusals | as §5.1 | `api.ts:656-679` | **Must branch** | Nothing |
| `409` | `{"error":{"code":"mirror_pending","message":"a write for ingest job '<id>' is still landing, so it was not deleted. Retry the delete."}}` | `api.ts:766-772` | **Must branch** — retry | Nothing yet |
| `404` | `{"error":{"code":"job_not_found","message":"<outcome.message>"}}` | `api.ts:610-615`, `:780-783` | **Must branch** — already gone | Nothing |
| `409` | `{"error":{"code":"job_still_working","message":"<outcome.message>"}}` | `api.ts:610-615` | **Must branch** — the job is live | Nothing |
| `409` | `{"error":{"code":"job_changed","message":"<outcome.message>"}}` | `api.ts:610-615` | **Must branch** — the row moved between your read and your delete | Nothing |
| `500` | `internal_error` | `api.ts:784-786` | Fatal | Nothing for the "cannot drop a live job" case (`api.ts:765-766` throws before any write) |

### 5.6 `POST /api/ingest/jobs/:jobId/retry`

`Provenance: read from code`

**Request:** path `:jobId`; `?stackId=` required with a database. No body — the source is read
from the existing row (`api.ts:812-818`).

**Success `202`:** exactly `IngestJobAccepted` for a **new** job id (`api.ts:826`, via
`acceptAsyncIngest`). The old row is never written (`api.ts:798-803`, `:824-827`). The retry re-runs
under the stored row's own `ontologyContract` (`retryRequestOf`,
`api-ontology-contract.ts:119-128`) and falls back to `persist` only for a legacy row that carries
none, so the snapshot you polled and the contract the retry obeys cannot disagree.

**Errors**

| Status | Body | Emitted at | Branch or fatal? | Written server-side? |
| --- | --- | --- | --- | --- |
| `404` | `{"error":{"code":"job_not_found","message":"No ingest job '<id>' for this Stack."}}` | `api.ts:812-818` | **Must branch** — nothing to re-run | Nothing |
| `409` | `{"error":{"code":"job_still_working","message":"Ingest job '<id>' is still working (ingest '<s>', compile '<s>'), so it was not retried. A job that has made no progress for longer than the stuck bound can be retried."}}` | `api.ts:819-826`, message at `:730-736` (`retryRefusalMessage`) | **Must branch** — wait, or poll until it settles | Nothing (the row is only read) |
| `503` | `jobs_unavailable` (`NO_STORE_MESSAGE`) | `api.ts:659-662` | **Must branch** | Nothing |
| `400`/`403`/stack refusals/`503 jobs_unavailable` | as §5.1 | `api.ts:656-679`, `acceptAsyncIngest` at `:212-218` | **Must branch** | Nothing |
| `500` | `internal_error` | `api.ts:828` | Fatal | Nothing |

### 5.7 `GET /api/ingest/resolutions?stackId=<stack>`

`Provenance: read from code`

**Request:** `?stackId=` is **required**:

```ts
  const stackId = new URL(req.url ?? "/", "http://localhost").searchParams.get("stackId");
  if (stackId === null || stackId.trim() === "") {
    writeJsonError(res, 400, "invalid_request", "a resolution listing requires ?stackId=<stack>");
```
(`packages/api/src/host/api-resolutions.ts:206-213`)

**Success `200`:** `{"pending": [<PendingResolutionView>…]}`.
Each entry is `PendingResolutionView` (`packages/wiki/src/services/resolution/resolution-actions.ts:192-207`):

| Field | Type | Meaning |
| --- | --- | --- |
| `token` | string | **the identifier a decision needs** |
| `stackId` | string | the blocked Stack |
| `createdAt` | string (ISO-8601) | when the block happened |
| `expiresAt` | string (ISO-8601) | when the record stops being resolvable |
| `resolutionKeys` | string[] | keys the decision is recorded under, primary first |
| `findingIds` | string[] | stamped finding identities the decision covers |
| `remediation` | `FindingRemediation[]` | per finding: `{findingId, whatIsWrong, whatMustChange}` (`packages/wiki/src/linter/remediation.ts:65-72`) |

Only `status === "pending"` and non-expired records are listed
(`resolution-actions.ts:484-493`). The held artifact is deliberately excluded
(`resolution-actions.ts:185-191`).

```json
{
  "pending": [
    {
      "token": "pnd_01JEXAMPLE0000000000000000",
      "stackId": "11111111-1111-4111-8111-111111111111",
      "createdAt": "2026-11-23T18:30:41.000Z",
      "expiresAt": "2026-11-30T18:30:41.000Z",
      "resolutionKeys": ["cck:example-key"],
      "findingIds": ["wf:example-finding"],
      "remediation": [
        {
          "findingId": "wf:example-finding",
          "whatIsWrong": "Example: the source contradicts the existing page.",
          "whatMustChange": "Example: edit the document so it no longer contradicts."
        }
      ]
    }
  ]
}
```

**Errors**

| Status | Body | Emitted at | Branch or fatal? | Written server-side? |
| --- | --- | --- | --- | --- |
| `400` | `{"error":{"code":"invalid_request","message":"a resolution listing requires ?stackId=<stack>"}}` |  | Fatal (client bug) | Nothing |
| `400` | `{"error":{"code":"invalid_request","message":"<stackIdProblem>"}}` |  | Fatal | Nothing |
| `403` | origin policy | `api.ts:465-472` (runs before the route, `api.ts:894-899`) | Fatal | Nothing |
| `500` | `internal_error` |  | Fatal | Nothing |
| `409` | `{"error":{"code":"busy","message":"another mutation holds the lock for <root>; retry"}}` | `api-resolutions.ts:146-149` | **Must branch** — retryable | Nothing |

### 5.8 `POST /api/ingest/resolutions/:token/justify`

`Provenance: read from code`

**Request body** — hand-rolled, not Zod (`motiveOf`, `api-resolutions.ts:168-176`):

| Field | Type | Required | Default | Bounds | Source |
| --- | --- | --- | --- | --- | --- |
| `motive` | string | **yes** | — | non-empty after `trim()`; a non-object body or a non-string motive is `400` | `api-resolutions.ts:168-176` |
| `:token` (path) | string | **yes** | — | must match `/^[A-Za-z0-9_-]+$/` **before** the body is read | `api-resolutions.ts:69` |

The client obtains the token from the refusal body (§5.9.1) or from the listing (§5.7).

```json
{ "motive": "Reviewed the contradiction; the newer figure is correct." }
```

**Success `200`:** `{"outcome": "justified", …JustifyOutcome}`
`JustifyOutcome` (`resolution-actions.ts:153-167`): `token`,
`stackId`, `artifactPath`, `writeStatus`, `accepted[]` (`{resolutionKey, evidenceFingerprint}`,
`:145-151`), `findingIds[]`.

```json
{
  "outcome": "justified",
  "token": "pnd_01JEXAMPLE0000000000000000",
  "stackId": "11111111-1111-4111-8111-111111111111",
  "artifactPath": "/abs/path/sources/example.md",
  "writeStatus": "created",
  "accepted": [{ "resolutionKey": "cck:example-key", "evidenceFingerprint": "ev1:example" }],
  "findingIds": ["wf:example-finding"]
}
```

**Errors**

| Status | Body | Emitted at | Branch or fatal? | Written server-side? |
| --- | --- | --- | --- | --- |
| `400` | `{"code":"resolution_refused","reason":"malformed-token","message":"that token is not a pending resolution token"}` | check `TOKEN_PATTERN.test`, envelope `:226-232`, status from `REFUSAL_HTTP` at `:78-85` | Fatal | **Nothing** — checked before the body is read |
| `413`/`400` | `{"error":{"code":"invalid_request","message":…}}` | (the bounded body reader, *after* the token check) | Fatal | Nothing |
| `400` | `{"error":{"code":"invalid_request","message":"body must be {\"motive\": \"<why this decision>\"}"}}` |  | Fatal | Nothing |
| `400` | `{"code":"resolution_refused","reason":"missing-motive",…}` | `REFUSAL_HTTP`, `api-resolutions.ts:78-85` | Fatal | Nothing |
| `404` | `{"code":"resolution_refused","reason":"unresolvable-record",…}` | `api-resolutions.ts:78-85` | **Must branch** — the token names nothing | Nothing |
| `409` | `{"code":"resolution_refused","reason":"expired" \| "not-pending" \| "missing-fingerprint",…}` | `api-resolutions.ts:78-85` | **Must branch** — too late / already decided | Nothing (decision checked before the commit) |
| `409` | `{"error":{"code":"busy",…}}` | `api-resolutions.ts:146-149` | **Must branch** — retry | Nothing |
| `500` | `{"error":{"code":"internal_error",…}}` |  | Fatal | Possibly — the justify commits the held artifact; a fault mid-commit is the one case where a retry may see `not-pending` |

### 5.9 `POST /api/ingest/resolutions/:token/reject`

`Provenance: read from code`

**Request:** identical body and token rules to §5.8 (`api-resolutions.ts:168-176`).

**Success `200`:** `{"outcome": "rejected", …RejectOutcome}`
(`RejectOutcome` at `resolution-actions.ts:169-183`): `token`,
`stackId`, `resolutionKeys[]`, `findingIds[]`, `remediation[]`, `nextStep` — where `nextStep` is
the constant sentence at `resolution-actions.ts:105-107`.

```json
{
  "outcome": "rejected",
  "token": "pnd_01JEXAMPLE0000000000000000",
  "stackId": "11111111-1111-4111-8111-111111111111",
  "resolutionKeys": ["cck:example-key"],
  "findingIds": ["wf:example-finding"],
  "remediation": [{ "findingId": "wf:example-finding", "whatIsWrong": "…", "whatMustChange": "…" }],
  "nextStep": "A rejection publishes nothing and discards the held artifact: edit the document so each `whatMustChange` holds, then re-ingest that document."
}
```

**Errors:** identical table to §5.8 — both decisions share `handleDecision`, `writeDecision` and
`writeRefusal` (`api-resolutions.ts:279-295`, `:246-266`, `:226-232`).

### 5.9.2 `OntologyError` is not special-cased on this surface

`OntologyError` (`packages/llmwiki-kg/ts/src/core/ontology.ts:205`) is the knowledge graph's
"the stored declaration cannot be parsed" failure. On the `/api` surface it has **no dedicated
branch**: `respondToThrow` only recognises `LockBusyError` (→ `409 busy`) and
`IngestBlockedByThreat` (→ the `409` of §5.9.1), and everything else becomes a `500` carrying the
error's own message (`packages/api/src/host/api-resolutions.ts:145-156`):

```ts
  const message = error instanceof Error ? error.message : String(error);
  writeJsonError(res, 500, "internal_error", message);
```

So an `OntologyError` reaching `POST /api/ingest` or `POST /api/compile` answers:

```json
{ "error": { "code": "internal_error", "message": "<the OntologyError message, verbatim>" } }
```

- **Branch or fatal:** fatal — it is a defect in the Stack's stored declaration, not in the
  request. Show `error.message`; do not retry.
- **Written server-side before the 500?** On `/api/ingest` the ingest may already have written the
  source (the compile is the step that touches the ontology), and a retry is safe because ingest is
  `writeStatus`-idempotent. On `/api/compile` nothing of the run is expected to land, but this
  branch is the generic catch, so a partial compile is possible and a re-run is the remedy.

On the **KG** surface the same error is deliberately *not* a refusal: `evaluateVerdictOnTransaction`
converts it into a `not-evaluated` verdict outcome and lets the compile proceed, because a declaration nobody
can parse says nothing about the document (`packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts:183-215`).

### 5.9.1 The refusal body a client actually receives, and where the token lives

When ingest is blocked, `POST /api/ingest` answers `409` with this exact structure
(`packages/api/src/host/api-resolutions.ts:125-133`, quoted verbatim):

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

The serialized type is `ReviewHoldPending` (`packages/wiki/src/dimensions/review-hold.ts:179-180`):

```ts
export type ReviewHoldPending = Pick<ReviewHold, "resolutionKeys" | "remediation"> &
  Pick<ReviewHoldResult, "token">;
```

built:

```ts
  const pending: ReviewHoldPending = {
    token: held.token,
    resolutionKeys: hold.resolutionKeys,
    remediation: hold.remediation,
  };
  throw new IngestBlockedByThreat(verdict, runReportsOf(runs), pending);
```

The message is one of TWO sentences, and which one a client receives is the answer to "can I answer
this?". A HELD block carries the constant at
`packages/wiki/src/dimensions/coordinator.ts#blocked-by-threat-message`
(`"ingest blocked: a high threat requires human review"`); a STRUCTURAL block carries a sentence
that names the findings and their exits instead, built by `structuralRefusalMessageOf`
(`packages/wiki/src/dimensions/blocking-eligibility.ts`) — see §8.4. Neither sentence is a contract
to parse: `code` and `pending` are.

*Shape derived from code, values illustrative* — this is the whole body a client gets:

```json
{
  "code": "ingest_blocked_by_threat",
  "message": "ingest blocked: a high threat requires human review",
  "pending": {
    "token": "pnd_01JEXAMPLE0000000000000000",
    "resolutionKeys": ["cck:example-key", "wf:example-finding"],
    "remediation": [
      {
        "findingId": "wf:example-finding",
        "whatIsWrong": "Example: the source contradicts the existing page.",
        "whatMustChange": "Example: edit the document so it no longer contradicts."
      }
    ]
  }
}
```

Reading it out, key by key:

- **the pending resolution token → `pending.token`** — pass it verbatim as the `:token` path
  segment of `/api/ingest/resolutions/:token/justify` (or `/reject`). It is the only identifier a
  decision needs (`review-hold.ts:125-129`: "the token that names the durable record it just wrote").
- **the per-finding remediation → `pending.remediation[]`**, each element
  `{findingId, whatIsWrong, whatMustChange}` (`packages/wiki/src/linter/remediation.ts:65-72`).
  `whatMustChange` is the sentence to show next to the finding; `findingId` is the `wf:…` identity
  the remediation is about.
- `pending.resolutionKeys` lists every key the decision will be recorded under, primary first
  (`review-hold.ts:95-101`).
- `pending` may be `null` — the block is real even when nothing was held
  (`api-resolutions.ts:129-131`). A client must handle `null` and show "blocked, not answerable by
  API" rather than guessing a token. A STRUCTURAL finding is the case that produces it: there is no
  record for a token to name, so the answer is `null` and the sentence names the exits instead
  (§8.4).

> Note the two error envelopes on the **same** endpoint: `ingest_blocked_by_threat` is a
> top-level `{code, message, pending}`, while every other error on `/api` is
> `{"error":{code, message}}`. A client must read `code` at the top level first.

---

### 5.10 `GET /stacks/:stackId/sources`

`Provenance: read from code`

The source-identity READ: **one entry per document row this Stack holds**. Its `storagePath` member
is the identity a removal takes as its input, published as stored. Served by the compiler mount's own
listener (§2.1) rather than by the KG sub-app.

**Request.** Path parameter only — no body, no query string (a URL carrying one is not claimed;
see **Claiming** below).

| Parameter | In | Type | Required | Bounds / validation |
| --- | --- | --- | --- | --- |
| `stackId` | path | string | **yes** | percent-decoded, then parsed by the mount's own Stack-id parser (`packages/llmwiki-kg/ts/src/pydantic/uuid-text.ts`), so exactly the forms every sibling `/stacks` route accepts: canonical `8-4-4-4-12`, a bare `32`-hex string, `{<uuid>}` or `urn:uuid:<uuid>`, any letter case — all resolved to the canonical lowercase hyphenated form before any statement runs; anything else is `400 invalid_request` |

**Response — `200`.**

```json
{
  "sources": [
    { "documentId": "b1c2d3e4-0000-4000-8000-000000000001", "storagePath": "https://example.test/notes/alfa", "sourceIdentity": "https://example.test/notes/alfa", "state": "retracted" },
    { "documentId": "b1c2d3e4-0000-4000-8000-000000000002", "storagePath": "uploads/70c8f1a2-0000-4000-8000-00000000000a/9f0ab7c6-0000-4000-8000-00000000000b.txt", "sourceIdentity": null, "state": null }
  ]
}
```

| member | type | meaning |
| --- | --- | --- |
| `sources[].documentId` | string | `stack_documents.id` — one entry per document ROW, so a single identity naming two rows is two entries |
| `sources[].storagePath` | string | `stack_documents.storage_path` **verbatim**: exactly the string `DELETE /stacks/:stackId/sources/:identity` requires. Never recomposed from a base URL, never URL-encoded, never trimmed |
| `sources[].sourceIdentity` | string or `null` | the wiki ledger's `source_identity`; `null` when this row has no ledger entry. This is the document's `source`: **secret-bearing**, stored verbatim because identity requires it, so it must not appear in logs, error messages, dumps, exports, document titles, or any UI surface — a diagnostic that must identify a source names the Stack and the document, not the string |
| `sources[].state` | `"live"`, `"retracted"`, or `null` | the ledger's state; `null` when this row has no ledger entry |

**Two families, and which one has which.** `storage_path` has two writers, and they store different
things — their strings coincide only for the first of them, which is why this payload names the column
instead of calling one member `identity`:

| family | how the row is written | `storagePath` | `sourceIdentity` and `state` |
| --- | --- | --- | --- |
| compiler-ingested source | the compiler registers a document for a source it ingested | the source string **verbatim** — an `http(s)://` URL or the caller's path | a ledger row exists: `sourceIdentity` equals `storagePath`, and `state` is `"live"` or `"retracted"` |
| uploaded document | `POST /stacks/:stackId/documents` (§6) | `uploads/{stackId}/{documentId}{ext}` | **no ledger row exists at all** (the ledger is written by the wiki ingest coordinator, never by the upload route): both members are `null` |

Both ledger members are always PRESENT and explicitly `null` when there is no ledger row, never
omitted: an upload and a member the route forgot to describe must not look alike. A listing built on
the ledger alone would silently omit every uploaded document, so the read is of the document table
with the ledger joined beside it by identity-string equality.

Sorted ascending by `storagePath` in **UTF-8 byte order** (`COLLATE "C"`), tie-broken by
`documentId`, so the order is deterministic without inventing a rule.

Byte order is **not** UTF-16 code-unit order, and the two disagree past the BMP: `U+FF21` encodes as
`EF BC A1` and `U+20000` as `F0 A0 80 80`, so byte order puts `U+FF21` FIRST, while JavaScript
compares UTF-16 code units — U+20000 is the surrogate pair `\uD840\uDC00` and its lead `D840` sits
BELOW `FF21`. So the wire order of `s/z.md`, `s/Ａ.md` (U+FF21), `s/𠀀.md` (U+20000) is exactly that,
and neither a `localeCompare` nor a code-unit sort in TS answers it. The divergence is pinned by a
test, so the comparison must not be "corrected" into code units later.

Five answers, no glyph sharing:

| What the wire says | What it means |
| --- | --- |
| the entry is present with `state: "live"` | a compiler-ingested source that is still current |
| the entry is present with `state: "retracted"` | a compiler-ingested source that was removed by the retraction route; the ledger row survives so "removed" stays distinguishable from "never ingested" |
| the entry is present with `sourceIdentity: null, state: null` | the document row exists and has no ledger entry: every uploaded document |
| the `storagePath` is ABSENT from the array | this Stack holds no document row whose storage path is that string |
| the array is `[]` | **the read succeeded**, and this Stack holds no document row at all |

**Every status on this route**

| Status | Body | Meaning |
| --- | --- | --- |
| `200` | `{"sources":[{…}]}` | the read ran; an empty array means this Stack holds no document row |
| `400` | `{"error":{"code":"invalid_request","message":"…"}}` | the path segment is not a Stack UUID; no statement runs, so the message quotes no SQL |
| `401` | `{"detail":"Invalid or missing API key. Provide it in the X-API-Key header."}` | only when `AKS_API_KEY` is configured — the KG app's own guard and body, because this path belonged to the KG app before the route existed |
| `403` | `{"error":{"code":"forbidden","message":"rejected by origin policy"}}` | the mount's origin policy (§2.5) |
| `500` | `{"error":{"code":"internal_error","message":"…"}}` | the read threw — including a database that is configured and unreachable |
| `503` | `{"error":{"code":"retraction_requires_stack","message":"…"}}` | the deployment cannot serve this read at all: no database, so no ledger |

The two messages a client may quote, verbatim:

```
400 invalid_request: `stackId` must be a Stack UUID; any other segment names no Stack, so nothing was read.
503 retraction_requires_stack: this host has no database, so it holds no source-document ledger: the listing was not read, which is not the same answer as an empty list.
```

**An empty list and an unread list are different answers, and they never look alike.**
`retraction_requires_stack` is NOT a new error code, and this route mints none: it is the refusal the
compiler mount's retraction route already answers on this same prefix for exactly this deployment —
a host with no database, which therefore holds no per-Stack ledger — and that module records why the
status is `503` there rather than the `409` its sibling uses (the `409`s on this surface are about a
resource the caller named, while this one says the DEPLOYMENT cannot serve the operation at all). The
message is this route's own, because the code names the fact and the request decides the sentence.

Concretely: `200` with `"sources": []` is the only wire form that means "this Stack holds no
document row". A `503` means **nobody read it**, and a `500` means **the read failed**. Both refusals
carry `error` and no `sources` member at all, so neither can be mistaken for an empty list, and an
`storagePath` a caller cannot find in a `200` array is genuinely absent.

One consequence worth naming: a well-formed Stack UUID that does not exist answers
`200 {"sources": []}`, exactly like an empty Stack. That is not an unread answer — the read DID run
and found no row naming that Stack — but a caller assembling a path to delete must not read it as
proof that the Stack exists.

A second one, and the sharper: **`storage_path` is NOT unique.** The only uniqueness
`stack_documents` carries is `(stack_id, source_hash)`, and the current-row index
`idx_docs_current` is not unique either, so two document rows of one Stack can hold the SAME
`storagePath`. The compiler's own write no longer produces that state — it addresses a document by
`(stack_id, storage_path)` and updates the row in place (§5.1.2), so re-ingesting one source with a
changed body no longer mints a second row under the unchanged string — but a Stack written before
that rule still holds the pair, and the schema still permits it. Where such a pair exists this read
answers TWO entries carrying that one path, and `DELETE /stacks/:stackId/sources/:identity` refuses
it with `409 ambiguous_source` (a pre-existing rule of the removal route, unchanged here). So a
published `storagePath` is not a promise that a delete will succeed: it names every row that shares
it, and the removal route takes no document id, so no request can delete one of them alone.

**Claiming.** `GET` on exactly this path, with NO query string, and nothing else. `POST` and `PUT` on
the same path, a trailing slash, a further segment after `sources`
(`/stacks/x/sources/<identity>`), a `sourcesz` sibling, and `GET /stacks/:stackId` all still reach
the KG sub-app exactly as they did before this route existed (§2.1). A URL carrying a query string
(`/stacks/x/sources?limit=5`, and equally the bare `/stacks/x/sources?`) is likewise NOT claimed.
The test is the literal `?` in the request target, NOT the parsed search: a bare `?` parses to an
EMPTY search, so a rule that asked whether the search parsed empty would have claimed it, turning a
`404` the graph app answered into a `200` nobody described. Node 22's `fetch` serializes the target
without the trailing `?`, while Node 24 (CI's pin) preserves it — so a client exercising this shape
must send it verbatim. The `GET` on `/stacks/x/sources/<identity>` is the sharpest of the declines: it is the
retraction path with a different method, it is answered by the graph app, and it carries that app's
`access-control-allow-origin: *` (§2.5).

---

### 5.11 Compile jobs: `POST /api/compile/jobs`, `GET /api/compile/jobs`, `GET /api/compile/jobs/:jobId`

`Provenance: read from code`

**Additive, and outside §3's census.** These three host routes (`claimCompileJobRoutes`,
`packages/api/src/host/compile-jobs/compile-job-routes.ts:234`) were added after the head §1
measured; the counts in §3 are the ingest-related routes at that head. `POST /api/compile` (§5.2)
is unchanged: still synchronous `200` with `{...CompileResult, dimensions}` or `409 busy`.

**A separate job model, not `IngestJob`.** A compile job has no ingest half and no two-dimension
state machine: its record is one ordered list of five steps plus a lint snapshot and a `dimensions`
array. It lives in its own table `wiki.compile_job`
(`packages/wiki/src/dimensions/wiki/migration_wiki_jobs.sql:79`, PK `(stack_id, job_id)`, RLS
`tenant_isolation` policy at `:127`), never in `wiki.ingest_job`, and its ids are `cmp_<ULID>`
(`mintCompileJobId`, `packages/wiki/src/services/compile-jobs/id.ts`), not `ing_…`.

**Request.** All three routes read `?stackId=` through the mount's `queryStackOf`
(`packages/api/src/host/api.ts:565-572`) — the same query-first Stack settlement as
`POST /api/compile` (§5.2). `POST /api/compile/jobs` additionally accepts an optional
`?mode=changed|all` query (default `changed`), settled by the same `settleCompileMode` helper
`POST /api/compile` uses (`packages/api/src/host/api-compile-mode.ts:91`): the LAST occurrence of
a repeated parameter wins, an absent parameter leaves the `changed` default, and any other value
(blank included) answers `400 invalid_request` with the wiki-owned message
`` `mode` must be one of changed, all; any other value names no compile mode, so nothing was compiled. ``.
The two `GET` routes ignore `?mode=`. No body is read, even on `POST`. `:jobId` is one path segment; a nested path or a percent-escape
is not claimed by this module.

Guard order on `POST`: unwired host → `503 jobs_unavailable`; Stack settlement prologue → `400`
malformed `stackId`, `409 stack_unnamed`, `404`/`503` Stack refusals; then `mode` settlement → `400
invalid_request`; only then the Stack compile lock (`409 busy`) and the durable job row. An invalid
`mode` therefore takes no lock and creates no job row, and a malformed `stackId` answers its Stack
refusal before `mode` is examined.

| Field | Type | Required | Default | Bounds | Source |
| --- | --- | --- | --- | --- | --- |
| `stackId` (query) | string | conditional | none | `stackIdProblem` → `400 invalid_request`; `409 stack_unnamed` when a database is configured and none is named | `api.ts:565-572`, `:359-368` |
| `mode` (query, `POST` only) | string | no | `changed` | `COMPILE_MODES`: `changed \| all`; repeated parameter takes its LAST occurrence; any other value (blank included) → `400 invalid_request` after Stack settlement and before the lock | `settleCompileMode`, `packages/api/src/host/api-compile-mode.ts:91` |

**`POST /api/compile/jobs` — success `202`:** `CompileJobAccepted`
(`packages/wiki/src/services/compile-jobs/view.ts:49`, built by `compileJobAcceptedOf` at `:114`):
`{jobId, kind: "compile", stackId, status: "queued", mode, createdAt, steps}`. `mode` is the
resolved compile mode (`changed` by default, or the explicit `all`), persisted on the job row.
`steps` is the five queued step snapshots in execution order (`wiki`, `kg`, `lintKg`, `lintCorpus`,
`prose`). The durable row exists before the response is sent (`createCompileJob`,
`packages/wiki/src/services/compile-jobs/store.ts:156`, records it `running` with its mode), and
the detached run is launched without being awaited by the seam (`acceptCompileJob`,
`packages/api/src/host/compile-jobs/api-compile-jobs.ts:229`, launch at `:216`) before the HTTP
adapter writes the `202` (`acceptAsyncCompile`, `api-compile-jobs.ts:267-276`).

**MCP twin `compile_job_create`.** The wiki MCP tool (`packages/wiki/src/mcp/compile-job-tools.ts`)
mirrors `POST /api/compile/jobs` through the same `acceptCompileJob` seam via an injected host
port: `stackId` is required, `mode` is the optional `changed|all` enum (default `changed`), and an
accepted call returns the bare `CompileJobAccepted` body. The seam's refusals become the
`compile_kg`-style payload `{outcome:"refused", reason, message}` with `isError` unset, carried
in the wiki `jsonResult` envelope — `busy` and `jobs_unavailable` — while an unknown or malformed
`stackId` answers the shared Stack error and an omitted `stackId` or invalid `mode` is refused at
schema validation. The tool is always registered; an absent host port answers `jobs_unavailable`
with the same message.

*Shape derived from code, values illustrative:*

```json
{
  "jobId": "cmp_01J8Z4Q7X3KQ9V6M2R8T5W1Y4B",
  "kind": "compile",
  "stackId": "<uuid>",
  "status": "queued",
  "mode": "changed",
  "createdAt": "2026-12-28T00:00:00.000Z",
  "steps": [
    { "name": "wiki", "status": "queued", "startedAt": null, "endedAt": null, "summary": "", "counts": {}, "reasons": [] }
  ]
}
```

**`GET /api/compile/jobs` — success `200`:** `{"jobs": [<CompileJobView>…]}` — durable rows of
one Stack only, newest transition first (`order by updated_at desc`), capped at **50**
(`COMPILE_JOBS_LIST_LIMIT = 50`, `compile-job-routes.ts:40`; store clamp `MAX_LIST_LIMIT = 50`,
`store.ts:32`, `listCompileJobs` at `:208`). Each entry is projected through `compileJobViewOf`
(`view.ts:85`) with `statusReason`/`stalledSince` attached on read.

**`GET /api/compile/jobs/:jobId` — success `200`:** one `CompileJobView`, not wrapped. An unknown
id answers `404 job_not_found`, and a job id from another Stack is indistinguishable from an
unknown id because both queries bind `stack_id` inside `withTenant`.

**`CompileJobView`** (`view.ts:30`): `id`, `kind: "compile"`, `stackId`, `source: "recompile"`,
`status`, `mode`, `createdAt`, `updatedAt`, `steps`, `dimensions`, `lint`, optional `statusReason`,
optional `stalledSince`.

| Member | Shape |
| --- | --- |
| `status` | `running \| done \| failed \| busy \| partial`. `failed` when any step is `failed`/`busy`; `partial` when no step failed and one is `skipped`/`warning`; `done` otherwise (`compileJobStatusOf`, `compile-job-runner.ts:119`) |
| `mode` | `changed \| all` — the compile mode the job was accepted with, persisted in `wiki.compile_job.mode` (default `changed`). The `wiki` step receives it as `CompileOptions.mode` and the `kg` step as the `compile-kg` query `mode` (`compile-job-wiki-steps.ts`, `compile-job-kg-steps.ts`); `prose` and both lint steps ignore it. `changed` is incremental on both compile steps; `all` forces full re-extraction on both. Parsed against `COMPILE_MODES`: a row whose stored mode names neither value is unreadable and declined |
| `steps[]` | Exactly `{name, status, startedAt, endedAt, summary, counts, reasons}` (`CompileStep`, `packages/wiki/src/services/compile-jobs/types.ts:46`), never extra keys. `name` ∈ `wiki, kg, lintKg, lintCorpus, prose` in that execution order; `status` ∈ `ok, warning, skipped, failed, busy, running, queued` |
| `dimensions` | `readonly DimensionOutcome[]`, the same union `POST /api/compile` returns (§5.2, §9.3) |
| `lint` | `{verdict, byDimension, findingsByDimension}`: `verdict` is `LintDecision` (`proceed \| review \| dismiss`); `byDimension[dim]` is `DimensionLintState` (`findingCount`, `findingsByThreat`, `untieredCount`, `blocked`); `findingsByDimension[dim]` is `DimensionFindingsPage` (`findings`, `truncated`, `omittedCount`), ordered and capped at `MAX_FINDINGS_PER_DIMENSION = 1000` (`lint-findings.ts:151`); the invariant `findings.length + omittedCount === findingCount` holds per dimension (`types.ts:1117-1119`) |
| `statusReason` | `{reason, kind}` attached by the read through `withCompileJobStatus` (`status.ts:160`), never persisted. `kind: "observed"` for a failed step's reason (and for a stored `busy` status, though `409 busy` never creates a job); `kind: "derived"` for a stall or a reaped row (`describeCompileJobStatus`, `:122`) |
| `stalledSince` | The last `updatedAt` when the job is non-terminal and silent past `LLMWIKI_INGEST_JOB_STUCK_AFTER_MS` (the shared bound `resolveIngestJobStuckAfterMs`); a reaped row's step carries `abandoned: no update since …; the process that owned it stopped` and `statusReason.kind: "derived"` |

**Per-step deadlines and failure propagation.** Each step runs under its own deadline, resolved
once per accepted job from the same `env` the steps receive (`resolveCompileJobDeadlines`,
`packages/api/src/host/compile-jobs/compile-job-deadlines.ts:78`, called from
`compile-job-runner.ts:263`). Precedence is `deps.deadlinesMs` > env > built-in default: the
programmatic `CompileJobRunnerDeps.deadlinesMs` override (`compile-job-runner.ts:67`) wins as-is
(no re-parse), otherwise the step's variable is parsed as a trimmed positive integer, and an
absent, blank, zero, negative, fractional or non-numeric value falls back to the default.

| Step | Environment variable | Default |
| --- | --- | --- |
| `wiki` | `LLMWIKI_COMPILE_JOB_WIKI_DEADLINE_MS` | `300000` ms (300 s) |
| `kg` | `LLMWIKI_COMPILE_JOB_KG_DEADLINE_MS` | `600000` ms (10 min) |
| `lintKg` | `LLMWIKI_COMPILE_JOB_LINT_KG_DEADLINE_MS` | `60000` ms (60 s) |
| `lintCorpus` | `LLMWIKI_COMPILE_JOB_LINT_CORPUS_DEADLINE_MS` | `60000` ms (60 s) |
| `prose` | `LLMWIKI_COMPILE_JOB_PROSE_DEADLINE_MS` | `600000` ms (10 min) |

The variable names live in `COMPILE_JOB_DEADLINE_ENV` (`compile-job-deadlines.ts:18`) and the
defaults in `DEFAULT_COMPILE_JOB_DEADLINES_MS` (`:27`). Expiry settles the step `failed` with
`deadline exceeded: step '<name>' did not finish within <ms>ms` (`timeoutOutcome`,
`compile-job-runner.ts:108`), and late progress or settlement from the abandoned promise is
ignored. The job is **fail-fast**: a step that settles `failed` or `busy` marks every later step
`skipped` with reason `previous step '<name>' failed` (`skippedSnapshot`, `:233`), and the job
settles `failed`, never `partial`. There is no `AbortSignal` in this fix, so abandoned in-flight
work can keep running in the background after its step is marked failed: `runStep`
(`compile-job-runner.ts:137-165`) races `Promise.race([work, expiry])` (`:151-164`) and abandons
the step promise instead of cancelling it. **Named follow-up:** thread an `AbortSignal` through the
step seam and cancel the abandoned work in `runStep` (`compile-job-runner.ts:151-164`).

**Incremental by default on both compile steps.** A compile job is incremental on `wiki` and `kg`
by default: an accepted job with no `?mode=` persists `mode: "changed"`, the `wiki` step compiles
with `CompileOptions.mode: "changed"` (source-level incremental) and the `kg` step calls
`compile-kg` with query `mode: "changed"` (L1/L2 ledger and cache reuse). An explicit
`?mode=all` persists `all` and forces a full compile on both steps; the `prose` step still runs
scope `all` and both lint steps are unaffected by the job's mode. This matches the compile defaults:
both wiki and KG default to `changed` and `all` forces a full compile (the KG compile default moved
from `all` to `changed`).

**The `prose` step.** Runs with scope `all` — the whole Stack (`PROSE_AUDIT_CHANGE_SET`) — the only
compile path that does; synchronous `POST /api/compile`, `compile-kg` (§6.4) and per-document
compile keep scope `changed`. Cost bound: a recompile-all prose step makes at most
`min(200, unique pending pairs after dedupe)` JEV calls (`maxPairs = 200` by default, lowered by
`LLMWIKI_CONTRADICTION_MAX_PAIRS`); pairs whose derived finding id is already stored are skipped
before billing. Engine off (`LLMWIKI_CONTRADICTION_ENGINE !== "1"` or empty `TYPESAFE_API_KEY`)
settles the step `skipped` with explicit reasons naming the open door (`engineOffOutcome`,
`compile-job-prose-step.ts:89`) and performs no candidate read and no JEV call. `createProseStep`
(`:178`) records counts (pages/claims evaluated, findings created/updated, pairs judged/dropped by
cap, errors, cost ceiling) and a summary; it owns no internal deadline, so its only timeout is the
runner's `prose` deadline from the table above. Findings stay in the contradiction table served by
`GET /stacks/:id/contradictions`, and the job never duplicates the prose findings DTO.

**Retention.** No TTL, and no DELETE or retry route for compile jobs. The durable row is written on
acceptance and mirrored on every transition; the boot reaper (`settleAbandonedJobs`,
`packages/wiki/src/services/ingest/jobs/reaper.ts:267`, covering `wiki.compile_job` through
`packages/wiki/src/services/compile-jobs/reaper.ts`) settles stalled rows and never deletes them.
A job stays readable by id after a process restart; every read goes to `wiki.compile_job` (there is
no in-memory registry path for compile jobs).

**Errors** (all three routes; envelope `{"error":{"code","message"}}`):

| Status | Body / code | Emitted at | Branch or fatal? | Written server-side? |
| --- | --- | --- | --- | --- |
| `503` | `{"error":{"code":"jobs_unavailable","message":"this host does not track compile jobs"}}` | `writeCompileJobsUnavailable`, `compile-job-routes.ts:62`; `api-compile-jobs.ts:41`, `:235-241` | **Must branch** — this host tracks no compile jobs | Nothing; settled BEFORE Stack settlement, mode and the lock |
| `403` | `{"error":{"code":"forbidden","message":"rejected by origin policy"}}` | `passesOriginPolicy`, `packages/api/src/host/api.ts:489` | Fatal | Nothing; runs first |
| `400` | `invalid_request` / `<stackIdProblem>` | `queryStackOf` → `namedStackOf`, `api.ts:565-572`, `:359-368` | Fatal | Nothing |
| `400` | `invalid_request` / `` `mode` must be one of changed, all; any other value names no compile mode, so nothing was compiled. `` (`POST` only) | `settleCompileMode`, `packages/api/src/host/api-compile-mode.ts:91`, called from `handleCompileJobCreate`, `compile-job-routes.ts:118` after Stack settlement and before the lock | Fatal — retry with `changed` or `all` | Nothing; no lock, no job row |
| `409` | `stack_unnamed` | the same prologue (`settledStackOf`, `compile-job-routes.ts:75`, `writeStackRefusal`) | **Must branch** — retry with `?stackId=` | Nothing |
| `404`/`404`/`503` | `unknown_stack` / `stack_inactive` / `stack_lookup_failed` | `respond.ts:82-113` via `stackRefusalFor` | **Must branch** | Nothing |
| `409` | `{"error":{"code":"busy","message":"another compile is in progress"}}` (`POST` only) | `acceptCompileJob`, `api-compile-jobs.ts:246` | **Must branch** — retryable; **no job is created** | Nothing |
| `404` | `{"error":{"code":"job_not_found","message":"no compile job '<jobId>'"}}` (`GET` one only; empty id → `no compile job ''`) | `handleCompileJobRead`, `compile-job-routes.ts:195-208` | **Must branch** — stop polling this id | Nothing |
| `500` | `internal_error`, OR the dispatcher's empty-bodied fallback | `respondToThrow`, `api-resolutions.ts:148-159`; `writeFallbackError`, `server.ts:704-707` | Fatal | Possibly |

The `409 busy` lock is the Stack compile lock `kg:compile:stack:<stackId>` (`stackCompileLockKey`,
`packages/llmwiki-kg/ts/src/core/compile-lock.ts:52`), shared with `compile-kg` and per-document
compile — not the file mutation lock `POST /api/compile` takes. It is released when the detached run
finishes, whatever the runner did.

**Polling.** Poll `GET /api/compile/jobs/:jobId?stackId=<id>` every 3–5 s with backoff until
`status` is terminal (`done`, `partial`, `failed`, `busy`). There is no SSE route and no
move/delete verb for compile jobs; a new `POST /api/compile/jobs` mints a new `cmp_…` job.

---

## 6. KG service surface (`/stacks/…`) — internal, documented for completeness

`Provenance: read from code` for its four routes.

Reminder from §2: this surface is **not** the frontend contract. It is included because it is
reachable on the same port, and because a client that accidentally calls it gets very different
error shapes (`{"detail": …}`).

### 6.1 `POST /stacks/:stackId/documents/:doc_id/ingest` (phase one)

**Request: path parameters plus query flags, no body.** Validated by Zod in
`parseIngestRequest` (`packages/llmwiki-kg/ts/src/routes/ingest/request.ts:169-198`).

Schemas, quoted (`packages/llmwiki-kg/ts/src/routes/ingest/models.ts`):

```ts
export const StackIdParams = z.object({ stackId: pydanticUuid() });

export const DocIdParams = z.object({ doc_id: pydanticUuid() });
```
(`models.ts:123-126`)

```ts
export const IngestQuery = z.object({
  synthesize_descriptions: pydanticBoolean().optional(),
  ontology_contract: OntologyContractQuery.optional(),
});
```
(`models.ts:178-181`)

| Field | Type | Required | Default | Bounds / validation | Source |
| --- | --- | --- | --- | --- | --- |
| `:stackId` | UUID string | **yes** | — | `pydanticUuid()` — **a non-UUID is `422` `uuid_parsing`** | `models.ts:123` |
| `:doc_id` | UUID string | **yes** | — | same | `models.ts:126` |
| `?synthesize_descriptions` | boolean | no | `null` → the Stack's own default | `pydanticBoolean()`: accepts `true`/`false`/`1`/`0`; `""` and `"maybe"` are `422 bool_parsing`; a repeated parameter takes the **last** value | `models.ts:129-140`, `request.ts:64-70` |
| `?ontology_contract` | `"open" \| "strict" \| "persist"` | no | `"open"` when the Stack declares an ontology, `"strict"` when it declares none | `z.enum(INGEST_CONTRACTS)`; anything else is `422` in the query section. The parser leaves an absent value undefined and the contract is resolved where the Stack's declaration is read | `models.ts:140-176`, `request.ts:184`, `ontology-contract.ts:50`, `compile-chunks.ts:481-482` |

**Bound inside a regex/enum, called out:** the two UUID parameters carry an implicit format limit
(non-UUID → `422`), and `ontology_contract` is a closed enum — there is no free-text value.

**An absent contract resolves conditionally here, and the host route diverges — read this before you
port a call between the two surfaces.** On the KG routes an omitted `ontology_contract` is resolved
where the Stack's declaration is read: **`open` for a Stack that declares an ontology, `strict` for
one that declares none** (`resolveOntologyContract`,
`packages/llmwiki-kg/ts/src/routes/ingest/ontology-contract.ts:50`, called with the one Stack read
at `compile-chunks.ts:481-482`; the `kg` dimension resolves the same way). Explicit `open`, `strict`
and `persist` are unchanged. `POST /api/ingest` reads `ontology_contract` with the same spelling,
the same three values and the same last-occurrence rule, but an absent parameter there settles
**`persist`** whatever the Stack declares (§5.1), because the contract is settled before any Stack
lookup: `persist` is what the host path already did before the parameter existed, and changing the
default would break every existing caller unasked. A caller that wants `open` on `POST /api/ingest`
sends `?ontology_contract=open`.

**What `open` renders beside the catalog.** The open prompt carries the same *Type guidance (when
to use each declared type)* block and *Examples* block the `strict` prompt carries, rendered from
the resolved ontology and placed immediately after the `Catalog (orientation only)` line
(`buildOpenExtractionPrompt`, `packages/llmwiki-kg/ts/src/core/graph-prompt.ts`): a declared
description prevails, and a default entity type the declaration leaves silent gains the default
vocabulary's guidance at read time. A declaration without descriptions therefore still renders
guidance for its default entity types; only silent custom entity types and silent relationship
types render no guidance line. The type positions stay free strings — no `enum` — and a proposal
outside the declaration is still admitted with the model's own wording.

**The generated direction sentence.** A relationship type the declaration lists in
`antisymmetricRelationshipTypes` and describes carries the direction convention
`subject happens BEFORE / precedes object` — `A <TYPE> B` reads A before B, in that order —
rendered from one canonical constant shared with the default vocabulary's own description
(`ANTISYMMETRIC_DIRECTION`, `packages/llmwiki-kg/ts/src/core/ontology-descriptions.ts:46`;
appended at `:202`). The renderer appends it to that type's guidance line only when its
description does not already contain the phrase, so it appears exactly once. It is emitted only
for described antisymmetric types: an antisymmetric relationship type the declaration gives no
description renders no guidance line of its own, because relationship descriptions are not
merged from the default vocabulary. A declaration with no descriptions still renders the
default vocabulary's guidance for its default entity types under the resolved ontology, so the
prompt is no longer byte-identical to the unguided one.

**Pending decision:** `PUT /stacks/:stackId/documents/:documentId` still hardcodes the `open`
contract (`packages/llmwiki-kg/ts/src/routes/ingest/replace-extraction.ts:86`, §6.3), so the
conditional default does not cover the document-replacement path for a Stack that declares no
ontology.

**Success `200`:** `IngestionResult` (`models.ts:33-55`), field order = JSON key order
(`models.ts:16-20`):

```ts
export const IngestionResult = z.object({
  document_id: pydanticUuid(),
  chunks_created: z.number().int(),
  entities_extracted: z.number().int(),
  entities_in_stack: z.number().int(),
  relationships_extracted: z.number().int(),
  relationships_written: z.number().int(),
  relationships_in_stack: z.number().int(),
  truncated: z.boolean(),
  descriptions_synthesized: z.boolean(),
  extraction_pending: z.boolean(),
});
```

sent at `packages/llmwiki-kg/ts/src/routes/ingest/pipeline.ts:171` (`res.status(200).json(payload)`).
Phase one never writes graph rows, so `entities_extracted` and `relationships_extracted` are
literal `0` (`pipeline.ts:120-133`).

```json
{
  "document_id": "22222222-2222-4222-8222-222222222222",
  "chunks_created": 12,
  "entities_extracted": 0,
  "entities_in_stack": 340,
  "relationships_extracted": 0,
  "relationships_written": 0,
  "relationships_in_stack": 902,
  "truncated": false,
  "descriptions_synthesized": false,
  "extraction_pending": true
}
```

> **Phase one, not the whole job.** Ingest stores a document's chunks; it extracts nothing. So
> `entities_extracted` and `relationships_extracted` above are **phase-one placeholders** and stay
> `0` until the caller runs
> `POST /stacks/{stack_id}/documents/{doc_id}/compile` — nothing calls it automatically, and an
> ingested-but-uncompiled document is the normal state, not a failure.
> `extraction_pending` is what tells the two states apart: `true` in this response means those
> counters were not computed (not that the document contains no entity), and `false` in the
> compile response means they were, so a `0` there is a **computed zero**. A caller that skips
> the compile and asks the graph will see no relevant entities, which is an empty graph rather
> than a failed extraction.

**Errors**

| Status | Body | Emitted at | Branch or fatal? | Written server-side? |
| --- | --- | --- | --- | --- |
| `422` | `{"detail": [<PydanticErrorDetail>…]}` | `packages/llmwiki-kg/ts/src/routes/ingest/response.ts:15-19` | Fatal (client bug) | Nothing |
| `404` | `{"detail":"Document <docId> not found in Stack <stackId>"}` | `request.ts:201-206` | **Must branch** | Nothing |
| `500` | `{"detail":"Document file is missing on disk"}` | `request.ts:304-317` | Fatal (server state) | Nothing |
| `415` | `{"detail":"Document is not UTF-8 text. This endpoint reads UTF-8 text and DOCX documents only; convert the file to UTF-8 text before ingesting it."}` | constant `request.ts:280-282`, sent by `decodeOrConvert` at `:342-354` | **Must branch** — these bytes are not text: upload the content as UTF-8 text, or as a `.docx` | Nothing |
| `415` | `{"detail":"Document is a ZIP archive, but not a readable DOCX (Office Open XML) document. This endpoint reads UTF-8 text and DOCX documents only."}` | constant `request.ts:289-291`, sent by `convertArchive` at `:325-331` | **Must branch** — the ZIP signature is there but the archive is not readable Office Open XML: re-save a valid `.docx`, or convert it to UTF-8 text | Nothing |
| `401` | `{"detail":"Invalid or missing API key. Provide it in the X-API-Key header."}` | `packages/llmwiki-kg/ts/src/auth.ts:62-64` | **Must branch** — supply the key | Nothing |
| `500` | `text/plain` body `Internal Server Error` | `handleError`, `packages/llmwiki-kg/ts/src/server.ts:277-292`; the `text/plain` branch is `:285-288` — `res.status(status).type("text/plain").send("Internal Server Error")`. The adjacent `:290-291` is the **non-5xx** JSON `{detail}` branch, not this one | Fatal | Possibly (chunk write happens before the 200) |

One real `422` element, quoted from the pinned test
(`packages/llmwiki-kg/ts/src/errors-primitives.test.ts:71-76`; the wire type is
`packages/llmwiki-kg/ts/src/pydantic/wire.ts:17-28`):

```ts
    expect(onlyDetail(schema, { flag: "maybe" })).toEqual({
      type: "bool_parsing",
      loc: ["body", "flag"],
      msg: "Input should be a valid boolean, unable to interpret input",
      input: "maybe",
    });
```

and for the path parameters of **this** route, the pinned contract is
`loc: ["path","stackId"]` / `["path","doc_id"]` with `type: "uuid_parsing"`
(`packages/llmwiki-kg/ts/src/routes/ingest-contract.test.ts:58-64`). The array is built by
`toFastApiValidationError` (`packages/llmwiki-kg/ts/src/pydantic/mapper.ts`, exported at
`errors.ts:51`) and sent by `sendValidationFailure` (`response.ts:15-19`).

### 6.2 `POST /stacks/:stackId/documents/:doc_id/compile` (phase two)

**Request:** the same path parameters and the same `IngestQuery` flags as §6.1, **plus** its own
`?dry_run=` and `?mode=`:

```ts
export const CompileQuery = z.object({
  dry_run: pydanticBoolean().optional(),
});
```
(`CompileQuery` is read only by this route — parsed by `parseDryRun`; `?mode=` is parsed by this
route's own `CompileModeQuery` against the shared `COMPILE_MODES` constant, NOT added to
`CompileQuery`)

| Field | Type | Required | Default | Bounds | Source |
| --- | --- | --- | --- | --- | --- |
| all §6.1 fields | — | — | — | — | `parseIngestRequest` |
| `?dry_run` | boolean | no | absent (`undefined`) | `pydanticBoolean()`, else `422` **after** the ingest parameters in the same array | `parseDryRun`, details concatenated by `readCompileRequest` |
| `?mode` | string enum (`all` \| `changed`) | no | `changed` | `literal_error` at `["query","mode"]` (`Input should be 'all' or 'changed'`), appended **after** `?dry_run` in the same `422` array | `modeValidationFailure` in `compile.ts`, using the shared `COMPILE_MODES` constant |

`mode` selects the compile mode: `changed` (the default) requests the incremental compile; explicit
`all` preserves the full extraction of every stored chunk. The KG compile default moved from `all`
to `changed` (deliberate contract change), so both wiki and KG now default to `changed` and `all`
forces a full compile. The response body never echoes `mode`.

In `changed` mode the route consults the document compile ledger (`public.kg_document_compiles`) and
the L2 chunk extraction cache (`public.chunk_extractions`, keyed by `(stack_id, content_hash,
model_version, prompt_version, ontology_version)`): a ledger row keyed by `(stack_id, document_id,
model_version, prompt_version, ontology_version)` whose `chunks_hash` equals the SHA-256 of the
document's ordered `document_chunks.content_hash` values marks the document unchanged. Every
`content_hash` is the SHA-256 of the composed chunk text including the `document:`/`section:`/
`context:` header (§5.1.2), so changing the document title, a heading path or the preamble moves
the L2 key and `chunks_hash`, invalidating the L1 ledger row and the L2 lookups in `mode=changed`
(explicit `mode=all` ignores both caches). No `prompt_version`
bump is involved and the L2 key shape is unchanged: the extraction prompt framing is unchanged
(`PROMPT_CHUNK_METADATA_TEMPLATE = "stack_name: {stack_name}\n\n{chunk_content}"`, no
`chunk_index`, `prompt_version` prefix stays `prompt-v2:`). An
L1-unchanged document skips description synthesis and semantic assessment (existing findings
persist); when every chunk also has a usable cached raw answer it skips extraction too (zero
provider calls), re-folds the cached raw answers through the same parse/admission branch with the
current chunk index, still runs consolidation, the deterministic verdict and the audit (cached raw
extractions are re-folded and replayed through consolidation idempotently: rows upsert, the
observable snapshot stays unchanged), and answers `200` with a valid `CompileResult` carrying zero
extraction counters: `chunks_read` is the stored chunk count,
`entities_extracted`/`relationships_extracted`/`relationships_written` are `0`,
`descriptions_synthesized` is `false`, `extraction_pending` is `false`, the assessment fields read
`not-assessed` / `0` / `null` / `null`, `reused_chunks` is the stored chunk count and
`extracted_chunks` is `0`. A missing, malformed or invalid cache row is treated as a miss: the
chunk is re-extracted, the fresh raw answer is validated and upserted (never a provider failure or
a shape-mangled answer), and the document compiles (description synthesis and semantic assessment
stay skipped for an L1-unchanged document). A document with no L1 ledger hit extracts only the
chunks missing from L2, synthesizes descriptions when requested, assesses its committed change set
as today even when every chunk was warm in L2 — so a previously withheld document is assessed again
and still withheld on retry — and writes its ledger row in the same commit transaction as the
classification, unless any chunk failed or was shape-mangled, or the compile was refused or
withheld, none of which records a row. An L1 miss whose chunks are all warm in L2 therefore runs
consolidation, description synthesis (when requested) and semantic assessment with zero extraction
provider calls and records its ledger row only when the compile was not withheld. Explicit `mode=all` neither
reads nor writes either cache and reports `reused_chunks: 0` with `extracted_chunks = chunks_read`;
compile routes never call `chunkAndEmbed`, so there is no embedding pass to skip.

**Rollout — `mode=all` re-extracts STORED chunks and does NOT re-chunk.** A compile never invokes
the chunker, so a document whose chunks were stored before the section-context header landed keeps
its header-less rows and old `content_hash` values in both modes. It requires re-ingest or
`replace_document` / `PUT /stacks/:stackId/documents/:documentId`; the ERP prod document
(8 stored chunks) requires re-ingest or backfill, and no backfill tool was built.

**Document compile lock.** A real run (not `?dry_run=true`) takes the document's compile lock
through the shared non-blocking advisory-lock module (`core/compile-lock.ts`; `compileDocument`,
`compile.ts:727-749`) **before** its read stage, so a key already held answers `409`
`{"error":{"code":"busy","message":"another compile is in progress"}}` before anything is read or
healed and before any provider call or write — the lock is released in `finally`. A whole-stack
compile (§6.4) holds the same per-document key. That `409 busy` body is the one shape on this route
that uses the contract `{error:{code,message}}` envelope instead of `{detail}`.

**The legacy heal (`heal-chunks.ts`).** A `no-chunks` read is not answered at once: the route first
attempts the provider-free heal (`packages/llmwiki-kg/ts/src/routes/ingest/heal-chunks.ts`, whose
shared seam `readForCompileWithHeal` the whole-stack route uses; this route composes
`planChunkHeal` and `writeChunkHeal` itself, `readHealingLegacy` at `compile.ts:317-338`). The join
is the identity pair the API already publishes — `stack_documents.storage_path =
wiki.source_documents.source_identity` for the same `stack_id`, with LIVE rows on both sides
(`forgotten_at is null`, `superseded_at is null`, `retracted_at is null`) and never a hash match.
The seed text is the corpus row's full markdown with `buildDocument`'s leading frontmatter block and
its trailing newline stripped, which recovers the body the host ingest chunked; it is composed
deterministically through the same `composeSectionChunks` entry (§5.1.2), with
`wiki.source_documents.title` as the `document:` title — ATX heading sections, the 1024/200
sentence chunker inside each section body, and the bounded header prepended before hashing — so
the stored `content_hash` is the SHA-256 hex of the composed chunk text including the header,
`token_count` counts the composed chunk (header included; the 1024-token accounting refers to the
section body), and `chunker_strategy: "sentence"`; written with `embedding` NULL and `on conflict
(document_id, chunk_index) do update`. The heal calls no embedding or extraction provider and costs
no request.

**A refused request writes nothing.** Because the heal is PLANNED first and written only after the
extraction-request budget passes, an over-cap request answers `413` with zero `document_chunks` rows
created, and a held compile lock answers `409 busy` with zero rows created. `409` for no chunks is
therefore still answered only when no live corpus row matches or the recovered body yields no chunk
— with the SAME prose `detail` body below, unchanged, and no machine-readable reason. A deployment
without the wiki schema (`42P01`) is treated as no source match, never a `500`. A `?dry_run=true`
request heals nothing (a dry run writes no stored row), so a legacy document it cannot plan without
writing keeps this `409`.

**Success `200` (real run):** `CompileResult` (`models.ts`) — note `chunks_read` instead of
`chunks_created`, and no `truncated`. The nine keys `CompileCore` declares come first, in this order,
`extraction_pending` included; **four** semantic-assessment keys and **two** additive chunk
counters are appended after them, and a real run emits all fifteen:

```json
{
  "document_id": "22222222-2222-4222-8222-222222222222",
  "chunks_read": 12,
  "entities_extracted": 47,
  "entities_in_stack": 387,
  "relationships_extracted": 61,
  "relationships_written": 61,
  "relationships_in_stack": 963,
  "descriptions_synthesized": false,
  "extraction_pending": false,
  "contradiction_assessment": "assessed",
  "contradiction_findings": 1,
  "contradiction_reason": null,
  "contradiction_detail": null,
  "reused_chunks": 0,
  "extracted_chunks": 12
}
```

The appended fields (declared by `CompileResult.extend`, `models.ts`; the assessment fields are
filled by `contradictionReport` and the two counters by `compileResponse` from the compile seam's
`ProcessedIngest.cache` tally, in `compile-document-core.ts`) are **unconditional**: a client never
has to infer a fact from a missing key.

| Field | Type | Meaning |
| --- | --- | --- |
| `extraction_pending` | `false` | always `false` here, and the mirror image of the ingest body's `true`: this run DID extract, so `entities_extracted` and `relationships_extracted` above are computed counts, and a `0` among them is a finding rather than a placeholder |
| `contradiction_assessment` | `"assessed" \| "not-assessed"` | whether the semantic contradiction engine judged this compile's committed diff |
| `contradiction_findings` | integer | how many contradictions it reported — and, being the count the second transaction persisted, how many of this Stack's `kg_contradiction_findings` rows this run stored or refreshed |
| `contradiction_reason` | `"engine-unconfigured" \| "assessment-failed" \| "budget-exhausted" \| null` | why no judgement was produced; a **closed** set (`z.enum(CONTRADICTION_REASONS)`, `models.ts`) so an unknown string never reaches a client; `null` for a run that ran |
| `contradiction_detail` | string \| null | the vendor's own failure text, or the pair-ceiling arithmetic behind the reason, kept verbatim so an operator acts on what happened; `null` when there is nothing more to say |
| `reused_chunks` | integer | chunks whose extraction was not requested from the provider: L2 cache hits plus every stored chunk of an unchanged document the L1 ledger skipped; `0` in explicit `mode=all` and on the unchanged-skipped body it equals `chunks_read` |
| `extracted_chunks` | integer | chunks for which one provider extraction call was made within a compiled or unchanged-skipped document (retries do not inflate it; a document that failed mid-compile contributes no tally); `chunks_read = reused_chunks + extracted_chunks` on every compiled and unchanged-skipped document |

`budget-exhausted` is emitted only by an injected engine runtime with a zero ceiling; an
environment-configured deployment cannot produce it, because a non-positive
`LLMWIKI_CONTRADICTION_MAX_PAIRS` falls back to the default
(`packages/llmwiki-kg/ts/src/core/contradiction/engine-config.ts:150-155`).

`LLMWIKI_CONTRADICTION_MAX_PAIRS` is named for pairs, not for edge pairs, and it bounds
**every** pair source: the edge pass, the node pass and the prose pass each hand the
classifier at most that many pairs, so a configured `1` costs at most three billed
`decide()` calls — one edge pair plus one node pair plus one prose pair. It is each pass's
ceiling, not a cap on the run: the default of 200 per pass permits up to 600 billed
`decide()` calls across the three passes. The "pair-ceiling arithmetic" in
`contradiction_detail` sums the edge pass and the node pass for that reason (the prose pass
is a separate pass with its own ceiling and is not part of that report), and an unset
variable leaves every pass at the single house default (`DEFAULT_MAX_CANDIDATE_PAIRS`,
200) — the same constant that answers an optionless `selectNodeCandidates` call and a run
that judged nothing, so no report can state a ceiling the code did not use. The prose pass
reads the same number: its unique claim-paragraph × cited-span pairs are capped at
`LLMWIKI_CONTRADICTION_MAX_PAIRS`, defaulting to the same `DEFAULT_MAX_CANDIDATE_PAIRS`.
At compile time the pass reads only the compiled page's claims (`changed` gate); the explicit
`POST /stacks/:stackId/contradictions/prose-audit` (§6.5) reads the whole Stack (`all` gate).

Two cardinality declarations decide which pairs the engine can ask about at all, and both are
environment settings on the same engine
(`docs/configuration/environment-variables.mdx`, section "Semantic contradiction engine (JEV)").
Both default to the empty list, so an unconfigured deployment leaves every relationship type at
UNKNOWN cardinality and a distinct-object pair still reaches the model:
`LLMWIKI_CONTRADICTION_EXCLUSIVE_PREDICATES` declares relationship types single-valued, and
`LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES` declares them multi-valued. A pair under a
multi-valued declaration is a structural non-contradiction: the engine settles it before any
request, so it costs nothing, produces no finding and writes no `kg_contradiction_verdicts` row.
A relationship type named on both lists is single-valued. No wire field in this route carries
the declarations or their counts; what a client sees is that a declared multi-valued predicate
yields `contradiction_assessment: "assessed"` with `contradiction_findings: 0`.

The Stack's declared **antisymmetric** relationship types are the third declaration the engine
reads, and they travel on the Stack ontology rather than in the environment
(`antisymmetricRelationshipTypes`, `core/ontology.ts`). A type declared antisymmetric decides two
things at once: opposite-direction edges of it become candidate pairs, and such a pair is
classified `inverted_ordering` — one predicate declared antisymmetric, asserted `A -> B` and
`B -> A` over the same unordered endpoint pair, which cannot hold in both directions. The
classification joins `CONTRADICTORY_CLASSIFICATIONS`, so the reporting gate keeps it on the same
terms as `direct_contradiction` (at or above the reported-confidence floor), its severity band is
the model's own and is not clamped, and the policy base recommendation is `human_review`. For an
inverted pair the antisymmetric declaration outranks a multi-valued one: a type named on both
lists still yields `inverted_ordering` instead of being suppressed as a multi-valued collision.
An undeclared type is never paired this way, so a two-way `PART_OF` produces no candidate at all.
No new wire field is emitted for any of this; the classification reaches a client in the finding's
`classification` and in the verdict row `kg_contradiction_verdicts.classification`, which is free
text with no CHECK constraint by design — the same vocabulary rule the other classifications
follow.

A contradiction finding's `message` names both stored assertions, sorted by code unit, each rendered
as `"subject" TYPE "object" [polarity/modality]`. The bracketed force suffix is present whenever the
row stores either axis, with `unstated` for an axis it does not store (for example
`[negative/unstated]`), and omitted when both axes are unset, so two assertions differing only in
force never render identical text.

The three **outcomes** are told apart by the first two fields, not by a third wire value:
`assessed` + `0` is a graph judged and CLEAR, `assessed` + `n > 0` is a graph that contradicts itself
(each finding is stored at threat `HIGH`, tier `provider-judgement`), and `not-assessed` is a run that
produced no judgement at all. Two rules follow, and a client must not get either wrong:

1. **A failed assessment is NEVER reported as zero findings.** `contradiction_findings: 0` means
   "judged, nothing found" only when `contradiction_assessment` is `"assessed"`; for `"not-assessed"`
   it means "no judgement exists", and the reason says which one. A vendor outage therefore cannot be
   mistaken for a clean graph — the body reads `not-assessed` / `assessment-failed`.
2. **`null` means "not applicable", never "absent".** All four keys are emitted on every real run,
   whatever the deployment configured: a deployment with no engine answers `"not-assessed"` /
   `"engine-unconfigured"` rather than omitting the keys, so "this deployment runs none" and "this
   server changed its response shape" cannot read the same. Omitting a key is a contract violation,
   not an optimisation.

A contradiction no longer refuses the WRITE: the document lands, and the finding is persisted and
reported afterwards. A **grave** one — a `HIGH` `provider-judgement` finding — withholds the RUN
instead: the route answers `409 compile_withheld_by_contradiction` carrying one `res_` token per open
quarantine block, and its body states that the rows WERE written and are withheld pending
resolution, because the judgement happens after the write transaction committed. "Withheld" is not
only a status: from that moment the entity and relationship rows the finding judges stop being
served by `POST /aks/v1/context`, `GET /aks/v1/traverse`, `GET /aks/v1/entities`,
`GET /aks/v1/entities/:name` and `GET /domain/kg/stacks/:stackId/graph`, until a human justifies the
block (`POST /stacks/:stackId/contradiction-blocks/:token/resolve`); a rejection leaves them hidden
because the contradiction still stands. An open block whose finding the assessment sweep auto-retired
(`status: "auto_retired"`, the pair is no longer a candidate) is closed to `justified` without a
human answer, so the withheld rows are served again and the finding stops asking questions. `GET /aks/v1/export` and the rendered pages stay wide, and
`GET /aks/v1/export` is the archival copy rather than a retrieval answer.
Every other
judgement answers `200` with the fifteen fields above. `409` therefore has three shapes on this
route — the deterministic lint verdict (see §8), the two non-verdict refusals, and this withheld
write — and the body's `code` is what separates the third: the verdict gate rolled its rows back,
this one left them stored.

**Success `200` (`?dry_run=true`):** `CompilePlan` (`models.ts`), never refused for cost —
the plan is answered before the cap is asserted (`sendPlanOrRefusal`, `compile.ts`):

```json
{ "dry_run": true, "planned_chunks": 12, "planned_chat_requests": 12, "cap": 1000, "would_refuse": false, "reused_chunks": 0 }
```

`cap` is whatever `LLMWIKI_KG_MAX_EXTRACTION_REQUESTS` resolves to, and **`1000` when that variable
is unset** (`KG_EXTRACTION_REQUEST_CAP_DEFAULT`, `packages/foundation/src/extraction-request-cap.ts:59`,
`:71`).

`planned_chunks` and `planned_chat_requests` count the chunks that would be sent to the extraction
provider. In explicit `mode=all` that is every stored chunk and `reused_chunks` is `0`. In `mode=changed`
(the default) the plan reads the L1 ledger and ALWAYS runs the read-only L2 preflight
(`preflightChunkExtractionsOnTransaction`), writing nothing: `planned_chunks` is the L2 cache
misses and `reused_chunks` the cache hits for every chunk, including a document the L1 ledger
marks unchanged — an all-warm unchanged document therefore plans `planned_chunks: 0` with
`reused_chunks` equal to `chunks_read`, while missing or corrupt L2 rows plan their misses.
`would_refuse` is computed on those planned chat requests, so a fully cached document never
answers `would_refuse: true`; the `mode=changed` spend brake (the real run's `413` path) bounds
the same cache-miss extraction requests rather than `chunks_read`, including for an L1-unchanged
document whose L2 rows are missing or unusable, and a dry run writes no ledger row and no cache
row.

**Errors**

| Status | Body | Emitted at | Branch or fatal? | Written server-side? |
| --- | --- | --- | --- | --- |
| `422` | `{"detail":[…]}` | `response.ts:15-19` | Fatal | Nothing |
| `409` | `{"error":{"code":"busy","message":"another compile is in progress"}}` | `compileDocument`, `compile.ts:737-743` (message via `sendCompileBusy`, `compile-error-envelope.ts`) | **Must branch** — another compile holds this document's or this Stack's compile lock; retry later | **Nothing** — refused before any provider call or write |
| `404` | `{"detail":"Document <docId> not found in Stack <stackId>"}` | `request.ts:201-206` | **Must branch** | Nothing |
| `409` | `{"detail":"Document <docId> has no stored chunks in Stack <stackId>. Either it has not been ingested yet, or its ingested content produced no chunks — an empty or whitespace-only document persists no chunk rows. Compile reads the chunks the ingest route persists and cannot invent them."}` | message built by `noStoredChunksDetail` at `compile.ts:267-274`, sent at `:371` after the heal attempt | **Must branch** — run phase one first | Nothing |
| `500` | `{"detail":"<cap problem>"}` | `compile.ts:236` (`INVALID_CAP_STATUS`), sent at `:533` | Fatal (deployment defect) | Nothing |
| `413` | `{"detail":"<ExtractionRequestCapError.message>"}` | `compile.ts:228` (`OVER_CAP_STATUS`), sent at `:556` inside the try/catch at `:549-558` | **Must branch** — raise the cap or ingest less | Nothing |
| `409` | `{"detail":"Refused to compile document <id> in Stack <id>: the Stack's lint verdict is review, …"}` | `compile.ts:244`, `:618`; message built by `verdictRefusalDetail` at `verdict-gate.ts:294-313` | **Must branch** — the STRUCTURAL door, and it fires TODAY: a Stack that violates a requirement its own ontology declares is refused here on every compile (§8.4). The body is `{"detail":"‹sentence›"}` with no `code` and no token; the SEMANTIC door is the next row | **Nothing** — the graph write is rolled back, the extraction is paid ("Nothing was written — the rows this compile produced were rolled back — but the compile's extraction had already run, so this refusal is not free", `verdict-gate.ts:307-309`): the verdict is read inside the transaction that wrote the graph, so it judges the compiled rows and the rollback is what makes the promise true |
| `409` | `{"code":"compile_withheld_by_contradiction","message":"…","pending":{"tokens":["res_…"],"findingIds":["kgf:…"],"nextStep":"…"}}` | `compile-block-refusal.ts` (`withheldCompileRefusal`), sent at `compile.ts:675` | **Must branch** — answer each token, or re-ingest nothing: the write already landed | **Everything** — the graph rows, the findings, the affected rows and the blocks are stored: the judgement runs after the commit, so there is nothing to roll back. Resolve a block with `resolve_contradiction_block` (MCP) or `POST /stacks/:stackId/contradiction-blocks/:token/resolve` (HTTP) |
| `401` | as §6.1 | `auth.ts:62-64` | **Must branch** | Nothing |
| `500` | `text/plain` `Internal Server Error` | `handleError`, `server.ts:277-292`, branch at `:285-288` | Fatal | Possibly |

### 6.3 `PUT /stacks/:stackId/documents/:documentId` (replace a source in place)

**This is the contract AgentDocumentor's "Actualizar fuente" UI drives.** It is on the INTERNAL
surface (§2), so it carries `X-API-Key` and answers `{"detail","code"}`; a frontend that must not
hold the key reaches it through the host, not from the browser.

**Request.** `multipart/form-data` with one `file` field carrying the replacement bytes — the same
multipart parsing (`parseUploadForm`) and the same size bound (`MAX_UPLOAD_BYTES`) as
`POST /stacks/:stackId/documents`.

**Success `200`:**

```json
{
  "documentId": "22222222-2222-4222-8222-222222222222",
  "sourceHash": "<sha256 hex of the bytes just stored>",
  "chunks": 3,
  "retiredEdges": [
    { "from": "alpha", "to": "gamma", "type": "CAUSES", "polarity": null, "modality": null }
  ],
  "wikiSourceUpdated": true,
  "wikiSource": "updated",
  "assessment": { "status": "succeeded", "findingsCreated": 1 }
}
```

| member | type | meaning |
| --- | --- | --- |
| `documentId` | string | the SAME id the caller named — a replacement never mints a second document |
| `sourceHash` | string | SHA-256 of the stored bytes (hex) |
| `chunks` | integer | chunk rows the document holds after the replacement; the same-hash no-op reports the current stored count |
| `retiredEdges` | array | the relationships this act retired, in the deterministic claim order (`from`, `to`, `type`, `polarity nulls first`, `modality nulls first`); `[]` when none |
| `wikiSourceUpdated` | boolean | `true` only when `wikiSource` is `"updated"`. PRESENT on every `200` — a real replacement and the same-hash no-op alike — and on NO refusal |
| `wikiSource` | `"updated"`, `"not_linked"`, or `"unchanged"` | what this act did to the document's own `wiki.source_documents` row — see **The wiki corpus** below |
| `assessment` | object, OPTIONAL | the outcome of the post-replacement assessment and classification of the affected document — see **The post-replacement assessment** below. PRESENT only on an accepted **Class II** replacement of a deployment that configured the contradiction engine or the classifier; ABSENT on the same-hash no-op, on a Class I replacement, on every refusal, and on a deployment that configured neither runtime |
| `assessment.status` | `"succeeded"` or `"failed"` | whether the post-commit step ran to a result; `failed` is reported on a `200` because the replacement has already committed |
| `assessment.findingsCreated` | integer, OPTIONAL | how many contradiction finding rows the assessment actually stored — present only when an engine ran, so an unconfigured engine answers no count rather than `0` |
| `assessment.error` | string, OPTIONAL | on `failed` only: the bounded, scrubbed cause sentence of the failure that was caught |

Schemas, quoted (`packages/llmwiki-kg/ts/src/dto.ts`): `RetiredEdgeRef`
(`{from, to, type, polarity: nullable, modality: nullable}`), `WIKI_SOURCE_STATES`
(`["updated", "not_linked", "unchanged"]`, `dto.ts:456`), `ReplaceAssessment`
(`{status: "succeeded" | "failed", findingsCreated?: int, error?: string}`, `dto.ts:482-486`) and
`DocumentReplaceResponse`
(`{documentId, sourceHash, chunks, retiredEdges, wikiSourceUpdated, wikiSource, assessment?}`,
`dto.ts:508-516`). `from` and `to` are entity **identity keys**, never row uuids. The two
`wikiSource*` members are APPENDED, so every earlier member keeps its position, and `assessment`
is APPENDED after them and OPTIONAL, so a deployment that reports nothing keeps the body
byte-identical to the six-member one.

**The wiki corpus, in the PUT's own transaction.** The wiki compile reads its OWN corpus
(`wiki.source_documents`), not the graph's document rows, so an accepted replacement also carries
the new bytes into the matching wiki corpus row. The correspondence is the one the sources read
already joins on (`packages/api/src/host/api-source-identity-read.ts`: the identity IS the stored
`storage_path`): `wiki.source_documents.source_identity = stack_documents.storage_path`, same
Stack, on a row whose `retracted_at` is null. When such a LIVE row exists, the SAME transaction
that writes `stack_documents` updates its `content` (the replacement's UTF-8 text), `content_hash`
(the wiki store's own `hashSourceContent(stableSourceContent(content))` — never the KG's
`source_hash`, because the two corpora hash different inputs), `size_bytes` and `changed_at`, and
re-captures the derived fenced-block index through the store's own `captureSourceBlocks`
(`packages/wiki/src/dimensions/wiki/source-document-content.ts:101-122`). A later `POST /api/compile`
therefore regenerates the page body from the new bytes. The three values `wikiSource` can carry are
the visible truth of that:

| `wikiSource` | `wikiSourceUpdated` | what happened |
| --- | --- | --- |
| `"updated"` | `true` | a live matching row was found and its content columns were updated in the PUT's own transaction: the document feeds a wiki page and the next compile regenerates the prose from the new bytes |
| `"not_linked"` | `false` | no live matching row exists, so nothing was written to the wiki corpus — the document lives only in the KG corpus (a document uploaded through `POST /stacks/:stackId/documents` has no wiki row at all) and the prose will not regenerate from it. A RETRACTED matching row is not resurrected: it is neither updated nor re-captured; for a Class I upload document it answers `not_linked`, while for a Class II source document a retracted row answers `409 source_not_updatable` |
| `"unchanged"` | `false` | the same-hash no-op: nothing was written anywhere, and a matching wiki corpus row is left exactly as it was |

The wiring is injected rather than imported: the replace route takes a `WikiSourceUpdate`
collaborator (`packages/llmwiki-kg/ts/src/routes/documents/replace-wiki-source.ts`) that runs inside
the write transaction (`replace-write.ts:209-214`) and a read-only `WikiSourceProbe` that runs
inside the read transaction (`replace-target.ts`). The API host composition root
(`packages/api/src/host/server.ts:587`) injects both the real updater
(`updateSourceDocumentContent`) and the real probe (`hasLiveSourceDocument`,
`packages/wiki/src/dimensions/wiki/source-document-content.ts:55`). The KG-only standalone
entrypoint keeps the defaults: the updater writes nothing and answers `not_linked` for a Class I
upload document, and the probe answers `false`, so a Class II source replacement is refused
`409 source_not_updatable` because there is nowhere to persist the bytes. `not_linked` is
therefore a Class I outcome ONLY; a successful Class II replacement always answers
`wikiSource: "updated"`.

**The post-replacement assessment (Class II).** An accepted replacement of a **Class II**
(source/text) document re-extracts its graph rows in the write transaction above, so its findings
would otherwise have to wait for a second call. After that transaction COMMITS, and with no
transaction open, the route runs the same three phases a compile runs after its own write
(`packages/llmwiki-kg/ts/src/routes/documents/replace-assessment.ts`):

1. the semantic contradiction assessment of the change the write declared
   (`assessCommittedContradictions`, over the entity rows and relationship count the declaration
   reported, with the Stack's own catalog as the node rules' vocabulary and its declared
   antisymmetric relationship types);
2. the decision stage over the candidate spans that declaration produced
   (`classifySpansStage`, the compiler's own body);
3. ONE write transaction storing the classification, the findings the assessment reported and the
   verdicts it recorded (`persistCompileDecisions`, the compile's own tx2 seam).

Nothing here is a second engine or a second classifier: the rows are the ones the replacement's own
declaration wrote, and every question is asked by the module that owns the rule.

- **`assessment` is ADDITIVE and OPTIONAL.** It is present only when the deployment configured at
  least one of the two runtimes (the contradiction engine through `LLMWIKI_CONTRADICTION_ENGINE` plus
  a credential, or the classifier through the same credential alone). A deployment that configured
  neither measures nothing, writes nothing and omits the member, so the body stays the six-member one.
- **`status: "succeeded"`** with `findingsCreated` when the engine ran: `findingsCreated` is the
  count of finding rows actually stored, not a projected number. A configured engine that is off
  leaves `findingsCreated` absent rather than `0`: an optional field means unknown, never zero.
- **`status: "failed"`** with `error` when the assessment reported a failure (a vendor that
  refused, timed out or exhausted its budget, an assessment step that could not complete), when a
  phase of this step threw, or when the deployment's JEV environment cannot even be READ — a
  malformed value such as `LLMWIKI_JEV_CLASSIFICATION_NO_MATCH_BELOW=2` makes `parseJevConfig` throw
  `JevConfigError`, and the two runtime factories are resolved inside the guarded step precisely so
  that this configuration fault is reported here instead of becoming a 5xx after the committed
  replacement. The PUT **still answers `200`** with the replacement applied, because
  the write transaction has already committed, and the caught failure is also logged to stderr —
  scrubbed through `redactEnvSecrets` and bounded to 200 characters plus `…`. A failed assessment is
  never reported as `findingsCreated: 0`, and never turns the answer into a 5xx.
- **The same-hash no-op runs none of it.** Its `200` keeps the exact six-member body with no
  `assessment` member, no engine call and no classification row: nothing was replaced, so there is
  nothing to re-assess.
- **A Class I upload replacement is unchanged.** Only a Class II source document runs the
  post-commit step, so a Class I body never carries `assessment`.
- **No refusal carries `assessment`.** Every refusal is decided before the write and before this
  step, exactly as the refusal table below states.

One limitation, stated rather than hidden: the post-commit step runs no deterministic lint verdict
and can open no refusal, because the replacement has already committed. A grave (`HIGH`) judgement
stored here is answered the way any other finding is — through
`POST /stacks/:stackId/contradiction-blocks/:token/resolve` — and never withholds the replacement.

**Refusals.** Every refusal is decided before any write and leaves the stored bytes, the
`stack_documents` row, the `document_chunks` rows, the projection, `graph_events` and the wiki
corpus row unchanged, and NO refusal carries `wikiSourceUpdated` or `wikiSource`. The
envelope is the KG's `{"detail": "<message>"}` extended ADDITIVELY with `"code"`; `hash_conflict`
adds `"existingDocumentId"`.

| Status | `code` | `detail` | When | Written server-side? |
| --- | --- | --- | --- | --- |
| `401` | — | `Invalid or missing API key. Provide it in the X-API-Key header.` | the router-level guard (§6.1) | Nothing |
| `400` | `invalid_file` | the multipart parser's own sentence, or `Uploaded file is empty` | the body is not a form the parser accepts, or the file is empty | Nothing |
| `404` | `stack_not_found` | `Stack <stackId> not found` | the Stack does not exist (the upload route's sentence) | Nothing |
| `404` | `document_not_found` | `Document <documentId> not found in Stack <stackId>` | the document does not exist, belongs to another Stack, or is forgotten | Nothing |
| `409` | `already_superseded` | `Document <documentId> is already superseded` | the target is superseded — a superseded document is frozen; update its replacement instead | Nothing |
| `409` | `extension_mismatch` | `Replacement file extension does not match the stored document extension` (Class I) or `A source document holds no upload path: only a .md or .markdown replacement can be applied` (Class II) | the replacement's extension is incompatible with the stored document. For a Class I upload document (`storage_path` = `<UPLOAD_DIR>/<stackId>/<documentId><ext>`, kept identical): extensions compare LOWERCASE with `md` == `markdown`, an extensionless upload document accepts `.md`/`.markdown`, and any non-markdown replacement against an extensionless document or a different extension against a document that has one is refused. For a Class II source/text document (`storage_path` = source identity, never under `UPLOAD_DIR`): only `.md`/`.markdown` (lowercase, `md` == `markdown`) is accepted; any other extension is refused with the class-specific detail above | Nothing |
| `409` | `source_not_updatable` | `Source document <documentId> has no live wiki corpus row: the replacement bytes have nowhere to be persisted` | a Class II source/text document's replacement is not a same-hash no-op AND no live `wiki.source_documents` row matches (`source_identity = stack_documents.storage_path`, `retracted_at is null`, same Stack) — including a deployment with no wiki corpus, whose default probe always answers `false`. Decided in the read transaction BEFORE any provider call or write; if the row vanishes after the probe, the write transaction rolls back and the same refusal is answered | Nothing |
| `409` | `hash_conflict` | `Replacement content already belongs to document <existingDocumentId>` (plus `"existingDocumentId"`) | another document of the same Stack already holds these bytes; `unique(stack_id, source_hash)` is never violated | Nothing |
| `413` | `payload_too_large` | `File exceeds <MAX_UPLOAD_BYTES> byte limit` | the replacement exceeds the upload bound (checked after the Stack, as upload does) | Nothing |
| `422` | `invalid_file` | `Field required` (absent `file`), `Value error, Expected UploadFile, received: <class 'str'>` (a plain string), or the ingest route's not-UTF-8 / unreadable-DOCX sentence | the `file` field is absent or not a file, or the bytes are neither UTF-8 text nor a readable DOCX | Nothing |
| `422` | — | the pydantic array `{"detail":[{type,loc,msg,input}]}` | a malformed `:stackId` (`loc: ["path","stackId"]`) or `:documentId` (`loc: ["path","documentId"]`) — the shared path-parameter validator every sibling route runs | Nothing |
| `503` | `provider_unavailable` | `Provider is not configured: <VAR_NAME> is empty. Set it and retry.`, `The provider answered HTTP <status>: <cause>.`, or `The provider call failed: <cause>.` | the synchronous provider stage (embeddings, then extraction) is not configured or fails: the provider call and its transport/parse failures are refused before the write transaction, and a returned embedding of the wrong width is refused at the persist step inside the transaction, which rolls back. `<VAR_NAME>` is the NAME of the first required-but-empty provider configuration variable (never its value). The provider's own HTTP status appears as TEXT inside `detail` and is never the HTTP response status. `<cause>` is the provider's message passed through the repository's single scrubber `redactEnvSecrets` — which redacts every configured credential value from the environment plus credentials in header positions, `Bearer` tokens, URL userinfo, query parameters, common vendor token prefixes (`sk-`, `ghp_`, `xox[baprs]-`, `AIza`) and `key=value` / `"key":"value"` assignments — with the endpoint and any absolute URL removed, then truncated to 200 characters plus `…`. Stated limitation: a secret that is neither in the environment nor in one of those shapes is not redacted | Nothing |
| `500` | — | `text/plain` `Internal Server Error` | a storage fault, or a fault the route does not map (`LlmBudgetExhaustedError` answers `502 {"detail": …}`) | possibly |

One provider failure is deliberately NOT this refusal: `LlmBudgetExhaustedError` keeps the terminal
error middleware's `502 {"detail": "<fixed sentence>"}` (`packages/llmwiki-kg/ts/src/server.ts`,
`handleError`), so the same error has one shape across the KG surface.

**Server-side log for an uncontrolled `5xx`.** Every response the KG terminal error middleware
(`handleError`) answers with `status >= 500` — the opaque `500 text/plain` and the budget `502`
alike — also writes ONE sanitised line to stderr, and nothing to the response: one JSON object per
line carrying `event` (`http_error`), `method`, `path` (the route path only, never the query
string), `status`, `errorName`, a scrubbed `message` bounded to 200 characters and a scrubbed
`stack` bounded to 400, each marked with `…` when truncated (`stack: null` when the thrown value
carries none). No request body, header, authorization value, token or credential-bearing URL is
ever logged, every free-text field passes the repository's single scrubber `redactEnvSecrets`, and
the write cannot throw back into the request.

**Same content is a no-op.** If the replacement bytes hash to the document's current `source_hash`,
the answer is `200` with nothing written, `chunks` equal to the current stored chunk count,
`retiredEdges: []`, `wikiSourceUpdated: false` and `wikiSource: "unchanged"`. No chunk row, no
graph row, no log event and no wiki corpus row moves, and no provider is called, so a repeated PUT
is idempotent. This holds for BOTH classes: a same-hash Class II replacement is a `200` no-op with
`wikiSource: "unchanged"` and does not consult the live-wiki-row probe, because there is nothing to
persist. It also runs NO assessment and NO classification, and its body carries no `assessment`
member even on a deployment whose engine is configured and reachable.

**An accepted replacement**, in the order it happens:

1. **Bytes on disk — Class I only.** For a Class I upload document the bytes are written to the
   SAME `storage_path`; the document keeps its `documentId`, its stored `filename` and its path.
   For a Class II source/text document `writeReplacement` performs NO filesystem write at all: its
   `storage_path` is a source identity, not a file, so it stays byte-identical (preserving the
   `wiki.source_documents.source_identity = stack_documents.storage_path` join and the
   source-identity read), and the multipart bytes are used IN MEMORY for the re-chunk,
   re-extraction and graph reconciliation below, in the same transaction. `source_hash`,
   `size_bytes`, `content_type`, `truncated` and `original_length` are updated in place for both
   classes (`truncated` / `original_length` by the upload route's own UTF-8 rule).
2. The new bytes are re-chunked in place through the ingest path: `document_chunks` is upserted by
   `(document_id, chunk_index)`, every surplus row with `chunk_index >= N` is deleted, and the
   source's `wiki.kg_extracted_chunks` ledger marks are forgotten. The replacement composes its
   chunks through the same `composeSectionChunks` entry (§5.1.2) with the document's stored
   `filename` as the `document:` title — the request's `filename` is extension classification
   only and never rewrites the stored one — so each stored `content_hash` covers the header.
3. The new content is extracted and its entities/relationships are declared through the same
   consolidation passes a compile writes with (`classification_state: pending`; a later compile
   classifies them — a replacement runs no classifier, no contradiction assessment and no audit
   rewrite).
4. **Reconciliation.** For every entity or relationship this document still has an OPEN attribution
   to and the new content no longer states: this document's attribution is closed
   (`DocumentDetached`), and `EdgeRetired` / `NodeRetired` is appended **only when no other document
   holds an open attribution to the same subject**. A subject another document also states keeps
   living and only loses this document's attribution. Nothing here writes a delete: `graph_events`
   stays append-only and the projection is folded from it.
5. Every retirement states `reason: "source_replaced"` and `actor: "documents-api"` verbatim in the
   log — the actor is the HTTP surface itself, because the KG API carries one Stack key and no
   per-user identity.
6. **The wiki corpus row** (see **The wiki corpus** above). A Class I upload document answers
   `wikiSource: "updated"` (`wikiSourceUpdated: true`) when a live matching row is updated in the
   same transaction, or `"not_linked"` (`wikiSourceUpdated: false`) when no live matching row
   exists. A Class II source document's bytes are persisted ONLY there: a live matching row is
   updated in the same transaction and the body answers `"updated"` (`wikiSourceUpdated: true`);
   with no live matching row the request was already refused `409 source_not_updatable` before the
   provider ran (or rolled back if the row vanished after the probe), so `not_linked` is never a
   Class II outcome.

**Method axis.** The route is registered AFTER the item's `GET` / `DELETE` pair, so the `405 Allow`
an undeclared method on this path answers is unchanged (`GET`, the first path-matching route's own
method set — never a union that includes `PUT`).

---

### 6.4 `POST /stacks/:stackId/compile-kg` (whole-stack compile)

**Request: the path parameter plus an optional `?mode=` query — no body and no `Content-Type`
required.** The route is
registered on the same ingest router beside §6.1 and §6.2
(`packages/llmwiki-kg/ts/src/routes/ingest/router.ts`), so it inherits the same router-level
`X-API-Key` guard and the host re-serves it through the same `/stacks` graph mount as the document
compile route. Like that route it carries no viewer origin policy: the KG sub-app's boundary is the
API key alone.

**`?mode=`** is `changed` (the default) or `all`, parsed against the shared `COMPILE_MODES`
constant by this route's own query check; the KG compile default moved from `all` to `changed`
(deliberate contract change), so both wiki and KG now default to `changed` and `all` forces a full
compile. An invalid value answers `400 invalid_request` in the
route's `{error:{code,message}}` envelope with a message naming both accepted values, before any
lookup, lock or provider check. The 200 body never echoes `mode`.

**Order of stages.** Validate `:stackId` and `?mode` → KG-local Stack liveness lookup and live-document listing
→ take the Stack compile lock and every live document's compile lock (non-blocking, all or none) →
check the generation provider → compile each live document sequentially → release every lock in
`finally` → `200`.

**Live documents.** Only rows with `forgotten_at is null` and `superseded_at is null` are compiled;
a superseded or forgotten document is not part of the run. Each live document runs the same compile
phase §6.2 runs (`compileChunks`: extraction, deterministic verdict and write, contradiction
assessment, classification and audit) through `compile-document-core.ts`; the route does not
duplicate it. The request carries no `ontology_contract` or `synthesize_descriptions` override, so
the conditional contract default applies (open for a Stack that declared an ontology, strict for
one that declared none).

**Legacy heal.** Before a document is skipped, a `no-chunks` read attempts the provider-free heal
§6.2 documents (`readForCompileWithHeal`, built on `planChunkHeal` and `writeChunkHeal`): a live document whose chunk
rows are missing is re-populated from its live `wiki.source_documents` row (join
`stack_id` + `source_identity = stack_documents.storage_path`, live rows only, never a hash match)
through the same `composeSectionChunks` entry (§5.1.2) with `wiki.source_documents.title` as the
`document:` title — ATX heading sections, the 1024/200 sentence chunker inside each section body,
and the bounded header prepended before hashing — so `content_hash` is the SHA-256 hex of the
composed chunk text including the header, `token_count` includes the header (the 1024-token
accounting refers to the section body), and `chunker_strategy` is `"sentence"`; rows are written
with `embedding` NULL and `on conflict (document_id, chunk_index) do update`. No provider is
called and no request is billed; a deployment without the wiki schema
(`42P01`) is treated as no source match. When the heal writes rows the compile continues on them
and, if all else is well, reports the document `compiled`; when no live corpus row matches or the
recovered body yields no chunk, the entry stays `skipped` with `reason: "no_chunks"`. A second run
is idempotent: the rows already exist, so no heal is attempted and no duplicate row is written.

**Locks.** A new non-blocking, session-scoped PostgreSQL advisory lock module
(`packages/llmwiki-kg/ts/src/core/compile-lock.ts`) supplies the Stack and per-document keys. The
whole-stack run takes the Stack key plus every live document's key before compiling anything; a
held key answers `409` `{"error":{"code":"busy","message":"another compile is in progress"}}`
and no document is compiled. The document compile route (§6.2) takes its own document's key, so a
single-document compile and a whole-stack compile exclude each other per document. Every key is
released in `finally`, including after a per-document failure.

**200 body** (validated by `CompileKgResult` in `routes/ingest/compile-kg-models.ts`; key order as
written):

```json
{
  "stackId": "<uuid>",
  "documents": [
    {
      "documentId": "<uuid>",
      "filename": "a.txt",
      "status": "compiled",
      "findingsCreated": 0,
      "edgesRetired": 0,
      "concepts": 3,
      "durationMs": 12
    }
  ],
  "totals": {
    "documents": 1,
    "compiled": 1,
    "skipped": 0,
    "failed": 0,
    "findingsCreated": 0,
    "durationMs": 15,
    "reusedChunks": 0,
    "extractedChunks": 1,
    "skippedDocuments": 0
  }
}
```

- `status` is `compiled`, `skipped` or `failed` (the entry carries `error`). A skipped entry carries
  `documentId`, `filename`, `status`, `durationMs` and the additive `reason` — `"no_chunks"` or
  `"no_document_row"` — and never `error`. `reason` is PRESENT ONLY on a skipped entry: a compiled or
  failed entry omits the key rather than sending it `null`. The key sits last in the declared order,
  after `error`, so every key that existed before keeps its place.
- `reason` names the ways a document was skipped: the two read-stage answers below (after the
  legacy heal was attempted), and `unchanged` for a `mode=changed` (the default) document the ledger marks
  unchanged. `"no_chunks"` is `readDocumentForCompile`'s `no-chunks` answer: the document has no
  stored `document_chunks` rows (an un-ingested document, or one whose empty or whitespace-only body
  persisted no chunk), and the heal found no live corpus row or no chunk in it. `"no_document_row"`
  is its `document-missing` answer, MAPPED FROM `failed` TO `skipped` with this reason: a listed live
  document always has its `stack_documents` row, so the branch is unreachable over HTTP today and
  exists for a caller holding a stale id. A `document-missing` read never attempts a heal.
  `"unchanged"` appears only in `mode=changed` (the default): the document compile ledger
  (`public.kg_document_compiles`) holds a row for the same `(stack_id, document_id, model_version,
  prompt_version, ontology_version)` with the same `chunks_hash` (SHA-256 over the ordered
  `document_chunks.content_hash` values, each the SHA-256 of the composed chunk text including
  the `document:`/`section:`/`context:` header, §5.1.2), and every chunk has a usable raw answer in
  `public.chunk_extractions`; extraction and description synthesis are skipped (zero provider
  calls), the cached answers are re-folded through the same parse/fold, consolidation/verdict/audit
  still run with cached raw extractions re-folded and replayed through consolidation idempotently
  (rows upsert; the observable snapshot stays unchanged), and semantic assessment is skipped
  with existing findings persisting. A missing or malformed cache row falls back to extraction and
  synthesis and the entry reports `compiled`. The version identity hashes the extraction model
  identity (model id and provider scheme), the extraction prompt/schema/generation ingredients
  (both prompt templates, the chunk metadata framing template `PROMPT_CHUNK_METADATA_TEMPLATE`,
  the admission contract, the per-chunk triplet budget, the strict-schema flag, the Stack name,
  the effective `LLMWIKI_KG_EXTRACTION_MAX_TOKENS`, the sampling
  temperature, the effective `LLMWIKI_KG_EXTRACTION_REASONING_EFFORT`, and the resolved OpenRouter
  provider block — `null` off an `openrouter.ai` endpoint, so raw `LLMWIKI_OPENROUTER_*` values on
  another host are inert) and the resolved ontology projection; changing any of them, or any
  chunk's content hash (which includes the header), is a cache miss that re-extracts. The
  extraction prompt framing is unchanged — `PROMPT_CHUNK_METADATA_TEMPLATE = "stack_name: {stack_name}\n\n{chunk_content}"` — and carries the Stack name and the stored chunk content only
  (the header plus the section body); the chunk index is not in the prompt, so identical chunk
  bytes at any position render one prompt and one `prompt_version` (prefix `prompt-v2:`), and
  re-folded cached answers are attributed to the current chunk index. Deliberately excluded
  because none alters
  a produced extraction: `TRANSIENT_ATTEMPTS` (retries resend byte-identical payloads),
  `LLMWIKI_KG_MAX_EXTRACTION_REQUESTS` (a pre-request refusal brake), the endpoint URL and
  credentials, hard-coded request literals, and `response_format` (absent from the request). The
  skipped document keeps the graph rows its previous
  compile wrote; explicit `mode=all` neither reads nor writes the ledger or the chunk extraction cache
  and, as §6.2 states, re-extracts the STORED chunks without re-chunking — a document stored
  before the section-context header needs re-ingest or `replace_document`.
- `totals` keeps exactly `documents`, `compiled`, `skipped`, `failed`, `findingsCreated`,
  `durationMs`, `reusedChunks`, `extractedChunks` and `skippedDocuments`, all present in every
  mode (`0` in explicit `mode=all` and on an empty Stack). `totals.skipped` stays the total across every
  skip reason (`no_chunks`, `no_document_row`, `unchanged`) while `skippedDocuments` counts only the
  `unchanged` subset. `reusedChunks` counts chunks whose extraction was not requested from the
  provider (L2 cache hits plus every stored chunk of an L1-skipped unchanged document) and
  `extractedChunks` counts chunks for which one provider extraction call was made within a
  compiled or unchanged-skipped document (retries do not inflate it; a document that failed
  mid-compile contributes no tally, so its chunks are not counted); both come from the compile
  seam's `ProcessedIngest.cache` tally, and `chunks_read = reusedChunks + extractedChunks` for
  every compiled or unchanged-skipped document.
  In explicit `mode=all`, `reusedChunks` and `skippedDocuments` are `0` and `extractedChunks` is the chunks
  extracted.
- A Stack with zero live `stack_documents` rows answers `200` with `documents: []` and every counter
  at `0` — there is no separate empty-stack mode and no per-document error.
- `findingsCreated` is the count the contradiction assessment persisted for that document;
  `edgesRetired` is `0` (this compile phase retires no edge); `concepts` is the document's
  `entities_extracted`. `durationMs` is per document, and in `totals` the wall time of the compile
  loop. `totals.documents` counts the live documents attempted; `totals.findingsCreated` sums the
  per-document counts.
- A failed document does not stop the loop: the remaining live documents are still compiled and the
  run still answers `200` with that document marked `failed` and its `error` set. A post-commit
  grave contradiction (the `compile_withheld_by_contradiction` condition of §6.2) is reported as a
  `failed` entry carrying its refusal message, with its persisted finding counted.

**Doc-compile parity gap (§6.2).** The single-document compile route answers its no-chunks case
`409` with a prose-only body — `{"detail":"Document <docId> has no stored chunks in Stack
<stackId>. Either it has not been ingested yet, or its ingested content produced no chunks — an
empty or whitespace-only document persists no chunk rows. Compile reads the chunks the ingest route
persists and cannot invent them."}` (`noStoredChunksDetail`, `compile.ts`). It carries **no
machine-readable reason**: no `detail.reason` field and no `"no_chunks"` string anywhere in the
body. That shape is deliberately unchanged — and it is the SAME body a failed heal earns, so a
legacy document with no live corpus row reads exactly as it did before the heal existed — so
`compile-kg`'s machine-readable `documents[].reason` has no counterpart on §6.2: a client that needs
to branch on why nothing was compiled reads the enum here and, on §6.2, can branch on the `409`
status alone.

**Refusals.** This route answers the contract `{error:{code,message}}` envelope; the sibling KG
routes keep `{detail}`:

| Status | `error.code` | When | Stored state |
| --- | --- | --- | --- |
| `400` | `invalid_request` | Malformed `:stackId` (not a Stack UUID): ``"`stackId` must be a Stack UUID; any other segment names no Stack, so nothing was read."`` OR a `?mode` outside `all`/`changed`: ``"`mode` must be one of all, changed; any other value names no compile mode, so nothing was read."`` | Nothing read or written |
| `404` | `unknown_stack` | No Stack row carries the id (`No Stack '<id>' exists.`). | Nothing read or written |
| `404` | `stack_inactive` | The Stack row exists with `active = false` (`Stack '<id>' exists but is inactive, so it cannot serve this request.`). | Nothing written |
| `409` | `busy` | The Stack compile lock or any live document's compile lock is held (`another compile is in progress`). | Nothing compiled |
| `503` | `stack_lookup_failed` | The Stack lookup (liveness or live-document listing) threw (`Could not verify Stack '<id>': <detail>`). | Nothing compiled |
| `503` | `provider_unavailable` | The generation (extraction) provider configuration is missing, checked before the loop on the extraction side only — the route never embeds, so an unset embeddings half does not refuse it — using the repository's provider-gap sentence (`Provider is not configured: <VAR_NAME> is empty. Set it and retry.`). | Nothing compiled |
| `500` | `internal_error` | Any unexpected fault, including an absent bounded transaction runner. | Not guaranteed |

With a key configured, a missing or wrong `X-API-Key` answers `401` with the shared
`{"detail":"Invalid or missing API key. Provide it in the X-API-Key header."}` body exactly as
§6.1 and §6.2 do.

**Known limitation.** This route does not enforce the extraction-request spend cap `§6.2` checks
(no `413`; the contract lists none for this route): a document that would exceed the cap is
attempted as a normal document compile, so any cap enforcement lives on the per-document route.

---

### 6.5 `POST /stacks/:stackId/contradictions/prose-audit` (whole-Stack prose backfill audit)

**Request: the path parameter only — no body and no `Content-Type` required.** Registered beside the
other `/stacks/:stackId/contradictions` routes (`packages/llmwiki-kg/ts/src/routes/stacks.ts`), with
the handler in `packages/llmwiki-kg/ts/src/routes/stacks-prose-audit.ts`. It keeps the router's own
`X-API-Key` guard but is registered WITHOUT `deps.wrap`: the billed pass must run with no
transaction open (`S44`), so the route uses the router's bounded transaction runner — one short
transaction validates the Stack, the pass opens its own short read transaction for the stored
judgements and live document ids, the vendor calls run between transactions, and a second short
transaction persists the findings. Its refusals use the router's `{detail}` envelope
(422 on a malformed `:stackId` path axis, 404 `{"detail":"Stack '<id>' not found"}` when no Stack
row carries the id).

**What it does.** It runs the prose contradiction pass over the WHOLE Stack — the explicit `all`
change set (`PROSE_AUDIT_CHANGE_SET`, `packages/llmwiki-kg/ts/src/core/contradiction/prose-pass.ts`)
— reading wiki page claim candidates through the injected `ProseCandidatesPort`. The composition
root (`packages/api/src/host/server.ts`) injects the wiki reader (`readProseCandidates`) over its
database handle; a KG-only deployment that injected no port answers the named no-op default
(`noProseCandidates`) — 200 with zero candidates, never an implicit empty list. Judged findings are
persisted through `persistContradictionFindings` (one row per finding, `rule: "prose-contradiction"`,
`class: "prose"`, `threat: "MEDIUM"`), and the body is the pass's own summary, unwrapped:

```json
{ "stackId": "<uuid>", "candidatesRead": 3, "pairsJudged": 2, "findingsKept": 1, "engineOff": false }
```

`candidatesRead` is how many candidates the port returned for the change set; `pairsJudged` is how
many unique claim × span pairs this call actually sent to the vendor; `findingsKept` is how many
findings the call handed the store (newly kept plus rows refreshed from their stored judgement);
`engineOff` is `true` when the contradiction engine runtime is unconfigured (switch off or blank
`TYPESAFE_API_KEY`). In that case the route answers `200` with `engineOff: true` and every count at
`0` — a clean no-op, never an error.

**Idempotence, and its limit.** A pair whose derived finding id is already stored for the Stack is
not sent to the vendor: its stored judgement refreshes the row through the store's upsert, so a
second identical call charges no new `decide()` call, writes no duplicate finding, bumps `runs`,
keeps `first_seen_at` and never resets a non-`reported` status (a human's `refuted` verdict stays
`refuted`). Pairs that produced NO finding — `SUPPORTED`, `INSUFFICIENT_EVIDENCE`, or a
`CONTRADICTED` answer below the 0.7 floor — leave no row, so they are re-judged (and re-billed) on a
later call; there is no negative cache in this version.

**The compile-time trigger.** The same pass runs at compile time, without a caller request: the
wiki-side KG dimension (`packages/wiki/src/dimensions/kg/index.ts`) composes it around its
after-commit semantic assessment through `withProsePass`, feeding the `changed` change set that names
only the compiled source's page (`{ scope: "changed", pageSlugs: [<compiled page>] }`) — never an
"everything" list. The pass opens two short transactions on the runner and holds none across the
billed call; a prose-pass failure there writes no finding and never fails the committed compile.
The explicit audit route above is the only way to audit a whole Stack that no compile has touched
since the trigger existed.

---

## 7. Adjacent routes (documented, but not part of the contract)


These share the ingest story and live on the reachable surfaces. They are **not** counted in the
11, and a client should not need them to ingest:

| Surface | Method | Path | Handler | Why it is adjacent, not ingest |
| --- | --- | --- | --- | --- |
| KG | POST | `/stacks/:stackId/documents` | `routes/documents/router.ts:87` (`uploadDocument`) | the upload that produces the `doc_id` phase one needs |
| KG | PUT | `/stacks/:stackId/documents/:documentId` | `routes/documents/router.ts:126` (`createReplaceHandler`, `routes/documents/replace.ts:382`) | replaces a source in place — new bytes, new chunks, new extraction, and the matching `wiki.source_documents` row in the same transaction — and reconciles what the document no longer states (§6.3). A correction of an ingested source, not an ingest step |
| KG | POST | `/stacks/:stackId/reclassify` | `routes/reclassify/router.ts:167` | re-decides rows an earlier ingest wrote |
| KG | POST | `/stacks/:stackId/classification-log/prune` | `routes/classification-log/router.ts:261` | administrative retention bound for ingest failure history |
| KG | POST | `/stacks/:stackId/contradictions/prose-audit` | `routes/stacks-prose-audit.ts` (`createProseAuditHandler`) | explicit whole-Stack prose backfill audit (§6.5): reruns the prose contradiction pass over every wiki claim of one Stack; idempotent and free for already-stored findings, no MCP twin |
| KG | POST | `/stacks/:stackId/synthesize-descriptions` | `routes/synthesize/router.ts:52` | description backfill, not ingest |

---

## 8. Threat tiers — what a client must know, and what it must not expect

### 8.1 The threat union, verbatim

`packages/foundation/src/lint-threat.ts:63`:

```ts
export type Threat = "HIGH" | "MEDIUM" | "LOW";
```

### 8.2 The verdict union, verbatim (do not confuse it with the threat union)

`packages/foundation/src/lint-verdict.ts:82-100`:

```ts
export type LintVerdict<T> =
  | {
      /** Nothing blocks: the ingest may complete, and there is nothing to name. */
      readonly decision: "proceed";
      /** Always empty — a pass has no cause, and the empty tuple says so in the type. */
      readonly causes: readonly [];
    }
  | {
      /** Blocked: the ingest does not complete until a human review decides. */
      readonly decision: "review";
      /** At least one finding, in input order — the refusal always names what it refused. */
      readonly causes: readonly [T, ...T[]];
    }
  | {
      /** Dismissed by a human review. Declared for the deferred review store; unproduced today. */
      readonly decision: "dismiss";
      /** Whatever the human reviewer saw, in input order. */
      readonly causes: readonly T[];
    };
```

**Both unions exist and they answer different questions**: `threat` says how much a single finding
menaces an ingest; `decision` says whether the run may finish. The only producer of a decision is
`lintVerdict` (`lint-verdict.ts:116-120`), which maps exactly one threat value to `review`:

```ts
export const lintVerdict = <T extends ThreatBearing>(findings: readonly T[]): LintVerdict<T> => {
  const [cause, ...rest] = findings.filter((finding) => threatOf(finding) === "HIGH");
  if (cause === undefined) return { decision: "proceed", causes: [] };
  return { decision: "review", causes: [cause, ...rest] };
};
```

The **lint severity** union is a third, separate thing —
`export type Severity = "info" | "warning" | "error";` (`lint-threat.ts:72`) — and its default
mapping reads `LOW` at every one of the three severity values
(`lint-threat.ts#threat-for-severity`). The axis says WHO must act, not how loud a finding is, so no
severity maps to `HIGH` and a deterministic finding asks nobody: `MEDIUM` and `HIGH` are reachable
only by a producer that declares one (a mild or a grave semantic judgement).

### 8.3 What the ingest path does for each value

| Threat on a finding | Verdict | What `POST /api/ingest` does |
| --- | --- | --- |
| `LOW` | `proceed` | Ingest completes; the finding is reported by the lint surface, not by this response |
| `MEDIUM` | `proceed` | **Proceeds**, and the finding is reported (`lint-verdict.ts:104-109`: "a medium threat is a report") |
| `HIGH` | `review` | **Only from a `kg`-origin finding.** The verdict is formed over the blockable subset alone (`packages/wiki/src/dimensions/blocking-eligibility.ts`), so a wiki-origin `HIGH` is REPORTED and the ingest proceeds; a blockable one makes the coordinator **discard prepared writes and throw** `IngestBlockedByThreat` → the host answers `409 ingest_blocked_by_threat`; **nothing is written** (`packages/wiki/src/dimensions/coordinator.ts#block-on-verdict`, `api-resolutions.ts:125-133`). `pending` is non-null — and the caller may justify and retry — only when every blocking finding is a PERSISTED JUDGEMENT (`tier: "provider-judgement"`); a deterministic `HIGH` is refused with `pending: null` and no token (§8.4) |
| (no findings) | `proceed` | The ordinary shape: the report holds nothing blockable, so the verdict is `proceed` and the run settles (`coordinator.ts:908-913`) |

### 8.4 The `409` refusal path HAS a producer: a Stack's own declared requirement

`kg.relationship-required-missing` (`packages/llmwiki-kg/ts/src/core/rdf/rules.ts`) declares
`threat: "HIGH"` for an entity that does not carry a relationship count its Stack's ontology states
(`odd/tasks/ontology-cardinality-requirements.md` S1, S2), and it is a DETERMINISTIC rule over
stored rows. Both `409` paths below therefore fire in production, and they fire for that one rule:
`kg.relationship-cycle` is still `MEDIUM`
(`packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts:123`), so a cycle is reported and never
refuses anything, and `kg.semantic-contradiction` (`provider-judgement`) supplies its `HIGH` after
the commit, outside the verdict.

Nothing about the tier changed to make this reachable: `threatForSeverity` still reads `LOW` at every
severity (§8.2), so `HIGH` arrives only from a rule that WRITES it, and exactly one shipped
deterministic rule does.

**Two consequences a client author must not conflate.** They are different answers to the same
finding, and which one a caller sees depends on the door it came through:

1. **The KG compile route refuses structurally, and it cannot be resolved.**
   `POST /stacks/:stackId/documents/:doc_id/compile` answers
   `409 {"detail": "<sentence>"}` — no `code`, no `pending`, no token
   (`packages/llmwiki-kg/ts/src/routes/ingest/compile.ts:618` sends it, and the gate's throw happens
   INSIDE the write transaction — `refuseUnlessClear` in
   `packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts` — so the whole write is rolled back). The sentence names the
   finding's `kgf:` id, its rule, `HIGH threat`, its subject and the rule's own message, and offers
   the one resolution this side has: `accept_finding` by id, or fix the graph. There is nothing to
   resolve about a violation of the declaration — the document or the declaration is what changes.
2. **The wiki ingest refuses the SAME finding on the same terms, and mints no token.**
   `POST /api/ingest` folds what each dimension's commit recorded, the finding is `kg`-origin, and
   `BLOCKING_DIMENSIONS = ["kg"]` (`packages/wiki/src/dimensions/blocking-eligibility.ts`) ADMITS
   KG-origin findings to the verdict while excluding wiki-origin ones. So the coordinator discards
   the prepared writes, throws `IngestBlockedByThreat`, and the host answers
   `409 ingest_blocked_by_threat` with `pending: null`
   (`packages/api/src/host/api-resolutions.ts`, whose `pending: error.pending ?? null` never omits the
   key). Nothing is stored on this side either — the transaction is rolled back — and nothing is
   HELD: a token requires a PERSISTED JUDGEMENT (`tier: "provider-judgement"`), the one provenance a
   resolution record can name, and a violation a deterministic rule re-derives from stored rows has
   no such record. The sentence names the rule, its subject and the exits it actually has: fix the
   document, correct the declaration, or `accept_finding` by the finding's `kgf:` id.

The difference between the two doors is therefore the `pending` KEY and not the rollback: the compile
route answers `{detail}` with no `code` at all, and the wiki ingest answers a `code` beside
`pending: null`. Both refuse a structural violation, both roll the write back, and neither offers
anything to resolve.

**What DOES offer a token is a grave semantic judgement**, and it does so on either route. The compile
route answers `409 {"code":"compile_withheld_by_contradiction","pending":{"tokens":["res_…"]}}`
after committing the rows it judged (§6.2), because there is no transaction left to roll back. The
wiki door retains the same `pending` payload for a blocking finding whose provenance is
`provider-judgement`; no shipped producer on that door reaches it today, because the KG dimension
reads its findings through `lintKgStack`, which does not compose stored contradictions — stated here
rather than left for a reader to infer from a branch nobody exercises.

**Scope, stated because it surprises operators:** validation runs over the WHOLE Stack's projection
(`odd/tasks/ontology-cardinality-requirements.md` S3, scope A), so ONE unmet requirement refuses
every compile of that Stack — including a compile that touches none of the offending entities — and
every wiki ingest of that Stack as well. The default ontology declares no requirement (S4), so this
begins the moment a human adds one to a Stack's declaration.

---

## 9. Async or sync, and the job model

### 9.1 `POST /api/ingest` is **synchronous by default**

A request without `async` runs ingest **and** compile to completion and answers `200`
(`packages/api/src/host/api.ts:271-274`, `:408-445`). The design reason is stated as a contract
(`api.ts:122-128`): the synchronous shape is what "the MCP server, the SDK and every existing test
already rely on", and `{"async": true}` is an **opt-in** escape that answers `202` and runs the
work detached.

`{"async": true}` answers `202` (`api.ts:206-243`) and the work is started with `void
runIngestJob(...)` **after** the response (`api.ts:240-244`).

**A retraction is ALWAYS synchronous, and that is not a preference.** `{"retract": true}` compiles
before it answers, because that compile IS the deletion (S1) — so `async` alongside `retract` is
refused `400 invalid_request` rather than queued, and `compile: false` alongside it is refused for the
same reason (§5.1.1). The only two outcomes are `200` with the removal applied and `200` with
`already_retracted`; neither is a `202`.

### 9.2 The KG ingest route differs: always synchronous, never queued

`POST /stacks/:stackId/documents/:doc_id/ingest` has no `async` flag and no job: it runs the two
short transactions and answers `200` (`packages/llmwiki-kg/ts/src/routes/ingest/pipeline.ts:154-172`).
The KG surface has **no job route at all** (§3.2). Its admission contract also resolves
conditionally when no `?ontology_contract=` is named — `open` for a Stack that declares an
ontology, `strict` for one that declares none (§6.1) — while the host's `POST /api/ingest` keeps
`persist` for every caller (§5.1).

### 9.3 The job model

**Creation.** One call, with `"async": true`:

```http
POST /api/ingest?stackId=<uuid>
{"source": "https://example.com/article", "async": true, "compile": true}
```

→ `202` `IngestJobAccepted` with `jobId` of the form `ing_<ULID>`. The registry
entry is created at `api.ts:255` (`registry.create(source, new Date(), stackId, ontologyContract)`)
and the run is detached at `:268`. The entry records the EFFECTIVE `ontologyContract` — `persist`
when the request named no `?ontology_contract=`, the value you sent otherwise; this is the host
route, whose divergence from the KG routes' conditional default is deliberate (§5.1) — so the 202,
the job snapshot and the contract the run obeys are one value.

**Polling.** Two read routes, both on the viewer (so they inherit its origin policy and headers):

- `GET /api/ingest/jobs?stackId=<uuid>` — registration `REGISTERED_EXACT_PATHS` at
  `packages/wiki/src/viewer/server.ts:331`, dispatch at `:269-271`, handler
  `packages/wiki/src/viewer/api-ingest-jobs.ts:220`. Body `{"jobs":[…]}` (`:268`).
- `GET /api/ingest/jobs/:jobId?stackId=<uuid>` — prefix registration at `server.ts:343`, handler
  `api-ingest-jobs.ts:331`. Body: one job (`:343`).

There is **no** SSE/events/stream route:
`grep -rnE 'router\.(get|post|put|patch|delete|all)\(\s*"[^"]*(threat|job|resolution)'` on the KG
routes returned `0`, and on the host surface the only job paths are the four literals from §3.1.
Polling is the only mechanism.

**State names, quoted verbatim** (`packages/wiki/src/services/ingest/jobs/types.ts`):

```ts
export type IngestStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "unchanged"
  | "failed";
```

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
(`types.ts:90-97`)

```ts
export type CompileStatus =
  | "skipped"
  | "busy"
  | "queued"
  | "running"
  | "succeeded"
  | "failed";
```
(`types.ts:99-106`)

```ts
export type CompileStage =
  | "detect_changes"
  | "extraction"
  | "page_generation"
  | "finalize"
  | "embeddings";
```
(`types.ts:116-121`)

**Terminal states** are decided by one predicate (`packages/wiki/src/services/ingest/jobs/registry.ts:59`, `:74-80`):

```ts
const SETTLED_INGEST = new Set(["succeeded", "unchanged", "failed"]);
```
```ts
export function isSettled(job: IngestJob): boolean {
  if (!SETTLED_INGEST.has(job.ingest.status)) return false;
  return job.compile.status === "skipped"
    || job.compile.status === "succeeded"
    || job.compile.status === "failed"
    || job.compile.status === "busy";
}
```

So **the job is done when `ingest.status ∈ {succeeded, unchanged, failed}` AND
`compile.status ∈ {skipped, succeeded, failed, busy}`**. Poll on that pair, not on either alone.
`unchanged` is its own terminal state, not success (`types.ts:32-37`); `busy` is settled but
retryable and never transitions onward (`types.ts:210-219`, `status.ts:261`).

**How a failed job reports its failure** — field names, quoted:

- `ingest.status === "failed"` with `ingest.error` = the thrown message, or
  `"Another mutation holds the project lock; retry."` for lock contention.
- `ingest.message` — human-facing detail.
- `compile.status === "failed"` with `compile.error` = the thrown message and
  `compile.message === "Compile failed."`.
- When the ingest failed before any compile could run, `compile.status` becomes `"skipped"` (or
  `"busy"` under lock contention) with an explanatory `compile.message` — never a frozen `queued`.
- `dimensions[]` — a `readonly DimensionOutcome[]`, one entry per known dimension. Each entry
  is `{name, status, …}`: **`status` is the discriminator, and there is no `state` key and no
  `dimension` key.** The union has exactly three members — `{name, status: "succeeded", summary}`,
  `{name, status: "failed", error}`, `{name, status: "skipped", reason}`
  (`packages/wiki/src/dimensions/outcome.ts:67-74`). `not-attempted` is a **`reason`**, not a
  status: `DimensionSkipReason = "not-in-route" | "disabled" | "declined" | "not-attempted"`
  (`outcome.ts:55`), and it always travels with `status: "skipped"`
  (`packages/wiki/src/dimensions/report.ts:108-119`). So a rolled-back run records `failed` per
  touched dimension, and a run that died before reaching them records
  `skipped` / `not-attempted` for every composed one.
  The field is **absent** — not empty — for a file-authority run that performed no dimension work at
  all.
- `statusReason: {reason, kind}` and `stalledSince` are **added by the read**
  (`status.ts:257-270`); `abandonedAt` marks a row a boot-time reap concluded was abandoned, and in that case the failure text is the reap's, so `statusReason.kind`
  is `"derived"`, not `"observed"` (`status.ts:34-38`).
- A failed job is also appended to the durable failure log (`recordJobFailure`),
  which is not exposed on these routes.

*Shape derived from code, values illustrative:*

```json
{
  "id": "ing_01JEXAMPLE0000000000000000",
  "source": "https://example.com/article",
  "ontologyContract": "persist",
  "createdAt": "2026-11-23T18:30:00.000Z",
  "updatedAt": "2026-11-23T18:30:12.000Z",
  "ingest": {
    "status": "failed",
    "stage": "fetching",
    "attempts": [],
    "endedAt": "2026-11-23T18:30:12.000Z",
    "error": "ENOENT: no such file or directory"
  },
  "compile": {
    "status": "skipped",
    "progress": null,
    "message": "Compile never started: the ingest failed, so there was nothing to compile."
  },
  "dimensions": [
    { "name": "wiki", "status": "skipped", "reason": "not-attempted" },
    { "name": "kg", "status": "skipped", "reason": "not-attempted" }
  ],
  "statusReason": { "reason": "The ingest failed: ENOENT: no such file or directory", "kind": "observed" }
}
```

**Recovery verbs** (both mutate, both stay on the `/api` surface): `DELETE
/api/ingest/jobs/:jobId` clears a settled row that may be cleared, and `POST
/api/ingest/jobs/:jobId/retry` starts a **new** job for the same source. Both ask the *same*
policy question — a row may be re-run exactly when it may be cleared (`api.ts:56-58`,
`:819-826`) — so a `409 job_still_working` on retry and a `409 job_still_working` on delete mean
the same thing.

---

## 10. Gaps and UNVERIFIED items

| Item | Status | What would verify it |
| --- | --- | --- |
| Any endpoint behaviour against a **live server** (status codes, header casing, JSON key order on the wire, actual `Content-Type`) | **UNVERIFIED — read-derived only.** `node_modules` is absent (`ls -d node_modules` → nothing) and nothing was installed or run | `npm ci`, then start `host --port N --root <tmp>` and curl each endpoint; the pinned expectations already exist in `packages/api/src/host/api-endpoints.test.ts`, `api-ingest-jobs.test.ts` and `packages/llmwiki-kg/ts/src/routes/ingest-contract.test.ts` |
| The **default port a deployment actually uses** | **Closed — verified.** Library default `4173` (`server.ts:105`); CLI default `0`/ephemeral (`serve-bind.ts:101-108`); **a container passes `4173` unless `LLMWIKI_PORT` overrides it** (`docker/entry.sh:81` `port="${LLMWIKI_PORT:-4173}"`), forwarded by `docker-compose.hub.yml:71` | `grep -rn "LLMWIKI_PORT" docker/ docker-compose.yml docker-compose.hub.yml` |
| The exact `dimensions` report shape on `GET /api/ingest/jobs` (`DimensionOutcome`) | **Closed — verified.** `dimensions?: readonly DimensionOutcome[]`; members `{name, status:"succeeded", summary}` / `{name, status:"failed", error}` / `{name, status:"skipped", reason}` with `DimensionSkipReason` at `:55` (`packages/wiki/src/dimensions/outcome.ts:67-74`). The command recorded here previously was **malformed** — `grep "interface DimensionOutcome"` cannot match a type alias, so it could never have found anything | `grep -n "type DimensionOutcome" -A 10 packages/wiki/src/dimensions/outcome.ts` → `67:export type DimensionOutcome =` … `74:    };` |
| The exact body of `POST /api/compile`'s `dimensions` key (`compileReportOf`) | **Closed — verified.** `compileReportOf(result: CompileResult): readonly DimensionOutcome[]` (`packages/api/src/host/compile-report.ts:79-85`); one entry per known dimension, `wiki` `succeeded` with a counts summary (`:61-67`), `kg` `skipped`/`not-in-route` | `grep -n "export function compileReportOf" -A 40 packages/api/src/host/compile-report.ts` → `79:export function compileReportOf(result: CompileResult): readonly DimensionOutcome[] {` |
| Whether a browser client can call `/api/ingest` from another origin at all | **Verified as NO** from code (no CORS headers, fail-closed origin policy, §2.5) | a live 403 reproduction once `node_modules` exists |
| `ExtractionRequestCapError` message text (the `413` body) | **Closed — verified.** The class only forwards a caller-supplied string (`packages/foundation/src/extraction-request-cap.ts:91-99`) and its sole throw site builds it at `:142-148`, so the `413` body is `"<LLMWIKI_KG_MAX_EXTRACTION_REQUESTS> is set to <cap>: this document yields <chunks> chunks, and extraction sends one chat request per chunk. Nothing was sent and no chunk was skipped — raise the cap or ingest a smaller document."`. The `500` (unparseable cap) case is a **different** string, `:118-127` | `grep -n "class ExtractionRequestCapError" -A 20 packages/foundation/src/extraction-request-cap.ts` → `91:export class ExtractionRequestCapError extends Error {`, then `:142-148` for the throw |
| Whether the host's population is complete | **Closed — verified, and it was not.** `/mcp` (`mcp-http.ts:92`, mounted `server.ts:852`, dispatched `:626-631`) is a further ingest-capable request path beside the 12 in §3.3 and is now §3.4. Re-derive it with `grep -rn "MCP_HTTP_PATH\|isMcpHttpPath" packages/api/src/host` |
| Whether `feat/flow-surface-parity` changes any of the above | **UNVERIFIED by construction** (branch in flight) | re-run §3.1 and §3.2 on the merged head |
