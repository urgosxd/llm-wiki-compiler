/**
 * @file test/fixtures/meta-questions-paired.test.ts
 * @description The recurrence pin: no fixture entry may answer one of the two questions without the
 * other, in either fixture family.
 *
 * ## Why this file exists
 *
 * One member named `joinKeyUsable` answered two different questions at once, so two branches answered
 * it twice — `true` on one, `false` on the other — and both stayed green, because each answer was
 * right about a different question. The split gave each question its own member
 * (`joinKeyUsableAcrossSurfaces`, `panelMustTreatAsNotReal`), and this pin keeps them paired: a
 * fixture author who declares the convenient one alone fails here instead of shipping the ambiguity
 * again. The old disagreement was an artifact of the name, never a disagreement about the facts: the
 * `findingId` member is a valid cross-surface key AND a value no panel may present as real.
 *
 * ## What it asserts, and what it deliberately does not
 *
 * Presence and pairing only: both members are OWN properties of every entry, in both families, and
 * both are booleans. The values themselves are pinned where they belong, by the tables that produce
 * each artifact — duplicating that table here would be a second source of truth to drift.
 */
import { describe, expect, it } from "vitest";

import { PROVENANCE } from "./ingest-job-contradictions-payload.meta.js";
import { loadSettledLists } from "./settled-record/settled-lists.js";
import type { SettledEntry } from "./settled-record/settled-lists.js";

/** The two members, each named for the one question it answers. */
const PAIRED_MEMBERS = ["joinKeyUsableAcrossSurfaces", "panelMustTreatAsNotReal"] as const;

/**
 * The declarations one entry is missing, named so a failure says which entry and which member.
 *
 * An entry that declares one of the pair without the other is reported here for the member it lacks:
 * "pairs nothing" and "must not be presented" are separate answers, and an entry that gives only one
 * is exactly the shape that produced the two-branch disagreement.
 *
 * @param entries - The entries of one fixture family, or of one published list.
 * @returns One line per missing or non-boolean declaration; empty when the pair is intact.
 */
function missingDeclarations(entries: readonly SettledEntry[]): readonly string[] {
  return entries.flatMap((entry, index) =>
    PAIRED_MEMBERS.filter(
      (name) => !Object.hasOwn(entry, name) || typeof entry[name] !== "boolean",
    ).map((name) => `entry ${index} (${String(entry["path"] ?? entry["member"])}) lacks ${name}`),
  );
}

describe("the contradictions payload pairs both questions on every member", () => {
  it("declares both members, as booleans, on every PROVENANCE entry", () => {
    const entries = PROVENANCE as unknown as readonly SettledEntry[];
    // NON-VACUOUS: an unread table would satisfy every assertion below without proving anything.
    expect(entries.length).toBeGreaterThan(0);
    expect(missingDeclarations(entries)).toStrictEqual([]);
  });
});

describe("the settled-record meta pairs both questions on every member", () => {
  it("declares both members, as booleans, on every listA and listB entry", async () => {
    // BOTH lists, named, and each non-empty: the loader fails the case before any entry is read.
    for (const family of await loadSettledLists()) {
      expect(missingDeclarations(family.entries)).toStrictEqual([]);
    }
  });
});
