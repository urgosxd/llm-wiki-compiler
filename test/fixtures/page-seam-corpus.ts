/**
 * @file test/fixtures/page-seam-corpus.ts
 * @description ONE page corpus materialized on BOTH page-content backends.
 *
 * ## Why this is shared rather than copied per suite
 *
 * Two suites need exactly this: one corpus written twice — real `.md` files under a temp
 * root, and `wiki.pages` rows written through the production sink — so that a consumer's
 * answer can be compared ACROSS the two backends on identical content. A second copy of the
 * materializer is how two suites stop comparing the same corpus: the copy that drifts is the
 * one that still passes, and nobody sees the difference because each suite only checks its
 * own. `pnpm run fallow:ci` refused exactly that copy, which is why the helpers live here and
 * both suites import them.
 *
 * ## Why the row body is built with the product's own builder
 *
 * {@link fixtureMarkdown} uses `buildFrontmatter`, the function the file writer and the row
 * sink's parser both agree on, and it appends the same trailing newline `writePage` does — so
 * the two backends receive BYTE-IDENTICAL pages. A hand-rolled `---` block could describe a
 * page the compiler never produces, and a materializer that wrote different bytes per backend
 * would manufacture the very difference a parity suite exists to detect.
 *
 * The corpus CONTENT stays in each suite: an alias page here, an unreadable page there. Only
 * the writing is shared.
 */

import { mkdir } from "node:fs/promises";
import path from "node:path";
import { buildFrontmatter } from "../../packages/wiki/src/utils/markdown.js";
import { createPageWriteSink } from "../../packages/wiki/src/dimensions/wiki/page-write-sink.js";
import type { PageDirectory } from "../../packages/wiki/src/pages/list.js";
import type { KgPostgresHarness } from "./kg-postgres.js";
import { writePage } from "./write-page.js";

/** One page as both backends must carry it: identity, text, and the declared frontmatter. */
export interface FixturePage {
  readonly pageDirectory: PageDirectory;
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  readonly aliases?: readonly string[];
}

/**
 * The frontmatter a fixture page declares, as both writers must receive it.
 *
 * @param page - The page whose declared fields to project.
 * @returns The frontmatter object, with `aliases` omitted when the page declares none.
 */
export function fixtureFields(page: FixturePage): Record<string, unknown> {
  const aliases = page.aliases === undefined ? {} : { aliases: [...page.aliases] };
  return { title: page.title, summary: page.summary, ...aliases };
}

/**
 * The page as a compile writes it: frontmatter from the product's builder, then the body.
 *
 * BYTE-IDENTICAL to what {@link writeFileCorpus} puts on disk, trailing newline included.
 *
 * @param page - The page to render.
 * @returns Full page markdown, frontmatter block included.
 */
export function fixtureMarkdown(page: FixturePage): string {
  return `${buildFrontmatter(fixtureFields(page))}\n\n${page.body}\n`;
}

/**
 * Materialize a corpus as real `.md` files under one root's compiled wiki directories.
 *
 * @param root - Project root that receives `wiki/<page_directory>/<slug>.md`.
 * @param pages - The pages to write.
 */
export async function writeFileCorpus(
  root: string,
  pages: readonly FixturePage[],
): Promise<void> {
  for (const page of pages) {
    const dir = path.join(root, "wiki", page.pageDirectory);
    await mkdir(dir, { recursive: true });
    await writePage(dir, page.slug, fixtureFields(page), page.body);
  }
}

/**
 * Materialize the SAME corpus as `wiki.pages` rows through the production write sink.
 *
 * The sink is what a compile uses, so a seeded row cannot differ in shape from a row the
 * product wrote — and the suite's root keeps no `wiki/` of its own, which is what makes a
 * silent fallback to disk observable instead of invisible.
 *
 * @param harness - The Stack that owns the pages, and its database handle.
 * @param pages - The pages to write.
 */
export async function writeRowCorpus(
  harness: KgPostgresHarness,
  pages: readonly FixturePage[],
): Promise<void> {
  const write = createPageWriteSink(harness.db, harness.stackId);
  for (const page of pages) {
    await write({ directory: page.pageDirectory, slug: page.slug, body: fixtureMarkdown(page) });
  }
}
