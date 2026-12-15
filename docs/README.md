# llmwiki docs workflow

This directory holds two kinds of file. The Mintlify documentation site — the `.mdx` pages, published with a navigation that lives only in `docs.json` — is product documentation, not release notes: it describes the current stable behavior a user can rely on. Beside it sit the engineering records, the plain `.md` files indexed under [The engineering records](#the-engineering-records): unpublished, consulted by maintainers and agents, and edited by a different rule.

## When docs must change

Update docs in the same PR as any user-facing change:

- New or changed SDK method, MCP tool/resource, output field, config key, environment variable, provider, viewer behavior, export/import format, or file written under `.llmwiki/`.
- Changed default behavior, failure mode, security boundary, path/confinement rule, freshness semantics, or compatibility requirement.
- New integration path with another tool or downstream package.
- The engineering record that describes the changed behavior, when one exists — see [The engineering records](#the-engineering-records).

Internal refactors do not need docs unless they change an observable contract.

## Where changes belong

- `introduction.mdx` and `installation.mdx` - only for first-run or top-level positioning changes.
- `configuration/*.mdx` - environment variables, providers, project config, schema, and defaults.
- `concepts/*.mdx` - durable concepts such as the wiki model, page types, citations, freshness, and provenance.
- `guides/*.mdx` - end-to-end workflows and integrations.
- `troubleshooting/*.mdx` - common failure modes, recovery steps, and diagnostics.
- `docs.json` - navigation only. Add new pages here or they are effectively unpublished.

## The engineering records

Twenty-one plain `.md` files sit in this directory as maintainer and agent reference. They are **not** part of the published site: `docs.json` never lists them, they carry no YAML frontmatter, and nothing in the site build reads them. Several say so about themselves — `kg-mcp.md`, `turborepo.md`, `fallow-gates.md`.

Two rules:

- **A behavior change updates the record that describes it**, in the same change, exactly as a page does. `turbo.json` changing puts `turborepo.md` in the change; a new MCP payload key puts `mcp-payload-pins.md` in it.
- **A new record adds its row here.** This index is the only map of these files; a record without a row is invisible to everyone who does not already know its name.

| Record | Answers |
| --- | --- |
| `ingest-api-contract.md` | The HTTP contract an ingest client is built against: which surface to call, every route, request field, response status and body, and how the async job model works. |
| `ingest-lint-contract.md` | Which ingest and lint identifiers, routes, fields, tables and messages a graphical surface can actually draw on, each one re-opened in the source at one pinned commit. |
| `kg-mcp.md` | The real shape of the published KG MCP surface: the one authentication policy, the listener `serve` binds for itself, and the shapes it deliberately is not. |
| `turborepo.md` | The derived per-package task graph: why no task declares a dependency edge, why `cache: false` sits on every verdict task, the measurements, and the rejected alternatives. |
| `vendor-integration-tests.md` | How to run the opt-in real-vendor suites, what they cost, which variables they need, and what they deliberately do not cover. |
| `fallow-gates.md` | What each fallow gate measures, and why the KG package is ignored at the root and gated separately. |
| `high-threat-resolutions.md` | How a `HIGH`-severity block resolves, stated against the fact that no shipped lint rule declares the blocking tier today. |
| `fenced-blocks.md` | The decided fenced-block design and where phase 1 stops. A closed conversation: not a proposal, and not a place to design a later phase. |
| `vendor-ingest-e2e.md` | The one lane that drives real extraction and compile end to end against the vendor, and which cheaper suites replace one half of the pipeline each. |
| `ingest-dimension-observability.md` | Why a dimension that never runs leaves no trace: the two silent-skip sites, measured, and what a settled run reports since. |
| `mcp-payload-pins.md` | Why specific MCP payload keys are deliberate — an optional field means unknown, never zero — so a later reader does not "fix" them. |
| `contradiction-false-positives.md` | The eight classes that make an apparent contradiction false, the three dispositions, which class any guard in the tree can actually fire on, and what a serving surface now asserts (`contested`), withholds and counts about a judgement. |
| `kg-mcp-stdio-entrypoint.md` | Why the old "the graph tools need no `serve` entrypoint" argument is obsolete, and what the container's default mode serves now. |
| `finding-questions-contract.md` | The finding-questions and run-token contract, written so a consumer can implement against it without opening this repository. |
| `provider-endpoint-resolution-hazards.md` | The two ways a provider setting silently lies: the endpoint it ignores, and the 200 that proves nothing. |
| `search-pages-embedding-store-gap.md` | Why `search_pages` ranks from a store a Stack-backed corpus cannot have, with the live-session measurements behind it. |
| `kg-extraction-budget-findings.md` | What the extraction-budget fix does, and the two facts that outrank it — both make a correct deployment look broken. |
| `graph-event-store.md` | What the shared, dimension-agnostic graph event log is today: the two time axes, stream identity, the append-only barriers, what a replay can answer, and what is not built yet. |
| `vitest-worker-rpc-timeout.md` | Why a full run exits 1 with "Timeout calling `onTaskUpdate`" and zero failed tests: the hard-coded 60 s worker deadline, the `spawnSync` inside a test that outlives it, and how to tell which side went deaf. |
| `kg-event-sourced-graph.md` | How the KG graph became an event-sourced projection, what the shadow diff and the replay-twice criterion measured, and the module-boundary rule the `core/kg-events` barrel obeys: an index re-exports only what a consumer imports through it, and adding a name requires a consumer. |
| `wiki-event-sourced-topology.md` | How the wiki's topology became an event-sourced projection in shadow and was then flipped onto it: the identity rule and where it is applied, the two projection tables and who owns each, the reconcile backstop and where it stops, what the gate of record certified and what it did not, the coverage the consolidation traded away, the flip itself — the graph's edges from the projection, the three seams that materialize it, the zero-divergence number and its one open node residual — and the deferral that preceded it. |

Nothing here gates anything. Do not add a test, a gate or a CI check that fails because a record drifted — the root `AGENTS.md` explains why certifying a document's form is worse than leaving it unverified.

## Feature PR checklist

For every user-facing feature PR:

1. Update the closest existing page first. Add a new page only when the feature needs its own workflow or reference surface.
2. Include the code or config exactly as the SDK or MCP surface accepts it.
3. Document what is written to disk and what is not written.
4. Document trust boundaries for imports, external content, local servers, credentials, path confinement, and what a write is allowed to reach.
5. Document failure behavior: fail-loud, skip-and-warn, dry-run behavior, or partial-success behavior.
6. Add or update examples that users can copy.
7. Update `docs.json` if a new page is added.
8. Run docs preview before merge:

   ```bash
   cd docs
   npx mint dev
   ```

9. Run the normal repo gates before the PR is considered done:

   ```bash
   pnpm exec tsc --noEmit
   pnpm run typecheck:tests
   pnpm run build
   pnpm test
   pnpm run fallow:ci
   pnpm run fallow:kg   # the llmwiki-kg package has its own gate; see ../docs/fallow-gates.md
   ```

## Release checklist

During release prep:

1. Read `CHANGELOG.md` and the merged PR list for the release.
2. Check that each shipped user-facing feature has a Mintlify page or section.
3. Update `README.md` and `CHANGELOG.md` for the release version.
4. Run:

   ```bash
   pnpm run release:check-docs:current
   ```

5. Preview the docs site and spot-check the changed pages.
