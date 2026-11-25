/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-verdict-refusal.test.ts
 * @description S3: a compile whose Stack's lint verdict is `review` is refused, the finding that
 * refuses it is one the REAL detectors derived over REAL stored rows at the REAL tier, and the
 * token the refusal names terminates: accepting it admits the same document over the same graph.
 *
 * WHY THIS FILE EXISTS. `core/lint/lint-stack.ts` records that the verdict was once computed and not
 * enforced, because the compile seam committed the candidate rows (`prepareIngest`) before anything
 * could judge them — so a refusal at `finishCompile` would have left committed rows behind while
 * telling the caller nothing had landed. That block now records the order that moved instead, and
 * that is why the enforcement is proved HERE, at the level a caller can observe:
 *
 * 1. the refusal is the status and the `detail` envelope this router already uses;
 * 2. the `detail` names the finding that refused it, by id, by rule, by tier and by message, so the
 *    caller learns what to fix instead of being told "no";
 * 3. `stackFingerprint` comes back byte-identical: no entity, no relationship, no chunk mutation, no
 *    evidence row, no ledger entry and no audit change;
 * 4. the spend is MEASURED rather than assumed: a refusal happens after the compile's own
 *    extraction, so it has paid one chat request per chunk and no embedding call — the half a
 *    fingerprint alone cannot show.
 *
 * ## Why nothing here is a fabricated finding, and why the refusal half lifts one field (S3)
 *
 * This suite used to inject a reader that answered one hand-written `KgIdentifiedFinding[]` with
 * `threat: "HIGH"` typed into the literal, because no shipped KG rule emitted the blocking tier and
 * a fixture was the only way to reach it. An assertion raised that way had never passed over real
 * data: it pinned the refusal PAYLOAD while saying nothing about whether a detector could ever
 * produce a blocking cause. `kg.relationship-cycle` then became the first production `HIGH`, and the
 * fixture was removed. `odd/tasks/kg-cycle-tier.md` (S3) demoted that rule to `MEDIUM` — nothing
 * consumes the declared acyclicity, so a cycle must not refuse an ingest — so the refusal cases below
 * need the blocking tier again, and they reach it the way `core/lint/graph-cycles-tier.test.ts` does:
 * the REAL detectors run over rows the compile wrote, and ONE field of the finding they returned is
 * rewritten to `HIGH` in {@link cycleLifted}. Nothing else is fabricated: the id, rule, class,
 * subject and message are the detector's own, and the case asserts that the finding it copied is the
 * finding the Stack still reports with only `threat` restored. The shipped tier is not left unpinned
 * by this — {@link cycleLifted} is the fixture, and `compile-verdict-refusal-tier.test.ts` pins that
 * the production read at the rule's own `MEDIUM` admits the same document over the same rows.
 * The world those rows live in — and the order it takes to build one — is
 * `compile-verdict-refusal-fixtures.ts` so that this suite, the tier differential and the passthrough
 * cases judge the SAME graph.
 *
 * ## What the chain asserts, and why the id is recomputed rather than trusted
 *
 * The `kgf:` id in the refusal sentence is the resolution token a human submits to `accept_finding`,
 * so a token nobody can reproduce is a dead end. The case therefore re-lints the COMMITTED Stack
 * with the same detector and requires the id it derives to be the id the refusal named — the
 * recomputability claim, measured instead of assumed. The acceptance that follows goes through the
 * real surface (`acceptFinding` in `mcp/accept-finding.ts`) on the fixture database, and the durable
 * row it writes is read back from `kg_finding_acceptances` and from the store's own reader.
 *
 * ## What this file cannot see, and where that is proved instead
 *
 * The refusal and the admission here are read at the HTTP boundary, which is the level a caller
 * observes; `compile-lint-after-graph.test.ts` proves the complementary fact that the gate reads the
 * rows the compile just wrote, on the write's own transaction. Reproducibility of an id under a
 * STOCHASTIC provider is not measurable here — the recording double answers a constant extraction —
 * and is not claimed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env["EXTRACTION_PROVIDER"] = "gateway";
  process.env["EMBEDDING_PROVIDER"] = "gateway";
  process.env["GATEWAY_URL"] = "https://gateway.invalid/v1";
  process.env["GATEWAY_API_KEY"] = "test-key-not-a-credential";
  process.env["EMBEDDING_MODEL"] = "hf:nomic-ai/nomic-embed-text-v1.5";
  process.env["EMBEDDING_DIM"] = "768";
  process.env["EXTRACTION_MODEL"] = "hf:deepseek-ai/DeepSeek-V4.1-Flash-1017";
  delete process.env["TYPESAFE_API_KEY"];
});

import request from "supertest";
import { sql } from "drizzle-orm";

import { loadAcceptedFindingIds } from "../../core/lint/finding-acceptances.js";
import type { KgIdentifiedFinding } from "../../core/lint/findings.js";
import { KG_RELATIONSHIP_CYCLE_RULE } from "../../core/rdf/rules.js";
import { acceptFinding } from "../../mcp/accept-finding.js";
import { lintKg } from "../../mcp/lint-kg.js";
import { payloadOf } from "../../mcp-harness.js";
import {
  embeddingCalls,
  installFetchStub,
  toolCalls,
  uninstallFetchStub,
} from "../../core/extraction-harness.js";
import { readStackFindings } from "./verdict-gate.js";
import type { FindingReader } from "./verdict-gate.js";
import {
  compileUrl,
  database,
  deleteFixtureRows,
  skipReason,
  stackFingerprint,
  useDomainPrefix,
} from "../ingest-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  buildApp,
  committedCycle,
  compiled,
  cycleWorld,
  FINDING_ID,
  namedFindingId,
  realFindings,
  SECOND_ANSWER,
} from "./compile-verdict-refusal-fixtures.js";

useDomainPrefix("verdict");

/**
 * A reader that answers the REAL findings of the Stack with the cycle finding's tier lifted.
 *
 * The lift is the whole fixture, and it is why the refusal cases below still prove what they claim:
 * the detectors run unchanged over the rows the compile wrote, so the finding's id, rule, class,
 * subject and message are the rule's own and only `threat` differs from the value the rule declares
 * (`MEDIUM`, `odd/tasks/kg-cycle-tier.md` S3). The acceptance filter and the refold still run below
 * the port, on the caller's transaction, exactly as they do for the production read.
 *
 * @param served - Mutated with the finding the detector returned, so a case can compare it.
 * @returns The injected reader.
 */
function cycleLifted(served: ServedCycle): FindingReader {
  return async (tx, stackId) => {
    const findings = await readStackFindings(tx, stackId);
    served.served = findings.find((finding) => finding.rule === KG_RELATIONSHIP_CYCLE_RULE);
    return findings.map((finding) =>
      finding.rule === KG_RELATIONSHIP_CYCLE_RULE ? { ...finding, threat: "HIGH" as const } : finding,
    );
  };
}

/** One cycle finding, and what the reader served for it. */
interface ServedCycle {
  /** The finding the REAL detector derived on the transaction the compile was judged on. */
  served: KgIdentifiedFinding | undefined;
}

/**
 * The acceptance rows one Stack holds, read straight from the durable store's table.
 *
 * Read with SQL rather than through the store because a case that asked the store whether the store
 * had written something would agree with itself; the store's own reader is asserted beside it.
 *
 * @param stackId - The Stack whose rows are read.
 * @returns The finding id and rule of every stored acceptance, ordered by finding id.
 */
async function storedAcceptances(
  stackId: string,
): Promise<readonly { readonly finding_id: string; readonly rule: string }[]> {
  return await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute<{ finding_id: string; rule: string }>(sql`
      select finding_id, rule
      from kg_finding_acceptances
      where stack_id = ${stackId}
      order by finding_id`),
  );
}

/** What `accept_finding` answers, as this file reads it. */
interface AcceptanceAnswer {
  readonly outcome: string;
  readonly findingId: string;
  readonly rule: string | null;
  readonly reason: string;
  readonly findingCount: number;
  readonly acceptedCount: number;
  readonly message: string;
}

/** What `lint_kg` answers, narrowed to the two facts the drop is observed through. */
interface ServedReport {
  readonly findings: readonly { readonly id: string; readonly rule: string }[];
  readonly verdict: { readonly decision: string };
}

beforeEach(async () => {
  await deleteFixtureRows();
  installFetchStub();
});

afterEach(async () => {
  uninstallFetchStub();
  await deleteFixtureRows();
});

describe.skipIf(skipReason !== false)("a review verdict refuses over rows the detectors derived (S3)", () => {
  it("names the real finding and the tier, and writes nothing", async () => {
    // NO hand-written finding: the production read lints the whole Stack on the candidate write's
    // transaction, so the cause is whatever a rule derives from the rows that are there, with only
    // the tier lifted — the one field `kg.relationship-cycle` no longer declares at the blocking
    // value.
    const served: ServedCycle = { served: undefined };
    const app = buildApp(cycleLifted(served));
    const world = await cycleWorld(app);
    // The world a refusal must leave alone is a real one: the seed compile's rows are stored.
    expect(world.before.entities).toBe(world.seeded.body.entities_in_stack);
    expect(world.before.relationships).toBe(world.seeded.body.relationships_written);
    expect(world.before.chunks).toBeGreaterThan(0);

    const response = await request(app)
      .post(compileUrl(world.stackId, world.documentId))
      .expect(409);

    // The envelope every other refusal in this router uses: one `detail` string, no array.
    expect(Object.keys(response.body)).toEqual(["detail"]);
    const detail = response.body.detail as string;

    // The sentence names the finding by id, by rule and by the tier that made it blocking: this is
    // the first red block in this repository that can say it is red, so it is asserted as one.
    const named = namedFindingId(detail);
    expect(named).toMatch(FINDING_ID);
    expect(detail).toContain(KG_RELATIONSHIP_CYCLE_RULE);
    expect(detail).toContain("HIGH threat");

    // The RECOMPUTABILITY claim, measured: the id the refusal named is the id the same detector
    // derives over the rows that are still stored.
    const recomputed = await committedCycle(world.stackId);
    expect(recomputed.id).toBe(named);
    // The tier, from both sides: the refusal named the lifted one, and the detector's own value —
    // restored on the finding this fixture served — is the `MEDIUM` that no longer refuses.
    expect(recomputed.threat).toBe("MEDIUM");
    expect(served.served).toBeDefined();
    expect({ ...served.served, threat: recomputed.threat }).toEqual(recomputed);
    // And the rest of the sentence is that finding's own words rather than the gate's opinion.
    expect(detail).toContain(recomputed.subject);
    expect(detail).toContain(recomputed.message);
    // The refusal still says what ends it: the two resolutions this system has.
    expect(detail).toContain("accept_finding");
    expect(detail).toMatch(/fix the graph/);

    // The whole stored state, content included: no entity, no relationship, no chunk mutation, no
    // evidence row, no ledger entry and no audit change.
    expect(await stackFingerprint(world.stackId)).toEqual(world.before);
    // The spend this refusal really carries, stated as a number: the extraction runs before the gate
    // can judge what it produced, so one chat request per chunk OF THIS DOCUMENT was paid and the
    // graph write was rolled back. A compile embeds nothing, so the refusal spends nothing on that
    // side.
    expect(toolCalls()).toBe(world.before.chunks - world.chunksAfterSeed);
    expect(toolCalls()).toBeGreaterThan(0);
    expect(embeddingCalls()).toBe(0);
  });
});

describe.skipIf(skipReason !== false)("the refusal terminates: the token it names is accepted (S3)", () => {
  it("records the acceptance durably and admits the same document on the same graph", async () => {
    const app = buildApp(cycleLifted({ served: undefined }));
    const world = await cycleWorld(app);

    // 1. The refusal, naming the token a human submits.
    const refused = await request(app).post(compileUrl(world.stackId, world.documentId)).expect(409);
    const findingId = namedFindingId(refused.body.detail as string);
    expect(findingId).toMatch(FINDING_ID);
    expect(findingId).toBe((await committedCycle(world.stackId)).id);

    // 2. The human records the decision through the surface an agent calls — the real one, on the
    //    fixture database, not the store contract and not a fixture's opinion.
    const accepted = payloadOf(
      await acceptFinding({ stackId: world.stackId, findingId }, { database: database() }),
    ) as AcceptanceAnswer;
    expect(accepted.reason).toBe("accepted");
    expect(accepted.outcome).toBe("accepted");
    expect(accepted.findingId).toBe(findingId);
    expect(accepted.rule).toBe(KG_RELATIONSHIP_CYCLE_RULE);
    expect(accepted.acceptedCount).toBe(1);
    // The report it recomputed still held the finding: accepting never changes what a detector found.
    expect(accepted.findingCount).toBeGreaterThan(0);

    // 3. The durable row, from both sides: the store's own reader, and the table itself.
    expect([...(await loadAcceptedFindingIds(database(), world.stackId))]).toEqual([findingId]);
    expect(await storedAcceptances(world.stackId)).toEqual([
      { finding_id: findingId, rule: KG_RELATIONSHIP_CYCLE_RULE },
    ]);

    // 4. The SAME document, through the SAME app, over the SAME graph: it ingests now, and its rows
    //    land. This is the gate's own verdict showing the accepted finding is gone from its read —
    //    the production read is what folded `proceed` out of a Stack that still holds the cycle.
    const admitted = await compiled(app, world.stackId, world.documentId, SECOND_ANSWER);
    expect(admitted.status).toBe(200);
    const after = await stackFingerprint(world.stackId);
    expect(admitted.body.entities_extracted).toBeGreaterThan(0);
    expect(after.entities).toBe(world.before.entities + admitted.body.entities_extracted);
    expect(after.relationships).toBe(world.before.relationships + admitted.body.relationships_written);
    expect(after.evidence).toBeGreaterThan(world.before.evidence);
    expect(after.sourceDocuments).toBeGreaterThan(world.before.sourceDocuments);

    // 5. The drop observed through a REPORTING surface: `lint_kg` serves the Stack without the
    //    accepted finding and decides `proceed` over what is left, while the aggregate entry point
    //    still reports the finding — so the disappearance is the acceptance filter and not a
    //    detector that stopped finding a cycle.
    const served = payloadOf(await lintKg({ stackId: world.stackId }, { database: database() })) as ServedReport;
    expect(served.findings.map((finding) => finding.id)).not.toContain(findingId);
    expect(served.verdict.decision).toBe("proceed");
    expect((await realFindings(world.stackId)).map((finding) => finding.id)).toContain(findingId);
  });
});
