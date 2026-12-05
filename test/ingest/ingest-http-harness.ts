/**
 * @file test/ingest/ingest-http-harness.ts
 * @description The ONE loopback-server + Stack harness the HTTP-ingest suites share.
 *
 * ## Why this module exists
 *
 * Three suites reach the ingest service over a real socket, and each one had grown its own
 * copy of the same bookkeeping: a loopback server scoped to one case, a per-case Stack plus a
 * scratch project root, the identity-keyed store query, and the "strip the pipeline's own
 * envelope" inverse. `fallow` measured two clone groups between the copies (94 lines), and a
 * copy that drifts silently is the worse cost: a fix applied to one leaves the other asserting
 * yesterday's behaviour while both stay green.
 *
 * ## What is NOT here
 *
 * The per-suite label and temp-dir prefix, because they are what makes a leaked Stack
 * traceable to the file that leaked it. Each suite binds them through {@link withIngestStack}.
 * `useManagedTempRoots()` also stays in the suite: it registers an `afterEach`, which belongs
 * to the calling file's hook graph and not to an imported module.
 *
 * ## Loopback only
 *
 * Every URL this module hands out is `http://127.0.0.1:<ephemeral>`: no foreign host, no fixed
 * port, no network. The server is scoped to the case rather than the suite, because each case
 * differs by the header or the bytes it serves and a suite-scoped server cannot answer a
 * previous case's reply.
 */
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { sql } from "drizzle-orm";

import { ingestSource } from "../../packages/wiki/src/services/ingest/service.js";
import { parseFrontmatter } from "../../packages/wiki/src/utils/markdown.js";
import type { KgPostgresHarness } from "../fixtures/kg-postgres.js";
import { withStack as withProvisionedStack } from "../fixtures/stack-harness.js";
import type { ManagedTempRoots } from "../fixtures/temp-root.js";

/** One response a case serves: its headers (possibly none) and its bytes. */
export interface Reply {
  readonly headers?: Readonly<Record<string, string>>;
  readonly body: string;
}

/**
 * Answer every request on a fresh loopback port with ONE reply, for as long as `run` takes.
 *
 * `headers` is spread rather than defaulted, so a reply carrying none reaches the client as a
 * response with NO `Content-Type` at all -- a route the unlabelled-media-type cases read.
 *
 * @param reply - Headers and body to answer with.
 * @param pathname - The path the served URL carries.
 * @param run - Work to do with the served URL while the server listens.
 */
export async function inServed(
  reply: Reply,
  pathname: string,
  run: (url: string) => Promise<void>,
): Promise<void> {
  const served = createServer((_request, response) => {
    response.writeHead(200, { ...reply.headers });
    response.end(reply.body);
  });
  served.listen(0, "127.0.0.1");
  await once(served, "listening");
  try {
    await run(`http://127.0.0.1:${portOf(served)}${pathname}`);
  } finally {
    served.close();
    await once(served, "close");
  }
}

/**
 * The ephemeral port a bound server answers on.
 *
 * @param server - A server between its `listening` and `close` events.
 * @returns The port the operating system assigned it.
 */
function portOf(server: Server): number {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("server is not bound");
  return address.port;
}

/**
 * Run one case against a fresh Stack and its own scratch project root.
 *
 * The label and the temp-dir prefix are the CALLER's: a Stack left behind by a failing case is
 * then traceable to the suite that leaked it, which is the reason `stack-harness`'s own
 * `withStack` takes a label instead of generating one.
 *
 * @param label - Short suite name, unique per file.
 * @param prefix - Temp-directory prefix for this suite's project roots.
 * @param tempRoot - The calling file's `useManagedTempRoots().tempRoot`.
 * @param run - The case, given the provisioned Stack and its project root.
 */
export async function withIngestStack(
  label: string,
  prefix: string,
  tempRoot: ManagedTempRoots["tempRoot"],
  run: (harness: KgPostgresHarness, root: string) => Promise<void>,
): Promise<void> {
  await withProvisionedStack(label, async (harness) => {
    await run(harness, await tempRoot(prefix));
  });
}

/**
 * Ingest one URL through the REAL route `detectSourceType` selects for an http URL.
 *
 * @param root - Project root the ingest writes its source file into.
 * @param harness - Stack that owns the source rows.
 * @param url - The served URL to ingest.
 */
export async function ingestUrl(
  root: string,
  harness: KgPostgresHarness,
  url: string,
): Promise<void> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: harness.url,
    AKS_STACK_ID: harness.stackId,
    LLMWIKI_DIMENSIONS: "wiki",
  };
  await ingestSource(root, url, undefined, env, { stackId: harness.stackId });
}

/**
 * Every source row this Stack holds for one source identity.
 *
 * @param harness - The provisioned Stack.
 * @param identity - The source identity the ingest used.
 * @returns The matching rows, exactly as stored.
 */
export async function sourceRows(
  harness: KgPostgresHarness,
  identity: string,
): Promise<Array<{ content: string }>> {
  return harness.db.execute<{ content: string }>(sql`
    select content from wiki.source_documents
    where stack_id = ${harness.stackId} and source_identity = ${identity}
  `);
}

/**
 * How many source rows this Stack holds at all: a rejected ingest must leave none behind.
 *
 * @param harness - The provisioned Stack.
 * @returns The row count in `wiki.source_documents` for this Stack.
 */
export async function sourceRowCount(harness: KgPostgresHarness): Promise<number> {
  const rows = await harness.db.execute<{ count: number }>(sql`
    select count(*)::int as count from wiki.source_documents where stack_id = ${harness.stackId}
  `);
  return rows[0].count;
}

/**
 * The body of one stored source, with the pipeline's own envelope removed.
 *
 * `buildDocument` writes `<frontmatter>\n\n<body>\n` and `parseFrontmatter` hands back one
 * newline on each side of the body, so dropping exactly that pair is the inverse. Trimming
 * would hide a trailing-newline normalisation, which is one of the rewrites these suites
 * exist to forbid.
 *
 * @param harness - The provisioned Stack.
 * @param identity - The source identity the ingest used, which is the table's key.
 * @returns The body as stored, byte for byte.
 */
export async function storedBody(
  harness: KgPostgresHarness,
  identity: string,
): Promise<string> {
  const rows = await sourceRows(harness, identity);
  if (rows.length !== 1) {
    throw new Error(`expected exactly one source row for ${identity}, found ${rows.length}`);
  }
  const { body } = parseFrontmatter(rows[0].content);
  return body.replace(/^\n/, "").replace(/\n$/, "");
}

/**
 * Newlines in a text: the count a collapse through Readability + Turndown destroys.
 *
 * @param text - Any text.
 * @returns The number of `\n` characters it holds.
 */
export function countNewlines(text: string): number {
  return text.split("\n").length - 1;
}
