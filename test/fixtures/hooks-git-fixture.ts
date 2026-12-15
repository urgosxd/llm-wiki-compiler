/**
 * @file test/fixtures/hooks-git-fixture.ts
 * @description The ONE copy of the hermetic `git init` fixture preamble the hook-chain suites
 * share: the repository root, the hooks directory, one child-process runner, the temp-directory
 * registry and the `git init` plus identity every one of those fixtures needs.
 *
 * ## Why it exists
 *
 * `test/hooks-wiring.test.ts` and `test/pre-merge-commit-gate.test.ts` both build a throwaway
 * repository under `os.tmpdir()` and spawn `git` in it with isolated git config and this runner's
 * Node first on `PATH`. Two copies of that preamble were a measured clone group — `fallow:ci`
 * reported `1 duplication introduced`, 11 lines, 2 instances, with 0 inherited. The reason to
 * remove it is the repository's rule about shared facts, not the detector: a second copy is where
 * the two suites start disagreeing about what "hermetic" means.
 *
 * ## Not named `*.test.ts`, and that name is load-bearing
 *
 * `scripts/test-partition.ts` collects every `*.test.ts` under `test/` and hands it to
 * `vitest run`, classifying by SOURCE: a file containing a spawn pattern goes to the integration
 * tier. This file contains one. Named `*.test.ts` it would be handed to vitest with no suite in
 * it and the run would fail with "No test suite found", so the `.ts` name is the guard, not a
 * convention. `node scripts/test-partition.ts integration` lists neither this file nor a suite
 * count for it.
 *
 * ## The caller's shell is scrubbed
 *
 * {@link run} DELETES {@link SCRUBBED_ENV} from the environment it hands a child, because those two
 * variables decide a fallow gate's verdict: an exported `FALLOW_CI_REQUIRE_DISTINCT_BASE=1` turns
 * `scripts/fallow-ci.sh` fatal on the `base == HEAD` shape a merge hook structurally has, and an
 * exported `FALLOW_BASE` moves the comparison base a report names. A suite whose verdict follows the
 * developer's shell is not hermetic, and one of these suites asserts an exact refusal message that
 * either variable could change. A case that wants a non-default value must pass it through
 * `extraEnv`, which is layered last; `test/hooks-wiring.test.ts` exercises that path with
 * `SKIP_GIT_HOOKS_WIRING`.
 *
 * ## What is shared, and what is deliberately not
 *
 * Shared: {@link REPO_ROOT}, {@link HOOKS_DIR}, {@link run} (one child-process contract: isolated
 * global and system git config, this runner's Node first on `PATH`, `extraEnv` layered last),
 * {@link createTempDir} with {@link cleanupTempDirs}, and {@link initFixtureRepo}.
 *
 * NOT shared, on purpose: how each suite POPULATES its fixture. `test/hooks-wiring.test.ts` copies
 * whatever the repository index lists under `.husky`, so a hook committed later lands in its
 * fixtures without anyone extending a list. `test/pre-merge-commit-gate.test.ts` copies the exact
 * files it is about and replaces the commit gate with a stub. Those are two different intents —
 * "the whole committed chain" and "the two files under test" — and pooling them would make each
 * suite copy what it does not assert.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Repository root: the source of every file a fixture copies.
 *
 * Built from `path`, NOT from `new URL("../..", import.meta.url)`. Fallow reads the base string of
 * a `new URL(...)` call as a module specifier, so the URL form makes the audit report an unresolved
 * import `"../.."` for this file — and whether that finding appears depends on whether the root
 * package's `main` target (`dist/index.js`) happens to exist, because the specifier then resolves
 * through `package.json` instead of failing. That is why the finding was invisible in a built
 * worktree and fatal in a fresh checkout, and it refused a merge commit. This form hands the
 * analyzer no specifier at all.
 */
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The committed hooks directory git is pointed at through `core.hooksPath`. */
export const HOOKS_DIR = ".husky";

/** A path that does not exist, used to shadow the developer's global git config. */
const NO_GLOBAL_GITCONFIG = path.join(os.tmpdir(), "hook-fixture-no-global-gitconfig");

/**
 * Ambient variables a child must never inherit: each one changes what a fallow gate concludes.
 *
 * Deleted rather than blanked, so a reader of the child's environment cannot mistake an empty
 * string — which several shell scripts treat as set — for the caller's intent.
 */
const SCRUBBED_ENV: readonly string[] = ["FALLOW_BASE", "FALLOW_CI_REQUIRE_DISTINCT_BASE"];

/** One finished child process, reduced to what these assertions read. */
export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Every temp directory a suite created and has not yet removed. */
const tempDirs: string[] = [];

/**
 * Create one temp directory, registered for removal.
 * @param prefix - Name prefix, so a stray directory on disk says which suite made it.
 * @returns The absolute path of the new directory.
 */
export function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** Remove every registered temp directory. Suites call this from `afterEach`. */
export function cleanupTempDirs(): void {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/**
 * Run one child process in `cwd`, with isolated git config and this runner's Node.
 *
 * `extraEnv` is layered last so a case can set exactly the variable it is about — including one of
 * {@link SCRUBBED_ENV}, which is the only way to reach a child. The rest of the inherited
 * environment is passed through because `git` and `node` need it to start at all; nothing the
 * verdict depends on is inherited by name — the git config paths are overwritten here, the gate
 * variables are deleted by {@link childEnvironment}, and the `node` a hook resolves is pinned by
 * the caller to `process.execPath`.
 */
export function run(
  command: string,
  args: readonly string[],
  cwd: string,
  extraEnv: Readonly<Record<string, string>> = {},
): RunResult {
  const result = spawnSync(command, [...args], {
    cwd,
    encoding: "utf8",
    timeout: 20_000,
    env: childEnvironment(extraEnv),
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/**
 * The environment one child sees: the caller's, minus the gate variables, plus the fixture's own.
 * @param extraEnv - The case's explicit values, applied last so they always win.
 * @returns An environment object safe to hand to `spawnSync`.
 */
function childEnvironment(extraEnv: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const inherited: NodeJS.ProcessEnv = { ...process.env };
  for (const name of SCRUBBED_ENV) delete inherited[name];
  const nodeBin = path.dirname(process.execPath);
  return {
    ...inherited,
    PATH: `${nodeBin}${path.delimiter}${inherited.PATH ?? ""}`,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: NO_GLOBAL_GITCONFIG,
    ...extraEnv,
  };
}

/** A `git` invocation bound to one fixture directory. */
export type GitRunner = (args: readonly string[]) => RunResult;

/**
 * Bind `git` to a fixture directory.
 * @param dir - The fixture's absolute path.
 * @returns A runner the suite's cases call with their git arguments.
 */
export function gitRunner(dir: string): GitRunner {
  return (args) => run("git", args, dir);
}

/**
 * `git init` on `main`, plus the identity every fixture commit needs and nothing else.
 *
 * The branch is named because both suites reason about `main` explicitly, and the default branch
 * of whichever git is on `PATH` is not something a hermetic fixture may depend on. Signing is off
 * because a developer's global `commit.gpgsign` is not what these suites assert.
 * @param git - The runner for the directory being initialised.
 */
export function initFixtureRepo(git: GitRunner): void {
  git(["init", "-q", "-b", "main", "."]);
  git(["config", "--local", "user.email", "fixture@example.test"]);
  git(["config", "--local", "user.name", "hook fixture"]);
  git(["config", "--local", "commit.gpgsign", "false"]);
}
