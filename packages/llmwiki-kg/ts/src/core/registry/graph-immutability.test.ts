/**
 * @file packages/llmwiki-kg/ts/src/core/registry/graph-immutability.test.ts
 * @description S5, behaviourally: a rule that says "the registry does not mutate knowledge" is only
 * true if a FULL lifecycle over real graph rows leaves those rows exactly as they were.
 *
 * ## Why this seeds the graph instead of trusting the absence of a write
 *
 * A test that reads the registry's SQL and finds no `update ontology_relationships` proves what the
 * code says today; it does not prove that opening, deciding and reopening a case leaves a graph row
 * alone, because the day someone adds that write the source scan is the only thing standing in the
 * way and it is a text match. So this suite writes the rows a resolver would act on — an entity
 * pair, the relationship between them, the document the claim came from — and then compares EVERY
 * column of those three tables before and after the lifecycle. `superseded_at`/`superseded_by`/
 * `superseded_reason` are seeded explicitly as `NULL` so the comparison is about those columns and
 * not about an accident of defaults.
 *
 * ## Why the assessment is `propose_supersession` on a `direct_contradiction`
 *
 * The policy in `../semantic/policy.ts` never emits that pair: a `direct_contradiction` recommends
 * `human_review` and no escalation below it can reach supersession. This fixture states it anyway,
 * because S5's clause is written about the case the engine calls "a contradiction at high
 * confidence" and the registry has to be incapable of acting on it even when a recommendation DOES
 * propose retiring a row. It also cannot act on one structurally: `openCase` takes the
 * classification and the confidence, and has no parameter a recommendation could arrive through.
 *
 * ## What "the whole lifecycle" means here
 *
 * open (→ `detected`), move (→ `under_review`), accept (→ `resolved`, recording the evidence it
 * covered), then present one more evidence identity so that acceptance is STALE and the case is
 * reopened (→ `reopened`). That is every write the registry has: a case row, its history, and an
 * acceptance. All of them land inside the caller's transaction, in the same database as the graph
 * rows, so this is not "the registry was not asked to write" — it is "the graph did not move while
 * every registry write ran".
 *
 * ## Why the counts are asserted before the comparison
 *
 * A snapshot of three empty tables equals a snapshot of three empty tables. The seeded counts are
 * pinned first, so the equality below cannot pass by measuring nothing; and the row counts after the
 * lifecycle are compared separately, because a delete plus an insert of a different row would keep a
 * count while changing the snapshot, and a delete would change the count while leaving a
 * column-wise comparison blind to the row that is gone.
 */
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";

import type { Database } from "../../db.js";
import { suiteDatabase } from "../../testing/suite-database.js";
import type { SemanticConflictAssessment } from "../semantic/types.js";
import { acceptCase, refreshCase } from "./acceptance-store.js";
import {
  CLAIM_ALPHA,
  CLAIM_BETA,
  inTransaction as inTransactionOn,
  newStack,
  storedCases,
} from "./case-harness.js";
import { listTransitions, openCase, transitionCase } from "./case-store.js";
import type { CaseState } from "./types.js";

/** This process's database, and the gate for the case below. */
const probe = await suiteDatabase(
  "The registry's graph-immutability guard needs a Postgres database.",
);

/** The three graph tables a resolver — never this directory — is allowed to change. */
const GRAPH_TABLES = ["ontology_entities", "ontology_relationships", "stack_documents"] as const;

/** One evidence identity the acceptance below covers. */
const EVIDENCE_ONE = "guard-evidence-one";

/** The other evidence identity the acceptance below covers. */
const EVIDENCE_TWO = "guard-evidence-two";

/** The identity that arrives after the acceptance, which is what makes it stale. */
const EVIDENCE_THREE = "guard-evidence-three";

/** Why the case is opened, as the caller states it. */
const OPEN_REASON = "ingest assessed the pair as a direct contradiction at high confidence";

/** Why the case is taken under review. */
const REVIEW_REASON = "a human picked the case up";

/** Why the case is resolved; the acceptance records the evidence it covered. */
const ACCEPT_REASON = "the human ruled on the disagreement over exactly this evidence";

/**
 * The assessment the guard drives: S5's worst case, stated on purpose.
 *
 * See the file description for why `direct_contradiction` carries `propose_supersession` here even
 * though the policy never produces that pair.
 */
const ASSESSMENT: SemanticConflictAssessment = {
  claimAId: CLAIM_ALPHA,
  claimBId: CLAIM_BETA,
  classification: "direct_contradiction",
  confidence: 0.97,
  evidenceIds: [EVIDENCE_ONE, EVIDENCE_TWO],
  explanation: "the same subject asserted and denied in one context",
  recommendation: "propose_supersession",
};

/** One graph table's rows, every column included, as Postgres rendered them. */
type TableSnapshot = {
  readonly table: string;
  readonly rows: readonly unknown[];
};

/** Every graph table this Stack holds, plus the row count of each, taken at one instant. */
interface GraphObservation {
  readonly snapshots: readonly TableSnapshot[];
  readonly counts: readonly number[];
}

/** The three supersession columns of the seeded relationship, as the database stores them. */
type SupersessionColumns = {
  readonly superseded_at: string | null;
  readonly superseded_by: string | null;
  readonly superseded_reason: string | null;
};

/** One row the driver hands back, wrapped so the snapshot can be built by Postgres. */
type JsonRow = { readonly row: unknown };

/** One column the catalog reports for a table. */
type ColumnName = { readonly column_name: string };

/** One count, as a JSON-safe number. */
type CountRow = { readonly n: number };

/** Run `work` in its own transaction on this process's database. */
async function inTransaction<T>(work: (tx: Database) => Promise<T>): Promise<T> {
  return await inTransactionOn(probe.url, work);
}

/**
 * Every column of `table`, quoted and in the order the catalog reports it.
 *
 * Read from the catalog rather than listed here, so a column added to a graph table later is
 * included in the snapshot without this file being edited — the comparison covers "every column"
 * as the schema defines it, not as this test remembered it.
 *
 * @param tx - Transaction the catalog is read in.
 * @param table - The graph table.
 * @returns One `select` list.
 */
async function columnListOf(tx: Database, table: string): Promise<string> {
  const rows = await tx.execute<ColumnName>(sql`
    select column_name from information_schema.columns
    where table_schema = 'public' and table_name = ${table}
    order by ordinal_position
  `);
  return rows.map((row) => `"${row.column_name}"`).join(", ");
}

/**
 * Every row of one graph table for one Stack, every column, ordered by id.
 *
 * `to_jsonb` is what makes the comparison independent of the driver: the server renders the row in
 * one canonical JSON text, so a timestamp read back as a `Date` here and a string there cannot look
 * like a change.
 *
 * @param tx - Transaction the rows are read in.
 * @param table - The graph table.
 * @param stackId - The Stack whose rows are wanted.
 * @returns The rows, as JSON.
 */
async function rowsOf(tx: Database, table: string, stackId: string): Promise<readonly unknown[]> {
  const columns = await columnListOf(tx, table);
  const rows = await tx.execute<JsonRow>(sql`
    select to_jsonb(entry) as row
    from (select ${sql.raw(columns)} from public.${sql.raw(table)} where stack_id = ${stackId}) entry
    order by entry.id
  `);
  return rows.map((row) => row.row);
}

/**
 * The rows of every graph table and how many of each, read in one call.
 *
 * @param tx - Transaction the observation is taken in.
 * @param stackId - The Stack whose graph is observed.
 * @returns The snapshot of every column, and the counts.
 */
async function observeGraph(tx: Database, stackId: string): Promise<GraphObservation> {
  const snapshots: TableSnapshot[] = [];
  const counts: number[] = [];
  for (const table of GRAPH_TABLES) {
    snapshots.push({ table, rows: await rowsOf(tx, table, stackId) });
    const rows = await tx.execute<CountRow>(sql`
      select count(*)::int as n from public.${sql.raw(table)} where stack_id = ${stackId}
    `);
    counts.push(Number(rows[0]?.n ?? -1));
  }
  return { snapshots, counts };
}

/** Insert two entities and return their ids, in the order this file names them. */
async function entitiesOf(tx: Database, stackId: string): Promise<readonly string[]> {
  const rows = await tx.execute<{ id: string }>(sql`
    insert into ontology_entities (stack_id, name, type) values
      (${stackId}, 'Guard Subject', 'Concept'),
      (${stackId}, 'Guard Object', 'Concept')
    returning id
  `);
  const ids = rows.map((row) => row.id);
  if (ids.length !== 2) throw new Error("the entity fixture did not insert two rows");
  return ids;
}

/**
 * Write the graph rows a resolver would act on, with every supersession column explicitly NULL.
 *
 * @param tx - Transaction the rows are written in.
 * @param stackId - The Stack the graph belongs to.
 * @returns The seeded relationship's id, so the supersession columns can be read back by name.
 */
async function seedGraph(tx: Database, stackId: string): Promise<string> {
  const [from, to] = await entitiesOf(tx, stackId);
  await tx.execute(sql`
    insert into stack_documents (stack_id, filename, storage_path, size_bytes, source_hash)
    values (${stackId}, 'guard.md', 'guard-stack/guard.md', 12, 'guard-source-hash')
  `);
  const rows = await tx.execute<{ id: string }>(sql`
    insert into ontology_relationships
      (stack_id, from_entity_id, to_entity_id, type,
       superseded_at, superseded_by, superseded_reason)
    values (${stackId}, ${from}, ${to}, 'requires', null, null, null)
    returning id
  `);
  const id = rows[0]?.id;
  if (id === undefined) throw new Error("the relationship fixture did not insert a row");
  return id;
}

/**
 * The three supersession columns of one relationship, read the way a reader would read them.
 *
 * @param tx - Transaction the row is read in.
 * @param relationshipId - The seeded relationship.
 * @returns The three columns, which must still be NULL.
 */
async function supersessionOf(
  tx: Database,
  relationshipId: string,
): Promise<SupersessionColumns> {
  const rows = await tx.execute<SupersessionColumns>(sql`
    select superseded_at, superseded_by, superseded_reason
    from ontology_relationships where id = ${relationshipId}
  `);
  const row = rows[0];
  if (row === undefined) throw new Error(`the relationship ${relationshipId} is gone`);
  return row;
}

/** Everything one full lifecycle produced, so the assertions read as one story. */
interface LifecycleObservation extends LifecycleWrites {
  readonly relationshipId: string;
  readonly before: GraphObservation;
  readonly after: GraphObservation;
  readonly supersession: SupersessionColumns;
}

/** The registry's own writes, as the outcomes and rows the database holds afterwards. */
interface LifecycleWrites {
  readonly opened: Awaited<ReturnType<typeof openCase>>;
  readonly reviewed: Awaited<ReturnType<typeof transitionCase>>;
  readonly refreshed: Awaited<ReturnType<typeof refreshCase>>;
  readonly states: readonly CaseState[];
  readonly transitions: readonly CaseState[];
}

/**
 * Drive open, move, accept and reopen over the fixed pair, in the caller's transaction.
 *
 * Every write the registry has is here and nowhere else: the case row, its history, and the
 * acceptance. The evidence list grows between the acceptance and the refresh on purpose, because
 * that is what makes the decision stale and the case reopen — the last registry write there is.
 *
 * @param tx - Transaction the lifecycle runs in.
 * @param stackId - The Stack the case belongs to.
 * @returns The outcomes and the rows they left behind.
 */
async function runRegistryLifecycle(
  tx: Database,
  stackId: string,
): Promise<LifecycleWrites> {
  const opened = await openCase(tx, { id: stackId }, {
    claimAId: ASSESSMENT.claimAId,
    claimBId: ASSESSMENT.claimBId,
    classification: ASSESSMENT.classification,
    confidence: ASSESSMENT.confidence,
    reason: OPEN_REASON,
  });
  if (!opened.ok) throw new Error(`openCase refused: ${opened.refusal.message}`);
  const reviewed = await transitionCase(tx, { id: stackId }, {
    caseId: opened.case.id,
    to: "under_review",
    reason: REVIEW_REASON,
  });
  const accepted = await acceptCase(tx, { id: stackId }, {
    caseId: opened.case.id,
    evidenceIds: ASSESSMENT.evidenceIds,
    reason: ACCEPT_REASON,
  });
  if (!accepted.ok) throw new Error(`acceptCase refused: ${accepted.refusal.message}`);
  const refreshed = await refreshCase(tx, { id: stackId }, opened.case.id, [
    ...ASSESSMENT.evidenceIds,
    EVIDENCE_THREE,
  ]);
  const transitions = await listTransitions(tx, { id: stackId }, opened.case.id);
  const states = (await storedCases(tx, stackId)).map((row) => row.state as CaseState);
  return {
    opened,
    reviewed,
    refreshed,
    states,
    transitions: transitions.map((row) => row.toState),
  };
}

/**
 * Seed the graph, then drive the FULL registry lifecycle over the fixed pair, in one transaction.
 *
 * @returns The graph before and after, the case's history, and the outcomes of every write.
 */
async function driveFullLifecycle(): Promise<LifecycleObservation> {
  return await inTransaction(async (tx): Promise<LifecycleObservation> => {
    const stackId = await newStack(tx);
    const relationshipId = await seedGraph(tx, stackId);
    const before = await observeGraph(tx, stackId);
    const writes = await runRegistryLifecycle(tx, stackId);
    return {
      relationshipId,
      before,
      after: await observeGraph(tx, stackId),
      supersession: await supersessionOf(tx, relationshipId),
      ...writes,
    };
  });
}

it("leaves every graph column and row untouched through a full direct-contradiction lifecycle", async () => {
  const observed = await driveFullLifecycle();

  expect(observed.before.counts).toEqual([2, 1, 1]);
  expect(observed.opened.ok).toBe(true);
  if (!observed.opened.ok) throw new Error("openCase refused");
  expect(observed.opened.opened).toBe(true);
  expect(observed.opened.case.classification).toBe("direct_contradiction");
  expect(observed.opened.case.confidence).toBe(ASSESSMENT.confidence);
  expect(observed.states).toEqual(["reopened"]);
  expect(observed.refreshed.ok).toBe(true);
  expect(observed.transitions).toEqual([
    "detected",
    "under_review",
    "resolved",
    "reopened",
  ]);
  expect(observed.after.snapshots).toEqual(observed.before.snapshots);
  expect(observed.after.counts).toEqual(observed.before.counts);
  expect(observed.supersession).toEqual({
    superseded_at: null,
    superseded_by: null,
    superseded_reason: null,
  });
});
