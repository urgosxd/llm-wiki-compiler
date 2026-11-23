/**
 * @file packages/llmwiki-kg/ts/src/core/rdf/cycle-detection.ts
 * @description Pure, database-free cycle detection over the RDF projection: which declared-acyclic
 * relationship types close a cycle on the stored edges, and what that cycle is.
 *
 * ## Why this is a traversal and not a reasoner (S2, S7)
 *
 * A cycle is a property of the edges the Stack stored, not of an entailment regime: an open-world
 * reasoner will not report one, because it can always imagine an edge that breaks it. So this module
 * walks the quads it was handed and nothing else. It adds no triple, declares no
 * `owl:TransitiveProperty`, and derives no `A→C` from `A→B→C` — a chain is not a cycle, and the
 * traversal is never reused as entailment. The detector is also a pure function of its input: no
 * store, no state between calls, nothing written.
 *
 * ## Why only declared types are measured, one graph at a time (S1, D2)
 *
 * The axiom is declared per relationship type, so the unit of measurement is that type's graph: an
 * edge of a type nobody declared acyclic can never contribute to a violation. A relationship node is
 * in scope only when it carries `rdf:type` equal to {@link relationshipTypeIri} of a declared type —
 * the IRI, never the raw spelling, because the projection percent-encodes the suffix and a type
 * carrying a space or a `#` would otherwise silently match nothing, turning a declared axiom into a
 * linter that measures an empty graph and reports a clean bill of health.
 *
 * ## Why a superseded edge does not participate (S6)
 *
 * A cycle is computed over the edges the model currently asserts, and an edge carrying
 * `ex:supersededAt` is a retracted claim rather than a live one (`db/migration_claim_supersession.sql`:
 * superseded means "no longer current", not "gone"). Reporting a cycle that closes only through a
 * retracted edge would emit a finding nobody can fix — the edge is history — and the human would
 * have to justify it once and carry that decision forever. The converse hazard does not exist: a
 * cycle that needs a retracted edge does not exist in the asserted graph. The exclusion therefore
 * lives HERE and not in `projection.ts`, whose population A9 shares and whose file comment states
 * that superseded rows are projected on purpose.
 *
 * ## Why one finding per strongly connected component (D3)
 *
 * The SCC is the actionable unit: making it acyclic requires removing an edge inside it, and that
 * same work resolves every simple cycle it contains. Reporting the whole simple-cycle set would hand
 * the human N findings for one piece of work. Inside the component the reported cycle is the
 * SHORTEST one through the lexicographically smallest entity id — the smallest id makes the choice
 * independent of the order the rows arrived in, and the shortest cycle is the cheapest to act on and
 * the easiest to read back. Neighbours are visited in sorted order and equal-length candidates are
 * compared element by element, so no tie is ever broken by heap order.
 *
 * ## Why the identity is rotation-invariant but NOT direction-blind (S3, D4)
 *
 * `A→B→C→A`, `B→C→A→B` and `C→A→B→C` are one cycle, so {@link cycleKey} rotates to the smallest id
 * first. Sorting the ids and hashing the set — the `cck:` pair discipline taken one step too far —
 * would map `A→B→C→A` and `A→C→B→A` onto one key and merge two distinct defects into one finding,
 * one of which would then never be reported. Direction is therefore preserved, and two different
 * directed cycles can never share a key.
 *
 * ## Why the traversal is iterative
 *
 * A deep chain is a legal graph, and a recursive DFS blows the stack on one. Both passes below carry
 * an explicit stack, so the depth of the graph costs heap rather than frames.
 */
import type { Quad } from "n3";

import {
  ENTITY_IRI_PREFIX,
  EX_FROM,
  EX_SUPERSEDED_AT,
  EX_TO,
  RDF_TYPE_IRI,
  relationshipTypeIri,
} from "./projection.js";

/** One cycle of one declared acyclic type: the finding identity, and what to change. */
export interface DetectedCycle {
  /** The relationship type whose acyclicity is declared and violated. */
  readonly type: string;
  /** The CLOSED cycle, in order: the first and last entity id are equal (`[A, A]` is a self-loop). */
  readonly path: readonly string[];
}

/** One entity id's outgoing edges within one type, deduplicated and sorted. */
type Adjacency = ReadonlyMap<string, readonly string[]>;

/** A relationship node as it is being read: its fields arrive in whatever order the quads do. */
interface NodeFacts {
  /** The declared acyclic types this node claims; more than one only if the rows say so. */
  acyclicTypes: string[];
  /** The tail entity id, or `null` while no `ex:from` has been read. */
  from: string | null;
  /** The head entity id, or `null` while no `ex:to` has been read. */
  to: string | null;
  /** Whether the row carries `ex:supersededAt`, which retires the edge. */
  superseded: boolean;
}

/** One frame of the iterative depth-first walk that produces the finish order. */
interface Frame {
  readonly node: string;
  index: number;
}

/**
 * The entity id a projected entity IRI names.
 *
 * The projection states an entity as `<entity prefix>{uuid}`, so the id is the suffix — the row's
 * primary key, which is what a human acts on. An IRI outside that prefix is kept whole rather than
 * truncated: it is then still a distinct node, and dropping it would silently remove an edge.
 *
 * @param iri - The term's IRI value.
 * @returns The entity id.
 */
function entityId(iri: string): string {
  return iri.startsWith(ENTITY_IRI_PREFIX) ? iri.slice(ENTITY_IRI_PREFIX.length) : iri;
}

/**
 * Whether a path is already closed, i.e. states its first entity twice.
 *
 * @param path - The path.
 * @returns True when the last element repeats the first.
 */
function isClosed(path: readonly string[]): boolean {
  return path.length >= 2 && path[0] === path[path.length - 1];
}

/**
 * Canonicalise one cycle to the rotation that starts at its smallest entity id.
 *
 * Direction is preserved (D4): only the starting point moves. A closed path — what
 * {@link findCycles} reports — is accepted as well as an open one, and yields the same result, so a
 * caller cannot get a different finding id by trimming the cycle first.
 *
 * @param path - The cycle, open or closed.
 * @returns The rotated open cycle; empty for an empty path.
 */
export function canonicalizeCycle(path: readonly string[]): readonly string[] {
  const open = isClosed(path) ? path.slice(0, -1) : path.slice();
  if (open.length < 2) return open;
  let start = 0;
  for (let index = 1; index < open.length; index += 1) {
    if (open[index]! < open[start]!) start = index;
  }
  return [...open.slice(start), ...open.slice(0, start)];
}

/**
 * The identity of one cycle: `<type>:<id1>-><id2>->...-><id1>`, over the canonical rotation.
 *
 * This string is the finding's identity (S3), so every rotation of one cycle derives one id, and two
 * different directed cycles never derive the same one.
 *
 * @param type - The relationship type.
 * @param path - The cycle, open or closed.
 * @returns The key.
 */
export function cycleKey(type: string, path: readonly string[]): string {
  const canonical = canonicalizeCycle(path);
  if (canonical.length === 0) return `${type}:`;
  return `${type}:${[...canonical, canonical[0]!].join("->")}`;
}

/**
 * Index every relationship node's endpoint, type and supersession stamp by subject IRI.
 *
 * @param quads - The projection's quads, in any order.
 * @param typesByIri - Declared acyclic type IRIs mapped to their stored type names.
 * @returns The facts read, keyed by relationship node IRI.
 */
function indexRelationships(
  quads: readonly Quad[],
  typesByIri: ReadonlyMap<string, string>,
): Map<string, NodeFacts> {
  const nodes = new Map<string, NodeFacts>();
  for (const statement of quads) {
    if (statement.subject.termType !== "NamedNode") continue;
    const key = statement.subject.value;
    let node = nodes.get(key);
    if (node === undefined) {
      node = { acyclicTypes: [], from: null, to: null, superseded: false };
      nodes.set(key, node);
    }
    const predicate = statement.predicate.value;
    const object = statement.object;
    if (predicate === RDF_TYPE_IRI && object.termType === "NamedNode") {
      const declared = typesByIri.get(object.value);
      if (declared !== undefined && !node.acyclicTypes.includes(declared)) {
        node.acyclicTypes.push(declared);
      }
      continue;
    }
    if (predicate === EX_SUPERSEDED_AT) {
      node.superseded = true;
      continue;
    }
    if (object.termType !== "NamedNode") continue;
    if (predicate === EX_FROM) node.from = entityId(object.value);
    else if (predicate === EX_TO) node.to = entityId(object.value);
  }
  return nodes;
}

/**
 * Record one directed edge, giving both endpoints an entry so every node is a key.
 *
 * @param edges - The adjacency under construction.
 * @param from - The tail entity id.
 * @param to - The head entity id.
 */
function addEdge(edges: Map<string, Set<string>>, from: string, to: string): void {
  const tail = edges.get(from) ?? new Set<string>();
  tail.add(to);
  edges.set(from, tail);
  if (!edges.has(to)) edges.set(to, new Set<string>());
}

/**
 * The graph of ONE declared acyclic type: only the edges that participate.
 *
 * A relationship node contributes when it claims that type, states both endpoints, and is not
 * superseded. The result's keys and every neighbour list are sorted, so the quad order cannot reach
 * the traversal (determinism).
 *
 * @param nodes - The indexed relationship nodes.
 * @param type - The declared acyclic type to build the graph for.
 * @returns The adjacency, with an entry for every node the type mentions.
 */
function adjacencyOf(nodes: ReadonlyMap<string, NodeFacts>, type: string): Adjacency {
  const edges = new Map<string, Set<string>>();
  for (const node of nodes.values()) {
    if (!node.acyclicTypes.includes(type)) continue;
    if (node.from === null || node.to === null || node.superseded) continue;
    addEdge(edges, node.from, node.to);
  }
  const adjacency = new Map<string, readonly string[]>();
  for (const id of [...edges.keys()].sort()) {
    adjacency.set(id, [...edges.get(id)!].sort());
  }
  return adjacency;
}

/**
 * The order in which an iterative depth-first walk finishes its nodes.
 *
 * @param adjacency - The graph.
 * @returns The nodes, each after every node reachable from it.
 */
function finishOrder(adjacency: Adjacency): readonly string[] {
  const visited = new Set<string>();
  const order: string[] = [];
  for (const start of [...adjacency.keys()].sort()) {
    if (visited.has(start)) continue;
    visited.add(start);
    const stack: Frame[] = [{ node: start, index: 0 }];
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!;
      const next = adjacency.get(frame.node)?.[frame.index];
      if (next === undefined) {
        order.push(frame.node);
        stack.pop();
        continue;
      }
      frame.index += 1;
      if (visited.has(next)) continue;
      visited.add(next);
      stack.push({ node: next, index: 0 });
    }
  }
  return order;
}

/**
 * The graph with every edge reversed, its neighbour lists sorted.
 *
 * @param adjacency - The graph.
 * @returns The reversed adjacency.
 */
function reversedAdjacency(adjacency: Adjacency): Adjacency {
  const reverse = new Map<string, Set<string>>();
  for (const node of adjacency.keys()) reverse.set(node, new Set<string>());
  for (const [node, neighbours] of adjacency) {
    for (const neighbour of neighbours) reverse.get(neighbour)?.add(node);
  }
  const reversed = new Map<string, readonly string[]>();
  for (const id of [...reverse.keys()].sort()) {
    reversed.set(id, [...reverse.get(id)!].sort());
  }
  return reversed;
}

/**
 * The component reachable from one node over the reversed graph, walked iteratively.
 *
 * @param root - The node to grow the component from.
 * @param reverse - The reversed graph.
 * @param assigned - Nodes already given to a component; mutated as this one grows.
 * @returns The component's nodes, in discovery order.
 */
function componentFrom(root: string, reverse: Adjacency, assigned: Set<string>): readonly string[] {
  const component: string[] = [];
  const stack = [root];
  assigned.add(root);
  while (stack.length > 0) {
    const node = stack.pop()!;
    component.push(node);
    for (const previous of reverse.get(node) ?? []) {
      if (assigned.has(previous)) continue;
      assigned.add(previous);
      stack.push(previous);
    }
  }
  return component;
}

/**
 * Kosaraju's decomposition, run iteratively: a node and its ancestors share a component exactly when
 * each reaches the other.
 *
 * @param adjacency - The graph.
 * @returns One entry per strongly connected component, singletons included.
 */
function stronglyConnectedComponents(adjacency: Adjacency): readonly (readonly string[])[] {
  const order = finishOrder(adjacency);
  const reverse = reversedAdjacency(adjacency);
  const assigned = new Set<string>();
  const components: (readonly string[])[] = [];
  for (let index = order.length - 1; index >= 0; index -= 1) {
    const root = order[index]!;
    if (assigned.has(root)) continue;
    components.push(componentFrom(root, reverse, assigned));
  }
  return components;
}

/**
 * The open path from the root down to one node, walked up the parent chain and reversed.
 *
 * @param node - The node reached.
 * @param root - The node the search started at.
 * @param parents - Each discovered node's discovery parent.
 * @returns The path, starting at the root.
 */
function pathTo(node: string, root: string, parents: ReadonlyMap<string, string>): readonly string[] {
  const path = [node];
  let current = node;
  while (current !== root) {
    const parent = parents.get(current);
    if (parent === undefined) break;
    path.push(parent);
    current = parent;
  }
  return path.reverse();
}

/**
 * Order two strings the way a reader orders them, rather than by code unit accident.
 *
 * @param left - The first string.
 * @param right - The second string.
 * @returns Negative when `left` orders first, positive when `right` does, zero when equal.
 */
function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * Compare two paths element by element, so equal-length candidates never tie by insertion order.
 *
 * @param left - The first path.
 * @param right - The second path.
 * @returns Negative when `left` orders first, positive when `right` does, zero when equal.
 */
function comparePaths(left: readonly string[], right: readonly string[]): number {
  const limit = Math.min(left.length, right.length);
  for (let index = 0; index < limit; index += 1) {
    if (left[index] !== right[index]) return compareText(left[index]!, right[index]!);
  }
  return left.length - right.length;
}

/**
 * The shortest open path from the root back to the root, among the nodes already discovered.
 *
 * @param root - The cycle's smallest entity id.
 * @param discovered - Nodes in breadth-first discovery order.
 * @param parents - Each discovered node's discovery parent.
 * @param adjacency - The graph.
 * @returns The shortest path, or `null` when no discovered node returns to the root.
 */
function bestReturnPath(
  root: string,
  discovered: readonly string[],
  parents: ReadonlyMap<string, string>,
  adjacency: Adjacency,
): readonly string[] | null {
  let best: readonly string[] | null = null;
  for (const node of discovered) {
    if (!(adjacency.get(node) ?? []).includes(root)) continue;
    const candidate = pathTo(node, root, parents);
    if (best === null || candidate.length < best.length) {
      best = candidate;
      continue;
    }
    if (candidate.length === best.length && comparePaths(candidate, best) < 0) best = candidate;
  }
  return best;
}

/**
 * The shortest cycle through one node, restricted to its component.
 *
 * Breadth-first from the root over the component's nodes only: a path that leaves the component can
 * never return to it, so restricting is not a heuristic. The root's own distance is zero, which makes
 * a self-loop the length-one answer it is (S5) without a case of its own.
 *
 * @param root - The component's smallest entity id.
 * @param members - Every entity id of the component.
 * @param adjacency - The graph.
 * @returns The open path from the root back to the root, or `null` when none returns.
 */
function shortestCycleThrough(
  root: string,
  members: ReadonlySet<string>,
  adjacency: Adjacency,
): readonly string[] | null {
  const parents = new Map<string, string>();
  const seen = new Set<string>([root]);
  const discovered: string[] = [root];
  for (let cursor = 0; cursor < discovered.length; cursor += 1) {
    const node = discovered[cursor]!;
    for (const next of adjacency.get(node) ?? []) {
      if (!members.has(next) || seen.has(next)) continue;
      seen.add(next);
      parents.set(next, node);
      discovered.push(next);
    }
  }
  return bestReturnPath(root, discovered, parents, adjacency);
}

/**
 * The one cycle reported for one component: the shortest through its smallest id, closed.
 *
 * @param component - The component's entity ids.
 * @param adjacency - The graph.
 * @returns The closed cycle, or `null` for a singleton with no self-edge.
 */
function cycleInComponent(
  component: readonly string[],
  adjacency: Adjacency,
): readonly string[] | null {
  const sorted = [...component].sort();
  const root = sorted[0]!;
  const open = shortestCycleThrough(root, new Set(sorted), adjacency);
  return open === null ? null : [...open, root];
}

/**
 * Every cycle of one declared acyclic type.
 *
 * @param nodes - The indexed relationship nodes.
 * @param type - The declared acyclic type.
 * @returns One closed cycle per component that holds one.
 */
function cyclesOfType(nodes: ReadonlyMap<string, NodeFacts>, type: string): readonly DetectedCycle[] {
  const adjacency = adjacencyOf(nodes, type);
  const cycles: DetectedCycle[] = [];
  for (const component of stronglyConnectedComponents(adjacency)) {
    const path = cycleInComponent(component, adjacency);
    if (path !== null) cycles.push({ type, path });
  }
  return cycles;
}

/**
 * Find the cycles of every declared acyclic relationship type over the projected quads.
 *
 * Pure (S7): it reads the quads, writes nothing, derives no edge and keeps no state. Findings are
 * returned sorted by {@link cycleKey}, so the result depends on neither the quad order nor the order
 * of `acyclicTypes`.
 *
 * @param input - The projection's quads and the relationship types declared acyclic.
 * @returns One finding per cycle, in a deterministic order; empty when nothing is declared.
 */
export function findCycles(input: {
  readonly quads: readonly Quad[];
  readonly acyclicTypes: readonly string[];
}): readonly DetectedCycle[] {
  const declared = [...new Set(input.acyclicTypes)].sort();
  const typesByIri = new Map(declared.map((type) => [relationshipTypeIri(type).value, type]));
  const nodes = indexRelationships(input.quads, typesByIri);
  const found = declared.flatMap((type) => cyclesOfType(nodes, type));
  return [...found].sort((left, right) =>
    compareText(cycleKey(left.type, left.path), cycleKey(right.type, right.path)),
  );
}
