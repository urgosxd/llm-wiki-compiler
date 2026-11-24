/**
 * @file test/lint-docs-contract.test.ts
 * @description The health report's scope contract, and the `lint_wiki` description
 * that tells an agent how to read it: the statement names the population it
 * measures, and the description says what an unverified axis reports. Both are
 * read as a caller receives them, never as a document.
 *
 * WHY THIS EXISTS. `HEALTH_SCOPE_STATEMENT` is the contract S10 makes the report
 * state in words, and an agent builds its whole reading of the report from the
 * `lint_wiki` description. The description used to say an unmeasured axis reports
 * "a `reason` and no count", which is not what a caller receives: the emitted
 * entry carries `count: 0` and `population: 0` because the report's type requires
 * numbers there. A reader who took that sentence at its word would treat the `0`
 * as absent and not look for the `state` that says it is not a measurement - the
 * green-that-proves-nothing this campaign exists to end, in prose instead of in a
 * type.
 *
 * WHY THE DESCRIPTION IS READ THROUGH THE PROTOCOL. It is fetched from a real
 * `tools/list` handshake, not from the source file, because only the assembled
 * string is what a caller is told and the description is a concatenation of
 * fragments.
 *
 * WHAT THIS FILE DOES NOT DO: it reads no documentation and asserts no layout,
 * because documentation is consult-only in this repository. Prose drift in a guide
 * is a reader's problem, never a failing check.
 */
import { rm } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { HEALTH_AXIS_IDS, HEALTH_SCOPE_STATEMENT } from "../packages/wiki/src/linter/health.js";
import { buildServer } from "./fixtures/mcp-test-env.js";
import { scratchProjectRoot } from "./fixtures/host-scratch.js";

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

describe("the report's scope statement names its population", () => {
  it("names every page of this wiki, and no second population", () => {
    // The statement a caller is promised: it names the population it measures, and says
    // that population is every page of this wiki rather than naming a second one.
    expect(HEALTH_SCOPE_STATEMENT).toContain("every page of this wiki");
    expect(HEALTH_SCOPE_STATEMENT).not.toContain("query pages");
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
