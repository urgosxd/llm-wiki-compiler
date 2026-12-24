/**
 * @file packages/llmwiki-kg/ts/src/core/identity/block-entity-type.test.ts
 * @description Pins the fence kind → entity type fold AND the declaration the folded type lands
 * in (S1), so neither half can be missing while the other makes the work look done.
 *
 * ## The trap, stated before the assertions
 *
 * `isEntityTypeAllowed` compares the type literally — `required.includes(type)` at
 * `packages/llmwiki-kg/ts/src/core/ontology.ts:556` — so folding never happens inside the
 * membership test. Declaring `CODE` and then binding the fence's own `code` satisfies the
 * declaration while every literal comparison still answers `UNKNOWN_ENTITY_TYPE`
 * (`ontology.ts:599-601`), and every pin that existed before phase 3 still passes. That is why the
 * two halves are pinned by the SAME assertions: the acceptance cases below return 0 both when the
 * declaration is missing and when the fold is missing, and only their bound type says which.
 *
 * ## Which ontology, and why it is resolved rather than authored
 *
 * `boundaryOntology()` below resolves the ontology the way the boundary does for a Stack that
 * declares nothing — `readStackOntology(stored) ?? defaultOntology()`, the bytes of
 * `packages/wiki/src/dimensions/kg/index.ts:424` built from the same two exported functions, with
 * `null` as the column value the reader answers `undefined` to. No ontology literal is written by
 * hand here. The alternative — a test under `packages/wiki` calling `resolveOntology` itself — was
 * MEASURED and cannot exist: that function is module-private, and a new `@repo/kg` import site in
 * `packages/wiki/**` adds a `no-restricted-imports` violation the lint ratchet refuses.
 */

import { describe, expect, it } from "vitest";

import { defaultOntology } from "../default_ontology.js";
import { admitStandaloneEntities } from "../ontology.js";
import { readStackOntology } from "../stack_ontology.js";
import { blockEntityType } from "./block-entity-type.js";

/**
 * The sixteen entity types this file must leave exactly as it found them, each with the verdict it
 * classified to BEFORE `CODE` and `DIAGRAM` were declared. Enumerated rather than sampled: a
 * widening that also moved, dropped or re-spelled one of these is not the change T2 authorises.
 */
const PRE_EXISTING_VERDICTS: ReadonlyArray<readonly [string, "accepted" | "rejected"]> = [
  ["COMPANY", "accepted"],
  ["PERSON", "accepted"],
  ["ORGANIZATION", "accepted"],
  ["TEAM", "accepted"],
  ["ROLE", "accepted"],
  ["PRODUCT", "accepted"],
  ["TECHNOLOGY", "accepted"],
  ["SYSTEM", "accepted"],
  ["PROCESS", "accepted"],
  ["DOCUMENT", "accepted"],
  ["REQUIREMENT", "accepted"],
  ["DECISION", "accepted"],
  ["CONCEPT", "accepted"],
  ["EVENT", "accepted"],
  ["LOCATION", "accepted"],
  ["TIME", "accepted"],
];

/** The entity types declared before this change, in declaration order. */
const PRE_EXISTING_TYPES: readonly string[] = PRE_EXISTING_VERDICTS.map(([type]) => type);

/**
 * The ontology an unconfigured Stack is enforced against, resolved and not authored.
 *
 * `readStackOntology(null)` is the real reader's answer to "this Stack stored nothing", and
 * `defaultOntology()` is what `packages/wiki/src/dimensions/kg/index.ts:424` applies next. Both are
 * the real exported functions, in the boundary's own order.
 *
 * @returns The validated default ontology.
 */
function boundaryOntology() {
  return readStackOntology(null) ?? defaultOntology();
}

/**
 * Counts the entities the ontology admits for one already-bound type.
 *
 * `admitStandaloneEntities` (`ontology.ts:731`) is the entry point chosen ON PURPOSE: it hands the
 * type to `isEntityTypeAllowed` (`:556`) exactly as written, so it answers the literal question a
 * writer's binding raises. `parseTripletsWithOntology` cannot: `parseTriplets` folds a model
 * emission through `normalizeEntityType` (`graph-parse.ts:44-46`, called at `:228`) before the
 * membership test sees it, so a lower-case type reaches `:556` as upper case and a MISSING fold
 * would still be admitted there. Measured while writing this file, not assumed.
 *
 * @param entityType - The type as it would be bound onto the row.
 * @returns 1 when the ontology admits it, 0 when it does not.
 */
function admitted(entityType: string): number {
  return admitStandaloneEntities([{ name: "Acme", type: entityType }], boundaryOntology()).length;
}

describe("blockEntityType — the fence's kind as an entity type", () => {
  it("folds the code kind to CODE", () => {
    expect(blockEntityType("code")).toBe("CODE");
  });

  it("folds the diagram kind to DIAGRAM", () => {
    expect(blockEntityType("diagram")).toBe("DIAGRAM");
  });

  it("applies the declaration reader's fold, not a bare upper-case", () => {
    // `normalizeType` trims first (`ontology-declaration.ts:50-52`), so whitespace folds away
    // rather than into the label. A `kind.toUpperCase()` re-implementation drifts HERE: it yields
    // " CODE ", which is neither declared nor what a declaration of `" code "` produces.
    // Stated honestly: an implementation that copies `trim().replaceAll(" ","_").toUpperCase()`
    // byte for byte behaves identically on every input and is caught by review, not by this test.
    expect(blockEntityType(" code ")).toBe("CODE");
    expect(blockEntityType(" DIAGRAM ")).toBe(blockEntityType("diagram"));
  });

  it("accepts a code-kind block entity through the resolved default ontology", () => {
    // Fails BOTH ways: with no fold the bound type is `code`, which the allowlist does not hold,
    // and with no declaration `CODE` is not in it either. The two halves are pinned by one number.
    expect(admitted(blockEntityType("code"))).toBe(1);
  });

  it("accepts a diagram-kind block entity through the resolved default ontology", () => {
    expect(admitted(blockEntityType("diagram"))).toBe(1);
  });

  it("still refuses the raw lower-case kind, which is why the fold exists", () => {
    // The item-5 correction, measured rather than described: the declaration alone buys nothing.
    // This assertion passes with AND without the fold — it is the record of the trap, not its pin.
    expect(admitted("code")).toBe(0);
    expect(admitted("diagram")).toBe(0);
  });
});

describe("the widened default ontology", () => {
  it("declares its sixteen original types, in order, plus CODE, DIAGRAM, STATE, PRECONDITION and ORDER", () => {
    expect(boundaryOntology().entityTypes).toEqual([
      ...PRE_EXISTING_TYPES,
      "CODE",
      "DIAGRAM",
      "STATE",
      "PRECONDITION",
      "ORDER",
    ]);
  });

  it("keeps every pre-existing type admitted, exactly as before", () => {
    const ontology = boundaryOntology();

    for (const [type, verdict] of PRE_EXISTING_VERDICTS) {
      const count = admitStandaloneEntities([{ name: "Acme", type }], ontology).length;
      expect(count, `${type} must classify ${verdict}`).toBe(verdict === "accepted" ? 1 : 0);
    }
  });
});
