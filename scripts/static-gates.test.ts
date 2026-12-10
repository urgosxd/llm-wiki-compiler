/**
 * @file Pin the set of gates the concurrent static-gate runner executes.
 *
 * WHY THIS FILE EXISTS. A command whose job is "run the static gates" is one
 * constant away from quietly running fewer of them: delete one entry from the
 * gate list and every run stays green while a whole class of checks stops
 * happening, in the exact failure shape this repository keeps deleting — a gate
 * that looks green because it declined to look. So the set is pinned against
 * repository evidence rather than against itself: the labels are fixed in
 * report order, every gate that runs a `package.json` script must name a script
 * that file actually declares, and `build`/`test:affected` must stay out. A gate
 * deleted from the runner, or wired to a script that no longer exists, fails
 * this file instead of passing unnoticed.
 *
 * NO DOCUMENTATION IS READ HERE. `AGENTS.md` and the guides are consult-only:
 * nothing below fails because prose in them drifted, was miscited or fell short
 * of a count. What the runner does is pinned against `package.json` and the
 * runner's own exported constants.
 *
 * NO CHILD-PROCESS CONSTRUCT HERE, DELIBERATELY. `scripts/test-partition.ts`
 * classifies a test file by its CONTENT, and one process-starting token would
 * exile this pin into the slow integration tier it exists to keep cheap.
 * Everything below is a file read.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  GATE_TIMEOUT_MS,
  STATIC_GATES,
  describeStatus,
  failedLabels,
  formatSummary,
  type GateOutcome,
} from "./static-gates.ts";

/** The gate labels this runner must always carry, in report order. */
const EXPECTED_LABELS = [
  "tsc",
  "typecheck:foundation",
  "typecheck:tests",
  "typecheck:kg",
  "lint",
  "fallow:ci",
  "fallow:kg",
] as const;

/** The repository root, resolved from this file's URL so no assertion depends on the working directory. */
const REPOSITORY_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Read a file by its path relative to the repository root. */
function repositoryText(relative: string): string {
  return readFileSync(path.join(REPOSITORY_ROOT, relative), "utf8");
}

/** The `scripts` map of `package.json`, read without executing anything. */
function packageScripts(): Record<string, string> {
  return (JSON.parse(repositoryText("package.json")) as { scripts: Record<string, string> }).scripts;
}

/** A string literal (kept) or a comment (dropped), so a `//` inside a string survives. */
const STRING_OR_COMMENT = /"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;

/**
 * A config file read as JSON.
 *
 * The configs here are JSONC — `tsconfig.foundation-strict.json` explains itself in a
 * comment, as `turbo.json` does — so comments are stripped before the parse rather than
 * the file being grepped. Grepping would pass on a flag that is mentioned and switched off.
 */
function jsonc(relative: string): unknown {
  const stripped = repositoryText(relative).replace(STRING_OR_COMMENT, (match) =>
    match.startsWith('"') ? match : "",
  );
  return JSON.parse(stripped);
}

/**
 * The four flags that ARE the foundation program, and the reason it exists.
 *
 * The root program includes `packages/foundation/src` and does not set any of them, so
 * one of these switched off leaves a gate that still runs, still exits 0, and no longer
 * compiles what it was added to compile — the shape this whole feature removes.
 */
const FOUNDATION_STRICT_FLAGS = [
  "exactOptionalPropertyTypes",
  "noUncheckedIndexedAccess",
  "noUnusedLocals",
  "noUnusedParameters",
] as const;

/** The strict program the foundation gate compiles, read without running a compiler. */
interface StrictProgramConfig {
  extends?: string;
  compilerOptions?: Record<string, unknown>;
  include?: string[];
}

describe("static gates — the set cannot shrink silently", () => {
  it("declares exactly the seven independent gates, in report order", () => {
    expect(STATIC_GATES.map((gate) => gate.label)).toEqual([...EXPECTED_LABELS]);
  });

  it("runs a script package.json really declares, for every gate that names one", () => {
    const scripts = packageScripts();
    const runGates = STATIC_GATES.filter((gate) => gate.args[0] === "run");
    // Every gate but the compiler one is a `pnpm run <script>`; a shrunken set
    // has to fail here even if someone edits EXPECTED_LABELS to match it.
    expect(runGates).toHaveLength(EXPECTED_LABELS.length - 1);
    for (const gate of runGates) {
      const [, script] = gate.args;
      expect(script).toBe(gate.label);
      expect(scripts[String(script)]).toBeTypeOf("string");
    }
  });

  it("keeps build and test:affected out of the concurrent set", () => {
    const commands = STATIC_GATES.map((gate) => gate.args.join(" "));
    expect(commands).not.toContain("run build");
    expect(commands).not.toContain("run test:affected");
  });

  it("keeps the compiler gate on --noEmit, so no gate can write build output", () => {
    const tsc = STATIC_GATES.find((gate) => gate.label === "tsc");
    expect(tsc?.args).toEqual(["exec", "tsc", "--noEmit"]);
  });

  it("bounds every gate well past the slowest one measured", () => {
    // 12.5 s is the slowest gate measured on this host; a bound that close would
    // turn a loaded machine into a false failure instead of a stuck gate.
    expect(GATE_TIMEOUT_MS).toBeGreaterThan(30_000);
  });
});

describe("static gates — the foundation gate compiles a program that can fail", () => {
  it("sets the four flags the root program does not, and emits nothing", () => {
    const config = jsonc("tsconfig.foundation-strict.json") as StrictProgramConfig;
    expect(config.extends).toBe("./tsconfig.json");
    expect(config.compilerOptions?.noEmit, "a checking program must never write build output").toBe(true);
    for (const flag of FOUNDATION_STRICT_FLAGS) {
      expect(
        config.compilerOptions?.[flag],
        `${flag} off makes this gate compile exactly what the root program already compiles`,
      ).toBe(true);
    }
    // Foundation's sources only: a wider include would gate packages whose own tiers own
    // them, and a narrower one would drop the shared layer this exists to hold.
    expect(config.include).toEqual(["packages/foundation/src/**/*.ts"]);
  });

  it("gates that program through the script package.json declares, not a lookalike", () => {
    const gate = STATIC_GATES.find((entry) => entry.label === "typecheck:foundation");
    expect(gate?.args).toEqual(["run", "typecheck:foundation"]);
    expect(packageScripts()["typecheck:foundation"]).toBe("tsc -p tsconfig.foundation-strict.json --noEmit");
  });
});

/**
 * The root program's exclusions, which are what remove tests from the strict program.
 *
 * Sorted at the assertion, not here: order decides nothing, but an entry that appears or
 * disappears decides plenty.
 */
const ROOT_EXCLUDE = ["**/*.test.ts", "dist", "node_modules"] as const;

describe("static gates — the foundation gate's file set cannot shrink unnoticed", () => {
  it("pins the root include/exclude pair that decides what the strict program compiles", () => {
    const root = jsonc("tsconfig.json") as { include?: string[]; exclude?: string[] };
    // Pinned as a PAIR because neither file decides the set alone, and neither is where a
    // future author looks: the strict program's own `include` narrows to `packages/foundation`,
    // while the ROOT `exclude` is what keeps `*.test.ts` out of the program it extends. Adding
    // an entry here — a package, a subdirectory — silently removes files from the strict
    // program while every other gate stays green, which is the defect this whole file refuses.
    expect(
      [...(root.exclude ?? [])].sort(),
      "an extra exclusion silently shrinks the strict program's file set",
    ).toEqual([...ROOT_EXCLUDE].sort());
    expect(
      root.include ?? [],
      "dropping this arm drops foundation from the program the strict config extends",
    ).toContain("packages/foundation/src/**/*.ts");
  });
});

/** A finished gate that passed, with no output. */
function passedGate(label: string): GateOutcome {
  return { label, status: 0, timedOut: false, durationMs: 1000, output: "" };
}

/** A finished gate that failed with one printed line. */
function failedGate(label: string): GateOutcome {
  return { label, status: 1, timedOut: false, durationMs: 1000, output: "boom\n" };
}

describe("static gates — the verdict names what failed", () => {
  it("names every failed gate in the summary's last line", () => {
    const summary = formatSummary([passedGate("tsc"), failedGate("lint"), failedGate("fallow:ci")], 5000);
    expect(summary.trimEnd().split("\n").pop()).toBe("static gates: 2 of 3 failed — lint, fallow:ci (5.0 s wall)");
  });

  it("reports an all-pass run as its own verdict, not as an empty failure", () => {
    const summary = formatSummary([passedGate("tsc"), passedGate("lint")], 2000);
    expect(summary.trimEnd().split("\n").pop()).toBe("static gates: all 2 passed in 2.0 s");
  });

  it("reports a timeout as a timeout, not as a generic failure", () => {
    const hung: GateOutcome = { label: "lint", status: null, timedOut: true, durationMs: 300_000, output: "" };
    expect(describeStatus(hung)).toBe("timeout after 300 s");
    expect(failedLabels([hung])).toEqual(["lint"]);
  });
});
