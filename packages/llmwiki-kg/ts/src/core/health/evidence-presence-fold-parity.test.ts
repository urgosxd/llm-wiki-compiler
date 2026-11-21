/**
 * @file packages/llmwiki-kg/ts/src/core/health/evidence-presence-fold-parity.test.ts
 * @description A1c resolves a row to its evidence through ONE fold, in ONE language.
 *
 * ## The defect this suite pins
 *
 * A1c rebuilds the candidate key in SQL: `lower(regexp_replace(btrim(x), '[\s-]+', '_', 'g'))`.
 * That is a second implementation of `normalizeCatalogName` (`core/catalog/names.ts:40-41`), and
 * a second implementation is a second answer. It disagrees with the real fold in three ways, and
 * every one of them produces a FALSE finding — a row that carries a `kg_evidence` row reported
 * as having none:
 *
 * - `btrim` trims spaces only, so a leading or trailing tab or newline survives it, and the
 *   GLOBAL regexp then turns what is left of that edge run into `_` (`"\ttabbed\t"` → `_tabbed_`)
 *   where the real fold trims it away entirely (`trim` removes tabs and newlines too);
 * - PostgreSQL's `\s` is `[[:space:]]`, which does not include U+00A0, while JavaScript's `\s`
 *   does — so a non-breaking space is a separator in one fold and a literal in the other;
 * - `lower()` and `toLowerCase()` disagree on U+0130, whose full case mapping is `i` plus a
 *   combining dot, not a bare `i`.
 *
 * Non-breaking space is not exotic input here: it survives extraction from scraped and HTML
 * text, and an endpoint name carrying one is enough to make an evidenced relationship look
 * unevidenced.
 *
 * ## Why the fixture never hand-writes a ref
 *
 * The ref is written through `relationRef` (`routes/ingest/candidates.ts:100-108`), the exact
 * constructor ingest uses, so the evidence row carries the key the PRODUCT writes and not a
 * spelling this test invented. A hand-written ref would prove the axis agrees with this file.
 *
 * ## What each case drives
 *
 * Insert two entities and the edge between them, compose the ref through `relationRef` from the
 * same spellings, write the `kg_evidence` row, and measure A1c: an evidenced relationship owes
 * `count: 0` over a population of one, with nothing named. The spellings below are the ones the
 * SQL fold gets wrong; the padded and doubled-space spellings are the ones it happens to get
 * right, kept so the suite cannot pass by matching nothing at all.
 *
 * ## Why the last block reads the module source
 *
 * The real fix is not "make the SQL fold agree" — it is to DELETE it, so that one fold exists.
 * A behavioural case cannot pin that: a second fold that happened to agree today would pass
 * every case above and still be the defect. So the source is asserted directly: no
 * `regexp_replace`, and the real `normalizeCatalogName` imported. If someone reintroduces a
 * second fold, this block fails even while the behaviour is still right.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import type { HealthAxisRecord } from "@repo/foundation/health-report";

import { createDatabase } from "../../db.js";
import { freshDatabaseUrl, newStack } from "../../schema-open-classification-harness.js";
import { relationRef } from "../../routes/ingest/candidates.js";
import { withClient } from "../../testing/per-run-database.js";
import { EVIDENCE_ATTRIBUTION_AXIS, measureAttribution } from "./attribution.js";

/** One spelling the fold must treat as one label, and the plain label it is paired with. */
interface Spelling {
  /** What this case is about, as it will appear in a failure message. */
  readonly label: string;
  /** The endpoint name written to the entity row, the ref and the evidence row alike. */
  readonly from: string;
  /** The other endpoint, plain, except where the case is about a case-folding twin. */
  readonly to: string;
}

/** Every spelling A1c must resolve, driven through the real writer. */
const SPELLINGS: readonly Spelling[] = [
  { label: "a doubled interior space", from: "Double  Space", to: "Billing" },
  { label: "an interior hyphen", from: "Ledger-Store", to: "Billing" },
  { label: "a leading and trailing tab", from: "\tTabbed\t", to: "Billing" },
  { label: "a leading and trailing newline", from: "\nNewline\n", to: "Billing" },
  { label: "an interior non-breaking space", from: "Nobreak\u00a0Space", to: "Billing" },
  { label: "a non-breaking space pad", from: "\u00a0Nbsp\u00a0Pad\u00a0", to: "Billing" },
  { label: "surrounding spaces", from: "  Padded  ", to: "Billing" },
  // The U+0130 case cannot be built as `\u0130stanbul` beside an ASCII `istanbul` entity: the
  // schema folds an entity's `identity_key` with the DATABASE's `lower`, which maps U+0130 to a
  // bare `i`, so the two spellings collide on `unique_identity_per_stack` and one Stack cannot
  // hold both. That collision is the reason this case matters — the JS fold gives `i` plus a
  // combining dot, so the ref and the database disagree about the same label — and it is why
  // the pairing here is the fold question, not a two-entity fixture.
  { label: "U+0130", from: "\u0130stanbul", to: "Billing" },
];

/** Insert one entity and return its id. */
async function entityRow(client: Sql, stackId: string, name: string): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into ontology_entities (stack_id, name, type)
    values (${stackId}, ${name}, 'SYSTEM') returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`entity insert lost the row named ${JSON.stringify(name)}`);
  return id;
}

/** Insert the document every evidence row of one case points at, and return its id. */
async function documentRow(client: Sql, stackId: string): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into stack_documents (stack_id, filename, storage_path, size_bytes, source_hash)
    values (${stackId}, 'source.md', ${`${stackId}/source.md`}, 1024, ${`hash-${stackId}`})
    returning id`;
  const documentId = rows[0]?.id;
  if (documentId === undefined) throw new Error("document insert returned no row");
  return documentId;
}

/**
 * Create a Stack whose single relationship carries one evidence row, both written from the
 * same spellings through the same ref constructor.
 *
 * @param slug - Name of the Stack, unique per case.
 * @param spelling - The endpoint spellings under test.
 * @returns The Stack id.
 */
async function evidencedFixture(slug: string, spelling: Spelling): Promise<string> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, slug);
    const fromId = await entityRow(client, stackId, spelling.from);
    const toId = await entityRow(client, stackId, spelling.to);
    const documentId = await documentRow(client, stackId);
    await client`
      insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type, predicate)
      values (${stackId}, ${fromId}, ${toId}, 'requires', 'requires')`;
    const ref = relationRef(documentId, spelling.from, "requires", spelling.to);
    await client`
      insert into kg_evidence
        (stack_id, candidate_kind, candidate_ref, document_id, chunk_index, evidence_text)
      values (${stackId}, 'relationship', ${ref}, ${documentId}, 0, 'requires')`;
    return stackId;
  });
}

/** The A1c record, measured the way the route does: one connection, one handle. */
async function measureAxis(stackId: string): Promise<HealthAxisRecord> {
  const records = await withClient(freshDatabaseUrl(), (client) =>
    measureAttribution(createDatabase(client), stackId),
  );
  const axis = records[2];
  if (axis === undefined) throw new Error("measureAttribution produced no A1c record");
  return axis;
}

/** The path of the module whose source the structural block reads. */
const ATTRIBUTION_SOURCE = fileURLToPath(new URL("./attribution.ts", import.meta.url));

describe("A1c resolves evidence through the one real fold, not a second one in SQL", () => {
  for (const spelling of SPELLINGS) {
    it(`finds the evidence of a row whose endpoint carries ${spelling.label}`, async () => {
      const stackId = await evidencedFixture(
        `fold-${spelling.label.toLowerCase().replace(/\W+/g, "-")}`,
        spelling,
      );

      const axis = await measureAxis(stackId);

      expect(axis.axis).toBe(EVIDENCE_ATTRIBUTION_AXIS);
      expect(axis.state).toBe("measured");
      // An evidenced row owes silence. A count of 1 here is a FALSE finding: the row carries a
      // real kg_evidence row, written by the same ref constructor ingest uses.
      expect(axis.count).toBe(0);
      expect(axis.population).toBe(1);
      expect(axis.items).toEqual([]);
    });
  }
});

describe("A1c has exactly one fold, and it is the repository's", () => {
  const source = readFileSync(ATTRIBUTION_SOURCE, "utf8");

  it("rebuilds no fold in SQL", () => {
    // The deleted second implementation: `lower(regexp_replace(btrim(x), '[\s-]+', '_', 'g'))`.
    expect(source).not.toContain("regexp_replace");
  });

  it("imports the one real fold instead of reproducing it", () => {
    expect(source).toMatch(/import\s*\{[^}]*normalizeCatalogName[^}]*\}\s*from\s*"[^"]*catalog\/names\.js"/);
  });
});
