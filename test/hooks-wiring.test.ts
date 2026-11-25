/**
 * @file test/hooks-wiring.test.ts
 * @description Pins the fail-closed hook wiring: a checkout whose commit gate is not
 * wired must REFUSE the commit instead of running zero hooks and reporting success.
 *
 * Spec: odd/tasks/fix-husky-gate-fails-open.md — S1, S2, S5, S6.
 *
 * ## Tier: spawned-process (integration)
 *
 * Every case starts real processes — `git`, and this repository's own wiring script —
 * in a `git init` fixture under `os.tmpdir()`. Nothing here inspects the script's
 * internals for behaviour: the assertions are the child's exit status, its exact
 * stderr, whether a hook observably ran, and whether the commit actually landed. The
 * one exception is the S6 test, which is deliberately source-level: "no watcher, no
 * scheduler, no observation side" is a property of the whole file, and a whitelist is
 * how it stays true rather than how it is demonstrated.
 *
 * ## Why the fixtures are hermetic
 *
 * A fixture is a fresh `git init` that copies the committed hook files and the wiring
 * script out of this repository. It never touches the live clone, never adds a
 * worktree to it, and never reads git history or a fixed commit from it. Global and
 * system git config are isolated so a developer's machine cannot decide the verdict,
 * and the hooks' `node` is this runner's Node, not whatever PATH happens to hold.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";

/** Repository root: the source of every file a fixture copies. */
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The wiring script, relative to a work-tree top (both here and in a fixture). */
const WIRING_SCRIPT = "scripts/hooks-wiring.ts";

/** The committed hooks directory `core.hooksPath` must name. */
const HOOKS_DIR = ".husky";

/** Every hook the gate needs; git silently skips any of them that is unusable. */
const REQUIRED_HOOKS = ["pre-commit", "pre-push", "commit-msg"] as const;

/** The unwired exit status the wiring script and the guard hook must produce. */
const EXIT_UNWIRED = 1;

/** The exit status a command line the script does not take must produce. */
const EXIT_USAGE = 2;

/** The value that IS the reported defect: husky's uncommitted shim directory. */
const MISSING_DIRECTORY_VALUE = ".husky/_";

/** The one line the script prints for an argument it does not take. */
const USAGE_LINE = "usage: node scripts/hooks-wiring.ts [--install | --verify]";

/**
 * The explicit, build-only opt-out. `Dockerfile` sets it for the build stage's install,
 * where the context carries no `.git` (`.dockerignore:22`) and there is no gate to wire.
 */
const SKIP_ENV = "SKIP_GIT_HOOKS_WIRING";

/** The one line the script prints when that opt-out suppresses the install. */
const SKIP_MESSAGE =
  "hooks: SKIP_GIT_HOOKS_WIRING=1, so this install wires NO commit gate; an image build has no git work tree to wire.";

/** Machine-readable path the fixture's stub `pre-commit` writes when git runs it. */
const MARKER_NAME = "hook-ran";

/** A path that does not exist, used to shadow the developer's global git config. */
const NO_GLOBAL_GITCONFIG = path.join(os.tmpdir(), "hooks-wiring-no-global-gitconfig");

/*
 * The exact messages, duplicated here on purpose: a test that imported them from the
 * implementation could not notice the implementation changing them.
 */
const NOT_SET_MESSAGE =
  'hooks: core.hooksPath is not set, so git runs no commit gate. Run "node scripts/hooks-wiring.ts" (or "pnpm install") in the work tree.';
const MISSING_PRE_COMMIT_MESSAGE =
  "hooks: .husky/pre-commit is missing, so git would skip it and the commit gate would not run.";
const NOT_EXECUTABLE_PRE_COMMIT_MESSAGE =
  "hooks: .husky/pre-commit is not executable, so git would skip it.";

/** The refusal for a configured value that names no directory, with the value quoted back. */
function notADirectoryMessage(value: string): string {
  return `hooks: core.hooksPath names "${value}", which is not a directory in this work tree, so git runs no commit gate.`;
}

/** The refusal for a configured value that resolves outside the work tree. */
function outsideTreeMessage(value: string): string {
  return `hooks: core.hooksPath names "${value}", which is outside the work tree; the gate must live in the repository.`;
}

/** One finished child process, reduced to what these assertions read. */
interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** A hermetic `git init` fixture holding a copy of the committed hook chain. */
interface Fixture {
  dir: string;
  marker: string;
  git: (args: readonly string[]) => RunResult;
  commit: (message: string) => RunResult;
  verify: () => RunResult;
  install: () => RunResult;
  wiring: (args: readonly string[], extraEnv?: Readonly<Record<string, string>>) => RunResult;
  setHooksPath: (value: string) => RunResult;
  state: () => { commits: string; porcelain: string };
}

const tempDirs: string[] = [];

/**
 * Run one child process in `cwd`, with isolated git config and this runner's Node.
 *
 * `extraEnv` is layered last so a case can set exactly the variable it is about; the
 * inherited environment is not trusted to be empty, so nothing else is inherited by name.
 */
function run(
  command: string,
  args: readonly string[],
  cwd: string,
  extraEnv: Readonly<Record<string, string>> = {},
): RunResult {
  const nodeBin = path.dirname(process.execPath);
  const result = spawnSync(command, [...args], {
    cwd,
    encoding: "utf8",
    timeout: 20_000,
    env: {
      ...process.env,
      PATH: `${nodeBin}${path.delimiter}${process.env.PATH ?? ""}`,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: NO_GLOBAL_GITCONFIG,
      ...extraEnv,
    },
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** Commit count as text, with an unborn HEAD reported as `0` rather than as a failure. */
function commitCount(dir: string): string {
  const result = run("git", ["rev-list", "--count", "HEAD"], dir);
  return result.status === 0 ? result.stdout.trim() : "0";
}

/** Write an executable stub hook that records that git ran it. */
function writeStubHook(dir: string, name: string, marker: string): void {
  const file = path.join(dir, HOOKS_DIR, name);
  writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' '${name}' >> '${marker}'\n`);
  chmodSync(file, 0o755);
}

/**
 * Copy every committed file under `.husky` into `target`, recreating parents and mode.
 *
 * The list comes from this repository's INDEX, not from a hand-written one: a hook or a
 * helper committed later has to land in the fixture without anyone remembering to extend
 * a list here. A copy that named a subset is exactly how `commit-msg` came to source a
 * `.husky/lib/node-runtime.sh` its fixtures did not have, one file away from the
 * fail-open this whole suite exists to refuse. The fixture is a fresh `git init`, so its
 * own index is empty and the list has to come from the repository it copies from.
 */
function copyCommittedHooks(target: string): void {
  const listed = run("git", ["ls-files", HOOKS_DIR], REPO_ROOT);
  if (listed.status !== 0) {
    throw new Error(`git ls-files ${HOOKS_DIR} failed (${listed.status}): ${listed.stderr.trim()}`);
  }
  for (const relPath of listed.stdout.split("\n").filter((entry) => entry !== "")) {
    const source = path.join(REPO_ROOT, relPath);
    const file = path.join(target, relPath);
    mkdirSync(path.dirname(file), { recursive: true });
    copyFileSync(source, file);
    chmodSync(file, statSync(source).mode);
  }
}

/** Create a fresh fixture: `git init`, identity, the real guard, stub sibling hooks. */
function createFixture(): Fixture {
  const dir = mkdtempSync(path.join(os.tmpdir(), "hooks-wiring-"));
  tempDirs.push(dir);
  const marker = path.join(dir, MARKER_NAME);
  mkdirSync(path.join(dir, "scripts"), { recursive: true });
  copyFileSync(path.join(REPO_ROOT, WIRING_SCRIPT), path.join(dir, WIRING_SCRIPT));
  // The whole committed hook chain, helper included; the two expensive siblings are then
  // replaced with stubs whose only job is to record that git ran them.
  copyCommittedHooks(dir);
  writeStubHook(dir, "pre-commit", marker);
  writeStubHook(dir, "pre-push", marker);
  const git = (args: readonly string[]): RunResult => run("git", args, dir);
  const wiring = (args: readonly string[], extraEnv: Readonly<Record<string, string>> = {}): RunResult =>
    run(process.execPath, [WIRING_SCRIPT, ...args], dir, extraEnv);
  git(["init", "-q", "."]);
  git(["config", "--local", "user.email", "fixture@example.test"]);
  git(["config", "--local", "user.name", "hooks-wiring fixture"]);
  git(["config", "--local", "commit.gpgsign", "false"]);
  // git's own "hook was ignored" advice is two extra stderr lines on the case that is ABOUT
  // an ignored hook; the guard's message is the verdict under test, so the advice is off.
  git(["config", "--local", "advice.ignoredHook", "false"]);
  // Wired by default: the fixture's subject is a chain that git WOULD run, so a case
  // that wants the unwired state unsets this explicitly (see the install test).
  git(["config", "--local", "core.hooksPath", HOOKS_DIR]);
  return {
    dir,
    marker,
    git,
    commit: (message: string) => git(["commit", "--allow-empty", "-m", message]),
    verify: () => wiring(["--verify"]),
    install: () => wiring(["--install"]),
    wiring,
    setHooksPath: (value: string) => git(["config", "--local", "core.hooksPath", value]),
    state: () => ({ commits: commitCount(dir), porcelain: git(["status", "--porcelain"]).stdout }),
  };
}

/**
 * A directory OUTSIDE any fixture, holding copies of the committed hooks.
 *
 * The hooks are present and executable there on purpose: the only thing wrong with that
 * location is that it is not in the repository.
 */
function createOutsideHooks(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "hooks-outside-"));
  tempDirs.push(dir);
  copyCommittedHooks(dir);
  return dir;
}

/** Attempt a commit that MUST be refused, and assert it left the repository untouched. */
function expectRefusedCommit(fixture: Fixture, message: string): void {
  const before = fixture.state();
  const attempt = fixture.commit("must be refused");
  const after = fixture.state();
  expect(attempt.status).toBe(EXIT_UNWIRED);
  expect(attempt.stderr).toBe(`${message}\n`);
  expect(before.commits).toBe("0");
  expect(after.commits).toBe(before.commits);
  expect(after.porcelain).toBe(before.porcelain);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * A directory that is NOT a git work tree, holding only the wiring script in `scripts/`.
 *
 * This is the image's `/app` at install time: `prepare` runs
 * `node scripts/hooks-wiring.ts`, the script is in the context, and no `.git` is, because
 * `.dockerignore:22` excludes it. The fixture asserts its own premise rather than assuming
 * `os.tmpdir()` is outside every repository on the machine running the suite.
 */
function createNonGitDirectory(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "hooks-nogit-"));
  tempDirs.push(dir);
  mkdirSync(path.join(dir, "scripts"), { recursive: true });
  copyFileSync(path.join(REPO_ROOT, WIRING_SCRIPT), path.join(dir, WIRING_SCRIPT));
  const top = run("git", ["rev-parse", "--show-toplevel"], dir);
  if (top.status === 0) throw new Error(`fixture ${dir} is inside a git work tree (${top.stdout.trim()})`);
  return dir;
}

it("names a committed hooks directory in this checkout", () => {
  const configured = run("git", ["config", "--get", "core.hooksPath"], REPO_ROOT);
  expect(configured.status).toBe(0);
  expect(configured.stdout.trim()).toBe(HOOKS_DIR);
  for (const hook of REQUIRED_HOOKS) {
    const relPath = `${HOOKS_DIR}/${hook}`;
    expect(existsSync(path.join(REPO_ROOT, relPath)), `${relPath} is missing`).toBe(true);
    expect(run("git", ["ls-files", "--error-unmatch", relPath], REPO_ROOT).status, `${relPath} is not committed`).toBe(0);
    expect(statSync(path.join(REPO_ROOT, relPath)).mode & 0o111, `${relPath} is not executable`).not.toBe(0);
  }
  const verified = run(process.execPath, [WIRING_SCRIPT, "--verify"], REPO_ROOT);
  expect(verified.stderr).toBe("");
  expect(verified.status).toBe(0);
});

it("refuses the commit when pre-commit is missing (the ungated case)", () => {
  const fixture = createFixture();
  rmSync(path.join(fixture.dir, HOOKS_DIR, "pre-commit"));
  expectRefusedCommit(fixture, MISSING_PRE_COMMIT_MESSAGE);
});

it("refuses the commit when pre-commit is not executable", () => {
  const fixture = createFixture();
  chmodSync(path.join(fixture.dir, HOOKS_DIR, "pre-commit"), 0o644);
  expectRefusedCommit(fixture, NOT_EXECUTABLE_PRE_COMMIT_MESSAGE);
  expect(existsSync(fixture.marker)).toBe(false);
});

it("refuses an unwired checkout, then gates it after install", () => {
  const fixture = createFixture();
  expect(fixture.git(["config", "--local", "--unset", "core.hooksPath"]).status).toBe(0);
  expect(fixture.git(["config", "--get", "core.hooksPath"]).status).not.toBe(0);
  const refused = fixture.verify();
  expect(refused.status).toBe(EXIT_UNWIRED);
  expect(refused.stderr).toBe(`${NOT_SET_MESSAGE}\n`);
  expect(refused.stdout).toBe("");
  expect(fixture.install().status).toBe(0);
  expect(fixture.git(["config", "--get", "core.hooksPath"]).stdout.trim()).toBe(HOOKS_DIR);
  const verified = fixture.verify();
  expect(verified.stderr).toBe("");
  expect(verified.status).toBe(0);
  expect(fixture.commit("now gated").status).toBe(0);
  expect(readFileSync(fixture.marker, "utf8")).toBe("pre-commit\n");
});

it("reports a missing hooks directory AND leaves the commit UNGATED — the residual no committed file can close", () => {
  const fixture = createFixture();
  fixture.setHooksPath(MISSING_DIRECTORY_VALUE);
  const refused = fixture.verify();
  expect(refused.status).toBe(EXIT_UNWIRED);
  expect(refused.stderr).toBe(`${notADirectoryMessage(MISSING_DIRECTORY_VALUE)}\n`);
  expect(refused.stdout).toBe("");
  // THE RESIDUAL HOLE, asserted instead of assumed: in this exact state git finds no hooks
  // directory, runs NOTHING — not even the commit-msg guard — and the commit lands ungated.
  // No committed artifact can change that, which is why the config value must be `.husky`,
  // a committed directory, and never husky's generated `.husky/_`.
  expect(fixture.commit("ungated on purpose").status).toBe(0);
  expect(existsSync(fixture.marker)).toBe(false);
});

it("refuses a core.hooksPath outside the work tree, directly and through a symlink", () => {
  const fixture = createFixture();
  const outside = createOutsideHooks();
  fixture.setHooksPath(outside);
  const direct = fixture.verify();
  expect(direct.status).toBe(EXIT_UNWIRED);
  expect(direct.stderr).toBe(`${outsideTreeMessage(outside)}\n`);
  expect(direct.stdout).toBe("");
  symlinkSync(outside, path.join(fixture.dir, "linked-hooks"));
  fixture.setHooksPath("linked-hooks");
  const linked = fixture.verify();
  expect(linked.status).toBe(EXIT_UNWIRED);
  expect(linked.stderr).toBe(`${outsideTreeMessage("linked-hooks")}\n`);
  expect(linked.stdout).toBe("");
});

it("exits 2 on an unknown flag and leaves the wired config untouched", () => {
  const fixture = createFixture();
  const before = fixture.git(["config", "--get", "core.hooksPath"]).stdout.trim();
  expect(before).toBe(HOOKS_DIR);
  const refused = fixture.wiring(["--bogus"]);
  expect(refused.status).toBe(EXIT_USAGE);
  expect(refused.stderr).toBe(`${USAGE_LINE}\n`);
  expect(refused.stdout).toBe("");
  expect(fixture.git(["config", "--get", "core.hooksPath"]).stdout.trim()).toBe(before);
});

it("refuses to wire where there is no git work tree, unless the caller says so", () => {
  const dir = createNonGitDirectory();
  const unasked = run(process.execPath, [WIRING_SCRIPT], dir);
  expect(unasked.status).toBe(EXIT_UNWIRED);
  expect(unasked.stdout).toBe("");
  expect(unasked.stderr.startsWith("hooks: ")).toBe(true);
  expect(unasked.stderr).toContain("is not a git work tree");

  const asked = run(process.execPath, [WIRING_SCRIPT], dir, { [SKIP_ENV]: "1" });
  expect(asked.status).toBe(0);
  expect(asked.stdout).toBe("");
  expect(asked.stderr).toBe(`${SKIP_MESSAGE}\n`);
});

it("wires nothing under the flag, and wires again as soon as it is not 1", () => {
  const fixture = createFixture();
  expect(fixture.git(["config", "--local", "--unset", "core.hooksPath"]).status).toBe(0);

  const skipped = fixture.wiring([], { [SKIP_ENV]: "1" });
  expect(skipped.status).toBe(0);
  expect(skipped.stdout).toBe("");
  expect(skipped.stderr).toBe(`${SKIP_MESSAGE}\n`);
  expect(fixture.git(["config", "--get", "core.hooksPath"]).status).not.toBe(0);

  const otherValue = fixture.wiring([], { [SKIP_ENV]: "0" });
  expect(otherValue.status).toBe(0);
  expect(otherValue.stderr).toBe("");
  expect(fixture.git(["config", "--get", "core.hooksPath"]).stdout.trim()).toBe(HOOKS_DIR);
});

it("never lets the flag silence --verify: an unwired checkout still refuses", () => {
  const fixture = createFixture();
  expect(fixture.git(["config", "--local", "--unset", "core.hooksPath"]).status).toBe(0);
  const refused = fixture.wiring(["--verify"], { [SKIP_ENV]: "1" });
  expect(refused.status).toBe(EXIT_UNWIRED);
  expect(refused.stdout).toBe("");
  expect(refused.stderr).toBe(`${NOT_SET_MESSAGE}\n`);
});

it("spawns nothing but git and stays a config write plus read-only checks", () => {
  const source = readFileSync(path.join(REPO_ROOT, WIRING_SCRIPT), "utf8");
  const imports = [...source.matchAll(/^import .* from "([^"]+)";$/gm)].map((match) => match[1]);
  expect(imports.sort()).toEqual(["node:child_process", "node:fs", "node:path"]);
  for (const banned of ["setInterval", "setTimeout", "chokidar", "spawn(", "fork(", "detached: true", "daemon"]) {
    expect(source.includes(banned), `wiring script must not contain ${banned}`).toBe(false);
  }
});
