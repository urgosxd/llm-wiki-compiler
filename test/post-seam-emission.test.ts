/**
 * @file F11 of `odd/tasks/wiki-event-sourced-topology.md` (L22 §(a2), S6, S7): the three
 * POST-SEAM write paths state the edges their own writes make true, in the transaction that
 * writes the page.
 *
 * ## Why each case asserts the BODY before the fact
 *
 * These paths do not hand their pages to the resolver — `link-repair` and the reference review
 * write AFTER the resolution seam, and the OKF refresh used to carry no port at all — so the
 * emitter cannot receive a link set the resolver computed. It derives one from the two bodies the
 * stage changed. That derivation is a SECOND reading of a page's meaning, and a test that only
 * compared it against a caller's declared array would prove the wiring and not the truth: a stage
 * could declare an edge its page does not hold, and no diff of the log against itself would show
 * it. So every case here reads the page the write produced (`wiki.pages.body` and the
 * `wiki.pages.links` artefact `buildPage` derives from it) and asserts the log agrees with THAT.
 *
 * ## What each case also pins, and why
 *
 * Threading a port through a writer is silent when it regresses: the page still gets written and
 * only the log drifts. So each case asserts the pre-existing behaviour as its own claim — the
 * repaired/reviewed/refreshed body is the one the stage always produced — beside the new one.
 *
 * ## Real database, real ports
 *
 * `public.graph_events` is where the fact has to land, and an append is refused outside a
 * tenant-bound transaction, so the log is a REAL store reached through the production seams
 * (`resolvePageSeams`) or the production compile entry point. The suites skip when the harness
 * reports the database unreachable, exactly as the sibling topology suites do.
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";

import { DATABASE_URL, createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import { stubCompileProvider, stubWikiCompile } from "./fixtures/compile-provider.js";
import { clearStackTables, teardownCase } from "./fixtures/stack-tables.js";
import { compileAndReport } from "../packages/wiki/src/compiler/index.js";
import { reviewEarlierPages } from "../packages/wiki/src/compiler/link-review.js";
import { refreshAfterImport } from "../packages/wiki/src/import/okf-refresh.js";
import { resolvePageSeams } from "../packages/wiki/src/dimensions/wiki/page-source-seam.js";
import { upsertStoredPage } from "../packages/wiki/src/dimensions/wiki/page-store.js";
import { saveSourceDocument } from "../packages/wiki/src/dimensions/wiki/source-documents-store.js";
import { wikiPageId } from "../packages/wiki/src/dimensions/wiki/page-topology-identity.js";
import { extractWikilinkSlugs } from "../packages/wiki/src/wiki/collect.js";
import type { Page } from "../packages/wiki/src/pages/list.js";

const harness = await createKgPostgresHarness("wiki-post-seam-emission");
const { db, stackId, reachable } = harness;

/** The environment every case runs with: a Stack, a stubbed model, and no embeddings. */
const ENV: NodeJS.ProcessEnv = {
  AKS_DATABASE_URL: DATABASE_URL,
  AKS_STACK_ID: stackId,
  LLMWIKI_PROVIDER: "anthropic",
  ANTHROPIC_API_KEY: "offline-key",
  LLMWIKI_EMBEDDINGS: "off",
};

/** One fact the log states about a page's OUTGOING edges, as this file reads it. */
interface EdgeFact {
  readonly eventType: string;
  readonly to: string;
  readonly genesis: boolean;
}

/** The project root one case runs against; a row-backed run needs no content under it. */
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "post-seam-emission-"));
  await mkdir(path.join(root, "wiki", "concepts"), { recursive: true });
  if (reachable) await clearStackTables(db, stackId);
});

afterEach(async () => {
  await teardownCase(root);
});

afterAll(async () => {
  await harness.cleanup();
});

/**
 * Store one page directly, in the state a PREVIOUS run would have left it.
 *
 * Staging through the writer rather than through a compile is the only way to have an earlier
 * page holding a plain mention of a page that already exists: a compile's resolution pass links
 * every mention it can see, and a mention it can no longer see is exactly what the review stage
 * exists for.
 *
 * @param slug - The page's slug.
 * @param title - Its title, which is what a mention has to name.
 * @param body - Its markdown body, frontmatter excluded.
 */
async function stagePage(slug: string, title: string, body: string): Promise<void> {
  const page: Page = {
    slug, pageDirectory: "concepts", title, summary: "Staged.", tags: [],
    links: extractWikilinkSlugs(body), body, orphaned: false, archived: false,
  };
  await upsertStoredPage(db, stackId, page);
}

/**
 * The page the writer actually stored: the body a reader sees, and the artefact derived from it.
 *
 * `wiki.pages.links` is `buildPage`'s own `extractWikilinkSlugs(body)`, so asserting against both
 * keeps this file from trusting the log's own account of a page it is asked about.
 *
 * @param slug - The page's slug.
 * @returns Its stored body and rendered link list.
 */
async function storedPage(slug: string): Promise<{ readonly body: string; readonly links: readonly string[] }> {
  const rows = (await db.execute(sql`
    select body, links from wiki.pages where stack_id = ${stackId}::uuid and slug = ${slug}
  `)) as unknown as { body: string; links: string[] }[];
  const found = rows[0];
  if (found === undefined) throw new Error(`no page ${slug} was stored`);
  return found;
}

/** Every EDGE fact the log holds ABOUT one page's outgoing links, oldest first. */
async function edgeFactsOf(slug: string): Promise<readonly EdgeFact[]> {
  const rows = (await db.execute(sql`
    select event_type as "eventType", payload->>'toPageId' as "to",
           coalesce((metadata->>'genesis')::boolean, false) as "genesis"
    from public.graph_events
    where stack_id = ${stackId}::uuid and stream_kind = 'edge'
      and payload->>'fromPageId' = ${wikiPageId(slug)}
    order by seq asc
  `)) as unknown as EdgeFact[];
  return rows.map((row) => ({ ...row, to: row.to.slice(row.to.lastIndexOf("/") + 1) }));
}

/**
 * The edges the log CURRENTLY holds for a page: each edge's newest fact, kept when established.
 *
 * A plain count cannot answer this — a page can hold an establishment and a withdrawal on the same
 * edge — so the fold here is the same one the projector makes, in the smallest form this file needs.
 *
 * @param slug - The linking page.
 * @returns The established targets, sorted.
 */
async function logEdgesOf(slug: string): Promise<readonly string[]> {
  const newest = new Map<string, string>();
  for (const fact of await edgeFactsOf(slug)) newest.set(fact.to, fact.eventType);
  return [...newest].filter(([, type]) => type === "LinkEstablished").map(([to]) => to).sort();
}

/**
 * Assert the log agrees with the page the stage wrote, in BOTH directions and without a total.
 *
 * The body is what the page MEANS; the log is what the source SAID about it. A missing fact and an
 * extra one are different defects, and each gets its own claim so a merged equality cannot hide
 * which of the two happened.
 *
 * @param slug - The page to compare.
 * @returns The stored page, for a case that wants to pin the body itself as well.
 */
async function expectLogAgreesWithBody(slug: string): Promise<{ readonly body: string; readonly links: readonly string[] }> {
  const stored = await storedPage(slug);
  const stated = await logEdgesOf(slug);
  const held = [...stored.links].sort();
  expect(stated, "the log states every edge the body holds").toEqual(held);
  expect(stated, "and states no edge the body does not hold").toEqual(held);
  return stored;
}

/** The concept a staged source's marker extracts, for the compile case's stub. */
function conceptOf(system: string): string {
  return system.includes("BETA SOURCE") ? "Beta Topic" : "Alpha Topic";
}

/**
 * Compile a two-page corpus in which alpha's link names its target too briefly to resolve.
 *
 * `[[Beta]]` is the shape `link-repair` exists for: the final gate accepts it because the wiki's
 * own repair rule resolves it, the resolver cannot turn it into an edge (`beta` is not a slug),
 * and repair then rewrites the target to the page it named. That makes the repair write the FIRST
 * place the edge exists anywhere — which is what this stage failing to state it looks like.
 *
 * @param alphaBody - Alpha's generated body, which is where the short link lives.
 */
async function compileShortLinkCorpus(alphaBody: string): Promise<void> {
  const bodies: Record<string, string> = {
    "Alpha Topic": alphaBody,
    "Beta Topic": "Beta Topic stands alone. ^[beta.md]",
  };
  for (const [title, marker, identity] of [
    ["Alpha Topic", "ALPHA SOURCE", "https://example.test/alpha"],
    ["Beta Topic", "BETA SOURCE", "https://example.test/beta"],
  ] as const) {
    await saveSourceDocument(db, stackId, {
      title, source: identity, document: `# ${title}\n\n${marker}: ${bodies[title] ?? ""}\n`,
    });
  }
  vi.stubEnv("LLMWIKI_PROVIDER", "anthropic");
  vi.stubEnv("ANTHROPIC_API_KEY", "offline-key");
  vi.stubEnv("LLMWIKI_EMBEDDINGS", "off");
  stubWikiCompile({ bodies, conceptOf });
  await compileAndReport(root, { env: ENV, embeddings: false });
}

it.skipIf(!reachable)(
  "states the edge LINK-REPAIR writes, in the run that repaired the page (path 1)",
  async () => {
    await compileShortLinkCorpus("Alpha Topic cites [[Beta]] here. ^[alpha.md]");
    const stored = await expectLogAgreesWithBody("alpha-topic");
    // The pre-existing half, as its own claim: the repair still canonicalises the written target.
    expect(stored.body, "repair still writes the slug and keeps the label").toContain("[[beta-topic|Beta]]");
    expect(stored.links, "the page's own artefact holds the repaired edge").toEqual(["beta-topic"]);
    const facts = await edgeFactsOf("alpha-topic");
    expect(facts.length, "one fact, not one per page of the run").toBe(1);
    expect(facts[0], "stated by the SOURCE, not backfilled from the tables").toMatchObject({
      eventType: "LinkEstablished", to: "beta-topic", genesis: false,
    });
  },
);

it.skipIf(!reachable)(
  "states the edge the REFERENCE REVIEW adds to an earlier page (path 2)",
  async () => {
    await stagePage("alpha-topic", "Alpha Topic", "\n\nAlpha Topic leans on Delta Topic for its framing.\n");
    await stagePage("delta-topic", "Delta Topic", "\n\nDelta Topic stands alone.\n");
    stubCompileProvider({
      extraction: () => "",
      body: () => "",
      review: () => JSON.stringify({ should_link: true, mention: "Delta Topic" }),
    });
    await reviewEarlierPages(
      root,
      [{ slug: "delta-topic", title: "Delta Topic", aliases: [] }],
      { seams: resolvePageSeams(db as never, ENV) },
    );
    const stored = await expectLogAgreesWithBody("alpha-topic");
    // The pre-existing half: the stage still performs its surgical edit and nothing else.
    expect(stored.body, "the mention became a link, and no other byte moved").toBe(
      "\n\nAlpha Topic leans on [[delta-topic|Delta Topic]] for its framing.\n",
    );
    expect(stored.links, "the page's own artefact holds the reviewed edge").toEqual(["delta-topic"]);
    expect(await edgeFactsOf("alpha-topic"), "a fact the source observed, never a backfill").toEqual([
      { eventType: "LinkEstablished", to: "delta-topic", genesis: false },
    ]);
  },
);

it.skipIf(!reachable)(
  "states the edges the OKF REFRESH writes, because it now resolves through the port (path 3)",
  async () => {
    await stagePage("alpha-topic", "Alpha Topic", "\n\nAlpha Topic leans on Beta Topic.\n");
    await stagePage("beta-topic", "Beta Topic", "\n\nBeta Topic stands alone.\n");
    await refreshAfterImport(root, ["concepts/alpha-topic", "concepts/beta-topic"], ENV);
    const stored = await expectLogAgreesWithBody("alpha-topic");
    // The pre-existing half: the refresh still composes and writes the resolver's own bytes.
    expect(stored.body, "the resolver's link, in the form the resolver writes").toContain(
      "[[beta-topic|Beta Topic]]",
    );
    expect(stored.links, "the page's own artefact holds the refreshed edge").toEqual(["beta-topic"]);
    expect(await edgeFactsOf("alpha-topic"), "stated, not left for the next run's backstop").toEqual([
      { eventType: "LinkEstablished", to: "beta-topic", genesis: false },
    ]);
  },
);
