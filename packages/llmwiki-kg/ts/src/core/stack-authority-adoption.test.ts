/**
 * @file packages/llmwiki-kg/ts/src/core/stack-authority-adoption.test.ts
 * @description Source gate for the KG stack authority: `resolveStack` in
 * `core/stack_resolver.ts` has exactly one non-test call site, inside the entry
 * point, and the resolution path reads no environment variable.
 *
 * ## The deliberate limitation of this gate, recorded so it is not over-read
 *
 * `ADOPTERS` is the twelve files that were adopted onto the entry point, so this
 * gate proves that those twelve no longer reach the resolver directly. It cannot
 * see a NEW file that starts calling `resolveStack` on its own: that file is
 * caught only once someone adds it to the list. The invariant is one door, and
 * this list is that invariant's record — an omission is a hole in the record,
 * never a green result that the door holds everywhere. For the rest of the tree
 * the check is the grep a reviewer runs: `resolveStack` over
 * `packages/llmwiki-kg/ts/src`, non-test, which must show only the definition,
 * the entry point's delegation and the unrelated local resolver at
 * `routes/backfeed/stack.ts`.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../", import.meta.url));
const ADOPTERS = [
  "core/graph_read.ts",
  "core/stack_graph.ts",
  "routes/stack_graph.ts",
  "routes/aks/context.ts",
  "routes/aks/export.ts",
  "routes/synthesize/backfill.ts",
  "routes/synthesize/one-entity.ts",
  "routes/pages/all-pages.ts",
  "routes/pages/one-page.ts",
  "mcp/graph-health.ts",
  "mcp/lint-kg.ts",
  "mcp/list-findings.ts",
];

describe("core resolveStack has one door", () => {
  it("is called only from the entry point", () => {
    const direct = ADOPTERS.filter((f) => /\bresolveStack\(/.test(readFileSync(SRC + f, "utf8")));
    expect(direct).toEqual([]);
  });

  it("reads no environment variable on the resolution path", () => {
    for (const f of ["core/stack-authority.ts", "core/stack_resolver.ts"]) {
      expect(readFileSync(SRC + f, "utf8")).not.toMatch(/process\.env|AKS_STACK_ID/);
    }
  });
});
