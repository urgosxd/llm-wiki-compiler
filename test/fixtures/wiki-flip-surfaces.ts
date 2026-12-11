/**
 * @file The THREE SURFACES of one staged compile, for T6a: the bodies the viewer reads, the log's
 * own fold, and the materialized derived rows — normalized to the same canonical pairs so two
 * surfaces can be compared structurally.
 *
 * ## One run, three witnesses
 *
 * Every surface below describes ONE compile, staged the way `test/fixtures/topology-window-suite.ts`
 * stages its corpora: the pages are written through the PRODUCTION sink
 * (`createPageWriteSink`), and the run's links and topology facts are resolved through the
 * PRODUCTION seam (`resolveAndApplyLinks`) with the REAL emitter (`createPageTopologyEmitter`).
 * Nothing here inserts a log row by hand and nothing hand-builds a projection: a hand-built fold
 * would be the answer rather than the check.
 *
 * The three surfaces, in the terms the S5 declaration fixes:
 *
 * 1. BODIES — `collectViewerPages(root)` over the corpus's markdown root, i.e. the pre-flip
 *    authority: the edge set parsed from page bodies AT READ TIME. Its `outgoingLinks` are real
 *    edges; its `danglingLinks` are GHOSTS — a mention of a page that does not exist — and they are
 *    returned as their OWN population, never merged into the edge set.
 * 2. FOLD — `projectWikiTopology(createEventStore(db), stackId)`, filtered to `validTo === null`
 *    for edges and `retiredAt === null` for nodes. This IS "rebuilt from the log alone": the
 *    emitter's own `rebuildWikiPageLinks` computes exactly this fold before inserting.
 * 3. TABLES — `wiki.page_links` / `wiki.page_nodes` for the Stack, current rows only. Read on the
 *    HARNESS connection, which BYPASSES the row-level policy (it connects as a superuser), so this
 *    surface asserts what was STORED and says nothing about what a tenant-bound reader could see —
 *    the same caveat `test/fixtures/topology-window-suite.ts` states for its own fingerprint read.
 *
 * ## No timestamp is content
 *
 * Every surface is normalized to `[fromPageId, toPageId]` pairs and page-id strings, and both are
 * SORTED, so two surfaces compare structurally. Validity is compared as `is null` and never by
 * instant: the VALUES of `valid_from`/`valid_to`/`declared_at`/`retired_at` are excluded on purpose,
 * because comparing them would make any number taken over these surfaces depend on the wall clock.
 * No surface below carries a `Date`, and no key names a validity mark.
 *
 * ## The derived population `P_stack`, and why its exclusions are RETURNED
 *
 * {@link pStackOf} applies the predicate the S5 declaration fixed: a row whose `from_page_id` /
 * `page_id` satisfies `isWikiPageId`, the guard the projector itself decides what it can address
 * with. That predicate is IMPORTED from `topology-projection.ts` and re-exported here, never
 * restated: a population predicate that can drift from the projector's guard is a second spelling
 * of one fact, and `P_stack` must be the projector's own rule. Rows failing it cannot be named by
 * any event kind, so no log could reconstruct them. The excluded rows are RETURNED beside the kept
 * ones rather than dropped, because `Anything the comparison does not look at must be named as
 * excluded, on purpose, in the record`.
 *
 * ## What this fixture does NOT do
 *
 * It states no claim. Whether the divergence between BODIES and FOLD is zero is T6b's number, and
 * taking it here — before its exemptions exist — would be building the answer.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { sql } from "drizzle-orm";

import { createEventStore } from "@repo/foundation/graph-events";

import { inTenantScope, type WikiCaseHarness } from "./wiki-case.js";
import { createPageWriteSink } from "../../packages/wiki/src/dimensions/wiki/page-write-sink.js";
import { deleteStoredPage } from "../../packages/wiki/src/dimensions/wiki/page-store.js";
import { createPageTopologyEmitter } from "../../packages/wiki/src/dimensions/wiki/topology-emission.js";
import {
  isWikiPageId,
  projectWikiTopology,
} from "../../packages/wiki/src/dimensions/wiki/topology-projection.js";
import { WIKI_PAGE_DIRECTORY, wikiPageId } from "../../packages/wiki/src/dimensions/wiki/page-topology-identity.js";
import { collectViewerPages } from "../../packages/wiki/src/viewer/collect.js";
import { resolveAndApplyLinks } from "../../packages/wiki/src/compiler/resolver.js";
import type { PageBatchTransaction } from "../../packages/wiki/src/trust/page-apply.js";
import type { PageDirectory } from "../../packages/wiki/src/pages/list.js";
import { buildFrontmatter } from "../../packages/wiki/src/utils/markdown.js";

/**
 * The projector's own page-id guard, re-exported so a comparison needs no second spelling of it.
 *
 * `P_stack` is defined as this predicate (`## Compared surface`, the S5 declaration), so a capture
 * that restated it could drift from the rule the projector actually applies and the population
 * would stop being the projector's. `topology-projection.ts` exports it for exactly this reason.
 */
export { isWikiPageId };

/** One edge of a topology, as `[fromPageId, toPageId]`. */
export type Edge = readonly [string, string];

/** A topology surface, normalized: edges as id pairs, nodes as page ids, both sorted. */
export interface TopologySurface {
  /** The surface's edges, sorted by `(from, to)`. */
  readonly edges: readonly Edge[];
  /** The surface's page ids, sorted. */
  readonly nodes: readonly string[];
}

/** The pre-flip surface: the page set and edges of the markup on disk, PLUS its ghosts. */
export interface BodiesSurface extends TopologySurface {
  /** Mentions of pages that do not exist, as `[mentioning page, id the mention names]`, sorted. */
  readonly ghosts: readonly Edge[];
}

/** The three surfaces of one staged run. */
export interface CapturedSurfaces {
  /** The bodies the viewer parses at read time. */
  readonly bodies: BodiesSurface;
  /** The log alone, folded and written nowhere. */
  readonly fold: TopologySurface;
  /** The materialized derived rows, current only. */
  readonly tables: TopologySurface;
}

/** `P_stack`'s answer: what the predicate kept, what it excluded, and the counts of both. */
export interface PStackedSurface {
  /** The rows the predicate keeps: the population the comparison is taken over. */
  readonly kept: TopologySurface;
  /** The rows it excludes, RETURNED rather than dropped, so the record can name them. */
  readonly excluded: TopologySurface;
  /** The four numbers, one per set, so a caller can print them without re-counting. */
  readonly counts: {
    readonly edges: number;
    readonly nodes: number;
    readonly excludedEdges: number;
    readonly excludedNodes: number;
  };
}

/** One corpus page: its identity, the frontmatter title, and the prose its body holds. */
export interface CorpusPage {
  /** Bare slug, which is also its filename stem. */
  readonly slug: string;
  /** The frontmatter title. */
  readonly title: string;
  /** The markdown body, frontmatter excluded. */
  readonly prose: string;
  /**
   * Whether this identity is RETIRED, which this wiki spells as an orphaned page (D3) rather than a
   * deleted one. In file mode the flag travels in frontmatter, and the resolver's index drops it —
   * which is what makes the page exist for the viewer and be absent from the index at once.
   */
  readonly orphaned?: boolean;
}

/**
 * The corpus, one element per population the capture must be able to tell apart.
 *
 * Nothing here was chosen after seeing a divergence; each entry is one of the three populations the
 * task names:
 *
 * - the ORDINARY population: a chain of links between pages that all exist (`alpha -> beta ->
 *   gamma`);
 * - a GHOST: alpha mentions `[[quantum-foam]]`, which no page backs, so the ghost population is
 *   measurably separate from the edge set;
 * - an ORPHANED page: `retired-note` exists as a page and a body but is not an index member, so a
 *   mention of it is a real body edge the index and therefore the log cannot state;
 * - a page whose IDENTITY THE QUALIFIED GRAMMAR CANNOT EXPRESS: `Ratio 3:1` is a perfectly ordinary
 *   wiki title, the file backend keeps its stem verbatim, and the id it forms (`concepts/Ratio 3:1`)
 *   is rejected by `parseQualifiedPageId` because a page part may not contain `:`. That is the row
 *   the S5 declaration's exclusion exists for — `no event kind can name them, so no log could
 *   reconstruct them` — and it is retired as well, so it never enters the resolver's index and the
 *   emitter is never asked to key an identity the store would refuse.
 */
export const CAPTURE_CORPUS: readonly CorpusPage[] = [
  { slug: "alpha-topic", title: "Alpha Topic", prose: "Alpha Topic cites [[beta-topic|Beta Topic]] here and mentions [[quantum-foam]] once." },
  { slug: "beta-topic", title: "Beta Topic", prose: "Beta Topic cites [[gamma-topic|Gamma Topic]] and [[retired-note|Retired Note]] here." },
  { slug: "gamma-topic", title: "Gamma Topic", prose: "Gamma Topic stands alone." },
  { slug: "retired-note", title: "Retired Note", prose: "Retired Note stands alone.", orphaned: true },
  { slug: "Ratio 3:1", title: "Ratio 3:1", prose: "Ratio 3:1 stands alone.", orphaned: true },
];

/** The ghost the corpus carries: the page id a mention names and no page backs. */
export const GHOST_PAGE_ID = wikiPageId("quantum-foam");

/** The page the corpus retires: it exists as a page and is not an index member. */
export const ORPHANED_PAGE_ID = wikiPageId("retired-note");

/** The page id the qualified grammar cannot express, so no event kind can name it. */
export const UNNAMEABLE_PAGE_ID = wikiPageId("Ratio 3:1");

/** One page's full markdown, frontmatter included, exactly as the file and the row both hold it. */
function markdownOf(page: CorpusPage): string {
  const frontmatter = page.orphaned === true
    ? { title: page.title, summary: "Staged.", orphaned: true }
    : { title: page.title, summary: "Staged." };
  return `${buildFrontmatter(frontmatter)}\n\n${page.prose}\n`;
}

/**
 * Write the corpus to the project root's markdown directory.
 *
 * The bytes written here are the corpus's INPUT, which is what makes BODIES a read of the same
 * compile the seam runs over rather than a second corpus invented to agree with it.
 *
 * @param root - The project root the resolver and the viewer both read.
 * @param corpus - The pages to write.
 */
async function writeCorpus(root: string, corpus: readonly CorpusPage[]): Promise<void> {
  const directory = path.join(root, "wiki", WIKI_PAGE_DIRECTORY);
  await mkdir(directory, { recursive: true });
  for (const page of corpus) {
    await writeFile(path.join(directory, `${page.slug}.md`), markdownOf(page), "utf8");
  }
}

/**
 * The ids of the corpus's RETIRED identities: pages that exist as bytes and are not index members.
 *
 * Declared from the corpus rather than measured from a divergence, so the exemption that names this
 * population cannot be a set chosen after the number was seen. This wiki ends an identity by
 * retiring it (`orphaned: true`, D3), and `isIndexMember` refuses such a page — which is why F13's
 * target narrowing can never state an edge to one.
 *
 * @param corpus - A staged corpus.
 * @returns The retired pages' qualified ids, sorted.
 */
export function retiredPageIdsOf(corpus: readonly CorpusPage[]): readonly string[] {
  return corpus.filter((page) => page.orphaned === true).map((page) => wikiPageId(page.slug)).sort();
}

/** One staged run: the harness it runs on, the root it reads, and the corpus it stages. */
export interface StageInput {
  /** The database harness the suite created. */
  readonly harness: WikiCaseHarness;
  /** The scratch project root, outside the worktree. */
  readonly root: string;
  /**
   * The corpus to stage, defaulting to {@link CAPTURE_CORPUS}.
   *
   * A caller may supply its own — the divergence suite stages a SECOND, larger corpus through this
   * same seam, because a population of five cannot stand in for a population. Nothing here decides
   * what a corpus should contain: it writes the pages it is given and runs the production sink and
   * emitter over them, so both corpora reach the log the same way production does.
   */
  readonly corpus?: readonly CorpusPage[];
}

/**
 * Stage the corpus through the PRODUCTION sink and the PRODUCTION resolution seam, and nothing else.
 *
 * The corpus is written to disk FIRST, because in file mode the resolver's index is built from those
 * files (`buildTitleIndex` reads the markdown directory and drops a page whose frontmatter retires
 * it) — so one set of bytes feeds the run AND the bodies surface. No resolver source is handed, for
 * exactly that reason: a caller-supplied page list could not carry the retirement flag, and stating
 * the index a second way is the shape S4 deletes.
 *
 * EVERY PAGE'S ROW IS WRITTEN, before the seam runs, and that is production's own order: generation's
 * page rows are committed before the resolution seam runs (`resolver.ts`, the note on uncommitted
 * rows). It is also what a VIEWER read needs, which is why it is here rather than in each suite: the
 * seam writes a row only for a page whose bytes it CHANGED, so relying on it alone left the Stack
 * holding one page and every other corpus page reachable only as a ghost. The sink is the SAME
 * production writer (`createPageWriteSink`), fed the same markdown the file holds.
 *
 * NOTHING HERE MATERIALIZES THE PROJECTION, and that is now a statement about production rather than
 * about this fixture: the SEAM does it — `topology.materialize()` on the compile seam, implemented by
 * `createPageTopologyEmitter` as `rebuildWikiPageLinks` on the SAME transaction and AFTER the facts, so
 * there is no window in which the log is ahead of the tables. This function used to call the projector
 * by hand, after the seam had committed — which hid the fact that no production stage invoked it at
 * all, and let every number taken through here look materialized while a real Stack's tables stayed
 * empty. The hand rebuild is GONE, so every suite that stages through this function exercises the
 * production materialization: if the seam stops rebuilding, these suites lose their projection and
 * say so.
 *
 * @param input - The harness and the root to stage into.
 */
export async function stageFlipCorpus(input: StageInput): Promise<void> {
  const { harness, root } = input;
  const { db, stackId } = harness;
  const corpus = input.corpus ?? CAPTURE_CORPUS;
  await writeCorpus(root, corpus);
  const sink = createPageWriteSink(db, stackId);
  for (const page of corpus) {
    await sink({ directory: WIKI_PAGE_DIRECTORY, slug: page.slug, body: markdownOf(page) });
  }
  const batch: PageBatchTransaction = async (work) => await inTenantScope(harness, async () => await work());
  await resolveAndApplyLinks(
    root, {}, corpus.map((page) => page.slug), [], undefined, sink, undefined, batch, undefined,
    undefined, createPageTopologyEmitter(db, stackId),
  );
}

/**
 * What a caller must say to stage the state T6c's ghost witness is about: a page that is GONE while
 * the log still states the edges that name it.
 */
export interface OrphanedTargetStateInput extends StageInput {
  /** The slug whose PAGE row disappears, leaving every edge that names it in the projection. */
  readonly removedSlug: string;
}

/**
 * Stage a corpus through the production seam, then remove one page's ROW, leaving the projection
 * naming it.
 *
 * The ORDER is the witness. A compile cannot produce this state — the emitter only states an edge to
 * a page its index holds — so a projected edge whose target has no page is what a REMOVAL leaves
 * behind when the log keeps the fact. Staging the pages and edges first, through the same sink and
 * emitter production uses, and letting the row disappear afterwards keeps the edge set under
 * assertion the emitter's own artefact: no row below is inserted to make a ghost appear.
 *
 * `deleteStoredPage` is the production remover, reused rather than re-spelled as a `delete`: a page
 * row leaves this Stack the way the compiler removes one. Nothing here writes the projection, so the
 * sole-writer rule (S3) is untouched — the row that goes is `wiki.pages`, never a derived one.
 *
 * @param input - The harness, the root, the corpus, and the slug to remove.
 */
export async function stageOrphanedTargetState(input: OrphanedTargetStateInput): Promise<void> {
  await stageFlipCorpus(input);
  await deleteStoredPage(
    input.harness.db as never,
    input.harness.stackId,
    WIKI_PAGE_DIRECTORY as PageDirectory,
    input.removedSlug,
  );
}

/** Sort edges into the canonical order both surfaces are normalized to. */
function sortEdges(edges: readonly Edge[]): Edge[] {
  return [...edges].sort((left, right) => {
    if (left[0] !== right[0]) return left[0] < right[0] ? -1 : 1;
    return left[1] === right[1] ? 0 : left[1] < right[1] ? -1 : 1;
  });
}

/** Build one normalized surface out of the two collections a reader produced. */
function surfaceOf(edges: readonly Edge[], nodes: readonly string[]): TopologySurface {
  return { edges: sortEdges(edges), nodes: [...nodes].sort() };
}

/** The pre-flip surface: the viewer's page set, its resolved edges, and its ghosts kept apart. */
async function bodiesSurfaceOf(root: string): Promise<BodiesSurface> {
  const pages = await collectViewerPages(root);
  const edges = pages.flatMap((page) => page.outgoingLinks.map((to) => [page.id, to] as const));
  const ghosts = pages.flatMap((page) =>
    (page.danglingLinks ?? []).map((link) => [page.id, wikiPageId(link.slug)] as const));
  return { ...surfaceOf(edges, pages.map((page) => page.id)), ghosts: sortEdges(ghosts) };
}

/** The log alone: the fold `rebuildWikiPageLinks` computes before it inserts, current rows only. */
async function foldSurfaceOf(harness: WikiCaseHarness): Promise<TopologySurface> {
  const projection = await projectWikiTopology(createEventStore(harness.db), harness.stackId);
  return surfaceOf(
    projection.links.filter((row) => row.validTo === null).map((row) => [row.fromPageId, row.toPageId] as const),
    projection.nodeRows.filter((row) => row.retiredAt === null).map((row) => row.pageId),
  );
}

/**
 * The materialized derived state, current rows only.
 *
 * Read on the HARNESS connection, which bypasses the row-level policy for the reason the header
 * gives: this asks what was STORED, and the two validity marks are filtered in SQL without ever
 * being SELECTed, so no instant is content here either.
 */
async function tablesSurfaceOf(harness: WikiCaseHarness): Promise<TopologySurface> {
  const { db, stackId } = harness;
  const edgeRows = (await db.execute(sql`
    select from_page_id as "fromPageId", to_page_id as "toPageId" from wiki.page_links
    where stack_id = ${stackId}::uuid and valid_to is null
  `)) as unknown as readonly { readonly fromPageId: string; readonly toPageId: string }[];
  const nodeRows = (await db.execute(sql`
    select page_id as "pageId" from wiki.page_nodes
    where stack_id = ${stackId}::uuid and retired_at is null
  `)) as unknown as readonly { readonly pageId: string }[];
  return surfaceOf(
    edgeRows.map((row) => [row.fromPageId, row.toPageId] as const),
    nodeRows.map((row) => row.pageId),
  );
}

/**
 * Take all three surfaces of the run that was just staged.
 *
 * @param input - The harness the run used and the root its bodies live in.
 * @returns The three surfaces, each normalized.
 */
export async function captureSurfaces(input: StageInput): Promise<CapturedSurfaces> {
  const { harness, root } = input;
  return {
    bodies: await bodiesSurfaceOf(root),
    fold: await foldSurfaceOf(harness),
    tables: await tablesSurfaceOf(harness),
  };
}

/**
 * Apply `P_stack` to one surface: keep the rows the predicate names, and RETURN what it excludes.
 *
 * The declaration fixes the predicate over `from_page_id` for edges and `page_id` for nodes, so the
 * target end of an edge is not narrowed here — the projector guards both ends when it WRITES, which
 * is why a row with a foreign target can never come from it, and this reads the population the
 * declaration names rather than a stricter one nobody declared.
 *
 * @param surface - A normalized surface.
 * @returns The kept rows, the excluded rows, and the four counts.
 */
export function pStackOf(surface: TopologySurface): PStackedSurface {
  const keptEdges = surface.edges.filter(([from]) => isWikiPageId(from));
  const keptNodes = surface.nodes.filter((node) => isWikiPageId(node));
  const excluded: TopologySurface = {
    edges: surface.edges.filter(([from]) => !isWikiPageId(from)),
    nodes: surface.nodes.filter((node) => !isWikiPageId(node)),
  };
  return {
    kept: { edges: keptEdges, nodes: keptNodes },
    excluded,
    counts: {
      edges: keptEdges.length,
      nodes: keptNodes.length,
      excludedEdges: excluded.edges.length,
      excludedNodes: excluded.nodes.length,
    },
  };
}

/**
 * One labelled count line for one surface, so a reader cannot sum three surfaces into a fourth
 * number nobody declared.
 *
 * @param label - The surface's name, printed verbatim.
 * @param surface - The surface, or a `P_stack` result's kept half.
 * @param ghosts - The ghost population, when the surface has one.
 * @returns The line, in the form the record quotes it.
 */
export function countLineOf(label: string, surface: TopologySurface, ghosts?: readonly Edge[]): string {
  const tail = ghosts === undefined ? "" : ` ghosts ${ghosts.length}`;
  return `[${label}] edges ${surface.edges.length} nodes ${surface.nodes.length}${tail}`;
}
