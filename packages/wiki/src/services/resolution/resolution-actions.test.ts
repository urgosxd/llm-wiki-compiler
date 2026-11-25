/**
 * @file packages/wiki/src/services/resolution/resolution-actions.test.ts
 * @description T7a of `odd/tasks/lint-resolution-store.md` (S2, S3, S10, S11): justify commits the
 * HELD artifact without re-running the compile, and reject commits nothing while naming the change.
 *
 * ## Why the doubles are a recording PORT over the REAL wiki dimension
 *
 * Neither action may reach a model, and the only seam that runs one is `prepare` (extraction and
 * embeddings, per the dimension port). So the dimension these cases drive is the SHIPPING
 * `createWikiStoreDimension`, wrapped in a recorder: a `prepare` count of zero is the evidence that
 * nothing was compiled or re-ingested, and `commit` still runs the real row writes, the real
 * `afterCommit` and the real `sources/<slug>.md` projection. The one double is the `DatabaseHandle`
 * — `execute` answers an empty result set and `transaction` runs its callback on the same handle,
 * the repo's existing pattern for constructing a dimension without a database
 * (`packages/api/src/dimensions/port.test.ts`). The `DimensionsPort` is the service's own seam, the
 * same one `services/ingest/resolution-hold.test.ts` uses.
 *
 * The held document is deliberately eccentric: a re-compile could not reproduce it byte for byte,
 * so a `sources/held-doc.md` that matches it is proof the artifact was replayed rather than
 * regenerated (S11).
 *
 * ## Why every refusal is asserted together with what it left behind
 *
 * S2 is "exactly once" and S3 is "it does not commit", and both are claims about ABSENCE. A case
 * that only asserted the thrown error would pass against an implementation that committed and then
 * complained, so each refusal also states the commit count, the files under `sources/` and the
 * acceptances on disk.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";

import { createWikiStoreDimension } from "../../dimensions/wiki/database.js";
import type { StoredWikiWrite } from "../../dimensions/wiki/store-dimension.js";
import type { CommittedWrite, Dimension, DimensionInput, PreparedWrite } from "../../dimensions/types.js";
import type { DimensionsPort } from "../../sdk/core-types.js";
import { PENDING_RESOLUTIONS_DIR } from "../../utils/constants.js";
import { LockBusyError } from "../../utils/lock.js";
import { tryWithOrdinaryMutationLock } from "../../utils/mutation-lock.js";
import { findAcceptance } from "./acceptance-store.js";
import {
  InvalidPendingResolutionInputError,
  createPendingResolution,
  readPendingResolution,
  type CreatePendingResolutionInput,
} from "./pending-store.js";
import {
  ResolutionRefusedError,
  justifyPendingResolution,
  listPendingResolutionsForStack,
  rejectPendingResolution,
} from "./resolution-actions.js";

/** The Stack every fixture writes to. */
const STACK_ID = "11111111-1111-4111-8111-111111111111";
/** A Stack nothing here writes to, so a listing can prove it is scoped. */
const OTHER_STACK_ID = "22222222-2222-4222-8222-222222222222";
/** The justification a decision must state, non-empty and trimmed (S2, S4). */
const MOTIVE = "the two claims describe different releases of the same product";
/** The body the human reviewed; held verbatim since the block (S11). */
const HELD_BODY = "the body the human reviewed, held verbatim since the block";
/** The held document, frontmatter included, exactly as the block captured it. */
const HELD_DOCUMENT = `---\ntitle: Held Doc\n---\n\n${HELD_BODY}\n`;
/** The prepared write the block holds: plain JSON, so it survives on disk (S8). */
const HELD_ARTIFACT: StoredWikiWrite = {
  input: {
    source: "https://example.test/held",
    title: "Held Doc",
    document: HELD_DOCUMENT,
    body: HELD_BODY,
  },
  slug: "held-doc",
  writeStatus: "created",
};
/**
 * The `cck:` key a pending record is planted with.
 *
 * A literal, because the wiki mints no `cck:` key of its own: the only way such a key reaches this
 * store is a human writing the record by hand, and the read path must judge that record rather than
 * refuse it. The derivation lives in `@repo/foundation`, which this suite does not need to re-prove.
 */
const CONTRADICTION_KEY = "cck:de1b33f04cbff87d";
/** The `ev1:` fingerprint such a record covers: a contradiction's evidence is not empty. */
const CONTRADICTION_FINGERPRINT = "ev1:e19b2080a0b33372";
/** The per-finding remediation the record carries to the decision surface (S9). */
const REMEDIATION = [
  {
    findingId: "wf:00000000000000a1",
    whatIsWrong: "sources/alpha.md asserts a value that sources/beta.md denies",
    whatMustChange: "correct the claim in one of the two documents, then re-ingest it",
  },
];
/** A token that is a valid filename, so only a record's CONTENT can be what is refused. */
const PLANTED_TOKEN = "res_00000000000000000000000000";
/** Every scratch project root this suite created, removed in teardown. */
const roots: string[] = [];

afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A fresh, real project root under the system temp directory. */
async function makeRoot(): Promise<string> {
  const parent = await mkdtemp(path.join(os.tmpdir(), "resolution-actions-"));
  roots.push(parent);
  const root = path.join(parent, "project");
  await mkdir(root);
  return root;
}

/** The record filenames the pending directory holds; an absent directory holds none. */
async function recordFiles(root: string): Promise<readonly string[]> {
  const entries = await readdir(path.join(root, PENDING_RESOLUTIONS_DIR)).catch(() => [] as string[]);
  return [...entries].sort();
}

/** The files under `sources/`, or none when a refusal never created the directory. */
async function sourceFiles(root: string): Promise<readonly string[]> {
  return [...(await readdir(path.join(root, "sources")).catch(() => [] as string[]))].sort();
}

/** Plant one record file by hand, so a case controls the bytes the read path is handed. */
async function plantRecord(root: string, body: Record<string, unknown>): Promise<void> {
  const dir = path.join(root, PENDING_RESOLUTIONS_DIR);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${String(body["token"])}.json`), JSON.stringify(body), "utf8");
}

/** One complete planted record, so each planting case varies only the field it names. */
function plantedBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    token: PLANTED_TOKEN,
    stackId: STACK_ID,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    status: "pending",
    resolutionKeys: [CONTRADICTION_KEY],
    evidenceFingerprints: [CONTRADICTION_FINGERPRINT],
    findingIds: ["wf:00000000000000a1"],
    remediation: REMEDIATION,
    artifact: HELD_ARTIFACT,
    ...overrides,
  };
}

/** One complete creation input, so each case varies only the field it names. */
function blockedInput(root: string, overrides: Partial<CreatePendingResolutionInput> = {}): CreatePendingResolutionInput {
  return {
    root,
    stackId: STACK_ID,
    resolutionKeys: [CONTRADICTION_KEY],
    evidenceFingerprints: [CONTRADICTION_FINGERPRINT],
    findingIds: ["wf:00000000000000a1"],
    remediation: REMEDIATION,
    artifact: HELD_ARTIFACT,
    env: {},
    ...overrides,
  };
}

/** One held block, created through the store's real creation path. */
function blockedRecord(root: string, overrides: Partial<CreatePendingResolutionInput> = {}) {
  return createPendingResolution(blockedInput(root, overrides));
}

/** What the recording dimension observed, so "nothing compiled" is a number. */
interface RunLog {
  /** How many times `prepare` ran — the seam that would run extraction and embeddings. */
  prepares: number;
  /** How many times `commit` ran. */
  commits: number;
}

/** A handle that answers no rows and runs a transaction on itself. */
function fakeDatabase(): DatabaseHandle {
  const db: DatabaseHandle = {
    execute: () => Promise.resolve([] as never),
    transaction: <T>(run: (tx: DatabaseHandle) => Promise<T>) => run(db),
  };
  return db;
}

/** The shipping wiki dimension, recording the two calls that decide whether a compile ran. */
function recordingDimension(inner: Dimension, log: RunLog): Dimension {
  return {
    name: inner.name,
    prepare: (input: DimensionInput): Promise<PreparedWrite> => {
      log.prepares += 1;
      return inner.prepare(input);
    },
    commit: (prepared: PreparedWrite, scope?: { readonly tx: unknown }): Promise<CommittedWrite> => {
      log.commits += 1;
      return inner.commit(prepared, scope);
    },
    discard: () => inner.discard({ unchanged: false, handle: HELD_ARTIFACT }),
    forget: (source: string): Promise<void> => inner.forget(source),
  };
}

/** The dimensions port a caller supplies, over the real dimension bound to a scratch root. */
function wikiPort(root: string): { readonly port: DimensionsPort<Dimension>; readonly log: RunLog } {
  const log: RunLog = { prepares: 0, commits: 0 };
  const real = createWikiStoreDimension({ db: fakeDatabase(), stackId: STACK_ID, root });
  return { log, port: { resolve: () => [recordingDimension(real, log)] } };
}

/** The refusal one action produced, asserted to be this module's typed refusal. */
async function refusalOf(run: Promise<unknown>): Promise<ResolutionRefusedError> {
  const error = await run.then(() => null, (thrown: unknown) => thrown);
  expect(error, "the action resolved instead of refusing").toBeInstanceOf(ResolutionRefusedError);
  return error as ResolutionRefusedError;
}

/**
 * Assert what a justify published, so one case can state the publish without repeating the reads.
 *
 * @param root - Project root the artifact landed under.
 * @param outcome - What the justify reported.
 */
async function expectPublished(root: string, outcome: { readonly artifactPath: string }): Promise<void> {
  expect(outcome.artifactPath).toBe(path.join(root, "sources", "held-doc.md"));
  expect(await readFile(outcome.artifactPath, "utf-8")).toBe(HELD_DOCUMENT);
  expect(await sourceFiles(root)).toEqual(["held-doc.md"]);
}

/**
 * Assert the artifact was REPLAYED: one commit, and no `prepare` — the only seam that runs a model.
 *
 * @param log - What the recording dimension observed.
 */
function expectReplayed(log: RunLog): void {
  expect(log.commits).toBe(1);
  expect(log.prepares).toBe(0);
}

describe("justify commits the held artifact without re-running the compile (S2, S11)", () => {
  it("writes the held document verbatim, prepares nothing, and records the decision", async () => {
    const root = await makeRoot();
    const record = await blockedRecord(root);
    const { port, log } = wikiPort(root);

    const outcome = await justifyPendingResolution(root, { token: record.token, motive: MOTIVE, port });

    await expectPublished(root, outcome);
    expectReplayed(log);
    expect(outcome.accepted.map((accepted) => accepted.resolutionKey)).toEqual([
      CONTRADICTION_KEY,
    ]);
    expect(outcome.findingIds).toEqual(["wf:00000000000000a1"]);
    expect((await readPendingResolution(root, record.token))?.status).toBe("resolved");
  }, 30_000);

  it("stores the fingerprint captured at block time byte for byte (S10)", async () => {
    const root = await makeRoot();
    const record = await blockedRecord(root);
    const { port } = wikiPort(root);

    await justifyPendingResolution(root, { token: record.token, motive: MOTIVE, port });

    const acceptance = await findAcceptance(root, STACK_ID, CONTRADICTION_KEY);
    expect(acceptance?.evidenceFingerprint).toBe(record.evidenceFingerprints[0]);
    expect(acceptance?.evidenceFingerprint).toBe(CONTRADICTION_FINGERPRINT);
    expect(acceptance?.motive).toBe(MOTIVE);
  }, 30_000);

  it("resolves a finding that names no contradiction on its own fallback key (S1)", async () => {
    const root = await makeRoot();
    const record = await blockedRecord(root, {
      resolutionKeys: ["wf:00000000000000b2"],
      evidenceFingerprints: [""],
      findingIds: ["wf:00000000000000b2"],
    });
    const { port } = wikiPort(root);

    const outcome = await justifyPendingResolution(root, { token: record.token, motive: MOTIVE, port });

    const acceptance = await findAcceptance(root, STACK_ID, "wf:00000000000000b2");
    expect(outcome.accepted).toHaveLength(1);
    // The acceptance still carries evidence: the fingerprint of an EMPTY evidence set.
    expect(acceptance?.evidenceFingerprint).toMatch(/^ev1:[0-9a-f]{16}$/);
    expect(acceptance?.evidenceFingerprint).toBe(outcome.accepted[0]?.evidenceFingerprint);
  }, 30_000);
});

describe("a decision is taken exactly once per token (S2)", () => {
  it("refuses a second justify of the same token and commits nothing", async () => {
    const root = await makeRoot();
    const record = await blockedRecord(root);
    const { port, log } = wikiPort(root);
    await justifyPendingResolution(root, { token: record.token, motive: MOTIVE, port });

    const error = await refusalOf(
      justifyPendingResolution(root, { token: record.token, motive: "a second decision", port }),
    );

    expect(error.reason).toBe("not-pending");
    expect(log.commits).toBe(1);
    expect(await sourceFiles(root)).toEqual(["held-doc.md"]);
  }, 30_000);

  it("refuses a concurrent justify as busy while the mutation lock is held, and consumes nothing", async () => {
    const root = await makeRoot();
    const record = await blockedRecord(root);
    const { port, log } = wikiPort(root);

    // The justify runs while ANOTHER mutation of the same project holds the lock, which is the
    // window in which two justifies would otherwise both read `pending` and both commit.
    const held = await tryWithOrdinaryMutationLock(root, () =>
      justifyPendingResolution(root, { token: record.token, motive: MOTIVE, port }).then(
        () => null,
        (thrown: unknown) => thrown,
      ),
    );
    if (held.busy) throw new Error("the outer holder could not take the project lock");

    expect(held.value).toBeInstanceOf(LockBusyError);
    // A busy refusal consumed nothing: the token still says `pending`, and no page was published —
    // the decision was deferred, not taken.
    expect([log.commits, await sourceFiles(root)]).toEqual([0, []]);
    expect((await readPendingResolution(root, record.token))?.status).toBe("pending");

    // And once the lock is free the very same decision goes through, exactly once.
    const outcome = await justifyPendingResolution(root, { token: record.token, motive: MOTIVE, port });
    await expectPublished(root, outcome);
    expect(log.commits).toBe(1);
  }, 30_000);
});

describe("reject writes nothing and names what must change (S3)", () => {
  it("commits nothing, records no acceptance, and returns the per-finding remediation", async () => {
    const root = await makeRoot();
    const record = await blockedRecord(root);

    const outcome = await rejectPendingResolution(root, { token: record.token, motive: MOTIVE });

    expect(outcome.remediation).toHaveLength(1);
    for (const entry of outcome.remediation) {
      expect(entry.whatMustChange.trim()).not.toBe("");
      expect(entry.whatMustChange).not.toBe(entry.whatIsWrong);
    }
    expect(outcome.nextStep).toContain("re-ingest");
    expect(await sourceFiles(root)).toEqual([]);
    for (const key of record.resolutionKeys) {
      expect(await findAcceptance(root, STACK_ID, key)).toBeNull();
    }
    expect((await readPendingResolution(root, record.token))?.status).toBe("rejected");
  }, 30_000);
});

describe("an expired token is refused by both actions (S12)", () => {
  it("refuses justify and reject, and commits nothing", async () => {
    const root = await makeRoot();
    const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const record = await blockedRecord(root, { now: twoDaysAgo });
    const { port, log } = wikiPort(root);

    const justifyError = await refusalOf(
      justifyPendingResolution(root, { token: record.token, motive: MOTIVE, port }),
    );
    const rejectError = await refusalOf(
      rejectPendingResolution(root, { token: record.token, motive: MOTIVE }),
    );

    expect(justifyError.reason).toBe("expired");
    expect(rejectError.reason).toBe("expired");
    expect(log.commits).toBe(0);
    expect(await sourceFiles(root)).toEqual([]);
    expect((await readPendingResolution(root, record.token))?.status).toBe("pending");
  }, 30_000);
});

describe("a malformed token is refused by both actions and creates nothing", () => {
  it("refuses a traversal token without touching the filesystem", async () => {
    const root = await makeRoot();
    const { port, log } = wikiPort(root);
    const escape = "../../etc/passwd";

    const justifyError = await refusalOf(
      justifyPendingResolution(root, { token: escape, motive: MOTIVE, port }),
    );
    const rejectError = await refusalOf(rejectPendingResolution(root, { token: escape, motive: MOTIVE }));

    expect(justifyError.reason).toBe("malformed-token");
    expect(rejectError.reason).toBe("malformed-token");
    expect(log.commits).toBe(0);
    expect(await readdir(root)).toEqual([]);
  }, 30_000);
});

describe("a record that cannot be resolved is refused, never silently accepted", () => {
  it("refuses a record whose artifact was never stored", async () => {
    const root = await makeRoot();
    await plantRecord(root, plantedBody({ artifact: undefined }));
    const { port, log } = wikiPort(root);

    const error = await refusalOf(
      justifyPendingResolution(root, { token: PLANTED_TOKEN, motive: MOTIVE, port }),
    );

    expect(error.reason).toBe("unresolvable-record");
    expect(log.commits).toBe(0);
    expect(await sourceFiles(root)).toEqual([]);
  }, 30_000);

  it("refuses to create a record whose fingerprints do not align with its keys", async () => {
    const root = await makeRoot();
    const error = await createPendingResolution(
      blockedInput(root, { evidenceFingerprints: [] }),
    ).then(() => null, (thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(InvalidPendingResolutionInputError);
    expect((error as InvalidPendingResolutionInputError).field).toBe("evidenceFingerprints");
    expect(await recordFiles(root)).toEqual([]);
  });

  it("refuses to read one, so justify refuses it too", async () => {
    const root = await makeRoot();
    await plantRecord(root, plantedBody({ evidenceFingerprints: [] }));
    const { port } = wikiPort(root);

    expect(await readPendingResolution(root, PLANTED_TOKEN)).toBeNull();
    const error = await refusalOf(
      justifyPendingResolution(root, { token: PLANTED_TOKEN, motive: MOTIVE, port }),
    );
    expect(error.reason).toBe("unresolvable-record");
  }, 30_000);
});

describe("a decision states its motive", () => {
  it("refuses a blank motive before anything is committed", async () => {
    const root = await makeRoot();
    const record = await blockedRecord(root);
    const { port, log } = wikiPort(root);

    const error = await refusalOf(
      justifyPendingResolution(root, { token: record.token, motive: "   ", port }),
    );

    expect(error.reason).toBe("missing-motive");
    expect(log.commits).toBe(0);
    expect(await sourceFiles(root)).toEqual([]);
  }, 30_000);
});

describe("the pending list a surface reads exposes the decision without the artifact", () => {
  it("lists this Stack's pending records only, with no held artifact", async () => {
    const root = await makeRoot();
    const mine = await blockedRecord(root);
    await blockedRecord(root, { stackId: OTHER_STACK_ID });

    const list = await listPendingResolutionsForStack(root, STACK_ID);

    expect(list.map((entry) => entry.token)).toEqual([mine.token]);
    expect(list[0]).toMatchObject({
      stackId: STACK_ID,
      resolutionKeys: mine.resolutionKeys,
      findingIds: mine.findingIds,
    });
    expect(list[0]?.createdAt).toBe(mine.createdAt);
    expect(list[0]?.expiresAt).toBe(mine.expiresAt);
    expect(list[0]?.remediation.map((entry) => entry.findingId)).toEqual(["wf:00000000000000a1"]);
    expect(Object.keys(list[0] ?? {})).not.toContain("artifact");
  }, 30_000);
});
