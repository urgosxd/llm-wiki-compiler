/**
 * Interlink resolution for wiki pages.
 *
 * Rule-based (not LLM-based) pass that scans wiki pages for concept title
 * mentions and wraps them in [[slug|Title]] wikilinks. The piped alias form
 * keeps Obsidian link resolution stable when a page's filename (slug) differs
 * from its display title.
 *
 * Complexity: O(changed * total) per incremental compile.
 * Full recompile degrades to O(total^2).
 *
 * THIS IS WHERE THE ONE FINAL LINK GATE RUNS. Links reach a page body through two
 * channels — the model types them inline, and {@link resolveLinks} wraps plain-text
 * mentions of real page titles — so the only place both are already in the body is
 * the link phase, immediately before `finalizeWiki` writes it. Every body this
 * module would write therefore passes {@link validateContextualLinks} first, which
 * is what makes the model's links and the resolver's links subject to ONE decision
 * table, ONE per-page budget and ONE set of counters. It also fixes what a gate at
 * generation time could not: the run's own pages are written before this phase, so
 * a link to a page the same run is creating resolves instead of being demoted as a
 * missing target.
 */

import { readdir } from "fs/promises";
import path from "path";
import { existsSync } from "fs";
import { parseFrontmatter } from "../utils/markdown.js";
import { readWikiPageContentOrWarn } from "./confined-wiki-read.js";
import { CONCEPTS_DIR } from "../utils/constants.js";
import {
  knownLinkPageSet,
  linkIndexFor,
  listLinkPageSet,
  reportContextualLinkCounts,
  uniqueTitleMap,
  validateContextualLinks,
} from "./link-anchoring.js";
import {
  pageStoreOptions,
  type PageBatchTransaction,
  type PageRemover,
  type PageSink,
  type PageTopologyEmitter,
  type PageTopologyIndexEntry,
} from "../trust/page-apply.js";
import { applyCompilePageWritesLocked } from "./compile-write.js";
import type { CompilePageNamespace, CompilePageWrite } from "./compile-write.js";
import { createRepairResolver } from "./link-repair.js";
import { listLinkResolvablePendingSlugs } from "./candidate-read.js";
import { applyCuratedOverlay } from "./curated-links-apply.js";
import type { CuratedLinkStorePort } from "./curated-links.js";
import type { ContextualLinkCounts, KnownPageIdentity, LinkPageSet } from "./link-anchoring.js";
import type { PageContentSource } from "../dimensions/wiki/page-scan-source.js";
import { isIndexMember } from "./index-membership.js";
import * as output from "../utils/output.js";

/**
 * Where link resolution reads page bodies from.
 *
 * Resolution is READ-MODIFY-WRITE inside the compile: it needs each page's current
 * text to decide whether a title mention should become a wikilink, and it needs the
 * same text back to rewrite it. When pages are rows that text never touches disk, so
 * the source supplies BOTH the identity and the bytes -- splitting them would let the
 * index come from rows while the rewrite read a file.
 */
export interface ResolverPageSource {
  /**
   * Every concept page with the text needed to rewrite it.
   *
   * @returns Each page's slug, title, full markdown (frontmatter included) and body.
   */
  listConcepts(): Promise<ResolverPage[]>;
}

/** One page as resolution sees it. */
export interface ResolverPage {
  /** Bare slug stem. */
  slug: string;
  /** Frontmatter title, used to find mentions. */
  title: string;
  /** Full markdown, frontmatter included -- the text that gets rewritten. */
  content: string;
  /** The body within `content`, so a rewrite replaces only the prose. */
  body: string;
  /**
   * Other names the page declares for itself, when the backend reports them.
   *
   * Optional rather than required so a source that cannot report aliases keeps
   * working; the link gate then anchors on titles only for those pages.
   */
  aliases?: readonly string[];
}

/**
 * What the final link gate judges against, and where its verdicts are collected.
 *
 * Grouped into one optional parameter so adding the gate did not add a fourth
 * positional argument a caller could transpose with another.
 */
export interface LinkGateOptions {
  /**
   * Row-backed page reader, when this run's corpus lives in rows.
   *
   * Supplied by the compile path so the gate sees every page of every namespace.
   * When it is absent the gate lists whatever backend the run itself reads:
   * `wiki/` for a file-backed run, and the pages this phase already enumerated for a
   * row-backed one. See {@link linkPageSetFor}.
   */
  pageContent?: PageContentSource;
  /** Collector for the run's aggregate counts, so one line can summarize them. */
  sink?: LinkGateSink;
}

/** How a run collects the link gate's per-page verdicts for its aggregate line. */
export interface LinkGateSink {
  /**
   * Record what the gate decided for one page.
   *
   * @param counts - What that page kept, and how many links each rule refused.
   */
  record: (counts: ContextualLinkCounts) => void;
}

/**
 * The final link gate's options, built in ONE place.
 *
 * WHY A SHARED CONSTRUCTION. Two callers assembling their own options is two
 * answers for the same link: `review approve` used to pass NO options, so its links
 * were judged against the pages the resolver had already enumerated -- the CONCEPT
 * namespace -- while a compile judged the same link against the run's whole corpus.
 * The wider page set is not a preference;
 * it is what "the target exists" means for this wiki, so every caller asks for it the
 * same way.
 *
 * `pageContent` is the seam the caller's pages were written through, so the page set
 * the gate reads cannot disagree with the corpus the caller just wrote. A caller with
 * no seam (a file-backed project) omits it and gets the gate's own fallback, which
 * lists `wiki/` in both namespaces -- see `linkPageSetFor`.
 *
 * @param pageContent - The caller's page-content seam, when its corpus lives in rows.
 * @param sink - Collector for the caller's aggregate counts, when it keeps totals.
 * @returns The options for {@link resolveLinks} / {@link resolveAndApplyLinks}.
 */
export function linkGateOptions(
  pageContent: PageContentSource | undefined,
  sink?: LinkGateSink,
): LinkGateOptions {
  return sink === undefined ? { pageContent } : { pageContent, sink };
}

interface PageInfo {
  /** Project root, carried so per-page writes stay confined to `wiki/concepts`. */
  root: string;
  slug: string;
  title: string;
  /**
   * Other names the page declares, so the link gate can accept them as anchors.
   *
   * Carried on the index entry rather than re-read at gate time: the gate judges a
   * body against the SAME text the index was built from, and a second read could
   * disagree with it.
   */
  aliases: readonly string[];
  filePath: string;
  /**
   * The body this page had BEFORE the curated-link overlay, when the overlay changed it.
   *
   * Only set on that path, and only for one reason: `collectFinalBodies` and
   * `rewritePage` decide whether to write by comparing their result with the body the
   * pass started from. After the overlay, `body` is the restored text, so without this
   * baseline a restored link would look like "nothing changed" and never be written on
   * the paths where the overlay is the only channel that restored it.
   */
  originalBody?: string;
  /**
   * The page's markdown as the index saw it.
   *
   * Carried rather than re-read: the row-backed source has no file to read back, and
   * a second read of the disk-backed path could pick up a version the title index
   * never saw -- rewriting a page against a body that does not match its own title.
   */
  content: string;
  /** The body within `content`. */
  body: string;
}

/**
 * Build an index of all wiki page titles from the concepts directory. Each page
 * is read through the confined helper, so a symlinked entry whose target escapes
 * `wiki/concepts` is dropped (warned, skipped) and never enters the title index
 * (so its bytes can never be re-emitted into a rewritten page).
 */
async function buildTitleIndex(
  root: string,
  source?: ResolverPageSource,
): Promise<PageInfo[]> {
  if (source !== undefined) return indexFromSource(root, await source.listConcepts());
  const conceptsDir = path.join(root, CONCEPTS_DIR);
  if (!existsSync(conceptsDir)) return [];

  const files = await readdir(conceptsDir);
  const pages: PageInfo[] = [];

  for (const file of files) {
    if (!file.endsWith(".md")) continue;

    const slug = file.replace(/\.md$/, "");
    const content = await readWikiPageContentOrWarn(root, CONCEPTS_DIR, slug);
    if (!content) continue;
    const { meta, body } = parseFrontmatter(content);

    if (meta.title && typeof meta.title === "string" && !meta.orphaned) {
      pages.push({
        root,
        slug,
        title: meta.title,
        aliases: aliasList(meta.aliases),
        filePath: path.join(conceptsDir, file),
        content,
        body,
      });
    }
  }

  return pages;
}

/** Reduce a frontmatter value to the plain strings it may contain. */
const aliasList = (raw: unknown): string[] =>
  Array.isArray(raw) ? raw.filter((value): value is string => typeof value === "string") : [];

/**
 * Build the title index from pages a source supplied.
 *
 * The file path applies its own eligibility rule (a title is required and an orphaned
 * page is skipped); this applies the SAME rule to rows, so a page that could not be
 * linked from disk cannot be linked from the table either. Both go through
 * `isIndexMember` (`index-membership.ts`), which is the ONE statement of that rule: the
 * membership the post-seam stages' facts are filtered by is derived from it too, so the
 * index and the emitter cannot describe different wikis.
 *
 * @param root - Project root, carried on each entry for the confined write.
 * @param pages - Pages with their text, as the source reported them.
 * @returns Entries eligible for wikilink insertion.
 */
function indexFromSource(root: string, pages: ResolverPage[]): PageInfo[] {
  return pages
    .filter((page) => isIndexMember({ slug: page.slug, title: page.title }))
    .map((page) => ({
      root,
      slug: page.slug,
      title: page.title,
      aliases: page.aliases ?? [],
      filePath: path.join(root, CONCEPTS_DIR, `${page.slug}.md`),
      content: page.content,
      body: page.body,
    }));
}

/** Check if a position is inside an existing [[wikilink]]. */
function isInsideWikilink(text: string, position: number): boolean {
  const before = text.lastIndexOf("[[", position);
  const after = text.indexOf("]]", position);
  if (before === -1 || after === -1) return false;

  const closeBefore = text.indexOf("]]", before);
  return closeBefore >= position;
}

/** Check if a position is inside a ^[...] citation marker. */
function isInsideCitation(text: string, position: number): boolean {
  const before = text.lastIndexOf("^[", position);
  const after = text.indexOf("]", position);
  if (before === -1 || after === -1) return false;

  const closeBefore = text.indexOf("]", before);
  return closeBefore >= position;
}

/** Check if a match is at a word boundary. */
function isWordBoundary(text: string, start: number, end: number): boolean {
  const before = start === 0 || /[\s,.:;!?()\[\]{}/"']/.test(text[start - 1]);
  const after = end >= text.length || /[\s,.:;!?()\[\]{}/"']/.test(text[end]);
  return before && after;
}

/** Find all regex matches for a title in the text, returned as position spans. */
function findTitleMatches(text: string, title: string): { start: number; end: number }[] {
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(escaped, "gi");
  const matches: { start: number; end: number }[] = [];
  let match;

  while ((match = regex.exec(text)) !== null) {
    matches.push({ start: match.index, end: match.index + match[0].length });
  }

  return matches;
}

/** Determine whether a match position is eligible for wikilink insertion. */
function isLinkablePosition(text: string, start: number, end: number): boolean {
  if (isInsideWikilink(text, start)) return false;
  if (isInsideCitation(text, start)) return false;
  return isWordBoundary(text, start, end);
}

/**
 * Add [[wikilinks]] to a page's body for any title mentions.
 * Skips already-linked text and non-word-boundary matches.
 *
 * The page's own title is skipped here AND refused by the link gate. Both are the
 * same rule, kept in both places on purpose: this pass would otherwise produce a
 * self-link for every page that names itself, which the gate would then have to
 * strip from every page on every run — and the gate would still be right, because
 * it is the one that decides.
 */
function addWikilinks(body: string, titles: readonly PageInfo[], selfTitle: string): string {
  let result = body;
  const selfLower = selfTitle.toLowerCase();

  for (const page of titles) {
    if (page.title.toLowerCase() === selfLower) continue;

    const matches = findTitleMatches(result, page.title);

    // Process matches in reverse to preserve positions
    for (const m of matches.reverse()) {
      if (!isLinkablePosition(result, m.start, m.end)) continue;
      result = result.slice(0, m.start) + `[[${page.slug}|${page.title}]]` + result.slice(m.end);
    }
  }

  return result;
}

/**
 * COMPUTE interlink resolution for changed and affected pages, returning the
 * rewritten page bodies as {@link CompilePageWrite}s for the CALLER to apply as
 * ONE journalled resolution batch (instead of an inline `atomicWrite`).
 *
 * Two link channels feed one final body per page:
 * 1. Outbound: changed pages get [[wikilinks]] for any title they mention.
 * 2. Inbound: ALL pages get scanned for mentions of newly created titles.
 *    This ensures existing pages link to new concepts without a full recompile.
 *
 * THE DURABLE CURATED LINKS ARE RESTORED FIRST (see {@link restoreCuratedLinks}), so a
 * curated link is already in the body these two passes read. That ordering is a
 * correctness condition, not a preference: the overlay and the outbound pass both want
 * to claim a mention, and whichever runs second would otherwise wrap a link the first
 * one had just written.
 *
 * Every body either pass produces — and the body of every changed page the gate
 * must still judge for the links the MODEL wrote — goes through
 * {@link validateContextualLinks} before it becomes a write. A refused link is
 * reduced to its mention, so the page is written with the sentence intact.
 *
 * This entry point returns the writes and NOTHING ELSE: the topology facts a rewrite makes
 * true are collected by {@link resolveLinkWrites}, which {@link resolveAndApplyLinks} uses
 * when a run has a topology port to emit them through. A caller that computes writes and
 * applies them itself emits nothing, which is what every file-backed caller already does.
 *
 * Complexity: O(changed * total) for outbound, O(newTitles * total) for inbound.
 * @param root - Absolute project root the reads and writes are confined under.
 * @param env - Environment naming the Stack this resolution reads candidates from.
 * @param changedSlugs - Slugs whose pages get outbound links re-resolved.
 * @param newSlugs - Slugs created by this run, scanned for inbound mentions.
 * @param source - Row-backed page source, or undefined to read `wiki/concepts`.
 * @param gate - What the final gate judges against, and where its counts go.
 * @param curatedStore - The run's curated-link store, or undefined for the file one.
 * @returns The rewritten pages (one per page whose body actually changed).
 */
export async function resolveLinks(
  root: string,
  env: NodeJS.ProcessEnv,
  changedSlugs: string[],
  newSlugs: string[],
  source?: ResolverPageSource,
  gate?: LinkGateOptions,
  curatedStore?: CuratedLinkStorePort,
): Promise<CompilePageWrite[]> {
  const { writes } = await resolveLinkWrites(
    root, env, changedSlugs, newSlugs, source, gate, curatedStore,
  );
  return writes;
}

/**
 * Compute this run's rewrites, and — when the run emits topology — what each one's final body IS.
 *
 * WHAT THIS PHASE ANSWERS, and what it deliberately does not: the FINAL, gate-approved body of every
 * page it handed the gate. Which edges those bytes state, and what the LOG already holds, both belong
 * to the emitter — the only side that can read the log — so the difference is taken there. That split
 * is T11: comparing the approved body against the PREVIOUS body cannot see a link generation typed or
 * dropped, because generation has already stored the new body by the time this reads it.
 *
 * NO LINK SET LEAVES THIS PHASE (S4). The resolution rule is not re-implemented here: the port applies
 * `resolvedTargets` (`./resolved-targets.ts`), the very function `buildPage` populates `pages.links`
 * with, over the membership of the index this phase hands it. That is why the port needs no log scan
 * and no read of `wiki.page_links` either.
 *
 * @param root - Absolute project root the reads are confined under.
 * @param env - Environment naming the Stack this resolution reads candidates from.
 * @param changedSlugs - Slugs whose pages get outbound links re-resolved.
 * @param newSlugs - Slugs created by this run, scanned for inbound mentions.
 * @param source - Row-backed page source, or undefined to read `wiki/concepts`.
 * @param gate - What the final gate judges against, and where its counts go.
 * @param curatedStore - The run's curated-link store, or undefined for the file one.
 * @param topology - The emission scope, when this run emits; absent means collect nothing.
 * @returns The rewrites, what each handed page's approved body is, and — when `topology`
 *   was supplied — the whole index as reconciliation receives it.
 */
async function resolveLinkWrites(
  root: string,
  env: NodeJS.ProcessEnv,
  changedSlugs: string[],
  newSlugs: string[],
  source?: ResolverPageSource,
  gate?: LinkGateOptions,
  curatedStore?: CuratedLinkStorePort,
  topology?: { readonly created: ReadonlySet<string> },
): Promise<LinkResolution> {
  const titleIndex = await buildTitleIndex(root, source);
  if (titleIndex.length === 0) return { writes: [], facts: new Map(), pages: [] };
  await restoreCuratedLinks(root, scopedPages(titleIndex, changedSlugs, newSlugs), curatedStore);
  const bodies = collectFinalBodies(titleIndex, changedSlugs, newSlugs);
  // The INDEX this phase reconciles against carries the membership, and neither this phase nor the
  // port needs a second answer: every page's entry states its BODY, and which of those bytes'
  // mentions is an edge is the port's rule (S4). So this phase states no link set anywhere.
  const emission = topology === undefined ? undefined : {
    created: topology.created, facts: new Map<string, PageLinkFacts>(),
  };
  const writes = await gateFinalBodies(
    root, env, titleIndex, bodies, gate, source !== undefined, emission,
  );
  if (writes.length > 0) {
    output.status("🔗", output.dim(`Resolved links in ${writes.length} page(s)`));
  }
  return { writes, facts: emission?.facts ?? new Map(), pages: indexTopology(titleIndex, emission) };
}

/**
 * The whole index, as reconciliation receives it: each page and the body its FINAL bytes hold.
 *
 * This is the SECOND read of the read model the feature permits (T9's genesis was the first, and the
 * Manager's ruling in the feature document governs both: ALLOWED as a backstop, FORBIDDEN as the
 * mechanism that keeps the log true), and it lives here because the resolver owns the CORPUS it is
 * taken over (`buildTitleIndex`) while the port owns what a body's mentions MEAN.
 *
 * TWO POPULATIONS, ONE RULE. A page this run HANDS the gate carries the body its FINAL, gate-approved
 * bytes hold, and is marked {@link PageTopologyIndexEntry.sourced}: the source states its edges and
 * the backstop must not restate them. Every other page carries the baseline body the rows hold, and
 * is the backstop's domain. Both sides of the comparison are therefore the SAME body against the SAME
 * log state — that is the one comparison rule — and the only difference between the two mechanisms is
 * which of them owns a page. A run that emits nothing reads nothing: no emission, no index snapshot.
 *
 * A BODY AND NEVER A LINK SET: which of a body's mentions is an EDGE is the port's question, answered
 * with the membership of the index it reconciles against (`topology-emission.ts`), so this phase
 * cannot describe one thing while the port states another (S4). What it does own is the rule that
 * builds the INDEX itself (`isIndexMember`), which is why the two cannot describe different wikis.
 *
 * THE HANDED POPULATION IS WIDER THAN THE REWRITTEN ONE (F10), and the flag says so. A page whose
 * generated body already carries the link set the resolver composes resolves to the same bytes and is
 * never written — but it was READ, composed and JUDGED by this run's gate, so its link set is an
 * observation this run can state. Marking only the pages a write changed left that page to the
 * backstop, which is the one thing the criterion must not depend on.
 *
 * @param titleIndex - Every page the resolver can see.
 * @param emission - The run's created set and the handed pages' approved bodies.
 * @returns One entry per page; empty when the run emits nothing.
 */
function indexTopology(titleIndex: readonly PageInfo[], emission?: { readonly created: ReadonlySet<string>; readonly facts: ReadonlyMap<string, PageLinkFacts> }): PageTopologyIndexEntry[] {
  if (emission === undefined) return [];
  return titleIndex.map((page) => {
    const handed = emission.facts.get(page.slug);
    // A HANDED page's OWN entry: the body its gate approved, and the flag that keeps the backstop off
    // its edges. It is the same body its facts are stated from, so reconciliation and the delta answer
    // the log with one voice.
    if (handed !== undefined) return { slug: page.slug, created: handed.created, body: handed.body, sourced: true };
    return { slug: page.slug, created: emission.created.has(page.slug), body: page.originalBody ?? page.body };
  });
}

/**
 * Re-anchor this wiki's durable curated links onto the bodies about to be re-linked.
 *
 * WHY IT LIVES HERE, IN THE SHARED LINK PHASE. Not every caller of this module replaces
 * a body: `review approve` writes the body it stored when the candidate was generated,
 * and an OKF import writes the bodies it was given, so both can drop a curated link that
 * a compile restored. This phase is the one seam all three go through, and it composes
 * bodies before judging them, so applying the overlay here is what makes the rule hold
 * for every entry point instead of for the compile alone.
 *
 * It is IDEMPOTENT and therefore free on the ordinary compile path: a body generation
 * already restored carries the link, so the overlay finds it present and changes nothing.
 *
 * `page.originalBody` is what keeps the restored link from being a NO-OP WRITE. The
 * passes below decide whether to write by comparing their result against the body they
 * started from, so once `page.body` holds the restored link that comparison would say
 * "nothing changed" and the link would never reach disk on the paths where this overlay
 * is the only one that restored it. The pre-overlay body is carried as the baseline for
 * exactly that comparison.
 *
 * @param root - Absolute project root the store is confined under.
 * @param pages - The pages this phase must judge, mutated in place with their bodies.
 * @param store - The run's curated-link store, or undefined for the confined file.
 */
async function restoreCuratedLinks(
  root: string,
  pages: readonly PageInfo[],
  store?: CuratedLinkStorePort,
): Promise<void> {
  if (pages.length === 0) return;
  const batch = await applyCuratedOverlay(
    root,
    pages.map((page) => ({ pageId: pageIdOf(page), body: page.body })),
    store,
  );
  for (const page of pages) {
    const restored = batch.bodies.get(pageIdOf(page));
    if (restored === undefined || restored.body === page.body) continue;
    // The baseline the write decision and the substitution are both made against,
    // captured before the overlay. `content` is deliberately NOT rewritten: it is the
    // bytes read from disk, and a write substitutes the final prose into THEM, so the
    // gate's verdict on the restored link cannot be bypassed by an already-edited copy.
    page.originalBody = page.body;
    page.body = restored.body;
  }
}

/**
 * The pages this link phase must judge: the ones it wrote, plus the ones a new title
 * reaches. A page the run neither wrote nor changed is not here — see
 * {@link collectFinalBodies} for why re-judging the whole wiki per ingest is wrong.
 *
 * @param titleIndex - Every page the resolver can see.
 * @param changedSlugs - Slugs this run wrote.
 * @param newSlugs - Slugs this run created.
 * @returns The pages in scope, in index order.
 */
function scopedPages(
  titleIndex: readonly PageInfo[],
  changedSlugs: readonly string[],
  newSlugs: readonly string[],
): PageInfo[] {
  const changed = new Set(changedSlugs);
  const added = new Set(newSlugs);
  const hasNewTitles = titleIndex.some((page) => added.has(page.slug));
  return titleIndex.filter(
    (page) => changed.has(page.slug) || (hasNewTitles && !added.has(page.slug)),
  );
}

/** A page and the final body the link gate will judge. */
interface FinalBody {
  page: PageInfo;
  body: string;
}

/**
 * The final body of every page this phase must judge, keyed by slug.
 *
 * Two reasons a page is here. It was CHANGED, so its body carries whatever the
 * model typed and has to be gated even if neither resolver pass adds anything. Or
 * a resolver pass actually inserted a link into it, which includes pages this run
 * did not generate (the inbound pass) — those are gated because the link being added
 * is the resolver's, and the resolver is not above the rules.
 *
 * A page the run neither wrote nor changed is NOT here. Re-judging untouched pages
 * would rewrite the whole wiki on every ingest, and it would silently demote links
 * this run never had a reason to look at — including the prefix-shaped links
 * `link-repair` is about to canonicalise, which run after this phase.
 *
 * @param titleIndex - Every page the resolver can see.
 * @param changedSlugs - Slugs this run wrote.
 * @param newSlugs - Slugs this run created.
 * @returns The bodies to judge, in index order.
 */
function collectFinalBodies(
  titleIndex: readonly PageInfo[],
  changedSlugs: readonly string[],
  newSlugs: readonly string[],
): Map<string, FinalBody> {
  const changed = new Set(changedSlugs);
  const added = new Set(newSlugs);
  const newTitles = titleIndex.filter((page) => added.has(page.slug));
  const bodies = new Map<string, FinalBody>();
  for (const page of titleIndex) {
    const written = changed.has(page.slug);
    const outbound = written ? titleIndex : [];
    const inbound = newTitles.length > 0 && !added.has(page.slug) ? newTitles : [];
    if (outbound.length === 0 && inbound.length === 0) continue;
    const body = linkBody(page, outbound, inbound);
    if (!written && !differsFromDisk(page, body)) continue;
    bodies.set(page.slug, { page, body });
  }
  return bodies;
}

/**
 * Whether a page this run did not write now has a body worth writing anyway.
 *
 * Two ways that happens: a resolver pass inserted a link, or the curated-link overlay
 * restored one (`originalBody` is set exactly when the overlay changed the body). A page
 * the run touched for neither reason is left alone -- see {@link collectFinalBodies}.
 *
 * @param page - The page being composed.
 * @param body - The composed body.
 * @returns True when the composed body differs from the bytes the wiki holds.
 */
const differsFromDisk = (page: PageInfo, body: string): boolean =>
  page.originalBody !== undefined || body !== page.body;

/**
 * Link one body: its own outbound titles first, then this run's new titles.
 *
 * Composed rather than one pass superseding the other. The passes used to race for
 * the same slug so that the inbound body REPLACED the outbound one, which meant a
 * changed page mentioning a page created by the same run was written without any
 * of the links the outbound pass had just added. Both passes only wrap a real
 * mention of a real title, so composing them keeps every mention, and the gate
 * below refuses anything the rules refuse.
 *
 * @param page - The page whose body is being linked.
 * @param outbound - Titles this page may link to (empty when it did not change).
 * @param inbound - Titles created by this run (empty on the outbound-only path).
 * @returns The body with both passes applied.
 */
function linkBody(
  page: PageInfo,
  outbound: readonly PageInfo[],
  inbound: readonly PageInfo[],
): string {
  const outboundBody = outbound.length === 0 ? page.body : addWikilinks(page.body, outbound, page.title);
  return inbound.length === 0
    ? outboundBody
    : addWikilinks(outboundBody, inbound, page.title);
}

/**
 * What one HANDED page's body makes true, AS THE PORT RECEIVES IT.
 *
 * The page, whether this run created it, and the FINAL, gate-approved body. One shape, not two: the
 * port's request is the only place a fact can be added to, and a delta here beside a body there would
 * let this phase describe one thing while the port was told another.
 *
 * A BODY AND NEVER THE LINKS IT RESOLVES TO (S4). Which of a body's mentions is an EDGE is the port's
 * question, answered with the membership of the index it reconciled against — the same index this
 * phase hands it — so a stage can no longer state a membership the port would have to take on faith.
 * The precedent is `PageTopologyRewrite` losing its `known` field, and this is the same removal one
 * level up: the field is GONE, not validated, not defaulted and not kept as a legacy form.
 *
 * EVERY PAGE THIS PHASE HANDS THE GATE CARRIES ONE OF THESE, whether or not it is written (F10). The
 * port decides the difference against the LOG, so an unchanged page and a rewritten one are the same
 * question asked of the same two things — the approved bytes and the log — and what separates them is
 * only which pages the run READ, and this phase reads every page it hands over.
 *
 * THE BODY IS THE WHOLE BODY, never a delta against the previous one, and that is what T11 changed.
 * Generation stores a page's new body before this phase reads it, so a link generation typed into —
 * or dropped from — a page sits on BOTH sides of a before/after comparison: the difference is empty
 * and the source would state nothing about it, leaving the reconciliation backstop to say it a run
 * late. The other side of the comparison is the LOG, which only the emitter holds, so this phase
 * answers "what are the approved bytes" and the port answers "which edges do they state, and what
 * does the log already hold". The previous body keeps its one remaining job: it is the baseline
 * {@link rewritePage} decides the WRITE against.
 *
 * `created` is the caller's declaration and not something this module can see: every page the
 * resolver reads was already written by the run's generation stage, so a page that did not exist
 * before this compile is indistinguishable from one that did -- except by the run's own record of
 * what it created.
 */
type PageLinkFacts = { readonly slug: string; readonly created: boolean; readonly body: string };

/** Everything one link-resolution pass answers: the rewrites, the handed pages' facts, and the index. */
type LinkResolution = { readonly writes: CompilePageWrite[]; readonly facts: ReadonlyMap<string, PageLinkFacts>; readonly pages: readonly PageTopologyIndexEntry[] };

/**
 * The facts one rewrite makes true: the FINAL, gate-approved body, as the log's comparison input.
 *
 * THE APPROVED BODY IS THE GATE-CHECKED ONE, and it is the whole body — never a difference against
 * the before body, which is T11's defect (see {@link PageLinkFacts}). There is NO created-page
 * exception: a created page's generated body is already in `page.body` because generation wrote it
 * before this phase ran, and treating it as empty re-states every link of a page the run reports as
 * created on every run. Which of its mentions are EDGES is not decided here (S4): the port applies
 * `resolvedTargets` with the membership of the index it reconciled against, so the target filter is
 * applied once, in one place, on the same corpus the index was built from.
 *
 * @param page - The page being rewritten.
 * @param linked - The AFTER body the gate approved.
 * @param created - Whether this run created the page.
 * @returns The request the port receives, once per page this phase handed the gate.
 */
function linkFactsOf(page: PageInfo, linked: string, created: boolean): PageLinkFacts {
  return { slug: page.slug, created, body: linked };
}

/**
 * Judge every final body through the ONE link gate, and keep the writes that
 * actually change a page.
 *
 * @param root - Absolute project root the gate's reads are confined under.
 * @param env - Environment naming the Stack the page set's pending candidates come from.
 * @param titleIndex - Every page the resolver can see, for the fallback page set.
 * @param bodies - The bodies to judge, keyed by slug.
 * @param gate - What to judge against and where the counts go.
 * @param rowBacked - Whether this run's pages live in rows rather than in `wiki/`.
 * @param emission - The topology scope to fill, or undefined when this run emits nothing.
 * @returns One write per page the gate or the resolver changed.
 */
async function gateFinalBodies(
  root: string,
  env: NodeJS.ProcessEnv,
  titleIndex: readonly PageInfo[],
  bodies: ReadonlyMap<string, FinalBody>,
  gate: LinkGateOptions | undefined,
  rowBacked: boolean,
  emission?: { readonly created: ReadonlySet<string>; readonly facts: Map<string, PageLinkFacts> },
): Promise<CompilePageWrite[]> {
  if (bodies.size === 0) return [];
  const pages = await linkPageSetFor(root, env, titleIndex, gate?.pageContent, rowBacked);
  const writes: CompilePageWrite[] = [];
  for (const { page, body } of bodies.values()) {
    const validated = await validateContextualLinks(body, linkIndexFor(pages, anchorFor(page)));
    reportContextualLinkCounts(page.title, validated.counts);
    gate?.sink?.record(validated.counts);
    // THE FACTS ARE EVERY HANDED PAGE'S, not only the write's. The fact decision compares the approved
    // link set against the LOG, so it is as answerable for a page this phase hands back unchanged as
    // for one it rewrites — and it is the only stage of the run that read this page's body (F10).
    emission?.facts.set(page.slug, linkFactsOf(page, validated.body, emission.created.has(page.slug)));
    const write = rewritePage(page, validated.body);
    if (write === null) continue;
    writes.push(write);
  }
  return writes;
}

/**
 * The page set the gate judges links against, taken from the run's own corpus.
 *
 * WHICH CORPUS. A content seam is the widest answer: every namespace, row by row.
 * Without one, the answer depends on where this run's pages actually live, and
 * getting that wrong is silent in one direction only: a corpus judged against the
 * wrong backend reports EVERY link as a missing target.
 *   - A file-backed run (no resolver source) has `wiki/` as its corpus, so `wiki/`
 *     is what the gate lists -- the wiki's one page directory and any typed
 *     namespace the profile declares.
 *   - A row-backed run that named no seam can only be judged against the pages this
 *     phase already read, because the filesystem holds none of its corpus.
 * The resolver's own index supplies the unambiguous title lookups in every case, so
 * a title-shaped target is judged the same way whichever backend answered.
 *
 * @param root - Absolute project root the reads are confined under.
 * @param env - Environment naming the Stack the pending candidates are read from.
 * @param titleIndex - Every page the resolver can see.
 * @param pageContent - Row-backed reader, when the caller supplied one.
 * @param rowBacked - Whether this run's pages live in rows rather than in `wiki/`.
 * @returns The page set for this run's gate.
 */
async function linkPageSetFor(
  root: string,
  env: NodeJS.ProcessEnv,
  titleIndex: readonly PageInfo[],
  pageContent: PageContentSource | undefined,
  rowBacked: boolean,
): Promise<LinkPageSet> {
  const entries = knownEntriesOf(titleIndex);
  const base = pageContent === undefined && rowBacked
    ? knownLinkPageSet(entries)
    : { ...await listLinkPageSet(root, pageContent), titles: uniqueTitleMap(entries) };
  return { ...base, repair: await repairLookupFor(root, env, base) };
}

/**
 * The wiki's OWN repair rule, bound to this page set.
 *
 * `createRepairResolver` is the same function `link-repair` uses, so the gate accepts
 * exactly the abbreviations repair will canonicalise and refuses the ambiguous or
 * missing ones repair refuses. Reusing it is what keeps this from being a second name
 * matcher: the gate asks the owner of the rule.
 *
 * @param root - Absolute project root the pending-candidate read is confined under.
 * @param env - Environment naming the Stack the pending candidates are read from.
 * @param pages - The page set whose slugs the rule may land on.
 * @returns A written target to page id lookup, or undefined when there is nothing to
 *   match against.
 */
async function repairLookupFor(
  root: string,
  env: NodeJS.ProcessEnv,
  pages: LinkPageSet,
): Promise<((writtenTarget: string) => string | null) | undefined> {
  const bySlug = new Map(pages.ids.map((id) => [slugPartOf(id).toLowerCase(), id]));
  if (bySlug.size === 0) return undefined;
  const repair = createRepairResolver(
    [...bySlug.keys()],
    await listLinkResolvablePendingSlugs(root, env),
  );
  return (writtenTarget: string) => {
    const slug = repair(writtenTarget);
    return slug === null ? null : bySlug.get(slug) ?? null;
  };
}

/** The bare slug of a namespaced page id (`concepts/networks` to `networks`). */
const slugPartOf = (id: string): string => (id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id);

/**
 * The identities the resolver's index already holds, in the gate's shape.
 *
 * The title lookups come from here in BOTH modes, so a title-shaped link is judged
 * the same way whether the pages came from rows or from `wiki/`.
 *
 * @param titleIndex - Every page the resolver can see.
 * @returns One entry per page, with its declared aliases.
 */
const knownEntriesOf = (titleIndex: readonly PageInfo[]): KnownPageIdentity[] =>
  titleIndex.map((page) => ({ id: pageIdOf(page), title: page.title, aliases: page.aliases }));

/** The gate's view of the page whose body is being judged. */
const anchorFor = (page: PageInfo) => ({ id: pageIdOf(page), title: page.title, aliases: page.aliases });

/** Namespaced page id of an index entry, e.g. `concepts/networks`. */
const pageIdOf = (page: PageInfo): string => `concepts/${page.slug}`;

/**
 * COMPUTE interlink resolution and APPLY the rewrites in one step — the single
 * seam every resolution caller should use so the "{@link resolveLinks} returns
 * writes you MUST apply" contract can never be forgotten (its return value is no
 * longer discardable at the call site).
 *
 * PRECONDITION: the caller MUST already hold the project lock. This routes
 * through the LOCK-FREE {@link applyCompilePageWritesLocked}; every resolution
 * caller (compile's finalizeWiki, OKF refreshAfterImport, review approval) runs
 * under an already-held lock, so the self-locking path would self-deadlock.
 *
 * ## Where the topology facts ride
 *
 * When the caller supplies a {@link PageTopologyEmitter}, a row sink AND a batch transaction, this
 * function opens the batch itself around BOTH stages and states, inside it: reconciliation first, then
 * EVERY PAGE THIS PHASE WAS HANDED, then the projection those facts are derived from, then the pages
 * themselves. The reason the transaction moves here is RECONCILIATION: a page nothing rewrote has no
 * sink call, so no run has any write to hang the repair of a page the log is wrong about off, and it
 * must still ride the same transaction as the writes (binding rule 5). One transaction is opened, the
 * ambient scope carries it, the reconciliation appends first, the handed pages' facts follow and the
 * derived tables are rebuilt last, so everything this phase states and everything derived from it
 * commits or rolls back with the pages that phase writes. `pageStoreOptions` is given NO transaction
 * in that branch: the batch is already ambient, and passing it again would open a second transaction.
 *
 * THE MATERIALIZATION IS NOT OPTIONAL AND NOT CONDITIONAL. Without it a Stack's log gains facts while
 * the two tables every graph surface reads stay empty, which is what the flip's read side was serving
 * before T11: `buildViewerSnapshot` reported an AVAILABLE graph with no edges. The rebuild is
 * idempotent, so it runs on every compile rather than behind a condition that would skip exactly the
 * stale Stack it exists to repair.
 *
 * THE FACTS ARE NOT THE WRITES' (F10). A page can be handed to the gate and handed back with the
 * bytes it already had — which is the ordinary shape when GENERATION has already stored the body the
 * resolver would compose — so a loop over the WRITES would leave exactly that page unstated and give
 * the backstop the last word about it. The facts are therefore stated for the handed set, in the
 * resolver's index order, before the batch's writes: the source speaks for every page it READ, and the
 * port states only the difference against the LOG, so a page in sync costs nothing.
 *
 * RECONCILIATION FIRST IS ALSO THE PROVENANCE RULE. The backstop states the pages nothing handed, and
 * it is handed the approved link set of every page this run DID hand behind
 * {@link PageTopologyIndexEntry.sourced} so that it leaves those alone: the page's own delta then
 * states them, from the same comparison against the same log state, as an OBSERVATION of this run
 * rather than as a backfill. Whichever pass ran first would state a shared page; only this order
 * states it at the source.
 *
 * TWO ABSENCES, ONE MEANING. No port, or no sink, or no transaction, and this function behaves
 * exactly as it did before: a file-backed run resolves no port (its Stack is not a Stack), so its
 * sink is never wrapped and nothing is emitted — not even the link extraction, which is skipped
 * entirely when no emission scope is supplied.
 *
 * @param root - Absolute project root the writes are confined under.
 * @param env - Environment naming the Stack this resolution reads candidates from.
 * @param changedSlugs - Slugs whose pages get outbound links re-resolved.
 * @param newSlugs - Newly-created slugs other pages get scanned for (inbound).
 * @param source - Row writer, or undefined to write files.
 * @param sink - Row writer, or undefined to write files.
 * @param remover - Row remover, or undefined to delete files.
 * @param transaction - Open batch the writes join, when the caller has one.
 * @param gate - What the final link gate judges against, and where its counts go.
 * @param curatedStore - The run's curated-link store, or undefined for the file one.
 * @param topology - The topology port, or undefined when this run emits no shadow facts.
 */
export async function resolveAndApplyLinks(
  root: string,
  env: NodeJS.ProcessEnv,
  changedSlugs: string[],
  newSlugs: string[],
  source?: ResolverPageSource,
  sink?: PageSink,
  remover?: PageRemover,
  transaction?: PageBatchTransaction,
  gate?: LinkGateOptions,
  curatedStore?: CuratedLinkStorePort,
  topology?: PageTopologyEmitter,
): Promise<void> {
  // A port without a row sink has nothing to ride, and a port without a transaction has no ambient
  // batch for genesis to join: both fall through to the unchanged path below.
  if (sink === undefined || topology === undefined || transaction === undefined) {
    const emitting = sink !== undefined && topology !== undefined;
    const { writes, facts } = await resolveLinkWrites(root, env, changedSlugs, newSlugs, source, gate, curatedStore,
      emitting ? { created: new Set(newSlugs) } : undefined);
    const writing = emitting ? emittingSink(sink, topology, facts) : sink;
    await applyCompilePageWritesLocked(root, writes, pageStoreOptions(writing, remover, transaction));
    return;
  }
  await transaction(async () => {
    const { writes, facts, pages } = await resolveLinkWrites(root, env, changedSlugs, newSlugs, source, gate,
      curatedStore, { created: new Set(newSlugs) });
    await stateFactsAndMaterialize(topology, pages, facts);
    await applyCompilePageWritesLocked(root, writes, pageStoreOptions(sink, remover));
  });
}

/**
 * State this run's facts, then materialize the projection they are derived from — ONE unit of work.
 *
 * THE ORDER IS THE CONTRACT, and it is why this is a named sequence rather than three statements at
 * the call site. Reconciliation FIRST, because it states where the pages ARE and it leaves every page
 * this phase was HANDED to that page's own facts (the same comparison, stated by the stage that owns
 * the verdict; a page this run creates is declared once rather than twice). The handed pages' facts
 * next. The PROJECTION LAST, because it is derived from those facts: materializing it after they are
 * appended and inside the same transaction means there is no window in which the log is ahead of the
 * tables, and no second transaction that could commit one without the other.
 *
 * NO FLAG, OPTION, ENV VAR OR "facts were emitted" GUARD decides whether it runs:
 * {@link PageTopologyMaterialize} states why — the rebuild is idempotent (delete-then-insert from the
 * log), and rebuilding on every compile is what makes a previously stale projection self-heal.
 *
 * @param topology - The run's topology port, resolved by the row owner.
 * @param pages - The resolver's whole index, as reconciliation takes it.
 * @param facts - One entry per page this phase handed the gate, carrying its approved body.
 */
async function stateFactsAndMaterialize(
  topology: PageTopologyEmitter,
  pages: readonly PageTopologyIndexEntry[],
  facts: ReadonlyMap<string, PageLinkFacts>,
): Promise<void> {
  await topology.reconcile({ pages });
  for (const handed of facts.values()) await topology(handed);
  await topology.materialize();
}

/**
 * Wrap a row sink so each HANDED page's facts are appended immediately BEFORE its bytes.
 *
 * Used ONLY on the path that resolves a port without a batch transaction, where the port's own
 * contract refuses to append (facts reached outside a batch would commit alone). It stays here so
 * that shape keeps the same behaviour it always had: the wrapper hands the port the page's APPROVED
 * BODY, and the emitter derives what those bytes state and decides the difference against the log.
 *
 * @param sink - The row writer the batch already called.
 * @param emitter - The topology port this run resolved.
 * @param facts - One entry per page this phase handed the gate, carrying its final approved body.
 * @returns A sink with the same contract and the same bytes.
 */
function emittingSink(
  sink: PageSink,
  emitter: PageTopologyEmitter,
  facts: ReadonlyMap<string, PageLinkFacts>,
): PageSink {
  return async (request) => {
    const handed = facts.get(request.slug);
    if (handed !== undefined) await emitter(handed);
    await sink(request);
  };
}

/**
 * Build the rewritten-page write for a PageInfo, or null when its body is unchanged.
 *
 * THE BASELINE IS THE PRE-OVERLAY BODY when the curated-link overlay changed this page.
 * `body` holds the restored text by then, and comparing against it would report "nothing
 * changed" for a link the overlay just put back.
 *
 * The replacement is a FUNCTION, not the string itself. `String.replace`
 * interprets `$&`, `` $` ``, `$'` and `$$` in a string replacement even when the
 * search argument is a plain string, and `linked` is page prose: a page reading
 * "the PID is $$" lost a `$`, and one containing a backtick-dollar had this
 * page's own frontmatter spliced into the middle of the sentence. Passing a
 * function suppresses that substitution entirely, so the rewritten body is
 * inserted verbatim.
 */
function rewritePage(page: PageInfo, linked: string): CompilePageWrite | null {
  const baseline = page.originalBody ?? page.body;
  if (linked === baseline) return null;
  return {
    namespace: "concepts",
    slug: page.slug,
    body: page.content.replace(baseline, () => linked),
  };
}
