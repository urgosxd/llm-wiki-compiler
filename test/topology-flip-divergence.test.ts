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
import { slugFromPageId } from "../packages/wiki/src/utils/page-id.js";

const harness = await createKgPostgresHarness("wiki-flip-divergence");
const rootOf = useWikiCase(harness, "wiki-flip-divergence-");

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
  const divergence = divergenceOf({ edges: narrowed.kept, nodes: preFlip.kept.nodes }, log.kept);
  const exemption = ghostExemptionOf(surfaces.bodies, divergence);
  return {
    label,
    population: { preFlip, log },
    narrowing: { membership: [...membership].sort(), removed: narrowed.removed, narrowedEdges: narrowed.kept.length },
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
 * The population must be stated FIRST, with the ruled narrowing beside it, and be a real one.
 *
 * The order assertion is on the `linesOf` output, which is exactly what the record quotes, so a later
 * edit cannot quietly print the number before the population it is about. Non-emptiness on both
 * surfaces is asserted because an equality between two empty sets would pass while proving nothing.
 *
 * @param number - The corpus's number.
 */
function expectARealPopulationFirst(number: CorpusNumber): void {
  const lines = linesOf(number);
  expect(lines[0], `${number.label}: the population is printed before anything else`).toContain("[POPULATION");
  expect(lines[2], `${number.label}: the ruled narrowing is printed with it, before the number`)
    .toContain("[NARROWING");
  for (const population of [number.population.preFlip, number.population.log]) {
    expect(population.counts.edges, `${number.label}: the compared population holds edges`).toBeGreaterThan(0);
    expect(population.counts.nodes, `${number.label}: the compared population holds nodes`).toBeGreaterThan(0);
  }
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

it.skipIf(!harness.reachable)(
  "corpus 1: population, ruled narrowing, raw divergence, GHOSTS, then ZERO EDGES and an OPEN node residual — AGREEMENT, never sufficiency",
  async () => {
    const number = await takeNumber("CORPUS-1", CAPTURE_CORPUS);
    expectARealPopulationFirst(number);
    expectZeroEdgeDivergence(number);
    expectOpenNodeResidual(number, CAPTURE_CORPUS);
  },
);

it.skipIf(!harness.reachable)(
  "corpus 1: the GHOSTS exemption and the RULED NARROWING each BITE — lifting one moves the edge divergence by exactly its count",
  async () => {
    const number = await takeNumber("CORPUS-1", CAPTURE_CORPUS);
    expectGhostsBite(number);
    expectNarrowingBites(number);
  },
);

it.skipIf(!harness.reachable)(
  "the LARGER corpus separately: population, narrowing, GHOSTS, ZERO EDGES and an OPEN node residual — never summed with corpus 1",
  async () => {
    const number = await takeNumber("CORPUS-2", LARGE_CORPUS);
    expectARealPopulationFirst(number);
    expectZeroEdgeDivergence(number);
    expectOpenNodeResidual(number, LARGE_CORPUS);
  },
);

it.skipIf(!harness.reachable)(
  "the larger corpus: both mechanisms BITE, and its population is larger than a handful of pages",
  async () => {
    const number = await takeNumber("CORPUS-2", LARGE_CORPUS);
    expectGhostsBite(number);
    expectNarrowingBites(number);
    expect(number.population.log.counts.nodes, "the larger corpus's log population is larger than five")
      .toBeGreaterThan(5);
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
