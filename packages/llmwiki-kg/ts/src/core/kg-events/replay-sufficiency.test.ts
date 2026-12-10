/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/replay-sufficiency.test.ts
 * @description The criterion the shadow diff structurally cannot reach: rebuild the graph from the
 * LOG ALONE into an empty schema and diff it against the live tables, one count per compared column.
 *
 * ## Why these cases exist beside the shadow-diff suites
 *
 * `shadow-diff.test.ts` measures agreement between two things the command paths wrote. This measures
 * CONSTRUCTION: the fold, materialized into a schema that started empty, against the tables. A fact
 * the log cannot state therefore shows up as a remaining count instead of as an agreement, and the
 * report names the column — which is what turned `extracted_by_model` into evidence instead of a
 * suspicion (S25).
 *
 * ## What each case is for
 *
 * 1. the five-writer corpus replays to ZERO everywhere, and the report still names every compared
 *    column — a column that reaches zero by disappearing from the report is the failure mode;
 * 2. the writer's only targets are `pg_temp` and a scratch schema it generated, and the scratch schema
 *    is gone when the measurement returns;
 * 3. `extracted_by_model` is BIRTH-ONLY: a second ingest under a different model leaves the row's
 *    first model in place, the log holds both facts, and the replay still rebuilds the row;
 * 4. the upcast is honest: a declaration written BEFORE the field existed leaves the column ABSENT, so
 *    the replay reports exactly one differing cell and names it. Nothing fills it from the current
 *    configuration — that would be the environment dependency S25 exists to remove.
 */
import { sql } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";

import { COMPARED_SURFACES, columnNames } from "./compared-columns.js";
import { createKgEmitter } from "./emitter.js";
import { projectionTarget } from "./projection-materialization.js";
import { describeReplay, oneForgedModel, replayAgainstLive } from "./replay-writer.js";
import type { ReplayReport, SurfaceCounts } from "./replay-writer.js";
import { inTransaction, node, shadowFixtureContext } from "./shadow-emission-harness.js";
import type { DocumentWrite } from "./shadow-emission-harness.js";
import { writeAllWritersCorpus } from "./writer-corpus-harness.js";
import { withChatBackend } from "../../chat-backend.js";
import { bindCallerStack } from "../stack_resolver.js";

/** This process's database, its observer and the skip gate, in one place. */
const context = await shadowFixtureContext(
  "The replay-sufficiency suite needs a Postgres database.",
);
const { driver, skipped } = context;

afterAll(async () => {
  await context.dropFixtures();
});

/** One surface's counts, or a failure naming the surface that is missing from the report. */
function surfaceOf(report: ReplayReport, name: SurfaceCounts["surface"]): SurfaceCounts {
  const surface = report.surfaces.find((candidate) => candidate.surface === name);
  if (surface === undefined) throw new Error(`the report does not name the ${name} surface`);
  return surface;
}

/** Every count of every surface is zero, and every compared column is still reported. */
function expectRebuilt(report: ReplayReport): void {
  expect(report.total).toBe(0);
  for (const surface of COMPARED_SURFACES) {
    const measured = surfaceOf(report, surface.name);
    expect([measured.logNotInTable, measured.tableNotInLog]).toEqual([0, 0]);
    // Non-vacuity: the report compares the SAME columns the surface declares, so a column cannot
    // reach zero by being dropped from the report.
    expect(measured.columns.map((column) => column.column)).toEqual([...columnNames(surface)]);
    expect(measured.columns.map((column) => column.differs)).toEqual(
      columnNames(surface).map(() => 0),
    );
  }
}

/** The one non-zero column of the nodes surface, and the total, for the two corruption pins. */
function expectOnlyModelDiffers(report: ReplayReport): SurfaceCounts {
  const nodes = surfaceOf(report, "nodes");
  expect(nodes.columns.filter((column) => column.differs !== 0)).toEqual([
    { column: "extracted_by_model", differs: 1 },
  ]);
  expect(report.total).toBe(1);
  return nodes;
}

/** The row's stored model, read off the table rather than inferred from the log. */
async function storedModel(stackId: string, identityKey: string): Promise<string | null> {
  const rows = await inTransaction(context.url, (tx) =>
    tx.execute<{ model: string | null }>(sql`
      select extracted_by_model as model from ontology_entities
      where stack_id = ${stackId} and identity_key = ${identityKey}`),
  );
  return rows[0]?.model ?? null;
}

/** Write one document with `model` installed as the extraction model for the duration. */
async function writeUnder(model: string, stackId: string, write: DocumentWrite): Promise<void> {
  const previous = process.env["EXTRACTION_MODEL"];
  process.env["EXTRACTION_MODEL"] = model;
  try {
    await withChatBackend({ baseURL: "http://127.0.0.1:1", apiKey: "", model }, async () => {
      await driver.writeDocument(stackId, write);
    });
  } finally {
    if (previous === undefined) delete process.env["EXTRACTION_MODEL"];
    else process.env["EXTRACTION_MODEL"] = previous;
  }
}

it.skipIf(skipped)(
  "the log ALONE rebuilds every compared column of the five-writer corpus (S25's criterion)",
  async () => {
    const { stackId } = await writeAllWritersCorpus(context.url, driver);
    const report = await replayAgainstLive(context.url, [stackId]);
    console.log(describeReplay(report));

    // The population is not empty: a replay of nothing would make every count trivially zero.
    expect(report.events).toBeGreaterThan(0);
    expect(report.nodes).toBeGreaterThan(0);
    expect(report.edges).toBeGreaterThan(0);
    expectRebuilt(report);
  },
);

it.skipIf(skipped)(
  "the writer's only targets are pg_temp and a scratch schema it drops (S25 step 5)",
  async () => {
    for (const refused of ["public", "kg_replay_short", "ontology_replay_0123456789ab"]) {
      expect(() => projectionTarget(refused)).toThrow(/refusing to materialize a projection/);
    }
    expect(projectionTarget("kg_replay_0123456789ab").schema).toBe("kg_replay_0123456789ab");

    const { stackId } = await writeAllWritersCorpus(context.url, driver);
    await replayAgainstLive(context.url, [stackId]);
    const left = await inTransaction(context.url, (tx) =>
      tx.execute<{ schemas: number }>(sql`
        select count(*)::int as schemas from information_schema.schemata
        where schema_name like 'kg_replay_%'`),
    );
    expect(left[0]?.schemas).toBe(0);
  },
);

it.skipIf(skipped)(
  "`extracted_by_model` is BIRTH-ONLY: a re-ingest under another model keeps the first, and the log still rebuilds it (S25)",
  async () => {
    const stackId = await driver.newStack();
    // Two DIFFERENT documents asserting ONE identity, the second ingested under another model: a
    // re-ingest of the same document would be a replay (nothing written, nothing stated), which is a
    // different case. What is measured here is the UPDATE arm, where the model is not bound at all.
    await writeUnder("model-first", stackId, { label: "first-model", nodes: [node("Modelled")] });

    // `extracted_by_model` is bound on the INSERT and never on the UPDATE, so the row keeps the
    // first model...
    await writeUnder("model-second", stackId, { label: "second-model", nodes: [node("Modelled")] });
    expect(await storedModel(stackId, "modelled")).toBe("model-first");

    // ...and the log holds BOTH facts: the declaration named the first model, and the corroboration
    // that followed under the second carries no model at all, because it is not a birth.
    const stated = await inTransaction(context.url, (tx) =>
      tx.execute<{ eventType: string; model: string | null }>(sql`
        select event_type as "eventType", payload ->> 'extractedByModel' as model
        from public.graph_events
        where stack_id = ${stackId} and event_type in ('NodeDeclared', 'NodeCorroborated')
        order by seq`),
    );
    expect(stated).toEqual([
      { eventType: "NodeDeclared", model: "model-first" },
      { eventType: "NodeCorroborated", model: null },
    ]);

    // And the replay rebuilds the row's model from the birth event, so the column agrees.
    const report = await replayAgainstLive(context.url, [stackId]);
    console.log(describeReplay(report));
    expectRebuilt(report);
  },
);

it.skipIf(skipped)(
  "the upcast is HONEST: a declaration written before the field existed leaves the model ABSENT (S25 step 3)",
  async () => {
    const stackId = await driver.newStack();
    // The pre-S25 shape: a row whose INSERT bound a model, and a `NodeDeclared` event that carries no
    // `extractedByModel` at all — which is what every event in an older log looks like.
    await inTransaction(context.url, async (tx) => {
      await bindCallerStack(tx, stackId, null);
      await tx.execute(sql`
        insert into ontology_entities (
          stack_id, name, type, description, confidence, extracted_by_model, source_kind,
          pipeline, identity_key, ontology_verdict, ontology_rejection_reason,
          ontology_offending_type
        )
        values (${stackId}, 'Legacy', 'concept', '', 0.7, 'model-before-s25', 'document',
                'llamaindex-schema-extraction', 'legacy', 'accepted', null, null)`);
      const emitter = createKgEmitter(tx, stackId);
      await emitter.emit({
        eventType: "NodeDeclared",
        identityKey: "legacy",
        name: "Legacy",
        type: "concept",
        description: "",
        confidence: 0.7,
        properties: {},
        documentId: null,
        class: { verdict: "accepted", reason: null, offending: null },
      });
    });

    const report = await replayAgainstLive(context.url, [stackId]);
    console.log(describeReplay(report));
    // Every other column is rebuilt exactly; the model is the ONE cell the log cannot state, and the
    // report names it rather than filling it from the configuration in force right now.
    const nodes = expectOnlyModelDiffers(report);
    expect(nodes.logNotInTable).toBe(0);
    expect(nodes.tableNotInLog).toBe(0);
  },
);

it.skipIf(skipped)(
  "the per-column report is a GATE: a corrupted fold names `extracted_by_model` and nothing else (S25 step 4)",
  async () => {
    const { stackId } = await writeAllWritersCorpus(context.url, driver);
    const report = await replayAgainstLive(context.url, [stackId], oneForgedModel);
    console.log(describeReplay(report));

    // The corruption is ONE cell of ONE node, and the report has to point at the column it moved —
    // not at a surface, not at a row count. A comparator that only summed surfaces would answer "1"
    // and name nothing, which is the shape of a green that says nothing.
    const nodes = expectOnlyModelDiffers(report);
    expect(nodes.sample[0]).toContain('extracted_by_model="forged-model"');
    // And the surfaces the corruption did not touch are untouched, so the red is attributable.
    expect([surfaceOf(report, "edges").columns.every((column) => column.differs === 0)]).toEqual([true]);
  },
);
