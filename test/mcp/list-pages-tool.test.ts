/**
 * @file test/mcp/list-pages-tool.test.ts
 * @description The `list_pages` MCP tool: advertised once, its schema PINNED, and a REAL call.
 *
 * ## Why every case goes through the protocol
 *
 * `list_pages` is the first tool of this feature and nobody else freezes its shape:
 * the consumer fetches `tools/list` live and forwards what it reads, it does not
 * mirror a schema of its own. So the advertised `inputSchema` asserted here is the
 * only guarantee that a client sees the arguments the handler reads, and the
 * advertised name is the only guarantee that a call can be made at all.
 *
 * Driving the registered HANDLER directly would prove neither: a handler that exists
 * but is never registered answers no client, and a schema that is not advertised is
 * not what a client validates against. Every case therefore connects a `Client` to
 * the production factory `createWikiMcpServer` over
 * `InMemoryTransport.createLinkedPair()`.
 *
 * ## Why a REAL call, and not only the inventory
 *
 * A name in `tools/list` is a claim, not an answer. The corpus cases below write a
 * page to a scratch project and assert the call returns THAT page's title, summary
 * and body, so a tool wired to nothing, wired to the wrong root, or answering an
 * empty listing fails here. `includeBody` is checked byte for byte against the file
 * on disk, because "a body came back" would pass on any body at all.
 *
 * ## Why the environment is pinned to file mode
 *
 * The runner seeds `AKS_DATABASE_URL` into every worker, and a configured database
 * makes the page seam resolve the Stack's rows instead of the scratch disk. The
 * corpus cases blank that one variable for their duration and restore whatever the
 * runner had, so the call reads the corpus this file just wrote, deterministically,
 * with no container and no ambient Stack.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWikiMcpServer } from "../../packages/wiki/src/mcp/server.js";
import { createProbeStack } from "../dimensions/harness-lifecycle.js";
import { scratchProjectRoot } from "../fixtures/host-scratch.js";

/** The one variable that decides rows-versus-disk for the page seam. */
const DATABASE_URL_ENV_VAR = "AKS_DATABASE_URL";

/** The Stack the seam would read from the environment, which a tool call must never rely on. */
const STACK_ID_ENV_VAR = "AKS_STACK_ID";

/** A well-formed Stack id, so the call is decided by the corpus and not by the id. */
const STACK_ID = "3f7c1e64-0f7f-4cf3-9c1a-5f8b7d2e6a41";

/** The page this suite really writes, and the fields it really carries. */
const PAGE_SLUG = "retrieval-augmented-compile";
const PAGE_TITLE = "Retrieval Augmented Compile";
const PAGE_SUMMARY = "Puts retrieval in front of the compiling model.";
/** Byte-for-byte body: no trailing newline, so the file's bytes and the answer match. */
const PAGE_BODY = "The compiler reads the sources first.\n\nSee [[graph-health]] for the axes.";
const PAGE_FILE = `---\ntitle: ${PAGE_TITLE}\nsummary: ${PAGE_SUMMARY}\n---\n${PAGE_BODY}`;

/** Where that page lives inside a project root. */
const PAGE_RELATIVE_PATH = path.join("wiki", "concepts", `${PAGE_SLUG}.md`);

/** A page that exists ONLY on disk, so a row-backed answer must not contain it. */
const DISK_ONLY_SLUG = "disk-only-page";

/** The advertised `inputSchema` this feature pins, as `tools/list` reports it. */
const EXPECTED_PROPERTIES = [
  "cursor",
  "includeArchived",
  "includeBody",
  "includeOrphaned",
  "limit",
  "stackId",
];

/** The declared type of each advertised property, so an argument cannot quietly change shape. */
const EXPECTED_PROPERTY_TYPES: Readonly<Record<string, string>> = {
  cursor: "string",
  includeArchived: "boolean",
  includeBody: "boolean",
  includeOrphaned: "boolean",
  limit: "integer",
  stackId: "string",
};

/** One advertised property, as much of it as this suite pins. */
interface AdvertisedProperty {
  type?: string;
  minimum?: number;
  maximum?: number;
}

/** One listing row, as the tool serializes it. */
interface PageRow {
  slug: string;
  title: string;
  summary: string;
  body?: string;
}

/** The `list_pages` result payload. */
interface ListPagesPayload {
  pages: PageRow[];
  cursor?: string;
}

/** What one connected client sees: the server it talks to and the client itself. */
interface Session {
  client: Client;
  server: McpServer;
}

/** A tool answer, as `callTool` returns it. */
type ServedResult = Awaited<ReturnType<Client["callTool"]>>;

/**
 * Connect a client to the production wiki server for one project root.
 *
 * @param root - Absolute path to the scratch project the server serves.
 * @returns The connected pair; the caller closes both.
 */
async function openSession(root: string): Promise<Session> {
  const server = createWikiMcpServer({ root, version: "0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "list-pages-tool", version: "0" });
  await client.connect(clientTransport);
  return { client, server };
}

/**
 * Write the page this suite asserts against.
 *
 * @param root - Absolute path to the scratch project.
 * @returns The absolute path of the page file that was written.
 */
async function writeCorpusPage(root: string): Promise<string> {
  const pagePath = path.join(root, PAGE_RELATIVE_PATH);
  await mkdir(path.dirname(pagePath), { recursive: true });
  await writeFile(pagePath, PAGE_FILE, "utf8");
  return pagePath;
}

/**
 * Write a page that exists ONLY on disk, into the same scratch root.
 *
 * @param root - Absolute path to the scratch project.
 */
async function writeDiskOnlyPage(root: string): Promise<void> {
  const pagePath = path.join(root, "wiki", "concepts", `${DISK_ONLY_SLUG}.md`);
  await mkdir(path.dirname(pagePath), { recursive: true });
  await writeFile(pagePath, "---\ntitle: Disk Only\nsummary: on disk only\n---\ndisk only body\n", "utf8");
}

/**
 * Put one environment variable back exactly as it was found.
 *
 * @param name - Variable name.
 * @param saved - Its value before the case ran; `undefined` when it was absent.
 */
function restoreEnv(name: string, saved: string | undefined): void {
  if (saved === undefined) delete process.env[name];
  else process.env[name] = saved;
}

/** Every text block of an answer, joined: the envelope a client that ignores structure reads. */
function textOf(result: ServedResult): string {
  return (result.content as Array<{ type: string; text?: string }>)
    .map((block) => block.text ?? "")
    .join("");
}

/**
 * The `structuredContent.result` payload of an answer, refusing an absent one.
 *
 * @param result - The tool answer.
 * @returns The payload the handler built.
 */
function payloadOf(result: ServedResult): ListPagesPayload {
  const structured = (result as { structuredContent?: { result?: unknown } }).structuredContent;
  expect(structured?.result, "list_pages must answer with structuredContent.result").toBeDefined();
  return structured?.result as ListPagesPayload;
}

/**
 * Call `list_pages` for the scratch Stack.
 *
 * @param client - The connected client.
 * @param extra - Additional arguments beside the required `stackId`.
 * @returns The tool answer.
 */
async function callListPages(
  client: Client,
  extra: Record<string, unknown> = {},
): Promise<ServedResult> {
  return await client.callTool({
    name: "list_pages",
    arguments: { stackId: STACK_ID, ...extra },
  });
}

/** The one row this suite's page produced, refusing an absent row. */
function rowOf(result: ServedResult): PageRow {
  const row = payloadOf(result).pages.find((page) => page.slug === PAGE_SLUG);
  expect(row, `the listing must include ${PAGE_SLUG}`).toBeDefined();
  return row as PageRow;
}

let root: string;
let session: Session;

beforeEach(async () => {
  root = await scratchProjectRoot("list-pages-tool-");
  session = await openSession(root);
});

afterEach(async () => {
  await session.client.close();
  await session.server.close();
  await rm(root, { recursive: true, force: true });
});

describe("the advertised list_pages tool", () => {
  it("advertises list_pages exactly once", async () => {
    const listed = await session.client.listTools();
    const advertised = listed.tools.filter((tool) => tool.name === "list_pages");

    expect(advertised, "list_pages must be advertised exactly once").toHaveLength(1);
  });

  it("pins the advertised inputSchema, bounds included", async () => {
    const listed = await session.client.listTools();
    const advertised = listed.tools.find((tool) => tool.name === "list_pages");
    const schema = (advertised?.inputSchema ?? {}) as {
      properties?: Record<string, AdvertisedProperty>;
      required?: string[];
    };
    const properties = schema.properties ?? {};

    expect(schema.required).toEqual(["stackId"]);
    expect(Object.keys(properties).sort()).toEqual(EXPECTED_PROPERTIES);
    const types: Record<string, string | undefined> = {};
    for (const [name, property] of Object.entries(properties)) types[name] = property.type;
    expect(types).toEqual(EXPECTED_PROPERTY_TYPES);
    // The BOUNDS, not only the names: a drift from max(200) to max(500) has to fail HERE.
    expect(properties.limit?.minimum).toBe(1);
    expect(properties.limit?.maximum).toBe(200);
  });

  it("says in its description that it is read-only and omits bodies by default", async () => {
    const listed = await session.client.listTools();
    const description = listed.tools.find((tool) => tool.name === "list_pages")?.description ?? "";

    expect(description.toLowerCase()).toContain("read-only");
    expect(description).toContain("includeBody");
  });

  it("refuses a call that omits the required stackId, naming stackId", async () => {
    const result = await session.client.callTool({ name: "list_pages", arguments: {} });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("stackId");
    expect(textOf(result)).toContain("list_pages");
  });
});

describe("a real list_pages call over a disk corpus", () => {
  let savedDatabaseUrl: string | undefined;

  beforeEach(() => {
    savedDatabaseUrl = process.env[DATABASE_URL_ENV_VAR];
    // A configured database resolves the Stack's ROWS; blanking the one variable the
    // resolver reads is what makes this call read the scratch corpus written below.
    process.env[DATABASE_URL_ENV_VAR] = "";
  });

  afterEach(() => {
    if (savedDatabaseUrl === undefined) delete process.env[DATABASE_URL_ENV_VAR];
    else process.env[DATABASE_URL_ENV_VAR] = savedDatabaseUrl;
  });

  it("returns the page that really exists on disk, with its title and summary", async () => {
    const pagePath = await writeCorpusPage(root);
    // The corpus is real: the file carries what the assertions below expect of it.
    expect(await readFile(pagePath, "utf8")).toBe(PAGE_FILE);

    const result = await callListPages(session.client, { limit: 10 });
    const row = rowOf(result);

    expect(row.title).toBe(PAGE_TITLE);
    expect(row.summary).toBe(PAGE_SUMMARY);
    expect(row).not.toHaveProperty("body");
  });

  it("serializes the same payload in the text block as in structuredContent", async () => {
    await writeCorpusPage(root);

    const result = await callListPages(session.client, { limit: 10 });

    expect(JSON.parse(textOf(result))).toEqual(payloadOf(result));
  });

  it("returns the body byte for byte when includeBody is true", async () => {
    const pagePath = await writeCorpusPage(root);
    const raw = await readFile(pagePath, "utf8");

    const result = await callListPages(session.client, { includeBody: true });
    const row = rowOf(result);

    expect(row.body).toBe(PAGE_BODY);
    expect(raw.endsWith(PAGE_BODY), "the file must carry the body that came back").toBe(true);
  });
});

/**
 * The row path, which is what a configured database must keep — and the only case that
 * would catch `pageSourceAuthority` being widened to always-file.
 *
 * ## Why this case exists
 *
 * The corpus cases above blank the database so the DISK branch is exercised. Nothing
 * there would notice if the tool stopped consulting the seam at all and always read
 * files, and that is exactly the regression the three-line `pageSourceAuthority` in
 * `packages/wiki/src/mcp/pages-tools.ts` could introduce: with a database configured and
 * a disk page present, a widened authority would answer the DISK slug where the Stack's
 * rows hold nothing.
 *
 * ## What a run WITHOUT a database proves here: nothing about the row path
 *
 * This case needs a provisioned Stack, so with no reachable database it returns early
 * and asserts nothing. It deliberately does not become a passing "row path is fine"
 * case: the row backend was never reached, so there is no finding either way. The chief
 * suite, which owns a database, is where this case does its work.
 */
describe("rows when a database is configured", () => {
  it("answers the Stack's rows, never the disk, and refuses an unknown Stack", async () => {
    const probe = await createProbeStack("list-pages-rows");
    if (!probe.harness.reachable) {
      await probe.harness.cleanup();
      return;
    }
    const saved = { url: process.env[DATABASE_URL_ENV_VAR], stack: process.env[STACK_ID_ENV_VAR] };
    try {
      await writeDiskOnlyPage(root);
      // A configured database is the whole point of this case: the seam must settle the
      // named Stack as ROWS when one is reachable, and nothing ambient may stand in for
      // the argument.
      process.env[DATABASE_URL_ENV_VAR] = probe.harness.url;
      delete process.env[STACK_ID_ENV_VAR];

      const served = await session.client.callTool({
        name: "list_pages",
        arguments: { stackId: probe.harness.stackId, limit: 10 },
      });
      const unknown = await session.client.callTool({
        name: "list_pages",
        arguments: { stackId: randomUUID() },
      });

      // (a) The Stack's own listing: empty, and the disk slug ABSENT. A fallback to files
      // would answer `disk-only-page` here instead.
      expect(payloadOf(served).pages).toEqual([]);
      // (b) An unknown Stack is a REFUSAL, never an empty listing that reads as an answer.
      expect(unknown.isError).toBe(true);
    } finally {
      restoreEnv(DATABASE_URL_ENV_VAR, saved.url);
      restoreEnv(STACK_ID_ENV_VAR, saved.stack);
      await probe.harness.cleanup();
    }
  });
});
