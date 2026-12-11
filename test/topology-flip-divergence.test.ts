/**
 * @file T6b — THE NUMBER: the divergence between the topology the viewer derived from page BODIES
 * before the flip and the topology the event LOG alone folds to, over a DERIVED and NAMED population.
 *
 * `linesOf` fixes the order: POPULATION first, then the RULED NARROWING with its counts and ids, then
 * the RAW divergence both ways (never netted), then the one exemption (`GHOSTS`) with its count, then
 * the number for EDGES, then the NODE RESIDUAL as OPEN. No timestamp participates (`is null`).
 *
 * The ruled narrowing is CONFORMANCE, not an exclusion chosen after seeing the number: F13 (Option A)
 * narrows TARGETS through `index-membership.ts` and never source, the LOG already obeys it, and the
 * pre-flip BODY surface is the outlier for counting a mention of a RETIRED identity — so the bodies side
 * is narrowed with the SAME rule, through the same seam, on targets only. Widening the log instead
 * would be F13's RED.
 *
 * `GHOSTS` is the only declared EXCLUSION (a target that names no page is never a membership candidate).
 * The NODE divergence is an OPEN residual, never absorbed: T3 decided node membership stays the PAGE SET
 * in this slice and no ruling settles narrowing it. S8: every line says AGREEMENT between the log and the
 * NARROWED pre-flip topology over that population, NEVER that the log is complete.
 *
 * ## No case tolerates an absent database (F3)
 *
 * The four number-carrying cases used to be `it.skipIf(!harness.reachable)`, and that was a silent
 * skip: a Docker-less run was GREEN with four skips, printed no number at all, and nothing asserted
 * that a number had ever been taken. The default here is the opposite, and it is the one
 * `test/topology-flip-witnesses.test.ts` applies: {@link requireDatabase} FAILS the case when the
 * database is absent, before any assertion runs. No case in this file legitimately tolerates a
 * missing database — every one of them exists to assert a number — so a run is either a number or
 * RED, never a quiet green with nothing printed.
 *
 * ## The curated-links exclusion BITES (F2)
 *
 * The S5 declaration excludes `wiki.curated_links` because curated links were never in this graph.
 * An exclusion nobody has observed REMOVING something is a sentence, not a check, so one case below
 * writes CURATED rows through the PRODUCTION curated-links store, asserts that no captured surface
 * carries their edges, and then shows that a comparison which DID look at them reports exactly them —
 * a non-zero number built from the same corpus against the same log, differing by those rows alone.
 *
 * ## The right-hand membership is the resolver's index, and that is asserted (F4)
 *
 * The comparison's right-hand side is `indexMembershipOf(corpus)` — the DECLARED corpus, not the
 * resolver's index. Drift between the two would silently narrow the bodies side using a rule that
 * describes a different wiki, and the comparison would then agree with the log for that reason.
 * {@link expectMembershipIsTheResolverIndex} closes it with one equality against
 * `createIndexMembershipSource`: the resolver's own index membership, read from the same rows
 * unfiltered and narrowed by `isIndexMember`, the predicate `resolver.ts:248` applies to every entry
 * of the title index.
 */
import { expect, it } from "vitest";

import { createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import { useWikiCase } from "./fixtures/wiki-case.js";
import {
  captureSurfaces,
  countLineOf,
  CAPTURE_CORPUS,
  isWikiPageId,
  pStackOf,
  retiredPageIdsOf,
  stageFlipCorpus,
  type BodiesSurface,
  type CapturedSurfaces,
  type CorpusPage,
  type Edge,
  type PStackedSurface,
  type TopologySurface,
} from "./fixtures/wiki-flip-surfaces.js";
import { indexMembershipOf } from "../packages/wiki/src/compiler/index-membership.js";
import {
  createCuratedLink,
  emptyCuratedLinkCounts,
  type CuratedLinkRecord,
} from "../packages/wiki/src/compiler/curated-links.js";
import { createRowCuratedLinkStore } from "../packages/wiki/src/dimensions/wiki/curated-links-row-store.js";
import { wikiPageId } from "../packages/wiki/src/dimensions/wiki/page-topology-identity.js";
import { createIndexMembershipSource } from "../packages/wiki/src/dimensions/wiki/page-scan-source.js";
import { slugFromPageId } from "../packages/wiki/src/utils/page-id.js";

const harness = await createKgPostgresHarness("wiki-flip-divergence");
const rootOf = useWikiCase(harness, "wiki-flip-divergence-");

/**
 * Refuse to continue without a database: a number taken over no Stack proves nothing.
 *
 * Called at the TOP of every number-carrying case, before any assertion, so an absent database is
 * a FAILURE that says why instead of a green suite that returned early and printed nothing (F3).
 */
function requireDatabase(): void {
  expect(harness.reachable, "no database reached this worker: the number-carrying case is void")
    .toBe(true);
}

/**
 * How many pages the larger corpus's chain holds: `page-01` .. `page-20`.
 *
 * The chain is what gives that corpus a POPULATION instead of a handful of cases — nineteen edges every
 * surface describes — so the number is taken over a shape and not over five pages.
 */
const LARGE_CHAIN_LENGTH = 20;

/**
 * The bare slug of a chain page.
 *
 * Zero-padded so lexical and numeric order agree: a corpus read in `page-10, page-9` order would make
 * the chain's own shape depend on the runtime's string comparison.
 *
 * @param ordinal - The page's 1-based position in the chain.
 * @returns The bare slug, e.g. `page-01`.
 */
function chainSlug(ordinal: number): string {
  return `page-${String(ordinal).padStart(2, "0")}`;
}

/**
 * One chain page: it names its successor, plus whatever extra mentions the corpus puts on it.
 *
 * The successor mention is what makes the chain an EDGE population, and the extras are how ghosts and
 * retired identities enter — stated in a page's BODY rather than inserted into a row, so the pre-flip
 * surface counts them exactly the way the viewer did.
 *
 * @param ordinal - The page's 1-based position; the last page names no successor.
 * @param extra - Bare slugs this page additionally mentions.
 * @returns The staged corpus page.
 */
function chainPage(ordinal: number, extra: readonly string[] = []): CorpusPage {
  const slug = chainSlug(ordinal);
  const mentioned = [...(ordinal < LARGE_CHAIN_LENGTH ? [chainSlug(ordinal + 1)] : []), ...extra];
  const prose = mentioned.length === 0
    ? `${slug} stands alone.`
    : `${slug} mentions ${mentioned.map((target) => `[[${target}]]`).join(" and ")} here.`;
  return { slug, title: `Page ${slug.slice(-2)}`, prose };
}

/**
 * A retired page: it exists as bytes, an index membership refuses it, and it links nowhere.
 *
 * `orphaned: true` is how this wiki retires an identity (D3) and `isIndexMember` refuses it, which is
 * exactly why the ruled narrowing removes a mention of one from the pre-flip surface. Its body naming
 * nothing is deliberate: a retired page's OWN outgoing links are a population this instrument does not
 * measure, and this corpus does not pretend to measure them.
 *
 * @param slug - The bare slug.
 * @param title - The frontmatter title, which the viewer shows and the log never sees.
 * @returns The staged corpus page.
 */
function retiredPage(slug: string, title: string): CorpusPage {
  return { slug, title, prose: `${title} stands alone.`, orphaned: true };
}

/**
 * The mentions the larger corpus puts ON TOP of the chain, keyed by the 1-based ordinal of the page
 * that states them: FOUR ghosts (a mention of a page that does not exist) and TWO mentions of RETIRED
 * identities (`page-04` -> `retired-handbook`, `page-13` -> `retired-appendix`).
 *
 * The two kinds are separate populations with different counts on purpose, so a reader can see that the
 * ghost exemption's bite and the ruled narrowing's bite are NOT the same number. Neither retired page
 * links anywhere, so nothing here measures a retired page's outgoing edges.
 */
const LARGE_EXTRAS: Readonly<Record<number, readonly string[]>> = {
  2: ["ghost-alpha"],
  4: ["retired-handbook"],
  5: ["ghost-beta"],
  7: ["ghost-gamma"],
  13: ["retired-appendix"],
  17: ["ghost-delta"],
};

/**
 * The SECOND corpus: the chain with the extras above spliced in by ordinal, plus the two retired pages.
 *
 * Larger on purpose, because a population of five cannot stand in for a population, and NOT the
 * 200-page cost-bound corpus, which exists to bound statements: taking the number over it would pay
 * seconds of runtime for a shape this one already has.
 */
export const LARGE_CORPUS: readonly CorpusPage[] = [
  ...Array.from({ length: LARGE_CHAIN_LENGTH }, (_, index) => chainPage(index + 1, LARGE_EXTRAS[index + 1])),
  retiredPage("retired-handbook", "Retired Handbook"),
  retiredPage("retired-appendix", "Retired Appendix"),
];

/**
 * The CURATED edges the exclusion's bite is measured with, as `[source, target]` pairs.
 *
 * Both are `wiki.curated_links` rows' own key columns, and NEITHER is an edge any body of corpus 1
 * states: `gamma-topic`'s body says it stands alone, and the bodies' only edges are `alpha -> beta`
 * and `beta -> gamma`. That is exactly the S5 declaration's stated bite — "a fixture carrying
 * curated rows whose edge set differs from the body's" — and the pair is declared HERE, before the
 * number is seen, so it cannot be a set chosen to make a count come out right.
 */
const CURATED_EDGES: readonly Edge[] = [
  [wikiPageId("gamma-topic"), wikiPageId("alpha-topic")],
  [wikiPageId("gamma-topic"), wikiPageId("beta-topic")],
];

/**
 * The two curated records, built by the PRODUCTION constructor and keyed by the production key.
 *
 * `createCuratedLink` is what `link-review` builds a record with before it calls the store's
 * `record` (`link-review.ts:552`), so the row this case stores is the row a review run stores — no
 * SQL is written here and no column is invented. `createdAt` is a fixed instant, not a clock read:
 * the store column takes a timestamp and a wall-clock value would be the one part of the case that
 * could differ between two runs.
 *
 * The ANCHOR is the mention the record was justified by, and no body in this corpus carries it any
 * more. That is the DEAD-RECORD state the row store's own header describes ("a dead record that
 * stayed behind would be re-dropped and re-reported on every later run"): the page was regenerated
 * from a changed source, the words went, and the row waits for the overlay's next `drop`. The
 * overlay is the operation that would remove it and the file-backed seam this fixture builds never
 * reaches the row store, so the row stands — which is what makes the edge it names an edge the
 * curated table holds and no body does.
 */
const CURATED_RECORDS: readonly CuratedLinkRecord[] = ([
  [CURATED_EDGES[0], "Alpha Topic"],
  [CURATED_EDGES[1], "Beta Topic"],
] as const).map(([edge, text]) => createCuratedLink({
  sourcePageId: edge[0],
  targetPageId: edge[1],
  anchor: { text, before: "Gamma Topic cites ", after: " in the earlier draft." },
  provenance: "model-verdict",
  createdAt: "2024-01-01T00:00:00.000Z",
}));

/**
 * One direction of a divergence: the rows one surface holds and the other does not.
 *
 * Edges and nodes are kept in the same shape because a lost edge and an undelcared node are both
 * membership facts, but they are asserted and printed apart: the EDGE number is the objective and the
 * NODE residual is open, and merging them would let the settled half cover the unsettled one.
 */
interface Direction {
  readonly edges: readonly Edge[];
  readonly nodes: readonly string[];
}

/**
 * Both directions of a divergence, named by what they mean and never netted.
 *
 * `logNotInBodies` is an edge or node the log states and the bodies never had — a fabricated fact.
 * `bodiesNotInLog` is one the bodies had and the log lost or cannot state. They are structually unable
 * to pay for each other here, which is the whole reason the type has two fields instead of a difference.
 */
interface Divergence {
  readonly logNotInBodies: Direction;
  readonly bodiesNotInLog: Direction;
}

/**
 * One declared exclusion: what it is, why the log cannot hold it, and the rows it covers HERE.
 *
 * `measured` is what makes the declaration checkable rather than rhetorical: it is computed from the
 * divergence, asserted non-zero (an exclusion that removes nothing is a fiction) and asserted to be
 * exactly what the edge number moves by when the exemption is lifted.
 */
interface Exemption {
  readonly name: string;
  readonly reason: string;
  readonly measured: Direction;
}

/**
 * The sentence every assertion of the number carries (S8).
 *
 * Under the flip both sides of the boundary are the projection, so agreeing surfaces say the log and
 * the bodies describe the same topology — never that the log holds every fact. A complete log and an
 * empty one can both satisfy this comparison; nothing here can tell them apart.
 */
const AGREEMENT_NOT_SUFFICIENCY = "AGREEMENT between the log and the NARROWED pre-flip body-derived topology"
  + " over this population, NEVER sufficiency: a complete log and an incomplete one can both agree with the bodies (S8)";

/**
 * The rule the ruled narrowing applies, named so the record can quote it rather than describe it.
 *
 * It is F13's Option A as T5 pinned it: the membership decides a TARGET, never a source, and the
 * membership is `isIndexMember` — so a retired identity is not topology. Widening the log instead of
 * narrowing the bodies would be F13's RED.
 */
const NARROWING_RULE = "index-membership.ts isIndexMember (title non-empty, orphaned !== true), applied"
  + " to the TARGET of a resolved mention only — a source id is NEVER narrowed (S7)";

/**
 * The key an edge is compared by.
 *
 * `JSON.stringify` of the pair, for the reason the projector's own `edgeKeyOf` gives: the array's own
 * punctuation is the boundary, so a page id containing a dash, a space or an arrow cannot forge one.
 *
 * @param edge - The edge as `[from, to]`.
 * @returns Its comparable key.
 */
function edgeKey(edge: Edge): string {
  return JSON.stringify(edge);
}

/**
 * The rows `surface` holds that `other` does not — ONE direction, never both.
 *
 * The absence of this separation is the defect it prevents: a comparison that subtracts sets, or that
 * counts a symmetric difference, lets an edge the log invented pay for an edge the bodies lost, and the
 * number reads zero while the two surfaces disagree twice.
 *
 * @param surface - The surface whose rows are reported.
 * @param other - The surface they are looked for in.
 * @returns The missing edges (by key) and the missing node ids.
 */
function rowsMissingFrom(surface: TopologySurface, other: TopologySurface): Direction {
  const otherEdges = new Set(other.edges.map(edgeKey));
  const otherNodes = new Set(other.nodes);
  return {
    edges: surface.edges.filter((edge) => !otherEdges.has(edgeKey(edge))),
    nodes: surface.nodes.filter((node) => !otherNodes.has(node)),
  };
}

/**
 * The divergence between two surfaces, BOTH directions reported separately.
 *
 * `left` is the pre-flip body-derived topology (narrowed by the ruled rule before it arrives here) and
 * `right` is the log's fold. An edge the log holds and the bodies never had is a different fact from
 * one the bodies held and the log lost, and the two can never cancel.
 *
 * @param left - The bodies side, already narrowed.
 * @param right - The log side, exactly as the fold produced it.
 * @returns Both directions, each with its ids.
 */
function divergenceOf(left: TopologySurface, right: TopologySurface): Divergence {
  return { logNotInBodies: rowsMissingFrom(right, left), bodiesNotInLog: rowsMissingFrom(left, right) };
}

/**
 * The topology the viewer rendered BEFORE the flip: the body's resolved edges AND its ghosts.
 *
 * A dangling mention was an edge to a ghost NODE before T3 removed it, so it belongs on this side;
 * leaving it out would compare a surface the viewer never had against the log and make the ghost
 * population invisible instead of the recorded exemption it is.
 *
 * @param bodies - The bodies surface the fixture captured, ghosts kept apart from edges.
 * @returns One normalized surface: edges sorted, nodes as the viewer listed them.
 */
function preFlipSurfaceOf(bodies: BodiesSurface): TopologySurface {
  const edges = [...bodies.edges, ...bodies.ghosts].sort((left, right) => (edgeKey(left) < edgeKey(right) ? -1 : 1));
  return { edges, nodes: bodies.nodes };
}

/**
 * The RULED narrowing: the membership decides the TARGET of a resolved mention, and nothing else.
 *
 * This is CONFORMANCE WITH A RULING, not an exclusion chosen after seeing the number. The log already
 * obeys F13 — `resolvedTargets(body, known)` keeps a mention only when the membership holds it, which
 * is why a mention of a retired identity never becomes an edge — so the pre-flip BODY surface is the
 * outlier for still counting those mentions, and narrowing it with the SAME rule is the only conformant
 * move. Widening the log instead would be F13's RED.
 *
 * A ghost target names no page at all, so it is not this rule's population — the membership could not
 * hold it whether or not it existed — and it is the GHOSTS exemption's instead. The SOURCE id of every
 * edge is untested here and everywhere below, because narrowing source is S7's RED.
 *
 * @param edges - The pre-flip edges, ghosts included.
 * @param ghosts - The keys of the ghost edges, which this rule passes through untouched.
 * @param members - The resolver's index membership, from `indexMembershipOf`.
 * @returns The edges the rule keeps, and the edges it removed.
 */
function narrowedTargetsOf(
  edges: readonly Edge[],
  ghosts: ReadonlySet<string>,
  members: ReadonlySet<string>,
): { readonly kept: readonly Edge[]; readonly removed: readonly Edge[] } {
  const kept: Edge[] = [];
  const removed: Edge[] = [];
  for (const edge of edges) {
    const keptByRule = ghosts.has(edgeKey(edge)) || members.has(slugFromPageId(edge[1]));
    (keptByRule ? kept : removed).push(edge);
  }
  return { kept, removed };
}

/**
 * The divergence rows a declared exemption covers.
 *
 * It answers by IDENTITY and not by subtraction: the exemption names the rows it is about (the ghost
 * keys the capture holds, nothing inferred from the number) and this returns which of them actually
 * appear in the divergence, so an exemption covering nothing is visible as a zero instead of hiding
 * behind an arithmetic shortcut.
 *
 * @param divergence - The divergence the exemption is measured against.
 * @param edge - The exemption's own predicate over an edge.
 * @returns The covered edges. An exemption covers no node unless it declares one.
 */
function coveredBy(divergence: Divergence, edge: (row: Edge) => boolean): Direction {
  const rows = [...divergence.bodiesNotInLog.edges, ...divergence.logNotInBodies.edges];
  return { edges: rows.filter(edge), nodes: [] };
}

/**
 * The ONE declared exclusion of a corpus, with the rows it ACTUALLY covers here.
 *
 * A ghost is a mention of a page that does not exist: the log structurally cannot hold an edge to it,
 * because `resolvedTargets(body, known)` keeps only slugs the index membership holds and a non-existent
 * page is never a member. T3 measured the same population leaving the graph, which is why the pre-flip
 * side still carries it — and this function is where that population is COUNTED rather than assumed.
 *
 * @param bodies - The bodies surface the fixture captured.
 * @param divergence - The divergence the exemption is measured over.
 * @returns The exemption, named, with its reason and its measured rows.
 */
function ghostExemptionOf(bodies: BodiesSurface, divergence: Divergence): Exemption {
  const ghostKeys = new Set(bodies.ghosts.map(edgeKey));
  return {
    name: "GHOSTS",
    reason: "a mention of a page that does not exist: resolvedTargets(body, known) keeps only slugs the"
      + " index membership holds and a non-existent page is never a member, so no event kind can state"
      + " this edge (T3 measured it leaving the graph)",
    measured: coveredBy(divergence, (edge) => ghostKeys.has(edgeKey(edge))),
  };
}

/**
 * The divergence after every declared exemption, both directions still reported separately.
 *
 * Exemptions are removed by KEY, so what is left is exactly the divergence the declared set does not
 * explain. That is what the number is asserted on: a residual that keeps a row means an exclusion was
 * a fiction or a population is missing, and neither can hide behind a count.
 *
 * @param divergence - The divergence to strip.
 * @param exemptions - Every exemption in force.
 * @returns The remaining divergence, both directions.
 */
function residualOf(divergence: Divergence, exemptions: readonly Exemption[]): Divergence {
  const edges = new Set(exemptions.flatMap((exemption) => exemption.measured.edges.map(edgeKey)));
  const strip = (direction: Direction): Direction => ({
    edges: direction.edges.filter((edge) => !edges.has(edgeKey(edge))),
    nodes: [...direction.nodes],
  });
  return { logNotInBodies: strip(divergence.logNotInBodies), bodiesNotInLog: strip(divergence.bodiesNotInLog) };
}

/**
 * Every row of a divergence together, for a set comparison and a count.
 *
 * It exists for the INSTRUMENT's own case, which shows two opposite facts reporting as two. It is never
 * used to produce the number: a net figure is what both fields of `Divergence` exist to prevent.
 *
 * @param divergence - The divergence to flatten.
 * @returns Its edges and nodes from both directions.
 */
function rowsOf(divergence: Divergence): Direction {
  return {
    edges: [...divergence.bodiesNotInLog.edges, ...divergence.logNotInBodies.edges],
    nodes: [...divergence.bodiesNotInLog.nodes, ...divergence.logNotInBodies.nodes],
  };
}

/**
 * How many rows a direction holds, edges plus nodes, so a bite has a number to be equal to.
 *
 * @param direction - A divergence direction, or a flattening of both.
 * @returns The row count.
 */
function countOf(direction: Direction): number {
  return direction.edges.length + direction.nodes.length;
}

/**
 * One corpus's number, in the order the record must print it.
 *
 * Every field is carried rather than printed on the way: the printed lines are derived from this value,
 * so a case can assert the ORDER of the lines without re-counting anything and the bite assertions can
 * lift one mechanism out of the same numbers the record quotes.
 */
interface CorpusNumber {
  readonly label: string;
  readonly population: { readonly preFlip: PStackedSurface; readonly log: PStackedSurface };
  readonly narrowing: { readonly membership: readonly string[]; readonly removed: readonly Edge[]; readonly narrowedEdges: number };
  /** The surface the comparison is taken over: `P_stack` of the pre-flip bodies, targets narrowed. */
  readonly narrowed: TopologySurface;
  /** Over the NARROWED pre-flip surface: what the comparison actually looks at. */
  readonly divergence: Divergence;
  readonly exemption: Exemption;
  /** The same comparison with the ruled narrowing NOT applied, so its effect is a value. */
  readonly narrowingLifted: Divergence;
  /** After the one exemption: the number is the EDGE half of this; the nodes stay OPEN. */
  readonly residual: Divergence;
}

/**
 * Take one corpus's number: population first (`P_stack`), then the ruled narrowing over its edges,
 * then the divergence, then the exemption. Corpora and predicate were fixed before any number existed.
 */
function numberFor(label: string, corpus: readonly CorpusPage[], surfaces: CapturedSurfaces): CorpusNumber {
  const preFlip = pStackOf(preFlipSurfaceOf(surfaces.bodies));
  const log = pStackOf(surfaces.fold);
  const membership = indexMembershipOf(corpus);
  const ghostKeys = new Set(surfaces.bodies.ghosts.map(edgeKey));
  const narrowed = narrowedTargetsOf(preFlip.kept.edges, ghostKeys, membership);
  const compared: TopologySurface = { edges: narrowed.kept, nodes: preFlip.kept.nodes };
  const divergence = divergenceOf(compared, log.kept);
  const exemption = ghostExemptionOf(surfaces.bodies, divergence);
  return {
    label,
    population: { preFlip, log },
    narrowing: { membership: [...membership].sort(), removed: narrowed.removed, narrowedEdges: narrowed.kept.length },
    narrowed: compared,
    divergence,
    exemption,
    narrowingLifted: divergenceOf(preFlip.kept, log.kept),
    residual: residualOf(divergence, [exemption]),
  };
}

/**
 * One line stating a divergence, both directions NAMED, with the offending ids named.
 *
 * The ids are the point: a count says how much is wrong, an id says what, and a reader who cannot see
 * the id cannot tell a real population from a suppression. A direction with no rows prints `[]` rather
 * than disappearing, so "zero" is visibly measured instead of merely absent.
 *
 * @param label - The line's bracket label, e.g. `RAW CORPUS-1`.
 * @param divergence - The divergence to state.
 * @returns One line, both directions, ids included.
 */
function divergenceLine(label: string, divergence: Divergence): string {
  const side = (name: string, direction: Direction): string => {
    const ids = [...direction.edges.map((edge) => edge.join(" -> ")), ...direction.nodes].sort();
    return `${name} edges ${direction.edges.length} nodes ${direction.nodes.length}`
      + (ids.length === 0 ? " []" : ` ${JSON.stringify(ids)}`);
  };
  return `[${label}] ${side("bodies_not_in_log", divergence.bodiesNotInLog)}`
    + ` | ${side("log_not_in_bodies", divergence.logNotInBodies)}`;
}

/**
 * The lines of one corpus's number, built in the ONE order the record allows.
 *
 * Population FIRST, always: a number asserted before its population is a claim about nothing. Then the
 * ruled narrowing with its counts and ids, because a narrowing whose count is invisible is an exclusion
 * wearing a disguise. Then the raw divergence both ways, then the one exemption, then the number for
 * EDGES, then the NODE RESIDUAL, which the line itself labels OPEN and not an exclusion.
 *
 * @param number - The corpus's number.
 * @returns The lines, in printing order.
 */
function linesOf(number: CorpusNumber): readonly string[] {
  const populations = ([["PRE-FLIP BODIES", number.population.preFlip], ["LOG FOLD", number.population.log]] as const)
    .map(([side, population]) => countLineOf(`POPULATION ${number.label} ${side}`, population.kept)
      + ` excluded edges ${population.counts.excludedEdges} excluded nodes ${population.counts.excludedNodes}`);
  const removed = number.narrowing.removed.map((edge) => edge.join(" -> ")).sort();
  const narrowing = `[NARROWING ${number.label} RHS TARGETS] edges removed ${removed.length}`
    + ` ${JSON.stringify(removed)} -> narrowed edges ${number.narrowing.narrowedEdges}`
    + ` | membership ${JSON.stringify(number.narrowing.membership)} | rule ${NARROWING_RULE}`;
  const exemption = `[EXEMPTION ${number.label} ${number.exemption.name}] edges`
    + ` ${number.exemption.measured.edges.length} nodes ${number.exemption.measured.nodes.length}`
    + ` | ${number.exemption.reason}`;
  const halfOf = (divergence: Divergence, kind: "edges" | "nodes"): Divergence => {
    const pick = (direction: Direction): Direction =>
      ({ edges: kind === "edges" ? direction.edges : [], nodes: kind === "nodes" ? direction.nodes : [] });
    return { bodiesNotInLog: pick(divergence.bodiesNotInLog), logNotInBodies: pick(divergence.logNotInBodies) };
  };
  return [
    ...populations,
    narrowing,
    divergenceLine(`RAW ${number.label}`, number.divergence),
    exemption,
    `${divergenceLine(`NUMBER ${number.label} EDGES`, halfOf(number.residual, "edges"))} (${AGREEMENT_NOT_SUFFICIENCY})`,
    `${divergenceLine(`NODE RESIDUAL ${number.label}`, halfOf(number.residual, "nodes"))} (OPEN, and NOT an`
      + " exclusion: node membership is the PAGE SET by T3's decision; narrowing nodes to the log is a"
      + " separate decision that no ruling settles)",
  ];
}

/**
 * Print a corpus's number in that order.
 *
 * Printing is separated from building so a case can assert the order of the very lines the record
 * quotes, and so nothing that asserts can depend on whether stdout was observed.
 *
 * @param number - The corpus's number.
 */
function printNumber(number: CorpusNumber): void {
  for (const line of linesOf(number)) console.log(line);
}

/**
 * Stage one corpus through the production seam, take the three surfaces of that one run, and print.
 *
 * Nothing here builds a log row or a projection by hand: the corpus goes through the page sink and the
 * real emitter, so the number is taken over what production would have produced for those bodies.
 *
 * @param label - The corpus's name as the printed lines carry it.
 * @param corpus - The corpus to stage.
 * @returns That corpus's number, already printed.
 */
async function takeNumber(label: string, corpus: readonly CorpusPage[]): Promise<CorpusNumber> {
  const root = rootOf();
  await stageFlipCorpus({ harness, root, corpus });
  const number = numberFor(label, corpus, await captureSurfaces({ harness, root }));
  printNumber(number);
  return number;
}

/**
 * The population must be stated FIRST, then the narrowing, then the raw divergence, the exemption,
 * the edge number and the node residual — in that ORDER, and over a real population.
 *
 * The assertion is on the relations between the lines, never on fixed indices: an index number pins
 * the CURRENT line count and says nothing about the order, so inserting a line would move the index
 * and the "order" would still be "green" for a document that prints its number before its
 * population. The labels below are the ones `linesOf` prints, and each must appear after the one
 * before it. Non-emptiness on both surfaces is asserted because an equality between two empty sets
 * would pass while proving nothing.
 *
 * @param number - The corpus's number.
 */
function expectARealPopulationFirst(number: CorpusNumber): void {
  const lines = linesOf(number);
  const printed = ["[POPULATION", "[NARROWING", "[RAW", "[EXEMPTION", "[NUMBER", "[NODE RESIDUAL"]
    .map((label) => ({ label, at: lines.findIndex((line) => line.includes(label)) }));
  for (const { label, at } of printed) {
    expect(at, `${number.label}: the record prints ${label}, and it prints it somewhere`)
      .toBeGreaterThanOrEqual(0);
  }
  for (let index = 1; index < printed.length; index += 1) {
    const [before, after] = [printed[index - 1], printed[index]];
    expect(after.at, `${number.label}: ${after.label} must print AFTER ${before.label}, whatever`
      + ` the line count is: the record quotes ${JSON.stringify(lines)}`).toBeGreaterThan(before.at);
  }
  for (const population of [number.population.preFlip, number.population.log]) {
    expect(population.counts.edges, `${number.label}: the compared population holds edges`).toBeGreaterThan(0);
    expect(population.counts.nodes, `${number.label}: the compared population holds nodes`).toBeGreaterThan(0);
  }
}

/**
 * The membership the comparison narrows with IS the resolver's index membership for that corpus.
 *
 * The comparison's right-hand side is `indexMembershipOf(corpus)` — derived from the DECLARED corpus,
 * not read from the index — so the two could drift into describing different wikis while every count
 * still balanced, and the direction of that drift narrows the bodies side into agreement with the log.
 * `createIndexMembershipSource` is the resolver's own index membership (the rows read UNFILTERED and
 * then narrowed by `isIndexMember`, the predicate `resolver.ts:248` applies to every title-index
 * entry), so one equality closes both directions: a change to the corpus declaration, or to the
 * index's rule, fails here.
 *
 * @param number - The corpus's number, already taken.
 */
async function expectMembershipIsTheResolverIndex(number: CorpusNumber): Promise<void> {
  const resolverIndex = await createIndexMembershipSource(harness.db, harness.stackId).membership();
  const report = `${number.label}: the membership the comparison narrows with must BE the resolver's`
    + ` index membership. compared ${JSON.stringify(number.narrowing.membership)}`
    + ` resolver ${JSON.stringify([...resolverIndex].sort())}`;
  expect([...resolverIndex].sort(), report).toEqual([...number.narrowing.membership].sort());
}

/**
 * THE NUMBER for edges: ZERO both ways over the narrowed surface minus the GHOSTS exemption.
 *
 * Exactly zero and not "empty as a set": an edge the log states and the bodies never had fails as
 * loudly as one the log lost, and the S8 sentence travels in the message so the assertion cannot be
 * read as a claim that the log is complete.
 *
 * @param number - The corpus's number.
 */
function expectZeroEdgeDivergence(number: CorpusNumber): void {
  expect(number.residual.bodiesNotInLog.edges, `${number.label}: ${AGREEMENT_NOT_SUFFICIENCY}`).toEqual([]);
  expect(number.residual.logNotInBodies.edges, `${number.label}: ${AGREEMENT_NOT_SUFFICIENCY}`).toEqual([]);
}

/**
 * The GHOSTS exemption BITES: without it the edge divergence is exactly its measured count.
 *
 * A declared exclusion whose removal changes nothing is a fiction, so the lifted number is PRINTED
 * before it is compared — the record carries the number without the exemption as well as the one with
 * it — and the measured count itself is asserted non-zero. The nodes in the lifted line are the open
 * node residual and are asserted untouched, so the exemption cannot be covering a node by accident.
 *
 * @param number - The corpus's number.
 */
function expectGhostsBite(number: CorpusNumber): void {
  const lifted = residualOf(number.divergence, []);
  const measured = number.exemption.measured.edges.length;
  console.log(divergenceLine(`LIFTING GHOSTS ${number.label}`, lifted));
  expect(measured, `${number.label} GHOSTS covers rows: an exclusion that removes nothing is a fiction`)
    .toBeGreaterThan(0);
  expect(lifted.bodiesNotInLog.edges, `${number.label}: LIFTING GHOSTS must leave exactly its ${measured} rows`)
    .toEqual(number.exemption.measured.edges);
  expect(lifted.logNotInBodies.edges).toEqual([]);
}

/**
 * The ruled narrowing is measured too: without it the edge divergence is exactly the rows it removes.
 *
 * Conformance that nobody measures is indistinguishable from an exclusion somebody chose, so this is
 * the mirror of the exemption's bite: lift the RULE, keep the exemption, and the edge number must equal
 * exactly the rows the rule removes — the ids it removed, named in the failure when it does not.
 *
 * @param number - The corpus's number.
 */
function expectNarrowingBites(number: CorpusNumber): void {
  const lifted = residualOf(number.narrowingLifted, [number.exemption]);
  console.log(divergenceLine(`LIFTING THE RULED NARROWING ${number.label}`, lifted));
  expect(number.narrowing.removed.length, `${number.label}: the ruled narrowing is not a no-op`)
    .toBeGreaterThan(0);
  expect(lifted.bodiesNotInLog.edges, `${number.label}: LIFTING the ruled narrowing must leave exactly`
    + ` the ${number.narrowing.removed.length} rows it removes`).toEqual(number.narrowing.removed);
}

/**
 * The node residual is NAMED and OPEN: the retired identities inside the population, never an exclusion.
 *
 * T3 decided node membership stays the PAGE SET in this slice and no ruling settles whether the graph
 * should narrow nodes to the log, so this residual is reported with its ids and never absorbed. It is
 * asserted to be EXACTLY the retired identities (those `P_stack` keeps — an excluded one is not part of
 * the comparison at all), which is the non-vacuous form: any other node divergence would fail here.
 *
 * @param number - The corpus's number.
 * @param corpus - The corpus it was taken over, which is where the retired identities are declared.
 */
function expectOpenNodeResidual(number: CorpusNumber, corpus: readonly CorpusPage[]): void {
  expect(number.exemption.measured.nodes, `${number.label}: the exemption covers no node`).toEqual([]);
  expect(number.residual.bodiesNotInLog.nodes, `${number.label}: the node residual is exactly the`
    + " retired identities inside the population, which no ruling settles")
    .toEqual(retiredPageIdsOf(corpus).filter((pageId) => isWikiPageId(pageId)));
  expect(number.residual.logNotInBodies.nodes, `${number.label}: the log declares no node the page set`
    + " lacks").toEqual([]);
}

it(
  "corpus 1: population, ruled narrowing, raw divergence, GHOSTS, then ZERO EDGES and an OPEN node residual — AGREEMENT, never sufficiency",
  async () => {
    requireDatabase();
    const number = await takeNumber("CORPUS-1", CAPTURE_CORPUS);
    expectARealPopulationFirst(number);
    await expectMembershipIsTheResolverIndex(number);
    expectZeroEdgeDivergence(number);
    expectOpenNodeResidual(number, CAPTURE_CORPUS);
  },
);

it(
  "corpus 1: the GHOSTS exemption and the RULED NARROWING each BITE — lifting one moves the edge divergence by exactly its count",
  async () => {
    requireDatabase();
    const number = await takeNumber("CORPUS-1", CAPTURE_CORPUS);
    expectGhostsBite(number);
    expectNarrowingBites(number);
  },
);

it(
  "the LARGER corpus separately: population, narrowing, GHOSTS, ZERO EDGES and an OPEN node residual — never summed with corpus 1",
  async () => {
    requireDatabase();
    const number = await takeNumber("CORPUS-2", LARGE_CORPUS);
    expectARealPopulationFirst(number);
    await expectMembershipIsTheResolverIndex(number);
    expectZeroEdgeDivergence(number);
    expectOpenNodeResidual(number, LARGE_CORPUS);
  },
);

it(
  "the larger corpus: both mechanisms BITE, and its population is larger than a handful of pages",
  async () => {
    requireDatabase();
    const number = await takeNumber("CORPUS-2", LARGE_CORPUS);
    expectGhostsBite(number);
    expectNarrowingBites(number);
    expect(number.population.log.counts.nodes, "the larger corpus's log population is larger than five")
      .toBeGreaterThan(5);
  },
);

/**
 * Record the curated rows through the PRODUCTION store, and assert the store actually holds them.
 *
 * A bite measured against records the store refused would be a bite measured against nothing, so the
 * tally and a `load` of the rows are both asserted: the population the case is about is the one the
 * production writer committed.
 *
 * @param root - The scratch root the corpus was staged into.
 */
async function recordCuratedRows(root: string): Promise<CapturedSurfaces> {
  await stageFlipCorpus({ harness, root });
  const store = createRowCuratedLinkStore(harness.db, harness.stackId);
  const tally = emptyCuratedLinkCounts();
  await store.record(CURATED_RECORDS, tally);
  const stored = await store.load();
  const report = "the curated store must HOLD the rows this bite is measured with, through the"
    + ` production writer; refused ${JSON.stringify(tally.truncated)} truncated`;
  expect(tally.recorded, report).toBe(CURATED_RECORDS.length);
  expect(stored.map((record) => [record.sourcePageId, record.targetPageId]), report)
    .toEqual(CURATED_EDGES.map((edge) => [edge[0], edge[1]]));
  return await captureSurfaces({ harness, root });
}

/**
 * No captured surface carries a curated edge, and each surface says so for itself.
 *
 * One assertion per surface rather than one over a union: a union would report "somewhere", and the
 * sentence that matters is WHICH surface the exclusion stopped holding on. An excluded table that
 * leaked into the bodies side and one that leaked into the log side are different defects.
 *
 * @param surfaces - The three surfaces of the run plus the materialized tables.
 */
function expectNoCuratedEdgeCaptured(surfaces: CapturedSurfaces): void {
  const curatedKeys = new Set(CURATED_EDGES.map(edgeKey));
  const captured: readonly (readonly [string, readonly Edge[]])[] = [
    ["bodies edges", surfaces.bodies.edges],
    ["bodies ghosts", surfaces.bodies.ghosts],
    ["log fold edges", surfaces.fold.edges],
    ["materialized table edges", surfaces.tables.edges],
  ];
  for (const [name, edges] of captured) {
    expect(edges.filter((edge) => curatedKeys.has(edgeKey(edge))), `the CURATED edge reached the ${name}`
      + " surface, so the exclusion that declares it out of the compared surface is a fiction")
      .toEqual([]);
  }
}

/**
 * The SAME corpus and log, compared WITH the curated rows: the number is non-zero, and by exactly them.
 *
 * This is the bite. The real number is zero over the declared surface; adding the table the
 * declaration excludes — and changing nothing else — makes it report those rows and no others, so the
 * exclusion is load-bearing and not a sentence about a table that happened to be empty.
 *
 * @param number - The corpus's real number, taken over the declared surface.
 * @param surfaces - The surfaces it was taken over, for the bodies-side ghost exemption.
 */
function expectCuratedComparisonNonZero(number: CorpusNumber, surfaces: CapturedSurfaces): void {
  const withCurated = divergenceOf(
    { edges: [...number.narrowed.edges, ...CURATED_EDGES], nodes: number.narrowed.nodes },
    number.population.log.kept,
  );
  const compared = residualOf(withCurated, [ghostExemptionOf(surfaces.bodies, withCurated)]);
  console.log(divergenceLine("WITH THE CURATED TABLE COMPARED CORPUS-1", compared));
  expect(compared.bodiesNotInLog.edges, "COMPARING the curated rows must report exactly them: the zero"
    + " above is zero BECAUSE the declaration excludes this table, and nothing else").toEqual(CURATED_EDGES);
  expect(compared.bodiesNotInLog.nodes, "a curated EDGE adds no node: the node residual is the same"
    + " retired identities the real number reports").toEqual(number.residual.bodiesNotInLog.nodes);
  expect(compared.logNotInBodies.edges, "the curated rows are the bodies side's, never the log's")
    .toEqual([]);
}

it(
  "corpus 1: the CURATED-LINKS exclusion BITES — the curated rows reach NO captured surface, and a comparison that looked at them reports them",
  async () => {
    requireDatabase();
    const surfaces = await recordCuratedRows(rootOf());
    expectNoCuratedEdgeCaptured(surfaces);
    const number = numberFor("CORPUS-1 CURATED", CAPTURE_CORPUS, surfaces);
    expectZeroEdgeDivergence(number);
    expectCuratedComparisonNonZero(number, surfaces);
  },
);

it(
  "the two directions are reported SEPARATELY, never cancel, and the population always prints first",
  () => {
    // The instrument's own reach, asserted without a corpus: a surface holding one edge the other
    // lacks and lacking one edge it holds must report TWO facts, never a net of zero.
    const left: TopologySurface = { edges: [["concepts/a", "concepts/b"], ["concepts/a", "concepts/c"]], nodes: ["concepts/a", "concepts/b"] };
    const right: TopologySurface = { edges: [["concepts/a", "concepts/b"], ["concepts/b", "concepts/d"]], nodes: ["concepts/a", "concepts/b"] };
    const divergence = divergenceOf(left, right);
    expect(divergence.bodiesNotInLog).toEqual({ edges: [["concepts/a", "concepts/c"]], nodes: [] });
    expect(divergence.logNotInBodies).toEqual({ edges: [["concepts/b", "concepts/d"]], nodes: [] });
    expect(countOf(rowsOf(divergence)), "two facts, never one netted figure").toBe(2);

    const number = numberFor("SYNTHETIC", [], { bodies: { ...left, ghosts: [] }, fold: right, tables: right });
    expect(linesOf(number)[0], "the population prints before the number, whatever the number is")
      .toContain("[POPULATION SYNTHETIC PRE-FLIP BODIES]");
  },
);
