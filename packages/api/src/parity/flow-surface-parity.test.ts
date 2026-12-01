/**
 * @file packages/api/src/parity/flow-surface-parity.test.ts
 * @description S2 and S3 of `odd/tasks/flow-surface-parity.md`: the flow surface is a TEST, not a claim.
 *
 * ## The property being asserted
 *
 * S0 (the human's requirement, verbatim in the feature document) asks for the whole flow over HTTP
 * AND over MCP — "el linter también vía api" — and S3 asks that any legitimate exclusion be
 * declared in code with a reason instead of being left as a silent absence. So this suite compares
 * the two dimension DECLARATIONS (`KG_FLOW_SURFACE`, `WIKI_FLOW_SURFACE`) against the REAL surface,
 * in both directions:
 *
 * | Direction | Proven against |
 * | --- | --- |
 * | declared MCP tool -> exists | the real registries: `MCP_TOOLS`, `WIKI_MCP_TOOL_NAMES` |
 * | registered tool -> declared | the same registries, as a flow tool or an out-of-flow tool |
 * | declared graph route -> exists | the real Express stack of `createApp()`, walked by Express's own matcher |
 * | declared wiki route -> exists | a request to a real `startHost` listener: the dispatcher is imperative |
 * | the transport each TIER owes | the declarations, unioned across both dimensions |
 *
 * ## Why this file lives in `packages/api/src/parity/`
 *
 * It has to read BOTH dimensions at once — that is the whole point of a parity test — and the
 * topology permits exactly one package to do that: `api → wiki`, `api → kg`, with no `wiki ↔ kg`
 * edge in either direction (`eslint.config.mjs`, the three zones). A copy of this suite under
 * `test/` was a wiki-side file reaching into KG, which is the edge the boundary forbids and which
 * the lint gate reported; the building blocks that have a package specifier — `@repo/kg/mcp`,
 * `@repo/kg/server`, `@repo/wiki/mcp`, `@repo/wiki/viewer-snapshot` — are imported by name here for
 * the same reason. The three that do not (`resolveMethod` and the two declarations' own modules:
 * `packages/llmwiki-kg/ts/src/http-contract.ts`, `packages/llmwiki-kg/ts/src/mcp/flow-surface.ts`,
 * `packages/wiki/src/mcp/flow-surface.ts`) are imported by relative path INSIDE the joiner, which
 * is the sanctioned edge, exactly as sibling suites in this directory already do
 * (`lint-threat-axis.test.ts`, `kg-lint-shape-compatibility.test.ts`).
 *
 * ## What a "gap" is, and what it is not
 *
 * An operation owes a transport because of its tier: `MEDIUM` findings are reported over MCP by the
 * product decision and never block, so a MEDIUM operation's missing HTTP route is a DECLARED
 * exclusion carrying that decision verbatim — reported nowhere near the gap list. Everything else
 * (`HIGH`, `LOW`, `ALL_TIERS`) owes both transports, so a `present` entry that resolves to nothing
 * is a real gap. The RED this task is expected to produce is exactly that list.
 *
 * An operation is never declared `absent` to turn an offender green: an absence needs a reason that
 * names the owning dimension and the real transport, checked by the assertions below against a
 * citation of code, so a declared exclusion is a statement someone can falsify.
 *
 * ## Why the wiki side is proved by REQUEST and not by import
 *
 * `packages/api/src/host/api.ts` dispatches the mutation routes imperatively — `:880` answers
 * `POST /api/ingest`, `:885` answers `POST /api/compile` and `:586` claims `POST /api/lint` — so
 * there is no route table to read and importing something would only restate the declaration. The
 * listener is asked instead, and a status that is not 404 is the proof: a 400, 401, 409 or 500 all
 * mean a handler answered, and the assertion here is existence, never the status a valid request
 * would get (pinning request semantics is S4's task, not this one).
 *
 * ## Why the graph side uses Express's own matcher
 *
 * `packages/llmwiki-kg/ts/src/http-contract.ts` already descends mounted routers and reproduces
 * Express's dispatch walk for the 405 shim; re-implementing that walk here would be a second
 * interpretation of `:params` and mount prefixes. So a declared pattern has its `:param` segments
 * filled with a probe value and is handed to `resolveMethod`, which reports `full` only when a route
 * that declares the method exists at that exact path.
 *
 * ## What this file does NOT prove, and where that half lives
 *
 * Iterating the declarations asks "does this declared route exist?" and never the other half of
 * S2: "does every route that exists appear in a declaration?". A route nobody declared is invisible
 * here — deleting `POST /stacks/:stackId/classification-log/prune` from its router left this suite
 * green — so that half is proved in `flow-surface-http-direction.test.ts`, which enumerates
 * `createApp()`'s whole real route table against the register's `outOfFlowRoutes` and pins why the
 * wiki dimension has no equivalent enumeration. The split is the house size rule's, and it is by
 * direction, so each file's failure names its own half.
 *
 * ## Why every check collects all offenders
 *
 * Each assertion builds the whole offender list in one helper and asserts the list is empty, so one
 * run reports the entire gap list instead of the first gap, and every message names the operation,
 * its tier and the transport that broke. The helpers exist because a single `it` body long enough to
 * build four such lists in place is a function the house size rule refuses; the assertions and their
 * aggregated messages are unchanged by that split.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MCP_TOOLS } from "@repo/kg/mcp";
import { createApp } from "@repo/kg/server";
import { WIKI_MCP_TOOL_NAMES } from "@repo/wiki/mcp";
import { buildViewerSnapshot } from "@repo/wiki/viewer-snapshot";
import { startHost, type HostHandle } from "../host/server.js";
import { resolveMethod } from "../../../llmwiki-kg/ts/src/http-contract.js";
import { KG_FLOW_SURFACE } from "../../../llmwiki-kg/ts/src/mcp/flow-surface.js";
import { WIKI_FLOW_SURFACE } from "../../../wiki/src/mcp/flow-surface.js";
import { useFileMode, withFileMode } from "../../../../test/fixtures/file-mode.js";

// BOTH declarations are needed and the fixture documents why: the file-wide hook is a `beforeEach`,
// so it cannot cover this suite's `beforeAll`, and the host boot inside it would otherwise run
// against the database the runner seeded and refuse to build a snapshot with no Stack named.
useFileMode();

/** The population of `odd/tasks/flow-surface-parity.md` S1: twelve operations, not a sample. */
const FLOW_OPERATION_IDS = [
  "ingest",
  "compile",
  "lint",
  "findings_list",
  "finding_accept",
  "pending_resolution_list",
  "pending_resolution_justify",
  "pending_resolution_reject",
  "contradiction_cases",
  "graph_health",
  "maintenance",
  "page_override",
] as const;

/** The tier vocabulary is the product's `Threat` plus `ALL_TIERS`; nothing else is accepted. */
const TIER_VALUES = new Set(["HIGH", "MEDIUM", "LOW", "ALL_TIERS"]);

/**
 * The product decision a MEDIUM operation's missing HTTP route must quote, verbatim.
 *
 * The requirement is that the sentence APPEARS, unedited, at the head of the reason — not that it is
 * the whole reason. `odd/tasks/semantic-findings-in-job.md` S7 RE-REGISTERS that decision for the
 * graph dimension: the visibility of a judged contradiction moved to the ingest job's record, the
 * resolution flow did not move, and the exclusion now carries the readers it protects and the cost
 * statement beside the sentence it always carried. Deleting the sentence is what this pin forbids;
 * extending it, in the terms the decision itself states, is what a re-registration IS.
 */
const MEDIUM_EXCLUSION =
  "MEDIUM is reported over MCP by product decision; the resolution flow is HIGH-only";

/**
 * The operations S3 lets both dimensions leave unreachable on BOTH transports.
 *
 * Hardcoded ON PURPOSE: it is the closed set the feature allows, so an operation the requirement
 * names cannot be excused here by writing a reason — adding to this set is a visible edit to the
 * guard itself. `contradiction_cases` has no transport — a case is not a finding, and the KG's one
 * `HIGH` producer emits findings — and `page_override` has no store
 * (`odd/tasks/page-override-layer.md`).
 */
const NOT_IMPLEMENTED_ANYWHERE = new Set<string>(["contradiction_cases", "page_override"]);

/** A value that satisfies every `:param` segment without being a real id. */
const PROBE = "00000000-0000-4000-8000-000000000000";

/** Both transports, in the order every message lists them. */
const SIDES: readonly Side[] = ["http", "mcp"];

/** A reason that restates the future instead of naming a cause, which S2 refuses by name. */
const FUTURE_REASON = /not yet|to be added|will be added|\bTODO\b|\btask\s*T\d/i;

/** The citation an evidence line and an exclusion reason both have to carry. */
const CODE_CITATION = /\.ts\b|odd\/tasks\//;

/** What this suite needs from a declaration; structural, so both dimensions' modules fit. */
type Side = "http" | "mcp";

interface RouteLike {
  readonly method: string;
  readonly path: string;
}

type TransportLike =
  | { readonly kind: "present"; readonly routes?: readonly RouteLike[]; readonly tools?: readonly string[] }
  | { readonly kind: "absent"; readonly reason: string };

interface DeclarationLike {
  readonly id: string;
  readonly tier: string;
  readonly reachableToday: boolean;
  readonly evidence: string;
  readonly http: TransportLike;
  readonly mcp: TransportLike;
}

interface RegisterLike {
  readonly dimension: string;
  readonly ops: readonly DeclarationLike[];
  readonly outOfFlow: readonly { readonly tool: string; readonly reason: string }[];
}

/** One declaration with the dimension that made it, which is what every message has to name. */
interface Row {
  readonly dimension: string;
  readonly declaration: DeclarationLike;
}

/** The two declarations under test, and the registry each one answers to. */
const REGISTERS: readonly RegisterLike[] = [KG_FLOW_SURFACE, WIKI_FLOW_SURFACE];

/** Every tool name each dimension's MCP server really registers. */
const REGISTRY: Readonly<Record<string, readonly string[]>> = {
  kg: MCP_TOOLS.map((tool) => tool.name),
  wiki: [...WIKI_MCP_TOOL_NAMES],
};

/** Every declaration of every register, flattened with its dimension. */
function rows(): Row[] {
  return REGISTERS.flatMap((register) =>
    register.ops.map((declaration) => ({ dimension: register.dimension, declaration })),
  );
}

/** Every declaration made for one operation id, across both dimensions. */
function rowsFor(id: string): Row[] {
  return rows().filter((row) => row.declaration.id === id);
}

/** The transport one row declared for one side. */
function transportOf(row: Row, side: Side): TransportLike {
  return side === "http" ? row.declaration.http : row.declaration.mcp;
}

/** `kg:finding_accept[tier=ALL_TIERS]:http` — the label every failure message starts with. */
function label(row: Row): string {
  return `${row.dimension}:${row.declaration.id}[tier=${row.declaration.tier}]`;
}

/** Fill every `:param` segment with {@link PROBE}, leaving the rest of the pattern alone. */
function concretePath(pattern: string): string {
  return pattern
    .split("/")
    .map((segment) => (segment.startsWith(":") ? PROBE : segment))
    .join("/");
}

/** The routes one declaration's present transport names; plural because one operation may have four. */
function declaredRoutes(transport: TransportLike): readonly RouteLike[] {
  return transport.kind === "present" ? (transport.routes ?? []) : [];
}

/** The tools one declaration's present transport names; plural because one operation may have two. */
function declaredTools(transport: TransportLike): readonly string[] {
  return transport.kind === "present" ? (transport.tools ?? []) : [];
}

/** An id declared zero or twice on a register, or an id S1 does not name at all. */
function duplicateDeclarationProblems(): string[] {
  const problems: string[] = [];
  for (const register of REGISTERS) {
    const ids = register.ops.map((declaration) => declaration.id);
    for (const id of FLOW_OPERATION_IDS) {
      const count = ids.filter((declared) => declared === id).length;
      if (count !== 1) problems.push(`${register.dimension}:${id} declared ${count} times, expected once`);
    }
    for (const id of ids) {
      if (!(FLOW_OPERATION_IDS as readonly string[]).includes(id)) {
        problems.push(`${register.dimension}:${id} is not a flow operation of S1`);
      }
    }
  }
  return problems;
}

/** A tier outside the product vocabulary, or two registers disagreeing about one operation. */
function tierProblems(): string[] {
  const problems: string[] = [];
  for (const id of FLOW_OPERATION_IDS) {
    const tiers = new Set(rowsFor(id).map((row) => row.declaration.tier));
    for (const tier of tiers) {
      if (!TIER_VALUES.has(tier)) problems.push(`${id}: tier "${tier}" is not a Threat value or ALL_TIERS`);
    }
    if (tiers.size > 1) problems.push(`${id}: registers disagree on tier (${[...tiers].join(", ")})`);
  }
  return problems;
}

/** A reachability verdict the registers disagree on, or one with no usable citation. */
function reachabilityProblems(): string[] {
  const problems: string[] = [];
  for (const id of FLOW_OPERATION_IDS) {
    const verdicts = new Set(rowsFor(id).map((row) => row.declaration.reachableToday));
    if (verdicts.size > 1) problems.push(`${id}: registers disagree on reachableToday`);
    for (const row of rowsFor(id)) {
      const evidence = row.declaration.evidence;
      if (evidence.trim().length < 40) problems.push(`${label(row)}: evidence is not a usable citation`);
      if (!CODE_CITATION.test(evidence)) problems.push(`${label(row)}: evidence cites no code`);
    }
  }
  return problems;
}

/**
 * Every problem with ONE row's reason on ONE side: too short to say why, restating the future
 * instead of naming a cause, or citing nothing a reader can check.
 *
 * A `MEDIUM` operation's absent side is the product decision quoted verbatim, so it is exempt from
 * the citation half only: it still has to be long enough and still has to name a cause.
 *
 * @param row - The declaration, with the dimension that made it.
 * @param side - The transport whose reason is being judged.
 * @returns One message per broken rule, empty when the reason holds up.
 */
function absenceProblems(row: Row, side: Side): string[] {
  const transport = transportOf(row, side);
  if (transport.kind !== "absent") return [];
  const where = `${label(row)}:${side}`;
  const problems: string[] = [];
  if (transport.reason.trim().length < 40) problems.push(`${where}: reason is too short to say why`);
  if (FUTURE_REASON.test(transport.reason)) {
    problems.push(`${where}: reason restates the future instead of naming a cause`);
  }
  if (row.declaration.tier !== "MEDIUM" && !CODE_CITATION.test(transport.reason)) {
    problems.push(`${where}: reason cites no code or feature document`);
  }
  return problems;
}

/** Every out-of-flow note too short to say why that tool is outside the flow. */
function outOfFlowProblems(): string[] {
  return REGISTERS.flatMap((register) => register.outOfFlow)
    .filter((entry) => entry.reason.trim().length < 40)
    .map((entry) => `out-of-flow:${entry.tool}: reason is too short`);
}

/** Every `absent` reason: too short, restating the future, or citing nothing that can be checked. */
function exclusionProblems(): string[] {
  const perRow = rows().flatMap((row) => SIDES.flatMap((side) => absenceProblems(row, side)));
  return [...perRow, ...outOfFlowProblems()];
}

/** A MEDIUM operation that does not carry the product sentence verbatim on its HTTP side. */
function mediumExclusionProblems(): string[] {
  const problems: string[] = [];
  for (const id of FLOW_OPERATION_IDS) {
    const mediumRows = rowsFor(id).filter((row) => row.declaration.tier === "MEDIUM");
    for (const row of mediumRows) {
      const http = transportOf(row, "http");
      if (http.kind !== "absent") problems.push(`${label(row)}:http: MEDIUM must declare http absent`);
      else if (!http.reason.startsWith(MEDIUM_EXCLUSION)) {
        problems.push(`${label(row)}:http: MEDIUM reason must be the product sentence verbatim`);
      }
    }
  }
  return problems;
}

/** An operation no dimension declares present on the given transport, S3's closed set aside. */
function unreachedProblems(side: Side): string[] {
  const problems: string[] = [];
  for (const id of FLOW_OPERATION_IDS) {
    const rowsForId = rowsFor(id);
    const tier = rowsForId[0]?.declaration.tier ?? "unknown";
    if (tier === "MEDIUM" || NOT_IMPLEMENTED_ANYWHERE.has(id)) continue;
    const reached = rowsForId.some((row) => transportOf(row, side).kind === "present");
    if (reached) continue;
    if (side === "http") problems.push(`${id}[tier=${tier}]:http is declared on no dimension, and S0 asks for both transports`);
    else problems.push(`${id}:mcp is declared on no dimension, and MCP is the transport every tier gets`);
  }
  return problems;
}

/** A declared MCP tool the dimension's registry does not actually serve. */
function unservedToolProblems(): string[] {
  const problems: string[] = [];
  for (const row of rows()) {
    for (const tool of declaredTools(transportOf(row, "mcp"))) {
      if (!(REGISTRY[row.dimension] ?? []).includes(tool)) {
        problems.push(`${label(row)}:mcp names "${tool}", which the registry does not serve`);
      }
    }
  }
  return problems;
}

/** A registered tool that is neither a flow tool nor an out-of-flow tool on its own register. */
function undeclaredToolProblems(): string[] {
  const problems: string[] = [];
  for (const register of REGISTERS) {
    const declared = register.ops.flatMap((declaration) => declaredTools(declaration.mcp));
    for (const entry of register.outOfFlow) declared.push(entry.tool);
    for (const tool of REGISTRY[register.dimension] ?? []) {
      if (!declared.includes(tool)) {
        problems.push(`${register.dimension}:mcp tool "${tool}" is neither a flow tool nor declared out of flow`);
      }
    }
  }
  return problems;
}

/** A declared graph route the real Express stack does not answer. */
function graphRouteProblems(): string[] {
  const stack = createApp().router.stack;
  const problems: string[] = [];
  for (const row of rows()) {
    if (row.dimension !== "kg") continue;
    for (const { method, path: pattern } of declaredRoutes(transportOf(row, "http"))) {
      if (resolveMethod(stack, concretePath(pattern), method).kind !== "full") {
        problems.push(`${label(row)}:http declares ${method} ${pattern}, which no registered route answers`);
      }
    }
  }
  return problems;
}

/** A `present` HTTP side that names no route at all: a presence nothing can check. */
function presentWithoutRouteProblems(): string[] {
  return rows()
    .filter((row) => {
      const http = transportOf(row, "http");
      return http.kind === "present" && declaredRoutes(http).length === 0;
    })
    .map((row) => `${label(row)}:http is declared present but names no route`);
}

/** A `present` MCP side that names no tool at all: the same unverifiable presence, one side over. */
function presentWithoutToolProblems(): string[] {
  return rows()
    .filter((row) => {
      const mcp = transportOf(row, "mcp");
      return mcp.kind === "present" && declaredTools(mcp).length === 0;
    })
    .map((row) => `${label(row)}:mcp is declared present but names no tool`);
}

/** A declared wiki route the real host listener answers 404 — i.e. no handler is mounted. */
async function wikiRouteProblems(base: string): Promise<string[]> {
  const problems: string[] = [];
  for (const row of rows()) {
    if (row.dimension !== "wiki") continue;
    for (const { method, path: pattern } of declaredRoutes(transportOf(row, "http"))) {
      const response = await fetch(`${base}${concretePath(pattern)}`, {
        method,
        headers: { "content-type": "application/json" },
        body: method === "GET" ? undefined : "{}",
      });
      if (response.status === 404) {
        problems.push(`${label(row)}:http declares ${method} ${pattern}, which the host answers 404`);
      }
    }
  }
  return problems;
}

/** A live host plus the scratch directory it was started on, so teardown can remove it. */
interface Hosted {
  readonly handle: HostHandle;
  readonly root: string;
  readonly base: string;
}

let hosted: Hosted | undefined;

beforeAll(async () => {
  await withFileMode(async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "flow-parity-")));
    await mkdir(path.join(root, "sources"), { recursive: true });
    const viewerSnapshot = await buildViewerSnapshot(root);
    const handle = await startHost({ viewerSnapshot, port: 0, projectRoot: root });
    hosted = { handle, root, base: `http://${handle.host}:${handle.port}` };
  });
});

afterAll(async () => {
  if (hosted === undefined) return;
  await hosted.handle.close();
  await rm(hosted.root, { recursive: true, force: true });
});

describe("both dimensions declare the whole flow population", () => {
  it("declares every flow operation exactly once per dimension", () => {
    expect(duplicateDeclarationProblems()).toEqual([]);
  });

  it("uses the product's tier vocabulary, the same value on both registers", () => {
    expect(tierProblems()).toEqual([]);
  });

  it("marks reachability consistently and backs it with cited evidence", () => {
    expect(reachabilityProblems()).toEqual([]);
  });

  it("gives every exclusion a reason the code can be checked against", () => {
    expect(exclusionProblems()).toEqual([]);
  });
});

describe("the tier decides which transports an operation owes", () => {
  it("treats a MEDIUM operation's missing HTTP route as the product decision", () => {
    expect(mediumExclusionProblems()).toEqual([]);
  });

  it("reaches every non-MEDIUM flow operation over HTTP somewhere", () => {
    expect(unreachedProblems("http")).toEqual([]);
  });

  it("reaches every flow operation over MCP somewhere", () => {
    expect(unreachedProblems("mcp")).toEqual([]);
  });
});

describe("the declared surface matches the real one", () => {
  it("names only MCP tools the registry actually serves", () => {
    expect(unservedToolProblems()).toEqual([]);
  });

  it("accounts for every registered tool as a flow tool or an out-of-flow tool", () => {
    expect(undeclaredToolProblems()).toEqual([]);
  });

  it("names at least one route on every transport it calls present", () => {
    expect(presentWithoutRouteProblems()).toEqual([]);
  });

  it("names at least one tool on every MCP transport it calls present", () => {
    expect(presentWithoutToolProblems()).toEqual([]);
  });

  it("resolves every declared graph route against the real Express stack", () => {
    expect(graphRouteProblems()).toEqual([]);
  });

  it("answers every declared wiki route on a real host listener", async () => {
    if (hosted === undefined) throw new Error("the host did not start");
    expect(await wikiRouteProblems(hosted.base)).toEqual([]);
  });
});

/**
 * The two trees a shipped lint rule lives in — the population a `HIGH` declaration would be found
 * in, and the same one `packages/api/src/lint-threat-axis.test.ts` scans for the same reason.
 *
 * The census is taken here as well because the resolution sentence makes a claim about PRODUCTION,
 * and a pin that only compares the two registers against each other compares a register to itself:
 * it stays green while both copies say the same false thing. So the words are pinned, and then the
 * words are held to the declaration the shipped sources actually carry.
 */
const RULE_TREES = [
  "packages/wiki/src/linter",
  "packages/llmwiki-kg/ts/src/core/lint",
  "packages/llmwiki-kg/ts/src/core/rdf",
] as const;

/**
 * The blocking value, however a rule declares it: as a `threat` field, or as the typed constant a
 * rule exports for its own finding to read.
 *
 * The second alternation is not a convenience: the rule that declares the tier today writes it as a
 * constant (`KG_RELATIONSHIP_REQUIRED_MISSING_THREAT`), so a pattern matching only the inline field
 * would report one declaring module while a second shipped one sat in the tree beside it.
 */
const DECLARED_HIGH = /threat\s*:\s*["']HIGH["']|THREAT\s*(?::\s*Threat\s*)?=\s*["']HIGH["']/;

/**
 * The live control: a tier DECLARED as tolerable, in the constant shape the demoted rule writes it
 * (`graph-cycles.ts:123`, read by its own finding at `:150`) rather than as a field literal, which
 * no rule writes any more.
 */
const DECLARED_MEDIUM = /THREAT\s*(?::\s*Threat\s*)?=\s*["']MEDIUM["']/;

/** One scan over the rule trees: the files it read, and the ones that matched. */
interface TreeScan {
  /** Every non-test source the scan read, so a case can prove the scan was not vacuous. */
  readonly scanned: readonly string[];
  /** The files whose text matched, in scan order: a failure names the offender's path. */
  readonly matching: readonly string[];
}

/**
 * Read every production rule file under both trees and collect the ones that match.
 *
 * @param pattern - What a matching file's source must contain.
 * @returns The files read and the files that matched.
 */
async function scanRuleTrees(pattern: RegExp): Promise<TreeScan> {
  const scanned: string[] = [];
  const matching: string[] = [];
  for (const tree of RULE_TREES) {
    const entries = await readdir(path.resolve(tree), { recursive: true });
    for (const name of entries.map((entry) => path.join(tree, entry)).sort()) {
      if (!name.endsWith(".ts") || name.endsWith(".test.ts")) continue;
      scanned.push(name);
      if (pattern.test(await readFile(path.resolve(name), "utf8"))) matching.push(name);
    }
  }
  return { scanned, matching };
}

/** The three resolution operations' evidence, with the dimension that stated it. */
function resolutionEvidence(): { dimension: string; text: string }[] {
  return rows()
    .filter((row) => row.declaration.id.startsWith("pending_resolution_"))
    .map((row) => ({ dimension: row.dimension, text: row.declaration.evidence }));
}

describe("the declarations state the blocking tier the code now has", () => {
  it("states the tier census and the hold path identically on both registers", () => {
    const evidence = resolutionEvidence();
    expect(evidence.map((entry) => entry.dimension)).toEqual(["kg", "kg", "kg", "wiki", "wiki", "wiki"]);
    const texts = new Set(evidence.map((entry) => entry.text));
    expect(texts.size).toBe(1);
    const [sentence] = [...texts];
    if (sentence === undefined) throw new Error("no resolution evidence");
    // Pinned phrase by phrase: the tier census the code has, the producer it is waiting on, the rule
    // that used to be the producer, and the two facts about the hold path this unit moved.
    expect(sentence).toContain("the blocking tier has no production producer today");
    expect(sentence).toContain("no shipped rule declares HIGH");
    expect(sentence).toContain("kg.relationship-cycle reports a cycle over a type the Stack's ontology");
    expect(sentence).toContain(
      "The contradiction engine is the rule being wired to become the sole HIGH producer",
    );
    expect(sentence).toMatch(/declares acyclic/);
    expect(sentence).toMatch(/human review/);
  });

  it("agrees with the census: exactly two shipped modules spell the blocking value", async () => {
    const high = await scanRuleTrees(DECLARED_HIGH);
    // The file list, not a match count: a rule that promotes itself fails naming its path, and the
    // false claim above is what makes this census worth taking. Written out rather than derived from
    // `high.matching`, so a module that takes the tier must be added here in that same commit.
    expect(high.matching).toEqual([
      // The DECIDER. The engine-honesty unit (S3) made the blocking tier a DERIVED value rather
      // than a literal on a rule's findings: `judgedThreat` returns it for an `error` the model was
      // confident about, and `kg.semantic-contradiction` spreads that result onto its findings
      // without naming the tier itself.
      "packages/llmwiki-kg/ts/src/core/lint/semantic-judgement.ts",
      // And the RULE that DECLARES it, which is the second kind of producer: a deterministic rule
      // whose declaration states it as a typed constant (`KG_RELATIONSHIP_REQUIRED_MISSING_THREAT`
      // on `kg.relationship-required-missing`). The sentence pinned above is deferred and still says
      // no shipped rule declares the tier; this list is where the code's answer is measured.
      "packages/llmwiki-kg/ts/src/core/rdf/rules.ts",
    ]);
    // NON-VACUITY over the same population: the rule the sentence names declares the tolerable value
    // in a real file, so the list above is a statement about the TIER and not about a reader that
    // found nothing to read.
    const tolerable = await scanRuleTrees(DECLARED_MEDIUM);
    expect(tolerable.scanned).toEqual(high.scanned);
    expect(tolerable.matching).toEqual([
      // `kg.relationship-cycle`, demoted to `MEDIUM` (`graph-cycles.ts:123`): the rule the sentence
      // names, declaring a tolerable tier in a real file — one of four modules that now do, since
      // every deterministic rule declares a tier.
      "packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts",
      // `kg.orphan-entity-rejected-only` (`KG_ORPHAN_ENTITY_REJECTED_ONLY_THREAT`).
      "packages/llmwiki-kg/ts/src/core/lint/orphan-entity.ts",
      // `kg.type-undeclared` and `kg.ontology-acyclicity-undeclared`, two rules in one module.
      "packages/llmwiki-kg/ts/src/core/lint/type-consistency.ts",
      // `kg.relationship-domain-range` (`KG_RELATIONSHIP_DOMAIN_RANGE_THREAT`), declared in the same
      // module as the `HIGH` producer above.
      "packages/llmwiki-kg/ts/src/core/rdf/rules.ts",
    ]);
    expect(high.scanned).toContain(path.join(RULE_TREES[0], "rules.ts"));
    expect(high.scanned.filter((file) => file.endsWith(".test.ts"))).toEqual([]);
  });
});
