/**
 * @file packages/llmwiki-kg/ts/src/core/rdf/no-entailment.test.ts
 * @description S5 — nothing infers an edge; the engine judges the rows it was given.
 *
 * ## Why this pin exists
 *
 * S5 is the one spec of this feature with no direct test: OWL is not in this unit, and the one
 * axiom the human's own document warns about — relationship transitivity — is forbidden outright
 * ("la dependencia indirecta de un servicio no siempre debe interpretarse como una dependencia
 * directa"). Every other spec is held by a case that fails when its behaviour moves; "no entailment
 * happened" was held only by the absence of code, and an absence is not a pin: the day someone adds
 * a rule that walks a chain, nothing here would have been red.
 *
 * ## Why a two-row chain, and why each row is a violation
 *
 * One stored chain `a -REQUIRES-> b -REQUIRES-> c` is the shortest graph in which entailment would
 * show. Each row breaks the declaration, and so does the pair the chain would entail:
 * `REQUIRES` declares domains `[COMPANY]` and ranges `[SYSTEM]`, the chain is
 * `PERSON -> CLAIM -> SYSTEM`, and the entailed endpoint pair `PERSON -> SYSTEM` breaks the domain
 * too. A transitive engine would therefore answer THREE findings and a judging engine answers TWO,
 * which is what makes two the interesting number rather than the trivial one: an engine that
 * entailed the edge would fail here on a count, not on a wording nobody reads.
 *
 * ## Why the shape set is checked as text AND as quads
 *
 * The generated shapes are the only place an axiom could enter this feature, and an axiom is not a
 * cosmetic difference: `owl:TransitiveProperty` would make every later verdict a statement about a
 * graph this Stack did not write. The quad check refuses any `owl:` term at all, so a new axiom kind
 * fails here without anyone having to remember to name it, and the text check pins the three spelled
 * forms S5 names. The `rdfs:subClassOf` count is the other half: the only hierarchy the shapes may
 * state is the one the declaration already contains, reproduced once and never extended.
 *
 * ## Why these cases are characterization pins
 *
 * The behaviour was delivered by T4 and T6; this file states it so a later change has to argue with
 * a test. Both cases are expected to pass on their first run, and a failure here is a finding about
 * the engine rather than about this file — the assertions are never weakened to make them green.
 */
import { DataFactory } from "n3";
import type { Quad } from "n3";
import { describe, expect, it } from "vitest";

import { validateOntology } from "../ontology.js";
import { CORPUS_ONTOLOGY } from "./differential-corpus.js";
import {
  ENTITY_TYPE_IRI_PREFIX,
  EX_FROM,
  EX_TO,
  RDF_TYPE_IRI,
  entityIri,
  entityTypeIri,
  relationshipIri,
  relationshipTypeIri,
} from "./projection.js";
import { RDFS_NS, buildShapes, shapesTurtle } from "./shapes.js";
import { validateWithShapes } from "./validate.js";

const { namedNode, quad } = DataFactory;

/** `owl:`, the namespace no term of a generated shape set may come from. */
const OWL_NS = "http://www.w3.org/2002/07/owl#";

/** The sentence the rule states for the `b -REQUIRES-> c` row: `CLAIM` is outside the domain. */
const CLAIM_TO_SYSTEM =
  'relationship type "REQUIRES" connects CLAIM to SYSTEM, which the ontology does not permit: ' +
  '"REQUIRES" allows domains [COMPANY] and ranges [SYSTEM]';

/** And for the `a -REQUIRES-> b` row, which breaks both its domain and its range. */
const PERSON_TO_CLAIM =
  'relationship type "REQUIRES" connects PERSON to CLAIM, which the ontology does not permit: ' +
  '"REQUIRES" allows domains [COMPANY] and ranges [SYSTEM]';

/**
 * The two stored rows of the chain, as the projection states a relationship row.
 *
 * Written out node by node rather than generated: the point of this graph is that a reader can see
 * which three nodes it holds and which two edges join them, and a builder that synthesised the ids
 * would hide exactly that.
 */
const CHAIN: readonly Quad[] = [
  quad(entityIri("ada"), namedNode(RDF_TYPE_IRI), entityTypeIri("PERSON")),
  quad(entityIri("claim"), namedNode(RDF_TYPE_IRI), entityTypeIri("CLAIM")),
  quad(entityIri("ledger"), namedNode(RDF_TYPE_IRI), entityTypeIri("SYSTEM")),
  // a -REQUIRES-> b
  quad(relationshipIri("ab"), namedNode(RDF_TYPE_IRI), relationshipTypeIri("REQUIRES")),
  quad(relationshipIri("ab"), namedNode(EX_FROM), entityIri("ada")),
  quad(relationshipIri("ab"), namedNode(EX_TO), entityIri("claim")),
  // b -REQUIRES-> c
  quad(relationshipIri("bc"), namedNode(RDF_TYPE_IRI), relationshipTypeIri("REQUIRES")),
  quad(relationshipIri("bc"), namedNode(EX_FROM), entityIri("claim")),
  quad(relationshipIri("bc"), namedNode(EX_TO), entityIri("ledger")),
];

describe("S5 — nothing infers an edge; the engine judges the rows it was given", () => {
  it("reports the two stored violations and no finding for the edge the chain would entail", async () => {
    const outcome = await validateWithShapes({
      quads: CHAIN,
      ontology: validateOntology(CORPUS_ONTOLOGY),
    });

    // Two rows, two findings. The entailed `PERSON -> SYSTEM` pair would be a violation as well, so
    // an engine that walked the chain would answer three and this count would say so first.
    expect(outcome.findings.length).toBe(2);
    expect(outcome.findings.map((finding) => finding.message)).toEqual([
      CLAIM_TO_SYSTEM,
      PERSON_TO_CLAIM,
    ]);
    // Both are judgments about rows that exist, so both rest on presence in THIS graph. A finding
    // labelled `open-world` would be claiming an inference, which is what S5 forbids.
    expect(outcome.findings.map((finding) => [finding.engine, finding.assumption])).toEqual([
      ["deterministic", "closed-world"],
      ["deterministic", "closed-world"],
    ]);
  });

  it("generates no axiom and no hierarchy the declaration did not already state", () => {
    const shapes = buildShapes(validateOntology(CORPUS_ONTOLOGY));
    const turtle = shapesTurtle(shapes.quads);
    const terms = shapes.quads.map((stated) =>
      [stated.subject.value, stated.predicate.value, stated.object.value].join(" "),
    );

    expect(terms.filter((line) => line.includes(OWL_NS))).toEqual([]);
    expect(turtle).not.toMatch(/owl:|TransitiveProperty|symmetric|inverseOf/);

    // Exactly one `rdfs:subClassOf` edge, and it is the one the corpus declares: STARTUP ⊑ COMPANY.
    const subclass = shapes.quads.filter(
      (stated) => stated.predicate.value === `${RDFS_NS}subClassOf`,
    );
    expect(subclass.length).toBe(1);
    expect(`${subclass[0]?.subject.value} ${subclass[0]?.object.value}`).toBe(
      `${ENTITY_TYPE_IRI_PREFIX}STARTUP ${ENTITY_TYPE_IRI_PREFIX}COMPANY`,
    );
  });
});
