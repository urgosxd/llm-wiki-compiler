/**
 * @file test/mcp/read-page-seam.test.ts
 * @description `read_page` at the TOOL level: the page it answers with is the page the
 * RESOLVED backend holds, and every id it refuses is refused with one wording.
 *
 * ## What this file covers, and why it is a PRESERVE file rather than a RED one
 *
 * U2a of T1 moves `read_page` off its own `withPageSource` branch and onto one
 * `withPageContentSeam` call, so the tool stops choosing a backend. That move is meant to
 * be behaviour-preserving, and every case here was written before the change and is
 * expected to pass both before and after. Stated plainly, because this campaign has been
 * burned by lifecycle claims that were never observed: **there is no RED available for
 * this migration.** The pre-change consumer already delegates its decision to the same
 * resolver (`page-source-seam.ts:89` → `withResolvedBackend`), so no fixture makes it
 * answer with the wrong page. What these cases pin is the behaviour that must survive.
 *
 * ## Why the DISK half of the mixed fixture is not here
 *
 * The brief for this slice asks for one resolved authority per backend, the disk one
 * included. It is not constructible through this tool, and that is a fact about the tool,
 * not about the test: every MCP tool is Stack/row-only now, and the required `stackId`
 * argument is precedence 1 of `resolveStackAuthority` (`stack-authority.ts`, "a
 * caller-supplied Stack id (non-blank) wins outright"). A run with NO database configured
 * that still names a Stack therefore resolves the ROW backend and opens a client on the
 * vendored default DSN — measured here as `connect ECONNREFUSED 127.0.0.1:5432` before a
 * single page is read. So `withPageSource`'s `undefined` branch, and the disk fallback
 * inside `readPageBySlug`, never run on this path; the disk projection of the seam is
 * exercised where it IS reachable, in `test/dimensions/page-content-seam.test.ts`.
 *
 * ## The two contracts the seam migration could have moved, and what pins them
 *
 *  1. WHICH backend answers: rows and disk disagree on purpose in the fixture below — one
 *     page exists only as a row, the other only on disk — so a consumer that picked a
 *     backend for itself would read the wrong page KEY rather than fail loudly.
 *  2. The refusal a degenerate id produces: `getPage` runs `assertSafeSlug` on the page
 *     part, and the seam's ROW projection reads the column directly and does not. The
 *     wording is therefore pinned here, because it is the one message a migration could
 *     change silently.
 */
import { it, expect, beforeEach, afterEach } from "vitest";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { buildServer, callTool } from "../fixtures/mcp-test-env.js";
import { seedConceptPage } from "../fixtures/mcp-stack-rows.js";
import { provisionStack, type ProvisionedStack } from "../fixtures/stack-harness.js";
import { useManagedTempRoots } from "../fixtures/temp-root.js";
import { writePage } from "../fixtures/write-page.js";

/** The `read_page` payload as a client decodes it. */
interface ReadPagePayload {
  slug: string;
  title: string;
  summary: string;
  body: string;
  links: Array<{ slug: string; label: string }>;
}

/** The stem a wikilink mints for a title-shaped file name: not the name on disk. */
const TITLE_SHAPED_ID = "7-subdominios-ddd";
/** The stem the compiler gives that page when a row holds it verbatim. */
const TITLE_SHAPED_STEM = "7. Subdominios DDD";

/** Throwaway project roots for this file, removed after each case by the fixture. */
const tempRoots = useManagedTempRoots();

/**
 * Read one page through the tool and decode the payload a client receives.
 *
 * @param server - Server with the wiki tools registered.
 * @param slug - The `read_page` argument, bare or qualified.
 * @param stackId - The Stack argument every `read_page` call must carry.
 * @returns The decoded payload.
 */
async function readPage(
  server: McpServer,
  slug: string,
  stackId: string,
): Promise<ReadPagePayload> {
  const envelope = await callTool(server, "read_page", { slug, stackId });
  return JSON.parse(envelope.content.map((block) => block.text).join("")) as ReadPagePayload;
}

/**
 * Read one page through the tool, expecting the tool to REJECT it.
 *
 * `read_page` has always surfaced a page it cannot answer with as a thrown error rather
 * than an `isError` result, so the rejection message IS the observable contract.
 *
 * @param server - Server with the wiki tools registered.
 * @param slug - The `read_page` argument.
 * @param stackId - The Stack argument every `read_page` call must carry.
 * @returns The rejection message.
 */
async function readPageFailure(
  server: McpServer,
  slug: string,
  stackId: string,
): Promise<string> {
  try {
    const envelope = await callTool(server, "read_page", { slug, stackId });
    throw new Error(
      `expected read_page('${slug}') to be refused, got ${JSON.stringify(envelope.content)}`,
    );
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Seed one page only the ROW backend holds, and one only DISK holds, under one root.
 *
 * The backends disagree on purpose: a consumer that picks a backend for itself is caught
 * by the page KEYS, rather than by an exception thrown somewhere else.
 *
 * @param stack - The provisioned Stack whose rows receive `row-only`.
 * @param root - Project root whose `wiki/concepts` receives `disk-only`.
 */
async function seedDisjointBackends(stack: ProvisionedStack, root: string): Promise<void> {
  await seedConceptPage(
    stack.harness,
    "row-only",
    "---\ntitle: Row Only\nsummary: rows\n---\n\nRow only body.\n",
  );
  // The FILE half goes through the repository's page writer, so a page on disk has the
  // same bytes a compile would have left there.
  await writePage(
    path.join(root, "wiki/concepts"),
    "disk-only",
    { title: "Disk Only", summary: "about Disk Only" },
    "Disk Only body text.",
  );
}

/** Degenerate page parts and the refusal each of them must produce, worded exactly. */
const REFUSED_IDS: ReadonlyArray<readonly [string, string]> = [
  ["..", 'slug must not be ".."'],
  ["", "slug must not be empty"],
  ["a\\b", "slug must not contain path separators"],
];

/** The three things every case in this file needs, and none of them shareable. */
interface SeamFixture {
  stack: ProvisionedStack;
  root: string;
  server: McpServer;
}

/**
 * Provision a Stack, a scratch root and a server before each case; retire them after.
 *
 * Registered at module scope rather than inside a `describe`, because EVERY case here
 * needs all three: the row-backed ones also need the scratch root to HOLD a page the rows
 * do not, and that disagreement is the subject of the first case.
 *
 * @returns The live fixture, filled in by the hooks before the first assertion runs.
 */
function useSeamFixture(): SeamFixture {
  const fixture = {} as SeamFixture;
  beforeEach(async () => {
    fixture.stack = await provisionStack("read-page-seam");
    fixture.root = await tempRoots.tempRoot("read-page-seam");
    fixture.server = buildServer(fixture.root);
  });
  afterEach(async () => {
    await fixture.stack.release();
  });
  return fixture;
}

const seam = useSeamFixture();

/**
 * Seed the title-shaped page as a ROW, stored under its RAW filename stem.
 *
 * The stem is what the compiler keeps (`7. Subdominios DDD`), and a row is the only form
 * this page has on the row backend — the table's slug is the stem, not the minted id.
 *
 * @param stack - The Stack whose rows receive the page.
 */
async function seedTitleShapedPage(stack: ProvisionedStack): Promise<void> {
  await seedConceptPage(
    stack.harness,
    TITLE_SHAPED_STEM,
    "---\ntitle: Subdominios DDD\nsummary: contextos\n---\n\nSiete subdominios.\n",
  );
}

/**
 * Seed one ordinary row, for a case whose subject is what gets REFUSED.
 *
 * @param stack - The Stack whose rows receive the page.
 */
async function seedKeptPage(stack: ProvisionedStack): Promise<void> {
  await seedConceptPage(
    stack.harness,
    "kept",
    "---\ntitle: Kept\nsummary: kept\n---\n\nKept body.\n",
  );
}

it("reads the page only the resolved backend holds, and refuses the one only disk holds", async () => {
  if (!seam.stack.harness.reachable) return;
  await seedDisjointBackends(seam.stack, seam.root);

  const rowBacked = await readPage(seam.server, "row-only", seam.stack.harness.stackId);
  expect(rowBacked.slug).toBe("row-only");
  expect(rowBacked.title).toBe("Row Only");
  expect(rowBacked.body).toContain("Row only body.");
  expect(rowBacked.links).toEqual([]);

  expect(await readPageFailure(seam.server, "disk-only", seam.stack.harness.stackId)).toBe(
    "Page not found: disk-only",
  );
}, 60_000);

it("answers the raw title-shaped stem a row was stored under, and not its slugified id", async () => {
  if (!seam.stack.harness.reachable) return;
  // Rows resolve the LITERAL slug only (`createRowPageContentSeam.get`): the title-shaped
  // stem scan lives in `readPageRecord`, which serves the DISK branch and is unreachable
  // through this tool. That asymmetry is declared rather than incidental, so both halves
  // are pinned — not only the half that happens to work today.
  await seedTitleShapedPage(seam.stack);

  const raw = await readPage(seam.server, `concepts/${TITLE_SHAPED_STEM}`, seam.stack.harness.stackId);
  expect(raw.slug).toBe(`concepts/${TITLE_SHAPED_STEM}`);
  expect(raw.title).toBe("Subdominios DDD");
  expect(raw.body).toContain("Siete subdominios.");

  expect(await readPageFailure(seam.server, `concepts/${TITLE_SHAPED_ID}`, seam.stack.harness.stackId)).toBe(
    `Page not found: concepts/${TITLE_SHAPED_ID}`,
  );
}, 60_000);

it("refuses a page part that could never be a page, with the single-page read's wording", async () => {
  if (!seam.stack.harness.reachable) return;
  await seedKeptPage(seam.stack);

  // `getPage` validates the page part with `assertSafeSlug` before any backend answers,
  // while the seam's ROW projection reaches the column directly. The wording is pinned as
  // the TOOL's contract, so it cannot start depending on which backend answered.
  for (const [slug, message] of REFUSED_IDS) {
    expect(await readPageFailure(seam.server, slug, seam.stack.harness.stackId)).toBe(message);
  }

  // A refused id is refused, not consumed: the same Stack still answers a real page.
  expect((await readPage(seam.server, "kept", seam.stack.harness.stackId)).title).toBe("Kept");
}, 60_000);
