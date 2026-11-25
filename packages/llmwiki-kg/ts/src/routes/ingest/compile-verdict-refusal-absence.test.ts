/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-verdict-refusal-absence.test.ts
 * @description S1's boundary: the finding rests on a POSITIVE declaration and never on absence.
 *
 * ## Why the cycle's tier does not decide this case any more
 *
 * `odd/tasks/kg-cycle-tier.md` (S3) demoted `kg.relationship-cycle` to `MEDIUM`, so the cycle alone
 * never refuses an ingest and this suite can no longer observe the boundary through a `409`. The
 * boundary is still observable, and it is observed on the finding instead of on the status: the
 * declaration is what makes the cycle a finding at all, and once the declaration names no acyclic
 * type the cycle finding is GONE while the absence is reported in its place as its own `info`
 * record. An absence that the lint converted into a block — or into a cycle finding — would fail
 * this case, and so would a graph that stopped holding the edges.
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

import { threatOf } from "@repo/foundation";
import {
  ACYCLICITY_SUBJECT,
  KG_ONTOLOGY_ACYCLICITY_RULE,
} from "../../core/lint/type-consistency.js";
import { KG_RELATIONSHIP_CYCLE_RULE } from "../../core/rdf/rules.js";
import { installFetchStub, uninstallFetchStub } from "../../core/extraction-harness.js";
import { deleteFixtureRows, skipReason, useDomainPrefix } from "../ingest-harness.js";
import {
  buildApp,
  compiled,
  CYCLE_ONTOLOGY,
  cycleWorld,
  declareOntology,
  realFindings,
  SECOND_ANSWER,
} from "./compile-verdict-refusal-fixtures.js";

useDomainPrefix("verdict-absence");

beforeEach(async () => {
  await deleteFixtureRows();
  installFetchStub();
});

afterEach(async () => {
  uninstallFetchStub();
  await deleteFixtureRows();
});

describe.skipIf(skipReason !== false)("the block rests on the declaration, never on absence (S1)", () => {
  it("admits the same stored edges once the type is no longer declared acyclic", async () => {
    const app = buildApp();
    const world = await cycleWorld(app);

    // The declaration is what produces the cycle finding, and it produces it at the tier the rule
    // declares. The world really holds the edges — `cycleWorld` asserts that — so the empty cycle
    // list below is the declaration being gone, not a graph that never had a ring in it.
    const declared = (await realFindings(world.stackId)).filter(
      (finding) => finding.rule === KG_RELATIONSHIP_CYCLE_RULE,
    );
    expect(declared.map((finding) => finding.rule)).toEqual([KG_RELATIONSHIP_CYCLE_RULE]);
    expect(declared.map((finding) => threatOf(finding))).toEqual(["MEDIUM"]);

    await declareOntology(world.stackId, {
      entityTypes: CYCLE_ONTOLOGY.entityTypes,
      relationshipTypes: CYCLE_ONTOLOGY.relationshipTypes,
      acyclicRelationshipTypes: [],
    });
    const findings = await realFindings(world.stackId);
    expect(findings.filter((finding) => finding.rule === KG_RELATIONSHIP_CYCLE_RULE)).toEqual([]);
    // The absence is REPORTED, not converted into a finding about the graph: the silence about
    // acyclicity gets its own record — an `info` declaring no tier of its own, which the foundation
    // reads as the non-blocking `LOW` — and the cycle finding is the only thing the emptied
    // declaration removed.
    const absence = findings.filter((finding) => finding.rule === KG_ONTOLOGY_ACYCLICITY_RULE);
    expect(absence.map((finding) => finding.subject)).toEqual([ACYCLICITY_SUBJECT]);
    expect(absence.map((finding) => threatOf(finding))).toEqual(["LOW"]);

    // And the compile is admitted — the absence of the declaration does not refuse anything by
    // itself, which is the half of S1 a status can still state now that the cycle cannot.
    const admitted = await compiled(app, world.stackId, world.documentId, SECOND_ANSWER);
    expect(admitted.status).toBe(200);
    expect(admitted.body.entities_extracted).toBeGreaterThan(0);
  }, 120_000);
});
