/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/antisymmetric-pairs.test.ts
 * @description The unordered endpoint-set candidate pass, enabled only for relationship types the
 * Stack's ontology declares antisymmetric (S1, S5): opposite-direction edges of a declared type
 * become candidates, an undeclared type never pairs this way, the current `from\0type` pass keeps
 * its keys and order byte-for-byte, and a pair both passes see is emitted once.
 *
 * WHY THIS FILE EXISTS. The probe arm at 0a89e93f showed the current pairing key emits the two
 * functional ONB-01 pairs and nothing for the CU-01 `PRECEDES` two-way pair, because a reversal has
 * two subjects and the current key groups by ONE subject. The unordered endpoint-set key closes that
 * gap ONLY where the declaration says a two-way edge is impossible: a two-way `PART_OF` may be a
 * true statement, so an undeclared type must never be paired this way.
 *
 * Every case drives the pure selector (`selectCandidatePairs` / `candidatePairs`) or the engine with
 * a scripted client: no database and no vendor.
 */
import { describe, expect, it } from "vitest";

import { candidatePairs, selectCandidatePairs } from "./candidates.js";
import { parseContradictionEngineConfig } from "./engine-config.js";
import { runContradictionEngine } from "./evaluate.js";
import {
  FIXTURE_MODEL,
  contradictionAnswer,
  fixedEdgeSource as fixedSource,
} from "./contradiction-test-fixtures.js";
import { scriptedJevClient } from "../jev/doubles.js";
import type { ClaimForce } from "../claim-force.js";
import type { GraphChange, RelationshipEdge } from "./types.js";

const STACK = "stack-1";

/** One edge with only the fields the selector reads spelled out. */
function edge(
  id: string,
  fromEntityId: string,
  type: string,
  toEntityId: string,
  options: { readonly force?: ClaimForce; readonly stackId?: string } = {},
): RelationshipEdge {
  return {
    id,
    stackId: options.stackId ?? STACK,
    fromEntityId,
    toEntityId,
    type,
    ...(options.force === undefined
      ? {}
      : { polarity: options.force.polarity, modality: options.force.modality }),
  };
}

/** The compile change set for one stack. */
function changeForTouched(
  touchedEntityIds: readonly string[],
  stackId: string = STACK,
): GraphChange {
  return { stackId, touchedEntityIds, writtenRelationships: 0 };
}

/** The `PRECEDES` reversal pair of the CU-01 probe: activo → firma and firma → activo. */
function precedesReversal(): readonly RelationshipEdge[] {
  return [
    edge("e1", "activo", "PRECEDES", "firma"),
    edge("e2", "firma", "PRECEDES", "activo"),
  ];
}

describe("unordered endpoint-set pass: declared antisymmetric types only", () => {
  it("pairs opposite-direction edges of a declared antisymmetric type", () => {
    const selection = selectCandidatePairs(precedesReversal(), changeForTouched(["activo"]), {
      antisymmetricRelationshipTypes: ["PRECEDES"],
    });

    expect(selection.totalCandidates).toBe(1);
    expect(selection.candidates).toHaveLength(1);
    const [candidate] = selection.candidates;
    expect(candidate?.key).toBe("stack-1|PRECEDES|activo|firma|e1|e2");
    expect(candidate?.touchedEdge.id).toBe("e1");
    expect(candidate?.peerEdge.id).toBe("e2");
  });
});

describe("the unordered pass stays off for undeclared types", () => {
  it("does not pair the reversal when the declared list is absent, empty or names another type", () => {
    const edges = precedesReversal();
    const change = changeForTouched(["activo"]);

    expect(selectCandidatePairs(edges, change).totalCandidates).toBe(0);
    expect(
      selectCandidatePairs(edges, change, { antisymmetricRelationshipTypes: [] }).totalCandidates,
    ).toBe(0);
    expect(
      selectCandidatePairs(edges, change, { antisymmetricRelationshipTypes: ["PART_OF"] })
        .totalCandidates,
    ).toBe(0);
  });

  it("does not pair a two-cycle of an undeclared type and pairs it once declared", () => {
    const edges = [
      edge("p1", "A", "PART_OF", "B"),
      edge("p2", "B", "PART_OF", "A"),
    ];

    expect(
      selectCandidatePairs(edges, changeForTouched(["A"]), {
        antisymmetricRelationshipTypes: ["PRECEDES"],
      }).totalCandidates,
    ).toBe(0);

    const declared = selectCandidatePairs(edges, changeForTouched(["A"]), {
      antisymmetricRelationshipTypes: ["PART_OF"],
    });
    expect(declared.totalCandidates).toBe(1);
    expect(declared.candidates[0]?.key).toBe("stack-1|PART_OF|A|B|p1|p2");
  });
});

describe("dedupe on edge ids, and the same-direction class", () => {
  it("emits a force-opposed same-object pair of a declared type exactly once, under the current key", () => {
    const edges = [
      edge("e1", "activo", "PRECEDES", "firma", {
        force: { polarity: "positive", modality: "required" },
      }),
      edge("e2", "activo", "PRECEDES", "firma", {
        force: { polarity: "negative", modality: "required" },
      }),
    ];
    const change = changeForTouched(["activo"]);

    const withoutDeclaration = selectCandidatePairs(edges, change);
    const withDeclaration = selectCandidatePairs(edges, change, {
      antisymmetricRelationshipTypes: ["PRECEDES"],
    });

    expect(withoutDeclaration.totalCandidates).toBe(1);
    expect(withDeclaration.totalCandidates).toBe(1);
    expect(withDeclaration.candidates.map((candidate) => candidate.key)).toEqual(
      withoutDeclaration.candidates.map((candidate) => candidate.key),
    );
  });

  it("never emits identical-direction duplicate edges, even for a declared antisymmetric type", () => {
    const edges = [
      edge("e1", "activo", "PRECEDES", "firma", {
        force: { polarity: "positive", modality: "required" },
      }),
      edge("e2", "activo", "PRECEDES", "firma", {
        force: { polarity: "positive", modality: "required" },
      }),
    ];

    expect(
      candidatePairs(edges, changeForTouched(["activo"]), {
        antisymmetricRelationshipTypes: ["PRECEDES"],
      }),
    ).toEqual([]);
  });
});

describe("two reversal pairs over one endpoint set", () => {
  it("get distinct 6-segment keys while the current pair keeps its 7-segment key", () => {
    const pos: ClaimForce = { polarity: "positive", modality: "required" };
    const neg: ClaimForce = { polarity: "negative", modality: "required" };
    const edges = [
      edge("e1", "activo", "PRECEDES", "firma", { force: pos }),
      edge("e2", "activo", "PRECEDES", "firma", { force: neg }),
      edge("e3", "firma", "PRECEDES", "activo"),
    ];
    const selection = selectCandidatePairs(edges, changeForTouched(["activo"]), {
      antisymmetricRelationshipTypes: ["PRECEDES"],
    });

    const keys = selection.candidates.map((candidate) => candidate.key);
    expect(selection.totalCandidates).toBe(3);
    expect(new Set(keys).size).toBe(3);
    expect(keys).toContain(
      "stack-1|activo|PRECEDES|firma|firma|negative:required|positive:required",
    );
    const unordered = keys.filter((key) => key.startsWith("stack-1|PRECEDES|"));
    expect(unordered).toEqual([
      "stack-1|PRECEDES|activo|firma|e1|e3",
      "stack-1|PRECEDES|activo|firma|e2|e3",
    ]);
    expect(unordered.every((key) => key.split("|").length === 6)).toBe(true);
  });
});

describe("the current from\\0type key is preserved", () => {
  const MIXED = [
    edge("e1", "collaborator", "HAS", "activo"),
    edge("e2", "collaborator", "HAS", "schedule (horario)"),
    edge("e3", "hr", "ACTS_IN", "assign schedule"),
    edge("e4", "hr", "ACTS_IN", "activate collaborator"),
    edge("e5", "activo", "PRECEDES", "firma"),
    edge("e6", "firma", "PRECEDES", "activo"),
  ];
  const TOUCHED = ["collaborator", "hr", "activo"];

  it("keeps the two functional ONB-01 pairs with the same keys when the declaration is present", () => {
    const candidates = candidatePairs(MIXED, changeForTouched(TOUCHED), {
      antisymmetricRelationshipTypes: ["PRECEDES"],
    });

    expect(candidates.map((candidate) => candidate.key)).toEqual([
      "stack-1|PRECEDES|activo|firma|e5|e6",
      "stack-1|collaborator|HAS|activo|schedule (horario)",
      "stack-1|hr|ACTS_IN|activate collaborator|assign schedule",
    ]);
  });

  it("is byte-identical to today when the declaration is absent or empty", () => {
    const change = changeForTouched(TOUCHED);
    const expected = [
      "stack-1|collaborator|HAS|activo|schedule (horario)",
      "stack-1|hr|ACTS_IN|activate collaborator|assign schedule",
    ];

    const absent = candidatePairs(MIXED, change);
    const empty = candidatePairs(MIXED, change, { antisymmetricRelationshipTypes: [] });

    expect(absent.map((candidate) => candidate.key)).toEqual(expected);
    expect(empty).toEqual(absent);
  });
});

describe("the unordered pair key", () => {
  it("is order-independent, deterministic and distinct from current-pass keys", () => {
    const [forward, reverse] = precedesReversal();

    const one = candidatePairs([forward!, reverse!], changeForTouched(["activo"]), {
      antisymmetricRelationshipTypes: ["PRECEDES"],
    });
    const other = candidatePairs([reverse!, forward!], changeForTouched(["activo"]), {
      antisymmetricRelationshipTypes: ["PRECEDES"],
    });

    expect(one[0]?.key).toBe("stack-1|PRECEDES|activo|firma|e1|e2");
    expect(other[0]?.key).toBe(one[0]?.key);
    expect(one[0]?.key.split("|")).toHaveLength(6);
    expect(one[0]?.key).not.toBe("stack-1|collaborator|HAS|activo|schedule (horario)");
  });

  it("is unique across distinct unordered endpoint pairs", () => {
    const edges = [
      edge("e1", "A", "PRECEDES", "B"),
      edge("e2", "B", "PRECEDES", "A"),
      edge("e3", "C", "PRECEDES", "D"),
      edge("e4", "D", "PRECEDES", "C"),
      edge("e5", "E", "PRECEDES", "F"),
      edge("e6", "F", "PRECEDES", "E"),
    ];

    const keys = candidatePairs(edges, changeForTouched(["A", "B", "C", "D", "E", "F"]), {
      antisymmetricRelationshipTypes: ["PRECEDES"],
    }).map((candidate) => candidate.key);

    expect(keys).toEqual([
      "stack-1|PRECEDES|A|B|e1|e2",
      "stack-1|PRECEDES|C|D|e3|e4",
      "stack-1|PRECEDES|E|F|e5|e6",
    ]);
    expect(new Set(keys).size).toBe(3);
  });
});

describe("scoping, ranking and the ceiling", () => {
  it("never crosses stacks and still requires a touched endpoint", () => {
    const otherStack = [
      edge("e1", "activo", "PRECEDES", "firma", { stackId: "stack-2" }),
      edge("e2", "firma", "PRECEDES", "activo", { stackId: "stack-2" }),
    ];
    const declared = { antisymmetricRelationshipTypes: ["PRECEDES"] };

    expect(selectCandidatePairs(otherStack, changeForTouched(["activo"]), declared).totalCandidates).toBe(0);
    expect(
      selectCandidatePairs(precedesReversal(), changeForTouched(["someone-else"]), declared)
        .totalCandidates,
    ).toBe(0);
  });

  it("caps the result deterministically and never exceeds maxPairs", () => {
    const edges = Array.from({ length: 5 }, (_, index) => {
      const lower = `a${String(index)}`;
      const upper = `z${String(index)}`;
      return [
        edge(`f${String(index)}`, lower, "PRECEDES", upper),
        edge(`r${String(index)}`, upper, "PRECEDES", lower),
      ];
    }).flat();
    const change = changeForTouched(edges.map((row) => row.fromEntityId));
    const options = { antisymmetricRelationshipTypes: ["PRECEDES"], maxPairs: 2 };

    const capped = selectCandidatePairs(edges, change, options);
    const reversed = selectCandidatePairs([...edges].reverse(), change, options);

    expect(capped.maxPairs).toBe(2);
    expect(capped.totalCandidates).toBe(5);
    expect(capped.candidates).toHaveLength(2);
    expect(capped.candidates.map((candidate) => candidate.key)).toEqual([
      "stack-1|PRECEDES|a0|z0|f0|r0",
      "stack-1|PRECEDES|a1|z1|f1|r1",
    ]);
    expect(reversed.candidates.map((candidate) => candidate.key)).toEqual(
      capped.candidates.map((candidate) => candidate.key),
    );
  });
});

describe("plumbing: the declared list reaches the candidate computation", () => {
  const ENABLED = parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_ENGINE: "1" });

  async function runEngine(antisymmetricRelationshipTypes?: readonly string[]) {
    const client = scriptedJevClient([contradictionAnswer(0.9)]);
    const result = await runContradictionEngine(
      {
        change: changeForTouched(["activo"]),
        source: fixedSource(precedesReversal()),
        ...(antisymmetricRelationshipTypes === undefined
          ? {}
          : { antisymmetricRelationshipTypes }),
      },
      { config: ENABLED, client, model: FIXTURE_MODEL },
    );
    return { result, requests: client.requests.length };
  }

  it("runContradictionEngine forwards the declaration to the selector", async () => {
    const declared = await runEngine(["PRECEDES"]);
    const absent = await runEngine();

    expect(declared.result.truncation.totalCandidates).toBe(1);
    expect(declared.result.assessments).toHaveLength(1);
    expect(declared.requests).toBe(1);
    expect(absent.result.truncation.totalCandidates).toBe(0);
    expect(absent.result.assessments).toEqual([]);
    expect(absent.requests).toBe(0);
  });
});

describe("T2 verifier regression probes (S1)", () => {
  const D = { antisymmetricRelationshipTypes: ["PRECEDES"] };
  const pos: ClaimForce = { polarity: "positive", modality: "required" };
  const neg: ClaimForce = { polarity: "negative", modality: "required" };

  it("admits a declared reversal even with identical forces", () => {
    const edges = [
      edge("e1", "A", "PRECEDES", "B", { force: pos }),
      edge("e2", "B", "PRECEDES", "A", { force: pos }),
    ];
    expect(selectCandidatePairs(edges, changeForTouched(["A"]), D).totalCandidates).toBe(1);
  });

  it("excludes self-loops from the unordered pass", () => {
    const dup = [
      edge("e1", "A", "PRECEDES", "A", { force: pos }),
      edge("e2", "A", "PRECEDES", "A", { force: pos }),
    ];
    expect(selectCandidatePairs(dup, changeForTouched(["A"]), D).totalCandidates).toBe(0);
    const opp = [
      edge("e1", "A", "PRECEDES", "A", { force: pos }),
      edge("e2", "A", "PRECEDES", "A", { force: neg }),
    ];
    const sel = selectCandidatePairs(opp, changeForTouched(["A"]), D);
    expect(sel.totalCandidates).toBe(1);
    expect(sel.candidates[0]?.key).toBe(
      "stack-1|A|PRECEDES|A|A|negative:required|positive:required",
    );
  });

  it("emits the force-opposed same-object pair once under the exact 7-segment key", () => {
    const edges = [
      edge("e1", "activo", "PRECEDES", "firma", { force: pos }),
      edge("e2", "activo", "PRECEDES", "firma", { force: neg }),
    ];
    const sel = selectCandidatePairs(edges, changeForTouched(["activo"]), D);
    expect(sel.totalCandidates).toBe(1);
    expect(sel.candidates[0]?.key).toBe(
      "stack-1|activo|PRECEDES|firma|firma|negative:required|positive:required",
    );
  });
});
