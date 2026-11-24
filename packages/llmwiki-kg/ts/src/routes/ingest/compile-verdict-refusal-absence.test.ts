/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-verdict-refusal-absence.test.ts
 * @description S1's boundary: the block rests on a POSITIVE declaration and never on absence.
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
    const blocking = (await realFindings(world.stackId)).filter((f) => threatOf(f) === "HIGH");
    expect(blocking.map((f) => f.rule)).toEqual([KG_RELATIONSHIP_CYCLE_RULE]);
    await declareOntology(world.stackId, {
      entityTypes: CYCLE_ONTOLOGY.entityTypes,
      relationshipTypes: CYCLE_ONTOLOGY.relationshipTypes,
      acyclicRelationshipTypes: [],
    });
    const findings = await realFindings(world.stackId);
    expect(findings.filter((f) => f.rule === KG_RELATIONSHIP_CYCLE_RULE)).toEqual([]);
    expect(findings.filter((f) => threatOf(f) === "HIGH")).toEqual([]);
    const admitted = await compiled(app, world.stackId, world.documentId, SECOND_ANSWER);
    expect(admitted.status).toBe(200);
    expect(admitted.body.entities_extracted).toBeGreaterThan(0);
  }, 120_000);
});
