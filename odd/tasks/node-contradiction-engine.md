# node-contradiction-engine

Make the semantic contradiction engine accept graph nodes taken from the compile change set: a node is normalised into a claim and adapted into a comparable pair, so the engine stays pairwise (JEV compares two elements, always). Adds the contradiction-cases reader and the conflict resolver, all inside `packages/llmwiki-kg`.

## Specs

S1 — The engine's input is the graph nodes of the compile change set, judged heuristically and by JEV. User: "el engine procesa nodos el graph Change" and "en ese engine por heuristica con jev debe ser evaluados los nodos".

S2 — A contradiction is always between two elements, so node candidates are adapted into pairs; the engine keeps its pairwise claim comparison instead of gaining a second evaluation path. User: "una contradiccion se da entre 2 elementos siempre asi que tendras que adecuar esos nodos para que el engine funcione".

S3 — Scope is option B with node-against-ontology and node-against-node evaluation. Option "identity of the node against its own claims" is explicitly excluded. User: "B segiamos con B con III y II" and "3" and "4" both confirmed: "3 si haz eso" / "4 si deben estar dentro de package/llmwiki-kg".

S4 — Test-first, in this order: tests for the engine first, then an integrated test over the compile change set. User: "primero hagamos tests al engine y luego test integrado con el graph Change".

S5 — The contradiction-cases reader is in scope: a persisted contradiction must stop being write-only. Today `mcp/flow-surface.ts:453-462` declares the `contradiction_cases` transport absent.

S6 — The conflict resolver and its policy engine are in scope, with a writer for the existing `status` column and a resolution timestamp.

S7 — Everything lives inside `packages/llmwiki-kg`. No new workspace packages, no package renames, no RDF/SHACL/OWL layer, no second model vendor.

## Tasks

- T1 — Node candidates: normalise a node into a claim and adapt nodes into comparable pairs (S1, S2, S3, S4). Route: inline parent. Commit: c43288b7.
- T2 — Node-against-node rule, JEV-judged (S3, S4). Route: inline parent. Commit: c43288b7.
- T3 — Node-against-ontology rule, JEV-judged (S3, S4). Route: inline parent. Commit: c43288b7.
- T4 — Contradiction-cases reader: MCP tool plus HTTP route plus the flow-surface declaration (S5). Route: inline parent. Commit: pending.
- T5 — Conflict resolver and policy engine: `status` writer, resolution timestamp, explicit non-LLM policy (S6). Route: inline parent. Commit: pending.
- T6 — Integrated test over the compile change set (S4). Route: inline parent. Commit: PENDING_SHA.

## Log

L1 — User, verbatim: "la meta seria hacerle test al semantic contradiction engine y que el input sea el diff graph que hace el compile y en ese engine por heuristica con jev debe ser evaluados los nodos"

L2 — User, verbatim: "C necesitamos que el engine admita nodos, primero hagamos tests al engine y luego test integrado con the graph Change"

L3 — User, verbatim: "el engine procesa nodos el graph Change, pero una contradiccion se da entre 2 elementos siempre asi que tendras que adecuar esos nodos para que el engine funcione . 3 si haz eso 4 si deben estar dentro de package/llmwiki-kg , B segiamos con B con III y II"

L4 — Decision (parent, correctable): a node is adapted into the existing claim shape rather than the engine gaining a node-aware comparison path, because the engine's JEV request, state renderer and severity filter are already claim-pair shaped and reusing them avoids a second evaluation path with its own billing.

L5 — Evidence (parent, after four read-only audits): the compile change set is `GraphChange` (`core/contradiction/types.ts:44`) carrying `touchedEntityIds` and `writtenRelationships` only — no edges, no deletions. Edge candidates come from `selectCandidatePairs` (`core/contradiction/candidates.ts:265`) with a 200-pair cap. The engine stamps `threat: "HIGH"` unconditionally (`core/lint/semantic-contradiction.ts:139`). `keepsFinding` filters after the billed call (`core/contradiction/evaluate.ts:175`). The contradiction table has no reader in production and its `status` column has no writer.

L6 — Decision (parent, delegated as D3): `threat: "HIGH"` on BOTH node rules. HIGH keeps exactly one meaning — the semantic engine judged a contradiction — and a node pair is the same judgement over a different pair shape, so it carries the same word. Consequence, verified against the code rather than assumed: HIGH now has two shapes (a relationship pair and an entity), and NEITHER reaches `refuseUnlessClear` — the assessment runs after tx1 commits and is persisted in tx2 (`routes/ingest/compile-chunks.ts:393-418`), so `refuseUnlessClear` (`routes/ingest/verdict-gate.ts:379`) never sees a contradiction finding; the blocking word travels in the stored finding's `threat` column (`core/lint/contradiction-store.ts`). The relationship shape's status is unchanged by this unit.

L7 — Decision (parent, delegated as D1, reachability verified here): the ontology side of a `node-ontology` pair is the type catalog's `EntityTypeDef.definition` (`core/catalog/types.ts:49`), never `Ontology` (`core/ontology.ts:76`), which carries only `entityTypes: readonly string[]` and no prose and therefore cannot be the second element of a semantic comparison. Reachability: the catalog is per-Stack, resolved once by `loadStackCatalog` (`core/catalog/stack-catalog.ts:202`) at the compile's read stage and ALREADY held at the assessment line as `prepared.catalog` (`routes/ingest/compile-chunks.ts:260,395`), so the seam needs no new resolution and no new dependency — `NodeClassVocabulary` accepts a `TypeCatalog` as-is. A bare allowlist (an `Ontology`) still satisfies it, and then the class claim states the class name and nothing more; a class the vocabulary does not declare produces no candidate at all, which is the pre-spend skip.

L8 — Decision (parent, delegated as D2): the node ceiling is `Math.max(0, options.maxPairs ?? DEFAULT_MAX_NODE_PAIRS)`, literally the edge ceiling's arithmetic with no fallback-to-default, so a non-positive value retrieves nothing. The option KEY is `maxPairs`, mirroring `selectCandidatePairs` (`core/contradiction/candidates.ts:290`): the T1 RED passes `{ maxPairs: 1 }`, the delegated note spelled it `maxNodePairs`, and the test is the contract.

L9 — Decision (parent, delegated as D6): `runContradictionEngine` answers the zeroed result for a change set that touched nothing BEFORE `input.source.edgesFor` is reached, for the reason `neighbourhood-on-transaction.ts:74` already short-circuits inside the port: every candidate needs a touched endpoint, so the read could only be discarded. It is a guard and not a behaviour change — no pre-existing test pinned the read count for an empty change set, and the differential over the pre-existing suites (base commit vs this change) shows no other difference in any of them.

L10 — Consequence (verified while implementing T2/T3): the two node rules are new `KG_*_RULE` constants, so the package's two totality guards force them into the MCP registries — `RuleId` + `RULE_ANCHORS` (`mcp/accept-finding.ts`) and `RULE_AXIS_BINDING` (`mcp/rule-axis-binding.ts`) — and the counts those guards pin move from nine rules (six axes, three absences) to eleven (six axes, five absences). `kg.semantic-type-mismatch` is `rowAnchored: true` because its subject is an entity NAME several rows of a Stack may carry, so the accept surface's existing row-count consequence applies to it unchanged; `kg.semantic-node-conflict` is not row-anchored because its subject names two entities.

L11 — Decision (T6, parent-directed): the node projection the compile feeds the engine is a READ of `ontology_entities` rows, inside the SAME short read transaction the assessment already opens for the edges (`neighbourhoodInShortTransaction`, `core/lint/semantic-contradiction.ts`), scoped exactly as the edge read is — `stack_id = <the change set's stack>` and `id = any(touchedEntityIds)` — with an empty change set answering `[]` before any statement, the discipline the edge port already keeps at `neighbourhood-on-transaction.ts:74`. The folded `PreparedIngest.entityIds` map was rejected as the source: it is keyed by entity NAME and carries no class, so a node built from it could satisfy neither `node-node` (two nodes sharing one DECLARED class) nor `node-ontology` (a node against its own class), and the pair would have to be invented — the same fabrication `changeset.ts` refuses when it declines to invent deletions. Consequence, verified rather than assumed: `assessCommittedContradictions` reads the rows itself when the caller holds no projection, the compile seam supplies `prepared.catalog` as `classVocabulary` (a `TypeCatalog` satisfies `NodeClassVocabulary` structurally, no conversion), and an engine-enabled deployment now bills one `node-ontology` candidate per touched entity whose class the Stack declares — which is why the pre-existing contradiction suites' fixtures moved to classes the catalog does not declare, so their counts keep meaning the edge pass and the node pass keeps its own end-to-end file.
