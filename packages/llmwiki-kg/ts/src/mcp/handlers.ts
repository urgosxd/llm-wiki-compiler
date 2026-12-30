/**
 * @file packages/llmwiki-kg/ts/src/mcp/handlers.ts
 * @description The tool implementations: argument validation, request, format.
 *
 * Each handler validates its own arguments before calling the API, because an
 * MCP client is a model and a model will pass a string where a number belongs.
 * The error strings here are user-facing text, so they are asserted by tests.
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import type { StackAuthorityRequest } from "../core/stack-authority.js";
import type { Database, TransactionRunner } from "../db.js";
import type { ClassificationRuntime } from "../routes/ingest/classify-stage.js";
import type { CompileRouterDependencies } from "../routes/ingest/compile.js";
import type { CompileKgRouterDependencies } from "../routes/ingest/compile-kg.js";
import type { WikiSourceProbe, WikiSourceUpdate } from "../routes/documents/replace-wiki-source.js";
import { stackIdProblem } from "../stack-id.js";
import { AKS_API_KEY, AKS_BASE_URL, authHeaders } from "./config.js";
import {
  UNRESOLVED_CLASS_DISCLOSURE,
  formatContextResponse,
  formatEntitiesResponse,
  formatTraverseResponse,
  refusedEdgeKey,
} from "./format.js";
import type { RefusedEdges } from "./format.js";
import type { QueryValue } from "./query-string.js";
import { encodeQuery, floatParam, intParam, rawParam } from "./query-string.js";
import { asArray, asRecord, asText, requireField } from "./narrow.js";

// ============================================================
// Tool implementations
// ============================================================

/** A single text content block, the shape of an answer. */
export function textResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }] };
}

/**
 * A refusal: the same text block, flagged `isError` so a client can tell it
 * apart from an answer.
 *
 * The text alone cannot carry that distinction — a client that only branches on
 * `isError` would otherwise read "Error: 'stackId' must be provided." as a
 * successful answer. Nothing else changes: the message still names the
 * argument, and no request has been issued by the time it is built.
 */
export function errorResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

/**
 * What every graph tool answers when the client names no Stack.
 *
 * The Stack is the tool argument and nothing else: there is no default Stack to
 * fall back to and nothing in the environment to resolve one from, so an absent
 * `stackId` is a refusal rather than a request for "some" Stack. It is answered
 * with {@link errorResult}, so the envelope itself marks the call as failed.
 */
const MISSING_STACK_ERROR = "Error: 'stackId' must be provided.";

/**
 * The refusal for an `accepted_only` argument that is not a boolean.
 *
 * The MCP argument channel enforces nothing — the `inputSchema` is advice, and a
 * model will hand over `"false"` as text. Text cannot be forwarded here, because a
 * truthiness test on it is exactly the defect the flag must not have: `"false"` is
 * true in JavaScript. So a non-boolean is refused before any request is built, and
 * the caller learns the argument's type instead of receiving a graph it did not ask
 * for.
 */
const ACCEPTED_ONLY_TYPE_ERROR = "Error: 'accepted_only' must be a boolean.";

/**
 * The refusal for a present-but-non-boolean `accepted_only`, or `undefined`.
 *
 * Absent is not a refusal: omitting the argument is the wide default, which is what
 * `false` means here, and it is answered by every surface as such.
 */
function acceptedOnlyRefusal(args: Record<string, unknown>): string | undefined {
  if (!("accepted_only" in args)) return undefined;
  return typeof args["accepted_only"] === "boolean" ? undefined : ACCEPTED_ONLY_TYPE_ERROR;
}

/**
 * A boolean tool argument as a query value, or `undefined` when it was not given.
 *
 * Only ever called after {@link acceptedOnlyRefusal} accepted the argument, so the
 * value is a boolean by then. It is stringified as `true`/`false`, which is what the
 * HTTP layer's own boolean parser reads.
 */
function booleanParam(args: Record<string, unknown>, key: string): QueryValue {
  const value = args[key];
  return typeof value === "boolean" ? rawParam(String(value)) : undefined;
}

/**
 * The HTTP wire key for the Stack.
 *
 * The MCP tools, the HTTP body, the HTTP query string and the path-parameter
 * labels all carry one name for this concept, so this is not a translation point
 * but the same name stated once: `stackId`. The DTO field, the route schemas and
 * the core parameters were renamed together with it.
 *
 * Response models still emit `stack_id`, because those keys come from the
 * oracle's own models and renaming an outbound field is a separate decision.
 */
const HTTP_STACK_FIELD = "stackId";

/** Narrow the tool-call `arguments` payload to a plain record. */
export function asArguments(value: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> {
  return value === undefined ? {} : { ...value };
}

/** `args.get(key, fallback)` honors an explicit `null` as a value, like Python. */
function argOr<T>(args: Record<string, unknown>, key: string, fallback: T): unknown {
  return key in args ? args[key] : fallback;
}

/**
 * `args[key]` for a *required* argument — the Python writes `args["query"]` and
 * `args["start"]`, which raise `KeyError` when the client omits them.
 *
 * Reproducing the raise is the point: a client that advertises `query` as
 * required in the schema and then omits it has a bug, and a 422/`KeyError`
 * surfaces it, whereas sending `{"query": null}` would push a junk payload to
 * the AKS API and turn a client error into a confusing 422 from downstream.
 * The throwing branch is unreachable through a spec-compliant MCP client, but
 * `callTool` is exported and can be called directly.
 */
function requiredArg(args: Record<string, unknown>, key: string): unknown {
  if (!(key in args)) {
    throw new Error(`KeyError: '${key}'`);
  }
  return args[key];
}

/** An absent-or-string value, already stringified for the query. */
function stringParam(value: unknown): QueryValue {
  return typeof value === "string" ? rawParam(value) : undefined;
}

/** An absent-or-string tool argument, already stringified for the query. */
function optionalStringParam(
  args: Record<string, unknown>,
  key: string,
): QueryValue {
  return stringParam(args[key]);
}

/** The Stack a graph tool names, validated, and the domain filter it may add to it. */
interface StackSelection {
  readonly stackId: string;
  readonly domain: unknown;
  readonly hasDomain: boolean;
}

/**
 * What {@link checkedStackArgs} answers: the Stack the call validated, or the refusal
 * to return instead of building a request.
 */
type CheckedStackArgs =
  | { readonly stack: StackSelection; readonly refusal?: undefined }
  | { readonly stack?: undefined; readonly refusal: CallToolResult };

/**
 * A Stack request that names one Stack by id and nothing else.
 *
 * Narrower than {@link StackAuthorityRequest} because it is what a VALIDATED call yields: the id is
 * text by then, and there is no domain to carry. MCP resolves no Stack by domain — the `domain` a
 * graph tool may pass narrows what is FORWARDED to the AKS server, it never names the Stack being
 * resolved — so the translated request holds the id alone and the absent domain stays the
 * resolver's own default rule. Reading `domain` here would start consulting a filter as a
 * selector, which is the either/or this surface already removed.
 */
interface NamedStackRequest extends StackAuthorityRequest {
  readonly stackId: string;
}

/**
 * What {@link stackAuthorityRequest} answers: the Stack the call named, or the refusal to return
 * instead of resolving anything.
 */
type StackAuthorityCheck =
  | { readonly request: NamedStackRequest; readonly refusal?: undefined }
  | { readonly request?: undefined; readonly refusal: CallToolResult };

/**
 * The ONE translation from a tool call's `arguments` to the Stack it names.
 *
 * Every MCP path that needs a Stack starts here, whether it resolves it
 * (`resolveStackAuthority`) or reads stored rows by it, so the two questions a tool argument raises
 * — is there a `stackId`, and is it a Stack id — are answered in one place, from one wording, in
 * one order. An absent `stackId` is refused before the id's shape is judged (there is no id to
 * judge), and a call naming neither `stackId` nor `domain` is refused here exactly like one naming
 * only `domain`: the id is the argument, and nothing else names a Stack.
 *
 * It adds no wording. Both refusals are the shared sentences, reused: {@link MISSING_STACK_ERROR}
 * and {@link malformedStackIdRefusal}, each still written once in this file. S1 stands behind the
 * absent case — there is no default Stack and nothing in the environment to resolve one from, so
 * an unnamed Stack is a refusal and not a lookup with a fallback.
 *
 * @param args - The tool arguments.
 * @returns The Stack request, or the refusal result to answer with.
 */
export function stackAuthorityRequest(args: Record<string, unknown>): StackAuthorityCheck {
  if (!("stackId" in args)) {
    return { refusal: errorResult(MISSING_STACK_ERROR) };
  }
  const malformed = malformedStackIdRefusal(args["stackId"]);
  if (malformed !== undefined) {
    return { refusal: errorResult(malformed) };
  }
  return { request: { stackId: asText(args["stackId"]) } };
}

/**
 * The argument checks every graph tool runs before it builds a request, in the one order
 * they must run, and the Stack they accept.
 *
 * The Stack half is {@link stackAuthorityRequest}: an absent `stackId` and a malformed one are that
 * function's refusals, unchanged and in its order, so no second copy of either sentence exists to
 * drift. The third check, `accepted_only`'s type, stays here because it is not a Stack question and
 * a tool that forwards this Stack must not answer a refusal for an argument the row-reading tools
 * do not have. The two Stack refusals come first, so a call that gets two arguments wrong learns
 * about the Stack first; the order is the contract, because a client cannot see which branch the
 * server took, only the text that came back and whether `isError` was set.
 *
 * @param args - The tool arguments.
 * @returns The validated Stack, or the refusal result to answer with.
 */
function checkedStackArgs(args: Record<string, unknown>): CheckedStackArgs {
  const checked = stackAuthorityRequest(args);
  if (checked.refusal !== undefined) {
    return { refusal: checked.refusal };
  }
  const acceptedOnly = acceptedOnlyRefusal(args);
  if (acceptedOnly !== undefined) {
    return { refusal: errorResult(acceptedOnly) };
  }
  return {
    stack: {
      stackId: checked.request.stackId,
      domain: args["domain"],
      hasDomain: "domain" in args,
    },
  };
}

/**
 * The refusal for a Stack argument that is not a Stack id.
 *
 * The rule is imported, never restated: `stackIdProblem` is the ONE Stack-id
 * explanation both dimensions give (S1), so the only thing added here is the
 * `Error: ` prefix that marks the text as a refusal. An earlier version also
 * prefixed "'stackId' must be a UUID.", which stated the rule twice from two
 * sources; the shared explanation is now the only place it is worded. A
 * malformed id is refused before the request is built, so nothing unusable can
 * reach the backend.
 *
 * @param value - The value the call carried under `stackId`.
 * @returns The refusal text, or `undefined` when the id is well formed.
 */
function malformedStackIdRefusal(value: unknown): string | undefined {
  const problem = stackIdProblem(typeof value === "string" ? value : asText(value));
  return problem === undefined ? undefined : `Error: ${problem}`;
}

/**
 * What {@link checkedStackId} answers: the validated Stack id, or the refusal to return instead
 * of reading anything.
 */
type StackIdCheck =
  | { readonly stackId: string; readonly refusal?: undefined }
  | { readonly stackId?: undefined; readonly refusal: CallToolResult };

/**
 * The `stackId` prologue the two row-reading tools run before they touch the database.
 *
 * `lint_kg` and `accept_finding` both answer from stored rows rather than from a request, so both
 * must refuse an absent or malformed Stack before any read, in the same two sentences and in the
 * same order. The order is the contract: an absent id is refused before its shape is judged
 * (there is no id to judge), and the wording is {@link MISSING_STACK_ERROR} then
 * {@link malformedStackIdRefusal}, never a third phrasing. This prologue was written twice, once
 * per tool, and two copies of one refusal contract drift a case at a time; it is stated here
 * once instead.
 *
 * It is deliberately not {@link checkedStackArgs}: these two tools take no `domain` and no
 * `accepted_only`, so they must not answer a refusal for an argument they do not have.
 *
 * It decides nothing itself: the two refusals are {@link stackAuthorityRequest}'s, and the id it
 * answers with is that request's. Keeping the reading separate from the deciding is what makes the
 * translation single — a tool that resolves and a tool that reads rows ask the same question of the
 * same function and can only answer it the same way.
 *
 * @param args - The tool arguments.
 * @returns The validated Stack id, already narrowed to text, or the refusal result to answer with.
 */
export function checkedStackId(args: Record<string, unknown>): StackIdCheck {
  const checked = stackAuthorityRequest(args);
  if (checked.refusal !== undefined) {
    return { refusal: checked.refusal };
  }
  return { stackId: checked.request.stackId };
}

/**
 * The HTTP boundary, injectable so tests can record the exact request.
 *
 * The Python builds a fresh `httpx.AsyncClient` per call with a per-tool
 * timeout; this port passes the same timeout to `AbortSignal.timeout`.
 */
export type FetchLike = (
  input: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal },
) => Promise<{ status: number; text: () => Promise<string>; json: () => Promise<unknown> }>;

export interface McpDependencies {
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly fetchImpl?: FetchLike;
  /**
   * The handle `lint_kg` reads through, when a caller wants its own.
   *
   * The graph tools that answer from the HTTP surface never touch it, and it is optional for
   * exactly that reason: a dependency object built for them stays valid, and a caller that names
   * none gets this package's own pool — the handle every measurement in the package already
   * reads through, created on first use and connecting nothing until then.
   */
  readonly database?: Database;
  /**
   * The collaborators `kg_maintenance` runs through.
   *
   * The three maintenance operations open SHORT transactions of their own and, in the
   * reclassification mode, call a classifier; so a caller needs to say where those transactions go
   * and which runtime decides. Absent, both default: the runner is bound to {@link database} (or
   * this package's pool) and the runtime comes from the environment, exactly as the HTTP routers'
   * own `deps.run` / `deps.decisions` default.
   */
  readonly maintenance?: KgMaintenanceDependencies;
  /**
   * The collaborators `compile_kg` runs either compile route's exported handler with.
   *
   * Mirrors both routes' own dependency shapes (`CompileKgRouterDependencies` for the whole-stack
   * route and `CompileRouterDependencies` for the per-document route — the same four optional
   * fields) rather than inventing a second shape: a caller and a test bind the same four things
   * either way. Absent, each defaults the way the routes default it, with the transaction runner
   * bound to {@link database} (or this package's pool) so a caller that pointed the tools at its
   * own database compiles there too.
   */
  readonly compile?: CompileKgRouterDependencies & CompileRouterDependencies;
  /**
   * The wiki-corpus bridge ports the replacement tool uses, structurally typed so this package
   * never imports the wiki: absent keeps the KG-only defaults (`not_linked` for Class I,
   * `source_not_updatable` for Class II), and the API host injects the real updater and probe.
   */
  readonly wikiSourceUpdate?: WikiSourceUpdate;
  readonly wikiSourceProbe?: WikiSourceProbe;
}

/**
 * How `kg_maintenance` opens its transactions and where its classifier comes from.
 *
 * Mirrors the injectable shape of the HTTP routers that own these three operations
 * (`ReclassifyRouterDependencies`, `ClassificationLogRouterDependencies`,
 * `SynthesizeRouterDependencies`) rather than inventing a second one: a deployment and a test bind
 * the same two things either way.
 */
export interface KgMaintenanceDependencies {
  /** How each step opens its short transaction; bound to the tool's own database when absent. */
  readonly run?: TransactionRunner;
  /** The decision runtime factory; absent falls back to the environment, like the route's. */
  readonly decisions?: () => ClassificationRuntime | undefined;
}

interface ResolvedDependencies {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly fetchImpl: FetchLike;
}

/** Default fetch adapter, mapping the platform Response onto `FetchLike`. */
const defaultFetch: FetchLike = async (input, init) => {
  const response = await globalThis.fetch(input, {
    method: init.method,
    headers: init.headers,
    ...(init.body === undefined ? {} : { body: init.body }),
    signal: init.signal,
  });
  return {
    status: response.status,
    text: () => response.text(),
    json: () => response.json() as Promise<unknown>,
  };
};

export function resolveDependencies(deps: McpDependencies): ResolvedDependencies {
  return {
    baseUrl: deps.baseUrl ?? AKS_BASE_URL,
    apiKey: deps.apiKey ?? AKS_API_KEY,
    fetchImpl: deps.fetchImpl ?? defaultFetch,
  };
}

/**
 * Turn a non-200 response into the Python's error text.
 *
 * `f"AKS server returned {status}: {response.text}"` — the raw body, not a
 * re-serialized JSON error.
 */
async function statusErrorText(
  response: { status: number; text: () => Promise<string> },
): Promise<string> {
  return `AKS server returned ${response.status}: ${await response.text()}`;
}

/**
 * One graph read: encode the query, issue the GET, format the answer.
 *
 * The two GET tools differ only in their path, their parameters, their timeout and
 * the formatter they end with, so the request-and-answer half lives here once. A
 * non-200 is answered with the server's own text, never with a formatted success.
 */
async function graphRead(
  deps: ResolvedDependencies,
  path: string,
  params: Record<string, QueryValue>,
  timeoutMs: number,
  format: (body: unknown) => string,
): Promise<CallToolResult> {
  const response = await deps.fetchImpl(`${deps.baseUrl}${path}?${encodeQuery(params)}`, {
    method: "GET",
    headers: authHeaders(deps.apiKey),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.status !== 200) {
    return textResult(await statusErrorText(response));
  }
  return textResult(format(await response.json()));
}


/**
 * The ontology-refused edges of one Stack, resolved from this package's own projection.
 *
 * ## Why this request exists
 *
 * The MCP server formats AKS JSON, and AKS 0.1.0 closes a relationship
 * (`SCHEMA.json:562`: `additionalProperties: false`, and no `properties` map), so an
 * edge's class cannot travel in the answer being formatted. It travels instead in
 * `GET /domain/kg/stacks/:id/graph` — an extension of this package with no AKS
 * counterpart — and this resolves it once per call so the rendered bullet can still say
 * which edges the ontology refused.
 *
 * ## When it cannot be resolved
 *
 * A failed or truncated read is reported as `resolved: false` and the answer carries
 * {@link UNRESOLVED_CLASS_DISCLOSURE}. An unmarked edge must never be presented as a
 * verified one, and a silent failure here would do exactly that.
 *
 * @param deps - Transport and credentials.
 * @param stackId - The Stack the graph belongs to.
 * @returns The refused-edge keys, and whether the index is complete.
 */
async function refuseEdgeIndex(
  deps: ResolvedDependencies,
  stackId: string,
): Promise<{ readonly refused: RefusedEdges; readonly resolved: boolean }> {
  const response = await deps.fetchImpl(
    `${deps.baseUrl}/domain/kg/stacks/${stackId}/graph?limit=2000`,
    {
      method: "GET",
      headers: authHeaders(deps.apiKey),
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (response.status !== 200) {
    return { refused: new Map(), resolved: false };
  }
  return refusedEdgesOf(await response.json());
}

/** Node id -> label, which is how a graph edge is matched against a rendered line. */
function nodeLabels(body: Record<string, unknown>): Map<string, string> {
  const labels = new Map<string, string>();
  for (const node of asArray(body["nodes"])) {
    const n = asRecord(node);
    if (n !== null && typeof n["id"] === "string") {
      labels.set(n["id"], asText(n["label"]));
    }
  }
  return labels;
}

/** Every refused edge of a graph projection, keyed by endpoint labels and type. */
function refusedEdgeKeys(body: Record<string, unknown>, labels: Map<string, string>): RefusedEdges {
  const refused = new Map<string, string | null>();
  for (const edge of asArray(body["edges"])) {
    const e = asRecord(edge);
    if (e === null) continue;
    const block = asRecord(e["ontology_classification"]);
    if (block === null || block["verdict"] !== "rejected") continue;
    const from = labels.get(asText(e["source"]));
    const to = labels.get(asText(e["target"]));
    if (from === undefined || to === undefined) continue;
    const reason = block["reason"];
    refused.set(
      refusedEdgeKey(from, asText(e["type"]), to),
      typeof reason === "string" ? reason : null,
    );
  }
  return refused;
}

/**
 * The refused edges a graph projection names, and whether the projection was complete.
 *
 * A non-object body is reported as unresolved rather than as "nothing refused", and a
 * `truncated: true` projection is reported the same way: an edge the projection did not
 * carry cannot be cleared, and saying so is what stops an unread edge from being
 * rendered as a verified one.
 */
function refusedEdgesOf(payload: unknown): {
  readonly refused: RefusedEdges;
  readonly resolved: boolean;
} {
  const body = asRecord(payload);
  if (body === null) {
    return { refused: new Map(), resolved: false };
  }
  return {
    refused: refusedEdgeKeys(body, nodeLabels(body)),
    resolved: body["truncated"] !== true,
  };
}

export async function queryStack(
  args: Record<string, unknown>,
  deps: ResolvedDependencies,
): Promise<CallToolResult> {
  const payload: Record<string, unknown> = {
    query: requiredArg(args, "query"),
    max_entities: argOr(args, "max_entities", 8),
  };

  const checked = checkedStackArgs(args);
  if (checked.refusal !== undefined) {
    return checked.refusal;
  }
  const stack = checked.stack;
  payload[HTTP_STACK_FIELD] = stack.stackId;
  if (stack.hasDomain) {
    payload["domain"] = stack.domain;
  }
  if ("accepted_only" in args) {
    payload["accepted_only"] = args["accepted_only"];
  }

  const response = await deps.fetchImpl(`${deps.baseUrl}/aks/v1/context`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders(deps.apiKey) },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(60_000),
  });

  if (response.status !== 200) {
    return textResult(await statusErrorText(response));
  }

  return contextAnswer(deps, asText(stack.stackId), await response.json(), args);
}

/**
 * One context answer as text, with its edges classified when that can change a line.
 *
 * `accepted_only: true` already removed every refused edge upstream, so there is nothing
 * to classify on that path and the second read is not paid for. Otherwise the refused
 * edges are resolved from {@link refuseEdgeIndex} and the answer discloses when that
 * resolution was incomplete.
 *
 * @param deps - Transport and credentials.
 * @param stackId - The Stack the answer came from, already validated.
 * @param answer - The parsed `POST /aks/v1/context` body.
 * @param args - The tool arguments, read only for `accepted_only`.
 * @returns The tool result.
 */
async function contextAnswer(
  deps: ResolvedDependencies,
  stackId: string,
  answer: unknown,
  args: Record<string, unknown>,
): Promise<CallToolResult> {
  if (args["accepted_only"] === true) {
    return textResult(formatContextResponse(answer));
  }
  const index = await refuseEdgeIndex(deps, stackId);
  const text = formatContextResponse(answer, index.refused);
  return textResult(index.resolved ? text : `${text}\n\n${UNRESOLVED_CLASS_DISCLOSURE}`);
}

export async function traverseStack(
  args: Record<string, unknown>,
  deps: ResolvedDependencies,
): Promise<CallToolResult> {
  // `max_depth` is declared `"type": "integer"` in the advertised schema.
  const maxDepth = argOr(args, "max_depth", 2);
  // `start` is read before the Stack is: that is the order the Python's
  // `args["start"]` ran in, and a client error there must still be a KeyError.
  const start = rawParam(asText(requiredArg(args, "start")));
  const checked = checkedStackArgs(args);
  if (checked.refusal !== undefined) {
    return checked.refusal;
  }
  const stack = checked.stack;

  const params: Record<string, QueryValue> = {
    start,
    max_depth: typeof maxDepth === "number" ? intParam(maxDepth) : undefined,
    [HTTP_STACK_FIELD]: stringParam(stack.stackId),
    domain: stack.hasDomain ? stringParam(stack.domain) : undefined,
  };

  if ("relationship_types" in args) {
    params["relationship_types"] = optionalStringParam(args, "relationship_types");
  }

  if ("accepted_only" in args) {
    params["accepted_only"] = booleanParam(args, "accepted_only");
  }

  return graphRead(deps, "/aks/v1/traverse", params, 30_000, formatTraverseResponse);
}

export async function getEntities(
  args: Record<string, unknown>,
  deps: ResolvedDependencies,
): Promise<CallToolResult> {
  // `min_confidence` is declared `"type": "number"` (a Pydantic float, so
  // `str(0.0)` is "0.0"); `limit` is declared `"type": "integer"`.
  const minConfidence = argOr(args, "min_confidence", 0.0);
  const limit = argOr(args, "limit", 100);
  const checked = checkedStackArgs(args);
  if (checked.refusal !== undefined) {
    return checked.refusal;
  }
  const stack = checked.stack;

  const params: Record<string, QueryValue> = {
    min_confidence: typeof minConfidence === "number" ? floatParam(minConfidence) : undefined,
    limit: typeof limit === "number" ? intParam(limit) : undefined,
    [HTTP_STACK_FIELD]: stringParam(stack.stackId),
    domain: stack.hasDomain ? stringParam(stack.domain) : undefined,
  };

  if ("type" in args) {
    params["type"] = optionalStringParam(args, "type");
  }

  if ("accepted_only" in args) {
    params["accepted_only"] = booleanParam(args, "accepted_only");
  }

  return graphRead(deps, "/aks/v1/entities", params, 30_000, formatEntitiesResponse);
}

/**
 * List the Stacks on the AKS server, as the shared JSON contract (S3).
 *
 * Note the path: `GET /stacks`, **not** `/aks/v1/stacks`. The Python calls
 * `f"{AKS_BASE_URL}/stacks"`, and `/stacks` is the one Stack endpoint that sits
 * outside the `/aks/v1` prefix (see the recorded OpenAPI contract).
 *
 * The answer is the same document the wiki dimension answers with — `{stacks,
 * count}` and a ten-field entry — because one tool name should mean one contract
 * even when two servers implement it. Prose was the previous shape and is gone: a
 * listing a client has to parse back out of sentences cannot be compared field by
 * field with anything.
 *
 * `stackId` does not filter. This dimension reads no Stack from its environment, so
 * it marks nothing when the argument is absent and marks the named entry when it is
 * present; an omission is allowed, because `list_stacks` is exempt from the
 * required-Stack rule in both dimensions.
 */
export async function listStacks(
  args: Record<string, unknown>,
  deps: ResolvedDependencies,
): Promise<CallToolResult> {
  const named = "stackId" in args ? args["stackId"] : undefined;
  if ("stackId" in args) {
    const malformed = malformedStackIdRefusal(named);
    if (malformed !== undefined) {
      return errorResult(malformed);
    }
  }

  const response = await deps.fetchImpl(`${deps.baseUrl}/stacks`, {
    method: "GET",
    headers: authHeaders(deps.apiKey),
    signal: AbortSignal.timeout(15_000),
  });

  if (response.status !== 200) {
    return textResult(await statusErrorText(response));
  }

  const current = typeof named === "string" ? named : undefined;
  const listed = asArray(await response.json()).map((entry) => contractStack(entry, current));
  const stacks = orderAndBound(listed, args["limit"]);
  return textResult(JSON.stringify({ stacks, count: stacks.length }));
}

/** One entry of the shared `list_stacks` contract, in the contract's key order. */
interface ContractStack {
  readonly id: string;
  readonly name: string;
  readonly domain: string | null;
  readonly description: string | null;
  readonly scope: string;
  readonly compilationStrategy: string | null;
  readonly synthesizeDescriptions: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly isCurrent: boolean;
}

/** What a `list_stacks` call returns when it names no limit. */
const DEFAULT_LIST_LIMIT = 50;

/** The largest listing a `list_stacks` call may ask for. */
const MAX_LIST_LIMIT = 200;

/** A string field, or `null` where the contract allows it and the API sent nothing. */
function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * Project one `GET /stacks` entry onto the contract.
 *
 * The API answers in the DTO's snake_case; the contract is camelCase, so this is a
 * rename and not a reshape. `isCurrent` is the ONLY field this dimension decides
 * for itself: no Stack is bound here, so it is true exactly when the caller named
 * this entry's id.
 *
 * @param entry - One element of the `GET /stacks` array.
 * @param currentStackId - The Stack the caller named, if it named one.
 * @returns The contract entry, keys in contract order.
 */
function contractStack(entry: unknown, currentStackId: string | undefined): ContractStack {
  const stack = asRecord(entry);
  if (stack === null) throw new Error("Stack is not an object");
  const id = asText(requireField(stack, "id"));
  return {
    id,
    name: asText(requireField(stack, "name")),
    domain: textOrNull(stack["domain"]),
    description: textOrNull(stack["description"]),
    scope: asText(requireField(stack, "scope")),
    compilationStrategy: textOrNull(stack["compilation_strategy"]),
    synthesizeDescriptions: stack["synthesize_descriptions"] === true,
    createdAt: asText(requireField(stack, "created_at")),
    updatedAt: asText(requireField(stack, "updated_at")),
    isCurrent: currentStackId !== undefined && id === currentStackId,
  };
}

/** Most recently updated first, with the current entry ahead of every other. */
function byRecencyWithCurrentFirst(left: ContractStack, right: ContractStack): number {
  if (left.isCurrent !== right.isCurrent) return left.isCurrent ? -1 : 1;
  // The timestamps are ISO-8601 in UTC, so their lexicographic order IS their
  // chronological order; no parsing and no locale can change the answer.
  return right.updatedAt.localeCompare(left.updatedAt);
}

/**
 * Order the listing and cut it to the requested size.
 *
 * Ordering runs before the cut, for the reason the wiki dimension sorted the current
 * Stack first: in a deployment with thousands of Stacks a named entry can sit far
 * past any sane limit, and a limit applied first would hide exactly the Stack the
 * caller asked about. An absent or non-numeric `limit` falls back to the default
 * rather than refusing, because the schema declares a bound, not a requirement.
 *
 * @param stacks - The contract entries, in the order the API sent them.
 * @param limit - The caller's requested size, if any.
 * @returns At most `limit` entries, in contract order.
 */
function orderAndBound(stacks: readonly ContractStack[], limit: unknown): ContractStack[] {
  const requested =
    typeof limit === "number" && Number.isFinite(limit) ? Math.trunc(limit) : DEFAULT_LIST_LIMIT;
  const bounded = Math.min(Math.max(1, requested), MAX_LIST_LIMIT);
  return [...stacks].sort(byRecencyWithCurrentFirst).slice(0, bounded);
}
