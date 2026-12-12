/**
 * @file test/fixtures/launcher-harness.ts
 * @description The one place that starts the launcher bundle `dist/api.js`, plus the readiness
 * wait, the exit deadline and the checkout scaffolding every suite that spawns it shares.
 *
 * ## Why this is a fixture and not a local helper in each suite
 *
 * Two suites spawn the same artifact and need the same three things around it: a child whose
 * stdout and stderr are captured as they arrive, a wait that uses the process's OWN readiness line
 * instead of a sleep, and the constants that name the bundle and bound the wait.
 * `packages/api/src/main.test.ts` pins the launcher's modes, exit codes and stop path;
 * `packages/api/src/boot-review-surfaces.test.ts` pins what two HTTP surfaces answer once the boot
 * resolved a Stack. Written twice, the two copies drift on the deadline, on the artifact path or on
 * the stream wiring without either being wrong on its own — and fallow reports the copies as
 * duplication before a reader ever sees the drift.
 *
 * ## Why the suites spawn the artifact instead of importing the module
 *
 * The claim is a container claim: `docker/entry.sh` execs a bundle in `dist/`, and the image is
 * only useful if that bundle comes up. A green build says the bundle was WRITTEN, never that it
 * starts, and the failures this guards against — a workspace package left externalized into
 * `dist/`, a launcher that dispatches to a module the bundle does not carry — are invisible to a
 * build and need a real child process.
 *
 * ## Precondition: the build has run
 *
 * `test/global-setup.ts` builds `dist/` once before any file loads. {@link launch} names that
 * precondition rather than letting a bare `ENOENT` escape from the spawn.
 */

import { spawn, type ChildProcess, type ChildProcessByStdio } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  AKS_DATABASE_URL_ENV_VAR,
  AKS_STACK_ID_ENV_VAR,
} from "../../packages/wiki/src/dimensions/activation.js";

/** Repository root, from this file's own location rather than the runner's cwd. */
export const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** The artifact `docker/entry.sh` execs: the launcher's own bundle. */
const LAUNCHER = path.join(REPO_ROOT, "dist", "api.js");

/** The command that produces the artifact, quoted by the precondition failure. */
const BUILD_COMMAND = "corepack pnpm run build";

/** The line `host` mode prints once its listener has bound, captured to reach it. */
const READY_LINE = /^Host ready at (http:\/\/\S+)$/m;

/**
 * The timeout that governs ONE case in this tree, quoted by every expiry so the diagnosis carries
 * BOTH sides of the pairing.
 *
 * It is `testTimeout` in `vitest.config.ts:4` — 30 000 ms — restated rather than imported: a test
 * fixture is loaded by test modules, not by the runner's own module graph, so the config object is
 * not reachable from here. The guard below is what keeps the restatement honest, so the pairing
 * cannot invert back into "the runner reports, the wait does not", and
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
 * Budget for ONE wait for a readiness announcement, in milliseconds. What it measures is the wait,
 * never the case.
 *
 * STRICTLY BELOW THE TIMEOUT THAT GOVERNS THE CASE, WITH A STATED MARGIN — and the reason is that
 * the two deadlines were EQUAL, not that one outlasted the other. `vitest.config.ts:4` defines
 * `TEST_TIMEOUT_MS = 30_000` and `vitest.config.ts:45` assigns it to `testTimeout`; this constant
 * replaces `HOST_DEADLINE_MS`, which was 30 000 as well. Equal deadlines expire at the same instant,
 * so WHICH ONE FIRES IS A RACE rather than a designed distinction, and this suite is where the
 * losing branch was observed: `packages/api/src/host/stacks-declaration.test.ts` reported
 * `Test timed out in 30000ms` and nothing in it said what had been waited for or for how long.
 *
 * THE MULTIPLIER IS THE OTHER HALF OF THE DEFECT. That file's heaviest case — "SEEDS ONLY",
 * `packages/api/src/host/stacks-declaration.test.ts:310` — makes TWO readiness waits, one per boot
 * (`:315` and `:325`), after provisioning a throwaway database. Two waits each allowed to run to the
 * governing deadline cannot both fit inside one case, so the coincidence stops being a coin flip.
 * That is why this budget is applied PER CASE: the caller passes what is left of its own, and the
 * arithmetic lives in that file (`remainingListenerBudget`, `:268`).
 *
 * The 10 000 ms margin is what the case needs around that waiting — the provisioning before it, the
 * SQL assertions and the stop after it — plus the harness's own reporting (SIGTERM, format,
 * surface). Measured on this host rather than guessed: the whole "SEEDS ONLY" case, both boots and
 * the provisioning included, took 3,343 ms, so the margin is nearly three times the measured case.
 *
 * THE VALUE IS THE GUARD'S RETURN, NOT A LITERAL, and it is exported so the pin can prove the
 * pairing: a budget that reached this constant without passing {@link readinessBudgetBelowTestTimeout}
 * would be a pairing nobody refused.
 */
export const READINESS_BUDGET_MS = readinessBudgetBelowTestTimeout(20_000, GOVERNING_TEST_TIMEOUT_MS);

/**
 * Bound on the wait for a STOPPED child to be gone.
 *
 * Equal to `testTimeout`, so its expiry RACES the runner's deadline for exactly the reason
 * {@link READINESS_BUDGET_MS} is kept below it — and it still reports something when it wins: the
 * rejection quotes both of the child's streams. It is deliberately NOT changed here. It is reached
 * only through {@link spawnHostToExit}, whose one caller is `packages/api/src/main.test.ts:305`, a
 * case whose child is expected to exit within milliseconds of the signal; tightening a shared wait
 * that no case in the suites this task covers waits on would alter behaviour in a suite outside
 * this task's surfaces. Reported as a census finding instead.
 */
const STOP_DEADLINE_MS = 30_000;

/**
 * How many characters of each of the child's streams an expiry quotes back. Bounded because the
 * diagnosis has to survive being printed; delimited at the formatting site so a reader can tell the
 * child's output from the harness's own words.
 */
const OUTPUT_TAIL_CHARS = 2_000;

/**
 * The part of a live child {@link waitForStdout} needs: its output so far and the promise that
 * settles when it is gone. Narrower than {@link Running} so a child spawned for a signal contract
 * can share the same readiness wait.
 */
interface Observable {
  /** The exact command line the child was spawned with, so an expiry can quote it back. */
  readonly argv: readonly string[];
  /** Raw bytes the process has written to stdout so far. */
  readonly stdout: () => string;
  /** Raw bytes the process has written to stderr so far. */
  readonly stderr: () => string;
  /** Settles once the process is gone. */
  readonly exited: Promise<unknown>;
}

/** One launched child process, with everything it has said so far. */
export interface Running extends Observable {
  /** Raw bytes the process wrote to stdout. */
  readonly stdout: () => string;
  /** Raw bytes the process wrote to stderr. */
  readonly stderr: () => string;
  /** Resolves with the settled stdout/stderr once the process exits. */
  readonly exited: Promise<{ code: number | null; stdout: string; stderr: string }>;
  /** Write one line to the process's stdin. */
  readonly send: (line: string) => void;
  /** Close stdin, which is how a stdio MCP client asks the server to stop. */
  readonly closeStdin: () => void;
  /** Signal the process the way `docker stop` does. */
  readonly terminate: () => void;
}

/**
 * How a `host` child ended. The signal is the discriminator the stop-path case needs: a child the
 * kernel stopped for us reports `code === null` and a signal, and a child that took the graceful
 * path reports a code and no signal.
 */
interface StopOutcome {
  /** Exit code, or `null` when a signal terminated the process. */
  readonly code: number | null;
  /** The signal that terminated the process, or `null` when it exited on its own. */
  readonly signal: NodeJS.Signals | null;
  /** Everything the child wrote to stdout. */
  readonly stdout: string;
  /** Everything the child wrote to stderr. */
  readonly stderr: string;
}

/** A spawned `host` child and the single promise that settles once it is gone. */
interface HostChild extends Observable {
  /** The child process, for delivering the signals a stop path must survive. */
  readonly child: ChildProcess;
  /** Resolves once the child is gone, after both streams closed. */
  readonly exited: Promise<StopOutcome>;
}

/**
 * The child {@link spawnCaptured} returns. All three stdio slots are pipes, so the stdin
 * {@link Running.send} writes to is never null.
 */
type PipedChild = ChildProcessByStdio<Writable, Readable, Readable>;

/** A spawned launcher child with its two output streams captured as they arrive. */
interface Captured {
  /** The child process itself. */
  readonly child: PipedChild;
  /** The exact command line the child was spawned with. */
  readonly argv: readonly string[];
  /** Everything the child has written to stdout so far. */
  readonly stdout: () => string;
  /** Everything the child has written to stderr so far. */
  readonly stderr: () => string;
}

/**
 * Spawn the launcher bundle with `args` and capture both streams. This is the one place that
 * decides how a launcher child is started, so the readiness cases, the stop-path cases and the
 * surface cases cannot drift on the build precondition or the stream wiring.
 *
 * @param args - argv after the launcher's own path.
 * @param cwd - The working directory the child runs in.
 * @param env - The child's environment; defaults to this process's own.
 * @returns The child and its captured streams.
 */
function spawnCaptured(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv = process.env): Captured {
  if (!existsSync(LAUNCHER)) {
    throw new Error(`${LAUNCHER} is missing, so the build has not run; run \`${BUILD_COMMAND}\``);
  }
  const argv = [process.execPath, LAUNCHER, ...args];
  const child = spawn(process.execPath, [LAUNCHER, ...args], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
  return { child, argv, stdout: () => stdout, stderr: () => stderr };
}

/** Start the launcher bundle with `args`, rooted at `cwd`. */
export function launch(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv = process.env): Running {
  const captured = spawnCaptured(args, cwd, env);
  const exited = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    captured.child.on("close", (code) => resolve({ code, stdout: captured.stdout(), stderr: captured.stderr() }));
  });
  return {
    argv: captured.argv,
    stdout: captured.stdout,
    stderr: captured.stderr,
    exited,
    send: (line) => void captured.child.stdin.write(`${line}\n`),
    closeStdin: () => captured.child.stdin.end(),
    terminate: () => void captured.child.kill("SIGTERM"),
  };
}

/** Run the launcher to completion, for the cases that only assert on the exit. */
export async function runToExit(
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return launch(args, cwd, env).exited;
}

/**
 * Spawn `<launcher> host --no-graph --port 0` and wait for ONE event — `close`, the same event
 * {@link launch} awaits, so stdout is complete when it is read — bounded by
 * {@link HOST_DEADLINE_MS}. `close` also carries the signal, which is what tells a graceful stop
 * apart from a death by default disposition.
 *
 * @param cwd - The working directory the child runs in.
 * @param env - The child's environment; defaults to this process's own.
 * @returns The child and its exit promise.
 */
export function spawnHostToExit(cwd: string, env: NodeJS.ProcessEnv = process.env): HostChild {
  const captured = spawnCaptured(["host", "--no-graph", "--port", "0"], cwd, env);
  const exited = new Promise<StopOutcome>((resolve, reject) => {
    const deadline = setTimeout(() => {
      captured.child.kill("SIGKILL");
      const seen = `stdout: ${captured.stdout()}; stderr: ${captured.stderr()}`;
      reject(new Error(`host did not exit within ${STOP_DEADLINE_MS}ms; ${seen}`));
    }, STOP_DEADLINE_MS);
    captured.child.once("close", (code, signal) => {
      clearTimeout(deadline);
      resolve({ code, signal, stdout: captured.stdout(), stderr: captured.stderr() });
    });
  });
  return { ...captured, exited };
}

/** The last {@link OUTPUT_TAIL_CHARS} characters of one of the child's streams. */
function outputTail(text: string): string {
  return text.length <= OUTPUT_TAIL_CHARS ? text : text.slice(text.length - OUTPUT_TAIL_CHARS);
}

/**
 * Build the expiry-failure error for one readiness wait: the time actually measured, the budget it
 * exceeded, the pattern it waited for, the exact command line, and a bounded, delimited tail of BOTH
 * streams. It has to be readable on its own, because the situation it describes is precisely the one
 * where the runner's generic timeout used to be the only thing anyone saw.
 *
 * EXPORTED SO THE PAYLOAD CAN BE PINNED WITHOUT A SPAWNED CHILD. The measurement is a PARAMETER, so
 * `test/readiness-expiry-diagnosis.test.ts` asserts the built text for a synthetic wait — instant
 * and deterministic — and deleting a field from this builder fails that file instead of leaving
 * every suite green.
 */
export function readinessBudgetExpired(input: {
  running: Observable;
  pattern: RegExp;
  measuredMs: number;
  budgetMs: number;
}): Error {
  const { running, pattern, measuredMs, budgetMs } = input;
  const stdout = running.stdout();
  const stderr = running.stderr();
  return new Error(
    [
      `the host never printed its readiness line: measured ${measuredMs}ms waiting, against a ${budgetMs}ms readiness budget and a ${GOVERNING_TEST_TIMEOUT_MS}ms test timeout`,
      `waited for: ${pattern.source}`,
      `spawned: ${running.argv.join(" ")}`,
      `child stdout (last ${OUTPUT_TAIL_CHARS} chars at most, ${stdout.length} in total):`,
      "<<<stdout",
      outputTail(stdout),
      "stdout>>>",
      `child stderr (last ${OUTPUT_TAIL_CHARS} chars at most, ${stderr.length} in total):`,
      "<<<stderr",
      outputTail(stderr),
      "stderr>>>",
    ].join("\n"),
  );
}

/**
 * Wait for `running.stdout()` to match `pattern`, or reject when it exits first or its readiness
 * budget expires.
 *
 * A fixed sleep would be a race in both directions: too short flakes on a loaded machine, too long
 * costs every run. The process's own output is the signal. The budget is
 * {@link READINESS_BUDGET_MS} unless the caller has a reason of its own — a case that makes several
 * such waits passes what is LEFT of its own deadline, so their sum cannot outlast the test timeout
 * either.
 */
async function waitForStdout(
  running: Observable,
  pattern: RegExp,
  readinessBudgetMs: number = READINESS_BUDGET_MS,
): Promise<RegExpMatchArray> {
  const startedAt = Date.now();
  const deadline = startedAt + readinessBudgetMs;
  for (;;) {
    const matched = running.stdout().match(pattern);
    if (matched !== null) return matched;
    const settled = await Promise.race([running.exited, new Promise((resolve) => setTimeout(resolve, 50))]);
    if (settled !== undefined && typeof settled === "object") {
      throw new Error(`the process exited before printing ${pattern}; stderr: ${running.stderr()}`);
    }
    if (Date.now() > deadline) {
      throw readinessBudgetExpired({ running, pattern, measuredMs: Date.now() - startedAt, budgetMs: readinessBudgetMs });
    }
  }
}

/**
 * The status the announced listener answers `/health` with.
 *
 * The three cases that need "the service really bound" ask the same question of the same route,
 * so the probe lives here with the rest of the launcher scaffolding and each case keeps its own
 * assertion and its own failure message.
 *
 * @param base - The base URL the child announced.
 * @returns The HTTP status of `GET <base>/health`.
 */
export async function healthStatus(base: string): Promise<number> {
  const response = await fetch(`${base}/health`);
  return response.status;
}

/**
 * The base URL the child announced, or `""` when it never announced one.
 *
 * The soft form exists for the cases that ASSERT the announcement — a case whose own assertion
 * carries the child's stderr reads better than a helper that throws its own message first.
 *
 * @param running - The spawned child.
 * @returns The announced base URL, or `""`.
 */
export async function announcedOrEmpty(running: Observable): Promise<string> {
  return waitForStdout(running, READY_LINE).then((matched) => matched[1] as string, () => "");
}

/**
 * Wait for the child to announce the listener it bound, or reject with a diagnosis that names the
 * measured wait, the budget it exceeded and what the child said meanwhile.
 *
 * The expiry message is the inner one on purpose: it carries the numbers. Wrapping it in a softer
 * "never announced a listener" line is how the measurement got lost before.
 *
 * @param running - The spawned child.
 * @param readinessBudgetMs - The budget this wait is measured against; defaults to
 *   {@link READINESS_BUDGET_MS}, and a case that makes several waits passes what is left of its own.
 * @returns The base URL the child announced.
 */
export async function waitForReady(
  running: Observable,
  readinessBudgetMs: number = READINESS_BUDGET_MS,
): Promise<string> {
  const matched = await waitForStdout(running, READY_LINE, readinessBudgetMs);
  return matched[1] as string;
}

/** A host booted against a database with no Stack named, and the listener it announced. */
interface DatabaseBoot {
  /** The running child, for the case's `finally` block to stop. */
  readonly running: Running;
  /** The base URL it announced, or `""` when it never announced one. */
  readonly announced: string;
}

/**
 * Boot `host --port 0` against `databaseUrl` with NO Stack named — the shape a first deployment
 * has, and the only one where the boot's own resolution and the process environment can disagree.
 *
 * The launch and the readiness wait are the same in every case that needs that shape; what each
 * case asserts about the boot stays in the case.
 *
 * @param cwd - The checkout the child runs in.
 * @param databaseUrl - The throwaway database the boot is pointed at.
 * @returns The running child and the base URL it announced.
 */
export async function launchDatabaseHost(cwd: string, databaseUrl: string): Promise<DatabaseBoot> {
  const running = launch(["host", "--port", "0"], cwd, {
    ...process.env,
    [AKS_DATABASE_URL_ENV_VAR]: databaseUrl,
    [AKS_STACK_ID_ENV_VAR]: "",
  });
  return { running, announced: await announcedOrEmpty(running) };
}

/**
 * One pending candidate, well-formed enough that the FILE queue counts and lists it.
 *
 * A real record rather than a malformed file: a malformed file is skipped by the file reader too,
 * so it could not tell "the row queue answered" apart from "the file queue answered and dropped
 * what it found".
 */
const PLANTED_CANDIDATE = JSON.stringify({
  id: "planted-1",
  title: "Planted",
  slug: "planted",
  summary: "",
  sources: [],
  body: "---\ntitle: Planted\n---\n\nBody.\n",
  generatedAt: "2026-01-01T00:00:00.000Z",
  reviewMode: "forced",
  heldReasons: [{ code: "manual-review-requested" }],
});

/**
 * Leave one pending candidate in the checkout, the way any file-mode compile does.
 *
 * @param root - The project root the child is started in.
 */
export async function plantFileCandidate(root: string): Promise<void> {
  const candidatesDir = path.join(root, ".llmwiki", "candidates");
  await mkdir(candidatesDir, { recursive: true });
  await writeFile(path.join(candidatesDir, "planted-1.json"), PLANTED_CANDIDATE);
}
