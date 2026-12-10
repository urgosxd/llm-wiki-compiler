/**
 * @file T8 of `odd/tasks/wiki-event-sourced-topology.md` (S4, S5): `ConceptMerged` is stated where
 * the compile ALREADY decides that one page's identity was superseded by another's, inside the
 * transaction that orphans the alias page.
 *
 * ## Why the log is a REAL `public.graph_events`
 *
 * Every claim here is about what the log holds after the orphan pass ran, and the load-bearing one
 * is a rule the DATABASE enforces rather than the module: an append only lands inside a
 * tenant-bound transaction (the insert policy refuses anything else), and the node stream key is
 * the one T1's identity module derives. A fake store would let this file pass while the real
 * append was refused or while the emitter opened a transaction of its own — the split binding rule
 * 5 forbids. The suite therefore uses the shared per-run database helper and the same app-role
 * discipline as `test/resolver-emission.test.ts`.
 *
 * ## Why the corpus is an in-memory row store the SINK writes back into
 *
 * The repeat rule T8 implements is a statement about what a SECOND run sees, and a second run sees
 * the first run's write. Reading the write back from the ledger it belonged to is what makes the
 * idempotency case a fact about the compile rather than a fixture that hands the module the answer
 * it wants: the sink stores the orphaned body, the source reads it back, and the second pass
 * therefore meets an already-orphaned page exactly as a committed Stack would present it.
 *
 * ## What the skip means
 *
 * The database fixture throws the actionable "no database" failure unless
 * `LLMWIKI_TEST_ALLOW_NO_DATABASE=1`; when it reports the database unreachable the cases below
 * register as SKIPPED rather than assert nothing.
 */
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, expect, it } from "vitest";

import { createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import { orphanSupersededAliasPages } from "../packages/wiki/src/compiler/orphan.js";
import type {
  PageBatchTransaction,
  PageSink,
  PageTopologyEmitter,
} from "../packages/wiki/src/trust/page-apply.js";
import { createPageTopologyEmitter } from "../packages/wiki/src/dimensions/wiki/topology-emission.js";
import { resolvePageSeams } from "../packages/wiki/src/dimensions/wiki/page-source-seam.js";
import { wikiNodeStreamKey, wikiPageId } from "../packages/wiki/src/dimensions/wiki/page-topology-identity.js";
import type { PageContentSource } from "../packages/wiki/src/dimensions/wiki/page-scan-source.js";
import { buildFrontmatter } from "../packages/wiki/src/utils/markdown.js";

const harness = await createKgPostgresHarness("wiki-concept-merged-emission");
const { db, stackId, reachable } = harness;

/**
 * The page seams this Stack resolves, taken from the PRODUCTION resolver.
 *
 * The batch transaction below is read from here rather than reproduced: the shape that resolver
 * produces — one transaction, the tenant bound in it, the ambient scope set for the sinks — is the
 * contract these cases exercise, and a copy of it would be a second transaction implementation
 * free to drift from the one every row-backed compile actually runs in.
 */
const SEAMS = resolvePageSeams(db as never, { AKS_STACK_ID: stackId });

/** The alias page the merge ends, and the page that absorbs it. */
const ALIAS = "vector-db";
const CANONICAL = "vector-database";

/** One page write the sink received, captured before it is stored. */
interface StoredWrite {
  readonly directory: string;
  readonly slug: string;
  readonly body: string;
}

/** One row of the log, narrowed to the columns this file reads. */
interface EventRow {
  readonly eventType: string;
  readonly graphKind: string;
  readonly streamKind: string;
  readonly streamKey: string;
  readonly streamVersion: number;
  readonly payload: Record<string, unknown>;
}

/** Raised to make a caller transaction ROLL BACK after its body ran. */
class RollbackSignal extends Error {}

/** The project root of one case. */
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "concept-merged-emission-"));
  await mkdir(path.join(root, "wiki", "concepts"), { recursive: true });
  // Every case starts from an EMPTY log for this Stack, so a version assertion is a statement
  // about one merge rather than about which case happened to run first. The Stack is this
  // process's own, so this reaches nothing another suite owns.
  await db.execute(sql`delete from public.graph_events where stack_id = ${stackId}::uuid`);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

afterAll(async () => {
  // Hygiene, not isolation: this process owns its database, and the delete cascades to every row
  // keyed by the Stack it created, `public.graph_events` included.
  await harness.cleanup();
});

/**
 * One concept page's markdown, as a row-backed reader reports it.
 *
 * @param title - The page's display title.
 * @returns Frontmatter plus a body, starting at `---` so the orphan mark can be inserted.
 */
function pageBody(title: string): string {
  return `${buildFrontmatter({ title, summary: "test" })}\n\n${title} is a concept.\n`;
}

/**
 * The corpus a case starts from: the alias page and the canonical page, both present.
 *
 * @returns Slug → markdown, mutable because the sink writes back into it.
 */
function corpus(): Map<string, string> {
  return new Map([
    [ALIAS, pageBody("Vector DB")],
    [CANONICAL, pageBody("Vector Database")],
  ]);
}

/**
 * The reader a row-backed orphan pass uses, backed by the in-memory corpus.
 *
 * @param pages - The corpus, which the sink mutates.
 * @returns The content source.
 */
function sourceOf(pages: Map<string, string>): PageContentSource {
  return {
    read: async (directory, slug) =>
      directory === "concepts" ? pages.get(slug) : undefined,
    listSlugs: async (directory) => (directory === "concepts" ? [...pages.keys()] : []),
  };
}

/**
 * The batch transaction the production seam resolves for this Stack.
 *
 * @returns The transaction every row-backed page batch runs inside.
 * @throws Error when the seam resolved none, which would make every case here vacuous.
 */
function batchTransaction(): PageBatchTransaction {
  const { transaction } = SEAMS;
  if (transaction === undefined) throw new Error("the page seam resolved no batch transaction");
  return transaction;
}

/**
 * A caller transaction that COMMITS nothing: its body runs, then it throws.
 *
 * This is what makes "the merge joins the caller's transaction" observable at all. If the emitter
 * opened a transaction of its own, or appended outside one, the fact would survive the rollback and
 * the case would fail on a log that is not empty.
 *
 * @param work - The batch body.
 * @returns The rejection the rollback produced, as the only thing such a transaction can return.
 */
const rollingBack: PageBatchTransaction = async (work) =>
  await batchTransaction()(async () => {
    await work();
    throw new RollbackSignal("roll the batch back");
  });

/** Everything one orphan pass needs. */
interface RunOptions {
  /** The corpus the pass reads, and that the sink writes back into. */
  readonly pages: Map<string, string>;
  /** Alias slug → the slug that absorbed it. */
  readonly superseded: ReadonlyMap<string, string>;
  /** The topology port, or undefined for a run that resolves none. */
  readonly port?: PageTopologyEmitter;
  /** The caller transaction; defaults to one that commits. */
  readonly transaction?: PageBatchTransaction;
}

/**
 * Run one orphan pass and report what its sink was handed.
 *
 * @param options - The corpus, the merge map, and the port and transaction under test.
 * @returns The writes the sink received, in order.
 */
async function run(options: RunOptions): Promise<StoredWrite[]> {
  const stored: StoredWrite[] = [];
  const sink: PageSink = async (request) => {
    stored.push({ directory: request.directory, slug: request.slug, body: request.body });
    // The write-back is what a committed Stack would present to a SECOND run.
    options.pages.set(request.slug, request.body);
  };
  await orphanSupersededAliasPages(
    root,
    options.superseded,
    sourceOf(options.pages),
    sink,
    undefined,
    options.transaction ?? batchTransaction(),
    options.port,
  );
  return stored;
}

/** The one merge this file's cases start from. */
function mergeOf(alias: string, canonical: string): Map<string, string> {
  return new Map([[alias, canonical]]);
}

/** Run one orphan pass of the alias page into the canonical page, with the given port. */
function runMerge(port?: PageTopologyEmitter): Promise<StoredWrite[]> {
  return run({ pages: corpus(), superseded: mergeOf(ALIAS, CANONICAL), ...(port === undefined ? {} : { port }) });
}

/**
 * Every wiki event this Stack's log holds, in registration order.
 *
 * Read on the harness connection, which bypasses row-level security, and filtered by `graph_kind`
 * so a KG fact could never be counted as a wiki one.
 *
 * @returns The rows, oldest first.
 */
async function logRows(): Promise<EventRow[]> {
  return (await db.execute(sql`
    select graph_kind as "graphKind", event_type as "eventType", stream_kind as "streamKind",
           stream_key as "streamKey", stream_version as "streamVersion", payload
    from public.graph_events
    where stack_id = ${stackId}::uuid and graph_kind = 'wiki'
    order by seq asc
  `)) as unknown as EventRow[];
}

/** How many wiki events this Stack's log holds right now. */
const countEvents = async (): Promise<number> => (await logRows()).length;

/** The rows one case added, oldest first. */
async function rowsSince(before: number): Promise<EventRow[]> {
  return (await logRows()).slice(before);
}

/** Assert a case added NO fact at all, whatever else it wrote. */
async function expectNoFact(before: number): Promise<void> {
  expect(await countEvents()).toBe(before);
}

it.skipIf(!reachable)(
  "states ONE ConceptMerged on the ALIAS page's node stream, and nothing else",
  async () => {
    const before = await countEvents();
    const stored = await runMerge(createPageTopologyEmitter(db, stackId));

    // The merge was applied at all: without the orphan write there would be nothing to state.
    expect(stored.map((write) => write.slug)).toEqual([ALIAS]);
    expect(stored[0]?.body).toContain("orphaned: true");

    const rows = await rowsSince(before);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventType: "ConceptMerged",
      graphKind: "wiki",
      streamKind: "node",
      streamKey: wikiNodeStreamKey(ALIAS),
      streamVersion: 1,
      payload: { aliasPageId: wikiPageId(ALIAS), canonicalPageId: wikiPageId(CANONICAL) },
    });
    // Pinned to the encoded bytes as well, so a change that moved BOTH the identity module and
    // this expectation would still fail here.
    expect(rows[0]?.streamKey).toBe('["concepts/vector-db"]');
    expect(rows[0]?.payload).toEqual({
      aliasPageId: "concepts/vector-db",
      canonicalPageId: "concepts/vector-database",
    });
  },
);

it.skipIf(!reachable)(
  "states nothing on the CANONICAL page's node stream, and does not touch that page",
  async () => {
    const before = await countEvents();
    const stored = await runMerge(createPageTopologyEmitter(db, stackId));
    const rows = await rowsSince(before);

    // The canonical page is where the merge POINTS, never where it is recorded: its own history
    // must not carry a fact about another page, or replaying one node's stream would need to
    // inspect every payload to learn whether the fact belongs to the node asked about.
    const canonicalKey = wikiNodeStreamKey(CANONICAL);
    expect(rows.filter((row) => row.streamKey === canonicalKey)).toEqual([]);
    expect(rows.every((row) => row.streamKey === wikiNodeStreamKey(ALIAS))).toBe(true);
    // The pass wrote the alias and only the alias.
    expect(stored.map((write) => write.slug)).toEqual([ALIAS]);
  },
);

it.skipIf(!reachable)("states nothing when the pass resolves no port, and still orphans", async () => {
  const before = await countEvents();
  const stored = await runMerge();

  expect(stored.map((write) => write.slug)).toEqual([ALIAS]);
  expect(stored[0]?.body).toContain("orphaned: true");
  await expectNoFact(before);
});

it.skipIf(!reachable)("states nothing on the FILE-backed path, which resolves no port either", async () => {
  const before = await countEvents();
  // No port, no sink, no transaction: the pass writes the page to `wiki/concepts/` under the
  // case's root and has nowhere to state a fact, which is what a file-backed project must do.
  await orphanSupersededAliasPages(root, mergeOf(ALIAS, CANONICAL), sourceOf(corpus()));

  // The orphaning still happened -- on disk, where a file-backed run keeps its pages -- so the
  // absence of a fact is the file path's silence and not a pass that did nothing.
  const artifact = await readFile(path.join(root, "wiki", "concepts", `${ALIAS}.md`), "utf8");
  expect(artifact).toContain("orphaned: true");
  await expectNoFact(before);
});

it.skipIf(!reachable)("commits or rolls back WITH the orphan", async () => {
  const before = await countEvents();
  const pages = corpus();
  const stored: StoredWrite[] = [];
  // Called directly rather than through {@link run}: this transaction REJECTS on purpose, so the
  // rejection is the assertion and the capture has to live outside it.
  await expect(
    orphanSupersededAliasPages(
      root,
      mergeOf(ALIAS, CANONICAL),
      sourceOf(pages),
      async (request) => {
        stored.push({ directory: request.directory, slug: request.slug, body: request.body });
      },
      undefined,
      rollingBack,
      createPageTopologyEmitter(db, stackId),
    ),
  ).rejects.toThrow(RollbackSignal);

  // The pass ran and its sink was reached, so an unchanged log is the ROLLBACK's doing and not a
  // pass that never happened.
  expect(stored.map((write) => write.slug)).toEqual([ALIAS]);
  await expectNoFact(before);
});

it.skipIf(!reachable)(
  "does NOT re-state a merge the log already holds, because the page is already orphaned",
  async () => {
    const pages = corpus();
    await run({ pages, superseded: mergeOf(ALIAS, CANONICAL), port: createPageTopologyEmitter(db, stackId) });
    const afterFirst = await countEvents();

    // A SECOND pass over the same merge. `orphanPage` refuses an already-orphaned page, so it
    // produces no write -- and the fact is stated exactly where the write is applied, which is why
    // the second run states nothing. The log gate and the page gate are the SAME gate: they commit
    // together, so they cannot disagree about whether the merge was recorded.
    const stored = await run({
      pages,
      superseded: mergeOf(ALIAS, CANONICAL),
      port: createPageTopologyEmitter(db, stackId),
    });

    expect(stored).toEqual([]);
    await expectNoFact(afterFirst);
  },
);

it.skipIf(!reachable)(
  "states the merge AGAIN at a new version when it actually happened again",
  async () => {
    const pages = corpus();
    await run({ pages, superseded: mergeOf(ALIAS, CANONICAL), port: createPageTopologyEmitter(db, stackId) });
    const afterFirst = await countEvents();

    // The alias page came back un-orphaned (a regenerated row), so the second merge is a real
    // second merge: it appends a NEW version of the same fact rather than being suppressed by a
    // count somebody remembered.
    pages.set(ALIAS, pageBody("Vector DB"));
    const stored = await run({
      pages,
      superseded: mergeOf(ALIAS, CANONICAL),
      port: createPageTopologyEmitter(db, stackId),
    });

    expect(stored.map((write) => write.slug)).toEqual([ALIAS]);
    const rows = await rowsSince(afterFirst);
    expect(rows.map((row) => row.eventType)).toEqual(["ConceptMerged"]);
    expect(rows[0]).toMatchObject({ streamKey: wikiNodeStreamKey(ALIAS), streamVersion: 2 });
  },
);
