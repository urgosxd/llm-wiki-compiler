/**
 * @file packages/llmwiki-kg/ts/src/core/lint/lint-report-only.test.ts
 * @description S1, the report-only pin: `lint_kg` reads and never writes, and the property is
 * ENFORCED rather than promised — every row of every table the lint reads is fingerprinted before
 * and after a real run through `lintKgStack`, and the two fingerprints must be byte-identical.
 *
 * ## Why a fingerprint and not an allowlist of writes
 *
 * An allowlist refuses only the writes someone thought of. A `--fix` smuggled in behind a new
 * option, a normalization applied on read, or a row rewritten as a side effect of being judged all
 * pass one untouched. Comparing every row's content needs no guess about what a write would look
 * like, so it does not depend on the author's imagination.
 *
 * ## Why full row content and not a row count
 *
 * A count can stay equal while a column is rewritten: the same three entity rows, one of them
 * silently retyped, is exactly the "correction" a report-only lint must never perform. Each table
 * is therefore hashed as an ordered dump of `row_to_json` of every row, ordered by that same text
 * so the row order is a property of the data and not of the heap PostgreSQL happened to return.
 *
 * ## Why the table set is declared here, per module
 *
 * `LINT_READS_TABLES` states what the pin covers instead of implying it covers everything. The set
 * is DERIVED from the SQL the lint modules issue — the comment above the constant names the module
 * and the line of every read — and never copied from the wiki's own pin, whose tables are a
 * different set. A table the lint starts reading tomorrow shows up as a one-line diff whose absence
 * a reviewer can see.
 *
 * ## Why the fingerprint's own sensitivity is proven in the same test
 *
 * A fingerprint that always returned the same constant would pass forever. So the test ends by
 * writing deliberately to one of the fingerprinted tables and requiring the fingerprint to MOVE,
 * and it requires the row COUNT to stay equal while it moves: the equality asserted above is worth
 * something only because that mutation is caught and a count-only pin would have missed it.
 *
 * ## Why the run must have reported something
 *
 * A lint that silently returned nothing would satisfy a "nothing changed" assertion trivially. The
 * fixture therefore produces findings in BOTH classes and across several rules, so the pin brackets
 * a run that demonstrably judged rows, and the nine axis ids are pinned in the order S7 fixes.
 *
 * ## Why the WRITER is called from this file and not from the writer's own suite (S30)
 *
 * S30 says to extend this pin rather than rebuild it, and the fingerprint therefore has to exist
 * once. The obvious alternative — export {@link fingerprint} from here and import it into
 * `mcp/accept-finding.test.ts` — is refused for a reason this repository states about its own
 * shared test modules: `test/mcp/union-inventory.ts` says "This module intentionally contains no
 * `describe`/`it`: importing it from a suite must not register a second copy of that suite's
 * cases." A `.test.ts` file is the opposite of that module: it declares its cases at import time,
 * so importing the helper would arrive with a second copy of this whole suite. So the leg lives
 * here, beside the one fingerprint, and imports the writer instead — a test-only edge upward
 * inside one package, which no boundary rule forbids and which keeps the pin about one subject.
 */
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import type { Database } from "../../db.js";
import { acceptFinding } from "../../mcp/accept-finding.js";
import { entityRef } from "../../routes/ingest/candidates.js";
import { type KgAxisFixture, idOf, withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import type { KgIdentifiedFinding } from "./findings.js";
import { lintKgStack } from "./lint-stack.js";

/**
 * Every table the KG lint READS, and therefore every table a smuggled correction would corrupt.
 *
 * Derived from the `select`s the lint modules issue, never copied from another package's pin:
 *
 * - `ontology_entities` — `orphan-entity.ts:76` and `:106`, `missing-relation.ts:128`,
 *   `type-consistency.ts:117` and `type-composition-axis.ts:126` (both via `CLASS_TABLES`), and the
 *   two `join`s at `relationship-consistency.ts:105-106`.
 * - `ontology_relationships` — `orphan-entity.ts:80` (the `not exists`), `missing-relation.ts:218`,
 *   `relationship-consistency.ts:104` and `:125`, and `type-composition-axis.ts:126`.
 * - `kg_evidence` — `missing-relation.ts:127`, the co-occurrence read A6 is drawn from.
 * - `stacks` — `type-consistency.ts:155` reads the `ontology` column; the declaration it returns is
 *   what `relationship-consistency.ts` and `type-composition-axis.ts` judge rows against.
 *
 * `stack_documents` is deliberately absent: the fixture stores one so `kg_evidence`'s foreign key
 * resolves, but the lint issues no statement against it.
 */
export const LINT_READS_TABLES = [
  "ontology_entities",
  "ontology_relationships",
  "kg_evidence",
  "stacks",
] as const;

/** The nine axis ids S7 fixes, in the order the aggregate composes them. */
const PINNED_AXIS_IDS = [
  "A5-orphan-entity",
  "A6-missing-relation",
  "A7-duplicate-entity",
  "A8-type-undeclared",
  "A8-type-unused",
  "A9-relationship-domain-range",
  "A10-graph-cycles",
  "A11-type-composition/entities",
  "A11-type-composition/relationships",
] as const;

/** The declaration the fixture stores, written the way `stacks.ontology` stores it. */
const ONTOLOGY = {
  entityTypes: ["COMPANY", "ORGANIZATION", "PERSON"],
  relationshipTypes: ["EMPLOYS"],
  relationships: [
    { type: "EMPLOYS", domains: ["COMPANY", "ORGANIZATION"], ranges: ["PERSON"] },
  ],
};

/** The three entity rows: `SYSTEM` is undeclared, and `ORGANIZATION` is declared with no row. */
const ENTITIES = [
  { name: "Acme", type: "COMPANY", identityKey: "acme" },
  { name: "Ada", type: "PERSON", identityKey: "ada" },
  { name: "Ledger", type: "SYSTEM", identityKey: "ledger" },
] as const;

/** The two entities whose evidence co-observes them in one chunk, and that no relationship links. */
const CO_OBSERVED = ["acme", "ledger"] as const;

/**
 * The two relationship rows: `EMPLOYS` from a PERSON breaks the declared domain/range, and
 * `CONTRADICTS` is not a declared relationship type at all.
 */
const RELATIONSHIPS = [
  ["EMPLOYS", "Ada", "Acme"],
  ["CONTRADICTS", "Acme", "Ada"],
] as const;

/**
 * One table's rows: how many there are, plus the sha256 of their full stored content.
 *
 * The count travels inside the value so a snapshot of NOTHING can be told apart from one that
 * happens to hash the same, and so the pin can refuse to pass over a table no row ever reached.
 * The `where` is the Stack scope, because every listed table is either keyed by `stack_id` or is
 * the `stacks` row itself.
 *
 * @param db - Handle carrying the read. Read-only: one aggregate, no transaction of its own.
 * @param table - A member of {@link LINT_READS_TABLES}; never caller-supplied SQL.
 * @param stackId - The Stack whose rows are the subject.
 * @returns The row count and the sha256 of the ordered full-JSON dump.
 */
async function tableFingerprint(db: Database, table: string, stackId: string): Promise<string> {
  const scope = table === "stacks" ? sql`id = ${stackId}` : sql`stack_id = ${stackId}`;
  const rows = await db.execute<{ n: number; body: string }>(sql`
    select count(*)::int as n,
           coalesce(
             string_agg(row_to_json(t)::text, ' | ' order by row_to_json(t)::text),
             ''
           ) as body
      from ${sql.raw(table)} t
     where ${scope}
  `);
  const body = rows[0]?.body ?? "";
  const hash = createHash("sha256").update(body).digest("hex");
  return `${String(rows[0]?.n ?? 0)} rows, sha256 ${hash}`;
}

/**
 * Fingerprint every row of every table the lint reads, for one Stack.
 *
 * @param db - Handle carrying the reads.
 * @param stackId - The Stack whose rows are the subject.
 * @returns Table name → its row count and content hash.
 */
async function fingerprint(db: Database, stackId: string): Promise<Record<string, string>> {
  const entries: [string, string][] = [];
  for (const table of LINT_READS_TABLES) {
    entries.push([table, await tableFingerprint(db, table, stackId)]);
  }
  return Object.fromEntries(entries);
}

/** Insert one evidence row per co-observed identity key, all on the document's chunk 0. */
async function coObservedOf(
  client: Sql,
  stackId: string,
  documentId: string,
  identityKeys: readonly string[],
): Promise<void> {
  for (const identityKey of identityKeys) {
    await client`
      insert into kg_evidence
        (stack_id, candidate_kind, candidate_ref, document_id, chunk_index, evidence_text)
      values (${stackId}, 'entity', ${entityRef(documentId, identityKey)}, ${documentId}, 0,
              ${identityKey})`;
  }
}

/** Insert one relationship row per triple, resolving each endpoint by entity name. */
async function relationshipsOf(
  client: Sql,
  stackId: string,
  ids: ReadonlyMap<string, string>,
  triples: readonly (readonly [string, string, string])[],
): Promise<void> {
  for (const [type, from, to] of triples) {
    await client`
      insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
      values (${stackId}, ${idOf(ids, from)}, ${idOf(ids, to)}, ${type})`;
  }
}

/**
 * Store a Stack whose rows produce findings in both classes and across several rules.
 *
 * Written as ROWS through the same tables the product writes, so a seeded row cannot differ in
 * shape from one an ingest wrote. `Ledger` is touched by no relationship (A5), `Acme` and `Ledger`
 * co-occur in a chunk with no edge between them (A6), `SYSTEM` is an undeclared entity type and
 * `ORGANIZATION` a declared one with no row (A8, both directions), `EMPLOYS` from a PERSON breaks
 * the declared domain (A9), and `CONTRADICTS` is an undeclared relationship type (A8).
 *
 * The four inserts are separate helpers so this function is only the ORDER they happen in: the
 * sequence is the fixture's meaning (evidence before relationships, entities before both), and
 * nothing here branches.
 *
 * @param fixture - The Stack to fill: its own name is the Stack's and the document's.
 * @returns The `Ledger` row id, the row the mutation half retypes.
 */
async function seed(fixture: KgAxisFixture): Promise<string> {
  await fixture.ontology(ONTOLOGY);
  const ids = await fixture.namedEntities(ENTITIES);
  const documentId = await fixture.document();
  await coObservedOf(fixture.client, fixture.stackId, documentId, CO_OBSERVED);
  await relationshipsOf(fixture.client, fixture.stackId, ids, RELATIONSHIPS);
  return idOf(ids, "Ledger");
}

describe("lint_kg is report-only", () => {
  it("leaves every read row byte-identical over a run that reports, and a write moves the print", async () => {
    await withKgAxisFixture("lint-report-only", async (fixture) => {
      const { client, db, stackId } = fixture;
      const ledgerId = await seed(fixture);
      const before = await fingerprint(db, stackId);

      // A fingerprint over a table no row reached proves nothing, so none may be empty.
      const empty = Object.entries(before).filter(([, value]) => value.startsWith("0 rows"));
      expect(empty, "these tables hold no rows, so their half of the pin would prove nothing")
        .toEqual([]);

      const result = await lintKgStack(db, stackId);
      const after = await fingerprint(db, stackId);

      // The pin: full row content, not a count, for every table the lint reads.
      expect(after).toEqual(before);

      // And the run was not inert, so the equality brackets work and not a silent return.
      expect(result.findings.length).toBeGreaterThan(0);
      expect(new Set(result.findings.map((finding) => finding.class)))
        .toEqual(new Set(["entity", "relationship"]));
      expect(result.axes.map((axis) => axis.axis)).toEqual([...PINNED_AXIS_IDS]);

      // The mutation half: this write is deliberate — it is the only statement in this file that
      // is not a `select`, and it exists so a fingerprint that could never move is caught here
      // instead of passing forever. The same row COUNT, moved content, must move exactly one print.
      await client`update ontology_entities set type = 'COMPANY' where id = ${ledgerId}`;
      const mutated = await fingerprint(db, stackId);
      const moved = Object.keys(before).filter((table) => before[table] !== mutated[table]);
      expect(moved).toEqual(["ontology_entities"]);
      expect(mutated.ontology_entities?.startsWith("3 rows")).toBe(true);
      expect(before.ontology_entities?.startsWith("3 rows")).toBe(true);
    });
  });
});

/** The live id one rule's finding carries in a composed report, refusing a rule it never fired. */
function idOfRule(findings: readonly KgIdentifiedFinding[], rule: string): string {
  const [found] = findings.filter((finding) => finding.rule === rule);
  expect(found, `the report carries no ${rule} finding`).toBeDefined();
  return found?.id ?? "";
}

/**
 * The reason `accept_finding` answers with, and whether it answered as a domain outcome.
 *
 * @param db - Handle the writer recomputes the report through.
 * @param stackId - The Stack the call names.
 * @param findingId - The id the call names.
 * @returns The answer's `reason` and its own `isError` flag.
 */
async function answerOf(
  db: Database,
  stackId: string,
  findingId: string,
): Promise<{ reason: string; isError: boolean | undefined }> {
  const answer = await acceptFinding({ stackId, findingId }, { database: db });
  const [block] = answer.content as readonly { text?: string }[];
  const payload = JSON.parse(block?.text ?? "{}") as { reason?: string };
  return { reason: payload.reason ?? "", isError: answer.isError };
}

/**
 * How many acceptance rows one Stack holds, counted straight from the table.
 *
 * The fingerprint above covers the tables the LINT reads. This is the one table the WRITER writes,
 * and a case that only proved "no read table moved" would pass for a writer that silently wrote
 * nothing — so the count is what makes "writes the store, and only the store" assertable at once.
 *
 * @param db - Handle the count goes through.
 * @param stackId - The Stack whose acceptances are counted; another Stack's rows never contribute.
 * @returns The row count, as a number.
 */
async function acceptanceCount(db: Database, stackId: string): Promise<number> {
  const rows = await db.execute<{ total: number }>(sql`
    select count(*)::int as total from kg_finding_acceptances where stack_id = ${stackId}
  `);
  return rows[0]?.total ?? 0;
}

describe("the accept writer writes the acceptance store and no read table", () => {
  it("writes the acceptance store and no read table, across three accept_finding calls", async () => {
    await withKgAxisFixture("accept-finding-report-only", async (fixture) => {
      const { db, stackId } = fixture;
      await seed(fixture);
      const report = await lintKgStack(db, stackId);
      // The three ids S30 names: two the report really carries — the row-anchored rule and a rule
      // with no row anchor at all — and one that names nothing.
      const ids = [
        idOfRule(report.findings, "kg.orphan-entity"),
        idOfRule(report.findings, "kg.type-undeclared"),
        "kgf:0000000000000000",
      ];
      const before = await fingerprint(db, stackId);
      expect(await acceptanceCount(db, stackId)).toBe(0);

      const answers = [];
      for (const findingId of ids) answers.push(await answerOf(db, stackId, findingId));

      const after = await fingerprint(db, stackId);
      // The pin: full row content of every table the lint READS, unchanged. An acceptance is a
      // decision, not a correction — no entity, relationship or evidence row may move for it.
      expect(after).toEqual(before);
      // And the writer DID write, into its own table: exactly one row per id the report carried.
      // Without this half the pin above would also pass for a writer that wrote nothing at all.
      expect(await acceptanceCount(db, stackId)).toBe(2);
      // The calls were not inert either: each reached the writer's own branches, none was an
      // argument refusal answered before a single read — and the rule with no row anchor is
      // accepted rather than refused.
      expect(answers.map((answer) => answer.reason)).toEqual([
        "accepted",
        "accepted",
        "finding_not_found",
      ]);
      expect(answers.filter((answer) => answer.isError === true)).toEqual([]);
    });
  });
});
