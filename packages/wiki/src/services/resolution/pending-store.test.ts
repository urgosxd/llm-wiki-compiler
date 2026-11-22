/**
 * @file packages/wiki/src/services/resolution/pending-store.test.ts
 * @description Behavioural pins for the durable pending-resolution store (S8, S12).
 *
 * Every assertion is about an OBSERVABLE FILE EFFECT — whether the record's file exists at
 * `.llmwiki/pending-resolutions/<token>.json`, what a caller reads back out of it, and whether
 * the directory is empty after a discard — never about how the store is structured inside. A
 * record read back is compared WHOLE, including the held artifact, because the artifact is the
 * reason the record exists: a round trip that dropped one field of it (the slug, the body) would
 * still pass a test that only checked the token.
 *
 * The TTL cases pin both directions of S12: the env override moves `expiresAt`, and an
 * unparseable or non-positive override falls back to the named 24 h default rather than to zero
 * (which would expire every record on the read that follows it).
 *
 * The traversal case is the security pin: the token becomes a FILENAME, so a token that is
 * refused must also be a token that created nothing anywhere on disk.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  DEFAULT_PENDING_RESOLUTION_TTL_MS,
  PENDING_RESOLUTIONS_DIR,
  PENDING_RESOLUTION_TTL_ENV_VAR,
} from "../../utils/constants.js";
import {
  InvalidPendingResolutionTokenError,
  createPendingResolution,
  discardPendingResolution,
  expirePendingResolutions,
  isExpired,
  listPendingResolutions,
  readPendingResolution,
  resolvePendingResolutionTtlMs,
  type CreatePendingResolutionInput,
} from "./pending-store.js";
import type { PendingResolution } from "./types.js";

/** Directories this suite created, removed in teardown so no scratch state survives. */
const roots: string[] = [];
/** The parent each project root lives under, so an escape target can be named precisely. */
const parents: string[] = [];

/** A fresh, realpath'd project root, plus the parent the traversal case escapes toward. */
async function makeRoot(): Promise<{ parent: string; root: string }> {
  const parent = await mkdtemp(path.join(os.tmpdir(), "pending-resolutions-"));
  const root = path.join(parent, "project");
  await mkdir(root);
  parents.push(parent);
  roots.push(path.join(parent));
  return { parent, root };
}

afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
  parents.length = 0;
});

/** The held artifact: a prepared write, and plain JSON by construction. */
const ARTIFACT = {
  input: {
    source: "https://example.test/a",
    title: "A",
    document: "---\ntitle: A\n---\n\nbody\n",
    body: "body",
  },
  slug: "a",
  writeStatus: "created",
} as const;

/** Where a token's record must land. */
function recordPath(root: string, token: string): string {
  return path.join(root, PENDING_RESOLUTIONS_DIR, `${token}.json`);
}

/** A token that is a valid filename, so only the record's CONTENT can be what is refused. */
const WELL_FORMED_TOKEN = "res_00000000000000000000000000";

/**
 * Plant one record file by hand, so a case can control the bytes a reader is handed.
 *
 * `.llmwiki` is local and sync-controllable, so a hand-edited record is a real input, and the
 * read path must refuse it rather than hand a half-record to a decision surface.
 */
async function plantRecord(root: string, body: unknown): Promise<void> {
  const dir = path.join(root, PENDING_RESOLUTIONS_DIR);
  await mkdir(dir, { recursive: true });
  await writeFile(recordPath(root, WELL_FORMED_TOKEN), JSON.stringify(body), "utf8");
}

/** One complete, readable record body, so each planting case varies only the field it names. */
function plantedBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    token: WELL_FORMED_TOKEN,
    stackId: "stack-a",
    createdAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2026-01-02T00:00:00.000Z",
    status: "pending",
    resolutionKeys: ["cck:0123456789abcdef"],
    findingIds: ["wf:00000000000000a1"],
    remediation: [
      { findingId: "wf:00000000000000a1", whatIsWrong: "wrong", whatMustChange: "change it" },
    ],
    artifact: ARTIFACT,
    ...overrides,
  };
}

/** One complete creation input, so each case varies only the field it names. */
function input(root: string, overrides: Partial<CreatePendingResolutionInput> = {}): CreatePendingResolutionInput {
  return {
    root,
    stackId: "stack-a",
    resolutionKeys: ["cck:0123456789abcdef", "wf:00000000000000a2"],
    findingIds: ["wf:00000000000000a1", "wf:00000000000000a2"],
    remediation: [
      {
        findingId: "wf:00000000000000a1",
        whatIsWrong: "the document asserts X while another source asserts not-X",
        whatMustChange: "remove the claim that X holds",
      },
    ],
    artifact: ARTIFACT,
    now: new Date("2026-01-01T00:00:00.000Z"),
    env: {},
    ...overrides,
  };
}

/** Every field of a stored record, as the test compares it. */
function expectFullRecord(record: PendingResolution): void {
  expect(record.stackId).toBe("stack-a");
  expect(record.status).toBe("pending");
  expect(record.resolutionKeys).toEqual(["cck:0123456789abcdef", "wf:00000000000000a2"]);
  expect(record.findingIds).toEqual(["wf:00000000000000a1", "wf:00000000000000a2"]);
  expect(record.remediation).toHaveLength(1);
  expect(record.artifact).toEqual(ARTIFACT);
}

describe("a pending resolution round trips through the disk", () => {
  it("writes the record where the token names it and reads every field back", async () => {
    const { root } = await makeRoot();
    const created = await createPendingResolution(input(root));

    expect(created.token).toMatch(/^res_[0-9A-Z]{26}$/);
    const onDisk = await readFile(recordPath(root, created.token), "utf8");
    expect(JSON.parse(onDisk)).toEqual(created);

    const read = await readPendingResolution(root, created.token);
    expect(read).not.toBeNull();
    expect(read).toEqual(created);
    expectFullRecord(read as PendingResolution);
  });

  it("mints a distinct token for each creation", async () => {
    const { root } = await makeRoot();
    const first = await createPendingResolution(input(root));
    const second = await createPendingResolution(input(root));

    expect(second.token).not.toBe(first.token);
    await expect(stat(recordPath(root, first.token))).resolves.toBeDefined();
    await expect(stat(recordPath(root, second.token))).resolves.toBeDefined();
    expect(await listPendingResolutions(root)).toHaveLength(2);
  });

  it("answers null for a token that was never created", async () => {
    const { root } = await makeRoot();
    await createPendingResolution(input(root));

    expect(await readPendingResolution(root, "res_00000000000000000000000000")).toBeNull();
  });

  it("answers an empty list for a project that never blocked", async () => {
    const { root } = await makeRoot();
    expect(await listPendingResolutions(root)).toEqual([]);
  });

  it("removes the record on discard", async () => {
    const { root } = await makeRoot();
    const created = await createPendingResolution(input(root));

    await discardPendingResolution(root, created.token);

    expect(await readPendingResolution(root, created.token)).toBeNull();
    expect(await listPendingResolutions(root)).toEqual([]);
    await expect(stat(recordPath(root, created.token))).rejects.toThrow();
  });
});

describe("a record's expiry is stamped from the TTL configuration", () => {
  it("takes expiresAt from the 24 h default when no override is set", async () => {
    const { root } = await makeRoot();
    const created = await createPendingResolution(input(root));

    expect(Date.parse(created.createdAt)).toBe(Date.parse("2026-01-01T00:00:00.000Z"));
    expect(Date.parse(created.expiresAt) - Date.parse(created.createdAt))
      .toBe(DEFAULT_PENDING_RESOLUTION_TTL_MS);
    expect(DEFAULT_PENDING_RESOLUTION_TTL_MS).toBe(24 * 60 * 60 * 1000);
  });

  it("respects the TTL env override", async () => {
    const { root } = await makeRoot();
    const created = await createPendingResolution(
      input(root, { env: { [PENDING_RESOLUTION_TTL_ENV_VAR]: "60000" } }),
    );

    expect(Date.parse(created.expiresAt) - Date.parse(created.createdAt)).toBe(60_000);
  });

  it("falls back to the default for an unparseable or non-positive override", () => {
    for (const raw of ["", "  ", "not-a-number", "0", "-5", "Infinity"]) {
      expect(resolvePendingResolutionTtlMs({ [PENDING_RESOLUTION_TTL_ENV_VAR]: raw }))
        .toBe(DEFAULT_PENDING_RESOLUTION_TTL_MS);
    }
    expect(resolvePendingResolutionTtlMs({})).toBe(DEFAULT_PENDING_RESOLUTION_TTL_MS);
    expect(resolvePendingResolutionTtlMs({ [PENDING_RESOLUTION_TTL_ENV_VAR]: "900000" })).toBe(900_000);
  });
});

describe("expiry discards only what is past its TTL", () => {
  it("leaves a live record alone and discards an expired one", async () => {
    const { root } = await makeRoot();
    const created = await createPendingResolution(
      input(root, { env: { [PENDING_RESOLUTION_TTL_ENV_VAR]: "60000" } }),
    );
    const live = new Date(Date.parse(created.expiresAt) - 1);
    const past = new Date(Date.parse(created.expiresAt));

    expect(isExpired(created, live)).toBe(false);
    expect(await expirePendingResolutions(root, live)).toBe(0);
    expect(await listPendingResolutions(root)).toHaveLength(1);

    expect(isExpired(created, past)).toBe(true);
    expect(await expirePendingResolutions(root, past)).toBe(1);
    await expect(stat(recordPath(root, created.token))).rejects.toThrow();
    expect(await listPendingResolutions(root)).toEqual([]);
  });
});

describe("a record is resolved by EVERY contradiction key it covers, so the list is validated", () => {
  it("reads a record that covers exactly one key", async () => {
    const { root } = await makeRoot();
    await plantRecord(root, plantedBody());

    const read = await readPendingResolution(root, WELL_FORMED_TOKEN);
    expect(read?.resolutionKeys).toEqual(["cck:0123456789abcdef"]);
  });

  it("refuses a record whose key list is empty", async () => {
    const { root } = await makeRoot();
    await plantRecord(root, plantedBody({ resolutionKeys: [] }));

    expect(await readPendingResolution(root, WELL_FORMED_TOKEN)).toBeNull();
    expect(await listPendingResolutions(root)).toEqual([]);
  });

  it("refuses a record holding a key that is not a non-empty string", async () => {
    const { root } = await makeRoot();
    for (const bad of [[], [""], [7], [null], "cck:0123456789abcdef"]) {
      await plantRecord(root, plantedBody({ resolutionKeys: bad }));
      expect(await readPendingResolution(root, WELL_FORMED_TOKEN)).toBeNull();
    }
    expect(await listPendingResolutions(root)).toEqual([]);
  });

  it("refuses a record that still carries only the singular resolution key", async () => {
    const { root } = await makeRoot();
    const { resolutionKeys, ...legacy } = plantedBody();
    await plantRecord(root, { ...legacy, resolutionKey: resolutionKeys });

    expect(await readPendingResolution(root, WELL_FORMED_TOKEN)).toBeNull();
  });
});

describe("a token is a filename, so it is validated before it is joined", () => {
  it("refuses a traversal token and creates nothing", async () => {
    const { parent, root } = await makeRoot();
    const escapeToken = "../../etc/passwd";
    const escapeTarget = path.join(parent, "etc", "passwd");

    await expect(readPendingResolution(root, escapeToken))
      .rejects.toBeInstanceOf(InvalidPendingResolutionTokenError);
    await expect(discardPendingResolution(root, escapeToken))
      .rejects.toBeInstanceOf(InvalidPendingResolutionTokenError);

    await expect(stat(escapeTarget)).rejects.toThrow();
    expect(await readdir(root)).toEqual([]);
  });
});
