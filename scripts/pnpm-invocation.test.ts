/**
 * @file Prove pnpm is found by execution, not by name.
 *
 * The defect these tests pin: both `scripts/run-affected-tests.ts` and
 * `.husky/pre-commit` used to spawn the bare program name `pnpm`. A name that
 * RESOLVES is not a name that WORKS — on this machine the global launcher is a
 * shell wrapper whose `exec` target was deleted, so `pnpm --version` exits 127
 * while `command -v pnpm` succeeds. Every gate that relied on the bare name was
 * therefore red for every branch and required a hand-built PATH shim to run at
 * all, which is how a gate stops being a gate.
 *
 * Everything here is asserted through the public surfaces the gate actually
 * uses: the resolver's command line, and the committed hook's own bytes. A
 * candidate only counts as working when it EXITS 0, so the fakes are real
 * spawnable executables that really fail — a `which`-style implementation
 * cannot pass these tests, which is the property worth pinning.
 *
 * `scripts/test-partition.ts` classifies this file as integration because it
 * contains `spawnSync`, which is correct: it is only meaningful when a child
 * process actually starts.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { buildPnpmCandidates, describeFailure } from "./pnpm-invocation.ts";

/** Repository root, so a test can name the real resolver and the real hook. */
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const RESOLVER = path.join(REPO_ROOT, "scripts", "pnpm-invocation.ts");

/**
 * The runtime-guard prologue every hook carries before its gates.
 *
 * Four lines — `hook_dir=.`, the `case $0` that resolves a bare name, the source line and the
 * helper call — pinned as a COUNT next to the shape assertion that describes them, because the
 * gate assertions below compare only a SUFFIX: without a count, a command inserted earlier in
 * the hook stays invisible. Re-verification bit-tested exactly that and it was green.
 */
const RUNTIME_GUARD_LINES = 4;
/** The deterministic product gate's runner, the third bare-name instance. */
const KEYLESS = path.join(REPO_ROOT, "scripts", "test-keyless.sh");

/**
 * A pnpm invoked by NAME rather than resolved through `scripts/pnpm-invocation.ts`:
 * the bare program and the explicit `./pnpm` form. The left boundary keeps a path
 * segment (`scripts/pnpm-…`) and a longer word out of the match.
 *
 * The `(\.\/)?` group is the load-bearing part, and it was MEASURED rather than
 * assumed: this pattern's left boundary rejects `/`, so `BARE_PNPM.test("./pnpm run x")`
 * is FALSE. The commit hook used to check that form with its own anchored regex, so
 * folding both hooks onto this pattern without the group would have silently dropped
 * the `./pnpm` case — a unification that loosened the rule instead of sharing it.
 */
const BARE_PNPM = /(^|[\s;&|(])(\.\/)?pnpm(\s|$)/mu;

/** Printed by the working fake, so a pass proves it was the program that ran. */
const SENTINEL = "fake-pnpm-third-candidate";

/** Named by the failure message: one line per candidate that was tried. */
const CANDIDATE_LABELS = ["npm_execpath", "corepack pnpm", "node_modules/.bin/pnpm", "pnpm"];

/** A real, spawnable program that answers the way the broken launcher does. */
const EXIT_127 = "#!/bin/sh\nexit 127\n";

/**
 * A pnpm that resolves and then fails its real work, like a red gate child.
 *
 * The probe must pass, because a resolver that rejected this candidate would
 * never reach the failure being pinned here.
 */
const FAILING_GATE_FAKE = '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 9.9.9; exit 0; fi\nexit 42\n';

/** A pnpm that resolves and then reports exactly what it was asked to run. */
const ARGV_ECHO_FAKE = '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 9.9.9; exit 0; fi\necho "ARGV=$*"\nexit 0\n';

/** Every temporary root this file created, removed in `afterEach`. */
const scratchRoots: string[] = [];

/** A throwaway root outside the worktree, cleaned up by `afterEach`. */
function makeRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "pnpm-invocation-"));
  scratchRoots.push(root);
  return root;
}

/** Write a fake that is executable regardless of the ambient umask. */
function writeFake(file: string, body: string): string {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
  chmodSync(file, 0o755);
  return file;
}

/**
 * An environment where nothing named `pnpm` works.
 *
 * Candidate 1 points at a `node` script called `pnpm.cjs` that exits 127, and the
 * first entries on PATH are `sh` fakes for `corepack` and `pnpm` that do the
 * same. `node` is forwarded to this run's own binary so the only variable under
 * test is how pnpm is resolved — a fake `node` would make the result say nothing
 * about pnpm.
 * @param root - Temporary root the fakes are written under.
 */
function hostileEnv(root: string): NodeJS.ProcessEnv {
  const bin = path.join(root, "poison-bin");
  writeFake(path.join(bin, "corepack"), EXIT_127);
  writeFake(path.join(bin, "pnpm"), EXIT_127);
  writeFake(path.join(bin, "node"), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`);
  return {
    ...process.env,
    npm_execpath: writeFake(path.join(root, "npm-execpath", "pnpm.cjs"), "process.exit(127);\n"),
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
  };
}

/** Run the resolver exactly as the gates run it: `node …/pnpm-invocation.ts <args>`. */
function runResolver(root: string, env: NodeJS.ProcessEnv, args: readonly string[]) {
  return spawnSync(process.execPath, [RESOLVER, ...args], { cwd: root, env, encoding: "utf8" });
}

afterEach(() => {
  for (const root of scratchRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("pnpm-invocation — resolve by executing, not by name", () => {
  it("falls through to the local pnpm when npm_execpath and corepack both fail", () => {
    const root = makeRoot();
    const env = hostileEnv(root);
    writeFake(path.join(root, "node_modules", ".bin", "pnpm"), `#!/bin/sh\necho ${SENTINEL}\nexit 0\n`);

    const resolver = runResolver(root, env, ["--version"]);

    expect(resolver.status).toBe(0);
    expect(resolver.stdout).toContain(SENTINEL);
    // The defect in one line: the bare name resolves and still exits 127.
    expect(spawnSync("pnpm", ["--version"], { cwd: root, env, encoding: "utf8" }).status).toBe(127);
  });

  it("propagates the gate child's non-zero exit status", () => {
    const root = makeRoot();
    const env = hostileEnv(root);
    writeFake(path.join(root, "node_modules", ".bin", "pnpm"), FAILING_GATE_FAKE);

    const resolver = runResolver(root, env, ["run", "build"]);

    // A resolver that swallowed this would let the hook pass while the gate failed.
    expect(resolver.status).toBe(42);
  });

  it("forwards the hook's arguments to pnpm verbatim", () => {
    const root = makeRoot();
    const env = hostileEnv(root);
    writeFake(path.join(root, "node_modules", ".bin", "pnpm"), ARGV_ECHO_FAKE);

    const resolver = runResolver(root, env, ["exec", "tsc", "--noEmit"]);

    expect(resolver.status).toBe(0);
    expect(resolver.stdout).toContain("ARGV=exec tsc --noEmit");
  });

  it("names every candidate and its failure when none of them work", () => {
    const root = makeRoot();
    const env = hostileEnv(root);
    writeFake(path.join(root, "node_modules", ".bin", "pnpm"), EXIT_127);

    const resolver = runResolver(root, env, ["--version"]);

    expect(resolver.status).not.toBe(0);
    expect(resolver.stdout).toBe("");
    expect(resolver.stderr).toContain("pnpm-invocation: no working pnpm found (tried 4 candidates):");
    for (const label of CANDIDATE_LABELS) expect(resolver.stderr).toContain(label);
    expect(resolver.stderr.match(/exited 127/gu)).toHaveLength(4);
    expect(resolver.stderr).toContain("corepack enable pnpm");
  });
});

describe("pnpm-invocation — the candidate order is the contract", () => {
  it("keeps the defined order and skips npm_execpath when it is not pnpm", () => {
    const withPnpm = buildPnpmCandidates({ root: "/repo", npmExecPath: "/corepack/pnpm.cjs" });
    expect(withPnpm.map((candidate) => candidate.label)).toEqual([
      "npm_execpath (/corepack/pnpm.cjs)",
      "corepack pnpm",
      "node_modules/.bin/pnpm",
      "pnpm",
    ]);
    // Spawning node on the script keeps candidate 1 free of the exec bit and of any sh wrapper.
    expect(withPnpm[0].command).toBe(process.execPath);
    expect(withPnpm[0].args).toEqual(["/corepack/pnpm.cjs"]);

    const withNpm = buildPnpmCandidates({ root: "/repo", npmExecPath: "/usr/bin/npm-cli.js" });
    expect(withNpm.map((candidate) => candidate.rank)).toEqual([2, 3, 4]);
  });
});

describe("pnpm-invocation — the failure message is the contract", () => {
  it("names every tried candidate, its reason, and one actionable line", () => {
    const message = describeFailure([
      { label: "corepack pnpm", reason: "exited 127" },
      { label: "pnpm", reason: "not found (ENOENT)" },
    ]);

    expect(message).toBe(
      [
        "pnpm-invocation: no working pnpm found (tried 2 candidates):",
        "  1. corepack pnpm — exited 127",
        "  2. pnpm — not found (ENOENT)",
        "Install pnpm (e.g. `corepack enable pnpm`) or fix the pnpm on PATH.",
        "",
      ].join("\n"),
    );
  });
});

describe("pnpm-invocation — the push gate routes through the resolver", () => {
  it("keeps the push gate order and never invokes a bare pnpm program", () => {
    // The runtime guard belongs to the shared helper, so the gate line is this hook's own text.
    for (const line of expectGateTail("pre-push", ["node scripts/pnpm-invocation.ts run build"])) {
      expect(line).not.toMatch(BARE_PNPM);
    }
  });

  it("drives the push build gate through one resolved pnpm", () => {
    // Candidates 1-2 are poisoned; the workspace-local one is the working pnpm.
    const { root, env } = prePushRoot(ARGV_ECHO_FAKE);

    const hook = spawnSync("sh", ["-e", ".husky/pre-push"], { cwd: root, env, encoding: "utf8" });

    // The probe's echo is captured by the resolver and never inherited, so only
    // the gate invocation can reach this stdout.
    expect(hook.status).toBe(0);
    expect(hook.stdout).toContain("ARGV=run build");
    // `test:affected` is local-iteration tooling: it must not be a push gate,
    // because when the scope resolves to the full tier it declines to run it.
    expect(hook.stdout).not.toContain("ARGV=run test:affected");
  });

  it("fails loudly instead of reaching the gates when nothing resolves", () => {
    const { root, env } = prePushRoot(EXIT_127);

    const hook = spawnSync("sh", ["-e", ".husky/pre-push"], { cwd: root, env, encoding: "utf8" });

    expect(hook.status).not.toBe(0);
    expect(hook.stderr).toContain("pnpm-invocation: no working pnpm found (tried 3 candidates):");
    // Fast and loud: resolution failed, so no gate was started.
    expect(hook.stdout).not.toContain("build");
  });
});

describe("pnpm-invocation — the keyless runner routes through the resolver", () => {
  it("forwards its arguments through the resolver instead of a bare pnpm", () => {
    const commands = hookCommands(readFileSync(KEYLESS, "utf8"));
    const runner = commands.find((line) => line.includes("pnpm-invocation.ts"));

    // The env prefix and the `"$@"` forwarding are the script's whole contract.
    expect(runner).toBe('HOME="$FRESH_HOME" node scripts/pnpm-invocation.ts test "$@"');
    for (const line of commands) expect(line).not.toMatch(BARE_PNPM);
  });
});

describe("pnpm-invocation — the hook routes through the resolver", () => {
  it("takes its runtime guard from the one shared helper instead of carrying a copy", () => {
    // Read from the real files: a hard-coded copy of the expected lines here is what broke
    // when the hook bodies changed shape, so only the SHAPE is asserted, never the bytes.
    expectSharedRuntimeGuard("pre-commit");
    expectSharedRuntimeGuard("pre-push");
  });

  it("keeps the gate order and never invokes a bare pnpm program", () => {
    const gates = [
      "node scripts/pnpm-invocation.ts run fallow:ci",
      "node scripts/pnpm-invocation.ts exec tsc --noEmit",
      // The foundation strict program belongs here and not only in `pnpm run gates:static`:
      // that command has no automated caller, so without this line a foundation-only
      // `exactOptionalPropertyTypes` defect is first met in CI.
      "node scripts/pnpm-invocation.ts run typecheck:foundation",
    ];
    // The runtime guard belongs to the shared helper, so the gates are this hook's own text.
    for (const line of expectGateTail("pre-commit", gates)) expect(line).not.toMatch(BARE_PNPM);
  });

  it("refuses a commit whose Node major the gates were not calibrated for", () => {
    const { root, env } = foreignNodeMajorRoot("v22.23.2");

    const hook = spawnSync("/bin/sh", ["-e", ".husky/pre-commit"], { cwd: root, env, encoding: "utf8" });

    expect(hook.status).toBe(1);
    // The requirement, what to do about it, and how many candidates were tried.
    expect(hook.stderr).toContain("no Node 24 found");
    expect(hook.stderr).toContain("LLMWIKI_HOOK_NODE");
    // Fast and loud: the runtime was refused, so no gate was started.
    expect(hook.stdout).not.toContain("fallow");
  });

  it("fails loudly instead of reaching the gates when nothing resolves", () => {
    const root = makeRoot();
    const env = hostileEnv(root);
    // An inapplicable candidate is not tried, so candidate 1 is absent here.
    delete env.npm_execpath;
    copyIntoRoot(root);
    writeFake(path.join(root, "node_modules", ".bin", "pnpm"), EXIT_127);

    const hook = spawnSync("sh", ["-e", ".husky/pre-commit"], { cwd: root, env, encoding: "utf8" });

    expect(hook.status).not.toBe(0);
    expect(hook.stderr).toContain("pnpm-invocation: no working pnpm found (tried 3 candidates):");
    expect(hook.stderr).toContain("node_modules/.bin/pnpm — exited 127");
    expect(hook.stderr).toContain("corepack pnpm — exited 127");
    // Fast and loud: resolution failed, so no gate was started.
    expect(hook.stdout).not.toContain("fallow");
  });
});

describe("pnpm-invocation — the bare-pnpm predicate keeps its teeth", () => {
  it("reports a planted bare pnpm in every form, and leaves the resolved line alone", () => {
    const planted = [
      "node scripts/pnpm-invocation.ts exec tsc --noEmit",
      "pnpm run fallow:ci",
      "./pnpm exec tsc",
      "x && pnpm run build",
    ];
    // The SAME predicate the real hooks are asserted against, never a copy of it: a copy
    // would only test the copy, and the already-resolved line must survive it untouched.
    expect(planted.filter((line) => BARE_PNPM.test(line))).toEqual([
      "pnpm run fallow:ci",
      "./pnpm exec tsc",
      "x && pnpm run build",
    ]);
  });

  it("the bare-pnpm predicate is a superset of both hook patterns it replaced", () => {
    const formerPush = /(^|[\s;&|(])pnpm(\s|$)/mu;
    const formerCommit = /^(\.\/)?pnpm(\s|$)/u;
    const corpus = ["pnpm run fallow:ci", "  pnpm exec tsc", "x && pnpm run build", "env pnpm exec tsc",
      "./pnpm run x", "./pnpm", "\t./pnpm exec tsc", "(pnpm run x)", "; pnpm", "$(pnpm run x)",
      "node scripts/pnpm-invocation.ts run typecheck:foundation", "node scripts/pnpm-invocation.ts exec tsc --noEmit"];
    // Nothing either replaced pattern caught may go unreported here: a "simplification"
    // back to one of them would silently drop the form the other one covered.
    const lost = corpus.filter((line) => (formerPush.test(line) || formerCommit.test(line)) && !BARE_PNPM.test(line));
    expect(lost).toEqual([]);
    expect(corpus.filter((line) => BARE_PNPM.test(line)).length).toBe(10);
  });
});

/**
 * A scratch root where the only reachable `node` REPORTS another version.
 *
 * Nothing compliant is reachable either: no version manager, no system `node`. That is the
 * state the refusal exists for, because while a Node 24 is reachable the hook does not
 * refuse a foreign major — it re-executes into the compliant one, which
 * `test/hook-node-selection.test.ts` pins. What this file pins is the other half: with
 * nothing to switch to, the gate must refuse rather than run on the foreign runtime.
 * @param reportedVersion - What the shimmed `node --version` answers.
 */
function foreignNodeMajorRoot(reportedVersion: string): { root: string; env: NodeJS.ProcessEnv } {
  const root = makeRoot();
  const bin = path.join(root, "node-major-bin");
  writeFake(path.join(bin, "node"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo ${reportedVersion}; exit 0; fi\nexit 0\n`);
  const home = path.join(root, "home");
  mkdirSync(home, { recursive: true });
  copyIntoRoot(root);
  return { root, env: { HOME: home, PATH: bin } };
}

/**
 * A scratch root carrying the push gate and one chosen pnpm behind the poison.
 * @param pnpmBody - Body of the fake installed as `node_modules/.bin/pnpm`.
 */
function prePushRoot(pnpmBody: string): { root: string; env: NodeJS.ProcessEnv } {
  const root = makeRoot();
  const env = hostileEnv(root);
  // An inapplicable candidate is not tried, so candidate 1 is absent here.
  delete env.npm_execpath;
  copyIntoRoot(root);
  writeFake(path.join(root, "node_modules", ".bin", "pnpm"), pnpmBody);
  return { root, env };
}

/** The hook's executable lines, with comments and blank lines dropped. */
function hookCommands(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

/** Absolute path of one committed hook, by name. */
function hookFile(name: string): string {
  return path.join(REPO_ROOT, ".husky", name);
}

/**
 * Assert a hook is exactly its runtime-guard prologue followed by the given gate commands.
 *
 * The suffix comparison pins the gate ORDER; the count is what pins that nothing else was
 * added — an extra command earlier in the hook passed the suffix assertion alone.
 * @param name - Hook file name under `.husky`, which is also the name it must pass to the helper.
 * @param gates - The gate commands, in order, expected at the end of the hook.
 * @returns The hook's executable lines, for the callers that also assert on them.
 */
function expectGateTail(name: "pre-commit" | "pre-push", gates: readonly string[]): string[] {
  const commands = hookCommands(readFileSync(hookFile(name), "utf8"));
  expect(commands.slice(-gates.length), `${name} must end with its gate commands, in order`).toEqual(gates);
  expect(
    commands.length,
    `${name} must be exactly ${RUNTIME_GUARD_LINES} runtime-guard lines plus ${gates.length} gate lines: the suffix assertion cannot see a command added earlier in the hook`,
  ).toBe(RUNTIME_GUARD_LINES + gates.length);
  return commands;
}

/**
 * Assert one committed hook carries the shared-helper shape and no runtime selection of its own.
 * @param name - Hook file name under `.husky`, which is also the name it must pass to the helper.
 */
function expectSharedRuntimeGuard(name: "pre-commit" | "pre-push"): void {
  const text = readFileSync(hookFile(name), "utf8");
  const commands = hookCommands(text);
  expect(text.split("\n")[0], `${name} must keep its -e shebang`).toBe("#!/bin/sh -e");
  expect(commands, `${name} must derive its own directory`).toContain("hook_dir=.");
  expect(commands.some((line) => line.startsWith("case $0 in")), `${name} must resolve a bare $0`).toBe(true);
  expect(commands, `${name} must source the shared helper`).toContain('. "$hook_dir/lib/node-runtime.sh"');
  expect(commands, `${name} must call the helper with its own name`).toContain(`llmwiki_hook_use_node ${name} "$@"`);
  // One definition only: a major or a version probe in the body is the copy this pins against.
  expect(commands.join("\n"), `${name} must not carry its own runtime selection`).not.toMatch(
    /REQUIRED_NODE_MAJOR|node --version|versions\/node/u,
  );
}

/**
 * Copy every committed entry under `.husky` into `root`, recreating parents and modes.
 *
 * The list comes from the repository INDEX, never from a list here: the hook chain is a set
 * of committed files that grows, and a fixture that copied one hook by name is exactly how
 * the sourced `.husky/lib/node-runtime.sh` went missing from these roots — the same
 * fixture-divergence class as `test/hooks-wiring.test.ts`.
 */
function copyCommittedHooks(root: string): void {
  const listed = spawnSync("git", ["ls-files", ".husky"], { cwd: REPO_ROOT, encoding: "utf8", timeout: 20_000 });
  if (listed.status !== 0) {
    throw new Error(`git ls-files .husky failed (${listed.status}): ${(listed.stderr ?? "").trim()}`);
  }
  for (const relPath of (listed.stdout ?? "").split("\n").filter((entry) => entry !== "")) {
    const source = path.join(REPO_ROOT, relPath);
    const target = path.join(root, relPath);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(source, target);
    chmodSync(target, statSync(source).mode);
  }
}

/**
 * Reproduce the hook's working directory so the resolver and helper it names really exist.
 *
 * The hook runs from the repository root and shells out to `scripts/` and to
 * `.husky/lib/`, so a temporary root has to carry both trees for a failure path to be the
 * resolver's rather than the shell's "no such file".
 * @param root - Temporary root to populate with the whole committed hook chain and `scripts/`.
 */
function copyIntoRoot(root: string): void {
  copyCommittedHooks(root);
  cpSync(path.join(REPO_ROOT, "scripts"), path.join(root, "scripts"), { recursive: true });
}
