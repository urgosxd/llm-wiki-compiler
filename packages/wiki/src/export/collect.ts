/**
 * Wiki page collector for the export subsystem.
 *
 * Projects the pages ONE page-content read answered -- the seam's `collect` projection, on
 * whichever backend the caller's seam resolved -- and applies export-specific filters (drop
 * orphaned and untitled pages) plus the export-facing decoration (summary, sources, tags,
 * timestamps, link slugs, `contentHash`). The wikilink extraction regex and the
 * slug-normalization helper live in `src/wiki/collect.ts` so both export and viewer callers
 * share one source.
 */

import path from "path";
import { collectRawWikiPages, extractWikilinkSlugs } from "../wiki/collect.js";
import type { PageContentSeam } from "../dimensions/wiki/page-content-seam.js";
import type { RawWikiPage } from "../wiki/collect.js";
import { readConnectorBlock } from "../connectors/fence.js";
import { buildProjectFreshnessSnapshot, computeFreshness } from "../freshness/index.js";
import type { FreshnessSnapshot } from "../freshness/types.js";
import { extractClaimCitations } from "../utils/markdown.js";
import { flattenCitations } from "../context/provenance.js";
import type { PageKind } from "../schema/types.js";
import type { ProvenanceState, ContradictionRef } from "../utils/types.js";
import { CONCEPTS_DIR } from "../utils/constants.js";
import {
  hashPageBody,
  resolveSourceHashes,
  sourceHashLookupFromSnapshot,
  type SourceHashLookup,
} from "./provenance.js";
import type { ExportPage, XOkfSnapshot } from "./types.js";

export { extractWikilinkSlugs };

/**
 * Resolve the project-relative path for a wiki page: `wiki/concepts/<slug>.md`.
 *
 * ONE category. This branched on `pageDirectory` between `wiki/concepts` and
 * `wiki/queries`, which encoded a two-category layout the compiler can no longer
 * produce (`odd/tasks/wiki-concepts-only.md`, S2). With one category there is no
 * destination to choose between, so the directory stops being a parameter: keeping
 * the branch would claim a mapping to a directory that no longer exists.
 */
function buildPagePath(slug: string): string {
  return path.posix.join(CONCEPTS_DIR, `${slug}.md`);
}

/** Pull a typed string array out of frontmatter or return `[]` for missing/malformed input. */
function readStringArray(meta: Record<string, unknown>, field: string): string[] {
  const value = meta[field];
  if (!Array.isArray(value)) return [];
  return (value as unknown[]).filter((s): s is string => typeof s === "string");
}

/** Read a numeric confidence value if present and in the [0, 1] range. */
function readAdvisoryConfidence(meta: Record<string, unknown>): number | undefined {
  const value = meta.confidence;
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  if (value < 0 || value > 1) return undefined;
  return value;
}

/** Validate and return a ProvenanceState from frontmatter, or undefined. */
export function readProvenanceState(meta: Record<string, unknown>): ProvenanceState | undefined {
  const value = meta.provenanceState;
  if (
    value === "extracted" ||
    value === "merged" ||
    value === "inferred" ||
    value === "ambiguous" ||
    value === "imported"
  ) {
    return value;
  }
  return undefined;
}

/** Filter ContradictionRef entries to the documented `{ slug, reason? }` shape. */
function readContradictedBy(meta: Record<string, unknown>): ContradictionRef[] | undefined {
  const raw = meta.contradictedBy;
  if (!Array.isArray(raw)) return undefined;
  const refs: ContradictionRef[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const candidate = entry as Record<string, unknown>;
    if (typeof candidate.slug !== "string" || candidate.slug.length === 0) continue;
    const ref: ContradictionRef = { slug: candidate.slug };
    if (typeof candidate.reason === "string") ref.reason = candidate.reason;
    refs.push(ref);
  }
  return refs.length > 0 ? refs : undefined;
}

/** Read an imported page's `x-okf` snapshot (original OKF frontmatter + raw type), if present and well-formed. */
function readXOkf(meta: Record<string, unknown>): XOkfSnapshot | undefined {
  const x = meta["x-okf"];
  if (!x || typeof x !== "object") return undefined;
  const of = (x as Record<string, unknown>).originalFrontmatter;
  if (!of || typeof of !== "object") return undefined;
  const snap: XOkfSnapshot = { originalFrontmatter: of as Record<string, unknown> };
  const t = (x as Record<string, unknown>).type;
  if (typeof t === "string") snap.type = t;
  const p = (x as Record<string, unknown>).okfPath;
  if (typeof p === "string") snap.okfPath = p;
  return snap;
}

/** The two ISO-8601 instants every export format reports for a page. */
interface PageTimestamps {
  createdAt?: string;
  updatedAt?: string;
}

/** Read `field` from frontmatter when it holds a non-empty string. */
function readNonEmptyString(meta: Record<string, unknown>, field: string): string | undefined {
  const value = meta[field];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * The instants a page actually declares — never the export run's clock.
 *
 * Stamping `new Date()` on a page that declares no timestamp was reachable in
 * ordinary use (`query_wiki` with `save: true` writes `createdAt` and no
 * `updatedAt`), and it did two kinds of damage: two exports of an unchanged wiki differed,
 * and `import_okf` mapped the invented instant back into real
 * frontmatter, where nothing distinguishes it from one the compiler recorded.
 * An undeclared field is therefore OMITTED — the key is absent, not empty —
 * matching how `src/pages/list.ts` reads these same two fields. Emitting `""`
 * would only move the invention downstream: every writer renders these fields,
 * and an empty date is a claim, not a silence.
 *
 * `updatedAt` falls back to `createdAt` — never the reverse. A saved query
 * stamps a fresh `createdAt` on every save and rewrites the whole file through
 * an overwriting `atomicWrite`, so on a saved query `createdAt` genuinely
 * records when the page was last written, which is exactly what `updatedAt`
 * means on a compiled concept. Same reasoning as `src/viewer/page-fields.ts`,
 * restated here rather than imported: the export path must not depend on the
 * viewer.
 */
function readPageTimestamps(meta: Record<string, unknown>): PageTimestamps {
  const createdAt = readNonEmptyString(meta, "createdAt");
  const updatedAt = readNonEmptyString(meta, "updatedAt") ?? createdAt;
  return {
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
  };
}

/** Validate and return PageKind from frontmatter, or undefined. */
function readPageKind(meta: Record<string, unknown>): PageKind | undefined {
  const value = meta.kind;
  if (value === "concept" || value === "entity" || value === "comparison" || value === "overview") {
    return value;
  }
  return undefined;
}

/**
 * Normalize a kept page into the shape every export writer consumes.
 * Caller is responsible for filtering out records that fail the export
 * gate (orphaned, untitled, unreadable). The bridge contract additions
 * (path, kind, advisory*, citations, aliases) are populated here so
 * every export format gets the same enriched payload.
 */
function toExportPage(
  raw: RawWikiPage,
  snapshot: FreshnessSnapshot,
  sourceHashes: SourceHashLookup,
): ExportPage {
  const meta = raw.frontmatter;
  const aliases = readStringArray(meta, "aliases");
  const sources = readStringArray(meta, "sources");
  const connectorOrigin = readConnectorBlock(meta);
  const freshness = computeFreshness(
    { slug: raw.slug, pageDirectory: raw.pageDirectory, frontmatter: meta },
    snapshot,
  );
  return {
    title: raw.title as string,
    slug: raw.slug,
    pageDirectory: raw.pageDirectory,
    path: buildPagePath(raw.slug),
    summary: typeof meta.summary === "string" ? meta.summary : "",
    sources,
    tags: readStringArray(meta, "tags"),
    ...readPageTimestamps(meta),
    links: extractWikilinkSlugs(raw.body),
    body: raw.body,
    kind: readPageKind(meta),
    ...(readXOkf(meta) ? { xOkf: readXOkf(meta)! } : {}),
    ...(connectorOrigin ? { connectorOrigin } : {}),
    advisoryConfidence: readAdvisoryConfidence(meta),
    provenanceState: readProvenanceState(meta),
    contradictedBy: readContradictedBy(meta),
    citations: flattenCitations(extractClaimCitations(raw.body)),
    ...(aliases.length > 0 ? { aliases } : {}),
    freshnessStatus: freshness.freshnessStatus,
    contradicted: freshness.contradicted,
    archived: freshness.archived,
    contentHash: hashPageBody(raw.body),
    sourceHashes: resolveSourceHashes(sources, sourceHashes),
    ...(typeof meta.modelId === "string" ? { modelId: meta.modelId } : {}),
    ...(typeof meta.promptVersion === "string" ? { promptVersion: meta.promptVersion } : {}),
    ...(Array.isArray(meta.promptModifiers) &&
    meta.promptModifiers.every((entry) => typeof entry === "string")
      ? { promptModifiers: meta.promptModifiers as string[] }
      : {}),
  };
}

/**
 * Collect all exportable wiki pages from `wiki/concepts/` — the wiki's one page
 * category. Drops untitled records, frontmatter-orphaned records, and computed-orphaned
 * records (every owning source deleted) — those are diagnosed by lint/the
 * viewer, not exported. The freshness snapshot is built once and shared across
 * all pages. Returns the surviving pages sorted by title.
 *
 * @param root - Project root the DISK backend walks, and the root the freshness snapshot and
 *   a row page's diagnostic path are labelled with.
 * @param seam - What the caller's `withPageContentSeam` resolved, reduced to the seam's
 *   `collect` projection: an exporter consumes the whole corpus and so can use nothing else.
 *   Omitted, the caller resolved no seam and the FILE backend answers
 *   (`compiler/delta.ts` is the last such caller); see the read below.
 * @param env - Environment naming the Stack the freshness snapshot judges the pages against.
 * @returns The surviving pages, sorted by title.
 */
export async function collectExportPages(
  root: string,
  seam?: Pick<PageContentSeam, "collect">,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ExportPage[]> {
  // ONE read, through the seam, so which backend answered is the seam's decision and never
  // this function's. The absent arm is not a decision taken here either: the legacy adapters
  // (`withRawPageSource`, `withPageSource`) answer `undefined` for the FILE backend, so a
  // caller handing nothing has already had its backend resolved for it and this leg is that
  // answer. It disappears with the last caller that still passes nothing.
  const raw = seam === undefined ? await collectRawWikiPages(root) : await seam.collect();
  // `env`, not the ambient one: a compile runs against a Stack carried as an
  // environment (see `buildIngestEnv`), never assigned into `process.env`. Resolving
  // the corpus from the ambient env here meant the snapshot judged a DIFFERENT tenant
  // than the compile that produced the pages — the same split this feature exists to
  // remove, one layer up.
  const snapshot = await buildProjectFreshnessSnapshot(root, undefined, undefined, env);
  const sourceHashes = sourceHashLookupFromSnapshot(snapshot);
  const kept = raw.filter((page) => page.parseStatus.hasTitle && !page.parseStatus.orphaned);
  const pages = kept
    .map((page) => toExportPage(page, snapshot, sourceHashes))
    .filter((page) => page.freshnessStatus !== "orphaned");
  pages.sort((a, b) => a.title.localeCompare(b.title));
  return pages;
}
