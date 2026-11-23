/**
 * @file packages/llmwiki-kg/ts/src/mcp/flow-surface.ts
 * @description The graph dimension's declaration of where each flow operation is reachable.
 *
 * ## What this module is for (S2, S3)
 *
 * `odd/tasks/flow-surface-parity.md` S0 asks for the flow over BOTH transports, HTTP and MCP —
 * "el linter también vía api". S2 asks for that to be a TEST rather than a claim, and S3 asks for
 * every legitimate exclusion to be SAID in code, because an operation that is silently absent
 * cannot be told apart from one somebody forgot.
 *
 * This module is the graph side of that declaration. For each of the twelve flow operation ids it
 * states the TIER that consumes the operation, what this dimension serves over HTTP and over MCP,
 * and, where it serves nothing, WHY. `packages/api/src/parity/flow-surface-parity.test.ts` compares
 * it against the real surface in both directions — the real Express stack (`createApp()`,
 * packages/llmwiki-kg/ts/src/server.ts:306) and the real registry (`MCP_TOOLS`,
 * packages/llmwiki-kg/ts/src/mcp/tools.ts) — so a `present` entry naming a route or tool that does
 * not exist fails, and a registered tool that is neither a flow tool nor declared out of flow
 * fails.
 *
 * ## The tier vocabulary is the product's, not a parallel one
 *
 * {@link FlowTier} is `Threat` — imported from `@repo/foundation` (packages/foundation/src/
 * lint-threat.ts:63), the one place either dimension spells `HIGH`/`MEDIUM`/`LOW` — plus
 * `ALL_TIERS` for an operation every tier consumes. Nothing here invents a second spelling.
 *
 * The product decision (recorded in the feature document's Log, appended after L3): "el flujo solo
 * debe ser para cuando es high
 * tier, para medium tier es por mcp". Read out: a MEDIUM finding is reported over MCP only and
 * never blocks, so a MEDIUM operation declares HTTP absent with that sentence as its reason and is
 * a DECLARED EXCLUSION, not a gap. `accept_finding` is deliberately NOT tier-gated
 * (packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:565-582 applies no threat test), so it is
 * `ALL_TIERS` and owes both transports.
 *
 * ## Why `reachableToday` exists
 *
 * A transport that exists is not a flow that can be exercised. The wiki hold path has TWO
 * independent unreachabilities, both pinned by code: no production rule raises a `HIGH` threat
 * (guard test packages/api/src/lint-threat-axis.test.ts:222-250; packages/llmwiki-kg/ts/src/
 * core/lint/lint-stack.ts:95 caps the graph at `MEDIUM`), and production never supplies the
 * classifier that would produce the findings at all (packages/wiki/src/dimensions/coordinator.ts:777
 * is `options.classifyThreats?.(input) ?? []`, and no production caller sets it). Each declaration
 * therefore carries `reachableToday` and its one-line evidence: `true` cites the code that serves
 * it, `false` names what is missing. A flow that looks testable and answers nothing is worse than
 * one honestly marked as awaiting its producer.
 *
 * ## Why a `present` entry is written BEFORE the route exists
 *
 * The entries marked `DEMANDED, NOT BUILT` name a surface that does not exist yet. That is
 * deliberate: S0 names those operations, so declaring them absent would turn the requirement into
 * an omission nobody can see. Written as `present`, they make the parity test RED with an exact
 * list, and the entry is the contract the implementing unit satisfies. An operation is never
 * declared absent to turn the test green.
 *
 * ## Why the shape is declared here instead of imported from the wiki
 *
 * The wiki dimension declares the same shape in `packages/wiki/src/mcp/flow-surface.ts`, and the
 * two files cannot import each other: the topology keeps `wiki <-> kg` closed in both directions.
 * The parity test reads both declarations and compares them.
 */

import type { Threat } from "@repo/foundation";

/** The twelve flow operation ids of `odd/tasks/flow-surface-parity.md` S1, as this dimension spells them. */
export type FlowOperationId =
  | "ingest"
  | "compile"
  | "lint"
  | "findings_list"
  | "finding_accept"
  | "pending_resolution_list"
  | "pending_resolution_justify"
  | "pending_resolution_reject"
  | "contradiction_cases"
  | "graph_health"
  | "maintenance"
  | "page_override";

/**
 * Which enforcement tier consumes an operation.
 *
 * The three `Threat` values are the product's own, imported rather than re-spelled; `ALL_TIERS` is
 * the one addition, for an operation every tier consumes (the pipeline, and the inspection of it),
 * which therefore owes both transports.
 */
export type FlowTier = Threat | "ALL_TIERS";

/** One HTTP route, param segments included: `/stacks/:stackId/reclassify`. */
export interface FlowRoute {
  /** Uppercase HTTP verb, as the router declares it. */
  readonly method: string;
  /** Express path pattern; `:name` segments are filled by the parity test before matching. */
  readonly path: string;
}

/** One transport's verdict for one operation: served, or not served and why. */
export type FlowTransport =
  | {
      readonly kind: "present";
      /** The route this transport serves, on the HTTP side. */
      readonly route?: FlowRoute;
      /** The registry name this transport serves, on the MCP side. */
      readonly tool?: string;
    }
  | {
      readonly kind: "absent";
      /** Why this dimension does not serve the operation here, citing the code that shows it. */
      readonly reason: string;
    };

/** One operation's presence on both transports, in this dimension. */
export interface FlowDeclaration {
  readonly id: FlowOperationId;
  /** The tier that consumes the operation; identical on both dimension registers. */
  readonly tier: FlowTier;
  /** Whether a user can drive this operation TODAY, on any transport. */
  readonly reachableToday: boolean;
  /** One line of evidence for {@link reachableToday}: the code that serves it, or what is missing. */
  readonly evidence: string;
  readonly http: FlowTransport;
  readonly mcp: FlowTransport;
}

/** A registered tool that is deliberately outside the flow, and why. */
export interface OutOfFlowTool {
  /** The registry name, exactly as `MCP_TOOLS` spells it. */
  readonly tool: string;
  /** Why it is not a flow operation. */
  readonly reason: string;
}

/** One dimension's whole declaration. */
export interface FlowSurfaceRegister {
  readonly dimension: "kg" | "wiki";
  readonly ops: readonly FlowDeclaration[];
  readonly outOfFlow: readonly OutOfFlowTool[];
}

/**
 * The product decision, as the reason for every MEDIUM operation's missing HTTP route.
 *
 * Quoted rather than paraphrased, because it is a decision and not an observation: a reviewer has
 * to be able to check the exclusion against the sentence that produced it.
 */
const MEDIUM_IS_MCP_ONLY =
  "MEDIUM is reported over MCP by product decision; the resolution flow is HIGH-only";

/**
 * Why the graph dimension serves no MCP tool for ingest or compile.
 *
 * The reason is the ingest gate: `MCP_TOOLS` (packages/llmwiki-kg/ts/src/mcp/tools.ts) carries nine
 * names and none of them ingests, because an MCP client drives the flow through the wiki's
 * `ingest_source`, which writes through the configured dimensions
 * (packages/api/src/host/server.ts composes that port). The graph's HTTP pipeline
 * (packages/llmwiki-kg/ts/src/routes/ingest/router.ts:174) stores a document's chunks and then
 * extracts; it is the indexer's own phase, not a gate with a decision to hand to a client.
 */
const NO_MCP_INGEST_GATE =
  "The graph dimension registers no MCP ingest tool: the nine names in MCP_TOOLS" +
  " (packages/llmwiki-kg/ts/src/mcp/tools.ts) are query_stack, traverse_stack, get_entities," +
  " list_stacks, lint_kg, accept_finding, list_findings, graph_health and kg_maintenance, and ingest" +
  " arrives over MCP through the wiki's ingest_source, which writes through the configured" +
  " dimensions port (packages/api/src/host/server.ts). The graph's HTTP pipeline" +
  " (packages/llmwiki-kg/ts/src/routes/ingest/router.ts:174) stores chunks and extracts; it is the" +
  " indexer's phase, not a gate that could refuse a source.";

/**
 * Why the graph dimension has no resolution store to list, justify or reject against.
 *
 * Same asymmetry as {@link NO_MCP_INGEST_GATE}, one step further: a resolution exists because an
 * ingest was BLOCKED, and only the wiki ingest blocks (the store and its three endpoints live in
 * packages/api/src/host/api-resolutions.ts:299). The graph computes a verdict and enforces none
 * (packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:80-104), so there is no held decision here to
 * answer. The graph's own human gate is `accept_finding`
 * (packages/llmwiki-kg/ts/src/mcp/tools.ts:341), declared under `finding_accept`.
 */
const NO_GRAPH_RESOLUTION_STORE =
  "A resolution answers an ingest that was BLOCKED, and only the wiki ingest blocks: the store and" +
  " its list/justify/reject endpoints are packages/api/src/host/api-resolutions.ts:299. The graph" +
  " dimension enforces nothing at ingest (packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:80-104" +
  " records that nothing on the ingest path reads the verdict), so there is no held decision here" +
  " to list, justify or reject. The graph's own human gate is accept_finding" +
  " (packages/llmwiki-kg/ts/src/mcp/tools.ts:341), declared under finding_accept.";

/**
 * Why contradiction cases appear on neither transport of either dimension.
 *
 * The key, the classification and the rule exist; the CASE surface does not. What a client can
 * reach is the lint result the rule emits; what persists the cases has no route and no tool.
 */
const NO_CONTRADICTION_CASE_TRANSPORT =
  "No transport serves contradiction cases on either dimension: the `cck:` key and its `ev1:`" +
  " fingerprint live in packages/wiki/src/linter/contradiction-key.ts, the contradicted-page rule" +
  " emits a lint result (packages/wiki/src/linter/rules.ts:318), and the persisted case rows have" +
  " no route and no tool (packages/llmwiki-kg/ts/src/core/registry/case-rows.ts). A case is" +
  " currently reachable only as a lint finding, never as a case with a state.";

/**
 * Why page overrides appear on neither transport of either dimension.
 *
 * Not a decision, an absence of implementation: the feature document says the store is unwritten
 * and no transport anywhere accepts a PUT or a PATCH.
 */
const NO_PAGE_OVERRIDE_STORE =
  "Page overrides are unwritten: odd/tasks/page-override-layer.md records T2-T6 — the override" +
  " store, expiry, visibility and the acceptance suite — as undelivered, and no PUT or PATCH" +
  " route exists on any transport of either dimension to write one.";

/**
 * Why nothing is ever held for review today, which is what makes the resolution surface inert.
 *
 * TWO independent unreachabilities, not one: no production rule raises a `HIGH` threat, and
 * production never supplies the classifier that would produce the findings in the first place. A
 * HIGH emitter alone would still hold nothing, so both are cited.
 */
const NOTHING_IS_HELD_TODAY =
  "Nothing is ever held today, so no record exists to list, justify or reject. It needs BOTH a" +
  " HIGH emitter — no production rule declares one, pinned by the guard test" +
  " packages/api/src/lint-threat-axis.test.ts:222-250 and capped at MEDIUM in" +
  " packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:95 — and a production classifier, which no" +
  " caller supplies: packages/wiki/src/dimensions/coordinator.ts:777 is" +
  " `options.classifyThreats?.(input) ?? []`.";

/** Freeze every part of each declaration, so a consumer cannot mutate the inventory. */
function frozenOps(ops: readonly FlowDeclaration[]): readonly FlowDeclaration[] {
  for (const op of ops) {
    if (op.http.kind === "present" && op.http.route !== undefined) Object.freeze(op.http.route);
    Object.freeze(op.http);
    Object.freeze(op.mcp);
    Object.freeze(op);
  }
  return Object.freeze(ops);
}

/** Freeze the out-of-flow declaration for the same reason. */
function frozenTools(tools: readonly OutOfFlowTool[]): readonly OutOfFlowTool[] {
  for (const tool of tools) Object.freeze(tool);
  return Object.freeze(tools);
}

/**
 * The graph dimension's flow surface, declared beside the registrations it describes.
 *
 * Read the `DEMANDED, NOT BUILT` comments as the current RED of
 * `packages/api/src/parity/flow-surface-parity.test.ts`: they are the operations S0 names and this
 * dimension does not yet serve, kept visible instead of declared away.
 */
export const KG_FLOW_SURFACE: FlowSurfaceRegister = {
  dimension: "kg",
  ops: frozenOps([
    {
      id: "ingest",
      tier: "ALL_TIERS",
      reachableToday: true,
      evidence:
        "POST /stacks/:stackId/documents/:doc_id/ingest is registered at" +
        " packages/llmwiki-kg/ts/src/routes/ingest/router.ts:174.",
      http: {
        kind: "present",
        route: { method: "POST", path: "/stacks/:stackId/documents/:doc_id/ingest" },
      },
      mcp: { kind: "absent", reason: NO_MCP_INGEST_GATE },
    },
    {
      id: "compile",
      tier: "ALL_TIERS",
      reachableToday: true,
      evidence:
        "POST /stacks/:stackId/documents/:doc_id/compile is registered at" +
        " packages/llmwiki-kg/ts/src/routes/ingest/router.ts:178.",
      http: {
        kind: "present",
        route: { method: "POST", path: "/stacks/:stackId/documents/:doc_id/compile" },
      },
      mcp: { kind: "absent", reason: NO_MCP_INGEST_GATE },
    },
    {
      // SERVED on both transports: S0's "el linter también vía api" is this dimension's HTTP twin
      // of `lint_kg`, declared at packages/llmwiki-kg/ts/src/routes/stacks.ts:823.
      id: "lint",
      tier: "ALL_TIERS",
      reachableToday: true,
      evidence:
        "lint_kg is a registry entry (packages/llmwiki-kg/ts/src/mcp/tools.ts:327) and answers over" +
        " MCP today; its HTTP twin is POST /stacks/:stackId/lint" +
        " (packages/llmwiki-kg/ts/src/routes/stacks.ts:823).",
      http: { kind: "present", route: { method: "POST", path: "/stacks/:stackId/lint" } },
      mcp: { kind: "present", tool: "lint_kg" },
    },
    {
      // MEDIUM: reported over MCP only by the product decision, and now SERVED there by
      // `list_findings` (packages/llmwiki-kg/ts/src/mcp/list-findings.ts).
      id: "findings_list",
      tier: "MEDIUM",
      reachableToday: true,
      evidence:
        "list_findings is a registry entry (packages/llmwiki-kg/ts/src/mcp/tools.ts) and answers the" +
        " lint's own findings as a list over MCP today, through lintKgStack" +
        " (packages/llmwiki-kg/ts/src/mcp/list-findings.ts).",
      http: { kind: "absent", reason: MEDIUM_IS_MCP_ONLY },
      mcp: { kind: "present", tool: "list_findings" },
    },
    {
      // DEMANDED, NOT BUILT on HTTP. NOT tier-gated: no threat test exists in the acceptance path.
      id: "finding_accept",
      tier: "ALL_TIERS",
      reachableToday: true,
      evidence:
        "accept_finding answers over MCP today and applies no threat filter" +
        " (packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:565-582 checks finding-id presence, the" +
        " rule anchor and single-row ambiguity only), so it accepts MEDIUM and LOW findings now.",
      http: {
        kind: "present",
        route: { method: "POST", path: "/stacks/:stackId/findings/:findingId/accept" },
      },
      mcp: { kind: "present", tool: "accept_finding" },
    },
    {
      id: "pending_resolution_list",
      tier: "HIGH",
      reachableToday: false,
      evidence: NOTHING_IS_HELD_TODAY,
      http: { kind: "absent", reason: NO_GRAPH_RESOLUTION_STORE },
      mcp: { kind: "absent", reason: NO_GRAPH_RESOLUTION_STORE },
    },
    {
      id: "pending_resolution_justify",
      tier: "HIGH",
      reachableToday: false,
      evidence: NOTHING_IS_HELD_TODAY,
      http: { kind: "absent", reason: NO_GRAPH_RESOLUTION_STORE },
      mcp: { kind: "absent", reason: NO_GRAPH_RESOLUTION_STORE },
    },
    {
      id: "pending_resolution_reject",
      tier: "HIGH",
      reachableToday: false,
      evidence: NOTHING_IS_HELD_TODAY,
      http: { kind: "absent", reason: NO_GRAPH_RESOLUTION_STORE },
      mcp: { kind: "absent", reason: NO_GRAPH_RESOLUTION_STORE },
    },
    {
      id: "contradiction_cases",
      tier: "HIGH",
      reachableToday: false,
      evidence:
        "No transport serves a case, and the first production HIGH producer is the contradiction" +
        " engine, which is not built (packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:96).",
      http: { kind: "absent", reason: NO_CONTRADICTION_CASE_TRANSPORT },
      mcp: { kind: "absent", reason: NO_CONTRADICTION_CASE_TRANSPORT },
    },
    {
      // SERVED on both transports. The MCP side is a real tool and NOT a declared twin of `lint_kg`:
      // the health route answers `measureStackHealth` (core/health/report.ts) — sixteen axis records
      // (the seven attribution/staleness/endpoint/class-composition ones plus the lint's nine) behind
      // a scope statement, and no findings — while `lint_kg` answers the lint's nine axes beside a
      // findings list and a verdict. Different axis sets and different payload families, so a twin
      // declaration would have stated a sameness a client would find false on its first call.
      id: "graph_health",
      tier: "ALL_TIERS",
      reachableToday: true,
      evidence:
        "GET /domain/kg/stacks/:stackId/graph/health is registered at" +
        " packages/llmwiki-kg/ts/src/routes/stack_graph.ts:275 and answers measureStackHealth" +
        " (packages/llmwiki-kg/ts/src/core/health/report.ts); MCP serves the same document through" +
        " the graph_health tool (packages/llmwiki-kg/ts/src/mcp/graph-health.ts).",
      http: {
        kind: "present",
        route: { method: "GET", path: "/domain/kg/stacks/:stackId/graph/health" },
      },
      mcp: { kind: "present", tool: "graph_health" },
    },
    {
      // SERVED on both transports: the routes below are the specification and `kg_maintenance`
      // (packages/llmwiki-kg/ts/src/mcp/kg-maintenance.ts) forwards to the same core functions.
      id: "maintenance",
      tier: "ALL_TIERS",
      reachableToday: true,
      evidence:
        "POST /stacks/:stackId/reclassify is registered at" +
        " packages/llmwiki-kg/ts/src/routes/reclassify/router.ts:167 and MCP reaches it through" +
        " kg_maintenance mode=reclassify (packages/llmwiki-kg/ts/src/mcp/kg-maintenance.ts), beside" +
        " the prune and synthesize-descriptions routes of the same dimension.",
      http: { kind: "present", route: { method: "POST", path: "/stacks/:stackId/reclassify" } },
      mcp: { kind: "present", tool: "kg_maintenance" },
    },
    {
      id: "page_override",
      tier: "HIGH",
      reachableToday: false,
      evidence:
        "No override store exists: odd/tasks/page-override-layer.md records the store and its" +
        " visibility as undelivered, and no PUT or PATCH route exists on any transport.",
      http: { kind: "absent", reason: NO_PAGE_OVERRIDE_STORE },
      mcp: { kind: "absent", reason: NO_PAGE_OVERRIDE_STORE },
    },
  ]),
  outOfFlow: frozenTools([
    {
      tool: "query_stack",
      reason:
        "Reads the graph the flow already produced (a query over entities and relationships); it" +
        " inspects flow output and is not a step that produces, lints or decides anything.",
    },
    {
      tool: "traverse_stack",
      reason:
        "Walks relationships from a starting entity; a read path over the stored graph, not a" +
        " flow operation.",
    },
    {
      tool: "get_entities",
      reason:
        "Looks entities up by name or filter; a read path over the stored graph, not a flow" +
        " operation.",
    },
    {
      tool: "list_stacks",
      reason:
        "Stack provisioning and discovery: stacks are created and listed so a flow can be run" +
        " against one, which is setup rather than a step of the ingest to findings flow.",
    },
  ]),
};
