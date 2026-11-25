/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-evidence.test.ts
 * @description The evidence fingerprint a persisted contradiction finding is bound to: one value
 * per change set, independent of the order the compile reported its ids in, and different for every
 * different change set.
 *
 * ## Why these four cases are rules and not shapes
 *
 * A stored judgement with no reference to the rows it judged is an unfalsifiable claim: the
 * contradiction can disappear and the finding still reads as true. So the fingerprint has to be a
 * property of the CHANGE SET and of nothing else —
 *
 * - two derivations of one change set are the same value, or a re-assessment of an unchanged graph
 *   would look like moved evidence and every finding would re-report on every compile;
 * - the order the touched ids arrive in is not part of the value, or two compiles over the same
 *   graph would disagree about the evidence behind one judgement;
 * - every component of the change set reaches the digest, or a changed graph would keep a
 *   fingerprint that says nothing changed;
 * - the stack id and an entity id cannot stand in for each other, which is why each component is
 *   tagged with its kind before it is hashed. Without the tag a change set that moved an id from
 *   one side to the other would hash identically.
 *
 * The value is `ev1:`-prefixed because it is derived by the ONE evidence derivation in the tree
 * (`packages/foundation/src/contradiction-key.ts:109`), not by a second one written here.
 */
import { describe, expect, it } from "vitest";

import type { GraphChange } from "../contradiction/types.js";
import { contradictionEvidenceFingerprint } from "./contradiction-evidence.js";

/** One change set: a Stack, two touched entities and one written relationship. */
const CHANGE: GraphChange = {
  stackId: "11111111-1111-4111-8111-111111111111",
  touchedEntityIds: ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"],
  writtenRelationships: 1,
};

describe("the evidence fingerprint a finding is bound to", () => {
  it("carries the ev1: prefix and the sixteen hex characters the one derivation emits", () => {
    expect(contradictionEvidenceFingerprint(CHANGE)).toMatch(/^ev1:[0-9a-f]{16}$/u);
  });

  it("gives one change set one fingerprint, however many times it is derived", () => {
    expect(contradictionEvidenceFingerprint(CHANGE)).toBe(
      contradictionEvidenceFingerprint({ ...CHANGE, touchedEntityIds: [...CHANGE.touchedEntityIds] }),
    );
  });

  it("ignores the order the touched entity ids arrive in", () => {
    const reversed = [...CHANGE.touchedEntityIds].reverse();
    expect(contradictionEvidenceFingerprint({ ...CHANGE, touchedEntityIds: reversed })).toBe(
      contradictionEvidenceFingerprint(CHANGE),
    );
  });
});

describe("what moves the fingerprint", () => {
  it("moves when the touched entity set moves", () => {
    const narrowed = { ...CHANGE, touchedEntityIds: [CHANGE.touchedEntityIds[0] ?? ""] };
    expect(contradictionEvidenceFingerprint(narrowed)).not.toBe(contradictionEvidenceFingerprint(CHANGE));
  });

  it("moves when the written relationship count moves", () => {
    expect(contradictionEvidenceFingerprint({ ...CHANGE, writtenRelationships: 2 })).not.toBe(
      contradictionEvidenceFingerprint(CHANGE),
    );
  });

  it("moves when the Stack moves", () => {
    expect(
      contradictionEvidenceFingerprint({ ...CHANGE, stackId: "44444444-4444-4444-8444-444444444444" }),
    ).not.toBe(contradictionEvidenceFingerprint(CHANGE));
  });

  it("keeps the Stack id and an entity id from hashing as each other", () => {
    const stackMoved: GraphChange = {
      stackId: "aaa",
      touchedEntityIds: ["bbb"],
      writtenRelationships: 0,
    };
    const entityMoved: GraphChange = {
      stackId: "bbb",
      touchedEntityIds: ["aaa"],
      writtenRelationships: 0,
    };
    expect(contradictionEvidenceFingerprint(stackMoved)).not.toBe(
      contradictionEvidenceFingerprint(entityMoved),
    );
  });
});
