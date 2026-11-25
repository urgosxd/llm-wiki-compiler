/**
 * @file src/linter/attribution-axis.ts
 * @description The coverage report's ATTRIBUTION sub-dimension (`odd/tasks/wiki-health-lint.md`
 * T8, S13): what the health axes can speak for, what they cannot, and why the difference is
 * not a number.
 *
 * ## The facts this file is built on, with their evidence
 *
 *  1. A page's PRIMARY source is relational: `wiki.pages.source_identity`
 *     (`packages/wiki/src/dimensions/wiki/schema.sql:87`). That is the one join the A1/A2/A3
 *     axes can make, and it is the only provenance the report measures.
 *  2. Every FURTHER source a page draws on is stored, if at all, as JSON in
 *     `wiki.pages.attribution_gaps` (`schema.sql:104`), which is relationally invisible: no
 *     column, no join, nothing to group by.
 *  3. NOTHING IN THE REPOSITORY EVER COMPUTES THAT ATTRIBUTION WAS MEASURED. The only writer
 *     of that column is the compiler, and it writes the field ONLY when it found a gap:
 *     `if (gap !== null) frontmatterFields.attributionGaps = [...gap.missing]`
 *     (`packages/wiki/src/compiler/page-renderer.ts:385`), where `gap !== null` means "more
 *     than one contributing source and at least one of them unattributed"
 *     (`page-renderer.ts:320`, `isAttributionGap`). A page that cited everything gets NO
 *     field, and a page with a single source is never gap-eligible at all. Every reader that
 *     turns a row back into a page then maps the absence to an empty array
 *     (`dimensions/wiki/page-write-sink.ts:120`, `dimensions/wiki/page-store.ts:136`).
 *  4. The column itself defaults to `'[]'::jsonb` (`schema.sql:104`), so a row can carry an
 *     empty array without anyone ever having looked at the page's attribution.
 *
 * ## The decision those facts force
 *
 * An empty `attribution_gaps` array therefore means AT LEAST three different things and says
 * which one it is to nobody: "the compile measured attribution and every source was cited",
 * "the compile found nothing to judge because the page has one source", and "no compile ever
 * touched this page, so attribution was never computed". A denominator built from that
 * ambiguity — "concept pages with non-empty gaps", divided by something — would be a
 * FABRICATED population, and a fabricated denominator is worse than an honest unknown: it is
 * S13's entire point, and the failure mode this repository keeps finding, a green that proves
 * nothing.
 *
 * So the sub-dimension stays `no-verificado`. What T8 owes the reader is not a number but a
 * sentence: the reason below states that primary-source coverage WAS measured, that additional
 * attribution was not, and WHICH SIGNAL IS MISSING — a record that attribution was ever
 * computed, which the schema has no place for.
 *
 * ## What would change this
 *
 * A page-level marker of "attribution was computed for this page" — a column, or a
 * `source_compile_state` field the renderer writes unconditionally — would make the population
 * real, and this file would then measure it instead of explaining it. Until such a marker
 * exists, inventing one here would be reading a fact the schema does not store.
 *
 * REPORT ONLY. Nothing in this module reads or writes a page, and nothing corrects a
 * citation: it states a limit (S2).
 *
 * NOT A MEASUREMENT. `measureAttribution` below returns a CONSTANT. It takes no arguments, reads
 * no row and has no branch, so the `no-verificado` it reports is a declaration that no measurement
 * exists to run — never the outcome of one that came back unknown, and never a zero standing in
 * for a count. Why no measurement is possible is the four numbered facts above; wiring it to real
 * data is option-B work and it is DEFERRED until the marker described under "What would change
 * this" exists.
 */

/**
 * The state an attribution sub-dimension can report.
 *
 * ONE MEMBER, deliberately: there is no measurement to report, so the type cannot pretend
 * there is. A later marker that makes the population real changes this type on purpose rather
 * than by accident.
 */
export type AttributionStateV1 = "no-verificado";

/**
 * The attribution sub-dimension as the report carries it.
 *
 * A state and a reason, and NOTHING ELSE: no count, no population, no items. A figure here
 * would be a denominator nobody measured, which is exactly what S13 forbids.
 */
export interface HealthAttributionV1 {
  readonly state: AttributionStateV1;
  readonly reason: string;
}

/**
 * Why attribution reports an unknown instead of a number.
 *
 * Pinned character for character by `test/linter/attribution-axis.test.ts`, because a reason
 * nobody pinned is a reason the next contributor rewrites into "0 unattributed sources" — the
 * clean-looking green this sub-dimension exists to refuse. It names the measured half, the
 * unmeasured half, and the missing signal.
 */
export const HEALTH_ATTRIBUTION_REASON =
  "Primary-source coverage was measured; additional attribution was not. A page's primary " +
  "source is relational (wiki.pages.source_identity), so the axes can speak for it; every " +
  "further source a page draws on is stored in wiki.pages.attribution_gaps and stays " +
  "unverified, because nothing records that attribution was ever computed: that column is " +
  "written only when a compile FOUND an unattributed source, a page that cites all of them " +
  "is left with no marker at all, and the column defaults to an empty array. An empty array " +
  "therefore cannot be told apart from a page nobody measured, so there is no honest " +
  "population to count over.";

/**
 * The attribution sub-dimension for this run.
 *
 * ## THIS FUNCTION MEASURES NOTHING. IT RETURNS A CONSTANT. WHY, IN THAT ORDER.
 *
 * `measureAttribution` takes no arguments, issues no query, reads no row, inspects no page and
 * consults no counter: its whole body is the object literal below. Whoever reads a
 * `no-verificado` in the report must not read it as the RESULT of a measurement that came out
 * unknown — it is a declaration that no measurement exists to run. There is no input whose value
 * could change the answer, and there is no code path in which the answer is anything else.
 *
 * WHY THERE IS NO MEASUREMENT TO RUN (the evidence is in the file header above, not restated):
 * the column that would hold per-page attribution, `wiki.pages.attribution_gaps`
 * (`packages/wiki/src/dimensions/wiki/schema.sql:104`), is written ONLY when a compile found an
 * unattributed source (`packages/wiki/src/compiler/page-renderer.ts:385`) and defaults to an empty
 * array. An empty array therefore means "fully attributed", "never computed" and "hand-authored,
 * never compiled" at once, so any count built beside it would be a FABRICATED population — the
 * failure mode S13 exists to refuse. A constant that says so is honest; a number would not be.
 *
 * DELIBERATELY NOT WIRED TO REAL DATA — that is option B and it is DEFERRED, not forgotten. The
 * work that would make a real measurement possible is named in the header under "What would
 * change this": a page-level marker that attribution was ever computed. Until that marker exists,
 * adding a parameter here would invite the exact mistake this file refuses — passing a
 * population that was never measured and letting the sub-dimension look like it counted.
 *
 * The constant is pinned by ONE test, `reports no-verificado unconditionally because it measures
 * nothing`, in `test/linter/attribution-axis.test.ts`, so the name of the pin says what the
 * function is: not a measurement, a constant.
 *
 * It takes no arguments and reads nothing ON PURPOSE. There is no row to consult that would
 * change the answer, and an input here would invite a later contributor to pass one and turn
 * an unknown into a count.
 *
 * @returns The sub-dimension, always the same object: `no-verificado` with the pinned reason.
 */
export function measureAttribution(): HealthAttributionV1 {
  return { state: "no-verificado", reason: HEALTH_ATTRIBUTION_REASON };
}
