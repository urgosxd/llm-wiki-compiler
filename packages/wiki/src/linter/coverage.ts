/**
 * @file src/linter/coverage.ts
 * @description A1 coverage, direction 1 (`odd/tasks/wiki-health-lint.md` T2, S3 A1,
 * S12, S1): a concept page a COMPILE NAMED as its own output that records no source.
 *
 * WHAT "CLAIMS A COMPILATION" MEANS, AND WHY IT IS NOT READ FROM `wiki.pages`.
 * `wiki.pages` records no compilation marker at all: its columns are
 * `page_directory`, `slug`, `title`, `source_identity`, `summary`, `tags`, `links`,
 * `body`, the two status flags and the DB-parity mirrors
 * (`packages/wiki/src/dimensions/wiki/schema.sql:71-106`). The only `compiled_hash` in
 * that schema is per SOURCE DOCUMENT, on `wiki.source_compile_state`
 * (`schema.sql:328`). So the signal that a page was compiled lives where the compile
 * writes it: `wiki.source_compile_state.concept_slugs`, the record of which pages each
 * source produced (`schema.sql:332`). A page named there claims a compilation; a page
 * named nowhere does not.
 *
 * WHY THE POPULATION IS NOT "CONCEPT PAGES". `wiki.pages.source_identity IS NULL` is
 * meaningful and documented: a page created outside an ingest — authored by hand, or
 * migrated from the filesystem without frontmatter — has no known source, and guessing
 * one would make a later re-ingest update the wrong page (`schema.sql:87`). Reporting
 * over every concept page would therefore flag every authored page as a defect, which
 * is the false-positive machine S12 forbids. Requiring a compile claim is what
 * separates "invented from nothing" from "authored on purpose".
 *
 * WHAT THIS FILE DELIBERATELY DOES NOT REPORT (S12, and the split the Manager ruled):
 * a `concept_slugs` entry naming a slug with NO page is a dropped page — A1 direction 2
 * and A3's territory (T3/T4); and a source whose `concept_slugs` is empty is T3, this
 * axis's complement. Only the page-side case is measured here, and the inner join
 * below is what keeps those out of both the count and the denominator.
 *
 * REPORT ONLY. Exactly one SELECT, inside the tenant transaction every row read in this
 * package uses. No INSERT, UPDATE or DELETE appears in this file, and nothing here
 * corrects a page: a finding is a name and a path.
 */

import { sql } from "drizzle-orm";
import type { DatabaseHandle } from "@repo/foundation";
import {
  AKS_STACK_ID_ENV_VAR,
  createDimensionsDatabase,
  isDatabaseConfigured,
} from "../dimensions/activation.js";
import { resolveStackAuthority } from "../dimensions/stack-authority.js";
import { withTenant } from "../dimensions/wiki/page-store.js";
import type { HealthAxisMeasurementV1 } from "./health.js";

/**
 * Exactly what {@link measureCoverage}'s population counts, in words.
 *
 * Module-private on purpose: the label belongs to the check that counted the
 * population, and a shared export would invite another axis to reuse a sentence that
does not describe what IT read.
 *
 * IT NAMES THE JOIN, not the intuition. "Pages that were compiled" would leave a
 * reader unable to see why an authored page is outside the denominator; naming
 * `concept_slugs` says it outright: a page is in the population because a source's
 * compile state RECORDED it as produced, and an authored page is out because nothing
 * did.
 */
const A1_POPULATION_LABEL =
  "concept pages named by a source's compile state: pages under wiki/concepts whose " +
  "slug appears in some wiki.source_compile_state.concept_slugs row of this Stack " +
  "(a page nothing recorded as produced by a compile — an authored page, for " +
  "example — is outside this denominator by design)";

/**
 * One concept page a compile state named, with the source identity the page records.
 *
 * A type ALIAS rather than an interface: `tx.execute` constrains its row type to
 * `Record<string, unknown>`, and only an alias carries the implicit index signature
 * that satisfies it.
 */
type NamedConceptPage = {
  readonly slug: string;
  /** `wiki.pages.source_identity`; NULL is the finding, and also the authored case. */
  readonly source_identity: string | null;
};

/**
 * The concept pages some source's compile state names, with their own source identity.
 *
 * The join goes through `concept_slugs` — a text array, so `= any(...)` — and every
 * predicate is load-bearing: `stack_id` is explicit because RLS is inert under a
 * bypassing owner, `page_directory = 'concepts'` keeps a query page out of the
 * population even when a slug is shared, and the INNER join drops a named slug that
 * has no page (a dropped page belongs to direction 2, not here). `distinct` because two
 * sources may name the same page, and a page counted twice would inflate the
 * denominator.
 *
 * @param db - Handle bound to the Stack's database.
 * @param stackId - The Stack whose compile state and pages are joined.
 * @returns One row per named concept page, ordered so the report is reproducible.
 */
async function namedConceptPages(
  db: DatabaseHandle,
  stackId: string,
): Promise<NamedConceptPage[]> {
  return await withTenant(db, stackId, async (tx) => await tx.execute<NamedConceptPage>(sql`
    select distinct p.slug as slug, p.source_identity as source_identity
      from wiki.pages p
      join wiki.source_compile_state s
        on s.stack_id = p.stack_id
       and p.slug = any(s.concept_slugs)
     where p.stack_id = ${stackId}
       and p.page_directory = 'concepts'
     order by p.slug asc
  `));
}

/**
 * The A1 measurement those rows amount to.
 *
 * `count` is derived from `items` rather than from a second tally, so the substrate's
 * "a positive count must name its findings" invariant cannot be satisfied by accident.
 * An empty population is passed through untouched: the builder refuses it as
 * `no-verificado`, which is the one place that judgement belongs.
 *
 * @param rows - The joined concept pages.
 * @returns A1's measurement, findings named.
 */
function measurementFrom(rows: readonly NamedConceptPage[]): HealthAxisMeasurementV1 {
  const items = rows
    .filter((row) => row.source_identity === null)
    .map((row) => ({
      id: `concepts/${row.slug}`,
      detail: `wiki/concepts/${row.slug}.md`,
    }));
  return {
    count: items.length,
    population: rows.length,
    populationLabel: A1_POPULATION_LABEL,
    items,
  };
}

/**
 * Measure A1 direction 1 for this run, or report that there is nothing to measure it on.
 *
 * A file-backed project has no `wiki.source_compile_state` rows to join a page
 * against, so it answers `undefined` and the substrate keeps A1 `no-verificado` with
 * the no-recorded-sources reason — an unknown coverage, never a clean one.
 *
 * @param env - Environment naming the Stack and its database.
 * @returns A1's measurement, or `undefined` when this run has no Stack.
 */
export async function measureCoverage(
  env: NodeJS.ProcessEnv = process.env,
): Promise<HealthAxisMeasurementV1 | undefined> {
  if (!isDatabaseConfigured(env)) return undefined;
  const database = createDimensionsDatabase(env);
  try {
    const authority = await resolveStackAuthority({
      stackId: env[AKS_STACK_ID_ENV_VAR],
      env,
      db: database.db,
    });
    if (authority.kind === "file") return undefined;
    return measurementFrom(await namedConceptPages(database.db, authority.stackId));
  } finally {
    await database.close();
  }
}
