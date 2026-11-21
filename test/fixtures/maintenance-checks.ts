/**
 * @file test/fixtures/maintenance-checks.ts
 * @description The ONE wiki that carries all three maintenance conditions at once
 * (`odd/tasks/wiki-maintenance-checks.md` S2, S3, S4, S8; task T5b): an unconnected concept
 * page (C1), an unlinked mention of an existing concept (C2), and a title collision that
 * crosses the `concepts`/`queries` boundary (C3).
 *
 * ## Why one fixture and not three
 *
 * Two of the surfaces T5b pins are properties of a WHOLE run — "the report writes nothing"
 * and "these findings never reach the error count" — and a pin over a fixture that triggers
 * nothing proves nothing. A report-only pin over a clean wiki would still pass if a `--fix`
 * rewrote every finding it found, because it found none; a gate-invisibility assertion over
 * a clean wiki would state `errors === 0` about a run with no findings at all. So the fixture
 * is built to CARRY each condition, and {@link CONDITION_COUNTS} states exactly what each one
 * contributes, so a suite can prove the fixture is live instead of assuming it.
 *
 * ## Why the title collision differs by an internal space
 *
 * C3 normalizes with `normalizeForMatching` — Unicode lowercase, trim, and internal whitespace
 * runs collapsed to one space — which is deliberately WIDER than S4's "case and surrounding
 * whitespace" (`packages/wiki/src/linter/duplicate-title.ts`). The shipped `duplicate-concept`
 * rule normalizes with `toLowerCase().trim()` only (`packages/wiki/src/linter/rules.ts:199`)
 * and reports the collision it finds at severity `error`. Writing the collision as
 * `Shared Title` versus `Shared  Title` is therefore the ONE shape that C3 sees and the
 * pre-existing error rule does not, which is what lets the gate-invisibility suite state
 * `errors === 0` over a fixture that genuinely carries a collision — and the same suite pins
 * the verbatim case separately, so the choice is measured rather than hidden.
 *
 * ## Why nothing in it is linked
 *
 * No page carries a wikilink, deliberately. A broken wikilink is an `error` in the shipped
 * rules, and this fixture exists to show a run with three findings and ZERO errors. The cost
 * is that A4 has an empty population and reports `no-verificado`, which is the honest answer
 * for a corpus whose pages contain no links at all.
 *
 * ## Same pages, both backends
 *
 * A page is a FILE on one backend and a ROW on the other, so the fixture has one writer per
 * backend ({@link writeMaintenanceWiki}, {@link seedMaintenancePages}) over the same
 * {@link MAINTENANCE_PAGES} list. Two hand-written page sets would let the file case and the
 * row case describe different corpora and quietly disagree about what they pinned.
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DatabaseHandle } from "@repo/foundation";
import { createPageWriteSink } from "../../packages/wiki/src/dimensions/wiki/page-write-sink.js";

/** One page of the fixture: where it lives, and the markdown it is stored as. */
export interface MaintenancePage {
  /** Which wiki directory the page lives in. */
  readonly directory: "concepts" | "queries";
  /** Bare slug stem, no directory and no extension. */
  readonly slug: string;
  /** Full markdown, frontmatter included — the bytes a file holds and a row is built from. */
  readonly content: string;
}

/**
 * The condition fixture's pages, in the order both backends write them.
 *
 * `alpha` is the orphan AND carries the unlinked mention: it names `Beta` in prose and
 * neither links out nor receives a link. `beta` is the concept that mention names, and is an
 * orphan too. `gamma` (a concept page) and `delta` (a query page) carry the same title after
 * normalization, which is the collision C3 reports across the two directories.
 */
export const MAINTENANCE_PAGES: readonly MaintenancePage[] = [
  {
    directory: "concepts",
    slug: "alpha",
    content:
      "---\ntitle: Alpha\nsummary: Alpha carries the unlinked mention.\n---\n\n" +
      "Alpha explains a topic at length so the empty-page rule stays quiet, and it names Beta " +
      "without linking it: that mention is the missing-link condition. No wikilink leaves this " +
      "page and none arrives, which is the orphan condition.\n",
  },
  {
    directory: "concepts",
    slug: "beta",
    content:
      "---\ntitle: Beta\nsummary: Beta is named but never linked.\n---\n\n" +
      "Beta is a second concept page, written long enough for the empty-page rule, and it names " +
      "neither of the others while nothing links to it or from it.\n",
  },
  {
    directory: "concepts",
    slug: "gamma",
    content:
      "---\ntitle: Shared Title\nsummary: The concept half of the title collision.\n---\n\n" +
      "The concept half of the title collision, carrying a body long enough that the " +
      "empty-page rule stays quiet.\n",
  },
  {
    directory: "queries",
    slug: "delta",
    content:
      "---\ntitle: Shared  Title\nsummary: The query half of the title collision.\n---\n\n" +
      "The query half of the same title, written with a doubled space inside it, and long " +
      "enough to stay quiet.\n",
  },
];

/**
 * Exactly what {@link MAINTENANCE_PAGES} contributes to each axis, and to each severity.
 *
 * A CHANGE TO THE PAGE LIST MUST CHANGE THESE NUMBERS. They exist so a suite can prove the
 * fixture triggered every condition instead of assuming it: the report-only pin and the
 * gate-invisibility pin both assert against this table, so a page edited into silence fails
 * here rather than passing two suites vacuously.
 *
 * The populations are the denominators the three axes declare, derived by hand from the
 * fixture: three concept pages (`alpha`, `beta`, `gamma`) and one query page (`delta`).
 * - A6 counts concept pages examined: 3. All three are unconnected, so its count is 3.
 * - A7 counts (page, concept) candidate pairs: each of the 3 concept pages paired with each of
 *   the other 2, every one of them carrying a name of at least the declared minimum length. 6.
 *   Exactly one pair is unlinked — `alpha` names `beta` — so its count is 1.
 * - A8 counts pages whose title survives normalization, concepts and queries together: 4. Two
 *   of them share a title, so its count is 2.
 */
export const CONDITION_COUNTS = {
  /** A6 orphan concept: 3 orphans over the 3 concept pages examined. */
  orphans: { count: 3, population: 3 },
  /** A7 missing link: 1 unlinked pair over the 6 candidate pairs examined. */
  missingLinks: { count: 1, population: 6 },
  /** A8 duplicate title: 2 colliding pages over the 4 pages examined. */
  duplicateTitles: { count: 2, population: 4 },
  /** The whole run's error count: none of the three conditions is an error. */
  errors: 0,
  /** Severity totals the fixture produces: one info finding per C1 and C2 finding, two warnings. */
  info: 4,
  warnings: 2,
} as const;

/** The rules whose findings make up the maintenance findings, by the ids they report. */
export const MAINTENANCE_RULE_IDS = ["orphan-concept", "missing-link", "duplicate-title"] as const;

/**
 * Write the condition fixture as files under `root/wiki/`.
 *
 * @param root - Project root the wiki is written beneath.
 * @returns Resolves when every page is on disk.
 */
export async function writeMaintenanceWiki(root: string): Promise<void> {
  for (const page of MAINTENANCE_PAGES) {
    const directory = path.join(root, "wiki", page.directory);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, `${page.slug}.md`), page.content, "utf8");
  }
}

/**
 * Store the condition fixture as rows through the product's own write sink.
 *
 * Written through `createPageWriteSink` rather than with hand-written SQL, so a seeded row
 * cannot differ in shape from one the compile wrote — the same rule the report-only suite
 * states for its own seeding.
 *
 * @param db - Handle bound to the Stack's database.
 * @param stackId - The Stack that owns these pages.
 * @returns Resolves when every page is stored.
 */
export async function seedMaintenancePages(db: DatabaseHandle, stackId: string): Promise<void> {
  const sink = createPageWriteSink(db, stackId);
  for (const page of MAINTENANCE_PAGES) {
    await sink({ directory: page.directory, slug: page.slug, body: page.content });
  }
}
