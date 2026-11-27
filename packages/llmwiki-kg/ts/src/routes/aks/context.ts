/**
 * @file packages/llmwiki-kg/ts/src/routes/aks/context.ts
 * @description `POST /aks/v1/context` — retrieval plus an LLM selection pass.
 *
 * This is the endpoint that costs money: it embeds the question, retrieves
 * candidate chunks, then asks a model which of them matter. The selection prompt
 * and its parser live here because they are the contract the model answers against.
 */

import { sql } from "drizzle-orm";
import type { Request, Response } from "express";

import { resolveStackAuthority } from "../../core/stack-authority.js";
import { embedQuery } from "../../core/extraction.js";
import { complete, LlmBudgetExhaustedError } from "../../core/llm_clients.js";
import { retrieveRelevantChunks } from "../../core/retrieval.js";
import type { Database } from "../../db.js";
import { AKSContextRequest, AKSContextResponse, legacyStackFieldFailure } from "../../dto.js";
import type { AKSRelationshipDto } from "../../dto.js";
import {
  ENTITY_COLUMNS,
  RELATIONSHIP_COLUMNS,
  fetchContributingDocuments,
  rowToEntity,
  rowToRelationship,
  toPostgresArrayLiteral,
} from "../../core/aks_serializers.js";
import type { EntityRow } from "../../core/aks_serializers.js";
import {
  CLASSIFICATION_COLUMNS,
  withClassificationState,
  type ClassificationColumns,
} from "../../core/graph_read.js";
import { quarantineClause } from "../../core/lint/contradiction-quarantine-filter.js";
import { retirementClause } from "../../core/retirement-filter.js";
import { toFastApiValidationError } from "../../errors.js";
import { sendApiError, sendValidationError } from "./response.js";

// POST /aks/v1/context
// ---------------------------------------------------------------------------

/** One entry of the entity catalog the prompt shows the model. */
type CatalogRow = {
  name: string;
  type: string;
};

/** Numbers of chunks requested, and of catalog rows offered, matching Python. */
const CONTEXT_CHUNK_LIMIT = 8;
const CONTEXT_CATALOG_LIMIT = 200;

/**
 * Tokens the selection ANSWER needs: a small JSON object of entity names.
 *
 * This is what the old `complete(prompt, 1024)` was actually sized for, and it
 * stays the answer half of the request budget below.
 */
const SELECTION_ANSWER_TOKENS = 1024;

/**
 * Tokens the model spends BEFORE answering, which the answer budget cannot cover.
 *
 * Measured against OpenRouter with a realistic 8.3 kB extraction prompt: at
 * `max_tokens: 1024` every response came back `finish_reason: "length"` with
 * `content: null` (0 of 8 usable), while at 4096 eight of eight answered with at
 * most 748 reasoning tokens. The upstream was healthy (HTTP 200 in 46 of 46
 * calls, no 429), so the budget was the defect. 3072 is the headroom that turns
 * the measured-good 4096 back into a sum the call itself justifies.
 */
const SELECTION_REASONING_HEADROOM_TOKENS = 3072;

/**
 * Output budget of the one selection call: what it must answer plus the reasoning
 * a model spends getting there.
 *
 * DERIVED, not a bumped constant: a number sized for one model's answer shape is
 * exactly the defect this replaces when the model reasons first. A model that
 * answers without reasoning simply leaves the headroom unused — an unused budget
 * costs nothing, while a missing one costs the whole call.
 */
export const SELECTION_MAX_TOKENS = SELECTION_ANSWER_TOKENS + SELECTION_REASONING_HEADROOM_TOKENS;

/**
 * Output budget of the ONE escalation attempt, derived from the budget above.
 *
 * Derived, not tuned: escalation exists to let an answer the provider truncated
 * finish, so it doubles the budget that was demonstrably too small rather than
 * introducing a second magic number for the same boundary. It is a one-shot
 * allowance, never a tuning knob and never the request's default.
 */
export const SELECTION_RETRY_MAX_TOKENS = SELECTION_MAX_TOKENS * 2;

/**
 * One selection call: the answer budget, and ONE escalation when it runs out.
 *
 * WHY the error CLASS and not every failure. An exhausted budget is the one
 * provider failure a larger budget can actually fix — the model was billed for
 * reasoning and never reached its answer — so repeating it is worth a second
 * request. A provider outage is not: a bigger budget does not repair a dead
 * upstream, so a repeat there only spends the request again and reports the wrong
 * system. That distinction is expressible only because the truncation case is its
 * own class ({@link LlmBudgetExhaustedError}, 502) instead of a status-less
 * `LlmError`; before it existed the route had to choose between retrying every
 * failure and retrying none.
 *
 * WHY exactly one escalation. The budget is a measurement, not a knob: if double
 * the measured-adequate budget still truncates, the answer is not small enough to
 * finish inside any budget this call can justify, and looping would spend a
 * growing number of requests to learn nothing. The failure then surfaces with its
 * own status, so the operator still sees which condition it was.
 */
async function completeSelection(prompt: string): Promise<string> {
  try {
    return await complete(prompt, SELECTION_MAX_TOKENS);
  } catch (error) {
    if (!(error instanceof LlmBudgetExhaustedError)) throw error;
    return complete(prompt, SELECTION_RETRY_MAX_TOKENS);
  }
}

/** The three confidence levels the response model allows. */
const CONFIDENCE_LEVELS = ["HIGH", "MEDIUM", "LOW"] as const;

/** A confidence level, after Python's `.upper()` and its fallback to `LOW`. */
type ConfidenceLevel = (typeof CONFIDENCE_LEVELS)[number];

/** The model's parsed selection, before it is trusted. */
interface Selection {
  readonly entityNames: string[];
  readonly reasoning: string;
  readonly confidence: ConfidenceLevel;
}

/**
 * Renders `response.choices[0].message.content` as Python would read it after
 * `json.loads`.
 *
 * The prompt asks for bare JSON, but models fence their answers anyway, so the
 * Python handler strips one ``` fence before parsing. Reproduced verbatim,
 * including the `json` tag strip: `raw.split("```")[1]` takes the text between
 * the first two fences.
 */
export function stripCodeFence(raw: string): string {
  let text = raw;
  if (text.startsWith("```")) {
    text = text.split("```")[1] ?? "";
    if (text.startsWith("json")) {
      text = text.slice(4);
    }
    text = text.trim();
  }
  return text;
}

/** True when `value` is a plain JSON object, as `json.loads` would yield a dict. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parses the model's answer into a {@link Selection}, or `null` when the text is
 * not JSON at all.
 *
 * `null` maps to Python's `json.JSONDecodeError` branch, which answers the
 * "malformed entity selection" response rather than an error. Everything *after*
 * a successful parse stays unvalidated in Python — it indexes the dict directly —
 * so a wrong shape raises `AttributeError` and becomes a 500. That is reproduced
 * by throwing a `TypeError`, which the error handler renders as the same 500.
 */
export function parseSelection(raw: string): Selection | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripCodeFence(raw));
  } catch {
    return null;
  }

  if (!isPlainObject(parsed)) {
    throw new TypeError("LLM returned JSON that is not an object");
  }

  const names = parsed["entity_names"] ?? [];
  if (!Array.isArray(names)) {
    throw new TypeError("LLM returned a non-list entity_names");
  }
  const entityNames = names.map((name: unknown) => {
    if (typeof name !== "string") {
      throw new TypeError("LLM returned a non-string entity name");
    }
    return name.trim();
  });

  const reasoning = parsed["reasoning"] ?? "";
  if (typeof reasoning !== "string") {
    throw new TypeError("LLM returned a non-string reasoning");
  }

  const rawConfidence = parsed["confidence"] ?? "LOW";
  if (typeof rawConfidence !== "string") {
    throw new TypeError("LLM returned a non-string confidence");
  }
  const upper = rawConfidence.toUpperCase();
  const confidence: ConfidenceLevel = isConfidenceLevel(upper) ? upper : "LOW";

  return { entityNames, reasoning, confidence };
}

/** Narrows an uppercased string to one of the three allowed levels. */
export function isConfidenceLevel(value: string): value is ConfidenceLevel {
  return (CONFIDENCE_LEVELS as readonly string[]).includes(value);
}

/**
 * Builds the entity-selection prompt, byte for byte as Python's f-string renders
 * it.
 *
 * The prompt is part of the contract even though the provider is not: it is what
 * the model reads, so any wording change changes which entities come back.
 */
export function buildSelectionPrompt(
  query: string,
  chunkText: string,
  catalogText: string,
  maxEntities: number,
): string {
  return `You are helping route a query to relevant entities in a knowledge graph.

The user's query:
${query}

The most semantically relevant passages from the source documents:
${chunkText}

The compiled entities available in this domain:
${catalogText}

Identify the entities from the catalog above that are most relevant to answering
the query. Return a JSON object with this exact shape:

{
  "entity_names": ["Name1", "Name2", ...],
  "reasoning": "Brief explanation of why these entities are relevant",
  "confidence": "HIGH" | "MEDIUM" | "LOW"
}

Return at most ${String(maxEntities)} entity names. Use exact names from
the catalog. Confidence is HIGH when the passages clearly answer the query
through these entities, MEDIUM when partial coverage, LOW when the Stack
appears thin on this topic.

Return ONLY the JSON object, no other text.`;
}

/**
 * `POST /aks/v1/context` — natural-language query against one Stack.
 *
 * Pipeline, in Python's order:
 *
 * 1. validate the body;
 * 2. resolve the Stack (422 when neither reference is given, 404 when unknown);
 * 3. embed the query and hybrid-retrieve the top 8 chunks — no LLM;
 * 4. one LLM call that picks entity names out of the catalog;
 * 5. look those entities up by exact name, plus the relationships between them;
 * 6. return the subgraph.
 *
 * ## Three empty-answer branches, each with its own reason string
 *
 * The reason text is contractual — it is what a caller shows when nothing was
 * found — and each branch names a *different* cause:
 *
 * - no chunks -> `"No relevant chunks found in the Stack."`
 * - no catalog -> `"Stack has no compiled entities yet."`
 * - LLM returned nothing usable -> `reasoning or "No relevant entities identified."`
 *
 * The last one reuses the model's own reasoning when it gave any, which is why an
 * empty selection can still carry a real explanation.
 *
 * ## Relationships are only those *between* selected entities
 *
 * The relationship query requires **both** endpoints to be in the selection
 * (`from_entity_id = any(...) and to_entity_id = any(...)`), so an edge to a
 * neighbour outside the selection is dropped. That is what makes the response a
 * self-contained subgraph rather than a frontier.
 *
 * ## `entity_names` from the model are not trusted for lookup
 *
 * Names are lowercased and matched with `lower(name) = any(...)`, so casing
 * cannot lose a match, and a name the model invented simply matches nothing. If
 * *none* match, `traversal_path` reports the requested names and the confidence
 * drops to `LOW` — the model's own confidence is discarded on that path.
 *
 * ## Each entity states its classification, and each relationship cannot
 *
 * Both kinds of row live in one Stack now, so an entity the catalog never
 * classified reaches this answer like any other. Each one carries
 * `properties.kg_classification` (state, support state, reason) so a consumer does
 * not present it as a settled catalog type (S42).
 *
 * A relationship has nowhere to say the same thing: `AKSRelationship` is a closed
 * model with no extension point, and the AKS schema permits `properties` on an
 * entity only — which is exactly why this feature keeps relationship classification
 * metadata in its own columns and never invents a field on the wire object (S37).
 * A consumer that must not present an uncertain edge as confirmed reads the
 * classification of the entities it connects, and of the edge through the free-item
 * query on `GET /aks/v1/entities`.
 */
/** Send the canonical empty answer, used by every early exit. */
function sendEmptyContext(
  res: Response,
  query: string,
  reasoning: string,
  traversalPath: readonly string[] = [],
): void {
  res.json(
    AKSContextResponse.parse({
      query,
      entities: [],
      relationships: [],
      traversal_path: traversalPath,
      reasoning,
      confidence: "LOW",
      source_type: "compiled",
    }),
  );
}

/**
 * The ontology-verdict predicate, or nothing at all for the wide default.
 *
 * Every statement this route runs on the ontology tables splices the same fragment, so
 * `accepted_only` narrows the entities AND the edges that connect them. An entity the
 * ontology refused is not merely hidden: it cannot be selected from the catalog, which
 * is why the prompt's own catalog read is narrowed with this fragment too — an answer
 * that names an entity it does not return would be a worse lie than the wide default.
 *
 * @param acceptedOnly - The request's flag; absent and `false` are the same answer.
 * @returns The conjunction to splice in, or an empty fragment.
 */
function verdictClause(acceptedOnly: boolean): ReturnType<typeof sql> {
  return acceptedOnly ? sql`and ontology_verdict = 'accepted'` : sql.empty();
}

/**
 * The entity catalog shown to the model: whole stack, most confident first.
 *
 * The `name, id` tie-break is not cosmetic. Without it two entities of equal
 * confidence were ordered (and, because of the `limit`, even SELECTED) by whatever
 * plan Postgres chose, so the prompt depended on the indexes present. The
 * open-classification migration added stack-leading indexes and changed that plan;
 * the order is now stated instead of inherited.
 */
async function loadCatalog(
  tx: Database,
  stackId: string,
  acceptedOnly: boolean,
): Promise<CatalogRow[]> {
  // The model can only select names it is shown, so this cap is part of what
  // bounds the prompt.
  return tx.execute<CatalogRow>(sql`
    select name, type
    from ontology_entities
    where stack_id = ${stackId}
      ${retirementClause()}
      ${verdictClause(acceptedOnly)}
      ${quarantineClause(stackId, "entity")}
    order by confidence desc, name, id
    limit ${CONTEXT_CATALOG_LIMIT}
  `);
}

/**
 * Load the entities the model selected, matched case-insensitively by name.
 *
 * Ordered by `name, id` for the reason the export query states: homonyms are legal
 * now, and an unstated order here made the response depend on the plan.
 *
 * The classification columns are selected beside `ENTITY_COLUMNS` so the answer can
 * publish each entity's state, exactly as `GET /aks/v1/entities` does. A model that
 * selected a free entity is told so by the response instead of learning it from a
 * label that was never a catalog type (S42).
 */
async function loadSelectedEntities(
  tx: Database,
  stackId: string,
  entityNames: readonly string[],
  acceptedOnly: boolean,
): Promise<(EntityRow & ClassificationColumns)[]> {
  return tx.execute<EntityRow & ClassificationColumns>(sql`
    select ${sql.raw(ENTITY_COLUMNS)}, ${sql.raw(CLASSIFICATION_COLUMNS)}
    from ontology_entities
    where stack_id = ${stackId}
      and lower(name) = any(${toPostgresArrayLiteral(
        entityNames.map((name) => name.toLowerCase()),
      )}::text[])
      ${retirementClause()}
      ${verdictClause(acceptedOnly)}
      ${quarantineClause(stackId, "entity")}
    order by name, id
  `);
}

/**
 * Load the edges whose BOTH endpoints are in the selected set.
 *
 * `(type, from, to)` is a total order inside a Stack, since `unique_edge_per_stack`
 * already forbids a repeated triple, and it keeps the answer's edge list independent
 * of the plan the migration's new indexes produce.
 */
async function loadInternalRelationships(
  tx: Database,
  stackId: string,
  entityIds: readonly string[],
  acceptedOnly: boolean,
): Promise<AKSRelationshipDto[]> {
  const rows = await tx.execute<Parameters<typeof rowToRelationship>[0]>(sql`
    select ${sql.raw(RELATIONSHIP_COLUMNS)}
    from ontology_relationships
    where stack_id = ${stackId}
      and from_entity_id = any(${toPostgresArrayLiteral(entityIds)}::uuid[])
      and to_entity_id = any(${toPostgresArrayLiteral(entityIds)}::uuid[])
      ${retirementClause()}
      ${verdictClause(acceptedOnly)}
      ${quarantineClause(stackId, "relationship")}
    order by type, from_entity_id, to_entity_id
  `);
  return rows.map(rowToRelationship);
}

/** Build the final answer from the selected rows and their documents. */
async function buildContextResponse(
  tx: Database,
  query: string,
  entityRows: readonly (EntityRow & ClassificationColumns)[],
  relationships: readonly AKSRelationshipDto[],
  selection: Selection,
): Promise<unknown> {
  const entityIds = entityRows.map((row) => row.id);
  const contributing = await fetchContributingDocuments(tx, entityIds);
  return AKSContextResponse.parse({
    query,
    entities: entityRows.map((row) =>
      withClassificationState(rowToEntity(row, contributing.get(row.id) ?? []), row),
    ),
    relationships,
    traversal_path: entityRows.map((row) => row.name),
    reasoning: selection.reasoning,
    confidence: selection.confidence,
    source_type: "compiled",
  });
}

/** Retrieval + model selection, or `null` when the request must end early. */
interface SelectionOutcome {
  readonly selection: Selection | null;
  readonly earlyReason: string | null;
  readonly earlyPath: readonly string[];
}

/** Run retrieval and ask the model which entity names are relevant. */
async function selectEntities(
  tx: Database,
  stackId: string,
  payload: { query: string; max_entities: number; accepted_only: boolean },
): Promise<SelectionOutcome> {
  const queryEmbedding = await embedQuery(payload.query);
  const chunks = await retrieveRelevantChunks(
    tx, stackId, payload.query, queryEmbedding, CONTEXT_CHUNK_LIMIT,
  );
  if (chunks.length === 0) {
    return { selection: null, earlyReason: "No relevant chunks found in the Stack.", earlyPath: [] };
  }

  const catalog = await loadCatalog(tx, stackId, payload.accepted_only);
  if (catalog.length === 0) {
    return { selection: null, earlyReason: "Stack has no compiled entities yet.", earlyPath: [] };
  }

  const prompt = buildSelectionPrompt(
    payload.query,
    chunks.map((chunk) => chunk.content).join("\n\n---\n\n"),
    catalog.map((entry) => `- ${entry.name} (${entry.type})`).join("\n"),
    payload.max_entities,
  );
  const selection = parseSelection(await completeSelection(prompt));
  if (selection === null) {
    return { selection: null, earlyReason: "LLM returned malformed entity selection.", earlyPath: [] };
  }
  if (selection.entityNames.length === 0) {
    return {
      selection: null,
      earlyReason: selection.reasoning === "" ? "No relevant entities identified." : selection.reasoning,
      earlyPath: [],
    };
  }
  return { selection, earlyReason: null, earlyPath: [] };
}

/**
 * Answer from the model's selection: the entities it named plus the edges between them.
 *
 * Split out of the handler so the handler stays a pipeline a reader can follow in one
 * screen. Both halves honour `accepted_only` — the entities and the edges — because an
 * answer that dropped only one of them would still present a refused relation next to
 * the nodes it connects.
 */
async function answerFromSelection(
  res: Response,
  tx: Database,
  stackId: string,
  payload: { query: string; include_relationships: boolean; accepted_only: boolean },
  selection: Selection,
): Promise<void> {
  const entityRows = await loadSelectedEntities(
    tx,
    stackId,
    selection.entityNames,
    payload.accepted_only,
  );
  if (entityRows.length === 0) {
    sendEmptyContext(res, payload.query, selection.reasoning, selection.entityNames);
    return;
  }

  const relationships = payload.include_relationships
    ? await loadInternalRelationships(
        tx,
        stackId,
        entityRows.map((row) => row.id),
        payload.accepted_only,
      )
    : [];
  res.json(await buildContextResponse(tx, payload.query, entityRows, relationships, selection));
}

export async function contextQuery(req: Request, res: Response, tx: Database): Promise<void> {
  const rawBody: unknown = req.body;
  // The retired Stack key is refused, not stripped: see `legacyStackFieldFailure`.
  const legacy = legacyStackFieldFailure(rawBody);
  if (legacy !== undefined) {
    sendValidationError(res, legacy);
    return;
  }
  const parsed = AKSContextRequest.safeParse(rawBody);
  if (!parsed.success) {
    sendValidationError(res, toFastApiValidationError(parsed.error, "body", rawBody));
    return;
  }
  const payload = parsed.data;

  const stack = await resolveStackAuthority(tx, {
    stackId: payload.stackId,
    domain: payload.domain,
  });
  if (!stack.ok) {
    sendApiError(res, stack.error);
    return;
  }
  const stackId = stack.stack.id;

  const outcome = await selectEntities(tx, stackId, payload);
  if (outcome.selection === null) {
    sendEmptyContext(res, payload.query, outcome.earlyReason ?? "", outcome.earlyPath);
    return;
  }
  const selection = outcome.selection;

  await answerFromSelection(res, tx, stackId, payload, selection);
}

// ---------------------------------------------------------------------------
