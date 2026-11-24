/**
 * @file packages/api/src/host/wiki-hold-path-proof.test.ts
 * @description T1 and T2 of `odd/tasks/wiki-hold-path-proof.md` (S1, S6): the wiki ingest HOLD is
 * driven end to end over real rows on `POST /api/ingest`, and every link is read off what the
 * request answered and what the database held afterwards.
 *
 * ## What was unproven, and what this file observes instead of asserting
 *
 * `kg.relationship-cycle` is the only production `HIGH` producer
 * (`packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts:129`), and `S6` records that no case drove
 * it into the wiki coordinator: the earlier refusal proof (`18b607de`) covered the KG COMPILE
 * route's `409`, which leaves no record at all. Each link below is therefore an OBSERVED value:
 *
 *   1. the seeding ingest is admitted and its three edges are STORED (`holdWorld`'s preconditions);
 *   2. the held ingest is REFUSED — the status, the `code` and the `pending` shape are the ones the
 *      code was read to produce, and the status is asserted as observed rather than as expected;
 *   3. the token the refusal names is a real `res_` token, matched against the minting code's own
 *      alphabet and length;
 *   4. while the decision waits, the Stack's stored rows and counters are byte-identical;
 *   5. the token is justifiable over the route the host serves, and after it the SAME ingest
 *      proceeds and its rows land.
 *
 * ## Why the refusal is a `409`, and why that is a finding rather than a defect
 *
 * `S1` predicts a hold that is "not a `409` and not a `200`". The host serves ONE status for every
 * blocked ingest: `respondToThrow` maps `IngestBlockedByThreat` to `writeBlockedByThreat`
 * (`packages/api/src/host/api-resolutions.ts:130-160`), which writes `409` with
 * `{ code: "ingest_blocked_by_threat", message, pending }`. So the hold IS a `409` on this route,
 * and what separates it from the KG compile route's refusal is the `code` and a non-null `pending`
 * carrying a `res_` token. The assertion below records that, and `## Log` records the divergence.
 *
 * ## What this file deliberately does not touch
 *
 * The blocking vocabulary of `ALLOWED_VERDICT_READERS`
 * (`packages/llmwiki-kg/ts/src/core/lint/lint-verdict.test.ts:245-249`) is not named here and this
 * file is not under either scanned tree, so the pin stays at three readers. No finding is invented:
 * the `HIGH` comes from the shipped detector over the rows the compile wrote.
 */

// FIRST, and from the ONE module that owns this environment: the vendored config parses
// `process.env` at import time, so the provider double has to be in place before anything reads it,
// and this module is what the six `kg-runtime-*` suites already import for exactly that reason.
// Writing its seven variables here instead was a clone group `fallow:ci` counted, and a second
// definition of a load-bearing detail: one wrong name silently reaches a real provider.
import "../../../../test/dimensions/kg-runtime-provider-env.js";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  // The two facts this suite adds to that shared environment: the dimension switch defaults to
  // `wiki` alone, so a run that did not name the graph dimension would never reach the producer
  // this unit is about; and a host-provided typesafe credential must not be picked up here.
  process.env["LLMWIKI_DIMENSIONS"] = "wiki,kg";
  delete process.env["TYPESAFE_API_KEY"];
});

import { stackFingerprint } from "../../../llmwiki-kg/ts/src/routes/ingest-harness.js";
import {
  cleanupProofState,
  decide,
  holdWorld,
  ingestHeld,
  listedTokens,
  pendingOf,
  TOKEN_SHAPE,
} from "./wiki-hold-path-proof.fixtures.js";

/**
 * The step a rejection names, verbatim from `REJECT_NEXT_STEP`
 * (`packages/wiki/src/services/resolution/resolution-actions.ts:105-107`). Pinned here because a
 * surface reads it as the consequence of the decision, so a paraphrase would be a different answer.
 */
const REJECT_NEXT_STEP =
  "A rejection publishes nothing and discards the held artifact: edit the document so each " +
  "`whatMustChange` holds, then re-ingest that document.";

afterEach(cleanupProofState);

describe("a HIGH cycle holds POST /api/ingest with a resolvable token (S1)", () => {
  it("refuses with the block's own code and token, and moves no stored row while it waits", async () => {
    const world = await holdWorld();
    // Nothing is waiting yet, so the listing that later names the record proves it was this run's.
    expect(await listedTokens(world.origin, world.stackId)).toEqual([]);

    const held = await ingestHeld(world);

    expect(held.status).toBe(409);
    expect(held.body["code"]).toBe("ingest_blocked_by_threat");
    expect(held.body["message"]).toBe("ingest blocked: a high threat requires human review");
    const pending = pendingOf(held.body);
    expect(pending, "a refusal that holds nothing cannot be answered").not.toBeNull();
    expect(pending?.token).toMatch(TOKEN_SHAPE);
    expect(pending?.resolutionKeys?.length ?? 0).toBeGreaterThan(0);
    // The record is durable and listed BEFORE any decision: the justify below is not a race.
    expect(await listedTokens(world.origin, world.stackId)).toEqual([pending?.token]);
    // The verdict rolled the dimensions' one transaction back, and the fingerprint is the prior
    // suite's own instrument rather than a weaker count of one table.
    expect(await stackFingerprint(world.stackId)).toEqual(world.before);
  }, 180_000);

});

describe("justifying the held token lets the same ingest through (S1)", () => {
  it("answers 200 justified, and the re-issued ingest answers 200 with its rows stored", async () => {
    const world = await holdWorld();
    const held = await ingestHeld(world);
    const token = pendingOf(held.body)?.token ?? "";
    expect(token).toMatch(TOKEN_SHAPE);

    const decided = await decide(world.origin, token, "justify");
    expect(decided.status).toBe(200);
    expect(decided.body["outcome"]).toBe("justified");

    const again = await ingestHeld(world);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    // The counters the caller reads moved, and so did the rows behind them: the same answer that
    // this run received is the one the stored state has to agree with.
    const landed = await stackFingerprint(world.stackId);
    expect(landed.documents.length).toBeGreaterThan(world.before.documents.length);
    expect(landed.entities).toBeGreaterThan(world.before.entities);
    expect(landed.relationships).toBeGreaterThan(world.before.relationships);
    // And the decision stopped being pending, which is what makes the token single-use.
    expect(await listedTokens(world.origin, world.stackId)).toEqual([]);
  }, 180_000);

});

describe("rejecting the held token is not an acceptance (S1)", () => {
  it("answers 200 rejected with its exact outcome, and the re-issued ingest still refuses", async () => {
    const world = await holdWorld();
    const held = await ingestHeld(world);
    const pending = pendingOf(held.body);
    const token = pending?.token ?? "";
    expect(held.status).toBe(409);
    expect(token).toMatch(TOKEN_SHAPE);

    const rejected = await decide(world.origin, token, "reject");
    // `writeDecision` writes the action's own outcome spread behind `{ outcome }`, and
    // `rejectPendingResolution` answers a `RejectOutcome` (resolution-actions.ts:171-184).
    expect(rejected.status).toBe(200);
    expect(Object.keys(rejected.body).sort()).toEqual([
      "findingIds", "nextStep", "outcome", "remediation", "resolutionKeys", "stackId", "token",
    ]);
    expect(rejected.body["outcome"]).toBe("rejected");
    expect(rejected.body["token"]).toBe(token);
    expect(rejected.body["stackId"]).toBe(world.stackId);
    expect(rejected.body["resolutionKeys"]).toEqual(pending?.resolutionKeys);
    expect(rejected.body["nextStep"]).toBe(REJECT_NEXT_STEP);
    expect(await listedTokens(world.origin, world.stackId)).toEqual([]);

    // A REJECTION IS NOT AN ACCEPTANCE: nothing was recorded to suppress the finding, so the same
    // ingest refuses exactly as it did, and the rows and counters are still untouched.
    const again = await ingestHeld(world);
    expect(again.status).toBe(409);
    expect(again.body["code"]).toBe("ingest_blocked_by_threat");
    expect(await stackFingerprint(world.stackId)).toEqual(world.before);
  }, 180_000);
});
