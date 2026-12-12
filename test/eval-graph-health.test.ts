/**
 * Tests for src/eval/graph-health.ts.
 *
 * THE GRAPH'S EDGES ARE THE PROJECTION'S. Every case states the projected edge set explicitly and
 * the judgement is made over it (`evaluateGraphHealthOver`), so a body link that the projection does
 * not carry cannot reach a count. The page bodies are still written, because they are what the
 * corpus is and because several cases pin that a body link the projection omits changes nothing.
 *
 * The file runs in FILE mode (`./fixtures/file-mode.js` blanks every database variable), which is
 * what lets the last case assert the consequence of the flip: a run with no projection reports the
 * graph as not measurable, and never derives one from the bodies it can plainly read.
 */

import "./fixtures/file-mode.js";
import { evaluateGraphHealth, evaluateGraphHealthOver } from "../packages/wiki/src/eval/graph-health.js";
import type { GraphHealthResult } from "../packages/wiki/src/eval/types.js";
import { collectViewerPages } from "../packages/wiki/src/viewer/collect.js";
import { useLintTempRoot } from "./fixtures/lint-temp-root.js";

function fm(title: string, extra = ""): string {
  return `---
title: ${title}
sources: []
summary: A page about ${title}.
createdAt: 2026-01-01
updatedAt: 2026-01-01${extra}
---

`;
}

/** One projected edge, in the spelling `wiki.page_links` stores. */
interface SuppliedEdge {
  fromPageId: string;
  toPageId: string;
}

/** Build one projected edge from two page ids. */
function edge(from: string, to: string): SuppliedEdge {
  return { fromPageId: from, toPageId: to };
}

/** Read the corpus from disk, then judge it over the projected edges a case supplies. */
async function healthOf(dir: string, edges: SuppliedEdge[]): Promise<GraphHealthResult | null> {
  return evaluateGraphHealthOver(await collectViewerPages(dir), edges);
}

describe("evaluateGraphHealth", () => {
  const env = useLintTempRoot("eval-gh");

  it("returns null when no pages exist", async () => {
    expect(await healthOf(env.dir, [])).toBeNull();
    expect(await evaluateGraphHealth(env.dir)).toBeNull();
  });

  it("counts a single isolated page as unreferenced", async () => {
    await env.writeConcept("lonely", fm("Lonely") + "No links.\n");
    const result = await healthOf(env.dir, []);
    expect(result).not.toBeNull();
    expect(result!.pageCount).toBe(1);
    expect(result!.unreferencedCount).toBe(1);
    expect(result!.unreferencedPages).toContain("concepts/lonely");
    expect(result!.componentCount).toBe(1);
    expect(result!.avgIndegree).toBe(0);
    expect(result!.danglingCount).toBe(0);
  });

  it("detects a bidirectional link correctly", async () => {
    await env.writeConcept("a", fm("A") + "Links to B. [[B]]\n");
    await env.writeConcept("b", fm("B") + "Links to A. [[A]]\n");
    const result = await healthOf(env.dir, [edge("concepts/a", "concepts/b"), edge("concepts/b", "concepts/a")]);
    expect(result!.pageCount).toBe(2);
    expect(result!.unreferencedCount).toBe(0);
    expect(result!.componentCount).toBe(1);
    expect(result!.avgIndegree).toBe(1);
  });

  it("identifies hub pages by total degree", async () => {
    await env.writeConcept("hub", fm("Hub") + "\n");
    await env.writeConcept("a", fm("A") + "Links to hub. [[Hub]]\n");
    await env.writeConcept("b", fm("B") + "Links to hub. [[Hub]]\n");
    const result = await healthOf(env.dir, [edge("concepts/a", "concepts/hub"), edge("concepts/b", "concepts/hub")]);
    // hub has indegree=2, outdegree=0 → totalDegree=2
    expect(result!.hubPages.length).toBeGreaterThan(0);
    expect(result!.hubPages[0].id).toBe("concepts/hub");
    expect(result!.hubPages[0].indegree).toBe(2);
    expect(result!.hubPages[0].outdegree).toBe(0);
    expect(result!.hubPages[0].totalDegree).toBe(2);
  });

  it("counts multiple connected components", async () => {
    await env.writeConcept("a", fm("A") + "[[B]]\n");
    await env.writeConcept("b", fm("B") + "[[A]]\n");
    await env.writeConcept("c", fm("C") + "[[D]]\n");
    await env.writeConcept("d", fm("D") + "[[C]]\n");
    const result = await healthOf(env.dir, [
      edge("concepts/a", "concepts/b"),
      edge("concepts/b", "concepts/a"),
      edge("concepts/c", "concepts/d"),
      edge("concepts/d", "concepts/c"),
    ]);
    expect(result!.pageCount).toBe(4);
    expect(result!.componentCount).toBe(2);
  });

  it("counts dangling wikilink targets", async () => {
    await env.writeConcept("real", fm("Real") + "Links to [[Ghost]].\n");
    const result = await healthOf(env.dir, [edge("concepts/real", "concepts/ghost")]);
    expect(result!.danglingCount).toBeGreaterThanOrEqual(1);
    expect(result!.topDangling.length).toBeGreaterThan(0);
    expect(result!.topDangling[0].title).toBe("ghost");
    expect(result!.topDangling[0].id).toBe("concepts/ghost");
  });

  it("does not count dangling links in avgIndegree", async () => {
    // A → B(ghost). avgIndegree should be 0 because ghost links don't count.
    await env.writeConcept("a", fm("A") + "Links to [[Ghost]].\n");
    const result = await healthOf(env.dir, [edge("concepts/a", "concepts/ghost")]);
    expect(result!.avgIndegree).toBe(0);
  });

  it("ties-break hub pages by slug", async () => {
    await env.writeConcept("alpha", fm("Alpha") + "[[Gamma]]\n");
    await env.writeConcept("beta", fm("Beta") + "[[Gamma]]\n");
    await env.writeConcept("gamma", fm("Gamma") + "\n");
    const result = await healthOf(env.dir, [edge("concepts/alpha", "concepts/gamma"), edge("concepts/beta", "concepts/gamma")]);
    // gamma has indegree 2. alpha and beta have indegree 0, outdegree 1.
    // Tie-break between alpha and beta → slug order (alpha < beta)
    const ids = result!.hubPages.map((h) => h.id);
    const alphaIdx = ids.indexOf("concepts/alpha");
    const betaIdx = ids.indexOf("concepts/beta");
    expect(alphaIdx).toBeGreaterThanOrEqual(0);
    expect(betaIdx).toBeGreaterThanOrEqual(0);
    expect(alphaIdx).toBeLessThan(betaIdx);
  });

  it("uses namespaced ids so a live page and a dangling target do not collide", async () => {
    await env.writeConcept("shared", fm("Concept Shared") + "[[Other]]\n");
    await env.writeConcept("other", fm("Other") + "\n");
    await env.writeConcept("p", fm("P") + "[[missing-a|TODO]]\n[[missing-b|TODO]]\n");
    const result = await healthOf(env.dir, [
      edge("concepts/shared", "concepts/other"),
      edge("concepts/p", "concepts/missing-a"),
      edge("concepts/p", "concepts/missing-b"),
    ]);
    expect(result!.pageCount).toBe(3);
    const hubIds = result!.hubPages.map((h) => h.id);
    expect(hubIds).toContain("concepts/shared");
    expect(result!.danglingCount).toBe(2);
    const ghostIds = new Set(result!.topDangling.map((d) => d.id));
    expect(ghostIds.size).toBe(2);
  });

  it("counts nothing a body claims and the projection does not carry", async () => {
    await env.writeConcept("a", fm("A") + "[[B]] [[Ghost]]\n");
    await env.writeConcept("b", fm("B") + "[[A]]\n");
    const result = await healthOf(env.dir, []);
    expect(result!.danglingCount).toBe(0);
    expect(result!.avgIndegree).toBe(0);
    expect(result!.unreferencedCount).toBe(2);
    expect(result!.componentCount).toBe(2);
  });
});

describe("evaluateGraphHealth — no projection configured (S15)", () => {
  const env = useLintTempRoot("eval-gh-no-projection");

  it("reports the graph as not measurable instead of reading the bodies", async () => {
    await env.writeConcept("a", fm("A") + "Links to [[B]].\n");
    await env.writeConcept("b", fm("B") + "Nothing.\n");
    expect(await evaluateGraphHealth(env.dir)).toBeNull();
  });
});
