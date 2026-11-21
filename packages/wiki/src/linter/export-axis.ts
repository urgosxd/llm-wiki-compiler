/**
 * @file src/linter/export-axis.ts
 * @description A5 link-graph integrity as an AXIS (`odd/tasks/wiki-health-lint.md` T7, S9,
 * S5): a derived view that disagrees with what it derives from. The derived view is the
 * JSON-LD export document; what it derives from is the page set it was built over. When the
 * document references an IRI no node in the same document declares, a consumer following
 * that reference reaches nothing — the graph promises a page the export does not hold.
 *
 * WHY THE CHECK READS THE DOCUMENT AND NOT THE PAGES. Every other axis asks a question about
 * the store; A5 asks whether the ARTIFACT agrees with itself, and the artifact is the thing
 * a downstream consumer receives. A property proven over the pages ("a link resolves to a
 * page") is not the property a JSON-LD consumer relies on ("a mention's `@id` is a node in
 * this graph"), which is why `packages/wiki/src/export/qualified-link-targets.test.ts` can
 * pass while a real export disagrees with itself: its fixture is clean, and a test that runs
 * in CI is not a check a user can run against their own data.
 *
 * AND THE DOCUMENT IS BUILT BY THE REAL EXPORTER. `buildJsonLd`
 * (`packages/wiki/src/export/json-ld.ts:110`) mints every `@id`, including the `LOCAL_BASE`
 * prefix (`json-ld.ts:21`) and the qualified `(<page_directory>, slug)` identity
 * (`export/link-targets.ts:55`). Re-deriving those IRIs here would be a second opinion about
 * identity — the same defect this axis exists to report, one layer down — so this module
 * calls the exporter and reads what came out.
 *
 * WHAT COUNTS AS A REFERENCE, AND WHAT DELIBERATELY DOES NOT. A reference is an `@id` inside
 * a `mentions` entry: that is the one spot where the document points at a node by IRI
 * (`json-ld.ts:72-77`). `isBasedOn` is NOT counted: it carries source-document filenames,
 * which are not page IRIs and which the export never declares as nodes, so counting them
 * would report every sourced page as an undeclared node — a false-positive machine rather
 * than a finding.
 *
 * AND ONLY CONCEPT PAGES' REFERENCES ARE COUNTED (S1, S10). The document declares a node for
 * every page the exporter collected, so the DECLARED set is read whole — filtering it would
 * report a reference into any node it left out as undeclared, which is a fabrication. What is
 * filtered is the REFERENCING side: a mention made by a node that is not a concept page's
 * enters neither the count nor the population, exactly as such a page's wikilinks enter
 * neither of A4's. A leftover file in the retired `wiki/queries` directory is not a page of
 * this wiki (S2), so the exporter collects no page for it and the existing rules do not read
 * it either.
 *
 * The concept filter is a SUFFIX match against the exporter's own qualified id
 * (`export/link-targets.ts:55` `exportPageId`), because a node's `@id` is `LOCAL_BASE +
 * exportPageId(page)` and `LOCAL_BASE` (`json-ld.ts:21`) is private to a module this task may
 * not edit: a second copy of the IRI prefix in the linter is the very duplication that lets
 * two readers disagree, which is what this axis reports.
 *
 * THE SECOND DIRECTION IS NAMED, NOT FAKED. A5 in S3 also names "duplicate or colliding node
 * ids". This repository's exporter cannot produce that state: a node's `@id` is minted from
 * `<page_directory>/<slug>`, and a page is keyed by `(stack_id, page_directory, slug)`
 * (`packages/wiki/src/dimensions/wiki/schema.sql:106`) on the row backend while the disk
 * collector reads at most one file per stem per directory — so one document cannot declare
 * the same `@id` twice. The direction is therefore reported `no-verificado` with that reason
 * in words ({@link DUPLICATE_NODE_ID_REASON}) instead of a clean zero that would be a green
 * proving nothing, and no collision detector is shipped that nothing could ever make fire.
 *
 * REPORT ONLY. Nothing here exports, writes a page or repairs a reference: the pages are
 * handed in already collected, and this module formats what the exporter produced (S2).
 */

import { buildJsonLd } from "../export/json-ld.js";
import { exportPageId } from "../export/link-targets.js";
import type { ExportPage } from "../export/types.js";
import type { HealthAxisEntryV1 } from "./health.js";

/** Which half of A5 the measured entry reports. */
const UNDECLARED_IRI_DIRECTION = "undeclared-iri";

/**
 * Why A5's duplicate-node-id direction has no measurement.
 *
 * Pinned by `test/linter/export-axis.test.ts`, character for character, because the sentence
 * IS the deliverable for that direction: it says the state is unreachable rather than clean,
 * names the two facts that make it unreachable, and says what a zero there would have meant.
 */
export const DUPLICATE_NODE_ID_REASON =
  "A5 link-graph integrity's duplicate-node-id direction was not measured: the export " +
  "document cannot declare two nodes with the same @id, because a page is keyed by " +
  "(page_directory, slug) on the row backend " +
  "(packages/wiki/src/dimensions/wiki/schema.sql:106) and the disk collector reads at most " +
  "one file per stem per directory, so a colliding @id is a state the exporter cannot reach " +
  "rather than one it keeps clean — and a measured zero over it would be a green that proves " +
  "nothing.";

/**
 * Exactly what this direction's population counts, in words — including what is left out.
 *
 * IT NAMES THE UNIT, THE KEYWORD AND THE EXCLUSIONS. "Links" would leave a reader unable to
 * tell a wikilink count from an IRI count; the `isBasedOn` exclusion is stated because a
 * reader who expected source IRIs there would otherwise read the population as incomplete;
 * and the exclusion of non-concept nodes is stated because the declared set is read whole, so
 * a reader would otherwise be right to expect their mentions in the denominator.
 */
const REFERENCED_IRIS_POPULATION_LABEL =
  "IRIs the export document references from concept pages: every @id inside a `mentions` " +
  "entry of a node the document declares for a page under wiki/concepts, counted once per " +
  "reference (one IRI referenced from two pages contributes two; `isBasedOn` values are not " +
  "counted, because they are source-document filenames rather than page IRIs and no node " +
  "declares them; concept pages are every page of this wiki, so a leftover file in the " +
  "retired wiki/queries directory is not a page and its node's mentions are counted nowhere " +
  "— the existing rules do not read it either)";

/** One node of the export document, as far as this axis reads it. */
interface JsonLdNode {
  readonly "@id"?: unknown;
  readonly mentions?: unknown;
}

/** One reference the document makes, and the node that made it. */
interface Reference {
  /** The referenced IRI, exactly as the document spells it. */
  readonly iri: string;
  /** The `@id` of the node that references it, exactly as the document spells it. */
  readonly referrer: string;
}

/**
 * The graph of an export document, or nothing when it declares none.
 *
 * Parsed rather than read off `buildJsonLd`'s input on purpose: the axis is a check on the
 * ARTIFACT, so it reads the artifact's own bytes. A document with no `@graph` is an empty
 * graph — the substrate then refuses "a count over nothing" as `no-verificado`.
 *
 * @param document - The serialised JSON-LD document.
 * @returns The declared nodes, in document order.
 */
function graphOf(document: string): readonly JsonLdNode[] {
  const parsed = JSON.parse(document) as { readonly "@graph"?: unknown };
  return Array.isArray(parsed["@graph"]) ? (parsed["@graph"] as JsonLdNode[]) : [];
}

/**
 * A node's `@id`, when the document spells one.
 *
 * @param node - One node of the graph.
 * @returns The IRI verbatim, or `undefined` for a node that declares no id.
 */
function nodeIdOf(node: JsonLdNode): string | undefined {
  return typeof node["@id"] === "string" && node["@id"].length > 0 ? node["@id"] : undefined;
}

/**
 * The references one node makes, through its `mentions` entries.
 *
 * @param node - One node of the graph.
 * @returns One entry per reference, with the node that made it.
 */
function referencesOf(node: JsonLdNode): readonly Reference[] {
  const referrer = nodeIdOf(node);
  if (referrer === undefined || !Array.isArray(node.mentions)) return [];
  return (node.mentions as JsonLdNode[])
    .map((mention) => nodeIdOf(mention))
    .filter((iri): iri is string => iri !== undefined)
    .map((iri) => ({ iri, referrer }));
}

/**
 * The node ids the document declares for CONCEPT pages, identified without minting an IRI.
 *
 * A node's `@id` is `LOCAL_BASE + exportPageId(page)` (`json-ld.ts:32`, `:45`), and the
 * prefix is private to that module, so the match is done on the qualified id the exporter
 * itself mints (`export/link-targets.ts:55`): `urn:llmwiki:concepts/x` ends with
 * `concepts/x`, and an IRI minted for a page in any other directory does not. Deriving the
 * prefix a second time here would be a second opinion about page identity inside the one axis
 * that reports such disagreements.
 *
 * @param nodes - The nodes the document declares.
 * @param pages - The pages the exporter collected, as production collects them.
 * @returns Every declared node id that belongs to a page under `wiki/concepts`.
 */
function conceptNodeIds(
  nodes: readonly JsonLdNode[],
  pages: readonly ExportPage[],
): ReadonlySet<string> {
  const conceptIds = pages
    .filter((page) => page.pageDirectory === "concepts")
    .map((page) => exportPageId(page));
  const ids = nodes
    .map((node) => nodeIdOf(node))
    .filter((id): id is string => id !== undefined)
    .filter((id) => conceptIds.some((conceptId) => id.endsWith(conceptId)));
  return new Set(ids);
}

/**
 * One report item per undeclared reference: the IRI verbatim, and who points at it.
 *
 * @param reference - A reference no node declares.
 * @returns The report item, naming the IRI a reader can grep for.
 */
function itemOf({ iri, referrer }: Reference): { id: string; detail: string } {
  return {
    id: iri,
    detail: `${iri} is referenced by ${referrer} and declared by no node in this export document`,
  };
}

/**
 * Measure A5 for one export: the IRIs a concept page's node references but the document does
 * not declare.
 *
 * `count` is derived from `items`, and both numbers describe the same document: the
 * population is every reference a concept page's node makes, and the count is the subset
 * whose target no node declares. An empty population (a document whose concept pages
 * reference nothing) is passed through UNTOUCHED — `buildHealthReportV1` refuses "a count over
 * nothing" as `no-verificado`, and that judgement belongs in one place.
 *
 * @param pages - The pages the exporter collected, as production collects them.
 * @returns A5's entries: the measured direction, then the one that states why it has none.
 */
export function measureExportAgreement(
  pages: readonly ExportPage[],
): readonly HealthAxisEntryV1[] {
  const nodes = graphOf(buildJsonLd([...pages]));
  const declared = new Set(nodes.map((node) => nodeIdOf(node)).filter((id) => id !== undefined));
  const conceptNodes = conceptNodeIds(nodes, pages);
  const references = nodes
    .flatMap((node) => referencesOf(node))
    .filter((reference) => conceptNodes.has(reference.referrer));
  const items = references.filter((reference) => !declared.has(reference.iri)).map(itemOf);
  return [
    {
      direction: UNDECLARED_IRI_DIRECTION,
      count: items.length,
      population: references.length,
      populationLabel: REFERENCED_IRIS_POPULATION_LABEL,
      items,
    },
    { unmeasurableReason: DUPLICATE_NODE_ID_REASON },
  ];
}
