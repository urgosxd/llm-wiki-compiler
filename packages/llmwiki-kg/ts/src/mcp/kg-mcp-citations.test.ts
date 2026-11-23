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
  { file: `${KG}/core/lint/lint-stack.ts`, lines: "119", tokens: ["export async function lintKgStack"] },
  { file: `${KG}/core/lint/lint-stack.ts`, lines: "145-155", tokens: ["axes: [", "relationshipComposition,"] },
  { file: `${KG}/core/lint/findings.ts`, lines: "180-226", tokens: ["export interface KgFinding", "readonly tier: KgTier"] },
  { file: `${KG}/core/lint/findings.ts`, lines: "240-243", tokens: ["export interface KgIdentifiedFinding", "readonly id: string"] },
  { file: `${KG}/core/lint/finding-id.ts`, lines: "82", tokens: ["export function deriveFindingId"] },
  { file: `${KG}/mcp/dispatch.ts`, lines: "50-53", tokens: ['case "lint_kg":', "return lintKg(args, dependencies);"] },
  { file: `${KG}/mcp/dispatch.ts`, lines: "54-57", tokens: ['case "accept_finding":', "return acceptFinding(args, dependencies);"] },
  { file: `${KG}/mcp/tools.ts`, lines: "343-359", tokens: ["inputSchema: {", 'required: ["stackId", "findingId"],'] },
  { file: `${KG}/kg-app.test.ts`, lines: "81", tokens: ["is answered with the KG error envelope, never an HTML stack trace"] },
  { file: `${KG}/kg-app.test.ts`, lines: "138", tokens: ["does not claim /mcp/mcp: only the exact path is served"] },
  { file: `${KG}/kg-app.test.ts`, lines: "154", tokens: ["still serves GET and DELETE, the transport's SSE and session methods"] },
  { file: `${KG}/mcp/handlers.ts`, lines: "69", tokens: ["Error: 'accepted_only' must be a boolean."] },
  { file: `${KG}/mcp/handlers.ts`, lines: "77-80", tokens: ["function acceptedOnlyRefusal(", "ACCEPTED_ONLY_TYPE_ERROR;"] },
  { file: `${KG}/mcp/handlers.ts`, lines: "472", tokens: ["checkedStackArgs(args)"] },
  { file: `${KG}/mcp/handlers.ts`, lines: "481-485", tokens: ['payload["accepted_only"] = args["accepted_only"];', "/aks/v1/context"] },
  { file: `${KG}/mcp/handlers.ts`, lines: "553-557", tokens: ['params["accepted_only"] = booleanParam(args, "accepted_only");', "/aks/v1/traverse"] },
  { file: `${KG}/mcp/handlers.ts`, lines: "585-589", tokens: ['params["accepted_only"] = booleanParam(args, "accepted_only");', "/aks/v1/entities"] },
  { file: `${KG}/mcp/handlers.ts`, lines: "391-407", tokens: ["async function refuseEdgeIndex(", "/domain/kg/stacks/"] },
  { file: `${KG}/mcp/handlers.ts`, lines: "422-439", tokens: ["function refusedEdgeKeys(", 'block["verdict"] !== "rejected"'] },
  { file: `${KG}/mcp/handlers.ts`, lines: "622", tokens: ["${deps.baseUrl}/stacks"] },
  { file: `${KG}/mcp/handlers.ts`, lines: "302-306", tokens: ["interface ResolvedDependencies {", "readonly fetchImpl: FetchLike"] },
  { file: `${KG}/mcp/handlers.ts`, lines: "287-300", tokens: ["export interface McpDependencies {", "readonly database?: Database"] },
  { file: `${KG}/mcp/lint-kg.ts`, lines: "197-201", tokens: ["lintKgStack(database, checked.stackId)", "JSON.stringify(lint)"] },
  { file: `${KG}/mcp/lint-kg.ts`, lines: "188-207", tokens: ["export async function lintKg("] },
  { file: `${KG}/mcp/accept-finding.ts`, lines: "355-357", tokens: ["async function recomputedReport(", "findingCount: lint.findings.length"] },
  { file: `${KG}/mcp/accept-finding.ts`, lines: "578-579", tokens: ["dependencies.database ?? db", "recomputedReport(database, checked.acceptance.stackId)"] },
  { file: `${KG}/mcp/accept-finding.ts`, lines: "245-260", tokens: ["interface AcceptancePayload {", 'readonly outcome: "accepted" | "refused";'] },
  { file: `${KG}/mcp/accept-finding.ts`, lines: "103-115", tokens: ["const FINDING_NOT_FOUND", "const SUBJECT_AMBIGUOUS", "const MALFORMED_FINDING_ID_PREFIX", 'const UNSUPPORTED_RULE_PREFIX = "unsupported_finding_rule:"'] },
  { file: `${KG}/mcp/accept-finding.ts`, lines: "572-581", tokens: ["export async function acceptFinding("] },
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
      engine: "typescript",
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
