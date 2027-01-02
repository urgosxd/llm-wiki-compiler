/**
 * @file packages/wiki/src/mcp/flow-surface.ts
 * @description The wiki dimension's declaration of where each flow operation is reachable.
 *
 * ## What this module is for (S2, S3)
 *
 * `odd/tasks/flow-surface-parity.md` S0 asks for the flow over BOTH transports, HTTP and MCP, and
 * says so about the linter in particular: "el linter también vía api". S2 asks for that to be a TEST
 * rather than a claim and S3 asks for every legitimate exclusion to be SAID in code, because an
 * operation that is silently absent cannot be told apart from one somebody forgot.
 *
 * This module is the wiki side of that declaration. For each of the twelve flow operation ids it
 * states the TIER that consumes the operation, what this dimension serves over HTTP and over MCP,
 * and, where it serves nothing, WHY. `packages/api/src/parity/flow-surface-parity.test.ts` compares
 * it against the real surface in both directions — the running host's dispatcher, proved by REQUEST because
 * packages/api/src/host/api.ts:880 dispatches imperatively, and the real registry
 * (`WIKI_MCP_TOOL_NAMES`, packages/wiki/src/mcp/tool-names.ts:39) — so a `present` entry naming a
 * route the host does not answer, or a tool the server does not register, fails.
 *
 * Four operations are DECLARED ABSENT here because another dimension owns them: `finding_accept`,
 * `maintenance`, `findings_list` and `graph_health` are the GRAPH's on the shared MCP surface (its
 * `accept_finding`, `kg_maintenance`, `list_findings` and `graph_health` tools), and each reason
 * names that owner and the real transport, so none of the four is a demand for a wiki twin.
 *
 * ## The tier vocabulary is the product's, not a parallel one
 *
 * {@link FlowTier} is `Threat` — imported from `@repo/foundation` (packages/foundation/src/
 * lint-threat.ts:63), the one place either dimension spells `HIGH`/`MEDIUM`/`LOW` — plus
 * `ALL_TIERS` for an operation every tier consumes. Nothing here invents a second spelling.
 *
 * The product decision — a declared exclusion, which is what S3 of
 * `odd/tasks/flow-surface-parity.md` requires of a legitimate asymmetry — is, verbatim: "el flujo
 * solo debe ser para cuando es high tier, para medium tier es por mcp". Read out: a MEDIUM finding
 * is reported over MCP only and never blocks, so a MEDIUM operation declares HTTP absent with that
 * sentence as its reason and is a DECLARED EXCLUSION, not a gap. `accept_finding` is deliberately NOT tier-gated
 * (packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:565-582 applies no threat test), so
 * `finding_accept` is `ALL_TIERS` and owes both transports.
 *
 * ## Why `reachableToday` exists
 *
 * A transport that exists is not a flow that can be exercised. What this register still marks
 * unreachable is the resolution HOLD, and that verdict is now NARROW rather than absolute: the one
 * production `HIGH` producer, `kg.relationship-cycle`
 * (packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts:129), refuses the KG's own compile
 * (packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts:386), and a KG ingest folds the same
 * finding into the coordinator's review refusal (packages/wiki/src/dimensions/coordinator.ts:1042) —
 * a path whose service supplies a hold hook
 * (packages/wiki/src/services/ingest/service.ts:604), so a durable hold is possible there while no
 * case in this register drives it end to end. Each declaration therefore carries `reachableToday`
 * and its one-line evidence: `true` cites the code that serves it, `false` names what is missing.
 * A flow that looks testable and answers nothing is worse than one honestly marked as awaiting its
 * producer.
 *
 * ## Why a `present` entry may be written BEFORE the route exists
 *
 * An entry marked `DEMANDED, NOT BUILT` names a surface that does not exist yet, and the convention
 * stays because S0 makes it necessary: declaring such an operation absent would turn the requirement
 * into an omission nobody can see, while writing it `present` makes the parity test RED with an
 * exact list and turns the entry into the contract the implementing unit satisfies. NO entry of
 * this register carries that marker today — every operation declared present here is built — and an
 * operation is never declared absent to turn the test green.
 *
 * ## Why the shape is declared here instead of imported from the graph dimension
 *
 * The graph dimension declares the same shape in
 * `packages/llmwiki-kg/ts/src/mcp/flow-surface.ts`, and the two files cannot import each other: the
 * topology keeps `wiki <-> kg` closed in both directions. The parity test reads both declarations
 * and compares them.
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
 * the one addition, for an operation every tier consumes, which therefore owes both transports.
 */
export type FlowTier = Threat | "ALL_TIERS";

/** One HTTP route, param segments included: `/api/ingest/resolutions/:token/justify`. */
export interface FlowRoute {
  /** Uppercase HTTP verb, as the dispatcher declares it. */
  readonly method: string;
  /** Path pattern; `:name` segments are filled by the parity test before the request is sent. */
  readonly path: string;
}

/** One transport's verdict for one operation: served, or not served and why. */
export type FlowTransport =
  | {
      readonly kind: "present";
      /**
       * The routes this transport serves, on the HTTP side.
       *
       * Plural for the same reason the graph register's is: one operation can be served by more than
       * one route, and a `present` HTTP side naming no route fails the parity test.
       */
      readonly routes?: readonly FlowRoute[];
      /**
       * The registry names this transport serves, on the MCP side.
       *
       * Plural for the same reason {@link routes} is: one operation can be served by more than one
       * tool, and a singular field is what made the graph register park a flow operation's write
       * half in a list of tools it declared outside the flow. This dimension happens to declare one
       * tool per operation today; the SHAPE is shared, so the two registers cannot disagree about
       * how a presence is said.
       */
      readonly tools?: readonly string[];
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
  /** The registry name, exactly as `WIKI_MCP_TOOL_NAMES` spells it. */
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
 * WITHDRAWN on 2026-12-01: "todo viaja al job" (human). A MEDIUM judgement now reaches the ingest
 * job's record as a question beside the HIGHs, so "reported over MCP by product decision" is no
 * longer the shape of this build. Recorded rather than deleted, like the S5.a withdrawal; the change
 * commit is `fix(jobs): every judged contradiction travels to the job`.
 *
 * Superseded text, kept verbatim: the product decision, as the reason for every MEDIUM operation's
 * missing HTTP route.
 *
 * Quoted rather than paraphrased, because it is a decision and not an observation: a reviewer has
 * to be able to check the exclusion against the sentence that produced it.
 */
const MEDIUM_IS_MCP_ONLY =
  "MEDIUM is reported over MCP by product decision; the resolution flow is HIGH-only";

/**
 * Why this dimension serves no MCP tool for finding acceptance.
 *
 * The findings are the graph linter's: `accept_finding` is a graph registry entry
 * (packages/llmwiki-kg/ts/src/mcp/tools.ts:407) writing `kg_finding_acceptances` rows, and it is
 * not tier-gated (packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:565-582). This dimension's own
 * report (`lint_wiki`) carries no acceptance decision, so there is nothing here to accept — the
 * operation is declared, and served over MCP, by the graph dimension on the shared surface.
 */
const FINDINGS_ARE_THE_GRAPH_DIMENSIONS =
  "The wiki registers no finding acceptance because the findings belong to the graph dimension:" +
  " accept_finding is a registry entry there (packages/llmwiki-kg/ts/src/mcp/tools.ts:407) and its" +
  " acceptances are kg_finding_acceptances rows. It is not tier-gated" +
  " (packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:565-582). This dimension's report (lint_wiki)" +
  " carries no acceptance decision, so finding_accept is declared, and served over MCP, on the" +
  " shared surface by the graph dimension.";

/**
 * Why this dimension serves no HTTP twin of finding acceptance either.
 *
 * The write is the GRAPH's, on both transports: `accept_finding`
 * (packages/llmwiki-kg/ts/src/mcp/accept-finding.ts) records a `kg_finding_acceptances` row, and the
 * HTTP twin that write owes is the graph register's `finding_accept` route on the shared listener —
 * declared there and BUILT at packages/llmwiki-kg/ts/src/routes/stacks.ts:828, as that register now
 * says. A `wiki:http` twin of the same write would be a SECOND implementation of one table, which
 * nobody asked for and which could disagree with the first: two handlers accepting one finding is a
 * race with a specification, not a feature.
 */
const FINDING_ACCEPT_IS_THE_GRAPHS =
  "Finding acceptance is the graph's, not this dimension's: the write is kg_finding_acceptances" +
  " (packages/llmwiki-kg/ts/src/mcp/accept-finding.ts) and the HTTP twin it owes is built on the" +
  " shared listener at POST /stacks/:stackId/findings/:findingId/accept" +
  " (packages/llmwiki-kg/ts/src/routes/stacks.ts:828), declared under finding_accept on the graph" +
  " register. A wiki:http twin would be a second implementation of the same write.";

/**
 * Why the maintenance checks are not this dimension's, on either transport.
 *
 * They are the graph indexer's stages, served by the KG routes on the shared listener: four of them,
 * reclassification (packages/llmwiki-kg/ts/src/routes/reclassify/router.ts), classification-log
 * retention (packages/llmwiki-kg/ts/src/routes/classification-log/router.ts) and description
 * backfill (packages/llmwiki-kg/ts/src/routes/synthesize/router.ts). The MCP half is that
 * dimension's too, and it is BUILT: `kg_maintenance`
 * (packages/llmwiki-kg/ts/src/mcp/kg-maintenance.ts) reaches three of the four by `mode` — the
 * fourth, the single-entity synthesis, has no MCP twin, which the graph register says. The wiki
 * compiles pages; it has no reclassify or prune stage of its own to expose.
 */
const MAINTENANCE_IS_THE_GRAPH_INDEXERS =
  "The maintenance checks are the graph indexer's, not this dimension's: four routes on the shared" +
  " listener — reclassification (packages/llmwiki-kg/ts/src/routes/reclassify/router.ts)," +
  " classification-log retention" +
  " (packages/llmwiki-kg/ts/src/routes/classification-log/router.ts) and description backfill" +
  " (packages/llmwiki-kg/ts/src/routes/synthesize/router.ts) — with kg_maintenance" +
  " (packages/llmwiki-kg/ts/src/mcp/kg-maintenance.ts) as their MCP twin, reaching reclassify, prune" +
  " and synthesize by mode. This dimension compiles pages and has no reclassify or prune stage of" +
  " its own to expose.";

/**
 * Why this dimension serves no MCP tool for listing findings.
 *
 * The flow's finding LIST is the graph's, on both transports: `list_findings`
 * (packages/llmwiki-kg/ts/src/mcp/list-findings.ts) answers `lintKgStack`'s own finding objects on
 * the shared MCP surface, beside `accept_finding` which decides them. This dimension's report is
 * `lint_wiki`, a page-level lint with its own rule set (`packages/wiki/src/linter/rules.ts`), and it
 * is declared under the `lint` operation: a `wiki:list_findings` would be a second findings
 * vocabulary over the same corpus, answering a different population under one operation id.
 */
const FINDINGS_LIST_IS_THE_GRAPH_DIMENSIONS =
  "Listing findings is the graph dimension's: list_findings" +
  " (packages/llmwiki-kg/ts/src/mcp/list-findings.ts) serves the lintKgStack finding objects" +
  " (packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts) on the shared MCP surface, beside" +
  " accept_finding, which decides them. This dimension's report is lint_wiki, a page-level lint with" +
  " its own rule set (packages/wiki/src/linter/rules.ts), declared under the lint operation; a" +
  " wiki list_findings would answer a different population under this operation id.";

/**
 * Why this dimension serves no graph health report on EITHER transport.
 *
 * The health the flow means is the GRAPH's: `measureStackHealth`
 * (packages/llmwiki-kg/ts/src/core/health/report.ts) composes the axis records over one Stack's
 * ontology rows, and the graph dimension serves it on both transports. This dimension's own
 * `/api/health` is the VIEWER's corpus report — pending reviews, source and concept counts, staleness
 * and the cached page lint (`packages/wiki/src/viewer/health.ts`) — which is a different question
 * with different fields. Declaring THAT route as this operation's HTTP side while the reason said
 * the report differs was the contradiction this register used to carry; the absence is the honest
 * half of that pair, and the report the graph owns is named here instead.
 */
const GRAPH_HEALTH_IS_THE_GRAPH_DIMENSIONS =
  "Graph health is the graph dimension's, and it serves it on both transports: measureStackHealth" +
  " (packages/llmwiki-kg/ts/src/core/health/report.ts) over HTTP at" +
  " GET /domain/kg/stacks/:stackId/graph/health" +
  " (packages/llmwiki-kg/ts/src/routes/stack_graph.ts:275) and over MCP by graph_health" +
  " (packages/llmwiki-kg/ts/src/mcp/graph-health.ts) on the shared surface. This dimension's" +
  " /api/health is the VIEWER's corpus report (packages/wiki/src/viewer/health.ts) — pending" +
  " reviews, source and concept counts, staleness, cached page lint — a different report with" +
  " different fields, so no wiki route is declared for this operation.";

/**
 * Why contradiction cases appear on neither transport of either dimension.
 *
 * The key, the classification and the rule exist — the derivation is `@repo/foundation`'s, and this
 * tree keeps only the `cck:` prefix it recognises a key by — while the CASE surface does not. A
 * client reaches the lint result the rule emits; the persisted case rows have no route and no tool.
 */
const NO_CONTRADICTION_CASE_TRANSPORT =
  "No transport serves contradiction cases on either dimension: the `cck:` key and its `ev1:`" +
  " fingerprint come from @repo/foundation (packages/foundation/src/contradiction-key.ts), the" +
  " contradicted-page rule emits a lint result (packages/wiki/src/linter/rules.ts:318), and the" +
  " persisted case rows have no route and no tool" +
  " (packages/llmwiki-kg/ts/src/core/registry/case-rows.ts). A case is currently reachable only as" +
  " a lint finding, never as a case with a state.";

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
 * What a `HIGH` block costs, and what the three resolution operations below rest on.
 *
 * Warning and error are `MEDIUM` (packages/foundation/src/lint-threat.ts:94-96), and exactly one
 * production rule declares `HIGH` — `kg.relationship-cycle`, when a type the Stack's ontology
 * declares acyclic carries stored edges closing a cycle
 * (packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts:129) — and it declares that tier `MEDIUM`
 * on this branch, so nothing shipped produces the tier at all. A `HIGH` block requires human review
 * and the refusal LIVES IN THE COMPILE: the KG's own compile refuses it
 * (packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts:386) by rolling back the transaction
 * that produced the rows, which is why it keeps no record and why no ingest mints a token. The hold
 * MACHINERY keeps its coverage with a fixture dimension
 * (`packages/wiki/src/dimensions/cross-dimension-lint-order.test.ts`); what the proof case drives
 * end to end is the ADMITTED half, and `reachableToday: true` below says the routes exist on some
 * transport, never that a case drove them.
 */
const THE_HIGH_BLOCK_AND_ITS_HOLD =
  "A HIGH block requires human review, and the blocking tier has no production producer today:" +
  " warning and error are MEDIUM (packages/foundation/src/lint-threat.ts:94-96), and no shipped" +
  " rule declares HIGH: kg.relationship-cycle reports a cycle over a type the Stack's ontology" +
  " declares acyclic at MEDIUM (packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts:129), because" +
  " nothing in this tree assumes the declared acyclicity, so a cycle is reported and never refuses" +
  " an ingest. The contradiction engine is the rule being wired to become the sole HIGH producer." +
  " The refusal that tier produces lives in the COMPILE and not in an ingest: the KG's own compile" +
  " refuses a HIGH finding (packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts:386) by" +
  " rolling back the transaction that produced the rows, which is also why it keeps no record and" +
  " why no ingest mints a token, and after the commit/compile split no dimension's commit reports a" +
  " finding an ingest could refuse on (packages/wiki/src/dimensions/blocking-eligibility.ts, whose" +
  " BLOCKING_DIMENSIONS is kg alone). The three resolution operations beside this sentence are" +
  " therefore REGISTERED and NOT driven end to end: their routes and tools exist, and nothing in" +
  " this tree makes one fire. The hold machinery itself keeps its coverage, with a fixture" +
  " dimension reporting a HIGH from its commit, in" +
  " packages/wiki/src/dimensions/cross-dimension-lint-order.test.ts. What IS driven end to end on" +
  " the HTTP transport is the admitted half:" +
  " packages/api/src/host/wiki-hold-path-proof.test.ts:87-97 answers 200 on the world's own host," +
  " mints no pending record, lists none, and stores the rows, over a world whose cycle finding is" +
  " MEDIUM and moves nothing else. The MCP tools named beside these operations (list_pending_resolutions, resolve_pending_resolution) are registered" +
  " (packages/wiki/src/mcp/resolution-tools.ts) and were NOT driven either, so they are a declared exclusion rather than a verified surface.";

/** Freeze one declared list and its elements, whichever transport declared it. */
function frozenList<T>(items: readonly T[]): void {
  for (const item of items) Object.freeze(item);
  Object.freeze(items);
}

/** Freeze every part of each declaration, so a consumer cannot mutate the inventory. */
function frozenOps(ops: readonly FlowDeclaration[]): readonly FlowDeclaration[] {
  for (const op of ops) {
    if (op.http.kind === "present" && op.http.routes !== undefined) frozenList(op.http.routes);
    if (op.mcp.kind === "present" && op.mcp.tools !== undefined) frozenList(op.mcp.tools);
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
 * The wiki dimension's flow surface, declared beside the registrations it describes.
 *
 * Read a `DEMANDED, NOT BUILT` marker, if one ever appears, as the current RED of
 * `packages/api/src/parity/flow-surface-parity.test.ts`: an operation S0 names and this dimension
 * does not serve yet, kept visible instead of declared away. No entry carries it today. The
 * `DECLARED ABSENT` ones are the opposite: an operation ANOTHER dimension owns, said here with the
 * owner and the real transport named, so it is not mistaken for one this dimension forgot.
 */
export const WIKI_FLOW_SURFACE: FlowSurfaceRegister = {
  dimension: "wiki",
  ops: frozenOps([
    {
      id: "ingest",
      tier: "ALL_TIERS",
      reachableToday: true,
      evidence:
        "POST /api/ingest is dispatched at packages/api/src/host/api.ts:880, and ingest_source is" +
        " registered at packages/wiki/src/mcp/tool-names.ts:49.",
      http: { kind: "present", routes: [{ method: "POST", path: "/api/ingest" }] },
      mcp: { kind: "present", tools: ["ingest_source"] },
    },
    {
      id: "compile",
      tier: "ALL_TIERS",
      reachableToday: true,
      evidence:
        "POST /api/compile is dispatched at packages/api/src/host/api.ts:885, and compile_wiki is" +
        " registered at packages/wiki/src/mcp/tool-names.ts:43; compile_job_create is registered" +
        " at packages/wiki/src/mcp/tool-names.ts:40.",
      http: { kind: "present", routes: [{ method: "POST", path: "/api/compile" }] },
      mcp: { kind: "present", tools: ["compile_wiki", "compile_job_create"] },
    },
    {
      // SERVED on both transports: S0's "el linter también vía api" is this dimension's HTTP twin
      // of `lint_wiki`, claimed and answered at packages/api/src/host/api.ts:586.
      id: "lint",
      tier: "ALL_TIERS",
      reachableToday: true,
      evidence:
        "lint_wiki is registered (packages/wiki/src/mcp/tool-names.ts:50) and answers over MCP" +
        " today; its HTTP twin is POST /api/lint, claimed and answered at" +
        " packages/api/src/host/api.ts:586.",
      http: { kind: "present", routes: [{ method: "POST", path: "/api/lint" }] },
      mcp: { kind: "present", tools: ["lint_wiki"] },
    },
    {
      // DECLARED ABSENT on MCP: the list is the graph's, served there by `list_findings`. MEDIUM on
      // this register too, so its HTTP side keeps the product decision as its reason.
      id: "findings_list",
      tier: "MEDIUM",
      reachableToday: true,
      evidence:
        "The graph's list_findings answers the lint's findings as a list over MCP today" +
        " (packages/llmwiki-kg/ts/src/mcp/list-findings.ts); this dimension registers no such tool" +
        " (packages/wiki/src/mcp/tool-names.ts).",
      http: { kind: "absent", reason: MEDIUM_IS_MCP_ONLY },
      mcp: { kind: "absent", reason: FINDINGS_LIST_IS_THE_GRAPH_DIMENSIONS },
    },
    {
      // DECLARED ABSENT on BOTH transports here: the operation is the graph's, whose register
      // declares BOTH sides built. A wiki twin on either transport would be a second implementation
      // of one write.
      id: "finding_accept",
      tier: "ALL_TIERS",
      reachableToday: true,
      evidence:
        "The graph's accept_finding answers over MCP today and applies no threat filter" +
        " (packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:565-582), so it accepts MEDIUM and LOW" +
        " findings now; this dimension registers none of its own.",
      http: { kind: "absent", reason: FINDING_ACCEPT_IS_THE_GRAPHS },
      mcp: { kind: "absent", reason: FINDINGS_ARE_THE_GRAPH_DIMENSIONS },
    },
    {
      // DECLARED REACHABLE on the product's own definition ("on any transport", see
      // `FlowDeclaration.reachableToday`): the route exists. Nothing in this tree DRIVES it, because
      // after the commit/compile split no dimension's commit reports a finding an ingest could hold
      // on -- see the evidence sentence. The `mcp` tool beside it is registered and was NOT driven
      // either, which the sentence states rather than implies.
      id: "pending_resolution_list",
      tier: "HIGH",
      reachableToday: true,
      evidence: THE_HIGH_BLOCK_AND_ITS_HOLD,
      http: { kind: "present", routes: [{ method: "GET", path: "/api/ingest/resolutions" }] },
      mcp: { kind: "present", tools: ["list_pending_resolutions"] },
    },
    {
      // REGISTERED, not driven: the route exists, and nothing in this tree mints a token to justify
      // -- see the evidence sentence. MCP was not driven either.
      id: "pending_resolution_justify",
      tier: "HIGH",
      reachableToday: true,
      evidence: THE_HIGH_BLOCK_AND_ITS_HOLD,
      http: {
        kind: "present",
        routes: [{ method: "POST", path: "/api/ingest/resolutions/:token/justify" }],
      },
      mcp: { kind: "present", tools: ["resolve_pending_resolution"] },
    },
    {
      // REGISTERED, not driven, and NOT on the strength of sharing a handler with justify: the route
      // exists, and no case rejects a token. MCP was not driven either.
      id: "pending_resolution_reject",
      tier: "HIGH",
      reachableToday: true,
      evidence: THE_HIGH_BLOCK_AND_ITS_HOLD,
      http: {
        kind: "present",
        routes: [{ method: "POST", path: "/api/ingest/resolutions/:token/reject" }],
      },
      mcp: { kind: "present", tools: ["resolve_pending_resolution"] },
    },
    {
      id: "contradiction_cases",
      tier: "HIGH",
      reachableToday: true,
      evidence:
        "Reachable TODAY, on the GRAPH dimension's transports: the persisted contradiction findings" +
        " (`kg_contradiction_findings`) have a reader — list_contradictions" +
        " (packages/llmwiki-kg/ts/src/mcp/contradictions.ts) over MCP and" +
        " GET /stacks/:stackId/contradictions" +
        " (packages/llmwiki-kg/ts/src/routes/stacks-contradictions.ts in the same unit, registered at" +
        " packages/llmwiki-kg/ts/src/routes/stacks.ts) over HTTP — both through" +
        " readContradictionFindings" +
        " (packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts). reachableToday is the" +
        " product's 'on any transport', which is why it is true here while this dimension's own" +
        " transports stay absent: the wiki serves no part of that reader.",
      http: { kind: "absent", reason: NO_CONTRADICTION_CASE_TRANSPORT },
      mcp: { kind: "absent", reason: NO_CONTRADICTION_CASE_TRANSPORT },
    },
    {
      // DECLARED ABSENT on BOTH transports here: the report the operation means is the graph's,
      // served there on both. This dimension's /api/health is the VIEWER's corpus report —
      // packages/wiki/src/viewer/health.ts, a different question with different fields — so
      // pointing this operation's HTTP side at it said "present" over a route whose own reason said
      // the report differs. It is not this operation; the absence is the consistent half.
      id: "graph_health",
      tier: "ALL_TIERS",
      reachableToday: true,
      evidence:
        "The graph's axis report answers on both transports in the graph dimension" +
        " (packages/llmwiki-kg/ts/src/routes/stack_graph.ts:275 over HTTP," +
        " packages/llmwiki-kg/ts/src/mcp/graph-health.ts over MCP); this dimension serves no graph" +
        " health report of its own, only the viewer's corpus report" +
        " (packages/wiki/src/viewer/health.ts).",
      http: { kind: "absent", reason: GRAPH_HEALTH_IS_THE_GRAPH_DIMENSIONS },
      mcp: { kind: "absent", reason: GRAPH_HEALTH_IS_THE_GRAPH_DIMENSIONS },
    },
    {
      // DECLARED ABSENT on BOTH transports here: the checks are the graph indexer's, and its
      // register carries both halves, both built (four routes; kg_maintenance for three of them).
      id: "maintenance",
      tier: "ALL_TIERS",
      reachableToday: true,
      evidence:
        "The checks answer over HTTP in the graph dimension" +
        " (packages/llmwiki-kg/ts/src/routes/reclassify/router.ts:167); this dimension serves none.",
      http: { kind: "absent", reason: MAINTENANCE_IS_THE_GRAPH_INDEXERS },
      mcp: { kind: "absent", reason: MAINTENANCE_IS_THE_GRAPH_INDEXERS },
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
      tool: "export_okf",
      reason:
        "Serialises an already-compiled wiki into the OKF bundle format: a read of the compiled" +
        " corpus, not a stage of the flow.",
    },
    {
      tool: "get_context_pack",
      reason:
        "Assembles a recommended reading pack for an agent out of the compiled wiki: a query over" +
        " flow output, not a flow operation.",
    },
    {
      tool: "run_eval",
      reason:
        "Runs the evaluation harness over a fixture corpus: a quality gate on the compiler itself," +
        " not a step a user drives through the flow.",
    },
    {
      tool: "ingest_job_status",
      reason:
        "Reports one asynchronous ingest job's progress: polling a job the ingest already started" +
        " is bookkeeping over the flow, not an operation of it.",
    },
    {
      tool: "ingest_jobs_list",
      reason:
        "Lists asynchronous ingest jobs for an operator to watch: it neither performs nor decides" +
        " an ingest.",
    },
    {
      tool: "ingest_job_delete",
      reason:
        "Deletes a finished job record: cleanup of the job bookkeeping the ingest left behind, not" +
        " a flow operation.",
    },
    {
      tool: "compile_job_status",
      reason:
        "Reports one asynchronous compile job's progress from the durable row the host writes:" +
        " polling a job the compile already started is bookkeeping over the flow, not an" +
        " operation of it.",
    },
    {
      tool: "compile_jobs_list",
      reason:
        "Lists a Stack's recent compile jobs for an operator to watch: it neither performs nor" +
        " decides a compile.",
    },
    {
      tool: "list_pages",
      reason:
        "Lists the compiled pages of one Stack, with their bodies only when asked: a read" +
        " over flow output, not a stage of the flow.",
    },
    {
      tool: "list_stacks",
      reason:
        "Stack provisioning and discovery: stacks are created and listed so a flow can be run" +
        " against one, which is setup rather than a step of the ingest to findings flow.",
    },
    {
      tool: "query_wiki",
      reason:
        "Read-only question answering over the compiled wiki: it consumes the flow's output and is" +
        " not part of it.",
    },
    {
      tool: "read_page",
      reason: "Reads one compiled page: compile is what writes pages, this only reads them.",
    },
    {
      tool: "search_pages",
      reason:
        "Full-text search over compiled pages: a read path over flow output, not a flow operation.",
    },
    {
      tool: "wiki_status",
      reason:
        "Reports the wiki's configured dimensions and version: an inspection of configuration" +
        " rather than a stage of the flow.",
    },
  ]),
};
