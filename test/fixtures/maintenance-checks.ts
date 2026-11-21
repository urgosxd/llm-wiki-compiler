/**
 * @file test/fixtures/maintenance-checks.ts
 * @description The ONE wiki that carries all three maintenance conditions at once
 * (`odd/tasks/wiki-maintenance-checks.md` S2, S3, S4, S8; task T5b): an unconnected concept
 * page (C1), an unlinked mention of an existing concept (C2), and a title collision between
 * two concept pages (C3).
 *
 * ## Why the collision lives in the one page category
 *
 * `concepts` is this wiki's only page category (`odd/tasks/wiki-concepts-only.md`, S2), so the
 * collision `gamma` and `delta` carry is a collision INSIDE it. The two pages are the same
 * shape it had when it crossed the retired `concepts`/`queries` boundary: two titles that differ
 * only by an internal space, which the shipped `duplicate-concept` rule reads as one title.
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
 * The collision is written as `Shared Title` versus `Shared  Title` because the ONLY thing that
 * collapses the internal run is the feature's one shared normalizer, `normalizeForMatching`.
 * A8 compares no titles at all — it measures the `duplicate-concept` findings of the run (owner
 * ruling, L12) — and that shipped rule gained the collapse in the second commit of this unit
 * (`packages/wiki/src/linter/rules.ts`, L12/L13). So this pair is now reported by the shipped
 * rule as an `error`, A8 measures those two findings over the four pages it examined, and the
 * run carries `errors: 2`. Writing the collision verbatim instead would exercise nothing new:
 * case-and-trim collisions were already the rule's own behavior before this feature existed.
 *
 * ## Why nothing in it is linked
 *
 * No page carries a wikilink, deliberately. A broken wikilink is an `error` in the shipped
 * rules, and this fixture exists to show a maintenance run whose only error is the title
 * collision the shipped `duplicate-concept` rule reports. The cost is that A4 has an empty
 * population and reports `no-verificado`, which is the honest answer for a corpus whose pages
 * contain no links at all.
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
  /** Which wiki directory the page lives in — `concepts` is the only page category. */
  readonly directory: "concepts";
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
 * orphan too. `gamma` and `delta` are two concept pages carrying the same title after
 * normalization, which is the collision C3 reports.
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
    directory: "concepts",
    slug: "delta",
    content:
      "---\ntitle: Shared  Title\nsummary: The second half of the title collision.\n---\n\n" +
      "The second half of the same title, written with a doubled space inside it, and long " +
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
 * fixture: four concept pages (`alpha`, `beta`, `gamma`, `delta`), which is every page of this
 * wiki.
 * - A6 counts concept pages examined: 4. All four are unconnected, so its count is 4.
 * - A7 counts (page, concept) candidate pairs: each of the 4 concept pages paired with each of
 *   the other 3, every one of them carrying a name of at least the declared minimum length. 12.
 *   Exactly one pair is unlinked — `alpha` names `beta` — so its count is 1.
 * - A8 counts every page the run read, with no title filter: 4. It measures the
 *   `duplicate-concept` findings of the run, and the shipped rule reports both halves of the
 *   `Shared Title` / `Shared  Title` collision as errors, so its count is 2 — the measurements
 *   are the rule's findings, never a comparison of the axis's own.
 */
export const CONDITION_COUNTS = {
  /** A6 orphan concept: 4 orphans over the 4 concept pages examined. */
  orphans: { count: 4, population: 4 },
  /** A7 missing link: 1 unlinked pair over the 12 candidate pairs examined. */
  missingLinks: { count: 1, population: 12 },
  /** A8 duplicate title: the shipped rule's 2 findings, over the 4 pages examined. */
  duplicateTitles: { count: 2, population: 4 },
  /** The whole run's error count: the shipped `duplicate-concept` rule's two findings. */
  errors: 2,
  /** Severity totals the fixture produces: five `info` findings and no warning at all. */
  info: 5,
  warnings: 0,
} as const;

/**
 * The rule ids whose findings are the MAINTENANCE findings, by the ids they report.
 *
 * Two, not three: C3 has no rule of its own any more. Duplication reaches the report through the
 * shipped `duplicate-concept` rule, whose findings are errors and belong to that rule, not to
 * this feature (L12).
 */
export const MAINTENANCE_RULE_IDS = ["orphan-concept", "missing-link"] as const;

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
