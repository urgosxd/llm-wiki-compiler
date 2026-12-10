/**
 * @file packages/api/src/host/api-ingest-retraction.test.ts
 * @description T3 of `odd/tasks/source-removal-via-ingest.md` (S1, S4, S5, S6): the SAME ingest
 * endpoint RETRACTS an already-ingested source, and the removal is applied by a compile.
 *
 * ## Why every case drives the real route over real rows
 *
 * The claim this unit makes is about the endpoint and about the database, so neither side may be a
 * double. Each case boots the real host over a scratch project and a real Stack, ingests through
 * `POST /api/ingest`, retracts through the same route, and then reads `stack_documents`,
 * `ontology_entities` and `ontology_relationships` with SQL. A return value is never the evidence
 * for what the removal did: the endpoint measures its own counts from the database for exactly that
 * reason, and this file refuses to believe them.
 *
 * ## Why the graph counts filter `retired_at is null`
 *
 * A removal CLOSES a graph row's validity (`retired_at`, T11 of the KG event-sourced graph) instead
 * of deleting it, so the row is still there and the reads no longer serve it. `readRows` measures
 * what a client is SERVED — the same predicate every graph reader splices — which is the claim
 * these cases are about; the surviving row and its mark are measured in the KG's own suite, not
 * here. The document row is CLOSED too since S21e — `forgotten_at` is its mark — so its count
 * filters the mark for the same reason, and the row itself is asserted, present and closed, in
 * `kg-events/document-detach.test.ts`.
 *
 * ## Why the provider is a double and the deformation is not
 *
 * The ingest pays for chunking, embedding and extraction, so a run needs a provider; the stub
 * answers deterministically. What it decides is only what the model says. The rows, the retirement
 * and the counts are the production paths.
 *
 * ## Non-vacuity
 *
 * A row count of zero proves nothing on its own: an unbound read under forced row-level security
 * also answers zero. So the cases that assert an absence assert the PRESENCE first, on the same
 * instrument, in the same case.
 */

// FIRST, and from the ONE module that owns this environment: the vendored config parses
// `process.env` at import time, so the provider double has to be in place before anything reads it.
import "../../../../test/dimensions/kg-runtime-provider-env.js";

import { stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { buildViewerSnapshot } from "@repo/wiki/viewer-snapshot";
import { createDimensionsDatabase } from "@repo/wiki/dimensions-activation";
import { markSourceRetracted } from "../../../wiki/src/dimensions/wiki/source-documents-store.js";

vi.hoisted(() => {
  // The dimension switch defaults to `wiki` alone, so a run that did not name the graph dimension
  // would write no graph rows and the retirement would have nothing to retire.
  process.env["LLMWIKI_DIMENSIONS"] = "wiki,kg";
  delete process.env["TYPESAFE_API_KEY"];
});

import {
  installFetchStub,
  setToolResponse,
  uninstallFetchStub,
} from "../../../llmwiki-kg/ts/src/core/extraction-harness.js";
import { startHost } from "./server.js";
import type { HostHandle } from "./server.js";
import { scratchProjectRoot } from "../../../../test/fixtures/host-scratch.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";
import { buildServer, callTool } from "../../../../test/fixtures/mcp-test-env.js";
import {
  conceptResponse,
  stubOwnerClosureProvider,
} from "../../../../test/fixtures/owner-closure-provider.js";

/**
 * The REAL `fetch`, captured before any provider double replaces the global.
 *
 * `installFetchStub` answers `/embeddings` and `/chat/completions` and nothing else, so a request to
 * the host under test sent through the global would be answered by the double instead of by the
 * server. One reference, taken at import time, keeps the two wires apart.
 */
const WIRE_FETCH = globalThis.fetch;

/** The prose every case ingests; its bytes are irrelevant, the answer below is what fills the graph. */
const NOTE_BODY = "El informe cita la norma anterior. El auditor revisa el informe.\n";

/**
 * What the extraction double answers, so the ingest stores rows the removal must retire.
 *
 * Two answers are queued per case because TWO chat calls happen on a compiling ingest: the graph
 * dimension's extraction and the wiki compile's. Answering both keeps the case independent of which
 * one the stub serves first.
 */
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

/** The counts the removal is measured by, read straight from the three tables it must move. */
interface RemovalRows {
  readonly documents: number;
  readonly entities: number;
  readonly relationships: number;
}

/** What a Stack that has forgotten a source holds in those three tables. */
const NOTHING: RemovalRows = { documents: 0, entities: 0, relationships: 0 };

/**
 * What the extraction double answers for a SECOND source in the same Stack.
 *
 * It mentions every entity the first source's answer produces and states one edge of its own, so
 * after both ingests both of the first source's edge endpoints are still supported by a surviving
 * document: the retirement of that edge can only be the edge's OWN attribution.
 */
const SECOND_SOURCE_ANSWER = {
  triplets: [
    {
      subject: { type: "role", name: "auditor" },
      relation: { type: "aprueba" },
      object: { type: "document", name: "informe" },
    },
    {
      subject: { type: "role", name: "auditor" },
      relation: { type: "revisa" },
      object: { type: "policy", name: "norma anterior" },
    },
  ],
  entities: [{ type: "policy", name: "norma anterior" }],
};

/** One request's status with its parsed body. */
interface WireAnswer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

/** A world a case may act on: a bound host, a Stack, and the source file it names. */
interface World {
  readonly origin: string;
  readonly root: string;
  readonly stackId: string;
  readonly source: string;
  /** What the seeding ingest answered, so the unchanged-ingest case asserts the real answer. */
  readonly ingest: WireAnswer;
}

/** How a world's source is seeded before the case runs. */
interface WorldOptions {
  /** Whether the source is ingested at all; a refusal needs no ingested source. */
  readonly ingest?: boolean;
  /** The `compile` flag the seeding ingest sends. */
  readonly compile?: boolean;
}

// One Stack per case, installed in `process.env` and restored afterwards, so no case can read the
// rows of another and no Stack outlives the case that asked for it.
useStackEnv("api-ingest-retraction");

/** Every host and scratch root this file created, released in teardown. */
const hosts: HostHandle[] = [];
const roots: string[] = [];

/** Close every host and remove every scratch root a previous case left. */
async function cleanupWorlds(): Promise<void> {
  for (const host of hosts.splice(0)) await host.close();
  for (const root of roots.splice(0)) {
    await import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true }));
  }
}

afterEach(cleanupWorlds);

/** POST one ingest body to a world's Stack and answer its status with its parsed body. */
async function postIngest(world: Pick<World, "origin" | "stackId">, body: unknown): Promise<WireAnswer> {
  const res = await WIRE_FETCH(`${world.origin}/api/ingest?stackId=${world.stackId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** Ask a world's Stack to retract one source, with any extra request field a case wants. */
async function retract(
  world: World,
  source: string,
  extra: Record<string, unknown> = {},
): Promise<WireAnswer> {
  return postIngest(world, { source, retract: true, ...extra });
}

/**
 * Write the retraction mark by hand, as a first attempt that died between the mark and its compile.
 *
 * This is the ONE state the endpoint cannot produce on its own (it marks and then compiles in one
 * request), so it is the only way to prove the retry heals it: marked, and nothing retired.
 */
async function markByHand(world: World): Promise<void> {
  const { db, close } = createDimensionsDatabase();
  try {
    expect(await markSourceRetracted(db, world.stackId, world.source)).toBe(1);
  } finally {
    await close();
  }
}

/** One `count(*)` over what the removal must move out of the READS, on the suite's own handle. */
async function readRows(world: World): Promise<RemovalRows> {
  const { db, close } = createDimensionsDatabase();
  const count = async (statement: SQL): Promise<number> =>
    (await db.execute<{ n: number }>(statement))[0]?.n ?? 0;
  try {
    return {
      documents: await count(sql`select count(*)::int as n from stack_documents
        where stack_id = ${world.stackId} and storage_path = ${world.source}
          and forgotten_at is null`),
      entities: await count(sql`select count(*)::int as n from ontology_entities
        where stack_id = ${world.stackId} and retired_at is null`),
      relationships: await count(sql`select count(*)::int as n from ontology_relationships
        where stack_id = ${world.stackId} and retired_at is null`),
    };
  } finally {
    await close();
  }
}

/**
 * Build a world, optional-seed it, and run one case against it.
 *
 * @param run - The case, handed the bound world.
 * @param options - What the seeding ingest sends, when there is one.
 */
async function withWorld(
  run: (world: World) => Promise<void>,
  options: WorldOptions = {},
): Promise<void> {
  const root = await scratchProjectRoot("api-retraction-");
  roots.push(root);
  const source = path.join(root, "note.md");
  await writeFile(source, NOTE_BODY, "utf-8");
  // TWO provider seams, because a compiling ingest crosses two: the graph dimension asks the
  // vendored gateway (the fetch stub answers it), and the wiki compile asks its own Anthropic
  // client, which the fixture below answers without a credential or a socket.
  installFetchStub();
  stubOwnerClosureProvider(() => conceptResponse("Informe"));
  const handle = await startHost({
    viewerSnapshot: await buildViewerSnapshot(root),
    port: 0,
    projectRoot: root,
  });
  hosts.push(handle);
  try {
    const world = {
      origin: `http://${handle.host}:${handle.port}`,
      root,
      stackId: process.env["AKS_STACK_ID"] ?? "",
      source,
    };
    setToolResponse([NOTE_ANSWER, NOTE_ANSWER]);
    const ingest =
      options.ingest === false
        ? { status: 0, body: {} }
        : await postIngest(world, { source, compile: options.compile !== false });
    await run({ ...world, ingest });
  } finally {
    uninstallFetchStub();
  }
}

/** Assert the answer is an applied removal, at the status and in the shape the route documents. */
function expectRemoval(answer: WireAnswer, source: string): void {
  expect(answer.status).toBe(200);
  expect(answer.body["retraction"]).toMatchObject({ source, status: "removed" });
}

describe("a retraction the endpoint applies", () => {
  it("removes an ingested source and reports the compile that applied it", async () => {
    await withWorld(async (world) => {
      const answer = await retract(world, world.source);

      expectRemoval(answer, world.source);
      // The compile IS the deletion, so the answer carries the run that applied it.
      const compiled = answer.body["compiled"] as { deleted: number };
      expect(compiled.deleted).toBeGreaterThanOrEqual(1);
    });
  }, 120_000);

  it("leaves no document ROW IN THE READS and closes every graph row of that source", async () => {
    await withWorld(async (world) => {
      // Non-vacuity: the same instrument must see the rows BEFORE their validity is closed.
      expect(await readRows(world)).not.toEqual(NOTHING);

      expect((await retract(world, world.source)).status).toBe(200);

      expect(await readRows(world)).toEqual(NOTHING);
    });
  }, 120_000);
});

describe("a retraction of a source the Stack already settled", () => {
  it("answers already_retracted the second time, compiles, and moves no row", async () => {
    await withWorld(async (world) => {
      expect((await retract(world, world.source)).status).toBe(200);
      const settled = await readRows(world);

      const second = await retract(world, world.source);

      expect(second.status).toBe(200);
      expect(second.body["retraction"]).toEqual({
        source: world.source,
        status: "already_retracted",
        documentsRemoved: 0,
        entitiesRemoved: 0,
        relationshipsRemoved: 0,
      });
      // A retraction ALWAYS compiles, so the answer carries the run instead of a null one.
      expect(second.body["compiled"]).not.toBeNull();
      expect(await readRows(world)).toEqual(settled);
    });
  }, 120_000);

  it("removes a source that was ingested but never compiled", async () => {
    await withWorld(
      async (world) => {
        const answer = await retract(world, world.source);

        expectRemoval(answer, world.source);
        expect(answer.body["compiled"]).not.toBeNull();
      },
      { compile: false },
    );
  }, 120_000);
});

describe("a retraction the endpoint refuses, and the answer it never gives", () => {
  it("refuses a source this Stack never ingested, naming it", async () => {
    const unknown = "https://example.test/never-ingested";
    await withWorld(async (world) => {
      const answer = await retract(world, unknown);

      expect(answer.status).toBe(404);
      expect(answer.body["error"]).toMatchObject({ code: "source_not_ingested" });
      // The message names the Stack and the source, so a client can act without guessing.
      expect(String((answer.body["error"] as { message?: string }).message)).toContain(unknown);
    });
  }, 120_000);

  it("never carries a pending hold or a resolution token", async () => {
    await withWorld(async (world) => {
      const answer = await retract(world, world.source);

      expect(answer.status).toBe(200);
      // The WHOLE body: a future wiring that minted a hold would add a key and fail here.
      expect(Object.keys(answer.body).sort()).toEqual(["compiled", "retraction"]);
      expect(answer.body).not.toHaveProperty("pending");
      expect(JSON.stringify(answer.body)).not.toMatch(/res_/);
    });
  }, 120_000);

  it("refuses async and compile:false, because the compile IS the deletion", async () => {
    await withWorld(async (world) => {
      const asynchronous = await retract(world, world.source, { async: true });
      expect(asynchronous.status).toBe(400);
      expect(asynchronous.body["error"]).toEqual({
        code: "invalid_request",
        message: "a retraction is synchronous: it compiles before answering, so `async` cannot be set",
      });

      const uncompiled = await retract(world, world.source, { compile: false });
      expect(uncompiled.status).toBe(400);
      expect(uncompiled.body["error"]).toEqual({
        code: "invalid_request",
        message: "a retraction is applied by a compile: `compile` cannot be false",
      });
      // Both answered before the deletion existed: the source is still the Stack's.
      expect((await readRows(world)).documents).toBeGreaterThan(0);
    });
  }, 120_000);
});

describe("a removal a failed first attempt marked but never compiled", () => {
  it("applies the removal on the retry, because a retraction always compiles", async () => {
    await withWorld(async (world) => {
      // The state a crash between the mark and the compile leaves: marked, nothing retired.
      await markByHand(world);
      expect((await readRows(world)).entities).toBeGreaterThan(0);

      const answer = await retract(world, world.source);

      expect(answer.status).toBe(200);
      expect(answer.body["retraction"]).toMatchObject({ status: "already_retracted" });
      // The compile ran, so the rows the mark never retired are gone now: the self-heal.
      expect(await readRows(world)).toEqual(NOTHING);
      expect((answer.body["compiled"] as { deleted: number }).deleted).toBeGreaterThanOrEqual(1);
    });
  }, 120_000);
});

describe("a retract value that is not the boolean true", () => {
  it("refuses it by name instead of falling through to the ordinary ingest", async () => {
    await withWorld(async (world) => {
      expect((await retract(world, world.source)).status).toBe(200);

      // The ordinary ingest would REVIVE the source: a silently opposite success for a value the
      // client sent, which is not the leniency `compile` and `async` have.
      const answer = await postIngest(world, { source: world.source, retract: "true" });

      expect(answer.status).toBe(400);
      expect(answer.body["error"]).toEqual({
        code: "invalid_request",
        message: "`retract` must be the boolean `true`; received a string.",
      });
      // Refused before any write: the retracted source's rows did not come back.
      expect(await readRows(world)).toEqual(NOTHING);
    });
  }, 120_000);
});

describe("an edge only the retracted source stated", () => {
  it("retires it, and reports it exactly, though both its entities survive", async () => {
    await withWorld(async (world) => {
      // A second source in the SAME Stack. The stub's queue is FIFO for the whole world and the
      // wiki compile may not consume its own answer, so it is RESET here: only the second
      // source's answer may reach the graph extraction.
      const second = path.join(world.root, "second.md");
      await writeFile(second, "El auditor aprueba el informe.\n", "utf-8");
      uninstallFetchStub();
      installFetchStub();
      setToolResponse([SECOND_SOURCE_ANSWER, SECOND_SOURCE_ANSWER]);
      expect((await postIngest(world, { source: second, compile: true })).status).toBe(200);
      const before = await readRows(world);
      expect(before).toEqual({ documents: 1, entities: 3, relationships: 3 });

      const answer = await retract(world, world.source);

      expect(answer.status).toBe(200);
      // MEASURED, not reported by the route: the source's document row is gone and the edge it
      // alone stated is out of the reads (its row survives, closed), while every entity it shares
      // with the surviving source is still served.
      expect(await readRows(world)).toEqual({ documents: 0, entities: 3, relationships: 2 });
      // The edge is retired by its own attribution — both endpoints survive — and the number is
      // the count of edges the retirement retires, not the Stack-wide difference.
      expect(answer.body["retraction"]).toEqual({
        source: world.source,
        status: "removed",
        documentsRemoved: 1,
        entitiesRemoved: 0,
        relationshipsRemoved: 1,
      });
    });
  }, 120_000);
});

describe("the ordinary ingest, which this change must not move", () => {
  it("answers exactly as before, with no retraction key in the body", async () => {
    await withWorld(async (world) => {
      expect(world.ingest.status).toBe(200);
      expect(world.ingest.body).not.toHaveProperty("retraction");
      // The pre-existing ingest fields, unchanged in name and meaning.
      expect(world.ingest.body["source"]).toBe(world.source);
      expect(typeof world.ingest.body["filename"]).toBe("string");
      expect(world.ingest.body["writeStatus"]).toBe("created");
      expect(world.ingest.body["compiled"]).not.toBeNull();
    });
  }, 120_000);

  it("ingests ordinarily when retract is false, as it does when retract is absent", async () => {
    await withWorld(
      async (world) => {
        // A client that always serialises the field sends `false` for "do not retract". Refusing it
        // would take the ordinary ingest away from that client, so the two answers must agree.
        const answer = await postIngest(world, { source: world.source, retract: false });

        expect(answer.status).toBe(200);
        expect(answer.body).not.toHaveProperty("retraction");
        expect(answer.body["source"]).toBe(world.source);
        expect(answer.body["writeStatus"]).toBe("created");
        expect(answer.body["compiled"]).not.toBeNull();
        // The ingest really ran: the source is the Stack's, measured rather than assumed.
        expect((await readRows(world)).documents).toBe(1);
      },
      { ingest: false },
    );
  }, 120_000);
});

/** The concept the extraction double names, which the retracted source alone owns. */
const CONCEPT_SLUG = "informe";

/** One page as the host's per-Stack snapshot carries it: the slug and its raw frontmatter. */
interface ServedPage {
  readonly slug: string;
  readonly frontmatter: Record<string, unknown>;
}

/**
 * The pages `/api/pages` builds for one Stack, with the frontmatter its list row omits.
 *
 * The route serves `buildViewerSnapshot(root, env, { kind: "stack" })` and then projects each page
 * through `pageListRow`, which keeps the slug and the summary but NOT the raw frontmatter; and the
 * per-page route (`/api/page/:directory/:slug`, `handleApiPage`) serves the BOOT snapshot alone —
 * it takes no `stackId` and that snapshot was frozen before this case's ingest, so it cannot see a
 * page created afterwards. The existence half below is therefore read over HTTP exactly as a client
 * reads it, and the frontmatter half is read from the same snapshot builder the route itself calls,
 * one line inside it. Neither half invents a store.
 *
 * @param world - The world whose Stack to read.
 * @returns The Stack's pages.
 */
async function servedPages(world: World): Promise<readonly ServedPage[]> {
  const snapshot = await buildViewerSnapshot(world.root, process.env, {
    kind: "stack",
    stackId: world.stackId,
  });
  return snapshot.pages.map((page) => ({ slug: page.slug, frontmatter: page.frontmatter }));
}

/**
 * GET the bootstrap envelope `/api/pages` serves for one Stack.
 *
 * @param world - The world whose Stack to read.
 * @returns The parsed envelope.
 */
async function getPages(world: World): Promise<Record<string, unknown>> {
  const res = await WIRE_FETCH(`${world.origin}/api/pages?stackId=${world.stackId}`);
  return (await res.json()) as Record<string, unknown>;
}

describe("the wiki half of a retraction: the page its source alone owned is DELETED", () => {
  it("removes it from the listing, the by-slug read, the row store and the disk", async () => {
    await withWorld(async (world) => {
      // Non-vacuity on the same instruments: the page exists, UNMARKED, before the retraction.
      const before = await servedPages(world);
      expect(before.some((page) => page.slug === CONCEPT_SLUG)).toBe(true);
      expect(before.find((page) => page.slug === CONCEPT_SLUG)?.frontmatter["orphaned"]).not.toBe(true);
      const rowsBefore = await pageRowCount(world);
      expect(rowsBefore).toBeGreaterThan(0);

      expectRemoval(await retract(world, world.source), world.source);

      // Deleted, never marked: gone from the listing a client reads...
      const served = ((await getPages(world))["pages"] ?? []) as readonly { slug: string }[];
      expect(served.map((page) => page.slug)).not.toContain(CONCEPT_SLUG);
      // ...from the compile's own page set, which is the snapshot the route builds...
      expect((await servedPages(world)).some((page) => page.slug === CONCEPT_SLUG)).toBe(false);
      // ...from the by-slug read, which no longer answers for it...
      expect(await servedByReadPage(world)).toBe(false);
      // ...and from the row store, which is the half a mark would have LEFT in place.
      expect(await pageRowCount(world)).toBe(rowsBefore - 1);
      expect(await artifactExists(world)).toBe(false);
    });
  });
});

/**
 * How many `wiki.pages` rows the Stack holds.
 *
 * Read raw because NO public surface counts rows for a page that is gone: `/api/pages` lists what
 * survives, which is the claim itself, so it cannot also measure the half that must have left.
 *
 * @param world - The world whose Stack to count.
 */
async function pageRowCount(world: World): Promise<number> {
  const { db, close } = createDimensionsDatabase();
  try {
    const rows = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from wiki.pages where stack_id = ${world.stackId}`,
    );
    return rows[0]?.n ?? 0;
  } finally {
    await close();
  }
}

/** Whether the page's `.md` artifact is on disk, checked rather than assumed (S1's second half). */
async function artifactExists(world: World): Promise<boolean> {
  try {
    await stat(path.join(world.root, "wiki", "concepts", `${CONCEPT_SLUG}.md`));
    return true;
  } catch {
    return false;
  }
}

/** Whether `read_page` still serves the slug; a miss is the tool's own rejection naming it. */
async function servedByReadPage(world: World): Promise<boolean> {
  try {
    await callTool(buildServer(world.root), "read_page", {
      slug: CONCEPT_SLUG,
      stackId: world.stackId,
    });
    return true;
  } catch {
    return false;
  }
}
