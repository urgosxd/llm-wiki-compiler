/**
 * @file The PAGES-side topology comparison, stated ONCE: which `(from, to)` pairs the read model
 * (`wiki.pages.links`) states as topology, which pairs the log holds as CURRENT, and the difference
 * between the two in both directions.
 *
 * ## Why this is one module and not one copy per suite
 *
 * Two suites compare the log against `wiki.pages.links`, and until this file existed each carried
 * its own reading of the same table: one as a SQL `EXCEPT`, one as an in-memory set difference.
 * Two readings of one artefact agree by coincidence, and the day they stopped agreeing each suite
 * would still report green about a different corpus. So the pages side, the narrowing and the two
 * directions live here, and every caller reaches THIS implementation — a pin included, which is the
 * point: a pin that rebuilds the comparison to assert it would pin a copy.
 *
 * ## The narrowing rule, and the half of the comparison it must NOT touch (F13)
 *
 * A link to a RETIRED identity lives in `wiki.pages.links` and never in the log, by design: an
 * orphaned page is absent from the resolver's index, so a mention naming it resolves to nothing and
 * is not an edge (S6, D3). `pages.links` keeps naming it, because that column is the compiler's
 * rendered artefact and not the topology (D1). A comparison that counts every link therefore reports
 * `pages_not_in_log` forever over such a corpus, which is exactly what F13 measured.
 *
 * The repair narrows the TARGET set: a page-side link counts as topology only when its target is a
 * member of the resolver's index, decided by the SAME rule the index is built with
 * (`indexMembershipOf`, `index-membership.ts`) over the same corpus. THE SOURCE POPULATION IS NOT
 * NARROWED, in either half of the comparison, and that is not an omission:
 *
 *  - the pages side keeps every non-orphaned concept page's links, so an edge whose SOURCE is a
 *    retired identity is still visible rather than filtered away by the same rule that hides it;
 *  - the LOG side is taken exactly as the caller read it, NEVER narrowed. It is the population the
 *    projection is checked against, so narrowing it would make the check agree with itself: a log
 *    still holding a `LinkEstablished` to an identity that has since been retired is a REAL
 *    disagreement (the backstop has not withdrawn it yet), and the one thing this comparison may
 *    not do is hide it.
 *
 * What the rule excludes is RETURNED, not silently dropped: {@link PagesSideTopology.excluded}
 * names every edge the narrowing removed, so a caller prints a number the implementation produced
 * and a phantom exclusion is a fact in the log rather than a silence.
 *
 * ## What a caller supplies, and what it does not
 *
 * The LOG side arrives as a VALUE, because the two suites read it differently on purpose: one reads
 * the projection's table, the other the fold that produces it. The READ MODEL and the narrowing do
 * not vary, so they live here and are read through `listStoredPagesUnfiltered` — the same listing the
 * index and the emitter's membership are derived from, rather than a second query that could drift.
 */
import type { DatabaseHandle } from "@repo/foundation";

import { indexMembershipOf } from "../../packages/wiki/src/compiler/index-membership.js";
import { listStoredPagesUnfiltered } from "../../packages/wiki/src/dimensions/wiki/page-store.js";
import { WIKI_PAGE_DIRECTORY } from "../../packages/wiki/src/dimensions/wiki/page-topology-identity.js";
import type { Page } from "../../packages/wiki/src/pages/list.js";

/** The directory prefix, taken from the identity module so this file states no namespace of its own. */
const PREFIX = `${WIKI_PAGE_DIRECTORY}/`;

/** One edge of a topology, as qualified page ids: `[from, to]`. */
export type TopologyEdge = readonly [string, string];

/** Which side of the comparison holds a row. */
export type DifferenceDirection = "log_not_in_pages" | "pages_not_in_log";

/** One row of the difference, and the side that holds it. */
export interface TopologyDifference {
  /** The side that holds this edge and not the other. */
  readonly direction: DifferenceDirection;
  /** The edge, as `from -> to` over qualified page ids. */
  readonly edge: string;
}

/** What the target narrowing decided, and what it EXCLUDED. */
export interface TargetNarrowing {
  /** The resolver's index membership, sorted: the rule's own value and not a count of it. */
  readonly membership: readonly string[];
  /** The pages-side edges the rule dropped, because their TARGET is not a member. */
  readonly excluded: readonly TopologyEdge[];
}

/** The pages side: every link the read model states, and the edges that survive the rule. */
export interface PagesSideTopology extends TargetNarrowing {
  /** How many links the non-orphaned concept pages state, BEFORE the narrowing. */
  readonly links: number;
  /** The edges this comparison treats as the pages side. */
  readonly edges: readonly TopologyEdge[];
}

/** One comparison, in both directions, with what the narrowing did on the way. */
export interface TopologyComparison {
  /** The read model's side, after the rule. */
  readonly pages: PagesSideTopology;
  /** The log side, exactly as supplied: this comparison never narrows it. */
  readonly log: readonly TopologyEdge[];
  /** One row per difference, either direction; empty when the two agree. */
  readonly differences: readonly TopologyDifference[];
}

/** One comparison to run. */
export interface ComparisonRequest {
  /** The handle the read model is read on. */
  readonly db: DatabaseHandle;
  /** The Stack whose pages and topology this comparison is about. */
  readonly stackId: string;
  /** The log's CURRENT edges, as the caller's own reader produced them. */
  readonly logEdges: readonly TopologyEdge[];
  /**
   * False to reproduce the comparison as it stood before F13, where every link was counted as
   * topology — the state a pin asserts BESIDE the narrowed one, so the rule's effect is a value.
   */
  readonly narrowTargets: boolean;
}

/**
 * A link target as the page id the topology speaks in.
 *
 * A target is either a bare slug or already qualified (the body named it that way), which is the
 * same distinction the SQL these suites used to carry made with `strpos(target, '/')`.
 *
 * @param target - The link target as the stored row holds it.
 * @returns Its qualified page id.
 */
function asPageId(target: string): string {
  return target.includes("/") ? target : `${PREFIX}${target}`;
}

/**
 * The bare slug of a link target, qualified or not.
 *
 * The membership is keyed by slug, so a qualified target has to be reduced to it before the rule
 * can answer — otherwise a link written as `concepts/x` would read as a non-member and be excluded
 * for a spelling rather than for its identity.
 *
 * @param target - The link target as the stored row holds it.
 * @returns The slug the membership is keyed by.
 */
function asSlug(target: string): string {
  return target.slice(target.lastIndexOf("/") + 1);
}

/** One edge as the label both directions are stated in. */
function asLabel(edge: TopologyEdge): string {
  return `${edge[0]} -> ${edge[1]}`;
}

/**
 * Deterministic text order: code units, never locale collation.
 *
 * A locale-aware comparison would make the order depend on the runtime's collation, and an
 * assertion about a SET that came back in a different order is a false RED waiting for a host.
 *
 * @param one - Left text.
 * @param other - Right text.
 * @returns Negative, zero or positive, as `sort` expects.
 */
function compareText(one: string, other: string): number {
  return one < other ? -1 : one > other ? 1 : 0;
}

/**
 * Edges in a stable order, so two runs' output is comparable and a pin can assert a set.
 *
 * @param edges - The edges to order.
 * @returns A sorted copy.
 */
function ordered(edges: readonly TopologyEdge[]): TopologyEdge[] {
  return [...edges].sort((one, other) => compareText(asLabel(one), asLabel(other)));
}

/**
 * The pages side: every link of every non-orphaned concept page, with its TARGET set narrowed.
 *
 * The source pages are filtered by RETIREMENT only, exactly as this side has always been defined,
 * and never by the membership: an edge whose source is a retired identity must stay visible. The
 * membership decides the TARGET of each link and nothing else.
 *
 * @param rows - Every `concepts` page the store holds, orphans included.
 * @param membership - The resolver's index membership, from {@link indexMembershipOf}.
 * @param narrowTargets - Whether a link to a non-member is topology; false reproduces pre-F13.
 * @returns The edges kept, the edges excluded, the links seen and the membership applied.
 */
function pagesSideOf(
  rows: readonly Page[],
  membership: ReadonlySet<string>,
  narrowTargets: boolean,
): PagesSideTopology {
  const edges: TopologyEdge[] = [];
  const excluded: TopologyEdge[] = [];
  let links = 0;
  for (const page of rows) {
    if (page.orphaned) continue;
    const from = `${PREFIX}${page.slug}`;
    for (const target of page.links) {
      links += 1;
      const edge = [from, asPageId(target)] as const;
      // TARGET-ONLY, and that is the whole rule: the membership decides the target of a link and
      // never the page that states it, so an edge whose SOURCE is a retired identity stays visible.
      const kept = !narrowTargets || membership.has(asSlug(target));
      (kept ? edges : excluded).push(edge);
    }
  }
  return { links, edges: ordered(edges), excluded: ordered(excluded), membership: [...membership].sort() };
}

/**
 * The difference between two edge sets, ONE `EXCEPT` per direction, so a row only the log holds and
 * a row only the pages hold are distinguishable instead of cancelling out.
 *
 * @param pages - The pages side, after the rule.
 * @param log - The log side, exactly as supplied.
 * @returns One row per difference, ordered by direction and edge.
 */
function differencesOf(
  pages: readonly TopologyEdge[],
  log: readonly TopologyEdge[],
): TopologyDifference[] {
  const inPages = new Set(pages.map(asLabel));
  const inLog = new Set(log.map(asLabel));
  const onlyIn = (
    edges: readonly TopologyEdge[],
    other: ReadonlySet<string>,
    direction: DifferenceDirection,
  ): TopologyDifference[] =>
    edges.map(asLabel).filter((edge) => !other.has(edge)).map((edge) => ({ direction, edge }));
  const rows = [...onlyIn(log, inPages, "log_not_in_pages"), ...onlyIn(pages, inLog, "pages_not_in_log")];
  return rows.sort((one, other) =>
    compareText(`${one.direction} ${one.edge}`, `${other.direction} ${other.edge}`));
}

/**
 * Compare the read model's topology against the log's, in both directions, narrowing TARGETS only.
 *
 * The membership is derived here, through the one rule module, over the same `concepts` corpus the
 * listing returns — orphans included, because a retired identity is exactly what the rule has to
 * see in order to exclude it as a target.
 *
 * @param request - The handle, the Stack, the log's current edges and whether to narrow.
 * @returns The comparison, with the exclusion it applied.
 */
export async function comparePagesTopology(
  request: ComparisonRequest,
): Promise<TopologyComparison> {
  const stored = await listStoredPagesUnfiltered(request.db, request.stackId);
  const candidates = stored.filter((page) => page.pageDirectory === WIKI_PAGE_DIRECTORY);
  const membership = indexMembershipOf(
    candidates.map(({ slug, title, orphaned }) => ({ slug, title, orphaned })),
  );
  const pages = pagesSideOf(candidates, membership, request.narrowTargets);
  const log = ordered(request.logEdges);
  return { pages, log, differences: differencesOf(pages.edges, log) };
}
