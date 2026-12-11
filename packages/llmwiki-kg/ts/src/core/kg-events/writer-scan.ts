/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/writer-scan.ts
 * @description The population two suites measure: which files in this package write
 * `ontology_entities` / `ontology_relationships`, and the TEMPLATE BODY of each write statement.
 *
 * ## Why this is a module and not a helper inside one suite
 *
 * Two questions are asked of the same source tree and must never disagree about it: S13's "which
 * files write these tables at all" (`verdict-writers.test.ts`) and S20a's "is every one of them in
 * the inventory" (`writer-inventory.test.ts`). A second transcription of "what counts as a write"
 * would be a second definition, and the two would drift exactly like two copies of a merge rule:
 * one suite would keep measuring five writers while the other already saw six. So the scan is
 * written once, here, and both suites import it.
 *
 * ## What it is not
 *
 * It reads the tree and writes nothing: no file here touches the graph, which is why the module
 * appears in the scanned population and never in the writer set it produces. Nothing about it is
 * time- or environment-dependent, so two runs agree.
 *
 * ## Why the statement body is cut at the closing backtick
 *
 * The suites assert about COLUMNS ("does this statement name `ontology_verdict`"), and a column test
 * that read to the end of the file would match a neighbouring statement's columns. The body ends at
 * the template's closing backtick, and the 400-character fallback only fires for a statement whose
 * template is unterminated — which is a parse the reader should see rather than a silent over-read.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** This package's source root: the population every scan walks. */
const SRC_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The same root, published for a suite that has to open one file of it by name. */
export const KG_SRC_ROOT_DIR = SRC_ROOT;

/**
 * A write statement over ANY of the four graph tables, whatever its line breaks.
 *
 * The attribution tables are in the pattern because leaving them out made the census narrower than the
 * claim it supports: `writer-scan.ts` named `ontology_(entities|relationships)` only, so a file that
 * wrote `entity_source_documents` / `relationship_source_documents` and nothing else was invisible to
 * the scan that proves there is ONE writer (`S13`), and such a file existed (`L49`: `core/graph-support.ts`
 * still held attribution inserts with no production caller). `(c)` deleted those statements AND widened
 * this pattern in the same change, so "one writer" is now measured over the four tables the flip owns
 * instead of over two of them.
 */
const WRITE =
  /(insert|update|delete)[ \t\n]+(into[ \t\n]+|from[ \t\n]+)?(ontology_(entities|relationships)|(entity|relationship)_source_documents)/g;

/** How much of a statement an unterminated template is allowed to swallow. */
const FALLBACK_LENGTH = 400;

/** Every `.ts` file under the source root, as this package's own relative paths. */
export function sourceFiles(): readonly string[] {
  const walk = (dir: string): readonly string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return walk(full);
      return entry.name.endsWith(".ts") ? [relative(SRC_ROOT, full).split(sep).join("/")] : [];
    });
  return walk(SRC_ROOT);
}

/**
 * The population a claim about PRODUCTION is made over: no suite, no `testing/` helper, no harness.
 *
 * The three exclusions are the three measured kinds of test support in this package; the harness
 * half is pinned against a concrete list by `verdict-writers.test.ts`, so the suffix rule cannot
 * become a hole.
 *
 * @returns The relative paths, in the walk's order.
 */
export function productionFiles(): readonly string[] {
  return sourceFiles().filter((file) => {
    if (file.endsWith(".test.ts")) return false;
    if (file.split("/").includes("testing")) return false;
    return !file.endsWith("-harness.ts");
  });
}

/**
 * The TEMPLATE BODIES of every write statement a file holds: from the keyword to its backtick.
 *
 * @param file - A path as {@link sourceFiles} spells it.
 * @returns One body per statement, in source order.
 */
export function writeStatements(file: string): readonly string[] {
  const text = readFileSync(join(SRC_ROOT, file), "utf8");
  return [...text.matchAll(WRITE)].map((match) => {
    const start = match.index;
    const end = text.indexOf("`", start);
    return text.slice(start, end === -1 ? start + FALLBACK_LENGTH : end);
  });
}

/**
 * The PRODUCTION files that write either table, sorted.
 *
 * Sorted because the inventory's rows are compared to this list positionally: a directory walk's
 * order is a filesystem accident, and a comparison that depended on it would pass here and fail on
 * another machine for a reason that has nothing to do with the mapping.
 *
 * @returns The relative paths of the writers.
 */
export function productionWriters(): readonly string[] {
  return productionFiles()
    .filter((file) => writeStatements(file).length > 0)
    .sort();
}
