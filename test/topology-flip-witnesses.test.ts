/**
 * @file T6c — the THREE witnesses T3 relocated, restored to the PRESENCE they assert.
 *
 * ## Why these cases exist, and why the file-mode re-pins are NOT replaced
 *
 * T3 re-pinned three cases to "no graph without a projection" in FILE mode. That was honest, and it
 * witnessed the ABSENCE: a file-mode run has no projection, so nothing in it could show the behaviour
 * the flip installs. Each case below stages its state through the PRODUCTION seam over the harness's
 * OWN Stack — `stageFlipCorpus` writes the pages through `createPageWriteSink` and runs
 * `resolveAndApplyLinks` with `createPageTopologyEmitter`, and the tables are materialized by the
 * projector — so the graph under assertion comes from `readWikiGraphEdges` ->
 * `readWikiTopologyRows` and never from a hand-built object.
 *
 * The re-pins REMAIN, and neither family replaces the other: the re-pins witness that no body
 * fallback exists, these witness that the projection IS served, and both statements are true at
 * once. Deleting the re-pins because these pass would delete the only witness of S2's deletion;
 * deleting these because the re-pins pass would leave S15's "both keep working wherever a projection
 * exists" unwitnessed.
 *
 * Serves S2 (membership is the projection's, never the body's) and S15 (the surfaces that READ a
 * graph: the payload `/api/graph` serves, and the context pack's `graph-neighbor` reasons).
 *
 * ## One reason per case
 *
 * A witness that cannot fail is not a witness, so each case's doc comment names the ONE production
 * change that would break it. Mutation evidence for all three is recorded in L10, taken on a scratch
 * copy of the worktree with every mutated file restored byte-exactly afterwards.
 *
 * ## No wall clock, no external service
 *
 * Counts and reasons are asserted; no duration is. Every corpus root is `mkdtemp` outside the
 * worktree and `useWikiCase`'s teardown removes it per case, so a failing assertion leaves nothing
 * behind. `topChunks: 0` keeps semantic retrieval out of the packs below — it returns before
 * touching any store, so no embedding file or provider can move a token count.
 */
import { expect, it } from "vitest";

import { createKgPostgresHarness } from "./fixtures/kg-postgres.js";
import { useWikiCase } from "./fixtures/wiki-case.js";
import {
  CAPTURE_CORPUS,
  stageFlipCorpus,
  stageOrphanedTargetState,
  type CorpusPage,
} from "./fixtures/wiki-flip-surfaces.js";
import { buildViewerSnapshot } from "../packages/wiki/src/viewer/snapshot.js";
import { buildContextPack } from "../packages/wiki/src/context/build.js";
import { wikiPageId } from "../packages/wiki/src/dimensions/wiki/page-topology-identity.js";
import type { StackAuthority } from "../packages/wiki/src/dimensions/stack-authority.js";
import type { ContextPack } from "../packages/wiki/src/context/types.js";

const harness = await createKgPostgresHarness("topology-flip-witnesses");
const rootOf = useWikiCase(harness, "topology-flip-witnesses-");

/** The environment naming the Stack these cases build: what production passes at boot. */
const ENV = { AKS_STACK_ID: harness.stackId, AKS_DATABASE_URL: harness.url };

/** The authority that same boot resolved, handed to the snapshot as its sibling reads take it. */
const AUTHORITY: StackAuthority = { kind: "stack", stackId: harness.stackId };

/** A budget that admits the whole pack, so no trimming can stand between a peer and its reason. */
const WIDE_BUDGET = 50_000;

/**
 * How far below a pack's own estimate the trimming case asks for room.
 *
 * Larger than the budget block's own digit-count adjustment (a character or two, i.e. one token) and
 * far smaller than ONE primary entry weighs, so the shortfall is genuinely the peer's slot. The case
 * asserts the drop, so a margin that stopped trimming would fail loudly rather than pass.
 */
const TRIM_MARGIN = 16;

/** The projected target whose PAGE row is removed while the log keeps the edge naming it. */
const REMOVED_TARGET = wikiPageId("beta-topic");

/**
 * Two primaries connected by a wikilink, which is the population the annotation is about.
 *
 * The titles are mirror images on purpose: the resolver wraps a plain-text mention of a real page's
 * TITLE into a wikilink, so a title that is a prefix of the other ("Alpha Beta" inside "Alpha Beta
 * Two") would add a second edge nobody declared. Neither body below names the other page's title, so
 * the ONE edge is the wikilink stated here.
 */
const LINKED_PAIR: readonly CorpusPage[] = [
  { slug: "alpha", title: "Alpha Beta", prose: "The first page cites [[alpha-beta-two|Beta Alpha]] here." },
  { slug: "alpha-beta-two", title: "Beta Alpha", prose: "The second page stands alone." },
];

/** The pair's ids, named once so an assertion and the edge it comes from cannot drift. */
const PAIR = [wikiPageId("alpha"), wikiPageId("alpha-beta-two")] as const;

/**
 * Refuse to continue without a database: an unreachable harness proves nothing.
 *
 * Called at the TOP of every case, before any assertion, so a missing database is a failure that
 * says why instead of a green suite that returned early.
 */
function requireDatabase(): void {
  expect(harness.reachable, "no database reached this worker: the Stack-backed witness is void").toBe(
    true,
  );
}

/**
 * Build the context pack over the Stack, exactly as production does.
 *
 * `buildContextPack` resolves the Stack from the environment it is given and builds the snapshot
 * through `buildViewerSnapshot`, so the pack's graph is the projection's — nothing here passes a
 * graph in, and there is no option that could.
 *
 * @param root - The scratch root the corpus was staged into.
 * @param budget - The pack's token budget.
 * @returns The pack, as the CLI/MCP surface would serve it.
 */
async function packOverLinkedPair(root: string, budget: number): Promise<ContextPack> {
  return await buildContextPack({
    root, env: ENV, prompt: "alpha beta", budget, topPages: 2, topChunks: 0,
  });
}

/** Stage the linked pair through the production seam, so the log and rows are a compile's own. */
async function stageLinkedPair(root: string): Promise<void> {
  await stageFlipCorpus({ harness, root, corpus: LINKED_PAIR });
}

/**
 * A ghost node over the graph payload: the projection names a target no page backs.
 *
 * Post-flip a ghost can only exist that way — the state a page REMOVAL leaves when the log keeps the
 * edge. The corpus is staged THROUGH the production seam (pages and edges first), and only then is
 * the target's page row removed, so the edge being witnessed is the emitter's own artefact and not a
 * row inserted to make a ghost appear.
 *
 * The payload asserted is the one `/api/graph` serves: the route serializes `snapshot.graph` from the
 * frozen startup snapshot with no per-request computation.
 *
 * The body's own reading of the same target plays no part, and the case says so with the one field
 * that tells the two derivations apart: the payload's `danglingLinks` carries the author's typed
 * text (`display: "Beta Topic"`), while the node is titled with the SLUG its projected id carries
 * (`beta-topic`). A body-derived ghost used the typed text as its label, so the label is the
 * discriminator and it is asserted on both sides at once.
 *
 * The single production change that breaks it: `buildGhostNodes` taking its population or its label
 * from the page bodies again (`page.danglingLinks`), which titles the node `Beta Topic` instead of
 * `beta-topic`.
 */
const GHOST_CASE =
  "serves a dangling node titled by the projection for an edge whose target page row is gone";

it(GHOST_CASE, async () => {
  requireDatabase();
  const root = rootOf();
  await stageOrphanedTargetState({
    harness, root, corpus: CAPTURE_CORPUS, removedSlug: "beta-topic",
  });
  const snapshot = await buildViewerSnapshot(root, ENV, AUTHORITY);
  const dangling = snapshot.graph.nodes.filter((node) => node.isDangling === true);
  expect(snapshot.graph.available, "a projection was read, so a graph is served").toBe(true);
  expect(
    dangling.map((node) => node.id),
    "the ghost is the PROJECTION's target: the edge page_links still holds",
  ).toEqual([REMOVED_TARGET]);
  expect(
    dangling[0],
    "a ghost is a dangling node, titled by the slug its projected id carries",
  ).toMatchObject({ kind: "dangling", title: "beta-topic", slug: "beta-topic", directory: "concepts" });
  const survivor = snapshot.pages.find((page) => page.id === wikiPageId("alpha-topic"));
  const asTheBodyReadsIt = (survivor?.danglingLinks ?? []).find((link) => link.slug === "beta-topic");
  expect(
    asTheBodyReadsIt?.display,
    "the payload still carries the body's OWN reading of that target, with the author's words",
  ).toBe("Beta Topic");
});

/**
 * The POSITIVE `graph-neighbor` annotation: two linked primaries, over a real projection.
 *
 * This is the case no file-mode fixture can produce: in file mode there is no projection, so the
 * annotation has no graph to be earned from and the re-pinned case correctly asserts its absence.
 *
 * The single production change that breaks it: `annotateGraphNeighbors` returning `primary`
 * unchanged (or `finalizeBudget` passing `graph: null`), which leaves both peers without the reason.
 */
const POSITIVE_CASE = "tags BOTH connected primaries with graph-neighbor over a real projection";

it(POSITIVE_CASE, async () => {
  requireDatabase();
  const root = rootOf();
  await stageLinkedPair(root);
  const snapshot = await buildViewerSnapshot(root, ENV, AUTHORITY);
  expect(snapshot.graph.available, "the pack's graph is the projection, and it is served").toBe(true);
  expect(
    snapshot.graph.edges.map((edge) => [edge.source, edge.target]),
    "the wikilink the pages' bodies state is the one edge the projection holds",
  ).toEqual([[PAIR[0], PAIR[1]]]);
  const pack = await packOverLinkedPair(root, WIDE_BUDGET);
  expect(pack.primary.map((entry) => entry.id).sort()).toEqual([...PAIR].sort());
  expect(
    pack.primary.map((entry) => entry.reasons.includes("graph-neighbor")),
    "each connected primary carries the reason the graph earns it",
  ).toEqual([true, true]);
});

/**
 * Budget trimming drops a connected peer, and the annotation follows the graph out.
 *
 * The premise is asserted INSIDE the case rather than assumed: at the pack's own estimate both peers
 * fit and both carry the reason, so the tight run cannot pass by never annotating anything.
 *
 * The single production change that breaks it: `reconcileGraphNeighborReasons` leaving the reason in
 * place after `trimToBudget` removed the peer, which would keep `graph-neighbor` on a page with no
 * connected primary left to justify it.
 */
const TRIMMING_CASE =
  "drops the connected peer and its graph-neighbor reason when the budget admits only one";

it(TRIMMING_CASE, async () => {
  requireDatabase();
  const root = rootOf();
  await stageLinkedPair(root);
  const roomy = await packOverLinkedPair(root, WIDE_BUDGET);
  const fit = roomy.budget.estimatedTokens;
  const exact = await packOverLinkedPair(root, fit);
  expect(exact.primary, "the premise: at the pack's own estimate BOTH peers fit").toHaveLength(2);
  expect(exact.budget.trimmedSections, "and nothing was trimmed to make them fit").toEqual([]);
  expect(
    exact.primary.every((entry) => entry.reasons.includes("graph-neighbor")),
    "the reason was there to be dropped, so this case cannot pass by never annotating",
  ).toBe(true);
  const tight = await packOverLinkedPair(root, fit - TRIM_MARGIN);
  expect(tight.primary, "the budget admits one peer, so the other is absent").toHaveLength(1);
  expect(tight.budget.trimmedSections, "and the trimming says which section paid").toContain(
    "primary",
  );
  expect(
    tight.primary[0].reasons,
    "the annotation follows the graph: the survivor has no connected peer left to justify it",
  ).not.toContain("graph-neighbor");
});
