/**
 * @file packages/api/src/parity/openapi-ingest/selectors.ts
 * @description The few lookups two or more pin files need — an operation by its method and
 * template, a schema by the anchor it claims, a node's own description — declared once.
 *
 * WHY THIS MODULE EXISTS. Every one of these started life as a private helper copied into each
 * file that wanted it, and the duplication gate said so: three clone groups across
 * `caveats.test.ts` and `flow-labels.test.ts`, 52 lines of identical code. Two copies of a
 * lookup are two definitions of "the schema I mean", free to drift the moment one of them is
 * widened — which is the same defect the pins exist to catch in the DOCUMENT, reproduced in the
 * pins themselves.
 *
 * WHY THE FAILURES THROW AND DO NOT RETURN `undefined`. A selector that answered `undefined`
 * would let every caller decide separately what absence means, and the most convenient decision
 * is to skip the check. These throw with the pointer or the (method, template) they looked for,
 * so a document that stops declaring an operation fails loudly at the lookup instead of quietly
 * asserting nothing.
 *
 * Unit tier: reads the already-parsed document. No child process, no git, no network.
 */
import type { JsonObject, SchemaEntry } from "./document.js";
import { loadDocument, operationsOf, propertiesOf, schemasOf } from "./document.js";

/** The description text of a node, or `""` when it declares none. */
export function descriptionOf(node: JsonObject): string {
  const value = node["description"];
  return typeof value === "string" ? value : "";
}

/**
 * The operation at one method and path template.
 *
 * @param method - Upper-case HTTP method.
 * @param template - The path template, exactly as the document spells it.
 * @returns The operation object.
 * @throws When the document does not declare that operation.
 */
export function operationAt(method: string, template: string): JsonObject {
  const entry = operationsOf(loadDocument()).find((candidate) => candidate.method === method && candidate.template === template);
  if (entry === undefined) throw new Error(`the document does not declare ${method} ${template}`);
  return entry.node;
}

/**
 * The first schema whose `x-source-anchor` carries one token.
 *
 * @param token - Substring of the anchor to match.
 * @returns The schema object.
 * @throws When no schema carries that anchor.
 */
export function schemaAnchored(token: string): JsonObject {
  const entry = schemasOf(loadDocument()).find((candidate) => {
    const value = candidate.node["x-source-anchor"];
    return typeof value === "string" && value.includes(token);
  });
  if (entry === undefined) throw new Error(`the document declares no schema anchored on ${JSON.stringify(token)}`);
  return entry.node;
}

/** The schemas that describe the job response: the job itself and its two dimension halves. */
function jobSchemas(): readonly SchemaEntry[] {
  return schemasOf(loadDocument()).filter((schema) => {
    const anchor = schema.node["x-source-anchor"];
    return typeof anchor === "string" && (anchor.includes("IngestJob") || anchor.includes("DimensionState"));
  });
}

/**
 * Fail when a job schema declares a property the contract forbids.
 *
 * The non-vacuity guard lives HERE and not in each caller: a rule over "the job schemas" that
 * finds no job schema has checked nothing, and a caller that asserted nothing would read green.
 *
 * @param pattern - The property-name shape this rule refuses.
 * @param reason - One sentence per offender, given its JSON pointer.
 * @throws With every offender joined, or with the vacuity message.
 */
export function assertNoForbiddenJobProperties(pattern: RegExp, reason: (pointer: string) => string): void {
  const entries = jobSchemas();
  if (entries.length === 0) throw new Error("the document declares no job schema, so this rule checked nothing");
  const problems = entries.flatMap((schema) => propertiesOf(schema).filter((property) => pattern.test(property.name)).map((property) => reason(property.pointer)));
  if (problems.length > 0) throw new Error(problems.join("\n"));
}
