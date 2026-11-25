/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.test.ts
 * @description S2 of `odd/tasks/kg-first-high-producer.md`: a red block SAYS that it is red.
 *
 * ## Why the case builds its finding with `cycleFinding` and not with a literal
 *
 * The claim is about the sentence a human acts on, and the sentence is composed by production code
 * out of fields the RULE wrote. A hand-built `KgFinding` would pin the renderer against a shape no
 * rule produces: it could pass while the rule whose finding can refuse an ingest was projecting a
 * field the refusal never received. So the case takes the finding from the rule's own constructor,
 * stamps it through the one derivation the package has (`stampFindingIds`), and folds the verdict
 * through the one producer of a verdict (`lintVerdict`) before the gate sees it. Every boundary
 * crossed between the rule and the sentence is the shipped one.
 *
 * ## Why the fixture lifts the tier instead of using the rule's own
 *
 * `kg.relationship-cycle` declares `MEDIUM` (`odd/tasks/kg-cycle-tier.md`, S3), and only a `HIGH`
 * finding ever reaches this gate, so the shipped finding can no longer produce the sentence these
 * cases read. The fixture therefore lifts that ONE field in {@link blockingFinding}, exactly as
 * `core/lint/graph-cycles-tier.test.ts` does beside the detector, and the first case asserts that
 * the tier is the only field it moved. The remaining case reads the shipped value and requires the
 * gate to admit it, so the demotion is pinned here as well as in the detector's own suites.
 *
 * ## Why the finding's own message, id and rule are asserted BESIDE the tier (S5)
 *
 * The tier is the only thing this unit adds. The id is the resolution token a human submits to
 * `accept_finding`, and `deriveFindingId` hashes `[rule, class, subject, message]` — so a change
 * that reached any of those to make a sentence read better would silently orphan every stored
 * acceptance. Asserting them here, in the same case that asserts the tier, is what keeps "carry the
 * tier" from being satisfied by disturbing the content.
 *
 * ## Why the sentence is pinned against a cause whose tier is NOT the blocking one
 *
 * A detail that named `HIGH` by construction would satisfy a case built only on the cycle rule, so
 * the preserve case below hands the renderer a cause that states `MEDIUM` and requires the sentence
 * to say `MEDIUM`. What is pinned is that the tier in the text is the tier the renderer READ: a
 * constant, or a hardcoded `HIGH`, fails here while every other case still passes.
 */
import { describe, expect, it } from "vitest";

import { lintVerdict } from "@repo/foundation";

import { deriveFindingId, stampFindingIds } from "../../core/lint/finding-id.js";
import { cycleFinding } from "../../core/lint/graph-cycles.js";
import type { KgFinding, KgIdentifiedFinding } from "../../core/lint/findings.js";
import { KG_RELATIONSHIP_CYCLE_RULE } from "../../core/rdf/rules.js";
import {
  IngestBlockedByVerdict,
  refuseUnlessClear,
  verdictRefusalDetail,
} from "./verdict-gate.js";

/** The Stack the finding is stamped for; any canonical id reads the same. */
const STACK_ID = "20efd96a-f6e1-4994-8812-65113f8db4db";

/** The document the refusal names. */
const DOCUMENT_ID = "3f2b1c47-8d55-4a3e-9a10-2c6d4e7f8b90";

/** The relationship type the declaring Stack calls acyclic; the rule's own words name it. */
const TYPE = "DEPENDS_ON";

/** Three entity ids, in the order the edges close the cycle. */
const CYCLE = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
] as const;

/**
 * The one cycle finding `kg.relationship-cycle` emits for the rows above, before it is stamped.
 *
 * @returns The finding content the rule wrote, at the tier the rule declares.
 */
function shippedFinding(): KgFinding {
  return cycleFinding(TYPE, [...CYCLE]);
}

/**
 * The same finding with ONLY its tier lifted: the one variable this fixture moves.
 *
 * The shipped value is read off the constructor rather than written as a constant, so a compensating
 * change in the rule moves this fixture with it instead of hiding behind it.
 *
 * @returns The finding content a refusal can be observed over.
 */
function blockingFinding(): KgFinding {
  return { ...shippedFinding(), threat: "HIGH" };
}

/**
 * The blocking finding, stamped with the id the gate is expected to name.
 *
 * @returns The finding as the gate receives it from `lintKgStack`.
 */
function stampedCycle(): KgIdentifiedFinding {
  const [finding] = stampFindingIds(STACK_ID, [blockingFinding()]);
  if (finding === undefined) throw new Error("the fixture produced no finding to stamp");
  return finding;
}

/**
 * Drive the refusal the gate raises over one finding.
 *
 * @param finding - The finding the verdict is folded over.
 * @returns The refusal the gate threw.
 */
function refusalOf(finding: KgIdentifiedFinding): IngestBlockedByVerdict {
  try {
    refuseUnlessClear({ kind: "evaluated", verdict: lintVerdict([finding]) }, STACK_ID, DOCUMENT_ID);
  } catch (error) {
    if (error instanceof IngestBlockedByVerdict) return error;
    throw error;
  }
  throw new Error("the gate admitted a HIGH finding, so the fixture refused nothing");
}

describe("the refusal cause — a HIGH block states its tier (S2)", () => {
  it("lifts the tier and nothing else, so the sentence is still about this rule's finding", () => {
    const shipped = shippedFinding();
    const blocking = blockingFinding();

    // The fixture's own precondition, asserted instead of assumed: ONE field differs, and the
    // shipped value it differs from is the rule's declared `MEDIUM`.
    expect(shipped.threat).toBe("MEDIUM");
    const differing = (Object.keys(shipped) as (keyof KgFinding)[]).filter(
      (key) => shipped[key] !== blocking[key],
    );
    expect(differing).toEqual(["threat"]);
    expect(blocking.rule).toBe(KG_RELATIONSHIP_CYCLE_RULE);
  });

  it("carries the tier beside the fields a caller acts on, and disturbs none of them", () => {
    const finding = stampedCycle();
    const cause = refusalOf(finding).causes[0];

    // What S2 adds.
    expect(cause?.threat).toBe("HIGH");
    // What S5 forbids moving: the token a human submits, the rule a reader filters on, the row a
    // human edits, and the sentence the rule wrote.
    expect(cause).toEqual({
      findingId: finding.id,
      rule: KG_RELATIONSHIP_CYCLE_RULE,
      subject: finding.subject,
      message: finding.message,
      threat: "HIGH",
    });
    // The token is still derived from the finding's own content, unchanged by this unit — and by
    // the lifted tier, because `threat` is not one of the fields the derivation hashes.
    expect(finding.id).toBe(deriveFindingId(STACK_ID, blockingFinding(), 0));
    expect(finding.id).toBe(deriveFindingId(STACK_ID, shippedFinding(), 0));
    expect(finding.id.startsWith("kgf:")).toBe(true);
  });

  it("names the tier in the sentence the refusal reports, and leaves the token intact", () => {
    const finding = stampedCycle();
    const detail = refusalOf(finding).message;

    // The whole segment a human reads, spelled out: the id, the rule, the tier, the subject and
    // the rule's own sentence. A detail that dropped the tier would fail here.
    expect(detail).toContain(
      `${finding.id} (${KG_RELATIONSHIP_CYCLE_RULE}, HIGH threat, subject ` +
        `"${finding.subject}"): ${finding.message}`,
    );
    // The refusal still says what it did and what ends it, so the tier is added rather than
    // swapped in for the actionable half.
    expect(detail).toContain(`Refused to compile document ${DOCUMENT_ID} in Stack ${STACK_ID}`);
    expect(detail).toContain("accept_finding");
  });
});

describe("the shipped tier no longer reaches the refusal (S3, S4)", () => {
  it("admits the finding the rule actually declares, at the tier it declares", () => {
    const [finding] = stampFindingIds(STACK_ID, [shippedFinding()]);
    if (finding === undefined) throw new Error("the fixture produced no finding to stamp");

    // The rule's own tier is served by the same derivation the gate consumes, and it is not one the
    // verdict can turn into a decision — so the gate returns instead of refusing.
    expect(finding.threat).toBe("MEDIUM");
    expect(lintVerdict([finding])).toEqual({ decision: "proceed", causes: [] });
    expect(() =>
      refuseUnlessClear(
        { kind: "evaluated", verdict: lintVerdict([finding]) },
        STACK_ID,
        DOCUMENT_ID,
      ),
    ).not.toThrow();
  });
});

describe("the refusal sentence reads the tier it is given (S2, preserve)", () => {
  it("states the tier the cause carries, rather than one written into the sentence", () => {
    const detail = verdictRefusalDetail(
      [
        {
          findingId: "kgf:0123456789abcdef",
          rule: "kg.contradiction",
          subject: "runbook|deja sin efecto|política anterior",
          message: "Two stored documents assert predicates that contradict each other on this pair.",
          threat: "MEDIUM",
        },
      ],
      STACK_ID,
      DOCUMENT_ID,
    );

    // The four fields this type carried before the tier existed still render in the same order and
    // the same place; the tier is the only thing added, and it is READ.
    expect(detail).toContain(
      'kgf:0123456789abcdef (kg.contradiction, MEDIUM threat, subject ' +
        '"runbook|deja sin efecto|política anterior"): ' +
        "Two stored documents assert predicates that contradict each other on this pair.",
    );
    expect(detail).not.toContain("HIGH");
    expect(detail).not.toContain("undefined");
  });
});
