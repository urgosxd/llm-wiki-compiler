/**
 * Tests for src/eval/health.ts — lint-score aggregation.
 * Verifies weight map, per-rule deductions, and clamping.
 */

import "./fixtures/file-mode.js";
import { evaluateHealth } from "../packages/wiki/src/eval/health.js";
import { seedPendingCandidate } from "./fixtures/candidate-queue.js";
import { useLintTempRoot } from "./fixtures/lint-temp-root.js";

/** A concept page with complete frontmatter and enough body to pass the length rules. */
function page(title: string, body: string): string {
  return `---\ntitle: ${title}\nsources: []\nsummary: A concept.\ncreatedAt: 2024-01-01\nupdatedAt: 2024-01-01\n---\n\n${body}\n`;
}

describe("evaluateHealth", () => {
  const env = useLintTempRoot("eval-health");

  it("scores 100 for a clean wiki with no pages", async () => {
    const result = await evaluateHealth(env.dir);
    expect(result.score).toBe(100);
    expect(result.maxScore).toBe(100);
    expect(result.rules.every((r) => r.count === 0)).toBe(true);
  });

  it("deducts 4 points per broken-citation (error rule)", async () => {
    // Page body cites a non-existent source → broken-citation
    await env.writeConcept(
      "alpha",
      `---\ntitle: Alpha\nsources: []\nsummary: A concept.\ncreatedAt: 2024-01-01\nupdatedAt: 2024-01-01\n---\n\nThis is a substantive claim about the topic with enough text to pass empty-page checks.^[missing-source.md]\n`,
    );

    const result = await evaluateHealth(env.dir);
    const brokenCitationRule = result.rules.find(
      (r) => r.rule === "broken-citation",
    );
    expect(brokenCitationRule?.count).toBe(1);
    expect(brokenCitationRule?.deduction).toBe(4);
    expect(result.score).toBe(96);
  });

  it("deducts 2 points per contradicted-page", async () => {
    await env.writeConcept(
      "beta",
      `---\ntitle: Beta\nsources: []\nsummary: A concept.\ncontradictedBy:\n  - slug: other\ncreatedAt: 2024-01-01\nupdatedAt: 2024-01-01\n---\n\nThis page has enough body content to avoid the empty-page rule threshold check.\n`,
    );

    const result = await evaluateHealth(env.dir);
    const contradictedRule = result.rules.find(
      (r) => r.rule === "contradicted-page",
    );
    expect(contradictedRule?.count).toBe(1);
    expect(contradictedRule?.deduction).toBe(2);
    expect(result.score).toBe(98);
  });

  it("deducts 1 point per warning (orphaned page)", async () => {
    await env.writeConcept(
      "gamma",
      `---\ntitle: Gamma\nsources: []\nsummary: A concept.\norphaned: true\ncreatedAt: 2024-01-01\nupdatedAt: 2024-01-01\n---\n\nThis page has enough body content to avoid the empty-page rule threshold.\n`,
    );

    const result = await evaluateHealth(env.dir);
    const orphanedRule = result.rules.find((r) => r.rule === "orphaned-page");
    expect(orphanedRule?.count).toBe(1);
    expect(orphanedRule?.deduction).toBe(1);
    expect(result.score).toBe(99);
  });

  it("deducts 4 points per broken-wikilink (error rule)", async () => {
    await env.writeConcept(
      "linker",
      `---\ntitle: Linker\nsources: []\nsummary: A concept.\ncreatedAt: 2024-01-01\nupdatedAt: 2024-01-01\n---\n\nThis page references [[Nonexistent Page]] which does not exist.\n`,
    );

    const result = await evaluateHealth(env.dir);
    const wikilinkRule = result.rules.find((r) => r.rule === "broken-wikilink");
    expect(wikilinkRule?.count).toBe(1);
    expect(wikilinkRule?.deduction).toBe(4);
    expect(result.score).toBe(96);
  });

  it("clamps score to 0 with many violations", async () => {
    // Create 30 broken citation pages → 30 × -4 = -120, clamps to 0
    await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        env.writeConcept(
          `page-${i}`,
          `---\ntitle: Page ${i}\nsources: []\nsummary: A concept.\ncreatedAt: 2024-01-01\nupdatedAt: 2024-01-01\n---\n\nSome claim.^[ghost.md]\n`,
        ),
      ),
    );

    const result = await evaluateHealth(env.dir);
    expect(result.score).toBe(0);
  });

  it("surfaces pending-review count without penalising health score", async () => {
    await seedPendingCandidate(env.dir, {
      title: "Pending Concept",
      slug: "pending-concept",
      summary: "Pending.",
      sources: [],
      body: "pending body",
      reviewMode: "policy",
      heldReasons: [{ code: "low-confidence" }],
    });

    const result = await evaluateHealth(env.dir);
    expect(result.pendingReviews).toBe(1);
    expect(result.score).toBe(100);
  });
});

/**
 * The two maintenance rules are OBSERVATIONS, not page-quality defects: severity `info`, and
 * their purpose is to be counted in the lint health report (`lint().health`), not to score a
 * page. Registering them moved every eval score of a corpus carrying one, because the score
 * charges a point to every non-error finding — a delta this feature caused, closed here by
 * excluding the two rule ids by name. Every existing score must be exactly what it was before
 * these rules existed (odd/tasks/wiki-maintenance-checks.md L14).
 */
describe("evaluateHealth over maintenance observations", () => {
  const env = useLintTempRoot("eval-health-observations");

  it("scores a page whose only finding is an orphan concept at 100", async () => {
    await env.writeConcept(
      "loner",
      page("Loner Concept", "This page has enough body to avoid the empty-page threshold."),
    );

    const result = await evaluateHealth(env.dir);
    // The observation is still REPORTED — it is a finding of the run, not a silent page — and
    // only its price is zero.
    const orphan = result.rules.find((r) => r.rule === "orphan-concept");
    expect(orphan?.count).toBe(1);
    expect(orphan?.deduction).toBe(0);
    expect(result.score).toBe(100);
  });

  it("scores a corpus whose only findings are orphan concepts and missing links at 100", async () => {
    await env.writeConcept(
      "alpha-subject",
      page("Alpha Subject", "This page discusses Beta Subject at length and never links it."),
    );
    await env.writeConcept(
      "beta-subject",
      page("Beta Subject", "This page discusses Alpha Subject at length and never links it."),
    );

    const result = await evaluateHealth(env.dir);
    // The deduction list for this corpus contains no maintenance rule: every entry that is one
    // costs nothing, and no non-error rule was re-weighted to make that true.
    const observations = result.rules
      .filter((r) => r.rule === "orphan-concept" || r.rule === "missing-link")
      .map((r) => `${r.rule} count=${r.count} deduction=${r.deduction}`)
      .sort();
    expect(observations).toEqual([
      "missing-link count=2 deduction=0",
      "orphan-concept count=2 deduction=0",
    ]);
    expect(result.score).toBe(100);
  });
});
