/**
 * @file test/kg-mcp-e2e/kg-lint-probe.test.ts
 * @description `lint_kg` driven over the real spawned MCP surface, against the real graph.
 *
 * The probe's shared seed is deliberately CONNECTED: every entity `seedProbeStacks` writes is the
 * source or the target of an ACCEPTED edge, which is the one state the orphan rule is silent
 * about. A lint case over that seed therefore reports nothing about A5 and proves nothing at all —
 * which is why this file writes the row the seed does not: one entity no edge names, written
 * through the seed's own `insertEntity`.
 *
 * ## Why the deterministic arm only
 *
 * The contradiction rules are the lint's other half, and reaching them costs a semantic-engine
 * call per ingest (`packages/llmwiki-kg/ts/src/routes/ingest/flow-surface.ts:200-210`). This file
 * does not buy that: it pins the rule whose answer is decided by stored rows alone, so the case
 * stays offline, repeatable and free.
 *
 * ## Why "zero provider calls" is measured instead of assumed
 *
 * `lint_kg` composes its findings from the database, so the counting proxy standing in front of
 * the API must see no request for the call, and the child runs with `AKS_API_KEY=""`. Both are
 * asserted, which is what makes "this probe needs no credentials" a fact about the run rather
 * than a claim in a comment.
 *
 * ## Why the subject is checked on BOTH sides
 *
 * An assertion that only looks for the orphan would pass over a report that flagged every entity,
 * so the case also pins that the entities an accepted edge DOES name are absent from the findings.
 * The two halves together say the rule decided, not that the list was long.
 */

import { describe, expect, it } from "vitest";

import { textOf } from "./kg-mcp-child.js";
import { insertEntity } from "./probe-database.js";
import { useProbe } from "./probe-lifecycle.js";

/** A tool call crosses four processes; 30 s would be a flake waiting to happen. */
const TEST_TIMEOUT_MS = 40_000;

/**
 * The orphan rule's stable id, quoted from
 * `packages/llmwiki-kg/ts/src/core/lint/orphan-entity.ts` (`KG_ORPHAN_ENTITY_RULE`): the finding
 * for an entity of this Stack that NO live relationship row names on either side. It is the
 * no-edge arm; the all-edges-rejected arm is `kg.orphan-entity-rejected-only` and is not seeded
 * here.
 */
const ORPHAN_RULE = "kg.orphan-entity";

/** The entity this file writes and no edge names, so it is the rule's only subject. */
const ORPHAN_NAME = "Alpha Beacon";

/** The alpha Stack's entities the shared seed connects with an ACCEPTED edge. */
const CONNECTED_NAMES = ["Alpha Gateway", "Alpha Ledger"];

/** One finding of the report, narrowed to the fields these cases read. */
interface Finding {
  readonly rule: string;
  readonly subject: string;
  readonly severity: string;
}

/** The probe, or a skip naming the capability that is missing. */
const requireProbe = useProbe("kg-lint-probe");

describe("lint_kg over the real stdio child", () => {
  it("reports the entity no accepted edge names, and stays silent about the connected ones", async (ctx) => {
    const { mcp, seed, sql, requests } = requireProbe(ctx);
    // The row the shared seed deliberately does not write: no edge names it, on either side.
    await insertEntity(sql, seed.alpha.id, ORPHAN_NAME, "System", 0.5, null, false);
    const requestsBefore = requests().length;
    const result = await mcp.call("lint_kg", { stackId: seed.alpha.id });
    expect(result.isError ?? false).toBe(false);
    const { findings } = JSON.parse(textOf(result)) as { findings: Finding[] };
    const orphans = findings.filter((finding) => finding.rule === ORPHAN_RULE);
    expect(orphans.map((finding) => finding.subject), JSON.stringify(findings)).toEqual([ORPHAN_NAME]);
    expect(orphans[0]?.severity).toBe("info");
    const subjects = findings.map((finding) => finding.subject);
    expect(CONNECTED_NAMES.filter((name) => subjects.includes(name))).toEqual([]);
    expect(requests().slice(requestsBefore), "lint_kg must not reach the API").toHaveLength(0);
  }, TEST_TIMEOUT_MS);
});
