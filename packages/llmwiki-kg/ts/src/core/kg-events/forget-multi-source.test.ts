/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/forget-multi-source.test.ts
 * @description The LAST source leaving: a CLOSED attribution is not support, so forgetting the
 * second of two sources retires the subject they both stated (S21a).
 *
 * ## The defect this case exists for
 *
 * The two retirement predicates read "supported by this source AND by nothing else". The second half
 * was `not exists (… storage_path <> <source>)`, and it counted a CLOSED attribution row as ongoing
 * support — so after forgetting the first of two sources, the row it left behind kept the subject
 * looking supported forever. Measured through the public path: two documents both declare `Alpha`,
 * forget one and then the other, and the second forget reported `nodesRetired 0` and left `Alpha`
 * SERVED, where the baseline (whose cascade erased the row) retired it. The served reads filter
 * `detached_at`; this case is the closure doing the same.
 *
 * ## Why both halves are asserted
 *
 * "The node is retired at the end" is satisfiable by a closure that retires it too early. So the case
 * measures the intermediate state too: after the FIRST forget the node is still open and still
 * served, because one live document still states it — and only the second forget closes it.
 */
import { sql } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import type { Database } from "../../db.js";
import { withClient } from "../../testing/per-run-database.js";
import { suiteDatabase } from "../../testing/suite-database.js";
import { forgetDocumentRows } from "../document-consolidation.js";
import { node, shadowDriver } from "./shadow-emission-harness.js";
import type { DocumentWrite } from "./shadow-emission-harness.js";

/** This process's database, and the gate every case shares. */
const probe = await suiteDatabase("The multi-source forget suite needs a Postgres database.");

/** The observer for this process's database, and the fixtures it owns. */
const driver = shadowDriver(probe.url);

/** `true` when there is no database to observe, which is a declared skip and never a pass. */
const skipped = probe.skipReason !== false;

afterAll(async () => {
  if (!skipped) await driver.dropFixtureStacks();
});

/** The two sources, each stating the SAME node. */
const FIRST: DocumentWrite = { label: "first", nodes: [node("Alpha")] };
const SECOND: DocumentWrite = { label: "second", nodes: [node("Alpha")] };

/** Forget one source's document rows the way production does, in one transaction. */
function forget(url: string, stackId: string, source: string): Promise<void> {
  return withClient(url, (client) =>
    createDatabase(client).transaction((tx: Database) => forgetDocumentRows(tx, stackId, source)),
  );
}

/** The graph rows a Stack holds, and how many carry the retirement mark. */
async function graphCounts(
  url: string,
  stackId: string,
): Promise<{ readonly entities: number; readonly retired: number }> {
  return withClient(url, (client) =>
    createDatabase(client).transaction(async (tx: Database) => {
      const rows = await tx.execute<{ entities: number; retired: number }>(sql`
        select
          (select count(*)::int from ontology_entities where stack_id = ${stackId}) as entities,
          (select count(*)::int from ontology_entities
            where stack_id = ${stackId} and retired_at is not null) as retired
      `);
      const row = rows[0];
      if (row === undefined) throw new Error("the graph count read returned no row");
      return row;
    }),
  );
}

/** The `storage_path` the harness registers a document under. */
function sourceOf(stackId: string, label: string): string {
  return `kg-shadow/${stackId}/${label}.md`;
}

it.skipIf(skipped)(
  "the second of two sources leaving RETIRES the node they both stated (S21a)",
  async () => {
    const stackId = await driver.newStack();
    await driver.writeDocument(stackId, FIRST);
    await driver.writeDocument(stackId, SECOND);
    // The precondition, so the end state cannot be true about an empty corpus: one node, no mark.
    expect(await graphCounts(probe.url, stackId)).toEqual({ entities: 1, retired: 0 });
    expect((await driver.entitiesOf(stackId)).length).toBe(1);

    await forget(probe.url, stackId, sourceOf(stackId, FIRST.label));

    // ONE source is still live, so the node is NOT this source's alone: it stays open and served.
    expect(await graphCounts(probe.url, stackId)).toEqual({ entities: 1, retired: 0 });
    expect((await driver.entitiesOf(stackId)).length).toBe(1);

    await forget(probe.url, stackId, sourceOf(stackId, SECOND.label));

    // The row SURVIVES and is marked — the closure closes validity, it does not delete — and the
    // subject is out of the reads because the last live source left.
    expect(await graphCounts(probe.url, stackId)).toEqual({ entities: 1, retired: 1 });
    expect((await driver.entitiesOf(stackId)).length).toBe(0);
  },
);
