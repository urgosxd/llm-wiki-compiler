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
 * routes, the TOOLS, and that every tool it names is really a registry entry — rather than pinning
 * the absence it used to.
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
  it("names both routes and both tools that serve it", () => {
    const op = declarationOf();
    // The HIGH tier the operation always carried is unchanged: T4/T5 made it reachable.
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
    // TWO tools for the same two directions. The field is PLURAL because one operation really is
    // served by two registry entries, and the singular one it used to be forced the resolver out
    // of the flow it belongs to and into a list of tools named "out of flow".
    expect(op.mcp).toEqual({
      kind: "present",
      tools: ["list_contradictions", "resolve_contradiction"],
    });
    // A declaration naming a tool nobody registered is the same lie in a new shape, and the plural
    // field must not weaken that: BOTH names are registry entries.
    expect(MCP_TOOLS.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["list_contradictions", "resolve_contradiction"]),
    );
    // The resolver USED to be listed here, with a reason that said it was NOT outside the flow.
    // That entry is gone: it is the write half of this operation, declared on the operation.
    expect(KG_FLOW_SURFACE.outOfFlow.map((entry) => entry.tool)).not.toContain("resolve_contradiction");
    expect(op.evidence).toContain("contradictions.ts");
    expect(op.evidence).toContain("resolve-contradiction.ts");
  });
});
