/**
 * @file Pin, by running it, WHICH checker `@repo/kg`'s package `typecheck` task runs.
 *
 * ## Why this file exists
 *
 * `@repo/kg#typecheck` and the root gate `typecheck:kg` are the same command today:
 * `scripts/package-tasks-runners.ts` routes that one package name to
 * `scripts/kg-typecheck.ts` — the two-direction ratchet — and every other package to a
 * generated tsconfig plus `tsc`. That equivalence is the whole point of
 * `odd/tasks/kg-task-parity.md` (S3-S4): a package task that is not its gate is a green
 * that answered a different question, the defect class this repository spent a week
 * removing.
 *
 * The equivalence was real and UNPINNED. Nothing ran the CLI and reported which checker
 * answered, so an edit that sent `@repo/kg` back to the weaker `tsc` lookalike would keep
 * every gate green while the package task stopped being the gate. These two tests are
 * that pin.
 *
 * ## Why the pin is behaviour, never source text
 *
 * The tempting pin — read `scripts/package-tasks-runners.ts` and assert that some line
 * mentions the ratchet — is the brittle shape this slice exists to avoid (S14). It
 * matches TEXT while the BEHAVIOUR drifts: a comment could satisfy it, a rename could
 * break it without any routing change, and a genuine re-route that restated the spawn
 * could still pass it by spelling the same filename. So nothing here reads any script's
 * source. The only evidence is the exit status and printed output of a spawned CLI.
 *
 * ## The observable that separates the two branches
 *
 * The ratchet prints one summary sentence of its own, and `tsc` never does:
 * `KG package type-check: <N> files checked; <M> diagnostics baselined across <K> entries
 * in packages/llmwiki-kg/ts/tsconfig.json; no regression.` Only the stable literal
 * fragments are asserted — the leading `KG package type-check:`, the trailing
 * `no regression.`, and the configuration the run pinned — because the counts measure
 * today's tree: a test that froze them would go red for adding a source file rather than
 * for the routing change it guards.
 *
 * ## The second test is what makes the first worth having
 *
 * A test asserting only "the banner appears for `@repo/kg`" would still pass if the
 * banner were ever emitted unconditionally, or if the CLI printed both branches' output.
 * So {@link NON_KG_PACKAGE} — measured as the cheapest non-KG surface that derives a
 * non-empty selection, because an empty one makes the CLI exit 1 and proves nothing about
 * routing — goes through the SAME invocation, and its output is asserted to carry no
 * banner. This is the idiom the project already applies to a guard that has to be shown
 * to bite (`test/package-selection-union.test.ts`, "proves the coverage guard bites"): the
 * discriminating case is part of the guard, not an optional extra.
 *
 * ## What is deliberately NOT asserted
 *
 * `stderr` is asserted nowhere. `deriveSelection` legitimately writes an
 * unattributed-tests note there whenever the partition has an uncovered test, so pinning
 * that stream empty would couple a routing guard to the orphan ratchet that owns that
 * question.
 *
 * ## Cost, and the two timeouts
 *
 * Both routing cases derive the package's test selection over the whole collected suite
 * (823 test files at this commit) and then type-check, so each takes seconds rather than
 * milliseconds: measured 10.9 s for `@repo/kg` and 7.6 s for `@repo/foundation` on an idle
 * host.
 *
 * {@link SPAWN_TIMEOUT_MS} is used twice and bounds two different things, neither of them
 * a budget for how fast this should be — no case here asserts elapsed time:
 *
 * - as the child's own `timeout` option, it KILLS a wedged CLI. This is the bound that
 *   does the work, and it is the one the last case pins by injecting a tiny value,
 *   because a bound nobody has seen bite is a bound nobody knows is there.
 * - as the `it` option it bounds the test case itself, so a helper that never settles
 *   still fails rather than holds the suite open.
 *
 * Under the synchronous form this file used before, NEITHER timer could fire: the wait
 * blocked the very event loop both timers run on, so the `it` option was decoration and
 * no child-level timeout existed at all. That is also the defect that came before this
 * shape — the worker stayed deaf past vitest's hard-coded 60 s RPC deadline and the run
 * exited 1 with no failing test to point at.
 *
 * ## Why it imports one repository module
 *
 * {@link PACKAGE_SURFACES} is read so the contrast package is tied to the declaration
 * instead of to a hand-copied string: an undeclared name would make the CLI exit 1 with
 * `unknown package`, which is a different failure from the routing change these tests
 * guard. It also keeps this file in the `meta` bucket of the union guard
 * (`test/package-selection-union.test.ts`) instead of adding an orphan to a frozen ratchet
 * this change must not widen.
 */

import { spawn } from "node:child_process";
import path from "node:path";
import type { Readable } from "node:stream";
import { expect, it } from "vitest";
import { PACKAGE_SURFACES } from "../scripts/package-selection.js";

/** Absolute repository root, from this test file's location. */
const REPO_ROOT = path.resolve(import.meta.dirname, "..");

/** The CLI entry, relative because the child's `cwd` is the repository root. */
const CLI_SCRIPT = path.join("scripts", "package-tasks.ts");

/** The one package whose `typecheck` surface IS the two-direction ratchet. */
const KG_PACKAGE = "@repo/kg";

/**
 * The contrast package: a surface that takes the generated-tsconfig branch.
 *
 * MEASURED as the cheapest of the three non-KG surfaces on an idle host —
 * `@repo/foundation` 7.6 s, `@repo/api` 10.7 s, and `@repo/wiki` is the largest of the
 * three — with a non-empty derived selection and a clean `tsc` run, which is what an
 * exit-0 contrast case needs. Any of them answers this question; the cheapest keeps the
 * guard's cost down.
 */
const NON_KG_PACKAGE = "@repo/foundation";

/** Leading fragment of the ratchet's summary sentence: no `tsc` run can print it. */
const RATCHET_BANNER_PREFIX = "KG package type-check:";

/** Trailing fragment of the same sentence, so a truncated one cannot satisfy Test 1. */
const RATCHET_CLEAN_SUFFIX = "no regression.";

/** The configuration the successful run pinned, named inside the same sentence. */
const RATCHET_CONFIG_FILE = "packages/llmwiki-kg/ts/tsconfig.json";

/** Hang guard only: a wedged child must fail the run, not stall the suite. */
const SPAWN_TIMEOUT_MS = 300_000;

/**
 * A name no surface declares: the cheapest child that exits non-zero.
 *
 * `scripts/package-tasks.ts` rejects it in `surfaceFor` with `unknown package: …`
 * and exits 1 before deriving any selection, so the failure costs a start-up and
 * nothing else. The file header explains why this is NOT the routing change the
 * two cases above guard.
 */
const UNDECLARED_PACKAGE = "@repo/undeclared-surface";

/**
 * A bound no Node start-up can beat, injected so the hang guard is observable.
 *
 * Not a timing assertion: the case asserts the kill's own evidence — the signal
 * the child died of — and never how long the child lived.
 */
const INJECTED_TIMEOUT_MS = 1;

/** One invocation's observable result. */
interface CliRun {
  /** Exit status, or null when the child could not be started, or was killed. */
  readonly status: number | null;
  /** The signal that terminated the child, or null when it exited on its own. */
  readonly signal: NodeJS.Signals | null;
  /** Everything the command printed on stdout. */
  readonly stdout: string;
  /** Everything the command printed on stderr; never asserted, see the file header. */
  readonly stderr: string;
}

/**
 * Drain one child pipe into a string.
 *
 * The three waits in {@link runTypecheckFor} are concurrent on purpose, and not for
 * tidiness: reading stdout to completion before starting on stderr lets a child that
 * writes more than a pipe buffer's worth to the unread pipe block before it can exit,
 * so the sequential form deadlocks a chatty CLI. Both collectors therefore run in the
 * same `Promise.all` as the `close` promise. `setEncoding` is what makes each chunk a
 * string, which is why nothing here casts a `Buffer`.
 */
async function collect(stream: Readable): Promise<string> {
  stream.setEncoding("utf8");
  let text = "";
  for await (const chunk of stream) text += chunk;
  return text;
}

/**
 * Run the CLI's `typecheck` task for one package, exactly as that package's script does.
 *
 * `process.execPath` plus the script path means no shell and no exec bit; `cwd` is the
 * repository root because the CLI resolves its own root from the script's location and
 * every child it spawns must run there. The environment is inherited by default, which
 * is what the synchronous form did too.
 *
 * The child is AWAITED, never waited on synchronously: a blocking wait deafens this
 * vitest worker for the length of a whole type-check run, and the worker's RPC deadline
 * (`onTaskUpdate`, 60 s, hard-coded in vitest) turns that into a red gate attached to no
 * test. `close` is the event resolved on, not `exit`, because `close` fires after both
 * stdio pipes have drained — which is what makes the stdout assertions sound.
 *
 * @param packageName - A declared package surface name.
 * @param timeoutMs - Bound after which the child is killed; injected by the hang case.
 * @returns The exit status, the terminating signal, and both streams.
 */
async function runTypecheckFor(
  packageName: string,
  timeoutMs: number = SPAWN_TIMEOUT_MS,
): Promise<CliRun> {
  const args = [CLI_SCRIPT, "typecheck", "--package", packageName];
  const child = spawn(process.execPath, args, {
    cwd: REPO_ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: timeoutMs,
  });
  const [closed, stdout, stderr] = await Promise.all([
    new Promise<[number | null, NodeJS.Signals | null]>((resolve) => {
      child.once("close", (code, closedBy) => resolve([code, closedBy]));
    }),
    collect(child.stdout),
    collect(child.stderr),
  ]);
  const [status, signal] = closed;
  return { status, signal, stdout, stderr };
}

it(
  "runs the KG ratchet for @repo/kg's typecheck task, observed by its own success sentence",
  { timeout: SPAWN_TIMEOUT_MS },
  async () => {
    const run = await runTypecheckFor(KG_PACKAGE);
    expect(run.status, `package-tasks typecheck for ${KG_PACKAGE} printed:\n${run.stdout}`).toBe(0);
    expect(run.stdout).toContain(RATCHET_BANNER_PREFIX);
    expect(run.stdout).toContain(RATCHET_CLEAN_SUFFIX);
    expect(run.stdout).toContain(`in ${RATCHET_CONFIG_FILE};`);
  },
);

it(
  "prints no ratchet sentence for a non-KG package, so the assertion above discriminates",
  { timeout: SPAWN_TIMEOUT_MS },
  async () => {
    // An undeclared name would exit 1 with `unknown package`, which looks like the
    // routing change this file guards; the name must be a real surface for the
    // contrast to mean anything.
    expect(PACKAGE_SURFACES.map((surface) => surface.name)).toContain(NON_KG_PACKAGE);
    const run = await runTypecheckFor(NON_KG_PACKAGE);
    expect(run.status, `package-tasks typecheck for ${NON_KG_PACKAGE} printed:\n${run.stdout}`).toBe(0);
    // The generated-tsconfig branch runs `tsc`, which prints nothing on a clean tree.
    // Were that sentence ever emitted unconditionally, Test 1 would pass for every
    // package and pin nothing.
    expect(run.stdout).not.toContain(RATCHET_BANNER_PREFIX);
  },
);

it(
  "reports a non-zero exit instead of swallowing it, so the assertions above have teeth",
  { timeout: SPAWN_TIMEOUT_MS },
  async () => {
    // Why this case is part of the guard: `expect(run.status).toBe(0)` above only
    // discriminates while a non-zero status can still reach the assertion. A helper
    // that normalised, retried or synthesised a result would make both routing cases
    // pass unconditionally. An undeclared name is the cheapest failure available and,
    // per the file header, a different failure from the routing change those cases
    // guard — this case pins the exit status, not the routing.
    const run = await runTypecheckFor(UNDECLARED_PACKAGE);
    expect(run.status, `an undeclared package must not report success:\n${run.stderr}`).toBe(1);
  },
);

it(
  "fails a child that outlives its timeout instead of hanging the suite",
  { timeout: SPAWN_TIMEOUT_MS },
  async () => {
    // The 300 s bound cannot be observed in a suite, so the helper takes its timeout
    // as a parameter and this case injects one no child can beat. Asserting the signal
    // is asserting the KILL; elapsed time is deliberately never asserted.
    const run = await runTypecheckFor(KG_PACKAGE, INJECTED_TIMEOUT_MS);
    expect(run.signal).toBe("SIGTERM");
    expect(run.status).not.toBe(0);
  },
);
