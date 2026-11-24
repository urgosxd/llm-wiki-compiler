/**
 * @file packages/api/src/parity/flow-surface-evidence-citation.test.ts
 * @description The shared evidence sentence stays SHARED, and its citation stays TRUE.
 *
 * ## What can rot, and why a test is the only thing that stops it
 *
 * `THE_HIGH_BLOCK_AND_ITS_HOLD` is one sentence serving six declarations across two registers
 * (`packages/wiki/src/mcp/flow-surface.ts`, `packages/llmwiki-kg/ts/src/mcp/flow-surface.ts`), and
 * it cites `packages/api/src/host/wiki-hold-path-proof.test.ts` by line range because that is where
 * the three drives live. Two failures are silent without this file:
 *
 *   1. the two copies drift apart, and each register then serves a claim the other does not make;
 *   2. the cited range stops covering the drives — an edit above them shifts every line, and a
 *      citation that points at the wrong lines is worse than no citation, because a reader trusts
 *      it and then finds prose.
 *
 * `flow-surface-parity.test.ts` already pins that the six texts are ONE text and that it names the
 * producer, the trigger and the human review. Neither of those proves the citation RESOLVES, which
 * is the fact a reader acts on, so that is the fact pinned here.
 *
 * ## What is deliberately NOT pinned
 *
 * The sentence's LENGTH, or any of its wording beyond what the parity suite already pins. A length
 * pin is a content pin: it fails on an honest rewording while proving nothing about whether the
 * citation is true. This file asserts only that the two copies are the same VALUE and that the
 * cited span really holds the three drives.
 *
 * ## Why it names no verdict vocabulary
 *
 * The ingest-path confinement pin (`packages/llmwiki-kg/ts/src/core/lint/lint-verdict.test.ts`)
 * allows exactly three modules to read the lint verdict, and this file must not become a fourth
 * reader: it reads the registers' DECLARATIONS and one test file's text, and neither names a
 * verdict.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { KG_FLOW_SURFACE } from "../../../llmwiki-kg/ts/src/mcp/flow-surface.js";
import { WIKI_FLOW_SURFACE } from "../../../wiki/src/mcp/flow-surface.js";

/** The suite the shared sentence cites, repository-relative. */
const PROOF_SUITE = path.join("packages", "api", "src", "host", "wiki-hold-path-proof.test.ts");

/** Every flow operation id the sentence answers for; three per register, so six declarations. */
const RESOLUTION_PREFIX = "pending_resolution_";

/** The citation, as the sentence writes it: the file's own name and a line range. */
const CITATION = /wiki-hold-path-proof\.test\.ts:(\d+)-(\d+)/;

/**
 * The identifying line of each drive the sentence claims, verbatim from the `it(` descriptions.
 *
 * Case IDENTITIES, not assertions: the range is what has to cover all three, and a reworded case is
 * exactly the edit that has to re-derive the citation — which is why this file fails when it lands.
 */
const DRIVES: readonly string[] = [
  "refuses with the block's own code and token, and moves no stored row while it waits",
  "answers 200 justified, and the re-issued ingest answers 200 with its rows stored",
  "answers 200 rejected with its exact outcome, and the re-issued ingest still refuses",
];

/** The evidence the six resolution declarations serve, per register, in declaration order. */
function servedEvidence(): { register: string; text: string }[] {
  return [WIKI_FLOW_SURFACE, KG_FLOW_SURFACE].flatMap((surface) =>
    surface.ops
      .filter((operation) => operation.id.startsWith(RESOLUTION_PREFIX))
      .map((operation) => ({ register: surface.dimension, text: operation.evidence })),
  );
}

/**
 * The line range the sentence cites.
 *
 * @param text - The shared sentence.
 * @returns The first and last cited line, or a failure naming the sentence that cites nothing.
 */
function citedRange(text: string): { from: number; to: number } {
  const match = CITATION.exec(text);
  if (match === null) {
    throw new Error(`the resolution evidence cites no line range of the proof suite: ${text}`);
  }
  return { from: Number(match[1]), to: Number(match[2]) };
}

describe("the resolution evidence is one sentence, cited to one real place (S1)", () => {
  it("serves the SAME sentence from both registers, by value", () => {
    const served = servedEvidence();

    expect(served.map((entry) => entry.register)).toEqual([
      WIKI_FLOW_SURFACE.dimension, WIKI_FLOW_SURFACE.dimension, WIKI_FLOW_SURFACE.dimension,
      KG_FLOW_SURFACE.dimension, KG_FLOW_SURFACE.dimension, KG_FLOW_SURFACE.dimension,
    ]);
    // Equal BY VALUE: two literals that happened to be pasted once can diverge on the next edit,
    // and each register would then serve a claim the other does not make.
    expect(new Set(served.map((entry) => entry.text)).size).toBe(1);
    expect(served[0]?.text).toMatch(/exactly one production rule declares HIGH: kg\.relationship-cycle/);
  });

  it("cites a range that really contains the hold, the justify and the reject drives", async () => {
    const served = servedEvidence();
    const ranges = served.map((entry) => citedRange(entry.text));
    // One sentence means one citation, so every declaration names the same range.
    expect(ranges.every((range) => range.from === ranges[0]?.from && range.to === ranges[0]?.to)).toBe(true);

    const { from, to } = ranges[0] ?? { from: 0, to: 0 };
    const lines = (await readFile(path.resolve(PROOF_SUITE), "utf8")).split("\n");
    expect(from).toBeGreaterThan(0);
    expect(to).toBeGreaterThanOrEqual(from);
    expect(to).toBeLessThanOrEqual(lines.length);

    const span = lines.slice(from - 1, to).join("\n");
    for (const drive of DRIVES) expect(span).toContain(drive);
    // The range covers the three CASES and nothing else: a range that swallowed the whole file
    // would contain them too, and would stop meaning "these three drives".
    expect(span.match(/^\s+it\(/gm)?.length).toBe(DRIVES.length);
  });
});
