/**
 * @file test/post-checkout-required-hook.test.ts
 * @description Pins the REQUIRED_HOOKS decision in `scripts/hooks-wiring.ts` — `--verify` refuses a
 * checkout missing `.husky/post-checkout` — AND the documented `pre-merge-commit` gap that stays
 * green on purpose, so a future reader does not "fix" the gap by accident.
 *
 * Spec: odd/tasks/detached-checkout-tripwire.md — S7.
 *
 * ## Tier: `unit` by the partitioner, spawned-process in behaviour
 *
 * Every case runs real `node` and `git` processes in a `git init` fixture under `os.tmpdir()`.
 * Still `scripts/test-partition.ts` lists this file under `unit`, because it scans a test file's
 * OWN raw source and does not follow imports, and its spawn patterns (`SPAWN_PATTERNS`) do not
 * name `test/fixtures/hooks-git-fixture.ts`, where the child-process runner lives. The tier is a
 * documented gap in the partitioner, not something a test repairs by adding a token.
 *
 * ## Why this pin exists
 *
 * `test/hooks-wiring.test.ts` holds its own three-entry copy of `REQUIRED_HOOKS`, so no committed
 * test failed when `"post-checkout"` was added to (or removed from) the real list in
 * `scripts/hooks-wiring.ts`. This suite copies the real script fresh into each fixture and runs
 * `--verify`, so the wiring decision itself is what is asserted.
 *
 * ## Why the fixtures are hermetic
 *
 * A fixture is a fresh `git init` that copies `scripts/hooks-wiring.ts` (self-contained: it imports
 * only `node:` builtins) and the five hooks out of this repository, preserving their mode. It
 * never touches the live clone, never reads git history or a fixed commit from it, and needs no
 * network or database. Global and system git config are isolated through the shared fixture
 * preamble, `test/fixtures/hooks-git-fixture.ts`.
 */
import { chmodSync, copyFileSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  HOOKS_DIR,
  REPO_ROOT,
  cleanupTempDirs,
  createTempDir,
  gitRunner,
  initFixtureRepo,
  run,
} from "./fixtures/hooks-git-fixture.js";

/** The five hooks this suite copies: every REQUIRED_HOOKS entry plus the named verify gap. */
const COPIED_HOOKS = ["pre-commit", "pre-push", "commit-msg", "post-checkout", "pre-merge-commit"] as const;

/** The exact refusal `--verify` prints when `post-checkout` is missing. */
const MISSING_POST_CHECKOUT =
  "hooks: .husky/post-checkout is missing, so git would skip it and the commit gate would not run.\n";

/** One hermetic fixture holding a fresh copy of the real script and hooks, plus its verifier. */
function fixture(): { dir: string; verify: () => { status: number | null; stdout: string; stderr: string } } {
  const dir = createTempDir("post-checkout-required-");
  mkdirSync(path.join(dir, "scripts"), { recursive: true });
  copyFileSync(path.join(REPO_ROOT, "scripts/hooks-wiring.ts"), path.join(dir, "scripts/hooks-wiring.ts"));
  for (const hook of COPIED_HOOKS) {
    const dst = path.join(dir, HOOKS_DIR, hook);
    mkdirSync(path.dirname(dst), { recursive: true });
    copyFileSync(path.join(REPO_ROOT, HOOKS_DIR, hook), dst);
    chmodSync(dst, 0o755);
  }
  const git = gitRunner(dir);
  initFixtureRepo(git);
  git(["config", "--local", "core.hooksPath", HOOKS_DIR]);
  return { dir, verify: () => run(process.execPath, ["scripts/hooks-wiring.ts", "--verify"], dir) };
}

afterEach(cleanupTempDirs);

it("requires post-checkout while pre-merge-commit stays the named verify gap (S7)", () => {
  const intact = fixture().verify();
  expect(intact.status).toBe(0);
  expect(intact.stderr).toBe("");

  const gap = fixture();
  rmSync(path.join(gap.dir, HOOKS_DIR, "pre-merge-commit"));
  const gapResult = gap.verify();
  expect(gapResult.status).toBe(0); // documented gap
  expect(gapResult.stderr).toBe("");

  const missing = fixture();
  rmSync(path.join(missing.dir, HOOKS_DIR, "post-checkout"));
  const refused = missing.verify();
  expect(refused.status).toBe(1);
  expect(refused.stderr).toBe(MISSING_POST_CHECKOUT);
});
