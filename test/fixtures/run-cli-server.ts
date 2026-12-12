/**
 * Long-lived server subprocess helper for tests that need to wait for the
 * HTTP readiness line and then shut down a still-running server process.
 *
 * Built as a deliberate sibling to `run-cli.ts` rather than as an
 * extension of `runCLI`: `runCLI` uses `execFile` for short-lived
 * commands that exit on their own, while the viewer / quickstart-handoff
 * paths spawn a server that keeps the event loop alive via a listening
 * socket, parse stdout to discover the OS-assigned port, hand control
 * back to the test, then send SIGTERM to shut down. Combining both
 * shapes in one helper would just blur the API.
 *
 * ## Which entry, and which subcommand, the viewer suites now measure
 *
 * The suite used to spawn `node dist/cli.js view`, the CLI's viewer-only
 * mode. That entry is retired, and `view` was never a separate surface in
 * the shipped product: the container entry serves the viewer from `host`,
 * on the same listener, alongside the graph and the mutation mounts. So the
 * subprocess is now `node dist/api.js host --no-graph …` — the surviving
 * executable, with the graph deliberately unmounted because `view` never
 * mounted one. Everything these suites assert (CSP and origin policy on
 * every response, the `/api/**` envelopes, asset confinement, Host/Origin
 * rejection, SIGTERM shutdown) is the viewer handler's own behaviour, and
 * `host` mounts that same handler unchanged; the readiness line is the one
 * observable difference, and it is `Host ready at …`.
 *
 * `startQuickstartCLI` is kept for caller stability only. Its three callers
 * are retired `it.skip` cases in `quickstart-integration`, and `quickstart`
 * does not exist as a subcommand of the launcher, so its argv is rejected at
 * startup rather than served — a fast, loud failure instead of a readiness
 * budget expiring.
 *
 * ## The readiness wait reports on ITS budget, never by dying with vitest's
 *
 * The two deadlines used to be EQUAL — 30 000 ms each — so which one fired was a
 * race, and the losing branch reported `Test timed out in 30000ms`, which is
 * indistinguishable from a hang. So the budget is
 * {@link DEFAULT_READINESS_BUDGET_MS} — strictly below `testTimeout`, with the
 * margin stated and measured at the constant — and an expiry names the time it
 * measured, the budget it exceeded, the governing test timeout, the pattern it
 * waited for, the exact command line, and a bounded tail of BOTH streams.
 *
 * ## The child's MODE is declared here, once, at the spawn
 *
 * These suites assert the viewer handler's own behaviour from a file-backed wiki,
 * and the file mode has to be explicit rather than incidental (spec S2 of
 * `odd/tasks/single-stack-authority.md`): a run with a database configured and no
 * Stack named is a FAILURE, and it is the failure every suite here used to walk
 * into, because the runner seeds a database URL into every worker and the child
 * inherited it. {@link childEnv} is the one place that decides, so the whole
 * population cannot drift back one suite at a time.
 */

import { ChildProcess, spawn } from "child_process";
import path from "path";
import { afterEach } from "vitest";
import {
  AKS_DATABASE_URL_ENV_VAR,
  AKS_STACK_ID_ENV_VAR,
  isDatabaseConfigured,
} from "../../packages/wiki/src/dimensions/activation.js";
import { testDotenvEnv } from "./test-dotenv.js";

/** The surviving executable: the container launcher, which dispatches `host` and `serve`. */
const ENTRY = path.resolve("dist/api.js");
// The viewer-only CLI mode is gone; `host` mounts the same viewer handler. The
// graph sub-app is unmounted to reproduce `view`'s surface exactly — `view` never
// had one, and leaving it mounted would put a second trust boundary in the test.
const VIEWER_ARGV = ["host", "--no-graph"];
// Parses either `http://127.0.0.1:PORT` or the bracketed-IPv6 form
// `http://[::1]:PORT` — group 1 captures the host without the brackets.
const READINESS_RE = /Host ready at http:\/\/(?:\[([^\]]+)\]|([^\s:]+)):(\d+)/;

/**
 * The timeout that governs ONE case in this tree, quoted by every expiry so the diagnosis carries
 * BOTH sides of the pairing.
 *
 * It is `testTimeout` in `vitest.config.ts:4` — 30 000 ms — restated rather than imported: a test
 * fixture is loaded by test modules, not by the runner's own module graph, so the config object is
 * not reachable from here. The guard below is what keeps the restatement honest. If the config
 * moves, the pairing fails at import instead of inverting quietly at the first slow child, and
 * `test/readiness-expiry-diagnosis.test.ts` checks the restatement against the runner's real
 * `testTimeout` from the other side.
 */
export const GOVERNING_TEST_TIMEOUT_MS = 30_000;

/**
 * Admit a readiness budget only when it is STRICTLY below the test timeout that governs a case, and
 * hand the budget back unchanged when it is.
 *
 * THIS IS A REFUSAL, NOT A RECOMMENDATION, AND IT IS A FUNCTION SO THAT IT CAN BE PINNED. The check
 * used to be an anonymous `if (…) throw` at module scope, which nothing could exercise: a test
 * cannot re-import this module with a bad pairing without a knob, and a knob that overrode the
 * budget would restore exactly the race the budget exists to prevent. As a function it is still
 * called at import, with the numbers this fixture actually ships, so a bad pairing still cannot
 * load — and `test/readiness-expiry-diagnosis.test.ts` asserts the refusal directly.
 *
 * Duplicated in `test/fixtures/launcher-harness.ts` on purpose, like every other constant and helper
 * the two sibling fixtures share: a fixture that imported the other would couple two independent
 * spawn stories through one file.
 *
 * @param budgetMs - The readiness budget the wait would spend.
 * @param governingTestTimeoutMs - The timeout the runner applies to ONE case.
 * @returns The budget, unchanged, when the pairing is representable.
 */
export function readinessBudgetBelowTestTimeout(budgetMs: number, governingTestTimeoutMs: number): number {
  if (!(budgetMs < governingTestTimeoutMs)) {
    throw new Error(
      `the readiness budget (${budgetMs}ms) must be strictly below the test timeout that governs a case (${governingTestTimeoutMs}ms, vitest.config.ts:4), or the wait can never report before the runner kills the case`,
    );
  }
  return budgetMs;
}

/**
 * Budget for ONE wait for the readiness line, in milliseconds. What it measures is the wait, never
 * the case: a case that spends this long waiting has no time left for its own work.
 *
 * STRICTLY LESS THAN THE TIMEOUT THAT GOVERNS THE CASE, WITH A STATED MARGIN — and the reason is
 * that the two deadlines were EQUAL, not that one outlasted the other. `vitest.config.ts:4` defines
 * `TEST_TIMEOUT_MS = 30_000` and `vitest.config.ts:45` assigns it to `testTimeout`; the constant
 * this replaces, `DEFAULT_READY_TIMEOUT_MS`, was 30 000 too. Equal deadlines expire at the same
 * instant, so WHICH ONE FIRES IS A RACE rather than a designed distinction — and a race is worse
 * than an overrun, because an overrun is deterministic and names the budget that ran out, while a
 * coincidence reports either `Test timed out in 30000ms` or the child's own diagnosis depending on
 * which timer the event loop reaches first, with nothing in the failure saying which happened.
 *
 * NO CALL SITE PASSES A LARGER BUDGET, so `testTimeout` governs every case that waits here. Every
 * caller of `startViewerCLI` takes this default or nothing: two arguments at
 * `test/viewer-server.test.ts:276` and `:282`, two at `packages/api/src/main-subcommand-flags.test.ts:154`,
 * and an explicit `undefined` — the default — at `test/host/ingest-job-lint-payload.test.ts:218`. The
 * one caller of `waitForReady` that passes a budget passes a SMALLER one
 * (`packages/api/src/host/stacks-declaration.test.ts:129`), and `startQuickstartCLI` has no caller
 * outside this fixture. `hookTimeout` (`vitest.config.ts:46`) never applies: every caller awaits
 * readiness inside a case body, never in a hook.
 *
 * The one explicit override in `viewer-host.test.ts` is `CLI_REJECTION_TIMEOUT_MS`, defined at `:33`
 * and used at `:91` as `exec`'s own `timeout` inside the wildcard-rejection case. It is not an `it`
 * timeout, and that case never waits for readiness, so it does not govern this budget.
 *
 * The 5 000 ms margin is what the wait needs in order to REPORT ITSELF — SIGTERM the child, format
 * the diagnostic, and let vitest record it. It is measured rather than guessed: on this host the
 * slowest case served here took 1,664 ms end to end, boot included, so the margin alone is about
 * three times a whole case.
 *
 * THE TWO NUMBERS ARE A PAIR. Raising `testTimeout` without raising this — or raising this to meet
 * a moved `testTimeout` instead of keeping a margin below it — restores the race.
 *
 * THE VALUE IS THE GUARD'S RETURN, NOT A LITERAL, and it is exported so the pin can prove the
 * pairing: a budget that reached this constant without passing {@link readinessBudgetBelowTestTimeout}
 * would be a pairing nobody refused.
 */
export const DEFAULT_READINESS_BUDGET_MS = readinessBudgetBelowTestTimeout(25_000, GOVERNING_TEST_TIMEOUT_MS);

/**
 * How many characters of each of the child's streams an expiry quotes back. Bounded because the
 * diagnosis has to survive being printed; delimited at the formatting site so a reader can tell the
 * child's output from the harness's own words.
 */
const OUTPUT_TAIL_CHARS = 2_000;

/** Handle returned by {@link startViewerCLI}. */
export interface ViewerProcessHandle {
  /** Hostname the viewer bound to (as printed in the readiness line). */
  host: string;
  /** Port the viewer bound to (as printed in the readiness line). */
  port: number;
  /** Underlying child process, exposed for signal tests. */
  process: ChildProcess;
  /** Captured stdout up to the moment the readiness line was emitted. */
  stdout: string;
  /** Send SIGTERM and await exit. Idempotent. */
  kill(): Promise<void>;
}

/**
 * The child's environment, with the run's mode declared rather than inherited.
 *
 * The parent's half of this fact is `test/fixtures/file-mode.ts`: a suite that asserts
 * file-backed behaviour says so by having no database configured. That declaration cannot
 * cross a process boundary — and a plain `delete` here would not be enough either, because
 * the launcher loads `dotenv/config` before anything snapshots the environment
 * (`packages/api/src/load-environment.ts`) and dotenv does not overwrite a key that already
 * exists, so a DELETED variable is refilled from the committed corpus {@link testDotenvEnv}
 * points at, which names a database. Pinning the variable BLANK is what both stops that
 * refill and reads as "no database configured" to {@link isDatabaseConfigured} — the one
 * predicate the production refusal branches on, so the fixture asks the question the same
 * way the code under test does instead of deriving the mode a second time.
 *
 * A caller that genuinely wants rows gets a database-backed child by asking for one, which
 * is the only way the corpus-supplied DSN survives: either it passes a DSN of its own through
 * `envOverrides`, or its own environment names a Stack (`AKS_STACK_ID`, which `useStackEnv`
 * installs). `test/commands/host-command.test.ts` is the suite that takes the second route;
 * every viewer suite asks for neither and therefore runs file-backed.
 *
 * @param envOverrides - Variables the caller sets explicitly; they win over both the
 *   inherited environment and the corpus, and a DSN among them is the explicit request.
 * @returns The environment to hand the child process.
 */
function childEnv(envOverrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env = { ...process.env, ...testDotenvEnv(), ...envOverrides };
  if (askedForDatabase(envOverrides, env)) return env;
  env[AKS_DATABASE_URL_ENV_VAR] = "";
  return env;
}

/**
 * Whether the caller asked for a database-backed child.
 *
 * Two shapes of one request, both of them the caller's own statement of intent rather than
 * something inherited: a DSN it supplied itself, or a Stack it named in the environment it
 * built. Neither is read from the ambient worker environment, because a database nobody named
 * is exactly the inheritance this fixture exists to stop guessing about.
 *
 * @param envOverrides - Variables the caller set explicitly.
 * @param env - The environment those overrides were merged into.
 * @returns True when the caller asked for rows.
 */
function askedForDatabase(envOverrides: NodeJS.ProcessEnv, env: NodeJS.ProcessEnv): boolean {
  const namedStack = (env[AKS_STACK_ID_ENV_VAR] ?? "").trim() !== "";
  return isDatabaseConfigured(envOverrides) || namedStack;
}

/**
 * Spawn the launcher's viewer-bearing mode (`host --no-graph`) in `cwd`, wait
 * for the readiness line, and resolve with a handle. Thin wrapper around the
 * shared `spawnAwaitingReadiness` core so the viewer and quickstart paths
 * share one timeout/stderr-capture/cleanup story.
 *
 * The child runs file-backed unless {@link childEnv} is told otherwise; a suite that needs
 * rows passes `envOverrides` naming a Stack or a DSN (and `undefined` for the timeout, since
 * the parameter order predates the mode).
 */
export async function startViewerCLI(
  args: string[],
  cwd: string,
  readinessBudgetMs: number = DEFAULT_READINESS_BUDGET_MS,
  envOverrides: NodeJS.ProcessEnv = {},
): Promise<ViewerProcessHandle> {
  return spawnAwaitingReadiness([...VIEWER_ARGV, ...args], cwd, readinessBudgetMs, "viewer", {
    env: childEnv(envOverrides),
  });
}

/**
 * Spawn `<launcher> quickstart <args>` in `cwd`, wait for the readiness line
 * that `quickstart`'s viewer handoff used to emit, and resolve with a handle.
 * `envOverrides` is merged on top of `process.env` so tests can inject
 * aimock credentials the same way `runCLI` does, and it is the channel that
 * asks {@link childEnv} for a database-backed child.
 *
 * Retained for caller stability only: see this file's header. `quickstart` is
 * not a launcher subcommand, so the argv is rejected at startup.
 */
export async function startQuickstartCLI(
  args: string[],
  cwd: string,
  envOverrides: NodeJS.ProcessEnv = {},
  readinessBudgetMs: number = DEFAULT_READINESS_BUDGET_MS,
): Promise<ViewerProcessHandle> {
  return spawnAwaitingReadiness(["quickstart", ...args], cwd, readinessBudgetMs, "quickstart", {
    env: childEnv(envOverrides),
  });
}

/** Options forwarded to `child_process.spawn` from each entry point. */
interface SpawnOptions {
  env: NodeJS.ProcessEnv;
}

/**
 * Spawn `node dist/api.js <argv>` and resolve once the readiness line is
 * observed on stdout. Rejects on early exit or timeout so tests fail fast with
 * captured stderr instead of hanging.
 */
async function spawnAwaitingReadiness(
  argv: string[],
  cwd: string,
  readinessBudgetMs: number,
  label: string,
  options: SpawnOptions,
): Promise<ViewerProcessHandle> {
  const entryArgv = [ENTRY, ...argv];
  const spawned = ["node", ...entryArgv];
  const child = spawn("node", entryArgv, {
    cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise<ViewerProcessHandle>((resolve, reject) => {
    awaitReadiness({ child, label, readinessBudgetMs, spawned, resolve, reject });
  });
}

/** Inputs for the readiness-watch state machine. */
interface ReadinessWatch {
  child: ChildProcess;
  label: string;
  /** The budget this wait is measured against, in milliseconds. */
  readinessBudgetMs: number;
  /** The exact command line the child was spawned with, quoted back when the budget expires. */
  spawned: readonly string[];
  resolve: (handle: ViewerProcessHandle) => void;
  reject: (err: Error) => void;
}

/** Wire up the timeout, stdout/stderr listeners, and early-exit guard for one spawn. */
function awaitReadiness(watch: ReadinessWatch): void {
  const buffers = { stdout: "", stderr: "" };
  const startedAt = Date.now();
  let settled = false;
  const settle = (fn: () => void): void => {
    if (settled) return;
    settled = true;
    fn();
  };
  const timer = setTimeout(() => {
    settle(() => expireWatch(watch, startedAt, buffers));
  }, watch.readinessBudgetMs);
  watch.child.stdout?.on("data", (chunk: Buffer) => {
    buffers.stdout += chunk.toString("utf-8");
    const match = buffers.stdout.match(READINESS_RE);
    if (!match) return;
    settle(() => {
      clearTimeout(timer);
      const host = match[1] ?? match[2];
      watch.resolve(buildHandle(watch.child, host, Number(match[3]), buffers.stdout));
    });
  });
  watch.child.stderr?.on("data", (chunk: Buffer) => {
    buffers.stderr += chunk.toString("utf-8");
  });
  watch.child.once("exit", (code, signal) => {
    settle(() => {
      clearTimeout(timer);
      watch.reject(earlyExitError(watch.label, code, signal, buffers));
    });
  });
}

/**
 * End one expired readiness watch: stop the child, then reject with the diagnosis that carries the
 * measurement.
 *
 * Extracted from {@link awaitReadiness} so the state machine stays inside the lint ratchet's
 * per-function length and the expiry has ONE shape, whether it is reached from the timer or by a
 * caller that spent its budget before the child was even spawned.
 *
 * @param watch - The watch whose budget ran out.
 * @param startedAt - When the wait began, so the measured time is the wait's own.
 * @param buffers - Everything the child had written when the budget ran out.
 */
function expireWatch(
  watch: ReadinessWatch,
  startedAt: number,
  buffers: { stdout: string; stderr: string },
): void {
  const measuredMs = Date.now() - startedAt;
  watch.child.kill("SIGTERM");
  watch.reject(
    readinessBudgetExpired({
      label: watch.label,
      spawned: watch.spawned,
      pattern: READINESS_RE,
      measuredMs,
      budgetMs: watch.readinessBudgetMs,
      buffers,
    }),
  );
}

/** Format the captured buffers into a deterministic error message body. */
function bufferTail(buffers: { stdout: string; stderr: string }): string {
  return `stdout: ${buffers.stdout}\nstderr: ${buffers.stderr}`;
}

/** The last {@link OUTPUT_TAIL_CHARS} characters of one of the child's streams. */
function outputTail(text: string): string {
  return text.length <= OUTPUT_TAIL_CHARS ? text : text.slice(text.length - OUTPUT_TAIL_CHARS);
}

/**
 * Build the expiry-failure error: the time actually measured, the budget it exceeded, the timeout
 * that governs the case, the pattern it waited for, the exact command line, and a bounded, delimited
 * tail of BOTH streams. Written to be read on its own — the whole point is that a wait which never
 * saw readiness says what it waited for and what the child said while it waited, instead of
 * surfacing as the runner's generic timeout with nothing in it.
 *
 * EXPORTED SO THE PAYLOAD CAN BE PINNED WITHOUT A SPAWNED CHILD. The measurement is a PARAMETER, so
 * `test/readiness-expiry-diagnosis.test.ts` asserts the built text for a synthetic wait — instant
 * and deterministic — and deleting a field from this builder fails that file instead of leaving
 * every suite green.
 */
export function readinessBudgetExpired(input: {
  label: string;
  spawned: readonly string[];
  pattern: RegExp;
  measuredMs: number;
  budgetMs: number;
  buffers: { stdout: string; stderr: string };
}): Error {
  const { label, spawned, pattern, measuredMs, budgetMs, buffers } = input;
  return new Error(
    [
      `${label} never printed its readiness line: measured ${measuredMs}ms of readiness wait, against a ${budgetMs}ms readiness budget and a ${GOVERNING_TEST_TIMEOUT_MS}ms test timeout`,
      `waited for: ${pattern.source}`,
      `spawned: ${spawned.join(" ")}`,
      `child stdout (last ${OUTPUT_TAIL_CHARS} chars at most, ${buffers.stdout.length} in total):`,
      "<<<stdout",
      outputTail(buffers.stdout),
      "stdout>>>",
      `child stderr (last ${OUTPUT_TAIL_CHARS} chars at most, ${buffers.stderr.length} in total):`,
      "<<<stderr",
      outputTail(buffers.stderr),
      "stderr>>>",
    ].join("\n"),
  );
}

/** Build the early-exit failure error. */
function earlyExitError(
  label: string,
  code: number | null,
  signal: NodeJS.Signals | null,
  buffers: { stdout: string; stderr: string },
): Error {
  return new Error(
    `${label} process exited before ready (code=${code}, signal=${signal})\n${bufferTail(buffers)}`,
  );
}

/** Construct the handle once the readiness line has matched. */
function buildHandle(
  child: ChildProcess,
  host: string,
  port: number,
  stdout: string,
): ViewerProcessHandle {
  let killed = false;
  return {
    host,
    port,
    process: child,
    stdout,
    kill: () => terminate(child, () => killed, () => { killed = true; }),
  };
}

/** Send SIGTERM and wait for the child to exit. Resolves immediately on repeat calls. */
function terminate(
  child: ChildProcess,
  isAlreadyKilled: () => boolean,
  markKilled: () => void,
): Promise<void> {
  if (isAlreadyKilled() || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  markKilled();
  return new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.kill("SIGTERM");
  });
}

/**
 * Composable that registers an `afterEach` hook to tear down every
 * viewer subprocess started through the returned `start` function.
 * Call at the top level of a `describe` block; use the returned `start`
 * to launch the viewer with default `--port 0` (override via the second
 * argument).
 */
export function useViewerProcessLifecycle(): {
  start: (cwd: string, args?: string[]) => Promise<ViewerProcessHandle>;
} {
  const handles: ViewerProcessHandle[] = [];
  registerHandleTeardown(handles);
  return {
    start: async (cwd, args = ["--port", "0"]) => {
      const handle = await startViewerCLI(args, cwd);
      handles.push(handle);
      return handle;
    },
  };
}

/**
 * Sibling composable for `llmwiki quickstart` subprocesses that hand
 * off to the foreground viewer. Uses the same teardown contract as
 * `useViewerProcessLifecycle` so the only thing tests vary is the CLI
 * subcommand argv they want spawned.
 */
export function useQuickstartProcessLifecycle(): {
  start: (
    cwd: string,
    args: string[],
    envOverrides?: NodeJS.ProcessEnv,
  ) => Promise<ViewerProcessHandle>;
} {
  const handles: ViewerProcessHandle[] = [];
  registerHandleTeardown(handles);
  return {
    start: async (cwd, args, envOverrides = {}) => {
      const handle = await startQuickstartCLI(args, cwd, envOverrides);
      handles.push(handle);
      return handle;
    },
  };
}

/**
 * Register an afterEach that kills every still-running handle in the
 * shared list. Extracted so the viewer and quickstart composables can
 * not drift on the teardown semantics — both must SIGTERM their
 * subprocesses or the next test inherits a stuck listening socket.
 */
function registerHandleTeardown(handles: ViewerProcessHandle[]): void {
  afterEach(async () => {
    while (handles.length > 0) {
      const handle = handles.pop();
      if (handle) await handle.kill();
    }
  });
}
