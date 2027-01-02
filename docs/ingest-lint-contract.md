# Ingest + lint contract — what a UI can actually draw

Audience: the team building the graphical surface (AgentDocumentor). Source of truth: this
repository at `43ee11f633256127796b36f022334c629ed9c4db`, the last commit on this branch that touches
`packages/`. Every identifier, route, field, table, column and message below was re-opened in the
file it cites at that commit; nothing here is inferred from a shape that "looks right". Every later
commit on this branch is documentation-only and therefore moves no source line: `git diff
--name-only 43ee11f6..HEAD` names only `docs/ingest-lint-contract.md` and
`odd/tasks/wiki-lint-after-compile.md`, so every citation below still resolves at the commit named
here.

**Citation convention, stated once:** every `path:line` names the **declaration line** of the
identifier — the line its `export`/`const`/`function` keyword sits on, not the first line of its
body. A range runs from that declaration line to the closing brace of the declaration. Where a line
points INTO a declaration (a field, a branch, a call), it is the exact line that text occupies. So a
reader checking `readStackFindings (…:77)` will find `export const readStackFindings` on 77 and the
arrow body on 78 — that difference is the convention, not a drift.

The requirement this document answers, verbatim:

> "en llm-wiki-compiler ya existen linters para las dos dimensiones (wiki y kg). AgentDocumentor
> debe construir la parte gráfica: al ingestar, poder ver los linters de cada dimensión y
> visualizar todo el flujo de punta a punta."

---

## 0. Premise verdict — the two dimensions are asymmetric

**The asserted symmetry does not hold.** `wiki` and `kg` do not each have "a linter" that a UI can
show side by side during an ingest. They have three different mechanisms, and only one of them can
refuse a document.

The three decisive citations:

**1. `kg` has a real lint aggregate with a real verdict, and it runs on the ingest path.**
`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:155` is the aggregate entry point, and `:181`
produces the verdict:

```ts
export async function lintKgStack(tx: Database, stackId: string): Promise<KgLintResult> {
```
```ts
    verdict: lintVerdict(findings),
```

The `kg` dimension reads it inside the coordinator's transaction, after its own write,
`packages/wiki/src/dimensions/kg/index.ts:1007`:

```ts
      const findings = await readOwnFindings(options, scope);
```

which resolves through `packages/wiki/src/dimensions/kg/index.ts:912` →
`packages/llmwiki-kg/ts/src/core/lint/findings-on-transaction.ts:77`:

```ts
export const readStackFindings: FindingReader = async (tx, stackId) =>
  (await lintKgStack(tx, stackId)).findings;
```

The KG's own Express compile route runs the same lint behind a gate,
`packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts:400` →
`packages/llmwiki-kg/ts/src/core/lint/compile-lint.ts:148`:

```ts
    const verdict = await evaluateVerdictOnTransaction(tx, request.readFindings, request.stackId);
```

**2. An ingest never reaches the wiki dimension's whole-corpus linter.**
Reproduced search, zero hits:

```
$ grep -rn 'linter/index' packages/wiki/src/services/ingest/
(no output, exit 1)
```

The whole-corpus linter is `packages/wiki/src/linter/index.ts:496`:

```ts
export async function lint(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<LintSummary> {
```

Nothing on the ingest path imports it. What an ingest runs on the wiki side is **one rule over one
document**, `packages/wiki/src/services/ingest/classify-document.ts:58-59`:

```ts
export function classifyDocumentThreats(input: DimensionInput): readonly LintResult[] {
  return checkPageMalformedCitations(input.document, input.source);
```

`checkPageMalformedCitations` is declared at `packages/wiki/src/linter/rules-citations.ts:223`
(`export function checkPageMalformedCitations(content: string, filePath: string): LintResult[]`).
It is **not** the whole wiki linter: it opens no root, walks no corpus, loads no schema, and reports
one rule id (`"malformed-claim-citation"`, `packages/wiki/src/linter/rules-citations.ts:28`).

The wiki dimension is what runs it on the row path, and it runs it **after its own compile**: the
dimension's `commit` calls it over the document it just wrote
(`packages/wiki/src/dimensions/wiki/store-dimension.ts:453`) and returns the findings beside its
`CommittedWrite`, the same shape the `kg` dimension already answers with. The report is counted and
otherwise discarded like every other finding (§5), and none of it can refuse.

**3. The blocking policy names exactly one dimension.**
`packages/wiki/src/dimensions/blocking-eligibility.ts:40`:

```ts
const BLOCKING_DIMENSIONS: readonly DimensionName[] = ["kg"];
```

Its predicate (`:75`) admits nothing else, and the verdict is formed only over that filtered subset,
`packages/wiki/src/dimensions/coordinator.ts:934`:

```ts
  const verdict = lintVerdict(reviewed.eligible);
```

The classifier's own findings are stamped `wiki`, `packages/wiki/src/dimensions/blocking-eligibility.ts:60`:

```ts
export const CLASSIFIER_DIMENSION: DimensionName = "wiki";
```

### What a UI column for "wiki lint during ingest" can and cannot ever show

It **can** show: at most one rule's findings over the single document being ingested —
`malformed-claim-citation` — and only as counts, because the only thing that survives the run is
`JobLintState` (see §5). It **cannot** show: broken wikilinks, orphans, duplicates, stale pages,
missing summaries, the eight health axes, or any verdict for the wiki dimension. There is no wiki
verdict field anywhere: reproduced search, zero hits,

```
$ grep -rn "LintVerdict" packages/wiki/src/linter/
(no output, exit 1)
```

So a wiki "rejected"/"blocked" state is a state the backend cannot produce. If the screen draws it,
it draws a lie.

### Per-dimension capability table

| question | `wiki` dimension | `kg` dimension |
|---|---|---|
| Does it lint during an ingest? | Yes, one rule over one document (`classify-document.ts:58-59`). The whole-corpus linter does not run. | Yes, the full aggregate inside the commit transaction (`kg/index.ts:1007` → `findings-on-transaction.ts:77` → `lint-stack.ts:155`). |
| Does it gate (refuse) an ingest? | **No.** `BLOCKING_DIMENSIONS = ["kg"]` (`blocking-eligibility.ts:40`); the classifier is wiki-origin (`:60`) and therefore ineligible. | **Yes**, when a finding declares `threat: "HIGH"` (`packages/foundation/src/lint-verdict.ts:147` `blocks`, `:200` `lintVerdict`). |
| Does it have a verdict field on its result type? | **No.** `LintSummary` has no verdict (`packages/wiki/src/linter/types.ts:37`). | **Yes.** `KgLintResult.verdict` (`lint-stack.ts:140`). |
| Are its findings persisted per finding? | **No.** Computed, counted, discarded (§5). | **No.** Recomputed on every lint from stored rows; nothing per finding is written. Not persisted on the wiki ingest path either — only `wiki.ingest_job.payload.lint` aggregates survive (§5). The one KG table that holds a finding row is the billed contradiction judgement (`kg_contradiction_findings`, `packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts:363`), written by the assessment, not by `lintKgStack`. |
| Result type | `LintSummary` + `LintResult[]` (`linter/types.ts:8`, `:37`) | `KgLintResult` + `KgIdentifiedFinding[]` (`lint-stack.ts:83`, `findings.ts:294`) |
| Rule identifiers | 26 distinct emitted `rule` strings, not enumerable from the registry (§2) | 14 exported rule-id string constants — 11 deterministic `kg.*` rules plus 3 semantic ids (`kg.semantic-contradiction`, `kg.semantic-type-mismatch`, `prose-contradiction`) — of which the census table covers 12 (§2) |
| Location field | `file: string` (required) + `line?: number` (optional) (`types.ts:8-16`) | `class` (`findings.ts:217`) + `subject` (`findings.ts:219`), both required; **no file, no line** |

---

## 0b. Which surface this contract describes, and the other one

**What §1 describes.** Sections 1–7 describe **Surface A**: the wiki compiler's `POST /api/ingest`
job, which runs `ingestDimensions` (`packages/wiki/src/dimensions/coordinator.ts:1189`) inside one
transaction and then a second, in-job compile phase. Two passages name Surface B machinery and say
so: the §1 paragraph "The KG's own compile route is where a **second** refusal lives"
(`packages/llmwiki-kg/ts/src/routes/ingest/compile-block-refusal.ts:47-50`), and §5's note that the
only KG table holding a finding row is the assessment's `kg_contradiction_findings`, which Surface
B's compile writes and `lintKgStack` does not.

**"Does kg compile at ingest?" has two different true answers.** On **Surface A it does**: the kg
dimension compiles inside the same run — extraction in `prepare`
(`packages/wiki/src/dimensions/kg/index.ts:928` → `:947` `chunkAndEmbed` → `:963`
`extractPendingChunks` → `:853` `extractGraphFromChunks`), graph rows written inside the
coordinator's transaction (`kg/index.ts:538` `registerDocumentRow`, `:544-549`
`consolidateEntityRows`, `:550-552` `consolidateRelationshipRows`), and the findings that write
produced read in that same transaction (`kg/index.ts:1007`). On **Surface B it does not**: ingest
stores chunks and answers `extraction_pending: true`, and compiling the graph is a second request.

**Surface A never reaches Surface B's compile gate.** Reproduced over the whole wiki package:

```
$ grep -rnE 'lintCompile|compile-lint' --include=*.ts packages/wiki/src
(no output, exit 1)
```

(`-E` takes a **bare** `|` for alternation. A backslash there — `'lintCompile\|compile-lint'` —
searches for that one string literally and answers zero by construction rather than by fact, so any
absence claim printed with the backslash form proves nothing.)

**The other surface, in one paragraph.** Surface B is the KG server, a separate Express sub-app
mounted at the application root (`packages/llmwiki-kg/ts/src/server.ts:243-244`) with three
explicit routes (`routes/ingest/router.ts:192`, `:196`, `:199`). Its ingest phase compiles nothing
and calls no linter: it chunks and embeds (`pipeline.ts:174`), writes the chunk rows and answers
`200` with `extraction_pending: true` (`pipeline.ts:176-177`, `:145`). Its compile phase is a
second request whose transaction boundaries belong to `lintCompile`
(`core/lint/compile-lint.ts:146-151`): tx1 writes the graph, then evaluates the verdict and may
throw (`:148-149`), which rolls tx1 back, and the route maps that refusal to `409`
(`routes/ingest/compile.ts:233` `const VERDICT_REFUSED_STATUS = 409;`, `:550`). The third route,
`POST /stacks/:stackId/compile-kg`, runs that same compile phase for every live document of the
Stack sequentially (`routes/ingest/compile-kg.ts`); it does not add a second lint path. Separately,
a post-commit `HIGH` contradiction withholds at `409` and **keeps** its rows
(`compile-block-refusal.ts:47`, `:16-22`).

**Storage is shared; the schemas are not.** Both surfaces dial the same DSN and write
`stack_documents` (`packages/llmwiki-kg/ts/src/core/document-consolidation.ts:879`) and the four
graph tables — `ontology_entities` (`:306`), `ontology_relationships` (`:670`),
`entity_source_documents` (`core/graph-support.ts:85`), `relationship_source_documents` (`:121`).
They do not share the rest: `wiki.*` is written only by Surface A, while `document_chunks` is
written by Surface B (`routes/ingest/compile-chunks.ts:847`) AND by Surface A's kg dimension — the
host ingest persists the chunks it already computed in the same transaction as
`registerDocumentRow` (`packages/wiki/src/dimensions/kg/chunk-persist.ts`, called from
`writeGraphRows` in `packages/wiki/src/dimensions/kg/index.ts`, with `embedding` NULL; the reversal
of the earlier rejection is recorded in `packages/wiki/src/dimensions/kg/chunk-reuse.ts`).
Reproduced:

```
$ grep -rnE 'insert into wiki\.|update wiki\.' --include=*.ts packages/llmwiki-kg/ts/src
(no output, exit 1)
```

**UI consequence:** a Stack's graph rows can come from BOTH doors, so a graph view keyed to one
stack shows kg rows whose origin is not the ingest job the user is watching — and a document
ingested through Surface A now also holds the host-computed `document_chunks` rows (embedding
NULL), while a document ingested through Surface B alone carries no `wiki.*` rows.

**The Surface A loop runs the ENABLED dimensions, not always two.** `orderCanonically`
(`coordinator.ts:1101-1103`) sorts whatever the resolver returned (applied at `:1167`), and the
resolver's default is wiki alone: `parseNames` answers `[DEFAULT_DIMENSION]` when
`LLMWIKI_DIMENSIONS` is unset or blank (`activation.ts:141`, `:155`), with
`DEFAULT_DIMENSION = "wiki"` (`:125`) and `KNOWN_DIMENSIONS = ["wiki", "kg"]` (`:128`);
`POST /api/ingest` narrows that to its own ceiling `INGEST_DIMENSIONS = ["wiki", "kg"]`
(`service.ts:134`, applied at `:726`). **UI consequence:** the kg lane can legitimately be ABSENT —
a job whose `dimensions[]` holds one entry — and that is configuration, not a bug.
With `LLMWIKI_DIMENSIONS=kg` the wiki lint does not run at all: no `wiki` run and no installed
default classifier, so `lintRan` is false (`coordinator.ts:1195-1197`) and `outcome.lint` is
**absent**, not empty (`coordinator.ts:886`) — deliberate, and pinned at
`packages/wiki/src/services/ingest/authority-lint-parity.test.ts:491`. **UI consequence:** a UI on
that deployment renders "no wiki lint surface" — no empty panel, and no bug report.

**A UI must pick one surface**, and the fact that decides it is which endpoint its host actually
calls: `POST /api/ingest` plus `GET /api/ingest/jobs/:jobId` polling for Surface A, or
`POST /stacks/:stackId/documents/:doc_id/ingest` then `/compile` for Surface B. **That choice is
UNVERIFIED from this repository alone** — nothing here records which endpoint any given host is
pointed at.

---

## 1. Flow, stage by stage

This section describes **Surface A**, the wiki compiler's `POST /api/ingest` job; the other surface
is described in §0b.

Two HTTP surfaces exist, and they are different mounts:

- The host `/api` mount: a raw `node:http` dispatcher, `packages/api/src/host/api.ts:891-921`
  (`export async function handleApiRequest`). `POST /api/ingest` is claimed at `:898-902`.
- The KG Express sub-app, mounted at the application root with no prefix,
  `packages/llmwiki-kg/ts/src/server.ts:243-244`:

```ts
  app.use(createDocumentsRouter(deps));
  app.use(createIngestRouter(deps));
```

whose routes are `packages/llmwiki-kg/ts/src/routes/ingest/router.ts:192`, `:196` and `:199`:

```ts
  router.post("/stacks/:stackId/documents/:doc_id/ingest", createIngestHandler(deps));
```
```ts
  router.post("/stacks/:stackId/documents/:doc_id/compile", createCompileHandler(deps));
```
```ts
  router.post("/stacks/:stackId/compile-kg", createCompileKgHandler(deps));
```

**The trigger, exactly.** `POST /api/ingest`, body typed `IngestRequest`
(`packages/api/src/host/api.ts:119-148`): `{ source: string; compile?: boolean; async?: boolean;
stackId?: string; retract?: unknown }`. Two branches, and only one of them is asynchronous:

- `async: true` → **`202` before the work starts.** `packages/api/src/host/api.ts:250-255`:

```ts
  writeJson(res, 202, accepted);
  // The Stack travels ON the job: the work starts after this response is answered, ...
  void runIngestJob({ root, registry, job, compile, stackId, dimensionsPort });
```

  The `202` body is `IngestJobAccepted` (`packages/wiki/src/services/ingest/jobs/types.ts:747`):
  `{ jobId, status, stage, ingest, compile }`.
- default (no `async`) → **synchronous `200`**, `packages/api/src/host/api.ts:455` and `:460`:

```ts
      writeJson(res, 200, { ...ingested, compiled: null });
```
```ts
    writeJson(res, 200, { ...ingested, compiled, compileBusy: compiled.busy === true });
```

  where `ingested` is `IngestResult` (`packages/wiki/src/utils/types.ts:523-532`):
  `{ filename, charCount, truncated, source, sourceType?, writeStatus }`. **No lint field, no
  dimension field, no job id.** The synchronous response carries nothing about the lint phase —
  `runSyncIngest` calls `ingestSource` (`api.ts:442-449`), and `ingestSource` discards the observation
  (`packages/wiki/src/services/ingest/service.ts:880-881`: `const { result } = await
  ingestSourceWithDimensions(...); return result;`).

### Stage table (the async path, the only one with observable stages)

Stages are reported by `observer?.ingest.stage(...)`, which writes them into the job record
mid-flight (§7). Entry points are in `packages/wiki/src/services/ingest/service.ts`.

| # | stage | entry point | transaction open? | can refuse with (literal) | state after refusal |
|---|---|---|---|---|---|
| 0 | validate | `api.ts:306` `readIngestRequest` | none | `400 invalid_request` — `"body must be {\"source\": \"<url-or-path>\"}"` (`api.ts:318`); `400 invalid_request` with the Stack-id problem (`api.ts:358`); Stack refusals (`stack_unnamed` / `unknown_stack` / `stack_inactive` / `stack_lookup_failed`, the four members of the union at `packages/wiki/src/viewer/respond.ts:47`) via `writeStackRefusal` (`api.ts:332`) | no job created |
| 1 | accept | `api.ts:216` `acceptAsyncIngest` | none | `503 jobs_unavailable` — `"this host does not track ingest jobs"` (`api.ts:226`); `500 internal_error` with the dimensions-port message (`foundation/src/dimensions-port.ts:175-176`; `:169-170` is the different, empty-request message), because `requireDimensionsPort` runs at `api.ts:235` **before** `registry.create` | registry untouched; comment at `api.ts:229-232` states the refusal precedes job creation |
| 2 | `detecting` | `service.ts:816` | none | source detection throws → job `failed` | `ingest.status: "failed"` + `error` |
| 3 | `fetching` | `service.ts:821` `fetchContent` (`:822`) | none | fetch / `ENOENT` throws → `failed` | `failed` |
| 4 | `extracting` | `service.ts:825` `enforceCharLimit` / `enforceMinContent` (`:826-827`) | none | min-size / limit error → `failed` | `failed` |
| 5 | `preparing` | `service.ts:578`, then `tryWithOrdinaryMutationLock` (`:586`) | none | `LockBusyError` → `409 busy` — `"another mutation holds the lock for ${root}; retry"` (`packages/api/src/host/api-resolutions.ts:149`); inside the job it settles as `"Another mutation holds the project lock; retry."` (`packages/wiki/src/services/ingest/jobs/run.ts:556`) | `failed`, `compile: busy|skipped` |
| 5b | authority | `service.ts:588` `resolveStackAuthority` | none | `StackAuthorityError` (no Stack named/resolved) | `failed` |
| 5c | file branch | `service.ts:599` → `writeAsFiles` (`service.ts:485`) | none | cannot refuse: `classifierLintObservation` is wiki-origin, `proceed` by rule (`coordinator.ts:909-929` doc block) | `succeeded`/`unchanged`; `lint` is `{verdict:"proceed", findingsByThreat, findingCount, blocked:false}` |
| 6 | `committing` | `service.ts:600` → `ingestIntoStack` → `ingestDimensions` (`coordinator.ts:1160`) | **yes**: `db.transaction` at `coordinator.ts:491` inside `commitInOneTransaction` (declaration `:485`), tenant bound at `:493` via `select set_config('app.stack_id', ${stackId}, true)`; up to `MAX_TX_ATTEMPTS = 2` (`coordinator.ts:113`) | `IngestDimensionFailure`; `IngestBlockedByThreat` with `"ingest blocked: a high threat requires human review"` (`coordinator.ts:362-364`) or the structural sentence (`blocking-eligibility.ts:122-133`) | **both dimensions rolled back**; job `failed` |
| 6a | wiki dimension commit | canonical order, `coordinator.ts:1101` `orderCanonically`; this `commit` also reports this document's wiki lint | inside | — | rolled back |
| 6b | kg dimension commit | second (canonical order, wiki before kg) | inside | a `kg` finding with `threat: "HIGH"` → `IngestReviewRefusal` from `observationOf` (`coordinator.ts:906`) | rolled back |
| 6c | lint gate | `judgeCompiledState` (`coordinator.ts:877`) → `observationOf` → `lintVerdict` (`:905`) → `blockOnVerdict` (`:1013`) | inside (a throw **is** the rollback) | holdable cause → `pending.token`; structural cause → `structuralRefusalMessageOf` with no token (`:1021-1025`) | nothing committed |
| 7 | `projecting` | `service.ts:614` (stage) / `runProjections` in `ingestDimensions` (`coordinator.ts:1202`) | after commit | projection throw → `failed` | the dimension rows are already committed; job `failed` |
| 8 | `journaling` | stage at `service.ts:839`, `journalIngest` at `:842`, only when `writeStatus !== "unchanged"` (`:838`) | none | throw → `failed` | — |
| 9 | settle | `run.ts:188` `settleIngestFromResult` (called at `:537`), refusal at `:550`, report at `:251`, compile at `:392` (`compileAndReport`) | none | — | terminal; `lint` and `dimensions` attached here |

A caller-supplied classifier is resolved **before** the transaction opens: `coordinator.ts:1185`
(`const findings = await classifyFindingsOf(input, options, runs);`) precedes `commitOrReport` at
`:1187`, and its findings travel **into** the transaction so they are counted with everything
else — but they cannot block (`blocking-eligibility.ts:40`, `:60`). The row path supplies no
classifier and resolves none here: on that path the `wiki` dimension reports THIS document's lint
from its own `commit`, inside the transaction and after its compile (§1, entry 6a), and that report
reaches the same fold. The lint phase is present when either producer ran
(`coordinator.ts:1189-1197`).

### Blocking asymmetry as a hard design fact

`const BLOCKING_DIMENSIONS: readonly DimensionName[] = ["kg"];`
(`packages/wiki/src/dimensions/blocking-eligibility.ts:40`) means **the wiki dimension cannot reject
an ingest today**. What a terminal state can therefore mean, per dimension:

- `wiki`: it ran (or did not), it may have reported findings, and it never refused. A wiki finding
  is **report-only**. `POST /api/ingest` can fail *while writing* the wiki dimension (a dimension
  failure), but no wiki lint finding can produce the refusal state.
- `kg`: it ran, and it may have refused. Only this dimension can turn `ingest.status` into
  `failed` with `IngestBlockedByThreat` and `lint.blocked: true`.

**A UI that draws a wiki "rejected"/"blocked" state is drawing a state the backend cannot
produce.** Mark every wiki-dimension finding as report-only on screen, and render a blocking
finding with visibly different treatment: the refusal carries a 409 body, a message, and a
`pending` payload; a wiki finding carries only counts inside `JobLintState`.

The classifier is observable but has **no gate behind it**: `classifyDocumentThreats` →
`checkPageMalformedCitations` (`packages/wiki/src/services/ingest/classify-document.ts:58-59`) is
called with wiki provenance (`stampClassifierFindings`, `coordinator.ts:976-977`), filtered out by
`eligibleOf` (`blocking-eligibility.ts:87`), and therefore can only ever contribute to
`findingCount` / `findingsByThreat`, never to a refusal. The wiki dimension's own report is the same
shape by the same rule: `recordCommit` stamps it `wiki`, `eligibleOf` filters it out, and it is
recorded only.

The KG's own compile route is where a **second** refusal lives, and it is not the ingest route:
`packages/llmwiki-kg/ts/src/routes/ingest/compile-block-refusal.ts:47`
(`export const WITHHELD_STATUS = 409;`) with code `"compile_withheld_by_contradiction"` (`:50`),
and that refusal explicitly **keeps** its rows (`:16-22`: the write landed, the run is withheld).

---

## 2. Linter inventory, per dimension

### wiki — the whole-corpus linter

- Exported name: `lint` — `packages/wiki/src/linter/index.ts:496`.
- Invocation signature: `lint(root: string, env?: NodeJS.ProcessEnv): Promise<LintSummary>`.
- Siblings: `declaredRuleTiers()` (`:529`), `lintByTier(root, env)` (`:534`),
  `lintBothViews(root, scope?, env?)` (`:550`).
- Rule function signature, `packages/wiki/src/linter/types.ts:53`:

```ts
export type LintRule = (root: string) => Promise<LintResult[]>;
```

- Schema-aware signature, `types.ts:60`:

```ts
export type SchemaAwareLintRule = (
  root: string,
  schema: import("../schema/index.js").SchemaConfig,
) => Promise<LintResult[]>;
```

- Scoped signature, `packages/wiki/src/linter/index.ts:72-76`: `(root, env, scope: PageScope) =>
  Promise<LintResult[]>`. Only `checkBrokenWikilinks` is registered `scoped: true` (`:91`).

**Dispatcher.** Three registries, fanned out at `index.ts:464-471`:

`RULES_WITHOUT_SCHEMA` (`index.ts:90-120`), 15 entries:

| registry line | rule function | declared tier |
|---|---|---|
| `:91` | `checkBrokenWikilinks` | `deterministic` |
| `:92` | `checkOrphanedPages` | `deterministic` |
| `:93` | `checkMissingSummaries` | `deterministic` |
| `:94` | `checkDuplicateConcepts` | `deterministic` |
| `:95` | `checkEmptyPages` | `deterministic` |
| `:96` | `checkBrokenCitations` | `deterministic` |
| `:97` | `checkMalformedClaimCitations` | `deterministic` |
| `:99` | `checkLowConfidencePages` | `provider-judgement` |
| `:100` | `checkContradictedPages` | `provider-judgement` |
| `:101` | `checkInferredWithoutCitations` | `provider-judgement` |
| `:102` | `checkJournalHealth` | `deterministic` |
| `:107` | `checkEventChain` | `deterministic` |
| `:109` | `checkPendingEmbeddings` | `derived-view` |
| `:118` | `checkOrphanConcepts` | `deterministic` |
| `:119` | `checkMissingLinks` | `deterministic` |

`RULES_WITH_SCHEMA` (`:123-125`), 1 entry: `:124` `checkSchemaCrossLinks` (`deterministic`).
`RULES_WITH_FRESHNESS` (`:128-131`), 1 entry: `:130` `checkStalePages` (`derived-view`).

**Rule identifiers.** They are literal strings on the finding, `rule: string`
(`types.ts:10`). They are **not** enumerable from the registry: `declaredRuleTiers()`
(`index.ts:529-532`) answers the rule **function's name** (`entry.rule.name`), not the emitted id.
The emitted ids are:

Exported/named constants:

| id literal | source |
|---|---|
| `"empty-page"` | `packages/wiki/src/linter/rules.ts:55` (`const EMPTY_PAGE_RULE`) |
| `"malformed-claim-citation"` | `rules-citations.ts:28` (`const MALFORMED_CLAIM_CITATION_RULE`) |
| `"orphan-concept"` | `orphan-concept.ts:46` (`export const ORPHAN_CONCEPT_RULE`) |
| `"missing-link"` | `missing-link.ts:64` (`export const MISSING_LINK_RULE`) |
| `"duplicate-concept"` | `duplicate-title.ts:61` (`const DUPLICATE_CONCEPT_RULE`) |
| `"broken-wikilink"` | `links-axis.ts:49` (`const BROKEN_WIKILINK_RULE`) |
| `"event-chain-broken"` | `rules-events.ts:43` |
| `"event-store-torn"` | `rules-events.ts:45` |
| `"event-store-corrupt"` | `rules-events.ts:47` |
| `"event-store-too-new"` | `rules-events.ts:49` |
| `"event-store-symlink"` | `rules-events.ts:51` |
| `"event-store-graph-dir"` | `rules-events.ts:53` |
| `"event-store-private-dir"` | `rules-events.ts:55` |
| `"event-store-full"` | `rules-events.ts:57` |

Inline literals (no constant):

| id literal | source |
|---|---|
| `"pending-target"` | `packages/wiki/src/linter/rules.ts:91` |
| `"broken-wikilink"` | `rules.ts:99` |
| `"orphaned-page"` | `rules.ts:121`, `:161` |
| `"stale-page"` | `rules.ts:154` |
| `"missing-summary"` | `rules.ts:183` |
| `"duplicate-concept"` | `rules.ts:230` |
| `"low-confidence"` | `rules.ts:297` |
| `"contradicted-page"` | `rules.ts:318` |
| `"excess-inferred-paragraphs"` | `rules.ts:347` |
| `"broken-citation"` | `rules-citations.ts:129`, `:181` |
| `"schema-cross-link-minimum"` | `rules-crosslinks.ts:78` |
| `"journal-health"` | `journal-rule.ts:36` |
| `"pending-embeddings"` | `pending-embeddings-rule.ts:37` |
| `"quarantined-embeddings"` | `pending-embeddings-rule.ts:43` |

There is **no** `profile/${kind}` producer in `packages/wiki/src/linter/`: the only occurrences are
comments (`index.ts:58`, `tiers.ts:16`).

### wiki — the single-rule classifier ingest actually runs

- Exported name: `classifyDocumentThreats` — `packages/wiki/src/services/ingest/classify-document.ts:58`.
- Signature: `(input: DimensionInput) => readonly LintResult[]`.
- Body: one call to `checkPageMalformedCitations(input.document, input.source)`
  (`classify-document.ts:59`), which is `packages/wiki/src/linter/rules-citations.ts:223`.
- Its one rule id: `"malformed-claim-citation"` (`rules-citations.ts:28`).
- **What it is not:** it is not the whole wiki linter. It opens no root, needs no corpus, no
  `SchemaConfig`, no Stack id (`classify-document.ts` header, "Why exactly this producer"); it
  reports findings that carry no `threat` and therefore carry **no tier at all** — the axis has no
  `severity -> threat` default (`packages/foundation/src/lint-threat.ts`), and the job record counts
  those findings in `untieredCount` rather than publishing a `LOW` nobody assigned.
- Defaulted only on the authority that runs no dimension,
  `packages/wiki/src/services/ingest/service.ts:678-679`:

```ts
  return runOptions.classifyThreats ?? classifyDocumentThreats;
```

The row path installs no default of its own: the wiki dimension produces this document's findings
from its `commit` (`dimensions/wiki/store-dimension.ts:453`), and a default beside it would report
one document's finding twice. So `threatClassifierOf` (declaration `:678`) is the FILE authority's
selection, reached from `:599`.

### kg — the lint aggregate

- Exported name: `lintKgStack` — `packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:155`.
- Signature: `(tx: Database, stackId: string) => Promise<KgLintResult>`.
- Detectors, in this sequence (`lint-stack.ts:156-160`): `detectOrphanEntities`,
  `detectMissingRelations`, `detectTypeConsistency`, `detectRelationshipConsistency`,
  `detectGraphCycles`.
- Measurements, `lint-stack.ts:162-168`: `measureOrphanEntities`, `measureMissingRelations`,
  `measureDuplicateEntities`, `measureTypeConsistency` (two axes), `measureRelationshipConsistency`,
  `measureGraphCycles`, `measureTypeComposition` (two axes).
- Positions are stamped once, over the composed list: `stampFindingIds(stackId, [...])` (`:169-175`).
- A sixth, off-path producer: `assessCommittedContradictions` (`compile-lint.ts:153`), a billed
  `provider-judgement` assessment that runs **after** the write transaction commits.
- Sibling reader used by the wiki dimension: `readStackFindings` /
  `readFindingsOnTransaction` (`packages/llmwiki-kg/ts/src/core/lint/findings-on-transaction.ts:105`),
  and the composed variant `lintKgStackWithContradictions`
  (`packages/llmwiki-kg/ts/src/core/lint/stored-contradictions.ts:165`).

**Rule identifiers (kg).** Exported string constants — eleven `kg.*` rules plus the prose rule's
`prose-contradiction`:

| id literal | source |
|---|---|
| `"kg.missing-relation"` | `packages/llmwiki-kg/ts/src/core/lint/missing-relation.ts:65` |
| `"kg.orphan-entity"` | `core/lint/orphan-entity.ts:81` |
| `"kg.orphan-entity-rejected-only"` | `core/lint/orphan-entity.ts:90` |
| `"kg.type-undeclared"` | `core/lint/type-consistency.ts:88` |
| `"kg.type-unused"` | `core/lint/type-consistency.ts:91` |
| `"kg.ontology-acyclicity-undeclared"` | `core/lint/type-consistency.ts:100` |
| `"kg.relationship-domain-range"` | `core/rdf/rules.ts:59` |
| `"kg.relationship-unattributed-result"` | `core/rdf/rules.ts:68` |
| `"kg.relationship-cycle"` | `core/rdf/rules.ts:145` |
| `"kg.relationship-required-missing"` | `core/rdf/rules.ts:178` |
| `"kg.relationship-max-count-exceeded"` | `core/rdf/rules.ts:225` |
| `"kg.semantic-contradiction"` | `core/lint/semantic-contradiction.ts:85` |
| `"kg.semantic-type-mismatch"` | `core/lint/semantic-contradiction.ts:88` (alternate emitted id) |
| `"prose-contradiction"` | `core/lint/prose-contradiction-rule.ts:38` (prose rule: `class: "prose"`, no `kg.` prefix — a wiki-page paragraph, not a graph row) |

### Verification note — counts, and how each was obtained

Obtained from source in this worktree, reproduced commands included:

- **17 registered wiki rule functions.**
  ```
  $ grep -c '^  { rule: check' packages/wiki/src/linter/index.ts
  17
  $ grep -c '{ rule:' packages/wiki/src/linter/index.ts
  21
  ```
  The second pattern is the loose one, and it is why the first is anchored: four of its 21 lines are
  not registry entries — the two `ReadonlyArray<{ rule: … }>` type declarations at `:123` and `:128`,
  the return type at `:529` and the map at `:531`. The anchored form matches only entries that begin
  at the registry's own indent, and `17` is that command's literal output. This is what
  `declaredRuleTiers()` (`index.ts:529`) enumerates.
- **26 distinct emitted wiki rule-id strings.**
  ```
  $ { for f in $(ls packages/wiki/src/linter/*.ts | grep -v test); do grep -ho 'rule: "[^"]*"' "$f"; \
      grep -ho '^\(export \)\?const [A-Z_]*RULE = "[^"]*"' "$f" | sed 's/.*= //'; done } \
    | sed 's/rule: //' | tr -d '"' | sort -u | wc -l
  26
  ```
  **Why the two wiki numbers differ:** 17 is the number of *dispatch entries* the linter runs; 26 is
  the number of distinct `rule:` **string literals those entries can emit**. A single rule function
  can emit several ids (`checkPendingEmbeddings` emits `"pending-embeddings"` and
  `"quarantined-embeddings"`; `checkEventChain` emits eight event ids — `"event-chain-broken"`
  plus seven `"event-store-*"`; `checkOrphanedPages`
  emits `"orphaned-page"` from two sites). A UI that groups by rule id groups by the **26**, not the
  17; a UI that wants "which rule ran" has the 17 function names from `declaredRuleTiers()`.
- **12 kg rule ids in the census, 14 exported rule-id constants (11 deterministic + 3 semantic).**
  ```
  $ grep -rho 'export const KG_[A-Z_]*RULE = "[^"]*"' packages/llmwiki-kg/ts/src/core/lint/*.ts packages/llmwiki-kg/ts/src/core/rdf/rules.ts | wc -l
  14
  $ sed -n '136,149p' packages/llmwiki-kg/ts/src/core/lint/rule-tier-census.test.ts | grep -c '^  KG_'
  12
  ```
  The census list is `packages/llmwiki-kg/ts/src/core/lint/rule-tier-census.test.ts:135-149`
  (`/** The twelve rules the census covers, each id named by the constant its own module exports. */`),
  and the `sed` above prints exactly that array so the second count is the array's own length. Two
  exported constants are not in that array: the semantic alternate (`kg.semantic-type-mismatch`,
  `semantic-contradiction.ts:88`), which the census reaches through the primary id, and the prose
  rule (`prose-contradiction`, `prose-contradiction-rule.ts:38`), a semantic rule whose threat is the
  producer's written judgement (always `MEDIUM`, never a rule default) and which is pinned in its own
  case beside the table instead of a census row; `kg.semantic-node-conflict` was removed by
  `odd/tasks/node-pass-cull.md` S1.
  **The exported-constant count moved to 14 when the prose rule landed (T3):** the eleven deterministic
  `kg.*` ids are unchanged (the cardinality adapter's one rule split into two in an earlier slice),
  and the semantic set is now three (`kg.semantic-contradiction`, `kg.semantic-type-mismatch`,
  `prose-contradiction`). Each count in this note is the literal output of the command above it.
- **No per-dimension lint test script exists in any `package.json`.** Reproduced search:
  ```
  $ grep -rn "lint" package.json packages/wiki/package.json \
      packages/llmwiki-kg/ts/package.json packages/api/package.json packages/foundation/package.json \
    | grep -v eslint
  package.json:42:    "lint": "node scripts/lint-ratchet.ts",
  package.json:43:    "lint:update": "node scripts/lint-ratchet.ts --update",
  packages/wiki/package.json:9:    "lint": "node ../../scripts/package-tasks.ts lint --package @repo/wiki",
  packages/llmwiki-kg/ts/package.json:34:    "lint": "node ../../../scripts/package-tasks.ts lint --package @repo/kg",
  packages/api/package.json:9:    "lint": "node ../../scripts/package-tasks.ts lint --package @repo/api",
  packages/foundation/package.json:9:    "lint": "node ../../scripts/package-tasks.ts lint --package @repo/foundation",
  packages/foundation/package.json:25:    "#lint-threat": "./src/lint-threat.ts",
  packages/foundation/package.json:26:    "#lint-verdict": "./src/lint-verdict.ts",
  ```
  Every `lint` script is the ESLint ratchet; none of them runs tests. There is no `test:lint`, no
  `test:wiki-lint`, no `test:kg-lint` anywhere.
- **Corrected from an earlier exploration pass.** That pass reported "18 wiki rules" and a
  test-command chain (`node scripts/package-tasks.ts test --package … && …`). Source refutes both:
  the registry holds 17 entries, and `scripts/package-tasks.ts` is a single task runner
  (`node scripts/package-tasks.ts <test|lint|typecheck|fallow> --package <@repo/name>`), not a
  chain, and it derives tests from the import graph rather than a path list.

---

## 3. How each is invoked

### Reachable by a client today

| operation | transport | exact path / tool | request | response | source |
|---|---|---|---|---|---|
| ingest (sync) | HTTP | `POST /api/ingest` | `IngestRequest` body | `200` `{...IngestResult, compiled, compileBusy?}` | `packages/api/src/host/api.ts:898-902`, `:426-461` |
| ingest (async) | HTTP | `POST /api/ingest` with `"async": true` | `IngestRequest` body | `202` `IngestJobAccepted` | `api.ts:216-255` |
| job list | HTTP | `GET /api/ingest/jobs` | `?stackId=` optional | `200 { jobs: IngestJob[] }` | `packages/wiki/src/viewer/api-ingest-jobs.ts:53`, `:220-243`, `:268` |
| job status | HTTP | `GET /api/ingest/jobs/:jobId` | `?stackId=` optional | `200 IngestJob` (with `withStatusReason`) | `api-ingest-jobs.ts:331-343`, `status.ts:257` |
| job retry | HTTP | `POST /api/ingest/jobs/:jobId/retry` | none | `202 IngestJobAccepted` (a new job) | `api.ts:822-857`, `handleRecoveryRoute` `:865-878` |
| job delete | HTTP | `DELETE /api/ingest/jobs/:jobId` | none | `200 { deleted: true, jobId }` | `api.ts:770-799` |
| compile | HTTP | `POST /api/compile` | none (query `?stackId=`) | `200 {...CompileResult, dimensions}` or `409 busy` | `api.ts:903-907`, `:512-543` |
| **wiki lint** | HTTP | `POST /api/lint` | none (query `?stackId=`) | `200 LintSummary` (`errors`, `warnings`, `info`, `results`, `health`) | `api.ts:604-611` |
| corpus health | HTTP | `GET /api/health` | none | `200 ViewerHealthResponse` incl. `lint: LintCacheEntry \| null` | `packages/wiki/src/viewer/server.ts:314`, `:623-626`, `viewer/health.ts:20-46` |
| wiki lint | MCP | tool `lint_wiki` | `{ stackId }` | `LintSummary` as one JSON text block | `packages/wiki/src/mcp/wiki-read-tools.ts:370-408` |
| kg lint | MCP | tool `lint_kg` | `{ stackId }` | `KgLintResult` serialised, accepted findings dropped | `packages/llmwiki-kg/ts/src/mcp/tools.ts:457-466`, `mcp/lint-kg.ts:265-285` |
| kg findings list | MCP | tool `list_findings` | `{ stackId }` | findings report | `mcp/tools.ts:492-500` |
| kg accept finding | MCP | tool `accept_finding` | `{ stackId, findingId }` | acceptance result | `mcp/tools.ts:471-489` |
| SDK | library | `createWiki().lint()` / `.lintByTier()` | — | `Promise<unknown>` | `packages/wiki/src/sdk/core-types.ts:202`, `:204`; `sdk/core.ts:205-207` |

`POST /api/lint` calls the whole-corpus linter and nothing else — `api.ts:609`
(`writeJson(res, 200, await lint(root, buildIngestEnv(named.value)));`). It reads no body and writes
nothing (`api.ts:585-587` documents both).

### Internal-only (no client surface)

| operation | how it is reached | why internal |
|---|---|---|
| `POST /stacks/:stackId/documents/:doc_id/ingest` | KG Express router (`routes/ingest/router.ts:192`), API-key guarded (`:190` `router.use(deps.apiKey)`) | `x-internal: true` in the OpenAPI artifact (5 occurrences, `docs/openapi/ingest.openapi.json`) |
| `POST /stacks/:stackId/documents/:doc_id/compile` | KG Express router (`:196`) | same; this is where `lintCompile` → `lintKgStack` gate runs (`compile-chunks.ts:400`). Since T1 of `recompile-all-kg` it also takes the per-document compile lock and answers `409 {error:{code:"busy",message:"another compile is in progress"}}` when it is held (`compile.ts:614-636`). |
| `POST /stacks/:stackId/compile-kg` | KG Express router (`:199`), same API-key guard | same; runs the identical compile phase (and its `lintCompile` gate) once per live document through `compile-document-core.ts` |
| `runIngestJob` | `packages/wiki/src/services/ingest/jobs/run.ts:505` (exported, called only by `api.ts:254`) | function, not a route |
| `ingestDimensions` | `packages/wiki/src/dimensions/coordinator.ts:1189` (exported) | function |
| `ingestSourceWithDimensions` | `packages/wiki/src/services/ingest/service.ts:807` (exported) | function |
| `classifyDocumentThreats` | consumed through `threatClassifierOf` (`service.ts:679`) on the file authority, and called by the wiki dimension's `commit` (`dimensions/wiki/store-dimension.ts:453`) | function |
| `lintBothViews` | `packages/wiki/src/linter/index.ts:550` | **no production caller**: `grep -rn "lintBothViews" --include=*.ts . | grep -v '\.test\.'` returns only the declaration |
| `writeLintCache` | `packages/wiki/src/linter/cache.ts:210` | **no production caller**: see §8 |

### OpenAPI artifact

`docs/openapi/ingest.openapi.json` exists, `"title": "Ingest flow — host /api surface and the
internal KG pipeline"`. It models `/api/ingest`, `/api/compile`, `/api/lint`,
`/api/ingest/jobs`, `/api/ingest/jobs/{jobId}`, `/api/ingest/jobs/{jobId}/retry`,
`/api/ingest/resolutions`, `/api/ingest/resolutions/{token}/preview`,
`/api/ingest/resolutions/{token}/justify`, `/api/ingest/resolutions/{token}/reject`, and the five
`/stacks/...` operations marked `x-internal: true` — `/stacks/{stackId}/documents/{docId}/ingest`,
`/stacks/{stackId}/documents/{docId}/compile`, `/stacks/{stackId}/compile-kg`,
`/stacks/{stackId}/documents/{documentId}` and `/stacks/{stackId}/classification-log/prune`.
That is all 15 paths the file declares, and `grep -c 'x-internal": true' docs/openapi/ingest.openapi.json`
prints `5` for the last five. Its own `info.description` records the asymmetry in the same terms
this document does: "only a `kg`
-origin HIGH may form a blocking verdict (`BLOCKING_DIMENSIONS`,
packages/wiki/src/dimensions/blocking-eligibility.ts:40)".

A second OpenAPI file exists at `packages/llmwiki-kg/ts/oracle/contracts/openapi.json`, and it is a
**different contract, not a copy of this one**: its title is `AKS Reference Server`, it declares
**20** paths in total, and these are a representative selection rather than the full list —
`/aks/v1/backfeed/approve`, `/aks/v1/entities`, `/aks/v1/pages`, `/aks/v1/traverse`, `/health`,
`/stacks`, `/stacks/{stack_id}`, `/stacks/{stack_id}/documents`,
`/stacks/{stack_id}/documents/{doc_id}/ingest`, `/stacks/{stack_id}/synthesize-descriptions`. What
holds over all 20 is the part that matters here: it contains **no**
`/api/...` path at all, and it never mentions `BLOCKING_DIMENSIONS`:

```
$ grep -c '"/api/' packages/llmwiki-kg/ts/oracle/contracts/openapi.json
0
$ grep -c BLOCKING_DIMENSIONS packages/llmwiki-kg/ts/oracle/contracts/openapi.json
0
$ grep -c BLOCKING_DIMENSIONS docs/openapi/ingest.openapi.json
4
```

`grep -c` answers `0` and exits 1 when it counts nothing; the printed number is the answer in every
row above.

The two path totals those paragraphs state are the length of each file's `paths` key:

```
$ node -e 'const j=require("./docs/openapi/ingest.openapi.json"); console.log(Object.keys(j.paths).length)'
13
$ node -e 'const j=require("./packages/llmwiki-kg/ts/oracle/contracts/openapi.json"); console.log(Object.keys(j.paths).length)'
20
```

Beyond those two negative facts, it is not evidence for anything in this document and is not a source
for the ingest surface.

---

## 4. Result shape

### wiki finding — `LintResult`

`packages/wiki/src/linter/types.ts:8-35` (fields verbatim):

```ts
export interface LintResult {
  rule: string;
  severity: "error" | "warning" | "info";
  file: string;
  message: string;
  line?: number;
  entityType?: string;
  readonly threat?: Threat;
}
```

Field by field, for the renderer (the field declarations above are copied verbatim; the doc
comments that sit between them in source are elided for length):

- **severity**: literal union `"error" | "warning" | "info"` (inline in the field, `types.ts:10`).
- **rule code**: `rule: string` — a free string; the literals are the 26 ids in §2.
- **message**: `message: string`.
- **location**: `file: string` **required**, `line?: number` **optional**. No node id, no subject.
- **threat**: `readonly threat?: Threat`, optional, and **absent except on a finding produced by a
  deterministic registered rule**, which stamps the tier it declares. Read it only through `threatOf`
  (`packages/foundation/src/lint-threat.ts`); an absent value means **no tier was assigned** — never
  `LOW` — because the `severity -> threat` table that used to answer `LOW` at all three severities
  was deleted with its only caller.
- **no tier on the finding**: the tier is declared per *rule* in the registry
  (`linter/index.ts:90-131`), not per finding. `ThreatBearing.tier` is optional and a plain `string`
  for exactly this reason (`lint-threat.ts:136-141`).

### which rule declares which tier, and why

The tier is a property of a RULE, so it is declared once per rule in both dimensions —
`packages/wiki/src/linter/rule-threats.ts` (keyed by rule id, read by the registry) and
`packages/llmwiki-kg/ts/src/core/lint/rule-catalog.ts` (a `Record<DeterministicRuleId, Threat>`).
Registering a deterministic rule without a tier is a **compile error** in both: the wiki registry's
entry type requires `threat` exactly when `tier` is `"deterministic"`, and the KG map is total over
the ids its tuple names.

The criterion, applied identically on both sides:

- **`HIGH`** — a finding whose remedy requires a HUMAN RULING before an ingest may proceed. In this
  system `HIGH` is the tier that refuses a run (`BLOCKING_DIMENSIONS = ["kg"]`,
  `dimensions/blocking-eligibility.ts:40`), so it is a product decision about who stops the run and
  never merely a statement about how bad the graph looks.
- **`MEDIUM`** — the graph asserts something its own model denies, or a structural check the
  declaration would have enabled cannot run at all.
- **`LOW`** — information about the model or the corpus, asserting nothing false.

| rule id | tier | why |
| --- | --- | --- |
| `kg.ontology-acyclicity-undeclared` | `MEDIUM` | with no type declared acyclic, NO cycle can be judged — the check is INAPPLICABLE rather than a verdict, and it fires on the common case, so `HIGH` would refuse every such ingest over a declaration no ruling on the document could fix |
| `kg.relationship-required-missing` | `HIGH` | the Stack's own declaration states a count and the graph does not meet it |
| `kg.relationship-max-count-exceeded` | `HIGH` | the same test over the other bound: the declaration states a MAXIMUM and the graph asserts more, so the remedy is a human ruling on the same document — and it is a separate rule because the fact is an EXCESS, never an absence |
| `kg.type-undeclared` | `MEDIUM` | rows carry a class the declaration defines nowhere |
| `kg.relationship-domain-range` | `MEDIUM` | a row connects classes its own type does not permit |
| `kg.relationship-cycle` | `MEDIUM` | a cycle exists in a type the declaration calls acyclic |
| `kg.orphan-entity-rejected-only` | `MEDIUM` | the graph claims a connection and every stored fact under the claim was refused |
| `kg.orphan-entity` | `LOW` | a gap in the graph, asserting nothing false |
| `kg.missing-relation` | `LOW` | two entities co-occur unchained: a possibility, not a false claim |
| `kg.type-unused` | `LOW` | the declaration is ahead of the corpus |
| `kg.relationship-unattributed-result` | `LOW` | a coverage diagnostic about the projection |
| `broken-wikilink` | `MEDIUM` | the page asserts a link that does not resolve |
| `broken-citation` | `MEDIUM` | the page cites a source the corpus does not hold |
| `schema-cross-link-minimum` | `MEDIUM` | the page is below the minimum its own schema declares |
| `journal-health` | `MEDIUM` | the journal states a history its store cannot substantiate |
| `event-chain-broken` | `MEDIUM` | the same, over the event store's nine integrity states |
| `orphaned-page`, `missing-summary`, `duplicate-concept`, `empty-page`, `orphan-concept`, `missing-link`, `malformed-claim-citation` | `LOW` | observations about the corpus or the model |

The KG semantic rules (`kg.semantic-contradiction`, `kg.semantic-type-mismatch`,
`prose-contradiction`) declare **no
default and are absent from the map**: their tier is the
engine's per-finding judgement (the prose rule's is a written `MEDIUM` judgement, never `HIGH` and
never blocking). The wiki `provider-judgement` and `derived-view` entries declare
none either — a model's verdict belongs to the model, and a lagging derived view has no gravity to
state — so their findings stay untiered and are counted in `untieredCount`. For the same reason a
`malformed-claim-citation` finding produced by the classifier (`classifyDocumentThreats`) carries no
threat: that producer calls the rule directly, outside the registry that stamps it.


### wiki aggregate — `LintSummary`

`packages/wiki/src/linter/types.ts:37-51` (fields verbatim):

```ts
export interface LintSummary {
  errors: number;
  warnings: number;
  info: number;
  results: LintResult[];
  readonly health?: import("./health.js").HealthReportV1;
}
```

Counts: `errors`, `warnings`, `info` (built in `summarize`, `linter/index.ts:150-158`), plus
`results`. **There is no `verdict`, no `decision`, no `blocked`, no `status` field.**

The tiered variant adds grouping only: `TieredLintReportV1`
(`packages/wiki/src/linter/tiers.ts`), with `LintTierV1` and `TieredResultGroupV1` — same findings,
grouped by the rule's declared tier.

The health block carries eight named axes, `packages/wiki/src/linter/health.ts:64-67`:

```ts
export type HealthAxisIdV1 =
  | "A1-coverage" | "A2-freshness" | "A3-fake-source"
  | "A4-broken-wikilink" | "A5-link-graph"
  | "A6-orphan-concept" | "A7-missing-link" | "A8-duplicate-title";
```

### kg finding — `KgFinding`

`packages/llmwiki-kg/ts/src/core/lint/findings.ts:139-296` (declarations verbatim; the doc comments
between them are elided):

```ts
export type KgSeverity = "error" | "warning" | "info";
```
```ts
export type KgTier = "deterministic" | "provider-judgement" | "derived-view";
```
```ts
export type KgFindingClass = "entity" | "relationship";
```
```ts
export type FindingEngine = "semantic" | "deterministic";
```
```ts
export type FindingAssumption = "closed-world" | "open-world";
```
```ts
export interface KgFinding {
  readonly rule: string;
  readonly severity: KgSeverity;
  readonly tier: KgTier;
  readonly class: KgFindingClass;
  readonly subject: string;
  readonly message: string;
  readonly engine: FindingEngine;
  readonly assumption: FindingAssumption;
  readonly threat?: Threat;
  readonly confidence?: number | undefined;
  readonly classification?: string | undefined;
  readonly severityBand?: string | undefined;
  readonly explanation?: string | undefined;
}
```
```ts
export interface KgIdentifiedFinding extends KgFinding {
  readonly id: string;
}
```

Field by field:

- **severity**: `KgSeverity`, same three literals as the wiki, held equal by
  `packages/api/src/kg-lint-shape-compatibility.test.ts`.
- **rule code**: `rule: string`, the `kg.*` constants in §2.
- **message**: `message: string`.
- **location**: `class` + `subject`, both **required**; **no `file`, no `line`** (the header states
  the divergence: "a graph row has no file", `findings.ts:20-21`).
- **tier**: required, `KgTier`.
- **engine / assumption**: required; today every shipped rule answers `deterministic` +
  `closed-world` (`findings.ts:179-207`).
- **confidence / classification / severityBand / explanation**: optional, present only on a
  semantic judgement.
- **id**: on `KgIdentifiedFinding` only — `kgf:` plus sixteen hex characters
  (`findings.ts:294-297`).
- **threat**: optional and stored, never derived; read through `threatOf`.

### kg aggregate — `KgLintResult`

`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:83-143`, structural portion (doc comments
elided):

```ts
export interface KgLintResult {
  readonly findings: readonly KgIdentifiedFinding[];
  readonly verdict: LintVerdict<KgIdentifiedFinding>;
  readonly axes: readonly HealthAxisRecord[];
}
```

`verdict` is the one global status, `packages/foundation/src/lint-verdict.ts:104` and `:116-134`
(quoted byte-for-byte):

```ts
export type LintDecision = "proceed" | "review" | "dismiss";
```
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

`dismiss` is declared and produced by nothing (`lint-verdict.ts` header, "Why `dismiss` is declared
here and produced nowhere"). `review` requires a non-empty `causes` — a refusal with no cause is a
type error.

The nine axis records, in fixed order, are pinned by
`packages/llmwiki-kg/ts/src/core/lint/lint-stack.test.ts` `PINNED_AXIS_ORDER`: `A5-orphan-entity`,
`A6-missing-relation`, `A7-duplicate-entity`, `A8-type-undeclared`, `A8-type-unused`,
`A9-relationship-domain-range`, `A10-graph-cycles`, `A11-type-composition/entities`,
`A11-type-composition/relationships`.

### Is there a shared field set a single renderer could draw from?

**Partially, and not enough.** Shared, same name and same union: `rule`, `severity`, `message`,
`threat` (optional on both). Different, and not reconcilable without a mapping layer:

| concern | wiki | kg |
|---|---|---|
| location | `file: string` + `line?: number` | `class` + `subject`, no file/line |
| provenance | per-rule tier in the registry, not on the finding | `tier` on every finding |
| trust | — | `engine`, `assumption`, `confidence`, `classification`, `severityBand`, `explanation` |
| identity | — | `id` (`kgf:…`) |
| challengeable | — | `accept_finding` by `id` |

**Missing on the wiki side:** `tier` (on the finding), `engine`, `assumption`, `confidence`, `id`,
`class`, `subject`, `verdict`, `decision`, `blocked`. **Missing on the kg side:** `file`, `line`.

### The construction site that matters most: kg findings ported into a wiki shape

On the wiki ingest path, KG findings do **not** arrive as `KgIdentifiedFinding`. They are converted
inline, `packages/wiki/src/dimensions/kg/index.ts:883-890`:

```ts
function portFindings(findings: readonly KgIdentifiedFinding[]): readonly LintResult[] {
  return findings.map((finding) => ({
    rule: finding.rule,
    severity: finding.severity,
    file: `${finding.class}:${finding.subject}`,
    message: finding.message,
    ...(finding.threat === undefined ? {} : { threat: finding.threat }),
  }));
}
```

So in a job record, a KG finding's `file` is literally `"entity:<subject>"` or
`"relationship:<subject>"`, and `id`, `tier`, `engine`, `assumption`, `confidence`,
`classification`, `severityBand`, `explanation` are **gone** (the function's own doc says so at
`kg/index.ts:866-882`). No `KgIdentifiedFinding` is ever reachable from a job read.

### The ingest observation — the other inline shape

`packages/wiki/src/dimensions/coordinator.ts:331`:

```ts
export interface IngestLintObservation {
  readonly decision: LintDecision;
  readonly findings: readonly LintResult[];
}
```

No count, no `blocked`, no grouping by rule. `decision: "proceed"` beside a non-empty `findings`
is normal and documented at `coordinator.ts:316-321`: the decision is computed over the `kg`-origin
subset only, while `findings` carries the whole report.
Findings are stamped at RUNTIME with a `dimension` property naming the run that produced them
(`coordinator.ts:157-160`; the classifier's stamp at `:977`), though it is OPTIONAL on the declared
stamped shape (`provenance.ts:56` `StampedFinding`), so a survivor a `suppressResolved` hook rebuilds
with no id arrives unstamped (`provenance.ts:103-107`, `reconcileWithReport` `:113-119`); `LintResult`
declares no `dimension` (`coordinator.ts:323`), and nothing on the row path reaches that state.

### Blocking asymmetry, from the type side

**No wiki result type carries a verdict/decision field** — `LintResult` (`types.ts:8`),
`LintSummary` (`types.ts:37`), `LintCacheEntry` (`cache.ts:51`). Reproduced search:

```
$ grep -rn "LintVerdict" packages/wiki/src/linter/
(no output, exit 1)
```

Therefore **no wiki "rejected" state can be typed**, let alone produced. A wiki finding is
**report-only** — say that word in the UI. The only typed verdict in the system is
`KgLintResult.verdict` / `JobLintState.verdict`, and on the wiki ingest path both are computed over
`kg`-origin findings alone (`blocking-eligibility.ts:40`, `coordinator.ts:905`).

---

## 5. Persistence

### The job record — `wiki.ingest_job`

DDL, `packages/wiki/src/dimensions/wiki/migration_wiki_jobs.sql:34-57` (columns verbatim):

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
    primary key (stack_id, job_id)
);
```

The full `IngestJob` snapshot lives in `payload jsonb`; `ingest_status` and `compile_status` are
promoted out for filtering. `payload.lint` is `JobLintState` when a linter observed the run — a
classifier the caller supplied, or the `wiki` dimension reporting from its own `commit` — and
**absent** otherwise (`IngestJob` is `types.ts:317-396`; the field itself is `types.ts:340`).

**Written outside any dimension transaction, one own transaction per write.**
`packages/wiki/src/services/ingest/jobs/job-store.ts:91-117` calls `withTenant(db, stackId, …)`,
which opens its own `db.transaction` (`packages/wiki/src/dimensions/wiki/page-store.ts:184-187`)
unless a caller transaction is supplied — and the job writer supplies none. The upsert only moves
forward (`job-store.ts:112-114`: `where ingest_job.updated_at <= excluded.updated_at`).

### What survives a refusal versus what rolls back

- **Survives**: the job row itself — written in its own transaction, after the dimension transaction
  ended (`run.ts:542` records the report, `:550-561` settles `status: "failed"` with `lint`).
- **Rolls back**: every `wiki`/`kg` row written in `commitInOneTransaction`
  (`coordinator.ts:485-508`) — both dimensions, one transaction, one rollback.
- A **held** refusal also writes a resolution record outside the tables
  (`service.ts:285` `createPendingResolution`, implemented as an atomic file write at
  `packages/wiki/src/services/resolution/pending-store.ts:319-344`), and returns its `pending.token`.

### What is computed and discarded

**Per-dimension lint *counts* are persisted, and — since `findingsByDimension` — a TRIMMED, CAPPED
page of the findings themselves.** What is written is the aggregate scalars plus, additively, one
count-bearing entry per dimension and one bounded page per dimension,
`packages/wiki/src/services/ingest/jobs/run.ts:715-752`:

```ts
function lintStateFor(
  decision: LintDecision,
  findings: readonly LintResult[],
  blocked: boolean,
  dimensions: readonly DimensionOutcome[] | undefined,
  corpusLint?: readonly AfterCommitLintOutcome[],
): JobLintState {
  const stamped = mergeCorpusFindings(findings as readonly ReportedFinding[], corpusLint);
  const { buckets, unstampedCount } = findingsByDimensionOf(stamped);
  const byDimension = byDimensionOf(buckets, dimensions, blocked, corpusMeasurementOf(corpusLint));
  const { counts, untieredCount } = findingsByThreatOf(stamped);
  return {
    verdict: decision,
    findingsByThreat: counts,
    findingCount: stamped.length,
    untieredCount,
    blocked,
    byDimension,
    findingsByDimension: findingsPagesOf(buckets, byDimension),
    unstampedCount,
  };
}
```

The completeness of each dimension's OWN counts is stamped by `dimensionLintStateOf` (`:519`), the
one function that builds a `DimensionLintState`: `byDimensionOf` hands each one its not-measured
reason, and the page constructor beside it sets no status of its own.

`corpusLint` is the POST-COMMIT report — see "The corpus lint runs at `afterCommit`", below — and it
is `undefined` on every path that ran none, in which case `mergeCorpusFindings` returns the very array
it was given and every count above is what it was before the field existed.

`JobLintState` (`types.ts:500-641`): `verdict: LintDecision`; `findingsByThreat:
Readonly<Partial<Record<Threat, number>>>`; `findingCount: number`; `untieredCount: number`;
`blocked: boolean`; and, added beside those five and not changing any of them, `byDimension?:
Readonly<Partial<Record<DimensionName,
DimensionLintState>>>`, `unstampedCount?: number` and `findingsByDimension?: Readonly<Partial<Record<
DimensionName, DimensionFindingsPage>>>`. An absent threat level means **not observed**,
never zero (`types.ts:528`, and the field it documents), and the record's presence versus absence is the only way to tell
"lint ran and found nothing" from "lint did not run" (`types.ts:472-497`).

`unstampedCount` is **optional on read and always present on write**: every settled record this build
writes carries it, `0` included, so an absent member can only be a row of an earlier vintage — see the
cutover record under "`byDimension`, exactly as measured", below.

**`untieredCount` is REQUIRED on records written from now on, and an OLD row does not carry it at
all.** `wiki.ingest_job.payload` is never deleted and reads are typed access with no runtime schema,
so the declaration describes what this build writes: a reader of an older row must treat
`untieredCount` as UNKNOWN, never as `0`. Those older rows keep the fabricated `LOW` counts on
`findingsByThreat` forever — there is no migration, and these counts change meaning only for records
written from now on — so a reader comparing an old job with a new one sees `{ LOW: n }` where the new
one shows `untieredCount: n`. That difference is the correction, not a regression.

**`byDimension`, exactly as measured:**

- Both new members are **optional**, and they were added beside the four aggregate members, whose
  meaning is unchanged, so an old client reads this record as it always did.
- `DimensionLintState` (`types.ts:259-354`) is `{ findingCount, findingsByThreat, measurement?,
  blocked, skippedReason? }`. There is **no per-dimension `verdict`**, and there will not be one: it
  does not exist in the process. `measurement` is where a dimension's OWN counts say whether they are
  a complete measurement (see the section below); it is the only completeness claim on this record.
- `byDimension` **absent** = the build predates the field. `byDimension: {}` = the record measured no
  dimension at all, which is what the file-authority ingest reports — it has no dimension report to
  measure (`packages/wiki/src/services/ingest/service.ts:485-496`).
- A **present entry carrying `skippedReason`** = that dimension DID NOT RUN, and the reason says why.
  A **present entry with NO `skippedReason`** = the report says it ran, OR the dimension contributed
  findings — the absence of a reason does not by itself mean it ran. Where it ran and nothing was
  found, `findingCount: 0` is a measurement ("ran and found nothing"), and the two are never the same
  wording.
- **Precedence: the findings outrank the skip status.** A bucket that carries findings is always
  counted under that dimension and NEVER carries `skippedReason` — a stamped finding is evidence that
  its dimension contributed, whatever the dimension's own report says happened to it — so
  `skippedReason` appears only beside zero counts.
- `blocked: false` on a dimension means it does not participate in the gate at all, never "it
  passed". `wiki` is always `false`, because `BLOCKING_DIMENSIONS` is `["kg"]`
  (`packages/wiki/src/dimensions/blocking-eligibility.ts:40`).
- At the job layer the observable `skippedReason` values are `disabled`, `not-attempted` and
  `declined`. `not-in-route` never arrives here: the async ingest's `route` is the constant
  `INGEST_DIMENSIONS`. It stays in the union because another caller composes a narrower route
  (`compileReportOf`, `packages/api/src/host/compile-report.ts:80`), not because it is reachable at
  this layer.
- Reconciliation: `Σ byDimension[*].findingCount + (unstampedCount ?? 0) === findingCount`, and the
  same sum per threat bucket for the STAMPED findings (an unstamped finding's own class is not on the
  wire). `unstampedCount` is ALWAYS written by the lint route, `0` included: the count is measured over
  this run's own findings, so a zero there is a measurement and never a claim nobody made. An ABSENT
  `unstampedCount` therefore means only a row written before the member existed — or one written inside
  the cutover window below — and never a measured zero. A reader treats absence as unknown and takes no
  `?? 0` as a measurement; the `?? 0` in the sum above is arithmetic for exactly those old rows.
- Reconciliation, per dimension and on the aggregate:
  `Σ findingsByThreat.values + untieredCount === findingCount`. Both numbers come out of ONE pass over
  the same list (`findingsByThreatOf`, `lint-findings.ts`), so the equality is structural: a finding
  either carries a `threat` and is counted under that level, or carries none and is counted in
  `untieredCount`.

**Cutover record for `unstampedCount`.** The member was introduced in `aa6fc0b4` (author date
`2026-11-29 00:51:10 -0500`), and **that build omitted a measured zero**: its producer wrote the member
only when the count was non-zero. The emission became conditional-to-unconditional at the commit titled
`fix(lint): always emit unstampedCount` on branch `fix/unstamped-count-always-emitted` — named by subject
rather than by sha, because a commit cannot name its own. The two meanings of absence are therefore NOT
the same on both sides of that cutover: **before it, an absent `unstampedCount` is ambiguous between "not
yet computed" and "measured zero and withheld"; after it, absence means historical absence only** (a row
written before `aa6fc0b4`). Any population claim of the form "a record written after the member's
introduction carries it" is **false for the window between `aa6fc0b4` and the cutover**: those rows can
lack a member they were entitled to carry, and no reader can tell them from pre-member rows.

**`findingsByDimension`, exactly as measured:**

The field that answers the question the counts cannot. `byDimension` says how much a dimension found;
this says WHICH findings — and it arrives BESIDE the buckets rather than widening them, so every
count keeps the meaning above. `DimensionFindingsPage` (`types.ts:447-454`) is `{ findings,
truncated, omittedCount }`.

**There is no completeness member on this type, and that is a decision.** `findings` and
`omittedCount` are derived from the SAME stamped set as `byDimension[d].findingCount`, so a page is
complete exactly when the count beside it is: the status lives ONCE, on `byDimension[d]`, beside the
number a panel draws, and a second copy here would be two sources of truth that can disagree about
one measurement. The consequence is stated rather than hidden: **a page read in isolation carries no
completeness claim**, and a client holding only a page reads the state it belongs to.

- `findings` is the list, in the trimmed shape `JobLintFinding` (`types.ts:390-403`): `rule`,
  `severity`, `threat`, `message`, `file` and an optional `line` — ONE substrate and no more. A graph
  finding's substrate arrives PACKED into `file` as `class:subject`, because that is what the port
  produces (`portFindings`, `packages/wiki/src/dimensions/kg/index.ts:883`), so a consumer holding a
  graph finding cannot tell its table from a path without parsing that string. `subject` and `class`
  are NOT declared beside it on purpose: nothing populates them across this port, and an unpopulated
  field is a promise the wire does not keep — separating them is the named follow-up FU1
  (`odd/tasks/job-lint-findings-detail.md`). `threat` is COPIED, and OMITTED when the finding
  declares none — the key is absent, never `threat: undefined` and never a filled-in default — so an
  absent key means *no tier was assigned*, exactly as it does on a `LintResult`. Dropped on purpose
  and staying dropped: `engine`, `assumption`,
  `confidence`, `classification`, `severityBand`, `explanation`, `id`, `tier` — a list needs none of
  them.
- `truncated` says the cap dropped something; `omittedCount` says how much, and it is `0` — a
  MEASUREMENT, not an omission — on a page that fits. Together they let a client render "showing the
  kept count of N" from `byDimension[d].findingCount`, without recomputing N.
- **Key presence follows `byDimension`, with one addition.** `findingsByDimension` **absent** = the
  build predates the field, never "empty". Inside a present record a dimension gets a page when it
  RAN, and **no key at all** when it did not: a page of `{ findings: [], truncated: false,
  omittedCount: 0 }` beside a `skippedReason` is a present key that LIES — it says nothing was found
  where the truth is that nothing looked. A dimension that ran and found nothing keeps its page, and
  it is empty because there is nothing to list.
- **Ordering happens in the PRODUCER, before the cap, and the two are one operation**
  (`findingsPageOf`, `lint-findings.ts`): threat descending (`HIGH`, `MEDIUM`, `LOW`) with an
  UNTIERED finding last, then `rule` ascending, then `file` ascending, every comparison by CODE UNIT
  and never by `localeCompare`. A client that sorts a capped list is not showing the most severe N — it is showing
  the first N that arrived, then sorted, and the rest were dropped before anything could order them.
- **The cap is 1000 per dimension** (`MAX_FINDINGS_PER_DIMENSION`, `lint-findings.ts:151`), applied to the head of
  the ORDERED list, and it is the only bound on what a single job can add to `wiki.ingest_job.payload`:
  that table has no TTL, no row cap and no byte cap (`job-store.ts`, `reaper.ts`). 1000 rather than 50
  — the value was raised from 200 — because the real job that motivated the field carries 118
  findings, which must arrive whole. Raising the value moves the BOUND alone: the ordering, the
  `truncated` flag and the `omittedCount` arithmetic are the same operation they were at 200.
- **Measured, not estimated** — `JSON.stringify` of the page the real producer emitted, counted with
  `Buffer.byteLength` in the test process (`test/services/ingest-job-lint-findings.test.ts`): **50
  findings → 5,890 B; 118 → 13,865 B; 1000 → 117,942 B.** About 118 B per finding for a batch whose
  findings declare NO tier, which is the shape the wiki corpus produces today: one key less per
  finding than a page whose findings all declare one, and one key more than a graph row (which
  carries no `line`). The three figures are measured at the current cap, and the per-finding size is
  two bytes larger than the first measurement taken at 200 because the fixture's zero-padded rule
  names grew a digit when the batch crossed 999 (the rule is carried twice, in `rule` and in
  `message`).
- Reconciliation: `findings.length + omittedCount === byDimension[d].findingCount`, for every page
  present. It is ASSERTED in the tests and belongs in any client that reads the page. It is never
  asserted, thrown or repaired in the producer: a producer that throws on a reporting inconsistency
  turns a wrong panel into a lost ingest.
- **The refusal arm is a declared asymmetry.** A refused run's record is built from `verdict.causes`
  — the blocking-eligible subset, which is `kg` alone (`BLOCKING_DIMENSIONS`) — so a refused job
  carries a `wiki` page that is EMPTY BY CONSTRUCTION, not because the wiki found nothing. A client
  must not render that page as "the wiki was clean" on a refusal.

**`byDimension[d].contradictions`, exactly as measured:**

The SEMANTIC contradictions one dimension's post-commit assessment judged, on a member of their own
beside the counts and never inside them. `JobContradictionState` is `{ status, reason?, questions,
reported, omittedCount }` (`packages/wiki/src/services/ingest/jobs/types.ts`).

- **Why it is not a bucket of `findingsByThreat`.** The two sets are DISJOINT: the deterministic
  findings come from `lintKgStack` over the stored graph, and a judged contradiction comes from the
  semantic engine over the change set the compile committed, which persists its own rows to
  `kg_contradiction_findings` instead of composing them into the lint report
  (`stored-contradictions.ts` is a separate entry point, and `lintKgStack` still composes nothing).
  Counting one in the other would move `findingCount` and the equality it owes, so a contradiction is
  never counted there — the reconciliation `Σ findingsByThreat.values + untieredCount ===
  findingCount` is unchanged by this member.
- **`questions` is UNCAPPED, one entry per `HIGH`.** Capping it would be a question that is never
  asked: a panel shows the first N, the human answers those, and the next `HIGH` blocks forever with
  nobody told it exists. Each entry is `{ findingId, token?, rule, subject, message, threat }`:
  `findingId` is the `kgf:` handle `resolve_contradiction` takes, and `token` is the `res_` block
  handle `resolve_contradiction_block` takes, collected by the write that stored the finding and
  present only while the block is open. The finding travels with it — `message` quotes BOTH stored
  assertions verbatim, and `subject` is the pair's order-independent identity. A `HIGH` row the
  assessment sweep auto-retired (`status = 'auto_retired'`) asks nothing: it stays in the composed
  report as history with `questions: []` and no `token`.
- **`reported` carries the non-grave judgements, capped at the same 1000**
  (`MAX_FINDINGS_PER_DIMENSION`, `lint-findings.ts`) with `omittedCount` beside it and `0` when
  nothing was dropped. Ordering is threat descending, then `rule`, then `subject`, all by code unit,
  and it happens BEFORE the cap for the reason the findings page documents.
- **`status` says WHETHER the engine ran, and it is the only thing that does.** `evaluated` means the
  assessment ran to a result: empty `questions` and `reported` there are a VERIFIED clear, and that is
  the sentence a panel renders. `failed` means no judgement exists, the two lists are empty because
  nothing was judged, and `reason` carries ONE bounded line naming the cause class (`credentials`,
  `timeout`, `provider-error`, `budget-exhausted`, `assessment-failed`). Never a stack, never vendor
  text: this record is rendered and never deleted (`assessment-failure-cause.ts` states the rule).
  "sin contradicciones (verificado)" and "no se pudo evaluar" are therefore two different sentences,
  read off two different values.
- **Absence is UNKNOWN, never zero and never clear.** `wiki.ingest_job.payload` is never deleted, so
  an absent member means the record PREDATES the field, or no assessment ran (an engine the
  deployment never configured). A member written before `status` existed is the durability case:
  PRESENT, carrying the lists, and with NO status — it reads UNKNOWN, never `evaluated`, never clear.
  The guarantee "this job says whether the algorithm ran" covers records written from the commit that
  added `status` on.
- **The job SHOWS; it does not resolve.** Resolution stays where it was: `resolve_contradiction` and
  `resolve_contradiction_block` over MCP and their HTTP twins, with no job action.
- **The cost is paid ONCE per ingest.** The assessment bills a vendor at the compile, outside any
  transaction (`compile-lint.ts:21`), and every reader after that reads the rows it stored. Moving
  the VISIBILITY to this record therefore adds no billed call to any read path.

### The corpus lint runs at `afterCommit`, and what a NOT MEASURED page is

**The wiki corpus lint is a POST-COMMIT report, and this is the fact a client must know before it
reads any count.** The wiki dimension already runs ONE document-scoped rule inside its write
transaction (`classifyDocumentThreats`, `packages/wiki/src/dimensions/wiki/store-dimension.ts:453`),
and that stays: it is a pure regex scan over text already in memory. A CORPUS walk is a different cost
class, so it runs from `CommittedWrite.afterCommit` (`packages/wiki/src/dimensions/types.ts:330-333`),
which the coordinator invokes in `runProjections` (`packages/wiki/src/dimensions/coordinator.ts:649`)
with `const scope = { tx: undefined };` — there is no live handle to give it — and which
`ingestDimensions` reaches only AFTER `commitOrReport` returned (`coordinator.ts:1216` before
`:1231`), the latter being the only caller of the `db.transaction(...)` opened at `coordinator.ts:513`
with `{ tx }` at `:514`. **A throw in `afterCommit` therefore cannot roll back rows that already
committed**, which is why the corpus lint is required to be unable to throw at all.

**The lint is INJECTED into the dimension, never imported by it.** `linter/index.ts` reaches the
dimension factories (`linter/index.ts` → its page seams → `activation.ts` → `wiki/database.ts` →
`store-dimension.ts`), so a dimension module importing the linter closes an import cycle — measured,
not feared: the first shape of this change did exactly that and produced 20 new circular dependencies
in `fallow`'s zero-cycle gate plus a dimension that no suite mocking `activation.js` could construct.
So the direction is caller → dimension: `IngestDimensionsOptions.postCommitLint`
(`coordinator.ts:268`) carries a `CorpusLintRunner` (`dimensions/types.ts:221`), the coordinator hands
it to the hook as `AfterCommitHooks.lintCorpus` (`dimensions/types.ts:234`), the ingest service
composes it (`postCommitLint: lintCorpusAfterCommit`, `service.ts:667`), and the DIMENSION decides
when to call it — from `afterCommit` (`store-dimension.ts:466`), which is what keeps the invocation
after the commit. A route that composes no runner is not silently tolerated: the dimension reports
`not-measured` / `lint-failed` naming the missing runner rather than omitting the report.

**Neither failure mode may cost the ingest** (`packages/wiki/src/dimensions/wiki/corpus-lint.ts`): a
`lint()` that THROWS is caught, and one that outlives its wall-clock budget is ABANDONED
(`lintCorpusAfterCommit`, `:206`, over the race in `settleWithin`, `:139`). In both cases the job
settles exactly as it would have and the dimension's STATE declares its own counts **NOT MEASURED**
instead of
claiming a clean corpus. Abandoning means "stop waiting and discard the result": CPU work is not
interruptible in this runtime, so the budget bounds how long a caller waits, never how much CPU a
pathological corpus consumes.

**A lint that RESOLVES without a result is the third failure, and it is still a failure.** A `lint()`
whose promise resolves with `undefined`, or with an object that carries no `results` array, has
measured nothing; answering it with zero findings would render a NOT MEASURED page as a clean one, the
same forbidden reading as counting a value-less rejection as a measurement. `lintCorpusAfterCommit`
checks the resolved value (`resolvedResults`, `:187`) and reports `not-measured` / `lint-failed` with
the fixed sentence `the corpus lint resolved without a result`
(`RESOLVED_WITHOUT_RESULT_DETAIL`, `not-measured-detail.ts:90`), which is the same convention
`rejectionDetail` (`:74`) states for a rejection that carried nothing: the words stand in for a
failure the lint did not describe itself.

**The seam does not TRUST the runner's own contract.** `CorpusLintRunner` (`dimensions/types.ts:221`)

documents that it must not reject, and the shipped one keeps that promise — it turns a throw into data.
The dimension still guards the await (`postCommitCorpusLint`, `store-dimension.ts:118-136`) and
converts ANY rejection into the same `not-measured` / `lint-failed` outcome with the same bounded
`detail` (`rejectionDetail`, `not-measured-detail.ts:74`, which bounds a real error through `detailOf` at `:53` — one module that imports nothing, because a dimension → `corpus-lint.ts` edge re-closes the import cycle this injection exists to avoid). A documented precondition on a PLUGGABLE seam is exactly
where "never a lost ingest" would leak: an unhandled rejection would escape `afterCommit`, through
`runProjections` (`coordinator.ts:649`, which deliberately has no `try`), and fail a run whose rows are
already committed. The guard is defence at the composition boundary, not a replacement for the
runner's own handling, which the RED leg proves separately.

**The budget** is `CORPUS_LINT_BUDGET_MS = 5_000` (`corpus-lint.ts:64`), overridable through
`LLMWIKI_CORPUS_LINT_BUDGET_MS` (`:73`), resolved by `corpusLintBudgetMs` (`:111`) which falls back to
the constant on an absent, garbage or non-positive value rather than throwing. The answer is bounded
at BOTH ends of what a Node timer accepts: a fractional override between 0 and 1 is clamped UP to
`1`, never floored to `0`, because a zero budget would abandon every lint before it started and
report a healthy corpus as `lint-timeout`; and an override past `2_147_483_647` (`MAX_TIMER_DELAY_MS`,
`:84`) is capped there, because `setTimeout` stores its delay in a 32-bit signed integer and Node
fires an overflowing delay after **1 ms** — the same abandonment by another route. The measured
full-corpus lint of 200 pages took `187,80 ms`; 5 000 is ~26,6x that, and the fitted
`t ~= -5,10 + 0,612n + 0,001764n^2` predicts ~2,37 s at 1 000 pages and ~4,88 s at 1 500, so the
default absorbs a corpus ~7,5x larger than the measured one. **That figure is a FLOOR, not a
ceiling** — see the caveat in `odd/tasks/wiki-corpus-lint-after-compile.md` — so a real corpus CAN
exhaust this budget, which is why it is overridable.

**`measurement` is the representation, and it has FOUR states.** It is a member of
`byDimension[d]` — `DimensionLintState.measurement` (`types.ts:349`) — and it sits there BESIDE
`findingCount` and `findingsByThreat` because those are the numbers it qualifies: a panel reads
`byDimension[d].findingCount` and never touches a page, so a status that lived on the page would be
read by nobody who draws the count, and a floor could be drawn as if it were exact. The page derives
its `findings`/`omittedCount` from the SAME stamped set, so one member states the completeness of
both. Its type is `DimensionMeasurement` (`types.ts:482-485`):

```ts
export type DimensionMeasurement =
  | { readonly status: "complete" }
  | ({ readonly status: "not-measured" } & DimensionNotMeasured)
  | { readonly status: "not-run" };
```

with `DimensionNotMeasured` = `{ reason: "lint-failed" | "lint-timeout"; detail: string }`
(`packages/wiki/src/dimensions/outcome.ts:69-83`), `detail` REQUIRED: a `not-measured` state without
one would be an empty page without a stated reason. `not-measured` is **not** a `skippedReason`, and
the two are different unions on purpose: `skippedReason` means the dimension DID NOT RUN, so a skipped
dimension carries no page at all and its zero counts come from nothing looking, while `not-measured`
means the dimension RAN, committed, kept its findings, and its linter did not complete. Folding it
into the skip union would state a falsehood ("this dimension never ran") and would re-use an operator
vocabulary whose every member already means something else. `detail` is bounded and carries the
caught message or the exhausted budget, never a stack trace.

**`not-run` carries NO reason and NO detail.** `skippedReason` is a member of the SAME state
(`DimensionLintState`), so a reason repeated here would be the second place answering one question —
the duplicate this shape exists to remove. The arm states one thing: the dimension did not run, so do
not read the counts beside it as a measurement. One reason, one place.

The member on the state is OPTIONAL — `readonly measurement?: DimensionMeasurement;`
(`DimensionLintState`, `types.ts:259-354`) — and the FOUR states, with what a client renders for
each:

| `measurement` on `byDimension[d]` (`DimensionLintState`) | what it states | what a client renders |
| --- | --- | --- |
| ABSENT | the record PREDATES the field. UNKNOWN: nothing here answers the question. It NEVER means "did not run" | an unknown measurement — never "complete", never a clean page |
| `{ status: "not-run" }` | the dimension did NOT RUN; `skippedReason` on this same state says why | did not run, with the `skippedReason` — never a measured zero |
| `{ status: "complete" }` | the dimension RAN and its lint finished; the counts are a full measurement | the counts, as a measurement |
| `{ status: "not-measured", reason, detail }` | the dimension RAN and its corpus measurement did not complete; the counts are a FLOOR | NOT MEASURED, with `reason` and `detail` |

`complete` is reachable only from a run that HAPPENED: the branch that builds this member takes the
skip decision as well as the not-measured outcome (`measurementOf`, `corpus-report.ts:144`), and a
skipped dimension short-circuits to `not-run` before either counting arm is reached.

**Absence is its own state, not a missing value.** An absent `measurement` is the same kind of
statement as an absent `byDimension` on the same record: **this record PREDATES the field, not this
page is clean.** It is UNKNOWN, and rendering it as `{ status: "complete" }` would claim a
measurement nobody made.

**Why optional, when a required member would make the status unskippable.**
`wiki.ingest_job.payload` is persisted and never deleted — `reaper.ts` states "It SETTLES. It never
deletes." — so a record written before this member existed is read forever. A REQUIRED member would
make this type lie about those records or make reading one produce an invalid value, and both are
worse than the failure the required member was guarding against. The member is optional because OLD
records never carry it, never because a record THIS build writes may omit it: every state the
producer builds carries it (`dimensionLintStateOf`, `run.ts:519`, which stamps
`measurement: measurementOf({ skipped, notMeasured })` at `:534` for every dimension it writes),
through `measurementOf` (`corpus-report.ts:144`). The page constructor beside it (`findingsPageOf`,
`run.ts:670`) sets no status at all, which is why there is exactly one home.

The danger a required member guarded against is real, and the four-state shape is what makes it
survivable across old records rather than the requirement: a client that ignores a member it does not
know drops the status, and a dropped status reads as a measured page. With four states, no `complete`
claim exists where none was made, and the count beside an absent member is documented above as a
floor. What no shape can do is decide for a reader who chooses not to look, which is why ABSENT is
spelled UNKNOWN here, in those words.

**`{ status: "complete" }` is the only spelling of "this dimension measured"**, it is reachable ONLY
from a run that happened (a skipped dimension is `not-run`), and the `status` discriminant is the only
way to reach a reason: a reader that handles `complete` cannot read one off that member, one that
handles `not-measured` must carry the reason instead of inventing a clean page, and one that handles
`not-run` must render the `skippedReason` beside it.

**What a `not-measured` state's counts mean: a FLOOR.** `byDimension[d].findingCount` and the page
that lists the same stamped set carry only the findings that were actually produced (the
document-scoped classifier findings committed with the write), so a LOWER count is not an absence of
findings and the corpus was not searched for more. A client must render those counts as NOT MEASURED
rather than as a clean or complete result.

**The invariant, and its precondition, stated explicitly.**
`findings.length + omittedCount === byDimension[d].findingCount` is arithmetic over the findings the
producer stamped, so it holds on a NOT MEASURED page too — that page's `findingCount` is the count of
what was actually produced, not a corpus total. It is therefore a reconciliation of the record with
itself and **is not a completeness claim about the corpus**; completeness is what
`byDimension[d].measurement` states, and nothing else on the wire does. The equation is asserted in the tests and belongs in any client
that reads the page. It is never asserted, thrown or repaired in the producer.

**Where the post-commit reports come from.** `runProjections` collects one `AfterCommitLintOutcome`
per dimension that returned one and `IngestOutcome.corpusLint` carries them as a LIST — merging them
would drop a second dimension's outcome. They reach the record through
`ingested.corpusLint` → `observedLintStateOf` → `lintStateFor` (`run.ts:839`, `:715`), where
`mergeCorpusFindings` (`packages/wiki/src/services/ingest/jobs/corpus-report.ts:71`) stamps each one
with the dimension that produced it and DROPS an exact duplicate of a finding the transaction already
reported — keyed on `rule` + `file` + `line` + `message` + `threat`, because the corpus walk runs the
document-scoped citation rule over the page this ingest just committed too. A corpus finding declares
no `threat`; `threatOf` fills `LOW`, exactly as it does for the wiki's committed findings.

So, on the wiki ingest path, what is still **computed and discarded** is the part a list has no use
for: every commit to `engine`/`assumption`/`tier`, every `confidence`/`classification`/`severityBand`,
every `explanation`, every finding `id` (the handle a resolution surface names one finding by, and
resolution does not exist on this record), and the `causes` tuple of any verdict. What survives: **the
verdict string, counts per threat level, a total, a boolean, a count per dimension since
`byDimension`, and — since `findingsByDimension` — the findings themselves, trimmed and capped at 1000
per dimension.**

The only per-rule / per-file aggregate that ever persists is the *whole-corpus lint cache*, and it
is a different thing: `wiki.lint_cache` (`migration_wiki_small_markers.sql:46-63`) with columns
`stack_id`, `input_hash`, `findings jsonb`, `error_count`, `warning_count`, `updated_at`, mirrored
to `.llmwiki/last-lint.json` (`packages/wiki/src/utils/constants.ts:747`). Its reader is
`/api/health` (§8); it is **not** written by any ingest.

The KG's deterministic findings are not persisted at all: every `lintKgStack` call re-derives them from
stored rows (the header at `packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:46-47`: "Read-only and
deterministic (S1): every detector and every measurement issues `select`s and this module issues none
of its own"). The only KG rows that persist a finding are the billed contradiction judgements,
`kg_contradiction_findings` (`packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts:363`),
written by the assessment and not by `lintKgStack` — which is why nothing per-finding is readable
from a job.

### The decisive split: while an ingest runs vs only after settle

**While it runs** — `GET /api/ingest/jobs/:jobId` (`packages/wiki/src/viewer/api-ingest-jobs.ts:220-243`
for the handler; the collection answers at `:268`, a single job at `:331-344`), polling the live
registry first and the durable row second (`:336-343`), which answers the whole `IngestJob`:

| field | live during ingest? | producer |
|---|---|---|
| `ingest.status` | yes (`running`) | `registry.patchIngest` at `run.ts:130` |
| `ingest.stage` | yes | same call, `run.ts:130`, emitted from `service.ts:816/821/825/578/600/614/839` |
| `ingest.startedAt` | **never written** — declared (`types.ts:172`) and set by nothing in `packages/wiki/src/services/ingest/jobs/`; only `AttemptRecord.startedAt` (`types.ts:155`) is populated (`run.ts:154`) | — |
| `ingest.endedAt` | at settle only | `run.ts:191-192` |
| `ingest.attempts[]` (`attempt`, `startedAt`, `endedAt?`, `error?`) | yes | `registry.patchAttempts` at `run.ts:155`, `:166` |
| `compile.status` / `compile.stage` | yes (compile half) | `registry.patchCompile` at `run.ts:136` |
| `compile.progress` (`{completed,total}` \| `null`) | yes (compile half) | `run.ts:139` |
| `compile.detail` (`{chunks?,requests?}`) | yes (compile half) | `run.ts:144` |
| `lint` | **no — absent until settle** | `run.ts:537` (pass) / `run.ts:550` (refusal) |
| `dimensions[]` | **no — post-ingest** | `registry.patchDimensions` at `run.ts:251` |
| `statusReason` / `stalledSince` | yes (derived per read) | `status.ts:257-269` |
| `compile.retryable` | yes (derived per read, `busy` only) | `status.ts:261` |

**Only after settle**: everything lint-shaped (`verdict`, `findingsByThreat`, `findingCount`,
`blocked`) and everything dimension-shaped (`name`, `status`, `summary`/`error`/`reason`).

The synchronous `200` response carries **neither**: `IngestResult`
(`packages/wiki/src/utils/types.ts:523-532`) has no lint and no dimension field, and the observation
the service produced is discarded (`service.ts:880-881`).

---

## 6. Visualization readiness, with the gaps marked

### What the backend exposes today that is enough to draw the flow

1. **Per-stage status, live.** `ingest.stage` with the seven literal values of `IngestStage`
   (`packages/wiki/src/services/ingest/jobs/types.ts:107-114`):
   `"detecting" | "fetching" | "extracting" | "preparing" | "committing" | "projecting" |
   "journaling"`. Written mid-flight at `run.ts:130`.
2. **Per-stage status for the compile half.** `compile.stage` with five values
   (`types.ts:123-130`): `"detect_changes" | "extraction" | "page_generation" | "finalize" |
   "embeddings"`. Written at `run.ts:136`.
3. **Progress with a real denominator.** `compile.progress: JobProgress | null`
   (`types.ts:136-143`: `{completed, total}`), null where the stage has no denominator. There is
   deliberately **no percentage field** (`types.ts` header: "There is no `progress: number`
   anywhere in this file").
4. **Real cardinalities that cannot be a ratio**: `compile.detail` (`types.ts:235-241`:
   `{chunks?, requests?}`).
5. **Attempts with timings**: `ingest.attempts[]` — `AttemptRecord` (`types.ts:151-166`):
   `attempt`, `startedAt`, `endedAt?`, `error?`.
6. **Timings per attempt**: `startedAt` / `endedAt` on each `AttemptRecord`. On the dimension
   states, `endedAt` is written at settle (`run.ts:191-192`) and `startedAt` (`types.ts:172`, `:189`)
   is **never written** — see gap 3.
7. **Per-dimension outcome, at settle**: `dimensions[]` — `DimensionOutcome`
   (`packages/wiki/src/dimensions/outcome.ts:67-74`): `{name, status:"succeeded", summary}` |
   `{name, status:"failed", error}` | `{name, status:"skipped", reason}` where `reason` ∈
   `"not-in-route" | "disabled" | "declined" | "not-attempted"` (`outcome.ts:55`).
8. **Per-threat lint totals, at settle**: `lint.verdict`, `lint.findingsByThreat`,
   `lint.findingCount`, `lint.blocked` (`types.ts:270-315`).
9. **A reason attached to any state, with provenance**: `statusReason: { reason, kind }` where
   `kind` ∈ `"observed" | "derived"` (`JobStatusReason`, `types.ts:407-412`), and `stalledSince`
   (`types.ts:379`, produced by
   `status.ts:257-269`). `compile.retryable` is set for a `busy` compile only (`status.ts:261`).
10. **The refusal, at the HTTP layer**: `409` with body
    `{ code: "ingest_blocked_by_threat", message, pending }`, `pending: null` when nothing is held
    (`packages/api/src/host/api-resolutions.ts:128-137`). Not the standard
    `{error:{code,message}}` envelope (`packages/wiki/src/viewer/respond.ts:27-37`) — branch on
    `body.code`.

That is enough to draw: the seven-stage skeleton, the compile half with a determinate bar where a
denominator exists, the attempt list, and a post-hoc per-dimension outcome plus lint totals.

### What is MISSING, and the smallest addition that would close it

**Gap 1 — no per-dimension lint content, ever. — CLOSED by `JobLintState.byDimension`.**
The per-dimension breakdown now exists: one entry per dimension with that dimension's own
`findingCount` and `findingsByThreat` (documented in §5). What `byDimension` cannot say is *which
rule* fired — it carries counts, not a rule list — and that half is closed additively by
`findingsByDimension` (§5): the findings themselves, ordered, capped at 1000 per dimension, each
naming its rule. There is still **no per-dimension `verdict`**, deliberately: nothing in the process
computes one.

**Gap 2 — no lint before settle.**
Blocks: a live lint badge during the ingest. `payload.lint` is written only at the two settle
transitions (`run.ts:537`, `run.ts:550`), so a poller sees the key absent, then present.
Smallest addition: write a `lint` field on `IngestDimensionState` (or patch `JobLintState`) from
inside `blockOnVerdict` / after `observationOf`, i.e. one `registry.patchIngest` before the throw.

**Gap 3 — no per-stage timings, and no half-level `startedAt`.**
Blocks: a stage-by-stage timeline ("committing took 41 s") and a "started at" label.
`IngestDimensionState.startedAt` / `CompileDimensionState.startedAt` are declared
(`types.ts:172`, `:189`) and **written by nothing** (`grep -rn "startedAt"
packages/wiki/src/services/ingest/jobs/*.ts` returns only the declarations plus
`AttemptRecord.startedAt`).
Smallest addition: a `stages: {stage, at}[]` array on `IngestDimensionState`, appended by the same
`stage(stage)` reporter that already writes `run.ts:130`; that array also supplies a real
`startedAt` for free.

**Gap 4 — no push transport.**
`EventEmitter`, `text/event-stream`, `WebSocket`, `emit(`, `subscribe(` are all absent from
production code (§7 reproduced searches). Blocks: anything real-time without polling.
Smallest addition: an SSE endpoint over the existing registry; today a 1 s poll of
`GET /api/ingest/jobs/:jobId` is the only live channel and it is sufficient for the skeleton.

**Gap 5 — the wiki dimension has no whole-corpus lint inside an ingest at all.**
Blocks: a symmetric "wiki lint" column per ingest. This is **not** closable by a UI: the wiki side
of an ingest runs one rule over one document (`classify-document.ts:58-59`). The design that works
is a separate corpus-scoped lint view (§8), not a per-ingest column.

**Gap 6 — no "cancel".**
`api-ingest-jobs.ts:21-24` states cancelling is not offered at all, because the lock is fail-fast.
Blocks: a cancel button. Correct behaviour: do not draw one.

**Recommended minimal addition:** **Gap 1**, and it landed — as `JobLintState.byDimension`, one
optional field, per-dimension threat-class counts, with no new route, no schema migration and no new
transaction. The other shape the earlier note sketched, a per-rule `byRule` count, is the addition
still worth making: it is what turns "lint ran" into "which rules fired", and it would be populated
from data the code already has in hand at `run.ts:590-597`. Everything else on this list is a
flow-skeleton nicety.

---

## 7. Open question — is any lint result reportable incrementally?

> "¿el ingest puede reportar el resultado de cada linter de forma incremental (streaming) o solo
> al finalizar?"

**Answer, committed, per dimension:**

- **`kg` lint findings: NO. Not incrementally.** They become readable only at settle, and only as
  aggregates (`verdict`, `findingsByThreat`, `findingCount`, `blocked`).
- **wiki findings: NO. Not incrementally.** Same two settle writes, same aggregation.
- **The flow skeleton (stage, progress, attempts): YES, live.** This is the only thing reportable
  before the response/work ends, and it is reportable by **polling**, not streaming.

So: **the flow is real-time; the lint is post-hoc.**

### The code that decides it

**The route branch that returns before the work** — `packages/api/src/host/api.ts:250-255`:

```ts
  writeJson(res, 202, accepted);
  // The Stack travels ON the job: the work starts after this response is answered, so
  // the request is gone by then, and the job is the only thing that can carry it. ...
  void runIngestJob({ root, registry, job, compile, stackId, dimensionsPort });
```

The `202` answers before `runIngestJob` is even called. Everything after that point is observable
only through the job record, not through the response.

**Every write the job runner makes to the job record, classified.** The enumeration is exhaustive
over the runner's `patch*` API — reproduced:

```
$ grep -n "registry\.patch[A-Za-z]*(" packages/wiki/src/services/ingest/jobs/run.ts
130:      guarded(() => registry.patchIngest(jobId, { status: "running", stage }, clock()));
136:      guarded(() => registry.patchCompile(jobId, { status: "running", stage }, clock()));
139:      guarded(() => registry.patchCompile(jobId, { progress }, clock()));
144:      guarded(() => registry.patchCompile(jobId, { detail: detail ?? undefined }, clock()));
155:          registry.patchAttempts(jobId, [...attempts], clock());
166:          registry.patchAttempts(jobId, [...attempts], clock());
188:  registry.patchIngest(
213:  registry.patchCompile(
251:  registry.patchDimensions(jobId, dimensions, now());
384:    registry.patchCompile(
550:    registry.patchIngest(
602:  registry.patchCompile(
```

| line | write | classification |
|---|---|---|
| `run.ts:130` | `registry.patchIngest(jobId, { status: "running", stage }, clock())` | **mid-flight** |
| `run.ts:136` | `registry.patchCompile(jobId, { status: "running", stage }, clock())` | **mid-flight** |
| `run.ts:139` | `registry.patchCompile(jobId, { progress }, clock())` | **mid-flight** |
| `run.ts:144` | `registry.patchCompile(jobId, { detail: detail ?? undefined }, clock())` | **mid-flight** |
| `run.ts:155` | `registry.patchAttempts(jobId, [...attempts], clock())` (attempt started) | **mid-flight** |
| `run.ts:166` | `registry.patchAttempts(jobId, [...attempts], clock())` (attempt settled) | **mid-flight** |
| `run.ts:188` | `registry.patchIngest(jobId, { status: unchanged ? "unchanged" : "succeeded", endedAt: now.toISOString(), message, ...(lint === undefined ? {} : { lint }) }, now)` (`settleIngestFromResult`) | **settle** |
| `run.ts:213` | `registry.patchCompile(jobId, { status, endedAt: now.toISOString(), progress: null, message, ...(error === undefined ? {} : { error }) }, now)` (`settleCompile`; `status` ∈ `"succeeded" \| "busy" \| "failed"` — this is the row that writes `busy`) | **settle** (compile half) |
| `run.ts:251` | `registry.patchDimensions(jobId, dimensions, now())` | **settle** (after ingest returns) |
| `run.ts:384` | `registry.patchCompile(job.id, { status: "skipped", progress: null, message: "Compile skipped on request." }, now())` — the `!input.compile` branch; only `skipped` is written here | **settle** (compile half) |
| `run.ts:550` | `registry.patchIngest(job.id, { status: "failed", …, ...lint })` | **settle** |
| `run.ts:602` | `registry.patchCompile(jobId, { status: busy ? "busy" : "skipped", progress: null, message }, now())` — `settleCompileWithoutIngest` | **settle** (compile half) |

Twelve sites: six mid-flight and six settle. Every cell above quotes the call literally where the
call fits on one line; the five multi-line calls (`:188`, `:213`, `:384`, `:550`, `:602`) are
rendered compactly, and their literal text is at the cited line — the grep output above shows those
same five lines end in an open parenthesis. Three other writers touch the record and none of them
carries lint either: the durable mirror forwards these same patches
(`durable-registry.ts:391-411`), the host's registry wrapper delegates them
(`packages/api/src/host/server.ts:514-517`), and the reaper replaces the whole snapshot with
`abandonedSnapshotOf` (`reaper.ts:179-190`) through `saveIngestJob` (`reaper.ts:247`) — that
snapshot has no `lint` and no `dimensions` key at all, so a reaped row reports neither.

The two writes that carry `lint` are `run.ts:537` (which reaches `run.ts:198`) and `run.ts:550`
(with `lint` built at `:549`). **No mid-flight write carries lint.** Reproduced — exactly two sites
spread a `lint` key into a job patch, and both are on a settle path:

```
$ grep -n "lint === undefined ? {} : { lint }" packages/wiki/src/services/ingest/jobs/run.ts
198:      ...(lint === undefined ? {} : { lint }),
558:        ...(lint === undefined ? {} : { lint }),
```

**The push-transport search: absent from production code.** Reproduced — excluding `node_modules`
(as §8 already does) leaves nothing:

```
$ grep -rn "EventEmitter\|text/event-stream\|WebSocket\|WebSocketServer\|\.emit(" packages --include=*.ts | grep -v '\.test\.ts' | grep -v node_modules
(no output, exit 1)

$ grep -rn "subscribe(" packages --include=*.ts | grep -v '\.test\.ts' | grep -v node_modules
(no output, exit 1)
```

The same first search WITHOUT the `node_modules` filter is not zero — it answers exit 0 with six
hits, every one of them a vendored dependency's typings rather than this repository's code:
`packages/llmwiki-kg/ts/node_modules/vitest/dist/index.d.ts:61,83,94,642` and
`packages/llmwiki-kg/ts/node_modules/@vitest/mocker/dist/node.d.ts:43,48`. Neither form of the search
finds an emitter, a stream or a socket in shipped code.

There is no SSE, no WebSocket, no emitter, no subscriber. The only live channel is polling
`GET /api/ingest/jobs/:jobId` (`packages/wiki/src/viewer/api-ingest-jobs.ts:331-343`).

### What is observable live vs only at settle

- **Live (by polling):** `ingest.status`, `ingest.stage` (7 values), `ingest.attempts[]`
  (attempt number, start, end, error), `compile.status`, `compile.stage` (5 values),
  `compile.progress`, `compile.detail`, plus derived `statusReason`, `stalledSince`,
  `compile.retryable`.
- **Only at settle:** `lint.verdict`, `lint.findingsByThreat`, `lint.findingCount`, `lint.blocked`,
  `lint.byDimension`, `dimensions[]`, `ingest.message`/`error`, `ingest.endedAt`,
  `compile.message`/`error`.
- **Never, live or at settle:** any individual finding (rule, message, location), any per-rule
  count, any per-dimension lint content beyond the threat-class counts in `lint.byDimension`, any
  `kg` finding id (`kgf:…`), any tier.

**Consequence for the screen, in one sentence:** draw the flow skeleton against a
`GET /api/ingest/jobs/:jobId` poller and let it move in real time, but render the lint panel and the
per-dimension outcomes as *results that arrive when the job settles* — never as a live feed.

---

## 8. The wiki lint view: does it have a client-reachable surface?

Question: does the whole-corpus wiki linter `lint(root, env)` (`packages/wiki/src/linter/index.ts:496`)
have ANY surface a client can reach today — an HTTP route, an MCP tool, a job, or a stored artifact?

**Yes, three of the four. It is NOT a job, and the stored artifact is only as fresh as its writer.**

### 1. HTTP route — `POST /api/lint` (computed per call)

`packages/api/src/host/api.ts:603-611`:

```ts
async function claimLintRoute(root: string, req: IncomingMessage, res: ServerResponse, pathname: string, deps: ApiDeps): Promise<boolean> {
  if (req.method !== "POST" || pathname !== "/api/lint") return false;
  if (!passesOriginPolicy(req, res, deps)) return true;
  const named = await queryStackOf(req, res);
  if (named === undefined) return true;
  try {
    writeJson(res, 200, await lint(root, buildIngestEnv(named.value)));
  } catch (error) {
    respondToThrow(res, root, error);
  }
  return true;
}
```

- Method + path: `POST /api/lint` (no body; Stack via `?stackId=`).
- Response: `200 LintSummary` unwrapped — `errors`, `warnings`, `info`, `results`, `health`
  (`packages/wiki/src/linter/types.ts:37`). No envelope, no verdict.
- Computed **per call**; nothing is written (`api.ts:585-587`). Pinned by
  `packages/api/src/host/api-lint.test.ts`.

### 2. MCP tool — `lint_wiki` (computed per call)

Registration `packages/wiki/src/mcp/wiki-read-tools.ts:370-408`; name declared in
`WIKI_MCP_TOOL_NAMES` (`packages/wiki/src/mcp/tool-names.ts`). Input `{ stackId }`; the handler is
`withRequestEnv(stackId, (env) => lint(root, env))` and answers `jsonResult(summary)` — the same
`LintSummary`. Computed per call; nothing stored.

### 3. SDK — `createWiki().lint()` / `.lintByTier()`

`packages/wiki/src/sdk/core.ts:31` imports both; `:205-207` expose them as
`lint: () => runQuiet(() => lint(root, env))` and `lintByTier: () => runQuiet(() => lintByTier(root, env))`,
typed `Promise<unknown>` in `packages/wiki/src/sdk/core-types.ts:202-204`. Computed per call.

### 4. Stored artifact — `LintCacheEntry` behind `GET /api/health` (read-only; nothing writes it)

`/api/health` is registered at `packages/wiki/src/viewer/server.ts:314` and answered at `:623-626`;
its payload includes `lint: LintCacheEntry | null` (`packages/wiki/src/viewer/health.ts:20-46`).
`LintCacheEntry` (`packages/wiki/src/linter/cache.ts:51-66`) is `{warnings, errors, at, freshness?,
rules?}` — per-rule aggregates with `fileCount`, `topFile`, `topFileCount` (`LintRuleAggregate`,
`cache.ts:34-48`; `:28-31` is the separate `LintFreshnessCounts`).

**But**: `writeLintCache` (`cache.ts:210`) has **no production caller**. Reproduced:

```
$ grep -rn "writeLintCache" --include=*.ts . | grep -v node_modules | grep -v '\.test\.'
./packages/wiki/src/linter/cache.ts:69: * The exact ISO-8601 shape `writeLintCache` produces and `readLintCache` accepts.
./packages/wiki/src/linter/cache.ts:188:async function writeLintCacheToRows(entry: LintCacheEntry): Promise<boolean> {
./packages/wiki/src/linter/cache.ts:210:export async function writeLintCache(root: string, summary: LintSummary): Promise<void> {
./packages/wiki/src/linter/cache.ts:222:  const viaRows = await writeLintCacheToRows(entry);
./packages/wiki/src/linter/cache.ts:288: * {@link writeLintCache} guarantees all three checks by construction: the rows
./packages/api/src/host/api.ts:586: * and `.llmwiki/last-lint.json` is written by the CLI command through `writeLintCache` and by
```

Only tests call it (`test/lint-cache.test.ts`, `test/viewer-health.test.ts`,
`test/dimensions/lint-cache-rows.test.ts`, among others). So the artifact this route reads is
populated by nothing in production in this tree, and `/api/health`'s `lint` field is `null` on a
fresh deployment.

**This is a field a UI must NOT trust.** `GET /api/health` advertises `lint: LintCacheEntry | null`
(`packages/wiki/src/viewer/health.ts:31`, populated at `:42` by `readLintCache`), but no production
code writes the artifact it reads (`writeLintCache`, `packages/wiki/src/linter/cache.ts:210`, has
callers in tests only). So the field is `null` on a fresh deployment and stays `null` unless
something outside this tree writes `.llmwiki/last-lint.json` or the `wiki.lint_cache` row. Render it
only when non-null, and never read `null` as "no findings": an always-empty lint panel is exactly
the failure this contract exists to prevent.

**The in-repo comment is STALE — do not go looking for that writer.** `packages/api/src/host/api.ts:585-586`
says "`.llmwiki/last-lint.json` is written by the CLI command through `writeLintCache` and by nothing
else". There is no such CLI command:

```
$ ls packages/wiki/src/commands/ | grep -c '^lint'
0
```

The command prints `0` and exits 1, which is `grep`'s own convention when the count is zero — the
zero is the answer, not a failure.

No `lint.ts`, and `writeLintCache` has no caller outside tests (search above). The document is right
and the comment is wrong; the comment is left untouched on purpose, because this deliverable is
documentation only.

### `lintBothViews` — no production caller

`packages/wiki/src/linter/index.ts:550` exports `lintBothViews(root, scope?, env?)`. Reproduced:

```
$ grep -rn "lintBothViews" --include=*.ts . | grep -v node_modules | grep -v '\.test\.'
./packages/wiki/src/linter/index.ts:550:export async function lintBothViews(
```

Tests only (`test/lint-report-only.test.ts`). It is not a surface.

### Conclusion — exactly one of the two

**The wiki lint view is post-hoc and corpus-scoped, reachable at `POST /api/lint` (HTTP) and at the
MCP tool `lint_wiki`, with a corpus-wide cached summary additionally readable at `GET /api/health`
as `lint: LintCacheEntry | null`.** Build it as a **separate lint view keyed to the corpus/Stack —
NOT a per-ingest column**: it answers about the whole wiki at the moment it is called, it carries
eight health axes and 26 possible rule ids, and it has no relationship at all to a particular
ingest job. A per-ingest "wiki lint" column can only ever show one rule's counts (§0).

---

## Evidence list

### Production code

- `packages/wiki/src/linter/index.ts` — `lint` (`:496`), `declaredRuleTiers` (`:529`),
  `lintByTier` (`:534`), `lintBothViews` (`:550`), the three rule registries (`:90-131`), fan-out
  (`:464-471`)
- `packages/wiki/src/linter/types.ts` — `LintResult` (`:8`), `LintSummary` (`:37`), `LintRule`
  (`:53`), `SchemaAwareLintRule` (`:60`)
- `packages/wiki/src/linter/rules.ts`, `rules-citations.ts` (`:28`, `:223`), `rules-events.ts`
  (`:43-57`), `rules-crosslinks.ts`, `journal-rule.ts`, `pending-embeddings-rule.ts`,
  `orphan-concept.ts`, `missing-link.ts`, `duplicate-title.ts`, `links-axis.ts`
- `packages/wiki/src/linter/health.ts` — `HealthAxisIdV1` (`:64-67`)
- `packages/wiki/src/linter/tiers.ts` — tier vocabulary
- `packages/wiki/src/linter/cache.ts` — `LintCacheEntry` (`:51`), `writeLintCache` (`:210`)
- `packages/wiki/src/services/ingest/classify-document.ts` (`:58-59`)
- `packages/wiki/src/dimensions/wiki/store-dimension.ts` — the wiki `commit` (`:376`), the lint
  report it returns (`:394`)
- `packages/wiki/src/services/ingest/service.ts` — stages (`:578`, `:600`, `:614`, `:816`,
  `:821`, `:825`, `:839`, `:842`), `threatClassifierOf` (`:678-679`, the file authority's default,
  reached from `:599`), file branch (`:485-496`), observation discarded (`:880-881`)
- `packages/wiki/src/services/ingest/jobs/types.ts` — `IngestStatus` (`:82`), `IngestStage` (`:97`),
  `CompileStatus` (`:107`), `CompileStage` (`:123`), `JobProgress` (`:136`), `AttemptRecord`
  (`:151`), `IngestDimensionState` (`:168`), `CompileDimensionState` (`:186`), `CompileDetail`
  (`:235`), `JobLintState` (`:270`), `IngestJob` (`:317`), `IngestJobAccepted` (`:420`)
- `packages/wiki/src/services/ingest/jobs/run.ts` — job observer (`:121-172`), settle (`:180-204`),
  report (`:244-252`), lint reducers (`:430-458`), refusal lint (`:474-497`), run body (`:518-565`)
- `packages/wiki/src/services/ingest/jobs/status.ts` (`:257-269`)
- `packages/wiki/src/services/ingest/jobs/registry.ts`, `durable-registry.ts`, `reaper.ts`
- `packages/wiki/src/dimensions/coordinator.ts` — `MAX_TX_ATTEMPTS` (`:113`), classifier option
  (`:223`), `IngestLintObservation` (`:309`), failure class (`:334`), blocked message (`:362-364`),
  `IngestBlockedByThreat` (`:381`), `commitInOneTransaction` (`:485-508`), `commitOrReport`
  (`:693-724`), `judgeCompiledState` (`:877-887`), `observationOf` (`:904-908`),
  `classifierLintObservation` (`:930`), `classifyFindingsOf` (`:952-964`),
  `stampClassifierFindings` (`:976-977`), `blockOnVerdict` (`:1013-1047`), the fold's `lintRan`
  (`:1189-1197`), `orderCanonically` (`:1101`), `ingestDimensions` (`:1160-1210`)
- `packages/wiki/src/dimensions/blocking-eligibility.ts` — `BLOCKING_DIMENSIONS` (`:40`),
  `CLASSIFIER_DIMENSION` (`:60`), `mayFormBlockingVerdict` (`:73-76`), `eligibleOf` (`:87`),
  `structuralRefusalMessageOf` (`:122-133`; `wc -l` on that file prints `133`)
- `packages/wiki/src/dimensions/outcome.ts` — `DimensionSkipReason` (`:55`), `DimensionOutcome` (`:67`)
- `packages/wiki/src/dimensions/types.ts` — `DimensionName` (`:106`), atomicity doc (`:51-78`)
- `packages/wiki/src/dimensions/kg/index.ts` — `portFindings` (`:883-890`), `readOwnFindings`
  (`:907-917`), commit + findings (`:995-1017`)
- `packages/wiki/src/dimensions/wiki/page-store.ts` — `withTenant` (`:174-188`)
- `packages/foundation/src/lint-threat.ts` — `Threat` (`:77`), `Severity` (`:86`),
  `threatForSeverity` (`:108-116`), `ThreatBearing` (`:136`), `threatOf` (`:154`)
- `packages/foundation/src/lint-verdict.ts` — `LintDecision` (`:104`), `LintVerdict<T>` (`:116`),
  `isHoldable` (`:183`), `lintVerdict` (`:200`)
- `packages/foundation/src/dimensions-port.ts` — `MissingDimensionsPortError` (`:139`),
  `requireDimensionsPort` (`:163-178`)
- `packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts` — `KgLintResult` (`:83`), `lintKgStack`
  (`:155`), verdict (`:181`)
- `packages/llmwiki-kg/ts/src/core/lint/findings.ts` — `KgSeverity` (`:139`), `KgTier` (`:150`),
  `KgFindingClass` (`:159`), `FindingEngine` (`:179`), `FindingAssumption` (`:194`), `KgFinding`
  (`:209`), `KgIdentifiedFinding` (`:294`)
- `packages/llmwiki-kg/ts/src/core/lint/findings-on-transaction.ts` — `readStackFindings` (`:78`),
  `readFindingsOnTransaction` (`:105`)
- `packages/llmwiki-kg/ts/src/core/lint/compile-lint.ts` — `lintCompile` (`:143-168`)
- `packages/llmwiki-kg/ts/src/core/lint/stored-contradictions.ts` (`:165`)
- `packages/llmwiki-kg/ts/src/core/lint/{orphan-entity,missing-relation,type-consistency,relationship-consistency,graph-cycles,semantic-contradiction}.ts`,
  `core/rdf/rules.ts`
- `packages/llmwiki-kg/ts/src/mcp/lint-kg.ts` (`:265-285`), `mcp/tools.ts` (`:457-500`),
  `mcp/accept-finding.ts`, `mcp/list-findings.ts`
- `packages/wiki/src/mcp/wiki-read-tools.ts` (`:370-408`), `mcp/tool-names.ts`
  (`WIKI_MCP_TOOL_NAMES`), `mcp/flow-surface.ts`
- `packages/wiki/src/sdk/core.ts` (`:31`, `:205-207`), `sdk/core-types.ts` (`:202-204`)
- `packages/wiki/src/viewer/health.ts` (`:20-46`), `viewer/respond.ts` (`:27-37`),
  `viewer/api-ingest-jobs.ts` (`:53`, `:220-344`)
- `packages/wiki/src/utils/types.ts` — `IngestResult` (`:523-532`)
- `packages/wiki/src/utils/constants.ts` — `LAST_LINT_FILE` (`:747`),
  `INGEST_JOB_STUCK_AFTER_ENV_VAR` (`:307`), `DIMENSIONS_ENV_VAR` (`:70`)

### Routes / HTTP surface

- `packages/api/src/host/api.ts` — dispatcher (`:891-921`), `acceptAsyncIngest` (`:216-255`),
  `handleIngest` (`:273-293`), `readIngestRequest` (`:306-344`), `IngestRequest` (`:119-148`),
  `runSyncIngest` (`:426-461`), `handleCompile` (`:512-543`), `claimLintRoute` (`:603-611`),
  job delete/retry (`:770-878`)
- `packages/api/src/host/api-resolutions.ts` — `writeBlockedByThreat` (`:129-137`),
  `respondToThrow` (`:149-157`)
- `packages/api/src/dimensions/port.ts` — `ACCEPTED_NAMES` (`:86`)
- `packages/llmwiki-kg/ts/src/server.ts` (`:243-244`)
- `packages/llmwiki-kg/ts/src/routes/ingest/router.ts` (`:178-210`), `pipeline.ts` (`:160-178`),
  `request.ts` (`:169-197`), `compile.ts` (`:1-80`), `compile-chunks.ts` (`:390-420`),
  `verdict-gate.ts` (`:193-203`), `compile-block-refusal.ts` (`:47`, `:50`, `:59-73`);
  `packages/llmwiki-kg/ts/src/mcp/tools.ts` (`:457-500`), `mcp/lint-kg.ts` (`:265-285`)
- `docs/openapi/ingest.openapi.json` — the ingest/lint HTTP contract this document models, and the
  source of the `info.description` sentence quoted in §3. It is the ONLY OpenAPI artifact that
  models `/api/ingest`, `/api/compile`, `/api/lint` and `/api/ingest/jobs{…}`.
- `packages/llmwiki-kg/ts/oracle/contracts/openapi.json` — listed to record what it is NOT: the
  `AKS Reference Server` contract (`/aks/v1/…`, `/health`, `/stacks/{stack_id}/…`), with no
  `/api/...` path and no `BLOCKING_DIMENSIONS` mention. It is not a second copy of the ingest
  contract and is not evidence for the ingest surface.

### Persistence / schema

- `packages/wiki/src/dimensions/wiki/migration_wiki_jobs.sql` (`:34-78`) — `wiki.ingest_job` DDL,
  indexes, RLS policy
- `packages/wiki/src/dimensions/wiki/migration_wiki_small_markers.sql` (`:46-63`) —
  `wiki.lint_cache` DDL
- `packages/wiki/src/services/ingest/jobs/job-store.ts` (`:91-117`) — upsert, forward-only guard
- `packages/wiki/src/dimensions/wiki/page-store.ts` (`:174-188`) — the own-transaction boundary
- `packages/wiki/src/linter/cache.ts` (`:188-230`) — row mirror + `.llmwiki/last-lint.json`

### Tests

Exact commands, and only these were run (nothing else: no full suite, no `test:affected`, no
`test:vendor`, no `test:engine-e2e`, no build, no lint):

| dimension | command | observed result |
|---|---|---|
| wiki (file-mode, no database) | `corepack pnpm exec vitest run test/lint.test.ts test/lint-threat-blocking.test.ts test/lint-report-only.test.ts test/lint-gate-invisibility.test.ts test/linter/` | `Test Files  19 passed (19)` and `Tests  157 passed (157)` |
| kg (database-backed, testcontainers) | `corepack pnpm exec vitest run packages/llmwiki-kg/ts/src/core/lint/lint-stack.test.ts` | `Test Files  1 passed (1)` and `Tests  5 passed (5)`, with a `[test-database]` line reporting that a `pgvector/pgvector:pg16` container was started and the schema replayed |
| HTTP lint route | `corepack pnpm exec vitest run packages/api/src/host/api-lint.test.ts` | `Test Files  1 passed (1)` and `Tests  4 passed (4)` |

Each row quotes the runner's own two summary lines verbatim. Verbose timings and the container's
randomly named port are deliberately NOT reproduced here: they differ on every run, so pasting one
run's values would be an output no reader can reproduce. The counts above are stable and were
re-observed on every run of this document's verification.

**Runner note for anyone re-deriving those counts.** `corepack pnpm exec vitest run <paths>` is what
produced them here. In an isolated `HOME` that launcher can stop at pnpm's dependency precheck
instead of running the suites, so the same suites were also re-verified through the local binary,
with the identical paths: `./node_modules/.bin/vitest run <paths>` (vitest 3.2.7 —
`./node_modules/.bin/vitest --version` prints `vitest/3.2.7 linux-x64`). Same config, different
launcher.

The kg lint tests are database-backed: `packages/llmwiki-kg/ts/src/core/lint/lint-stack.test.ts:26-27`
imports `freshDatabaseUrl` and `withClient` from `../../testing/per-run-database.js`, and the URL is
resolved from the environment variable **names** `AKS_TEST_DATABASE_URL` and
`LLMWIKI_TEST_DATABASE_URL` (`packages/llmwiki-kg/ts/src/testing/suite-database.ts:32-33`). In this
run the test global setup provisioned a pgvector container, so those suites were **not**
blocked-by-database and were verified green. On a host with neither a reachable database nor a
container runtime they would be BLOCKED-BY-DATABASE and must not be claimed green; no
allow-no-database escape hatch was set for this run.

**No per-dimension lint test script exists in any `package.json`** — see the reproduced search and
its output in §2 "Verification note". There is no `test:lint`, `test:wiki-lint`, or `test:kg-lint`;
the only `lint` scripts are the ESLint ratchet (`node scripts/lint-ratchet.ts` at the root,
`node scripts/package-tasks.ts lint --package …` in the packages). Verbatim script bodies, root
`package.json`: `"test": "vitest run"`, `"test:unit": "vitest run $(node scripts/test-partition.ts
unit | tr '\\n' ' ')"`, `"test:integration": "vitest run --maxWorkers=2 $(node
scripts/test-partition.ts integration | tr '\\n' ' ')"`, `"lint": "node scripts/lint-ratchet.ts"`,
`"lint:update": "node scripts/lint-ratchet.ts --update"`. Per package, verbatim:
`packages/wiki/package.json` → `"test": "node ../../scripts/package-tasks.ts test --package @repo/wiki"`,
`packages/llmwiki-kg/ts/package.json` → `"test": "node ../../../scripts/package-tasks.ts test --package @repo/kg"`.
`scripts/package-tasks.ts` is a single task runner, not a chain, and it derives test files from the
import graph rather than from a path list.
