/**
 * @file packages/llmwiki-kg/ts/src/core/registry/public-surface.test.ts
 * @description S7, on the surface: the registry publishes an EXACTLY pinned set of names, and the KG
 * barrel republishes exactly that set — so a `retrieveCandidatePairs` or a `listClaims` cannot be
 * added quietly.
 *
 * ## Why the pin is the point
 *
 * The registry accepts pairs from the caller and builds no retriever (S7). That is a property of
 * what the directory PUBLISHES: the moment a pair-producing function joins the surface, some caller
 * will reach for it and the boundary is gone — with no code review comment and no failing behaviour,
 * because the registry's own suites would keep passing. Pinning the exported NAMES turns "nobody
 * added a retriever" into something a test decides, the way `test/artifact/foundation-root-entry.test.ts`
 * pins the foundation root's published bindings for the same reason.
 *
 * ## Why the barrel is scanned rather than only imported
 *
 * A missing export is visible at import time, but a name the barrel FORWARDS while the registry no
 * longer exports it — or a surface grown in the registry and not forwarded — is a mismatch no runtime
 * assertion can name. So the barrel's own text is read and its two registry blocks are pinned against
 * the same two lists: the values a caller calls, and the types a caller names to hold what they
 * return. Both halves move together or this file fails.
 *
 * ## What is NOT pinned here
 *
 * Behaviour. Every function below is exercised by its own suite; this file decides only what the
 * directory is allowed to say it offers.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

import * as registry from "./index.js";

/**
 * The registry's published VALUES, sorted the way `Object.keys().sort()` reports them.
 *
 * Sorted by code unit, so upper-case names come first. Adding one — a retriever, a claim lister, a
 * batch helper — fails this file until someone edits the list on purpose.
 */
const PUBLIC_VALUES = [
  "ALLOWED_TRANSITIONS",
  "CASE_STATES",
  "POLICY_VERSION",
  "acceptCase",
  "acceptanceStateOf",
  "assessPairWithCache",
  "blankReasonRefusal",
  "cachedAssessmentOf",
  "canonicalEvidenceIds",
  "caseIdentityOf",
  "contradictionKeyForPair",
  "evidenceChangeOf",
  "evidenceChangeReason",
  "evidenceSetOf",
  "invalidateAssessmentsForClaims",
  "isCaseState",
  "listTransitions",
  "openCase",
  "pathToState",
  "recordAssessment",
  "refreshCase",
  "transitionCase",
  "transitionRefusal",
];

/**
 * The registry's published TYPES: what a caller has to name to hold what those values return.
 *
 * Types do not exist at runtime, which is why they are pinned where the barrel publishes them and
 * not through a namespace import.
 */
const PUBLIC_TYPES = [
  "AcceptCaseInput",
  "AcceptCaseOutcome",
  "AcceptanceStatus",
  "AcceptanceVerdict",
  "AssessPairWithCacheInput",
  "AssessPairOutcome",
  "AssessmentCacheKey",
  "AssessmentCacheMissReason",
  "CacheLookupInput",
  "CaseAcceptance",
  "CaseIdentity",
  "CaseState",
  "CaseTransition",
  "CachedAssessment",
  "CachedAssessmentLookup",
  "ContradictionCase",
  "EvidenceChange",
  "EvidenceIdentitySet",
  "OpenCaseInput",
  "OpenCaseOutcome",
  "RecordAssessmentInput",
  "RefreshCaseOutcome",
  "RegistryRefusal",
  "RegistryStack",
  "TransitionCaseInput",
  "TransitionCaseOutcome",
];

/** The barrel that hands the registry to the compiler, read from this file's own location. */
const BARREL = fileURLToPath(new URL("../../core-index.ts", import.meta.url));

/** The one specifier the barrel may take the registry from. */
const REGISTRY_SPECIFIER = '"./core/registry/index.js"';

/**
 * The names the barrel's registry blocks publish, values and types together.
 *
 * Both `export { ... } from` and `export type { ... } from` are read, because the two lists above
 * are pinned as one surface: a name moved from one block to the other is a change to what a caller
 * can write.
 *
 * @param source - The barrel's text.
 * @returns Every published name, sorted, repeats preserved so a doubled name fails.
 */
function publishedRegistryNames(source: string): string[] {
  const pattern = new RegExp(
    `export\\s+(?:type\\s+)?\\{([^}]*)\\}\\s*from\\s*${REGISTRY_SPECIFIER.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}`,
    "gu",
  );
  const names: string[] = [];
  for (const match of source.matchAll(pattern)) {
    for (const written of (match[1] ?? "").split(",")) {
      const name = written.trim();
      if (name !== "") names.push(name);
    }
  }
  return names.sort();
}

it("publishes exactly the pinned names, so a retriever cannot be added quietly", () => {
  expect(Object.keys(registry).sort()).toEqual(PUBLIC_VALUES);
});

it("is republished by the KG barrel, so a consumer never has to name a storage module", async () => {
  const core = await import("../../core-index.js");
  const missing = PUBLIC_VALUES.filter((name) => !(name in core));

  expect(missing).toEqual([]);
});

it("publishes the same pinned surface from the KG barrel, values and types together", async () => {
  const published = publishedRegistryNames(await readFile(BARREL, "utf-8"));

  expect(published).toEqual([...PUBLIC_VALUES, ...PUBLIC_TYPES].sort());
});
