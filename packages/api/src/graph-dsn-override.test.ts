/**
 * @file packages/api/src/graph-dsn-override.test.ts
 * @description The S2 matrix measured on the DSN `activation.ts` HANDS the graph
 * dimension — the per-dimension override — rather than on the pooled handle.
 *
 * ## Why this surface is its own test
 *
 * `graph-dsn-parity.test.ts` measures two pools: the process-wide read pool and the
 * handle `createDimensionsDatabase` builds. Neither is the value a graph WRITE actually
 * commits with. The dimension layer hands `createKgDimension` an override
 * (`activation.ts:387`), and every write goes through
 * `options.databaseUrl ?? kgConfig.DATABASE_URL` (`kg/index.ts:514`, `:597`, `:815`,
 * `kg/reader.ts:106`, `ontology-store.ts:49`) — so a change that fixed the handle and
 * left the override alone would keep the split while the pool rows above still agreed.
 * T2 named that hole; no test covered it until this one.
 *
 * ## Why the factory is mocked, and what that proves
 *
 * `createKgDimension` is replaced so the OPTIONS it is handed can be inspected: the
 * override is an argument, not a connection, so nothing here opens one. The mock names
 * the same module `activation.ts:64` imports (`./kg/index.js`), by the path that
 * resolves to it from here (`../../wiki/src/dimensions/kg/index.js`), which is what lets
 * vitest intercept that import. The first assertion of every case is that the factory
 * WAS called — a mock that silently failed to bite would otherwise leave the suite green
 * over a module it never touched.
 *
 * ## Why it lives in the joiner zone
 *
 * It reaches both dimensions on purpose (a wiki-layer function and the kg factory), which
 * is exactly what `packages/api/` is for: `API_ZONE` has no boundary prohibition
 * (`eslint.config.mjs:304-312`). Under `test/` the same reaches would be reported, and a
 * relative alias used to dodge the gate would be a second path to the same module.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DatabaseHandle } from "@repo/foundation";
import type { Dimension } from "../../wiki/src/dimensions/types.js";
import {
  AKS_VAR,
  DATABASE_VAR,
  factsFromDsn,
  useGraphDsnEnvGuard,
  type Facts,
} from "./graph-dsn-harness.js";

/** Options `createKgDimension` is called with; read from its own signature, not re-typed. */
type KgDimensionOptions = Parameters<
  typeof import("../../wiki/src/dimensions/kg/index.js").createKgDimension
>[0];

/** The options every mocked call captured, in call order. */
const { captured } = vi.hoisted(() => ({ captured: [] as KgDimensionOptions[] }));

/**
 * The kg factory as `activation.ts` imports it, replaced so its ARGUMENT is observable.
 *
 * The production module is not loaded at all: this test is about what the dimension
 * layer decides, and loading the real factory would drag provider SDKs in for nothing.
 */
vi.mock("../../wiki/src/dimensions/kg/index.js", () => ({
  createKgDimension: (options: KgDimensionOptions): Dimension => {
    captured.push(options);
    // The dimension is never used: the caller builds it and this test reads the
    // argument it was built with. A cast is cheaper and more honest than a fake
    // dimension whose methods no assertion would reach.
    return {} as unknown as Dimension;
  },
}));

/** The Stack every case binds to; ids are opaque here. */
const STACK_ID = "0f000000-0000-4000-8000-000000000001";

/** `LLMWIKI_DIMENSIONS` narrowed to the graph dimension alone. */
const KG_ONLY = "kg";

/** Only `AKS_DATABASE_URL` set: a private-range host, so nothing here is real. */
const AKS_ONLY_DSN = "postgresql://u:p@10.0.0.9:5435/override_aks";

/** Only `DATABASE_URL` set: a DIFFERENT database from {@link AKS_ONLY_DSN}. */
const DATABASE_ONLY_DSN = "postgresql://u:p@10.0.0.10:5436/override_database";

/** S2 row 1's expected connection. */
const AKS_ONLY_FACTS: Facts = { host: "10.0.0.9", port: "5435", database: "override_aks" };

/** S2 rows 2 and 3's expected connection. */
const DATABASE_ONLY_FACTS: Facts = {
  host: "10.0.0.10",
  port: "5436",
  database: "override_database",
};

/** What the vendored default names, which is what "neither" must resolve to. */
const VENDORED_DEFAULT_FACTS: Facts = { host: "localhost", port: "5432", database: "aks" };

/** The override handed to the graph dimension on the LAST resolved call, as facts. */
function overrideFacts(): Facts {
  const options = captured.at(-1);
  if (options === undefined) throw new Error("createKgDimension was never called");
  if (options.databaseUrl === undefined) {
    throw new Error("the dimension layer handed no databaseUrl override");
  }
  return factsFromDsn(options.databaseUrl);
}

/** Resolve the graph dimension alone, so no wiki handle and no Stack name are needed. */
async function resolveKgDimension(): Promise<void> {
  const { resolveDimensions } = await import("../../wiki/src/dimensions/activation.js");
  resolveDimensions({
    root: ".",
    // The case's own environment, plus the switch and the Stack. Spread from the
    // process because that is where each case states which DSN names are present.
    env: { ...process.env, LLMWIKI_DIMENSIONS: KG_ONLY, AKS_STACK_ID: STACK_ID },
    // Never touched: `only` keeps the wiki dimension out, and the kg factory is mocked.
    db: {} as unknown as DatabaseHandle,
    only: ["kg"],
  });
}

/**
 * The environment each case states, restored afterwards; see the harness.
 *
 * One guard for both probes in this directory: the seeding it removes belongs to the run,
 * and a second copy of this block is the drift the harness exists to prevent.
 */
useGraphDsnEnvGuard();

/** The mock's capture must not carry across cases; the guard resets everything else. */
beforeEach(() => {
  captured.length = 0;
});

/**
 * S2's four rows, each stating the DSN names it means, so the body exists ONCE.
 *
 * `it.each` rather than four `it`s: the rows differ only in their fixture, and four copies
 * of one body is a finding the health gate reports as duplication.
 */
const MATRIX_ROWS: readonly (readonly [string, NodeJS.ProcessEnv, Facts])[] = [
  ["only AKS_DATABASE_URL set", { [AKS_VAR]: AKS_ONLY_DSN }, AKS_ONLY_FACTS],
  ["only DATABASE_URL set", { [DATABASE_VAR]: DATABASE_ONLY_DSN }, DATABASE_ONLY_FACTS],
  [
    "both set at different databases",
    { [AKS_VAR]: AKS_ONLY_DSN, [DATABASE_VAR]: DATABASE_ONLY_DSN },
    DATABASE_ONLY_FACTS,
  ],
  ["neither set, so the vendored default and not the memoised config", {}, VENDORED_DEFAULT_FACTS],
];

describe("S2 — the DSN the dimension layer hands the graph writes through", () => {
  it.each(MATRIX_ROWS)("%s: the override names that database", async (_label, row, expected) => {
    for (const [name, value] of Object.entries(row)) process.env[name] = value;

    await resolveKgDimension();

    expect(captured.length).toBe(1);
    expect(overrideFacts()).toEqual(expected);
  });
});
