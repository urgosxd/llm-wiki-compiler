/**
 * @file The S6 refusal at the publication boundary, and the debris it must not leave.
 *
 * S6 (`odd/tasks/wiki-concepts-only.md`) was the last open decision of this feature, and
 * the Manager's ruling REFUSES the save: an answer is *derived*, a concept is *compiled
 * source knowledge*, so persisting an answer under `concepts` would make generated material
 * indistinguishable from what a source actually said. The wiki therefore stores concepts,
 * and an answer is not one.
 *
 * R15 — A REFUSAL THAT LEAVES DEBRIS IS NOT A REFUSAL. Every case below drives the REAL
 * command boundary (`queryCommand`, the only place a request can produce an exit code)
 * against a REAL database, and asserts all four observable effects:
 *
 *   1. the exit code — `1`, the request was not fulfilled;
 *   2. the exact refusal message, rendered by the production printer;
 *   3. that no file was written — the root's `wiki/` and `.llmwiki/` trees are hashed
 *      before and after, so an index rebuild or an embedding refresh is caught too;
 *   4. that no row was stored — `wiki.pages` and `wiki.review_candidates` row counts for
 *      the Stack are compared, on a database this file proved it can reach and count.
 *
 * The three answer shapes are here because the refusal must not depend on them: an answer
 * whose citations all resolve, one citing a page no row backs, and one with no recognizable
 * link are refused identically. A refusal that only fired for the broken case would be a
 * citation verdict misreported as a product rule.
 */
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import queryCommand from "../packages/wiki/src/commands/query.js";
import { upsertStoredPage } from "../packages/wiki/src/dimensions/wiki/page-store.js";
import { callClaude } from "../packages/wiki/src/utils/llm.js";
import * as output from "../packages/wiki/src/utils/output.js";
import { createKgPostgresHarness, DATABASE_URL } from "./fixtures/kg-postgres.js";

vi.mock("../packages/wiki/src/utils/llm.js", () => ({ callClaude: vi.fn() }));

/**
 * The refusal, written out as a literal on purpose.
 *
 * Importing the production constant would make this witness tautological: a reworded
 * refusal would keep the test green while the docs, the MCP description and every consumer
 * kept the old sentence. The contract is the STRING.
 */
const REFUSAL = "query --save refused: the wiki stores concepts, and an answer is not one.";

/** The question every case asks; `slugify` turns it into the save's would-be filename. */
const QUESTION = "Explain alpha";

/** Trees a save could touch: the pages of the wiki, and the index/embeddings beside them. */
const WATCHED_TREES = ["wiki", ".llmwiki"] as const;

const harness = await createKgPostgresHarness("query-publication-refusal");
const root = await mkdtemp(path.join(os.tmpdir(), "query-publication-refusal-"));

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
  await harness.cleanup();
});

/** Refuse to continue without a database: an unreachable harness proves nothing about rows. */
function requireDatabase(): void {
  expect(harness.reachable, "no database reached this worker: the no-row-stored proof is void").toBe(true);
}

/** Strip ANSI styling so a printed line can be compared to the contract string. */
function plain(text: string): string {
  // eslint-disable-next-line no-control-regex -- ANSI escapes are the thing being removed.
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

/**
 * One digest over every file in the trees a save could write, path and bytes, sorted.
 *
 * Sorted so a directory-listing order cannot make two identical trees hash differently.
 * `wiki/queries/` is included: it still exists on disk in an upgraded project, and the
 * assertion this feeds is that nothing appears in it.
 *
 * @param projectRoot - Project root whose watched trees are hashed.
 * @returns Hex digest of the observed bytes.
 */
async function treeDigest(projectRoot: string): Promise<string> {
  const hash = createHash("sha256");
  for (const tree of WATCHED_TREES) {
    const entries = await readdir(path.join(projectRoot, tree), { recursive: true, withFileTypes: true })
      .catch(() => [] as never[]);
    const files = entries.filter((entry) => entry.isFile())
      .map((entry) => path.relative(projectRoot, path.join(entry.parentPath, entry.name)))
      .sort();
    hash.update(`${tree}:${files.length}`);
    for (const file of files) hash.update(file).update(await readFile(path.join(projectRoot, file)));
  }
  return hash.digest("hex");
}

/**
 * How many rows this Stack holds in the two tables a save could touch.
 *
 * Asserted as one object so a save that moves a row from candidates to pages cannot pass by
 * keeping a total equal.
 *
 * @returns The `wiki.pages` and `wiki.review_candidates` counts for the suite's Stack.
 */
async function storedRowCounts(): Promise<{ pages: number; candidates: number }> {
  const pages = await harness.db.execute<{ n: number }>(
    sql`select count(*)::int as n from wiki.pages where stack_id = ${harness.stackId}`,
  );
  const candidates = await harness.db.execute<{ n: number }>(
    sql`select count(*)::int as n from wiki.review_candidates where stack_id = ${harness.stackId}`,
  );
  return { pages: pages[0]?.n ?? -1, candidates: candidates[0]?.n ?? -1 };
}

/**
 * Seed the retained page the answer is grounded on, through the store production writes with.
 *
 * The page exists as a ROW (what a Stack-backed query reads) and as a file (so the tree
 * digest covers real bytes rather than the digest of an absent tree).
 */
async function seedRetainedPage(): Promise<void> {
  await upsertStoredPage(harness.db, harness.stackId, {
    slug: "alpha",
    pageDirectory: "concepts",
    title: "Alpha",
    summary: "Retained grounding",
    tags: [],
    links: [],
    orphaned: false,
    archived: false,
    body: "Alpha body.",
  });
  await mkdir(path.join(root, "wiki/concepts"), { recursive: true });
  await writeFile(path.join(root, "wiki/concepts/alpha.md"), "---\ntitle: Alpha\n---\nAlpha body.\n");
}

/**
 * Drive the real command once and assert every observable effect of the refusal.
 *
 * @param answer - The answer body the stubbed provider returns.
 */
async function expectRefusal(answer: string): Promise<void> {
  vi.mocked(callClaude).mockReset().mockImplementation(async (options) => options.tools
    ? JSON.stringify({ pages: ["concepts/alpha"], reasoning: "Selected alpha" })
    : answer);
  const status = vi.spyOn(output, "status").mockImplementation(() => {});
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);

  const treeBefore = await treeDigest(root);
  const rowsBefore = await storedRowCounts();
  // The premise behind assertion 4: the database is real, and this Stack already holds the
  // page the answer was grounded on. An unchanged count is otherwise indistinguishable from
  // a count of nothing.
  expect(rowsBefore.pages).toBeGreaterThan(0);

  await queryCommand(root, QUESTION, { save: true });

  // 1. The exit code: the requested save did not happen.
  expect(process.exitCode).toBe(1);
  // 2. The exact refusal, as the production printer renders it, and no success line beside it.
  const printed = status.mock.calls.map(([icon, message]) => plain(`${icon} ${message}`));
  expect(printed.at(-1)).toBe(`! ${REFUSAL}`);
  expect(printed.join("\n")).not.toContain("Saved.");
  // 3. No file written: both watched trees are byte-identical.
  expect(await treeDigest(root)).toBe(treeBefore);
  // 4. No row stored.
  expect(await storedRowCounts()).toEqual(rowsBefore);
}

beforeEach(async () => {
  vi.stubEnv("AKS_STACK_ID", harness.stackId);
  vi.stubEnv("AKS_DATABASE_URL", DATABASE_URL);
  vi.stubEnv("VOYAGE_API_KEY", "");
  vi.stubEnv("LLMWIKI_EMBEDDINGS", "off");
  await seedRetainedPage();
  process.exitCode = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = 0;
});

it.each([
  ["an answer whose citations resolve", "Grounded in [[alpha]]."],
  ["an answer citing a page no row backs", "Grounded in [[missing]]."],
  ["an answer with no recognized link", "A plain answer."],
])("refuses to persist %s, and leaves no file and no row behind", async (_label, answer) => {
  requireDatabase();
  await expectRefusal(answer);
}, 30_000);

it("refuses before it can attempt the write, even when a directory sits at the target path", async () => {
  requireDatabase();
  // The path the save would occupy is a DIRECTORY, which is what used to make the old write
  // path reject with `EISDIR`. Nothing attempts a write now, so the refusal is the answer
  // instead of a filesystem error, and the directory is still an empty directory.
  const target = path.join(root, "wiki/queries/explain-alpha.md");
  await mkdir(target, { recursive: true });

  await expectRefusal("Grounded in [[alpha]].");

  expect(await readdir(target)).toEqual([]);
}, 30_000);
