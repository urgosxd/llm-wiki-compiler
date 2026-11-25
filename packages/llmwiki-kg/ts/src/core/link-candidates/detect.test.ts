/**
 * @file packages/llmwiki-kg/ts/src/core/link-candidates/detect.test.ts
 * @description Slice-1 behaviour: which mentions become link candidates, which pairs a stored edge
 * suppresses, how the score is built, and how the result is ordered and bounded.
 *
 * The `Database` here is a stub, exactly like the route suite's precedent
 * (`kg-app-harness.ts:103-111`): the generator is one read and a pure fold, so a live Postgres would
 * only re-prove the SQL the module states, and these assertions are about the fold.
 */

import { describe, expect, it } from "vitest";

import type { Database } from "../../db.js";
import { detectLinkCandidates } from "./detect.js";
import { evidenceRef } from "./pairs.js";
import {
  LINK_CANDIDATE_DEFAULT_LIMIT,
  LINK_CANDIDATE_MAX_SCORE,
  type LinkCandidate,
} from "./types.js";

/** The document most fixture mentions of this suite live in. */
const DOCUMENT_ID = "0b5d0f5c-6f5f-4a2b-9f7e-1d3c5b7a9e11";

/** A second fixture document, used where score breadth needs two. */
const OTHER_DOCUMENT_ID = "1a2b3c4d-0000-4000-8000-000000000002";

/** The three fixture entities, each with a cached page. */
const NAMES: Record<string, { readonly identityKey: string; readonly pageSlug: string }> = {
  a1: { identityKey: "ada lovelace", pageSlug: "Ada Lovelace" },
  b2: { identityKey: "analytical engine", pageSlug: "Analytical Engine" },
  c3: { identityKey: "difference engine", pageSlug: "Difference Engine" },
};

/** One mention row: `pageSlug` null stands for an entity with no cached page. */
function mentionRow(fields: {
  readonly documentId: string;
  readonly chunkIndex: number;
  readonly entityId: string;
  readonly pageSlug: string | null;
}): Record<string, unknown> {
  const named = NAMES[fields.entityId];
  if (named === undefined) throw new Error(`unknown fixture entity ${fields.entityId}`);
  return {
    document_id: fields.documentId,
    chunk_index: fields.chunkIndex,
    evidence_text: named.identityKey,
    candidate_ref: evidenceRef(fields.documentId, named.identityKey),
    entity_id: fields.entityId,
    identity_key: named.identityKey,
    entity_name: named.pageSlug,
    page_slug: fields.pageSlug,
  };
}

/** One `ontology_relationships` row, reduced to the two ids the exclusion needs. */
function edgeRow(from: string, to: string): Record<string, unknown> {
  return { from_id: from, to_id: to };
}

/**
 * A `Database` stand-in answering the generator's two reads in order.
 *
 * Answers are positional because the generator issues its reads in a fixed order: mentions first,
 * relationship endpoints second.
 */
function stubDatabase(answers: readonly (readonly unknown[])[]): Database {
  let call = 0;
  return {
    execute: () => {
      const rows = answers[call] ?? [];
      call += 1;
      return Promise.resolve(rows);
    },
  } as unknown as Database;
}

/** The generator against one set of mentions and edges. */
async function detect(
  rows: readonly unknown[],
  edges: readonly unknown[] = [],
  limit?: number,
): Promise<readonly LinkCandidate[]> {
  const database = stubDatabase([rows, edges]);
  return detectLinkCandidates(database, "stack-1", limit === undefined ? {} : { limit });
}

/** Three entities of one chunk of one document. */
function chunkMentions(
  documentId: string,
  chunkIndex: number,
  entityIds: readonly string[],
): readonly Record<string, unknown>[] {
  return entityIds.map((entityId) => mentionRow({ documentId, chunkIndex, entityId, pageSlug: NAMES[entityId]?.pageSlug ?? null }));
}

/** Ada has a cached page, the other entity does not: one target, one candidate. */
function pageAndPageLess(): readonly Record<string, unknown>[] {
  return [
    mentionRow({ documentId: DOCUMENT_ID, chunkIndex: 0, entityId: "a1", pageSlug: "Ada Lovelace" }),
    mentionRow({ documentId: DOCUMENT_ID, chunkIndex: 0, entityId: "b2", pageSlug: null }),
  ];
}

/** Ada and the Analytical Engine across two documents, plus the Difference Engine in one chunk. */
function threeEntityRows(): readonly Record<string, unknown>[] {
  return [
    ...chunkMentions(DOCUMENT_ID, 0, ["a1", "b2", "c3"]),
    ...chunkMentions(DOCUMENT_ID, 1, ["a1", "b2"]),
    ...chunkMentions(OTHER_DOCUMENT_ID, 0, ["a1", "b2"]),
  ];
}

/** The same pair across three chunks of one document and one chunk of another. */
function saturatedRows(): readonly Record<string, unknown>[] {
  return [
    ...chunkMentions(DOCUMENT_ID, 0, ["a1", "b2"]),
    ...chunkMentions(DOCUMENT_ID, 1, ["a1", "b2"]),
    ...chunkMentions(DOCUMENT_ID, 2, ["a1", "b2"]),
    ...chunkMentions(OTHER_DOCUMENT_ID, 0, ["a1", "b2"]),
  ];
}

describe("detectLinkCandidates emission", () => {
  it("emits one candidate per target mention, scored from stored structure alone", async () => {
    expect(await detect(pageAndPageLess())).toEqual([
      {
        pageSlug: "Ada Lovelace",
        entityId: "a1",
        anchorText: "ada lovelace",
        chunkRef: `${DOCUMENT_ID}:0`,
        score: 0.35,
      },
    ]);
  });

  it("emits nothing when no mentioned entity has a cached page row", async () => {
    const pageLess = pageAndPageLess().map((row) => ({ ...row, page_slug: null }));

    expect(await detect(pageLess)).toEqual([]);
  });
});

describe("detectLinkCandidates exclusions", () => {
  it("excludes a pair an `ontology_relationships` row already joins, in either orientation", async () => {
    expect(await detect(pageAndPageLess(), [edgeRow("a1", "b2")])).toEqual([]);
    expect(await detect(pageAndPageLess(), [edgeRow("b2", "a1")])).toEqual([]);
  });
});

describe("detectLinkCandidates ordering", () => {
  it("orders by score, then page slug, then chunk", async () => {
    const all = await detect(threeEntityRows(), [], LINK_CANDIDATE_DEFAULT_LIMIT);

    expect(all).toHaveLength(7);
    expect(all.map((candidate) => candidate.pageSlug)).toEqual([
      "Ada Lovelace",
      "Ada Lovelace",
      "Ada Lovelace",
      "Analytical Engine",
      "Analytical Engine",
      "Analytical Engine",
      "Difference Engine",
    ]);
    expect(all.at(-1)?.score).toBe(0.35);
  });

  it("bounds the result to the requested limit, keeping the strongest", async () => {
    const bounded = await detect(threeEntityRows(), [], 3);

    expect(bounded.map((candidate) => [candidate.pageSlug, candidate.chunkRef])).toEqual([
      ["Ada Lovelace", `${DOCUMENT_ID}:0`],
      ["Ada Lovelace", `${DOCUMENT_ID}:1`],
      ["Ada Lovelace", `${OTHER_DOCUMENT_ID}:0`],
    ]);
  });

  it("refuses a limit that is not a positive integer", async () => {
    await expect(detect(pageAndPageLess(), [], 0)).rejects.toThrow(RangeError);
  });
});

describe("detectLinkCandidates score", () => {
  it("stays inside [0, 1], saturates, and repeats exactly", async () => {
    const first = await detect(saturatedRows(), [], LINK_CANDIDATE_DEFAULT_LIMIT);
    const second = await detect(saturatedRows(), [], LINK_CANDIDATE_DEFAULT_LIMIT);

    expect(second).toEqual(first);
    expect(first.every((candidate) => candidate.score >= 0 && candidate.score <= 1)).toBe(true);
    expect(Math.max(...first.map((candidate) => candidate.score))).toBe(LINK_CANDIDATE_MAX_SCORE);
  });
});
