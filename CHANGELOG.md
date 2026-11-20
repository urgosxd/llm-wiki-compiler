# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Upgrade notes

- **Apply `packages/llmwiki-kg/db/migration_stack_active.sql` before this build serves
  traffic.** Stack lookups now select `stacks.active`, so a database that has not
  applied the migration fails every Stack lookup with a named refusal that says what is
  missing: `This database is missing the column stacks.active: it has not run
  db/migration_stack_active.sql. Apply it before serving traffic.` There is no graceful
  degradation: the failure is loud on the first Stack read, and the Postgres `42703`
  (`undefined_column`) it replaced stays attached as the error's `cause`. The file is
  idempotent (`add column if not exists`, default
  `true`), `./scripts/apply-schemas.sh` applies it along with every other schema file,
  and a fresh install already has the column through `db/schema.sql`. The Stacks routes
  refuse the same way, which "every Stack lookup" only implies: `GET /stacks`,
  `GET /stacks/:id` and `POST /stacks` answer `503` with that sentence rather than a
  list or a creation, and a refused `POST /stacks` writes no row (the statement aborts
  and the transaction rolls back). `/stacks` is where an operator looks after a bad
  upgrade, so a refusal there is the migration signal, not a broken route. See
  [Installation](https://llmwiki.atomicstrata.ai/installation#upgrading-an-existing-database).
- **Apply `packages/wiki/src/dimensions/wiki/migration_wiki_concepts_only.sql` before this
  build reads a database that may hold `queries` pages.** The wiki now has one page
  category, `concepts`: the `queries` category is gone from the schema, the compiler, the
  readers and every export. The migration DELETES every `wiki.pages` row whose
  `page_directory` is `'queries'` and then narrows the `page_directory` CHECK to
  `'concepts'`; those rows are not reclassified, archived, or kept behind a flag, and
  there is no recovery path, so a saved answer stored in that category is gone. The
  delete runs first because the CHECK validates the rows already stored, which also means
  a delete that silently removed nothing cannot end in a green apply. In a file-backed
  project a `wiki/queries/*.md` file is simply no longer a wiki page: nothing collects,
  resolves, or exports it. A write naming `queries` is refused, an OKF import of a
  document that targets `queries` is refused, and a reference to a deleted `queries/*`
  page reports as a `broken` citation instead of disappearing from the report. A requested
  `query --save` is refused too, with the answer preserved and nothing written, so no
  `wiki/queries/*.md` file is produced by this build.

### Changed

- **BREAKING — the wiki holds one page category: `concepts`.** `queries` was the second
  page category, and it is removed rather than filtered: the SQL CHECK on
  `wiki.pages.page_directory` and `wiki_candidates.target_directory` accepts only
  `concepts`, `PageDirectory` and the directory constants carry one value, the write
  sink refuses any other directory with `PageCategoryRefusedError`, and an OKF import of
  a document that targets `queries` fails with `RemovedPageCategoryError` instead of
  being silently re-filed under `concepts`. The producers stop minting the category (the
  compile write sink, OKF import mapping), and the readers and exporters stop resolving
  it (`read_page`, the citation index's bare-slug fallback, llms.txt, the OKF index and
  `type`, GraphML, JSON-LD, viewer counts, `wiki_status`'s `pages` counts, retrieval
  namespaces). A reference into the removed category is not dropped: the citation index
  reports it as `broken`, retained and counted. `query --save` is REFUSED rather than
  redirected: an answer is derived and a concept is compiled source knowledge, so the wiki
  stores concepts and an answer is not one.

- **BREAKING — `query --save` is refused, and the saved-answer destination is gone.** The
  request is understood and answered with a refusal that names the reason in one sentence:
  `query --save refused: the wiki stores concepts, and an answer is not one.` The answer
  itself is preserved - `wiki.query(question, { save: true })`, the CLI command and the MCP
  `query_wiki` tool all return it with `publicationRefusal` (`code`
  `answers-not-persisted`, empty `targets`) and no `saved` slug - and nothing is written: no
  page, no index rebuild, no embedding refresh, no row. The destination the refusal replaced
  is removed rather than orphaned, so nothing points at a directory that cannot exist: the
  answer candidate admission no longer requires `targetDirectory === "queries"`, and
  citation validation no longer projects `queries/<slug>` for a page it was about to write.
  A persisted answer manifest or a review candidate written before this change still
  PARSES - that is a tolerant reader for stored bytes, not a producer.

- **BREAKING — anyone who imported `@atomicstrata/llmwiki-core` has to move: the
  scoped package is retired into `packages/wiki`, the distribution is one artefact,
  and the root tarball now installs alone.** The package was a second published
  artefact built from wiki's sources, and the root build externalized it, so
  `dist/index.js` was a 108,001-byte facade whose `resolveDimensions` count was
  zero while the engine sat in the other package's engine chunk. It is gone — six
  tracked files, the workspace member, both manifests' exact internal pins, the
  `tsconfig` and `vitest` aliases, the lockfile edge, the Dockerfile copies — and
  the engine is inlined: `dist/index.js` is now 992,819 bytes with three
  `resolveDimensions` occurrences and the quiet scope among its six
  `new AsyncLocalStorage` constructions. The migration for an embedder is one line:
  `@atomicstrata/llmwiki-core/compiler-sdk` → `llm-wiki-compiler/compiler-sdk`.

  - **The root tarball is self-sufficient, and that is executed, not argued.**
    `pnpm run test:pack` packs the root tarball ALONE, installs it into a clean
    project with no sibling tarball, imports `createWiki` and shows it is a
    function, runs a real ingest that returns `created`, verifies the installed
    manifest declares the engine's runtime dependencies, and type-checks the
    installed declarations. `PACK_DISTRIBUTION` is `["."]` and the release
    workflow's `PACKAGE_DIRS` is `"."`, pinned against each other by a test, so
    two-tarball publishing is gone rather than optional.
  - **`withQuiet` is still quiet, proven by execution.** The split existed to keep
    quiet output on one `AsyncLocalStorage`, so silence is asserted through the
    packaged `./compiler-sdk` subpath with a real ingest: both streams empty, the
    ingest still `created`. Structurally, `var quietScope` is constructed at most
    once per shipped bundle, `dist/compiler-sdk.js` constructs none of its own, and
    exactly one package's bundles define it. That subpath is a 62-byte zero-state
    re-export (`export { createWikiCoreAtRoot, withQuiet } from "./index.js";`) and
    its published declaration is an enumerated 16-name re-export of `./index.js`, so
    the compiler's internal `export type *` wildcard cannot widen the published
    surface and the subpath is not a second engine copy.
  - **Three runtime dependencies moved to the root manifest,** at the ranges the
    deleted package declared — `@hono/node-server ^1.19.14`, `ajv ^8.20.0`,
    `express ^5.1.0` — and `@modelcontextprotocol/sdk` was unified onto `^1.32.1`
    from `^1.29.0` in the root and the wiki manifest, so the workspace cannot
    resolve two. The engine's library build externalizes `express`,
    `@modelcontextprotocol/sdk`, `@hono/node-server` and `mammoth`, each of which is
    CommonJS and dies at import time when bundled into ESM output. A consequence
    nothing asked for, recorded because it is real: the container launcher
    `dist/api.js` went 2,477,179 → 1,313,057 bytes, because `express` is a root
    dependency now and stopped being inlined into it.
  - **What an embedder loses.** The retired package published 95 export entries: 17
    carried onto `llm-wiki-compiler` or `llm-wiki-compiler/compiler-sdk`, 78
    reachable only inside this repository through `@repo/wiki`, and 0 lost. The five
    worth naming are `createWikiCore`, `startViewer`, `atomicWrite`,
    `parseFrontmatter` and `LockUnavailableError`: ordinary values of the old `.`
    entry with no successor on any published subpath. `createWiki` and the `Wiki`
    type are NOT among them — they were never part of the retired surface. The
    complete inventory is in `ARCHITECTURE.md`.
  - **The registry entry was not touched.** Nothing in this work was pushed or
    published, so the `@atomicstrata/llmwiki-core@1.4.0-dev.20260919` artefact stays
    installable exactly as before. Retiring the name there (`npm deprecate …`
    pointing at `llm-wiki-compiler`) is the project owner's decision and is not part
    of this change.

- **BREAKING — nothing is staged for review any more: a compile writes every
  page it generates, an untrusted OKF import is refused, and a `review` key in
  `.llmwiki/config.json` now refuses at config load instead of being silently
  ignored.** No surface promotes a candidate into the wiki — there is no SDK
  method, no MCP tool, and the viewer's review list is read-only — so a staged
  record could never become a page. Staging was removed rather than softened:
  staging that nothing can promote is not a feature under a better name.

  What stops happening, in the order an existing project meets it:

  - **A compile no longer withholds pages.** The `review.hold` policy is removed
    with `evaluatePolicy`, the hold modes and the `review` config validator that
    read them. A page that used to be held for low confidence, contradiction, a
    schema violation or broken provenance is now written live, through the path
    that was already writing pages. **A wiki compiled under a hold policy may
    therefore gain pages on its next compile.**
  - **A `review` key is REFUSED, not ignored.** A compile in a project whose
    `.llmwiki/config.json` — or whose Stack's `wiki.project_config` row — still
    carries one aborts before it writes anything, with
    ``The project config "review" key no longer exists: `review.hold` is retired,
    and pages which would previously have been held are now written live. Remove
    the key.`` Ignoring it was the defect: a project that configured holds would
    keep compiling and quietly start writing the pages it believed were withheld.

    The refusal is at config LOAD, which is the opposite of the removed compile
    option's guard, and for a precise reason: that option was never
    file-configurable, so guarding it at load would have protected a key no file
    could carry, while this key is read from `.llmwiki/config.json` — exactly
    where a load-time refusal stops a run before it writes anything.
  - **untrusted OKF imports are refused, and no candidate is staged anywhere — existing candidate records remain readable, and nothing new is produced.**
    `importOkf()` without `trusted: true` now throws `UntrustedOkfImportError`
    instead of staging the bundle's documents; `mode` loses its `staged` arm,
    and the queue-cap plumbing that only bounded staging (`assertQueueCapacity`,
    `maxNewCandidates`, `QueueFullError`) goes with it. A `dryRun` preview still
    writes nothing.
  - **the MCP `import_okf` tool is removed — it could only stage, and staging is gone; the SDK's documented `trusted: true` live import is unchanged and is the surviving path.**
    The tool hardcoded `trusted: false` and its schema had
    no `trusted` field, so with staging gone it could only ever return the
    refusal: a tool that can only fail advertises something impossible.
    `export_okf` is untouched.

  Stored records go **inert, not away**, and that is the data-lifecycle
  statement this entry exists to make: the **record** survives and stays
  readable, the **emission** stops. Every candidate file already under
  `.llmwiki/candidates/` and every row of `wiki.review_candidates` is still
  listed, read, rendered, archived and deleted through the surviving paths, and
  a record carrying `manual-review-requested` still parses. Nothing is deleted,
  migrated or dropped — no table is dropped, no row is rewritten, no directory
  is removed. What changed is that nothing produces a new one:
  `persistReviewCandidate`, `writeCandidate` and `writeFreshCandidate` are all
  gone, so `wiki_status`'s `pendingCandidates` counts only what an earlier
  version left behind.

- **BREAKING — the `query` review option is removed, and a saved answer is now
  always written as a `wiki/queries/` page.** No call can request a review
  candidate from a query any more: `wiki.query(question, { save: true, review:
  true })` no longer stages anything, so the answer is published as a page or
  refused, never held. The option documented a workflow in its own type that no
  surface implements — it told the operator to apply the staged answer "via
  `review approve`", a command that does not exist — so what it promised had
  never been reachable.

  Three consequences follow, and they are what an existing caller actually
  experiences. A query can no longer put a record under `.llmwiki/candidates/`:
  the saved-answer proposer (`stageQueryProposal`) is gone, and with it the
  `"Query review requires save."` guard that only made sense while a proposal
  could be requested. The publication result no longer carries `candidateId`, and
  the field is gone from `QueryResult` itself rather than left declared on it
  with no producer, so a result that used to report a staged proposal now
  reports `saved` and a written page instead.

  What a caller passing `review` experiences depends on how it passes it. An
  inline object literal — `wiki.query(question, { save: true, review: true })` —
  is rejected by the type checker, because `review` is no longer a member of the
  option type and excess-property checking applies to a fresh literal. A value
  passed through a typed variable still compiles: the facade forwards options by
  spreading them (`generateAnswer(root, question, { ...opts, registrySource })`),
  and a spread source is not a fresh literal, so nothing is checked and the
  `review` key travels through and is ignored. An untyped caller is ignored the
  same way. Neither shape is staged.

  This is not a rename or a re-flagging. Query review candidates are retired, not
  softened: nothing reproduces that behaviour elsewhere, and no replacement
  option is offered.

- **BREAKING — the `llmwiki` executable and its `bin` entry are removed, and
  there is no replacement command.** Anyone who ran `llmwiki <command>` loses it
  entirely: `npm install -g llm-wiki-compiler` no longer puts anything on
  `PATH`, and the package ships a library, an MCP server and a container image,
  not an executable. Nothing stands in for the retired one, and the removal is
  not a rename or a re-flagging of it.

  Three counts describe this change and they measure three different things, so
  quoting one alone is how a changelog turns into a lie: **27 top-level commands
  and 43 leaf invocations** left with the executable — every one of them,
  because the binary that dispatched them is gone; **18 of those 43 had no
  non-CLI entry point at all**, so their capability is lost rather than merely
  re-surfaced; and **6 of those 18 are the data-mutating capabilities** an
  operator accepted losing. Every other leaf invocation was a facade over a
  module that survives with its own tests, and is now reached through
  `createWiki()`, the MCP tools or the host route instead of a command.

  The six data-mutating capabilities are gone outright, with nothing replacing
  them: `rm` (`sources/removal.ts`, `wiki/delete-page.ts`), `visualize`
  (`viewer/navigation-write.ts`, `viewer/navigation-artifacts.ts`), `lint
  --fix-preview`/`--fix-propose` (`linter/fix-plan.ts`), `ingest-session`
  (`adapters/**`), `eval cache clear` (`eval/cache.ts`) and `review reject`
  (`compiler/candidate-rejection.ts`). The rest of the eighteen go with the CLI,
  and `review approve`, `review list` and `review show` go with `review reject`
  on purpose rather than surviving it: an `approve` that outlives a `reject` is
  a surface that can admit into trust and never remove from it.

  `createWiki()` and the rest of the library surface are unchanged.
  `deleteSource` is withdrawn from it separately: it unlinked the raw source and
  left the derived pages, links and state rows behind, so keeping it once `rm`
  was gone would have turned "no delete" into "delete, but it corrupts".

  The container still starts in both modes, `host` and `serve`, and now does so
  from `dist/api.js` through a new `@repo/api` launcher. `docker/entry.sh` is
  unchanged in contract — same modes, same flags — so an existing deployment
  keeps working.

  Two delivery repairs land alongside, because neither mode could be proven from
  an image that did not build: the image was **unbuildable before this branch**
  (`docker build` died at the frozen install with `pnpm: not found`, exit 127,
  reproduced against a clean archive of the base commit), and its
  `pnpm prune --prod` step deadlocked for ~39 minutes on a fresh tree before it
  was replaced by a separate production-dependencies stage.

- **BREAKING — the Stack argument is named `stackId` on every request, and the
  legacy `stack_id` request-body key is now refused.** The Knowledge Graph
  dimension spelled one concept `stack_id` on its inbound surface while the wiki
  dimension spelled it `stackId`. One concept now has one name, so an external
  consumer must rename the field wherever it addresses a Stack.

  The Knowledge Graph HTTP API takes `stackId` in path labels — `/stacks/:stackId`,
  `/stacks/:stackId/documents`, `/stacks/:stackId/documents/:doc_id`,
  `/stacks/:stackId/documents/:doc_id/ingest`,
  `/stacks/:stackId/synthesize-descriptions` and
  `/domain/kg/stacks/:stackId/graph` — and as the query parameter `?stackId=` on
  `/aks/v1/entities`, `/entities/{name}`, `/traverse`, `/export`, `/pages`,
  `/pages/{name}`, `/entities/{name}/synthesize-description` and
  `/backfeed/queue`. `POST /aks/v1/context` and `POST /aks/v1/backfeed/flag` take
  `stackId` in the request body. The value is unchanged — still a Stack UUID,
  still resolved by UUID or by `domain` slug — so only the key moves.

  A request body that still carries `stack_id` is refused rather than stripped:
  it answers 422 with `loc` `["body", "stack_id"]` and the message
  "Value error, `stack_id` was renamed to `stackId`; send `stackId` instead".
  Stripping was the worse failure, because the Stack then went unresolved and the
  request fell through to domain-only resolution. Every other unknown key is
  still stripped as before.

  422 locations follow the rename: a bad Stack in the path points at
  `["path", "stackId"]` instead of `["path", "stack_id"]`, a bad one in the
  query at `["query", "stackId"]`, and the either/or detail reads
  "Either stackId (UUID) or domain (slug) must be provided". A client that
  switches on `loc` or compares that string must update.

  The MCP tools move with the HTTP surface. In the Knowledge Graph dimension
  `query_stack`, `traverse_stack` and `get_entities` take a required `stackId` (a
  UUID) and keep `domain` as an additional filter that never replaces it, and
  their refusals name the new key: "Error: 'stackId' must be provided." when it is
  absent, and the shared malformed-id message prefixed with `Error: ` when it is
  not a UUID.

  `list_stacks` changes shape in the Knowledge Graph dimension: it answered with
  prose lines and now returns the same JSON document the wiki dimension returns,
  `{ stacks, count }`, with each entry carrying `id`, `name`, `domain`,
  `description`, `scope`, `compilationStrategy`, `synthesizeDescriptions`,
  `createdAt`, `updatedAt` and `isCurrent`, most recently updated first with the
  `isCurrent` entry ahead of the rest. Both dimensions declare the same input
  schema — `limit` (optional integer, 1 to 200, default 50) and `stackId`
  (optional; it marks the current entry and never narrows the listing) — and both
  stay exempt from the required-Stack rule, because a discovery tool cannot
  demand the id it discovers. An MCP client that parsed the prose must parse JSON.

  **Not renamed, deliberately:** every outbound response field keeps `stack_id` —
  `DocumentResponse`, `AKSBundle`, `BackfeedItemResponse`, `BackfillResult`,
  `StackGraph` and the document and backfeed row projections among them — and
  every database column stays `stack_id`. Requests say `stackId`; responses still
  say `stack_id`.

- **The wiki stores its state in Postgres, per Stack.** Pages, the event chain,
  relation edges, compile state, the review-candidate queue, the embedding corpus,
  and the rule-extraction cursor all live in rows scoped to a Stack, instead of
  directories under `.llmwiki/` and `wiki/`. Two hosts serving one Stack now share
  one queue and one corpus; previously each checkout kept its own, so a reviewer on
  one host could approve work another had already superseded.

  The review-candidate queue is the completion of that move: `review list`,
  `review show`, `review approve`, `review reject` and the template-update gate all
  read and write `wiki.review_candidates`. A rejected candidate leaves the queue
  rather than moving to an archive directory — a row has no file to move, and
  "pending" is the only state the queue exposes.

  Two things this fixed, both of which failed silently before:
  `review reject` could not archive at all on a Stack-backed project (it asked a
  filesystem for a leaf a row does not have), and a template update would proceed
  while review candidates were pending, because the gate inspected a directory that
  did not exist and read that absence as an empty queue.

- **The advisory lock is keyed on the Stack, not the checkout path.** It hashed the
  canonical project path, so two hosts serving one Stack held different keys, both
  acquired, and both compiled the same corpus — the collision the lock exists to
  prevent.

- **`wiki.review_candidates` gained the five columns a candidate actually has**
  (`candidate_kind`, `citation_manifest`, `connector_provenance`, `confidence`,
  `contradicted`). Without `citation_manifest` in particular, the integrity check
  that refuses an answer edited after staging had nothing to compare against.

- **The Knowledge Graph extraction prompt now reads `Given` and asks for triplets,
  not `paths.s`.** The text prepended to every chunk carried two defects copied
  from the Python oracle: `"Give the following text"`, and
  `"Try to limit to the output 20 extracted paths.s"` — a stray token naming a
  unit the tool schema does not have.

  Extraction output can therefore differ for the same source text, because the
  one sentence whose job is to bound how much the model reports now names the
  thing it is actually asked to produce. This deliberately stops reproducing the
  oracle byte for byte; the departure is registered in
  `packages/llmwiki-kg/odd/findings/aks-spec-conformance.md` §2c, and the new
  bytes are pinned by tests.

- **Deleting a source now retires its graph documents, which compile never did
  before — and so does deselecting a source whose file is still on disk.** In
  Postgres, a compile that processed a deletion removed the source and its pages
  but left its document, chunks, evidence and entity provenance in the Stack
  forever, so the graph kept answering from text the project no longer had. The
  retirement branch ran and resolved its dimensions on every such compile, then
  skipped every source: the deleted sources' identities were read from the live
  compile state AFTER orphan marking had already removed those entries, so the
  lookup always missed. A compile now captures the identities before
  orphaning and retires them. Operators upgrading should
  expect `stack_documents` rows to be deleted IRREVERSIBLY in two cases, not one:
  a source that was deleted, and a source that was merely DESELECTED and still
  sits on disk — `packages/wiki/src/compiler/hasher.ts:194` tags the latter
  `reason: "deselected"` and it rides in the same deletion bucket, so its graph
  rows (and the chunks, evidence and entity-provenance rows that cascade from
  them) go while the file stays. Reselecting it and compiling registers its rows
  again; nothing restores the rows that were already removed.

- **`RecommendedAction.executable` names a registered MCP tool and that tool's
  input fields, not a binary and its flags.** Every action emitted into
  `get_context_pack`'s `suggestedActions` used to carry
  `executable.binary: "llmwiki"` with an argv-style `executable.args` list — an
  instruction to run a binary no package in this repository ships — and the
  review and viewer actions (`llmwiki review list`,
  `llmwiki review approve <id>`, `llmwiki view --open`) are removed rather than
  reworded, because review does not come back and no registered MCP tool serves
  the viewer. What a recommendation carries now is a tool name plus the input
  object that tool's `inputSchema` admits.

  **RecommendedAction.executable now names a registered MCP tool and that tool's
  input fields, so JavaScript callers reading the removed `executable.binary` or
  `executable.args` get `undefined` silently while TypeScript callers fail to
  compile**.

- **BREAKING — the `review` compile option is removed, and `compile({ review: true })`
  now throws.** The option promised a hold with no surface that promotes a held
  candidate, so it is deleted rather than softened and it will not come back.
  Naming it is a type error for a typed caller; an untyped or dynamically built
  caller is refused at first use with "The review compile option no longer exists:
  no surface promotes a held candidate, and the option will not come back. Remove
  it from your call." The refusal is raised before the provider, the advisory lock
  or any write, so a refused call does no work at all, and it keys on the presence
  of the key rather than its value — `{ review: false }` is refused the same way.

  Nothing replaces it, deliberately: there is no surface that promotes a held
  candidate, which is the reason the option is gone rather than something to
  route around, and the removal is final.

  `review.forced` on a compile result is now always empty, because the forced
  path was the option's own and left with it: an embedder that receives `[]`
  should read that as "forced review no longer exists", not as "nothing was
  forced on this run". The field is deliberately kept, since deleting it would
  change the public result shape a second time in one release, and a follow-on
  decides between removing it and giving it a producer.

### Added

- **`GATEWAY_EMBEDDINGS_BASE_URL` and `GATEWAY_EMBEDDINGS_API_KEY` let the `kg`
  dimension send embeddings to a different host than chat.** `GATEWAY_URL` named
  both the chat completions endpoint and the embeddings endpoint, so a gateway
  serving them from two hosts with two credentials could satisfy only one of them
  with any single value. The two new variables are optional and inherit
  `GATEWAY_URL` and `GATEWAY_API_KEY` when unset, so a deployment that sets neither
  resolves exactly as it does today and no existing configuration changes on
  upgrade. Chat resolution is untouched: extraction still reads `GATEWAY_URL` and
  `GATEWAY_API_KEY`. Set both together — splitting the URL alone sends the chat
  gateway credential to the embeddings host. The inheritance is performed by the
  application when it resolves configuration, not by the compose files, which only
  forward the two variables and never substitute a fallback of their own; the `kg`
  dimension reports at startup which variable supplied the embeddings endpoint and
  which supplied its credential, by variable name and never by value.

  The `ConfigValidationError` raised for a misconfigured `EMBEDDING_PROVIDER=gateway`
  now names all four variables instead of two, because the previous message —
  `EMBEDDING_PROVIDER=gateway but GATEWAY_URL or GATEWAY_API_KEY is not set` — no
  longer describes how the endpoint and credential resolve.

- **`llmwiki ingest` accepts `.docx`, and refuses `.doc` and `.xlsx` with a named
  reason.** A Word document saved as Office Open XML (`.docx`) now ingests as
  plain text with paragraph breaks preserved, extracted with `mammoth`
  (BSD-2-Clause, pure JavaScript) through the same format-dispatch seam the other
  adapters use. Chunking, extraction and the single-commit ingest transaction are
  unchanged, and the Markdown path is byte-identical to before.

  Two Word-family inputs are refused deliberately instead of failing vaguely.
  `.doc` is legacy binary Word (pre-2007); decoding it requires an external office
  suite, which llmwiki does not ship — save it as `.docx` and ingest that. `.xlsx`
  is refused because spreadsheet extraction is not implemented: npm `xlsx` is
  frozen at 0.18.5 with unpatched high-severity advisories (CVE-2023-30533,
  CVE-2024-22363) whose threat model is reading specially crafted files, the
  patched build ships only as a non-registry CDN tarball, and `exceljs` is
  unmaintained since 2023 — export the sheet as Markdown or plain text meanwhile.
  Each refusal names the format, the reason and the remedy, and exits nonzero
  before anything is written to `sources/`. `read-excel-file@9.3.14` (MIT, dual
  ESM, pure JavaScript) is the tracked follow-up for lifting the `.xlsx` refusal.

  The supported-format list is documented in the
  [ingest guide](docs/cli/ingest.mdx#supported-formats) and enforced by tests per
  format, including a differential check that Markdown ingest output did not move.

- Validated answer publication: `query --save --review` and SDK `review: true`
  stage separate validated-answer review candidates with IDs, canonical answer
  documents, body-only audit digests and a closed precondition on the target
  page. Approval rechecks current citations, the body digest and the target
  precondition under the lock, preserves exact validated bytes, warns before
  replacing an unchanged existing query, and removes only the approved
  candidate. Pending targets must be published first; edited answer bodies
  require regeneration and restaging.

- Split-package development distribution: `@atomicstrata/llmwiki-core` is engine-free;
  `@atomicstrata/llmwiki-local-workflows` takes an explicit core host; the standard
  `llm-wiki-compiler` package composes both at matching versions and retains
  existing CLI/SDK entry points. Duplicate-core composition now fails before
  I/O, including standard facade initialization. See the
  [SDK upgrade notes](docs/guides/sdk-upgrade.mdx) for experimental source changes.
  Registry publication requires dependency-first release of all three packages;
  the release workflow now publishes core, engine and facade in that order from
  one commit, and prerelease versions publish to a non-`latest` dist-tag.

- Local `1.4.0-dev.20260919` integration candidate: generic domain SDK record
  preparation/observation/retirement, operation-bundle authority and recovery,
  preparation lifecycle, configurable operation packs and capability providers.
  The SDK does not expose operator apply. Standalone product-process packages
  remain separate; public builtin ontology templates are preserved.
- Live workflow projection, retained stage outputs and PDF delivery integrated
  with the public viewer, restricted to loopback. Legacy experiment projection
  inputs remain compatible; new providers use generic fact panels.
- Migration safeguards: exact selected-candidate custody, operation-aware lint
  proposal locking, confined reset deletion, and refusal of
  legacy compaction when it would discard operation-bound relation history.
  Ordinary compilation retains tolerant discovery of unrelated malformed records;
  strict whole-store checks belong to the new authority interfaces.

- Local integration upgrade notes: workflow starts synchronously capture the
  durable JSON form of inputs before asynchronous work. Returned inputs now match
  reopened inputs (for example, dates become strings); sparse arrays and function
  fields follow JSON normalization. Hidden fields remain omitted, JSON hooks are
  supported, and depth/size/non-finite-number guards remain. Typed action inputs
  retain their schema validation rather than coercing objects into scalar fields.
  New authority interfaces continue to require strict data-only input capture.
- Experimental SDK types add member-bearing artifact inputs and new workflow
  statuses/events, including terminal refusal. Consumers with exhaustive switches
  or interfaces extending `SdkWriteArtifactInput` may need source updates: artifact
  input is now a body-or-members union. Existing single-body calls remain supported.
- Approved safety changes recover pending journals before further mutation, refuse
  archive overwrite and selected filename/record-ID disagreement, and reject
  detected drift in confined reads/writes. A confined write error after rename
  does not prove nothing was written; reconcile its outcome before retrying.

- Advisory pre-approval citation reports with `eval --candidates`. Fast mode
  inventories current evidence; full mode reuses the citation judge on a bounded
  sample. Reports identify exact draft revisions and unavailable/changed evidence
  without approving drafts or changing live evaluation history.

- Persistent lint and status warnings for quarantined embedding refreshes,
  including exhausted entries held in pending and unreadable quarantine markers.

- **Embedding refresh opt-out** — `LLMWIKI_EMBEDDINGS=off`, `false`, `0`, or
  `no` skips all embedding refreshes, including `query --save`, without reading
  or writing the embedding store or durable pending queue. Compile still
  validates its chat provider but does not require an embedding backend. This
  lets deployments with their own semantic index keep compile and review
  workflows while avoiding an embedding store they never consume.

  Existing embedding and pending files remain untouched while refreshes are
  disabled. After re-enabling them, the next non-review compile reconciles
  missing and stale vectors even when no sources changed.
  Enabled non-review compiles also reconcile unchanged wikis, with bounded
  retries and potential full re-embedding after backend changes. See the
  [compile guide](https://llmwiki.atomicstrata.ai/cli/compile#embedding-reconciliation)
  and [embedding configuration](https://llmwiki.atomicstrata.ai/configuration/environment-variables#embeddings)
  for costs, strict-mode failures, and quarantine recovery.

- **The KG ingest audit records extraction degradation, not only ontology
  rejections.** The `audit` blob returned by
  `GET /stacks/:stackId/documents/:doc_id` now carries an optional `extraction`
  section with two independent counters: `mangledChunks` counts chunks whose model
  response carried no usable envelope (neither a `triplets` nor an `entities`
  array), and `schemaViolations` counts `type` positions — a subject's, a
  relation's, or an object's — that the tool schema's `enum` forbids on a
  provider that treats the schema as a hint. They count different units (chunks
  versus type positions) and must never be summed.

  Both fields are OMITTED when they counted nothing, so a healthy ingest's audit
  blob is byte-identical to the one written before this change: absence is the
  healthy signal, and no consumer has to tell a written `0` from an unwritten
  one. The `POST .../ingest` response body is unchanged and keeps its nine oracle
  keys; the audit column is where a consumer can read whether a small
  `entities_extracted` was a thin document or an impaired run.

- **`ontology_contract` on the KG ingest route gains a third value, `persist`: it
  enforces the ontology and keeps what it refuses.**
  `POST /stacks/:stackId/documents/:doc_id/ingest?ontology_contract=` accepted `open`,
  the default, which takes no ontology verdict and refuses nothing, and `strict`,
  which drops the triplet the declaration turns away. It also accepts `persist` now,
  which runs the same enforcing classifier as `strict`, refuses nothing, and stores
  both classes — each refused row carrying its class, its reason
  (`UNKNOWN_ENTITY_TYPE`, `UNKNOWN_RELATIONSHIP_TYPE`, `SUBJECT_TYPE_NOT_IN_DOMAIN`,
  `OBJECT_TYPE_NOT_IN_RANGE`) and the type that caused it. The value exists because
  the wiki `kg` dimension already behaves this way when no contract is named, so the
  same document and the same ontology produced different class counts depending on
  which entry point ingested it, with nothing in the request naming the difference.

  **Additive, and nothing needs upgrading.** `open` and `strict` are unchanged for
  every caller, and a request that names neither still gets `open` and answers
  exactly as it did: same rows, same counts, same response body. The document's
  `audit.ontology` section still counts refused triplets, and a refusal can mark an
  endpoint as well as its edge, so a `persist` ingest is read from that count
  together with the endpoints rather than from the count alone. See
  [Stack ontology](https://llmwiki.atomicstrata.ai/configuration/stack-ontology#choosing-the-admission-contract).

### Changed

- **Query page selection sends the wiki index before the question.** Without embeddings, every query on a wiki selects pages over the same index, which previously came after the question, so no two queries shared a prompt prefix. With the index first, backends that reuse a common prefix can skip it on later queries; the prompt size is unchanged. Replaying 5 queries on an 11-document docs wiki offline, the shared-prefix share of selection prompts rose from 0.4% to 80% (the most possible, since the first query has nothing earlier to share).

- **Page prompts put shared content first.** The page-generation prompt now orders its parts from most to least shared: fixed instructions, then the source material (now closed by an end marker), then the existing page, related pages and the concept name. Pages drawn from the same sources now share an identical prompt prefix, which backends that reuse a common prefix can skip re-reading; for backends that do not, the prompt stays essentially the same size. Replaying an 11-document docs corpus offline, the share of page-prompt text that is a prefix already sent in an earlier page prompt rose from 0.5% to 88%. `PROMPT_VERSION` advances to `v4`, which also resets the unreleased extraction-reuse metadata once: the next compile that adds or changes a source re-extracts that source's co-owners.

- Incremental compile reuses committed extraction metadata for unchanged shared
  contributors and regenerates only affected concepts, reducing repeated model
  calls as the wiki grows. Unchanged contributors retain their ownership and
  supply evidence without regenerating unrelated pages; deletion/retry reconciliation and reviewed
  compiles remain fresh. Optional snapshots live in `.llmwiki/state.json` and
  fall back to extraction when missing or incompatible. See
  [incremental compilation](docs/cli/compile.mdx).

- Query saving now validates citations freshly under the project lock. Direct
  saves refuse pending or broken links; reviewed staging allows pending links.
  Unavailable validation refuses both while preserving the generated answer.
  CLI citation refusals exit nonzero; the direct-save profile refusal retains
  its warning and exit-zero behavior. Reviewed staging is allowed in
  profile-enabled projects and its approval routes through the planner. SDK and
  existing MCP save results expose `publicationRefusal` instead of a saved
  slug; MCP adds no review option. An unavailable advisory report can still be
  followed by a successful fresh save check. No recognized links is accepted,
  not proof of factual support. `--review` without `--save` is rejected before
  any provider request.
- Generic default concept/query approval refuses genuinely broken links while
  retaining pending-chain and existing unique-retained-prefix repair behavior.
  An unavailable generic check warns and continues existing approval policy;
  typed candidates keep their typed policy.
- Validated-answer candidates carry a target precondition: approving one after
  the target page changed or appeared refuses with a restaging instruction and
  retains the candidate. Rejection archives a queue file by its explicit id
  without promotion admission, so malformed metadata can still be cleared.

### Fixed

- **`createWiki({ root, env })` now writes its rows to the Stack `env` names,
  instead of the one the process is bound to.** This is a fix, not a breaking
  change — nothing an embedder passes has changed shape — but **row placement
  changes for embedders that were already passing `CreateWikiOptions.env`**, and
  that change is the fix. `ingest` and `ingestText` ignored the environment
  `createWiki` had already resolved and fell back to `process.env`, so a host
  serving several Stacks wrote the request's pages, and their journal entries,
  into its own deployment's tenant: a wrong-tenant write of stored data that
  survives the call instead of a wrong read that does not. Both methods now
  forward the resolved environment, so a single-deployment embedder that passes
  nothing keeps addressing exactly the Stack it always addressed.

- **A `.pdf` with no extractable text is now an error instead of a silent empty
  ingest.** `pdf-parse` emits a `-- N of M --` marker per page, so a scanned or
  image-only PDF extracted to marker text, cleared the shared minimum-content
  guard, and was saved as a source that contributes nothing to compilation. The
  markers are now stripped inside the PDF adapter — where knowledge of the
  parser's output format belongs, not in the format-agnostic content guard — so a
  PDF whose only text was markers extracts to an empty string and is refused with
  `No readable content could be extracted from the source.` A PDF mixing markers
  with real text keeps that text byte-identical.

- **The refused-format message no longer claims that only `.md` and `.txt` files
  are supported.** That sentence was false: `.pdf`, images, transcripts and web
  URLs all ingest. It told an operator the compiler was narrower than it is, and
  it hid the follow-up path for formats refused on purpose. A refused input now
  names the format it saw, whether it is refused by design (`.doc`, `.xlsx`) or
  simply unrecognised, and what to do instead.

- Embedding reconciliation now attempts only work with a persisted retry budget.
  Full retry markers defer new work without discarding prior failed-attempt counts;
  full quarantine markers retain exhausted entries in pending without retrying them.
  Deferred work warns (or fails after settlement in strict mode). Eligible pages
  deferred by capacity or quarantine retain their same-backend v3 cached vectors
  without relabeling stale content as current.

- **`status.sources` now counts the sources `listSources()` lists, instead of the
  entries the last compile recorded.** Before the first compile the counter read
  `0` beside a one-item list, which is the disagreement this fixes. A corpus that
  was compiled and fully projected reports the same number as before; a Stack
  whose rows and `sources/` tree disagree — an excluded source, or one whose
  projected file was deleted — reports what a caller can actually list and read.

- **`createWiki({ root, env }).compile()` and `.status()` now use the Stack `env` names, instead of the one the process is bound to.** A handle could record its compile state under the process' Stack and then answer `status` from a different one, so a single status object could describe two deployments. **`status()` on a Stack-bound handle now requires a reachable database**: an embedder whose database is briefly unavailable used to get a degraded status and now gets an exception.

- **`createWiki({ root, env }).lint()` and `.lintByTier()` now use the Stack `env` names, instead of the one the process is bound to.** A handle naming one Stack could report the findings of another, and a process bound to no Stack got the findings of the files on disk. **`lint()` and `lintByTier()` on a Stack-bound handle now require a reachable database**: an embedder whose database is briefly unavailable gets an exception instead of filesystem-based results.

- **A store recorded in another embedding space is refused instead of answered
  with an empty result.** An existing deployment whose stored header disagrees with
  the active embedding configuration — a store built by a different model, or by the
  same model name against a different provider or endpoint — used to get an empty
  answer plus an `embedding-index-outdated` warning, which reads as "nothing here is
  relevant" about a corpus that was never comparable. Retrieval now throws
  `EmbeddingSpaceMismatchError` on both retrieval paths, and the message names the
  model and width the store records and the model the active configuration resolves
  to, so both sides are visible and it is clear which one to change. Service returns
  either by rebuilding the index through the `compile_wiki` MCP tool or by restoring
  the configuration that built the store. No stored vector is written, migrated or
  invalidated by the refusal: the rows are left exactly as they are, and a project
  that has not been embedded yet still degrades to "build the index", because an
  absent store is not a disagreement.

- **A store recorded in another embedding space no longer becomes an empty page
  list.** The refusal above was raised correctly and then swallowed one call site
  up: the page-materialisation and retrieval-cascade paths in
  `packages/wiki/src/search/retrieval.ts` and the wiki reader's `searchChunks` in
  `packages/wiki/src/dimensions/wiki/reader.ts` each caught it in a catch-all meant
  for embedder failures, so a mismatched store still reached the caller as an empty
  result on all three paths — no warning, no fallback, and an answer that reads as
  "nothing here is relevant" about a corpus that was never comparable. All three
  rethrow `EmbeddingSpaceMismatchError` now, and every other error keeps its
  previous behaviour byte-for-byte, including the wiki reader's capability-gap
  degradation. The refusal is classified by error **class**, never by message text,
  so changing the message cannot silently turn a refusal back into silence. The
  `embeddingFailure: "fallback"` opt-in deliberately does not cover a space
  mismatch: it is documented as opt-in recovery from *embedder* failures, and a
  space mismatch is a completed request that produced incomparable vectors — not
  transient, not retryable — so the opt-in must not reach it; genuine embedder
  failures still degrade to the LLM and index fallbacks exactly as they did. The
  diagnostic also stopped claiming a store "records no fingerprint" when a
  fingerprint *was* recorded but cannot be printed safely, since an absent header
  and an unprintable one need different fixes; and a store model id is printed only
  when it has a model-id shape, because a hand-edited row could otherwise place a
  URL — and therefore the credential sitting in its userinfo — into an operator's
  log.

## [1.3.0] - 2026-09-11

### Highlights

- **A fresh look for your wiki.** Scientific Clay brings soft surfaces and rounded typography; Minimal follows the system light/dark setting. Switch instantly between these and Nebula Light or Dark without reloading your page (#222).
- Recursive source folders, literal path exclusions, and explicit project-specific compile instructions let the wiki follow your project structure (#215, #209).
- Bounded binary embedding storage supports larger indexes without the previous JSON serialization limit. Retrieval still loads the index into memory; this is not an unlimited-scale or out-of-core search engine (#216).

### Contributors

Credit includes original implementations, feature requests, and diagnoses, including work completed or extended by maintainers:

- @carmilso: project-level compile-instructions request (#144), delivered in #209.
- @jstammers: long-source limitation report and completion-budget request (#203), delivered in #210.
- @LorenzoGentile: thinking-mode diagnosis and gateway extension proposal (#185), delivered in #211, and the earlier language/reasoning work extended in #212.
- @Marc-oss-hub: original OrcaRouter provider contribution (#182), extended with embedding routing in #212.
- @squ1ddy: canonical-folder workflow and recursive source discovery request (#164), delivered in #215.
- @bdogabriel: large-corpus report and reference implementation (#99, #98), completed in #216.

### Upgrade notes and limits

- Scientific Clay is the new default for browsers without a saved theme. Existing saved `light` and `dark` preferences migrate to Nebula Light and Nebula Dark respectively. Minimal follows the system setting; all four themes remain selectable (#222).
- Binary embedding storage removes the large-JSON serialization bottleneck, not memory requirements. Existing JSON remains a historical backup after migration, not a recovery fallback.
- Native Windows validation and CI remain outstanding (#217). Live gateway thinking-mode verification (#219) and authenticated OrcaRouter embedding batch verification (#220) remain follow-ups, not claims of this release.

### Changed

- Symlinked entries under `sources/` are no longer compiled in any mode,
  including the default flat mode. The next ordinary compile retires their
  previously compiled contributions: exclusive pages become orphaned and shared
  pages are rebuilt from remaining sources. The symlink and its target are left
  untouched. Replace source symlinks with regular files to retain those inputs
  before compiling after upgrading (#164).

### Fixed

- Shared reconciliation-test setup is deduplicated instead of suppressed, so
  full-repository health checks pass without changing tooling or thresholds.

- Ingest activity-journal source references now use forward slashes on Windows.
  Test fixtures also isolate operator paths and handle native paths, ESM imports,
  npm launchers and POSIX-only checks explicitly. Native Windows CI remains a
  separate outstanding gate (#175). Without readable process start times,
  project locks retain their existing conservative PID-only fallback.
- Private-file readers and append-only stores no longer silently drop missing
  native no-follow flags: a portable identity check protects the leaf, and
  missing stores use exclusive creation. Directory anchoring refuses unsupported
  platforms. Native Windows validation and CI remain outstanding (#175).

- Rule extraction now reprocesses unchanged sources when `LLMWIKI_OUTPUT_LANG`
  changes or is cleared, tracking successful progress per source so a partial
  failure remains retryable (#186).

### Added

- Scientific Clay and Minimal viewer themes, a labeled four-theme selector, saved-preference migration, and bundled local fonts with their licenses (#222).

- Single-file binary embedding storage for large wikis, with automatic selection
  above the JSON limit and optional `LLMWIKI_BINARY_EMBEDDINGS`. Later writes
  stay binary; existing JSON is preserved as a historical backup, not a fallback.
  Thanks to @bdogabriel for the large-corpus report and reference implementation
  (#99, #98).

- Opt-in recursive `sources/` discovery and literal path exclusions in project
  config, preserving nested relative IDs across compilation and source browsing.
  Deselection retires compiled contributions without deleting source files.
  Thanks to @squ1ddy for the canonical-folder workflow and request (#164).

- A public test type-check command and pull-request CI job with a per-file,
  downward-only baseline for the existing diagnostic backlog (#200).

- OrcaRouter embeddings with namespaced model selection, gateway-specific
  credentials, and independent `LLMWIKI_EMBEDDING_PROVIDER=orcarouter` routing
  (#186), building on @Marc-oss-hub's provider contribution.

- `LLMWIKI_OPENAI_EXTRA_BODY` adds explicit gateway-specific chat fields while
  preserving compiler-owned request fields and required tool calls. Thanks to
  @LorenzoGentile for the thinking-mode diagnosis and proposal (#185).

- `LLMWIKI_MAX_TOKENS` configures the shared completion budget while retaining
  the 4096 default; internal calls with a fixed limit are unaffected. Thanks to @jstammers for
  reporting the long-source limitation and requesting the setting (#203).

- `llmwiki compile --instructions <path>` reads explicit project guidance and
  adds it to the existing compile policy. The UTF-8 file is limited to 64 KiB;
  changing or omitting it regenerates affected pages, including review
  candidates. No files are discovered automatically, and provenance stores
  only the policy digest. Thanks to @carmilso for the request (#144).

## [1.2.0] - 2026-09-09

### Highlights

- Profile-aware viewer navigation, declared record fields, relationships, provenance and evidence drill-down. Stored source previews are distinguished from original-publication links; artifact bytes are freshly verified and served only on loopback. Narrow layouts, plain-language labels and initially fitted, yielding graph layouts improve browsing.
- OrcaRouter provider support with `openai/gpt-4o-mini` as its default and explicit credentials; embeddings remain unwired and fail closed.
- Typed pages use the profile's declared title field. Citation line-list parsing is shared across consumers and accepts whitespace around commas.
- Invalid concurrency warnings use stderr, preserving the quickstart JSON output channel.

### Contributors

Credit includes original proposals, reports and diagnoses, including work completed or extended by maintainers:

- @PipDscvr: profile-aware viewer and declared fields (#176, #177, #180, #189), Windows path fixes (#172), separate embedding providers (#174), and source removal (#179).
- @LorenzoGentile: optional Sources sections (#183), reasoning-model request compatibility (#184), and abbreviated-wikilink repair (#193).
- @Marc-oss-hub: OrcaRouter provider support (#182).
- @typevolant: citation line-list parsing and validation (#166), including the groundwork for #168.
- @TigerOfCountryYao: original embedding opt-out, additive system policy, and shared-page reconciliation contributions (#169, #170, #171), completed in #198, #195 and #199.
- @binyangzhu000-sudo: original Atlas Cloud provider contribution (#167), completed in #190.
- @suyunzzz: subscription-authentication request (#56), addressed through local CLI-session reuse in #205.
- @tienlx91: source-removal request (#60), implemented in #179.
- @carmilso: project-level compile-instructions request (#144), partly addressed by the SDK system policy in #195.
- @knew-inventai: separate embedding-endpoint request (#154), implemented in #174.
- @squ1ddy: Windows profile-path report and diagnosis (#163), addressed in #172.
- @graysoncooper: quickstart JSON-output corruption report (#191), addressed in #204.
- @ddiall: ingestion-quality feedback in the source-removal discussion (#60).

### Known limitations

- Windows path fixes are included, but release CI remains Linux-only. Full Windows filesystem-confinement guarantees are not verified; use Linux for untrusted projects until #175 is resolved.

### Added

- **OpenAI Codex CLI provider** — `LLMWIKI_PROVIDER=codex-agent` or
  `--provider codex-agent` delegates chat and structured generation to a locally
  authenticated Codex CLI. The same one-run `--provider` override is now
  available on `compile`, `refresh`, `query`, `watch`, `rules extract`, `eval`,
  and `quickstart`. Codex runs non-interactively in an ephemeral read-only
  sandbox with a minimal environment, bounded output and process-tree lifetime,
  interruption cleanup, and independently validated structured results. It
  never reads project `.env` files or falls back to API-key authentication when
  explicitly selected; embeddings require an explicit existing backend.

- **Skip embeddings on compile** — `compile({ embeddings: false })` runs page generation, links and the lexical index without any embedding-provider call or pending-embedding retry, for an SDK host that maintains its own semantic index. Omitting it is unchanged.

  The flag closes a gap that is provider-specific. With `anthropic` or `claude-agent` a caller can already opt out by not setting `VOYAGE_API_KEY`, but the `openai` embedding credential falls back to `OPENAI_API_KEY` and `ollama` needs no key at all, so those callers had no way to compile without embedding except to break chat.

  Contributed by **@TigerOfCountryYao** (#169).

- **Caller system policy on compile** — `compile({ systemPolicy })` appends deployment-specific editorial or publication guidance to the built-in compile prompts, for SDK hosts that need it without forking the prompts. It is additive rather than a replacement, sits before the source material, and blank or omitted leaves the prompt byte-identical.

  It is advisory rather than enforceable: a policy makes a model more likely to follow a rule, and nothing downstream verifies that it did. Anything that must hold belongs in a lint rule or a trust gate.

  The policy is a prompt modifier, so changing or clearing it regenerates the pages compiled under the previous one, and replaces a pending review candidate produced under it. Each page records the policy's **digest**, never its text, since the modifier set travels into `state.json`, page frontmatter and the JSON export. `PROMPT_VERSION` advances to `v2`.

  Groundwork by **@TigerOfCountryYao** (#170), and see #144 for the request this partly answers.

- **Atlas Cloud provider** — `LLMWIKI_PROVIDER=atlascloud` (aliases `atlas-cloud`, `atlas`) routes chat and tool calls through the [Atlas Cloud](https://www.atlascloud.ai) gateway, which exposes an OpenAI-compatible API across models from several publishers. Authenticate with `ATLASCLOUD_API_KEY` or `ATLAS_CLOUD_API_KEY`; `ATLASCLOUD_BASE_URL` overrides the endpoint.

  Model ids are namespaced by publisher, and `compile` extracts concepts through a tool call, so the default is a model Atlas Cloud lists as supporting tools. Embeddings are not wired up: the provider fails closed rather than inheriting OpenAI's semantics, so route them elsewhere with `LLMWIKI_EMBEDDING_PROVIDER` for semantic search.

  Contributed by **@binyangzhu000-sudo** (#167).

- **Separate embedding provider** — `LLMWIKI_EMBEDDING_PROVIDER` selects the backend that serves embeddings, independently of `LLMWIKI_PROVIDER`. This makes split setups possible, such as Claude Agent SDK for generation with a local vLLM instance serving embeddings over its OpenAI-compatible endpoint. Valid values are `anthropic`, `claude-agent`, `openai`, and `ollama`. `minimax` and `copilot` expose no embeddings API, and naming one now fails with a clear error listing the valid values instead of an opaque failure from the provider's `embed()`. When the variable is set, the provider's own credential is required — `VOYAGE_API_KEY` for `anthropic` and `claude-agent`, `OPENAI_API_KEY` for `openai` — unless `OPENAI_EMBEDDINGS_BASE_URL` points at a self-hosted endpoint, which needs no key. Behaviour is unchanged when the variable is unset.

  Thanks to **@knew-inventai** for the request (#154).

  Changing the embedding backend invalidates the embedding index. It records the provider, model, and endpoint that produced its vectors, so the next `llmwiki compile` re-embeds every page. The model name alone is not enough to tell two backends apart — a local server answering to `text-embedding-3-small` and cloud OpenAI tag a store identically while producing vectors that do not share a space, and nothing downstream would notice. Moving between `anthropic` and `claude-agent` does not rebuild: both embed via Voyage with the same model.

  Set `OPENAI_EMBEDDINGS_API_KEY` to give a separate embeddings endpoint its own credential. Without it the embeddings client reuses `OPENAI_API_KEY`, which sends your cloud OpenAI key to whatever host `OPENAI_EMBEDDINGS_BASE_URL` names; llmwiki now warns when that happens, except on `localhost`. The warning redacts any credential carried in the endpoint URL itself, and the endpoint is hashed rather than stored verbatim in `.llmwiki/embeddings.json`.

  An index written before llmwiki recorded the endpoint carries only its model name. It is preserved while you run without `LLMWIKI_EMBEDDING_PROVIDER` or an endpoint override, so upgrading does not re-embed an existing project; under either override the model name cannot establish where the vectors came from, so the next compile rebuilds the index once and records the full configuration from then on.

- **`llmwiki rm <source>`** — Deletes a source and the concept pages derived exclusively from it, leaving pages another source also contributed to untouched. There is no confirmation flag; preview first with `--dry-run`, which takes no lock and changes nothing. `rm` refuses cleanly if another llmwiki process holds the project lock, and journals page deletes so a crash mid-removal recovers on the next `rm` or `compile` (#60).

  The plan is computed before the lock is taken, so `rm` recomputes which pages the source owns from fresh state under the lock and refuses the whole removal if anything moved in between — a page became shared, became exclusive, moved to another source, or was added. Nothing is deleted on a refusal; re-running plans against current state. `llmwiki watch` recompiles on any change under `sources/`, so this window is an ordinary workflow rather than a rare schedule.

  The source file is deleted before the pages, so a failed page batch leaves the file gone and its state entry behind. Re-running `rm` with the same name recognizes that pairing as an interrupted removal and finishes the job, rather than reporting "no source matches" while the pages are still on disk. A name occupied by something that is not a valid source — a symlink, a directory — is not treated as an interrupted removal.

  A kept page's body still cites the removed source, which `llmwiki lint` reports as a `broken-citation` error. `rm` warns whenever it keeps a page so the lint failure is not a surprise; it does not edit the citations.

  `rm` is now a reserved core CLI verb, alongside llmwiki's other top-level commands. A profile that declares a workflow keyed `rm` now fails validation at load instead of installing; rename the workflow to use that profile.
- **Optional `## Sources` section** — `LLMWIKI_SOURCES_SECTION=off`, or `--no-sources-section` on `llmwiki compile`, stops page generation from asking the model for a trailing `## Sources` section. Unset preserves the prompt byte-for-byte.

  This is for projects that render source attribution themselves. A page already carries its provenance twice — the `sources:` frontmatter, which the compiler builds from the source files it actually read rather than from anything the model writes, and the inline `^[file.md:1-5]` citation markers — so a consumer that displays either one shows the same list a third time in the prose. Nothing downstream reads the section: it is a prompt instruction only, and no linter, exporter, or citation rule parses it.

  Suppressing the request avoids matching a localized heading downstream: under `--lang` the model may translate `## Sources` along with the page. This changes the prompt instruction; it does not enforce the absence of a heading in model output.

  Setting or clearing this preference regenerates affected pages through the existing prompt-modifier fingerprint. Page provenance records `sourcesSection=off` when disabled. `PROMPT_VERSION` advances to `v3` to identify the implementation with a conditional Sources instruction; the default prompt text is unchanged.

### Fixed

- **A shared page kept by `llmwiki rm` could never be rebuilt** — `rm` records each kept slug in `state.frozenSlugs`, the same marker compile sets when it notices a deleted source, and that marker was terminal: `mergeExtractions` skipped a frozen slug outright and nothing removed a slug from the set. The page kept the removed source's prose and its citations permanently, `llmwiki lint` reported `broken-citation` at error severity on a page no command could repair, and deleting the page to force a rebuild lost it for good.

  A slug frozen because the current run's extraction failed is still skipped and preserved. A slug carried in persisted state is now a reconciliation marker instead: the page is rebuilt from whatever owners survive, with the removed source's contribution dropped, and a page no live source owns is orphaned rather than held. Fixes #194.

  Contributed by **@TigerOfCountryYao** (#171).

- **Interlink resolution corrupted prose containing `$` sequences** — when compile linked a page, it spliced the rewritten body back in with a string replacement, and `String.replace` interprets `$&`, `` $` ``, `$'` and `$$` there. A page reading `The PID is $$` lost a `$`; one containing a backtick-dollar had its own frontmatter spliced into the middle of the sentence; `$&` duplicated the body. Shell, sed, awk and Makefile pages carry those sequences as ordinary prose. The rewritten body is now inserted verbatim.

- **Changing the output language left existing pages untouched** — `llmwiki compile --lang Japanese` over an already-compiled project reported "Nothing to compile" and every page kept its previous language, because change detection classified a source by the SHA-256 of its bytes alone and a prompt modifier is not part of the source. The selected modifiers are now recorded in `.llmwiki/state.json`, and flipping one invalidates the pages it would have changed. Setting `LLMWIKI_OUTPUT_LANG` has the same effect as the flag.

  Pages also carry a `promptModifiers` frontmatter entry naming the modifiers active when they were generated, surfaced per page in the JSON export. `promptVersion` names the prompt implementation and is identical whether or not a modifier was selected, so it could not tell two such pages apart.

  A project that never set a modifier pays nothing on upgrade: its first compile records "none selected" and finds no difference. A project already running with `--lang` when it upgrades recompiles once, because a state file predating this cannot establish what its pages were generated under.
- **Wikilinks naming an existing page too briefly never resolved** — page generation writes a concept's short canonical name while the page it means carries a longer descriptive title, so `[[Argo CD]]` sat broken next to `argo-cd-image-update-ownership-model`. Extraction chooses page titles and generation chooses link text, independently and in that order, and nothing reconciled the two. Compile now runs a repair pass after interlink resolution that repoints a link when its slug prefixes exactly one page: `[[Argo CD]]` becomes `[[argo-cd-image-update-ownership-model|Argo CD]]`.

  Only the link target is rewritten; visible labels, code examples, frontmatter, and literal dollar sequences are preserved. A slug prefixing two live or pending pages is left alone, as is one prefixing none. Pending-only matches wait for approval, which retries repairs. Reads use compile's confined reader, dropping escaping paths and special files before their bytes can enter a write.

  Measured across five compiles of a mixed corpus (two PDFs plus five prose documents), this repaired 21.3% of broken wikilinks on a GPT-5-class model and 16.7% on `gpt-4o-mini`, with no page's prose changed.

- **Reasoning models could not be used at all** — the OpenAI provider hard-coded `max_tokens` on all three completion paths, and the o-series and GPT-5 families reject it: `Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.` The failure came back on the first extraction request, before any page was written, so those models were unusable rather than degraded. The field is now selected from the model id, with `LLMWIKI_OPENAI_TOKEN_PARAM` to force it for gateways that serve a reasoning model under a private id. The SDK has carried `max_tokens` as deprecated in favour of `max_completion_tokens` since 6.x.

  GPT-5.6 models default to `reasoning_effort: none` for Chat Completions tool compatibility. Older families keep their server default because they do not all accept `none`. `LLMWIKI_OPENAI_REASONING_EFFORT` overrides the effort with any of `none`, `minimal`, `low`, `medium`, `high`, or `xhigh`; the chosen model must support that value. These options apply to the shared OpenAI-compatible request paths, including completion, streaming, and tool calls.

  The default is deliberately not applied to the o-series: it accepts a tool-carrying request with the field absent, and rejects some of the values above, so guessing on its behalf would turn a working request into a 400. Set the variable to opt it in.

  An unrecognised value for either variable fails on the first request attempt with the accepted values named, before network access and without retry backoff. Models outside the detected reasoning families retain their previous request shape.

- **Windows: profile path validation rejected every declared directory** — on win32, `llmwiki template init` failed for every template with `entity directory must be under 'wiki/'`, any profile declaring a workflow `projectionFile` failed to load, and an entity directory declared as `wiki/` was wrongly accepted despite containing every reserved subtree — on win32 it was the only entity directory that loaded at all. Declared directories canonicalize to `/`-joined repo-relative paths, but the containment check built its prefix with the platform separator (`\` on Windows), so no nested path ever matched. The lexical profile-path checks now compare POSIX paths directly; native path confinement is unchanged. Reported and diagnosed by @squ1ddy (#163).

- **Windows: broken links in the generated wiki index** — the same separator bug on the output side. Entity-page links in `wiki/index.md` are built from `path.relative`, which emits `\` on win32, so a NESTED entity directory produced the unusable link `research\papers/foo.md`. Link targets are now normalized to POSIX. Single-level directories were unaffected, which is why this went unnoticed (#163).

- **Windows: native separators in public problem paths** — the same separator bug one layer further out, on the reported-problem surface. `EntityProblemView.path` is documented as project-relative portable content, but both producers returned `path.relative` output raw, so on win32 `llmwiki status`, the viewer, context packs, and the JSON export reported `wiki\notes\untitled.md` where the contract promises `wiki/notes/untitled.md`. Both now normalize to POSIX. The regression gate was widened to match: instead of naming the two symbols the first fix touched, it now requires every `path.relative` in the lexical profile layer to be routed through `toPosixPath` (#163).

- **`npm test` could not run on Windows at all** — vitest's global setup shelled out to `npx`, which is `npx.cmd` there and has not been resolvable by `child_process` without `shell: true` since the Node 22 hardening for CVE-2024-27980. The setup threw, collection aborted, and vitest reported the unrelated "No test files found". It now invokes the build directly with the running Node binary, needing no shell on any platform.

- **Embedding store dimensions after a full rebuild** — when the embedding model changed, the rebuilt store carried the previous vector dimension forward, so switching to a provider whose vectors have a different dimension failed validation on every subsequent compile and never recovered. The rebuilt store now takes its dimension from the newly written vectors.

- **A rebuilt-but-empty embedding index broke every query** — a rebuild with nothing eligible to embed persisted a store declaring `dimensions: 0`, and each later query asserted its query vector against that zero and threw. No compile rewrote the store, so it never recovered. A non-positive stored dimension is now treated as unknown, and a read with no candidates returns before embedding the query at all — which also drops a provider round-trip that could only be scored against an empty pool.

- **`OPENAI_EMBEDDINGS_API_KEY` was accepted at startup and then ignored** — the embeddings client was built only when `OPENAI_EMBEDDINGS_BASE_URL` was also set, so a configuration supplying just the dedicated key passed validation and then authenticated with the chat client's placeholder credential, failing later as a 401. The dedicated client is now built whenever either the endpoint or the key is configured.

- **A misconfigured `LLMWIKI_EMBEDDING_PROVIDER` failed late and inconsistently** — validation ran inside the embedding call, so the same typo made `llmwiki query` exit 1, made context retrieval degrade, and made compile warn, retry, and eventually quarantine the affected pages. An unusable name also fell through to the default model and was reported as "the index was built with a different model", which described the wrong problem. The provider guard now checks it at startup, before any work begins, alongside the chat provider's credentials.

## [1.1.0] - 2026-07-15

Adds a security-first template distribution ecosystem — publishers sign and distribute profile templates offline, and consumers discover, install, update, and verify them through explicitly trusted taps — plus a guided path for authoring a first profile and the `llmwiki status` command. Every addition is opt-in; projects that do not use templates, taps, or profiles are unaffected.

### Added

- **Guided profile authoring** — `llmwiki profile init <profile-id> --entity <type>` scaffolds the smallest useful editable profile and a typed page. It validates before writing, serializes concurrent project mutations, and refuses to reinterpret an existing profile or typed corpus. There is no force mode, and a failed scaffold cleans up only the directories it created. A new "Build your first profile" guide and an interactive profile explorer teach the workflow end to end.
- **Template lifecycle and signing foundations** — template status and read-only update planning with exact historical release resolution, local-drift detection, profile-identity protection, and compatibility audits across pages, artifacts, review history, and workflow state. Update plans are advisory and re-verified under lock. Ed25519 signing and provenance underpin the distribution surfaces below.
- **Signed template taps and remote discovery** — configure explicitly trusted template taps, refresh signed catalogs, and search, inspect, and verify signed package evidence without installing or changing a profile. The tap layer is read-only and network-facing, with exact-origin fetch confinement, continuity state, and cache re-verification.
- **Secure remote install and update** — install, inspect, and update signed templates discovered through taps. Packages resolve from cryptographically verified tap evidence; identity and revocation are rechecked under lock before any mutation; non-interactive installs require explicit consent; and updates refuse incompatible corpus changes, local profile drift, pending review candidates, and active workflow runs.
- **Template publisher workflow** — `llmwiki template publish init | add | build | rotate | revoke` builds signed, verifiable, offline distributions. Private keys are exclusively created, stored `0600`, read no-follow, and never leave the workspace or appear in the manifest. `build` verifies the whole distribution as a consumer would before publishing and commits the sequence last, so a crash leaves the workspace at its prior sequence. `--refresh` renews an expiring index under a fresh lifetime, and a key rotation re-signs every package while content-addressed filenames never change. The output directory must live outside the workspace and be empty or a prior distribution of the same tap.
- **Offline publisher verification** — `llmwiki template publish verify <directory>` verifies a signed distribution using the production tap-index and package parsers and Ed25519 verification with an independently selected tap key.
- **`llmwiki status` command** — a readable snapshot of page and source counts, last compile time, stale and orphaned pages, pending changes, the review queue, active profile, and state-file health, with a next-command hint on each problem line. The status snapshot was previously reachable only over MCP (`wiki_status`) and the SDK (`status()`).

## [1.0.0] - 2026-07-10

Introduces Configurable Lifecycle Profiles (CLP): declarative, fail-closed domain packs that turn llmwiki from a fixed two-directory compiler into a reusable substrate for typed entities, relations, lifecycle gates, workflows, artifacts, connectors, and installable templates. Projects without a profile retain the pre-CLP default behavior byte-for-byte across the guarded surfaces.

### Added

- **Configurable Lifecycle Profiles** — `.llmwiki/profile.json` can declare typed entity directories, field contracts, retrieval policy, relation types, lifecycle state machines, transition evidence, content tiers, workflows, actions, artifact types, and connector bindings. The same validated profile drives CLI, SDK, MCP, status, lint, context, viewer, and export behavior without domain-specific branches in core.
- **Typed relations and lifecycle gates** — append-only typed relations, endpoint validation, standing drift checks, relation-count preconditions, evidence requirements, and artifact-reference requirements are enforced on every state-entry write surface and surfaced again by read-side health checks.
- **Workflow harness and actions** — declared workflows run through start, advance, status, submit, gate approval, fail, resume, cancel, adapt, event history, and derived projections. Page, relation, lifecycle-transition, and artifact outputs share the same trust and typed-validation floors.
- **First-class artifacts** — profile-declared JSON and text artifacts are confined, size-capped, schema-validated, hash-pinned, journaled, and referenceable from typed fields. CLI and SDK writes require trusted authority; MCP verification exposes health and manifest metadata without artifact bodies.
- **First-party connector substrate** — compiled-in connectors stage typed review candidates through a hardened network boundary with host allowlists, DNS/IP confinement, redirect and decompression limits, content fencing, host-computed provenance, idempotency, rate limits, and review-time body-hash pinning. The AutoSci template ships with the Crossref DOI connector.
- **Profile-aware OKF exchange** — OKF export carries profile and relation data, while import routes typed pages and relations through the profile-aware planner instead of bypassing field, lifecycle, trust, or artifact gates.
- **Profile templates** — `llmwiki template list|inspect|init` installs validated declarative packages without adding template resolution to the profile loader. `autosci` and `newsroom` ship as built-in examples; local template files use the same fail-closed validator. Template locks are advisory provenance only and never grant authority.
- **AutoSci and Newsroom packs** — AutoSci provides a practical research workflow with 12 entity types, 12 relations, five workflows, seven artifact types, and Crossref import. Newsroom provides a deliberately dissimilar editorial workflow that demonstrates the same substrate outside research.
- **Richer eval diagnostics** — eval reports now include a per-page health distribution for locating the weakest pages and graph-health metrics for connectivity, isolation, and relation structure.
- **Batch embeddings** — page and chunk embeddings use provider-native batches with bounded sub-batches, integrity checks, transient retry and sequential fallback behavior, provider-specific document/query intent, and optional strict failure handling through `LLMWIKI_EMBED_STRICT`. `LLMWIKI_EMBED_BATCH_SIZE` controls batch size within provider caps.
- **Parallel compilation** — concept extraction and page generation share a configurable concurrency cap. Use `--concurrency <n>` or `LLMWIKI_COMPILE_CONCURRENCY`; the CLI, refresh/watch/quickstart paths, and SDK compile options use the same bounded setting.
- **Verbose command diagnostics** — `--verbose` and `LLMWIKI_VERBOSE` expose per-step detail for compile, refresh, ingest, query, context, quickstart, import, and export while preserving JSON stdout purity and quiet-mode precedence.
- **Crash-visible compile recovery** — generated page mutations are journaled and applied as bounded batches. Incomplete compiles surface across status, lint, viewer, export, context, and SDK reads, and `llmwiki recover` can restore the recorded pre-state without rerunning compilation.
- **`llmwiki state reset`** — a recovery command for a `.llmwiki/state.json` written by a newer llmwiki version. It backs the file up to `state.json.bak` and removes it so the next compile starts fresh. It refuses by default and prints what it will do; pass `--yes` to apply. The reset works even on an unreadable too-new or corrupt state file.
- **Typed-page semantic search** — typed entity pages (e.g. `papers/my-paper`) are now embedded under their qualified `<entityType>/<slug>` id and participate in `query`, MCP/SDK search, and agent context packs alongside concepts and queries. A concept `foo` and an entity page `papers/foo` no longer share an embedding key and can no longer collide.
- **`retrieval.includeInSearch` / `retrieval.includeInContext` enforcement** — an entity type that opts out of both flags is never sent to the embedding provider and never appears in semantic search results. This acts as a per-type privacy and cost control: pages whose type declares `retrieval.includeInSearch: false` are excluded from the embedding index, and pages whose type declares `retrieval.includeInContext: false` are excluded from agent context packs entirely.

### Changed

- Compile now confines the wiki files it reads back into LLM prompts and page bodies. Wiki content must resolve UNDER the project root: a wiki file (`wiki/index.md`, `wiki/concepts/<slug>.md`, `wiki/queries/<slug>.md`) that is a symlink whose target escapes the project root is unsupported. It is dropped — never read, never sent to an LLM provider, never re-emitted into a written page — its escaping path is named in a prominent warning, and the read proceeds as if the file were absent (extraction uses an empty index; seed/resolution/index generation/MOC skip the page). An escaping-symlink wiki file is never silently followed; remove or retarget the symlink so its content lives under the project root to compile that file.
- llmwiki now fails closed when `.llmwiki/state.json` was written by a newer llmwiki version: instead of risking a misread or overwrite of a forward-incompatible layout, commands report a clear error. Use `llmwiki state reset --yes` to back up and reset the file, or upgrade llmwiki to read the project as-is.
- The embedding index format advances from v2 to v3, adding the qualified-key layout required for typed-page embeddings. The upgrade runs automatically on the next `compile` (or any embedding-writing command). Until the upgrade runs, semantic search reports an "embedding index outdated — run compile" notice while lexical search continues to work unchanged.
- Failed or interrupted embedding refreshes now persist a bounded per-page retry list that drains on subsequent compile, review-approval, and OKF-refresh paths. Pending or unreadable refresh state is surfaced by status and lint instead of being silently dropped.
- Eval health scoring now uses the canonical lint rule set. Stale pages therefore reduce `health.score` when freshness data is available; projects that gate on `health_score` may observe a lower score until stale pages are refreshed.
- Production discovery now lists only connectors explicitly marked as template-installable; the internal offline fixture connector remains available to substrate tests but is not presented as a user-facing integration.
- Parser, sanitizer, MCP, viewer, and test-tool dependencies were updated to patched releases; the release dependency audit reports zero known vulnerabilities.

### Fixed

- **Ollama structured tool calls** — Ollama now uses its native `POST /api/chat` JSON-schema format for concept extraction and other structured calls instead of the OpenAI-compatible tool-call path that could double-encode arrays and silently produce no pages. Reverse-proxy path prefixes, timeout handling, invalid hosts, HTTP failures, and empty responses are handled explicitly; defensive concept parsing also accepts string-encoded arrays.
- **Bare-number citations** — compile repairs unambiguous in-range markers such as `^[81]` to include their source filename and drops ambiguous or hallucinated bare line numbers before writing a page, preventing broken `Source not found: 81` callouts.

### Security

- Profile loading, connector ingestion, artifact storage, workflow outputs, typed OKF import, event journals, and template installation fail closed on malformed, unreadable, escaping, or unverifiable state.
- Connector-fetched and non-built-in template content is treated as untrusted data. Connector output is staged, fenced on agent-facing surfaces, and cannot become live without review and a hash pinned to the exact reviewed body.
- The default profile remains the implicit no-file behavior. Templates are install-time materialization only; advisory template metadata cannot skip profile validation or elevate write authority.
- npm releases use GitHub OIDC Trusted Publishing, check out an explicit public commit, verify version and documentation consistency, refuse existing versions, run build/test/package gates, and confirm the published package's `gitHead` without a long-lived npm token.

### Contributors

Thanks to **@dohu012** for contributing the per-page health distribution and graph-health additions to the eval harness in PRs #96 and #140, and to **@JulianKominovic** for the Ollama native structured-tool-call fix in PR #145.

## [0.11.0] - 2026-06-16

Extends Open Knowledge Format support beyond the CLI: in-process SDK and MCP access to the OKF round-trip, and faithful reconstruction of an imported foreign bundle's original nested paths on re-export.

### Added

- **OKF SDK access** — `createWiki().exportOkf({ out? })` and `importOkf(dir, { dryRun?, trusted? })` run the OKF export/import round-trip in-process and return structured reports, with warnings and skips surfaced as data rather than console output. `OkfExportReport` and `OkfImportReport` are exported from the package types.
- **OKF MCP tools** — `llmwiki serve` now registers `export_okf` and a staging-only `import_okf`, bringing the server to 11 tools. `import_okf` previews a bundle with `dryRun` or stages it as review candidates; it exposes no trusted live-write path to agents, and its bundle path is confined under the project root.
- **Nested-path reconstruction on OKF re-export** — imported foreign OKF pages re-export at their original bundle-relative path (for example `tables/customers.md`) instead of `concepts/<slug>.md`, and native-to-foreign links round-trip. Paths that are unsafe, URL-unsafe, non-`.md`, reserved, escaping, or contested fall back to the slug path with a warning.

### Changed

- OKF link reversal now restores `[[wikilinks]]` from any bundle-relative `.md` link that resolves to a known imported page, not only `concepts/` and `queries/` slug links.
- OKF export refuses dangerous output targets — the filesystem root, the project root, directories inside `.git`, and non-empty directories that are not already OKF bundles — before writing, and wholesale-clears a recognized prior bundle while refusing any nested `.git`. All bundle writes are realpath-confined to the output directory.

### Contributors

No external contributors in this release.

## [0.10.0] - 2026-06-14

Adds a review-policy gate for generated knowledge, a full Open Knowledge Format (OKF) export/import round-trip, and a Mintlify documentation site.

### Added

- **Review policy** — `.llmwiki/config.json` can now hold risky generated pages for review during normal `compile` and `refresh --stale` runs. Policies can hold low-confidence, contradicted, schema-violating, provenance-violating, or all pages. Held candidates record structured reasons, and `review list` / `review show` surface those reasons for reviewers.
- **Open Knowledge Format export** — `llmwiki export --target okf [--out <dir>]` writes an OKF-style bundle with `index.md`, per-page `concepts/` and `queries/` docs, copied cited references, and a date-grouped `log.md`. OKF export is opt-in because it writes a directory bundle rather than a single file.
- **Open Knowledge Format import** — `llmwiki import --okf <dir> [--dry-run] [--trusted]` reads OKF bundles. The default path stages imported pages as review candidates; `--dry-run` previews the plan without writes; `--trusted` writes valid pages directly into `wiki/` for bundles you already trust.
- **OKF re-export honesty** — imported foreign OKF pages preserve raw foreign `type` values and producer-specific frontmatter while refreshing llmwiki's own `x-llmwiki` metadata. Re-export derives standard fields such as title, description, tags, and timestamp from the current page so local edits are reflected.
- **Mintlify documentation site** — product documentation now lives under `docs/`, with dedicated pages for getting started, CLI commands, core concepts, configuration, guides, and troubleshooting.

### Changed

- OKF import marks imported pages with durable imported provenance, including an `okf:<bundle>` source token, original OKF path, and original OKF frontmatter snapshot.
- The review queue now supports imported candidates in addition to forced and policy-held candidates.

### Fixed

- The committed `node_modules` symlink was removed from the repository, so fresh clones and worktrees can use a normal `npm ci` install without inheriting a missing parent-level dependency tree.

### Contributors

No external contributors in this release.

## [0.9.0] - 2026-06-08

Adds an end-to-end source-freshness loop — detect stale pages, surface them everywhere, and repair them with a targeted recompile — plus an in-process SDK with source-backed write APIs, a JSON export bridge contract for downstream importers, richer eval metrics, rule-candidate extraction, and a local-login Claude Agent provider.

### Added

- **Source freshness** — `llmwiki lint` flags pages whose sources changed (`stale`) or were all deleted (`orphaned`) since the last compile, computed on demand from `.llmwiki/state.json` and the current `sources/`. Freshness is surfaced across MCP (`wiki_status` stale/orphaned lists and a `stateStatus` field, plus `get_context_pack`), context packs (per-page `freshnessStatus`/`contradicted`/`archived` and a `stale-page` warning), the local viewer (STALE/ORPHANED/CONTRADICTED/ARCHIVED badges, a per-axis filter, health-pane counts, and a corrupt-state banner), the JSON export, and `llmwiki next`.
- **`llmwiki refresh --stale [--dry-run]`** — a targeted recompile that repairs stale/orphaned pages by recompiling their changed owning sources and cleaning up deleted owners, while deliberately skipping unrelated new sources. `--dry-run` previews the plan with no LLM calls and no writes; cleanup-only refreshes require no API key.
- **JSON export bridge contract** — `llmwiki export --target json --project-id <id>` adds per-page `path`, `kind`, advisory confidence/provenance, flattened citations, aliases, and freshness so downstream importers (e.g. [`@atomicmemory/llmwiki`](https://github.com/atomicstrata/atomicmemory/tree/main/packages/llmwiki)) can ingest pages as durable memory records.
- **Eval over MCP** — a `run_eval` MCP tool (the fast suite needs no API key; the full suite LLM-judges a sample of citations), plus read-only `llmwiki://eval/report` and `llmwiki://eval/history` resources.
- **Eval source-utilization metrics** — source-utilization and citation-depth dimensions, surfaced source warnings, a frame-safe report, and a `source_warnings_max` CI gate.
- **Rule-candidate extraction** — extract reusable rule candidates from sources with review/approve and a JSON export pipeline.
- **In-process SDK** — `createWiki()` exposes the compiler in-process, with source-backed write APIs (`writeStatus`, `listSources`/`getSource`/`deleteSource`) for programmatic callers.
- **Claude Agent SDK provider** — a provider that authenticates through a local Claude Code login and uses bundled plan tokens, so no separate API key is required.
- **Alias-aware wikilinks** — the viewer resolves a `[[term]]` link to any page that declares `term` in its `aliases` frontmatter, not just an exact slug match.
- **Append-only activity journal** — an append-only `log.md` records ingest, compile, review, and export activity.

### Changed

- Upgraded core dependencies — zod 3 → 4, openai 4 → 6, and `@anthropic-ai/sdk` 0.39 → 0.101 — and bumped the default model to `claude-sonnet-4-6` (the previous default was deprecated).

### Fixed

- Three read-only paths (`wiki_status`, the `llmwiki://state` MCP resource, and the viewer startup snapshot) no longer write a `.bak` file when `.llmwiki/state.json` is corrupt; corrupt and missing state are now surfaced explicitly instead of being swallowed.
- `wiki_status` derives pending source changes from the freshness snapshot instead of running a redundant second source-hash pass.

### Contributors

Thanks to **@alvins82** for the Claude Agent SDK provider (#81) and the append-only activity journal (#85), **@dohu012** for source-utilization and citation-depth eval metrics (#86), and **@joshuaknipe** for the `run_eval` MCP tool and eval resources (#74).

## [0.8.0] - 2026-05-26

Adds guided project next steps, one-command quickstart, agent-ready context graph packs, a viewer graph route, and the first eval harness for measuring wiki quality over time.

### Added

- **`llmwiki next`** — inspects the current project and recommends the next useful command. Human output is concise; `--json` emits a stable envelope for agents.
- **`llmwiki quickstart <source>`** — ingests one source, compiles the wiki, and opens the local viewer when pages are ready. Supports `--review`, `--no-open`, `--provider`, `--lang`, and `--json`.
- **`llmwiki context "<prompt>"`** — builds an agent-ready evidence pack with primary pages, semantic chunks when available, graph neighbors, citations, gaps, warnings, and suggested actions. `--include-sources` can add path-confined source windows.
- **MCP `get_context_pack`** — exposes the same v1 context-pack envelope over MCP. It packages evidence for agents; `query_wiki` remains the answer-generation tool.
- **Viewer graph route** — the local web viewer now includes a force-directed graph at `#/graph`, plus navigation polish so graph/page/sidebar state stays in sync.
- **`llmwiki eval`** — measures wiki health score, citation coverage, citation precision, corpus stats, regression deltas, and optional LLM-as-judge citation support. Includes `eval report`, `eval history`, `eval judgements`, and `eval cache` subcommands.
- **Eval thresholds** — `.llmwiki/eval/thresholds.yaml` can gate health, citation coverage, citation precision, and full-suite citation support scores in CI.

### Fixed

- **Pipe-alias wikilinks** — `[[slug|Display Text]]` is now detected correctly by lint and viewer link tooling.
- **Source-path confinement in eval** — citation-support judging resolves source paths through a shared confinement helper, including encoded traversal edge cases.
- **Eval cache invalidation** — citation judgements include judge configuration in the cache key, so changing model/provider settings re-judges affected claims instead of reusing stale scores.
- **Sample validation in eval** — invalid `--sample` values fail loudly instead of falling through to surprising sampling behavior.
- **Contributor docs** — upstream remote setup now points at the current `atomicstrata` GitHub org.

### Changed

- **Fallow upgraded to 2.82.0** with follow-on code-health cleanup across CLI, viewer, adapters, watch, and tests. The CI action is pinned to the matching signed release so binary verification uses embedded platform digests rather than unauthenticated GitHub API lookups.

### Test infrastructure

- Hardened the basename-collision CLI tests with explicit timeouts.
- Hardened local Vitest timeouts for subprocess-heavy integration tests.
- Changed the npm publish preflight to run release-doc checks, build, and a dry-run package check; the full test suite remains enforced by CI.
- Added coverage for quickstart/next JSON envelopes, context packs, MCP context packs, graph rendering, eval reports/history/cache/thresholds, and release-doc checks.

### Contributors

Thanks to **@joshuaknipe** for a major release's worth of contributions: pipe-alias wikilink fixes (#61), upstream docs cleanup (#62), the viewer graph route (#63), and the eval harness with health scoring, citation quality, and corpus stats (#67).

## [0.7.0] - 2026-05-18

Adds the first local web viewer for compiled wikis, a GitHub Copilot provider, and a persisted lint summary that lets the viewer report wiki health without re-running lint on every page load.

### Added

- **`llmwiki view`** — starts a local read-only web viewer for the current project. The viewer includes a sidebar grouped by concepts and saved queries, a dashboard home, markdown rendering, wikilinks, title/body search, page metadata, health counts, and provenance/citation support rails.
- **Citation chips in the viewer** — paragraph citations and claim-level source ranges render as visible chips. On loopback binds, chips can include local editor links for source-line context; LAN binds omit filesystem paths and editor links.
- **Secure-by-default local server** — `view` binds to `127.0.0.1` by default, uses an OS-assigned port unless `--port` is provided, and requires `--host <host>` and `--allow-lan` together before binding beyond loopback. The server applies pinned CSP / CORP / nosniff / referrer headers, Host / Origin / Sec-Fetch checks, and path confinement for all served files.
- **Viewer health payload** — `/api/health` exposes cheap project counts, pending review count parity with MCP `wiki_status`, and the latest cached lint summary when available.
- **GitHub Copilot provider** — `LLMWIKI_PROVIDER=copilot` uses the GitHub Copilot API with `GITHUB_TOKEN=$(gh auth token)` from an OAuth token that has the `copilot` scope. Copilot supports chat/tool calls but does not expose embeddings, so embedding-dependent semantic search should use another provider.

### Changed

- **`llmwiki lint` now writes `.llmwiki/last-lint.json`** after each completed lint run so the viewer can show a recent lint summary without running lint on every page load.
- **Shared wiki page collection** — export and viewer collection now share the lower-level wiki collector while preserving each surface's own filtering and payload shape.

### Test infrastructure

- Added subprocess, path-safety, sanitizer, accessibility, JS DOM, pack-asset, and server-security coverage for the viewer. Tests grew from 632 to 850 in this release.

### Contributors

Thanks to **@cadamsdev** for contributing the GitHub Copilot provider in PR #55.

## [0.6.0] - 2026-05-02

Adds session-history ingest (Claude / Codex / Cursor exports), configurable output language, and a defensive cap that prevents `compile` from crashing on popular concepts. Closes a batch of CJK / collision / silent-loss bugs in the ingest path. Tightens `compile --review` so candidates carry both schema AND provenance lint findings before approval. Extracts a shared `ProvenanceMetadata` shape and removes an unreliable LLM extraction-time estimate in favour of body-derived counts.

### Added

- **`llmwiki ingest-session <path>`** — imports AI coding-session exports as wiki sources. Auto-detects three formats: Claude (`.jsonl`), Codex (`.json`), Cursor (`.json`, both `tabs` and flat schemas). Single file or whole directory. Each session lands in `sources/<slug>.md` with frontmatter recording the adapter, source path, ingest timestamp, and (where available) session start/end times. Adapter validation requires ≥ 1 user-or-assistant turn — recognised-but-empty exports fail loudly instead of producing a content-free page.
- **`LLMWIKI_OUTPUT_LANG` env var + `--lang <code>` CLI flag** on `compile` and `query`. When set, every prompt builder (extraction, page generation, seed page, query answer) appends `Write the output in <lang>.` to the system prompt. Unset preserves current behaviour byte-for-byte. Useful for `--lang Chinese`, `--lang Japanese`, etc.
- **`compile --review` provenance lint** — review candidates now carry both `schemaViolations` and `provenanceViolations` (malformed claim citations, broken-source / out-of-bounds line spans). `review show` prints both blocks. Reviewers see citation issues before approving a page rather than discovering them on a later compile.
- **`npm run fallow:ci`** — contributor script that runs `fallow` with the same `--changed-since <PR-base-sha>` scoping the GitHub Action uses, so most CI fallow findings surface locally before pushing. Documented in CONTRIBUTING.md (including the fork-workflow `upstream/main` resolution and the platform-binary parity caveat).

### Fixed

- **Non-ASCII filename ingest** (#35) — `slugify` previously used `\w` without the `/u` flag, so titles like `测试文档` collapsed to the empty string and `ingest` wrote `sources/.md` (a dotfile that subsequent CJK ingests would overwrite). `slugify` now uses Unicode property escapes (`\p{L}`, `\p{N}`); pure-emoji titles that still strip to `""` fail with an actionable error rather than writing a dotfile.
- **Same-basename source collision** (#36) — two distinct sources slugifying to the same name (e.g. `a/notes.md` and `b/notes.md`) used to silently overwrite. `saveSource` now checks for the collision and falls through to `<slug>-<8-hex-of-source>.md` when the existing file's frontmatter `source` doesn't match. Re-ingesting the same source still overwrites in place — no duplicate accumulation.
- **Compile crash on popular concepts** (#39) — `mergeExtractions` used to concatenate every contributing source's full content into the page-generation prompt. Linear in source count; reliably blew past the LLM provider's context window once many sources discussed the same topic. New defensive cap (`LLMWIKI_PROMPT_BUDGET_CHARS`, default 200,000) gives every contributing source a fair share of the budget when the raw total would overflow, with a clear truncation marker. Typical workloads stay byte-identical.
- **Body-derived `excess-inferred-paragraphs`** — the lint rule used to trust an LLM-estimated `inferredParagraphs` frontmatter field when present, falling back to body counting. The estimate was made before the page even existed and routinely disagreed with what the model actually produced. The rule now unconditionally counts uncited prose paragraphs in the rendered body, with Unicode-aware prose detection (`\p{L}`) so pages produced via `--lang Chinese` etc. are correctly counted. Legacy `inferredParagraphs` frontmatter values are intentionally ignored.

### Changed

- **`ProvenanceMetadata` is now a single shared interface** in `src/utils/types.ts` that both `ExtractedConcept` and `WikiFrontmatter` extend. Drops the duplicate private declaration that had drifted into `src/utils/markdown.ts`. JSON shapes serialised on disk and over the LLM tool boundary are byte-identical to before — pure refactor.
- **`inferredParagraphs` is no longer written to frontmatter or sent to the LLM extractor**. The field has moved entirely to body-derived lint at lint time. Old on-disk pages with the field still parse — the loader just ignores the unrecognised key.
- **`CompileResult.pages` now includes seed-page slugs** alongside concept-page slugs. Seed pages used to land on disk silently and stay absent from the result; downstream consumers (MCP, embeddings, programmatic callers) had no way to discover them without scanning `wiki/`. They're also threaded into `finalizeWiki` so `resolveLinks` and `updateEmbeddings` cover them.
- **Lint helper dedupe** — `checkSchemaCrossLinks` (on-disk walker) now delegates to `checkPageCrossLinks` (per-page) so the `schema-cross-link-minimum` rule lives in exactly one place.

### Test infrastructure

- **`useIngestWorkspaces` and `useAimockLifecycle.findSystemPromptByUserMessage`** composables in `test/fixtures/` consolidate temp-workspace and aimock recording boilerplate that had drifted across multiple integration tests.
- Tests grew from 480 (post-0.5.1) to 632 in this release.

### Contributors

Thanks to **@lllcccwww** for filing four high-quality bug reports back-to-back (#35, #36, #37, #39) — every one had a clear repro and pointed at the offending file:line, which made the fixes obvious. Also thanks to **@babysource** for asking about embedding configuration (#42) and **@ishan5ain** for volunteering to take on the read-only Web UI roadmap item (#38).

## [0.5.1] - 2026-04-27

Patch release fixing a CLI startup crash that broke 0.5.0 for everyone installing via npm.

### Fixed

- **Startup crash on `llmwiki <any-command>`** — 0.5.0 imported `youtube-transcript/dist/youtube-transcript.esm.js` (a deep subpath that worked around a broken `main` entry in v1.3.0). v1.3.1 added a proper `exports` map that no longer exposes that subpath, so any `npm install -g llm-wiki-compiler@0.5.0` produced `ERR_PACKAGE_PATH_NOT_EXPORTED` on first command. Switched to importing from the package root (which the new `exports` map covers) and bumped `youtube-transcript` to `^1.3.1`.

### Contributors

Thanks to **@lllcccwww** for reporting (#33) and **@ishan5ain** for the fix (#34) — both very fast turnarounds.

## [0.5.0] - 2026-04-27

Adds multimodal ingest (images, PDFs, transcripts) and chunk-level semantic retrieval with reranking and a `--debug` view. Also raises the minimum Node version to 24 so the project can use modern test-mocking tooling that depends on Node 24+ APIs.

### Added

- **Multimodal ingest** — `llmwiki ingest` now accepts images (vision via the active LLM provider), PDFs (text + metadata via lazy-loaded `pdf-parse`), and transcripts (`.vtt`, `.srt`, plus content-sniffed `.txt` that requires repeated speaker dialogue or anchored timestamps so plain notes aren't misclassified). Each source records its `sourceType` in frontmatter (`web` | `file` | `image` | `pdf` | `transcript`). YouTube transcript URLs are auto-routed.
- **Chunk-level semantic retrieval** — the embedding store gained an optional v2 `chunks` schema. Pages are split on paragraph + heading boundaries (with size guardrails), embedded individually, and reused across compiles when their content hash hasn't changed. Query routing prefers chunk hits, falls back to page-level retrieval and full-index selection.
- **BM25 reranking** over chunk candidates, blending 0.5x cosine similarity with BM25 score so semantic ranking still matters when the query has no overlapping terms.
- **`llmwiki query --debug`** prints the top chunks (slug, score, snippet) and pages selected, so users can audit retrieval decisions. The MCP `query_wiki` tool accepts a `debug` arg too.
- **Empty-store cold-start** — an empty v1 or v2 store with live wiki pages now triggers a full chunk embedding on next compile (previously, embeddings would only update when an existing slug changed).
- **`@copilotkit/aimock` test infrastructure** with `mockClaudeEnv` / `mockOpenAIEnv` / `useAimockLifecycle` helpers. CLI subprocess tests can now stub LLM endpoints deterministically — closes the recurring "no subprocess test for the compile/query happy path" gap that codex flagged across review-queue, schema-layer, confidence-metadata, and chunked-retrieval.

### Changed

- **Minimum Node version raised from 18 to 24.** `engines.node` is `>=24`, the tsup target is `node24`, and CI runs only on Node 24. Users on older Node should pin to `<0.5.0` until they can upgrade their runtime.
- `pdf-parse` is dynamically imported so the cost of loading pdfjs-dist is paid only when a PDF is actually being ingested.

### Test infrastructure

- New `runCLI` / `expectCLIExit` / `expectCLIFailure` / `formatCLIFailure` helpers in `test/fixtures/run-cli.ts` capture full subprocess diagnostics (code, signal, killed, message, stdout, stderr, args, cwd) on assertion failure — flakes now surface their root cause without rerunning.
- `vitest globalSetup` builds dist once before the suite runs, eliminating the per-test `tsup --clean` race that caused intermittent CI flakes.
- Tests grew from 391 to 477 in this release (and to 519 once export-bundle lands as a follow-up).

## [0.4.0] - 2026-04-25

Adds claim-level source-range provenance, a first-class schema layer for typed page kinds, configurable provider request timeouts, and a slug-based wikilink format that resolves reliably in Obsidian.

### Added

- **Claim-level provenance with source ranges** — citations can now pin specific lines: `^[paper.md:42-58]` (colon form) or `^[paper.md#L42-L58]` (GitHub anchor form). Single-line `^[paper.md:7]` works too, as do mixed multi-source markers like `^[a.md, b.md:1-3]`. The legacy paragraph form `^[paper.md]` continues to work unchanged.
- **`extractClaimCitations(body)`** returns structured `{ raw, spans: [{ file, lines? }] }` records for tooling. **`inspectProvenance(body)`** groups spans by source file (deduped), useful for "this page draws from" UIs.
- **`checkBrokenCitations`** lint rule now flags out-of-bounds spans (e.g. `^[src.md:42-58]` against a 3-line source) with cached per-file line counts so a page with many spans into the same source only reads it once.
- **`checkMalformedClaimCitations`** new lint rule catches malformed entries: non-numeric ranges (`:abc-xyz`), half-baked hash forms (`#X9`), line `0`, and reversed ranges (`5-3`). Semantic invalidity is rejected at parse time so `extractClaimCitations` doesn't return impossible spans.
- **First-class schema layer** for typed page kinds. Projects can declare `.llmwiki/schema.json|yaml|yml` (or `wiki/.schema.yaml|yml`) defining page kinds (`concept`, `entity`, `comparison`, `overview`), per-kind `minWikilinks`, and seed pages.
- **`llmwiki schema init`** writes a starter schema file. **`llmwiki schema show`** prints the resolved schema and its source path.
- **`schema-cross-link-minimum`** lint rule enforces per-kind link expectations.
- **Schema-driven seed pages** are generated during compile and run on the early-return path too, so adding a seed-page entry triggers its creation on the next `compile` even when no source files changed.
- **Review-mode schema violations** — `compile --review` runs in-memory schema lint per candidate and stamps any violations onto the candidate JSON. `review show <id>` prints a "Schema violations" block when present.
- **Configurable provider request timeouts** — `LLMWIKI_REQUEST_TIMEOUT_MS` (provider-agnostic) and `OLLAMA_TIMEOUT_MS` (Ollama-specific) override the per-request timeout. Defaults: 10 minutes for OpenAI (matches the SDK), 30 minutes for Ollama (better suited to local models).
- **Slug-based wikilinks** — index, MOC, and the in-body wikilink resolver now emit `[[slug|Title]]` so Obsidian targets the file directly regardless of whether the slug differs from the display title.
- **Test infrastructure for subprocess CLI tests** — `runCLI`/`expectCLIExit`/`expectCLIFailure`/`formatCLIFailure` helpers in `test/fixtures/run-cli.ts` capture full subprocess diagnostics (code, signal, killed, message, stdout, stderr, args, cwd) so flakes surface their root cause without rerunning. dist/ is built once via `vitest globalSetup` so parallel workers don't race on `tsup --clean`.

### Changed

- `extractCitations(body)` continues to return a flat filename list for backward compatibility, but is now backed by `extractClaimCitations` and strips span suffixes when collecting filenames.
- `WikiFrontmatter.kind` references the canonical `PageKind` type from `src/schema/types.ts` via `import type` (no runtime cycle).
- `compile --review` defers seed-page generation and `finalizeWiki` to honor the no-`wiki/`-mutation contract.

### Contributors

Thanks to **@ludevica** for #15 (slug-based wikilinks) and **@BenGSt** for reporting the Ollama timeout (#11).

## [0.3.0] - 2026-04-23

Adds a candidate review queue for `compile` and richer epistemic metadata on compiled pages.

### Added

- **Candidate review queue** — `llmwiki compile --review` writes generated pages to `.llmwiki/candidates/` instead of mutating `wiki/`. New subcommands `llmwiki review list|show|approve|reject` let you inspect each candidate before it lands. `approve` writes the page and refreshes index/MOC/embeddings; `reject` archives the candidate to `.llmwiki/candidates/archive/`. MCP `wiki_status` exposes `pendingCandidates` so agents can see queue depth.
- **Confidence and contradiction metadata** — compiled pages can carry optional frontmatter fields (`confidence`, `provenanceState`, `contradictedBy`, `inferredParagraphs`). When multiple sources merge into one slug, metadata is reconciled (`min` confidence, `provenanceState = 'merged'`, union of `contradictedBy` deduped by slug, `max` `inferredParagraphs`).
- **Three new lint rules** surface the new metadata: `low-confidence`, `contradicted-page`, `excess-inferred-paragraphs`.
- **Multi-source citation parsing in lint** — `^[a.md, b.md]` now validates each filename independently and only reports the missing one(s).
- **Husky pre-commit and pre-push hooks** — pre-commit runs `fallow` + `tsc --noEmit`; pre-push runs `npm run build` + `npm test`. Devs get fast feedback on commit and full validation before push.

### Changed

- Pre-commit/pre-push hooks pin `fallow` to `2.42.0` locally (devDep) and in CI to keep complexity thresholds stable across the team.
- `compile`'s page rendering extracted into `src/compiler/page-renderer.ts` so both direct writes and candidate generation reuse the same renderer.
- `vitest.config.ts` excludes `.claude/**` so `npm test` from the main checkout doesn't discover sibling worktrees.

### Concurrency

- `review approve` and `review reject` acquire `.llmwiki/lock` (the same lock `compile` uses) and re-read the candidate under the lock to close the TOCTOU window between pre-check and mutation.
- When one source produces multiple candidates, source state isn't persisted until the last sibling is approved — unresolved siblings stay re-detectable on the next `compile --review`.

### Infrastructure

- Tests grew from 222 to 291 across all new features.

### Contributors

Thanks to **@ishan5ain** for #12 (split embedding endpoints for OpenAI-compatible providers) and **@sy2ruto** for reporting the multi-source citation lint bug (#10) — the parsing fix shipped here in PR #19.

## [0.2.0] - 2026-04-16

First major release since 0.1.1. Ships the complete initial roadmap plus an MCP server for AI agent integration.

### Added

- **MCP server** (`llmwiki serve`) exposes llmwiki's automated pipelines as Model Context Protocol tools so agents can ingest, compile, query, search, lint, and read pages programmatically. Ships with 7 tools and 5 read-only resources.
- **Semantic search** via embeddings — pre-filters the wiki index to the top 15 most similar pages before calling the selection LLM, with transparent fallback to full-index selection when no embeddings store exists.
- **Multi-provider support** — swap LLM backends via `LLMWIKI_PROVIDER=anthropic|openai|ollama|minimax`.
- **`llmwiki lint`** command with six rule-based checks (broken wikilinks, orphaned pages, missing summaries, duplicate concepts, empty pages, broken citations). No LLM calls, no API key required.
- **Paragraph-level source attribution** — compiled pages now include `^[filename.md]` citation markers pointing back to source files.
- **Obsidian integration** — LLM-extracted tags, deterministic aliases (slug, conjunction swap, abbreviation), and auto-generated `wiki/MOC.md` grouping concept pages by tag.
- **Anthropic provider enhancements** — `ANTHROPIC_AUTH_TOKEN` support, custom base URLs, and `~/.claude/settings.json` fallback for credentials and model.
- **MiniMax provider** via the OpenAI-compatible endpoint.
- GitHub Actions CI with Node 18/20/22 build+test matrix plus Fallow codebase health check (required for merges).

### Changed

- Command functions (`compile`, `query`, `ingest`) now expose structured-result variants (`compileAndReport()`, `generateAnswer()`, `ingestSource()`) alongside the existing CLI-facing versions. The CLI experience is unchanged.
- `runCompilePipeline` decomposed into focused phase helpers to bring function complexity under Fallow's thresholds.

### Infrastructure

- Tests grew from 91 to 211 across all new features.
- Fallow codebase health analyzer required in CI (no dead code, no duplication, no complexity threshold violations).

### Contributors

Thanks to @FrankMa1, @PipDscvr, @goforu, and @socraticblock for their contributions.

## [0.1.1] - 2026-04-07

### Fixed

- Flaky CLI test timeout.

## [0.1.0] - 2026-04-05

Initial release.

### Added

- `llmwiki ingest` — fetch a URL or copy a local file into `sources/`.
- `llmwiki compile` — incremental two-phase compilation (extract concepts, then generate pages). Hash-based change detection skips unchanged sources.
- `llmwiki query` — two-step LLM-powered Q&A (index-based page selection, then streaming answer). `--save` flag writes answers as wiki pages.
- `llmwiki watch` — auto-recompile on source changes.
- Atomic writes, lock-protected compilation, orphan marking for deleted sources.
- `[[wikilink]]` resolution and auto-generated `wiki/index.md`.

[Unreleased]: https://github.com/atomicstrata/llm-wiki-compiler/compare/v1.3.0...HEAD
[1.3.0]: https://github.com/atomicstrata/llm-wiki-compiler/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/atomicstrata/llm-wiki-compiler/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/atomicstrata/llm-wiki-compiler/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/atomicstrata/llm-wiki-compiler/compare/v0.11.0...v1.0.0
[0.2.0]: https://github.com/atomicmemory/llm-wiki-compiler/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/atomicmemory/llm-wiki-compiler/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/atomicmemory/llm-wiki-compiler/releases/tag/v0.1.0
