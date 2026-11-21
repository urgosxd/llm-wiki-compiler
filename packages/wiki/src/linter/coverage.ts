/**
 * @file src/linter/coverage.ts
 * @description A1 coverage, BOTH directions (`odd/tasks/wiki-health-lint.md` T2/T3, S3 A1,
 * S12, S1): a concept page a COMPILE NAMED as its own output that records no source, and a
 * compiled source document that produced no concept page.
 *
 * WHY TWO ENTRIES AND NOT ONE NUMBER. The two directions read different tables and divide by
 * different denominators: the page side counts pages a compile named, the source side counts
 * compiled documents. Blending them would report one count over a population that is neither
 * of the two — the omission the health axis exists to remove — so each direction supplies its
 * own `count`, `population`, label and direction, and the substrate refuses an entry that
 * cannot state its own (`packages/wiki/src/linter/health.ts`).
 *
 * WHAT "CLAIMS A COMPILATION" MEANS, AND WHY IT IS NOT READ FROM `wiki.pages`.
 * `wiki.pages` records no compilation marker at all: its columns are `page_directory`, `slug`,
 * `title`, `source_identity`, `summary`, `tags`, `links`, `body`, the two status flags and the
 * DB-parity mirrors (`packages/wiki/src/dimensions/wiki/schema.sql:71-106`). The only
 * `compiled_hash` in that schema is per SOURCE DOCUMENT, on `wiki.source_compile_state`
 * (`schema.sql:328`). So the signal that a page was compiled lives where the compile writes
 * it: `wiki.source_compile_state.concept_slugs`, the record of which pages each source
 * produced (`schema.sql:332`).
 *
 * WHY DIRECTION 1's POPULATION IS NOT "CONCEPT PAGES". `wiki.pages.source_identity IS NULL` is
 * meaningful and documented: a page created outside an ingest — authored by hand, or migrated
 * from the filesystem without frontmatter — has no known source, and guessing one would make a
 * later re-ingest update the wrong page (`schema.sql:87`). Reporting over every concept page
 * would flag every authored page as a defect, which is the false-positive machine S12 forbids.
 * Requiring a compile claim is what separates "invented from nothing" from "authored on purpose".
 *
 * WHY DIRECTION 2's POPULATION IS "COMPILED SOURCE DOCUMENTS", NOT "SOURCES". A document with no
 * `wiki.source_compile_state` row was never compiled, which is a DIFFERENT FACT from a document
 * that compiled to nothing: the first has no outcome to judge, the second has a bad one. Counting
 * the first here would report work never attempted as a finding, so the label says so in words.
 *
 * AND "PRODUCED NO CONCEPT PAGE" IS NOT "THE ARRAY IS EMPTY". A slug in `concept_slugs` may name
 * a query page — the direction-1 fixture in `test/linter/coverage-axis.test.ts` names one — so a
 * source whose every slug resolves to a query page produced no CONCEPT page even though its array
 * is non-empty. The test is therefore made in SQL, on the concept side of the join: at least one
 * slug must resolve to a page under `wiki/concepts`. A named slug that backs no page at all is
 * also "no concept page", which is the dropped page direction 1 deliberately leaves here.
 *
 * REPORT ONLY. Two SELECTs, inside the tenant transaction every row read in this package uses,
 * resolved once through {@link readCoverage}. No INSERT, UPDATE or DELETE appears in this file,
 * and nothing here corrects a page or a source: a finding is a name and an identifier.
 */

import { sql } from "drizzle-orm";
import type { DatabaseHandle } from "@repo/foundation";
import type { HealthAxisMeasurementV1 } from "./health.js";
import { readCoverage } from "./coverage-store.js";

/**
 * Which half of A1 a measurement reports, in the words a reader needs on its own.
 *
 * Short enough to sit beside a count, specific enough that an entry read in isolation still
 * says which population its digits describe.
 */
const PAGE_SIDE_DIRECTION = "concept pages a compile named whose source identity is NULL";
const SOURCE_SIDE_DIRECTION = "compiled source documents that produced no concept page";

/**
 * Exactly what {@link pageSideMeasurement}'s population counts, in words.
 *
 * IT NAMES THE JOIN, not the intuition. "Pages that were compiled" would leave a reader unable
 * to see why an authored page is outside the denominator; naming `concept_slugs` says it
 * outright: a page is in the population because a source's compile state RECORDED it as
 * produced, and an authored page is out because nothing did.
 */
const PAGE_SIDE_POPULATION_LABEL =
  "concept pages named by a source's compile state: pages under wiki/concepts whose " +
  "slug appears in some wiki.source_compile_state.concept_slugs row of this Stack " +
  "(a page nothing recorded as produced by a compile — an authored page, for " +
  "example — is outside this denominator by design)";

/**
 * Exactly what {@link sourceSideMeasurement}'s population counts, in words — including what it
 * deliberately leaves out.
 *
 * The exclusion is the load-bearing half. "Source documents" and "compiled source documents"
 * are different denominators, and a reader handed only the number could not tell which one they
 * got: a Stack with 300 ingested and 3 compiled documents would read "1 of 3" as "1 of 300".
 */
const SOURCE_SIDE_POPULATION_LABEL =
  "compiled source documents: source documents of this Stack that have a " +
  "wiki.source_compile_state row, meaning a compile actually ran on them " +
  "(a source with no compile-state row was never compiled, which is a different " +
  "fact from compiling to nothing, and it is not counted here)";

/**
 * One concept page a compile state named, with the source identity the page records.
 *
 * A type ALIAS rather than an interface: `tx.execute` constrains its row type to
 * `Record<string, unknown>`, and only an alias carries the implicit index signature that
 * satisfies it.
 */
type NamedConceptPage = {
  readonly slug: string;
  /** `wiki.pages.source_identity`; NULL is the finding, and also the authored case. */
  readonly source_identity: string | null;
};

/** One compiled source document, and whether its compile produced a concept page. */
type CompiledSource = {
  readonly source_identity: string;
  /** `wiki.source_documents.title`; NULL when the document row is gone. */
  readonly title: string | null;
  /** `wiki.source_documents.filename`; NULL when the document row is gone. */
  readonly filename: string | null;
  /** True when at least one slug this source produced resolves to a concept page. */
  readonly has_concept_page: boolean;
};

/**
 * The concept pages some source's compile state names, with their own source identity.
 *
 * The join goes through `concept_slugs` — a text array, so `= any(...)` — and every predicate
 * is load-bearing: `stack_id` is explicit because RLS is inert under a bypassing owner,
 * `page_directory = 'concepts'` keeps a query page out of the population even when a slug is
 * shared, and the INNER join drops a named slug that has no page (a dropped page belongs to
 * direction 2, not here). `distinct` because two sources may name the same page, and a page
 * counted twice would inflate the denominator.
 *
 * @param tx - Handle bound to the Stack's tenant transaction.
 * @param stackId - The Stack whose compile state and pages are joined.
 * @returns One row per named concept page, ordered so the report is reproducible.
 */
async function namedConceptPages(
  tx: DatabaseHandle,
  stackId: string,
): Promise<NamedConceptPage[]> {
  return await tx.execute<NamedConceptPage>(sql`
    select distinct p.slug as slug, p.source_identity as source_identity
      from wiki.pages p
      join wiki.source_compile_state s
        on s.stack_id = p.stack_id
       and p.slug = any(s.concept_slugs)
     where p.stack_id = ${stackId}
       and p.page_directory = 'concepts'
     order by p.slug asc
  `);
}

/**
 * Every COMPILED source document of this Stack, and whether it produced a concept page.
 *
 * The population is the compile-state table itself: a row there means a compile ran. The
 * `exists` subquery answers "did any slug this source produced land under `wiki/concepts`",
 * which is why it runs in SQL rather than by testing `cardinality(concept_slugs) = 0`: a source
 * whose slugs all resolve to query pages produced no concept page either, and an empty array is
 * only the simplest way to produce none.
 *
 * A LEFT join to `wiki.source_documents` for the label, not an INNER one: a compile state whose
 * document row is gone is still a compiled source that produced no page, and dropping it would
 * hide the finding rather than name it.
 *
 * @param tx - Handle bound to the Stack's tenant transaction.
 * @param stackId - The Stack whose compiled sources to read.
 * @returns One row per compiled source document, ordered so the report is reproducible.
 */
async function compiledSources(
  tx: DatabaseHandle,
  stackId: string,
): Promise<CompiledSource[]> {
  return await tx.execute<CompiledSource>(sql`
    select s.source_identity as source_identity,
           d.title as title,
           d.filename as filename,
           exists (
             select 1
               from wiki.pages p
              where p.stack_id = s.stack_id
                and p.page_directory = 'concepts'
                and p.slug = any(s.concept_slugs)
           ) as has_concept_page
      from wiki.source_compile_state s
      left join wiki.source_documents d
        on d.stack_id = s.stack_id
       and d.source_identity = s.source_identity
     where s.stack_id = ${stackId}
     order by s.source_identity asc
  `);
}

/**
 * Direction 1's measurement: named concept pages that record no source.
 *
 * `count` is derived from `items` rather than from a second tally, so the substrate's "a
 * positive count must name its findings" invariant cannot be satisfied by accident. An empty
 * population is passed through untouched: the builder refuses it as `no-verificado`, which is
 * the one place that judgement belongs.
 *
 * @param rows - The joined concept pages.
 * @returns A1's page-side measurement, findings named.
 */
function pageSideMeasurement(rows: readonly NamedConceptPage[]): HealthAxisMeasurementV1 {
  const items = rows
    .filter((row) => row.source_identity === null)
    .map((row) => ({
      id: `concepts/${row.slug}`,
      detail: `wiki/concepts/${row.slug}.md`,
    }));
  return {
    count: items.length,
    population: rows.length,
    direction: PAGE_SIDE_DIRECTION,
    populationLabel: PAGE_SIDE_POPULATION_LABEL,
    items,
  };
}

/**
 * Direction 2's measurement: compiled source documents that produced no concept page.
 *
 * `count` is derived from `items` for the same reason as above, and the population is every
 * compiled source — the findings are a subset of it, never a separate list. An empty population
 * (nothing has a compile-state row) is passed through untouched so the builder reports
 * `no-verificado`: "nothing was ever compiled" is unknown coverage, not perfect coverage.
 *
 * @param rows - The Stack's compiled source documents.
 * @returns A1's source-side measurement, findings named.
 */
function sourceSideMeasurement(rows: readonly CompiledSource[]): HealthAxisMeasurementV1 {
  const items = rows
    .filter((row) => !row.has_concept_page)
    .map((row) => ({
      // The source identity IS the stable identifier a user can act on; `filename` is the
      // human-facing half, and falls back to the identity when the document row is gone.
      id: row.source_identity,
      detail: row.filename ?? row.title ?? row.source_identity,
    }));
  return {
    count: items.length,
    population: rows.length,
    direction: SOURCE_SIDE_DIRECTION,
    populationLabel: SOURCE_SIDE_POPULATION_LABEL,
    items,
  };
}

/**
 * Measure both directions of A1 for this run, or report that there is nothing to measure them on.
 *
 * A file-backed project has no Stack and therefore no `wiki.source_compile_state` rows, so it
 * answers `undefined` and the substrate keeps A1 `no-verificado` with the no-recorded-sources
 * reason — an unknown coverage, never a clean one.
 *
 * ORDER IS THE CONTRACT and it is visible here: the page-side direction first, the source side
 * second, both adjacent, exactly as `HEALTH_AXIS_IDS` documents for the report.
 *
 * @param env - Environment naming the Stack and its database.
 * @returns A1's measurements, page side first, or `undefined` when this run has no Stack.
 */
export async function measureCoverage(
  env: NodeJS.ProcessEnv = process.env,
): Promise<readonly HealthAxisMeasurementV1[] | undefined> {
  return await readCoverage(env, async (tx, stackId) => [
    pageSideMeasurement(await namedConceptPages(tx, stackId)),
    sourceSideMeasurement(await compiledSources(tx, stackId)),
  ]);
}
