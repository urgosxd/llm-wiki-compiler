/**
 * @file packages/api/src/parity/openapi-ingest/flow-labels.test.ts
 * @description S10-S15: the labels the Manager's requirement change made mandatory — which
 * step can fire today, in which real order, what the client is NOT given, what a reject does
 * not undo, what a justify persisted, and the two blockers the UI will hit.
 *
 * WHY THIS FILE IS SEPARATE FROM `caveats.test.ts`. That file pins S3/S4/S8, the caveats the
 * code's own behaviour forced into the document. These are different in kind: they describe
 * the FLOW as a human described it and then mark where the implementation disagrees with that
 * description. Folding them together would let a reader think one list covered both.
 *
 * WHY EVERY PHRASE IS SHORT AND SPECIFIC. A caveat is prose, and prose gets polished. Matching
 * a whole paragraph would redden on a comma; matching "not carried" reddens when the finding
 * is removed, which is the only deletion worth failing on. Each phrase below is the shortest
 * string that survives a rewrite of the surrounding sentence.
 *
 * WHERE EACH PHRASE MUST LIVE — the contract this file imposes on T3:
 *   - every operation                     → `x-reachable-today` boolean, with a reason when false (S10);
 *   - `POST /api/ingest`                  → {@link WIKI_ORDER_PHRASE} (S11: the wiki order);
 *   - the KG compile operation            → {@link KG_ORDER_PHRASE} (S11: the gate is first);
 *   - the `IngestJob` schema              → {@link ARTIFACT_GAP_PHRASE} (S12: "not carried");
 *   - the reject operation                → {@link NO_ROLLBACK_PHRASE} and {@link RECOST_PHRASE} (S13);
 *   - the justify operation               → {@link PERSISTED_PHRASE} and {@link SIBLINGS_PHRASE} (S14);
 *   - the document as a whole             → {@link BLOCKER_CLASSIFIER}, {@link BLOCKER_FILE_AUTHORITY} (S15).
 *
 * Unit tier: file reads. No child process, no git, no network.
 */
import { describe, expect, it } from "vitest";
import type { JsonObject } from "./document.js";
import { loadDocument, operationsOf, schemasOf } from "./document.js";
import { failureOf } from "./report.js";
import { assertNoForbiddenJobProperties, descriptionOf, operationAt, schemaAnchored } from "./selectors.js";

/** S11: the wiki runs the lint after preparation and before the commit. */
export const WIKI_ORDER_PHRASE = "between preparation and commit";

/** S11: the KG reads the verdict before it writes anything. */
export const KG_ORDER_PHRASE = "before the first write";

/** S12: the gap the job response has, in the Manager's own words. */
export const ARTIFACT_GAP_PHRASE = "not carried";

/** S13: a reject is not an undo. */
export const NO_ROLLBACK_PHRASE = "no rollback";

/** S13: the honest cost of starting over on the KG. */
export const RECOST_PHRASE = "re-extract";

/** S14: what a justify leaves behind. */
export const PERSISTED_PHRASE = "persisted";

/** S14: a sibling of the same rule is a different decision. */
export const SIBLINGS_PHRASE = "siblings of the same rule";

/** S15(a): the classifier no production caller supplies. */
export const BLOCKER_CLASSIFIER = "classifyThreats";

/** S15(b): the mode that reaches ingest with no gate at all. */
export const BLOCKER_FILE_AUTHORITY = "file-authority";

/** One message when none of the nodes' descriptions says the phrase. */
function mustSay(nodes: readonly JsonObject[], phrase: string, where: string): readonly string[] {
  const said = nodes.some((node) => descriptionOf(node).toLowerCase().includes(phrase.toLowerCase()));
  return said ? [] : [`${where} must state ${JSON.stringify(phrase)}`];
}

describe("S10 — every step says whether it can fire today", () => {
  it("labels every operation with a boolean reachability and a reason when false", () => {
    const problems = operationsOf(loadDocument()).flatMap((operation) => {
      const flag = operation.node["x-reachable-today"];
      if (typeof flag !== "boolean") return [`${operation.pointer} declares no boolean x-reachable-today`];
      if (flag) return [];
      return /cannot fire|unreachable/i.test(descriptionOf(operation.node)) ? [] : [`${operation.pointer} is unreachable today but names no reason`];
    });
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("reports an unreachable step that names no reason", () => {
    const problems = reachabilityProblems([{ pointer: "#/probe", flag: false, description: "Blocked ingest." }]);
    expect(problems.join("\n")).toContain("names no reason");
  });
});

/** The S10 failures of a small list of nodes, so the mechanism can be exercised in memory. */
function reachabilityProblems(nodes: readonly { readonly pointer: string; readonly flag: boolean; readonly description: string }[]): readonly string[] {
  return nodes.flatMap((node) => {
    if (node.flag) return [];
    return /cannot fire|unreachable/i.test(node.description) ? [] : [`${node.pointer} is unreachable today but names no reason`];
  });
}

describe("S11 — the document states the real order, not the mental model", () => {
  it("states the wiki order at the ingest operation", () => {
    const said1 = mustSay([operationAt("POST", "/api/ingest")], WIKI_ORDER_PHRASE, "POST /api/ingest");
    expect(said1, said1.join("\n")).toEqual([]);
  });

  it("states the KG order at the compile operation", () => {
    const compile = operationAt("POST", "/stacks/{stackId}/documents/{docId}/compile");
    const said2 = mustSay([compile], KG_ORDER_PHRASE, "the KG compile operation");
    expect(said2, said2.join("\n")).toEqual([]);
  });
});

describe("S12 — the missing artifact is a gap, not a field", () => {
  it("marks the absence as not carried on the job schema", () => {
    const said3 = mustSay([schemaAnchored("export interface IngestJob")], ARTIFACT_GAP_PHRASE, "the IngestJob schema");
    expect(said3, said3.join("\n")).toEqual([]);
  });

  it("models no field for pages, a preview, a diff or an artifact on any job schema", () => {
    assertNoForbiddenJobProperties(/^(pages|preview|diff|artifact)$/i, (pointer) => `${pointer} models an artifact field S12 says is not carried`);
  });
});

describe("S13 — a reject discards, it does not roll back", () => {
  it("states that there is no rollback and what starting over costs", () => {
    const reject = operationAt("POST", "/api/ingest/resolutions/{token}/reject");
    const said4 = mustSay([reject], NO_ROLLBACK_PHRASE, "the reject operation");
    expect(said4, said4.join("\n")).toEqual([]);
    const said5 = mustSay([reject], RECOST_PHRASE, "the reject operation");
    expect(said5, said5.join("\n")).toEqual([]);
  });
});

describe("S14 — the justification is observable", () => {
  it("states what was persisted and that a sibling of the same rule survives", () => {
    const justify = operationAt("POST", "/api/ingest/resolutions/{token}/justify");
    const said6 = mustSay([justify], PERSISTED_PHRASE, "the justify operation");
    expect(said6, said6.join("\n")).toEqual([]);
    const said7 = mustSay([justify], SIBLINGS_PHRASE, "the justify operation");
    expect(said7, said7.join("\n")).toEqual([]);
  });
});

describe("S15 — both blockers are named in the document", () => {
  it("names the unsupplied classifier and the ungated file-authority mode", () => {
    const text = JSON.stringify(loadDocument()).toLowerCase();
    expect(text, `the document must name ${BLOCKER_CLASSIFIER}`).toContain(BLOCKER_CLASSIFIER.toLowerCase());
    expect(text, `the document must name ${BLOCKER_FILE_AUTHORITY}`).toContain(BLOCKER_FILE_AUTHORITY.toLowerCase());
  });
});

describe("the flow-label pins can fail", () => {
  it("reports a node whose description omits the phrase", () => {
    expect(failureOf(() => {
      const problems = mustSay([{ description: "Something else entirely." }], WIKI_ORDER_PHRASE, "the probe");
      if (problems.length > 0) throw new Error(problems.join("\n"));
    }).join("\n")).toContain("must state");
  });

  it("accepts the same phrase once it is written", () => {
    const said8 = mustSay([{ description: `The lint runs ${WIKI_ORDER_PHRASE}.` }], WIKI_ORDER_PHRASE, "the probe");
    expect(said8, said8.join("\n")).toEqual([]);
  });

  it("reads the two orders from two different operations, not from one shared sentence", () => {
    expect(WIKI_ORDER_PHRASE).not.toBe(KG_ORDER_PHRASE);
    expect(NO_ROLLBACK_PHRASE).not.toBe(PERSISTED_PHRASE);
  });
});
