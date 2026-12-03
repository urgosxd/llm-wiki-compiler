/**
 * @file packages/api/src/host/api-source-retraction-both-dimensions.test.ts
 * @description `DELETE /stacks/:stackId/sources/:identity` must remove a source's traces in BOTH
 * dimensions. `odd/tasks/delete-source-both-dimensions.md`, T1 (S1-S6).
 *
 * ## Why this file ingests, and the sibling suites do not
 *
 * `api-source-retraction.test.ts` seeds one `stack_documents` row with SQL and stops at the `202`,
 * so it can only see the graph dimension: a seeded row is not an ingest, and an ingest is what
 * writes the OTHER dimension's rows (`wiki.source_documents`, the chunk ledger, the pages). The
 * claim here is about a source that really arrived, so both dimensions are populated by the real
 * `POST /api/ingest` and the removal is the real `DELETE`.
 *
 * ## The wiki read, and why it is TWO reads
 *
 * `wiki_status` is called as the registered MCP tool (`buildServer` + `callTool`, the pattern
 * `test/mcp-server.test.ts` uses), which reports the source's page as ORPHANED — the tool's own
 * way of saying the page's only owning source is no longer live (S1). But `WikiStatus.sources`
 * counts the selected on-disk `sources/` listing (`status/collect.ts`), never the Stack's rows, so
 * the tool cannot answer "is THIS identity still live". The identity-level answer the tool itself
 * consumes is `withSourceDocuments(...).list()` (`page-source-seam.ts` -> `mcp/wiki-read-tools.ts`,
 * `wiki_status`), and that listing is read here for that reason.
 *
 * ## What it cannot reach (S6)
 *
 *  - A page whose every owner is gone is DELETED with its source (the retraction decision this
 *    file now pins): the case below asserts it leaves the served slugs, leaves `orphanedPages`
 *    (a removal is not a mark) and leaves the disk. A page still owned by a live source is
 *    untouched, which is what the survivor cases assert byte for byte.
 *  - `curated_links` and citations have no retraction path at all — nothing in the removal
 *    pipeline touches them — so they are named here and deliberately NOT asserted.
 *  - `document_chunks` and `kg_evidence` leave through `on delete cascade` from the removed
 *    `stack_documents` row (`kg/db/schema.sql:89`, `:624-625`), and NO public surface reads either
 *    table. Asserting them would mean a direct database read of a row this file could not attribute
 *    BY NAME to the removed source, so they are named here and deliberately NOT asserted.
 *  - An entity whose support drops to zero without being supported only by the removed source
 *    (kept as UNKNOWN by `source-forget.ts`) is a graph-vocabulary question this file leaves to the
 *    graph suites.
 */

// FIRST, and from the ONE module that owns this environment: the vendored config parses
// `process.env` at import time, so the provider double has to be in place before anything reads it.
import "../../../../test/dimensions/kg-runtime-provider-env.js";

import { stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isSettled } from "@repo/wiki/job-registry";
import type { IngestJob } from "@repo/wiki/job-types";
import { readIngestJob } from "@repo/wiki/job-store";
import { withSourceDocuments } from "../../../wiki/src/dimensions/wiki/page-source-seam.js";
import { extractedHashCount } from "./chunk-ledger-probe.js";
import {
  cleanupRetractionHosts,
  deleteSource,
  documentsFor,
  startRetractionHost,
  withDatabase,
  type HostWorld,
} from "./retraction-harness.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";
import {
  installFetchStub,
  setToolResponse,
  uninstallFetchStub,
} from "../../../llmwiki-kg/ts/src/core/extraction-harness.js";
import {
  conceptResponse,
  stubOwnerClosureProvider,
} from "../../../../test/fixtures/owner-closure-provider.js";
import { buildServer, callTool } from "../../../../test/fixtures/mcp-test-env.js";

vi.hoisted(() => {
  // The dimension switch defaults to `wiki` alone, so a run that did not name the graph dimension
  // would write no entities and there would be no graph half to prove.
  process.env["LLMWIKI_DIMENSIONS"] = "wiki,kg";
  delete process.env["TYPESAFE_API_KEY"];
});

/** The REAL `fetch`, taken before any provider double replaces the global (see the harness). */
const WIRE_FETCH = globalThis.fetch;

/** The one content type the mutation endpoints accept. */
const JSON_HEADERS = { "content-type": "application/json" } as const;

/** Source A's body. `ALFA` is the marker its concept answer is keyed on, not a claim about text. */
const ALFA_BODY = "El auditor revisa la norma ALFA y cita el informe del trimestre.\n";

/** Source B's body, disjoint from A's marker so each ingest gets its own concept. */
const BETA_BODY = "El auditor aprueba el informe BETA y menciona el sistema.\n";

/**
 * What the graph extraction double answers for source A.
 *
 * `norma` is A's alone. `auditor` and `informe` are named again by B's answer, so they must
 * survive. Both edges are stated only by A; the second one has two SURVIVING endpoints, so its
 * removal can only be the edge's own attribution and not an endpoint cascade.
 */
const ALFA_ANSWER = {
  triplets: [
    {
      subject: { type: "role", name: "auditor" },
      relation: { type: "revisa" },
      object: { type: "policy", name: "norma" },
    },
    {
      subject: { type: "role", name: "auditor" },
      relation: { type: "cita" },
      object: { type: "document", name: "informe" },
    },
  ],
  entities: [{ type: "policy", name: "norma" }],
};

/** What the graph extraction double answers for source B: the neighbour every case must keep. */
const BETA_ANSWER = {
  triplets: [
    {
      subject: { type: "role", name: "auditor" },
      relation: { type: "aprueba" },
      object: { type: "document", name: "informe" },
    },
    {
      subject: { type: "document", name: "informe" },
      relation: { type: "menciona" },
      object: { type: "system", name: "sistema" },
    },
  ],
  entities: [{ type: "system", name: "sistema" }],
};

/** The two filenames `stack_documents` records, which the document listing reports. */
const ALFA_FILE = "alfa";
const BETA_FILE = "beta";

/** The concept slugs the two ingests produce, and the names the graph stores. */
const ALFA_SLUG = "alfa";
const BETA_SLUG = "beta";
// Relation types are stored upper-cased by the graph's own consolidation, which is what the payload
// reports; entity names are stored as extracted.
const ALFA_EDGE = "auditor-REVISA->norma";
const ALFA_SHARED_EDGE = "auditor-CITA->informe";
const BETA_EDGE = "auditor-APRUEBA->informe";
const BETA_SOLE_EDGE = "informe-MENCIONA->sistema";

/** The `wiki_status` fields this file reads, as the tool answers them. */
interface StatusView {
  readonly pages: { readonly total: number };
  readonly orphanedPages: readonly string[];
}

/** One graph payload reduced to what a name-level assertion needs. */
interface GraphReading {
  readonly labels: readonly string[];
  readonly edges: readonly string[];
}

/** Everything measured on the same instruments, before and after the removal. */
interface Measurement {
  /** Document listing by filename — the public read. */
  readonly documents: readonly string[];
  /** Source A's `stack_documents` rows, by identity, through the harness probe. */
  readonly alfaDocuments: number;
  /** Source B's `stack_documents` rows, by identity. */
  readonly betaDocuments: number;
  /** Source A's chunk-reuse ledger rows. */
  readonly alfaLedger: number;
  /** Source B's chunk-reuse ledger rows. */
  readonly betaLedger: number;
  /** Live source identities, as the listing `wiki_status` consumes answers them. */
  readonly sources: readonly string[];
  /** Concept page slugs, as `/api/pages` serves them. */
  readonly pageSlugs: readonly string[];
  readonly status: StatusView;
  readonly graph: GraphReading;
}

/** A bound host plus the two source identities this Stack holds. */
interface World extends HostWorld {
  /** Source A, which the cases remove. Its identity IS the file path. */
  readonly alfa: string;
  /** Source B, the neighbour that must keep every row. */
  readonly beta: string;
}

// One Stack per case, installed in `process.env` and restored afterwards.
useStackEnv("api-source-both-dimensions");

/** Uninstall the provider doubles, then release every host and scratch root a case left. */
async function cleanupWorld(): Promise<void> {
  uninstallFetchStub();
  await cleanupRetractionHosts();
}

afterEach(cleanupWorld);

/** One request's status with its parsed body. */
interface WireAnswer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

/**
 * Boot a host over a scratch project holding both sources, with both provider seams doubled.
 *
 * The concept answer is keyed on the source TEXT, which the compile puts in the extraction system
 * prompt, so each source gets its own concept without counting calls: A's body carries `ALFA` and
 * B's never does.
 *
 * @returns The origin, the Stack and the two source identities.
 */
async function bootWorld(): Promise<World> {
  const world = await startRetractionHost("both-dims-", async (root) => {
    await writeFile(path.join(root, "alfa.md"), ALFA_BODY, "utf-8");
    await writeFile(path.join(root, "beta.md"), BETA_BODY, "utf-8");
    installFetchStub();
    stubOwnerClosureProvider((system) =>
      conceptResponse(system.includes("ALFA") ? "Alfa" : "Beta"),
    );
  });
  return {
    ...world,
    alfa: path.join(world.root, "alfa.md"),
    beta: path.join(world.root, "beta.md"),
  };
}

/** Point the extraction double at one answer, and only at it. */
function answerAs(answer: unknown): void {
  // The queue is per process and FIFO, so it is RESET per ingest: a leftover answer would be
  // consumed by the next ingest's own compile and silently decide its graph.
  uninstallFetchStub();
  installFetchStub();
  setToolResponse([answer, answer]);
}

/** Ingest one source through the real endpoint, compiled. */
async function ingest(world: World, source: string): Promise<WireAnswer> {
  const res = await WIRE_FETCH(
    `${world.origin}/api/ingest?stackId=${world.stackId}`,
    { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ source, compile: true }) },
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** Wait, bounded, until the job a `202` named stops moving. */
async function settleJob(world: World, jobId: string): Promise<IngestJob | undefined> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const job = await withDatabase((db) => readIngestJob(db, world.stackId, jobId));
    if (job === undefined || isSettled(job) || Date.now() > deadline) return job;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** The document listing the KG app serves, by filename. */
async function documentsOf(world: World): Promise<readonly string[]> {
  const res = await WIRE_FETCH(`${world.origin}/stacks/${world.stackId}/documents`);
  const rows = (await res.json()) as readonly Record<string, unknown>[];
  return rows.map((row) => String(row["filename"]));
}

/** The graph payload a graph view draws, reduced to labels and `from-type->to` edges. */
async function graphOf(world: World): Promise<GraphReading> {
  const res = await WIRE_FETCH(`${world.origin}/domain/kg/stacks/${world.stackId}/graph`);
  const body = (await res.json()) as {
    readonly nodes: readonly { readonly id: string; readonly label: string }[];
    readonly edges: readonly { readonly source: string; readonly target: string; readonly type: string }[];
  };
  const labelOf = new Map(body.nodes.map((node) => [node.id, node.label]));
  return {
    labels: body.nodes.map((node) => node.label),
    edges: body.edges.map(
      (edge) => `${labelOf.get(edge.source)}-${edge.type}->${labelOf.get(edge.target)}`,
    ),
  };
}

/** `wiki_status`, called as the registered MCP tool with the Stack the caller names. */
async function wikiStatus(world: World): Promise<StatusView> {
  const envelope = await callTool(buildServer(world.root), "wiki_status", {
    stackId: world.stackId,
  });
  return envelope.structuredContent?.result as StatusView;
}

/** The concept page slugs `/api/pages` serves for one Stack. */
async function pageSlugs(world: World): Promise<readonly string[]> {
  const res = await WIRE_FETCH(`${world.origin}/api/pages?stackId=${world.stackId}`);
  const body = (await res.json()) as { readonly pages?: readonly { readonly slug?: string }[] };
  return (body.pages ?? []).map((page) => String(page.slug));
}

/** Whether a page's `.md` artifact is on disk, checked rather than assumed. */
async function artifactExists(world: World, slug: string): Promise<boolean> {
  try {
    await stat(path.join(world.root, "wiki", "concepts", `${slug}.md`));
    return true;
  } catch {
    return false;
  }
}

/** The live source identities the row-backed listing answers with. */
async function liveSources(): Promise<readonly string[]> {
  return await withSourceDocuments(process.env, async (listing) =>
    listing === undefined ? [] : (await listing.list()).map((doc) => doc.sourceIdentity),
  );
}

/** Read every instrument once, so a before/after comparison is one object each side. */
async function measure(world: World): Promise<Measurement> {
  return {
    documents: await documentsOf(world),
    alfaDocuments: await documentsFor(world.alfa),
    betaDocuments: await documentsFor(world.beta),
    alfaLedger: await extractedHashCount(world.stackId, world.alfa),
    betaLedger: await extractedHashCount(world.stackId, world.beta),
    sources: await liveSources(),
    pageSlugs: await pageSlugs(world),
    status: await wikiStatus(world),
    graph: await graphOf(world),
  };
}

/**
 * Assert the ATTRIBUTION BASELINE (S4): every row the cases call absent afterwards is present now,
 * on the same instrument, named, and non-zero.
 */
function expectBaseline(world: World, before: Measurement): void {
  // Sorted, because the listing's own order is the store's and this file asserts membership.
  expect([...before.documents].sort()).toEqual([ALFA_FILE, BETA_FILE]);
  expect(before.alfaDocuments).toBe(1);
  expect(before.betaDocuments).toBe(1);
  expect(before.alfaLedger).toBeGreaterThan(0);
  expect(before.betaLedger).toBeGreaterThan(0);
  expect(before.sources).toEqual(expect.arrayContaining([world.alfa, world.beta]));
  expect(before.pageSlugs).toEqual(expect.arrayContaining([ALFA_SLUG, BETA_SLUG]));
  expect(before.status.orphanedPages).not.toContain(ALFA_SLUG);
  expect(before.graph.labels).toEqual(expect.arrayContaining(["auditor", "informe", "norma"]));
  expect(before.graph.edges).toEqual(
    expect.arrayContaining([ALFA_EDGE, ALFA_SHARED_EDGE, BETA_EDGE]),
  );
}

/** Ingest both sources into one Stack, assert the baseline, then run one case. */
async function withBothSources(run: (world: World, before: Measurement) => Promise<void>): Promise<void> {
  const world = await bootWorld();
  answerAs(ALFA_ANSWER);
  expect((await ingest(world, world.alfa)).status).toBe(200);
  answerAs(BETA_ANSWER);
  expect((await ingest(world, world.beta)).status).toBe(200);
  const before = await measure(world);
  expectBaseline(world, before);
  await run(world, before);
}

/** Remove source A through the real `DELETE`, and settle the reconciliation compile it enqueued. */
async function removeAlfa(world: World): Promise<void> {
  const answer = await deleteSource(world, world.alfa);
  expect(answer.status).toBe(202);
  expect(answer.body).toEqual({ deleted: world.alfa, jobId: expect.any(String) });
  const job = await settleJob(world, String(answer.body["jobId"]));
  expect(job !== undefined && isSettled(job)).toBe(true);
}

describe("the wiki dimension after a source is deleted (S1)", () => {
  it("stops reporting the removed source as a live source", async () => {
    await withBothSources(async (world, before) => {
      await removeAlfa(world);
      const after = await measure(world);

      // THE LISTING `wiki_status` consumes: A's row was live before (baseline asserts it is in
      // `before.sources`), and the listing now answers with the neighbour alone.
      expect(after.sources).toEqual([world.beta]);
      // THE TOOL: A's page lost its last owner, so it is GONE — not marked and served, and B's
      // page, which still has one, is neither removed nor reported orphaned.
      expect(after.status.orphanedPages).not.toContain(ALFA_SLUG);
      expect(after.status.orphanedPages).not.toContain(BETA_SLUG);
      // Deleted, never marked: the page leaves the served slugs and leaves the disk.
      expect(after.pageSlugs).not.toContain(ALFA_SLUG);
      expect(await artifactExists(world, ALFA_SLUG)).toBe(false);
      // What DID leave is the tool's own page count: exactly one page out of the two it counted
      // before the removal.
      expect(after.status.pages.total).toBe(before.status.pages.total - 1);
    });
  });
});

describe("the graph dimension after a source is deleted (S2)", () => {
  it("removes its document row, its ledger entries, and its sole-support entity and edges", async () => {
    await withBothSources(async (world, before) => {
      await removeAlfa(world);
      const after = await measure(world);

      // `stack_documents`: by filename through the public listing, and by IDENTITY through the
      // harness probe, because `DocumentResponse` carries no `storage_path` — the reason is
      // restated at `documentsFor`, where that raw read lives.
      expect([...before.documents].sort()).toEqual([ALFA_FILE, BETA_FILE]);
      expect(after.documents).toEqual([BETA_FILE]);
      expect(after.alfaDocuments).toBe(0);
      // The chunk-reuse ledger has NO public read — it is the cache that decides whether
      // extraction is paid for, not a surface a client observes — so it is read with
      // `extractedHashCount`, whose header names that absence.
      expect(after.alfaLedger).toBe(0);
      // Entities and edges by NAME, through the graph payload the graph view draws.
      expect(after.graph.labels).not.toContain("norma");
      expect(after.graph.edges).not.toContain(ALFA_EDGE);
      // Both of this edge's endpoints survive (B names them), so its removal is its own attribution.
      expect(after.graph.edges).not.toContain(ALFA_SHARED_EDGE);
    });
  });
});

describe("the second source after its neighbour is deleted (S3)", () => {
  it("keeps every row it had, and survives every shared entity and its own edges", async () => {
    await withBothSources(async (world, before) => {
      await removeAlfa(world);
      const after = await measure(world);

      expect(after.documents).toContain(BETA_FILE);
      expect(after.betaDocuments).toBe(before.betaDocuments);
      expect(after.betaLedger).toBe(before.betaLedger);
      expect(after.sources).toContain(world.beta);
      expect(after.pageSlugs).toEqual(expect.arrayContaining([BETA_SLUG]));
      // Its own entity and its own edges, by name; and the entities A also named.
      expect(after.graph.labels).toEqual(expect.arrayContaining(["sistema", "auditor", "informe"]));
      expect(after.graph.edges).toEqual(
        expect.arrayContaining([BETA_EDGE, BETA_SOLE_EDGE]),
      );
      // And CLOSED, not merely a membership: the fixture is deterministic, so the whole surviving
      // graph is knowable here — B's own entity and its own two edges, plus the two entities A also
      // named. A neighbour row that vanished without being named above would show up as a missing
      // member of this set rather than as a passing `arrayContaining`. Sorted, because the payload's
      // row order is the store's.
      expect([...after.graph.labels].sort()).toEqual(["auditor", "informe", "sistema"]);
      expect([...after.graph.edges].sort()).toEqual([BETA_EDGE, BETA_SOLE_EDGE].sort());
    });
  });
});

