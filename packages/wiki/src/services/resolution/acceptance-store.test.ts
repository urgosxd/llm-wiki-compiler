/**
 * @file packages/wiki/src/services/resolution/acceptance-store.test.ts
 * @description Behavioural pins for the durable acceptance store (S10, with S5 as the property it
 * enables).
 *
 * Every assertion is about an OBSERVABLE effect of the public API — a record read back with every
 * field intact, `.llmwiki/acceptances.json` existing or not existing, one entry where one decision
 * was taken — never about how the store is structured inside.
 *
 * Three cases exist because their failure is SILENT, and a silent suppression bug is the whole risk
 * of this feature:
 *
 * - **Stack scoping.** `contradictionKey` hashes only the two side identities (S7), so the same key
 *   can legitimately appear in two Stacks. If the lookup ignored `stackId`, an acceptance taken in
 *   one Stack would suppress a finding nobody in the other ever accepted, with no error anywhere.
 * - **Staleness.** An acceptance that kept applying after its evidence grew would silence a
 *   contradiction that changes shape behind it (S10, S5).
 * - **Fail closed on a corrupt document.** A store that fails OPEN turns a damaged file into "every
 *   contradiction is accepted", which is the same silent suppression reached through a different
 *   door. The corrupted case therefore has to read as no records AND be repairable by the next
 *   accept, so the damage does not lock the project out of taking decisions.
 */
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ACCEPTANCES_FILE } from "../../utils/constants.js";
import {
  InvalidAcceptanceError,
  acceptanceState,
  findAcceptance,
  listAcceptances,
  recordAcceptance,
  revokeAcceptance,
  type RecordAcceptanceInput,
} from "./acceptance-store.js";
import type { AcceptanceRecord, AcceptanceState } from "./types.js";

/** Directories this suite created, removed in teardown so no scratch state survives. */
const roots: string[] = [];

/** A fresh, realpath'd project root. */
async function makeRoot(): Promise<string> {
  const parent = await mkdtemp(path.join(os.tmpdir(), "acceptances-"));
  const root = path.join(parent, "project");
  await mkdir(root);
  roots.push(parent);
  return root;
}

afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** Where the store's one document must land. */
function storePath(root: string): string {
  return path.join(root, ACCEPTANCES_FILE);
}

const KEY = "cck:0123456789abcdef";
const OTHER_KEY = "cck:fedcba9876543210";
const FINGERPRINT = "ev1:00000000000000aa";
const LATER_FINGERPRINT = "ev1:11111111111111bb";
const ACCEPTED_AT = "2026-01-01T00:00:00.000Z";

/** One complete input, so each case varies only the field it names. */
function input(overrides: Partial<RecordAcceptanceInput> = {}): RecordAcceptanceInput {
  return {
    stackId: "stack-a",
    resolutionKey: KEY,
    motive: "the two statements describe different fiscal years",
    evidenceFingerprint: FINGERPRINT,
    now: new Date(ACCEPTED_AT),
    ...overrides,
  };
}

describe("an acceptance round trips through the disk", () => {
  it("writes the record and reads every field back intact", async () => {
    const root = await makeRoot();
    const recorded = await recordAcceptance(root, input());

    const expected: AcceptanceRecord = {
      resolutionKey: KEY,
      stackId: "stack-a",
      motive: "the two statements describe different fiscal years",
      acceptedAt: ACCEPTED_AT,
      evidenceFingerprint: FINGERPRINT,
    };
    expect(recorded).toEqual(expected);
    expect(await findAcceptance(root, "stack-a", KEY)).toEqual(expected);

    const document = await readFile(storePath(root), "utf8");
    expect(JSON.parse(document)).toEqual([expected]);
  });

  it("stores the motive trimmed and answers an empty stack once nothing is accepted", async () => {
    const root = await makeRoot();
    expect(await listAcceptances(root, "stack-a")).toEqual([]);

    const recorded = await recordAcceptance(root, input({ motive: "  fiscal years differ  " }));

    expect(recorded.motive).toBe("fiscal years differ");
    expect(await listAcceptances(root, "stack-a")).toEqual([recorded]);
  });
});

describe("an acceptance needs a justification", () => {
  it("refuses an empty or whitespace motive and writes nothing", async () => {
    const root = await makeRoot();
    for (const motive of ["", "   ", "\n\t "]) {
      await expect(recordAcceptance(root, input({ motive })))
        .rejects.toBeInstanceOf(InvalidAcceptanceError);
    }
    await expect(stat(storePath(root))).rejects.toThrow();
    expect(await findAcceptance(root, "stack-a", KEY)).toBeNull();
    expect(await listAcceptances(root, "stack-a")).toEqual([]);
  });

  it("refuses an empty key or stack and leaves an existing acceptance untouched", async () => {
    const root = await makeRoot();
    const recorded = await recordAcceptance(root, input());

    await expect(recordAcceptance(root, input({ resolutionKey: "" })))
      .rejects.toBeInstanceOf(InvalidAcceptanceError);
    await expect(recordAcceptance(root, input({ stackId: " " })))
      .rejects.toBeInstanceOf(InvalidAcceptanceError);

    expect(await findAcceptance(root, "stack-a", KEY)).toEqual(recorded);
    expect(await listAcceptances(root, "stack-a")).toEqual([recorded]);
  });
});

describe("an acceptance is scoped to the Stack that took it", () => {
  it("does not carry across stacks on the same contradiction key", async () => {
    const root = await makeRoot();
    await recordAcceptance(root, input({ stackId: "stack-a" }));

    const otherStack = await findAcceptance(root, "stack-b", KEY);
    expect(otherStack).toBeNull();
    expect(acceptanceState(otherStack, FINGERPRINT)).toBe("absent");
    expect(await listAcceptances(root, "stack-b")).toEqual([]);

    expect(await findAcceptance(root, "stack-a", KEY)).not.toBeNull();
  });
});

describe("a changed evidence set makes the acceptance stale", () => {
  it("classifies live, stale and absent", async () => {
    const root = await makeRoot();
    await recordAcceptance(root, input());

    const live = await findAcceptance(root, "stack-a", KEY);
    const unchanged: AcceptanceState = acceptanceState(live, FINGERPRINT);
    expect(unchanged).toBe("live");
    expect(acceptanceState(live, LATER_FINGERPRINT)).toBe("stale");
    expect(acceptanceState(null, FINGERPRINT)).toBe("absent");
  });
});

describe("re-accepting the same contradiction replaces its record", () => {
  it("keeps one entry and takes the new motive, instant and fingerprint", async () => {
    const root = await makeRoot();
    await recordAcceptance(root, input());
    const reaccepted = await recordAcceptance(root, input({
      motive: "a later source settled which year applies",
      evidenceFingerprint: LATER_FINGERPRINT,
      now: new Date("2026-02-02T00:00:00.000Z"),
    }));

    const stored = await listAcceptances(root, "stack-a");
    expect(stored).toEqual([reaccepted]);
    expect(stored[0]?.motive).toBe("a later source settled which year applies");
    expect(stored[0]?.acceptedAt).toBe("2026-02-02T00:00:00.000Z");
    expect(acceptanceState(await findAcceptance(root, "stack-a", KEY), LATER_FINGERPRINT)).toBe("live");
    expect(acceptanceState(await findAcceptance(root, "stack-a", KEY), FINGERPRINT)).toBe("stale");
  });

  it("keeps acceptances for different keys in one stack side by side", async () => {
    const root = await makeRoot();
    const first = await recordAcceptance(root, input());
    const second = await recordAcceptance(root, input({ resolutionKey: OTHER_KEY, motive: "unrelated" }));

    expect(await listAcceptances(root, "stack-a")).toEqual([first, second]);
    expect(await findAcceptance(root, "stack-a", KEY)).toEqual(first);
    expect(await findAcceptance(root, "stack-a", OTHER_KEY)).toEqual(second);
  });
});

describe("a corrupt document suppresses nothing and stays repairable", () => {
  it("reads as no records rather than throwing, then the next accept repairs the file", async () => {
    const root = await makeRoot();
    await mkdir(path.dirname(storePath(root)), { recursive: true });
    await writeFile(storePath(root), "{ this is not json", "utf8");

    const found = await findAcceptance(root, "stack-a", KEY);
    expect(found).toBeNull();
    expect(acceptanceState(found, FINGERPRINT)).toBe("absent");
    expect(await listAcceptances(root, "stack-a")).toEqual([]);
    expect(await revokeAcceptance(root, "stack-a", KEY)).toBe(false);

    const recorded = await recordAcceptance(root, input());
    expect(await findAcceptance(root, "stack-a", KEY)).toEqual(recorded);
    expect(JSON.parse(await readFile(storePath(root), "utf8"))).toEqual([recorded]);
  });

  it("treats a document of the wrong shape as no records", async () => {
    const root = await makeRoot();
    await mkdir(path.dirname(storePath(root)), { recursive: true });
    await writeFile(storePath(root), JSON.stringify({ acceptances: "nope" }), "utf8");

    expect(await listAcceptances(root, "stack-a")).toEqual([]);
    expect(await findAcceptance(root, "stack-a", KEY)).toBeNull();
  });
});

describe("revoking an acceptance", () => {
  it("removes exactly one record and answers false once it is gone", async () => {
    const root = await makeRoot();
    await recordAcceptance(root, input());
    const kept = await recordAcceptance(root, input({ resolutionKey: OTHER_KEY }));

    expect(await revokeAcceptance(root, "stack-a", KEY)).toBe(true);
    expect(await findAcceptance(root, "stack-a", KEY)).toBeNull();
    expect(await listAcceptances(root, "stack-a")).toEqual([kept]);
    expect(await revokeAcceptance(root, "stack-a", KEY)).toBe(false);

    expect(await revokeAcceptance(root, "stack-b", OTHER_KEY)).toBe(false);
    expect(await findAcceptance(root, "stack-a", OTHER_KEY)).toEqual(kept);
  });
});
