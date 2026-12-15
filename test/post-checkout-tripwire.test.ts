/**
 * @file test/post-checkout-tripwire.test.ts
 * @description Pins the detached-HEAD tripwire: a checkout that leaves HEAD detached prints a
 * notice naming the sha, the branch left behind and the command that returns, while a branch
 * switch and an already-detached file checkout stay silent.
 *
 * Spec: odd/tasks/detached-checkout-tripwire.md — S1, S3, S4, S5, S6.
 *
 * ## Tier: `unit` by the partitioner, spawned-process in behaviour
 *
 * Every case runs real `git` processes in a `git init` fixture under `os.tmpdir()`, and a hook
 * that git invokes itself; that is the only way the property under test is reachable. Still
 * `scripts/test-partition.ts` lists this file under `unit`, because it scans a test file's OWN
 * raw source and does not follow imports: the child-process runner lives in
 * `test/fixtures/hooks-git-fixture.ts`, and the partitioner's spawn patterns do not name that
 * fixture. The tier is a documented gap in the partitioner, not something a test repairs by
 * adding a token.
 *
 * ## Why the fixtures are hermetic
 *
 * A fixture is a fresh `git init` that copies only `.husky/post-checkout` out of this repository,
 * preserving its mode. It never touches the live clone, never adds a worktree to it, never reads
 * git history or a fixed commit from it, and needs no network or database. Global and system git
 * config are isolated so a developer's machine cannot decide the verdict. The preamble itself is
 * `test/fixtures/hooks-git-fixture.ts`, shared with the other hook-chain suites.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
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

/** The one hook this file is about, relative to a work-tree top. */
const HOOK = `${HOOKS_DIR}/post-checkout`;

/** The notice headline, duplicated here so the test notices the hook changing it. */
const TRIPWIRE_MARKER = "post-checkout: HEAD is now DETACHED — this checkout is not on a branch.";

/** A hermetic `git init` fixture holding a copy of the tripwire hook. */
interface Fixture {
  dir: string;
  git: (args: readonly string[]) => RunResult;
  baseSha: string;
}

/** Copy the tripwire hook into `dir`, preserving its mode; tolerate its absence for RED runs. */
function copyHookInto(dir: string): void {
  const source = path.join(REPO_ROOT, HOOK);
  if (!existsSync(source)) return;
  const copy = path.join(dir, HOOK);
  mkdirSync(path.dirname(copy), { recursive: true });
  copyFileSync(source, copy);
  chmodSync(copy, statSync(source).mode);
}

/**
 * Create a fresh fixture: `git init` on `main` with two commits, a `feature` branch, and hooks
 * wired only after the setup history exists so setup commits run no hook.
 */
function createFixture(): Fixture {
  const dir = createTempDir("post-checkout-tripwire-");
  copyHookInto(dir);
  const git = gitRunner(dir);
  initFixtureRepo(git);
  writeFileSync(path.join(dir, "base.txt"), "base\n");
  git(["add", "-A"]);
  expect(git(["commit", "-q", "-m", "base"]).status).toBe(0);
  const baseSha = git(["rev-parse", "HEAD"]).stdout.trim();
  writeFileSync(path.join(dir, "tip.txt"), "tip\n");
  git(["add", "-A"]);
  expect(git(["commit", "-q", "-m", "tip"]).status).toBe(0);
  expect(git(["config", "--local", "core.hooksPath", HOOKS_DIR]).status).toBe(0);
  expect(git(["branch", "feature"]).status).toBe(0);
  return { dir, git, baseSha };
}

afterEach(cleanupTempDirs);

it("fires with the sha and the branch left behind when a checkout detaches HEAD", () => {
  const fixture = createFixture();
  const checkout = fixture.git(["checkout", fixture.baseSha]);
  expect(checkout.status, "the hook must not turn the checkout into a failure").toBe(0);
  expect(checkout.stderr).toContain(TRIPWIRE_MARKER);
  expect(checkout.stderr).toContain(`post-checkout:   detached at   ${fixture.baseSha}`);
  expect(checkout.stderr).toContain("post-checkout:   branch left   main");
  expect(checkout.stderr).toContain("post-checkout:   return with   git switch main");
  expect(fixture.git(["symbolic-ref", "-q", "--short", "HEAD"]).status).not.toBe(0);
});

it("stays silent when git switch leaves HEAD on a branch", () => {
  const fixture = createFixture();
  const switched = fixture.git(["switch", "feature"]);
  expect(switched.status).toBe(0);
  expect(switched.stderr).not.toContain(TRIPWIRE_MARKER);
  expect(fixture.git(["symbolic-ref", "-q", "--short", "HEAD"]).stdout.trim()).toBe("feature");
});

it("stays silent on a file checkout while already detached (the $3 gate)", () => {
  const fixture = createFixture();
  const detached = fixture.git(["checkout", fixture.baseSha]);
  expect(detached.stderr).toContain(TRIPWIRE_MARKER);
  writeFileSync(path.join(fixture.dir, "base.txt"), "changed\n");
  const fileCheckout = fixture.git(["checkout", "--", "base.txt"]);
  expect(fileCheckout.status).toBe(0);
  expect(fileCheckout.stderr).not.toContain(TRIPWIRE_MARKER);
  expect(fixture.git(["symbolic-ref", "-q", "--short", "HEAD"]).status).not.toBe(0);
});
