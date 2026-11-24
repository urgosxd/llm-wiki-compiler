/**
 * @file packages/api/src/parity/openapi-ingest/flow-labels.test.ts
 * @description S10 and S12 as ARTIFACT shape: every documented operation declares its own boolean
 * `x-reachable-today`, and no job schema models an artifact field.
 *
 * WHY THE FLOW PHRASES ARE GONE. Documentation is consult-only (`AGENTS.md`, "Documentation is
 * consult-only"): no gate may fail because a document drifted, is uncited, miscited or short of a
 * count. This file used to pin ten sentences of `description` prose — the wiki and KG orders, the
 * artifact gap, "no rollback", "re-extract", "persisted", "siblings of the same rule", the two
 * blocker names, and the reason an unreachable step had to state. Each one reddened when a
 * paragraph was rewritten, which is exactly the coupling the policy forbids, and none of them told
 * a client anything a field could not say. The policy forbids re-adding a content pin, so the
 * prose assertions and the phrase-matching helpers that served only them are deleted, not parked
 * behind a skip.
 *
 * WHAT STILL FAILS LOUDLY, AND WHY IT IS NOT PROSE:
 *   - `x-reachable-today` is a boolean on EVERY operation. A step that declares no reachability is
 *     a state a client cannot render, and the harness cannot generate a typed client for it. The
 *     value of the flag is the document's claim about its own operability; the SHAPE of the claim
 *     is structure, so an operation that lost the extension still fails here.
 *   - no job schema models `pages`, `preview`, `diff` or `artifact`: the preview is a ROUTE, and a
 *     field for it would model an empty promise.
 *
 * Unit tier: file reads. No child process, no git, no network.
 */
import { describe, expect, it } from "vitest";
import { loadDocument, operationsOf } from "./document.js";
import { assertNoForbiddenJobProperties } from "./selectors.js";

describe("S10 — every step declares whether it can fire today", () => {
  it("labels every operation with a boolean reachability", () => {
    const problems = operationsOf(loadDocument()).flatMap((operation) => {
      const flag = operation.node["x-reachable-today"];
      return typeof flag === "boolean" ? [] : [`${operation.pointer} declares no boolean x-reachable-today`];
    });
    expect(problems, problems.join("\n")).toEqual([]);
  });
});

describe("S12 — the missing artifact is not a field", () => {
  it("models no field for pages, a preview, a diff or an artifact on any job schema", () => {
    assertNoForbiddenJobProperties(/^(pages|preview|diff|artifact)$/i, (pointer) => `${pointer} models an artifact field S12 says is not carried`);
  });
});
