/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/node-candidates.test.ts
 * @description The graph nodes of a compile change set adapted into the engine's
 * pairwise vocabulary: one node becomes a claim, and a node plus its declared
 * class becomes a `node-ontology` pair (T1). Two nodes are never paired with each
 * other: `node-node` is removed (`odd/tasks/node-pass-cull.md` S1). A class
 * without a real definition — a bare name, a blank definition or a generated
 * placeholder — yields no candidate (S2).
 *
 * WHY THIS FILE EXISTS. The engine is pairwise by construction — a contradiction is
 * always between two elements — so accepting nodes is not a second evaluation path,
 * it is an adaptation: `nodeClaimOf` projects one entity into the claim shape the
 * classifier already reads, and `selectNodeCandidates` adapts nodes into the same
 * comparable pairs `selectCandidatePairs` produces for edges. The node rule is silent
 * when it is wrong in the two opposite directions: too narrow and a compile's own
 * entities are never judged, too broad and every entity is billed against every
 * other one.
 *
 * The cap is asserted as a property, never as a snapshot: `totalCandidates` must
 * keep counting what the cap removed, because a bounded list that reports only its
 * own length is indistinguishable from a change set that held nothing else. The
 * pre-cap total is proven by comparing two different caps over the SAME input, so
 * the assertion holds whatever ordering the nodes are visited in.
 *
 * Fixtures are shared with the edge suite (`changeFor`, `fixtureEdge`,
 * `fixedEdgeSource`, `FIXTURE_STACK`, `FIXTURE_MODEL`), and every node is a plain
 * in-memory value: this module is pure, so nothing here sleeps, reaches a vendor or
 * opens a transaction.
 */

import { describe, expect, it } from "vitest";

import {
  FIXTURE_MODEL,
  FIXTURE_STACK,
  changeFor,
  fixtureEdge,
  fixedEdgeSource,
} from "./contradiction-test-fixtures.js";
import { parseContradictionEngineConfig } from "./engine-config.js";
import { runContradictionEngine } from "./evaluate.js";
import { DEFAULT_MAX_CANDIDATE_PAIRS } from "./candidates.js";
import { nodeClaimOf, selectNodeCandidates } from "./node-candidates.js";
import type { NodeClassVocabulary } from "./node-candidates.js";
import { UNDEFINED_TYPE_MARKER } from "../catalog/types.js";
import { validateOntology } from "../ontology.js";
import { scriptedJevClient } from "../jev/doubles.js";

/** One `ontology_entities` node as the compile change set hands it over. */
interface FixtureNode {
  readonly id: string;
  readonly stackId: string;
  readonly name: string;
  readonly type: string;
}

/**
 * One entity node of the fixture stack.
 *
 * @param id - The entity row id.
 * @param name - The entity's stored name.
 * @param type - The entity's declared type.
 * @returns The node, on the fixture stack.
 */
function node(id: string, name: string, type: string): FixtureNode {
  return { id, stackId: FIXTURE_STACK, name, type };
}

/** The one touched policy of the single-entity rules. */
const RETENTION: FixtureNode = node("ent-retention", "retención", "Policy");

/** Two entities of ONE declared type, which no longer form a pair of their own. */
const TWO_POLICIES: readonly FixtureNode[] = [
  RETENTION,
  node("ent-deletion", "borrado", "Policy"),
];

/** The Stack's bare declaration: `Policy` is one class of two, with no definition prose. */
const BARE_ONTOLOGY = validateOntology({
  entityTypes: ["Policy", "Document"],
  relationshipTypes: ["cites"],
});

/** One declared class WITH a real definition, which is what a node-ontology candidate needs (S2). */
const DEFINED_VOCABULARY: NodeClassVocabulary = {
  entityTypes: [
    { name: "Policy", definition: "a binding rule that mandates or forbids behaviour" },
    { name: "Document", definition: "a written artifact that records information" },
  ],
  version: "test-1.0.0",
};

/** The same class as a generated placeholder, the shape `catalogFromOntology` produces (S2). */
const PLACEHOLDER_VOCABULARY: NodeClassVocabulary = {
  entityTypes: [
    {
      name: "Policy",
      definition: `${UNDEFINED_TYPE_MARKER}: "Policy" is an entity type this Stack accepts.`,
    },
  ],
  version: "ontology-derived:test",
};

/** A class whose definition is blank after trimming, which is not a definition either (S2). */
const BLANK_VOCABULARY: NodeClassVocabulary = {
  entityTypes: [{ name: "Policy", definition: "   " }],
};

/** The joined statements of one candidate, so no test depends on which side came first. */
function statementsOf(candidate: {
  readonly left: { readonly statement: string };
  readonly right: { readonly statement: string };
}): string {
  return `${candidate.left.statement} ${candidate.right.statement}`;
}

/**
 * `count` Policy nodes, named so their ids sort in the order they were made.
 *
 * @param count - How many nodes to build.
 * @returns The nodes, all of one declared class.
 */
function manyPolicies(count: number): readonly FixtureNode[] {
  return Array.from({ length: count }, (_, index) =>
    node(`ent-${String(index).padStart(4, "0")}`, `p-${String(index)}`, "Policy"),
  );
}

/**
 * The selection over a population of Policy nodes, under one cap.
 *
 * @param nodes - The population.
 * @param change - The change set that touched all of it.
 * @param maxPairs - The cap to apply, or `undefined` for the default.
 * @returns What the selection admitted and what the ordering produced.
 */
function selectionOf(
  nodes: readonly FixtureNode[],
  change: ReturnType<typeof changeFor>,
  maxPairs?: number,
): ReturnType<typeof selectNodeCandidates> {
  return selectNodeCandidates(
    nodes,
    change,
    DEFINED_VOCABULARY,
    maxPairs === undefined ? {} : { maxPairs },
  );
}

describe("nodeClaimOf: one node becomes one claim (S1, S2)", () => {
  it("states the entity's name and its declared type in the claim it projects", () => {
    const claim = nodeClaimOf(RETENTION);

    expect(claim.statement).toContain("retención");
    expect(claim.statement).toContain("Policy");
  });
});

describe("selectNodeCandidates: nodes adapted into comparable pairs (S2, S3)", () => {
  it("retrieves no node-node pair between two touched entities of one declared type", () => {
    const change = changeFor(["ent-retention", "ent-deletion"]);
    const selection = selectNodeCandidates(TWO_POLICIES, change, DEFINED_VOCABULARY);

    // Each node is compared with its own defined class and never with the other node: two rows of
    // one stored type gave two claims with one predicate, both positive and no object, which no
    // classifier can separate (S3 reversal).
    expect(selection.candidates.map((candidate) => candidate.kind)).toEqual([
      "node-ontology",
      "node-ontology",
    ]);
    expect(selection.totalCandidates).toBe(2);
  });

  it("retrieves nothing for two same-class nodes when no class vocabulary is declared", () => {
    const selection = selectNodeCandidates(TWO_POLICIES, changeFor(["ent-retention", "ent-deletion"]));

    expect(selection.candidates).toEqual([]);
    expect(selection.totalCandidates).toBe(0);
  });

  it("retrieves one node-ontology candidate for a class with a real definition", () => {
    const change = changeFor(["ent-retention"]);
    const first = selectNodeCandidates([RETENTION], change, DEFINED_VOCABULARY);
    const second = selectNodeCandidates([RETENTION], change, DEFINED_VOCABULARY);
    const nodeOntology = first.candidates.filter((candidate) => candidate.kind === "node-ontology");

    expect(nodeOntology).toHaveLength(1);
    const text = statementsOf(nodeOntology[0]!);
    expect(text).toContain("retención");
    expect(text).toContain("Policy");
    expect(text).toContain("binding rule");
    // The pair's identity is stable across runs, which is what keeps a stored finding's id stable.
    expect(second.candidates.map((candidate) => candidate.key)).toEqual(
      first.candidates.map((candidate) => candidate.key),
    );
  });
});

describe("selectNodeCandidates: a definition-less class yields no candidate (S2)", () => {
  it("skips a definition-less bare-name class, so it yields zero node-ontology candidates", () => {
    const selection = selectNodeCandidates([RETENTION], changeFor([RETENTION.id]), BARE_ONTOLOGY);

    expect(selection.candidates).toEqual([]);
    expect(selection.totalCandidates).toBe(0);
  });

  it("skips a generated-placeholder definition, so it yields zero node-ontology candidates", () => {
    const change = changeFor(["ent-retention", "ent-deletion"]);
    const selection = selectNodeCandidates(TWO_POLICIES, change, PLACEHOLDER_VOCABULARY);

    expect(selection.candidates).toEqual([]);
    expect(selection.totalCandidates).toBe(0);
  });

  it("skips a blank definition after trimming, so it yields zero node-ontology candidates", () => {
    const selection = selectNodeCandidates([RETENTION], changeFor([RETENTION.id]), BLANK_VOCABULARY);

    expect(selection.candidates).toEqual([]);
    expect(selection.totalCandidates).toBe(0);
  });
});

describe("selectNodeCandidates: the change set and the pair budget (S1, S2)", () => {
  it("retrieves nothing, and opens no edge source, for a change set that touched nothing", async () => {
    const selection = selectNodeCandidates(TWO_POLICIES, changeFor([]), DEFINED_VOCABULARY);
    const source = fixedEdgeSource([
      fixtureEdge("e1", "uses", "obj-redis"),
      fixtureEdge("e2", "uses", "obj-postgres"),
    ]);
    const result = await runContradictionEngine(
      { change: changeFor([]), source },
      {
        config: parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_ENGINE: "1" }),
        client: scriptedJevClient([]),
        model: FIXTURE_MODEL,
      },
    );

    expect(selection.candidates).toEqual([]);
    expect(selection.totalCandidates).toBe(0);
    expect(result.truncation.totalCandidates).toBe(0);
    expect(source.calls).toBe(0);
  });

  it("bounds the candidates by DEFAULT_MAX_CANDIDATE_PAIRS and still reports the full total", () => {
    const many = manyPolicies(DEFAULT_MAX_CANDIDATE_PAIRS + 1);
    const change = changeFor(many.map((entity) => entity.id));

    const byDefault = selectionOf(many, change);
    const one = selectionOf(many, change, 1);
    const two = selectionOf(many, change, 2);

    expect(byDefault.maxPairs).toBe(DEFAULT_MAX_CANDIDATE_PAIRS);
    expect(byDefault.candidates).toHaveLength(DEFAULT_MAX_CANDIDATE_PAIRS);
    expect(byDefault.totalCandidates).toBeGreaterThan(DEFAULT_MAX_CANDIDATE_PAIRS);
    expect(one.candidates).toHaveLength(1);
    expect(two.candidates).toHaveLength(2);
    expect(two.totalCandidates).toBe(byDefault.totalCandidates);
  });
});
