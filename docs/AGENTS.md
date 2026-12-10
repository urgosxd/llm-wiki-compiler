# Instructions for editing `docs/`

This file applies only to work inside `docs/`. The repository contract is the root
`AGENTS.md`, and it governs here too; where the two disagree, the root file is right.
`docs/README.md` owns the page-routing rule and states it in full — read it before adding a
page.

## What this directory contains

Two layers with different rules. Know which one you are editing.

**1. The published site — the `.mdx` files.** Built by Mintlify. Navigation lives only in
`docs/docs.json`, and a page absent from that file is effectively unpublished.

| Path | Holds |
| --- | --- |
| `introduction.mdx`, `installation.mdx` | first run and top-level positioning only |
| `concepts/*.mdx` | durable concepts: the wiki model, page types, citations, freshness, provenance |
| `configuration/*.mdx` | environment variables, providers, project config, schema, defaults |
| `guides/*.mdx`, `guides/clp/*.mdx` | end-to-end workflows and integrations |
| `troubleshooting/*.mdx` | failure modes, recovery steps, diagnostics |
| `snippets/`, `images/`, `openapi/` | components and assets the pages include, plus the published OpenAPI artefact |

**2. Internal engineering records — seventeen top-level `.md` files.** `turborepo.md`,
`fallow-gates.md`, `ingest-api-contract.md`, `high-threat-resolutions.md`,
`vendor-integration-tests.md` and the rest. These are **not** site pages: they are absent
from `docs/docs.json` deliberately, so they are unpublished, follow no page routing, and are
reached by no navigation. They are plain Markdown with no YAML frontmatter — `docs/kg-mcp.md`
says the same thing about itself.

They are **consult-only**. The root contract holds that a document gates nothing: never add a
test, a gate or a CI check that fails because one of these drifted. Edit one alongside the
behaviour it records.

If you add a record, add its row to the index in `docs/README.md`. That index is the only map of
these files.

## Documenting a feature

A user-facing change updates these docs in the same change. User-facing means: CLI commands
and flags, configuration, environment variables, providers, SDK and MCP surfaces, viewer
behaviour, export and import formats, files written under `.llmwiki/`, security boundaries,
and changed failure behaviour.

- Update the closest existing page. Add a page only when the feature needs a standalone
  reference or workflow, and then add it to `docs/docs.json` in the same change.
- Describe current stable behaviour. History belongs in release notes.
- State safety and trust boundaries explicitly for imports, external content, credentials,
  local servers, path confinement and review gates.
- Document known limitations when they affect a user's decision.

## Citations

Cite a living document as `path (section)`. A `path:line` into prose expires the next time a
paragraph is inserted above it, and nothing announces the repair; the root `AGENTS.md` records
real instances of that. Reserve `path:line` for code targets, where a construct is stable
while prose is not.

Only `ingest-api-contract.md` carries section numbers today. In `turborepo.md`, `kg-mcp.md`
and most of `ingest-lint-contract.md` there is no number to cite: quote the heading text and
name the commit you verified it against.

## Terminology

- `llmwiki` for the product.
- `wiki` for the compiled output under `wiki/`.
- `sources/` for raw input files.
- `review candidates` for records under `.llmwiki/candidates/`.
- `OKF` after spelling out `Open Knowledge Format` once on a page.

## Style

- Active voice, second person ("you").
- One idea per sentence; sentence case for headings.
- Bold for UI elements: click **Settings**.
- Code formatting for file names, commands, paths and code references.
- Prefer copyable code over prose-only explanation.
- State a default or an exception next to the command or config that causes it.
- Do not mention internal planning files, local working notes, the review process of any
  assistant, or unmerged PR numbers. Do not present speculative roadmap items as available
  behaviour.
