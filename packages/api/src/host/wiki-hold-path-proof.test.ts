/**
 * @file packages/api/src/host/wiki-hold-path-proof.test.ts
 * @description The ADMITTED half of the wiki-ingest proof: a cycle the shipped `kg` rules do not
 * call `HIGH` does not hold `POST /api/ingest`, mints no pending record, and stores its rows.
 *
 * ## What this file used to prove, and why that half is gone
 *
 * This file drove the wiki ingest HOLD end to end over real rows: a `HIGH` cycle finding refused the
 * run with `409`, minted a resolvable `res_` token, kept the Stack byte-identical while the decision
 * waited, and let the same ingest through after the token was justified. Those four cases are DELETED
 * rather than re-based, and the reason is `odd/tasks/kg-compile-phase.md` S3.b.
 *
 * The hold is computed from the findings the INGEST's own commits report, and only for a dimension in
 * `BLOCKING_DIMENSIONS`, which is `["kg"]` (`packages/wiki/src/dimensions/blocking-eligibility.ts:40`).
 * S3.b made the `kg` dimension's `commit` write no row and report no finding at all -- the graph, the
 * lint over it and the refusal it may reach are the COMPILE's -- so after the split there is no
 * production finding, from any dimension, that can hold an ingest. A case that rewrote the graph's
 * cycle finding into `HIGH` at the `commit` boundary had nothing left to rewrite: it was measuring a
 * phase that no longer reports.
 *
 * The refusal itself did NOT disappear; it moved with the work it judges. A `HIGH` over the graph now
 * refuses the compile, which rolls back its own transaction -- proved at
 * `packages/llmwiki-kg/ts/src/routes/ingest/compile-contradiction-block.test.ts` and, for the phase's
 * own transaction, `test/dimensions/kg-compile-phase.test.ts` S7. The coordinator's hold MACHINERY is
 * untouched and keeps its coverage at `packages/wiki/src/dimensions/cross-dimension-lint-order.test.ts`,
 * which reports a `HIGH` from a fixture dimension's commit and exercises both the held and the
 * unheld branch. What no longer has an end-to-end proof is a REAL rule reaching that branch, because
 * no real rule can reach it any more.
 *
 * ## What the surviving case asserts, and why it is worth keeping
 *
 * It is the other half of the same demotion, and it is still true: the same world that used to be
 * refused on the `HIGH` tier is ADMITTED, because `kg.relationship-cycle` is `MEDIUM` on this branch
 * (`packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts`). A demotion that stopped refusing while
 * also stopping the write would be a different, worse behaviour, so the case asserts the rows behind
 * the counters, not only the `200`.
 */

// FIRST, and from the ONE module that owns this environment: the vendored config parses
// `process.env` at import time, so the provider double has to be in place before anything reads it,
// and this module is what the six `kg-runtime-*` suites already import for exactly that reason.
// Writing its seven variables here instead was a clone group `fallow:ci` counted, and a second
// definition of a load-bearing detail: one wrong name silently reaches a real provider.
import "../../../../test/dimensions/kg-runtime-provider-env.js";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  // The dimension switch defaults to `wiki` alone, so a run that did not name the graph dimension
  // would never reach the detector this case is about; and a host-provided typesafe credential must
  // not be picked up here.
  process.env["LLMWIKI_DIMENSIONS"] = "wiki,kg";
  delete process.env["TYPESAFE_API_KEY"];
});

import { stackFingerprint } from "../../../llmwiki-kg/ts/src/routes/ingest-harness.js";
import {
  cleanupProofState,
  holdWorld,
  ingestHeld,
  listedTokens,
  pendingOf,
} from "./wiki-hold-path-proof.fixtures.js";
import type { HoldWorld } from "./wiki-hold-path-proof.fixtures.js";

afterEach(async () => {
  await cleanupProofState();
});

/**
 * Assert that a completed run moved the document's ROWS, not only the counters beside them.
 *
 * A demotion that stopped refusing while also stopping the write would be a different, worse
 * behaviour, and it has to fail here rather than pass as an admission.
 *
 * @param world - The fixture's world, whose `before` fingerprint is the pre-run state.
 * @returns Nothing; the three comparisons are the effect, read off the prior suite's own instrument.
 */
async function expectRowsLanded(world: HoldWorld): Promise<void> {
  const landed = await stackFingerprint(world.stackId);
  expect(landed.documents.length).toBeGreaterThan(world.before.documents.length);
  expect(landed.entities).toBeGreaterThan(world.before.entities);
  expect(landed.relationships).toBeGreaterThan(world.before.relationships);
}

describe("a cycle no shipped rule calls HIGH no longer holds the run (S3, S4)", () => {
  it("answers 200 on the world's own host, mints no pending record, and stores the rows", async () => {
    const world = await holdWorld();
    // Three stored edges closing a relationship type the declaration calls acyclic. What decides
    // this case is the tier the detector declares, and on this branch it declares `MEDIUM`.
    const held = await ingestHeld(world);

    expect(held.status, JSON.stringify(held.body)).toBe(200);
    // NOTHING WAS HELD: no refusal code, no `pending` payload, and no record on the listing.
    expect(held.body["code"]).toBeUndefined();
    expect(pendingOf(held.body)).toBeNull();
    expect(await listedTokens(world.origin, world.stackId)).toEqual([]);
    // And the document's rows landed, which is what an admission has to mean.
    await expectRowsLanded(world);
  }, 180_000);
});
