/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/contradiction-reason-single-source.test.ts
 * @description S1: the unconfigured reason has ONE source, and this source scan is its only detector.
 *
 * `CONTRADICTION_ENGINE_UNCONFIGURED` and the literal it replaced carry the SAME value character
 * for character, so NO behavioural test can tell the duplication from the fix: a wire assertion on
 * `"engine-unconfigured"` passes whether the model writes the literal or the imported constant.
 * A source scan is therefore the only load-bearing detector of the second source of truth S1
 * removed, which is why this file is a structural guard rather than a behavioural suite. The
 * behavioural wire pin stays in `compile-contradiction-response.test.ts` and deliberately keeps
 * the literal — importing the constant there would make that pin vacuous.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { CONTRADICTION_ENGINE_UNCONFIGURED } from "../../core/lint/semantic-contradiction.js";

const MODELS_SOURCE = fileURLToPath(new URL("./models.ts", import.meta.url));

describe("the unconfigured reason has one source", () => {
  const source = readFileSync(MODELS_SOURCE, "utf8");

  it("writes the tuple member from the imported constant", () => {
    expect(source).toContain("CONTRADICTION_ENGINE_UNCONFIGURED,");
  });

  it("carries no bare engine-unconfigured string literal", () => {
    // Prose may NAME the wire value in backticks; the duplication S1 removed is the quoted literal.
    expect(source).not.toContain('"engine-unconfigured"');
  });

  it("cannot drift from the value the seam emits", () => {
    expect(CONTRADICTION_ENGINE_UNCONFIGURED).toBe("engine-unconfigured");
  });
});
