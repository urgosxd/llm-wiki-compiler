/**
 * @file packages/llmwiki-kg/ts/src/core/extraction-provider-env.test.ts
 * @description The provider environment has ONE home (`./extraction-provider-env.ts`): every suite that
 * needs it imports that module FIRST, and nothing under `src/` installs the seven variables with `=`
 * itself. The exceptions are listed below with the reason each one is not the shared values.
 *
 * ## Why the first position is asserted and not left to a comment
 *
 * `config` resolves `process.env` exactly once, at module load, so a suite whose shared import is not
 * its FIRST import installs the environment too late — silently, by reaching a real provider instead
 * of the recording double. The `vi.hoisted` preamble this module replaced existed for that guarantee,
 * and every copy was annotated with the claim that it had to live in the file "because a helper module
 * is imported too late". That claim was MEASURED false: a side-effect import placed first is
 * evaluated before the modules imported after it. The assertion below replaces the comment, so a file
 * that loses its first position fails here rather than in a provider bill.
 */
import { readFileSync, readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";

/** `src/`, resolved from this file rather than from the working directory. */
const SRC = new URL("../", import.meta.url);

/** The shared module's own file, relative to `src/`. It is the home, never an adopter. */
const SHARED_MODULE = "core/extraction-provider-env.ts";

/** Every module that imports the shared preamble for its side effect, relative to `src/`. */
const ADOPTERS = [
  "core/extraction-chunking.test.ts",
  "core/extraction-failure-counts.test.ts",
  "core/extraction-graph.test.ts",
  "core/extraction-splitting.test.ts",
  "routes/classification-log/prune-http.test.ts",
  "routes/classification-log/prune-retention.test.ts",
  "routes/classification-log/prune-safety.test.ts",
  "routes/classification-log/prune.test.ts",
  "routes/ingest-audit-merge.test.ts",
  "routes/ingest-formation.test.ts",
  "routes/ingest-ontology-e2e.test.ts",
  "routes/ingest-ontology.test.ts",
  "routes/ingest/classification-audit.test.ts",
  "routes/ingest/classification-support-band.test.ts",
  "routes/ingest/classification-wiring.test.ts",
  "routes/ingest/classification.test.ts",
  "routes/ingest/compile-contradiction-assessment.test.ts",
  "routes/ingest/compile-contradiction-response.test.ts",
  "routes/ingest/compile-contradiction-verdict.test.ts",
  "routes/ingest/compile-dry-run.test.ts",
  "routes/ingest/compile-lint-after-graph.test.ts",
  "routes/ingest/compile-ontology-degrade.test.ts",
  "routes/ingest/compile-route.test.ts",
  "routes/ingest/compile-spend-brake.test.ts",
  "routes/ingest/compile-spend-fingerprint.test.ts",
  "routes/ingest/compile-verdict-escape.test.ts",
  "routes/ingest/compile-verdict-refusal-absence.test.ts",
  "routes/ingest/compile-verdict-refusal-passthrough.test.ts",
  "routes/ingest/compile-verdict-refusal-tier.test.ts",
  "routes/ingest/compile-verdict-refusal.test.ts",
  "routes/ingest/contract-mode.test.ts",
  "routes/ingest/convergence.test.ts",
  "routes/ingest/findings-on-transaction.test.ts",
  "routes/ingest/ingest-response-boundary.test.ts",
  "routes/ingest/persist-audit-rows.test.ts",
  "routes/ingest/persist-contract-mode.test.ts",
  "routes/ingest/phase-flip.test.ts",
  "routes/ingest/recompile-verdict-flip.test.ts",
  "routes/ingest/stack-catalog.test.ts",
  "routes/ingest/strict-contract-drops.test.ts",
  "routes/ingest/support-wiring.test.ts",
  "routes/ingest/verdict-disagreement.test.ts",
  "routes/reclassify/reclassify-wiring.test.ts",
  "routes/reclassify/reclassify.test.ts",
  "routes/reclassify/refusal-dedup.test.ts",
];

/**
 * The modules that still install a provider variable themselves, with the reason each one may.
 *
 * All nine ask for something the shared module deliberately does NOT do: `??=` keeps an ambient value
 * instead of overwriting it, and the `AKS_TEST_GATEWAY` switch lets a suite point at a real gateway on
 * purpose. Replacing them with the shared module would normalize their environment, which is the one
 * thing the consolidation is not allowed to do.
 */
const OWN_PREAMBLE: ReadonlyArray<readonly [string, string]> = [
  ["routes/aks-harness.ts", "the `??=` fallback behind the `AKS_TEST_GATEWAY` switch, shared by the aks-* suites"],
  ["routes/ingest-harness.ts", "the same `??=` fallback, shared by the ingest-* suites"],
  ["routes/pages-archive.test.ts", "`??=` behind the same switch: an ambient value must win"],
  ["routes/pages-classification.test.ts", "`??=` behind the same switch: an ambient value must win"],
  ["routes/pages-formatting.test.ts", "`??=` behind the same switch: an ambient value must win"],
  ["routes/pages-gateway.test.ts", "`??=` behind the same switch: an ambient value must win"],
  ["routes/pages-pages.test.ts", "`??=` behind the same switch: an ambient value must win"],
  ["routes/pages-prompts.test.ts", "`??=` behind the same switch: an ambient value must win"],
  ["routes/pages-synthesis.test.ts", "`??=` behind the same switch: an ambient value must win"],
];

/** Assigns the variable. `??=` (a fallback) and `===` (a comparison) are not an install. */
const INSTALLS = /process\.env\[\s*"EXTRACTION_PROVIDER"\s*\]\s*=(?!=)/;

/** A side-effect import of the shared module, which is the only import form that installs it. */
const SHARED_IMPORT = /^import ".*extraction-provider-env\.js";$/;

/** The runner's own import: it resolves no configuration, so it may precede the side effect. */
const VITEST_IMPORT = /^import .* from "vitest";$/;

/** The source of one file under `src/`. */
function source(path: string): string {
  return readFileSync(new URL(path, SRC), "utf8");
}

/** Every `.ts` file under `src/`, relative to it. */
function everySource(directory = ""): string[] {
  const entries = readdirSync(new URL(directory === "" ? "." : directory, SRC), {
    withFileTypes: true,
  });
  return entries.flatMap((entry) => {
    const path = directory === "" ? entry.name : `${directory}/${entry.name}`;
    if (entry.isDirectory()) return everySource(path);
    return entry.isFile() && entry.name.endsWith(".ts") ? [path] : [];
  });
}

describe("the provider environment has one home", () => {
  it("is installed with `=` only by the shared module, and by nothing else", () => {
    // The positive control: the scan can see an install, so a file it does not report is evidence
    // about the file rather than about a pattern that stopped matching.
    expect(source(SHARED_MODULE)).toMatch(INSTALLS);

    const allowed = new Set([SHARED_MODULE, ...OWN_PREAMBLE.map(([path]) => path)]);
    const offenders = everySource()
      .filter((path) => INSTALLS.test(source(path)))
      .filter((path) => !allowed.has(path));

    expect(offenders, "these modules install the provider environment themselves").toEqual([]);
  });

  it("is imported before anything that can read it, in every suite that adopted it", () => {
    const wrong: string[] = [];
    for (const path of ADOPTERS) {
      const lines = source(path).split("\n");
      const shared = lines.findIndex((line) => SHARED_IMPORT.test(line));
      // The runner's own import is the one exemption: it reads no configuration, so it may precede
      // the side effect. Everything else must come after it.
      const reaching = lines.findIndex((line) => /^import\b/.test(line) && !VITEST_IMPORT.test(line));
      if (shared === -1 || reaching === -1 || shared > reaching) {
        wrong.push(`${path}: shared=${shared} first-reaching=${reaching}`);
      }
    }

    // Every adopter names an existing file: a stale list would otherwise pass over nothing.
    expect(ADOPTERS.every((path) => source(path).length > 0)).toBe(true);
    expect(wrong, "the shared import must precede every import that reads the environment").toEqual(
      [],
    );
  });
});
