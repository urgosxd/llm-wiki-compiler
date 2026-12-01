/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-verdict-refusal-passthrough.test.ts
 * @description S1's other half, kept in the family it was written in: everything the gate must still
 * let through. An ordinary compile succeeds, a graph carrying REAL deterministic findings blocks
 * nothing, and the two decisions that are not `review` — a human's `dismiss` and an unevaluated
 * Stack — do not stop a run either.
 *
 * WHY THESE CASES SIT TOGETHER AND APART. They were written beside the refusal cases and they are
 * the counterpart of every one of them: the refusal suite proves the gate fires on `HIGH`, and this
 * one proves it is the ONLY thing it fires on. They are also the cases the worst regression in this
 * area would break — a gate that blocked anything a rule could produce would block every document in
 * every deployment whose graph carries any finding at all, and since
 * `odd/tasks/high-blocks-and-quarantine.md` S1 inverted the default the whole deterministic tier is
 * `LOW` — so they are kept as one readable set rather than spread across the blocking suites, where
 * a reader looking for "what still passes" would not find them.
 *
 * The world builder they share lives in `compile-verdict-refusal-fixtures.ts`; nothing here touches
 * the cycle the other two files judge.
 */

import "../../core/extraction-provider-env.js";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { threatOf } from "@repo/foundation";

import { stampFindingIds } from "../../core/lint/finding-id.js";
import type { KgIdentifiedFinding } from "../../core/lint/findings.js";
import { cycleFinding } from "../../core/lint/graph-cycles.js";
import {
  installFetchStub,
  uninstallFetchStub,
} from "../../core/extraction-harness.js";
import {
  createDocument,
  createStack,
  deleteFixtureRows,
  skipReason,
  stackFingerprint,
  useDomainPrefix,
} from "../ingest-harness.js";
import { IngestBlockedByVerdict, refuseUnlessClear } from "./verdict-gate.js";
import type { StackVerdict, VerdictOutcome } from "./verdict-gate.js";
import {
  buildApp,
  compiled,
  CYCLE_TYPE,
  declareOntology,
  ingested,
  realFindings,
  SECOND_ANSWER,
  SECOND_BODY,
} from "./compile-verdict-refusal-fixtures.js";

useDomainPrefix("verdict-passthrough");

/**
 * The prose of a document that yields one relationship and one extra entity.
 *
 * Stated once in this file rather than shared: the case below needs the extraction fixture and
 * nothing else, and a helper module for two constants would be a seam nobody asked for.
 */
const BODY =
  "El runbook deja sin efecto la política anterior. El coordinador revisa el runbook. El comité no interviene.";

/**
 * The one triplet the extraction model answers with for {@link BODY}.
 *
 * Named on its own because this case reads the TRIPLET's endpoint types as well as the answer's
 * shape: the declared ontology below names none of them, which is what puts real A8 findings on the
 * graph the verdict is then measured over.
 */
const TRIPLET = {
  subject: { type: "document", name: "runbook" },
  relation: { type: "deja sin efecto" },
  object: { type: "policy", name: "política anterior" },
};

/** What the extraction model answers for {@link BODY}. */
const ANSWER = {
  triplets: [TRIPLET],
  entities: [{ type: "role", name: "coordinador" }],
};

/**
 * The ontology the MEDIUM-tier case declares: valid, and naming nothing this graph holds.
 *
 * That mismatch is the point. Every stored type is then UNDECLARED, which is A8's `warning`
 * direction — a real rule, on real rows, at the tier that must never block.
 */
const DECLARED_ONTOLOGY = {
  entityTypes: ["SYSTEM"],
  relationshipTypes: ["OWNS"],
  relationships: [{ type: "OWNS", domains: ["SYSTEM"], ranges: ["SYSTEM"] }],
};

/** The third decision, which no fold over findings produces: a human already ruled. */
const DISMISS_VERDICT: StackVerdict = { decision: "dismiss", causes: [] };

/** The Stack a decision-level finding is stamped for; any canonical id reads the same. */
const DECISION_STACK_ID = "20efd96a-f6e1-4994-8812-65113f8db4db";

/** The document the decision-level refusal names. */
const DECISION_DOCUMENT_ID = "3f2b1c47-8d55-4a3e-9a10-2c6d4e7f8b90";

/** Three entity ids, in the order the edges close the cycle. */
const DECISION_CYCLE = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
] as const;

/**
 * The one cycle finding `kg.relationship-cycle` emits for a fixed path, stamped with its id.
 *
 * Used by the decision-level case below, which is about {@link refuseUnlessClear}'s three
 * non-blocking outcomes and needs a cause rather than a graph. It is the rule's own constructor and
 * the package's own derivation, so the cause it produces is one the shipped code produces.
 *
 * @param stackId - The Stack the finding is stamped for.
 * @returns The finding as the gate would receive it from `lintKgStack`.
 */
function stampedCycle(stackId: string): KgIdentifiedFinding {
  const [finding] = stampFindingIds(stackId, [cycleFinding(CYCLE_TYPE, [...DECISION_CYCLE])]);
  if (finding === undefined) throw new Error("the cycle constructor produced no finding to stamp");
  return finding;
}

beforeEach(async () => {
  await deleteFixtureRows();
  installFetchStub();
});

afterEach(async () => {
  uninstallFetchStub();
  await deleteFixtureRows();
});

describe.skipIf(skipReason !== false)("an ordinary compile still succeeds (S1)", () => {
  it("runs the production verdict read and compiles a document whose verdict proceeds", async () => {
    // NO injected reader: the default is `lintKgStack`'s own verdict, so this case is the production
    // wiring and the previous behaviour in one.
    const app = buildApp();
    const stackId = await createStack();
    const documentId = await createDocument(stackId, BODY);
    await ingested(app, stackId, documentId, ANSWER);

    const response = await compiled(app, stackId, documentId, ANSWER);
    expect(response.status).toBe(200);

    expect(response.body).toMatchObject({
      document_id: documentId,
      relationships_extracted: 1,
      relationships_written: 1,
    });
    const after = await stackFingerprint(stackId);
    expect(after.entities).toBe(response.body.entities_in_stack);
    expect(after.relationships).toBe(response.body.relationships_in_stack);
  });
});

describe.skipIf(skipReason !== false)("only a HIGH threat blocks: deterministic findings ingest (S1)", () => {
  it("writes every row of a document compiled over a graph carrying real LOW findings", async () => {
    // NO injected reader: this case is the production path end to end, which is the path the worst
    // regression in this area would break — if a gate blocked `MEDIUM` it would block every document
    // in every deployment whose graph carries any finding at all.
    const app = buildApp();
    const stackId = await createStack();
    const first = await createDocument(stackId, BODY);
    await ingested(app, stackId, first, ANSWER);

    // A declaration naming nothing this graph stores, and then the compile that writes the rows it
    // disagrees with.
    await declareOntology(stackId, DECLARED_ONTOLOGY);
    await compiled(app, stackId, first, ANSWER).then((seeded) => expect(seeded.status).toBe(200));

    // The graph now carries REAL findings from REAL rules — A8's `warning` direction over stored
    // types the declaration never names. None is `HIGH`, and each one carries the tolerable tier its
    // own rule declares (`rule-catalog.ts`), so the case below cannot pass by having nothing to
    // block on: there ARE findings, they ARE tiered, and the verdict still admits the document.
    const findings = await realFindings(stackId);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.filter((finding) => threatOf(finding) === "HIGH")).toEqual([]);
    expect(findings.every((finding) => threatOf(finding) !== undefined)).toBe(true);

    // A second document, whose entity names share none with the first, compiled over THAT graph: the
    // gate lets it through and the rows land.
    const second = await createDocument(stackId, SECOND_BODY);
    await ingested(app, stackId, second, SECOND_ANSWER);
    const before = await stackFingerprint(stackId);
    const admitted = await compiled(app, stackId, second, SECOND_ANSWER);
    expect(admitted.status).toBe(200);

    // The fingerprint moves in the SUCCESS direction, which is what makes this a proof that `LOW`
    // did not block rather than a proof that nothing happened.
    const after = await stackFingerprint(stackId);
    expect(admitted.body.entities_extracted).toBe(3);
    expect(after.entities).toBe(before.entities + admitted.body.entities_extracted);
    expect(after.relationships).toBe(before.relationships + admitted.body.relationships_written);
    expect(after.evidence).toBeGreaterThan(before.evidence);
    expect(after.sourceDocuments).toBeGreaterThan(before.sourceDocuments);
    expect(after.digests.ontology_entities).not.toBe(before.digests.ontology_entities);
  });
});

describe.skipIf(skipReason !== false)("the decisions that are not review do not block (S1)", () => {
  it("lets a dismissed, proceeded or unevaluated Stack past the gate", () => {
    // `dismiss` is a human decision the refold over findings never produces and no findings list can
    // carry, so the guarantee is asserted where the decision is READ rather than through a port that
    // could not express it. `not-evaluated` is the third pass: a Stack whose stored declaration
    // cannot be read has no verdict, and an unevaluated run blocks nothing — while still being
    // reported as unevaluated rather than as a proceed.
    const evaluated = (verdict: StackVerdict): VerdictOutcome => ({ kind: "evaluated", verdict });
    const unreadable: VerdictOutcome = { kind: "not-evaluated", reason: "declaration unparseable" };
    const blocking = stampedCycle(DECISION_STACK_ID);
    const review: StackVerdict = { decision: "review", causes: [blocking] };
    expect(() => refuseUnlessClear(evaluated(DISMISS_VERDICT), DECISION_STACK_ID, DECISION_DOCUMENT_ID)).not.toThrow();
    expect(() =>
      refuseUnlessClear(
        evaluated({ decision: "proceed", causes: [] }),
        DECISION_STACK_ID,
        DECISION_DOCUMENT_ID,
      ),
    ).not.toThrow();
    expect(() => refuseUnlessClear(unreadable, DECISION_STACK_ID, DECISION_DOCUMENT_ID)).not.toThrow();
    // And the one decision that does stop a run still does, naming the cause it refused for.
    expect(() => refuseUnlessClear(evaluated(review), DECISION_STACK_ID, DECISION_DOCUMENT_ID)).toThrow(
      IngestBlockedByVerdict,
    );
  });
});
