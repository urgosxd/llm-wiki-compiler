/**
 * @file packages/llmwiki-kg/ts/src/core/rdf/cycle-detection.test.ts
 * @description The pins of the pure cycle detector: what counts as a cycle, one finding per defect,
 * and one identity per directed cycle.
 *
 * ## Why every case is built from quads and nothing else
 *
 * The detector reads the projection and writes nothing (S7), so its whole input is a quad array and
 * a list of declared acyclic types. Building those quads with `n3`'s `DataFactory` and the exported
 * IRI helpers means these cases need no database, no container and no child process: a red here is
 * about the traversal, never about the environment. It also means the fixture states exactly the
 * vocabulary the projection states — a type triple carrying `relationshipTypeIri(type)`, not the raw
 * string — so a detector that matched the raw spelling would fail here on a type carrying a space.
 *
 * ## Why the assertions name the path and the type, never only a count
 *
 * A count is satisfied by the wrong cycle. Every case below compares the whole result — how many
 * findings, of which type, over which ordered path — because the two defects this file exists to
 * catch are both invisible to a count: a detector that reports `A→C→B→A` for the cycle
 * `A→B→C→A` reports one finding too (D4), and a detector that reports the longest cycle in a
 * component reports one finding too (D3).
 *
 * ## Why one test per rule, and why the rules are named in the titles
 *
 * The specs are numbered, so the cases are: a later change that moves one rule should fail a test
 * whose name says which rule it moved.
 *
 * - S3 / D4 — rotation invariance, and direction NOT folded away.
 * - S5 — a self-loop is a cycle of length one.
 * - S1 / D2 — only the declared types are measured, per type.
 * - S6 — a superseded edge does not participate; the same graph without the stamp is a cycle.
 * - S7 / D6 — a chain is not a cycle, and nothing is derived from it.
 * - S2 / D2 — a re-convergence that never closes, and a closure crossing into an undeclared type,
 *   are not cycles; and four different cycle shapes keep four different keys.
 * - D3 — one finding per component, and the reported cycle is the shortest one through the
 *   smallest id.
 * - Determinism — the result cannot depend on quad order.
 * - D2 — two disjoint cycles are two findings.
 * - Dangling endpoints — a relationship missing an endpoint belongs to another axis.
 */
import { DataFactory } from "n3";
import type { Quad } from "n3";
import { describe, expect, it } from "vitest";

import { canonicalizeCycle, cycleKey, findCycles } from "./cycle-detection.js";
import {
  EX_FROM,
  EX_RELATIONSHIP,
  EX_SUPERSEDED_AT,
  EX_TO,
  RDF_TYPE_IRI,
  XSD_DATE_TIME_IRI,
  entityIri,
  relationshipIri,
  relationshipTypeIri,
} from "./projection.js";

const { literal, namedNode, quad } = DataFactory;

/** The declared acyclic type most cases use. */
const TYPE = "dependsOn";

/** A second relationship type, declared in the ontology but NOT declared acyclic. */
const OTHER_TYPE = "contains";

/** One relationship row reduced to what a case cares about. */
interface EdgeSpec {
  readonly from: string;
  readonly to: string;
  readonly superseded?: boolean;
}

/**
 * The quads one relationship row states, spelled exactly as `projection.ts` spells them.
 *
 * The row id is derived from the endpoints, so a case names entities and nothing else: two cases
 * that say the same edge say the same quads.
 *
 * @param type - The relationship type as stored.
 * @param spec - The edge.
 * @returns Five quads, or six when the row is superseded.
 */
function relationshipQuads(type: string, spec: EdgeSpec): Quad[] {
  const subject = relationshipIri(`${type}-${spec.from}-${spec.to}`);
  const rdfType = namedNode(RDF_TYPE_IRI);
  const quads = [
    quad(subject, rdfType, namedNode(EX_RELATIONSHIP)),
    quad(subject, rdfType, relationshipTypeIri(type)),
    quad(subject, namedNode(EX_FROM), entityIri(spec.from)),
    quad(subject, namedNode(EX_TO), entityIri(spec.to)),
  ];
  if (spec.superseded === true) {
    const stamp = literal("2026-01-02T03:04:05.000000Z", namedNode(XSD_DATE_TIME_IRI));
    quads.push(quad(subject, namedNode(EX_SUPERSEDED_AT), stamp));
  }
  return quads;
}

/**
 * The quads of a whole graph of one type.
 *
 * @param type - The relationship type every edge carries.
 * @param specs - The edges.
 * @returns Every quad of every edge, in the order given.
 */
function graphOf(type: string, specs: readonly EdgeSpec[]): Quad[] {
  return specs.flatMap((spec) => relationshipQuads(type, spec));
}

/** The three rotations of `A→B→C→A`, as a detector would hand them back before canonicalising. */
const ROTATIONS: readonly (readonly string[])[] = [
  ["A", "B", "C"],
  ["B", "C", "A"],
  ["C", "A", "B"],
];

describe("cycle identity", () => {
  it("S3/D4 gives one key to every rotation and refuses to fold direction away", () => {
    const canonical = cycleKey(TYPE, ROTATIONS[0]!);

    expect(canonical).toBe("dependsOn:A->B->C->A");
    expect(cycleKey(TYPE, ROTATIONS[1]!)).toBe(canonical);
    expect(cycleKey(TYPE, ROTATIONS[2]!)).toBe(canonical);

    // The detector reports CLOSED paths, so the key must accept that form too — and give the same
    // string, or a finding id derived from it would change the moment the caller stopped trimming.
    expect(cycleKey(TYPE, ["A", "B", "C", "A"])).toBe(canonical);

    // The reversed cycle is a DIFFERENT defect: sorting and hashing the id set would merge the two.
    expect(cycleKey(TYPE, ["A", "C", "B"])).toBe("dependsOn:A->C->B->A");
    expect(cycleKey(TYPE, ["A", "C", "B"])).not.toBe(canonical);

    // The canonical form starts at the smallest id and keeps the direction it was given.
    expect(canonicalizeCycle(["B", "C", "A"])).toEqual(["A", "B", "C"]);
    expect(canonicalizeCycle(["A", "C", "B"])).toEqual(["A", "C", "B"]);
  });
});

describe("S5 self-loops", () => {
  it("S5 reports a self-loop as a cycle of length one, not as nothing", () => {
    const found = findCycles({
      quads: graphOf(TYPE, [{ from: "A", to: "A" }]),
      acyclicTypes: [TYPE],
    });

    expect(found).toEqual([{ type: TYPE, path: ["A", "A"] }]);
  });

});

describe("S1/D2 per-type measurement", () => {
  it("S1/D2 measures each declared acyclic type only, and never an undeclared one", () => {
    const found = findCycles({
      quads: [
        ...graphOf(TYPE, [
          { from: "X", to: "Y" },
          { from: "Y", to: "X" },
        ]),
        ...graphOf(OTHER_TYPE, [
          { from: "P", to: "Q" },
          { from: "Q", to: "P" },
        ]),
      ],
      acyclicTypes: [TYPE],
    });

    expect(found).toEqual([{ type: TYPE, path: ["X", "Y", "X"] }]);
  });

  it("S1/D2 matches a type by its IRI, so a space or '#' in the name is still measured", () => {
    // The projection percent-encodes the type into its IRI, so a detector comparing the raw
    // spelling against the type triple's object would measure an empty graph and call it clean.
    const encoded = "depends on #1";

    const found = findCycles({
      quads: graphOf(encoded, [
        { from: "A", to: "B" },
        { from: "B", to: "A" },
      ]),
      acyclicTypes: [encoded],
    });

    expect(found).toEqual([{ type: encoded, path: ["A", "B", "A"] }]);
  });
});

describe("S6 supersession", () => {
  it("S6 does not let a superseded edge participate in a cycle", () => {
    const cycle: readonly EdgeSpec[] = [
      { from: "A", to: "B" },
      { from: "B", to: "C" },
      { from: "C", to: "A" },
    ];
    const everyEdgeSuperseded = cycle.map((spec) => ({ ...spec, superseded: true }));
    const oneEdgeSuperseded = cycle.map((spec, index) =>
      index === 1 ? { ...spec, superseded: true } : spec,
    );

    expect(
      findCycles({ quads: graphOf(TYPE, everyEdgeSuperseded), acyclicTypes: [TYPE] }),
    ).toEqual([]);
    expect(
      findCycles({ quads: graphOf(TYPE, oneEdgeSuperseded), acyclicTypes: [TYPE] }),
    ).toEqual([]);

    // The same graph with the stamp absent IS the cycle — so the zero above is the exclusion at
    // work, not a detector that cannot see `A→B→C→A` at all.
    expect(findCycles({ quads: graphOf(TYPE, cycle), acyclicTypes: [TYPE] })).toEqual([
      { type: TYPE, path: ["A", "B", "C", "A"] },
    ]);
  });

});

describe("S7 no entailment", () => {
  it("S7 reports nothing for a chain, and derives no edge from it", () => {
    const found = findCycles({
      quads: graphOf(TYPE, [
        { from: "A", to: "B" },
        { from: "B", to: "C" },
      ]),
      acyclicTypes: [TYPE],
    });

    expect(found).toEqual([]);
  });

});

describe("invented cycles (S2, D2)", () => {
  it("reports no cycle for a diamond, and none for a cycle closed through another type", () => {
    // A diamond re-converges at D but never returns to its start: reading that as a cycle would
    // make every shared dependency a defect.
    expect(
      findCycles({
        quads: graphOf(TYPE, [
          { from: "A", to: "B" },
          { from: "A", to: "C" },
          { from: "B", to: "D" },
          { from: "C", to: "D" },
        ]),
        acyclicTypes: [TYPE],
      }),
    ).toEqual([]);

    // Only A->B is an edge of the declared type, so no cycle of that type exists: an edge of a
    // type nobody declared acyclic never completes a violation (D2).
    expect(
      findCycles({
        quads: [
          ...graphOf(TYPE, [{ from: "A", to: "B" }]),
          ...graphOf(OTHER_TYPE, [{ from: "B", to: "A" }]),
        ],
        acyclicTypes: [TYPE],
      }),
    ).toEqual([]);
  });

  it("keeps a self-loop, a two-cycle and both three-cycles on four distinct keys (S3, D4)", () => {
    // Four different defects need four identities: a key that folded any two of them together
    // would silently drop one from the report.
    const keys = [
      cycleKey(TYPE, ["A", "A"]),
      cycleKey(TYPE, ["A", "B"]),
      cycleKey(TYPE, ["A", "B", "C"]),
      cycleKey(TYPE, ["A", "C", "B"]),
    ];
    expect(keys).toEqual([
      `${TYPE}:A->A`,
      `${TYPE}:A->B->A`,
      `${TYPE}:A->B->C->A`,
      `${TYPE}:A->C->B->A`,
    ]);
    expect(new Set(keys).size).toBe(4);
  });
});

describe("D3 one finding per component", () => {
  it("D3 reports one finding per component, over the shortest cycle through its smallest id", () => {
    const found = findCycles({
      quads: graphOf(TYPE, [
        // One component, two cycles sharing `A`: `A→B→A` and `A→C→D→A`.
        { from: "A", to: "B" },
        { from: "B", to: "A" },
        { from: "A", to: "C" },
        { from: "C", to: "D" },
        { from: "D", to: "A" },
      ]),
      acyclicTypes: [TYPE],
    });

    expect(found).toEqual([{ type: TYPE, path: ["A", "B", "A"] }]);
  });

});

describe("D2 disjoint cycles", () => {
  it("D2 reports two disjoint cycles as two findings, in a deterministic order", () => {
    const quads = graphOf(TYPE, [
      { from: "C", to: "D" },
      { from: "D", to: "C" },
      { from: "A", to: "B" },
      { from: "B", to: "A" },
    ]);

    const expected = [
      { type: TYPE, path: ["A", "B", "A"] },
      { type: TYPE, path: ["C", "D", "C"] },
    ];
    expect(findCycles({ quads, acyclicTypes: [TYPE] })).toEqual(expected);
    expect(findCycles({ quads: [...quads].reverse(), acyclicTypes: [TYPE] })).toEqual(expected);
  });

});

describe("dangling endpoints", () => {
  it("skips a relationship node that is missing an endpoint", () => {
    const complete = graphOf(TYPE, [
      { from: "A", to: "B" },
      { from: "B", to: "A" },
    ]);
    const withoutTo = relationshipQuads(TYPE, { from: "B", to: "A" }).filter(
      (statement) => statement.predicate.value !== EX_TO,
    );
    const withoutFrom = relationshipQuads(TYPE, { from: "A", to: "B" }).filter(
      (statement) => statement.predicate.value !== EX_FROM,
    );

    const found = findCycles({
      quads: [...complete, ...withoutTo, ...withoutFrom],
      acyclicTypes: [TYPE],
    });

    expect(found).toEqual([{ type: TYPE, path: ["A", "B", "A"] }]);
  });

});

describe("determinism", () => {
  it("determinism gives a byte-identical result for the same quads in another order", () => {
    const quads = [
      ...graphOf(TYPE, [
        { from: "B", to: "C" },
        { from: "C", to: "A" },
        { from: "A", to: "B" },
        { from: "E", to: "E" },
      ]),
      ...graphOf(OTHER_TYPE, [
        { from: "P", to: "Q" },
        { from: "Q", to: "P" },
      ]),
    ];
    const declared = [OTHER_TYPE, TYPE];

    const reference = JSON.stringify(findCycles({ quads, acyclicTypes: declared }));
    const reversed = JSON.stringify(findCycles({ quads: [...quads].reverse(), acyclicTypes: declared }));
    const rotated = JSON.stringify(
      findCycles({ quads: [...quads.slice(9), ...quads.slice(0, 9)], acyclicTypes: declared }),
    );

    expect(reference).toBe(
      JSON.stringify([
        { type: OTHER_TYPE, path: ["P", "Q", "P"] },
        { type: TYPE, path: ["A", "B", "C", "A"] },
        { type: TYPE, path: ["E", "E"] },
      ]),
    );
    expect(reversed).toBe(reference);
    expect(rotated).toBe(reference);
  });
});
