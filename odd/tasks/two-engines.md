# Feature: two engines, not four

Collapse `FindingEngine` from `"shacl" | "owl" | "jev" | "typescript"` to
`"semantic" | "deterministic"`, so a finding's `engine` names **which of the two reasoning systems
decided it** instead of naming a library or a validator. `owl` goes away because nothing can emit
it: this system never adopted a reasoner, and an enum value nobody can produce is a claim about a
capability the system does not have.

Human's rule, verbatim: *"en engines dijimos 2, uno para contradicciones semánticas y otro para lo
demás."*

## Specs

**S1 — Collapse to exactly two values.** `semantic` (JEV and the LLM: contradictions in natural
language, context, ambiguity) and `deterministic` (everything else: TypeScript rules and SHACL
validation over declared constraints). Every current producer maps into one of the two, with
`path:line` for each. `owl` disappears. Report any value neither engine can justify.

**S2 — `assumption` untouched and now doing more work.** Stays `closed-world` / `open-world`, stays
required. Its JSDoc states, in one line, that `assumption` is the axis that distinguishes a SHACL
presence check from an OWL entailment: if OWL is ever adopted it enters as `deterministic` +
`open-world`, not as a third engine. No `assumption` value or requirement changes.

**S3 — Finding identity must not move.** `deriveFindingId` hashes
`[stackId, rule, class, subject, message, occurrence]` and never `engine`. Proven by construction:
a test pins that the same content under both engine values yields the identical `kgf:` id.

**S4 — Every pin and every document naming an engine value moves in the same commit.** Searches run
over `packages/`, `src/`, `test/`, `docs/`, `scripts/` and `docs/openapi/ingest.openapi.json`. The
OpenAPI `x-source` property must stay true if the document is touched.

**S5 — Environment.** Node 24 only (`PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`). No
`--no-verify`, no `HUSKY=0`. One gate at a time; only focused checks run here, the full gate is the
parent's.

**S6 — Do not touch three owners' files.** `packages/wiki/src/dimensions/coordinator.ts`,
`packages/wiki/src/services/ingest/service.ts`, `packages/wiki/src/services/resolution/**`. A change
needing a line there is reported, not made.

## Tasks

- T1 | S3 | inline | identity test first: same content under both engine values, one `kgf:` id
- T2 | S1, S2 | inline | collapse the union, rewrite the type's JSDoc, relabel every producer
- T3 | S4 | inline | move every in-scope pin and every document naming an old value
- T4 | S1, S5 | inline | focused checks and the producer mapping report

## Log

- L1 (human, verbatim): *"en engines dijimos 2, uno para contradicciones semánticas y otro para lo
  demás."*
- L2 (evidence): base `60b34453`. Union at `core/lint/findings.ts:153`; `assumption` required at
  `:225`; `deriveFindingId` at `core/lint/finding-id.ts:82` hashes
  `[stackId, rule, class, subject, message, occurrence]` via `contentFields` (`:105-109`) =
  `[rule, class, subject, message]` — `engine` is absent, confirmed.
- L3 (evidence): assignors before the change — `core/rdf/rules.ts:83` and `:135` (`shacl`);
  `core/lint/orphan-entity.ts:129`, `core/lint/missing-relation.ts:267`,
  `core/lint/type-consistency.ts:107`, `core/lint/graph-cycles.ts:125` (`typescript`).
  `core/rdf/validate.ts:87` is not an assignor: it imports the two rule functions. `owl` had zero
  assigning sites and `jev` had zero.
- L4 (evidence): `semantic` has no producer in-tree. JEV lives in `core/jev/` (client, questions,
  interpret) and is driven by `core/classify/` and `core/semantic/`; the semantic pipeline
  (`core/semantic/assess.ts`) assesses claim pairs and stores verdict columns, and no rule under
  `core/lint/` composes a `KgFinding` from a JEV answer. The slot is defined and unproduced.
- L5 (decision): `shacl` and `typescript` are one engine expressed two ways; the closed-world versus
  open-world distinction is carried by `assumption`, so collapsing `engine` loses no information.
- L6 (evidence): identity pinned by construction. Base `60b34453`'s `finding-id.ts`, copied into a
  `mktemp -d` scratch directory and run through Node 24, derived `kgf:eeffd0606d16a349` for the S3
  content with `engine: "typescript"`; both `semantic` and `deterministic` derive that same literal
  now, and `finding-id.test.ts` hard-codes it beside the two-value equality assertion.
- L7 (evidence): focused checks — `tsc --noEmit` 0, `typecheck:tests` 0, 18 focused test files / 200
  tests 0, `turbo run test --filter=@repo/kg` 785 passed + 5 skipped files and 5345 passed + 12
  skipped tests 0, `fallow:ci` 0. `pnpm run lint` fails on `packages/api/src/host/api-resolutions.test.ts`
  and `test/services/preview-readonly.test.ts`, both byte-identical to base in this worktree, so the
  failure is pre-existing and outside this diff; eslint over the 25 changed files is clean.
- L8 (evidence, follow-up): two citations re-pointed because this unit's own comment lines moved
  them — `type-consistency.ts:238-248` → `:239-249` and `validate.ts:258` → `:260`. Four citations in
  the same table were already wrong at `60b34453` and are reported, not corrected: `:75` → `:80` and
  `:78` → `:83` (rule constants), `:191-200` → `:203-213` and `:210-219` → `:222-232` (the finding
  constructors they name). `assumption` verified unmoved: 12 `closed-world` value tokens removed and
  13 added, the extra one a new literal in `finding-id.test.ts`; no `assumption:` line changed value
  or disappeared, `open-world` is untouched, and the field is still required.
