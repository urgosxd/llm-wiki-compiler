/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-export-surface.test.ts
 * @description Guards the contradiction export surface that the `fallow:kg` dead-code gate fixed (S2-S5).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

describe("the contradiction internals stay internal", () => {
  const lint = read("./semantic-contradiction.ts");
  const models = read("../../routes/ingest/models.ts");

  it("keeps assessSemanticContradictions off the export surface (S2)", () => {
    expect(lint).toContain("async function assessSemanticContradictions(");
    expect(lint).not.toContain("export async function assessSemanticContradictions(");
  });

  it("keeps SemanticContradictionOutcome off the export surface (S5)", () => {
    expect(lint).toContain("type SemanticContradictionOutcome =");
    expect(lint).not.toContain("export type SemanticContradictionOutcome");
  });

  it("keeps CONTRADICTION_REASONS off the export surface (S3)", () => {
    expect(models).toContain("const CONTRADICTION_REASONS = [");
    expect(models).not.toContain("export const CONTRADICTION_REASONS");
  });

  it("keeps CONTRADICTION_ASSESSMENTS off the export surface (S4)", () => {
    expect(models).toContain("const CONTRADICTION_ASSESSMENTS = [");
    expect(models).not.toContain("export const CONTRADICTION_ASSESSMENTS");
  });
});
