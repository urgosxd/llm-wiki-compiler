/**
 * @file packages/api/src/parity/openapi-ingest/caveats.test.ts
 * @description S3's artifact pins for the job schema: the `lint` reference, the fields it requires,
 * the verdict enum a client branches on, the artifact fields the job response refuses, and the
 * threat-count property list against the vocabulary the CODE declares.
 *
 * WHY THE CAVEAT PHRASES ARE GONE. Documentation is consult-only (`AGENTS.md`, "Documentation is
 * consult-only"): no gate may fail because a document drifted, is uncited, miscited or short of a
 * count. This file used to pin six sentences of `description` prose — "unreachable in production",
 * "carried whenever a classifier observed the run", "means lint did not run", "an absent level means
 * not reported", "dry-run by default", "confirm" — plus the prefix a deprecated operation reason
 * had to carry and the "always 0" sentence a threat count was forbidden to use. Every one of them
 * reddened on a paragraph edit while telling a client nothing its field list did not already say,
 * and the policy forbids re-adding a content pin. Prose is not asserted here any more; what a
 * client is PROMISED is the artifact's own shape.
 *
 * WHAT SURVIVES, AND WHY EACH IS STRUCTURE AND NOT PROSE:
 *   - `IngestJob.lint` is a `$ref` into `JobLintState`, so the block is typed as documented;
 *   - `JobLintState.required` names exactly the fields the schema documents, and nothing else —
 *     compared INSIDE the artifact, so an undocumented requirement and an unrequired field both
 *     fail;
 *   - the verdict enum documents `proceed` and `review`, the two members a run can carry;
 *   - no job schema models `pages`, `preview`, `diff` or `artifact`: the preview is a ROUTE;
 *   - no threat level is `required`, because a level the verdict did not carry is ABSENT;
 *   - `findingsByThreat` documents exactly the members of the `Threat` union, read from the union
 *     rather than copied here.
 *
 * WHY THE LEVEL LIST IS STILL READ FROM THE CODE. The union is vocabulary, not documentation: a
 * fourth level added to `Threat` must appear in the artifact, and a level the union does not
 * declare is invented contract surface a client would branch on. That comparison is between two
 * declarations of the same vocabulary and opens no document prose.
 *
 * Unit tier: file reads. No child process, no git, no network.
 */
import { describe, expect, it } from "vitest";
import type { JsonObject } from "./document.js";
import { isJsonObject } from "./document.js";
import { membersFrom } from "./literals.js";
import { assertNoForbiddenJobProperties, schemaAnchored } from "./selectors.js";
import { sourceLines } from "./source-text.js";

/** The file that declares the threat vocabulary, and the union that names every level. */
const THREAT_SOURCE = "packages/foundation/src/lint-threat.ts";

/** The opening of the union whose members are the levels a count may be keyed by. */
const THREAT_UNION = "export type Threat =";

/** The property node of a schema, by name, or `undefined` when it declares none. */
function propertyNodeOf(schema: JsonObject, name: string): JsonObject | undefined {
  const properties = schema["properties"];
  if (!isJsonObject(properties)) return undefined;
  const node = properties[name];
  return isJsonObject(node) ? node : undefined;
}

/** The property names a schema documents, in document order. */
function documentedProperties(schema: JsonObject): readonly string[] {
  const properties = schema["properties"];
  return isJsonObject(properties) ? Object.keys(properties) : [];
}

describe("the job schema carries the lint phase the code now has", () => {
  it("declares the lint property on IngestJob, referenced to JobLintState", () => {
    const job = schemaAnchored("export interface IngestJob");
    const lint = propertyNodeOf(job, "lint");
    expect(lint, "the IngestJob schema must declare the lint property S1 added").toBeDefined();
    if (lint === undefined) return;
    // Typed AS DOCUMENTED: a reference into the schema that describes the lint state.
    expect(lint["$ref"]).toBe("#/components/schemas/JobLintState");
  });

  it("requires every lint field the schema documents", () => {
    const lint = schemaAnchored("export interface JobLintState");
    const documented = [...documentedProperties(lint)].sort();
    // Compared INSIDE the artifact: a field the schema documents without requiring it, or `required`
    // naming a field it does not document, fails here.
    expect([...(lint["required"] as readonly string[])].sort(), JSON.stringify(documented)).toEqual(documented);
  });

  it("documents the verdict a passing run carries, and the ones a refusal can", () => {
    const lint = schemaAnchored("export interface JobLintState");
    const verdict = propertyNodeOf(lint, "verdict");
    const members = verdict?.["enum"];
    expect(Array.isArray(members), "the lint verdict must document its enum").toBe(true);
    // `proceed` is what a PASSING run carries, so a client can tell "lint ran and found nothing"
    // from an absent record. It was the one member this enum used to forbid, when the block was
    // written only on a refusal; the code widened `JobLintState.verdict` to the whole
    // `LintDecision` union and this pin moves with it rather than being dropped.
    expect(members, "a passing run carries `proceed`, so the enum must document it").toContain("proceed");
    // The refusal member is still documented: a client branching on the vocabulary needs both.
    expect(members, "a refusing run carries `review`").toContain("review");
  });

  it("models no field for pages, a preview, a diff or an artifact on any job schema", () => {
    assertNoForbiddenJobProperties(/^(pages|preview|diff|artifact)$/i, (pointer) => `${pointer} models an artifact field the job response does not carry`);
  });
});

/** The threat levels the CODE declares, read from the union rather than copied here. */
function threatMembers(): readonly string[] {
  const opened = sourceLines(THREAT_SOURCE).findIndex((text) => text.startsWith(THREAT_UNION));
  if (opened === -1) throw new Error(`${THREAT_SOURCE} declares no ${JSON.stringify(THREAT_UNION)} union`);
  return [...membersFrom(THREAT_SOURCE, opened + 1)].sort();
}

/** The documented `findingsByThreat` node, failing by name when the document lost it. */
function threatCountsNode(): JsonObject {
  const counts = propertyNodeOf(schemaAnchored("export interface JobLintState"), "findingsByThreat");
  if (counts === undefined) throw new Error("JobLintState must declare findingsByThreat");
  return counts;
}

describe("the threat counts document only the levels the verdict carries (S5)", () => {
  it("requires no threat level, because an unobserved level is absent rather than zero", () => {
    const required = threatCountsNode()["required"];
    // A required level is a promise that the count exists on every refusal, and the level a
    // verdict did not carry cannot: emitting `0` for it is the rendering this pin forbids.
    expect(Array.isArray(required) ? required : [], "a required level promises a count the verdict does not carry").toEqual([]);
  });

  it("documents exactly the code's threat levels, each with a schema", () => {
    const counts = threatCountsNode();
    // The documented keys are the union's members, read from the source: a fourth level added to
    // `Threat` fails here until the document carries it, and a level the union does not declare
    // fails here as invented.
    expect([...documentedProperties(counts)].sort()).toEqual([...threatMembers()]);
    const problems = documentedProperties(counts).flatMap((name) => {
      const pointer = `#/components/schemas/JobLintState/properties/findingsByThreat/properties/${name}`;
      return propertyNodeOf(counts, name) === undefined ? [`${pointer} declares no schema`] : [];
    });
    expect(problems, problems.join("\n")).toEqual([]);
  });
});
