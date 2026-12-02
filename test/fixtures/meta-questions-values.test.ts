/**
 * @file test/fixtures/meta-questions-values.test.ts
 * @description The ONE place where the two fixture families are read AGAINST EACH OTHER: the member
 * that once answered two questions under one name now answers both the same way on both sides, and
 * the token that exists on one surface alone was not swept along with it.
 *
 * ## Why this file exists beside the pairing pin
 *
 * `meta-questions-paired.test.ts` pins presence and TYPE — both members declared, as booleans, on
 * every entry — so it cannot see a wrong VALUE: writing `joinKeyUsableAcrossSurfaces: false` on the
 * entry that collided leaves that pin green. And the AGREEMENT between the two families had no single
 * place to be read before this file: each table was asserted against itself, never against the other.
 * Every expectation below is read from the artifacts themselves, so this file carries no value table
 * of its own that could drift from the two it reads.
 */
import { describe, expect, it } from "vitest";

import { PROVENANCE } from "./ingest-job-contradictions-payload.meta.js";
import { loadSettledLists } from "./settled-record/settled-lists.js";
import type { SettledList } from "./settled-record/settled-lists.js";

/** The rule of the member that pairs the two surfaces: a finding's id. */
const CROSS_SURFACE_RULE = "finding-id";

/** The rule of the handle that exists on `questions[]` alone, so it pairs nothing. */
const ONE_SURFACE_RULE = "resolution-token";

/** The two answers an entry gives, which is exactly what the two families have to agree about. */
interface Answers {
  readonly joinKeyUsableAcrossSurfaces: boolean;
  readonly panelMustTreatAsNotReal: boolean;
}

/** One settled-record meta entry, reduced to the members these cases read. */
interface SettledEntry extends Answers {
  readonly path: string;
  readonly rule: string;
}

/**
 * The ONE entry of one published list whose rule is `rule`, with the two answers it gives.
 *
 * "Exactly one" is part of the fact this file states, not a shortcut: a second entry claiming the
 * same rule would make the agreement ambiguous, and a missing one would make it vacuous.
 *
 * @param list - The published list whose entries are searched.
 * @param rule - The rule the wanted entry declares.
 * @returns What that entry answers, keyed by the question each member names.
 */
function onlyEntryWithRule(list: SettledList<SettledEntry>, rule: string): Answers {
  const matches = list.entries.filter((entry) => entry.rule === rule);
  expect(matches, `${list.list} must declare exactly ONE \`${rule}\` entry`).toHaveLength(1);
  const [entry] = matches;
  // Unreachable after the assertion above; it is here so the value below needs no cast.
  if (entry === undefined) throw new Error(`${list.list} declares no \`${rule}\` entry`);
  return {
    joinKeyUsableAcrossSurfaces: entry.joinKeyUsableAcrossSurfaces,
    panelMustTreatAsNotReal: entry.panelMustTreatAsNotReal,
  };
}

/**
 * Assert, in EACH published list, the one entry declaring `rule` and the two answers it must give.
 *
 * Named for what it states rather than for the loop it saves: "exactly one per rule per list" is the
 * claim, and the loader has already failed the case if a list went unread or came back empty.
 *
 * @param rule - The rule the wanted entry declares.
 * @param expected - What that entry must answer, keyed by the question each member names.
 */
async function expectOnlyEntryInEachList(rule: string, expected: Answers): Promise<void> {
  for (const family of await loadSettledLists<SettledEntry>()) {
    expect(onlyEntryWithRule(family, rule)).toStrictEqual(expected);
  }
}

describe("the member that collided answers both questions the same way", () => {
  it("is the payload family's ONLY cross-surface key, and a value no panel may present as real", () => {
    const keys = PROVENANCE.filter((entry) => entry.joinKeyUsableAcrossSurfaces);
    // NOT A BLANKET FLIP: exactly one member pairs the surfaces, and it is the id both carry.
    expect(keys.map((entry) => entry.member)).toStrictEqual([
      "questions[].findingId / reported[].findingId",
    ]);
    expect(keys[0]?.panelMustTreatAsNotReal).toBe(true);
  });

  it("carries the same two answers on the one finding-id entry of each settled list", async () => {
    const payload = PROVENANCE.find((entry) => entry.member.includes("findingId"));
    // The values the families must AGREE ON, stated once, here: the settled entry is read AGAINST
    // the payload's, so a settled-only flip and a payload-only flip both fail this case.
    expect(payload?.joinKeyUsableAcrossSurfaces).toBe(true);
    expect(payload?.panelMustTreatAsNotReal).toBe(true);
    // Unreachable after the two assertions above; it is here so the expected value needs no cast.
    if (payload === undefined) throw new Error("the payload declares no `findingId` member");
    await expectOnlyEntryInEachList(CROSS_SURFACE_RULE, {
      joinKeyUsableAcrossSurfaces: payload.joinKeyUsableAcrossSurfaces,
      panelMustTreatAsNotReal: payload.panelMustTreatAsNotReal,
    });
  });
});

describe("the token that exists on one surface alone was not flipped with it", () => {
  it("is never a cross-surface key and is still not real, in both settled lists", async () => {
    // A token exists on `questions[]` alone, so pairing by it would join nothing to nothing.
    await expectOnlyEntryInEachList(ONE_SURFACE_RULE, {
      joinKeyUsableAcrossSurfaces: false,
      panelMustTreatAsNotReal: true,
    });
  });
});
