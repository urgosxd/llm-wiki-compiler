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
  SETTLED_RECORD_HONESTY_NOTE,
  SETTLED_RECORD_LABELS,
  SETTLED_RECORD_MEMBERS,
  normaliseSettledRecord,
  ruleForName,
  withValueAtPath,
} from "./normalise-settled-record.js";
import type { SettledRecordRule } from "./normalise-settled-record.js";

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
  readonly panelMustTreatAsNotReal: boolean;
}

/** The committed meta, reduced to the members these cases assert. */
interface Meta {
  readonly note: string;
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
      panelMustTreatAsNotReal: true,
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

describe("a wall-clock member the declared table has never seen", () => {
  it("is normalised by its NAME, at any depth, without a new table entry", async () => {
    const fixture = await load<Json>(FIXTURE);
    const nested = "compile.dimensions.kg.state.retriedAt";
    const withReal = withValueAtPath(
      withValueAtPath(fixture, "ingest.queuedAt", REAL_VALUES.instant),
      nested,
      REAL_VALUES.instant,
    );
    const expected = withValueAtPath(
      withValueAtPath(fixture, "ingest.queuedAt", INSTANT_PLACEHOLDER),
      nested,
      INSTANT_PLACEHOLDER,
    );

    // (1) both unseen members come back as the declared instant placeholder, and (2) NO other member
    // of the record moved — the expected value differs from the fixture in exactly those two places.
    expect(normaliseSettledRecord(withReal as unknown as IngestJob)).toStrictEqual(expected);
    // (3) the property rests on the NAME rule, not on a line somebody added here.
    expect(SETTLED_RECORD_MEMBERS.filter((member) => ruleForName(member.path.split(".").at(-1) ?? "") === "instant").map((member) => member.path)).not.toContain("ingest.queuedAt");
    expect(ruleForName("queuedAt")).toBe("instant");
  });
});
