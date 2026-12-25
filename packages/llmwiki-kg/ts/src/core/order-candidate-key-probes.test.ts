/**
 * @file packages/llmwiki-kg/ts/src/core/order-candidate-key-probes.test.ts
 * @description Independent verifier probes for the ordering-candidate-key feature (S1, S2, S3, S5).
 *
 * These probes deliberately re-derive the feature's boundary behaviour from the outside, so a
 * later refactor that keeps each single-path test green still has to keep the contract these
 * probes pin: the unordered endpoint-set key pairs ONLY declared antisymmetric types (order
 * independent, self-loop and same-direction excluded), the dedupe rule is non-vacuous (an overlap
 * between the two passes is emitted once, under the current key), the two functional current-key
 * pairs survive the declaration, the ontology declaration round-trips through validation, the
 * stored row and the HTTP boundary with exact 422 messages and no row mutation, and `firmas`
 * folds to `firma` with the 15-key vocabulary pin.
 *
 * The baseline byte-identity check the scratch verifier ran against a git-extracted module is
 * intentionally absent: committed tests never read git history.
 */
import { describe, expect, it, beforeEach } from "vitest";
import request from "supertest";
import { sql } from "drizzle-orm";

import { candidatePairs, selectCandidatePairs } from "./contradiction/candidates.js";
import { validateOntology } from "./ontology.js";
import { defaultOntology, withDefaultVocabulary } from "./default_ontology.js";
import { readStackOntology, toStoredOntology } from "./stack_ontology.js";
import { canonicalEntityName } from "./catalog/canonical-entity.js";
import { CANONICAL_ENTITY_NAMES } from "./catalog/default_catalog.js";
import type { ClaimForce } from "./claim-force.js";
import type { GraphChange, RelationshipEdge } from "./contradiction/types.js";
import {
  buildApp, database, deleteFixtureRows, skipReason, uniqueDomain, useDomainPrefix,
} from "../routes/stacks-harness.js";

useDomainPrefix("verifyock");

const msg = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  return "NO_THROW";
};

function edge(
  id: string, from: string, type: string, to: string,
  options: { readonly force?: ClaimForce; readonly stackId?: string } = {},
): RelationshipEdge {
  return {
    id,
    stackId: options.stackId ?? "s1",
    fromEntityId: from,
    toEntityId: to,
    type,
    ...(options.force === undefined ? {} : { polarity: options.force.polarity, modality: options.force.modality }),
  };
}
const changeFor = (touched: readonly string[], stackId = "s1"): GraphChange =>
  ({ stackId, touchedEntityIds: touched, writtenRelationships: 0 });
const POS: ClaimForce = { polarity: "positive", modality: "required" };
const NEG: ClaimForce = { polarity: "negative", modality: "required" };

/** Pre-cap candidate count for one graph, optionally gated on a declared antisymmetry list. */
const total = (
  edges: readonly RelationshipEdge[],
  change: GraphChange,
  declared?: readonly string[],
): number =>
  selectCandidatePairs(
    edges,
    change,
    declared === undefined ? {} : { antisymmetricRelationshipTypes: declared },
  ).totalCandidates;

describe("S1: unordered endpoint-set key, declared types only", () => {
  it("pairs an opposite-direction PRECEDES pair only when PRECEDES is declared", () => {
    const edges = [edge("e1", "activo", "PRECEDES", "firma"), edge("e2", "firma", "PRECEDES", "activo")];
    const change = changeFor(["activo"]);
    expect(total(edges, change)).toBe(0);
    expect(total(edges, change, [])).toBe(0);
    const on = selectCandidatePairs(edges, change, { antisymmetricRelationshipTypes: ["PRECEDES"] });
    expect(on.totalCandidates).toBe(1);
    expect(on.candidates[0]?.key).toBe("s1|PRECEDES|activo|firma|e1|e2");
    // order independence: reversed input array yields the same key
    const swapped = selectCandidatePairs([...edges].reverse(), change, { antisymmetricRelationshipTypes: ["PRECEDES"] });
    expect(swapped.candidates.map((c) => c.key)).toEqual(["s1|PRECEDES|activo|firma|e1|e2"]);
  });

  it("never pairs a 2-cycle of an undeclared type (PART_OF)", () => {
    const edges = [edge("p1", "A", "PART_OF", "B"), edge("p2", "B", "PART_OF", "A")];
    expect(selectCandidatePairs(edges, changeFor(["A"]), { antisymmetricRelationshipTypes: ["PRECEDES"] }).totalCandidates).toBe(0);
    expect(selectCandidatePairs(edges, changeFor(["A"]), { antisymmetricRelationshipTypes: ["PART_OF"] }).totalCandidates).toBe(1);
  });

  it("excludes self-loops and identical-direction duplicates even when declared", () => {
    const loop = [edge("l1", "A", "PRECEDES", "A"), edge("l2", "A", "PRECEDES", "A")];
    expect(candidatePairs(loop, changeFor(["A"]), { antisymmetricRelationshipTypes: ["PRECEDES"] })).toEqual([]);
    const dup = [
      edge("d1", "activo", "PRECEDES", "firma", { force: POS }),
      edge("d2", "activo", "PRECEDES", "firma", { force: POS }),
    ];
    expect(candidatePairs(dup, changeFor(["activo"]), { antisymmetricRelationshipTypes: ["PRECEDES"] })).toEqual([]);
  });

});

describe("S1: dedupe rule when both passes produce the same pair", () => {
  it("dedupes non-vacuously: overlap emitted once under the current key while the unordered pass is active", () => {
    // (a) force-opposed same-object pair: BOTH keys would produce it.
    // (b) reversal pair: ONLY the unordered pass produces it.
    const edges = [
      edge("e1", "activo", "PRECEDES", "firma", { force: POS }),
      edge("e2", "activo", "PRECEDES", "firma", { force: NEG }),
      edge("e3", "firma", "PRECEDES", "activo"),
    ];
    const change = changeFor(["activo"]);
    const base = selectCandidatePairs(edges, change);
    const withDecl = selectCandidatePairs(edges, change, { antisymmetricRelationshipTypes: ["PRECEDES"] });
    expect(base.totalCandidates).toBe(1);
    // 1 current-key pair + 2 reversal pairs; the (e1,e2) overlap is emitted ONCE only
    expect(withDecl.totalCandidates).toBe(3);
    const keys = withDecl.candidates.map((c) => c.key);
    expect(keys).toContain("s1|activo|PRECEDES|firma|firma|negative:required|positive:required");
    expect(keys.filter((k) => k === "s1|activo|PRECEDES|firma|firma|negative:required|positive:required")).toHaveLength(1);
    expect(keys).not.toContain("s1|PRECEDES|activo|firma|e1|e2");
    expect(keys).toContain("s1|PRECEDES|activo|firma|e1|e3");
    expect(keys).toContain("s1|PRECEDES|activo|firma|e2|e3");
    expect(new Set(keys).size).toBe(3);
    // pure overlap: a declared force-opposed same-object pair alone is emitted once, under the current key
    const onlyOverlap = selectCandidatePairs(edges.slice(0, 2), change, { antisymmetricRelationshipTypes: ["PRECEDES"] });
    expect(onlyOverlap.totalCandidates).toBe(1);
  });
});

describe("S1: current-key pairs preserved under a declaration", () => {
  it("preserves the two functional ONB-01 pairs when the declaration is active", () => {
    const edges = [
      edge("e1", "collaborator", "HAS", "activo"),
      edge("e2", "collaborator", "HAS", "schedule (horario)"),
      edge("e3", "hr", "ACTS_IN", "assign schedule"),
      edge("e4", "hr", "ACTS_IN", "activate collaborator"),
    ];
    const got = candidatePairs(edges, changeFor(["collaborator", "hr"]), { antisymmetricRelationshipTypes: ["PRECEDES"] });
    expect(got.map((c) => c.key).sort()).toEqual([
      "s1|collaborator|HAS|activo|schedule (horario)",
      "s1|hr|ACTS_IN|activate collaborator|assign schedule",
    ]);
  });
});

describe("S2: ontology declaration contract", () => {
  const BASE = { entityTypes: ["ACTIVO", "FIRMA"], relationshipTypes: ["PRECEDES", "IS_PART_OF", "DEPENDS_ON"] };

  it("states the three exact refusal messages", () => {
    for (const bad of ["x", 42, {}, null]) {
      expect(msg(() => validateOntology({ ...BASE, antisymmetricRelationshipTypes: bad })))
        .toBe('ontology field "antisymmetricRelationshipTypes" must be an array');
    }
    for (const bad of ["", "   ", 7, null, []]) {
      expect(msg(() => validateOntology({ ...BASE, antisymmetricRelationshipTypes: [bad] })))
        .toBe('ontology field "antisymmetricRelationshipTypes" contains a non-string or empty type name');
    }
    expect(msg(() => validateOntology({ ...BASE, antisymmetricRelationshipTypes: ["SUPPLIES"] })))
      .toBe('ontology "antisymmetricRelationshipTypes" declares "SUPPLIES", which is not declared in "relationshipTypes"');
    expect(msg(() => toStoredOntology({ entityTypes: ["A"], relationshipTypes: ["DEPENDS_ON"], antisymmetricRelationshipTypes: ["is part of"] })))
      .toBe('ontology "antisymmetricRelationshipTypes" declares "PART_OF", which is not declared in "relationshipTypes"');
    // IS_PART_OF folds into PART_OF in relationshipTypes too, so declaring it is legal and stored folded
    const folded = toStoredOntology({ ...BASE, antisymmetricRelationshipTypes: ["is_part_of"] });
    expect(folded.antisymmetricRelationshipTypes).toEqual(["PART_OF"]);
  });

  it("absent is [], alias-folds and dedupes preserving order", () => {
    expect(validateOntology(BASE).antisymmetricRelationshipTypes).toEqual([]);
    expect(validateOntology({ ...BASE, antisymmetricRelationshipTypes: ["depends on", "is part of", "PART_OF"] })
      .antisymmetricRelationshipTypes).toEqual(["DEPENDS_ON", "PART_OF"]);
  });
});

describe("S2: ontology defaults and stored round-trip", () => {
  const BASE = { entityTypes: ["ACTIVO", "FIRMA"], relationshipTypes: ["PRECEDES", "IS_PART_OF", "DEPENDS_ON"] };

  it("defaultOntology declares only PRECEDES, and withDefaultVocabulary does not merge", () => {
    expect(defaultOntology().antisymmetricRelationshipTypes).toEqual(["PRECEDES"]);
    expect(defaultOntology().acyclicRelationshipTypes).toEqual([]);
    const declared = validateOntology({ entityTypes: ["A"], relationshipTypes: ["PRECEDES"] });
    expect(withDefaultVocabulary(declared).antisymmetricRelationshipTypes).toEqual([]);
  });

  it("round-trips through StoredOntology and tolerates a legacy row", () => {
    const stored = toStoredOntology({ ...BASE, antisymmetricRelationshipTypes: ["precedes"] });
    expect(stored.antisymmetricRelationshipTypes).toEqual(["PRECEDES"]);
    const roundTripped = readStackOntology(JSON.parse(JSON.stringify(stored)) as unknown);
    expect(roundTripped?.antisymmetricRelationshipTypes).toEqual(["PRECEDES"]);
    // a row written before the key existed reads back with the axiom absent and acyclicity intact
    const legacy = { entityTypes: ["A"], relationshipTypes: ["R"], subtypes: [], relationships: [], acyclicRelationshipTypes: ["R"] };
    const legacyRead = readStackOntology(legacy);
    expect(legacyRead?.antisymmetricRelationshipTypes).toEqual([]);
    expect(legacyRead?.acyclicRelationshipTypes).toEqual(["R"]);
  });
});

describe.skipIf(skipReason !== false)("S2: HTTP PATCH/POST round-trip and 422 persistence", () => {
  beforeEach(deleteFixtureRows);
  const DECL = { entityTypes: ["ACTIVO", "FIRMA"], relationshipTypes: ["PRECEDES"] };
  const STORED = { ...DECL, subtypes: [], relationships: [], acyclicRelationshipTypes: [], antisymmetricRelationshipTypes: [] };

  it("PATCH stores and echoes the declaration; invalid PATCH is 422 and leaves the row byte-identical", async () => {
    const app = buildApp();
    const domain = uniqueDomain("s2");
    const created = await request(app).post("/stacks").send({ name: "S2 Stack", domain }).expect(201);
    const id = String(created.body.id);

    const ok = await request(app).patch(`/stacks/${id}`).send({ ontology: { ...DECL, antisymmetricRelationshipTypes: ["precedes"] } }).expect(200);
    expect(ok.body.ontology).toEqual({ ...STORED, antisymmetricRelationshipTypes: ["PRECEDES"] });
    const before = await database().execute<{ ontology: unknown }>(sql`select ontology from stacks where id = ${id}`);
    expect(before[0]?.ontology).toEqual({ ...STORED, antisymmetricRelationshipTypes: ["PRECEDES"] });

    const bad = await request(app).patch(`/stacks/${id}`).send({ ontology: { ...DECL, antisymmetricRelationshipTypes: ["SUPPLIES"] } }).expect(422);
    expect(bad.body.detail[0]).toMatchObject({ type: "value_error", loc: ["body", "ontology"] });
    expect(bad.body.detail[0]).toMatchObject({ msg: 'Value error, ontology "antisymmetricRelationshipTypes" declares "SUPPLIES", which is not declared in "relationshipTypes"' });
    const after = await database().execute<{ ontology: unknown }>(sql`select ontology from stacks where id = ${id}`);
    expect(after[0]?.ontology).toEqual(before[0]?.ontology);

    const shape = await request(app).patch(`/stacks/${id}`).send({ ontology: { ...DECL, antisymmetricRelationshipTypes: "PRECEDES" } }).expect(422);
    expect(shape.body.detail[0]).toMatchObject({ msg: 'Value error, ontology field "antisymmetricRelationshipTypes" must be an array' });
    const after2 = await database().execute<{ ontology: unknown }>(sql`select ontology from stacks where id = ${id}`);
    expect(after2[0]?.ontology).toEqual(before[0]?.ontology);
  });

  it("POST with a valid declaration stores it; invalid POST creates nothing", async () => {
    const app = buildApp();
    const domain = uniqueDomain("s2post");
    const bad = await request(app).post("/stacks").send({ name: "Bad", domain, ontology: { ...DECL, antisymmetricRelationshipTypes: [7] } }).expect(422);
    expect(bad.body.detail[0]).toMatchObject({ msg: 'Value error, ontology field "antisymmetricRelationshipTypes" contains a non-string or empty type name' });
    const rows = await database().execute<{ n: number }>(sql`select count(*)::int as n from stacks where domain = ${domain}`);
    expect(rows[0]?.n).toBe(0);

    const good = await request(app).post("/stacks").send({ name: "Good", domain: uniqueDomain("s2good"), ontology: { ...DECL, antisymmetricRelationshipTypes: ["PRECEDES"] } }).expect(201);
    expect(good.body.ontology).toEqual({ ...STORED, antisymmetricRelationshipTypes: ["PRECEDES"] });
  });
});

describe("S3: firmas canonical", () => {
  it("maps firmas to firma, keeps the 15-key pin and leaves the catalog version alone", () => {
    expect(canonicalEntityName("firmas")).toBe("firma");
    expect(canonicalEntityName("Firmas")).toBe("firma");
    expect(canonicalEntityName("firma")).toBe("firma");
    expect(Object.keys(CANONICAL_ENTITY_NAMES)).toHaveLength(15);
    expect(CANONICAL_ENTITY_NAMES["firmas"]).toBe("firma");
    expect(Object.hasOwn(CANONICAL_ENTITY_NAMES, "firma")).toBe(false);
    expect(canonicalEntityName("sign")).toBe("sign");
  });
});
