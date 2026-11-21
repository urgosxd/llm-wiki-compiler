/**
 * @file src/linter/coverage.ts
 * @description The page-to-source axes that read the SAME rows through one access point
 * (`odd/tasks/wiki-health-lint.md` T2/T3/T4, S3 A1/A3, S12, S1):
 *
 *  - A1 coverage, BOTH directions: a concept page a COMPILE NAMED as its own output that
 *    records no source, and a compiled source document that produced no concept page.
 *  - A3 fake source: a concept page whose `source_identity` resolves to no source document
 *    of this Stack at all.
 *
 * WHY A1 AND A3 LIVE IN ONE MODULE. Both ask a question about the SAME pair of tables —
 * `wiki.pages.source_identity` against `wiki.source_documents` — and they are the two halves
 * of one distinction: a page that names nothing (A1, and a deliberate NULL at that) versus a
 * page that names something that does not exist (A3). Reading them through one SELECT batch
 * and one Stack resolution is what keeps them from disagreeing about which rows exist; a
 * second resolution would be a second answer to one question, and nothing would fail if the
 * two drifted apart.
 *
 * WHY A1 HAS TWO ENTRIES AND NOT ONE NUMBER. The two directions read different tables and
 * divide by different denominators: the page side counts pages a compile named, the source
 * side counts compiled documents. Blending them would report one count over a population that
 * is neither of the two — the omission the health axis exists to remove — so each direction
 * supplies its own `count`, `population`, label and direction, and the substrate refuses an
 * entry that cannot state its own (`packages/wiki/src/linter/health.ts`).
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
 * AND THAT IS WHY A3'S POPULATION IS THE COMPLEMENT, NOT THE SAME SET. A3 can only judge a page
 * that NAMES a source: a page naming none has no reference that could fail to resolve, and
 * reporting a deliberate NULL as a dangling reference would be S12's false-positive machine
 * wearing A3's name. So A3's denominator is exactly `source_identity IS NOT NULL`, and its label
 * says that a page naming no source is not counted there.
 *
 * WHY DIRECTION 2's POPULATION IS "COMPILED SOURCE DOCUMENTS", NOT "SOURCES". A document with no
 * `wiki.source_compile_state` row was never compiled, which is a DIFFERENT FACT from a document
 * that compiled to nothing: the first has no outcome to judge, the second has a bad one. Counting
 * the first here would report work never attempted as a finding, so the label says so in words.
 *
 * AND "PRODUCED NO CONCEPT PAGE" IS NOT "THE ARRAY IS EMPTY". A slug in `concept_slugs` may name
 * no page at all — the direction-1 fixture in `test/linter/coverage-axis.test.ts` names exactly
 * that — because `concepts` is this wiki's only page category and a leftover `wiki/queries/*.md`
 * file is not a page a slug can land on. So a source whose every slug resolves to nothing
 * produced no CONCEPT page even though its array is non-empty. The test is therefore made in SQL,
 * on the concept side of the join: at least one slug must resolve to a page under `wiki/concepts`.
 * A named slug that backs no page at all is also "no concept page", which is the dropped page
 * direction 1 deliberately leaves here.
 *
 * REPORT ONLY. Three SELECTs, inside the tenant transaction every row read in this package uses,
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
 * Exactly what {@link fakeSourceMeasurement}'s population counts, in words — including the
 * exclusion that keeps A3 off A1's population.
 *
 * THAT EXCLUSION IS THE LOAD-BEARING HALF. `source_identity IS NULL` is deliberate and
 * documented (`schema.sql:87`), so a page naming no source has no reference that could fail to
 * resolve; counting it here would report every authored page as a fake source. The label says
 * whose population that page belongs to instead, so a reader is not left believing the axis
 * silently skipped it.
 */
const FAKE_SOURCE_POPULATION_LABEL =
  "concept pages that name a source: pages under wiki/concepts whose " +
  "wiki.pages.source_identity is not NULL (a page that names no source at all is not " +
  "counted here — its NULL is deliberate and belongs to A1's population, not to A3's)";

/**
 * One concept page that NAMES a source, and whether that reference resolves.
 *
 * A type ALIAS for the reason {@link NamedConceptPage} is one: `tx.execute` constrains its
 * row type to `Record<string, unknown>`.
 */
type NamedSourcePage = {
  readonly slug: string;
  /** `wiki.pages.source_identity`, exactly as stored — it is the thing a finding names. */
  readonly source_identity: string;
  /** True when some `wiki.source_documents` row of this Stack holds this identity. */
  readonly resolves: boolean;
};

/**
 * The concept pages some source's compile state names, with their own source identity.
 *
 * The join goes through `concept_slugs` — a text array, so `= any(...)` — and every predicate
 * is load-bearing: `stack_id` is explicit because RLS is inert under a bypassing owner,
 * `page_directory = 'concepts'` pins the join to the one category the schema admits
 * (`schema.sql:78` CHECKs that column to `'concepts'` and nothing else), so no page from a second
 * directory can enter it, and the INNER join drops a named slug that has no page (a dropped page
 * belongs to direction 2, not here). `distinct` because two sources may name the same page, and a
 * page counted twice would inflate the denominator.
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
 * whose slugs all name pages that do not exist produced no concept page either — `concepts` is
 * the only category a slug can land in — and an empty array is only the simplest way to produce
 * none.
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
 * Every concept page of this Stack that NAMES a source, and whether that reference resolves.
 *
 * The population is decided by SQL and not by the caller: `source_identity is not null` is
 * exactly A3's denominator, and `page_directory = 'concepts'` pins it to the one category this
 * wiki stores (`schema.sql:78` CHECKs it to `'concepts'`), so nothing outside that category can
 * be counted here — a leftover `wiki/queries/*.md` file is not a page and is counted by no axis.
 * `stack_id` is explicit because RLS is inert under a bypassing owner, so a query relying on the
 * policy alone would answer for every Stack.
 *
 * `exists` rather than a join, because a page must be counted whether or not its reference
 * resolves: an INNER join would return only the resolvable rows — a clean report assembled out
 * of the pages that were never in doubt.
 *
 * @param tx - Handle bound to the Stack's tenant transaction.
 * @param stackId - The Stack whose pages and documents are compared.
 * @returns One row per concept page naming a source, ordered for a reproducible report.
 */
async function conceptPagesNamingSource(
  tx: DatabaseHandle,
  stackId: string,
): Promise<NamedSourcePage[]> {
  return await tx.execute<NamedSourcePage>(sql`
    select p.slug as slug,
           p.source_identity as source_identity,
           exists (
             select 1
               from wiki.source_documents d
              where d.stack_id = p.stack_id
                and d.source_identity = p.source_identity
           ) as resolves
      from wiki.pages p
     where p.stack_id = ${stackId}
       and p.page_directory = 'concepts'
       and p.source_identity is not null
     order by p.slug asc
  `);
}

/**
 * A3's measurement: concept pages whose named source resolves to no document of this Stack.
 *
 * `count` is derived from `items`, so the substrate's "a positive count must name its findings"
 * invariant cannot be satisfied by accident, and the population is every page that named a
 * source — the findings are a subset of it, never a separate list. An empty population (no
 * concept page names a source at all) is passed through untouched: the builder refuses it as
 * `no-verificado`, which is the one place that judgement belongs.
 *
 * THE DETAIL CARRIES THE REFERENCE VERBATIM. A page named alone sends the reader looking for
 * which of its sources failed to resolve; the identity is the thing they will grep for, so it
 * appears exactly as stored — not shortened, not paraphrased.
 *
 * @param rows - The Stack's concept pages that name a source.
 * @returns A3's measurement, findings named.
 */
function fakeSourceMeasurement(rows: readonly NamedSourcePage[]): HealthAxisMeasurementV1 {
  const items = rows
    .filter((row) => !row.resolves)
    .map((row) => ({
      id: `concepts/${row.slug}`,
      detail: `wiki/concepts/${row.slug}.md names source ${row.source_identity}, ` +
        "which resolves to no source document in this Stack",
    }));
  return {
    count: items.length,
    population: rows.length,
    populationLabel: FAKE_SOURCE_POPULATION_LABEL,
    items,
  };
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
 * The page-to-source axes of one run: A1's directions, and A3's single measurement.
 *
 * One object because ONE Stack resolution produced them. A caller must not be able to consume
 * half of it: an A1 count reported beside an A3 count read from a DIFFERENT resolution would be
 * two answers about one Stack, which is the defect this file's single access point prevents.
 */
export interface PageSourceAxesV1 {
  /** A1's measurements, one per direction, page side first. */
  readonly coverage: readonly HealthAxisMeasurementV1[];
  /** A3's measurement: a named reference that resolves to nothing. */
  readonly fakeSources: HealthAxisMeasurementV1;
}

/**
 * Measure A1 (both directions) and A3 for this run, or report that there is nothing to measure
 * them on.
 *
 * A file-backed project has no Stack and therefore no `wiki.source_compile_state` or
 * `wiki.source_documents` rows, so it answers `undefined` and the substrate keeps these axes
 * `no-verificado` with the no-recorded-sources reason — an unknown coverage, never a clean one.
 *
 * ORDER IS PART OF THE CONTRACT for A1's list and it is visible here: the page-side direction
 * first, the source side second, both adjacent, exactly as `HEALTH_AXIS_IDS` documents. A3 is a
 * separate axis and carries no direction, because it has only one thing to say.
 *
 * @param env - Environment naming the Stack and its database.
 * @returns The axes, or `undefined` when this run has no Stack.
 */
export async function measurePageSourceAxes(
  env: NodeJS.ProcessEnv = process.env,
): Promise<PageSourceAxesV1 | undefined> {
  return await readCoverage(env, async (tx, stackId) => ({
    coverage: [
      pageSideMeasurement(await namedConceptPages(tx, stackId)),
      sourceSideMeasurement(await compiledSources(tx, stackId)),
    ],
    fakeSources: fakeSourceMeasurement(await conceptPagesNamingSource(tx, stackId)),
  }));
}
