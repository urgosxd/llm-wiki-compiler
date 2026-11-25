/**
 * @file packages/llmwiki-kg/ts/src/core/link-candidates/pairs.test.ts
 * @description The slice-1 read side: chunk folding, oriented pairing, pair breadth, and the one
 * evidence-ref predicate the generator resolves mentions with.
 *
 * ## Why the ref test imports the production constructor
 *
 * `kg_evidence.candidate_ref` has exactly one authoritative builder for entity evidence,
 * `entityRef` (`routes/ingest/candidates.ts:95-96`), whose output the only production writer
 * (`routes/ingest/persist-classification.ts:91-124`) stores verbatim. Importing it here is what
 * makes this suite fail if the predicate in `pairs.ts` ever drifts from the stored format: a green
 * suite over a predicate nothing satisfies would be a test over an empty set.
 */

import { describe, expect, it } from "vitest";

import { entityRef } from "../../routes/ingest/candidates.js";
import {
  chunkUnits,
  evidenceRef,
  pairBreadth,
  pairKey,
  pairsOf,
  resolvesToEntity,
} from "./pairs.js";

/** The document most fixture mentions of this suite live in. */
const DOCUMENT_ID = "9e6b0f36-1c1e-4a4e-9a1e-2b0f4d5c6a71";

/** A second fixture document, used where breadth needs two. */
const OTHER_DOCUMENT_ID = "1a2b3c4d-0000-4000-8000-000000000002";

/** One evidence mention, with its ref built the way the ingest writer builds it. */
function mentionRow(fields: {
  readonly documentId: string;
  readonly chunkIndex: number;
  readonly evidenceText: string;
  readonly entityId: string;
  readonly identityKey: string;
  readonly entityName: string;
  readonly pageSlug: string | null;
}): {
  readonly document_id: string;
  readonly chunk_index: number;
  readonly evidence_text: string;
  readonly candidate_ref: string;
  readonly entity_id: string;
  readonly identity_key: string;
  readonly entity_name: string;
  readonly page_slug: string | null;
} {
  return {
    document_id: fields.documentId,
    chunk_index: fields.chunkIndex,
    evidence_text: fields.evidenceText,
    candidate_ref: evidenceRef(fields.documentId, fields.identityKey),
    entity_id: fields.entityId,
    identity_key: fields.identityKey,
    entity_name: fields.entityName,
    page_slug: fields.pageSlug,
  };
}

/** Ada and the Analytical Engine, mentioned in chunk 0 of the fixture document. */
function twoEntityRows(documentId: string = DOCUMENT_ID, chunkIndex = 0): readonly ReturnType<typeof mentionRow>[] {
  return [
    mentionRow({
      documentId,
      chunkIndex,
      evidenceText: "Ada Lovelace",
      entityId: "a1",
      identityKey: "ada lovelace",
      entityName: "Ada Lovelace",
      pageSlug: "Ada Lovelace",
    }),
    mentionRow({
      documentId,
      chunkIndex,
      evidenceText: "Analytical Engine",
      entityId: "b2",
      identityKey: "analytical engine",
      entityName: "Analytical Engine",
      pageSlug: "Analytical Engine",
    }),
  ];
}

/** The same pair in two chunks of one document and in one chunk of another. */
function breadthRows(): readonly ReturnType<typeof mentionRow>[] {
  return [
    ...twoEntityRows(DOCUMENT_ID, 0),
    ...twoEntityRows(DOCUMENT_ID, 1),
    ...twoEntityRows(OTHER_DOCUMENT_ID, 0),
  ];
}

/** One unit, or a failure naming the fixture: the fold must produce something here. */
function onlyUnit(rows: readonly ReturnType<typeof mentionRow>[]) {
  const unit = chunkUnits(rows)[0];
  if (unit === undefined) throw new Error("fixture produced no chunk unit");
  return unit;
}

describe("chunkUnits folding", () => {
  it("holds one unit per document and chunk, entities ordered by id", () => {
    const units = chunkUnits(twoEntityRows());

    expect(units).toHaveLength(1);
    expect(units[0]?.mentions.map((mention) => [mention.entityId, mention.pageSlug])).toEqual([
      ["a1", "Ada Lovelace"],
      ["b2", "Analytical Engine"],
    ]);
  });

  it("collapses a repeated mention to one entry, keeping the lowest anchor text", () => {
    const rows = [
      ...twoEntityRows(),
      mentionRow({
        documentId: DOCUMENT_ID,
        chunkIndex: 0,
        evidenceText: "Ada L.",
        entityId: "a1",
        identityKey: "ada lovelace",
        entityName: "Ada Lovelace",
        pageSlug: "Ada Lovelace",
      }),
    ];

    const unit = onlyUnit(rows);

    expect(unit.mentions).toHaveLength(2);
    expect(unit.mentions[0]?.anchorText).toBe("Ada L.");
  });
});

describe("chunkUnits ordering and page rows", () => {
  it("orders units by document then chunk, whatever order the rows arrived in", () => {
    const rows = [
      ...twoEntityRows("doc-b", 0),
      ...twoEntityRows("doc-a", 1),
      ...twoEntityRows("doc-a", 0),
    ];

    const refs = chunkUnits(rows).map((unit) => `${unit.documentId}:${String(unit.chunkIndex)}`);

    expect(refs).toEqual(["doc-a:0", "doc-a:1", "doc-b:0"]);
  });

  it("carries an entity with no cached page row, with an undefined page slug", () => {
    const rows = [
      mentionRow({
        documentId: DOCUMENT_ID,
        chunkIndex: 0,
        evidenceText: "Analytical Engine",
        entityId: "b2",
        identityKey: "analytical engine",
        entityName: "Analytical Engine",
        pageSlug: null,
      }),
    ];

    expect(onlyUnit(rows).mentions[0]?.pageSlug).toBeUndefined();
  });
});

describe("pairsOf", () => {
  it("yields both orientations of one pair and never a self pair", () => {
    const pairs = pairsOf(onlyUnit(twoEntityRows()));

    expect(pairs.map((pair) => [pair.host.entityId, pair.target.entityId])).toEqual([
      ["a1", "b2"],
      ["b2", "a1"],
    ]);
  });
});

describe("pairBreadth", () => {
  it("counts chunks as occurrences and documents as breadth", () => {
    const breadth = pairBreadth(chunkUnits(breadthRows()));

    expect(breadth.get(pairKey("a1", "b2"))).toEqual({ occurrences: 3, documentCount: 2 });
  });
});

describe("evidence ref format", () => {
  it("matches the ref the one production writer stores", () => {
    // `routes/ingest/candidates.ts:95-96` is the authoritative builder; its value reaches
    // `kg_evidence.candidate_ref` verbatim through `persist-classification.ts:91-124`.
    expect(evidenceRef(DOCUMENT_ID, "ada lovelace")).toBe(entityRef(DOCUMENT_ID, "ada lovelace"));
  });

  it("accepts the stored ref and rejects the positional shape and prefix collisions", () => {
    const stored = entityRef(DOCUMENT_ID, "jordan#ctx:legal");

    expect(resolvesToEntity(stored, DOCUMENT_ID, "jordan#ctx:legal")).toBe(true);
    // A suffix or prefix match would let an entity keyed `legal` absorb the anchored evidence.
    expect(resolvesToEntity(stored, DOCUMENT_ID, "legal")).toBe(false);
    expect(resolvesToEntity(stored, OTHER_DOCUMENT_ID, "jordan#ctx:legal")).toBe(false);
    // `core/candidates/parse.ts:76` builds `entity:<document>:<chunkIndex>:<index>` in memory; no
    // entity of a Stack carries such a key, so it resolves to nothing.
    expect(resolvesToEntity(`entity:${DOCUMENT_ID}:0:1`, DOCUMENT_ID, "ada lovelace")).toBe(false);
  });
});
