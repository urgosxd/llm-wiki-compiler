/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-wiki-path-configured.test.ts
 * @description S5: the wiki's kg read reports no contradiction and no HIGH EVEN WHEN the engine is
 * configured and the stored graph holds a collision the engine would otherwise report.
 *
 * ## Why the sibling suite is not enough on its own
 *
 * `contradiction-wiki-path.test.ts` reads with the engine UNCONFIGURED, and an unconfigured engine
 * answers `[]` wherever it is called. So that case would pass identically if the rule had been
 * registered inside `lintKgStack`: it observes silence, and silence is what a registered-but-
 * unconfigured rule produces. A case that cannot distinguish those two worlds is not evidence
 * about the boundary it claims to measure.
 *
 * This file removes the blindness from both sides, and proves it does:
 *
 * 1. the POSITIVE CONTROL drives the engine over the very graph and change set stored below and
 *    asserts it reports a `HIGH` contradiction — so the fixture demonstrably contains something to
 *    report, and silence about it is a fact about the linter rather than about the data;
 * 2. the BOUNDARY case configures the engine in the process environment, records every `fetch` the
 *    process makes, and asserts the wiki's own read issues NONE and reports neither a contradiction
 *    finding nor a `HIGH`.
 *
 * ## Why an environment seam and a recorded `fetch`, not a scripted client
 *
 * There IS no seam that injects a client into `lintKgStack` — that absence is the property under
 * test. The only seam a hypothetical wiring could use is the one production uses:
 * `contradictionRuntime()` reading `process.env` and building a real HTTP client. So the case sets
 * that environment and takes over the global `fetch` the real client would call. The recorder
 * answers a well-formed contradiction instead of throwing, so a wired rule would complete and fail
 * the ASSERTION that names the defect rather than an exception the engine converts into an
 * operational failure.
 */
import { threatOf } from "@repo/foundation";
import { describe, expect, it, vi } from "vitest";

import { contradictionAnswer } from "../contradiction/contradiction-test-fixtures.js";
import { parseContradictionEngineConfig } from "../contradiction/engine-config.js";
import type { GraphChange } from "../contradiction/types.js";
import { scriptedJevClient } from "../jev/doubles.js";
import type { TransactionRunner } from "../../db.js";
import type { KgAxisFixture } from "../../testing/kg-axis-suite.js";
import { idOf, withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import { readFindingsOnTransaction } from "./findings-on-transaction.js";
import type { KgIdentifiedFinding } from "./findings.js";
import { assessCommittedContradictions, KG_SEMANTIC_CONTRADICTION_RULE } from "./semantic-contradiction.js";

/** The relationship type the subject asserts twice, about two different objects. */
const TYPE = "MENTIONS";

/** The model id the scripted runtime carries; no case resolves it to anything. */
const MODEL = "jev-test";

/** The environment a deployment that switched the engine ON would carry, credential included. */
const CONFIGURED_ENV: Readonly<Record<string, string>> = {
  LLMWIKI_CONTRADICTION_ENGINE: "1",
  LLMWIKI_CONTRADICTION_EXCLUSIVE_PREDICATES: TYPE,
  TYPESAFE_API_KEY: "test-key-not-a-credential",
};

/**
 * Store the collision shape: one subject asserting one predicate of two different objects.
 *
 * @param slug - Names the fixture Stack.
 * @param body - The case: the fixture and the entity ids it stored.
 * @returns Whatever `body` answers.
 */
async function withCollidingStack<T>(
  slug: string,
  body: (fixture: KgAxisFixture, ids: ReadonlyMap<string, string>) => Promise<T>,
): Promise<T> {
  return await withKgAxisFixture(slug, async (fixture) => {
    await fixture.ontology({ entityTypes: ["PERSON"], relationshipTypes: [TYPE] });
    const ids = await fixture.namedEntities([
      { name: "ada", type: "PERSON" },
      { name: "grace", type: "PERSON" },
      { name: "alan", type: "PERSON" },
    ]);
    await fixture.relationships([idOf(ids, "ada"), idOf(ids, "grace"), idOf(ids, "alan")], [
      [TYPE, 0, 1],
      [TYPE, 0, 2],
    ]);
    return await body(fixture, ids);
  });
}

/**
 * The change set that makes those rows the neighbourhood: every stored entity is touched.
 *
 * @param stackId - The Stack the edges belong to.
 * @param ids - The entity ids the fixture stored.
 * @returns The change set the engine evaluates.
 */
function changeOf(stackId: string, ids: ReadonlyMap<string, string>): GraphChange {
  return { stackId, touchedEntityIds: [...ids.values()], writtenRelationships: 2 };
}

/**
 * Configure the engine in the process environment, as a deployment that pays for it would.
 *
 * @returns A function that puts every variable back where it was.
 */
function configureEngine(): () => void {
  const names = Object.keys(CONFIGURED_ENV);
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  for (const [name, value] of Object.entries(CONFIGURED_ENV)) process.env[name] = value;
  return () => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

/**
 * A `fetch` that records every URL it is called with and answers the most severe contradiction.
 *
 * The record IS the assertion: a read that never reaches the vendor records nothing. Answering
 * instead of throwing keeps a hypothetical wiring's failure at the assertion naming it, rather
 * than at an exception the engine would convert into an operational failure.
 *
 * @param urls - The list the recorder appends to.
 * @returns The replacement `fetch`.
 */
function vendorRecorder(urls: string[]): (input: string | URL | Request) => Promise<Response> {
  return async (input) => {
    urls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    return new Response(JSON.stringify(contradictionAnswer()), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}

/**
 * Judge the fixture's committed graph on the path PRODUCTION takes, and keep the edge findings.
 *
 * @param fixture - The fixture Stack, and the database the production runner opens on.
 * @param ids - The entity ids the fixture stored.
 * @param client - The scripted transport every candidate's request is answered from.
 * @returns One finding per contradiction the severity gate kept, the node passes excluded.
 */
async function judgedOnCommittedPath(
  fixture: KgAxisFixture,
  ids: ReadonlyMap<string, string>,
  client: ReturnType<typeof scriptedJevClient>,
): Promise<readonly KgIdentifiedFinding[]> {
  const run: TransactionRunner = (work) => fixture.db.transaction(work);
  const assessment = await assessCommittedContradictions(changeOf(fixture.stackId, ids), {
    runtime: { client, model: MODEL, config: parseContradictionEngineConfig(CONFIGURED_ENV) },
    run,
  });
  if (assessment.kind !== "assessed") throw new Error(`not assessed: ${assessment.reason}`);
  return assessment.findings.filter(
    (finding) => finding.rule === KG_SEMANTIC_CONTRADICTION_RULE,
  );
}

describe("S5 — the wiki's read stays silent even when the engine is configured", () => {
  it("reports a HIGH contradiction when the ingest path is driven over this graph", async () => {
    // Every touched entity is a candidate for the node passes too, so the transport carries more
    // answers than the one edge pair needs and the assertion is narrowed to the relationship rule.
    const client = scriptedJevClient(Array.from({ length: 12 }, () => contradictionAnswer()));
    const findings = await withCollidingStack("wiki-configured-engine", async (fixture, ids) =>
      await judgedOnCommittedPath(fixture, ids, client),
    );

    expect(findings).toHaveLength(1);
    expect(findings[0]?.threat).toBe("HIGH");
  });

  it("issues no vendor request and reports no contradiction through the wiki's own read", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", vendorRecorder(urls));
    const restore = configureEngine();
    try {
      const findings = await withCollidingStack("wiki-configured-read", async (fixture) =>
        await readFindingsOnTransaction(fixture.db, fixture.stackId),
      );

      expect(urls).toEqual([]);
      expect(findings.map((finding) => finding.rule)).not.toContain(KG_SEMANTIC_CONTRADICTION_RULE);
      // The missing acyclicity declaration fires on this Stack at `MEDIUM`, so the blocking class
      // stays empty here: no vendor verdict, and no HIGH (`rule-catalog.ts`).
      const blocked = findings.filter((finding) => threatOf(finding) === "HIGH").length;
      expect(blocked).toBe(0);
    } finally {
      restore();
      vi.unstubAllGlobals();
    }
  });
});
