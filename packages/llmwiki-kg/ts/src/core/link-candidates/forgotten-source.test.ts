/**
 * @file packages/llmwiki-kg/ts/src/core/link-candidates/forgotten-source.test.ts
 * @description A forgotten document's mentions are NOT read, so the link-candidate endpoint never
 * serves the verbatim text of a source that left the Stack (S21f).
 *
 * ## The leak this case exists for
 *
 * `readMentionRows` carries `kg_evidence.evidence_text` into `LinkCandidate.anchorText`, which
 * `GET /aks/v1/link-candidates/:stackId` serves to a client. A forgotten document keeps its rows
 * (S21e) and its evidence rows are no longer erased by the cascade that used to fire on the document
 * delete, so the read handed back the exact sentence the source no longer holds. Measured on the
 * staged tree with two live sources and one forgotten, the L1 candidates came out as
 * `[["kept gateway","90e4b359…:0"],["gone gateway","d66f889e…:0"], …]` against a baseline whose
 * answer was the kept source twice — the erasure's text coming back through the side door.
 *
 * ## What the two halves of this file prove
 *
 * - the mention read itself: no row of the forgotten document survives it, while the id, the Stack
 *   and the chunk coordinate of the live document's rows are untouched, so the filter dropped the
 *   right rows and only those;
 * - the SERVED answer: `detectLinkCandidates` — what the router serves — carries no `anchorText` from
 *   the forgotten document, with the same candidate visible BEFORE the forget, so the assertion
 *   cannot pass for a corpus that never had one.
 */
import { randomUUID } from "node:crypto";

import type { Sql } from "postgres";
import { expect, it } from "vitest";

import { entityRef } from "../../routes/ingest/candidates.js";
import { idOf, withKgAxisFixture, type KgAxisFixture } from "../../testing/kg-axis-suite.js";
import { forgetDocumentRow } from "../document-consolidation.js";
import { detectLinkCandidates } from "./detect.js";
import { readMentionRows } from "./pairs.js";

/** The `storage_path` a fixture document is registered under, which is the source the forget names. */
function sourceOf(slug: string, label: string): string {
  return `link-candidates/${slug}/${label}.md`;
}

/**
 * Register one document row under its own source identity.
 *
 * Hand-written rather than `registerDocumentRow`, because that function is content-addressed per
 * (source, body) and two documents of one fixture Stack must be two ROWS: the case is about one of
 * them leaving while the other stays.
 */
async function addDocument(client: Sql, stackId: string, source: string): Promise<string> {
  const documentId = randomUUID();
  await client`
    insert into stack_documents (id, stack_id, filename, storage_path, size_bytes, source_hash)
    values (${documentId}, ${stackId}, ${source.split("/").at(-1) ?? source}, ${source},
            ${1}, ${randomUUID()})`;
  return documentId;
}

/** Cache one entity's page, the way `GET /aks/v1/pages` stores it on a cache miss. */
async function cachePage(
  client: Sql,
  stackId: string,
  entityId: string,
  entityName: string,
): Promise<void> {
  await client`
    insert into entity_pages (entity_id, stack_id, entity_name, markdown, graph_version)
    values (${entityId}, ${stackId}, ${entityName}, ${`# ${entityName}`}, 'gv-1')`;
}

/** Store one mention the way `persist-classification.ts` stores an `entity` evidence row. */
async function storeMention(
  client: Sql,
  stackId: string,
  documentId: string,
  ref: string,
  text: string,
): Promise<void> {
  await client`
    insert into kg_evidence
      (stack_id, candidate_kind, candidate_ref, document_id, chunk_index, evidence_text)
    values (${stackId}, 'entity', ${ref}, ${documentId}, ${0}, ${text})`;
}

/** The two documents and the entity ids one fixture stack holds for this case. */
interface Corpus {
  readonly keptDocumentId: string;
  readonly goneDocumentId: string;
  readonly entities: ReadonlyMap<string, string>;
}

/**
 * Store the corpus: two documents under two sources, two entities with cached pages, two mentions in
 * each document.
 *
 * TWO mentions per document, so each one carries a pair the endpoint can offer a link for: the leak is
 * a candidate whose `anchorText` is the FORGOTTEN document's own quote, not a row that merely resolves
 * to a forgotten entity. A cached page per entity because an entity with no page is not a candidate
 * TARGET (the read left-joins `entity_pages` and drops a null slug).
 */
async function seedCorpus(fixture: KgAxisFixture): Promise<Corpus> {
  const { client, stackId, slug } = fixture;
  const keptDocumentId = await fixture.document();
  const goneDocumentId = await addDocument(client, stackId, sourceOf(slug, "gone"));
  const entities = await fixture.namedEntities([
    { name: "Kept Gateway", identityKey: "kept gateway" },
    { name: "Gone Gateway", identityKey: "gone gateway" },
  ]);
  for (const name of ["Kept Gateway", "Gone Gateway"]) {
    await cachePage(client, stackId, idOf(entities, name), name);
  }
  for (const [documentId, text] of [
    [keptDocumentId, "kept gateway"],
    [goneDocumentId, "gone gateway"],
  ] as const) {
    await storeMention(client, stackId, documentId, entityRef(documentId, "kept gateway"), text);
    await storeMention(client, stackId, documentId, entityRef(documentId, "gone gateway"), text);
  }
  return { keptDocumentId, goneDocumentId, entities };
}

it("serves no anchor text from a forgotten document (S21f)", async () => {
  const measured = await withKgAxisFixture("lc-forgotten", async (fixture) => {
    const corpus = await seedCorpus(fixture);
    const { db, stackId } = fixture;
    const before = await detectLinkCandidates(db, stackId);
    const rowsBefore = await readMentionRows(db, stackId);
    await db.transaction((tx) => forgetDocumentRow(tx, stackId, corpus.goneDocumentId));
    const after = await detectLinkCandidates(db, stackId);
    const rowsAfter = await readMentionRows(db, stackId);
    return { ...corpus, after, before, rowsAfter, rowsBefore };
  });

  // Printed rather than only asserted, because the leak IS the list: the pair `[anchorText, chunkRef]`
  // is what the endpoint publishes, and a reader should see the forgotten sentence in it or not.
  const pairs = (candidates: readonly { anchorText: string; chunkRef: string }[]) =>
    candidates.map((candidate) => [candidate.anchorText, candidate.chunkRef]);
  console.log(`lc-forgotten: before=${JSON.stringify(pairs(measured.before))}`);
  console.log(`lc-forgotten: after =${JSON.stringify(pairs(measured.after))}`);

  // BEFORE: the leak is real, so the assertion below cannot pass for a corpus that never carried it.
  expect(measured.rowsBefore.map((row) => row.document_id)).toContain(measured.goneDocumentId);
  expect(measured.before.map((candidate) => candidate.anchorText)).toContain("gone gateway");

  // AFTER: not one row of the forgotten document survives the read …
  expect(measured.rowsAfter.map((row) => row.document_id)).not.toContain(measured.goneDocumentId);
  // … and every row it DOES return belongs to the live document, at the chunk coordinate and with the
  // quote it was stored under, so the filter dropped the right rows rather than all of them.
  expect(new Set(measured.rowsAfter.map((row) => row.document_id))).toEqual(
    new Set([measured.keptDocumentId]),
  );
  expect(
    measured.rowsAfter.every((row) => row.chunk_index === 0 && row.evidence_text === "kept gateway"),
  ).toBe(true);

  // The SERVED answer — `anchorText` is what the router publishes — carries no forgotten text, and
  // the candidate the live document supports is still there.
  const servedText = measured.after.map((candidate) => candidate.anchorText);
  expect(servedText).not.toContain("gone gateway");
  expect(servedText).toContain("kept gateway");
  // The chunk a candidate points at is `<document>:<chunk>`, and none of them may name the forgotten
  // document: the anchor text is the sentence the endpoint would otherwise quote from it.
  expect(measured.after.map((candidate) => candidate.chunkRef)).not.toContain(
    `${measured.goneDocumentId}:0`,
  );
  expect(measured.after.map((candidate) => candidate.chunkRef)).toContain(
    `${measured.keptDocumentId}:0`,
  );
  // The ENTITY is not what was forgotten — the document is — so "Gone Gateway" may still be a
  // candidate TARGET for the live source's mentions, and asserting otherwise would be a different
  // rule than the one whose leak this case is.
  expect(measured.after.map((candidate) => candidate.entityId)).toContain(
    idOf(measured.entities, "Gone Gateway"),
  );
});
