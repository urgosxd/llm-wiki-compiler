/**
 * Repair wikilinks that name an existing page too briefly to resolve.
 *
 * Page generation writes a link using a concept's short canonical name while
 * the page it means carries a longer descriptive title — `[[Argo CD]]` against
 * a page slugged `argo-cd-image-update-ownership-model`. Extraction picks the
 * page titles and generation picks the link text, independently and in that
 * order, so nothing reconciles the two and the link stays broken even though
 * its target is sitting right there on disk.
 *
 * This pass runs once every page is written and rewrites only the link TARGET,
 * never the text around it: the example above becomes
 * `[[argo-cd-image-update-ownership-model|Argo CD]]`. The visible label is
 * retained, while code examples and frontmatter remain untouched.
 *
 * Only an unambiguous prefix match is repaired. A slug that prefixes two pages
 * is left alone rather than guessed at, and so is one that prefixes none: a link
 * to a concept the wiki genuinely lacks is a signal about what is missing, not
 * noise to be hidden.
 */

import path from "path";
import { readdir } from "node:fs/promises";
import { parseFrontmatter, slugify } from "../utils/markdown.js";
import { readConfinedWikiPage, warnDroppedWikiReadIfPresent } from "./confined-wiki-read.js";
import { isLiteralMarkdown } from "./link-repair-code.js";
import { listLinkResolvablePendingSlugs } from "./candidate-read.js";
import { applyCompilePageWritesLocked } from "./compile-write.js";
import type { CompilePageNamespace, CompilePageWrite } from "./compile-write.js";
import type { PageContentSource, PageScanSource } from "../dimensions/wiki/page-scan-source.js";
import {
  pageStoreOptions,
  type PageBatchTransaction,
  type PageRemover,
  type PageSink,
  type PageTopologyEmitter,
} from "../trust/page-apply.js";
import { CONCEPTS_DIR } from "../utils/constants.js";
import * as output from "../utils/output.js";

/** `[[target]]` and `[[target|alias]]`, capturing everything between brackets. */
const WIKILINK_PATTERN = /\[\[([^\]]+)\]\]/g;

/** Separator joining slug words, and therefore the prefix boundary. */
const SLUG_SEPARATOR = "-";

/**
 * Shortest link slug considered for repair. Below this a slug prefixes pages it
 * has nothing to do with — `[[a]]` would claim `a-b-c` — and the uniqueness
 * check cannot tell that apart from a real abbreviation.
 */
const MIN_REPAIRABLE_SLUG_LENGTH = 3;

/**
 * Candidate slugs an exact-modulo-morphology match would accept, or null.
 *
 * Extraction names a concept in the singular while its page title often lands in
 * the plural (or vice versa), so `[[graph]]` misses `graphs` and `[[weighted-graph]]`
 * misses `weighted-graphs`. Both name the same thing, and the link sits broken
 * pointing at a page that is right there.
 *
 * Only the LAST word is inflected: `graph-theory` and `graphs-theory` are not the
 * same concept, but `weighted-graph`/`weighted-graphs` are.
 */
function morphologyVariants(targetSlug: string): string[] {
  const separatorIndex = targetSlug.lastIndexOf(SLUG_SEPARATOR);
  const head = separatorIndex === -1 ? "" : targetSlug.slice(0, separatorIndex + 1);
  const lastWord = separatorIndex === -1 ? targetSlug : targetSlug.slice(separatorIndex + 1);
  if (lastWord.length < MIN_REPAIRABLE_SLUG_LENGTH) return [];
  return singularForms(head, lastWord).concat(pluralForms(head, lastWord));
}

/**
 * Plural -> singular candidates for one word, in decreasing specificity.
 *
 * Both directions are needed: which one the link uses depends on how the extractor
 * phrased it, so a rule that only stripped an `s` would miss `studies` -> `study`.
 *
 * @param head - Everything up to and including the last separator.
 * @param lastWord - The final word of the slug.
 * @returns Candidate singular slugs; possibly empty.
 */
function singularForms(head: string, lastWord: string): string[] {
  const forms: string[] = [];
  if (lastWord.endsWith("ies") && lastWord.length > 4) forms.push(head + lastWord.slice(0, -3) + "y");
  if (lastWord.endsWith("es") && lastWord.length > 3) forms.push(head + lastWord.slice(0, -2));
  // `ss` is not a plural marker, so `class` must not become `clas`.
  if (lastWord.endsWith("s") && !lastWord.endsWith("ss")) forms.push(head + lastWord.slice(0, -1));
  return forms;
}

/**
 * Singular -> plural candidates for one word.
 *
 * Empty when the word already reads as a plural: the singular forms in
 * {@link singularForms} are then the only candidates, and adding `-s` to `graphs`
 * would propose `graphss`.
 *
 * @param head - Everything up to and including the last separator.
 * @param lastWord - The final word of the slug.
 * @returns Candidate plural slugs; possibly empty.
 */
function pluralForms(head: string, lastWord: string): string[] {
  if (lastWord.endsWith("s") && !lastWord.endsWith("ss")) return [];
  return [head + lastWord + "s", head + lastWord + "es"];
}

/**
 * Resolve a broken link slug to the single page it identifies, or null.
 *
 * Tried in order of certainty: an exact match, then a unique prefix (the original
 * rule), then a unique singular/plural variant. Null when a step finds none or
 * more than one -- an ambiguous target is still left alone rather than guessed at,
 * because a wrong link is worse than a visibly missing one.
 */
function resolveUniquePrefix(targetSlug: string, slugs: string[]): string | null {
  if (targetSlug.length < MIN_REPAIRABLE_SLUG_LENGTH) return null;
  const existing = new Set(slugs);
  // Morphology BEFORE prefix. `[[graph]]` beside both `graphs` and `graph-theory`
  // is far more likely to mean the plural of itself than a longer unrelated page:
  // inflection is a naming difference, while a prefix match is a truncation, and
  // truncations are what produce wrong links. Both still require exactly ONE
  // candidate, so an ambiguous inflection falls through to the prefix rule rather
  // than being guessed at.
  const inflected = uniqueInflection(targetSlug, existing);
  if (inflected.slug !== null) return inflected.slug;
  if (inflected.status === "ambiguous") return null;
  const prefixed = uniquePrefixMatch(targetSlug, slugs);
  if (prefixed.slug !== null) return prefixed.slug;
  if (prefixed.status === "ambiguous") return null;
  return exactWithoutExtension(targetSlug, existing);
}

/** Outcome of one repair rule: a single answer, ambiguity, or no candidate. */
type RepairAnswer =
  | { readonly status: "found"; readonly slug: string }
  | { readonly status: "ambiguous"; readonly slug: null }
  | { readonly status: "none"; readonly slug: null };

/**
 * The ONE inflection of this slug that exists, or nothing.
 *
 * Ambiguity is not resolved here: two existing inflections means the link names
 * something the corpus cannot decide, and a wrong link is worse than a visibly
 * missing one.
 *
 * @param targetSlug - The broken slug.
 * @param existing - Every slug the corpus has.
 * @returns The single match, an ambiguity, or no candidate.
 */
function uniqueInflection(targetSlug: string, existing: ReadonlySet<string>): RepairAnswer {
  const inflected = morphologyVariants(targetSlug).filter((variant) => existing.has(variant));
  if (inflected.length === 1) return { status: "found", slug: inflected[0]! };
  if (inflected.length > 1) return { status: "ambiguous", slug: null };
  return { status: "none", slug: null };
}

/**
 * The ONE page whose slug extends this one with a separator, or nothing.
 *
 * @param targetSlug - The broken slug.
 * @param slugs - Every slug the corpus has.
 * @returns The single match, an ambiguity, or no candidate.
 */
function uniquePrefixMatch(targetSlug: string, slugs: readonly string[]): RepairAnswer {
  const prefix = targetSlug + SLUG_SEPARATOR;
  let match: string | null = null;
  for (const slug of slugs) {
    if (!slug.startsWith(prefix)) continue;
    if (match) return { status: "ambiguous", slug: null };
    match = slug;
  }
  return match === null ? { status: "none", slug: null } : { status: "found", slug: match };
}

/**
 * Recover a slug from which `slugify` already stripped the `.md` extension.
 *
 * A link written as `[[algorithms.md]]` slugifies to `algorithmsmd`: `slugify` drops
 * the dot and joins the words, because a dot is not a separator it knows about. So a
 * trailing `md` is split back off and the exact lookup is retried.
 *
 * @param targetSlug - The broken slug.
 * @param existing - Every slug the corpus has.
 * @returns The extension-free slug when it exists, else null.
 */
function exactWithoutExtension(targetSlug: string, existing: ReadonlySet<string>): string | null {
  if (!targetSlug.endsWith("md") || targetSlug.length <= MIN_REPAIRABLE_SLUG_LENGTH + 2) return null;
  const withoutExtension = targetSlug.slice(0, -2);
  return existing.has(withoutExtension) ? withoutExtension : null;
}

/** Reuse the production retained-only prefix rule, including pending ambiguity. */
export function createRepairResolver(slugs: string[], pending: Set<string>): (target: string) => string | null {
  const existing = new Set(slugs);
  const possible = [...slugs, ...[...pending].filter(slug => !existing.has(slug))];
  // Exact pending targets must not be redirected to a different retained page.
  return (writtenTarget: string): string | null => {
    const targetSlug = slugify(writtenTarget);
    // An EXISTING slug is the page this link names -- return it so the caller can
    // normalise a title-shaped target (`[[Some Concept]]`) to its slug. Returning
    // null here would mean "nothing to do", which is only true when the link is
    // already written as that slug.
    if (existing.has(targetSlug)) return targetSlug;
    if (pending.has(targetSlug)) return null;
    const match = resolveUniquePrefix(targetSlug, possible);
    return match && existing.has(match) ? match : null;
  };
}

/** Split `target|alias` into its parts, preserving an alias that contains a pipe. */
function splitWikilink(inner: string): { target: string; alias: string } {
  const [rawTarget, ...aliasParts] = inner.split("|");
  const target = rawTarget.trim();
  const alias = aliasParts.length > 0 ? aliasParts.join("|").trim() : target;
  return { target, alias };
}

/**
 * Normalise every wikilink that names a page to ONE form: `[[slug|label]]`.
 *
 * A wiki may not have two ways to spell a link. Generation writes concept TITLES
 * (`[[Betweenness Centrality]]`) while pages are stored under SLUGS
 * (`betweenness-centrality`), and a reader tolerates that inconsistency only by
 * guessing -- matching case-insensitively, folding spaces to hyphens, hoping no
 * two titles collide once folded. Every one of those guesses is a way for a link
 * to be silently wrong.
 *
 * So the CANONICAL form is the slug, always, with the original words kept as the
 * alias: `[[betweenness-centrality|Betweenness Centrality]]`. The page reads the
 * same, the target is exact, and nothing downstream has to reconstruct which page
 * a link meant. A link is left alone only when it already IS its own slug.
 *
 * @param body - Page markdown with the frontmatter already stripped.
 * @param identify - Maps a written target to the ONE page it names, or null.
 * @returns The rewritten body and how many links changed.
 */
function repairBody(
  body: string,
  identify: (writtenTarget: string) => string | null,
): { body: string; repaired: number } {
  let repaired = 0;
  const literal = isLiteralMarkdown(body);
  const next = body.replace(WIKILINK_PATTERN, (match, inner: string, offset: number) => {
    if (literal(offset)) return match;
    const { target, alias } = splitWikilink(inner);
    const slug = identify(target);
    if (!slug) return match;
    // Compare the RESULT, not the inputs. A link already written as
    // `[[slug|Original Title]]` re-derives to exactly the same bytes, and counting
    // that as a repair would make every pass rewrite every page -- re-embedding the
    // whole wiki each compile for output identical to what was already there.
    const canonical = `[[${slug}|${alias}]]`;
    if (canonical === match) return match;
    repaired += 1;
    return canonical;
  });
  return { body: next, repaired };
}

/**
 * The pages a repair pass rewrites, keyed by the identity its writes need.
 *
 * `namespace` and `slug` are carried alongside the text because a row has no path:
 * deriving a namespace by splitting a path only works on the file branch, and doing
 * it there and something else here is how the two backends drift apart.
 */
interface RepairPage {
  namespace: CompilePageNamespace;
  slug: string;
  content: string;
}

/** Read only pages whose opened bytes remain within their expected directory. */
async function collectRepairPages(
  root: string,
  source: PageContentSource | undefined,
  scan: PageScanSource | undefined,
): Promise<RepairPage[]> {
  if (source !== undefined && scan !== undefined) {
    return await collectRepairPagesFromRows(source, scan);
  }
  return await collectRepairPagesFromDisk(root);
}

/**
 * Collect the pages a repair pass must consider from a row corpus.
 *
 * The scan supplies the identities and the content source supplies each body, which
 * is the same split the disk branch performs by listing a directory and reading each
 * entry.
 *
 * @param source - Per-page reader for the Stack.
 * @param scan - Listing source for the Stack.
 * @returns Every page with a body that could be read.
 */
async function collectRepairPagesFromRows(
  source: PageContentSource,
  scan: PageScanSource,
): Promise<RepairPage[]> {
  const pages: RepairPage[] = [];
  for (const scanned of await scan.scan("concepts")) {
    const content = await source.read("concepts", scanned.slug);
    // A listing entry whose body cannot be read is skipped rather than repaired
    // against empty text, which would rewrite a page into nothing.
    if (content === undefined) continue;
    pages.push({ namespace: "concepts", slug: scanned.slug, content });
  }
  return pages;
}

/**
 * Collect the pages a repair pass must consider from `wiki/` on disk.
 *
 * @param root - Absolute project root the reads are confined under.
 * @returns Every page whose opened bytes stay inside its expected directory.
 */
async function collectRepairPagesFromDisk(root: string): Promise<RepairPage[]> {
  const pages: RepairPage[] = [];
  const files = await readdir(path.join(root, CONCEPTS_DIR)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const file of files.filter(file => file.endsWith(".md"))) {
    const filePath = path.join(root, CONCEPTS_DIR, file);
    const result = await readConfinedWikiPage(root, CONCEPTS_DIR, file.slice(0, -3));
    if ("dropped" in result) {
      await warnDroppedWikiReadIfPresent(filePath, path.join(CONCEPTS_DIR, file), result.dropped);
      continue;
    }
    pages.push({ namespace: "concepts", slug: file.slice(0, -3), content: result.content });
  }
  return pages;
}

/**
 * COMPUTE the repair rewrites for every page in the project.
 *
 * Scans all pages rather than only changed ones: a link broken today becomes
 * repairable the moment a later compile creates the page it names, and that
 * page's arrival never touches the file holding the link. The pass reads files
 * and calls no model, so the cost is the same order as a lint run.
 *
 * @param root - Absolute project root the reads and writes are confined under.
 * @param env - Environment naming the Stack the pending candidates are read from.
 * @param source - Row-backed page reader, or undefined to read `wiki/`.
 * @param scan - Row-backed listing, or undefined to list `wiki/`.
 * @returns One write per page whose body actually changed.
 */
export async function repairLinks(
  root: string,
  env: NodeJS.ProcessEnv,
  source?: PageContentSource,
  scan?: PageScanSource,
): Promise<CompilePageWrite[]> {
  const { rewrites } = await computeRepairs(root, env, source, scan);
  return rewrites.map((rewrite) => rewrite.write);
}

/** One repair this pass computed: the write, and the two bodies behind it. */
interface RepairRewrite {
  readonly write: CompilePageWrite;
  /** The body as the pass found it, frontmatter stripped. */
  readonly before: string;
  /** The body the pass is writing, frontmatter stripped. */
  readonly after: string;
}

/** Everything one repair pass computed: what to write, and the corpus it read. */
interface RepairRun {
  readonly rewrites: readonly RepairRewrite[];
}

/**
 * COMPUTE the repairs for every page, keeping the two bodies each one changed.
 *
 * The bodies are kept because this pass runs AFTER the resolution seam, so nothing has resolved its
 * pages for the topology port: the emitter derives what a repair established from the before and
 * after bodies themselves (`PageTopologyRewrite`), never from a number this stage counted. A
 * repaired link named no page before the rewrite and names this page after it, so a repair can only
 * ADD an edge — but that is a consequence of the rule, stated once in the emitter, rather than an
 * assumption this pass asserts on the emitter's behalf.
 *
 * THE MEMBERSHIP IS NOT KEPT HERE, and that is deliberate: this pass reads the page SCAN, which
 * keeps orphaned rows for its other consumers, so a set derived from it is a different set from the
 * resolver's index. The port derives the membership itself (`index-membership.ts`), from the same
 * rows the index is built from, so a repair naming an orphaned page states nothing.
 *
 * @param root - Absolute project root the reads and writes are confined under.
 * @param env - Environment naming the Stack the pending candidates are read from.
 * @param source - Row-backed page reader, or undefined to read `wiki/`.
 * @param scan - Row-backed listing, or undefined to list `wiki/`.
 * @returns The rewrites, and the slugs of the pages the pass read.
 */
async function computeRepairs(
  root: string,
  env: NodeJS.ProcessEnv,
  source?: PageContentSource,
  scan?: PageScanSource,
): Promise<RepairRun> {
  const pages = await collectRepairPages(root, source, scan);
  if (pages.length === 0) return { rewrites: [] };

  const slugs = pages.map((page) => page.slug.toLowerCase());
  const pending = await listLinkResolvablePendingSlugs(root, env);
  const resolve = createRepairResolver(slugs, pending);

  const rewrites: RepairRewrite[] = [];
  let repairedLinks = 0;
  for (const page of pages) {
    const { body } = parseFrontmatter(page.content);
    const result = repairBody(body, resolve);
    if (result.repaired === 0) continue;
    repairedLinks += result.repaired;
    rewrites.push({
      before: body,
      after: result.body,
      write: {
        namespace: page.namespace,
        slug: page.slug,
        body: page.content.replace(body, () => result.body),
      },
    });
  }

  if (repairedLinks > 0) {
    output.status(
      "🔗",
      output.dim(`Repaired ${repairedLinks} wikilink(s) in ${rewrites.length} page(s)`),
    );
  }
  return { rewrites };
}

/**
 * COMPUTE the repairs and APPLY them in one step — the single seam callers
 * should use, so the "{@link repairLinks} returns writes you MUST apply"
 * contract cannot be forgotten.
 *
 * PRECONDITION: the caller MUST already hold the project lock. This routes
 * through the LOCK-FREE {@link applyCompilePageWritesLocked}, matching how
 * interlink resolution is applied from the same place in the pipeline.
 *
 * ## Where this stage's topology facts ride, and why AFTER the batch
 *
 * A repaired page is one NO stage of the run handed the resolver — this pass runs after that seam
 * — so its edges were previously stated by the NEXT run's backstop, or by nothing at all. With a
 * {@link PageTopologyEmitter} supplied, this call opens the run's batch transaction itself (there
 * is none ambient here: resolution closed its own), applies the writes inside it, and states each
 * rewritten page's facts from the two bodies the repair changed.
 *
 * THE FACTS ARE STATED AFTER THE WRITES, and the reason is truth rather than ordering taste. A
 * page the trust floor SKIPS is never written, so a fact stated before the batch would claim an
 * edge no body holds; stating afterwards lets a skipped page state nothing, in the same
 * transaction, with the same all-or-nothing guarantee. `resolveAndApplyLinks` states before its
 * writes because the resolver's facts are about a verdict it already has; this stage's are about
 * the bytes it just stored.
 *
 * THE PROJECTION IS MATERIALIZED LAST, IN THAT SAME BATCH. This stage is one of the compile's fact
 * sources (`finalizeWiki` calls it after resolution), so the derived tables have to follow ITS facts
 * too: without this call a compile that repaired an edge left the log holding it and
 * `wiki.page_links` without it, and a viewer that booted afterwards served the graph missing exactly
 * that edge, because the snapshot freezes at boot. The port is the row owner's, so the seam still
 * never learns what a database is, and the rebuild folds the log ON THIS TRANSACTION, so the facts
 * above are visible to it whether they are committed or pending.
 *
 * NO CONDITION IS TESTED HERE. The rebuild is delete-then-insert from the log, which makes it
 * idempotent, and rebuilding on every pass is what lets a stale projection heal — a guard would skip
 * exactly the Stack this call exists to repair.
 *
 * @param root - Absolute project root the writes are confined under.
 * @param env - Environment naming the Stack the pending candidates are read from.
 * @param source - Row-backed page reader, or undefined to read `wiki/`.
 * @param scan - Row-backed listing, or undefined to list `wiki/`.
 * @param sink - Row writer, or undefined to write files.
 * @param remover - Row remover, or undefined to delete files.
 * @param transaction - Open batch the writes join, when the caller has one.
 * @param topology - The topology port, or undefined when this run emits no shadow facts.
 */
export async function repairAndApplyLinks(
  root: string,
  env: NodeJS.ProcessEnv,
  source?: PageContentSource,
  scan?: PageScanSource,
  sink?: PageSink,
  remover?: PageRemover,
  transaction?: PageBatchTransaction,
  topology?: PageTopologyEmitter,
): Promise<void> {
  const run = await computeRepairs(root, env, source, scan);
  const writes = run.rewrites.map((rewrite) => rewrite.write);
  if (topology === undefined || transaction === undefined) {
    await applyCompilePageWritesLocked(root, writes, pageStoreOptions(sink, remover, transaction));
    return;
  }
  await transaction(async () => {
    // The batch is ambient now, so the sink joins it and the facts do too. Passing the transaction
    // again would open a SECOND one, which is the split this feature forbids.
    const { skipped } = await applyCompilePageWritesLocked(root, writes, pageStoreOptions(sink, remover));
    // ONE line of work, not one per page of the corpus: a repair pass that changed nothing states
    // nothing, because there is no rewrite to state it from.
    await stateRepairs(run, new Set(skipped.map((item) => item.item.slug)), topology);
    // Derived from the facts above, so it follows them and stays inside this unit of work: the log
    // and the tables this Stack serves commit or roll back together, with no window between them.
    await topology.materialize();
  });
}

/**
 * State what each COMMITTED repair established, one fact decision per rewritten page.
 *
 * @param run - The repairs this pass computed.
 * @param skipped - The slugs the trust floor refused, which state nothing because nothing was written.
 * @param topology - The topology port.
 */
async function stateRepairs(
  run: RepairRun,
  skipped: ReadonlySet<string>,
  topology: PageTopologyEmitter,
): Promise<void> {
  for (const rewrite of run.rewrites) {
    if (skipped.has(rewrite.write.slug)) continue;
    await topology({
      slug: rewrite.write.slug,
      created: false,
      rewrite: { before: rewrite.before, after: rewrite.after },
    });
  }
}
