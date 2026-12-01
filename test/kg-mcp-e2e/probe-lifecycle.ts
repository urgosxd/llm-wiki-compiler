/**
 * @file test/kg-mcp-e2e/probe-lifecycle.ts
 * @description The probe's lifecycle, registered once for every case file that drives it.
 *
 * The probe costs a package build, a Postgres container and two child processes, so a case file
 * stands it up ONCE in `beforeAll` and takes it down in `afterAll`. That paragraph of hooks was
 * written twice — once in `kg-mcp-probe.test.ts` and once in `kg-lint-probe.test.ts` — and two
 * copies of a teardown are two chances to leak a container: the second one is written by someone
 * who never learned that `stop()` has to run even when the case failed.
 *
 * ## Why the hooks live here and the accessor is returned
 *
 * `beforeAll` and `afterAll` bind to the file that CALLS them, so a helper cannot export a probe
 * that is already standing: it exports a function that registers the hooks in the importing file
 * and answers the accessor that file's cases use. `usePerCaseFileMode` in
 * `test/fixtures/file-mode.ts` is the same shape for the same reason.
 *
 * ## Why a missing Docker daemon is a SKIP named by the helper
 *
 * A probe that silently tests nothing is worse than no probe, so the accessor refuses loudly:
 * `ctx.skip()` marks the case skipped with the reason Docker is missing, and the `throw` after it
 * makes the refusal a compile-time impossibility for callers to ignore (`ctx.skip` returns `never`
 * at runtime by throwing).
 */

import { afterAll, beforeAll } from "vitest";

import { dockerAvailable } from "../fixtures/ephemeral-postgres.js";
import { startProbe } from "./probe-harness.js";
import type { Probe } from "./probe-harness.js";

/** Standing the stack up includes a package build, so the default 60 s is not enough. */
const HOOK_TIMEOUT_MS = 240_000;

/** The reason a case is skipped when this machine cannot run the probe at all. */
const NO_DOCKER = "docker daemon is not reachable from this process (`docker info` failed)";

/** What a case calls to reach the probe, having skipped itself when there is none. */
export type ProbeAccessor = (ctx: { skip: (note?: string) => void }) => Probe;

/**
 * Register the probe's stand-up and teardown for the calling test file.
 *
 * @param label - The name the measured timings are logged under, so one run's numbers are findable.
 * @returns The accessor a case calls; it skips the case when Docker is unavailable.
 */
export function useProbe(label: string): ProbeAccessor {
  let probe: Probe | undefined;
  let problem = "docker info did not succeed";

  beforeAll(async () => {
    if (!(await dockerAvailable())) {
      problem = NO_DOCKER;
      return;
    }
    probe = await startProbe();
  }, HOOK_TIMEOUT_MS);

  afterAll(async () => {
    // Logged before the teardown so a failing `stop()` still leaves the measurements behind.
    if (probe !== undefined) console.log(`${label} timings (ms): ${JSON.stringify(probe.timings)}`);
    await probe?.stop();
  }, HOOK_TIMEOUT_MS);

  return (ctx) => {
    if (probe === undefined) {
      ctx.skip(problem);
      throw new Error("unreachable: ctx.skip() throws");
    }
    return probe;
  };
}
