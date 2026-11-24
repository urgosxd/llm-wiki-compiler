/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-verdict-refusal-tier.test.ts
 * @description S4: the tier is the ONLY behaviour that changed. One declaration, one set of edges,
 * one detector, one `kgf:` id — and two adjacent cases that differ in nothing but the tier the
 * finding declares: `HIGH` refuses the second compile, `MEDIUM` admits it and its rows land.
 *
 * ## Why the `MEDIUM` half is not a second graph
 *
 * Its reader runs the REAL detectors over the same rows and rewrites that one field on the finding
 * they returned, which is why the id, rule, subject and message are still the rule's own. A
 * compensating change anywhere in the detector would move both halves together and the pair would
 * stop proving anything: the two cases are one measurement with the tier as the variable.
 *
 * The world they run on is `compile-verdict-refusal-fixtures.ts`, the same builder the S3 suite
 * uses, so this file adds the differential and nothing else. The `HIGH` half drives NO injected
 * reader at all — it is the production read — which is what makes the tier the rule's own declared
 * value rather than something this file set.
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

import { lintVerdict, threatOf } from "@repo/foundation";

import type { KgIdentifiedFinding } from "../../core/lint/findings.js";
import { KG_RELATIONSHIP_CYCLE_RULE } from "../../core/rdf/rules.js";
import {
  installFetchStub,
  uninstallFetchStub,
} from "../../core/extraction-harness.js";
import {
  compileUrl,
  deleteFixtureRows,
  skipReason,
  stackFingerprint,
  useDomainPrefix,
} from "../ingest-harness.js";
import { readStackFindings } from "./verdict-gate.js";
import type { FindingReader } from "./verdict-gate.js";
import {
  buildApp,
  committedCycle,
  compiled,
  cycleWorld,
  namedFindingId,
  realFindings,
  SECOND_ANSWER,
} from "./compile-verdict-refusal-fixtures.js";

useDomainPrefix("verdict-tier");

/** One cycle finding, and what the reader served for it. */
interface ServedCycle {
  /** The finding the REAL detector derived on the transaction the compile was judged on. */
  served: KgIdentifiedFinding | undefined;
}

/**
 * A reader that answers the REAL findings of the Stack, with the cycle finding's tier rewritten.
 *
 * The rewrite is the whole fixture, and it is why the S4 pair proves what it claims: the detectors
 * run unchanged over the same rows, so the finding's id, rule, class, subject and message are the
 * rule's own and only `threat` differs. The acceptance filter and the refold still run below the
 * port, on the caller's transaction, exactly as they do for the production read.
 *
 * @param served - Mutated with the finding the detector returned, so the case can compare it.
 * @returns The injected reader.
 */
function cycleDowngraded(served: ServedCycle): FindingReader {
  return async (tx, stackId) => {
    const findings = await readStackFindings(tx, stackId);
    const cycle = findings.find((finding) => finding.rule === KG_RELATIONSHIP_CYCLE_RULE);
    served.served = cycle;
    return findings.map((finding) =>
      finding.rule === KG_RELATIONSHIP_CYCLE_RULE
        ? { ...finding, threat: "MEDIUM" as const }
        : finding,
    );
  };
}

beforeEach(async () => {
  await deleteFixtureRows();
  installFetchStub();
});

afterEach(async () => {
  uninstallFetchStub();
  await deleteFixtureRows();
});

describe.skipIf(skipReason !== false)("the tier is the only behaviour that changed (S4)", () => {
  it("refuses the second document while the detector's own tier is HIGH", async () => {
    const app = buildApp();
    const world = await cycleWorld(app);

    const response = await request(app)
      .post(compileUrl(world.stackId, world.documentId))
      .expect(409);

    // The whole tier differential stated in one place: the finding the detector derives is the one
    // the refusal named, and the only reason it refused is the tier it declares.
    const recomputed = await committedCycle(world.stackId);
    expect(recomputed.threat).toBe("HIGH");
    expect(namedFindingId(response.body.detail as string)).toBe(recomputed.id);
    // The shared fold over the findings the detector actually produced — not over a list this file
    // wrote — is the decision the gate acted on.
    expect(lintVerdict(await realFindings(world.stackId)).decision).toBe("review");
    expect(await stackFingerprint(world.stackId)).toEqual(world.before);
  });

  it("admits the same rows once only the tier says MEDIUM", async () => {
    // The SAME rows, the SAME detector, the SAME finding id: the one field this reader rewrites is
    // the tier, so this case and the one above differ in that field and in nothing else.
    const served: ServedCycle = { served: undefined };
    const app = buildApp(cycleDowngraded(served));
    const world = await cycleWorld(app);

    const admitted = await compiled(app, world.stackId, world.documentId, SECOND_ANSWER);

    // The rows landed, which is what makes this an admission rather than an early return.
    expect(admitted.status).toBe(200);
    const after = await stackFingerprint(world.stackId);
    expect(after.entities).toBe(world.before.entities + admitted.body.entities_extracted);
    expect(after.relationships).toBe(
      world.before.relationships + admitted.body.relationships_written,
    );

    // What the reader served really was the detector's finding, and the tier is the only field the
    // fixture moved: restored to the detector's own value, the served finding IS the recomputed one.
    const recomputed = await committedCycle(world.stackId);
    expect(served.served).toBeDefined();
    expect({ ...served.served, threat: recomputed.threat }).toEqual(recomputed);
    expect(threatOf(recomputed)).toBe("HIGH");
  });
});
