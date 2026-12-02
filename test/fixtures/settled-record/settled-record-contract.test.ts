/**
 * @file test/fixtures/settled-record/settled-record-contract.test.ts
 * @description The invariants the committed settled-record fixture must keep, checked as PROPERTIES
 * of the normaliser and of its declared tables rather than as a second list of expectations.
 *
 * ## Why these are not covered by the regeneration equality
 *
 * The regeneration cases prove the fixture matches the pipeline. They cannot catch a normaliser that
 * quietly stops redacting ONE member, because both sides of that equality would then agree — in the
 * clear. They also cannot catch a member whose placeholder changed TYPE (`token: null`), a member the
 * meta discloses but the normaliser ignores, or a table and a meta that drifted apart.
 *
 * So each case here builds the disagreement instead of reading for it: a REAL producer-shaped value is
 * written at a declared path, and the record that comes back through the normaliser must be the
 * committed fixture again — compared with `toStrictEqual`, which distinguishes a missing key and an
 * `undefined` value where `toEqual` would call both equal.
 *
 * ## The property that makes the normaliser declarative
 *
 * The last case adds wall-clock members the declared table has NEVER seen and asserts they are
 * normalised anyway, because their NAME claims a rule. That is what keeps a producer's new timestamp
 * from being a hand edit in the normaliser: if this case passes, the walk is name-driven and not a
 * list of remembered members.
 */
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

import type { IngestJob } from "../../../packages/wiki/src/services/ingest/jobs/types.js";
import {
  SETTLED_RECORD_ABSENT_FINDING_ID_MEANS,
  SETTLED_RECORD_FIXTURE_TOKEN_IS_NOT_A_REAL_HANDLE,
  SETTLED_RECORD_HONESTY_NOTE,
  SETTLED_RECORD_LABELS,
  SETTLED_RECORD_MEMBERS,
  normaliseSettledRecord,
  ruleForName,
  withValueAtPath,
} from "./normalise-settled-record.js";
import type { SettledRecordMember, SettledRecordRule } from "./normalise-settled-record.js";

/** Where the fixtures live, resolved from this file rather than from a working directory. */
const ROOT = new URL("./", import.meta.url);

/** The committed settled record, and the meta file a panel author reads. */
const FIXTURE = "settled-record.json";
const META = "settled-record.meta.json";

/** The instant placeholder the rules replace every wall-clock member with. */
const INSTANT_PLACEHOLDER = "1970-01-01T00:00:00.000Z";

/**
 * One real, producer-shaped value per rule.
 *
 * The `judged-subject` value keeps the committed subject's STRUCTURE — same components, same forces,
 * and the same two components naming ONE row — because that structure is the part the normaliser must
 * reconstruct, not flatten.
 */
const REAL_VALUES: Readonly<Record<SettledRecordRule, string | number>> = {
  instant: "2026-12-02T17:06:49.123Z",
  "job-id": "ing_01JGZQM4T9X8KQ7V3B2N5C6DFG",
  "finding-id": "kgf:9a1b2c3d4e5f6071",
  "resolution-token": "res_ffffeeeeddddccccbbbbaaaa99998888",
  "absolute-path": "/home/runner/scratch/note.md",
  "duration-ms": 4127,
  "judged-subject":
    "11111111-2222-4333-8444-555555555555|66666666-7777-4888-8999-aaaaaaaaaaaa|REQUIERE|bbbbbbbb-cccc-4ddd-8eee-ffffffffffff|bbbbbbbb-cccc-4ddd-8eee-ffffffffffff|negative:required|positive:required",
};

/** A parsed JSON object, which is all this file reads. */
type Json = Record<string, unknown>;

/** One entry of the committed meta, as the panel reads it. */
interface MetaEntry {
  readonly path: string;
  readonly rule: string;
  readonly label: string;
  readonly reason: string;
  readonly normalised: boolean;
  readonly presentInFixture: boolean;
  readonly joinKeyUsableAcrossSurfaces: boolean;
  readonly panelMustTreatAsNotReal: boolean;
}

/** The committed meta, reduced to the members these cases assert. */
interface Meta {
  readonly note: string;
  readonly absentFindingIdMeans: string;
  readonly fixtureTokenIsNotARealHandle: string;
  readonly labelVocabulary: readonly string[];
  readonly listA: readonly MetaEntry[];
  readonly listB: readonly MetaEntry[];
}

/**
 * One committed JSON file, parsed.
 *
 * @param name - The file name, relative to this directory.
 * @returns The parsed value.
 */
async function load<T>(name: string): Promise<T> {
  return JSON.parse(await readFile(new URL(name, ROOT), "utf8")) as T;
}

describe("the declared table and the committed meta cannot disagree", () => {
  it("lists the same members, in the same order, with the same rule, label and reason", async () => {
    const meta = await load<Meta>(META);
    const declared = SETTLED_RECORD_MEMBERS.map((member) => ({
      path: member.path,
      rule: member.rule,
      label: member.label,
      reason: member.reason,
      normalised: true,
      presentInFixture: member.presentInFixture,
      joinKeyUsableAcrossSurfaces: member.joinKeyUsableAcrossSurfaces,
      panelMustTreatAsNotReal: member.panelMustTreatAsNotReal,
    }));
    expect(meta.listA).toStrictEqual(declared);
    // The panel's "not a real value" list is the same set BY CONSTRUCTION, and it says so per entry.
    expect(meta.listB).toStrictEqual(meta.listA);
  });

  it("states the honesty note and the label vocabulary as fields a parser keeps", async () => {
    const meta = await load<Meta>(META);
    expect(meta.note).toBe(SETTLED_RECORD_HONESTY_NOTE);
    expect(meta.labelVocabulary).toStrictEqual([...SETTLED_RECORD_LABELS]);
    expect([...new Set(meta.listA.map((entry) => entry.label))].sort()).toStrictEqual(
      [...SETTLED_RECORD_LABELS].sort(),
    );
  });

  it("resolves every declared member's NAME to the rule the table declares for it", () => {
    const mismatched = SETTLED_RECORD_MEMBERS.filter(
      (member) => ruleForName(member.path.split(".").at(-1) ?? "") !== member.rule,
    ).map((member) => member.path);
    expect(mismatched).toStrictEqual([]);
  });

});

describe("a redacted member keeps its key and its JSON type", () => {
  it("returns the committed record after a real value is written at each declared path", async () => {
    const fixture = await load<Json>(FIXTURE);
    for (const member of SETTLED_RECORD_MEMBERS.filter((declared) => declared.presentInFixture)) {
      const injected = withValueAtPath(fixture, member.path, REAL_VALUES[member.rule]);
      expect(injected, `the probe never wrote at ${member.path}`).not.toStrictEqual(fixture);
      // STRICT equality: a placeholder that turned into null, lost its key or changed type fails here.
      expect(normaliseSettledRecord(injected as unknown as IngestJob), member.path).toStrictEqual(fixture);
    }
  });

  it("keeps every declared member's key present in the record it was given", async () => {
    const fixture = await load<Json>(FIXTURE);
    const normalised = normaliseSettledRecord(fixture as unknown as IngestJob) as unknown as Json;
    expect(Object.keys(normalised)).toStrictEqual(Object.keys(fixture));
    expect(normalised).toStrictEqual(fixture);
  });
});

describe("normalisation is idempotent on the committed record", () => {
  it("maps the committed record to itself, twice over", async () => {
    const fixture = await load<IngestJob>(FIXTURE);
    const once = normaliseSettledRecord(fixture);
    expect(once).toStrictEqual(fixture);
    expect(normaliseSettledRecord(once)).toStrictEqual(once);
  });
});

/** The names this case adds: wall-clock members no arm of this fixture produces yet. */
const UNSEEN_INGEST_MEMBER = "queuedAt";
const UNSEEN_STATE_MEMBER = "retriedAt";

/**
 * The fixture with two wall-clock members ADDED at paths no producer writes yet.
 *
 * Built by direct construction, not by the probe writer: that writer refuses to create a member the
 * record does not carry, on purpose, so asking it to add one would silently do nothing and the case
 * below would then be comparing two records that never held the member at all.
 *
 * @param fixture - The committed record, parsed.
 * @param instant - What both added members carry.
 * @returns A copy carrying `ingest.queuedAt` and `compile.dimensions.kg.state.retriedAt`.
 */
function withUnseenInstants(fixture: Json, instant: string): Json {
  const compile = fixture["compile"] as Json;
  const dimensions = compile["dimensions"] as Json;
  const kg = dimensions["kg"] as Json;
  return {
    ...fixture,
    ingest: { ...(fixture["ingest"] as Json), [UNSEEN_INGEST_MEMBER]: instant },
    compile: {
      ...compile,
      dimensions: { ...dimensions, kg: { ...kg, state: { ...(kg["state"] as Json), [UNSEEN_STATE_MEMBER]: instant } } },
    },
  };
}

describe("a wall-clock member the declared table has never seen", () => {
  it("is normalised by its NAME, at any depth, without a new table entry", async () => {
    const fixture = await load<Json>(FIXTURE);
    // NON-VACUOUS: the record does not carry either member, so this tests a name nothing declares.
    expect((fixture["ingest"] as Json)[UNSEEN_INGEST_MEMBER]).toBeUndefined();
    const withReal = withUnseenInstants(fixture, REAL_VALUES.instant as string);
    expect(withReal, "the probe never added the unseen members").not.toStrictEqual(fixture);
    const expected = withUnseenInstants(fixture, INSTANT_PLACEHOLDER);

    // (1) both unseen members come back as the declared instant placeholder, and (2) NO other member
    // of the record moved — the expected value differs from the fixture in exactly those two places.
    expect(normaliseSettledRecord(withReal as unknown as IngestJob)).toStrictEqual(expected);
    // (3) the property rests on the NAME rule, not on a line somebody added here.
    expect(ruleForName(UNSEEN_INGEST_MEMBER)).toBe("instant");
    expect(ruleForName(UNSEEN_STATE_MEMBER)).toBe("instant");
    expect(SETTLED_RECORD_MEMBERS.filter((member) => member.path.includes("queuedAt"))).toStrictEqual([]);
  });
});

/**
 * The `reason` of the ONE entry of the meta's first list whose `path` names a member.
 *
 * Addressed by member NAME rather than by row position, and NON-VACUOUS: an entry that is absent
 * fails here instead of leaving the caller's `toContain` searching nothing, which is how a clause
 * migrating to a neighbouring entry used to stay green.
 *
 * @param meta - The published meta.
 * @param member - The leaf name the entry's `path` must end at.
 * @returns That entry's own `reason`, never a concatenation of several.
 */
function reasonOwnedBy(meta: Meta, member: string): string {
  const matching = meta.listA.filter((entry) => entry.path.split(".").at(-1) === member);
  expect(matching, `no listA entry names ${member}`).toHaveLength(1);
  return matching[0].reason;
}

/** The identity members, whose placeholders a panel must never use as handles. */
describe("an identity placeholder is never published as usable", () => {
  it("marks both identity members in listB, and says what a panel must not do with them", async () => {
    const meta = await load<Meta>(META);
    const identities = SETTLED_RECORD_MEMBERS.filter(
      (member) => member.rule === "finding-id" || member.rule === "resolution-token",
    );
    // NON-VACUOUS: the record carries both identities, so an empty set would prove nothing at all.
    expect(identities.length).toBeGreaterThanOrEqual(2);
    const declared = new Map(identities.map((member) => [member.rule, member]));
    // DECLARED unusable by BOTH: neither placeholder may be presented as a real handle ...
    expect(declared.get("finding-id")?.panelMustTreatAsNotReal).toBe(true);
    expect(declared.get("resolution-token")?.panelMustTreatAsNotReal).toBe(true);
    // ... and only ONE of them pairs the two surfaces: `findingId` is the pipeline's join key,
    // while a token exists on `questions[]` alone and therefore pairs nothing.
    expect(declared.get("finding-id")?.joinKeyUsableAcrossSurfaces).toBe(true);
    expect(declared.get("resolution-token")?.joinKeyUsableAcrossSurfaces).toBe(false);
    // AND PRESENT in listB with the same two flags: joining or submitting one fails silently.
    // KEYED BY RULE, never by row position: a positional list would encode the table's row ORDER, so
    // reordering the table would silently change what this assertion means while still passing.
    const published = Object.fromEntries(
      identities.map((member) => {
        const entry = meta.listB.find((candidate) => candidate.path === member.path);
        return [
          member.rule,
          {
            joinKeyUsableAcrossSurfaces: entry?.joinKeyUsableAcrossSurfaces,
            panelMustTreatAsNotReal: entry?.panelMustTreatAsNotReal,
          },
        ];
      }),
    );
    expect(published).toStrictEqual({
      "finding-id": { joinKeyUsableAcrossSurfaces: true, panelMustTreatAsNotReal: true },
      "resolution-token": { joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true },
    });
    // AND EACH SENTENCE BELONGS TO ITS OWN MEMBER, for the one reader who will act on it: the clause
    // is read from that entry's OWN `reason`, so a clause that migrated still fails here.
    expect(reasonOwnedBy(meta, "findingId")).toContain(
      "it is a valid cross-surface identity, and its value names no stored row",
    );
    expect(reasonOwnedBy(meta, "token")).toContain("cannot be submitted to answer a block");
  });
});

/**
 * Every spelling of one declared member's value in the committed record, in document order.
 *
 * Read from the file's TEXT rather than from the parsed record, because a placeholder is a SPELLING
 * as much as a value: only the raw text can show that no second, sentinel-shaped occurrence hides in
 * the document.
 *
 * @param member - The declared member to look for.
 * @returns Each written value of that member's leaf key.
 */
async function recordedSpellings(member: SettledRecordMember): Promise<readonly string[]> {
  const raw = await readFile(new URL(FIXTURE, ROOT), "utf8");
  const key = member.path.split(".").at(-1) ?? "";
  return [...raw.matchAll(new RegExp(`"${key}": "([^"]+)"`, "gu"))].map((match) => match[1] ?? "");
}

/**
 * Assert one identity placeholder on BOTH sides of the contract.
 *
 * The committed file must carry exactly ONE value, in the real shape and never the repository's
 * sentinel spelling — that is the right-hand side. Writing a real handle at the declared path and
 * normalising must return the committed record exactly — that is the left-hand side. Reverting the
 * table alone breaks the second, reverting the file alone breaks the first, and reverting both breaks
 * the ban, so no single revert can leave this green.
 *
 * @param rule - Which identity rule this is, so the table's entry is found rather than assumed.
 * @param shape - The real shape the placeholder must keep.
 * @param sentinel - The spelling the repository already uses for "no row carries this".
 */
async function expectIdentityPlaceholder(
  rule: "finding-id" | "resolution-token",
  shape: RegExp,
  sentinel: string,
): Promise<void> {
  const fixture = await load<Json>(FIXTURE);
  const member = SETTLED_RECORD_MEMBERS.find((entry) => entry.rule === rule);
  expect(member, `no ${rule} member is declared`).toBeDefined();
  const declared = member as SettledRecordMember;
  const spellings = await recordedSpellings(declared);
  expect(spellings).toHaveLength(1);
  expect(spellings[0]).toMatch(shape);
  expect(spellings[0]).not.toBe(sentinel);
  const injected = withValueAtPath(fixture, declared.path, REAL_VALUES[declared.rule]);
  expect(normaliseSettledRecord(injected as unknown as IngestJob)).toStrictEqual(fixture);
}

/** The finding-id placeholder, and what an ABSENT one is allowed to mean. */
describe("the finding-id placeholder and the meaning of its absence", () => {
  it("spells a synthetic sixteen-hex id that the rule itself produces, never the absent sentinel", async () => {
    await expectIdentityPlaceholder("finding-id", /^kgf:[0-9a-f]{16}$/u, "kgf:0000000000000000");
  });

  it("states, as a field, that an absent id is pre-cutover rather than an identity-less finding", async () => {
    const meta = await load<Meta>(META);
    expect(meta.absentFindingIdMeans).toBe(SETTLED_RECORD_ABSENT_FINDING_ID_MEANS);
    expect(meta.absentFindingIdMeans).toBe(
      "Absent `findingId` means PRE-CUTOVER, UNKNOWN — never 'this finding has no identity.'",
    );
  });
});

/** The token placeholder, and the action it must not appear to authorize. */
describe("the token placeholder and what it does not authorize", () => {
  it("spells a synthetic thirty-two-hex token the rule produces, never the unknown-token sentinel", async () => {
    await expectIdentityPlaceholder(
      "resolution-token",
      /^res_[0-9a-f]{32}$/u,
      "res_00000000000000000000000000000000",
    );
  });

  it("states, as a field, that a token in this fixture is not a real handle", async () => {
    const meta = await load<Meta>(META);
    expect(meta.fixtureTokenIsNotARealHandle).toBe(SETTLED_RECORD_FIXTURE_TOKEN_IS_NOT_A_REAL_HANDLE);
    expect(meta.fixtureTokenIsNotARealHandle).toBe(
      "a token in this fixture is not a real handle — it does not name an open block and cannot be submitted.",
    );
  });
});
