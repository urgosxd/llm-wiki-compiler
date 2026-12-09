/**
 * @file T5 of `odd/tasks/wiki-event-sourced-topology.md` (S2, S7): the markdown render is
 * BYTE-IDENTICAL before and after this feature. Two independent claims, both measured on real bytes.
 *
 * ## Claim 1 — emission does not change the artefact
 *
 * Two compiles of ONE corpus, each from its OWN pristine database state (two Stacks, two fresh
 * project roots, the same staged sources), differing in exactly one thing: the first runs with the
 * topology port wired the way production wires it (`resolvePageSeams` supplies
 * `createPageTopologyEmitter`, `packages/wiki/src/dimensions/wiki/page-source-seam.ts`), the second
 * runs with that ONE member of the same seam bundle removed — the shape a file-backed run has, where
 * "there is no log to state anything in" is the whole reason nothing is emitted. Every page payload
 * is then compared as bytes.
 *
 * The two states are built TWICE rather than reused: feeding the second compile the first one's
 * output would make "identical" a tautology about a stack that was never independently compiled.
 *
 * ## Claim 2 — a stacked compile is stable
 *
 * One compile, capture every page, compile the SAME corpus again over the resulting Stack, capture
 * again, diff. The corpus is chosen so the RESOLVER adds links on the first pass (generation's body
 * names its neighbours in prose and contains no wikilink, so every `[[…]]` in the stored page is the
 * resolver's own doing) — a corpus whose first pass added nothing would be proving that an empty run
 * is empty. The second pass is run BOTH ways, and both are reported: the ordinary re-compile of an
 * unchanged Stack (which legitimately writes nothing, and says so), and the strongest form — a
 * regeneration of every page (`compileRecompiling(root, ["all"])`), which really rewrites the bytes
 * and must reproduce them exactly.
 *
 * ## Why the WHOLE payload is the comparison
 *
 * The page payload below is every artefact column the page store exposes — `slug`,
 * `page_directory`, `source_identity`, `title`, `summary`, `tags`, `links`, `aliases`,
 * `attribution_gaps`, `orphaned`, `archived`, `body` — plus the rendered markdown
 * (`renderPageMarkdown`, reached through the one public route that emits it,
 * `createResolverPageSource().listConcepts()`, whose `content` IS that render). A subset would let
 * an emission that dropped `attribution_gaps` or moved `aliases` pass while the prose stayed put,
 * and S2 covers the whole rendered artefact, not the body alone. Only the ledger columns
 * (`stack_id`, `created_at`, `updated_at`) are excluded, because they are per-run bookkeeping that
 * no two compiles can share and that nothing the emit path touches writes; the emit path runs
 * inside the page's transaction BEFORE the write, so an emission that altered the write would have
 * to alter one of the compared columns to have any effect at all.
 *
 * `links` is compared as a member of that payload AND asserted against the body it is derived from
 * (`extractWikilinkSlugs`, the exact call `buildPage` makes, `packages/wiki/src/pages/list.ts:219`),
 * so a body that moved would move `links` with it and cannot move one without the other.
 *
 * ## What "identical" is not allowed to mean
 *
 * An equality produced by an empty comparison is worthless, so every comparison here prints and
 * asserts its POPULATION first: how many pages, how many bytes, and that both sides hold the same
 * page inventory. And {@link it} "the comparator itself catches a one-character change" feeds the
 * same comparator a captured payload with ONE character of one body changed, so the tool that says
 * "identical" is shown to be capable of saying otherwise.
 *
 * ## Test-first, and why there is no RED here
 *
 * This task is a PROOF, not a behaviour change: no production line is written, and the property is
 * either already true or the feature has a regression. Manufacturing a failing test by breaking
 * production code would be theatre, so the evidence is the two byte comparisons plus the comparator
 * check above, which is the only new failure mode this file can have.
 *
 * ## When this file may skip
 *
 * Same conditions as the sibling database suites: `createKgPostgresHarness` throws the actionable
 * "no database" failure unless `LLMWIKI_TEST_ALLOW_NO_DATABASE=1`, and the cases below register
 * themselves as SKIPPED when the harness reports the database unreachable.
 */
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";

import { DATABASE_URL, createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import { captureProcessIo } from "./fixtures/process-io.js";
import { extractionAnswer, stubCompileProvider } from "./fixtures/compile-provider.js";
import { provisionStack, type ProvisionedStack } from "./fixtures/stack-harness.js";
import { compileAndReport, compileRecompiling } from "../packages/wiki/src/compiler/index.js";
import { saveSourceDocument } from "../packages/wiki/src/dimensions/wiki/source-documents-store.js";
import { listStoredPagesUnfiltered } from "../packages/wiki/src/dimensions/wiki/page-store.js";
import { createResolverPageSource } from "../packages/wiki/src/dimensions/wiki/page-scan-source.js";
import * as pageSourceSeam from "../packages/wiki/src/dimensions/wiki/page-source-seam.js";
import { extractWikilinkSlugs } from "../packages/wiki/src/wiki/collect.js";
import type { CompileResult } from "../packages/wiki/src/utils/types.js";

/**
 * This process's per-run database, taken at module load so the `skipIf` below can read it.
 *
 * The two Stacks each case compares are provisioned per case; this harness exists for the
 * reachability gate and for the ONE connection every read below shares, which is the same database
 * either Stack lives in.
 */
const harness = await createKgPostgresHarness("markdown-byte-identity");
const { db, reachable } = harness;

/** Environment variable selecting the Stack a dimension write lands in. */
const STACK_ID_ENV_VAR = "AKS_STACK_ID";

/** Environment variable carrying the connection string the dimension layer uses. */
const DATABASE_URL_ENV_VAR = "AKS_DATABASE_URL";

/**
 * The real seam resolver, captured BEFORE any spy replaces the module's export.
 *
 * The port-stripped compile calls this one and removes a single member of the bundle it returns, so
 * the run under comparison differs from production in one field and in nothing else.
 */
const realResolvePageSeams = pageSourceSeam.resolvePageSeams;

/**
 * One staged source and the concept its text extracts.
 *
 * The extraction prompt also carries the wiki index — and therefore every title compiled so far —
 * so the stub below routes on the SOURCE MARKER rather than on a title, exactly as the sibling
 * compile-path fixtures do.
 */
interface CorpusSource {
  readonly marker: string;
  readonly identity: string;
  /** The concept the text extracts; also the source's title and heading. */
  readonly concept: string;
}

/** The three-source corpus every case stages. */
const CORPUS = [
  { marker: "ALPHA SOURCE", identity: "https://byte-identity.test/alpha", concept: "Alpha Topic" },
  { marker: "BETA SOURCE", identity: "https://byte-identity.test/beta", concept: "Beta Topic" },
  { marker: "GAMMA SOURCE", identity: "https://byte-identity.test/gamma", concept: "Gamma Topic" },
] satisfies readonly CorpusSource[];

/**
 * The bodies the model writes, keyed by the concept the generation prompt names.
 *
 * NO WIKILINKS, deliberately: every neighbour is named in PROSE, so the resolver is what turns the
 * mentions into `[[…]]`. That is what makes these corpora exercise the emit path (a rewrite is what
 * states an edge) and what makes claim 2's first pass an ADDITION rather than a re-render.
 */
type Bodies = Readonly<Record<string, string>>;

/** The corpus claim 1 compiles twice: both neighbours of alpha named in prose. */
const LINKED_BODIES: Bodies = {
  "Alpha Topic": "Alpha Topic cites Beta Topic and Gamma Topic in the same breath.",
  "Beta Topic": "Beta Topic stands alone.",
  "Gamma Topic": "Gamma Topic points back to Alpha Topic.",
};

/**
 * The corpus claim 2 stacks: alpha names TWO neighbours in prose, so the first pass adds two links.
 *
 * Two additions rather than one because the second pass then has something to reproduce on both
 * sides of the one page, and because a resolver that added only its first mention would be visible.
 */
const STACKED_BODIES: Bodies = {
  "Alpha Topic": "Alpha Topic cites Beta Topic here and Gamma Topic there.",
  "Beta Topic": "Beta Topic stands alone.",
  "Gamma Topic": "Gamma Topic stands alone.",
};

/** The Stack compiled WITH the topology port wired as production wires it. */
let withPort: ProvisionedStack;

/** The Stack compiled with that ONE seam member removed. */
let withoutPort: ProvisionedStack;

/** Fresh project root for {@link withPort}; empty before its compile. */
let withPortRoot: string;

/** Fresh project root for {@link withoutPort}; empty before its compile. */
let withoutPortRoot: string;

beforeEach(async () => {
  withPort = await provisionStack("markdown-byte-identity-port");
  withoutPort = await provisionStack("markdown-byte-identity-bare");
  // Two roots, not one: the two compiles must differ in the port and in NOTHING else, and a shared
  // root would hand the second compile whatever lock, journal or state the first one left behind.
  withPortRoot = await scratchRoot("byte-identity-port-");
  withoutPortRoot = await scratchRoot("byte-identity-bare-");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await withPort.release();
  await withoutPort.release();
  await rm(withPortRoot, { recursive: true, force: true });
  await rm(withoutPortRoot, { recursive: true, force: true });
});

afterAll(async () => {
  // Hygiene, not isolation: this process owns its database, and the delete cascades to every row
  // keyed by the Stacks this file created, `public.graph_events` included.
  await harness.cleanup();
});

/**
 * One empty project root, with the directory a compile expects to exist.
 *
 * Outside the worktree, and removed by the teardown above.
 *
 * @param prefix - Suffix naming which side of a comparison the root belongs to.
 * @returns The root's absolute path.
 */
async function scratchRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix));
  await mkdir(path.join(root, "wiki", "concepts"), { recursive: true });
  return root;
}

/**
 * The environment one compile runs with, naming the Stack it must write to.
 *
 * @param stackId - The tenant to compile into.
 * @returns A fresh environment object, so no case can mutate another's.
 */
function envFor(stackId: string): NodeJS.ProcessEnv {
  return {
    [DATABASE_URL_ENV_VAR]: DATABASE_URL,
    [STACK_ID_ENV_VAR]: stackId,
    LLMWIKI_PROVIDER: "anthropic",
    ANTHROPIC_API_KEY: "offline-key",
    LLMWIKI_EMBEDDINGS: "off",
  };
}

/**
 * Stub the model for one corpus, and publish the provider variables into the ambient environment.
 *
 * The environment half is load-bearing rather than habit: `compileRecompiling` takes no options, so
 * its Stack AND its provider both come from `process.env`, and a case that stubbed only the
 * prototype would hand that run whatever the worker happens to have.
 *
 * Extraction routes on the SOURCE MARKER because the extraction prompt also carries the wiki index,
 * and therefore every title compiled so far; the generation prompt is answered by the title it says
 * it is writing about.
 *
 * @param bodies - What each concept's page should say.
 */
function stubModel(bodies: Bodies): void {
  vi.stubEnv("LLMWIKI_PROVIDER", "anthropic");
  vi.stubEnv("ANTHROPIC_API_KEY", "offline-key");
  vi.stubEnv("LLMWIKI_EMBEDDINGS", "off");
  const conceptNamed = (system: string): string =>
    CORPUS.find((source) => system.includes(source.marker))?.concept ?? CORPUS[0].concept;
  const titleWritten = (system: string): string =>
    /Concept to write about: "([^"]+)"/.exec(system)?.[1] ?? "";
  stubCompileProvider({
    extraction: (system) => extractionAnswer([conceptNamed(system)]),
    body: (system) => bodies[titleWritten(system)] ?? "",
  });
}

/**
 * Stage one instance of the corpus in a Stack's source rows.
 *
 * @param stackId - The tenant to stage into.
 * @param bodies - What each concept's page should say.
 */
async function stageCorpus(stackId: string, bodies: Bodies): Promise<void> {
  for (const source of CORPUS) {
    await saveSourceDocument(db, stackId, {
      title: source.concept,
      source: source.identity,
      document: `# ${source.concept}\n\n${source.marker}: ${bodies[source.concept] ?? ""}\n`,
    });
  }
}

/**
 * Remove the topology port from the seam bundle, leaving every other seam untouched.
 *
 * This is the ONE difference between the two compiles of claim 1, and it is the same shape a
 * file-backed run has: `resolvePageSeams` returns `{}` there, so `seams.topologyEmission` is
 * absent and every emission call site (the resolver's delta, the alias orphaning's `ConceptMerged`,
 * genesis and the reconciliation backstop) is a no-op by construction. The case asserts the
 * absence on the LOG below rather than trusting this replacement.
 */
function stripTopologyPort(): void {
  vi.spyOn(pageSourceSeam, "resolvePageSeams").mockImplementation(
    (...args: Parameters<typeof realResolvePageSeams>) => {
      const seams: pageSourceSeam.PageSeams = realResolvePageSeams(...args);
      return { ...seams, topologyEmission: undefined };
    },
  );
}

/**
 * Compile one Stack through the public entry point, with or without the topology port.
 *
 * @param root - The project root to compile.
 * @param stackId - The tenant to compile into.
 * @param port - True for the production wiring, false to remove the port.
 * @returns The compile's report.
 */
async function compileStack(
  root: string,
  stackId: string,
  port: boolean,
  bodies: Bodies = LINKED_BODIES,
): Promise<CompileResult> {
  // Installed BEFORE the provider stub so the run resolves its seams through it; both are spies, so
  // the `finally` below restores them together and nothing leaks into the next case.
  if (!port) stripTopologyPort();
  stubModel(bodies);
  captureProcessIo();
  try {
    return await compileAndReport(root, { env: envFor(stackId), embeddings: false });
  } finally {
    // Restored so this file's own comparison output reaches the reporter instead of the compile's
    // capture. The next run reinstalls what it needs.
    vi.restoreAllMocks();
  }
}

/**
 * Run one regeneration of every page in a Stack, the strongest form of a second compile.
 *
 * `compileRecompiling` takes no environment — it is the lever the version report points at, and it
 * reads the ambient one — so the Stack is published into `process.env` for the call. That is also
 * the shape the CLI caller has, which is why it is not simulated away.
 *
 * @param root - The project root to compile.
 * @param stackId - The tenant the pages belong to.
 * @param bodies - The bodies the model writes on this pass.
 * @returns The compile's report, whose `pages` are the pages it rewrote.
 */
async function recompileAll(
  root: string,
  stackId: string,
  bodies: Bodies = STACKED_BODIES,
): Promise<CompileResult> {
  vi.stubEnv(STACK_ID_ENV_VAR, stackId);
  vi.stubEnv(DATABASE_URL_ENV_VAR, DATABASE_URL);
  stubModel(bodies);
  captureProcessIo();
  try {
    return await compileRecompiling(root, ["all"]);
  } finally {
    vi.restoreAllMocks();
  }
}

/**
 * One page's WHOLE artefact payload, as the comparison below holds it.
 *
 * Every field is a column the page store exposes or the render the store derives from those
 * columns; the ledger columns (`created_at`, `updated_at`) and `stack_id` are absent for the reason
 * the file header gives.
 */
interface PagePayload {
  readonly slug: string;
  readonly pageDirectory: string;
  readonly sourceIdentity: string | null;
  readonly title: string;
  readonly summary: string;
  readonly tags: readonly string[];
  readonly links: readonly string[];
  readonly aliases: readonly string[];
  readonly attributionGaps: readonly string[];
  readonly orphaned: boolean;
  readonly archived: boolean;
  readonly body: string;
  readonly markdown: string;
}

/** One page's payload serialized to the exact bytes the comparison holds. */
interface PageBytes {
  readonly slug: string;
  readonly bytes: Buffer;
}

/**
 * Every page of a Stack, as its complete artefact payload.
 *
 * Pages are ordered by slug because the store's own order is `updated_at desc` — a read order built
 * from the ledger column this comparison excludes. Sorting canonicalizes the ORDER of the
 * comparison, not its content: every page and every byte of every page is still compared.
 *
 * @param stackId - The tenant to capture.
 * @returns One payload per stored page, ordered by slug.
 */
async function capturePages(stackId: string): Promise<PagePayload[]> {
  const stored = await listStoredPagesUnfiltered(db as unknown as DatabaseHandle, stackId);
  const sourceIdentities = new Map(
    (
      (await db.execute(sql`
        select slug, source_identity as "sourceIdentity" from wiki.pages
        where stack_id = ${stackId}::uuid
      `)) as unknown as { slug: string; sourceIdentity: string | null }[]
    ).map((row) => [row.slug, row.sourceIdentity] as const),
  );
  // The public route to `renderPageMarkdown`: the resolver's own source rebuilds a stored page as
  // the exact markdown a rewrite would read, and re-rendering it in this file would be a second
  // implementation of the thing under test.
  const markdown = new Map(
    (await createResolverPageSource(db as never, stackId).listConcepts()).map(
      (page) => [page.slug, page.content] as const,
    ),
  );
  return stored
    .map((page) => ({
      slug: page.slug,
      pageDirectory: page.pageDirectory,
      sourceIdentity: sourceIdentities.get(page.slug) ?? null,
      title: page.title,
      summary: page.summary,
      tags: page.tags,
      links: page.links,
      aliases: page.aliases ?? [],
      attributionGaps: page.attributionGaps ?? [],
      orphaned: page.orphaned,
      archived: page.archived,
      body: page.body ?? "",
      markdown: markdown.get(page.slug) ?? "",
    }))
    .sort((left, right) => left.slug.localeCompare(right.slug));
}

/**
 * Serialize a payload set to comparable bytes.
 *
 * @param pages - The payload set to serialize.
 * @returns One buffer per page, in payload order.
 */
function payloadBytes(pages: readonly PagePayload[]): PageBytes[] {
  return pages.map((page) => ({
    slug: page.slug,
    bytes: Buffer.from(JSON.stringify(page), "utf8"),
  }));
}

/** One observed difference between two payload sets. */
interface ByteDifference {
  /** The page that differs, or {@link WHOLE_SET} when the inventories differ. */
  readonly slug: string;
  /** What moved, quoted with the bytes around it. */
  readonly detail: string;
}

/** Marker for a difference in the page SET rather than in one page's bytes. */
const WHOLE_SET = "<page set>";

/** Characters of context quoted on each side of a differing byte. */
const CONTEXT_BYTES = 40;

/**
 * Describe the first byte where two encodings differ, with context on both sides.
 *
 * Quoted through `JSON.stringify` so a control character, a trailing space or a newline is visible
 * in the failure instead of rendering as the same text twice.
 *
 * @param left - The bytes on the left side.
 * @param right - The bytes on the right side.
 * @returns A one-line description naming the offset, the lengths and both contexts.
 */
function describeDifference(left: Buffer, right: Buffer): string {
  const shortest = Math.min(left.length, right.length);
  let offset = 0;
  while (offset < shortest && left[offset] === right[offset]) offset += 1;
  const from = Math.max(0, offset - CONTEXT_BYTES);
  const quote = (bytes: Buffer): string =>
    JSON.stringify(bytes.subarray(from, offset + CONTEXT_BYTES).toString("utf8"));
  return `first difference at byte ${offset} of ${left.length}/${right.length}: left=${quote(left)} right=${quote(right)}`;
}

/**
 * Every way two payload sets differ, in both directions.
 *
 * @param left - The bytes on the left side.
 * @param right - The bytes on the right side.
 * @returns One entry per differing page and, when the inventories disagree, one for the set.
 */
function byteDifferences(left: readonly PageBytes[], right: readonly PageBytes[]): ByteDifference[] {
  const differences: ByteDifference[] = [];
  const inventories = (pages: readonly PageBytes[]): string =>
    pages.map((page) => page.slug).join("\u0000");
  if (inventories(left) !== inventories(right)) {
    differences.push({
      slug: WHOLE_SET,
      detail: `page inventories differ: left=[${left.map((page) => page.slug)}] right=[${right.map((page) => page.slug)}]`,
    });
  }
  const rightBySlug = new Map(right.map((page) => [page.slug, page.bytes] as const));
  for (const page of left) {
    const other = rightBySlug.get(page.slug);
    if (other === undefined || page.bytes.equals(other)) continue;
    differences.push({ slug: page.slug, detail: describeDifference(page.bytes, other) });
  }
  return differences;
}

/**
 * Assert two payload sets are byte-identical, quoting the population and any difference.
 *
 * @param label - Which measurement this is, quoted with the result.
 * @param left - The payload set on the left side.
 * @param right - The payload set on the right side.
 * @param expectedPages - The page count BOTH sides must hold, so an empty comparison cannot pass.
 */
function expectSameBytes(
  label: string,
  left: readonly PagePayload[],
  right: readonly PagePayload[],
  expectedPages: number,
): void {
  const leftBytes = payloadBytes(left);
  const rightBytes = payloadBytes(right);
  const total = (pages: readonly PageBytes[]): number =>
    pages.reduce((count, page) => count + page.bytes.length, 0);
  const differences = byteDifferences(leftBytes, rightBytes);
  console.log(
    `[byte-identity] ${label}: pages=${leftBytes.length}/${rightBytes.length} (expected ${expectedPages}) | ` +
      `left_bytes=${total(leftBytes)} | right_bytes=${total(rightBytes)} | ` +
      `differing=${differences.length}${differences.length === 0 ? "" : ` ${JSON.stringify(differences)}`}`,
  );
  // The population FIRST: "no differences" between two empty sets is not evidence of anything.
  expect(leftBytes.map((page) => page.slug), `${label}: the left side holds the corpus`).toHaveLength(expectedPages);
  expect(rightBytes.map((page) => page.slug), `${label}: both sides hold the SAME pages`).toEqual(
    leftBytes.map((page) => page.slug),
  );
  expect(total(leftBytes), `${label}: the comparison is over real bytes`).toBeGreaterThan(0);
  expect(differences, `${label}: the page payloads must be byte-identical`).toEqual([]);
}

/**
 * Assert every page's `links` is exactly what its stored body derives to.
 *
 * `linkDerivation` is `buildPage`'s own call (`extractWikilinkSlugs(body)`,
 * `packages/wiki/src/pages/list.ts:219`), so this pins the derived artefact against its source
 * rather than capturing the two independently.
 *
 * @param label - Which measurement this is, quoted with the result.
 * @param pages - The captured payload set.
 */
function expectLinksDerivedFromBody(label: string, pages: readonly PagePayload[]): void {
  const derived = pages.map((page) => [page.slug, extractWikilinkSlugs(page.body)] as const);
  console.log(`[byte-identity] ${label}: links derived from the stored bodies = ${JSON.stringify(derived)}`);
  for (const page of pages) {
    expect(page.links, `${label}: ${page.slug}.links is extractWikilinkSlugs(body)`).toEqual(
      extractWikilinkSlugs(page.body),
    );
  }
}

/**
 * Every wiki topology fact one Stack's log holds, narrowed to the columns this file prints.
 *
 * @param stackId - The tenant to read.
 * @returns One entry per event, in registration order.
 */
async function wikiEvents(stackId: string): Promise<{ eventType: string; streamKey: string }[]> {
  return (await db.execute(sql`
    select event_type as "eventType", stream_key as "streamKey" from public.graph_events
    where stack_id = ${stackId}::uuid and graph_kind = 'wiki' order by seq asc
  `)) as unknown as { eventType: string; streamKey: string }[];
}

/** The slugs the three-source corpus compiles to, in the order the corpus declares them. */
const CORPUS_SLUGS = ["alpha-topic", "beta-topic", "gamma-topic"] as const;

/**
 * Assert the two compiles of claim 1 really differed in their emission.
 *
 * The comparison is worthless without both halves: two runs that both emitted nothing would also
 * produce identical bytes. So the port run must have stated facts and the stripped run must have
 * stated NONE, and both counts are quoted.
 *
 * @param emittedStackId - The Stack compiled with the port.
 * @param bareStackId - The Stack compiled without it.
 */
async function expectEmissionSeparatesTheRuns(
  emittedStackId: string,
  bareStackId: string,
): Promise<void> {
  const emittedFacts = await wikiEvents(emittedStackId);
  const bareFacts = await wikiEvents(bareStackId);
  console.log(
    `[byte-identity] claim 1 log: with_port=${emittedFacts.length} fact(s) ` +
      `${JSON.stringify(emittedFacts.map((row) => row.eventType))} | without_port=${bareFacts.length} fact(s)`,
  );
  expect(emittedFacts.length, "the port run really emitted topology facts").toBeGreaterThan(0);
  expect(bareFacts, "the stripped run really had no port: it stated nothing").toEqual([]);
}

/**
 * Assert the links in one stored page are the RESOLVER's, because generation wrote prose only.
 *
 * Without this the byte comparison could be stable because nothing happened: a corpus whose
 * generated bodies already carried their wikilinks would exercise no rewrite, and a rewrite is what
 * states an edge.
 *
 * @param label - Which measurement this is, quoted with the result.
 * @param generatedBody - The body the model wrote for the page.
 * @param pages - The captured payload set.
 * @param slug - The page whose links the resolver added.
 * @param links - The exact wikilinks the resolver must have written.
 */
function expectResolverAddedLinks(
  label: string,
  generatedBody: string,
  pages: readonly PagePayload[],
  slug: string,
  links: readonly string[],
): void {
  expect(generatedBody, `${label}: generation wrote prose and no wikilink`).not.toContain("[[");
  const page = pages.find((entry) => entry.slug === slug);
  for (const link of links) {
    expect(page?.body, `${label}: the resolver wrote ${link} into ${slug}`).toContain(link);
  }
}

/**
 * Run the strongest form of a second compile: regenerate every page, then compare the bytes.
 *
 * @param stackId - The tenant whose pages are regenerated.
 * @param before - The payload set captured before this compile.
 * @param factsBefore - How many wiki facts the log held before it.
 * @returns The payload set captured afterwards.
 */
async function expectRecompileReproduces(
  stackId: string,
  before: readonly PagePayload[],
  factsBefore: number,
): Promise<PagePayload[]> {
  const recompiled = await recompileAll(withPortRoot, stackId);
  const factsAfter = (await wikiEvents(stackId)).length;
  console.log(
    `[byte-identity] claim 2 recompile: compiled=${recompiled.compiled} skipped=${recompiled.skipped} ` +
      `pages_written=${JSON.stringify(recompiled.pages)} errors=${JSON.stringify(recompiled.errors)} | ` +
      `log facts ${factsBefore} -> ${factsAfter}`,
  );
  expect(recompiled.errors).toEqual([]);
  expect(
    recompiled.pages,
    "the pages this second compile WROTE, as opposed to the ones it skipped",
  ).toEqual([...CORPUS_SLUGS]);
  const after = await capturePages(stackId);
  expectSameBytes("claim 2 (first compile vs full recompile)", before, after, CORPUS.length);
  return after;
}

/**
 * Compile the stacked corpus once and prove the resolver is what added alpha's links.
 *
 * @param stackId - The tenant to compile into.
 * @returns The payload set captured after that first compile.
 */
async function firstCompileOfStackedCorpus(stackId: string): Promise<PagePayload[]> {
  await stageCorpus(stackId, STACKED_BODIES);
  expect((await compileStack(withPortRoot, stackId, true, STACKED_BODIES)).errors).toEqual([]);
  const before = await capturePages(stackId);
  // THE FIRST PASS MUST HAVE ADDED LINKS, or the second pass has nothing to reproduce.
  expectResolverAddedLinks("claim 2, first compile", STACKED_BODIES["Alpha Topic"] ?? "", before, "alpha-topic", [
    "[[beta-topic|Beta Topic]]",
    "[[gamma-topic|Gamma Topic]]",
  ]);
  expectLinksDerivedFromBody("claim 2, first compile", before);
  return before;
}

/**
 * Run the SECOND compile in its ordinary form and report what it actually did.
 *
 * The sources are unchanged, so the pipeline detects nothing and takes its no-change path. That is
 * REPORTED rather than assumed: a reader has to be able to see that this was a real second run and
 * not a call the harness skipped, and to see that it wrote no page.
 *
 * @param stackId - The tenant whose pages were captured before this run.
 * @param before - The payload set captured after the first compile.
 */
async function expectSecondCompileWritesNoPage(
  stackId: string,
  before: readonly PagePayload[],
): Promise<void> {
  const second = await compileStack(withPortRoot, stackId, true, STACKED_BODIES);
  console.log(
    `[byte-identity] claim 2 second compile: compiled=${second.compiled} skipped=${second.skipped} ` +
      `deleted=${second.deleted} pages_written=${JSON.stringify(second.pages)} errors=${JSON.stringify(second.errors)}`,
  );
  expect(second.errors).toEqual([]);
  expectSameBytes("claim 2 (first vs second compile)", before, await capturePages(stackId), CORPUS.length);
}

it.skipIf(!reachable)(
  "does not change the artefact: a compile that emits and one that cannot produce the same page bytes",
  async () => {
    // TWO independent starting states. Each Stack gets the corpus staged into its own source rows
    // and each root starts empty, so neither compile inherits anything from the other.
    const emittedStackId = withPort.harness.stackId;
    const bareStackId = withoutPort.harness.stackId;
    await stageCorpus(emittedStackId, LINKED_BODIES);
    await stageCorpus(bareStackId, LINKED_BODIES);
    expect(await capturePages(emittedStackId), "the port Stack starts empty").toEqual([]);
    expect(await capturePages(bareStackId), "the bare Stack starts empty").toEqual([]);

    const emitted = await compileStack(withPortRoot, emittedStackId, true);
    const bare = await compileStack(withoutPortRoot, bareStackId, false);
    expect({ emitted: emitted.errors, bare: bare.errors }).toEqual({ emitted: [], bare: [] });

    await expectEmissionSeparatesTheRuns(emittedStackId, bareStackId);

    const portPages = await capturePages(emittedStackId);
    expectResolverAddedLinks("claim 1", LINKED_BODIES["Alpha Topic"] ?? "", portPages, "alpha-topic", [
      "[[beta-topic|Beta Topic]]",
      "[[gamma-topic|Gamma Topic]]",
    ]);
    expectLinksDerivedFromBody("claim 1", portPages);
    expectSameBytes("claim 1 (port vs no port)", portPages, await capturePages(bareStackId), CORPUS.length);
  },
  300_000,
);

it.skipIf(!reachable)(
  "does not move the prose: the same corpus compiled again over the resulting Stack",
  async () => {
    const stackId = withPort.harness.stackId;
    const before = await firstCompileOfStackedCorpus(stackId);
    const factsBefore = (await wikiEvents(stackId)).length;

    await expectSecondCompileWritesNoPage(stackId, before);

    // SECOND RUN, strongest form: every page is REGENERATED and rewritten, so this pass really
    // moves bytes through the whole pipeline instead of short-circuiting on unchanged sources.
    const after = await expectRecompileReproduces(stackId, before, factsBefore);
    expectLinksDerivedFromBody("claim 2, after the recompile", after);
  },
  300_000,
);

it.skipIf(!reachable)(
  "the comparator itself catches a one-character change to a captured body",
  async () => {
    // The tool that reports "identical" above must be able to report otherwise, on real bytes and
    // not on a hand-written string. One character of one captured body moves; nothing else does.
    await stageCorpus(withPort.harness.stackId, LINKED_BODIES);
    expect((await compileStack(withPortRoot, withPort.harness.stackId, true)).errors).toEqual([]);
    const captured = await capturePages(withPort.harness.stackId);
    expect(captured.length).toBe(CORPUS.length);

    const target = captured[0] as PagePayload;
    const mutated: PagePayload[] = captured.map((page, index) =>
      index === 0 ? { ...page, body: `${page.body.slice(0, -2)}Z${page.body.slice(-1)}` } : page,
    );

    const differences = byteDifferences(payloadBytes(captured), payloadBytes(mutated));
    console.log(`[byte-identity] comparator check: ${JSON.stringify(differences)}`);
    expect(differences, "a one-character change to a captured body is a difference").toHaveLength(1);
    expect(differences[0]?.slug).toBe(target.slug);
    expect(differences[0]?.detail).toContain("first difference at byte");

    // And the same pair is equal before the mutation, so the failure above is the MUTATION and not
    // a comparator that always reports a difference.
    expect(byteDifferences(payloadBytes(captured), payloadBytes(captured))).toEqual([]);
  },
  300_000,
);
