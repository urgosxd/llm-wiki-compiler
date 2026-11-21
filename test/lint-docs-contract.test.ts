/**
 * @file test/lint-docs-contract.test.ts
 * @description The documentation contract of the health report (S10, T10 of
 * `odd/tasks/wiki-health-lint.md`): the sentence the report carries and the guide that
 * explains it say the same thing, the guide still names the defect it cannot fix, and it
 * describes a `no-verificado` entry as the entry actually is.
 *
 * WHY DOC DRIFT NEEDS A PIN AT ALL. `HEALTH_SCOPE_STATEMENT` is the contract S10 makes
 * the report state in words, and `docs/guides/sdk.mdx` quotes it so a reader can find it
 * without running anything. Nothing tied the two together: the guide could be edited, or
 * the sentence reworded in the source, and both would stay green while disagreeing about
 * which population every number describes. This file is that tie.
 *
 * WHY THE ZERO-FIGURES CASE EXISTS. The guide used to say an unmeasured axis reports "a
 * `reason` and no count", which is not what a caller receives: the emitted entry carries
 * `count: 0` and `population: 0` because the report's type requires numbers there. A
 * reader who took the old sentence at its word would treat the `0` as absent and not look
 * for the `state` that says it is not a measurement - the green-that-proves-nothing this
 * campaign exists to end, in prose instead of in a type.
 *
 * WHAT THIS FILE DOES NOT DO: it asserts presence, never exact layout, so the guide can be
 * reorganised freely. And it pins nothing it cannot see - the `lint_wiki` tool description
 * lives in a file outside this round's edit surfaces, so it is reported rather than pinned.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HEALTH_SCOPE_STATEMENT } from "../packages/wiki/src/linter/health.js";

/** The shipped guide that documents the `health` block, read once for every case. */
const GUIDE = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "docs", "guides", "sdk.mdx"),
  "utf8",
);

describe("the guide quotes the report's scope contract", () => {
  it("carries HEALTH_SCOPE_STATEMENT verbatim, character for character", () => {
    // Verbatim, so a paraphrase in the guide cannot weaken a sentence the report promises.
    expect(GUIDE).toContain(HEALTH_SCOPE_STATEMENT);
    // Non-vacuous: the sentence it must carry is the one naming both populations.
    expect(HEALTH_SCOPE_STATEMENT).toContain("concept pages only");
    expect(HEALTH_SCOPE_STATEMENT).toContain("query pages are not counted");
  });
});

describe("the guide still names the defect it does not fix", () => {
  it("keeps lintByTier documented as a report no MCP tool surfaces", () => {
    // The method is documented, so a reader learns the tiered report exists.
    expect(GUIDE).toContain("wiki.lintByTier()");
    // And learns in the same place that no agent can read it (S14, the standing defect).
    expect(GUIDE).toContain("no MCP tool surfaces this report");
    expect(GUIDE).toContain("lint_wiki");
  });
});

describe("the guide says what an unmeasured entry's figures are", () => {
  it("describes the zero figures beside the state, not an entry carrying no count", () => {
    // The claim that was false: the entry carries `count: 0` and `population: 0`.
    expect(GUIDE).not.toContain("and no count");
    // What is true: the figures are zero, and the `state` with its `reason` says so.
    expect(GUIDE).toContain("come back as `0`");
    expect(GUIDE).toContain("says they are not a measurement");
  });
});
