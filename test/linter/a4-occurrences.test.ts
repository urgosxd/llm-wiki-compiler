/**
 * @file test/linter/a4-occurrences.test.ts
 * @description A4 counts OCCURRENCES, not distinct targets (S3 A4, S5 of
 * `odd/tasks/wiki-health-lint.md`, T6): one page carrying the SAME dangling target twice
 * is two unresolved links, over a population that counts both of them.
 *
 * WHY THIS PIN EXISTS AT ALL. Every existing A4 case uses a page whose dangling targets
 * are all different, so a per-target dedupe - `new Set(items.map(target))`, or a numerator
 * built from distinct targets instead of from the rule's findings - would pass the whole
 * suite while under-reporting a page that links the same missing page on two lines. That
 * is the one shape a link-graph almost always produces: the same missing target cited
 * twice. Dedupe by target is exactly the change this file forbids.
 *
 * WHY TWO ASSERTIONS AND NOT ONE. `count` alone could be right while the items were
 * collapsed, and items alone could be right while the count came from a distinct-target
 * set. The case therefore asserts the count, the item count, and that the two items name
 * the same target at two different LINES - so a fix that merged them into one item with a
 * "2 times" detail fails here too.
 *
 * WHY IT IS BISECTED. An axis that only ever reports is as useless as one that never
 * reports, so the same page shape with both occurrences resolving must give `0` over the
 * same population of 3. `0` of 3 is a measurement; `0` of 0 is not.
 */
import "../fixtures/file-mode.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { lint } from "../../packages/wiki/src/linter/index.js";
import type { LintSummary } from "../../packages/wiki/src/linter/types.js";
import type { HealthAxisReportV1 } from "../../packages/wiki/src/linter/health.js";
import { tempRootTracker } from "../temp-roots.js";

const tracker = tempRootTracker();
afterEach(() => tracker.cleanup());

/** A concept page body long enough to clear the empty-page rule, one link per line. */
function bodyFor(slug: string, links: readonly string[]): string {
  const written = links.map((target, index) => `Line ${index + 1} cites [[${target}]].`).join("\n");
  return `---\ntitle: ${slug}\nsummary: A page.\n---\n\n# ${slug}\n\n` +
    `A body long enough to clear the empty-page check.\n\n${written}\n`;
}

/**
 * A project root holding `alpha` with the given links, plus a page per extra slug.
 *
 * @param links - The wikilink targets `alpha`'s body carries, in order.
 * @param others - Slugs that exist as pages, so a link to them resolves.
 * @returns The root `lint()` is called with.
 */
async function wiki(links: readonly string[], others: readonly string[]): Promise<string> {
  const root = await tracker.create("a4-occurrences-");
  const concepts = path.join(root, "wiki", "concepts");
  await mkdir(concepts, { recursive: true });
  await writeFile(path.join(concepts, "alpha.md"), bodyFor("alpha", links), "utf8");
  for (const slug of others) {
    await writeFile(path.join(concepts, `${slug}.md`), bodyFor(slug, []), "utf8");
  }
  return root;
}

/**
 * The A4 axis of one lint run.
 *
 * @param summary - What `lint()` returned.
 * @returns A4's single report entry.
 */
function a4Of(summary: LintSummary): HealthAxisReportV1 {
  const health = summary.health;
  if (health === undefined) throw new Error("lint() returned no health block");
  const axis = health.axes.find((entry) => entry.axis === "A4-broken-wikilink");
  if (axis === undefined) throw new Error("the report dropped A4");
  return axis;
}

describe("A4 counts every unresolved occurrence, not every distinct target", () => {
  it("reports the same dangling target twice as two links, over the population of both", async () => {
    const root = await wiki(["Ghost Page", "Ghost Page", "Beta"], ["beta"]);

    const a4 = a4Of(await lint(root));

    // THREE links examined in concept pages, TWO of them the same unresolved target.
    // A per-target dedupe answers 1 here, which is the whole point of this case.
    expect({ state: a4.state, count: a4.count, population: a4.population })
      .toEqual({ state: "measured", count: 2, population: 3 });
    expect(a4.items).toHaveLength(2);
    // Both items name the same target, verbatim, and neither is a merged summary of it.
    for (const item of a4.items) {
      expect(item.id).toBe("concepts/alpha");
      expect(item.detail).toContain('"Ghost Page"');
    }
    // Two OCCURRENCES, told apart by the line each one sits on: alpha.md:10 and alpha.md:11.
    expect(a4.items[0]?.detail).not.toBe(a4.items[1]?.detail);
    expect(a4.items[0]?.detail).toContain(":10");
    expect(a4.items[1]?.detail).toContain(":11");
  });

  it("reports a clean zero over the same three links when both occurrences resolve", async () => {
    const root = await wiki(["Beta", "Beta", "Gamma"], ["beta", "gamma"]);

    const a4 = a4Of(await lint(root));

    // The same page shape, the same denominator, and both repeats now resolve.
    expect({ state: a4.state, count: a4.count, population: a4.population })
      .toEqual({ state: "measured", count: 0, population: 3 });
    expect(a4.items).toEqual([]);
  });
});
