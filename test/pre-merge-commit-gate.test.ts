/**
 * @file test/pre-merge-commit-gate.test.ts
 * @description Pins the merge-commit gate: a merge runs the commit gates through
 * `.husky/pre-merge-commit`, and a failing gate REFUSES the merge instead of logging a line.
 *
 * Spec: the guard gap recorded in `docs/wiki-event-sourced-topology.md` under "Two instrument
 * defects found while certifying, neither fixed here", defect 2 — git dispatches
 * `pre-merge-commit` for a merge commit and chains it to `pre-commit` only when that file
 * exists, so a repository without it merges with no gate at all and reports success.
 *
 * ## Tier: `unit` by the partitioner, spawned-process in behaviour
 *
 * Every case still runs real processes — `git`, and a hook that git invokes itself — in a `git
 * init` fixture under `os.tmpdir()`, and that is the only way the property under test is
 * reachable: not "the file exists", but "git runs it, and a non-zero exit from it stops the
 * merge". `scripts/test-partition.ts` nevertheless lists this file under `unit`, because it
 * scans a test file's OWN raw source and does not follow imports, and the spawn call now lives in
 * `test/fixtures/hooks-git-fixture.ts`. Both sentences are true; do not "correct" either back.
 *
 * ## Non-vacuity rests on the first two cases
 *
 * The BASELINE case shows a merge with no merge gate running NOTHING, and the FIRES case
 * shows the same merge running the gate once the file is there. Without the baseline, a
 * marker written during a merge could be explained by git running `pre-commit` by itself;
 * with it, the marker's cause is the file under test and nothing else.
 *
 * ## Why the fixtures are hermetic
 *
 * A fixture is a fresh `git init` that copies the committed merge hook and the one report
 * checker its stub commit gate consults out of this repository. It never touches the live
 * clone, never adds a worktree to it, never reads git history or a fixed commit from it, and
 * needs no network and no database. Global and system git config are isolated so a
 * developer's machine cannot decide the verdict, and the hooks' `node` is this runner's Node
 * by absolute path, not whatever `PATH` happens to hold. The preamble itself is
 * `test/fixtures/hooks-git-fixture.ts`, shared with `test/hooks-wiring.test.ts`.
 *
 * ## The stub commit gate
 *
 * Running the real `.husky/pre-commit` would mean a full install of this repository inside
 * the fixture. So the fixture's `pre-commit` is a stub whose verdict is the REPOSITORY'S OWN
 * decision code: it pipes a report this case writes into `scripts/check-fallow-report.mjs`,
 * which is what blocks in production (exit 2 over a zero-file comparison, exit 1 over
 * introduced findings). The analyzer is replaced; the decision that refuses the merge is the
 * real one, message included.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  HOOKS_DIR,
  REPO_ROOT,
  cleanupTempDirs,
  createTempDir,
  gitRunner,
  initFixtureRepo,
  type RunResult,
} from "./fixtures/hooks-git-fixture.js";

/** The two hooks this file is about: the merge gate, and the commit gate it delegates to. */
const MERGE_HOOK = `${HOOKS_DIR}/pre-merge-commit`;
const COMMIT_HOOK = `${HOOKS_DIR}/pre-commit`;

/** The gate's own decision code, copied so the stub consults the same bytes production does. */
const REPORT_CHECKER = "scripts/check-fallow-report.mjs";

/** Machine-readable file the delegated commit gate appends to when git runs it. */
const MARKER_NAME = "hook-ran";

/**
 * The one line the merge gate prints for itself.
 *
 * Duplicated here on purpose: a test that imported it from the hook could not notice the hook
 * changing it. It is also what makes "the merge gate ran" answerable from a merge transcript,
 * which is the property the defect this file pins had lost.
 */
const MERGE_NOTICE = "pre-merge-commit: running the commit gates for this merge through .husky/pre-commit.";

/**
 * The report checker's zero-compared-files refusal, for the base the fixture's report names.
 *
 * Quoted from `scripts/check-fallow-report.mjs` rather than imported, for the same reason as
 * the notice above, and truncated at its first sentence because the remainder is remedy text.
 */
const VACUITY_MESSAGE =
  'Fallow gate FAILED: the audit compared 0 files against base "fixture-base", so it measured nothing;';

/** A hermetic `git init` fixture holding a copy of the merge gate and a stub commit gate. */
interface Fixture {
  dir: string;
  marker: string;
  git: (args: readonly string[]) => RunResult;
}

/** One report of the shape `scripts/check-fallow-report.mjs` verifies, over N compared files. */
function fallowReport(comparedFiles: number): string {
  return JSON.stringify({
    command: "audit",
    verdict: "pass",
    base_ref: "fixture-base",
    changed_files_count: comparedFiles,
    attribution: {
      gate: "new-only",
      dead_code_introduced: 0,
      complexity_introduced: 0,
      duplication_introduced: 0,
      dead_code_inherited: 0,
      complexity_inherited: 0,
      duplication_inherited: 0,
    },
  });
}

/** Copy one repository file into `target`, creating parents and keeping the mode. */
function copyInto(target: string, relPath: string): void {
  const source = path.join(REPO_ROOT, relPath);
  const copy = path.join(target, relPath);
  mkdirSync(path.dirname(copy), { recursive: true });
  copyFileSync(source, copy);
  chmodSync(copy, statSync(source).mode);
}

/** Append to the marker file, then let the repository's own report checker decide. */
function stubCommitGate(dir: string, marker: string): void {
  mkdirSync(path.join(dir, HOOKS_DIR), { recursive: true });
  writeFileSync(path.join(dir, "report.json"), fallowReport(1));
  const body = [
    "#!/bin/sh -e",
    `printf '%s\\n' 'pre-commit' >> '${marker}'`,
    `"${process.execPath}" ${REPORT_CHECKER} < report.json`,
    "",
  ].join("\n");
  writeFileSync(path.join(dir, COMMIT_HOOK), body);
  chmodSync(path.join(dir, COMMIT_HOOK), 0o755);
}

/**
 * Create a fresh fixture: `git init`, identity, the real merge gate, a stub commit gate.
 *
 * `core.hooksPath` is left unset here, so the fixture's own setup commits spawn no hook. The
 * one who wants them wired says so in {@link seedHistory}, and only after the setup history
 * exists.
 */
function createFixture(): Fixture {
  const dir = createTempDir("pre-merge-commit-");
  const marker = path.join(dir, MARKER_NAME);
  copyInto(dir, REPORT_CHECKER);
  // Copied only when it is there, so the fixture can express the state this file exists to
  // REFUSE rather than exploding on it: with the merge hook absent, the FIRES case fails on
  // the missing gate — which is the whole point — and the baseline case passes. A tolerance
  // that could hide the absence would be a green suite proving nothing.
  if (existsSync(path.join(REPO_ROOT, MERGE_HOOK))) copyInto(dir, MERGE_HOOK);
  stubCommitGate(dir, marker);
  const git = gitRunner(dir);
  initFixtureRepo(git);
  git(["config", "--local", "advice.ignoredHook", "false"]);
  return { dir, marker, git };
}

/**
 * Build the state every case starts from: `main` at a base commit, `feature` one file ahead.
 *
 * The hooks are wired AFTER the base commit on purpose. The setup commits are fixture
 * machinery, and a marker left behind by them would let a case read a gate that never ran for
 * the case's own merge. The branch commit runs the stub once, and that record is deleted
 * before the case begins for the same reason.
 */
function seedHistory(fixture: Fixture): void {
  writeFileSync(path.join(fixture.dir, "base.txt"), "base\n");
  fixture.git(["add", "-A"]);
  expect(fixture.git(["commit", "-q", "-m", "base"]).status).toBe(0);
  expect(fixture.git(["config", "--local", "core.hooksPath", HOOKS_DIR]).status).toBe(0);
  expect(fixture.git(["checkout", "-q", "-b", "feature"]).status).toBe(0);
  writeFileSync(path.join(fixture.dir, "feature.txt"), "feature\n");
  fixture.git(["add", "-A"]);
  expect(fixture.git(["commit", "-q", "-m", "feature change"]).status).toBe(0);
  expect(fixture.git(["checkout", "-q", "main"]).status).toBe(0);
  rmSync(fixture.marker, { force: true });
}

/** Everything a case's own merge could have produced, in the order the assertions read it. */
function mergeEventually(fixture: Fixture, message: string): RunResult {
  return fixture.git(["merge", "--no-ff", "-m", message, "feature"]);
}

/** The parent shas of `HEAD`, one per entry: the commit first, then its parents. */
function headParents(fixture: Fixture): string[] {
  return fixture.git(["rev-list", "--parents", "-n", "1", "HEAD"]).stdout.trim().split(" ");
}

/** Replace the report the stub commit gate reads, so a case decides which gate verdict fires. */
function setComparedFiles(fixture: Fixture, comparedFiles: number): void {
  writeFileSync(path.join(fixture.dir, "report.json"), fallowReport(comparedFiles));
}

afterEach(cleanupTempDirs);

/**
 * THE BASELINE. This is the defect itself, asserted rather than assumed: with no
 * `.husky/pre-merge-commit`, git creates the merge commit and runs NO commit gate, so the
 * missing guard is indistinguishable from a passing one.
 */
it("runs no gate at all for a merge when the merge hook is absent (the baseline)", () => {
  const fixture = createFixture();
  seedHistory(fixture);
  rmSync(path.join(fixture.dir, MERGE_HOOK), { force: true });
  const merge = mergeEventually(fixture, "merge without a merge gate");
  expect(merge.status).toBe(0);
  expect(merge.stderr).not.toContain(MERGE_NOTICE);
  expect(existsSync(fixture.marker), "no gate may run while the merge hook is missing").toBe(false);
  expect(headParents(fixture)).toHaveLength(3);
});

/**
 * FIRES. A merge observably runs the gate: the merge gate names itself in the transcript AND
 * the delegated commit gate records its own run. Neither alone would do — the notice is one
 * line from the file under test, and the marker is what proves the gates behind it executed.
 */
it("runs the merge gate, and the commit gates behind it, on a real merge --no-ff", () => {
  const fixture = createFixture();
  seedHistory(fixture);
  const merge = mergeEventually(fixture, "merge feature");
  expect(merge.status).toBe(0);
  expect(merge.stderr).toContain(MERGE_NOTICE);
  expect(readFileSync(fixture.marker, "utf8"), "the delegated gate runs exactly once").toBe("pre-commit\n");
});

/**
 * REFUSES. A merge that runs and does not block is a log line, so the failing gate is made
 * to fail through the repository's own report checker, and the refusal is asserted as STATE:
 * `main` unmoved, `MERGE_HEAD` still present, the exact decision message on stderr.
 */
it("refuses the merge when a delegated gate fails, leaving main and MERGE_HEAD in place", () => {
  const fixture = createFixture();
  seedHistory(fixture);
  setComparedFiles(fixture, 0);
  const before = fixture.git(["rev-parse", "main"]).stdout.trim();
  const merge = mergeEventually(fixture, "must be refused");
  expect(merge.status).not.toBe(0);
  expect(merge.stderr).toContain(VACUITY_MESSAGE);
  expect(fixture.git(["rev-parse", "main"]).stdout.trim()).toBe(before);
  expect(fixture.git(["rev-parse", "-q", "--verify", "MERGE_HEAD"]).status, "the refused merge stays in progress").toBe(0);
  expect(readFileSync(fixture.marker, "utf8")).toBe("pre-commit\n");
});

/**
 * RUNS ONCE. An ordinary commit reaches the commit gate through git itself and must never
 * reach the merge gate: a merge guard that also fired on every commit would run the three
 * gates twice on the commit path and change nothing it is meant to protect.
 */
it("never runs the merge gate on an ordinary commit, and runs the commit gate once", () => {
  const fixture = createFixture();
  seedHistory(fixture);
  writeFileSync(path.join(fixture.dir, "feature.txt"), "feature, amended\n");
  fixture.git(["add", "-A"]);
  const commit = fixture.git(["commit", "-q", "-m", "ordinary change"]);
  expect(commit.status).toBe(0);
  expect(`${commit.stdout}${commit.stderr}`).not.toContain(MERGE_NOTICE);
  expect(readFileSync(fixture.marker, "utf8")).toBe("pre-commit\n");
});

/**
 * COMPLETES. The guard is not blocking unconditionally: a content merge whose gates pass
 * lands as the two-parent commit it was asked for, with both parent shas named.
 */
it("lets a content merge with passing gates land as a two-parent commit", () => {
  const fixture = createFixture();
  seedHistory(fixture);
  // `main` is read BEFORE the merge on purpose: after it, `main` names the merge commit
  // itself, and comparing the first parent with it would compare a commit with itself.
  const mainBefore = fixture.git(["rev-parse", "main"]).stdout.trim();
  const feature = fixture.git(["rev-parse", "feature"]).stdout.trim();
  const merge = mergeEventually(fixture, "merge feature");
  expect(merge.status).toBe(0);
  const parents = headParents(fixture);
  expect(parents).toHaveLength(3);
  expect(parents[1]).toBe(mainBefore);
  expect(parents[2]).toBe(feature);
  expect(fixture.git(["show", "HEAD:feature.txt"]).stdout).toBe("feature\n");
});

/**
 * FAST-FORWARD IS EXCLUDED, AND PINNED. A fast-forward merge creates no merge commit, so git
 * never dispatches `pre-merge-commit`: the gates do not run, and must not. Asserted as an
 * OUTCOME rather than as an absence of noise — the merge LANDS, exit 0, a head with one parent
 * — so a later change cannot satisfy this case by refusing the fast-forward, and it carries no
 * gate line and leaves no marker, so the same change cannot quietly start gating it either.
 */
it("lands a fast-forward merge ungated, because a fast-forward creates no merge commit", () => {
  const fixture = createFixture();
  seedHistory(fixture);
  const merge = fixture.git(["merge", "feature"]);
  expect(merge.status).toBe(0);
  expect(merge.stdout).toContain("Fast-forward");
  expect(merge.stderr).not.toContain(MERGE_NOTICE);
  expect(existsSync(fixture.marker), "no gate may run for a merge commit that is never created").toBe(false);
  expect(headParents(fixture)).toHaveLength(2);
});
