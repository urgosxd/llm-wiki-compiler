/**
 * @file packages/llmwiki-kg/ts/src/mcp/kg-mcp-citations.test.ts
 * @description Pins each line `docs/kg-mcp.md` cites to the token its claim depends on.
 *
 * WHY THIS EXISTS (S16). "A line number is a claim. Adding lines above it falsifies it and no
 * test catches that." Two branches falsified thirty-one citations between them by inserting
 * lines above them, and every insert was green: no gate read the page. This is that gate. The
 * page's citations were re-read in this task and eleven of them were wrong — some already
 * wrong before the insertion, some displaced by it — so a table of claims, not a promise, is
 * what holds them.
 *
 * WHAT IT IS NOT. Not a spelling test and not a prose linter: it never reads the sentence, it
 * asserts the cited lines still carry what the page says they carry. Move a cited line and this
 * fails here — so re-read the page, then move whichever of the row and the number is wrong.
 *
 * WHY IT SITS HERE. `test/**` is WIKI_SIDE, so importing kg from root-side code is a boundary
 * reach; inside the package the import is internal and the directory attributes this file.
 * Unit tier: file reads and string containment. No database, no child process, no network.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { deriveFindingId } from "../core/lint/finding-id.js";

/** The page under guard. Every claim below is spelled in it with its full path. */
const PAGE = readFileSync(new URL("../../../../../docs/kg-mcp.md", import.meta.url), "utf8");

/** One citation: the range the page spells, and the tokens the claim depends on. */
interface Claim {
  /** Repository-relative file the page cites. */
  readonly file: string;
  /** The cited line, or `first-last`, exactly as the page spells it. */
  readonly lines: string;
  /** Tokens that must still appear on those lines, derived from the cited file. */
  readonly tokens: readonly string[];
}

const KG = "packages/llmwiki-kg/ts/src";

/** The claims: the lint's entry point and shapes, the dispatch arms, then the handlers. */
const CLAIMS: readonly Claim[] = [
  { file: `${KG}/core/lint/lint-stack.ts`, lines: "131", tokens: ["export async function lintKgStack"] },
  { file: `${KG}/core/lint/lint-stack.ts`, lines: "157-167", tokens: ["axes: [", "relationshipComposition,"] },
  { file: `${KG}/core/lint/findings.ts`, lines: "193-240", tokens: ["export interface KgFinding", "readonly tier: KgTier"] },
  { file: `${KG}/core/lint/findings.ts`, lines: "254-257", tokens: ["export interface KgIdentifiedFinding", "readonly id: string"] },
  { file: `${KG}/core/lint/finding-id.ts`, lines: "82", tokens: ["export function deriveFindingId"] },
  { file: `${KG}/mcp/dispatch.ts`, lines: "53-56", tokens: ['case "lint_kg":', "return lintKg(args, dependencies);"] },
  { file: `${KG}/mcp/dispatch.ts`, lines: "57-60", tokens: ['case "accept_finding":', "return acceptFinding(args, dependencies);"] },
  { file: `${KG}/mcp/dispatch.ts`, lines: "61-64", tokens: ['case "list_findings":', "return listFindings(args, dependencies);"] },
  { file: `${KG}/mcp/dispatch.ts`, lines: "65-67", tokens: ['case "graph_health":', "return graphHealth(args, dependencies);"] },
  { file: `${KG}/mcp/dispatch.ts`, lines: "68-71", tokens: ['case "kg_maintenance":', "return kgMaintenance(args, dependencies);"] },
  { file: `${KG}/mcp/tools.ts`, lines: "409-425", tokens: ["inputSchema: {", 'required: ["stackId", "findingId"],'] },
  { file: `${KG}/mcp/tools.ts`, lines: "427-440", tokens: ['name: "list_findings",', "description: LIST_FINDINGS_DESCRIPTION,"] },
  { file: `${KG}/mcp/tools.ts`, lines: "441-454", tokens: ['name: "graph_health",', "description: GRAPH_HEALTH_DESCRIPTION,"] },
  { file: `${KG}/mcp/tools.ts`, lines: "455-486", tokens: ['name: "kg_maintenance",', 'enum: ["reclassify", "prune", "synthesize"],', 'required: ["stackId", "mode"],'] },
  { file: `${KG}/mcp/tools.ts`, lines: "188-197", tokens: ["const LIST_FINDINGS_DESCRIPTION =", "Unlike lint_kg this tool applies no acceptance filter"] },
  { file: `${KG}/kg-app.test.ts`, lines: "88", tokens: ["is answered with the KG error envelope, never an HTML stack trace"] },
  { file: `${KG}/kg-app.test.ts`, lines: "145", tokens: ["does not claim /mcp/mcp: only the exact path is served"] },
  { file: `${KG}/kg-app.test.ts`, lines: "161", tokens: ["still serves GET and DELETE, the transport's SSE and session methods"] },
  { file: `${KG}/mcp/handlers.ts`, lines: "70", tokens: ["Error: 'accepted_only' must be a boolean."] },
  { file: `${KG}/mcp/handlers.ts`, lines: "78-81", tokens: ["function acceptedOnlyRefusal(", "ACCEPTED_ONLY_TYPE_ERROR;"] },
  { file: `${KG}/mcp/handlers.ts`, lines: "498", tokens: ["checkedStackArgs(args)"] },
  { file: `${KG}/mcp/handlers.ts`, lines: "508-512", tokens: ['payload["accepted_only"] = args["accepted_only"];', "/aks/v1/context"] },
  { file: `${KG}/mcp/handlers.ts`, lines: "579-583", tokens: ['params["accepted_only"] = booleanParam(args, "accepted_only");', "/aks/v1/traverse"] },
  { file: `${KG}/mcp/handlers.ts`, lines: "611-615", tokens: ['params["accepted_only"] = booleanParam(args, "accepted_only");', "/aks/v1/entities"] },
  { file: `${KG}/mcp/handlers.ts`, lines: "417-433", tokens: ["async function refuseEdgeIndex(", "/domain/kg/stacks/"] },
  { file: `${KG}/mcp/handlers.ts`, lines: "448-465", tokens: ["function refusedEdgeKeys(", 'block["verdict"] !== "rejected"'] },
  { file: `${KG}/mcp/handlers.ts`, lines: "648", tokens: ["${deps.baseUrl}/stacks"] },
  { file: `${KG}/mcp/handlers.ts`, lines: "328-332", tokens: ["interface ResolvedDependencies {", "readonly fetchImpl: FetchLike"] },
  { file: `${KG}/mcp/handlers.ts`, lines: "288-311", tokens: ["export interface McpDependencies {", "readonly maintenance?: KgMaintenanceDependencies;"] },
  { file: `${KG}/mcp/lint-kg.ts`, lines: "197-201", tokens: ["lintKgStack(database, checked.stackId)", "JSON.stringify(lint)"] },
  { file: `${KG}/mcp/lint-kg.ts`, lines: "188-207", tokens: ["export async function lintKg("] },
  { file: `${KG}/mcp/accept-finding.ts`, lines: "382-384", tokens: ["async function recomputedReport(", "findingCount: lint.findings.length"] },
  { file: `${KG}/mcp/accept-finding.ts`, lines: "605-606", tokens: ["dependencies.database ?? db", "recomputedReport(database, checked.acceptance.stackId)"] },
  { file: `${KG}/mcp/accept-finding.ts`, lines: "272-287", tokens: ["interface AcceptancePayload {", 'readonly outcome: "accepted" | "refused";'] },
  { file: `${KG}/mcp/accept-finding.ts`, lines: "111-123", tokens: ["const FINDING_NOT_FOUND", "const SUBJECT_AMBIGUOUS", "const MALFORMED_FINDING_ID_PREFIX", 'const UNSUPPORTED_RULE_PREFIX = "unsupported_finding_rule:"'] },
  { file: `${KG}/mcp/accept-finding.ts`, lines: "599-608", tokens: ["export async function acceptFinding("] },
  { file: `${KG}/mcp/list-findings.ts`, lines: "69", tokens: ["export async function listFindings("] },
  { file: `${KG}/mcp/list-findings.ts`, lines: "78", tokens: ["await resolveStack(database, checked.stackId, null)"] },
  { file: `${KG}/mcp/list-findings.ts`, lines: "82-83", tokens: ["lintKgStack(database, checked.stackId)", "JSON.stringify(lint.findings)"] },
  { file: `${KG}/mcp/graph-health.ts`, lines: "56", tokens: ["export async function graphHealth("] },
  { file: `${KG}/mcp/graph-health.ts`, lines: "65", tokens: ["await resolveStack(database, checked.stackId, null)"] },
  { file: `${KG}/mcp/graph-health.ts`, lines: "69", tokens: ["measureStackHealth(database, resolved.stack.id)"] },
  { file: `${KG}/mcp/graph-health.ts`, lines: "11-17", tokens: ["answers {@link measureStackHealth}", "SIXTEEN records", "NO findings at all"] },
  { file: `${KG}/mcp/kg-maintenance.ts`, lines: "86", tokens: ['export const MAINTENANCE_MODES = ["reclassify", "prune", "synthesize"] as const;'] },
  { file: `${KG}/mcp/kg-maintenance.ts`, lines: "130", tokens: ["must be provided. Accepted modes:"] },
  { file: `${KG}/mcp/kg-maintenance.ts`, lines: "169-211", tokens: ["class CapturingResponse {", "function backfillRequest(stackId: string): Request {"] },
  { file: `${KG}/mcp/kg-maintenance.ts`, lines: "258-260", tokens: ["if (runtime === undefined) {", "NOT_CONFIGURED_DETAIL"] },
  { file: `${KG}/mcp/kg-maintenance.ts`, lines: "340-347", tokens: ['case "reclassify":', 'case "prune":', 'case "synthesize":'] },
];

/** The inclusive 1-indexed bounds a claim's `lines` field names. */
function bounds(lines: string): { readonly first: number; readonly last: number } {
  const [first = 0, last = first] = lines.split("-").map(Number);
  return { first, last };
}

/** Assert one claim: the page still spells it, and the lines it names still carry it. */
function expectCitation(claim: Claim): void {
  const label = `${claim.file}:${claim.lines}`;
  expect(PAGE, `the page no longer spells ${label}`).toContain(label);
  const source = readFileSync(new URL(`../../../../../${claim.file}`, import.meta.url), "utf8").split("\n");
  const { first, last } = bounds(claim.lines);
  expect(last, `${label} runs past the end of ${claim.file}`).toBeLessThanOrEqual(source.length);
  const cited = source.slice(first - 1, last).join("\n");
  for (const token of claim.tokens) {
    expect(cited, `${label} no longer carries "${token}"`).toContain(token);
  }
}

describe("docs/kg-mcp.md cites lines that still carry their claim (S16)", () => {
  for (const claim of CLAIMS) {
    it(`${claim.file}:${claim.lines}`, () => {
      expectCitation(claim);
    });
  }
});

// The id claim is spelled in PROSE as well as cited, so the row above cannot hold it.
describe("the id the page documents is the id the function derives (S24)", () => {
  it("derives `kgf:` and sixteen hex over the canonical array the page spells", () => {
    const stackId = "stack-under-guard";
    const finding = {
      rule: "kg.orphan-entity",
      severity: "warning",
      tier: "deterministic",
      class: "entity",
      subject: "Unnamed",
      message: "entity `Unnamed` is declared by no relationship",
      engine: "deterministic",
      assumption: "closed-world",
    } as const;
    const id = deriveFindingId(stackId, finding, 0);
    expect(id).toMatch(/^kgf:[0-9a-f]{16}$/);
    const canonical = JSON.stringify([stackId, finding.rule, finding.class, finding.subject, finding.message, 0]);
    const digest = createHash("sha256").update(canonical, "utf8").digest("hex").slice(0, 16);
    expect(id, "the page's canonical array is not the one the function hashes").toBe(`kgf:${digest}`);
    expect(deriveFindingId(stackId, finding, 1), "occurrence does not separate two findings").not.toBe(id);
  });
});
