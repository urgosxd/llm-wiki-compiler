/**
 * @file packages/api/src/parity/openapi-ingest/state-pins.test.ts
 * @description S7: the documented job status vocabularies are the code's, both of them, and
 * the terminal states the document marks are exactly the ones the code accepts.
 *
 * WHY THE ENUM IS READ FROM THE UNION AND NOT FROM THE TYPE. A hand-written enum in the
 * document and a hand-written enum here would agree with each other and with nothing else —
 * the two-declarations-that-drift failure S1 names. So the documented enum is compared against
 * the members parsed out of the union the document CITES, which means a new status added to
 * `IngestStatus` fails this pin until the document grows it too.
 *
 * WHY TERMINALITY NEEDS ITS OWN CITATION. "Terminal" is not a member of either union: it is a
 * predicate, and the two predicates live in different places (`SETTLED_INGEST` for the ingest
 * half, the `isSettled` body for the whole job). A document that marked a status terminal by
 * reading the union alone would invent a rule the code does not have, so the terminal list
 * carries its own `x-terminal-source` and is parsed from THAT line.
 *
 * WHY BOTH UNIONS. A client renders a stepper from a pair, not from one status: `ingest`
 * reaching `succeeded` says nothing about whether the compile half is still `queued`. The
 * document must therefore carry both, and this file fails if either is missing or short.
 *
 * Unit tier: file reads. No child process, no git, no network.
 */
import { describe, expect, it } from "vitest";
import type { JsonObject } from "./document.js";
import { loadDocument, schemaByAnchor } from "./document.js";
import { membersFrom } from "./literals.js";
import { failureOf } from "./report.js";
import { splitXSource, xSourceString } from "./x-source.js";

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

/** The members the code declares at a node's own `x-source`. */
function codeMembers(pointer: string, node: JsonObject): readonly string[] {
  const point = splitXSource(xSourceString(pointer, node));
  return [...membersFrom(point.file, point.line)].sort();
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

/** One message when a documented list differs from the list the source declares. */
function compareList(pointer: string, documented: readonly string[], code: readonly string[], what: string): readonly string[] {
  return failureOf(() => {
    if (JSON.stringify(documented) !== JSON.stringify(code)) {
      throw new Error(`${pointer} documents ${JSON.stringify(documented)} but ${what} declares ${JSON.stringify(code)}`);
    }
  });
}

/** Compare one union's documented enum, and its terminal list, against the code. */
function unionProblems(anchor: string): readonly string[] {
  const doc = loadDocument();
  const schema = schemaByAnchor(doc, anchor);
  return [
    ...compareList(schema.pointer, documentedEnum(schema.pointer, schema.node), codeMembers(schema.pointer, schema.node), "the union"),
    ...compareList(schema.pointer, declaredArray(schema.pointer, schema.node, "x-terminal"), terminalMembers(schema.pointer, schema.node), "the predicate settles"),
  ];
}

describe("the job status vocabularies are the code's", () => {
  it("documents the ingest status union the code declares", () => {
    expect(unionProblems(INGEST_UNION_ANCHOR), (unionProblems(INGEST_UNION_ANCHOR)).join("\n")).toEqual([]);
  });

  it("documents the compile status union the code declares", () => {
    expect(unionProblems(COMPILE_UNION_ANCHOR), (unionProblems(COMPILE_UNION_ANCHOR)).join("\n")).toEqual([]);
  });

  it("marks exactly the terminal states the settling predicates accept", () => {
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
  it("rejects a status the union does not declare", () => {
    const doc = loadDocument();
    const schema = schemaByAnchor(doc, INGEST_UNION_ANCHOR);
    const fabricated: JsonObject = { ...schema.node, "x-source-anchor": schema.node["x-source-anchor"], enum: [...documentedEnum(schema.pointer, schema.node), "cancelled"] };
    const code = codeMembers(schema.pointer, schema.node);
    expect(JSON.stringify(documentedEnum("#/fabricated", fabricated))).not.toBe(JSON.stringify(code));
  });

  it("rejects a node with no x-terminal-source", () => {
    expect(failureOf(() => terminalMembers("#/fabricated", { enum: ["queued"] })).join("\n")).toContain("x-terminal-source");
  });

  it("reads the settled set from the predicate, not from the union", () => {
    const settled = membersFrom("packages/wiki/src/services/ingest/jobs/registry.ts", 59);
    expect(settled).toEqual(expect.arrayContaining(["succeeded", "unchanged", "failed"]));
  });
});
