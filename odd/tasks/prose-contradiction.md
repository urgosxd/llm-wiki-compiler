# prose-contradiction

**Branch:** `odd/prose-contradiction-contract` · **Base:** `main` @ `e4ae36f7b39c03f61d9527da604f8c6f5cdb4d55`
**Unit:** CONTRACT/DESIGN ONLY — T1 writes only this document: no source code, no tests, no `docs/` edits, no vendor/LLM calls, no other worktree, no commit. The Lead is delegation-only for this unit.

These documents are consult-only (`AGENTS.md`, "Documentation is consult-only"): no test or gate may pin this document's content.

## Specs

S1. Verbatim, owner's request sentence in L1:

```text
"hay un problema con las contradicciones, no se están reconociendo todas correctamente... quiero implementar la contradicción en prosa, **agregar LLM al engine contradicción para el caso de prosa, verificar que cita no contradic[ga]**."
```

Evidence: `packages/wiki/src/linter/` has no prose-contradiction rule today (32 entries, e.g. `rules-citations.ts`, `contradiction-key.ts`, `health.ts`, `tiers.ts`, `types.ts`); the LLM contradiction path is the semantic engine (`packages/llmwiki-kg/ts/src/core/semantic/questions.ts:78`, `packages/llmwiki-kg/ts/src/core/lint/contradiction-runtime.ts:57-65`); the only LLM citation call today is the wiki eval judge (`packages/wiki/src/eval/citation-support.ts:331`).

S2. Verbatim, L1 bullet "Detector de contradiccion en prosa en la dimension wiki":

```text
- **Detector de contradiccion en prosa en la dimension wiki:** por cada claim de `wiki.pages` con cita `^[fuente:lineas]`, recuperar el fragmento exacto de `wiki.source_documents` y decidir con **LLM** `SUPPORTED` / `CONTRADICTED` / `INSUFFICIENT_EVIDENCE` (o similar). 'Verificar que cita no contradice' = la verificacion esta anclada en las lineas citadas, no en prosa libre.
```

Evidence: citation marker regex `packages/wiki/src/utils/markdown.ts:19` (`^[...]`), span grammar `:28`, comma-list grammar `:42`, splitter `:193`; page columns `packages/wiki/src/dimensions/wiki/schema.sql:76,92,96,111`; source columns `:275,280,286,291,295,313,323,325`; no line/offset column exists — line numbers are 1-based over raw `content` (`packages/wiki/src/eval/citation-support.ts:101-120`).

S3. Verbatim, L1 bullet "Emitir findings MEDIUM `reported` accionables":

```text
- Emitir **findings MEDIUM `reported` accionables** (pagina, linea, claim, cita, fragmento fuente esperado) **persistidos/expuestos como hallazgos vivos de la stack**, en la misma superficie que consume AgentDocumentor (o contrato equivalente), con su propio ciclo de vida — que el barrido `auto_retired` del KG NO los retire por declaraciones de cardinalidad del grafo.
```

Evidence: `kg_contradiction_findings` `packages/llmwiki-kg/db/schema.sql:1083-1101` (default `status 'reported'` `:1097`); lifecycle statuses `packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts:142,153,170-178`; read surface `packages/llmwiki-kg/ts/src/routes/stacks.ts:691` -> `routes/stacks-contradictions.ts:141-155` -> `mcp/contradictions.ts:94-107`; auto-retiro eligibility `packages/llmwiki-kg/ts/src/core/lint/contradiction-retirement.ts:117-119` (two `row_kind='relationship'` rows required) and sweep SQL `:303-304`; page-row vs contradiction populations `packages/wiki/src/services/ingest/jobs/types.ts:782-786`.

S4. Verbatim, L1 bullet "Integrarse 'al engine de contradiccion'":

```text
- Integrarse 'al engine de contradiccion': evaluar si va como fase/regla de la dimension wiki (`packages/wiki/src/linter/` / compile pipeline), como extension del semantic engine (`core/semantic/`: questions/assess/guards/policy, cliente JEV), o como auditoria explicita. El KG puede aportar candidatos/evidencia, pero la verdad sale de fuente vs prosa.
```

Evidence: semantic engine modules `packages/llmwiki-kg/ts/src/core/semantic/{questions,assess,guards,policy}.ts`; severity bands `core/semantic/questions.ts:78`; confidence gate `core/contradiction/severity.ts:91,100,109,166-178`; engine env `core/contradiction/engine-config.ts:151,184,186-187`; runtime gate `core/lint/contradiction-runtime.ts:57-65`; boundary lint `eslint.config.mjs:149-154,173-178,292-293,340-341`, `scripts/eslint-rules/dimension-boundary.mjs:1-58`; port surface `packages/foundation/src/dimensions-port.ts:116,125-141`; wiki-side `jobObserver` `packages/wiki/src/utils/types.ts:291`, `services/ingest/jobs/run.ts:140`, `services/ingest/jobs/compile-half.ts:202`.

S5. Verbatim, L1 bullet "Fuera de alcance v1 salvo pedido explicito":

```text
- Fuera de alcance v1 salvo pedido explicito: integridad de fuentes (#5) y decisiones humanas no ingestadas (#4) — mencionarlos como limites.
```

Evidence: motivating items #4 (non-ingested human decision, L1) and #5 (truncated stored source line, L1); the detector reads stored `wiki.source_documents.content` (`packages/wiki/src/dimensions/wiki/schema.sql:291`) and cannot repair or judge a source defect; "The engine asks; it does not answer" and a missing ground is refused `packages/llmwiki-kg/ts/src/core/kg-events/source-authority-policy.ts:15-19,23-30`; `odd/tasks/resolution-half.md` S7 (lines 114-137 verified at base; owner quote at :124 and :253).

S6. Verbatim, L1 rules line:

```text
Reglas: sin push; sin tocar checkout primario; sin `addNode/addEdge/removeNode/removeEdge/updateEdge`; `graph_events` append-only; sin CRUD directo `ontology_*`; baselines intocables; vitest serial; no tocar `test-wiki-agent`/`pairs`/`AgentDocumentor`.
```

Evidence: ratchet and boundary rules `AGENTS.md:273-297`; append-only log and no direct `ontology_*` writes `docs/kg-event-sourced-graph.md` (lines 436-442 verified at base) plus writer inventory pinned by `packages/llmwiki-kg/ts/src/core/kg-events/writer-inventory.test.ts`; `settled` event vocabulary `odd/tasks/resolution-half.md` S7 (`packages/llmwiki-kg/ts/src/core/kg-events/source-authority-policy.ts:15-30`).

S7. Verbatim, L1 scope sentence:

```text
Se permite escribir/commitear SOLO `odd/tasks/prose-contradiction.md` en tu rama (el contrato); ningun otro archivo.
```

Evidence: this unit's working tree shows only the new `odd/tasks/prose-contradiction.md`; no commit made (`Commit: pending close-out`).

S8. Verbatim, L2 ampliación requirement for the coupling contract:

```text
El recon del consumidor (AgentDocumentor) sobre «Acciones sobre contradicciones» llego y **el contrato debe responder EXACTAMENTE estas 8 preguntas de acople** (agregar seccion `## Contrato de acople (consumidor AgentDocumentor)` con respuesta + file:line del lado backend donde se implementaria, y donde haga falta marcar 'decision del Manager' con tu recomendacion):
```

Evidence: the 8 answers live in `## Contrato de acople (consumidor AgentDocumentor)` below; backend DTO `packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts:239-294,373-400`, routes `packages/llmwiki-kg/ts/src/routes/stacks.ts:686-708`; consumer constraints are recorded verbatim in L2 (reader copies only the 21 declared keys and discards the rest; no dimension field; `isNonActionableStatus` = only `auto_retired`; MEDIUM UI gate; flat array passthrough).

## Recon medido

### Formato de citas y anclaje

- Markers: `CITATION_MARKER_PATTERN = /\^\[([^\]]+)\]/g` at `packages/wiki/src/utils/markdown.ts:19` (marker written `^[file:lines]`, e.g. `^[doc.md:1-99]`). No `^{file}` form is emitted or parsed anywhere in `packages/wiki/src` or `packages/llmwiki-kg/ts/src` (the only `^{...}` matches are git revision comments at `packages/llmwiki-kg/ts/src/core/kg-events/flip-capture.ts:99,101`).
- Span grammar: `SPAN_SUFFIX_PATTERN` `packages/wiki/src/utils/markdown.ts:28` (`file.md`, `file.md:42-58`, `file.md#L42-L58`); `COLON_MULTILINE_PATTERN` `:42` (comma lists like `file.md:1, 12`); `splitCitationMarker` `:193`.
- Resolution rules: `checkBrokenCitations` `packages/wiki/src/linter/rules-citations.ts:54`; `checkPageBrokenCitations` `:94`; malformed claim entries `checkMalformedClaimCitations` `:208` / `checkPageMalformedCitations` `:223`; corpus-first then filesystem fallback `citedSourceText` `:146-156`; filesystem path `path.join(sourcesDir, filename)` `:170`; `SOURCES_DIR = "sources"` `packages/wiki/src/utils/constants.ts:328`.
- Corpus/Stack join: `sourceTextByFilename` `packages/wiki/src/linter/index.ts:271-280` maps `filename -> content` from the Stack's source documents populated at `:469-474`; active-corpus lookup `packages/wiki/src/linter/corpus.ts:176-180`. The filename is the column a page cites (`^[abc123.md]`).
- Storage: `wiki.pages` `packages/wiki/src/dimensions/wiki/schema.sql:76` (`source_identity :92`, `body :96`, `PK (stack_id, page_directory, slug) :111`); `wiki.source_documents` `:275` (`source_identity :280`, `filename :286`, `content :291`, `content_hash :295`, `retracted_at :313`, `fenced_blocks_captured_at :323`, `PK (stack_id, source_identity) :325`). No offset/line column exists in either table; line numbers are 1-based over raw `content` (`packages/wiki/src/eval/citation-support.ts:101-120`).
- Published pin: `docs/concepts/citations.mdx` § Citation Coverage and Eval states the citation-support judge samples `(claim, source span)` pairs, scores each 0-2, and caches in `.llmwiki/eval/citation-cache.jsonl`. Relationship to the new detector is stated in Q1 below: the prose-contradiction detector is separate from that eval judge (it reuses the paragraph/span slicing, not the 0-2 support score).

### Pipeline de lint/compile y donde corre un LLM hoy

- Semantic engine (the LLM contradiction path today): `packages/llmwiki-kg/ts/src/core/semantic/questions.ts` (`SEVERITY_BANDS = ["none","low","moderate","severe","critical"]` `:78`), `assess.ts`, `guards.ts`, `policy.ts`; `core/contradiction/severity.ts`; `core/contradiction/engine-config.ts`; `core/lint/contradiction-runtime.ts`.
- Thresholds / `keepsFinding`: `DEFAULT_REPORTED_CONFIDENCE_THRESHOLD = 0.7` `packages/llmwiki-kg/ts/src/core/contradiction/severity.ts:91`; `DEFAULT_MIN_REPORTED_CONFIDENCE` `:100`; `PARTIAL_CONFLICT_MIN_REPORTED_CONFIDENCE = 0.7` `:109`; `keepsFinding` `:166-178` (contradictory classifications keep at `confidence >= minConfidence`; `partial_conflict` keeps at `>= 0.7` only below `severe`).
- Engine config/runtime: `LLMWIKI_CONTRADICTION_MAX_PAIRS` `packages/llmwiki-kg/ts/src/core/contradiction/engine-config.ts:151`; `LLMWIKI_CONTRADICTION_ENGINE === "1"` (default off) `:184`; exclusive/multi-valued predicate env lists `:186-187`; runtime gate `packages/llmwiki-kg/ts/src/core/lint/contradiction-runtime.ts:57-65` (`TYPESAFE_API_KEY` required at `:62`; disabled or blank key returns `undefined` `:65`).
- Compile entry points: `packages/llmwiki-kg/ts/src/routes/ingest/compile-kg.ts` (443 lines), `routes/ingest/compile-chunks.ts` (941 lines), `core/lint/compile-lint.ts` (168 lines), `core/lint/semantic-contradiction.ts` (849 lines). Rule ids `kg.semantic-contradiction` / `kg.semantic-type-mismatch` at `routes/ingest/compile-chunks.ts:88` and `mcp/contradictions.ts:85-86`.
- Wiki linter has no prose-contradiction rule today: `packages/wiki/src/linter/` has 32 entries (`rules-citations.ts`, `contradiction-key.ts`, `contradiction-surface.test.ts`, `health.ts`, `tiers.ts`, `types.ts`, ...).
- Existing wiki LLM call for citations: `packages/wiki/src/eval/citation-support.ts` — `callClaude` import `:19`, `CitationPair` `:34`, `makeCacheKey(contentHash, model)` `:79`, `buildSpanPair` `:101-120` (`claimHash :112`, `claimText :114`, `citedFile :115`, `spanText :116`, `lineStart :117`, `lineEnd :118`), `extractCitationPairs` `:152`, `resolveJudgementModel` `:219`, `callJudge` `:226` -> `callClaude` `:230`, `createCitationJudge` `:307`, `evaluateCitationSupport` `:331`; client `packages/wiki/src/utils/llm.ts:75` (`callClaude`, provider via `LLMWIKI_PROVIDER`, `packages/wiki/src/utils/provider.ts:182`); wiring `packages/wiki/src/eval/index.ts:15,77` (also reachable via `packages/wiki/src/sdk/core.ts:34` and `packages/wiki/src/mcp/tools.ts:27`).

### Superficies de findings

- Table: `kg_contradiction_findings` `packages/llmwiki-kg/db/schema.sql:1083-1101` (columns incl. `status default 'reported' :1097`, `PK (stack_id, finding_id) :1101`), `resolved_at :1114`, `confidence/classification/severity_band/explanation :1132-1135`; no CHECK constraints — closed vocabularies live in TypeScript (`packages/llmwiki-kg/db/migration_contradiction_quarantine.sql:68-73`); why a finding is stored `:1068-1072`; idempotence and `status`/`first_seen_at` immutable on re-assessment `:1074-1082`.
- Store vocabulary/shape: `packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts:120-127` (`STORED_THREATS HIGH|MEDIUM|LOW :121`, `STORED_TIERS deterministic|provider-judgement|derived-view :124`, `STORED_CLASSES entity|relationship :127`); `REPORTED_STATUS :142`; `AUTO_RETIRED_STATUS :153`; `RESOLUTION_STATUSES` seven values (`keep_both`, `mark_disputed`, `supersede`, `reject_claim`, `request_more_evidence`, `human_review`, `refuted`) `:170-178`; `StoredContradictionFinding :239-294`; `asStoredFinding :373-400` with 21 keys `:378-398`; block opens only when `finding.threat === "HIGH"` `:519`; `resolutionStatusOf :761-764`; reader `readContradictionFindings :605`.
- Findings types/ids: `KgTier` `packages/llmwiki-kg/ts/src/core/lint/findings.ts:150`; `KgFindingClass = "entity" | "relationship"` `:159`; `FINDING_ID_PREFIX = "kgf:"` `core/lint/finding-id.ts:55`; `FINDING_ID_HEX_LENGTH = 16` `:58`; `deriveFindingId :82-86` (sha256 of JSON tuple sliced to 16 hex); `stampFindingIds :105-116`.
- Acceptances: `FINDING_ID_PATTERN = /^kgf:[0-9a-f]{16}$/` `packages/llmwiki-kg/ts/src/core/lint/finding-acceptances.ts:85`; `isFindingId :131-133`; insert into `kg_finding_acceptances :183-188` (schema `packages/llmwiki-kg/db/schema.sql:832-838`, PK `(stack_id, finding_id)`); accept writes no status on the findings table.
- Routes (`packages/llmwiki-kg/ts/src/routes/stacks.ts`): `POST /:stackId/lint :686`; `POST /:stackId/findings/:findingId/accept :687`; `GET /:stackId/contradictions :691`; `POST /:stackId/contradictions/:findingId/resolve :692`; verdicts `:696`; veracity `:699`; blocks `:704`; resolve block `:705-708`. Handlers: `listStackContradictions` `routes/stacks-contradictions.ts:141-155` (calls `listContradictions :154`); `resolveStackContradiction :170-200` (`parseFindingId :179`, `ResolutionBody :185`, `z.enum(RESOLUTION_STATUSES) :92` -> 422 on unknown status, `resolveContradiction :197`); HTTP path id check non-blank only `routes/stack-request.ts:59-60` (`parseFindingId :118-127`).
- MCP: `readContradictionFindings` call `packages/llmwiki-kg/ts/src/mcp/contradictions.ts:72`; `listContradictions :94-107` returns `JSON.stringify(answer.findings)` `:107`; tools `mcp/contradiction-tools.ts:154` (`list_contradictions`), `:163` (`list_contradiction_verdicts`), `:172` (`resolve_contradiction`), `:217` (`list_contradiction_blocks`), `:235` (`resolve_contradiction_block`).
- Docs pins: `docs/kg-mcp.md` §`list_contradictions`: the stored contradictions, in both shapes (lines 803-825 verified at base; "This is the only reader the table has" at :816); `docs/mcp-payload-pins.md` §"A refuted finding names its retired edges, and a refusal never closes a block" (lines 593-617 verified at base; key ORDER pinned, append-only at :595-597); `docs/ingest-lint-contract.md` §0 "Per-dimension capability table" (wiki findings not persisted per finding; the one table holding a finding row is `kg_contradiction_findings`).
- Auto_retired sweep: `packages/llmwiki-kg/ts/src/core/lint/contradiction-retirement.ts:274-312` `retireStaleContradictionFindings`; SQL predicate only `stack_id` + `status = 'reported'` `:303-304` (no rule/class/tier filter); `isEdgePair` requires exactly two affected rows of `row_kind 'relationship'` `:117-119`; `stillCandidate :193-215`; `retireFinding :228-233`.
- Removed field: `odd/tasks/wiki-contradiction-field-removal.md` S4 (commit `35d32b63`) removed `LintResult.contradiction` from `packages/wiki/src/linter/types.ts:98` (the file is now 63 lines and carries no contradiction field); reintroducing a contradiction field on `LintResult` reopens that removal.

### Frontera wiki/kg y puertos

- Boundary lint: messages `eslint.config.mjs:111-114`; `WIKI_TO_KG :149-154`; `KG_TO_WIKI :173-178`; composed `WIKI_BOUNDARY`/`KG_BOUNDARY :241-242`; applied on wiki `:292-293` and kg `:340-341`; `scripts/eslint-rules/dimension-boundary.mjs:1-58` covers dynamic `import()`, type-level `typeof import()`, and `vi.mock` factories.
- Ratchet: `AGENTS.md:283-297` (80 paused static wiki->kg sites in the baseline, 30 literal dynamic-or-mocked, 6 non-literal; a NEW site fails `pnpm run lint`); a legitimate new allowance cannot be recorded by the documented path `AGENTS.md:273-276`. `packages/wiki/src/dimensions/wiki/project-config-seam.ts:24` imports `@repo/kg` as a FROZEN exception, not a precedent.
- Ports: `packages/foundation/src/dimensions-port.ts:125-141` exposes only `resolve(request): readonly TDimension[]`; `ontologyContract` at `:116`; no `compile` member exists. `jobObserver` exists wiki-side: `packages/wiki/src/utils/types.ts:291`, `packages/wiki/src/services/ingest/jobs/run.ts:140`, `packages/wiki/src/services/ingest/jobs/compile-half.ts:202`.
- Populations: `packages/wiki/src/services/ingest/jobs/types.ts:782-786` — "A page row and a contradiction are different populations: a row is a deterministic severity/file/line violation of a DOCUMENT's shape, while a contradiction is a judged disagreement about an ENTITY".
- Event log: `docs/kg-event-sourced-graph.md` (lines 436-442 verified at base) `graph_events` append-only, no producer writes `ontology_entities`/`ontology_relationships` directly; inventory pinned by `packages/llmwiki-kg/ts/src/core/kg-events/writer-inventory.test.ts`.
- Source authority: `packages/llmwiki-kg/ts/src/core/kg-events/source-authority-policy.ts:15-19` ("The engine asks; it does not answer (S7)") and `:23-30` (a missing ground is refused, never defaulted); `odd/tasks/resolution-half.md` S7 (lines 114-137 verified at base; owner quote "El engine pregunta, no responde." at :124 and :253).

### Recon previo

- The worktree `/home/urgosxd/.herdr/worktrees/llm-wiki-compiler/recon-prose-value-contradiction` (branch `recon/prose-value-contradiction` @ `348ed53f0ea53a62a6f8043147c742dd736c98a5`) is an ANCESTOR of `main` (`git merge-base --is-ancestor 348ed53f HEAD` true; `git rev-list --count main..recon/prose-value-contradiction` = 0) and holds NO unique commits and NO prose recon document in `odd/tasks/` (only unrelated prose docs: `docs-remove-stale-cli-prose.md`, `health-prose-truth.md`, `stale-prose-repair.md`). The brief's referral yields nothing.
- `odd/tasks/semantic-contradiction-gaps.md` does NOT exist on this branch (verified absent); it lives on `fix/semantic-contradiction-gaps` @ `97d8d778` per `odd/tasks/divergence-and-absence.md:2`. P1..P4/G1..G4 could not be read from this tree; no lines from it are cited as present.
- Exist on this branch: `odd/tasks/contradiction-force-rejected-autoretire.md` (146 lines), `odd/tasks/contradiction-engine.md` (344), `odd/tasks/wiki-corpus-bridge.md` (198), `odd/tasks/compile-kg-host-chunks.md` (209).
- Auto_retired sweep detail: `contradiction-retirement.ts:274-312`; `:303-304` SQL predicate filters only `stack_id` + `status='reported'`; `:117-119` `isEdgePair`; `:193-215` `stillCandidate`; `:228-233` `retireFinding`. CONSEQUENCE: a prose finding with zero affected relationship rows is never eligible — guaranteed by construction today; the implementation task must pin that with a test.
- KG finding `document_id`: `packages/llmwiki-kg/db/migration_contradiction_quarantine.sql:87` (`document_id uuid`), `:95-96` FK `references stack_documents(id) on delete set null` (also `packages/llmwiki-kg/db/schema.sql:1253-1259`); `stack_documents.id uuid PK` `schema.sql:42`; `stack_documents.storage_path` `schema.sql:50`. Value-level chain: `wiki.pages.source_identity` (`packages/wiki/src/dimensions/wiki/schema.sql:92`, unique index `:126-128`) = `wiki.source_documents.source_identity` (`:280`) = `stack_documents.storage_path` (`packages/llmwiki-kg/db/schema.sql:50`) — no FK, value-level only (`packages/llmwiki-kg/ts/src/routes/ingest/heal-chunks.ts:18-20`; `packages/wiki/src/dimensions/wiki/source-document-content.ts:44,52,74,97`).

## Contrato de acople (consumidor AgentDocumentor)

### 1. Ruta

**Recomendación:** The prose finding is served by the SAME `GET /stacks/:stackId/contradictions` (passthrough, zero consumer change). No new route in v1; `listContradictions` keeps returning one flat JSON array.

**Evidencia:** `packages/llmwiki-kg/ts/src/routes/stacks.ts:691` -> `routes/stacks-contradictions.ts:141-155` (calls `listContradictions` at `:154`) -> `mcp/contradictions.ts:94-107` (`JSON.stringify(answer.findings)` at `:107`) -> `core/lint/contradiction-store.ts:605` (`readContradictionFindings`); `docs/kg-mcp.md` §`list_contradictions` ("This is the only reader the table has").

**Decisión del Manager: no** (this is the recommendation; the implementation task confirms).

### 2. Procedencia y campos

**Recomendación:** Add an OPTIONAL nested object `prose` on the finding DTO:

```text
prose?: {
  documentId?: string | null;
  page?: string;
  line?: number;
  claim?: string;
  citation?: string;
  fragment?: string;
}
```

Every field is optional; the object is absent for every KG finding today. Do NOT add a top-level `findingKind` key in v1: the nested optional object is already the discriminator and keeps the 21-key order intact; if the Manager wants an explicit discriminator, the recommended one is the existing `rule` value (`"prose-contradiction"`), not a new key. Declared at: DTO type `StoredContradictionFinding` (`packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts:239-294`), reader `asStoredFinding` (`:373-400`), docs pin `docs/mcp-payload-pins.md` §"A refuted finding names its retired edges, and a refusal never closes a block" (append-only key order), and a nullable storage column (factor 6; storage shape is Q2). Recommended storage: a new nullable `prose jsonb` column on `kg_contradiction_findings` (nullable => every existing row keeps its shape), OR a separate table — Manager decision (Q2).

**Evidencia:** `packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts:239-294,373-400`; `docs/mcp-payload-pins.md` (lines 593-617 verified at base); L2 consumer constraint: the reader copies only the 21 declared keys and discards the rest, so the new key must be declared at DTO type, reader, and render.

**Decisión del Manager: sí** (confirm exact field names/types and the storage shape Q2).

### 3. `findingId` de prosa

**Recomendación:** Do NOT use `wiki:doc-123:L42:claim-abc`. Keep the `kgf:<16hex>` shape and derive it from the prose identity tuple via `deriveFindingId` (page slug + page line + cited filename + line range + `claimHash`), so it is stable, collision-free with KG ids (different rule/class/subject in the hash input) and needs NO change to `isFindingId` or the accept route. The human-readable identity (page/line/citation) travels in the nested `prose` object, not in the id.

**Evidencia:** `packages/llmwiki-kg/ts/src/core/lint/finding-acceptances.ts:85` validates `/^kgf:[0-9a-f]{16}$/`, `isFindingId :131-133`; `core/lint/finding-id.ts:82-86` `deriveFindingId` = sha256 of the JSON tuple sliced to 16 hex (`FINDING_ID_PREFIX :55`, `FINDING_ID_HEX_LENGTH :58`); `packages/llmwiki-kg/db/schema.sql:1083-1101` has no CHECK on `finding_id`; `routes/stack-request.ts:59-60` HTTP path check is non-blank only (`\S`), `parseFindingId :118-127`.

**Decisión del Manager: no**

### 4. Resolve/accept

**Recomendación:** Reuse BOTH existing routes unchanged: `POST /:stackId/contradictions/:findingId/resolve` (body `status` validated by `z.enum(RESOLUTION_STATUSES)`, 422 on unknown) and `POST /:stackId/findings/:findingId/accept` (records into `kg_finding_acceptances`, writes no status on the findings table). Accepted statuses are the SEVEN in `RESOLUTION_STATUSES`: `keep_both`, `mark_disputed`, `supersede`, `reject_claim`, `request_more_evidence`, `human_review`, `refuted`. Touched but not owned: the consumer BFF's 6-value enum lacks `refuted`; that desync is PRE-EXISTING and explicitly outside this contract (recorded here only; not fixed here). No new endpoint or body in v1.

**Evidencia:** `packages/llmwiki-kg/ts/src/routes/stacks.ts:692` and `:687`; `routes/stacks-contradictions.ts:170-200` (`parseFindingId :179`, `ResolutionBody :185`, `z.enum(RESOLUTION_STATUSES) :92`, `resolveContradiction :197`); `core/lint/contradiction-store.ts:170-178` seven statuses; `core/lint/finding-acceptances.ts:85,131-133,183-188`; `packages/llmwiki-kg/db/schema.sql:832-838`; `docs/mcp-payload-pins.md` §"A refuted finding names its retired edges, and a refusal never closes a block" (resolve body).

**Decisión del Manager: no**

### Contrato de resolve/accept de prosa: refuted, estados y refusals

1. **Reuse — mismo contrato del provider.** Los findings de prosa reusan el MISMO contrato de resolve/accept que los findings KG: mismos endpoints (`packages/llmwiki-kg/ts/src/routes/stacks.ts:692` resolve, `:687` accept), mismo body `{status, reason?, actor?, refutedBy?}` (`routes/stacks-contradictions.ts:90-101`), mismos 7 statuses (`core/lint/contradiction-store.ts:170-178`, tipo `ContradictionResolutionStatus :181`, membership en runtime `:762`) y mismo gemelo MCP (`mcp/contradiction-tools.ts:172-215`: enum de status `:190`, `refutedBy` array de strings `:204-210`, required `[stackId, findingId, status]` `:213`; implementación `mcp/resolve-contradiction.ts:375-383`, rama refute `:235-255`). Razón: un solo vocabulario de veredictos, una sola superficie, cero cambio de consumidor. NO existe un código `invalid_status` en este repo (grep exit 1): el código que reportó el consumidor es de su lado, no del provider.

2. **`refuted` sobre un finding de prosa.** HOY responde 409 `no_refutable_claim`: `core/lint/contradiction-refutation.ts:147-152` (`const affected = finding.affectedRelationshipIds ?? []; if (affected.length === 0) return refused(finding, NO_REFUTABLE_CLAIM, "its affected rows name no relationship side.")`), mapeado a 409 en `routes/stacks-contradictions.ts:118-119` (`refusalStatus :112-128`: 404 `stack_not_found`/`finding_not_found`; 409 `already_resolved`/`no_refutable_claim`; 422 `not_an_affected_relationship`/`refuted_by_required`; status desconocido se rechaza en la frontera zod -> 422 `{detail:[...]}`). Un finding de prosa no tiene lado relationship: `refutedRelationshipIds` y `affectedRelationshipIds` son ids de `ontology_relationships` (uuid `packages/llmwiki-kg/db/schema.sql:182`; `kg_contradiction_affected_rows.row_id uuid :1265`), derivados en `core/lint/contradiction-store.ts:537-556` (`groupRelationshipSides`) desde `:569-592` (`readFindingRelationshipSides`, join a `ontology_relationships` con `row_kind = 'relationship'`) y expuestos en `:398` y `:551`; esos ids NO existen para un finding de prosa.
   - **Option A (recomendada, requiere decisión del Manager):** permitir `refuted` en un finding de prosa como VEREDICTO SOLO A NIVEL FINDING — status `refuted` + `resolved_at` (`contradiction-store.ts:708-713`) + un evento `ResolutionRecorded` (decision `"rejected"`, reason, actor; `core/lint/contradiction-quarantine-store.ts:488-498`, input `ResolutionRecordInput :461-473`, armado en `contradiction-refutation.ts:297-303`) y SIN `EdgeRetired` (no hay nada que retirar; `retireEdges` itera los ids elegidos, vacío para prosa, `contradiction-refutation.ts:244-263`). `refutedBy` NO aplica a prosa (no hay ids de `ontology_relationships`) -> se omite; un `refutedBy` no vacío sigue respondiendo el 422 existente `not_an_affected_relationship` (`contradiction-refutation.ts:175-194`); el payload de resolve conserva `refutedRelationshipIds: []` para prosa. `reason` + `actor` siguen siendo obligatorios para `refuted` (`routes/stacks-contradictions.ts:97-101`). Refutar un claim de prosa NUNCA edita la página, el claim ni ningún edge: solo registra el veredicto humano sobre el finding. La implementación debe saltear el chequeo de lado vacío (`:147-152`), el requisito de uno o dos lados (`:286-291`) y `retireEdges` (`:296`) para prosa, conservando el flip + el `ResolutionRecorded` + `projectStack` (`:293-306`); el 409 `no_refutable_claim` sigue vigente para findings KG sin lado relationship.
   - **Option B:** mantener 409 `no_refutable_claim` y que el consumidor oculte `refuted` para findings de prosa (cuesta un cambio de consumidor y deja la web ofreciendo un status que la API rechaza).
   - **Recomendación: Option A** — decisión del Manager (Q9).

3. **Qué statuses aplican a prosa.** Los SIETE aplican como veredictos a nivel finding: `keep_both`, `mark_disputed`, `supersede`, `reject_claim`, `request_more_evidence`, `human_review`, `refuted` (`contradiction-store.ts:170-178`). La única diferencia específica de prosa es `refutedBy` (los ids de relationship no existen para prosa) y el hecho de que `supersede`/`reject_claim` registran un veredicto y no cambian ningún edge (solo `refuted` aplica algo en el camino KG, `contradiction-refutation.ts:293-306`; ver también el comentario de `contradiction-store.ts:163-165`). `reported` y `auto_retired` siguen siendo miembros no resolubles deliberadamente excluidos de `RESOLUTION_STATUSES` (`contradiction-store.ts:142`, `:153`, comentario `:155-169`).

4. **Compatibilidad.** El contrato de resolve/accept no cambia NINGUNA key del DTO de findings. El DTO de lista GET que arma `asStoredFinding` (`contradiction-store.ts:373-400`, literal `:378-398`) tiene 21 KEYS: `stackId`, `findingId`, `rule`, `threat`, `tier`, `class`, `subject`, `message`, `confidence`, `classification`, `severityBand`, `explanation`, `evidenceFingerprint`, `status`, `resolvedAt`, `runs`, `firstSeenAt`, `lastSeenAt`, `documentId`, `affectedRelationshipIds`, `refutedRelationshipIds`. Corrección al número del brief: la TABLA `kg_contradiction_findings` tiene 18 COLUMNAS (`packages/llmwiki-kg/db/schema.sql:1083-1101` más `resolved_at :1114` y `confidence`/`classification`/`severity_band`/`explanation :1132-1135`), mientras el DTO servido tiene 21 KEYS (las últimas tres derivadas de affected rows). El payload de resolve (`mcp/resolve-contradiction.ts:98-113`) conserva sus propias 7 keys — `outcome`, `findingId`, `status`, `reason`, `resolvedAt`, `message`, `refutedRelationshipIds` — y el payload de accept (`mcp/accept-finding.ts:325-340`) conserva sus propias 7 keys — `outcome`, `findingId`, `rule`, `reason`, `findingCount`, `acceptedCount`, `message`; ningún shape cambia. Accept escribe SOLO `kg_finding_acceptances` (`core/lint/finding-acceptances.ts:183-188`, `packages/llmwiki-kg/db/schema.sql:832-838`) y no toca el status de findings (`routes/stacks.ts:687`, `acceptStackFinding :407-418`). La nueva key opcional `prose` se agrega únicamente al DTO de lista GET.

### 5. Threat y ciclo de vida

**Recomendación:** `threat = "MEDIUM"` always in v1. A quarantine block opens only when `finding.threat === "HIGH"`, so MEDIUM never enters `kg_contradiction_blocks`. `auto_retired` must NOT retire prose findings: guaranteed by construction today (`isEdgePair` requires exactly two affected rows of `row_kind 'relationship'`; the sweep SQL filters only `stack_id` + `status = 'reported'`), and the implementation task must pin it with a test; the prose finding carries empty `affectedRelationshipIds`. Note: if v1 ever emits HIGH, it would enter quarantine — out of scope.

**Evidencia:** `packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts:519` (block opens only when `finding.threat === "HIGH"`), `:142,153` status literals; `core/lint/contradiction-retirement.ts:117-119` `isEdgePair`, `:303-304` sweep predicate, `:274-312` `retireStaleContradictionFindings`; `packages/llmwiki-kg/db/schema.sql:1097` default status `'reported'`.

**Decisión del Manager: no**

### 6. `class`/`classification`/`rule`

**Recomendación:** `rule = "prose-contradiction"`; `class = "prose"` (NEW member of the TS-closed list `STORED_CLASSES` and `KgFindingClass` — no DB CHECK); `tier = "provider-judgement"`; `threat = "MEDIUM"`; `classification = "contradicted"` (vendor answer stored verbatim, nullable) and `status` starts at `'reported'`. Widening the closed class vocabulary obliges updating `docs/kg-mcp.md` §`list_contradictions` (one reader, two shapes) and `docs/mcp-payload-pins.md` §"A refuted finding names its retired edges, and a refusal never closes a block" — those doc edits are named in the implementation task.

**Evidencia:** `packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts:120-127` (`STORED_CLASSES :127`); `core/lint/findings.ts:150,159` (`KgFindingClass :159`); `packages/llmwiki-kg/db/schema.sql:1097` (status default), `:1132-1135` (nullable judgement columns); `packages/llmwiki-kg/db/migration_contradiction_quarantine.sql:68-73` (no CHECK by convention; closed vocabularies live in TypeScript); `docs/kg-mcp.md` §`list_contradictions`; `docs/mcp-payload-pins.md` §"A refuted finding names its retired edges, and a refusal never closes a block".

**Decisión del Manager: sí** (confirm the new `class` value and the doc edits).

### 7. `documentId`

**Recomendación:** Set `documentId` to the `stack_documents.id` resolved through the value chain `wiki.pages.source_identity = wiki.source_documents.source_identity = stack_documents.storage_path` when it resolves; otherwise leave it `null` (`documentId` is already nullable in the DTO) and always carry `prose.page` + `prose.citation` + `prose.fragment`. Do not invent a new id space.

**Evidencia:** `packages/llmwiki-kg/db/migration_contradiction_quarantine.sql:87,95-96`; `packages/llmwiki-kg/db/schema.sql:1253-1259`; `stack_documents.id uuid PK :42`, `storage_path :50`; `wiki.pages.source_identity` `packages/wiki/src/dimensions/wiki/schema.sql:92` (unique index `:126-128`); `wiki.source_documents.source_identity` `:280`; `packages/llmwiki-kg/ts/src/routes/ingest/heal-chunks.ts:18-20`; `packages/wiki/src/dimensions/wiki/source-document-content.ts:44,52,74,97`; `core/lint/contradiction-store.ts:284` (`documentId?: string | null | undefined`).

**Decisión del Manager: no**

### 8. Compatibilidad

**Recomendación:** All new fields are optional and the engine guarantees no KG finding changes shape. The 21 core keys are preserved in their order: `stackId`, `findingId`, `rule`, `threat`, `tier`, `class`, `subject`, `message`, `confidence`, `classification`, `severityBand`, `explanation`, `evidenceFingerprint`, `status`, `resolvedAt`, `runs`, `firstSeenAt`, `lastSeenAt`, `documentId`, `affectedRelationshipIds`, `refutedRelationshipIds`. The new key `prose` is APPENDED after them and only when non-null (`docs/mcp-payload-pins.md` append-only rule). Declare it in the DTO type (`StoredContradictionFinding`), the reader (`asStoredFinding`), and the consumer side (3 declared sites) — the consumer copies only declared keys and discards the rest.

**Evidencia:** `packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts:239-294` (declared DTO), `:373-400` (`asStoredFinding`; the 21 keys at `:378-398`); `docs/mcp-payload-pins.md` §"A refuted finding names its retired edges, and a refusal never closes a block" (lines 593-617 verified at base; append-only at :595-597); L2 consumer facts (21 declared keys copied, the rest discarded; declare at DTO type, reader, render).

**Decisión del Manager: sí** (confirm append-only `prose` and the consumer's 3 declaration sites).

## Preguntas abiertas

### Q1. Donde vive el detector

- **(a)** A rule/phase of the wiki dimension (`packages/wiki/src/linter/` + compile pipeline): respects "detection offline in the linter" but CANNOT import `@repo/kg` (`eslint.config.mjs:149-154`) nor persist findings without reopening `docs/ingest-lint-contract.md` §0 and the `LintResult.contradiction` removal (`odd/tasks/wiki-contradiction-field-removal.md` S4; 80 frozen `wiki -> kg` sites in the baseline, `AGENTS.md:283-297`).
- **(b)** EXTENSION of the semantic engine (`packages/llmwiki-kg/ts/src/core/semantic` + `core/contradiction`), with a port/foundation handing it the prose candidates and the cited fragment: recommended — it is the owner's literal phrase ("agregar LLM al engine contradiccion para el caso de prosa") and reuses `questions`/`guards`/`policy`, the verdict store, `keepsFinding` and the findings surface without touching the consumer.
- **(c)** Explicit audit (endpoint/job): recommended only as backfill (T5).
- **Recomendación:** (b) for the detector, (c) for backfill.
- **Decisión del Manager: sí** — blocks T2.

### Q2. Modelo de persistencia

- **(a)** Reuse `kg_contradiction_findings` with `class "prose"` + a nullable `prose jsonb` column — recommended (zero consumer change, one reader).
- **(b)** New `wiki.*` table + new reader — keeps vocabularies but breaks "the only reader the table has" (`docs/kg-mcp.md` §`list_contradictions`) and forces a new surface and consumer change.
- **(c)** Sibling `kg_prose_findings` table — middle point, more code.
- **Recomendación:** (a).
- **Decisión del Manager: sí** — blocks T3.

### Q3. Presupuesto de llamadas

1 JEV call per pair (claim-paragraph, citation span); dedupe by `claimHash` (`packages/wiki/src/eval/citation-support.ts:112`) and cache by `content_hash` + model (`:79`); per-pass cap with the same env `LLMWIKI_CONTRADICTION_MAX_PAIRS` (`packages/llmwiki-kg/ts/src/core/contradiction/engine-config.ts:151`) or its own. NO vendor call was made; the number must be approved by the Manager before any probe. The default value of `DEFAULT_MAX_CANDIDATE_PAIRS` is NOT MEASURED in this unit.

- **Recomendación:** one call per unique `(claimHash, cited span)` pair; reuse `LLMWIKI_CONTRADICTION_MAX_PAIRS`; dedupe by `claimHash`; cache key `content_hash` + model.
- **Decisión del Manager: sí** — blocks T4.

### Q4. Umbral/confianza

Reuse 0.7 (`packages/llmwiki-kg/ts/src/core/contradiction/severity.ts:91,100,109`) and the `keepsFinding` rule (`:166-178`). `INSUFFICIENT_EVIDENCE` is never a finding.

- **Recomendación:** reuse 0.7 + `keepsFinding`; only `CONTRADICTED` classifications reach `reported`.
- **Decisión del Manager: sí** — blocks T4.

### Q5. Idioma

Sources are in Spanish; the judge prompt is in English with an explicit instruction to compare in the source's language; classification labels are the English enum.

- **Recomendación:** English prompt, compare in source language, English labels.
- **Decisión del Manager: sí** — blocks T4.

### Q6. Span del claim y falsos positivos

Claim = the prose paragraph carrying the citation (same slice as `packages/wiki/src/eval/citation-support.ts:100-120`, without headings/code blocks); if the citation does not resolve (unknown file, out-of-range span, non-null `retracted_at` row) there is NO finding — that is already broken-citation (`packages/wiki/src/linter/rules-citations.ts:54`) and not a contradiction.

- **Recomendación:** paragraph slice excluding headings/code blocks; unresolved citations produce no prose finding.
- **Decisión del Manager: no** (derived from the existing citation contract).

### Q7. Disparo

Compile-time per document with change-set gating (only new or touched pages/claims) + backfill through an explicit audit.

- **Recomendación:** compile-time, change-set gated, plus explicit audit backfill.
- **Decisión del Manager: sí** — blocks T5.

### Q8. Fuera de alcance v1

Source integrity (#5: the truncated line of `mentra-rrhh.md:429` is a source defect, not a contradiction) and non-ingested human decisions (#4). Mention as limits, do not implement.

- **Recomendación:** keep both out of v1; document them as limits in the implementation.
- **Decisión del Manager: no** (already scoped out by S5).

### Q9. `refuted` sobre un finding de prosa

Hoy responde 409 `no_refutable_claim` porque un finding de prosa no tiene lado relationship (`contradiction-refutation.ts:147-152`; `contradiction-store.ts:537-556,569-592`).

- **Option A:** permitir `refuted` en prosa como veredicto solo a nivel finding — status `refuted` + `resolved_at` + un `ResolutionRecorded` (decision `"rejected"`, reason, actor) y sin `EdgeRetired`; `refutedBy` no aplica (un `refutedBy` no vacío mantiene el 422 `not_an_affected_relationship`); nunca edita la página, el claim ni un edge.
- **Option B:** mantener 409 `no_refutable_claim` y que el consumidor oculte `refuted` para findings de prosa (cambio de consumidor; la web seguiría ofreciendo un status que la API rechaza).
- **Recomendación:** Option A.
- **Decisión del Manager: sí** — bloquea T4.

## Tasks

| Task | Spec | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1-S8 | gentle-ai-worker | done | 06cb583c |
| T2 | S2, S4 | gentle-ai-worker | done | pending close-out |
| T3 | S2, S3, S4 | gentle-ai-worker | done | pending close-out |
| T4 | S2, S3, S6 | gentle-ai-worker | pending — Q3/Q4/Q5/Q9 decided | pending |
| T5 | S2, S3, S5 | gentle-ai-worker | pending — Q7 decided | pending |
| T6 | S3, S6 | gentle-ai-verify | pending — blocked by all open questions answered and T2-T5 done | pending |

## Log

L1. Verbatim, Manager assignment brief:

```text
RECON + CONTRATO ODD en `llm-wiki-compiler` (worktree propio, rama nueva; **NO tocar el checkout primario**; **NO implementar codigo todavia**). Base `main` @ `e4ae36f7b39c03f61d9527da604f8c6f5cdb4d55`. Sin push. Se permite escribir/commitear SOLO `odd/tasks/prose-contradiction.md` en tu rama (el contrato); ningun otro archivo.

## Pedido del owner (verbatim resumido — es el L1 del feature doc)
"hay un problema con las contradicciones, no se están reconociendo todas correctamente... quiero implementar la contradicción en prosa, **agregar LLM al engine contradicción para el caso de prosa, verificar que cita no contradic[ga]**."

## Evidencia motivadora (7 errores de contenido reales que hoy NO son findings MEDIUM accionables)
1. `moscow-priority-for-user-stories` L21 dice 'HU-11 and HU-12 are Must; HU-13 is Should' — la fuente `mentra-rrhh.md:61-67` tiene HU-13 Must (M 3). En KG: HIGH `auto_retired` (aristas CONTAINS rechazadas por ontologia).
2. RN-03 / MENTRA HR Module / DS-03: 'Adjunta sustento (PDF o imagen)' vs RN-03 normativa: PDF, JPG, PNG o Word <= 10 MB. **Nunca hubo finding.**
3. `justified-absence-no-deduction`: RN-08 con 'reducing pay or accrual balances' y atada a CU-08; RN-08 es 'Una falta justificada no descuenta en planilla' y va con CU-07. MEDIUM `auto_retired`.
4. `vacation-and-leave-scheduling`: 'part of Horarios submodule, CU-06' vs decision humana (a): ERP-004 dueno de ausencias, ERP-003 consume via `personnel.absencesCovering`. MEDIUM `auto_retired` (PART_OF multi-valuado).
5. `mentra-rrhh.md:429` truncada en la fuente almacenada ('...menor prioridad para la prim') — defecto de fuente, no contradiccion.
6. `mentra-rrhh` L313 / `employee-state-management` L39 / `employee-onboarding-via-whatsapp-link` L31: 'A11[Asignar horario y activar]' vs la firma (CU-02) activa y A11 solo asigna horario (DEC-023). **Nunca finding.**
7. RN-03 lista CU-02 entre sus casos (deberia gobernar CU-03, CU-06, CU-10). 6 MEDIUM `auto_retired` (SPECIFIED_BY multi-valuado).
Diagnostico previo: el motor de contradicciones solo compara **pares de aristas** del KG; el linter wiki es estructural y **no audita verdad factual**; los findings vivos se leen en «Acciones sobre contradicciones» (AgentDocumentor) desde `kg_contradiction_findings`.

## Lo que se pide disenar (propuesta del owner, a refinar con evidencia del codigo)
- **Detector de contradiccion en prosa en la dimension wiki:** por cada claim de `wiki.pages` con cita `^[fuente:lineas]`, recuperar el fragmento exacto de `wiki.source_documents` y decidir con **LLM** `SUPPORTED` / `CONTRADICTED` / `INSUFFICIENT_EVIDENCE` (o similar). 'Verificar que cita no contradice' = la verificacion esta anclada en las lineas citadas, no en prosa libre.
- Emitir **findings MEDIUM `reported` accionables** (pagina, linea, claim, cita, fragmento fuente esperado) **persistidos/expuestos como hallazgos vivos de la stack**, en la misma superficie que consume AgentDocumentor (o contrato equivalente), con su propio ciclo de vida — que el barrido `auto_retired` del KG NO los retire por declaraciones de cardinalidad del grafo.
- Integrarse 'al engine de contradiccion': evaluar si va como fase/regla de la dimension wiki (`packages/wiki/src/linter/` / compile pipeline), como extension del semantic engine (`core/semantic/`: questions/assess/guards/policy, cliente JEV), o como auditoria explicita. El KG puede aportar candidatos/evidencia, pero la verdad sale de fuente vs prosa.
- Fuera de alcance v1 salvo pedido explicito: integridad de fuentes (#5) y decisiones humanas no ingestadas (#4) — mencionarlos como limites.

## Primer entregable: `odd/tasks/prose-contradiction.md`
Forma: header 2-3 lineas; `## Specs` con `S#` citando verbatim el pedido/contrato (sin agregar requisitos no pedidos); `## Tasks` (ID, S#, ruta, commit=pending); `## Log` al final con **L1 = este brief verbatim**; y una seccion de **preguntas abiertas**. Todo con `archivo:linea`.
Investigar y responder:
1. **Formato real de citas en `wiki.pages`** y anclaje a `wiki.source_documents`: como se resuelve `[fuente:lineas]` (regex/parser exacto), que columnas (`wiki.pages`: slug/title/body/...; `wiki.source_documents`: filename/source_identity/content/...), si guarda offsets/lineas, que pasa con citas rotas/truncadas.
2. **Pipeline de lint/compile de la dimension wiki** y donde/como corre un LLM hoy: cliente JEV (`core/semantic/questions.ts`/`assess.ts`/`guards.ts`/`policy.ts`), `core/contradiction/severity.ts`, `keepsFinding`, verdict store, `kg_contradiction_findings` y sus superficies HTTP/MCP (`GET /stacks/:id/contradictions`, `stacks-contradictions.ts`, MCP `list_contradictions`, `mcp/contradiction-tools.ts`), `POST /api/lint`, `POST /stacks/:id/compile-kg`, `compile-chunks.ts`, `compile-lint.ts`.
3. **Que existe ya** en el recon `recon/prose-value-contradiction` (worktree wQM si sigue; si no, revisar `odd/tasks/` y memoria Engram topic relevante) y en `odd/tasks/semantic-contradiction-gaps.md` (P1..P4, G1..G4) y decisiones previas que apliquen ('el engine pregunta, no responde', umbrales, tiers, 'no se siembra con conjeturas', `auto_retired` reciente `odd/tasks/contradiction-force-rejected-autoretire.md`).
4. **Modelo de persistencia propuesto**: tabla/columna/kind y ruta de lectura para AgentDocumentor (misma superficie `kg_contradiction_findings`? tabla nueva en wiki? contrato equivalente?). Evaluar frontera `wiki->kg` prohibida por lint (`scripts/eslint-rules/dimension-boundary.mjs`, `eslint.config.mjs`) y precedentes de puertos (`DimensionsPort` `packages/foundation/src/dimensions-port.ts:125`, `Dimension.compile?`, `jobObserver`).
5. **Disparo y costo**: compile-time por documento (solo claims nuevos/tocados) vs endpoint/job explicito; **presupuesto de llamadas exacto** (cuantas por claim/pagina) si hace falta un probe real; **NO hacer llamadas de vendor** sin numero aprobado.
6. **Idioma** (fuentes en espanol), **dedupe/identidad del finding**, **idempotencia**, **como evitar falsos positivos** (claim span, contexto, confianza, umbral).

Reglas: sin push; sin tocar checkout primario; sin `addNode/addEdge/removeNode/removeEdge/updateEdge`; `graph_events` append-only; sin CRUD directo `ontology_*`; baselines intocables; vitest serial; no tocar `test-wiki-agent`/`pairs`/`AgentDocumentor`.
Reporte final: rama + HEAD (solo si commiteaste el doc), resumen del recon con file:line, contrato propuesto (S#), preguntas abiertas con opciones y recomendacion, presupuesto de llamadas si aplica. **No implementes codigo.**
```

L2. Verbatim, Manager ampliación:

```text
AMPLIACION OBLIGATORIA del contrato `odd/tasks/prose-contradiction.md` (mismo Lead; **seguis sin implementar codigo**; podes actualizar/commitear SOLO ese doc en tu rama). El recon del consumidor (AgentDocumentor) sobre «Acciones sobre contradicciones» llego y **el contrato debe responder EXACTAMENTE estas 8 preguntas de acople** (agregar seccion `## Contrato de acople (consumidor AgentDocumentor)` con respuesta + file:line del lado backend donde se implementaria, y donde haga falta marcar 'decision del Manager' con tu recomendacion):
1. **Ruta:** el finding de prosa sale por el **mismo** `GET /stacks/:stackId/contradictions` (preferido por el consumidor: passthrough puro, cero cambio de BFF) o por ruta nueva? (Precedente: `K/routes/stacks.ts:691` -> `stacks-contradictions.ts:141,154` -> `contradiction-store.ts:593`.)
2. **Procedencia y campos:** que campo identifica procedencia (`findingKind: "kg"|"wiki"` o `dimension`) y nombres/tipos EXACTOS de `page`, `line`, `claim`, `citation`, `fragment`. El consumidor prefiere **`prose` anidado** (`prose: {documentId?, page?, line?, claim?, citation?, fragment?}`) con campos **opcionales** para retrocompatibilidad (si el motor no emite `findingKind`, todo sigue igual y el hub queda intacto). Verificar el DTO actual (`routes/documents/dto.ts` o donde este el de contracciones/KG) y proponer el shape exacto.
3. **`findingId` de prosa:** esquema **estable** (p.ej. doc+linea+hash del claim) y **sin colision** con ids del KG (`kgf:<16 hex>`). Sugerido por el consumidor: `wiki:doc-123:L42:claim-abc`. Verificar validaciones/formatos que el consumidor o el backend exijan sobre finding_id (CHECK/constraints, `findingId` regex, resolves).
4. **Resolve/accept:** reusa `POST .../contradictions/:findingId/resolve {status}` y `POST .../findings/:findingId/accept`, o necesita endpoint/body propio? Que `status` acepta (incluido `refuted`)? Nota del consumidor: su BFF tiene enum de 6 (`keep_both|mark_disputed|supersede|reject_claim|request_more_evidence|human_review`). Revisar en el repo los estados aceptados por resolve (`contradiction-store.ts:147-155`, `stacks-contradictions.ts:170`, `stacks.ts:692`) y mapear.
5. **Threat y ciclo de vida:** `threat` siempre **MEDIUM**? Si puede ser HIGH, entra a cuarentena/blocks? El barrido **`auto_retired`** del KG (reciente: `odd/tasks/contradiction-force-rejected-autoretire.md`) puede retirar findings de prosa? (**No debe**: vida propia, separada — decir como se garantiza: tabla/store distinto, filtro por kind, etc.).
6. **`class`/`classification`/`rule`** para prosa (para filtros futuros sin romper schema). Sugerido: `rule: "prose-contradiction"`; definir `class`/`classification` y verificar los CHECK/validaciones existentes de `kg_contradiction_findings` y de cualquier tabla nueva (no hay CHECK de status/classification en `kg_contradiction_findings`? verificar en `packages/llmwiki-kg/db/schema.sql`).
7. **`documentId`:** coincide con el doc de la pagina citada? (ver `wiki.source_documents.source_identity` / `stack_documents.id` / `document_id` actual del finding) — definir exactamente.
8. **Compatibilidad:** los campos nuevos son opcionales y el motor garantiza que **ningun finding KG cambie de forma** (las 18 keys core del DTO actual se preservan) — enumerar esas keys y donde estan declaradas.
**Datos del consumidor que condicionan el diseno:** hoy su reader (`contradictions.ts` / `client.ts`) copia solo las 21 keys declaradas y **descarta el resto** (todo campo nuevo no declarado se pierde -> hay que declararlo en 3 sitios web: tipo DTO, reader, render); no hay campo de dimension hoy; `isNonActionableStatus` = solo `auto_retired`; gate MEDIUM en UI; no hay superficie de findings del linter wiki fuera del job de ingesta; la forma del GET es array plano sin paginacion/filtros (passthrough).
**Excepcion registrada:** el consumidor reporto un posible desacople pre-existente (`refuted` ofrecido por la web vs enum del BFF sin `refuted`); lo confirma su Manager aparte — **no es parte de este contrato**, solo mencionarlo si tu diseno lo toca.
Formato: actualizar el doc + reporte final con las 8 respuestas (cada una con recomendacion + file:line + si requiere decision del Manager). Sin implementar codigo, sin push.
```

L3. T1 closed by gentle-ai-worker (S1-S8, feature contract creation). Slice boundary: DOCS-ONLY creation of `odd/tasks/prose-contradiction.md` — no source, test, `docs/` edit, or other document touched, no vendor/LLM call, no commit made (`Commit: pending close-out`). Structural readback observed: `git status --short` = `?? odd/tasks/prose-contradiction.md` (only entry); `wc -l odd/tasks/prose-contradiction.md` = 330 lines; `grep -c '^S[0-9]' odd/tasks/prose-contradiction.md` = 8; `grep -n '^#' odd/tasks/prose-contradiction.md` shows the document skeleton — `# prose-contradiction` :1, `## Specs` :8, `## Recon medido` :74 (subsections :76, :85, :94, :106, :115), `## Contrato de acople (consumidor AgentDocumentor)` :123 (answers 1-8 :125, :133, :154, :162, :170, :178, :186, :194), `## Preguntas abiertas` :202 (Q1-Q8 :204, :212, :220, :227, :234, :241, :248, :255), `## Tasks` :262, `## Log` :273 (plus the verbatim L1 headings quoted inside the Log fence at :280, :283, :293, :299; `## Log` is last in the document order). Next step: the Lead's assess/verify/ship.

L4. Verbatim, Manager cross-contract notice (amends question 4 of the coupling contract):

```text
AVISO DE CONTRATO CRUZADO (afecta la pregunta 4 del acople) — agregar al contrato `odd/tasks/prose-contradiction.md`, sin implementar codigo:

El consumidor (AgentDocumentor) confirmo un **bug vivo** en su repo: su web ofrece `status:"refuted"` en el formulario de refutar, pero su BFF lo rechazaba con 400 `invalid_status` (enum de 6 + no reenviaba `reason`/`actor`/`refutedBy`). **Ya se autorizo el fix (Opcion A): alinear el BFF al contrato que YA EXISTE en `llm-wiki-compiler`:** `refuted` en `RESOLUTION_STATUSES`, body `{status, reason?, actor?, refutedBy?}`, respuesta con `refutedRelationshipIds`, refusals 422 `not_an_affected_relationship`/`refuted_by_required` y 409 `no_refutable_claim`/`already_resolved`. (Verificar en este repo: `contradiction-store.ts:147-155`, `stacks-contradictions.ts:170`, `stacks.ts:692`, y donde se definan `RESOLUTION_STATUSES` y los refusals.)

En el contrato de prosa, cuando definas acciones/estados de findings de prosa, **deci EXPLICITAMENTE:**
1. Si los findings de prosa **reusan el mismo contrato de resolve/accept** del provider (mismos endpoints, mismo body, mismos statuses) o si necesitan algo distinto — y por que.
2. Si **`refuted` tiene sentido para un finding de prosa**: ¿'refutar un claim de prosa' retira/marca algo (p.ej. la pagina/claim, `refutedRelationshipIds` que son ids de `ontology_relationships` — no aplican a prosa?), o **solo marca el finding**? Definir que harias con `refutedBy`/`refusedRelationship` y si el refusals 422/409 aplica o no; si no aplica, decir que responde (p.ej. 422/400 con codigo claro) y documentar el limite.
3. Si **los 6 statuses actuales** (`keep_both|mark_disputed|supersede|reject_claim|request_more_evidence|human_review` del enum del BFF + `refuted` del provider) aplican todos a prosa o cual(es) no.
4. **Confirmar que el contrato de resolve/accept del provider no cambia ninguna key de las 18 del DTO KG** (enumerarlas y citar donde se declaran; mostrar que el shape de respuesta de resolve/accept queda igual).

Sigue sin implementar codigo; actualiza solo el doc y reporta. Sin push.
```

L5. T1 amendment closed by gentle-ai-worker (Manager cross-contract notice, L4: question 4 of the coupling contract). Slice boundary: DOCS-ONLY targeted amendment to `odd/tasks/prose-contradiction.md` — added the `### Contrato de resolve/accept de prosa: refuted, estados y refusals` subsection after answer 4 (:170-181), Q9 in `## Preguntas abiertas` (:275-282), the Q9 block note on the T4 row (:291), and L4 verbatim (:354-368); no source, test, `docs/` edit, vendor/LLM call, or commit made (`Commit: pending close-out`). T1 remains done; verbatim L1/L2 and S1-S8 untouched. Structural readback observed after this amendment: `git status --short` = `?? odd/tasks/prose-contradiction.md` (only entry); `wc -l odd/tasks/prose-contradiction.md` = 370 lines; `grep -c '^S[0-9]' odd/tasks/prose-contradiction.md` = 8; `git diff --stat` = empty (the file is untracked, so the diff shows nothing); `grep -n '^#' odd/tasks/prose-contradiction.md` shows `### Contrato de resolve/accept de prosa: refuted, estados y refusals` :170, `### 5. Threat y ciclo de vida` :183, `### Q9. "refuted" sobre un finding de prosa` :275, `## Tasks` :284, `## Log` :295, with the verbatim L1 headings inside the Log fence at :302, :305, :315, :321 (`## Log` remains last in document order). Next step: the Lead's assess/verify/ship.

L6. T1 closed by gentle-ai-worker (close-out of the contract document; supersedes the `pending close-out` placeholder in the T1 row). The document is committed on branch `odd/prose-contradiction-contract` at `06cb583c7cfa100accb5c14935f70cab628275fe` (`docs(odd): add prose-contradiction contract`, 1 file changed, 370 insertions, 0 deletions). Pre-commit gates observed passing on that commit: `fallow:ci` 0 dead-code / 0 complexity / 0 duplication; `tsc -p tsconfig.foundation-strict.json --noEmit`; `commit-msg`; no `--no-verify` used. Independent read-only verification: the L1 block is byte-identical to the retained Manager brief (sha256 `bbc081549d700e4fec81c1fb422d4c9b21ac32f020f2e178c5aef5416c1d68c4`); 53/54 exact code citations resolve and the single exception (`packages/wiki/src/linter/types.ts:98`, file now 63 lines) is the deliberately historical one self-flagged in the document; only `odd/tasks/prose-contradiction.md` changed in the worktree. Assess returned RDD off / risk medium / writer self-verification plan. Next step: Manager decisions on Q1, Q2, Q3/Q4/Q5/Q9 and Q7 before T2-T5 may start.

L7. Verbatim, Manager decision block:

```text
## DECISIONES APROBADAS POR EL MANAGER
- **Q1:** extender el **semantic engine con el port de candidatos de prosa** (reusa guards/policy/verdict store; respeta frontera wiki<->kg). NO regla en `packages/wiki/src/linter/`, NO auditoria solo-backfill.
- **Q2:** reusar **`kg_contradiction_findings` + columna nullable `prose jsonb`**; se preservan las **21 keys y su orden**, `prose` se agrega al final y solo cuando no es null. Nada de tabla wiki.* ni hermana. (Evaluar si hace falta migracion: agregar columna nullable + registrar en `scripts/apply-schemas.sh`+`schema.sql`+registry si el repo lo exige; justificar.)
- **Q3:** **0 llamadas de vendor aprobadas**; implementacion con tests deterministas (scripted client). Si al terminar hace falta probe real, reportar numero exacto de llamadas y esperar aprobacion. Diseno aprobado: **1 llamada JEV por par** (parrafo con cita x rango citado), dedupe por `claimHash`, cache `content_hash+model`, tope `LLMWIKI_CONTRADICTION_MAX_PAIRS`.
- **Q4/Q5/Q6:** umbral 0.7 + `keepsFinding`, `INSUFFICIENT_EVIDENCE` nunca finding; prompt en ingles, comparacion en idioma de la fuente; claim = parrafo con la cita (mismo recorte que `packages/wiki/src/eval/citation-support.ts:100-120`), cita que no resuelve => no es contradiccion.
- **Q7:** **compile-time con change-set gating + backfill por auditoria explicita** (idempotente y sin costo si ya esta cacheado).
- **Q9 (refuted en prosa) — Opcion A:** `refuted` = veredicto solo del finding -> `status='refuted'` + `resolved_at` + `ResolutionRecorded` (`decision:"rejected"`, reason, actor), **ningun `EdgeRetired`**; `refutedBy` no aplica (si viene no vacio -> 422 `not_an_affected_relationship`), `reason`+`actor` obligatorios; refutar nunca edita pagina/claim/arista.
- **Confirmados:** shape `prose?: {documentId?, page?, line?, claim?, citation?, fragment?}` anidado, todo opcional, sin `findingKind` (discriminador = `rule`); `rule: "prose-contradiction"`, `class: "prose"`, `tier: "provider-judgement"`, `classification: "contradicted"`; `findingId` sigue `kgf:<16hex>` por `deriveFindingId`; resolve/accept reusados tal cual **sin cambiar keys** (resolve 7 keys, accept 7 keys, findings DTO 21 keys); `documentId` = uuid de `stack_documents` via `storage_path` (`wiki.pages.source_identity` = `source_documents.source_identity` = `stack_documents.storage_path`), null si no resuelve; **`auto_retired` no puede tocar prosa** (pinealo con test); `prose` nunca lleva `threat` HIGH ni block (siempre MEDIUM).
```

These decisions resolve Q1, Q2, Q3/Q4/Q5, Q7 and Q9 and unblock T2-T5.

L8. T2 closed by gentle-ai-worker (S2, S4; candidate port only — no vendor/JEV call, no finding emission, no persistence, no trigger). Slice boundary: adds the prose-candidates seam in `@repo/foundation` plus its new subpath export `@repo/foundation/prose-candidates-port`, the wiki-side reader/adapter and the KG-side acceptance module, each with its focused test file; no `docs/`, migration, route, store or baseline edit, no wiki→kg import added (`eslint.config.mjs:149-154,173-178`; `scripts/eslint-rules/dimension-boundary.mjs`), no `superseded*` designator named (`served-prose-citations.test.ts` 16/16), zero vendor calls, no `graph_events` or `ontology_*` write and no `addNode/addEdge/removeNode/removeEdge/updateEdge`. Files: `packages/foundation/src/prose-candidates-port.ts` (+ test), `packages/foundation/package.json` (subpath export only), `packages/wiki/src/dimensions/wiki/prose-candidates.ts` (+ test), `packages/llmwiki-kg/ts/src/core/semantic/prose-candidates.ts` (+ test). TDD observed: RED on the three new suites (20 tests; missing modules and missing `./prose-candidates-port` specifier) before implementation; GREEN 3 files / 20 tests including the three DB-backed reader cases; no PRESERVE case was added because the change touches no existing command, option or shared helper. Gates observed on the final tree: focused vitest 3 files / 20 tests passed; `tsc --noEmit` exit 0; `typecheck:foundation` exit 0; `typecheck:kg` 907 files / 0 diagnostics; `typecheck:tests` exit 1 with only the two base entries (`packages/wiki/src/ingest/web-error-redaction.test.ts` 1 exceeds baseline 0; `test/viewer-graph.test.ts` 11→0), none in touched files; `lint` exit 1 with only the nine base findings (zero in touched files); `FALLOW_BASE=881e581a72a37b9a8d017eb188f8ed55d74682b3 fallow:ci` 0 dead-code / 0 complexity / 0 duplication introduced; `fallow:kg` 0/0/0 introduced; `served-prose-citations.test.ts` 16/16. Commit: pending close-out. Risk: item 3 (new foundation subpath export + cross-dimension port).
Convention: the prose-candidates port is declared in `@repo/foundation` because both dimensions may import it and neither may import the other (subpath export only; pure readonly data; no singleton, setter, mutable default or ambient `process.env`); absence follows the named no-op default precedent (`noWikiCorpus`) because a KG-only deployment has no wiki corpus; the citation grammar is reused in place from `packages/wiki/src/utils/markdown.ts` (`extractClaimCitations`, `splitProseParagraphs`) rather than moved or copied; the claim × span fingerprint lives once in foundation beside the port.
T2 verifier-fix (same allowed surfaces: `packages/wiki/src/dimensions/wiki/prose-candidates.ts` and its test only): Blocker 1 — claimText/claimHash now match citation-support's slice by stripping EVERY `^[...]` marker with the citation-support pattern (`packages/wiki/src/eval/citation-support.ts:96-98`), malformed markers included; probe `Claim^[notes.md:5-6] and ^[notes.md:7-5].` yields `claimText = "Claim and ."` and `claimHash === proseCandidateClaimHash("Claim and .", SPAN)`. Blocker 2 — `locateParagraph` accepts an occurrence only when the block ending there is one `splitProseParagraphs` kept (`isKeptProseBlock`), so a claim repeated inside a fenced code block, list item, blockquote or heading never supplies the line; probes yield `pageLine = 5` (code-block repeat) and `pageLine = 7` (list/blockquote/heading repeat). RED observed before the fix: wiki suite 3 failed / 7 passed (claimText assertion; `pageLine` 2 vs 5; `pageLine` 1 vs 7). GREEN after: focused vitest 3 files / 23 tests passed (wiki 10); `tsc --noEmit` exit 0; `typecheck:foundation` exit 0; `typecheck:kg` 907 files / 0 diagnostics; `lint` exit 1 with only the nine base findings (zero in touched files); `fallow:ci` 0 dead-code / 0 complexity / 0 duplication introduced; `fallow:kg` 0/0/0 introduced. Commit: pending close-out.

L9. Verbatim, Chief decision block (recorded by T3):

```text
## DECISIONES DEL CHIEF — ambas enmiendas APROBADAS
**1. Q9 -> A1 (no A2), confirmado.** NO se toca vocabulario canonico ni `graph_events`. `refuted` en prosa = `status='refuted'` + `resolved_at`, SIN `ResolutionRecorded`, igual que los otros 6 veredictos; `reason`+`actor` se validan **obligatorios non-blank** en el body y la respuesta de resolve mantiene sus 7 keys sin cambios.
- **Dejar EXPLICITA en el feature doc la limitacion:** para prosa refutada el `reason`/`actor` **no se persiste** (solo se valida en la request y se devuelve en la respuesta); documentar que si el contrato actual del provider no exige persistirlos para los otros 6, es coherente (verificar y citar file:line).
- **Verificar y pinear con tests:** que `resolveContradictionFinding`/la ruta NO exijan `sides` para el status `refuted` de prosa, y que el **409 `no_refutable_claim` no aplique a prosa** (rama propia por kind/rule de prosa, no el camino KG).
**2. Q4 -> aprobado el diseno del Lead.** Columna `classification:"contradicted"` verbatim; gate propio de prosa con `DEFAULT_MIN_REPORTED_CONFIDENCE=0.7` + `classification==="contradicted" && confidence>=0.7`; sin tocar `SemanticClassification`/`CONTRADICTORY_CLASSIFICATIONS` ni el prompt KG. **Dejar en el doc que el gate de prosa es separado del de KG y por que** (cita `severity.ts:166-178`, `semantic/types.ts:55`, `questions.ts:114-131`).
**3. Docs obligatorios:** actualizar `docs/kg-mcp.md` y `docs/mcp-payload-pins.md` con el detalle de prosa — shape `prose`, `rule`/`class`/`tier`/`classification`, y explicitamente que **`refuted` de prosa no emite evento (`ResolutionRecorded`) ni retira aristas (`EdgeRetired`)**, y que `auto_retired` no toca prosa. Openapi/finding-questions-contract si aplica.
**4. Amendment rationale (DECISION MANAGER):** el pedido original Q9 decia 'ResolutionRecorded' pero el contrato canonico exige 1-2 sides y prosa tiene 0 -> enmienda a A1 (veredicto solo del finding; refutar nunca edita pagina/claim/arista; refutedBy no vacio -> 422; reason+actor obligatorios).
```

L9 note: this Chief block amends Q9 to A1 (prose `refuted` = `status='refuted'` + `resolved_at` only, no `ResolutionRecorded` event, no `EdgeRetired`, `refutedBy` does not apply) and approves the Q4 design (a prose gate separate from the KG gate: `classification === "contradicted"` and `confidence >= 0.7`, `DEFAULT_MIN_REPORTED_CONFIDENCE = 0.7`, without touching `SemanticClassification`, `CONTRADICTORY_CLASSIFICATIONS` or the KG prompt). The explicit limitation stands: for a refuted prose finding `reason`/`actor` are validated non-blank in the request body only (`packages/llmwiki-kg/ts/src/routes/stacks-contradictions.ts:92-100`) and never persisted — coherent with the provider's existing contract for the other six verdicts, where `resolveContradictionFinding` writes only `status` and `resolved_at` (`packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts:814-818`) and `reason`/`actor` reach the event log only on the KG refute branch (`packages/llmwiki-kg/ts/src/mcp/resolve-contradiction.ts:241-242`).

L10. T3 closed by gentle-ai-worker (S2, S3, S4; persistence and vocabularies only — NO JEV/vendor call, NO prose finding emission, NO compile-time trigger or backfill surface, NO refuted-path change; those stay for T4/T5). Slice boundary: a new migration `packages/llmwiki-kg/db/migration_contradiction_prose.sql` (one nullable `prose jsonb` `add column if not exists`, mirrored into `packages/llmwiki-kg/db/schema.sql` and registered in `scripts/apply-schemas.sh` immediately after `migration_contradiction_quarantine.sql`), the DTO/input/store changes in `packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts` (optional `prose` object appended LAST and only when non-null, validated without `any` on read, `class: "prose"` accepted), the boundary `FindingClass` union in `packages/llmwiki-kg/ts/src/core/lint/findings.ts` (`KgFindingClass` stays closed; `KgFinding.class` widened), the new `packages/llmwiki-kg/ts/src/core/lint/prose-contradiction-rule.ts` exporting `KG_PROSE_CONTRADICTION_RULE = "prose-contradiction"` registered in `RuleId`, `RULE_ANCHORS` (`rowAnchored: false`), `RULE_AXIS_BINDING` (existing `absence` arm) and `SEMANTIC_RULE_IDS`, the two registry/column tests (`test/schema/kg-contradiction-findings-mirror.test.ts`, `contradiction-store.test.ts`) and the axis/threat/tier census tests, plus `docs/kg-mcp.md`, `docs/mcp-payload-pins.md` and `docs/finding-questions-contract.md`. Untouched: `ResolutionSides`, `graph_events`, `ontology_*`, the refute path (`contradiction-refutation.ts`), `resolveContradictionFinding`, `semantic_assessment_cache`, `KgFindingClass`, `CLASS_TABLES`, `CLASS_WORDING`, every baseline. Design decisions recorded: an unusable stored `prose` jsonb value (not a plain object, or no known well-typed key) drops the `prose` key instead of failing the read; `class: "prose"` is in `STORED_CLASSES`; `KgFinding.class` widening broke no KG-only consumer (`tsc --noEmit`, `typecheck:kg` 908 files / 0 diagnostics, `typecheck:tests` only the two base entries); the prose rule is classified in `SEMANTIC_RULE_IDS` (observed counts: 11 deterministic unchanged, 3 semantic, NOT in `RULE_THREATS`) — the brief's "11/2 -> 12/2" was a miscount because the prose rule is semantic, so the observed truth is 11/3 and the assertion pins that. TDD observed: RED before implementation — 5 focused test files failed (4 could not load the missing `prose-contradiction-rule.js`; `rule-threat-census.test.ts` saw `SEMANTIC_RULE_IDS` length 2 against 3) — then GREEN. Focused suites GREEN: `contradiction-store.test.ts` 16 tests (includes the KG row's 21-key order pinned, `prose` appended LAST, prose round-trip, `class:"prose"` beside entity/relationship, unusable jsonb dropped, and a prose finding never retired by `retireStaleContradictionFindings`), `accept-finding-cycle-rule.test.ts` 3 tests (a stored prose row is accepted by its `kgf:` id through `composedFindingOf`), `rule-axis-binding.test.ts` 5 tests (14 rules: 6 axis / 8 absence), `rule-threat-census.test.ts` 4 tests (11 deterministic / 3 semantic), `rule-tier-census.test.ts` 8 tests (prose rule semantic, no rule default, written MEDIUM reads as MEDIUM), `contradictions.test.ts` 6 tests (`ROW_KEYS` 21 keys unchanged), `served-prose-citations.test.ts` 16/16. Schema suites: `kg-contradiction-findings-mirror.test.ts` + `merge-union-registry.test.ts` 2 files / 31 tests passed. Gates observed on the final tree: `tsc --noEmit` exit 0; `typecheck:foundation` exit 0; `typecheck:kg` 908 files / 0 diagnostics; `typecheck:tests` exit 1 with only the two pre-existing base entries (`packages/wiki/src/ingest/web-error-redaction.test.ts` 1 exceeds baseline 0; `test/viewer-graph.test.ts` 11→0), none in touched files; `lint` exit 1 with exactly the 9 pre-existing base findings (document-consolidation.ts:257,:470; flip-certificate.ts:641,:494; live-projection.test.ts:182; verdict-writers.test.ts:126; source-forget.test.ts:610,:431; page-removal-retires-graph.test.ts:475), none in touched files; `FALLOW_BASE=881e581a72a37b9a8d017eb188f8ed55d74682b3 fallow:ci` 0 dead-code / 0 complexity / 0 duplication introduced; `fallow:kg` 0/0/0 introduced (a first cut of `proseOf` exceeded the CRAP threshold at cyclomatic 13 and was split into small helpers before green). No vendor/JEV call, no `graph_events` or `ontology_*` write, no `addNode/addEdge/removeNode/removeEdge/updateEdge`, no commit made. Risk: item 3 (changes the served findings DTO contract and widens the stored class and rule vocabularies other consumers read).
Convention: a prose finding's `prose` object travels on the optional `prose jsonb` column and is appended LAST on the DTO only when non-null, so the 21-key order is byte-identical for every KG row; `KgFindingClass` stays closed and a boundary `FindingClass` union (`KgFindingClass | "prose"`) is the only widening (`StoredContradictionFinding.class`, `ContradictionFindingInput.class`, `KgFinding.class`, `STORED_CLASSES`); the prose rule is registered in the four catalogs (`RuleId`, `RULE_ANCHORS` with `rowAnchored: false`, `RULE_AXIS_BINDING` on the existing `absence` arm, `SEMANTIC_RULE_IDS`) and NOT in `RULE_THREATS`.
T3 verifier-fix (same T3 scope; additional allowed surfaces `contradiction-tools.ts`, `docs/ingest-lint-contract.md`, `contradiction-retirement.ts`, its existing test file and new `prose-finding-boundary.test.ts`): Blocker 1 (stale rule counts in docs) — `docs/kg-mcp.md` counts fixed to fourteen rules (registry total map, accept-capable list, "a fifteenth rule nobody registers"), `mcp/accept-finding.ts` JSDoc counts updated (ALL FOURTEEN / FIFTEENTH / eight of the fourteen), and the stale ordinals in `rule-catalog.ts`, `rule-axis-binding.test.ts` and `accept-finding-cycle-rule.test.ts` fixed; `docs/ingest-lint-contract.md` capability-table and verification-note counts now state the observed truth (14 exported rule-id constants: 11 deterministic `kg.*` + 3 semantic; 12 census ids; the documented grep yields 14 and the `sed` command yields 12), the rule-identifiers table gained `"prose-contradiction"` (`core/lint/prose-contradiction-rule.ts:38`), and the semantic-rules note names `prose-contradiction` as a semantic rule with a written judgement threat (always `MEDIUM`, never a rule default, never `HIGH`/blocking). Blocker 2 (stale served MCP description) — `mcp/contradiction-tools.ts` `LIST_CONTRADICTIONS_DESCRIPTION` now names the appended, conditionally present `prose` object (six optional fields) and the third shape (`class: "prose"` under `prose-contradiction`), consistent with `docs/kg-mcp.md` §`list_contradictions`. Advisory closed — `retireStaleContradictionFindings` now excludes prose in the sweep predicate itself (`finding.class <> 'prose'`; the query extracted into `reportedSideRows` to stay under the 39-line function limit), so a prose finding is NEVER eligible for `auto_retired` regardless of its affected rows, while KG two-relationship-row retirement is unchanged; pinned by a new case in `contradiction-auto-retire.test.ts` that persists a KG and a prose finding over the same two rejected relationship edges (KG is `auto_retired`, prose stays `reported`). New probe file `packages/llmwiki-kg/ts/src/core/lint/prose-finding-boundary.test.ts` (3 tests): the MCP `list_contradictions` reader serves a KG row as exactly its 21 keys in order with no `prose` and a prose row as the same 21 keys with `prose` LAST (equal to the stored object); resolving a prose finding with `keep_both` returns the same 21+`prose` shape with `prose` last; a stored prose finding's `row_to_json` is byte-identical before and after `retireStaleContradictionFindings`, still `status: reported` with `resolved_at: null`. TDD observed: RED before the guard — `contradiction-auto-retire.test.ts` saw the prose finding `auto_retired` where `reported` was expected, and `prose-finding-boundary.test.ts` saw `row_to_json` differ (`status` moved to `auto_retired`, `resolved_at` set); GREEN after — focused 8 files / 60 tests passed (retirement 11, retirement probes 10, prose boundary 3, store 16, accept-finding-cycle 3, axis-binding 5, threat-census 4, tier-census 8). Gates on the final tree: schema suites 2 files / 31 tests passed; surface suites (mcp contradictions, mcp-tools, kg-app, mcp-transport, flow-surface-parity, flow-surface-http-direction, served-prose-citations) 7 files / 72 tests passed; `tsc --noEmit` exit 0; `typecheck:foundation` exit 0; `typecheck:kg` 909 files / 0 diagnostics; `typecheck:tests` exit 1 with only the two pre-existing base entries (`packages/wiki/src/ingest/web-error-redaction.test.ts` 1 exceeds baseline 0; `test/viewer-graph.test.ts` 11→0), none in touched files; `lint` exit 1 with exactly the 9 pre-existing base findings (document-consolidation.ts:257,:470; flip-certificate.ts:641,:494; live-projection.test.ts:182; verdict-writers.test.ts:126; source-forget.test.ts:610,:431; page-removal-retires-graph.test.ts:475), none in touched files (a comment inside the sweep SQL template was moved into JSDoc after `contradiction-retirement.ts:277` tripped max-lines-per-function at 43); `FALLOW_BASE=881e581a72a37b9a8d017eb188f8ed55d74682b3 fallow:ci` 0/0/0 introduced; `fallow:kg` 0/0/0 introduced; `build` exit 0. Commit: pending close-out.
