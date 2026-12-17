/**
 * @file Make an unwired commit gate refuse instead of passing silently.
 *
 * ## The defect this exists for
 *
 * `core.hooksPath` is repository config: it lives in `.git/config`, is shared by every
 * worktree of a clone, and is not committed. Husky's installer used to point it at
 * `.husky/_`, a directory that only `prepare: husky` creates. In a fresh worktree, and
 * in any worktree whose install had not run, the config named a directory that did not
 * exist — and git runs nothing when the directory is absent, exits 0, and the commit
 * lands. That is a gate that appears to exist and does not, which is the worst shape a
 * control can take: every "the commit passed the hook" claim from such a checkout was
 * false.
 *
 * Git runs hooks from exactly two places, `core.hooksPath` and `$GIT_DIR/hooks`, and
 * both are local per-clone state. No committed file can gate the first commit of a
 * fresh clone, so this script does not pretend to: it guarantees that a checkout
 * sharing this repository's config names a COMMITTED directory, and that the install
 * path verifies the wiring instead of assuming it.
 *
 * ## Two modes, one verifier
 *
 * `--install` (also the default) writes `core.hooksPath` to the committed hooks
 * directory and then verifies. `--verify` changes nothing and reports. The verify step
 * is the only implementation of the checks; `.husky/commit-msg` calls it, `prepare`
 * calls it, and nobody reimplements it in shell.
 *
 * ## Failure is loud and is not a stack trace
 *
 * Every refusal prints one line to stderr and exits {@link EXIT_UNWIRED}. A checkout
 * that is not a git work tree, or where `git` cannot run, is unwired state: the gate
 * cannot be proven, so it refuses rather than passing.
 *
 * ## Read-only apart from one config value
 *
 * The only write in this file is `git config --local core.hooksPath`; every other check
 * stats the file system. There is no watcher, no scheduler and no observation side —
 * the property is "a commit cannot silently skip the gate", and a background process
 * would be a second thing that can break silently.
 *
 * ## One deliberate opt-out, and it is not "git is missing"
 *
 * An IMAGE build has nothing to wire: the build context carries no `.git`
 * (`.dockerignore:22`), so `prepare` would refuse and fail `docker build`. The fix is an
 * explicit flag the caller sets (`SKIP_GIT_HOOKS_WIRING=1`, set by `Dockerfile`), never the
 * ambient absence of a work tree — a developer machine whose git could not be found must
 * keep REFUSING, because silence there is a gate quietly lost, which is the defect above.
 * The flag is honoured by `--install` only. `--verify` is what `.husky/commit-msg` calls,
 * so a flag that could silence it would be the fail-open gate this file exists to refuse.
 */
import { spawnSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import path from "node:path";

/** The committed directory the gate must live in, relative to the work-tree top. */
const HOOKS_DIR = ".husky";

/** Every hook the gate needs. Git skips — silently — any of them it cannot run. */
const REQUIRED_HOOKS = ["pre-commit", "pre-push", "commit-msg", "post-checkout"] as const;

/** Exit status for "the gate is not wired": the commit or install must stop. */
const EXIT_UNWIRED = 1;

/** Exit status for an unusable command line. */
const EXIT_USAGE = 2;

/** Any of these bits makes a file executable for git, which uses `access(X_OK)`. */
const EXECUTABLE_BITS = 0o111;

/** The one line a caller sees for an argument this script does not take. */
const USAGE = "usage: node scripts/hooks-wiring.ts [--install | --verify]";

/**
 * The explicit, build-only opt-out variable, and the only value that means "skip".
 *
 * Set by the `Dockerfile` build stage, whose context carries no `.git` and therefore no
 * gate to wire. Any other value — including `0` — leaves the install behaving normally.
 */
const SKIP_ENV = "SKIP_GIT_HOOKS_WIRING";
const SKIP_ENV_VALUE = "1";

/** The one line printed when that opt-out suppresses an install, so the skip is visible. */
const SKIP_MESSAGE = `hooks: ${SKIP_ENV}=${SKIP_ENV_VALUE}, so this install wires NO commit gate; an image build has no git work tree to wire.`;

/** How long any single git invocation may take before it is killed, in milliseconds. */
const GIT_TIMEOUT_MS = 15_000;

/** The refusal for an unset value: the fresh-clone state, and the one that fails open. */
const NOT_SET_MESSAGE =
  'hooks: core.hooksPath is not set, so git runs no commit gate. Run "node scripts/hooks-wiring.ts" (or "pnpm install") in the work tree.';

/** The two flags this script takes, and the mode each one selects. */
const MODES: ReadonlyMap<string, Mode> = new Map([
  ["--install", "install"],
  ["--verify", "verify"],
]);

/** What `verify` decides the caller's arguments ask for. */
type Mode = "install" | "verify";

/** One finished git process, reduced to what the checks read. */
interface GitResult {
  status: number | null;
  stdout: string;
  stderr: string;
  /** `spawnSync`'s own message when `git` could not be started at all; empty when it ran. */
  failure: string;
}

/** The work-tree top, or the one-line reason no work tree could be resolved. */
type WorkTree = { ok: true; top: string } | { ok: false; message: string };

/** One refusal message, already complete and brand-prefixed. */
type Problem = string | null;

/**
 * Resolve the work-tree top, which is what a relative `core.hooksPath` resolves against.
 * @param cwd - Directory to ask git about.
 * @returns The top level, or a refusal message when git cannot answer.
 */
function readWorkTreeTop(cwd: string): WorkTree {
  const result = runGit(["rev-parse", "--show-toplevel"], cwd);
  const top = result.stdout.trim();
  if (result.status === 0 && top !== "") return { ok: true, top };
  const detail = gitDetail(result);
  return {
    ok: false,
    message: `hooks: ${cwd} is not a git work tree (${detail}), so no commit gate can be wired here.`,
  };
}

/**
 * Read the effective `core.hooksPath`.
 * @param cwd - Directory to ask git about; local config wins, as git resolves it.
 * @returns The configured value, or `null` when it is unset or empty.
 */
function readHooksPath(cwd: string): string | null {
  const result = runGit(["config", "--get", "core.hooksPath"], cwd);
  const value = result.stdout.trim();
  return result.status === 0 && value !== "" ? value : null;
}

/**
 * Resolve a configured hooks path to the real directory it names.
 * @param top - Work-tree top; a relative value is resolved against it, as git does.
 * @param value - The configured `core.hooksPath` value.
 * @returns The symlink-resolved directory, or `null` when it is missing or not a directory.
 */
function resolveDirectory(top: string, value: string): string | null {
  const candidate = path.isAbsolute(value) ? value : path.resolve(top, value);
  try {
    const real = realpathSync(candidate);
    return statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

/**
 * True when `directory` is the work-tree top or lies inside it.
 * @param top - Symlink-resolved work-tree top.
 * @param directory - Symlink-resolved hooks directory.
 */
function isInside(top: string, directory: string): boolean {
  return directory === top || directory.startsWith(`${top}${path.sep}`);
}

/**
 * Find the first required hook git would skip.
 * @param top - Symlink-resolved work-tree top, used to name the hook repository-relatively.
 * @param hooksDir - Symlink-resolved hooks directory.
 * @returns The refusal message, or `null` when every required hook is runnable.
 */
function findHookProblem(top: string, hooksDir: string): Problem {
  for (const hook of REQUIRED_HOOKS) {
    const file = path.join(hooksDir, hook);
    const relPath = path.relative(top, file).split(path.sep).join("/");
    let mode: number;
    try {
      mode = statSync(file).mode;
    } catch {
      return `hooks: ${relPath} is missing, so git would skip it and the commit gate would not run.`;
    }
    if ((mode & EXECUTABLE_BITS) === 0) return `hooks: ${relPath} is not executable, so git would skip it.`;
  }
  return null;
}

/**
 * Check the chain once the work-tree top is known.
 * @param top - Work-tree top; a relative `core.hooksPath` resolves against it, as git does.
 * @param cwd - Directory to read the config from.
 * @returns The refusal message, or `null` when git would run the gate.
 */
function findChainProblem(top: string, cwd: string): Problem {
  const value = readHooksPath(cwd);
  if (value === null) return NOT_SET_MESSAGE;
  const hooksDir = resolveDirectory(top, value);
  if (hooksDir === null) {
    return `hooks: core.hooksPath names "${value}", which is not a directory in this work tree, so git runs no commit gate.`;
  }
  const realTop = realDirectory(top);
  if (!isInside(realTop, hooksDir)) {
    return `hooks: core.hooksPath names "${value}", which is outside the work tree; the gate must live in the repository.`;
  }
  return findHookProblem(realTop, hooksDir);
}

/**
 * Check the whole chain: config set, names a directory inside this work tree, and every
 * required hook present and executable there.
 * @param cwd - Directory the gate is being verified for.
 * @returns The refusal message, or `null` when git would run the gate.
 */
function verify(cwd: string): Problem {
  const tree = readWorkTreeTop(cwd);
  return tree.ok ? findChainProblem(tree.top, cwd) : tree.message;
}

/**
 * Point `core.hooksPath` at the committed hooks directory, then verify the result.
 * @param cwd - Directory the gate is being installed for.
 * @returns The refusal message, or `null` when the chain is wired and runnable.
 */
function install(cwd: string): Problem {
  const tree = readWorkTreeTop(cwd);
  if (!tree.ok) return tree.message;
  const written = runGit(["config", "--local", "core.hooksPath", HOOKS_DIR], tree.top);
  if (written.status !== 0) {
    const detail = gitDetail(written);
    return `hooks: could not set core.hooksPath to ${HOOKS_DIR} in ${tree.top} (${detail}).`;
  }
  return verify(tree.top);
}

/**
 * Read the caller's mode.
 * @param argv - Arguments after the script path.
 * @returns The mode, or `null` for an unknown flag or an unexpected positional argument.
 */
function parseMode(argv: readonly string[]): Mode | null {
  if (argv.length > 1) return null;
  const [flag] = argv;
  if (flag === undefined) return "install";
  return MODES.get(flag) ?? null;
}

/**
 * Read the caller's install opt-out.
 *
 * Keyed on the flag and not on the absence of git on purpose: "no work tree here" is the
 * state a normal checkout also reaches when git cannot be found, and refusing there is
 * what keeps a lost gate loud.
 * @param env - The process environment.
 * @returns True when the caller explicitly asked for an install that wires nothing.
 */
function skipRequested(env: Readonly<Record<string, string | undefined>>): boolean {
  return env[SKIP_ENV] === SKIP_ENV_VALUE;
}

/**
 * Install, or honour the caller's explicit opt-out of wiring anything at all.
 *
 * The opt-out lives HERE and nowhere else, on the install path alone. `--verify` is what
 * `.husky/commit-msg` runs and it is dispatched straight to `verify`, so no value of the
 * flag can route a gate through this function: that is the whole difference between a
 * build stage that has nothing to wire and a gate that was quietly silenced.
 * @param cwd - The directory the caller wants wired.
 * @returns Null when the run is fine (wired, or deliberately skipped), else the refusal.
 */
function installHonouringOptOut(cwd: string): string | null {
  if (!skipRequested(process.env)) return install(cwd);
  process.stderr.write(`${SKIP_MESSAGE}\n`);
  return null;
}

/**
 * Command entry: install-then-verify, or verify only.
 * @param argv - Arguments after the script path.
 * @returns The process exit status.
 */
function main(argv: readonly string[]): number {
  const mode = parseMode(argv);
  if (mode === null) {
    process.stderr.write(`${USAGE}\n`);
    return EXIT_USAGE;
  }
  const problem = mode === "verify" ? verify(process.cwd()) : installHonouringOptOut(process.cwd());
  if (problem === null) return 0;
  process.stderr.write(`${problem}\n`);
  return EXIT_UNWIRED;
}

/**
 * Symlink-resolve a directory that is known to exist, falling back to its lexical path.
 * @param directory - Any existing directory.
 */
function realDirectory(directory: string): string {
  try {
    return realpathSync(directory);
  } catch {
    return path.resolve(directory);
  }
}

/**
 * Run git without a shell and without inheriting anything but the caller's environment.
 * @param args - Arguments to git.
 * @param cwd - Directory to run in.
 */
function runGit(args: readonly string[], cwd: string): GitResult {
  const result = spawnSync("git", [...args], { cwd, encoding: "utf8", timeout: GIT_TIMEOUT_MS });
  return {
    status: result.status,
    stdout: text(result.stdout),
    stderr: text(result.stderr),
    failure: text(result.error?.message),
  };
}

/**
 * A child's text output, with a child that produced none reported as empty.
 * @param value - `spawnSync` output, absent when the child never started.
 */
function text(value: string | undefined): string {
  return value ?? "";
}

/**
 * First line of git's own diagnostic, for use inside a one-line refusal.
 * @param stderr - git's stderr.
 */
function firstLine(stderr: string): string {
  return stderr.trim().split("\n")[0]?.trim() ?? "";
}

/**
 * The most specific reason a git invocation failed, never empty.
 *
 * A spawn failure is preferred over stderr because it is the case stderr cannot
 * describe: `git` is not installed, so there is no diagnostic to quote.
 * @param result - A finished git process.
 */
function gitDetail(result: GitResult): string {
  if (result.failure !== "") return result.failure;
  return firstLine(result.stderr) || "git reported no diagnostic";
}

process.exitCode = main(process.argv.slice(2));
