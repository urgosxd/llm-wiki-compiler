/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/normalize.test.ts
 * @description The claim normalizer: identity, endpoints, statement, context and
 * provenance projected from one edge — and the two fields that are NOT projected
 * but fixed by the graph's own schema (S2, S7).
 *
 * WHY THIS FILE EXISTS. Normalization is where the engine could silently invent
 * meaning the graph cannot express. `ontology_relationships` has no polarity, no
 * modality, no qualifier and no context column, so a normalizer that guessed either
 * would be manufacturing negation or modal force from nothing — and every later
 * phase would read that guess as evidence. The tests below therefore pin the two
 * constants as constants (N2), pin the context and provenance objects exactly, so
 * no `environment`, `version`, `validFrom`, `validTo` or `evidenceSpan` can appear
 * without a test failing (N3, N4), and pin the statement's fallback, which is the
 * only place a claim's text can be wrong without anything else noticing (N5).
 */

import { describe, expect, it } from "vitest";

import { normalizeEdge } from "./normalize.js";
import type { RelationshipEdge } from "./types.js";

const STACK = "stack-1";

/** One edge, with only the endpoints a test varies spelled out. */
function edge(overrides: Partial<RelationshipEdge> = {}): RelationshipEdge {
  return {
    id: "rel-1",
    stackId: STACK,
    fromEntityId: "ent-ada",
    toEntityId: "ent-engine",
    type: "works_at",
    ...overrides,
  };
}

describe("normalizeEdge: the projection is identity, not interpretation (S2, S7)", () => {
  it("maps subject, predicate, object and id from the edge", () => {
    const claim = normalizeEdge(edge(), STACK);

    expect(claim.id).toBe("rel-1");
    expect(claim.subjectId).toBe("ent-ada");
    expect(claim.predicate).toBe("works_at");
    expect(claim.objectId).toBe("ent-engine");
  });

  it("keeps polarity positive and modality asserted as structural constants", () => {
    const claim = normalizeEdge(edge(), STACK);

    expect(claim.polarity).toBe("positive");
    expect(claim.modality).toBe("asserted");
  });

  it("names exactly the stack as the claim's domain, inventing no other context", () => {
    const claim = normalizeEdge(edge(), STACK);

    expect(claim.context).toEqual({ domainId: STACK });
  });

  it("names exactly the edge as the claim's source, inventing no evidence span", () => {
    const claim = normalizeEdge(edge(), STACK);

    expect(claim.provenance).toEqual({ sourceId: "rel-1" });
  });
});

describe("normalizeEdge: the statement a human reads (S7)", () => {
  it("renders both endpoint names when the source supplied them", () => {
    const named = edge({ fromName: "Ada Lovelace", toName: "Analytical Engine" });

    expect(normalizeEdge(named, STACK).statement).toBe("Ada Lovelace works_at Analytical Engine");
  });

  it("falls back to the endpoint ids when the names are absent", () => {
    expect(normalizeEdge(edge(), STACK).statement).toBe("ent-ada works_at ent-engine");
  });
});
