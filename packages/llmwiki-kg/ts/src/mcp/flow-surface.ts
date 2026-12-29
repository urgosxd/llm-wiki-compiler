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
 * not exist fails, a registered tool that is neither a flow tool nor declared out of flow fails,
 * and a route the app really answers that is neither an operation's route nor declared out of flow
 * fails. That last direction is what {@link OutOfFlowRoutes} exists for.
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
 * sentence as its reason and is a DECLARED EXCLUSION, not a gap. `accept_finding` is deliberately
 * NOT tier-gated
 * (packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:565-582 applies no threat test), so it is
 * `ALL_TIERS` and owes both transports.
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
 * stays because S0 makes it necessary: declaring such an operation absent would turn the
 * requirement into an omission nobody can see, while writing it `present` makes the parity test RED
 * with an exact list and turns the entry into the contract the implementing unit satisfies. NO
 * entry of this register carries that marker today — every operation declared present here is
 * built, over both transports it declares — and an operation is never declared absent to turn the
 * test green.
 *
 * ## Why the shape is declared here instead of imported from the wiki
 *
 * The wiki dimension declares the same shape in `packages/wiki/src/mcp/flow-surface.ts`, and the
 * two files cannot import each other: the topology keeps `wiki <-> kg` closed in both directions.
 * The parity test reads both declarations and compares them.
 */

import type { Threat } from "@repo/foundation";
import {
  CONTRADICTION_SURFACE,
  KG_OUT_OF_FLOW_ROUTE_GROUPS,
  KG_OUT_OF_FLOW_TOOLS,
} from "./flow-surface-out-of-flow.js";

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
      /**
       * The routes this transport serves, on the HTTP side.
       *
       * Plural because ONE operation can be served by several routes: `maintenance` is four
       * (reclassify, classification-log retention, description backfill and the single-entity
       * synthesis), and a singular field would have forced three of them to be declared out of
       * flow, which none of them is. A `present` HTTP side naming no route fails the parity test,
       * so the list cannot be dropped to mean "present, somewhere".
       */
      readonly routes?: readonly FlowRoute[];
      /**
       * The registry names this transport serves, on the MCP side.
       *
       * Plural for the same reason {@link routes} is, one side over: ONE operation can be served
       * by several tools. `contradiction_cases` is two — `list_contradictions` reads the stored
       * findings and `resolve_contradiction` records a human's verdict about one — and while this
       * field was SINGULAR the writer had no declaration of its own to sit in, so it was parked in
       * `outOfFlow`: a list of the tools outside the flow, holding the write half of an operation
       * that is inside it. There is exactly ONE way to say "served over MCP" and it is this field;
       * a `present` MCP side naming no tool fails the parity test, so the list cannot be dropped to
       * mean "present, somewhere".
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
  /** The registry name, exactly as `MCP_TOOLS` spells it. */
  readonly tool: string;
  /** Why it is not a flow operation. */
  readonly reason: string;
}

/**
 * Live routes that are deliberately outside the flow, and why.
 *
 * This list is what makes S2's OTHER direction possible. The parity test walks `createApp()`'s real
 * route table — mounted routers included — and requires every route it finds to be either a
 * declared operation's route or one named here, so a route nobody declared cannot stay invisible.
 * (Before this list existed, deleting `POST /stacks/:stackId/classification-log/prune` from its
 * router left the suite green, which is exactly the hole a one-directional parity check has.)
 *
 * One entry groups the routes that share one reason: the graph app answers 23 routes that no
 * operation of the flow owns, and a per-route entry would restate the same sentence 23 times while
 * burying the flow's own declarations.
 */
export interface OutOfFlowRoutes {
  /** The routes, exactly as the routers declare them, param segments included. */
  readonly routes: readonly FlowRoute[];
  /** Why these routes are not steps of the flow, citing the code that serves them. */
  readonly reason: string;
}

/** One dimension's whole declaration. */
export interface FlowSurfaceRegister {
  readonly dimension: "kg" | "wiki";
  readonly ops: readonly FlowDeclaration[];
  readonly outOfFlow: readonly OutOfFlowTool[];
  /** Every live route no operation owns, so the reverse direction has something to check. */
  readonly outOfFlowRoutes: readonly OutOfFlowRoutes[];
}

/**
 * WITHDRAWN on 2026-12-01 by the human's decision: "2 cambiar, está mal ese diseño, todo viaja al
 * job". A MEDIUM contradiction now travels on the ingest job's record as a QUESTION, exactly as a
 * HIGH does (`services/ingest/jobs/lint-findings.ts`, `contradictionsStateOf`), so the sentence below
 * no longer describes this build. It is recorded rather than deleted, in the same mold as the S5.a
 * withdrawal: the decision was real, it shaped the register, and a reader who finds the old reading
 * in a stale note has to be able to see that it was retired on purpose. The change commit is
 * `fix(jobs): every judged contradiction travels to the job`.
 *
 * What survives from it, and is still true: no HTTP route serves a MEDIUM **resolution**, and the
 * billed judgement is still taken once at the compile. What was withdrawn is the claim that a MEDIUM
 * resolves *nowhere but over MCP* as a statement about visibility — visibility is the job's.
 *
 * Superseded text, kept verbatim — RE-REGISTERED by `odd/tasks/semantic-findings-in-job.md` S7.
 *
 * Quoted rather than paraphrased, because it is a decision and not an observation: a reviewer has to
 * be able to check the exclusion against the sentence that produced it. The re-registration changes
 * what the exclusion COVERS (visibility moved to the ingest job's own record) and leaves what it
 * FORBIDS intact (a MEDIUM still resolves nowhere but over MCP).
 */
const MEDIUM_IS_MCP_ONLY =
  "MEDIUM is reported over MCP by product decision; the resolution flow is HIGH-only. VISIBILITY" +
  " moved: a MEDIUM contradiction judged on an ingest is now carried by the ingest job's own record" +
  " (byDimension.kg.contradictions), so an operator watching a job sees it without an MCP session." +
  " RESOLUTION did not move, and no HTTP route serves one. The exclusion is unchanged for the" +
  " reasons it was registered with: the assessment is REPORT ONCE AND FORGET — the engine bills a" +
  " vendor judgement at the compile and every reader after that reads the rows it stored" +
  " (odd/tasks/contradiction-lint-wiring.md L9) — and the lint's readers must not pay for it: a" +
  " lint that judged would place one billed System One call per candidate on every acceptance," +
  " every listing and every ingest read (core/lint/stored-contradictions.ts:11-22). It also would" +
  " widen a read path's arity contract, which a type-level pin holds at [Database, string]" +
  " (core/lint/stored-contradictions.ts:56-60). The COST is therefore paid ONCE per ingest, at the" +
  " compile, with no transaction open across it (core/lint/compile-lint.ts:21) — never per read, and" +
  " never per HTTP request this register might have added.";

/**
 * Why the graph dimension serves no MCP tool for ingest or compile.
 *
 * The reason is WHERE the decision lives, not the absence of one. `MCP_TOOLS`
 * (packages/llmwiki-kg/ts/src/mcp/tools.ts) carries twenty names and none ingests a source or compiles, because an
 * MCP client drives the flow through the wiki's `ingest_source`, which writes through the configured
 * dimensions (packages/api/src/host/server.ts composes that port). The graph's own ingest and
 * compile routes (packages/llmwiki-kg/ts/src/routes/ingest/router.ts:185 and :189) are the
 * indexer's phases, and the compile route carries a REAL decision: its verdict gate
 * (packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts) reads the Stack's lint verdict over
 * the graph this compile produced, inside the transaction that wrote it, and refuses a `review`
 * verdict by throwing out of that transaction so the write is rolled back. That gate lives on the
 * graph's HTTP routes only — an MCP client asks the dimensions port, which is a different
 * pipeline — so an MCP ingest has no surface for that refusal to arrive on. The asymmetry is
 * declared here so it is not mistaken for a missing tool.
 */
const NO_MCP_INGEST_GATE =
  "The graph dimension registers no MCP ingest or compile tool: every name in MCP_TOOLS" +
  " (packages/llmwiki-kg/ts/src/mcp/tools.ts) works on the graph API or stored rows: query_stack, traverse_stack," +
  " get_entities, list_stacks, lint_kg, accept_finding, list_findings, graph_health, kg_maintenance, list_link_candidates," +
  " list_contradictions, list_contradiction_verdicts, resolve_contradiction, list_contradiction_blocks," +
  " resolve_contradiction_block, contradiction_veracity, retire_relationship, supersede_relationship," +
  " supersede_document and replace_document; none ingests a source or compiles a Stack. A replacement re-extracts and reconciles" +
  " its own document through the PUT's core, but page and graph compile stay on the routes below. Ingest arrives over MCP" +
  " through the wiki's ingest_source, which writes through the configured dimensions port" +
  " (packages/api/src/host/server.ts). The graph's ingest and compile routes" +
  " (packages/llmwiki-kg/ts/src/routes/ingest/router.ts:185 and :189) are the indexer's own phases, and the" +
  " compile route's verdict gate (packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts) reads the Stack's" +
  " lint verdict over the graph the compile just produced, inside the same transaction as that write, and refuses" +
  " a review verdict by throwing out of it so the write is rolled back and nothing is written while the extraction" +
  " was already paid for. That gate has no MCP twin because an MCP client ingests through the dimensions port instead of those routes.";

/**
 * Why the graph dimension has no resolution store to list, justify or reject against.
 *
 * The graph ENFORCES at ingest now, and it still holds nothing. A resolution is a decision kept for
 * later; this dimension's block keeps no artifact: the compile route's verdict gate reads the
 * Stack's lint verdict over the rows the compile just wrote, inside that same transaction
 * (packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts:305-310, gate at
 * packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts:344), and a `review` verdict throws out
 * of the transaction so every row of it is rolled back: the refusal answers the request and leaves
 * nothing behind to list, justify or reject. Both ways out are named in the refusal
 * itself: accept the blocking finding by id through `accept_finding`, declared under
 * `finding_accept`, which records a `kg_finding_acceptances` row
 * (packages/llmwiki-kg/ts/src/mcp/accept-finding.ts), or fix the graph so the finding stops
 * recurring. The store and its three endpoints
 * (packages/api/src/host/api-resolutions.ts:299) answer the WIKI ingest's hold, which is a different
 * pipeline and does keep the decision.
 */
const NO_GRAPH_RESOLUTION_STORE =
  "A resolution is a decision kept for later, and this dimension's block keeps none: the compile" +
  " route's verdict gate reads the Stack's lint verdict over the rows the compile just wrote, inside" +
  " that same transaction (packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts:305-310), and a" +
  " review verdict rolls that write back, so the refusal answers" +
  " the request and leaves no record to list, justify or reject. The block ends by accepting the" +
  " blocking finding by id with accept_finding, which records a kg_finding_acceptances row" +
  " (packages/llmwiki-kg/ts/src/mcp/accept-finding.ts), or by fixing the graph. The store and its" +
  " list/justify/reject endpoints belong to the WIKI ingest's hold" +
  " (packages/api/src/host/api-resolutions.ts:299).";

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

/** Freeze the out-of-flow tool declarations for the same reason. */
function frozenTools(tools: readonly OutOfFlowTool[]): readonly OutOfFlowTool[] {
  for (const tool of tools) Object.freeze(tool);
  return Object.freeze(tools);
}

/** Freeze the out-of-flow route groups, routes included, for the same reason. */
function frozenRouteGroups(groups: readonly OutOfFlowRoutes[]): readonly OutOfFlowRoutes[] {
  for (const group of groups) {
    for (const route of group.routes) Object.freeze(route);
    Object.freeze(group.routes);
    Object.freeze(group);
  }
  return Object.freeze(groups);
}

/**
 * The graph dimension's flow surface, declared beside the registrations it describes.
 *
 * Nothing here is `DEMANDED, NOT BUILT` any more: the marker survives as the convention for an
 * operation S0 names and this dimension does not serve yet, and every entry below is served on the
 * transports it declares.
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
        " packages/llmwiki-kg/ts/src/routes/ingest/router.ts:185.",
      http: {
        kind: "present",
        routes: [{ method: "POST", path: "/stacks/:stackId/documents/:doc_id/ingest" }],
      },
      mcp: { kind: "absent", reason: NO_MCP_INGEST_GATE },
    },
    {
      id: "compile",
      tier: "ALL_TIERS",
      reachableToday: true,
      evidence:
        "POST /stacks/:stackId/documents/:doc_id/compile is registered at" +
        " packages/llmwiki-kg/ts/src/routes/ingest/router.ts:189, and the verdict gate it runs inside" +
        " the write transaction" +
        " (packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts) judges the graph the compile" +
        " produced and refuses a Stack whose lint verdict is review by rolling that write back.",
      http: {
        kind: "present",
        routes: [{ method: "POST", path: "/stacks/:stackId/documents/:doc_id/compile" }],
      },
      mcp: { kind: "absent", reason: NO_MCP_INGEST_GATE },
    },
    {
      // SERVED on both transports: S0's "el linter también vía api" is this dimension's HTTP twin
      // of `lint_kg`, declared at packages/llmwiki-kg/ts/src/routes/stacks.ts:827.
      id: "lint",
      tier: "ALL_TIERS",
      reachableToday: true,
      evidence:
        "lint_kg is a registry entry (packages/llmwiki-kg/ts/src/mcp/tools.ts:393) and answers over" +
        " MCP today; its HTTP twin is POST /stacks/:stackId/lint" +
        " (packages/llmwiki-kg/ts/src/routes/stacks.ts:827).",
      http: { kind: "present", routes: [{ method: "POST", path: "/stacks/:stackId/lint" }] },
      mcp: { kind: "present", tools: ["lint_kg"] },
    },
    {
      // MEDIUM: reported over MCP only by the product decision, re-registered for S7 of
      // `odd/tasks/semantic-findings-in-job.md`: the VISIBILITY of a judged contradiction moved to
      // the ingest job's record, and the RESOLUTION stays MCP-only. Read the reason on
      // {@link MEDIUM_IS_MCP_ONLY} — it quotes the decision and the readers it protects.
      id: "findings_list",
      tier: "MEDIUM",
      reachableToday: true,
      evidence:
        "list_findings is a registry entry (packages/llmwiki-kg/ts/src/mcp/tools.ts) and answers the" +
        " lint's own findings as a list over MCP today, through lintKgStack" +
        " (packages/llmwiki-kg/ts/src/mcp/list-findings.ts).",
      http: { kind: "absent", reason: MEDIUM_IS_MCP_ONLY },
      mcp: { kind: "present", tools: ["list_findings"] },
    },
    {
      // SERVED on both transports, and NOT tier-gated: no threat test exists in the acceptance
      // path, which is why this operation is ALL_TIERS and owes both sides. The HTTP twin is
      // packages/llmwiki-kg/ts/src/routes/stacks.ts:828.
      id: "finding_accept",
      tier: "ALL_TIERS",
      reachableToday: true,
      evidence:
        "accept_finding answers over MCP and applies no threat filter" +
        " (packages/llmwiki-kg/ts/src/mcp/accept-finding.ts:565-582 checks finding-id presence, the" +
        " rule anchor and single-row ambiguity only), so it accepts MEDIUM and LOW findings now; its" +
        " HTTP twin is POST /stacks/:stackId/findings/:findingId/accept" +
        " (packages/llmwiki-kg/ts/src/routes/stacks.ts:828).",
      http: {
        kind: "present",
        routes: [{ method: "POST", path: "/stacks/:stackId/findings/:findingId/accept" }],
      },
      mcp: { kind: "present", tools: ["accept_finding"] },
    },
    {
      // DECLARED REACHABLE here while THIS dimension's transports stay `absent` and remain so: the
      // verdict is the product's own ("on any transport", see `FlowDeclaration.reachableToday`),
      // and the route exists on the WIKI dimension's HTTP transport. No case drives it, on any
      // dimension -- see the evidence sentence. Reusing the absence reason for the verdict would
      // turn "this dimension keeps no store" into "a user cannot answer a block", which is the false
      // reading the two separate fields exist to prevent.
      id: "pending_resolution_list",
      tier: "HIGH",
      reachableToday: true,
      evidence: THE_HIGH_BLOCK_AND_ITS_HOLD,
      http: { kind: "absent", reason: NO_GRAPH_RESOLUTION_STORE },
      mcp: { kind: "absent", reason: NO_GRAPH_RESOLUTION_STORE },
    },
    {
      // Same split as `pending_resolution_list` above: reachable on the wiki's HTTP transport,
      // absent here because this dimension's compile path keeps no record to resolve.
      id: "pending_resolution_justify",
      tier: "HIGH",
      reachableToday: true,
      evidence: THE_HIGH_BLOCK_AND_ITS_HOLD,
      http: { kind: "absent", reason: NO_GRAPH_RESOLUTION_STORE },
      mcp: { kind: "absent", reason: NO_GRAPH_RESOLUTION_STORE },
    },
    {
      // Same split again, and no weaker: reject is its own route, registered and not driven.
      id: "pending_resolution_reject",
      tier: "HIGH",
      reachableToday: true,
      evidence: THE_HIGH_BLOCK_AND_ITS_HOLD,
      http: { kind: "absent", reason: NO_GRAPH_RESOLUTION_STORE },
      mcp: { kind: "absent", reason: NO_GRAPH_RESOLUTION_STORE },
    },
    {
      id: "contradiction_cases",
      tier: "HIGH",
      reachableToday: true,
      evidence: CONTRADICTION_SURFACE,
      http: {
        kind: "present",
        routes: [
          { method: "GET", path: "/stacks/:stackId/contradictions" },
          { method: "POST", path: "/stacks/:stackId/contradictions/:findingId/resolve" },
          // The evaluations the findings were concluded from, on both transports. A route of its
          // own rather than a field on the reader: a verdict is not a finding.
          { method: "GET", path: "/stacks/:stackId/contradiction-verdicts" },
          // The QUARANTINE half: the queue a grave judgement opened and the one-way transition that
          // answers one block. Two routes because the read and the write are two directions, exactly
          // as the findings pair above is.
          { method: "GET", path: "/stacks/:stackId/contradiction-blocks" },
          { method: "POST", path: "/stacks/:stackId/contradiction-blocks/:token/resolve" },
        ],
      },
      // BOTH directions of one operation, on ONE transport: the reader and the resolver. Written
      // here as two tools because that is what they are, and because the alternative — parking the
      // writer in `outOfFlow` — made the register say a flow operation's write half was not a flow
      // tool. The routes below are the same pair over HTTP.
      mcp: {
        kind: "present",
        tools: [
          "list_contradictions",
          "list_contradiction_verdicts",
          "resolve_contradiction",
          "list_contradiction_blocks",
          "resolve_contradiction_block",
        ],
      },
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
        routes: [{ method: "GET", path: "/domain/kg/stacks/:stackId/graph/health" }],
      },
      mcp: { kind: "present", tools: ["graph_health"] },
    },
    {
      // SERVED on both transports, and the ONLY operation with more than one route: the four
      // maintenance routes are one operation, and `kg_maintenance`
      // (packages/llmwiki-kg/ts/src/mcp/kg-maintenance.ts) reaches its first three by `mode`.
      //
      // PARITY on the destructive half, and it is `confirm` that made the two sides equal: mode=prune
      // is a DRY RUN unless the call sends `confirm: true`, and the tool forwards that flag to
      // `pruneClassificationFailures` (packages/llmwiki-kg/ts/src/routes/classification-log/prune.ts)
      // — the same core function the route handler validates and calls — so the deletion is reachable
      // on BOTH transports and the report stays the default on both. It used to be an asymmetry: a
      // tool that could never send the flag made one operation name mean "report" over MCP and
      // "report or delete" over HTTP.
      //
      // What MCP does NOT reach, said here instead of implied: mode=synthesize runs the STACK
      // backfill, never the single-entity variant (POST /aks/v1/entities/:name/
      // synthesize-description, packages/llmwiki-kg/ts/src/routes/synthesize/one-entity.ts).
      id: "maintenance",
      tier: "ALL_TIERS",
      reachableToday: true,
      evidence:
        "Four routes, all built: POST /stacks/:stackId/reclassify" +
        " (packages/llmwiki-kg/ts/src/routes/reclassify/router.ts:167)," +
        " POST /stacks/:stackId/classification-log/prune" +
        " (packages/llmwiki-kg/ts/src/routes/classification-log/router.ts:261)," +
        " POST /stacks/:stackId/synthesize-descriptions and" +
        " POST /aks/v1/entities/:name/synthesize-description" +
        " (packages/llmwiki-kg/ts/src/routes/synthesize/router.ts:52-56). MCP reaches reclassify," +
        " prune and synthesize through kg_maintenance's three modes" +
        " (packages/llmwiki-kg/ts/src/mcp/kg-maintenance.ts): prune is a dry run unless the call" +
        " confirms, forwarding `confirm` to the same pruneClassificationFailures" +
        " (packages/llmwiki-kg/ts/src/routes/classification-log/prune.ts) the prune route calls, so" +
        " the deletion is reachable on both transports.",
      http: {
        kind: "present",
        routes: [
          { method: "POST", path: "/stacks/:stackId/reclassify" },
          { method: "POST", path: "/stacks/:stackId/classification-log/prune" },
          { method: "POST", path: "/stacks/:stackId/synthesize-descriptions" },
          { method: "POST", path: "/aks/v1/entities/:name/synthesize-description" },
        ],
      },
      mcp: { kind: "present", tools: ["kg_maintenance"] },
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
  outOfFlow: frozenTools(KG_OUT_OF_FLOW_TOOLS),
  outOfFlowRoutes: frozenRouteGroups([
    {
      routes: [
        { method: "POST", path: "/stacks" },
        { method: "GET", path: "/stacks" },
        { method: "GET", path: "/stacks/:stackId" },
        { method: "PATCH", path: "/stacks/:stackId" },
        { method: "DELETE", path: "/stacks/:stackId" },
      ],
      reason:
        "The Stack lifecycle: create, list, read, update, delete" +
        " (packages/llmwiki-kg/ts/src/routes/stacks.ts:819-823). Provisioning and teardown of the" +
        " container a flow runs against, not a step of it — MCP declares list_stacks out of flow" +
        " for the same reason.",
    },
    {
      routes: [
        { method: "POST", path: "/stacks/:stackId/documents" },
        { method: "GET", path: "/stacks/:stackId/documents" },
        { method: "GET", path: "/stacks/:stackId/documents/:doc_id" },
        { method: "DELETE", path: "/stacks/:stackId/documents/:doc_id" },
      ],
      reason:
        "Document bookkeeping: upload, list, read and delete" +
        " (packages/llmwiki-kg/ts/src/routes/documents/router.ts:60-63). Storing or inspecting a" +
        " document neither decides nor lints anything; the phases that do are declared as the ingest" +
        " and compile operations of this register.",
    },
    {
      routes: [{ method: "GET", path: "/health" }],
      reason:
        "The liveness probe (packages/llmwiki-kg/ts/src/server.ts:197), mirrored from the oracle for" +
        " an orchestrator to poll. It is not the flow's graph_health report, which is" +
        " GET /domain/kg/stacks/:stackId/graph/health.",
    },
    {
      routes: [{ method: "GET", path: "/domain/kg/stacks/:stackId/graph" }],
      reason:
        "The serialised graph (packages/llmwiki-kg/ts/src/routes/stack_graph.ts:274): a read of what" +
        " the flow already produced, the HTTP face of query_stack and traverse_stack, both declared" +
        " out of flow on the MCP side.",
    },
    {
      routes: [
        { method: "GET", path: "/aks/v1/entities" },
        { method: "GET", path: "/aks/v1/entities/:name" },
        { method: "GET", path: "/aks/v1/traverse" },
        { method: "POST", path: "/aks/v1/context" },
        { method: "GET", path: "/aks/v1/export" },
        { method: "GET", path: "/aks/v1/pages" },
        { method: "GET", path: "/aks/v1/pages/:entity_name" }, { method: "GET", path: "/aks/v1/link-candidates/:stackId" }, // two routes on one line: this file sits at its 399-code-line ceiling (eslint max-lines)
      ],
      reason:
        "The AKS reference query surface (packages/llmwiki-kg/ts/src/routes/aks.ts:65-69 and" +
        " packages/llmwiki-kg/ts/src/routes/pages/router.ts:53-54): reads over the stored graph and" +
        " the rendered pages, the HTTP face of query_stack, traverse_stack, get_entities and the" +
        " export/page reads. None of them performs or decides a flow step.",
    },
    {
      routes: [
        { method: "POST", path: "/aks/v1/backfeed/flag" },
        { method: "GET", path: "/aks/v1/backfeed/queue" },
        { method: "POST", path: "/aks/v1/backfeed/approve" },
        { method: "POST", path: "/aks/v1/backfeed/reject" },
        { method: "GET", path: "/aks/v1/backfeed/:item_id" },
      ],
      reason:
        "The backfeed review queue (packages/llmwiki-kg/ts/src/routes/backfeed/router.ts:52-57):" +
        " flag, queue, approve, reject and read for items proposed against the graph. A separate" +
        " review surface with no MCP tool registered for it, and not the flow's findings decision," +
        " which is finding_accept / accept_finding.",
    },
    ...KG_OUT_OF_FLOW_ROUTE_GROUPS,
  ]),
};
