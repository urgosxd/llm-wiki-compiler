/**
 * @file packages/api/src/host/api-source-retraction.test.ts
 * @description T4 of `odd/tasks/e7-source-retraction.md` (S1, S2, S3, S6): the compiler host
 * serves `DELETE /stacks/:stackId/sources/:identity`, over a real listener, real rows and the
 * real job store.
 *
 * ## Why every case drives the bound listener
 *
 * The claim this unit makes is about ROUTING as much as about the handler: the compiler listener
 * hands every `/stacks` request to the KG sub-app before the mutation mount, so a test that called
 * the handler directly would prove nothing about whether a client can reach it. Each case sends a
 * real `DELETE` to the host and reads the stored effect.
 *
 * ## Why the rejected cases count rows
 *
 * A refusal that wrote nothing and a refusal that wrote nothing FOUND are the same answer unless the
 * count is taken twice, so each rejected case reads the Stack's document count and its job count
 * before the call and asserts the pair is identical afterwards — `expectRefusal` does exactly that
 * trio, so no case can check two of the three effects and quietly drop the third. The cases that
 * expect an absence also seed a row that must SURVIVE, so a zero is never mistaken for an unbound
 * read.
 */
import { afterEach, describe, expect, it } from "vitest";
import { isSettled } from "@repo/wiki/job-registry";
import { readIngestJob } from "@repo/wiki/job-store";
import type { IngestJob } from "@repo/wiki/job-types";
import {
  cleanupRetractionHosts,
  deleteSource,
  documentCount,
  documentsFor,
  expectRefusal,
  seedDocumentRow,
  seedRunningJob,
  startRetractionHost,
  storedRowCounts,
  withDatabase,
  type HostWorld,
} from "./retraction-harness.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";

// One Stack per case, installed in `process.env` and restored afterwards, so no case reads another's
// rows and the durable registry `startHost` builds writes into the Stack the case names.
useStackEnv("api-source-retraction");

/** The identity every case names. It carries a slash on purpose: an identity is a path or a URL. */
const IDENTITY = "notes/deep-dive.md";

afterEach(cleanupRetractionHosts);

/**
 * Run one request with no database NAMED in the environment, restoring it afterwards.
 *
 * `isDatabaseConfigured()` asks the resolver whether the OPERATOR named a database, reading the
 * process environment at call time. The two names that resolver accepts are removed for the length
 * of one request and put back in `finally`, so no other work in this worker can see the hole.
 *
 * @param run - The request to send.
 * @returns Whatever the request produced.
 */
async function withoutDatabase<T>(run: () => Promise<T>): Promise<T> {
  const saved = ["DATABASE_URL", "AKS_DATABASE_URL"].map(
    (name) => [name, process.env[name]] as const,
  );
  for (const [name] of saved) delete process.env[name];
  try {
    return await run();
  } finally {
    for (const [name, value] of saved) if (value !== undefined) process.env[name] = value;
  }
}

/** True when a body is the KG sub-app's FastAPI shape rather than the viewer's envelope. */
function isKgAnswer(body: unknown): boolean {
  const shaped = body as { readonly detail?: unknown; readonly error?: unknown } | null;
  return shaped?.detail !== undefined && shaped?.error === undefined;
}

/** Wait, bounded, until the job's two halves stop moving — what a poller of the 202 would see. */
async function settleJob(world: HostWorld, jobId: string): Promise<IngestJob | undefined> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const job = await withDatabase((db) => readIngestJob(db, world.stackId, jobId));
    if (job !== undefined && isSettled(job)) return job;
    if (Date.now() > deadline) return job;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("deleting one source (S1, S2)", () => {
  it("answers 202 with the deleted identity and a job the store holds", async () => {
    await seedDocumentRow(IDENTITY, "hash-deep-dive");
    const world = await startRetractionHost("e7-sources-");

    const answer = await deleteSource(world, IDENTITY);

    expect(answer.status).toBe(202);
    expect(answer.body).toEqual({ deleted: IDENTITY, jobId: expect.any(String) });
    // The row SURVIVES, closed (S21e): `documentCount` is the RAW stored count — a deceptively
    // small number is the point — and the SERVED answer is the sources read, which no longer lists
    // this identity (`api-source-identity-read.test.ts` pins that). A `0` here would be the cascade
    // this feature removed coming back as an expectation.
    expect(await documentCount()).toBe(1);
    expect(await documentsFor(IDENTITY)).toBe(0);
    // The job the 202 named is READ BACK, and it is the one that settles: a 202 naming a job the
    // store never held would be a promise nothing can keep.
    const job = await settleJob(world, String(answer.body["jobId"]));
    expect(job?.source).toBe(IDENTITY);
    expect(job !== undefined && isSettled(job)).toBe(true);
  });
});

describe("a source the Stack does not hold (S3)", () => {
  it("answers 404 and leaves the Stack's documents and jobs untouched", async () => {
    await seedDocumentRow("notes/other.md", "hash-other");
    const world = await startRetractionHost("e7-sources-");
    const before = await storedRowCounts();

    const answer = await deleteSource(world, "notes/missing.md");

    await expectRefusal(answer, 404, "source_not_found", before);
  });
});

describe("a job already in flight for the Stack (S3)", () => {
  it("answers 409 busy and deletes nothing and enqueues nothing", async () => {
    await seedDocumentRow(IDENTITY, "hash-deep-dive");
    await seedRunningJob(IDENTITY);
    const world = await startRetractionHost("e7-sources-");
    const before = await storedRowCounts();

    const answer = await deleteSource(world, IDENTITY);

    await expectRefusal(answer, 409, "busy", before);
  });
});

describe("an identity that resolves to two documents (S1)", () => {
  it("answers 409 ambiguous_source and leaves BOTH rows and the job count alone", async () => {
    await seedDocumentRow(IDENTITY, "hash-first-generation");
    await seedDocumentRow(IDENTITY, "hash-second-generation");
    const world = await startRetractionHost("e7-sources-");
    const before = await storedRowCounts();

    const answer = await deleteSource(world, IDENTITY);

    await expectRefusal(answer, 409, "ambiguous_source", before);
    expect(await documentCount()).toBe(2);
  });
});

describe("a host that names no database at all (S3)", () => {
  it("answers 503 retraction_requires_stack and deletes nothing", async () => {
    await seedDocumentRow(IDENTITY, "hash-deep-dive");
    const world = await startRetractionHost("e7-sources-");
    const before = await storedRowCounts();

    const answer = await withoutDatabase(() => deleteSource(world, IDENTITY));

    await expectRefusal(answer, 503, "retraction_requires_stack", before);
  });
});

describe("every other /stacks request, which stays the graph app's (D1)", () => {
  it("leaves a different method on this path and another DELETE to the KG sub-app", async () => {
    const world = await startRetractionHost("e7-sources-");
    const path = `/stacks/${world.stackId}/sources/${encodeURIComponent(IDENTITY)}`;

    const read = await fetch(`${world.origin}${path}`);
    expect(isKgAnswer(await read.json())).toBe(true);

    const other = await fetch(
      `${world.origin}/stacks/${world.stackId}/documents/${crypto.randomUUID()}`,
      { method: "DELETE" },
    );
    const otherBody = (await other.json()) as Record<string, unknown>;
    expect(otherBody["deleted"]).toBeUndefined();
    expect(isKgAnswer(otherBody)).toBe(true);
  });
});

describe("an identity the path cannot carry (S1)", () => {
  it("answers 400 and reads no row", async () => {
    const world = await startRetractionHost("e7-sources-");
    const before = await storedRowCounts();
    const res = await fetch(`${world.origin}/stacks/${world.stackId}/sources/%ZZ`, {
      method: "DELETE",
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: { code: "invalid_request", message: expect.any(String) },
    });
    expect(await storedRowCounts()).toEqual(before);
  });
});
