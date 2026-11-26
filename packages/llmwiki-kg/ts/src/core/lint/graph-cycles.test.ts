/**
 * @file packages/llmwiki-kg/ts/src/core/lint/graph-cycles.test.ts
 * @description The threat `kg.relationship-cycle` declares, read off the detector over the rows a
 * Stack actually stores.
 *
 * ## Why this reads real rows through `detectGraphCycles` and not `cycleFinding` directly
 *
 * The tier decides whether an ingest refuses. A case that built the finding by calling the literal's
 * constructor could assert the field and prove nothing about the path that ships: the question is
 * what the DETECTOR answers from a declaration plus the edges that close a cycle, so the case stores
 * those rows and reads what `lintKgStack` reads.
 *
 * ## Why the finding's existence is asserted before its threat
 *
 * A detector that answered `[]` would satisfy a bare `threat` assertion on an empty list, and the
 * silence would look like a pass. Asserting one finding of this rule first keeps the tier assertion
 * about a finding that exists.
 */
import { describe, expect, it } from "vitest";

import { lintVerdict } from "@repo/foundation";
import {
  SERVICE_ROWS,
  serviceCycle,
  withKgAxisFixture,
} from "../../testing/kg-axis-suite.js";
import { KG_RELATIONSHIP_CYCLE_RULE } from "../rdf/rules.js";
import type { KgFinding } from "./findings.js";
import { detectGraphCycles } from "./graph-cycles.js";

/** The relationship type the declaring Stack calls acyclic; every edge of the case carries it. */
const TYPE = "DEPENDS_ON";

/** The declaration the case stores: one relationship type, and it is declared acyclic. */
const ACYCLIC_ONTOLOGY = {
  entityTypes: ["SERVICE"],
  relationshipTypes: [TYPE],
  acyclicRelationshipTypes: [TYPE],
};

/**
 * Store the case's graph and answer what the detector reads off it: a declaration that calls
 * `DEPENDS_ON` acyclic, the three services, and the edges that close `a→b→c→a`.
 *
 * The rows go through the fixture's own `build`, the one operation that stores a declaration and
 * its rows in the order the foreign keys require, so a case cannot store its edges before the
 * entities they point at. The three cases below differ only in the fixture's name and in what they
 * assert about the answer, so the rows and the read are written once — while every `expect` stays
 * in the case that names it, because a helper that asserted would make all three pass or fail
 * together and prove nothing about the claim each one makes.
 *
 * @param name - The fixture Stack's name; unique per case.
 * @returns The findings `detectGraphCycles` reads off those stored rows.
 */
async function storedServiceCycle(name: string): Promise<readonly KgFinding[]> {
  return await withKgAxisFixture(name, async (fixture) => {
    await fixture.build({
      ontology: ACYCLIC_ONTOLOGY,
      entities: SERVICE_ROWS,
      relationships: serviceCycle(TYPE),
    });
    return await detectGraphCycles(fixture.db, fixture.stackId);
  });
}

describe("detectGraphCycles — the threat the cycle rule declares", () => {
  it("keeps the finding a warning of the deterministic engine, whatever its tier (PRESERVE)", async () => {
    const findings = await storedServiceCycle("a10-threat-high");

    expect(findings).toHaveLength(1);
    expect(findings[0]?.rule).toBe(KG_RELATIONSHIP_CYCLE_RULE);
    // PRESERVE: everything about the finding except the tier is unchanged by the demotion.
    expect(findings[0]?.severity).toBe("warning");
    expect(findings[0]?.class).toBe("relationship");
    expect(findings[0]?.engine).toBe("deterministic");
    expect(findings[0]?.assumption).toBe("closed-world");
  });
});

describe("detectGraphCycles — a tolerant criterion reports and does not refuse (S3, S4)", () => {
  it("classifies a cycle it found over stored rows as MEDIUM", async () => {
    const findings = await storedServiceCycle("a10-threat-medium");

    expect(findings).toHaveLength(1);
    expect(findings[0]?.rule).toBe(KG_RELATIONSHIP_CYCLE_RULE);
    expect(findings[0]?.threat).toBe("MEDIUM");
  });

  it("does not turn a cycle-only finding set into a review verdict", async () => {
    const findings = await storedServiceCycle("a10-verdict-medium");

    // The finding exists, so `proceed` is the verdict over a real cycle and not over silence.
    expect(findings.map((finding) => finding.rule)).toEqual([KG_RELATIONSHIP_CYCLE_RULE]);
    expect(lintVerdict(findings)).toEqual({ decision: "proceed", causes: [] });
  });
});
