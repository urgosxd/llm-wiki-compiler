/**
 * @file Regression guard for the derived test selection built on vite's module graph.
 *
 * `scripts/module-graph.ts` answers one question — "which collected test files
 * reach this source file?" — because `vitest related` can print that selection but
 * cannot return it as data (vitest 3.2.7 has no enumeration mode). The crawl is
 * therefore a second resolver standing next to `related`, and the only thing that
 * keeps it honest is parity against the real one. That parity is frozen here as two
 * literal arrays produced by `vitest related` at commit
 * a12fd91f1fe850e77b46a0698cec29ae22e188fa: 7 files for
 * `packages/wiki/src/index.ts`, and 31 for that file plus
 * `packages/wiki/src/sdk/compiler-composition.ts`.
 *
 * BOTH ORACLES WERE LAST RE-FROZEN AT 7 AND 31 BY
 * `test/linter/maintenance-axes-parity-corpus.test.ts`, a NEW file added by the
 * wiki-maintenance-checks feature. That suite imports the single oracle input DIRECTLY —
 * `packages/wiki/src/index.ts` on its line 31, for `createWiki` — so its selection by
 * `vitest related` is correct and not incidental: the dependency is the very edge the crawl
 * follows. It is therefore selected for the single input and, the pair being a superset,
 * for the pair too. That is one entry in each list and no other entry moved; the LIVE
 * `vitest related` on this tree returns exactly these arrays. The pin records a POPULATION,
 * and a population that changed for a real reason is recorded deliberately rather than
 * loosened — every file is still named exactly, and the depth assertion below still holds.
 *
 * THE PAIR ORACLE HAD BEEN RE-FROZEN AT 30 BY `test/sdk/okf-export-journal-env.test.ts`
 * AND `test/sdk/two-stack-env-guard.test.ts`. The first drives
 * `createWiki({ root, env }).exportOkf()` and reads the written bundle back, the second
 * drives the shared two-Stack opening those suites are built on, so both reach the pair
 * inputs the way the entries below are reached; the LIVE `vitest related` on this tree
 * returns these 30 files, the single-input selection still returns the same 6, and no
 * other entry moved.
 *
 * THE PAIR ORACLE HAD BEEN RE-FROZEN AT 28 BY `test/sdk/export-json-env.test.ts`.
 * That suite drives `createWiki({ root, env }).exportJson()` through the SDK facade, so
 * it reaches both oracle inputs the way the entries below are reached; the LIVE
 * `vitest related` on this tree returned those 28 files and no other entry moved.
 *
 * THE PAIR ORACLE HAD BEEN RE-FROZEN AT 27 BY `test/sdk/okf-export-env.test.ts` AND
 * `test/sdk/okf-import-env.test.ts`. Both drive `createWiki({ root, env }).exportOkf()`
 * and `.importOkf()` through the SDK facade, so they reach both oracle inputs the way
 * the entries below are reached; the LIVE `vitest related` on this tree returned those
 * 27 files and no other entry moved.
 *
 * THE PAIR ORACLE HAD BEEN RE-FROZEN AT 25 BY `test/sdk/context-pack-env.test.ts`.
 * That suite drives `createWiki({ root, env }).getContextPack()` through the SDK
 * facade, so it reaches both oracle inputs: the live `vitest related` above returns it
 * in the pair selection and not in the single one. It is an addition to the frozen
 * oracle, not a loosening of it -- the list still names every file exactly, and the
 * entry below that the core collapse removed stays out for the reason recorded here.
 *
 * THE PAIR ORACLE HAD BEEN RE-FROZEN AT 24 BEFORE THAT BY `test/sdk/query-citation-env.test.ts`,
 * whose `createWiki({ root, env }).query()` reaches both oracle inputs the same way.
 *
 * THE PAIR ORACLE HAD BEEN RE-FROZEN AT 23 BEFORE THAT BY `test/stack-authority-masquerade.test.ts`,
 * whose `createWiki({ root }).ingest()` and `.compile()` reach both oracle inputs the same way.
 *
 * THE PAIR ORACLE HAD ALREADY BEEN RE-FROZEN AT 22 BY THE CORE COLLAPSE, AND ONE ENTRY LEFT IT.
 * It listed 23 and included `test/artifact/entries-load.test.ts`. That file reached
 * `sdk/compiler-composition.ts` only THROUGH the root bundle it evaluates: at the
 * oracle commit `dist/index.js` was a 108 KB facade whose one engine statement was
 * `import { withQuiet, createWikiCoreAtRoot } from "@atomicstrata/llmwiki-core/compiler-sdk"`,
 * and `vitest.config.ts` aliased that specifier back to
 * `packages/wiki/src/sdk/compiler-composition.ts`, so the crawl followed the alias.
 * `odd/tasks/collapse-core-package.md` inlined the engine (the bundle no longer names
 * that specifier) and deleted both core aliases with the package, and the artifact
 * suite was then consolidated onto `test/artifact/artifact-text.ts`. The file now
 * reaches only build output and that helper, so the pair property genuinely no longer
 * holds for it — and the LIVE `vitest related` on this tree agrees, returning these
 * 22 files and not that one. The crawler was right; the frozen oracle was stale by one
 * entry. Nothing else about the pair changed.
 *
 * WHY THE ORACLE IS FROZEN AND NOT CALLED LIVE. Comparing two resolvers inside one
 * test would let a shared misreading of the graph pass on both sides. The oracle
 * has to sit where a change to the crawler cannot reach it.
 *
 * THE DEPTH CONTRAST IS LOAD-BEARING. `transformRequest` records only a module's
 * own imports, so a single pass yields depth-1 closures and stops. The pair of
 * inputs selects 31 files while the single input selects 7 — those are the two
 * frozen oracles below, i.e. the selections the real `vitest related` returned for
 * those inputs, not counts this file derives from the crawl it is testing. A
 * regression back to one pass cannot reach the second number, which is what the
 * strictly-greater assertion below pins. Two clock-free structural guards cover the
 * other, worse regression — a crawl switched from `transformRequest`, which parses a
 * module, to `ssrLoadModule`, which executes it. The first is a spy: the crawl must
 * execute NOTHING, an exact zero rather than a run too slow to hide. The second pins
 * the transform count to the number of distinct URLs, plus a floor above the seed
 * count, so a crawl that degrades from linear to quadratic fails an exact equality
 * instead of a wall clock.
 *
 * WHAT THE EXACTLY-ONCE COUNT DOES NOT COVER. `distinctTransforms === transformsIssued`
 * pins the fixed point's LINEARITY in transform count and nothing beyond that: it cannot
 * see superlinear COST that issues no extra transforms — a regression that recomputes the
 * in-repo id list (`inRepoModuleIds`) once per module instead of once per round would keep
 * the two counts equal while the work grew with the module set. Observing that would need
 * instrumentation inside `scripts/module-graph.ts`, which this change deliberately does
 * not touch. The guards cover an executing crawl and a re-transforming one; the count does
 * not cover a crawl that stays exact in transforms and gets slower in bookkeeping, and
 * nobody should later read it as covering a property it never measured.
 *
 * S1 OF `odd/tasks/hygiene-sweep.md` IS MET HERE. That feature document names this file
 * and this assertion — "Replace the clock assertion with the counted quantity it already
 * computes, and delete the clock" — with the acceptance "no wall-clock budget constant
 * and no elapsed-time assertion". Both hold now: the constant and the elapsed-time
 * assertion are gone, and no other assertion in this file is relaxed.
 *
 * S1's `T1` row in that document is NOT closed by this change: its blocked status is an
 * ownership question recorded in that feature document, not a decision on the merits, and
 * closing another feature's task row is not this branch's call.
 *
 * This file spawns `vitest list` to learn the collected universe, and it calls
 * `execFileSync` literally on purpose: `scripts/test-partition.ts` classifies a test
 * by its content, so this file earns the integration tier from its own evidence
 * rather than from a filename convention.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  closeGraphServer,
  crawlTestClosures,
  createGraphServer,
  relatedTests,
  type GraphServer,
} from "../scripts/module-graph.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");

/** Oracle input one, and the exactly-7 selection `vitest related` returned for it. */
const SINGLE_SOURCES: readonly string[] = ["packages/wiki/src/index.ts"];
const SINGLE_TESTS: readonly string[] = [
  "test/linter/maintenance-axes-parity-corpus.test.ts",
  "test/offline-provider-keyless.test.ts",
  "test/okf-sdk.test.ts",
  "test/parity-default.test.ts",
  "test/query-answer-citations-recovery.test.ts",
  "test/query-answer-citations.test.ts",
  "test/query-publication-sdk-mcp.test.ts",
];

/** Oracle input two, and the exactly-31 selection `vitest related` returned for it. */
const PAIR_SOURCES: readonly string[] = [
  "packages/wiki/src/index.ts",
  "packages/wiki/src/sdk/compiler-composition.ts",
];
const PAIR_TESTS: readonly string[] = [
  "test/compile-options.test.ts",
  "test/compiler/graph-retirement-port-absence.test.ts",
  "test/linter/maintenance-axes-parity-corpus.test.ts",
  "test/offline-provider-keyless.test.ts",
  "test/okf-sdk.test.ts",
  "test/parity-default.test.ts",
  "test/query-answer-citations-recovery.test.ts",
  "test/query-answer-citations.test.ts",
  "test/query-publication-sdk-mcp.test.ts",
  "test/review-option-removal-entries.test.ts",
  "test/sdk/acceptance.test.ts",
  "test/sdk/context-pack-env.test.ts",
  "test/sdk/core-composition.test.ts",
  "test/sdk/create-wiki-root.test.ts",
  "test/sdk/export-json-env.test.ts",
  "test/sdk/facade-env-threading.test.ts",
  "test/sdk/facade-lint-unreachable-db.test.ts",
  "test/sdk/facade.test.ts",
  "test/sdk/ingest-dimensions-port.test.ts",
  "test/sdk/ingest-journal.test.ts",
  "test/sdk/ingest-request-env.test.ts",
  "test/sdk/okf-export-env.test.ts",
  "test/sdk/okf-export-journal-env.test.ts",
  "test/sdk/okf-import-env.test.ts",
  "test/sdk/query-citation-env.test.ts",
  "test/sdk/source-api.test.ts",
  "test/sdk/surface.test.ts",
  "test/sdk/two-stack-env-guard.test.ts",
  "test/stack-authority-masquerade.test.ts",
  "test/status/sources-count-matches-selection.test.ts",
  "test/system-policy-invalidation.test.ts",
];

let server: GraphServer;
let closures: Map<string, Set<string>>;
let collected: string[];
let repoRelativeCollected: Set<string>;
let crawlMs = 0;
let transformsIssued = 0;
let distinctTransforms = 0;
let ssrLoadModuleCalls = 0;

/**
 * Ask the runner itself which files it collects.
 *
 * The universe must come from `vitest`, never from a glob: the crawl has to answer
 * for exactly the files a real run would execute, including whatever `vitest.config.ts`
 * excludes and whatever `test:pack` keeps out of collection.
 */
function collectedTestFiles(): string[] {
  const dir = mkdtempSync(join(tmpdir(), "module-graph-list-"));
  const report = join(dir, "collected.json");
  try {
    execFileSync("corepack", ["pnpm", "exec", "vitest", "list", "--filesOnly", `--json=${report}`], {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: "pipe",
    });
    const entries = JSON.parse(readFileSync(report, "utf8")) as { file: string }[];
    return entries.map((entry) => entry.file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Repo-relative POSIX form of an absolute collected path. */
function repoRelative(absolute: string): string {
  return absolute.slice(REPO_ROOT.length + 1).split("\\").join("/");
}

/** What the crawl asked the server to do, recorded by {@link spyOnCrawlServer}. */
interface CrawlCalls {
  /** URL handed to `transformRequest`, one entry per call, in call order. */
  readonly transformedUrls: string[];
  /** How many times the crawl asked the server to execute a module. */
  readonly ssrLoadModuleCalls: number;
}

/**
 * Watch the two server entry points the crawl could use, changing nothing about them.
 *
 * `createGraphServer` returns vite's own server, whose members are writable, so the
 * spies keep the real implementations and are transparent to the crawl: `transformRequest`
 * still parses each module, `ssrLoadModule` is merely known to have been called if it ever
 * is. The returned snapshot is taken after the crawl, so the counts describe the crawl
 * alone and not this file's own setup.
 */
function spyOnCrawlServer(target: GraphServer): () => CrawlCalls {
  const transformSpy = vi.spyOn(target, "transformRequest");
  const ssrLoadModuleSpy = vi.spyOn(target, "ssrLoadModule");
  return () => ({
    transformedUrls: transformSpy.mock.calls.map(([url]) => url),
    ssrLoadModuleCalls: ssrLoadModuleSpy.mock.calls.length,
  });
}

beforeAll(async () => {
  collected = collectedTestFiles();
  repoRelativeCollected = new Set(collected.map(repoRelative));
  server = await createGraphServer(REPO_ROOT);
  const snapshotCalls = spyOnCrawlServer(server);
  const startedAt = performance.now();
  closures = await crawlTestClosures(server, collected);
  crawlMs = performance.now() - startedAt;
  const calls = snapshotCalls();
  transformsIssued = calls.transformedUrls.length;
  distinctTransforms = new Set(calls.transformedUrls).size;
  ssrLoadModuleCalls = calls.ssrLoadModuleCalls;
  // The millisecond figure below is a MEASUREMENT kept for the record; the assertions in
  // this file are counts, not the clock, so a drifting duration is a reading to re-take.
  console.log(
    `[module-graph] crawlMs=${Math.round(crawlMs)} transformsIssued=${transformsIssued} ` +
      `distinctTransforms=${distinctTransforms} collected=${collected.length} ` +
      `closures=${closures.size} ssrLoadModuleCalls=${ssrLoadModuleCalls}`,
  );
}, 180_000);

afterAll(async () => {
  await closeGraphServer(server);
});

it("crawls every collected test file, keyed by repo-relative POSIX path", () => {
  expect(closures.size).toBe(collected.length);
  const unkeyed = [...repoRelativeCollected].filter((file) => !closures.has(file));
  expect(unkeyed).toEqual([]);
});

it("reproduces vitest related for a single wiki source", () => {
  expect(relatedTests(closures, SINGLE_SOURCES)).toEqual([...SINGLE_TESTS]);
});

it("reproduces vitest related for the wiki source pair", () => {
  expect(relatedTests(closures, PAIR_SOURCES)).toEqual([...PAIR_TESTS]);
});

it("returns only paths that are collected test files on disk", () => {
  const selected = [...relatedTests(closures, SINGLE_SOURCES), ...relatedTests(closures, PAIR_SOURCES)];
  expect(selected.filter((file) => !file.endsWith(".test.ts"))).toEqual([]);
  expect(selected.filter((file) => !existsSync(join(REPO_ROOT, file)))).toEqual([]);
  expect(selected.filter((file) => !repoRelativeCollected.has(file))).toEqual([]);
});

it("proves the fixed point is load-bearing: the pair selects strictly more than the single source", () => {
  expect(SINGLE_SOURCES.length).toBe(1);
  expect(PAIR_TESTS.length).toBeGreaterThan(SINGLE_TESTS.length);
  const single = relatedTests(closures, SINGLE_SOURCES);
  const pair = relatedTests(closures, PAIR_SOURCES);
  expect(pair.length).toBeGreaterThan(single.length);
  expect(single.every((file) => pair.includes(file))).toBe(true);
});

/**
 * The first structural guard, and what replaces the deleted wall-clock ceiling.
 *
 * The regression the ceiling was there to catch is a crawl switched from
 * `transformRequest` (parses a module) to `ssrLoadModule` (executes it): the crawl would
 * then import every fixture and run every top-level side effect, which is both wrong and
 * slow. The spy catches that exactly, an execution count of zero, instead of
 * probabilistically, by watching a duration a loaded host can inflate on its own.
 */
it("never executes a module: the crawl only transforms", () => {
  expect(ssrLoadModuleCalls).toBe(0);
});

/**
 * The second structural guard: the fixed point stays LINEAR in the module count.
 *
 * The linearity is `transformToFixedPoint`'s `state.transformed` memo in
 * `scripts/module-graph.ts`: a URL already transformed is never handed to the server
 * again, so each discovered module costs exactly one transform. A regression that drops
 * the memo re-transforms every known module once per round, so `transformsIssued` exceeds
 * `distinctTransforms` by the round count and the exact equality below fails. It is
 * clock-free: an exact count, not a bound. The floor keeps the guard from passing
 * vacuously, because the crawl reaches many modules the seeds never name.
 */
it("transforms every module it knows about exactly once", () => {
  expect(distinctTransforms).toBe(transformsIssued);
  expect(transformsIssued).toBeGreaterThan(collected.length);
});
