/**
 * @file packages/llmwiki-kg/ts/src/core/rdf/differential.test.ts
 * @description The migration's evidence: both A9 implementations run over one corpus and their
 * findings compared node by node, before the TypeScript one is deleted.
 *
 * ## Why this file exists and why it is expected to be deleted
 *
 * A code review cannot tell whether a shapes engine agrees with a hand-written rule — the two are
 * different implementations, and the failure the repository has already paid for twice is two
 * validators that disagree while every test is green. So the comparison is executed instead of
 * argued (Manager ruling, L5). It is evidence with a lifetime: T4b deletes it in the commit that
 * deletes the TypeScript A9, because keeping both implementations forever is S2's defect.
 *
 * ## Why the comparison is on the rendered finding, and not on a count
 *
 * A count agrees whenever both sides are wrong together — equally plausible here, since one side
 * could miss a row and the other could report the same number of unrelated ones. Every finding is
 * therefore reduced to the six fields a consumer can see (`rule`, `class`, `subject`, `message`,
 * `severity`, `tier`) and the two LISTS are compared as lists: order included, because the report's
 * order is part of what a consumer reads. `engine` is deliberately excluded — it is the one field
 * the migration is allowed to change, and the point of the comparison is that nothing else moved.
 *
 * ## Why the corpus assertions come first
 *
 * Two empty lists are equal. A differential that reports agreement over a Stack nothing judged is
 * evidence of nothing, so the corpus' own answers are pinned before the comparison: the three pairs
 * the declaration forbids, the free-form rows nobody judges (S4), the subtype pair the closure must
 * admit, and the superseded row that must still be read (L2).
 */
import { describe, expect, it } from "vitest";

import type { KgFinding } from "../lint/findings.js";
import { detectRelationshipConsistency } from "../lint/relationship-consistency.js";
import type { KgAxisFixture } from "../../testing/kg-axis-suite.js";
import { withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import {
  CORPUS_EDGES,
  CORPUS_ENTITIES,
  CORPUS_ONTOLOGY,
  DECLARED_UNUSED_TYPE,
  FREE_FORM_RELATIONSHIP_TYPE,
  FREE_FORM_TYPE,
  SUPERSEDED_AT,
  VIOLATING_EDGES,
  seedDifferentialCorpus,
} from "./differential-corpus.js";
import { validateRelationshipsWithShapes } from "./validate.js";

/** The six fields both implementations must agree on: everything a consumer can see but `engine`. */
interface Comparable {
  readonly rule: string;
  readonly class: string;
  readonly subject: string;
  readonly message: string;
  readonly severity: string;
  readonly tier: string;
}

/**
 * Reduce a finding to the fields the two implementations must share.
 *
 * `engine` and `assumption` are excluded on purpose: naming the substrate is the migration itself,
 * and an assumption two engines disagree about would be a finding-shaped problem this comparison
 * cannot settle.
 *
 * @param finding - A finding from either implementation.
 * @returns The comparable projection of it.
 */
function comparable(finding: KgFinding): Comparable {
  return {
    rule: finding.rule,
    class: finding.class,
    subject: finding.subject,
    message: finding.message,
    severity: finding.severity,
    tier: finding.tier,
  };
}

/**
 * Run both implementations over one Stack and answer both lists in comparable form.
 *
 * @param fixture - The fixture whose Stack was seeded with the corpus.
 * @returns The TypeScript rule's findings and the shapes engine's, both reduced for comparison.
 */
async function bothAnswers(
  fixture: KgAxisFixture,
): Promise<{ readonly typed: readonly Comparable[]; readonly shaped: readonly Comparable[] }> {
  const typed = await detectRelationshipConsistency(fixture.db, fixture.stackId);
  const shaped = await validateRelationshipsWithShapes(fixture.db, fixture.stackId);
  return { typed: typed.map(comparable), shaped: shaped.findings.map(comparable) };
}

/** Render one comparable finding on a single line, so the diff of two lists is readable. */
function render(value: Comparable): string {
  return `${value.rule} | ${value.class} | ${value.subject} | ${value.severity} | ${value.tier} | ${value.message}`;
}

describe("the differential corpus covers the cases the rule must answer", () => {
  it("names what every edge proves, and every endpoint it names exists", () => {
    // Named, not implied: a corpus that lost a case would keep the differential green while it
    // stopped comparing the thing the case was stored for.
    expect(CORPUS_EDGES.every((edge) => edge.proves.length > 0)).toBe(true);
    expect(VIOLATING_EDGES.length).toBe(3);
    const names = new Set(CORPUS_ENTITIES.map((row) => row.name));
    for (const edge of CORPUS_EDGES) {
      expect([edge.from, edge.to].every((name) => names.has(name))).toBe(true);
    }
  });

  it("carries the three cases a corpus can lose without failing anything else", () => {
    // S4's silence: a type the declaration names and no row uses, so "declared and unused" stays
    // distinguishable from "never declared".
    expect(CORPUS_ONTOLOGY.entityTypes).toContain(DECLARED_UNUSED_TYPE);
    expect(CORPUS_ENTITIES.some((row) => row.type === DECLARED_UNUSED_TYPE)).toBe(false);
    // L2: exactly one row is stale, and a projection that dropped it would answer like a projection
    // that never stored it.
    expect(CORPUS_EDGES.filter((edge) => edge.supersededAt === SUPERSEDED_AT).length).toBe(1);
    // S4 again, from the relationship side: one stored type the declaration does not name.
    expect(CORPUS_EDGES.some((edge) => edge.type === FREE_FORM_RELATIONSHIP_TYPE)).toBe(true);
    expect(CORPUS_ENTITIES.some((row) => row.type === FREE_FORM_TYPE)).toBe(true);
  });
});

describe("S2 — both implementations agree over one corpus, node by node", () => {
  it("produces the same findings, node by node, in the same order", async () => {
    await withKgAxisFixture("rdf-differential", async (fixture) => {
      await seedDifferentialCorpus(fixture);
      const { typed, shaped } = await bothAnswers(fixture);

      // Neither side may be silent: three stored pairs are forbidden by the declaration above.
      expect(typed.length).toBe(VIOLATING_EDGES.length);
      expect(shaped.length).toBe(VIOLATING_EDGES.length);
      expect(typed.map(render)).toEqual(shaped.map(render));
    });
  });
});

describe("S2 — both implementations agree on the cases whose answer is silence", () => {
  it("reports nothing for a permitted pair and nothing for an undeclared type", async () => {
    await withKgAxisFixture("rdf-differential-silence", async (fixture) => {
      await fixture.ontology({
        entityTypes: ["COMPANY", "PERSON"],
        relationshipTypes: ["EMPLOYS"],
        relationships: [{ type: "EMPLOYS", domains: ["COMPANY"], ranges: ["PERSON"] }],
      });
      const entityIds = await fixture.entities([
        { name: "Acme", type: "COMPANY" },
        { name: "Ada", type: "PERSON" },
        { name: "Mystery", type: FREE_FORM_TYPE },
      ]);
      await fixture.relationships(entityIds, [
        ["EMPLOYS", 0, 1],
        [FREE_FORM_RELATIONSHIP_TYPE, 2, 1],
      ]);
      const typed = await detectRelationshipConsistency(fixture.db, fixture.stackId);
      const shaped = await validateRelationshipsWithShapes(fixture.db, fixture.stackId);

      expect(typed).toEqual([]);
      expect(shaped.findings).toEqual([]);
      // Silence on both sides is only meaningful if the engine actually ran: the shapes it judged
      // against exist, and its report conforms rather than being absent.
      expect(shaped.shapes.length).toBeGreaterThan(0);
      expect(shaped.conforms).toBe(true);
    });
  });
});

describe("S2 — both implementations agree that an undeclared Stack has nothing to violate", () => {
  it("reports nothing on either side, and generates no shape at all", async () => {
    await withKgAxisFixture("rdf-differential-undeclared", async (fixture) => {
      const entityIds = await fixture.entities([
        { name: "Ada", type: "PERSON" },
        { name: "Ledger", type: "SYSTEM" },
      ]);
      await fixture.relationships(entityIds, [["REQUIRES", 0, 1]]);
      const typed = await detectRelationshipConsistency(fixture.db, fixture.stackId);
      const shaped = await validateRelationshipsWithShapes(fixture.db, fixture.stackId);

      expect(typed).toEqual([]);
      expect(shaped.findings).toEqual([]);
      expect(shaped.shapes).toEqual([]);
    });
  });
});
