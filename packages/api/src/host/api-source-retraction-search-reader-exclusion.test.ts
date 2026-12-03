/**
 * @file packages/api/src/host/api-source-retraction-search-reader-exclusion.test.ts
 * @description `odd/tasks/retraction-deletes-its-pages.md` T7 (S4): the reader `search_pages`
 * hydrates every selected ref through does not return a page whose row a retraction removed — and
 * does return one that still exists. Pinned WITHOUT a provider, so the evidence does not depend on
 * one being present.
 *
 * ## Why this pin exists at all
 *
 * S4 asks for `search_pages` → "does not reach it", literally. **The provider-backed take is owed**:
 * the ambient call is refused by the provider guard (`ensureProviderAvailable`,
 * `RETRACTION-DELETES-PAGES.log` `## T3`), and forced past it with `LLMWIKI_PROVIDER=offline` it
 * answers the same empty result before and after — a check that cannot fail, so it proves nothing.
 * This file pins the SAME CLAIM one layer below the provider, at the function the tool hydrates
 * through, and it is a SUBSTITUTE, not that evidence: it shows a removed page is not reachable from
 * the registry the tool reads, and it says nothing about what a ranking model does with a corpus.
 *
 * ## The function pinned, and why it is this one
 *
 * `search_pages` (`packages/wiki/src/mcp/wiki-read-tools.ts:174`-`:181`) RANKS with `pickSearchRefs`
 * and then HYDRATES with `loadSelectedRefs(root, refs, registrySource)`
 * (`packages/wiki/src/search/retrieval.ts:383`), which on a Stack reaches
 * `createRegistryPageSource(...).records` (`packages/wiki/src/dimensions/wiki/page-registry-source.ts:110`)
 * → `resolveRecordPairs` (`:259`). That last function is where a retired page stops being reachable:
 * it resolves ids against `wiki.pages` rows and drops every id with no row. No provider participates,
 * and no embedding store is needed for the page a ref names to be served or refused.
 *
 * ## What would make this pin fail — both halves are measured in one call
 *
 * The FILE branch of the same call is run here too, over a leftover artifact planted for the retired
 * slug after the removal settled. The row branch answers `["delta"]`; the file branch answers
 * `["gamma"]` from that artifact. So the pin fails if the row-backed hydration ever resolves a page
 * from `wiki/concepts/<slug>.md` instead of from its row — the branch `resolvePageRecord`
 * (`packages/wiki/src/utils/page-registry.ts:410`, the confined file read) implements — because
 * `gamma` would then be served from the planted file and `expect(after.rows).toEqual([SURVIVOR])`
 * would fail. It is not a check that cannot fail: the two branches disagree, in the same test.
 */
// FIRST, and from the ONE module that owns this environment: the vendored config parses
// `process.env` at import time, so the provider double has to be in place before anything reads it.
import "../../../../test/dimensions/kg-runtime-provider-env.js";

import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isSettled } from "@repo/wiki/job-registry";
import type { IngestJob } from "@repo/wiki/job-types";
import { withRegistrySource } from "../../../wiki/src/dimensions/wiki/page-source-seam.js";
import { isRefusal, withRequestEnv } from "../../../wiki/src/mcp/tenant-db.js";
import { loadSelectedRefs } from "../../../wiki/src/search/retrieval.js";
import type { SelectedPageRef } from "../../../wiki/src/search/retrieval.js";
import {
  cleanupRetractionHosts,
  deleteSource,
  seedDocumentRow,
  startRetractionHost,
  type HostWorld,
} from "./retraction-harness.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";
import {
  conceptResponse,
  stubOwnerClosureProvider,
} from "../../../../test/fixtures/owner-closure-provider.js";

// The wiki dimension alone: this case seeds the document rows it retracts, so no graph extraction is
// crossed and nothing here reaches a provider for anything but the compile's own page generation.
vi.hoisted(() => {
  delete process.env["TYPESAFE_API_KEY"];
});

/** The REAL `fetch`, taken before any provider double replaces the global (see the harness). */
const WIRE_FETCH = globalThis.fetch;

/** The slug the retracted source alone owns: the one that must not be reachable. */
const RETIRED = "gamma";
/** The slug a live source still owns: the page the same read must still return. */
const SURVIVOR = "delta";
/** The two sources, one concept answer each, so the two pages never merge. */
const RETIRED_FILE = "gamma.md";
const SURVIVOR_FILE = "delta.md";
const RETIRED_BODY = "El auditor revisa la norma GAMMA y cita el informe del trimestre.\n";
const SURVIVOR_BODY = "El equipo documenta la norma DELTA en su manual.\n";

/** The refs a ranking step hands to hydration: qualified ids, in selection order. */
const REFS: SelectedPageRef[] = [
  { pageId: `concepts/${RETIRED}`, slug: RETIRED, title: "Gamma", kind: "index" },
  { pageId: `concepts/${SURVIVOR}`, slug: SURVIVOR, title: "Delta", kind: "index" },
];

/** How long a case waits for the reconciliation job, and how often it asks. */
const JOB_WAIT_MS = 30_000;
const POLL_MS = 50;

useStackEnv("api-source-retraction-search-reader-exclusion");

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupRetractionHosts();
});

/**
 * Boot a host over a scratch project holding TWO sources, each resolving to its own concept.
 *
 * Two, because one page alone cannot tell "the reader excludes the removed page" from "the reader
 * returns nothing": the survivor is the falsifying half, and it must come back from the same call.
 *
 * @returns The origin, the Stack and the scratch root the sources live in.
 */
async function bootWorld(): Promise<HostWorld> {
  stubOwnerClosureProvider((system) =>
    system.includes("DELTA") ? conceptResponse("Delta") : conceptResponse("Gamma"));
  return await startRetractionHost("search-reader-", async (root) => {
    await writeFile(path.join(root, RETIRED_FILE), RETIRED_BODY, "utf-8");
    await writeFile(path.join(root, SURVIVOR_FILE), SURVIVOR_BODY, "utf-8");
  });
}

/**
 * Ingest one source through the real endpoint, compiled, so its page exists as a row.
 *
 * @param world - The host and Stack to address.
 * @param file - File name inside the scratch root.
 */
async function ingest(world: HostWorld, file: string): Promise<void> {
  const res = await WIRE_FETCH(`${world.origin}/api/ingest?stackId=${world.stackId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source: path.join(world.root, file), compile: true }),
  });
  expect(res.status).toBe(200);
}

/** The job's terminal tuple: the compile half, as the public job read last answered it. */
interface TerminalTuple {
  readonly stage: string;
  readonly status: string;
  readonly message: string;
}

/**
 * Wait for the job a `202` named to SETTLE, and answer with its terminal tuple.
 *
 * Throws rather than returning a still-running job: a pin that reads a page list out of a compile
 * that has not finished would be asserting about an unfinished run.
 *
 * @param world - The host and Stack to address.
 * @param jobId - The identity the `202` answered with.
 * @returns The tuple that names what the run did.
 */
async function settle(world: HostWorld, jobId: string): Promise<TerminalTuple> {
  const url = `${world.origin}/api/ingest/jobs/${jobId}?stackId=${world.stackId}`;
  const giveUpAt = Date.now() + JOB_WAIT_MS;
  for (;;) {
    const job = (await (await WIRE_FETCH(url)).json()) as IngestJob;
    if (isSettled(job)) {
      return {
        stage: String(job.compile.stage),
        status: String(job.compile.status),
        message: String(job.compile.message),
      };
    }
    if (Date.now() > giveUpAt) throw new Error(`job ${jobId} did not settle in ${JOB_WAIT_MS}ms`);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

/**
 * Hydrate the refs from the Stack's ROWS — the branch `search_pages` takes.
 *
 * Composed exactly as the tool composes it: the Stack is named by the argument (never inherited),
 * and the registry source is opened for that environment, so this cannot answer from a different
 * backend than the tool would.
 *
 * @param world - The host and Stack to address.
 * @returns The slugs the reader returned, in input order.
 */
async function hydrateFromRows(world: HostWorld): Promise<readonly string[]> {
  const loaded = await withRequestEnv(world.stackId, (env) =>
    withRegistrySource(env, (registrySource) => loadSelectedRefs(world.root, REFS, registrySource)),
  );
  if (isRefusal(loaded)) {
    throw new Error(`the reader refused the Stack: ${JSON.stringify(loaded)}`);
  }
  return loaded.map((record) => record.slug);
}

/**
 * Hydrate the same refs from FILES — the branch a project with no Stack takes.
 *
 * Here only as the falsifying control: it is the same function with one difference (no source), so
 * if it can return the retired slug from a planted artifact, a row-backed read that returned it
 * would be caught rather than silently accepted.
 *
 * @param world - The host and Stack whose scratch root holds the artifact.
 * @returns The slugs the file reader returned, in input order.
 */
async function hydrateFromFiles(world: HostWorld): Promise<readonly string[]> {
  return (await loadSelectedRefs(world.root, REFS, undefined)).map((record) => record.slug);
}

/**
 * Plant the leftover `.md` a project migrated off the file backend really has.
 *
 * Written AFTER the removal settled, so nothing in the removal can take it away: it exists to give
 * the FILE branch something to find, which is what makes the two branches disagree.
 *
 * @param root - Scratch project root.
 */
async function plantLeftoverArtifact(root: string): Promise<void> {
  const target = path.join(root, "wiki", "concepts", `${RETIRED}.md`);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, `---\ntitle: Gamma\n---\n\n${RETIRED_BODY}`);
  expect(await stat(target).then(() => true, () => false)).toBe(true);
}

describe("the reader search_pages hydrates through, after a retraction (S4)", () => {
  it("does not return the removed page, and still returns the page that exists", async () => {
    const world = await bootWorld();
    const retiredIdentity = path.join(world.root, RETIRED_FILE);
    const survivorIdentity = path.join(world.root, SURVIVOR_FILE);
    const retiredId = await seedDocumentRow(retiredIdentity, "hash-gamma-reader");
    await seedDocumentRow(survivorIdentity, "hash-delta-reader");
    await ingest(world, RETIRED_FILE);
    await ingest(world, SURVIVOR_FILE);
    // Non-vacuity: BOTH pages are served by this read BEFORE the retraction, so an empty answer
    // afterwards could not be the setup's doing.
    const before = { rows: await hydrateFromRows(world), files: await hydrateFromFiles(world) };
    expect(before.rows).toEqual([RETIRED, SURVIVOR]);
    // A Stack-backed compile writes no artifact, so the file branch genuinely holds nothing yet.
    expect(before.files).toEqual([]);

    const answer = await deleteSource(world, retiredId);
    expect(answer.status).toBe(202);
    const job = await settle(world, String(answer.body["jobId"]));
    await plantLeftoverArtifact(world.root);

    const after = { rows: await hydrateFromRows(world), files: await hydrateFromFiles(world) };
    process.stdout.write(`search-reader ${JSON.stringify({ before, after, job })}\n`);
    // THE PIN: the retired slug is absent from the reader's result, and the survivor is not.
    expect(after.rows).toEqual([SURVIVOR]);
    expect(after.rows).not.toContain(RETIRED);
    // THE FALSIFYING HALF: the same call over files DOES return the retired slug, from the planted
    // artifact. So the exclusion above is the removed row doing the work, not an empty corpus.
    expect(after.files).toEqual([RETIRED]);
  });
});
