/**
 * @file packages/wiki/src/services/ingest/resolution-hold.test.ts
 * @description T6 (S1, S4, S12): the ingest SERVICE, not the coordinator, is what makes a blocked
 * ingest resolvable — it owns the pending-resolution store, so it is the only layer that can
 * serialize a prepared write and reach durable storage.
 *
 * ## Why the assertions are a FILE on disk and a token, not "did a function run"
 *
 * S4's requirement is about what survives the response: "the justification may arrive via api or
 * mcp", so the record has to be durable BEFORE the throw, and every handle has to be released
 * after it. Both halves are observable without a database: the refusal carries `pending.token`,
 * `.llmwiki/pending-resolutions/<token>.json` exists with the held artifact, and the fakes report
 * that every handle was released while no projection ever reached disk.
 *
 * ## Why a fake dimension and an injected port
 *
 * The wiki dimension that ships is Postgres-backed, and the half of this task that matters is the
 * one around the verdict: `prepare` runs, both compiles commit inside ONE transaction, the verdict
 * refuses, and that transaction is what rolls back. An port injected through the service's own seam
 * therefore proves the wiring exactly — the handle the coordinator holds is the value that lands in
 * the record — while the assertions stay about behaviour rather than about a row count.
 *
 * ## Why the `HIGH` is reported by a `kg` double
 *
 * The wiki dimension has no `HIGH` tier: its findings are `MEDIUM` or `LOW`, a classifier's are
 * wiki-origin and REPORT ONLY, and only a `kg`-origin `HIGH` may refuse an ingest
 * (`BLOCKING_DIMENSIONS` in `dimensions/coordinator.ts`). `kg.relationship-cycle` in
 * `packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts` DOES declare `HIGH` today via `lintKgStack`;
 * a finding reaches `HIGH` only when a rule wrote `threat`, never by `severity` inference. This file
 * invents no rule: the `kg` double below supplies it, as `test/lint-threat-blocking.test.ts` does.
 *
 * ## Why the file-authority path is pinned HERE
 *
 * `service.ts`'s `authority.kind === "file"` branch classifies its document exactly as the
 * row-backed path does, and still refuses nothing: a `HIGH` a classifier supplies there is REPORTED
 * and the source is written anyway, because the wiki has no blocking tier.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PENDING_RESOLUTIONS_DIR } from "../../utils/constants.js";
import { IngestBlockedByThreat } from "../../dimensions/coordinator.js";
import type { DimensionsPort } from "../../sdk/core-types.js";
import type { CommittedWrite, Dimension, DimensionInput, PreparedWrite } from "../../dimensions/types.js";
import type { StoredWikiWrite } from "../../dimensions/wiki/store-dimension.js";
import type { LintResult } from "../../linter/types.js";
import { ingestSourceWithDimensions } from "./service.js";
import {
  InvalidPendingResolutionInputError,
  createPendingResolution,
  readPendingResolution,
  type CreatePendingResolutionInput,
} from "../resolution/pending-store.js";

/** The token suffix the mocked minter returns while a case pins an unusable mint. */
const ulidOverride = vi.hoisted(() => ({ suffix: null as string | null }));

// The mint is the ONE input this store derives rather than receives, so an empty or blank source
// is only reachable by controlling it. Every other case takes the real minter (the `??` below).
vi.mock("../../utils/ulid.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../utils/ulid.js")>();
  return { ...actual, ulid: () => ulidOverride.suffix ?? actual.ulid() };
});

/** A real Stack id, so the authority is settled by the caller and never by a database. */
const STACK_ID = "11111111-1111-4111-8111-111111111111";

/** Enough body to clear the ingest's minimum source length. */
const BODY = "A document whose ingest is asked to write it, long enough to clear the minimum length.";

/** Every directory this suite created, removed in teardown so no scratch state survives. */
const parents: string[] = [];

afterEach(async () => {
  ulidOverride.suffix = null;
  for (const dir of parents.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** One project root plus a source file OUTSIDE it, both under one scratch parent. */
async function makeProject(): Promise<{ root: string; source: string }> {
  const parent = await mkdtemp(path.join(os.tmpdir(), "resolution-hold-"));
  parents.push(parent);
  const root = path.join(parent, "project");
  await mkdir(root);
  const source = path.join(parent, "held-doc.md");
  await writeFile(source, BODY, "utf-8");
  return { root, source };
}

/** The record filenames the pending directory holds; an absent directory holds none. */
async function pendingRecords(root: string): Promise<readonly string[]> {
  const entries = await readdir(path.join(root, PENDING_RESOLUTIONS_DIR)).catch(() => [] as string[]);
  return [...entries].sort();
}

/** The entries of one directory, or none when it was never created. */
async function entriesOrNone(dir: string): Promise<readonly string[]> {
  return [...(await readdir(dir).catch(() => [] as string[]))].sort();
}

/** What the fake wiki dimension recorded about its own write lifecycle. */
interface WriteRecord {
  /** How many times `commit` ran. A refused run still committed, so this stays at one. */
  commits: number;
  /** How many times `discard` ran. A held refusal releases the handle once. */
  discards: number;
}

/** A fresh recorder. */
function newRecord(): WriteRecord {
  return { commits: 0, discards: 0 };
}

/** The prepared write the fake points at; the shape `commit` consumes and the record holds. */
function heldArtifact(input: DimensionInput): StoredWikiWrite {
  return { input, slug: "held-doc", writeStatus: "created" };
}

/** A `wiki` dimension that prepares a real handle and records what the coordinator asked of it. */
function fakeWikiDimension(record: WriteRecord, root: string): Dimension {
  return {
    name: "wiki",
    prepare: async (input: DimensionInput): Promise<PreparedWrite> => ({
      unchanged: false,
      handle: heldArtifact(input),
    }),
    commit: async (): Promise<CommittedWrite> => {
      record.commits += 1;
      return {
        idempotencyKey: "fake-wiki",
        summary: "wiki:created",
        writeStatus: "created",
        afterCommit: async () => ({ artifactPath: path.join(root, "sources", "held-doc.md") }),
      };
    },
    discard: async (): Promise<void> => {
      record.discards += 1;
    },
    forget: async (): Promise<void> => undefined,
  };
}

/**
 * A `kg` dimension that reports the findings a case is about, and writes nothing itself.
 *
 * The blocking tier lives here and nowhere else: a `kg`-origin `HIGH` is the only finding that may
 * form a verdict. It prepares a handle anyway, because a released handle is one of the facts a
 * refused run has to show.
 *
 * @param findings - What this run's own lint reports over the state its commit wrote.
 * @returns A dimension satisfying the port, with no storage behind it.
 */
function fakeKgDimension(findings: readonly LintResult[]): Dimension {
  return {
    name: "kg",
    prepare: async (): Promise<PreparedWrite> => ({ unchanged: true, handle: { dimension: "kg" } }),
    commit: async (): Promise<CommittedWrite> => ({
      idempotencyKey: "fixture-kg",
      summary: "kg:committed",
      findings,
    }),
    discard: async (): Promise<void> => undefined,
    forget: async (): Promise<void> => undefined,
  };
}

/** The dimensions this run may write, as the caller's own port would answer. */
function portOf(...dimensions: readonly Dimension[]): DimensionsPort<Dimension> {
  return { resolve: () => [...dimensions] };
}

/** A blocking finding: a `HIGH` threat, so the record holds the ingest (S1). */
function blockingFinding(): LintResult {
  return {
    rule: "fixture-contradiction",
    severity: "error",
    threat: "HIGH",
    file: "sources/held-doc.md",
    message: "alpha states one value while beta states another",
    // The provenance a HELD block requires (`odd/tasks/wiki-hold-structural-refusal.md` S1): this
    // fixture is a semantic contradiction, which is the only kind of finding a resolution record can
    // name. Cast because `LintResult` declares no `tier` — the wiki reads provenance per RULE — while
    // a finding the KG reports carries one, and the hold's predicate reads it off the value.
    tier: "provider-judgement",
  } as LintResult;
}

/** A yellow finding: it must still commit, because only `review` refuses (S1). */
function mediumFinding(): LintResult {
  return {
    rule: "fixture-medium",
    severity: "error",
    threat: "MEDIUM",
    file: "sources/held-doc.md",
    message: "the document could be clearer",
  };
}

/**
 * Run one row-backed ingest through the service, returning the failure rather than throwing.
 *
 * @param root - Project root.
 * @param source - The source file to ingest.
 * @param record - The recorder the fake wiki dimension writes into.
 * @param findings - What the run's `kg` dimension reports, so the verdict has something to act on.
 * @returns The rejection reason, or `null` when the ingest resolved.
 */
async function runIngest(
  root: string,
  source: string,
  record: WriteRecord,
  findings: readonly LintResult[],
): Promise<unknown> {
  // `process.env` on purpose: the coordinator opens its transaction on the handle this service
  // built, so a run that COMMITS needs the worker's database. A refused run rolls that transaction
  // back, so both compiles run and the projection never does.
  return ingestSourceWithDimensions(
    root,
    source,
    undefined,
    process.env,
    { stackId: STACK_ID },
    portOf(fakeWikiDimension(record, root), fakeKgDimension(findings)),
  ).then(() => null, (error: unknown) => error);
}

/** The `pending` payload a refusal carries, asserted present before it is read. */
function pendingOf(error: unknown): { token: string; resolutionKeys: readonly string[] } {
  expect(error).toBeInstanceOf(IngestBlockedByThreat);
  const pending = (error as IngestBlockedByThreat).pending;
  expect(pending, "a blocked ingest with no pending payload is not resolvable").toBeDefined();
  return pending as { token: string; resolutionKeys: readonly string[] };
}

/** The record a token names, read back through the store's own public read path. */
function recordPath(root: string, token: string): string {
  return path.join(root, PENDING_RESOLUTIONS_DIR, `${token}.json`);
}

/** A valid creation input, so one case can vary exactly the field it is about. */
function creationInput(root: string): CreatePendingResolutionInput {
  return {
    root,
    stackId: STACK_ID,
    resolutionKeys: ["cck:0123456789abcdef"],
    findingIds: ["wf:0123456789abcdef"],
    remediation: [
      {
        findingId: "wf:0123456789abcdef",
        whatIsWrong: "the two documents state conflicting values",
        whatMustChange: "correct one of the two claims",
      },
    ],
    artifact: {
      input: { source: "https://example.test/a", title: "A", document: "---\ntitle: A\n---\n\nbody\n", body: "body" },
      slug: "a",
      writeStatus: "created",
    },
  };
}

/**
 * Assert a creation is refused for one named field AND that the refusal wrote nothing.
 *
 * @param input - The input to offer, which must be unusable in exactly one way.
 * @param field - The field the refusal must name.
 */
async function expectRefused(input: CreatePendingResolutionInput, field: string): Promise<void> {
  const error = await createPendingResolution(input).then(() => null, (thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(InvalidPendingResolutionInputError);
  expect((error as InvalidPendingResolutionInputError).field).toBe(field);
  expect(await pendingRecords(input.root)).toEqual([]);
}

beforeEach(() => {
  ulidOverride.suffix = null;
});

describe("a KG-origin HIGH threat blocking an ingest", () => {
  it("returns a token and leaves the blocked write durable on disk", async () => {
    const { root, source } = await makeProject();
    const record = newRecord();

    const error = await runIngest(root, source, record, [blockingFinding()]);
    const pending = pendingOf(error);

    expect(pending.token).toMatch(/^res_[A-Za-z0-9]+$/);
    // The store's own read path finds it again, which is what a decision surface will do.
    const stored = await readPendingResolution(root, pending.token);
    expect(stored).not.toBeNull();
    expect(stored?.status).toBe("pending");
    expect(stored?.stackId).toBe(STACK_ID);
    expect(stored?.resolutionKeys).toEqual(pending.resolutionKeys);
    // A wiki finding resolves on its own `wf:` id: the wiki mints no `cck:` key, and the field it
    // would have carried is gone.
    expect(stored?.resolutionKeys[0]?.startsWith("wf:")).toBe(true);
    expect(stored?.findingIds[0]?.startsWith("wf:")).toBe(true);
    // S9: two separate answers, neither of them empty and neither one the other.
    const remediation = stored?.remediation[0];
    expect(remediation?.whatIsWrong ?? "").not.toBe("");
    expect(remediation?.whatMustChange ?? "").not.toBe(remediation?.whatIsWrong);
    // The held artifact is the prepared write, serialized — the reason a justify need never
    // re-run the compile (S11).
    expect(stored?.artifact.slug).toBe("held-doc");
    expect(stored?.artifact.input.source).toBe(source);
    expect(stored?.artifact.writeStatus).toBe("created");

    // The compile ran and the refusal is that transaction's rollback, so no projection reached
    // disk and the handle was released.
    expect(record.commits).toBe(1);
    expect(record.discards).toBe(1);
    expect(await entriesOrNone(path.join(root, "sources"))).toEqual([]);
  }, 30_000);

  it("blocks again on a second attempt and leaves the first record untouched", async () => {
    const { root, source } = await makeProject();
    const first = pendingOf(await runIngest(root, source, newRecord(), [blockingFinding()]));
    const second = pendingOf(await runIngest(root, source, newRecord(), [blockingFinding()]));

    // Nothing is consulted or consumed by a second attempt: the human has still not answered.
    expect(second.token).not.toBe(first.token);
    expect(await pendingRecords(root)).toEqual([`${first.token}.json`, `${second.token}.json`].sort());
    expect(await readPendingResolution(root, first.token)).not.toBeNull();
  }, 30_000);
});

describe("an ingest nothing refuses", () => {
  it("commits exactly as before when there are no findings", async () => {
    const { root, source } = await makeProject();
    const record = newRecord();

    const error = await runIngest(root, source, record, []);

    expect(error).toBeNull();
    expect(record.commits).toBe(1);
    expect(record.discards).toBe(0);
    // No record, no token, no block: the store is not touched at all.
    expect(await pendingRecords(root)).toEqual([]);
  }, 30_000);

  it("commits a MEDIUM-only set, because only `review` holds the write", async () => {
    const { root, source } = await makeProject();
    const record = newRecord();

    const error = await runIngest(root, source, record, [mediumFinding()]);

    expect(error).toBeNull();
    expect(record.commits).toBe(1);
    expect(await pendingRecords(root)).toEqual([]);
  }, 30_000);

  it("discards an expired pending record instead of keeping it forever", async () => {
    const { root, source } = await makeProject();
    // Blocked 48 h ago, so its 24 h TTL ran out before this attempt (S12).
    const expired = await createPendingResolution({
      ...creationInput(root),
      now: new Date(Date.now() - 48 * 60 * 60 * 1000),
    });
    expect(await pendingRecords(root)).toEqual([`${expired.token}.json`]);

    const error = await runIngest(root, source, newRecord(), []);

    expect(error).toBeNull();
    expect(await pendingRecords(root)).toEqual([]);
  }, 30_000);
});

describe("the file-authority ingest path classifies without blocking (S1)", () => {
  it("reports the HIGH its classifier named and still writes straight through", async () => {
    const { root, source } = await makeProject();

    // No Stack named and no database configured, so this is the file mode. A wiki-origin `HIGH`
    // is REPORTED there and cannot refuse the run, which is the posture the row path already has.
    const outcome = await ingestSourceWithDimensions(root, source, undefined, {}, {}, undefined, {
      classifyThreats: () => [blockingFinding()],
    });

    expect(outcome.lint?.decision).toBe("proceed");
    expect(outcome.lint?.findings.map((finding) => finding.threat)).toEqual(["HIGH"]);
    expect(await entriesOrNone(path.join(root, "sources"))).toHaveLength(1);
    expect(await pendingRecords(root)).toEqual([]);
  }, 30_000);
});

describe("a creation input the store cannot use", () => {
  it("refuses an empty resolution key list", async () => {
    const { root } = await makeProject();
    await expectRefused({ ...creationInput(root), resolutionKeys: [] }, "resolutionKeys");
  });

  it("refuses a blank resolution key", async () => {
    const { root } = await makeProject();
    await expectRefused({ ...creationInput(root), resolutionKeys: ["   "] }, "resolutionKeys");
  });

  it("refuses a blank finding id", async () => {
    const { root } = await makeProject();
    await expectRefused({ ...creationInput(root), findingIds: [""] }, "findingIds");
  });

  it("refuses a blank remediation entry", async () => {
    const { root } = await makeProject();
    const base = creationInput(root);
    await expectRefused(
      { ...base, remediation: [{ ...base.remediation[0], whatMustChange: " " }] },
      "remediation",
    );
  });

  it("refuses a blank stack id", async () => {
    const { root } = await makeProject();
    await expectRefused({ ...creationInput(root), stackId: " " }, "stackId");
  });

  it("refuses a record with no held artifact to commit", async () => {
    const { root } = await makeProject();
    await expectRefused({ ...creationInput(root), artifact: undefined }, "artifact");
  });

  it("refuses an empty token source", async () => {
    const { root } = await makeProject();
    // `res_` with no suffix would name a record ANY later mint could overwrite.
    ulidOverride.suffix = "";
    await expectRefused(creationInput(root), "token");
  });
});

describe("the pending record a justified block would commit", () => {
  it("holds the artifact as plain JSON a later decision can replay", async () => {
    const { root } = await makeProject();
    const record = await createPendingResolution(creationInput(root));

    const raw = await readFile(recordPath(root, record.token), "utf-8");
    expect(JSON.parse(raw).artifact).toEqual(creationInput(root).artifact);
  });
});
