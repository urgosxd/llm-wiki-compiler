# `serve` and the graph tools: the argument this page used to make, and what is true now

Maintainer reference. This page is repo-facing (plain `.md`, not on the Mintlify site) and
used to argue that the graph's MCP tools had no `serve`-style stdio entrypoint and did not
need one. **That argument is obsolete.** The one published image's `serve` mode — the
container's DEFAULT mode — serves those tools from a loopback listener it binds itself.

Repository facts below are cited by `path:line`; results measured against a running process
are labelled as measurements.

## The current shape, in one paragraph

`serve` (`node /app/dist/api.js serve`, which is what `docker run <tag>` runs —
`docker/entry.sh:104`) starts the **union** server: the wiki's 20 tools plus the graph's
twenty-one, with `list_stacks` advertised once — **40 names** in all
(`packages/api/src/host/mcp-union.ts:137`, `createUnionMcpServer`). Four of the graph tools
are HTTP clients of a graph API rather than database clients
(`packages/llmwiki-kg/ts/src/mcp/handlers.ts:365-369`): `query_stack`, `traverse_stack`,
`get_entities`, and the graph's own `list_stacks`, which the union yields to the wiki
implementation. The other seventeen work on the Stack's stored rows through the package's own
handle instead — the readers, resolvers, override acts, `replace_document` and `compile_kg` among them — so
the listener below is bound for the four and the stored-row tools answer without it. Because
those four need a server to talk to, the same process binds the smallest listener that can
answer them: `startGraphListener`
(`packages/api/src/host/mcp-union.ts:369-393`) mounts `createApp()` alone on `127.0.0.1`
with an OS-assigned port (`:378`, `:396`) and dispatches **only** `/aks/v1`
(`packages/api/src/host/mcp-union.ts:333`, predicate at `:341-344`). The bound address is
announced on **stderr** as `[kg] serving the graph tools from http://127.0.0.1:<port>`
(`packages/api/src/main.ts:464`), and the listener is closed when the session ends
(`packages/api/src/host/mcp-union.ts:288-290`), so `serve` still exits 0 when its client
closes stdin.

## Why the handlers are the reason, not the transport

Four of the handlers reach data over HTTP, not through a database client.
`packages/llmwiki-kg/ts/src/mcp/handlers.ts:365-369` declares their entire dependency
surface — `baseUrl`, `apiKey`, `fetchImpl` — with no pool and no database handle. Defaults
are in `packages/llmwiki-kg/ts/src/mcp/config.ts:10-14`: `AKS_BASE_URL` is a loopback HTTP
base URL on port 8000, `AKS_API_KEY` an empty, trimmed string.

Each of those four makes exactly one HTTP request: `list_stacks` a `GET ${deps.baseUrl}/stacks`
(`packages/llmwiki-kg/ts/src/mcp/handlers.ts:685`), `query_stack` a
`POST ${deps.baseUrl}/aks/v1/context` (`:548`), and likewise `traverse_stack` (`:620`) and
`get_entities` (`:652`). No SQL statement and no database module call appears in any of the four.
`lint_kg` is not one of these four: it imports the package's pool and the lint's aggregate entry
point directly (`packages/llmwiki-kg/ts/src/mcp/lint-kg.ts:98`, `:104`) and runs every statement
the lint issues itself, which is why it needs neither `AKS_BASE_URL` nor the listener that is
bound for the other four. The other sixteen stored-row tools beside it work the same way — through
the package's own handle (`db.ts`) or their own module — so the listener exists for the four HTTP
clients alone.

That fact used to be the argument *against* a stdio entrypoint: a launcher for a client
needs a server to talk to, and the client would have to find one. It is now the argument
*for* binding one inside the same process — the client and the server are the same image,
so the address is a port this process just bound, not a deployment invariant.

Two properties make that safe rather than clever:

- **An operator's `AKS_BASE_URL` still wins, and nothing is bound.**
  `configuredKgBaseUrl` (`packages/api/src/host/mcp-union.ts:305`) is the single reader of
  that rule and `selfServedKgBaseUrl` (`:324-330`) refuses to answer when it is set.
- **The listener serves the tool surface only.** The graph app's write routes
  (`/documents`, `/ingest`, `/synthesize`, `POST /stacks`) are not published on a port
  `serve` opened on its own initiative; `/aks/v1` is the only prefix that is dispatched.

**What a graph tool answers with no usable database** is
`AKS server returned 500: Internal Server Error`, plain text and without a tool-level
`isError` flag. That is the reachability proof *and* the honest outcome: the graph route ran
in this process and failed on Postgres. The absent flag is the graph package's ported
behaviour for a non-200 response, not something this composition introduced.

## `runStdio` still exists, is still uncalled, and is now beside the point

`packages/llmwiki-kg/ts/src/mcp/server.ts:49-53` is a complete stdio MCP server, and
`packages/llmwiki-kg/ts/src/mcp/server.ts:68-70` is an entrypoint wrapper for it. `main()` is
deliberately not auto-invoked on import (`packages/llmwiki-kg/ts/src/mcp/server.ts:58-59`),
so tests can import `createMcpServer` without starting a transport.

It is uncalled by any entrypoint, and **that is no longer a gap to close**: `serve` is the
stdio entrypoint a client should use, and it serves the graph tools plus the wiki's tools
from one session. Wiring `runStdio` to a subcommand would ship a second, narrower stdio
surface — the graph registry's twenty-one tools where the image already answers 40 — so it stays
where it is.

**Nothing about the graph's stdio path ships in a second image.** An earlier version of this
page said the compiled graph server "already ships in the image" and cited
`packages/llmwiki-kg/Dockerfile`. That Dockerfile is a **reference build that ships
nowhere**: nothing pushes it, no tag names it, and the published artifact is the root image
only. The published surface is `dist/api.js serve`, and it is described in
[`docs/kg-mcp.md`](./kg-mcp.md).

## The measurement this page was built on, kept as history

The only thing in the repository that ever invoked that stdio path is
`test/kg-mcp-e2e/kg-mcp-child.ts`: it spawns the built graph MCP entry (`:42`), builds a
`--eval` program importing that path and calling `runStdio()` (`:73-74`), and passes it to
the child (`:115`) with an environment that supplies `AKS_BASE_URL` and an empty
`AKS_API_KEY` (`:118-123`). `DATABASE_URL` is absent from it entirely.

`test/docker-image-surfaces` never existed: not in the working tree, not in the tracked
files, not in the history of any branch. The real record is `odd/tasks/kg-mcp-mount.md:42,45`,
quoted with the two intervening `404` route measurements omitted:

> stdio on the shipped CMD → zero JSON-RPC responses. The four tools answer `tools/list`
> **only** under a non-shipped entrypoint override importing `dist/mcp/server.js`.

> `count=4` came from a **stdio** child spawned by `test/kg-mcp-e2e/kg-mcp-child.ts:42,74`
> with a `--eval` import override.

The record is correct; it was mis-attributed to a file that never existed. Both facts are
about the **reference recipe's** `CMD`, which was then believed to be a shipped surface.

## Decisions dissolved, and the one that survives

1. **Where the entrypoint lives** — dissolved. `serve` exists and serves the union
   (`packages/api/src/main.ts:150` documents it as "an MCP server exposing the wiki and
   knowledge-graph tools over stdio"). The graph package's own `index.ts` still parses no
   argv (`packages/llmwiki-kg/ts/src/index.ts:9-27` reads `process.env["PORT"]` and nothing
   else), which is correct for a test composition.
2. **The `DATABASE_URL` / `AKS_DATABASE_URL` bridge — CLOSED, and the published image now
   bridges the two names itself.** Its entrypoint carries
   `export DATABASE_URL="${DATABASE_URL:-${AKS_DATABASE_URL:-}}"` (`docker/entry.sh:45`) —
   the reference recipe's own preserving bridge, at
   `packages/llmwiki-kg/docker/entry.sh:86`, read rather than retyped. It stands after
   `set -eu` (`docker/entry.sh:42`) and therefore above the explicit-command branch (`:94`)
   and the `LLMWIKI_MODE` dispatch (`:98`), because the image's own schema runner is invoked
   through that branch (`docker run <image> sh -c 'scripts/apply-schemas.sh'`) and a bridge
   below it would be dead on the command that needs it. An operator's explicit
   `DATABASE_URL` wins; a blank or unset one falls back to `AKS_DATABASE_URL`; a blank pair
   stays blank rather than inventing a DSN.

   That bridge is the image's published contract, and it is no longer the only thing joining
   the two names. The process resolves ONE connection string — `DATABASE_URL` trimmed and
   non-empty first, `AKS_DATABASE_URL` trimmed and non-empty as its fallback, and the
   vendored default otherwise — in `packages/llmwiki-kg/ts/src/database-url.ts`, and every
   graph read and every graph write inherits that one answer. The bridge does not re-decide
   the order; it exists so the published name reaches the variable the server and the schema
   runner read.

   Pinned, not merely documented: `test/artifact/root-entry-database-url.test.ts` asserts the
   literal line (`:118-134`), its position above the explicit-command branch and the mode
   dispatch (`:137-168`), that the script names `AKS_DATABASE_URL` in the bridge and nowhere
   else and bakes no DSN, userinfo URL or token (`:170-192`), and — as PRESERVE — that a
   caller-supplied command still runs verbatim and no arguments still mean `serve`
   (`:194-214`). Added by commit `986200c60b89c5324e32f1eb17abf62778e1b448`.

   **What was measured, and on which image.** On an image built from this branch BEFORE the
   bridge landed, with ONLY `AKS_DATABASE_URL` set: `/health` answered 200, `GET /stacks`
   answered 500, and `scripts/apply-schemas.sh` exited 2 with `error: no target. Pass a
   connection string or set DATABASE_URL.` With `DATABASE_URL` also set to the same DSN:
   `GET /stacks` answered 200 `[]` and the schema runner exited 0 with `done.` The
   post-bridge image has **not** been rebuilt and re-measured; the proof so far is the script
   itself, which the passthrough branch lets this host exercise —
   `sh docker/entry.sh sh -c 'echo "$DATABASE_URL"'` answers the published name with only
   `AKS_DATABASE_URL` set, the explicit name when both are set, and nothing when neither is.
   The image-level re-measurement belongs to the delivery step, T6 of
   `odd/tasks/one-image-both-mcp-surfaces.md`, where L7 raised this question and L9 closed it.

## Options considered and rejected, kept because the reasoning still holds

**A — wire a subcommand to the existing `runStdio()`.** Rejected: it would ship a narrower
stdio surface (the graph registry's twenty-one tools) beside the one `serve` already provides (40), and
imply a service dependency had been removed when it had only been relocated.

**B — an in-process fetch adapter**, so stdio dispatches into the app without a socket.
Not needed: `serve` binds a loopback socket for exactly that purpose, and the socket is the
same shape a client's HTTP call would take, so nothing about the graph contract changes.

**C — cut a data seam so the handlers read Postgres directly.** Rejected as high risk: it
would rewrite shared handler code the reference composition's `/mcp` mount depends on.

## Is an auth guard meaningful on a stdio transport?

No: there is no network surface for the guard to protect. The distinction that matters and is
easy to confuse: the `apiKey` in `McpDependencies`
(`packages/llmwiki-kg/ts/src/mcp/handlers.ts:365-369`) is an **outbound** credential the
handlers send to the REST API as an `X-API-Key` header
(`packages/llmwiki-kg/ts/src/mcp/config.ts:23-24`), while the **inbound** guard on the
streamable-HTTP `/mcp` is the graph's `X-API-Key` policy, enforced before any body is parsed
(`packages/api/src/host/mcp-http.ts:238`, and
[`docs/kg-mcp.md`](./kg-mcp.md#one-mcp-one-auth-policy-and-the-operator-consequence) for the
operator consequence). A stdio transport removes the inbound surface, so it removes the
guard's reason to exist, and removes nothing about the outbound credential.
