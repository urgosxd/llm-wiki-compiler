/**
 * @file packages/llmwiki-kg/ts/src/core/lint/ingest-compile-corpus.e2e.ts
 * @description The OPT-IN vendor lane of the acceptance corpus: the same two arms the default lane
 * runs on a scripted client, asked of the REAL vendor model, three times each.
 *
 * ## Why a remote answer cannot be a gate (quoted, because it is the rule this file obeys)
 *
 * `AGENTS.md:159-164`: "**CI must never be given `TYPESAFE_API_KEY`.** A CI run holding a real
 * credential would pay the vendor on every push and make the suite non-deterministic — an assertion
 * whose result depends on a remote model's answer today cannot be a gate — which is exactly what the
 * 'no external services' rule above protects."
 *
 * So nothing below is an expectation about what the model says. The HIGH half is a FLOOR over
 * `ATTEMPTS` runs — "at least one of three judges this pair grave" — and every observed value is
 * PRINTED rather than pinned. It can only run through `pnpm test:engine-e2e`, whose preflight refuses
 * with exit `2` when the credential is absent, and whose config collects `*.e2e.ts` alone.
 *
 * ## Structural assertions only — the precedent, quoted
 *
 * `engine-graph-live.e2e.ts:30-36`: "No observed vendor value becomes an expectation: no model id, no
 * classification label, no severity band, no sufficiency, no confidence, no token count. […] What is
 * pinned instead is `kind` discriminants, pass kinds, counts and the RELATIONSHIPS between counts."
 * The same rule binds here: this file asserts `status === "evaluated"`, that the engine was asked, and
 * that the SET of tiers is inside the closed vocabulary. It never asserts which tier came back.
 *
 * ## The corpus is the default lane's, and it lives in the NAMES
 *
 * `semantic-contradiction.ts:125-129` hands the model only `"<fromName>" <TYPE> "<toName>"`, so the
 * prose cannot carry the incompatibility. Both arms below are one subject, one type, two objects; the
 * contradictory arm's objects are each other's negation (`redis-obligatorio` /
 * `redis-no-obligatorio`), and the compatible arm's are two caches a service can require at once. A
 * real document body is inserted because the rows' `source_kind` and the fixture's foreign keys
 * expect one, and because extraction would need one on a live run; the CLAIM never travels in it.
 *
 * ## The call budget, stated as arithmetic
 *
 * One assessment asks the vendor once per candidate pair. Each arm forms ONE pair (two objects in
 * different classes, so the node pass adds none), so one run costs ONE call, and the whole file costs
 * `2 arms × ATTEMPTS = 6` calls. `vitest.engine-e2e.config.ts` already guarantees `maxWorkers: 1`, so
 * those six are sequential and none overlaps another's container work.
 */
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import { createTransactionRunner } from "../../db.js";
import { freshDatabaseUrl } from "../../schema-open-classification-harness.js";
import { kgAxisStack } from "../../testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../../testing/kg-axis-suite.js";
import { withClient } from "../../testing/per-run-database.js";
import { assessCommittedGraphChange } from "./committed-graph-assessment.js";
import { contradictionRuntime } from "./contradiction-runtime.js";

/** How many times each arm is asked: a FLOOR, because one model answer is a coin toss. */
const ATTEMPTS = 3;

/** The closed tier vocabulary every observed value must fall inside. */
const THREATS: ReadonlySet<string> = new Set(["HIGH", "MEDIUM", "LOW"]);

/**
 * Count the decisions the engine actually makes, so "no finding" can be told apart from "never asked".
 *
 * The suite's whole claim is that the REAL engine was consulted about a pair this file seeded; a report
 * with no findings is only evidence of a judgement if a request was made. The wrapper forwards to the
 * real client and answers nothing of its own, exactly as `engine-graph-live.e2e.ts` does.
 *
 * @returns The runtime to hand the assessment, and a reader for its decision count.
 */
function countingRuntime(): {
  readonly runtime: NonNullable<ReturnType<typeof contradictionRuntime>>;
  readonly decisions: () => number;
} {
  const real = contradictionRuntime();
  if (real === undefined) {
    throw new Error(
      "the contradiction runtime is unconfigured: TypeSafe System One (JEV) decision calls need " +
        "TYPESAFE_API_KEY and LLMWIKI_CONTRADICTION_ENGINE=1 in this shell",
    );
  }
  let decisions = 0;
  return {
    runtime: {
      ...real,
      client: {
        decide: async (request) => {
          decisions += 1;
          return real.client.decide(request);
        },
      },
    },
    decisions: () => decisions,
  };
}

/** The predicate both arms assert with. */
const TYPE = "REQUIERE";

/** The compatible arm: two caches one service can require together. */
const COMPATIBLE = { subject: "servicio-checkout", objects: ["caché-de-sesión", "caché-de-carrito"] } as const;

/** The contradictory arm: an obligation and its own negation, of one subject. */
const CONTRADICTORY = { subject: "servicio-pagos", objects: ["redis-obligatorio", "redis-no-obligatorio"] } as const;

/** The two arms, so one loop drives both. */
const ARMS = [COMPATIBLE, CONTRADICTORY] as const;

/**
 * Seed one arm's graph: one subject, two objects in DISTINCT classes, two accepted edges.
 *
 * @param fixture - The Stack this arm owns.
 * @param arm - Which corpus to store.
 * @returns The folded name→row-id map the change set carries.
 */
async function seed(fixture: KgAxisFixture, arm: (typeof ARMS)[number]): Promise<Map<string, string>> {
  await fixture.document();
  // THE DECLARATION THIS LANE DOES **NOT** VIOLATE, and the reason is the whole point of the two
  // instruments: the ingest lane's Stack declares `minCount: 3` so its graph MISSES a requirement and
  // the SHACL shapes adapter reports a deterministic HIGH — a fact about a declaration. This lane has
  // to measure the ENGINE and nothing else, so its bound is the one its own seeded graph satisfies (two
  // accepted edges). Conflating the two would make a green here say "the shape is violated" while
  // reading as "the engine judged it grave".
  await fixture.ontology({
    entityTypes: ["servicio", "componente", "insumo"],
    relationshipTypes: ["REQUIERE"],
    requirements: [{ entityType: "servicio", relationshipType: "REQUIERE", minCount: 2 }],
  });
  const [first, second] = arm.objects;
  const ids = await fixture.entities([
    { name: arm.subject, type: "servicio" },
    { name: first, type: "componente" },
    { name: second, type: "insumo" },
  ]);
  // A triple is `[type, from index, to index]` into the ids just stored, in that order — the
  // subject is row 0, so both edges leave it toward rows 1 and 2.
  await fixture.relationships(ids, [
    [TYPE, 0, 1],
    [TYPE, 0, 2],
  ]);
  const names = [arm.subject, first, second];
  return new Map(names.map((name, index) => [name, ids[index] as string]));
}

/**
 * Ask the REAL vendor about one arm, once.
 *
 * @param fixture - The Stack, and the connection the assessment reads through.
 * @param entityIds - The change set the compile is said to have produced.
 * @returns The tier set the judgement produced, and how many findings it carried.
 */
async function assessArm(
  fixture: KgAxisFixture,
  entityIds: Map<string, string>,
): Promise<{ tiers: readonly string[]; findings: number; status: string; decisions: number }> {
  const counted = countingRuntime();
  const report = await assessCommittedGraphChange({
    stackId: fixture.stackId,
    change: { entityIds, writtenRelationships: 2 },
    databaseUrl: "postgres://never-dialled-this-file-uses-the-fixture-runner",
    runtime: counted.runtime,
    run: createTransactionRunner(fixture.db),
  });
  if (report === undefined) throw new Error("the seam measured nothing: is the engine configured?");
  if (report.status !== "evaluated") throw new Error(`the assessment did not evaluate: ${report.reason}`);
  return {
    status: report.status,
    findings: report.findings.length,
    decisions: counted.decisions(),
    tiers: [...new Set(report.findings.map((finding) => finding.threat))],
  };
}

describe("the acceptance corpus against the REAL vendor (opt-in, billed)", () => {
  it("the contradictory arm is judged grave at least once in three, and never outside the union", async () => {
    await withClient(freshDatabaseUrl(), async (client: Sql) => {
      const fixture = await kgAxisStack(client, "corpus-contradictory");
      const entityIds = await seed(fixture, CONTRADICTORY);
      const observed: Array<{ tiers: readonly string[]; findings: number; decisions: number }> = [];
      for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
        const result = await assessArm(fixture, entityIds);
        observed.push(result);
        // PRINTED, never pinned: a remote model's tier is an observation, not an expectation.
        process.stderr.write(`[corpus] contradictory attempt ${String(attempt)}: ${JSON.stringify(result)}\n`);
        // STRUCTURAL, on every attempt: the pair this file seeded WAS put to the engine. Without this
        // line a report with no findings could equally mean retrieval found no candidate.
        expect(result.decisions, "the engine was never asked about the seeded pair").toBeGreaterThanOrEqual(1);
        // STRUCTURAL, on every attempt: the vocabulary is closed whatever the model answered.
        expect(result.tiers.every((tier) => THREATS.has(tier))).toBe(true);
      }
      // THE FLOOR: one grave judgement across three attempts. Never `expect(tier).toBe("HIGH")`.
      expect(observed.some((result) => result.tiers.includes("HIGH"))).toBe(true);
    });
  }, 240_000);

  it("the compatible arm answers inside the union, and its contradiction floor is not required", async () => {
    await withClient(freshDatabaseUrl(), async (client: Sql) => {
      const fixture = await kgAxisStack(client, "corpus-compatible");
      const entityIds = await seed(fixture, COMPATIBLE);
      for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
        const result = await assessArm(fixture, entityIds);
        process.stderr.write(`[corpus] compatible attempt ${String(attempt)}: ${JSON.stringify(result)}\n`);
        // The pair WAS asked about, so this arm's silence is a judgement and not a retrieval miss.
        expect(result.decisions, "the engine was never asked about the seeded pair").toBeGreaterThanOrEqual(1);
        // No floor either way: a compatible corpus that a model judges grave is an observation about
        // the model, and pinning it would be the coin toss the header quotes against.
        expect(result.tiers.every((tier) => THREATS.has(tier))).toBe(true);
      }
    });
  }, 240_000);
});
