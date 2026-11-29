/**
 * The pre-check `scripts/fallow-ci.sh` runs before the audit must judge the ref the
 * analyzer will actually compare against, never a hardcoded branch name.
 * `refuse_vacuous_base` used to evaluate `merge-base(refs/heads/main, HEAD)` and
 * ignore `FALLOW_BASE`, so a run on `main` with an explicit, non-HEAD base — a real
 * comparison over a non-zero number of files — was still announced as having
 * "compared nothing". A false vacuity alarm is worse than silence: it teaches
 * readers to disbelieve a true one.
 *
 * These cases drive the real script in a scratch repository whose analyzer is a
 * stub printing a synthetic audit document, so no audit ever runs and the
 * assertions do not depend on this checkout's git state. Every case builds a
 * `main` branch with two commits: that makes `refs/heads/main` an existing,
 * non-HEAD base for the explicit-base leg while HEAD sits on `main` itself, which
 * is precisely the shape that produced the false alarm.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/** The real gate files this repository ships, keyed by name; each scratch repository copies them. */
const GATE_SOURCES = Object.fromEntries(
  ["fallow-ci.sh", "check-fallow-report.mjs"].map((name) => [name, fileURLToPath(new URL(`../../scripts/${name}`, import.meta.url))]),
);

/** Scratch repositories the cases build, deleted when the case that built them ends. */
const scratchRepos: string[] = [];

afterEach(() => {
  scratchRepos.forEach((repo) => rmSync(repo, { recursive: true, force: true }));
  scratchRepos.length = 0;
});

/** The env CI sets, and the only value that turns a vacuous base into a fatal error. */
const CI_STRICT = { FALLOW_CI_REQUIRE_DISTINCT_BASE: "1" };

/** A passing audit document that says it compared `compared` files against `base`. */
function audit(base: string, compared: number) {
  return {
    schema_version: 6, version: "2.82.0", command: "audit", verdict: "pass",
    changed_files_count: compared, base_ref: base, head_sha: "9fad205",
    summary: { dead_code_issues: 0, complexity_findings: 0, duplication_clone_groups: 0 },
    attribution: {
      gate: "new-only", dead_code_introduced: 0, dead_code_inherited: 0,
      complexity_introduced: 0, complexity_inherited: 0,
      duplication_introduced: 0, duplication_inherited: 0,
    },
  };
}

/** Git in a scratch repository: pinned identity and no signing, so commits never depend on this host. */
function gitAt(cwd: string, ...args: string[]): void {
  const identity = ["-c", "user.name=probe", "-c", "user.email=probe@example.invalid", "-c", "commit.gpgsign=false"];
  execFileSync("git", [...identity, ...args], { cwd, stdio: "ignore" });
}

/** The SHA `ref` resolves to inside a scratch repository. */
function rev(root: string, ref: string): string {
  return execFileSync("git", ["rev-parse", ref], { cwd: root, encoding: "utf8" }).trim();
}

/**
 * A scratch repository holding a real copy of the gate and of the checker it pipes into.
 *
 * `main` carries two commits, so a base that is NOT HEAD exists while HEAD still sits
 * on `main` — the only shape where a hardcoded `refs/heads/main` comparison is trivially
 * equal and an explicit base is the difference between a real and an imaginary vacuity.
 * No remote is configured, so the script's own `git fetch` degrades to its documented
 * last-known-state warning without touching the network.
 */
function scratchGateRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "fallow-vacuity-"));
  scratchRepos.push(root);
  for (const dir of ["scripts", "node_modules/.bin"]) mkdirSync(join(root, dir), { recursive: true });
  for (const [name, source] of Object.entries(GATE_SOURCES)) copyFileSync(source, join(root, "scripts", name));
  const stub = '#!/usr/bin/env bash\ncat "$FAKE_REPORT"\n';
  writeFileSync(join(root, "node_modules", ".bin", "fallow"), stub, { mode: 0o755 });
  gitAt(root, "init", "--quiet", "-b", "main");
  gitAt(root, "commit", "--quiet", "--allow-empty", "-m", "base");
  gitAt(root, "commit", "--quiet", "--allow-empty", "-m", "tip on main");
  return root;
}

/**
 * Commit an unrelated root on its own branch and return to `main`.
 *
 * The orphan root shares no ancestor with `main`'s history, which is the shape a shallow or
 * grafted checkout presents: the base ref RESOLVES, and `merge-base` against HEAD is empty.
 */
function unrelatedRoot(root: string): string {
  gitAt(root, "checkout", "--quiet", "--orphan", "unrelated");
  gitAt(root, "commit", "--quiet", "--allow-empty", "-m", "unrelated root");
  const sha = rev(root, "HEAD");
  gitAt(root, "checkout", "--quiet", "main");
  return sha;
}

/** Run the copied gate in `root` with the stub analyzer emitting `report`, bounded in time. */
function runGate(root: string, report: unknown, extraEnv: Record<string, string> = {}) {
  const reportPath = join(root, "report.json");
  writeFileSync(reportPath, JSON.stringify(report));
  const env = {
    ...process.env, FAKE_REPORT: reportPath, FALLOW_BASE: "", FALLOW_CI_REQUIRE_DISTINCT_BASE: "",
    PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ""}`, ...extraEnv,
  };
  return spawnSync("bash", ["scripts/fallow-ci.sh"], { cwd: root, encoding: "utf8", env, timeout: 60_000 });
}

describe("Fallow vacuity precheck without FALLOW_BASE", () => {
  // Leg 1 — unchanged behaviour. HEAD is `main`'s tip, so merge-base(refs/heads/main, HEAD)
  // IS HEAD: the guard must refuse under CI's strict variable, and warn then let the report
  // boundary fail closed when it is unset.
  it("refuses a base that is HEAD, in both of its modes", () => {
    const root = scratchGateRepo();
    const strict = runGate(root, audit("main", 0), CI_STRICT);
    expect(strict.status).toBe(2);
    expect(strict.stderr).toContain("refusing to run");
    expect(strict.stderr).toContain("(merge-base(refs/heads/main, HEAD) is HEAD");
    expect(strict.stdout).not.toContain("introduced since");

    const lenient = runGate(root, audit("main", 0));
    expect(lenient.status).toBe(2);
    expect(lenient.stderr).toContain("WARNING");
    expect(lenient.stderr).toContain("refs/heads/main already contains everything this checkout has");
    expect(lenient.stderr).toContain("compared nothing");
    expect(lenient.stderr).toContain('compared 0 files against base "main"');
  });
});

describe("Fallow vacuity precheck with an explicit FALLOW_BASE", () => {
  // Leg 2 — the defect. HEAD is `main`'s tip and FALLOW_BASE names an earlier commit, which is
  // a real comparison. The guard must judge THAT ref, so the run proceeds and never claims it
  // compared nothing.
  it("proceeds when the explicit base is not HEAD, and never claims it compared nothing", () => {
    const root = scratchGateRepo();
    const base = rev(root, "HEAD~1");
    expect(base).not.toBe(rev(root, "HEAD"));
    const result = runGate(root, audit(base, 3), { ...CI_STRICT, FALLOW_BASE: base });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`(the merge-base with ${base})`);
    expect(result.stdout).toContain("0 dead-code, 0 complexity, 0 duplication introduced");
    expect(result.stderr).not.toContain("compared nothing");
    expect(result.stderr).not.toContain("refusing to run");
  });

  // Leg 3 — anti-over-correction. Honouring the variable is not trusting it: an explicit base
  // that resolves to HEAD is still vacuous, so it must still be refused and the analyzer must
  // never run.
  it("still refuses an explicit base that resolves to HEAD", () => {
    const root = scratchGateRepo();
    const result = runGate(root, audit("refs/heads/main", 3), { ...CI_STRICT, FALLOW_BASE: "refs/heads/main" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("refusing to run");
    expect(result.stderr).toContain("compared nothing");
    expect(result.stderr).toContain("refs/heads/main already contains everything this checkout has");
    expect(result.stdout).not.toContain("introduced since");
  });
});

describe("Fallow vacuity precheck: a base that cannot be compared against", () => {
  // Requirement 1 — an explicit base this checkout cannot resolve to a commit is a
  // configuration error, not a degraded comparison: fatal, naming that ref, and the analyzer
  // never runs, so no verdict line can be mistaken for a measurement.
  it("fails non-zero naming an explicit base that does not resolve", () => {
    const root = scratchGateRepo();
    const missing = "no-such-base-branch";
    const result = runGate(root, audit(missing, 3), { ...CI_STRICT, FALLOW_BASE: missing });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(missing);
    expect(result.stderr).toContain("cannot resolve to a commit");
    expect(result.stdout).not.toContain("introduced since");
  });

  // Requirement 2 — the ref RESOLVES but has no common ancestor with HEAD. The run is kept,
  // and it must say out loud that it compared the whole tree instead of a changeset.
  it("warns loudly when the base exists but shares no ancestor with HEAD", () => {
    const root = scratchGateRepo();
    const orphan = unrelatedRoot(root);
    const result = runGate(root, audit(orphan, 3), { ...CI_STRICT, FALLOW_BASE: orphan });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain(`${orphan} exists but shares no common ancestor with HEAD`);
    expect(result.stderr).toContain("WITHOUT --changed-since");
    expect(result.stderr).toContain("the whole tree, not a changeset");
    expect(result.stderr).toContain("Set FALLOW_BASE=<ref> to name the comparison explicitly");
    expect(result.stderr).toContain("compared zero files");
    expect(result.stdout).not.toContain("--changed-since");
  });
});

// S3's other half: the message must name the ref the guard EVALUATED, and the unset path's text
// must not drift while the explicit path learns a new name. Both are byte-level claims, so they
// are asserted as such rather than as substrings of whichever ref a hardcoded comparison used.
describe("Fallow vacuity precheck: the ref the message names", () => {
  // Leg 4 — S3 byte-identity: an empty FALLOW_BASE is the unset path, and its text must not drift.
  it("keeps the unset path's refusal message byte-identical", () => {
    const root = scratchGateRepo();
    const head = rev(root, "HEAD");
    const strict = runGate(root, audit("main", 0), CI_STRICT);
    // The degraded-path warning is now emitted on stderr too, so select the refusal line by its
    // own prefix instead of by position; the byte-level claim below is unchanged.
    expect(strict.stderr.split("\n").find((line) => line.startsWith("Fallow CI: refusing"))).toBe(
      `Fallow CI: refusing to run — refs/heads/main already contains everything this checkout has (merge-base(refs/heads/main, HEAD) is HEAD, ${head}), so the gate compared nothing and a pass would be a statement about nothing. Move local main to the real comparison base, or check out the branch you meant to gate.`,
    );
  });

  // Leg 5 — S2/S3: a SHA-shaped explicit base that IS HEAD is refused, naming that SHA.
  it("names the explicit base it evaluated when it refuses", () => {
    const root = scratchGateRepo();
    const head = rev(root, "HEAD");
    const result = runGate(root, audit(head, 1), { ...CI_STRICT, FALLOW_BASE: head });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      `Fallow CI: refusing to run — ${head} already contains everything this checkout has (merge-base(${head}, HEAD) is HEAD, ${head})`,
    );
    expect(result.stderr).toContain("Point FALLOW_BASE at a base that is not HEAD");
    expect(result.stdout).not.toContain("introduced since");
  });
});
