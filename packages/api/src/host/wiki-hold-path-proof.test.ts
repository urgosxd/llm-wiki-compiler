/**
 * @file packages/api/src/host/wiki-hold-path-proof.test.ts
 * @description T1 and T2 of `odd/tasks/wiki-hold-path-proof.md` (S1, S6), over the tier this branch
 * actually ships (S3, S4 of `odd/tasks/kg-cycle-tier.md`): the wiki ingest HOLD is driven end to end
 * over real rows on `POST /api/ingest`, and BOTH halves of the gate are still proved — that a `HIGH`
 * finding refuses the run and mints a resolvable token, and that a cycle the shipped rules report no
 * longer does.
 *
 * ## Why the refusing half LIFTS the tier instead of borrowing a shipped rule
 *
 * `kg.relationship-cycle` was the one production `HIGH` producer
 * (`packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts:129`) and is `MEDIUM` on this branch:
 * nothing consumes the declared acyclicity, so a cycle is a report and must not refuse an ingest.
 * NO shipped lint rule declares `HIGH` today, so a hold proof that borrowed the cycle rule would
 * now prove the opposite of what ships — a refusal where the route answers `200`.
 *
 * The refusing half therefore binds a SECOND host over the SAME world whose dimension port rewrites
 * the cycle finding so it reports at the blocking threat: same Stack, same stored rows, same scratch
 * project, same real detectors, same coordinator, same route, same `409` mapping. The rewrite is
 * explicit and local rather than a change to production, and what it changes is the one variable
 * `packages/llmwiki-kg/ts/src/core/lint/graph-cycles-tier.test.ts` already pins as the only one the
 * verdict reads. The shipped tier is asserted where it is owned — over stored rows, in
 * `core/lint/graph-cycles.test.ts` — so nothing here derives it.
 *
 * ## Why that rewrite also carries a PROVENANCE, and what the other host is for
 *
 * `odd/tasks/wiki-hold-structural-refusal.md` S1 makes a HELD block conditional on a persisted
 * judgement: a token promises a stored record, and only a finding whose `tier` says
 * `provider-judgement` names one. So the refusing host carries that tier beside the threat (with
 * `engine: "semantic"`, the tag a judgement writes), and the four cases below keep asserting the
 * hold mechanism they always asserted — unchanged, because the mechanism itself is retained.
 *
 * The STRUCTURAL host is the same world with the threat rewritten and the provenance left exactly as
 * the rule declares it, which is what a shipped deterministic rule produces. That refusal mints no
 * token, stores nothing and publishes nothing: S2 and S3 observed at the response a client sees,
 * and the literal `pending: null` that tells it apart from the semantic door (S5) — the other side of
 * that distinction is pinned where the compile route owns it,
 * `packages/llmwiki-kg/ts/src/routes/ingest/compile-contradiction-block.test.ts:150`.
 *
 * ## What was unproven, and what this file observes instead of asserting
 *
 * `S6` of `wiki-hold-path-proof` recorded that no case drove the block into the wiki coordinator:
 * the earlier refusal proof (`18b607de`) covered the KG COMPILE route's `409`, which leaves no
 * record at all. Each link below is therefore an OBSERVED value:
 *
 *   1. the seeding ingest is admitted and its three edges are STORED (`holdWorld`'s preconditions);
 *   2. the held ingest under a `HIGH` cycle finding is REFUSED — the status, the `code` and the
 *      `pending` shape are the ones the code was read to produce, and the status is asserted as
 *      observed rather than as expected;
 *   3. the token the refusal names is a real `res_` token, matched against the minting code's own
 *      alphabet and length;
 *   4. while the decision waits, the Stack's stored rows and counters are byte-identical;
 *   5. the token is justifiable over the route the host serves, and after it the SAME ingest
 *      proceeds and its rows land;
 *   6. and, on the tier that ships, the same ingest of the same world is ADMITTED: no token, no
 *      record, and the rows land — which is the demotion's whole effect at this altitude.
 *
 * ## Why the refusal is a `409`, and why that is a finding rather than a defect
 *
 * `S1` predicts a hold that is "not a `409` and not a `200`". The host serves ONE status for every
 * blocked ingest: `respondToThrow` maps `IngestBlockedByThreat` to `writeBlockedByThreat`
 * (`packages/api/src/host/api-resolutions.ts:130-160`), which writes `409` with
 * `{ code: "ingest_blocked_by_threat", message, pending }`. So the hold IS a `409` on this route,
 * and what separates it from the KG compile route's refusal is the `code` and a non-null `pending`
 * carrying a `res_` token. The assertions below record that, and `## Log` records the divergence.
 *
 * ## What this file deliberately does not touch
 *
 * The blocking vocabulary of `ALLOWED_VERDICT_READERS`
 * (`packages/llmwiki-kg/ts/src/core/lint/lint-verdict.test.ts:245-249`) is not named here and this
 * file is not under either scanned tree, so the pin stays at three readers. No production finding
 * is invented: the lift below rewrites one field of a finding the real detector produced.
 */

// FIRST, and from the ONE module that owns this environment: the vendored config parses
// `process.env` at import time, so the provider double has to be in place before anything reads it,
// and this module is what the six `kg-runtime-*` suites already import for exactly that reason.
// Writing its seven variables here instead was a clone group `fallow:ci` counted, and a second
// definition of a load-bearing detail: one wrong name silently reaches a real provider.
import "../../../../test/dimensions/kg-runtime-provider-env.js";

import { afterEach, describe, expect, it, vi } from "vitest";

import { buildViewerSnapshot } from "@repo/wiki/viewer-snapshot";

vi.hoisted(() => {
  // The two facts this suite adds to that shared environment: the dimension switch defaults to
  // `wiki` alone, so a run that did not name the graph dimension would never reach the producer
  // this unit is about; and a host-provided typesafe credential must not be picked up here.
  process.env["LLMWIKI_DIMENSIONS"] = "wiki,kg";
  delete process.env["TYPESAFE_API_KEY"];
});

import { createDimensionsPort } from "../dimensions/port.js";
import type { IngestDimensionsPort } from "./api.js";
import { startHost } from "./server.js";
import type { HostHandle } from "./server.js";
import { stackFingerprint } from "../../../llmwiki-kg/ts/src/routes/ingest-harness.js";
import type { CommittedWrite } from "../../../wiki/src/dimensions/types.js";
import {
  cleanupProofState,
  decide,
  holdWorld,
  ingestHeld,
  listedTokens,
  pendingOf,
  TOKEN_SHAPE,
} from "./wiki-hold-path-proof.fixtures.js";
import type { HoldWorld } from "./wiki-hold-path-proof.fixtures.js";

/**
 * The step a rejection names, verbatim from `REJECT_NEXT_STEP`
 * (`packages/wiki/src/services/resolution/resolution-actions.ts:105-107`). Pinned here because a
 * surface reads it as the consequence of the decision, so a paraphrase would be a different answer.
 */
const REJECT_NEXT_STEP =
  "A rejection publishes nothing and discards the held artifact: edit the document so each " +
  "`whatMustChange` holds, then re-ingest that document.";

/**
 * The rule whose tier the refusing half lifts, by the id production declares.
 *
 * Spelled as the string rather than imported: this file must stay outside the trees the
 * confinement pins scan, and the id is a stable contract either way.
 */
const CYCLE_RULE = "kg.relationship-cycle";

/** One resolved dimension, as the port declares it — derived, never retyped. */
type ResolvedDimension = ReturnType<IngestDimensionsPort["resolve"]>[number];

/**
 * One finding, as the shared shape a dimension reports back to the coordinator.
 *
 * Widened with the two provenance tags a GRAPH finding carries and the port's own shape has no place
 * for: `portFindings` (`packages/wiki/src/dimensions/kg/index.ts`) states that it drops `tier`,
 * `engine` and `assumption`, so the rewrites below have to put them back by hand, and `tier` is the
 * field a held block reads.
 */
type Finding = NonNullable<CommittedWrite["findings"]>[number] & {
  readonly tier?: string;
  readonly engine?: string;
};

/** The provenance a HELD block requires, quoted from `odd/tasks/wiki-hold-structural-refusal.md` S1. */
const JUDGEMENT_TIER = "provider-judgement";

/** The hosts this file bound over the fixture's own world, closed in teardown. */
const liftedHosts: HostHandle[] = [];

afterEach(async () => {
  // Before the fixture's cleanup: these hosts serve the scratch root it removes.
  for (const handle of liftedHosts.splice(0)) await handle.close();
  await cleanupProofState();
});

/**
 * The cycle finding, re-tagged as a PERSISTED JUDGEMENT at the blocking threat.
 *
 * Both fields travel together because they answer one question: `threat` says a human must act, and
 * `tier` says a stored record exists for a token to name. A finding with the first and not the
 * second is refused without a token, which is the other host's case.
 *
 * @param finding - One finding the real detector reported over the rows the compile wrote.
 * @returns The same finding, or the judged copy when it is the cycle rule's.
 */
function asJudgement(finding: Finding): Finding {
  return finding.rule === CYCLE_RULE
    ? { ...finding, threat: "HIGH", tier: JUDGEMENT_TIER, engine: "semantic" }
    : finding;
}

/**
 * The cycle finding, lifted to `HIGH` with its provenance left as the rule declares it.
 *
 * This is the shape a shipped DETERMINISTIC rule produces: reproducible from stored rows, so there is
 * no judgement a resolution token could name.
 *
 * @param finding - One finding the real detector reported over the rows the compile wrote.
 * @returns The same finding, or the structurally lifted copy when it is the cycle rule's.
 */
function asStructural(finding: Finding): Finding {
  return finding.rule === CYCLE_RULE ? { ...finding, threat: "HIGH" } : finding;
}

/**
 * The REAL dimension port, with the findings one dimension reports rewritten at the commit boundary.
 *
 * Everything else is the shipped port: `resolve` forwards to `createDimensionsPort()`, so the real
 * wiki store and the real KG graph are resolved, prepared and committed. Only the report a dimension
 * hands the coordinator is rewritten, which is where both a threat and a provenance are read.
 *
 * @param rewrite - Applied to every finding a dimension reports; returns the copy to forward.
 * @returns A port whose dimensions report the rewritten cycle finding.
 */
function rewritingPort(rewrite: (finding: Finding) => Finding): IngestDimensionsPort {
  const real = createDimensionsPort();
  return {
    resolve: (request) =>
      real.resolve(request).map((dimension): ResolvedDimension => ({
        ...dimension,
        commit: async (prepared, scope) => {
          const committed = await dimension.commit(prepared, scope);
          const findings = committed.findings;
          if (findings === undefined) return committed;
          return { ...committed, findings: findings.map(rewrite) };
        },
      })),
  };
}

/**
 * The fixture's world, plus a second host over it whose port rewrites what the graph reports.
 *
 * The world itself is untouched — same Stack, same three stored edges, same declaration, same held
 * document — so the halves of this file differ in exactly one thing: what the coordinator is handed.
 *
 * @param rewrite - The rewrite the second host's port applies to each reported finding.
 * @returns The world, with `origin` naming the rewriting host.
 */
async function worldOver(rewrite: (finding: Finding) => Finding): Promise<HoldWorld> {
  const world = await holdWorld();
  const handle = await startHost({
    viewerSnapshot: await buildViewerSnapshot(world.root),
    port: 0,
    projectRoot: world.root,
    dimensionsPort: rewritingPort(rewrite),
  });
  liftedHosts.push(handle);
  return { ...world, origin: `http://${handle.host}:${handle.port}` };
}

/**
 * The world over a host that reports the cycle as a persisted judgement.
 *
 * @returns The world, with `origin` naming the judging host.
 */
async function judgedWorld(): Promise<HoldWorld> {
  return await worldOver(asJudgement);
}

/**
 * The world over a host that reports the cycle as a deterministic, structural `HIGH`.
 *
 * @returns The world, with `origin` naming the structurally lifting host.
 */
async function structuralWorld(): Promise<HoldWorld> {
  return await worldOver(asStructural);
}

/**
 * Assert that a completed run moved the document's ROWS, not only the counters beside them.
 *
 * Shared by the two drives that observe an admission, so "the ingest went through" means the same
 * thing in both: a demotion that stopped refusing while also stopping the write would be a
 * different, worse behaviour, and it must fail both drives rather than one.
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

describe("a HIGH cycle holds POST /api/ingest with a resolvable token (S1)", () => {
  it("refuses with the block's own code and token, and moves no stored row while it waits", async () => {
    const world = await judgedWorld();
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
    const world = await judgedWorld();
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
    await expectRowsLanded(world);
    // And the decision stopped being pending, which is what makes the token single-use.
    expect(await listedTokens(world.origin, world.stackId)).toEqual([]);
  }, 180_000);

});

describe("rejecting the held token is not an acceptance (S1)", () => {
  it("answers 200 rejected with its exact outcome, and the re-issued ingest still refuses", async () => {
    const world = await judgedWorld();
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

describe("a cycle no shipped rule calls HIGH no longer holds the run (S3, S4)", () => {
  it("answers 200 on the world's own host, mints no pending record, and stores the rows", async () => {
    const world = await holdWorld();
    // The world is the same one the cases above refuse: three stored edges closing a relationship
    // type the declaration calls acyclic. What differs is the tier the detector declares.
    const held = await ingestHeld(world);

    expect(held.status, JSON.stringify(held.body)).toBe(200);
    // NOTHING WAS HELD: no refusal code, no `pending` payload, and no record on the listing.
    expect(held.body["code"]).toBeUndefined();
    expect(pendingOf(held.body)).toBeNull();
    expect(await listedTokens(world.origin, world.stackId)).toEqual([]);
    // And the document's rows landed, which is what an admission has to mean: a demotion that
    // stopped refusing while also stopping the write would be a different, worse behaviour.
    await expectRowsLanded(world);
  }, 180_000);
});

describe("a structural cause is refused tokenlessly and publishes nothing (S2, S3, S5)", () => {
  it("answers 409 with pending null, names its exits, and moves no stored row", async () => {
    const world = await structuralWorld();
    const refused = await ingestHeld(world);

    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body["code"]).toBe("ingest_blocked_by_threat");
    // S5: `null` and never omitted. THAT is the shape a client branches on — not the rollback,
    // which both refusals perform, and not the status, which both answer `409`.
    expect(refused.body["pending"]).toBeNull();
    expect(JSON.stringify(refused.body)).not.toContain("res_");
    // S2: the sentence names the rule and the exits a reviewer has, `accept_finding` included.
    expect(String(refused.body["message"])).toContain(CYCLE_RULE);
    expect(String(refused.body["message"])).toContain("accept_finding");
    // Nothing is waiting to be answered, and the Stack is byte-identical: S3 at the wire, which is
    // the property the whole decision exists for — no token, so the publish path is unreachable.
    expect(await listedTokens(world.origin, world.stackId)).toEqual([]);
    expect(await stackFingerprint(world.stackId)).toEqual(world.before);
  }, 180_000);
});
