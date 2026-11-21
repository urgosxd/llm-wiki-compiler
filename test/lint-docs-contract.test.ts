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
 * WHY THE TOOL DESCRIPTION IS PINNED TOO. The `lint_wiki` description made the same
 * false claim the guide did - that an unmeasured axis answers "instead of reporting a
 * zero", so "an absent figure" means unverified - and it is the text an agent builds its
 * reading of the report from. It is read here through a real `tools/list` handshake, not
 * from the source file, because only the assembled string is what a caller is told and
 * the description is a concatenation of fragments.
 *
 * WHAT THIS FILE DOES NOT DO: it asserts presence, never exact layout, so the guide can be
 * reorganised freely.
 */
import { rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { HEALTH_AXIS_IDS, HEALTH_SCOPE_STATEMENT } from "../packages/wiki/src/linter/health.js";
import { buildServer } from "./fixtures/mcp-test-env.js";
import { scratchProjectRoot } from "./fixtures/host-scratch.js";

/** The shipped guide that documents the `health` block, read once for every case. */
const GUIDE = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "docs", "guides", "sdk.mdx"),
  "utf8",
);

/**
 * How many axes the description says the report carries, as the WORD it must spell.
 *
 * Indexed by `HEALTH_AXIS_IDS.length`, so the count in the prose is computed from the union that
 * defines it instead of being retyped: the description told every agent the report carried "five
 * axes" long after it carried eight, and nothing recomputed the number. An axis added to the
 * union without the description updated now fails the assertion below.
 */
const AXIS_COUNT_WORDS = [
  "zero", "one", "two", "three", "four", "five", "six", "seven",
  "eight", "nine", "ten", "eleven", "twelve",
] as const;

describe("the guide quotes the report's scope contract", () => {
  it("carries HEALTH_SCOPE_STATEMENT verbatim, character for character", () => {
    // Verbatim, so a paraphrase in the guide cannot weaken a sentence the report promises.
    expect(GUIDE).toContain(HEALTH_SCOPE_STATEMENT);
    // Non-vacuous: the sentence it must carry names the population it measures, and says
    // that population is every page of this wiki rather than naming a second one.
    expect(HEALTH_SCOPE_STATEMENT).toContain("every page of this wiki");
    expect(HEALTH_SCOPE_STATEMENT).not.toContain("query pages");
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

/**
 * The `lint_wiki` description as a client receives it, from a real `tools/list`.
 *
 * The tool is looked up by the name production registers, and every tool's text comes back
 * assembled: a fragment left in the source is not what an agent reads.
 *
 * @returns The advertised description of `lint_wiki`.
 */
async function lintWikiDescription(): Promise<string> {
  const root = await scratchProjectRoot("lint-docs-contract-");
  const server = buildServer(root);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "lint-docs-contract", version: "0" });
  await client.connect(clientTransport);
  try {
    const listed = await client.listTools();
    const tool = listed.tools.find((candidate) => candidate.name === "lint_wiki");
    expect(tool, "lint_wiki must be advertised").toBeDefined();
    return tool?.description ?? "";
  } finally {
    await client.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
}

describe("the lint_wiki description says what an unverified axis reports", () => {
  it("states the zero figures and the state that qualifies them, not an omitted figure", async () => {
    const description = await lintWikiDescription();
    // Non-vacuous: this is the tool whose report carries the health block.
    expect(description).toContain("no-verificado");
    // The claims that were false: an unmeasured entry carries `count: 0`/`population: 0`.
    expect(description).not.toContain("instead of reporting a zero");
    expect(description).not.toContain("absent figure");
    expect(description).not.toContain("no count");
    // What is true: the figures are zero, and the state beside the reason qualifies them.
    expect(description).toContain("`count` and `population` are `0`");
    expect(description).toContain("must not be read as a measurement");
    expect(description).toContain("no `populationLabel` is issued");
  });
});

describe("the lint_wiki description counts the axes the report actually carries", () => {
  it("spells the count from the axis union and names the three maintenance axes", async () => {
    const description = await lintWikiDescription();
    // Derived, not retyped: an axis added to the union without the description updated fails
    // here. The text said "five axes" while the report carried eight - a count in prose that
    // nothing recomputed, which is exactly the drift this assertion ends.
    expect(description).toContain(`${AXIS_COUNT_WORDS[HEALTH_AXIS_IDS.length]} axes`);
    // The stale claim itself, asserted absent so the old wording cannot come back silently.
    expect(description).not.toContain("five axes");
    // And the axes the count grew by are NAMED, so a count alone cannot be right by accident.
    expect(description).toContain("orphan concepts");
    expect(description).toContain("missing links");
    expect(description).toContain("duplicate titles");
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
