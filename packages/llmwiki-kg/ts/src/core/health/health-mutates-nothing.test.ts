/**
 * @file packages/llmwiki-kg/ts/src/core/health/health-mutates-nothing.test.ts
 * @description S10: the health report MUTATES NOTHING, and this is the test a future
 * "repair" smuggled into the health path would fail.
 *
 * ## Why the proof is a content fingerprint and not a write allowlist
 *
 * An allowlist refuses the writes someone thought of. A `--fix` flag added later, a
 * normalization applied while reading, or a rejected row "corrected" as a side effect of
 * being counted all pass an allowlist untouched. Comparing every row of every graph table
 * with a digest of its full content does not need to know what the write would look like.
 *
 * ## Why row counts alone are not enough, and what this file does about it
 *
 * An `UPDATE` moves no `count(*)`. Bumping a `confidence`, rewriting a rejected row's
 * reason, or replacing a document's `source_hash` leaves every count exactly as it was, so
 * "the row counts did not change" passes over a write that really happened. The digest is
 * therefore over the WHOLE row, and the last case in this file proves the instrument
 * notices: it mutates a row on purpose and requires exactly the named table to diverge,
 * while its row count stays put.
 *
 * ## Why the fixture is populated on every axis
 *
 * A pin that only ever saw empty tables would pass no matter what a future "repair" did to
 * them — there would be no row to damage. So the Stack carries documents, chunks, entities,
 * relationships, both verdict classes and `entity_source_documents` rows, and the first case
 * asserts the populations it measured before it asserts that nothing moved.
 */
import { describe, expect, it } from "vitest";

import type { HealthAxisRecord } from "@repo/foundation/health-report";

import { createDatabase } from "../../db.js";
import { freshDatabaseUrl } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import {
  HEALTH_FINGERPRINT_TABLES,
  createPopulatedStack,
  divergedTables,
  fingerprintStackTables,
  type HealthFingerprint,
} from "./health-harness.js";
import { graphHealthAxes } from "./report.js";

/** One run of every axis, bracketed by two fingerprints taken on the SAME session. */
interface BracketRun {
  readonly before: HealthFingerprint;
  readonly axes: readonly HealthAxisRecord[];
  readonly after: HealthFingerprint;
}

/**
 * Fingerprint, run every axis, fingerprint again — on one connection.
 *
 * One session for both reads on purpose: two connections could differ in session settings
 * and change a timestamp's rendering, which would make the digests differ for a reason that
 * is not a write.
 *
 * @param stackId - The Stack to measure.
 * @returns The two fingerprints and the axes measured between them.
 */
async function bracketRun(stackId: string): Promise<BracketRun> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const before = await fingerprintStackTables(client, stackId);
    const axes = await graphHealthAxes(createDatabase(client), stackId);
    const after = await fingerprintStackTables(client, stackId);
    return { before, axes, after };
  });
}

/**
 * Require that not one graph table moved between two fingerprints.
 *
 * The per-table loop is what makes a failure name the table that moved; it lives here so each
 * case can spend its own budget on its fixture and its figures, and so no case can compare only
 * the tables it happened to think of.
 *
 * @param before - The fingerprint taken before the measurement.
 * @param after - The fingerprint taken after it.
 */
function expectNoTableMoved(before: HealthFingerprint, after: HealthFingerprint): void {
  expect(divergedTables(before, after)).toEqual([]);
  expect(after).toEqual(before);
  for (const table of HEALTH_FINGERPRINT_TABLES) {
    expect(after[table].rows, `${table} lost or gained rows during the health run`).toBe(
      before[table].rows,
    );
    expect(after[table].digest, `${table} changed content during the health run`).toBe(
      before[table].digest,
    );
  }
}

/**
 * Assert the sixteen records' populations and states, in served order.
 *
 * It lives here rather than inline so the case can spend its own budget on its fixture and its
 * figures. Every figure is asserted EXACTLY: a `toBeGreaterThan(0)` here would let an axis report
 * a population of one and keep the pin green.
 *
 * Sixteen records — A1a, A1b, A1c, A2, A3, A4/entities, A4/relationships, then the nine the lint
 * composes: A5, A6, A7, A8/undeclared, A8/unused, A9, A10, A11/entities, A11/relationships. A5's
 * 5 is every entity row of the fixture, its rejected one included, because no axis of this report
 * applies a verdict filter; A6's 0 is a pair population the fixture cannot produce, since it
 * records `relationship` evidence rows only, so no two entities share a chunk here and the axis is
 * `measured-empty` rather than measured; A7's 0 is a refusal, fixed at zero over any Stack. The
 * fixture declares no ontology, so A8's two records, A9 and both of A11's refuse rather than
 * measure — as does A10, whose refusal is about the declaration the schema cannot make.
 *
 * @param axes - The records the health report composed, in served order.
 */
function expectPopulatedAxes(axes: readonly HealthAxisRecord[]): void {
  expect(axes.map((axis) => axis.population)).toEqual([
    5, 5, 5, 0, 5, 5, 5, 5, 0, 0, 0, 0, 0, 0, 0, 0,
  ]);
  // The refusals carry no figures at all; the rest were measured.
  expect(axes.map((axis) => axis.state)).toEqual([
    "measured",
    "measured",
    "measured",
    "no-verificado",
    "measured",
    "measured",
    "measured",
    "measured",
    "measured-empty",
    "no-verificado",
    "no-verificado",
    "no-verificado",
    "no-verificado",
    "no-verificado",
    "no-verificado",
    "no-verificado",
  ]);
}

describe("the health report — every axis over a populated Stack writes nothing", () => {
  it("leaves all five graph tables byte-identical, with the population that makes it meaningful", async () => {
    const stack = await createPopulatedStack("health-pin-populated");

    const { before, axes, after } = await bracketRun(stack.stackId);

    // The populations first: an axis measured over nothing proves nothing about writes.
    expectPopulatedAxes(axes);

    expectNoTableMoved(before, after);
    // The digest is over every column of every row, so a rewrite of any one value shows up.
    expect(before.document_chunks.rows).toBe(4);
    expect(before.stack_documents.rows).toBe(2);
    expect(before.entity_source_documents.rows).toBe(4);
    // A1c reads `kg_evidence`, so the evidence rows are inside the pin too.
    expect(before.kg_evidence.rows).toBe(2);
  });

  it("reports the same axes twice in a row, and moves nothing on either run", async () => {
    const stack = await createPopulatedStack("health-pin-deterministic");

    const first = await bracketRun(stack.stackId);
    const second = await bracketRun(stack.stackId);

    // Same input, same report: no timestamps, no sampling, no ordering taken from the
    // physical row order.
    expect(second.axes).toEqual(first.axes);
    expect(divergedTables(first.before, first.after)).toEqual([]);
    expect(divergedTables(second.before, second.after)).toEqual([]);
    expect(second.before).toEqual(first.after);
  });
});

describe("the fingerprint — the pin fails if a write is introduced", () => {
  it("diverges on an UPDATE the row counts cannot see, naming only the table that moved", async () => {
    const stack = await createPopulatedStack("health-pin-instrument");

    await withClient(freshDatabaseUrl(), async (client) => {
      const before = await fingerprintStackTables(client, stack.stackId);

      await client`
        update ontology_entities set confidence = 0.123
        where id = ${stack.unsourcedEntityId}`;
      const afterEntityUpdate = await fingerprintStackTables(client, stack.stackId);

      // One row changed one value: the count is identical, the digest is not.
      expect(divergedTables(before, afterEntityUpdate)).toEqual(["ontology_entities"]);
      expect(afterEntityUpdate.ontology_entities.rows).toBe(before.ontology_entities.rows);
      expect(afterEntityUpdate.ontology_entities.digest).not.toBe(before.ontology_entities.digest);

      // `source_hash` is the document version every staleness argument would rest on, so
      // the digest covers the whole document row and not a hand-picked subset of it.
      await client`
        update stack_documents set source_hash = ${`hash-mutated-${stack.stackId}`}
        where id = ${stack.documentIds[0]}`;
      const afterHashUpdate = await fingerprintStackTables(client, stack.stackId);

      expect(divergedTables(before, afterHashUpdate)).toEqual([
        "ontology_entities",
        "stack_documents",
      ]);
      expect(afterHashUpdate.stack_documents.rows).toBe(before.stack_documents.rows);
      expect(afterHashUpdate.document_chunks).toEqual(before.document_chunks);
    });
  });
});
