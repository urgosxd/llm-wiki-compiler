/**
 * @file packages/api/src/host/api-source-retraction-coherence.test.ts
 * @description T2/T3 of `odd/tasks/e7-source-retraction.md` (S4, S5): retracting a source and
 * re-ingesting the SAME source must give the source and the graph it supports back — and must not
 * take the skip decision of a DIFFERENT, still-live source away.
 *
 * ## Why this file drives public surfaces and nothing else
 *
 * The claim is about the product's own flow, so every step is a request a client makes: an ingest
 * (`POST /api/ingest`), the retraction (`DELETE /stacks/:stackId/sources/:identity`), the job read a
 * poller uses (`GET /api/ingest/jobs/:jobId`), the document listing (`GET /stacks/:stackId/documents`)
 * and the graph payload (`GET /domain/kg/stacks/:stackId/graph`). No case reads a table directly: a
 * test that inspected the ledger would prove the ledger moved, not that the product recovered.
 *
 * ## Why the graph is the decisive assertion
 *
 * A re-ingest can complete with no error and still write an EMPTY graph, because the chunk-hash
 * ledger answers "already extracted" while the rows those extractions produced are gone. "It did not
 * throw" is therefore not evidence; the evidence is that the entities and edges are back, read
 * through the surface a graph view uses.
 *
 * ## Why the SECOND case exists, and what it is measuring
 *
 * The ledger's key includes the source identity, so retracting one source must not cost another live
 * source its skip decision. The only observation of "the skip decision was kept" is what the run
 * SPENT, and the extraction harness counts exactly that: `toolCalls()` is the instrument five
 * existing suites already use for this question. It is a test double rather than a product route,
 * and it is named here rather than presented as a public read.
 *
 * ## Why this file keeps its own request helpers
 *
 * The provider double replaces the global `fetch`, so the host must be addressed through the
 * reference captured before it was installed. `test/fixtures/host-retraction.js` calls the global,
 * which is right for a suite with no double installed and wrong here.
 */
import "../../../../test/dimensions/kg-runtime-provider-env.js";

import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isSettled } from "@repo/wiki/job-registry";
import type { IngestJob } from "@repo/wiki/job-types";
import {
  cleanupRetractionHosts,
  startRetractionHost,
  type HostWorld,
} from "../../../../test/fixtures/host-retraction.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";
import {
  installFetchStub,
  setToolResponse,
  toolCalls,
  uninstallFetchStub,
} from "../../../llmwiki-kg/ts/src/core/extraction-harness.js";
import {
  conceptResponse,
  stubOwnerClosureProvider,
} from "../../../../test/fixtures/owner-closure-provider.js";

vi.hoisted(() => {
  // The dimension switch defaults to `wiki` alone, and this story is about the graph dimension.
  process.env["LLMWIKI_DIMENSIONS"] = "wiki,kg";
  delete process.env["TYPESAFE_API_KEY"];
});

/**
 * The REAL `fetch`, taken before any provider double replaces the global.
 *
 * `installFetchStub` answers `/embeddings` and `/chat/completions` and nothing else, so requests to
 * the host under test must not travel through the global once the stub is installed.
 */
const WIRE_FETCH = globalThis.fetch;

/**
 * A note long enough to split into more than one 1024-token chunk.
 *
 * Two chunks are what makes the SECOND case meaningful: the twin can only share a chunk HASH with
 * the retracted source if there is more than one chunk, and the sentences carry their index so no
 * two chunks of one note are identical text.
 */
const NOTE_BODY = Array.from(
  { length: 100 },
  (_unused, index) =>
    `El auditor revisa el informe numero ${index + 1} y cita la norma anterior en el anexo ${index + 1}.`,
).join(" ");

/** The twin's body: the note plus one sentence that no earlier chunk can reach. */
const TWIN_BODY = `${NOTE_BODY} El anexo final menciona una fecha distinta.`;

/** What the extraction double answers, so an ingest stores entities and one edge. */
const NOTE_ANSWER = {
  triplets: [
    {
      subject: { type: "document", name: "informe" },
      relation: { type: "cita" },
      object: { type: "policy", name: "norma anterior" },
    },
  ],
  entities: [{ type: "role", name: "auditor" }],
};

/** A bound host, the Stack it serves, and the two source identities a case may name. */
interface World extends HostWorld {
  /** The source identity under test, which is this source's `storage_path`. */
  readonly source: string;
  /** A second live source whose body shares the note's leading chunks. */
  readonly twin: string;
}

/** One request's status with its parsed body. */
interface WireAnswer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

// One Stack per case, installed in `process.env` and restored afterwards.
useStackEnv("api-source-coherence");

/** Uninstall the provider doubles, then release every host and scratch root a case left. */
async function cleanupWorld(): Promise<void> {
  uninstallFetchStub();
  await cleanupRetractionHosts();
}

afterEach(cleanupWorld);

/**
 * Boot a host over a scratch project holding the note and its twin.
 *
 * @returns The origin, the Stack and the two source identities (the files' paths).
 */
async function bootWorld(): Promise<World> {
  const world = await startRetractionHost("e7-coherence-", async (root) => {
    const source = path.join(root, "note.md");
    const twin = path.join(root, "mirror.md");
    await writeFile(source, NOTE_BODY, "utf-8");
    await writeFile(twin, TWIN_BODY, "utf-8");
    // TWO provider seams, because an ingest crosses two: the graph dimension asks the vendored
    // gateway (the fetch stub answers it) and the compile asks its own client (the fixture answers it).
    installFetchStub();
    // The extraction double answers in queue order, and the queue is per PROCESS; the surplus answers
    // exist so no call is left to a default the ingest would not survive.
    setToolResponse(Array.from({ length: 12 }, () => NOTE_ANSWER));
    stubOwnerClosureProvider(() => conceptResponse("Informe"));
  });
  return {
    ...world,
    source: path.join(world.root, "note.md"),
    twin: path.join(world.root, "mirror.md"),
  };
}

/** Ingest one source identity, compiled or not, and answer its status with its parsed body. */
async function ingest(world: World, source: string): Promise<WireAnswer> {
  const res = await WIRE_FETCH(`${world.origin}/api/ingest?stackId=${world.stackId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source, compile: false, async: true }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** Retract one source identity through the endpoint, as a client does. */
async function retract(world: World, source: string): Promise<WireAnswer> {
  const res = await WIRE_FETCH(
    `${world.origin}/stacks/${world.stackId}/sources/${encodeURIComponent(source)}`,
    { method: "DELETE" },
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** Read one job through the surface a poller uses. */
async function jobOf(world: World, jobId: string): Promise<Record<string, unknown>> {
  const res = await WIRE_FETCH(`${world.origin}/api/ingest/jobs/${jobId}?stackId=${world.stackId}`);
  return (await res.json()) as Record<string, unknown>;
}

/**
 * Wait, bounded, until a job's two halves stop moving.
 *
 * @param world - The host and Stack to address.
 * @param jobId - The identity a 202 named.
 * @returns The job as the read surface last answered it.
 */
async function settleJob(world: World, jobId: string): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const job = await jobOf(world, jobId);
    if (isSettled(job as unknown as IngestJob) || Date.now() > deadline) return job;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Ingest one source and wait for the job it answered with. */
async function ingestAndSettle(world: World, source: string): Promise<Record<string, unknown>> {
  const accepted = await ingest(world, source);
  expect(accepted.status).toBe(202);
  return settleJob(world, String(accepted.body["jobId"]));
}

/** The Stack's graph, read through the payload a graph view draws. */
async function graphOf(
  world: World,
): Promise<{ readonly nodes: readonly unknown[]; readonly edges: readonly unknown[] }> {
  const res = await WIRE_FETCH(`${world.origin}/domain/kg/stacks/${world.stackId}/graph`);
  return (await res.json()) as {
    readonly nodes: readonly unknown[];
    readonly edges: readonly unknown[];
  };
}

/** The Stack's document listing, as the public read answers it. */
async function documentsOf(world: World): Promise<readonly Record<string, unknown>[]> {
  const res = await WIRE_FETCH(`${world.origin}/stacks/${world.stackId}/documents`);
  return (await res.json()) as readonly Record<string, unknown>[];
}

/** Assert a settled job that neither half failed. */
function expectSucceeded(job: Record<string, unknown>): void {
  expect(isSettled(job as unknown as IngestJob)).toBe(true);
  expect((job["ingest"] as { readonly status: string }).status).not.toBe("failed");
  expect((job["compile"] as { readonly status: string }).status).not.toBe("failed");
}

describe("retract a source, then ingest the same source again (S4, S5)", () => {
  it("lists the source and the graph it supports again, with no refusal", async () => {
    const world = await bootWorld();

    expectSucceeded(await ingestAndSettle(world, world.source));
    // NON-VACUITY: the graph is read BEFORE the retraction on the same instrument, so a zero
    // afterwards cannot be an unbound read or a route that never answers.
    const before = await graphOf(world);
    expect(before.nodes.length).toBeGreaterThan(0);

    const removal = await retract(world, world.source);
    expect(removal.status).toBe(202);
    await settleJob(world, String(removal.body["jobId"]));

    const again = await ingest(world, world.source);
    expect(again.status).toBe(202);
    expect(again.body["error"]).toBeUndefined();
    expectSucceeded(await settleJob(world, String(again.body["jobId"])));

    // C: the listing holds the source again. The DTO carries `filename` (`storage_path` is not in
    // `DocumentResponse`), and that column holds the source's TITLE on the compiler path — the
    // basename without its extension, which is what the ingest derives.
    const documents = await documentsOf(world);
    expect(documents.map((document) => document["filename"])).toEqual(["note"]);

    // D: and the graph the source supports is back — the assertion that fails when the ledger
    // answers "already extracted" for rows this Stack no longer holds.
    const after = await graphOf(world);
    expect(after.nodes.length).toBeGreaterThan(0);
    expect(after.edges.length).toBeGreaterThan(0);
  });
});

describe("a live twin that shares the retracted source's leading chunks (S4 blast radius)", () => {
  it("keeps its skip decision, so the retraction bills no second extraction", async () => {
    const world = await bootWorld();
    expectSucceeded(await ingestAndSettle(world, world.source));
    expectSucceeded(await ingestAndSettle(world, world.twin));
    // What the twin's own ingest cost, so the re-ingest below is measured as a DELTA.
    const spent = toolCalls();

    const removal = await retract(world, world.source);
    expect(removal.status).toBe(202);
    await settleJob(world, String(removal.body["jobId"]));

    expectSucceeded(await ingestAndSettle(world, world.twin));
    // THE NEGATIVE CASE, and the reason it is not a COST REGRESSION: the ledger's key carries the
    // SOURCE identity, so retracting one source cannot delete another source's rows even when the
    // two share a chunk hash. A twin that re-extracted here would be money spent, and this delta
    // would not be zero.
    expect(toolCalls() - spent).toBe(0);
    // And the twin's own graph is untouched by a retraction of a source it never was.
    const graph = await graphOf(world);
    expect(graph.nodes.length).toBeGreaterThan(0);
  });
});
