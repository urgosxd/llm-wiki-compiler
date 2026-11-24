/**
 * @file packages/api/src/parity/openapi-ingest/state-pins.test.ts
 * @description S7: the terminal states the document marks are exactly the ones its own enum
 * documents, and both status vocabularies it carries hold together.
 *
 * WHY THE ENUM-AGAINST-THE-UNION PINS ARE GONE. Documentation is consult-only (`AGENTS.md`,
 * "Documentation is consult-only"): no gate may fail because a citation in
 * `docs/openapi/ingest.openapi.json` points somewhere else. Two `it`s compared the documented
 * enums against members parsed out of the unions the document CITES, and a self-test read the
 * same citation, so moving a citation reddened them while the vocabulary a client renders was
 * unchanged. They were removed with the rest of the citation-class pins; the documented enum and
 * the `x-terminal` list are now assertions about the artifact alone.
 *
 * WHY TERMINALITY NEEDS ITS OWN VIEW. "Terminal" is not a member of either union: it is a
 * predicate, and the document carries it as `x-terminal`. What survives here is that list against
 * the node's own `enum`, so a terminal state the document does not otherwise document still fails.
 *
 * WHY BOTH UNIONS ARE STILL WALKED. A client renders a stepper from a pair, not from one status:
 * `ingest` reaching `succeeded` says nothing about whether the compile half is still `queued`, so
 * a node that lost its `enum` or its `x-terminal` fails here either way.
 *
 * Unit tier: file reads. No child process, no git, no network.
 */
import { describe, expect, it } from "vitest";
import type { JsonObject } from "./document.js";
import { loadDocument, schemaByAnchor } from "./document.js";
import { membersFrom } from "./literals.js";
import { failureOf } from "./report.js";
import { splitXSource } from "./x-source.js";

/** The anchor the ingest-half union schema must carry. */
const INGEST_UNION_ANCHOR = "export type IngestStatus";

/** The anchor the compile-half union schema must carry. */
const COMPILE_UNION_ANCHOR = "export type CompileStatus";

/** The string members a document node declares as its enum. */
function documentedEnum(pointer: string, node: JsonObject): readonly string[] {
  const value = node["enum"];
  if (!Array.isArray(value)) throw new Error(`${pointer} declares no enum`);
  return value.filter((member): member is string => typeof member === "string").sort();
}

/** The terminal members the code accepts at a node's `x-terminal-source`. */
function terminalMembers(pointer: string, node: JsonObject): readonly string[] {
  const value = node["x-terminal-source"];
  if (typeof value !== "string") throw new Error(`${pointer} declares no x-terminal-source, so its terminal states are a guess`);
  const point = splitXSource(value);
  return [...membersFrom(point.file, point.line)].sort();
}

/** The strings a node declares in one array extension. */
function declaredArray(pointer: string, node: JsonObject, key: string): readonly string[] {
  const value = node[key];
  if (!Array.isArray(value)) throw new Error(`${pointer} declares no ${key}`);
  return value.filter((member): member is string => typeof member === "string").sort();
}

describe("the job status vocabularies hold together", () => {
  it("marks no state terminal that its own enum does not document", () => {
    const doc = loadDocument();
    const problems = [INGEST_UNION_ANCHOR, COMPILE_UNION_ANCHOR].flatMap((anchor) => {
      const schema = schemaByAnchor(doc, anchor);
      const terminal = declaredArray(schema.pointer, schema.node, "x-terminal");
      const enumMembers = documentedEnum(schema.pointer, schema.node);
      return terminal.filter((state) => !enumMembers.includes(state)).map((state) => `${schema.pointer} marks unknown state ${state} terminal`);
    });
    expect(problems, problems.join("\n")).toEqual([]);
  });
});

describe("the state pins can fail", () => {
  it("rejects a node with no x-terminal-source", () => {
    expect(failureOf(() => terminalMembers("#/fabricated", { enum: ["queued"] })).join("\n")).toContain("x-terminal-source");
  });
});

describe("the settled vocabulary is the constant the registry declares", () => {
  it("reads the settled set from the registry's own constant, not from the union", () => {
    // The scan starts on `registry.ts:59`, the doc comment above the constant, and lands on
    // `registry.ts:60`, `const SETTLED_INGEST = new Set([...])`, because the comment line holds no
    // quoted literal and does not end in `;`, so the scan continues to the next line. The predicate
    // that consumes the constant (`isSettled`) opens further down. This pin reads the CONSTANT, so
    // its title names the constant rather than the predicate it used to claim.
    const settled = membersFrom("packages/wiki/src/services/ingest/jobs/registry.ts", 59);
    expect(settled).toEqual(expect.arrayContaining(["succeeded", "unchanged", "failed"]));
  });
});
