/**
 * @file test/hook-node-selection.test.ts
 * @description Pins the ONE Node selection every hook in `.husky` shares: a hook runs the
 * gate under Node 24, or refuses and names what is missing. It never selects a runtime it
 * has not proven, and it never selects a major above 24.
 *
 * Spec: odd/tasks/fix-husky-gate-fails-open.md — S3, S4, S7.
 *
 * ## Tier: spawned-process (integration)
 *
 * Every case starts the committed hook file itself with `/bin/sh` in a fixture under
 * `os.tmpdir()`, with a fake `node` on `PATH` and a temporary `HOME`. Nothing here reads
 * the helper's variables or functions: the assertions are the child's exit status, its
 * exact stderr, and whether the gate command observably ran — and under which binary.
 *
 * ## Why the fake `node` doubles as the gate recorder
 *
 * The gate lines inside the hooks (`node scripts/pnpm-invocation.ts …`,
 * `node scripts/hooks-wiring.ts --verify`) stay exactly as committed. The only `node`
 * they can resolve is a fake that answers `--version` with a fixed version and otherwise
 * appends "which binary ran me, under which PATH, with which arguments" to a gate log.
 * A gate log entry is therefore the proof that the gate command ran, and its `node=` line
 * says which runtime ran it.
 *
 * ## Why these fixtures are hermetic
 *
 * `HOME` is a temp directory, so the real `~/.nvm` glob cannot answer. `PATH` is built
 * only from temp directories, so no `node` from this host is a candidate, and the helper's
 * last-resort system directories are not consulted. `LLMWIKI_HOOK_NODE`, `NVM_BIN` and
 * `LLMWIKI_HOOK_NODE_REEXEC` are never inherited from the developer's shell. The one
 * exception is the S7 case, which needs the real `git` and so appends the host `PATH`
 * AFTER the two fake directories.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";

const tempDirs: string[] = [];
/** Absolute path of this repository: every fixture copies its files from here. */
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
/** The committed hooks directory, and the one shared runtime helper inside it. */
const HOOKS_DIR = ".husky";
const HELPER = `${HOOKS_DIR}/lib/node-runtime.sh`;

/** Every hook that must decide its runtime through the shared helper. */
const HOOKS = ["pre-commit", "pre-push", "commit-msg"] as const;

/** Started directly, so the fixture's `PATH` is not searched for a shell. */
const SHELL = "/bin/sh";

/** Environment name the fake `node` appends its gate log entries to. */
const GATE_LOG_ENV = "LLMWIKI_TEST_GATE_LOG";

/** The versions the two fake runtimes report. The wrong one is deliberately BELOW 24. */
const WRONG_VERSION = "v22.99.0";
const RIGHT_VERSION = "v24.7.1";

/** One finished child process, reduced to what these assertions read. */
interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** One invocation of the gate command, as recorded by the fake major-24 `node`. */
interface GateRun {
  node: string;
  path: string;
  args: string;
}

/** A fixture holding a copy of the committed hook chain and two fake runtimes. */
interface Fixture {
  root: string;
  home: string;
  gateLog: string;
  /** The fake that reports a non-24 major, and refuses to do gate work. */
  wrongNode: string;
  /** The fake that reports a major-24 version, and records gate work. */
  rightNode: string;
  /** `PATH` with the wrong fake first and the major-24 fake second. */
  pathWithNode24: string;
  /** `PATH` that carries only the non-24 fake. */
  pathWithoutNode24: string;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The one line the helper prints when it re-executes a hook under a proven Node 24. */
function reExecLine(hook: string, node: string): string {
  return `${hook}: re-executing under ${node} (${RIGHT_VERSION}), the gate accepts only Node 24 and this shell is not running it.`;
}

/** The one line the helper prints when no candidate proved itself to be Node 24. */
function refusalLine(hook: string, tried: number): string {
  return `${hook}: no Node 24 found; this gate runs only on Node 24 (tried ${tried} candidates). Install Node 24 or set LLMWIKI_HOOK_NODE=<path to a Node 24 binary>.`;
}

/** Directory of a path, without importing the shell's or a library's rule for it. */
function dirOf(file: string): string {
  return file.slice(0, file.lastIndexOf(path.sep));
}

/**
 * Write a fake `node`.
 *
 * `record` answers `--version` and appends its identity to the gate log for anything else;
 * `refuse` answers `--version` and exits 9 for anything else, so a hook that lets a wrong
 * runtime do gate work fails loudly AND leaves no gate log entry.
 */
function writeFakeNode(dir: string, version: string, behaviour: "record" | "refuse"): string {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "node");
  const versionCase = `if [ "$1" = "--version" ]; then printf '%s\\n' '${version}'; exit 0; fi\n`;
  const gate =
    behaviour === "record"
      ? `{ printf 'node=%s\\n' "$0"; printf 'path=%s\\n' "$PATH"; printf 'args=%s\\n' "$*"; } >> "$${GATE_LOG_ENV}"\nexit 0\n`
      : "printf 'hook-node-selection: a non-24 runtime was asked to do gate work\\n' >&2\nexit 9\n";
  writeFileSync(file, `#!/bin/sh\n${versionCase}${gate}`);
  chmodSync(file, 0o755);
  return file;
}

/** Create a fresh fixture: the committed hooks, a temp `HOME`, and two fake runtimes. */
function createFixture(): Fixture {
  const base = mkdtempSync(path.join(os.tmpdir(), "hook-node-selection-"));
  tempDirs.push(base);
  const root = path.join(base, "repo");
  mkdirSync(path.join(root, HOOKS_DIR, "lib"), { recursive: true });
  for (const hook of HOOKS) {
    const target = path.join(root, HOOKS_DIR, hook);
    copyFileSync(path.join(REPO_ROOT, HOOKS_DIR, hook), target);
    chmodSync(target, 0o755);
  }
  copyFileSync(path.join(REPO_ROOT, HELPER), path.join(root, HELPER));
  const wrongNode = writeFakeNode(path.join(base, "wrong-bin"), WRONG_VERSION, "refuse");
  const rightNode = writeFakeNode(path.join(base, "right-bin"), RIGHT_VERSION, "record");
  const home = path.join(base, "home");
  mkdirSync(path.join(home, ".nvm", "versions", "node"), { recursive: true });
  const wrongDir = dirOf(wrongNode);
  const rightDir = dirOf(rightNode);
  return {
    root,
    home,
    gateLog: path.join(base, "gate-log"),
    wrongNode,
    rightNode,
    pathWithNode24: `${wrongDir}${path.delimiter}${rightDir}`,
    pathWithoutNode24: wrongDir,
  };
}

/** Run one hook directly, with an environment this test fully controls. */
function runHook(
  fixture: Fixture,
  hook: string,
  pathValue: string,
  extraEnv: Readonly<Record<string, string>> = {},
): RunResult {
  const result = spawnSync(SHELL, [path.join(HOOKS_DIR, hook)], {
    cwd: fixture.root,
    encoding: "utf8",
    timeout: 20_000,
    env: { HOME: fixture.home, PATH: pathValue, [GATE_LOG_ENV]: fixture.gateLog, ...extraEnv },
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** Every gate invocation the fake major-24 `node` recorded, in order. */
function gateRuns(fixture: Fixture): GateRun[] {
  if (!existsSync(fixture.gateLog)) return [];
  const lines = readFileSync(fixture.gateLog, "utf8").split("\n");
  const runs: GateRun[] = [];
  for (let index = 0; index + 2 < lines.length; index += 3) {
    runs.push({
      node: lines[index].replace("node=", ""),
      path: lines[index + 1].replace("path=", ""),
      args: lines[index + 2].replace("args=", ""),
    });
  }
  return runs;
}

/** Assert the gate ran, and that the proven Node 24 was the `node` every gate line used. */
function expectGatesUnderNode24(fixture: Fixture): void {
  const runs = gateRuns(fixture);
  expect(runs.length, "the gate command must run").toBeGreaterThan(0);
  for (const run of runs) {
    expect(run.node).toBe(fixture.rightNode);
    expect(run.path.split(path.delimiter)[0]).toBe(dirOf(fixture.rightNode));
  }
}

/** Assert the committed gate lines are what ran, unchanged by the runtime selection. */
function expectGateCommands(fixture: Fixture, ...commands: readonly string[]): void {
  const args = gateRuns(fixture).map((run) => run.args);
  for (const command of commands) {
    expect(args.some((entry) => entry.includes(command)), `${command} must have run`).toBe(true);
  }
}

/** Assert a hook refused to run the gate under a non-24 runtime, leaving no gate entry. */
function expectNoGate(fixture: Fixture): void {
  expect(gateRuns(fixture), "the gate command must not run").toEqual([]);
}

it("re-executes a hook under Node 24 instead of refusing when Node 24 is reachable", () => {
  const fixture = createFixture();
  const result = runHook(fixture, "pre-commit", fixture.pathWithNode24);
  expect(result.status).toBe(0);
  expect(result.stderr).toBe(`${reExecLine("pre-commit", fixture.rightNode)}\n`);
  expectGatesUnderNode24(fixture);
  expectGateCommands(fixture, "scripts/pnpm-invocation.ts");
});

it("refuses, and names the requirement, when no candidate is Node 24", () => {
  const fixture = createFixture();
  const result = runHook(fixture, "pre-commit", fixture.pathWithoutNode24);
  // The stderr assertion is the rule that kills "re-exec into 25, then refuse": the only
  // runtime reachable here is major 22, so there is nothing to re-execute into.
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe(`${refusalLine("pre-commit", 1)}\n`);
  expect(result.stderr).not.toContain("re-executing under");
  expectNoGate(fixture);
});

it("refuses instead of re-executing a second time when the loop guard is already set", () => {
  const fixture = createFixture();
  // Node 24 IS reachable, so an unguarded helper would re-execute and could loop forever.
  const result = runHook(fixture, "pre-commit", fixture.pathWithNode24, { LLMWIKI_HOOK_NODE_REEXEC: "1" });
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(`${refusalLine("pre-commit", 2)}\n`);
  expect(result.stderr).not.toContain("re-executing under");
  expectNoGate(fixture);
});

for (const hook of HOOKS) {
  it(`gives ${HOOKS_DIR}/${hook} the same runtime decision as its siblings`, () => {
    const withNode24 = createFixture();
    const reExecuted = runHook(withNode24, hook, withNode24.pathWithNode24);
    expect(reExecuted.status).toBe(0);
    expect(reExecuted.stderr).toBe(`${reExecLine(hook, withNode24.rightNode)}\n`);
    expectGatesUnderNode24(withNode24);
    expectGateCommands(withNode24, hook === "commit-msg" ? "scripts/hooks-wiring.ts" : "scripts/pnpm-invocation.ts");

    const withoutNode24 = createFixture();
    const refused = runHook(withoutNode24, hook, withoutNode24.pathWithoutNode24);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toBe(`${refusalLine(hook, 1)}\n`);
    expectNoGate(withoutNode24);
  });
}

it("keeps the selection in one sourced helper, not in the hook bodies", () => {
  for (const hook of HOOKS) {
    const source = readFileSync(path.join(REPO_ROOT, HOOKS_DIR, hook), "utf8");
    expect(source, `${hook} must source the shared helper`).toContain("lib/node-runtime.sh");
    expect(source, `${hook} must call the shared helper with its own name`).toContain(`llmwiki_hook_use_node ${hook}`);
    for (const ownCopy of ["nvm", "versions/node", "--version", "LLMWIKI_HOOK_NODE_MAJOR"]) {
      expect(source.includes(ownCopy), `${hook} must not carry its own selection (${ownCopy})`).toBe(false);
    }
    expect(/node\s+v?(?:18|20|22|24|25)\b/i.test(source), `${hook} must not name a Node major`).toBe(false);
  }
  const helper = readFileSync(path.join(REPO_ROOT, HELPER), "utf8");
  expect(helper).toContain("LLMWIKI_HOOK_NODE_MAJOR=24");
});

it("commits with a naked git commit when Node 24 is only reachable later on PATH", () => {
  const fixture = createFixture();
  const git = (args: readonly string[]): RunResult => {
    const result = spawnSync("git", [...args], {
      cwd: fixture.root,
      encoding: "utf8",
      timeout: 20_000,
      env: {
        HOME: fixture.home,
        PATH: `${fixture.pathWithNode24}${path.delimiter}${process.env.PATH ?? ""}`,
        [GATE_LOG_ENV]: fixture.gateLog,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: path.join(fixture.home, "gitconfig"),
        GIT_AUTHOR_NAME: "hook fixture",
        GIT_AUTHOR_EMAIL: "fixture@example.test",
        GIT_COMMITTER_NAME: "hook fixture",
        GIT_COMMITTER_EMAIL: "fixture@example.test",
      },
    });
    return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  };
  expect(git(["init", "-q", "."]).status).toBe(0);
  expect(git(["config", "--local", "commit.gpgsign", "false"]).status).toBe(0);
  expect(git(["config", "--local", "core.hooksPath", HOOKS_DIR]).status).toBe(0);
  // No `PATH=` prefix anywhere: the hooks must find Node 24 by themselves (S7).
  const commit = git(["commit", "--allow-empty", "-m", "gated by the hooks alone"]);
  expect(commit.status).toBe(0);
  expect(commit.stderr).toContain(reExecLine("pre-commit", fixture.rightNode));
  expect(commit.stderr).toContain(reExecLine("commit-msg", fixture.rightNode));
  expect(git(["rev-list", "--count", "HEAD"]).stdout.trim()).toBe("1");
  expectGatesUnderNode24(fixture);
  expectGateCommands(fixture, "scripts/pnpm-invocation.ts", "scripts/hooks-wiring.ts");
});
