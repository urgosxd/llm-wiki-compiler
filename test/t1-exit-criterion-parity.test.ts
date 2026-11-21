/**
 * @file T1's exit criterion (S14'), both halves, over ONE corpus served by both backends.
 *
 * ## What this file decides
 *
 * `odd/tasks/page-override-layer.md` S14' — the criterion that replaces the struck S14:
 *
 *   (i) on ONE corpus, EVERY seam-served consumer returns the SAME page-key set
 *       (`page_directory` + `slug`) from the SAME resolved backend, asserted on BOTH
 *       backends; and
 *   (ii) for each key, the same field values across the two backends — or a DECLARED,
 *       NAMED difference, asserted explicitly.
 *
 * Half (i) alone is insufficient: a key set is about WHICH pages, never about their
 * values, so a corpus whose two backends agree on keys could still trim a body on one
 * side and not the other.
 *
 * ## Why S14 was struck, and why that matters to whoever edits this file
 *
 * The first criterion required `linter/index.ts:298` and `:313` to "agree" after the
 * change. It was struck as UNSATISFIABLE, not as inconvenient: `:298` sits INSIDE
 * `if (source === undefined)`, the file-backed arm, while `:313`/`:317-319` is the Stack
 * arm passing its OWN rows to the same axis. The two line numbers live in mutually
 * exclusive branches, so "they must agree" is a tautology, and substituting the unified
 * form does not compile (`error TS18048: 'source' is possibly 'undefined'`). The last
 * case in this file ({@link it}) pins what the struck criterion was reaching for.
 *
 * ## The five consumers, and the entry point each one actually exposes
 *
 *  - `read_page`: the seam's `get()` single-page projection (its file header states that
 *    is what `read_page` asks for) plus its `list()` listing projection;
 *  - the answer-citation index: `collectAnswerCitationIndex(root, { seam, backend })`;
 *  - the viewer snapshot: `buildViewerSnapshot(root, env, authority)`;
 *  - the export producers: `collectExportPages(root, seam, env)`, the one collector the
 *    GraphML, JSON-LD and OKF writers all render;
 *  - the linter's rule corpus: `lint(root, env)`, observed through the `broken-wikilink`
 *    findings, which name one file per page because every fixture page carries exactly
 *    one unresolvable link.
 *
 * ## One corpus, two backends, and a page only one backend holds
 *
 * The shared pages are materialized ONCE with the product's own `buildFrontmatter` and
 * written twice: as real `.md` files, and through the production row sink. Each backend
 * ALSO holds a page the other one does not, which is the guard that makes a
 * consumer's answer evidence: a consumer that resolved its own backend instead of taking
 * the resolved one would answer with the other corpus and fail. The exclusive pages live in
 * `concepts` like every page of this wiki, so the concept-scoped measurements (A5) stay
 * defined over the same pages on both sides.
 *
 * ## No RED was available for the linter migration, and here is what this file pins instead
 *
 * The migration is behaviour-preserving by construction: the Stack arm already hands the
 * A5 axis the rows it read for the rule corpus (`linter/index.ts:311-319`), so no case
 * here fails before the change and claiming a RED would be a lie. What the file pins is
 * the property a future commit could break: a consumer that starts reading a page set of
 * its own, or a backend that starts mapping a field differently.
 *
 * ## Why an unreachable harness FAILS rather than skips
 *
 * `withRowsStack` returns silently without a database, and a parity suite that compares
 * nothing is this campaign's bug class in test form. {@link requireDatabase} states that
 * the proof is void instead.
 */

import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import {
  writeFileCorpus,
  writeRowCorpus,
  type FixturePage as CorpusPage,
} from "./fixtures/page-seam-corpus.js";
import { withPageContentSeam } from "../packages/wiki/src/dimensions/wiki/page-content-seam.js";
import { getStoredPage } from "../packages/wiki/src/dimensions/wiki/page-store.js";
import type { StackAuthority } from "../packages/wiki/src/dimensions/stack-authority.js";
import { collectAnswerCitationIndex } from "../packages/wiki/src/citations/answer-index.js";
import type { RetainedCitationTarget } from "../packages/wiki/src/citations/answer-types.js";
import { collectExportPages } from "../packages/wiki/src/export/collect.js";
import type { ExportPage } from "../packages/wiki/src/export/types.js";
import type { Page, PageDirectory } from "../packages/wiki/src/pages/list.js";
import { buildViewerSnapshot } from "../packages/wiki/src/viewer/snapshot.js";
import type { ViewerPage } from "../packages/wiki/src/viewer/types.js";
import { lint } from "../packages/wiki/src/linter/index.js";
import type { HealthReportV1 } from "../packages/wiki/src/linter/health.js";
import type { LintResult } from "../packages/wiki/src/linter/types.js";

/**
 * One page of THIS suite's corpus: the shared page shape, plus the unresolvable link.
 *
 * {@link CorpusPage} is the same shape both seam-parity suites materialize, and it comes from
 * the shared fixture because a second copy of the writer is how two suites stop comparing the
 * same corpus. Only the extra field — the wikilink target the linter corpus is observed
 * through — belongs to this suite.
 */
interface FixturePage extends CorpusPage {
  /** The wikilink target in {@link FixturePage.body} that no page answers to. */
  readonly brokenTarget: string;
}

/**
 * The shared corpus: the same pages on both backends.
 *
 * Every body carries exactly ONE unresolvable wikilink, which is what makes the linter's
 * rule corpus observable from its public output: `checkBrokenWikilinks` reports one
 * finding per page named by `file`. `beta` additionally links a page that exists, so the
 * corpus is not a wall of dangling links, and `alpha` cites a source so the export's
 * `sources`/`citations` projections carry something to compare.
 */
const PAGES: readonly FixturePage[] = [
  {
    pageDirectory: "concepts",
    slug: "alpha",
    title: "Alpha",
    summary: "About alpha.",
    body: "Alpha grounds itself ^[design-notes.md:4-9] and points at [[no-such-alpha]].\n",
    brokenTarget: "no-such-alpha",
  },
  {
    pageDirectory: "concepts",
    slug: "vector-db",
    title: "Vector DB",
    summary: "About vectors.",
    body: "Vectors point at [[no-such-vector]].\n",
    aliases: ["Vector Database"],
    brokenTarget: "no-such-vector",
  },
  {
    pageDirectory: "concepts",
    slug: "beta",
    title: "Beta",
    summary: "About beta.",
    body: "Beta points at [[alpha]] and at [[no-such-beta]].\n",
    brokenTarget: "no-such-beta",
  },
];

/** A page only the FILE backend holds: a consumer that re-resolves reads rows here. */
const DISK_ONLY: FixturePage = {
  pageDirectory: "concepts", slug: "disk-only", title: "Disk Only", summary: "Only on disk.",
  body: "Disk only points at [[no-such-disk-only]].\n", brokenTarget: "no-such-disk-only",
};

/** A page only the ROW backend holds: the mirror of {@link DISK_ONLY}. */
const STACK_ONLY: FixturePage = {
  pageDirectory: "concepts", slug: "stack-only", title: "Stack Only", summary: "Only in rows.",
  body: "Stack only points at [[no-such-stack-only]].\n", brokenTarget: "no-such-stack-only",
};

const harness = await createKgPostgresHarness("t1-exit-criterion-parity");
const diskRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), "t1-exit-disk-")));
const rowRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), "t1-exit-rows-")));

afterAll(async () => {
  for (const dir of [diskRoot, rowRoot]) await rm(dir, { recursive: true, force: true });
  await harness.cleanup();
});

/** The environment naming this suite's Stack — what a Stack-scoped consumer is handed. */
const ENV = { AKS_STACK_ID: harness.stackId, AKS_DATABASE_URL: harness.url };
/** The environment of a deployment with NO database configured, which the linter reads. */
const FILE_ENV = {};
/** The authority a deployment with no database at all resolves. */
const FILE_AUTHORITY: StackAuthority = { kind: "file", reason: "no-database-configured" };
/** The authority this suite's Stack resolves. */
const STACK_AUTHORITY: StackAuthority = { kind: "stack", stackId: harness.stackId };

/** Refuse to compare against rows a database never held. */
function requireDatabase(): void {
  expect(harness.reachable, "no database reached this worker: the exit criterion is void").toBe(true);
}

/** The page key half (i) is stated in: `page_directory` + `slug`. */
const keyOf = (page: { pageDirectory: string; slug: string }): string => `${page.pageDirectory}/${page.slug}`;

/** Every key either backend could hold, so `get()` is asked the same questions on both. */
const ALL_KEYS = [...PAGES, DISK_ONLY, STACK_ONLY].map(keyOf).sort();

/** The keys BOTH backends hold — the only keys half (ii) can compare. */
const SHARED_KEYS = PAGES.map(keyOf).sort();

/** What every consumer served one backend in one run — and nothing re-derived here. */
interface Served {
  readonly readPage: ReadonlyMap<string, Page | null>;
  readonly listing: readonly string[];
  /** The body each listed page carried, by key — the listing's own field, gaps included. */
  readonly listingBodies: ReadonlyMap<string, string | undefined>;
  readonly citations: readonly RetainedCitationTarget[];
  readonly exports: readonly ExportPage[];
  readonly viewer: readonly ViewerPage[];
  readonly findings: readonly LintResult[];
  readonly health: HealthReportV1 | undefined;
}

/**
 * Serve every consumer for one root, backend resolved ONCE per consumer entry point.
 *
 * The four seam consumers are read INSIDE the one `withPageContentSeam` call that made the
 * seam: that call owns the database handle and closes it on return, so a seam carried out
 * of it is dead. The viewer and the linter each enter their own call because they are
 * separate public entry points, and each resolves its own authority from `env`.
 *
 * @param root - Project root the consumers are asked about.
 * @param authority - The backend this run resolved.
 * @param env - The environment the same run reads.
 * @returns What each consumer served.
 */
async function serve(
  root: string,
  authority: StackAuthority,
  env: NodeJS.ProcessEnv,
): Promise<Served> {
  const seamServed = await withPageContentSeam(env, async (seam, backend) => {
    const readPage = new Map<string, Page | null>();
    for (const key of ALL_KEYS) {
      const [pageDirectory, slug] = key.split("/") as [PageDirectory, string];
      readPage.set(key, await seam.get(pageDirectory, slug));
    }
    // ONE listing read for both the key set and the bodies those keys carry: a second read
    // could describe a listing the first one never saw.
    const listed = await seam.list();
    const listing = listed.map(keyOf);
    const listingBodies = new Map<string, string | undefined>(
      listed.map((page) => [keyOf(page), page.body]),
    );
    const citations = (await collectAnswerCitationIndex(root, { seam, backend })).retained;
    return { readPage, listing, listingBodies, citations, exports: await collectExportPages(root, seam, env) };
  }, { root, authority });
  const [viewer, summary] = await Promise.all([
    buildViewerSnapshot(root, env, authority),
    lint(root, env),
  ]);
  return { ...seamServed, viewer: viewer.pages, findings: summary.results, health: summary.health };
}

/** The page key a linter finding names, from the file path the finding carries. */
function keyFromFinding(root: string, finding: LintResult): string {
  return path.relative(path.join(root, "wiki"), finding.file).replace(/\.md$/, "");
}

/** The rule corpus this run walked, as the keys its broken-wikilink findings name. */
function lintCorpusKeys(root: string, findings: readonly LintResult[]): string[] {
  const keys = findings
    .filter((finding) => finding.rule === "broken-wikilink")
    .map((finding) => keyFromFinding(root, finding));
  return [...new Set(keys)].sort();
}

/** The `@id`s referring to an A5 measurement, whose direction this file asserts on. */
const A5 = "A5-link-graph";
/** The one A5 direction that is measured; its sibling states why it has none. */
const UNDECLARED_IRI = "undeclared-iri";

/** One served bundle per backend, built once and shared by every case below. */
const served = new Map<"file" | "rows", Served>();

beforeAll(async () => {
  requireDatabase();
  await writeFileCorpus(diskRoot, [...PAGES, DISK_ONLY]);
  await writeRowCorpus(harness, [...PAGES, STACK_ONLY]);
  served.set("file", await serve(diskRoot, FILE_AUTHORITY, FILE_ENV));
  served.set("rows", await serve(rowRoot, STACK_AUTHORITY, ENV));
});

/** The bundle one backend served. */
function of(backend: "file" | "rows"): Served {
  const value = served.get(backend);
  if (value === undefined) throw new Error(`${backend} served nothing`);
  return value;
}

/** Every consumer's page-key set for one backend, keyed by the consumer that served it. */
function keySets(backend: "file" | "rows", root: string): Record<string, string[]> {
  const run = of(backend);
  return {
    "read_page get": [...run.readPage.entries()].filter(([, page]) => page !== null).map(([key]) => key).sort(),
    "read_page list": [...run.listing].sort(),
    "citation index": run.citations.map((entry) => entry.id).sort(),
    "viewer snapshot": run.viewer.map(keyOf).sort(),
    "export producers": run.exports.map(keyOf).sort(),
    "linter corpus": lintCorpusKeys(root, run.findings),
  };
}

/** The keys one backend owns, which its sibling must NOT serve. */
function exclusiveKey(backend: "file" | "rows"): string {
  return backend === "file" ? keyOf(DISK_ONLY) : keyOf(STACK_ONLY);
}

it("serves ONE page-key set from every consumer on the file backend", () => {
  const sets = keySets("file", diskRoot);
  const expected = [...SHARED_KEYS, keyOf(DISK_ONLY)].sort();
  // NON-VACUOUS: the corpus exists, and the sibling's exclusive page is NOT in it.
  expect(expected.length).toBe(PAGES.length + 1);
  expect(expected).not.toContain(exclusiveKey("rows"));
  for (const [consumer, keys] of Object.entries(sets)) {
    expect({ consumer, keys }).toEqual({ consumer, keys: expected });
  }
});

it("serves ONE page-key set from every consumer on the row backend", () => {
  const sets = keySets("rows", rowRoot);
  const expected = [...SHARED_KEYS, keyOf(STACK_ONLY)].sort();
  expect(expected.length).toBe(PAGES.length + 1);
  expect(expected).not.toContain(exclusiveKey("file"));
  for (const [consumer, keys] of Object.entries(sets)) {
    expect({ consumer, keys }).toEqual({ consumer, keys: expected });
  }
});

/** What `read_page`'s single-page projection serves, as both backends must answer it. */
function readPageFields(backend: "file" | "rows", key: string): Record<string, unknown> {
  const page = of(backend).readPage.get(key);
  if (page === null || page === undefined) throw new Error(`${backend} does not serve ${key}`);
  return {
    slug: page.slug,
    pageDirectory: page.pageDirectory,
    title: page.title,
    summary: page.summary,
    tags: page.tags,
    links: page.links,
  };
}

/**
 * The body `read_page`'s projection serves for one key, VERBATIM.
 *
 * Read separately from {@link readPageFields} because this is the ONE field the two
 * backends answered differently until U5 aligned it, and the alignment is pinned by its own
 * case rather than absorbed into the parity projection.
 *
 * @param backend - Which backend answered.
 * @param key - The page key.
 * @returns The body exactly as the projection reported it.
 */
function readPageBody(backend: "file" | "rows", key: string): string {
  const page = of(backend).readPage.get(key);
  if (page === null || page === undefined) throw new Error(`${backend} does not serve ${key}`);
  return page.body ?? "";
}

/** What the answer-citation index retains for one key. */
function citationOf(backend: "file" | "rows", key: string): RetainedCitationTarget | undefined {
  return of(backend).citations.find((entry) => entry.id === key);
}

/** What the viewer snapshot serves for one key: identity, text, resolved links, warnings. */
function viewerFields(backend: "file" | "rows", key: string): Record<string, unknown> {
  const page = of(backend).viewer.find((candidate) => keyOf(candidate) === key);
  if (page === undefined) throw new Error(`${backend} does not serve ${key}`);
  return {
    id: page.id,
    slug: page.slug,
    pageDirectory: page.pageDirectory,
    title: page.title,
    body: page.body,
    outgoingLinks: page.outgoingLinks,
    danglingLinks: page.danglingLinks,
    citations: page.citations,
    aliases: page.aliases,
    freshness: page.freshness,
  };
}

/** What the export producers serve for one key. */
function exportFields(backend: "file" | "rows", key: string): Record<string, unknown> {
  const page = of(backend).exports.find((candidate) => keyOf(candidate) === key);
  if (page === undefined) throw new Error(`${backend} does not serve ${key}`);
  return {
    title: page.title,
    slug: page.slug,
    pageDirectory: page.pageDirectory,
    summary: page.summary,
    body: page.body,
    links: page.links,
    sources: page.sources,
    citations: page.citations,
    aliases: page.aliases,
    freshnessStatus: page.freshnessStatus,
  };
}

/** The linter finding one key produced, message and line included. */
function lintFields(backend: "file" | "rows", key: string): Record<string, unknown> {
  const root = backend === "file" ? diskRoot : rowRoot;
  const finding = of(backend).findings.find(
    (candidate) => candidate.rule === "broken-wikilink" && keyFromFinding(root, candidate) === key,
  );
  if (finding === undefined) throw new Error(`${backend} reported no broken-wikilink for ${key}`);
  return { rule: finding.rule, message: finding.message, line: finding.line };
}

/** The body the LISTING projection carries for one key, or `undefined` when it carries none. */
function listingBody(backend: "file" | "rows", key: string): string | undefined {
  // `has`, not a comparison: an ABSENT body is this difference's subject, so a listed page
  // with no body must not be indistinguishable from a page that was never listed.
  const bodies = of(backend).listingBodies;
  if (!bodies.has(key)) throw new Error(`${backend} does not list ${key}`);
  return bodies.get(key);
}

it("serves the same field values for every shared key on both backends", () => {
  for (const key of SHARED_KEYS) {
    expect({ key, readPage: readPageFields("rows", key) }).toEqual({ key, readPage: readPageFields("file", key) });
    expect({ key, citation: citationOf("rows", key) }).toEqual({ key, citation: citationOf("file", key) });
    expect({ key, viewer: viewerFields("rows", key) }).toEqual({ key, viewer: viewerFields("file", key) });
    expect({ key, exporters: exportFields("rows", key) }).toEqual({ key, exporters: exportFields("file", key) });
    // Comparable as served: the finding's `line` is the one field offset, pinned below.
    const { line: rowsLine, ...rowsFinding } = lintFields("rows", key);
    const { line: fileLine, ...fileFinding } = lintFields("file", key);
    expect({ key, linter: rowsFinding }).toEqual({ key, linter: fileFinding });
    expect(rowsLine).toBeTypeOf("number");
    expect(fileLine).toBeTypeOf("number");
  }
});

/**
 * The AUTHORED body of each shared page: the text the compiler was GIVEN, separators gone.
 *
 * `PAGES` is the corpus the compiler was handed, so `body.trim()` IS the authored body — the
 * value both backends must now serve on `read_page`'s single-page projection.
 */
const AUTHORED_BODIES = new Map(PAGES.map((page) => [keyOf(page), page.body.trim()]));

/**
 * The authored body one shared key must serve, or a failure naming the key.
 *
 * @param key - The page key.
 * @returns The text the compiler was given, with no edge whitespace.
 */
function authoredBody(key: string): string {
  const body = AUTHORED_BODIES.get(key);
  if (body === undefined) throw new Error(`no authored body for ${key}`);
  // NON-VACUOUS: an empty body would make "both backends agree" true of nothing.
  expect(body.length).toBeGreaterThan(0);
  return body;
}

/** The shared page the store-level half of the body differential is pinned on. */
const STORE_PAGE = "concepts/alpha";

it("serves ONE body from both backends: the declared trim difference is CLOSED", () => {
  for (const key of SHARED_KEYS) {
    // BODY TRIM WAS A DECLARED DIFFERENCE AND IS NOW CLOSED. Both backends serve the
    // AUTHORED body, and that side is decided by the compiler's own write path — never by
    // preference, so do not re-open it as one:
    //  - the renderer emits `${frontmatter}\n\n${pageBody}\n` (`compiler/page-renderer.ts:145`),
    //    so a row's stored body is `"\n" + pageBody + "\n"`: those are the two separator
    //    bytes the RENDERER added, not the author's text;
    //  - `parse(render(row)) == row` holds byte-exactly, which proves the row faithful to the
    //    ARTIFACT (the rendered markdown) — not that the artifact is the page;
    //  - the disk branch trims (`pages/read.ts:129`) and so recovers `pageBody`, the text the
    //    compiler was GIVEN;
    //  - the repository had already recorded this direction once: `page-scan-source.ts:427-432`
    //    trims its row projection "to match the disk reader … an untrimmed row would show a
    //    page with leading blank lines the file path never had".
    // An untrimmed row therefore MISDESCRIBES the page on this projection. The alignment is
    // applied in the seam's rows branch — NOT in `page-store.ts` and NOT in `toPage` — so the
    // store stays byte-faithful to what the compiler wrote (pinned by the next case) while the
    // seam serves EFFECTIVE content, which is the shape the override layer will attach to.
    expect({ key, body: readPageBody("rows", key) }).toEqual({ key, body: readPageBody("file", key) });
    expect({ key, body: readPageBody("rows", key) }).toEqual({ key, body: authoredBody(key) });
  }
});

it("keeps the compiler's bytes in the store while the seam serves the authored body", async () => {
  const [pageDirectory, slug] = STORE_PAGE.split("/") as [PageDirectory, string];
  const stored = await getStoredPage(harness.db, harness.stackId, pageDirectory, slug);
  if (stored === undefined) throw new Error(`the row corpus never held ${STORE_PAGE}`);
  // THE DIFFERENTIAL, on the compile's OWN bytes: this corpus is written through the
  // production sink as `${frontmatter}\n\n${body}\n`, so the STORED body is the author's text
  // wrapped in the renderer's separators — the leading newline it added, plus the fixture
  // body's own trailing newline and the renderer's. The store is untouched by U5.
  expect(stored.body).toBe(`\n${authoredBody(STORE_PAGE)}\n\n`);
  // ...and the seam serves the AUTHORED body for those same bytes, on BOTH backends.
  expect(readPageBody("rows", STORE_PAGE)).toBe(authoredBody(STORE_PAGE));
  expect(readPageBody("file", STORE_PAGE)).toBe(authoredBody(STORE_PAGE));
});

/**
 * The two differences the backends still have, NAMED and asserted — never smoothed over.
 *
 * Both are declared in `page-content-seam.ts`'s header (differences 1 and 6) and neither is
 * repairable from here: the listing query is a separate, separately-scoped gap, and a corpus
 * RECONSTRUCTION is not a seam field mapping at all. They are pinned so that whoever closes
 * them has to change a decision on the record instead of a silent drift.
 */
it("declares the two differences the backends still have, instead of smoothing them over", () => {
  for (const key of SHARED_KEYS) {
    // DECLARED DIFFERENCE 1 — LISTING BODY. The row listing query selects no `body`
    // (`PAGE_LISTING_COLUMNS`, `page-store.ts`), so a row-backed listing carries none while a
    // disk listing carries the page text (page-content-seam.ts, declared difference 1: the gap
    // the seam header deliberately preserved rather than widening a listing query). Reconciling
    // it is a separate, separately-scoped gap — not this slice's, and not U5's either: no
    // evidence in the tree decides which side is canonical, so it stays DECLARED.
    expect({ key, body: listingBody("rows", key) }).toEqual({ key, body: undefined });
    expect(listingBody("file", key)).toBeTypeOf("string");
    // DECLARED DIFFERENCE 2 — FINDING LINE on the linter's rule corpus. A row corpus does not
    // read a file: it REBUILDS the markdown (`corpus.ts` `lintPageFromRaw`), and the rebuilt
    // block is two lines longer than the file's, for two reasons that add up: it always carries
    // the `tags` key a row has and a file may not (page-content-seam.ts, declared difference 6),
    // and it joins block and body with `\n\n` while the stored body still begins with the newline
    // `parseFrontmatterStatus` left after the closing fence — one extra blank line. The rule, the
    // page key and the message agree; only the line number is off, by two, on every page.
    expect({ key, line: lintFields("rows", key).line }).toEqual({
      key,
      line: (lintFields("file", key).line as number) + 2,
    });
  }
});

it("computes the A5 axis and the rule corpus over the same page set on a stack-backed run", () => {
  const run = of("rows");
  const measured = run.health?.axes.find(
    (entry) => entry.axis === A5 && entry.direction === UNDECLARED_IRI,
  );
  // The struck criterion (S14), pinned as the property it was reaching for: the axis and
  // the rules read ONE page set. `concepts` is this wiki's only page category, so the run's
  // corpus is EVERY fixture page the row backend holds — the shared ones and the one only that
  // backend has — and each of them carries exactly one target nothing declares. An axis that
  // read the other backend reports a disk walk over an empty `wiki/` — no population at all —
  // and fails here.
  const corpusPages = [...PAGES, STACK_ONLY];
  /** Every wikilink target one page's body carries, in the order it writes them. */
  const targetsOf = (page: FixturePage): string[] =>
    [...page.body.matchAll(/\[\[([^\]]+)\]\]/g)].map((match) => match[1] as string);
  expect(measured?.state).toBe("measured");
  // The denominator is every IRI these pages reference, RESOLVED OR NOT — `beta` links `alpha`,
  // which is a declared node, so the population exceeds the page count by that one reference.
  expect(measured?.population).toBe(corpusPages.flatMap(targetsOf).length);
  expect(measured?.count).toBe(corpusPages.length);
  expect(measured?.items.map((item) => item.id).sort()).toEqual(
    corpusPages.map((page) => `urn:llmwiki:${page.brokenTarget}`).sort(),
  );
  // ...and the rule corpus those pages came from is the SAME set, not a parallel read.
  expect(lintCorpusKeys(rowRoot, run.findings)).toEqual(
    [...SHARED_KEYS, keyOf(STACK_ONLY)].sort(),
  );
});
