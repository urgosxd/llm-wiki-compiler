/**
 * @file packages/llmwiki-kg/ts/src/core/lint/engine-values.test.ts
 * @description S1: a finding's engine is one of exactly two values, and the values this delivery
 * retired stay retired.
 *
 * ## Why the type alone is not enough
 *
 * `FindingEngine` carried the collapse by itself: narrowing a union makes every existing call site
 * type-check, and widening it again makes every existing call site type-check too. So a member
 * somebody re-added later — `"owl"`, say — would pass the compiler at every producer, pass every
 * assertion that only reads a literal it expects, and fail nothing at all. The collapse would be
 * undone silently, in a commit that looked like a feature.
 *
 * The rule this pin protects is the reason the collapse happened (S1): a value nobody can emit is a
 * claim about a capability the system does not have. `owl` named a reasoner this delivery never
 * adopted; `jev` named a library rather than a reasoning system; `shacl` and `typescript` named two
 * expressions of ONE deterministic engine. Re-introducing any of them as an engine value would
 * re-assert a capability or a distinction this system does not hold.
 *
 * ## Why each retired literal is a `@ts-expect-error`
 *
 * A pin that only states what the type says proves nothing; the compiler proves this one. Each
 * directive below is UNUSED the moment the union admits its literal, and an unused
 * `@ts-expect-error` is itself error TS2578 — so widening the union is a gate failure, not a code
 * review nobody performs. This is self-mutation testing, the same shape as
 * `packages/wiki/src/types/brand-assertions.ts`.
 *
 * ## What this file deliberately does NOT pin
 *
 * Finding identity. `finding-id.test.ts` owns that (S3): the id hashes no engine, so a relabel
 * cannot orphan a human acceptance. Repeating it here would put two definitions of one claim where
 * one is the contract.
 */
import { describe, expect, it } from "vitest";

import type { KgFinding } from "./findings.js";

/** One finding that is valid in every field but `engine`, so each pin differs in exactly one. */
const BASE = {
  rule: "kg.type-undeclared",
  severity: "warning",
  tier: "deterministic",
  class: "entity",
  subject: "Widget",
  message: 'entity type "Widget" is not declared in the index ontology',
  assumption: "closed-world",
} satisfies Omit<KgFinding, "engine">;

// @ts-expect-error `owl` was retired: this system declares no axiom and invokes no reasoner.
void ({ ...BASE, engine: "owl" } satisfies KgFinding);
// @ts-expect-error `jev` was retired: it named a library, and `semantic` names the reasoning.
void ({ ...BASE, engine: "jev" } satisfies KgFinding);
// @ts-expect-error `shacl` was retired: a shape is one expression of the deterministic engine.
void ({ ...BASE, engine: "shacl" } satisfies KgFinding);
// @ts-expect-error `typescript` was retired: code is the other expression of that same engine.
void ({ ...BASE, engine: "typescript" } satisfies KgFinding);

describe("S1 — the engine union", () => {
  it("accepts exactly the two reasoning systems and neither retired literal", () => {
    const semantic = { ...BASE, engine: "semantic" } satisfies KgFinding;
    const deterministic = { ...BASE, engine: "deterministic" } satisfies KgFinding;

    expect([semantic, deterministic].map((finding) => finding.engine)).toEqual([
      "semantic",
      "deterministic",
    ]);
  });
});
