/**
 * @file packages/llmwiki-kg/ts/src/core/link-candidates/pairs.live.test.ts
 * @description Slice 1's two statements run against a REAL, fully migrated schema: the
 * evidence-ref join and its exact equality, the LEFT JOIN that decides whether a target has a
 * page, the chunk ref a candidate carries, and the determinism of the whole read.
 *
 * ## Why this file exists beside `pairs.test.ts` and `detect.test.ts`
 *
 * Both of those suites hand the generator a stub `Database`, so they prove the fold and they prove
 * NOTHING about the SQL. Measured against this file's cases: widening `readMentionRows`' predicate
 * to `where e.stack_id = ${stackId} or true`, or replacing its exact ref equality with a `like`
 * suffix match, leaves every stubbed assertion green, because no stub ever runs the join. The two
 * statements are where the Stack scoping and the ref equality actually live, so they are executable
 * here or they are not executable at all.
 *
 * ## Why the fixture rows are the ones a reader would find
 *
 * The ref stored is the one `entityRef` (`routes/ingest/candidates.ts:95-96`) builds, which the only
 * production writer stores verbatim; the page row is the one `GET /aks/v1/pages` caches on a miss;
 * the evidence row carries the columns `writeEvidenceRows` fills. A fixture that wrote its own
 * spelling of any of the three would be testing a format nothing produces.
 *
 * ## What each case would fail on
 *
 * - the ref case fails if the predicate matches a suffix, a prefix, or the positional shape
 *   `entity:<document>:<chunk>:<index>` (`core/candidates/parse.ts:76`);
 * - the page case fails if `pageSlug` is invented from `ontology_entities.name` instead of read from
 *   `entity_pages.entity_name`, or if a page-less entity becomes a target;
 * - the chunk case fails if `chunkRef` is spelled with anything but `<document_id>:<chunk_index>`;
 * - the determinism case fails if two consecutive reads disagree byte for byte;
 * - the unknown-Stack case fails if a random uuid sees rows of a populated Stack.
 */
import { randomUUID } from "node:crypto";

import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import { entityRef } from "../../routes/ingest/candidates.js";
import { idOf, withKgAxisFixture, type KgAxisFixture } from "../../testing/kg-axis-suite.js";
import { detectLinkCandidates } from "./detect.js";
import { readMentionRows } from "./pairs.js";

/** The rows the mention read returns, as the read itself declares them. */
type MentionRows = Awaited<ReturnType<typeof readMentionRows>>;

/** One `entity` evidence row: the ref the ingest writer would store, and where it sits. */
interface MentionSpec {
  /** The `candidate_ref` to store. The positional shape is stored on purpose in one case. */
  readonly ref: string;
  readonly chunkIndex: number;
  readonly text: string;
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

/** Store one mention exactly as `persist-classification.ts` stores an `entity` evidence row. */
async function storeMention(
  client: Sql,
  stackId: string,
  documentId: string,
  mention: MentionSpec,
): Promise<void> {
  await client`
    insert into kg_evidence
      (stack_id, candidate_kind, candidate_ref, document_id, chunk_index, evidence_text)
    values (${stackId}, 'entity', ${mention.ref}, ${documentId}, ${mention.chunkIndex},
            ${mention.text})`;
}

/**
 * Store one entity per name, each with a cached page named after itself.
 *
 * Only the cases that need the page's name to be unremarkable use this: the case that proves WHERE
 * `pageSlug` comes from caches a page whose name differs from its entity's, and writes that row
 * itself, so the source stays observable.
 */
async function seedPagedEntities(
  fixture: KgAxisFixture,
  names: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const ids = await fixture.namedEntities(
    names.map((name) => ({ name, identityKey: name.toLowerCase() })),
  );
  for (const name of names) await cachePage(fixture.client, fixture.stackId, idOf(ids, name), name);
  return ids;
}

describe("the evidence-ref join against a live schema", () => {
  it("resolves each stored ref to its own entity and drops the positional shape", async () => {
    const measured = await withKgAxisFixture(
      "lc-live-ref",
      async ({ client, db, stackId, document, namedEntities }) => {
        const documentId = await document();
        const ids = await namedEntities([
          { name: "Jordan", identityKey: "jordan#ctx:legal" },
          { name: "Legal Team", identityKey: "legal" },
        ]);
        const mentions: readonly MentionSpec[] = [
          { ref: entityRef(documentId, "jordan#ctx:legal"), chunkIndex: 0, text: "Jordan" },
          { ref: entityRef(documentId, "legal"), chunkIndex: 0, text: "Legal Team" },
          { ref: `entity:${documentId}:0:1`, chunkIndex: 0, text: "positional" },
        ];
        for (const mention of mentions) await storeMention(client, stackId, documentId, mention);
        return { documentId, ids, rows: await readMentionRows(db, stackId) };
      },
    );

    const resolved = resolvedRefs(measured.rows);

    // The two anchored keys resolve to their OWN entity. A suffix match would let `legal` absorb
    // the evidence of `jordan#ctx:legal`, which is why the anchored key is in this fixture at all.
    expect(resolved).toEqual([
      [
        entityRef(measured.documentId, "jordan#ctx:legal"),
        "jordan#ctx:legal",
        idOf(measured.ids, "Jordan"),
      ],
      [entityRef(measured.documentId, "legal"), "legal", idOf(measured.ids, "Legal Team")],
    ]);
    // `entity:<document>:0:1` names no entity of any Stack, so the stored row is filtered out
    // rather than resolved to whichever entity happened to sit at position 1.
    expect(measured.rows).toHaveLength(2);
  });
});

/** The ref, the key and the entity of every row, ordered so the comparison cannot depend on heap order. */
function resolvedRefs(rows: MentionRows): readonly (readonly string[])[] {
  return rows.map((row) => [row.candidate_ref, row.identity_key, row.entity_id]).sort();
}

describe("the page and the chunk a candidate carries against a live schema", () => {
  it("reads the slug from entity_pages and leaves a page-less entity out of the answer", async () => {
    const measured = await withKgAxisFixture(
      "lc-live-pages",
      async ({ client, db, stackId, document, namedEntities }) => {
        const documentId = await document();
        const ids = await namedEntities([
          { name: "Billing", identityKey: "billing" },
          { name: "Ledger", identityKey: "ledger" },
        ]);
        // The cached page's name deliberately differs from the entity's own name: `pageSlug` is
        // the page address, so it can only come from this row.
        await cachePage(client, stackId, idOf(ids, "Billing"), "Billing Service");
        for (const key of ["billing", "ledger"]) {
          await storeMention(client, stackId, documentId, {
            ref: entityRef(documentId, key),
            chunkIndex: 3,
            text: key,
          });
        }
        return {
          documentId,
          ids,
          rows: await readMentionRows(db, stackId),
          candidates: await detectLinkCandidates(db, stackId),
        };
      },
    );

    const slugs = new Map(measured.rows.map((row) => [row.identity_key, row.page_slug]));
    expect(slugs.get("billing")).toBe("Billing Service");
    expect(slugs.get("ledger")).toBeNull();

    const only = measured.candidates[0];
    expect(measured.candidates).toHaveLength(1);
    expect(only?.pageSlug).toBe("Billing Service");
    expect(only?.entityId).toBe(idOf(measured.ids, "Billing"));
    // `<document_id>:<chunk_index>`, and nothing else: this is the address a reader follows back.
    expect(only?.chunkRef).toBe(`${measured.documentId}:3`);
    expect(only?.chunkRef).toMatch(/^[0-9a-f-]{36}:\d+$/);
    expect(measured.candidates.some((entry) => entry.pageSlug !== "Billing Service")).toBe(false);
  });
});

describe("determinism against a live schema", () => {
  it("answers two consecutive reads with byte-identical output", async () => {
    const measured = await withKgAxisFixture(
      "lc-live-deterministic",
      async (fixture) => {
        const documentId = await fixture.document();
        await seedPagedEntities(fixture, ["Ada Lovelace", "Analytical Engine", "Difference Engine"]);
        for (const [chunkIndex, key] of [
          [0, "ada lovelace"],
          [0, "analytical engine"],
          [1, "ada lovelace"],
          [1, "difference engine"],
        ] as const) {
          await storeMention(fixture.client, fixture.stackId, documentId, {
            ref: entityRef(documentId, key),
            chunkIndex,
            text: key,
          });
        }
        return {
          first: await detectLinkCandidates(fixture.db, fixture.stackId),
          second: await detectLinkCandidates(fixture.db, fixture.stackId),
        };
      },
    );

    expect(measured.first.length).toBeGreaterThan(0);
    expect(JSON.stringify(measured.second)).toBe(JSON.stringify(measured.first));
  });
});

describe("a Stack nothing holds", () => {
  it("reads no mention and proposes no candidate for a random uuid", async () => {
    const measured = await withKgAxisFixture(
      "lc-live-unknown-stack",
      async (fixture) => {
        const documentId = await fixture.document();
        await seedPagedEntities(fixture, ["Payment Service", "Invoice"]);
        for (const key of ["payment service", "invoice"]) {
          await storeMention(fixture.client, fixture.stackId, documentId, {
            ref: entityRef(documentId, key),
            chunkIndex: 0,
            text: key,
          });
        }
        const unknown = randomUUID();
        return {
          rows: await readMentionRows(fixture.db, unknown),
          candidates: await detectLinkCandidates(fixture.db, unknown),
          // The populated Stack answering the same call is what makes the two answers above a
          // measurement of the id rather than of an empty database.
          seeded: await detectLinkCandidates(fixture.db, fixture.stackId),
        };
      },
    );

    expect(measured.rows).toEqual([]);
    expect(measured.candidates).toEqual([]);
    expect(measured.seeded.map((candidate) => candidate.pageSlug)).toEqual([
      "Invoice",
      "Payment Service",
    ]);
  });
});
