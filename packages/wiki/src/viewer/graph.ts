/**
 * Graph data builder for the viewer's `#/graph` route.
 *
 * Converts the flat `DefaultViewerPage[]` list from the startup snapshot plus the wiki topology
 * PROJECTION's edges into an adjacency representation suitable for D3 force-directed rendering.
 * Called once by `buildViewerSnapshot` — the result is frozen in the snapshot and served directly
 * by `/api/graph` with no per-request computation.
 *
 * ## The supplied edges are the ONLY source of membership
 *
 * Nothing here parses a body, reads a link column or falls back to one: the edge set arrives as a
 * required positional argument, supplied by `buildViewerSnapshot` / `evaluateGraphHealth` from
 * `wiki.page_links` (via `readWikiTopologyRows`). A page's body-derived link fields are still
 * populated by the viewer collector for its OWN consumers (`api-pages.ts`, `server.ts`) and are
 * deliberately ignored here — a body is not authority for this graph.
 */

import { resolvePageKind } from "./page-fields.js";
import type { DefaultViewerPage } from "./types.js";
import type {
  GraphData,
  GraphEdge,
  GraphNode,
  GraphNodeId,
  GraphTopologyEdge,
  PageId,
} from "./types.js";
import type { EntityId } from "../profile/types.js";

/**
 * A wikilink edge with CONCRETE `PageId` endpoints, once the supplied projection has been re-keyed
 * into the graph's own id space. A subtype of the public {@link GraphEdge} (whose endpoints are
 * widened to {@link GraphNodeId} for typed relation edges), so the wikilink builders stay
 * `PageId`-keyed and the default path never touches an `EntityId`. Assignable to `GraphEdge[]` at
 * the construction boundary.
 */
interface WikilinkEdge {
  source: PageId;
  target: PageId;
}

/**
 * Minimal typed-entity-page input for {@link buildGraphData}: just the identity
 * (`id`/`slug`/`directory`) plus the declared `entityType` and optional display
 * `title`. A trimmed shape (not the full collector `EntityPage`) so the graph
 * builder stays decoupled from frontmatter/body and the call site can pass a
 * cheap projection.
 */
export interface EntityPageNode {
  /** Branded `<entityType>/<slug>` identity; the node's key. */
  id: EntityId;
  /** Declared profile entity type, e.g. `"person"`. */
  entityType: string;
  /** Validated filename stem. */
  slug: string;
  /** Source directory the entity page lives in. */
  directory: string;
  /** Display title; falls back to `slug` when absent. */
  title?: string;
}

/**
 * Minimal typed-relation input for {@link buildGraphData}: the relation `type`
 * plus its two entity endpoints. Becomes one directed edge (`from`→`to`) tagged
 * with `edgeKind: "relation"` / `relationType`. The optional `direction` field
 * comes from the profile's relation-type def and is carried through to the edge
 * so the client can distinguish symmetric (undirected) from directed edges.
 */
export interface RelationEdge {
  /** Relation-type id (a key of `profile.relations`). */
  type: string;
  /** `from` endpoint entity id. */
  from: EntityId;
  /** `to` endpoint entity id. */
  to: EntityId;
  /** Relation-type directionality from the profile def (additive; absent → client treats as directed). */
  direction?: "directed" | "symmetric";
}

/**
 * Optional, ADDITIVE typed-graph inputs. When both are ABSENT or empty (every project without typed
 * entity pages, and every relation-less profile) {@link buildGraphData} appends no typed node and
 * no relation edge, and no existing node/edge field is perturbed.
 *
 * NOTE what this is not: an alternative source of WIKILINK edges. The wiki edge set is the required
 * second parameter, so there is no option, flag or default that can put a body-derived edge back
 * into the graph.
 */
export interface GraphBuildOptions {
  /** Typed entity pages to surface as nodes (CLP 4b). */
  entityPages?: EntityPageNode[];
  /** Typed relations to surface as edges (CLP 4b). */
  relations?: RelationEdge[];
}

/**
 * The graph a run serves when it has NO topology projection to read.
 *
 * ONE helper, so the unavailable shape is stated once instead of being re-spelled by each caller
 * (`buildViewerSnapshot`, `evaluateGraphHealth`) that has no edges to give. `available: false` with
 * both collections empty is the honest answer for a state that was never read: not a graph with no
 * edges, but no graph. There is no body fallback behind this function, and its callers must not
 * invent one.
 *
 * @returns The unavailable graph: `{ available: false, nodes: [], edges: [] }`.
 */
export function unavailableGraphData(): GraphData {
  return { available: false, nodes: [], edges: [] };
}

/**
 * Build graph adjacency data from the page list and the topology PROJECTION's edges.
 *
 * The page list supplies NODE membership and nothing else; every edge is one the caller supplied,
 * and an edge whose target is not in the page set becomes a ghost node (`isDangling: true`) so a
 * broken target still renders as a broken target rather than vanishing. Real-node out-degree counts
 * only edges that land on a real page, so a dangling out-edge does not inflate its source's degree.
 *
 * @param pages - The page corpus; node membership stays the page set.
 * @param edges - The projected edge set, in the projection's `concepts/<slug>` spelling. REQUIRED:
 *   an absent or optional edge source is the flag this flip deletes.
 * @param opts - Additive typed-graph inputs, if any.
 * @returns The graph, with `available: true` because a projection was read to produce it.
 */
export function buildGraphData(
  pages: DefaultViewerPage[],
  edges: readonly GraphTopologyEdge[],
  opts?: GraphBuildOptions,
): GraphData {
  const pageIds = new Set<PageId>(pages.map((p) => p.id));
  const wikilinkEdges = projectEdges(edges);
  const inDegreeMap = buildInDegreeMap(wikilinkEdges);
  const outDegreeMap = buildOutDegreeMap(wikilinkEdges, pageIds);
  const realNodes = pages.map((p) => buildNode(p, inDegreeMap, outDegreeMap));
  const ghostNodes = buildGhostNodes(wikilinkEdges, pageIds, inDegreeMap);
  const base: GraphData = { available: true, nodes: [...realNodes, ...ghostNodes], edges: wikilinkEdges };
  return appendTypedGraph(base, pageIds, opts);
}

/**
 * Append typed entity nodes + relation edges to the wikilink-only `base`,
 * additively. Returns `base` UNCHANGED (same object, byte-identical) when no
 * typed inputs are present. Relation endpoints with no backing entity node and
 * no page become ghost nodes so a dangling relation stays expansion-safe.
 */
function appendTypedGraph(
  base: GraphData,
  pageIds: ReadonlySet<PageId>,
  opts?: GraphBuildOptions,
): GraphData {
  const entityPages = opts?.entityPages ?? [];
  const relations = opts?.relations ?? [];
  if (entityPages.length === 0 && relations.length === 0) return base;
  const relationDegree = buildRelationDegreeMap(relations);
  const entityNodes = buildEntityNodes(entityPages, relationDegree);
  const relationEdges = buildRelationEdges(relations);
  const knownIds = collectKnownNodeIds(pageIds, base.nodes, entityNodes);
  const relationGhosts = buildRelationGhostNodes(relations, knownIds, relationDegree);
  return {
    available: base.available,
    nodes: [...base.nodes, ...entityNodes, ...relationGhosts],
    edges: [...base.edges, ...relationEdges],
  };
}

/**
 * Re-key the supplied projection edges into the graph's `PageId` space.
 *
 * The projection already stores qualified ids (`concepts/<slug>`, the spelling `wiki.page_links`
 * carries), so the only work is narrowing the row type's `string` to the branded id every node
 * carries. Nothing is re-spelled, normalised or resolved here: a second spelling of one fact is
 * how a comparison against the projection stops being a comparison.
 */
function projectEdges(edges: readonly GraphTopologyEdge[]): WikilinkEdge[] {
  return edges.map((edge) => ({
    source: edge.fromPageId as PageId,
    target: edge.toPageId as PageId,
  }));
}

/**
 * Ghost nodes for every projected edge whose target is not a page.
 *
 * The population is DERIVED FROM THE SUPPLIED EDGES ONLY. It used to include the page's
 * body-derived dangling targets too, which is why the old label carried the author's typed text:
 * with the body no longer in this graph there is no display text to carry, so a ghost's title is
 * its slug, and a ghost exists exactly when the projection names a target no page backs (the
 * label is a vocabulary `concepts/<slug>` id, so the deleted `ghostId` synthesis had nothing left
 * to do).
 */
function buildGhostNodes(
  edges: WikilinkEdge[],
  pageIds: Set<PageId>,
  inDegreeMap: Map<PageId, number>,
): GraphNode[] {
  const seen = new Set<PageId>();
  const ghosts: GraphNode[] = [];
  for (const { target } of edges) {
    if (pageIds.has(target) || seen.has(target)) continue;
    seen.add(target);
    const [directory, ...rest] = target.split("/");
    ghosts.push({
      id: target,
      title: rest.join("/"),
      slug: rest.join("/"),
      directory,
      kind: "dangling",
      degree: inDegreeMap.get(target) ?? 0,
      isDangling: true,
    });
  }
  return ghosts;
}

function buildInDegreeMap(edges: WikilinkEdge[]): Map<PageId, number> {
  const map = new Map<PageId, number>();
  for (const edge of edges) {
    map.set(edge.target, (map.get(edge.target) ?? 0) + 1);
  }
  return map;
}

/**
 * Tally each page's out-degree from the SUPPLIED edges, counting only edges that land on a real
 * page.
 *
 * The previous rule was the same one applied to the page's body-derived outgoing targets — only a
 * target backed by a page counted — and it survives verbatim: an out-edge to a ghost is not a
 * link to a page, so it does not raise its source's degree. Only the edge SOURCE changed: it is
 * now the projection, not the body.
 */
function buildOutDegreeMap(
  edges: WikilinkEdge[],
  pageIds: ReadonlySet<PageId>,
): Map<PageId, number> {
  const map = new Map<PageId, number>();
  for (const edge of edges) {
    if (!pageIds.has(edge.target)) continue;
    map.set(edge.source, (map.get(edge.source) ?? 0) + 1);
  }
  return map;
}

function buildNode(
  page: DefaultViewerPage,
  inDegreeMap: Map<PageId, number>,
  outDegreeMap: Map<PageId, number>,
): GraphNode {
  const outDegree = outDegreeMap.get(page.id) ?? 0;
  const inDegree = inDegreeMap.get(page.id) ?? 0;
  const kind = resolvePageKind(page.frontmatter);
  return {
    id: page.id,
    title: page.title,
    slug: page.slug,
    directory: page.pageDirectory,
    kind,
    degree: outDegree + inDegree,
  };
}

/** Tally every relation's incident degree per endpoint id (both `from` and `to`). */
function buildRelationDegreeMap(relations: RelationEdge[]): Map<GraphNodeId, number> {
  const map = new Map<GraphNodeId, number>();
  for (const rel of relations) {
    map.set(rel.from, (map.get(rel.from) ?? 0) + 1);
    map.set(rel.to, (map.get(rel.to) ?? 0) + 1);
  }
  return map;
}

/**
 * Build one typed entity node per entity page, sorted by `EntityId` so the
 * appended block has a deterministic, rank-stable order independent of the
 * collector's iteration order. Degree comes only from relation edges, so it
 * cannot perturb wikilink-node degree. `kind` carries the `entityType` and the
 * `nodeKind`/`entityType` discriminators mark it as typed.
 */
function buildEntityNodes(
  entityPages: EntityPageNode[],
  relationDegree: ReadonlyMap<GraphNodeId, number>,
): GraphNode[] {
  return [...entityPages]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((page) => ({
      id: page.id,
      title: page.title ?? page.slug,
      slug: page.slug,
      directory: page.directory,
      kind: page.entityType,
      degree: relationDegree.get(page.id) ?? 0,
      nodeKind: "entity" as const,
      entityType: page.entityType,
    }));
}

/** Map each relation to one relation-tagged edge (`from`→`to`), carrying direction when supplied. */
function buildRelationEdges(relations: RelationEdge[]): GraphEdge[] {
  return relations.map((rel) => ({
    source: rel.from,
    target: rel.to,
    edgeKind: "relation" as const,
    relationType: rel.type,
    ...(rel.direction !== undefined ? { direction: rel.direction } : {}),
  }));
}

/** Collect every id that already has a backing node (pages, ghosts, entity nodes). */
function collectKnownNodeIds(
  pageIds: ReadonlySet<PageId>,
  baseNodes: GraphNode[],
  entityNodes: GraphNode[],
): Set<GraphNodeId> {
  const known = new Set<GraphNodeId>(pageIds);
  for (const node of baseNodes) known.add(node.id);
  for (const node of entityNodes) known.add(node.id);
  return known;
}

/**
 * Synthesise a ghost node for any relation endpoint with no backing entity node
 * and no page — reusing the `isDangling` ghost mechanism so a dangling relation
 * appears as a broken target rather than breaking expansion. Deterministic
 * order: sorted by id, first-seen deduped. Directory/slug are derived from the
 * `<entityType>/<slug>` endpoint shape.
 */
function buildRelationGhostNodes(
  relations: RelationEdge[],
  knownIds: ReadonlySet<GraphNodeId>,
  relationDegree: ReadonlyMap<GraphNodeId, number>,
): GraphNode[] {
  const missing = new Set<GraphNodeId>();
  for (const rel of relations) {
    if (!knownIds.has(rel.from)) missing.add(rel.from);
    if (!knownIds.has(rel.to)) missing.add(rel.to);
  }
  return [...missing].sort((a, b) => a.localeCompare(b)).map((id) => {
    const [directory, ...rest] = id.split("/");
    const slug = rest.join("/");
    return {
      id,
      title: slug,
      slug,
      directory,
      kind: "dangling",
      degree: relationDegree.get(id) ?? 0,
      isDangling: true,
    };
  });
}
