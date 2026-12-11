/**
 * @file The COMPARISON's own coverage, not the projection's and not the reconcile's: the cases that
 * check the pages-side READER and the pages-side RULES of `test/fixtures/wiki-topology-diff.ts`.
 *
 * ## Why this file exists, and why it is a third file
 *
 * F13 consolidated two suites' readings of `wiki.pages.links` into ONE implementation, and the
 * consolidation traded something away: both sides of the comparison now reach the read model through
 * the SAME store mapping, so a mapping that dropped or reshaped a link moves BOTH sides identically
 * and the diff agrees on a wrong value. The comparison exists to prove the log reproduces the pages
 * side; a comparison whose two sides share a reader proves something about the reader.
 *
 * Three cases restore what the deleted queries covered — the raw-column cross-read, the two
 * pages-side filters, and the qualified-target passthrough — and each is stated so that it FAILS on
 * the defect it names rather than agreeing with itself:
 *
 *  - the CROSS-READ asserts two sets, one produced by the store's mapping and one by raw SQL over the
 *    column, so it is the only case here whose two sides are computed differently;
 *  - the FILTERS assert the OBSERVABLE the filter moves (the link count and the edge set), and the
 *    case that cannot exist is pinned as the database's REFUSAL instead of as an absent edge;
 *  - the PASSTHROUGH asserts the STORED value first, because a bare target would produce the same
 *    prefixed edge as a qualified one and the case would otherwise pass on a corpus that proved
 *    nothing.
 *
 * It is a third file rather than a case in `topology-reconcile-vs-projection.test.ts`, which is at 391
 * of its 399 code lines and whose next case is that concern's named split, and rather than one in
 * `topology-projection-diff.test.ts`, whose headroom is 37 lines and which compares the LOG side. The
 * concern here is neither: it is the harness's own fidelity.
 *
 * ## The pages-side rule with no corpus, and why it stays that way
 *
 * The from-filter carries two halves — `orphaned = false` and `page_directory = 'concepts'` — and only
 * the first can be staged: `wiki.pages` refuses a row in any other category
 * (`check (page_directory in ('concepts'))`), so the directory half is enforced before the comparison
 * is reached. The case therefore pins the REFUSAL and the unchanged pages side, which is the true
 * statement. An absent edge over a row the database will not hold would assert nothing.
 *
 * ## When this file may skip
 *
 * Same conditions as the sibling database suites: `createKgPostgresHarness` throws the actionable
 * "no database" failure unless `LLMWIKI_TEST_ALLOW_NO_DATABASE=1`, and the cases below register
 * themselves as SKIPPED when the harness reports the database unreachable.
 */
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";

import { createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import { stageStoredPage, useWikiCase, captureRefusal } from "./fixtures/wiki-case.js";
import {
  comparePagesTopology, type PagesSideTopology, type TopologyEdge,
} from "./fixtures/wiki-topology-diff.js";

const harness = await createKgPostgresHarness("wiki-comparison-coverage");
const { db, stackId, reachable } = harness;

/**
 * The per-case lifecycle the sibling suites share, which is what these cases need and all they need.
 *
 * It empties this Stack before every case, so no case inherits a row it did not stage, and it removes
 * the scratch root it creates whether the case passed or failed.
 */
useWikiCase(harness, "wiki-comparison-coverage-");

/** Store one page through the REAL writer, so its `links` is the compiler's own artefact. */
async function stage(slug: string, title: string, body: string, orphaned = false): Promise<void> {
  await stageStoredPage(harness, { slug, title, body, orphaned });
}

/**
 * The link list the COLUMN holds for one page: what the writer stored, not what a reader made of it.
 *
 * Read on the harness connection rather than through the store, because the point of asking is to
 * check the store's mapping against something it did not produce.
 */
async function storedLinks(slug: string): Promise<readonly string[]> {
  const rows = (await db.execute(sql`
    select links from wiki.pages where stack_id = ${stackId}::uuid and slug = ${slug}
  `)) as unknown as readonly { readonly links: readonly string[] }[];
  return rows[0]?.links ?? [];
}

/** Edges in the `from -> to` label both directions of a comparison are stated in. */
function labels(edges: readonly TopologyEdge[]): string[] {
  return edges.map(([from, to]) => `${from} -> ${to}`);
}

/**
 * The pages side of ONE comparison over this Stack, its log side EMPTY.
 *
 * The empty log is deliberate: these cases ask what the READER derived, so the diff the comparison
 * would state is not the subject and is never asserted here.
 */
async function pagesSide(): Promise<PagesSideTopology> {
  const { pages } = await comparePagesTopology({ db, stackId, logEdges: [], narrowTargets: true });
  return pages;
}

/**
 * Every `(from, to)` pair the RAW column states, read the way the deleted queries read it.
 *
 * The second reader, and the reason this file can fail: it shares no code with the store mapping. Its
 * corpus holds BARE targets only, so qualifying them with the directory prefix is the whole rule here
 * — the qualified spelling has its own case below.
 */
async function rawEdges(): Promise<string[]> {
  const rows = (await db.execute(sql`
    select 'concepts/' || p.slug as "from", 'concepts/' || t.target as "to"
    from wiki.pages p, unnest(p.links) as t(target)
    where p.stack_id = ${stackId}::uuid and p.page_directory = 'concepts'
  `)) as unknown as readonly { readonly from: string; readonly to: string }[];
  return rows.map((row) => `${row.from} -> ${row.to}`).sort();
}

it.skipIf(!reachable)(
  "reads one stored link row BOTH ways, and the two edge sets are equal",
  async () => {
    await stage(
      "mapping-source", "Mapping Source",
      "Mapping Source names [[mapping-target-one]], [[mapping-target-two]] and [[mapping-target-three]].",
    );
    await stage("mapping-target-one", "Mapping Target One", "Mapping Target One stands alone.");
    await stage("mapping-target-two", "Mapping Target Two", "Mapping Target Two stands alone.");
    await stage("mapping-target-three", "Mapping Target Three", "Mapping Target Three stands alone.");

    const pages = await pagesSide();
    const raw = await rawEdges();

    expect(pages.excluded, "every target here is a page the index holds, so the narrowing removed nothing")
      .toEqual([]);
    expect(pages.links, "the source page states three links and the store reports three, not fewer")
      .toBe(3);
    expect(
      labels(pages.edges),
      "the store's mapping and the raw column state the SAME edges, so a mapping that dropped or " +
        "reshaped a link moves one side and not the other",
    ).toEqual(raw);
  },
);

it.skipIf(!reachable)(
  "leaves OUT of the pages side the orphaned page that holds a link, and the directory the database refuses",
  async () => {
    await stage("live-source", "Live Source", "Live Source cites [[live-target|Live Target]].");
    await stage("live-target", "Live Target", "Live Target stands alone.");
    // (i) The retired identity: an ORPHANED concepts page that HOLDS a link to a member, which the
    // membership alone would keep, because the narrowing decides TARGETS and never sources.
    await stage(
      "retired-source", "Retired Source",
      "Retired Source cites [[live-target|Live Target]].", true,
    );
    const pages = await pagesSide();
    expect(pages.links, "the orphaned page's link is not counted, so the filter moved the count")
      .toBe(1);
    expect(labels(pages.edges), "an orphaned page states no pages-side topology, even holding a link to a member")
      .toEqual(["concepts/live-source -> concepts/live-target"]);

    // (ii) The other directory: `wiki.pages` refuses the category, so no such page can reach the
    // comparison and the honest assertion is the REFUSAL, not an absent edge over an absent row.
    const refusal = await captureRefusal(() => db.execute(sql`
      insert into wiki.pages (stack_id, page_directory, slug, title, links)
      values (${stackId}::uuid, 'queries', 'other-directory-source', 'Other Directory Source',
              '{live-target}'::text[])
    `));
    expect(
      refusal.sqlState,
      `a page in another directory must be REFUSED by the check constraint, and was ${refusal.verdict}`,
    ).toBe("23514");
    expect(labels((await pagesSide()).edges), "the refused row left the pages side stating exactly the live edge")
      .toEqual(["concepts/live-source -> concepts/live-target"]);
  },
);

it.skipIf(!reachable)(
  "passes an ALREADY qualified target through as stored, so the pages side does not prefix it twice",
  async () => {
    await stage(
      "qualified-source", "Qualified Source",
      "Qualified Source cites [[concepts/qualified-target|Qualified Target]] and [[qualified-target-two]].",
    );
    await stage("qualified-target", "Qualified Target", "Qualified Target stands alone.");
    await stage("qualified-target-two", "Qualified Target Two", "Qualified Target Two stands alone.");

    // The POPULATION first: a corpus whose first target was stored bare would yield the same prefixed
    // edge as a qualified one, and this case would pass while proving nothing about the passthrough.
    expect(
      await storedLinks("qualified-source"),
      "the writer stored the first target with its namespace and the second without one",
    ).toEqual(["concepts/qualified-target", "qualified-target-two"]);

    const pages = await pagesSide();
    expect(pages.excluded, "a qualified target is reduced to its slug for the membership, so nothing is excluded")
      .toEqual([]);
    expect(
      labels(pages.edges),
      "a stored target that already names its namespace is yielded as stored, never with the prefix applied twice",
    ).toEqual([
      "concepts/qualified-source -> concepts/qualified-target",
      "concepts/qualified-source -> concepts/qualified-target-two",
    ]);
  },
);
