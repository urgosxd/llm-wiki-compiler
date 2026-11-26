/**
 * @file packages/llmwiki-kg/ts/src/mcp/flow-surface-contradictions.test.ts
 * @description S5: the flow declaration stops saying the contradiction cases are unreachable.
 *
 * ## What the old declaration said, and why it was a defect
 *
 * `contradiction_cases` was declared `reachableToday: false` with BOTH transports `absent`, on the
 * grounds that the persisted rows had "no route and no tool". That was true when it was written and
 * became a lie the moment the reader landed: a register that keeps asserting absence after the
 * transport exists tells every consumer the surface is missing. So this case pins PRESENCE — the
 * route, the tool, and that the tool it names is really a registry entry — rather than pinning the
 * absence it used to.
 */
import { describe, expect, it } from "vitest";

import { KG_FLOW_SURFACE } from "./flow-surface.js";
import type { FlowDeclaration } from "./flow-surface.js";
import { MCP_TOOLS } from "./tools.js";

/** The operation under test, which is the flow id the spec names. */
const OPERATION = "contradiction_cases";

/** The one declaration this dimension makes for {@link OPERATION}. */
function declarationOf(): FlowDeclaration {
  const found = KG_FLOW_SURFACE.ops.filter((op) => op.id === OPERATION);
  const [first] = found;
  if (first === undefined || found.length !== 1) {
    throw new Error(`${OPERATION} is declared ${String(found.length)} times, expected once`);
  }
  return first;
}

describe("the contradiction surface is declared reachable, not absent", () => {
  it("names both routes and the tool that serve it", () => {
    const op = declarationOf();
    // The HIGH tier the operation always carried is unchanged: this unit made it reachable.
    expect(op.tier).toBe("HIGH");
    expect(op.reachableToday).toBe(true);
    // TWO routes, because the operation has two directions: the reader and the resolver. A
    // declaration naming only the read half would leave the write reachable over MCP alone.
    expect(op.http).toEqual({
      kind: "present",
      routes: [
        { method: "GET", path: "/stacks/:stackId/contradictions" },
        { method: "POST", path: "/stacks/:stackId/contradictions/:findingId/resolve" },
      ],
    });
    expect(op.mcp).toEqual({ kind: "present", tool: "list_contradictions" });
    // A declaration naming a tool nobody registered is the same lie in a new shape.
    expect(MCP_TOOLS.map((tool) => tool.name)).toContain("list_contradictions");
    // The resolver is a registry name too, and it has no operation of its own to sit in: the flow's
    // MCP field is singular, so it lives in `outOfFlow` with a reason saying which operation it
    // belongs to. Asserted HERE so the pair cannot drift apart silently.
    expect(MCP_TOOLS.map((tool) => tool.name)).toContain("resolve_contradiction");
    expect(KG_FLOW_SURFACE.outOfFlow.map((entry) => entry.tool)).toContain("resolve_contradiction");
    expect(op.evidence).toContain("contradictions.ts");
    expect(op.evidence).toContain("resolve-contradiction.ts");
  });
});
