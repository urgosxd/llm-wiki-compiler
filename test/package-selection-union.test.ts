/**
 * @file Pin the union guarantee: every collected test belongs to a task surface.
 *
 * THE ASSERTION THAT MAKES A FILTER SAFE. A per-package test selection is only
 * worth having if the packages together still cover the whole suite. If one
 * package's derived selection quietly loses a file, `turbo run test
 * --filter=@repo/wiki` stays green while that file stopped running — a green that
 * stopped looking. So every collected test must land in a package that attributes
 * it, the `meta` bucket (a test of the tooling: `scripts/`, `test/fixtures/`,
 * `test/sdk/`, `test/artifact/`, `test/vendor/`), or the `orphan` bucket (a test whose
 * closure reaches no repo module
 * at all). Whatever is left over is the hole, and it must now be EMPTY: the one
 * test that used to be allowed here reached the built `dist/` of
 * `@atomicstrata/llmwiki-core`, and the collapse deleted that package, so the
 * exemption went with it. Emptying it is a STRENGTHENING of the guard, not a
 * relaxation — there is no list left that a second hole could join.
 *
 * WHY THE CENSUS IS PRINTED AND NOT BAKED. The total grows every time this feature
 * adds a test, so a literal `819`/`820` would be a stale number that fails for the
 * wrong reason. The test asserts against the freshly collected list and prints the
 * four bucket counts beside it, so a reader sees the shape of the partition.
 *
 * WHY PACKAGES MAY OVERLAP. Hundreds of tests at this base reach more than one
 * package's sources, and that is correct: a test of the wiki SDK genuinely
 * exercises `@repo/foundation` types too. Overlap between packages is KEPT —
 * narrowing it would be a cross-package refactor nobody asked for — so only the
 * package/meta, package/orphan and meta/orphan pairs are asserted disjoint.
 *
 * This file spawns `vitest list` through `execFileSync`, deliberately literally:
 * `scripts/test-partition.ts` classifies a test by its content, so this file earns
 * the integration tier from its own evidence rather than from a filename.
 */

import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  closeGraphServer,
  crawlTestClosures,
  createGraphServer,
  type GraphServer,
} from "../scripts/module-graph.js";
import {
  META_ROOTS,
  PACKAGE_SURFACES,
  TYPE_ONLY_DEPENDENTS,
  assertCoverage,
  deriveTypeOnlyDependents,
  moduleReachesOf,
  packageOfSpecifier,
  partition,
  type PartitionResult,
  type TypeOnlyPair,
} from "../scripts/package-selection.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");

/**
 * The tests no surface can claim.
 *
 * This list is EMPTY, and it is empty because the package is gone rather than because
 * the guard was relaxed. Its single former member, `test/artifact/facade-surface.test.ts`,
 * imported `packages/llmwiki-core/dist/index.js` and `compiler-sdk.js` dynamically — the
 * built artefacts of `@atomicstrata/llmwiki-core` — and reached nothing else in the
 * repository, so no package, `meta` root or `orphan` rule could claim it. That package no
 * longer exists (`odd/tasks/collapse-core-package.md`), and the test died with its
 * subject.
 *
 * WHAT REPLACED THE ALLOWANCE IS STRICTER: the leftover bucket must be empty. A name
 * appearing there now fails the run instead of needing to be added to a list, so a new
 * unreachable test cannot be absorbed by editing this constant.
 */
const UNATTRIBUTABLE: readonly string[] = [];

/**
 * The orphan ratchet, frozen at the run that introduced this guard.
 *
 * THE DIRECTION MATTERS. A NAME APPEARING HERE IS A REGRESSION TO INVESTIGATE, not
 * a line to paste: it means a test reached no package source root and no meta
 * root, which is exactly the hole this guard exists to catch, so find out why it
 * stopped being attributed before touching this list. A name DISAPPEARING is a
 * decrease — delete its entry. Never regenerate the list to make a red test pass.
 */
const FROZEN_ORPHANS: readonly string[] = [
  "test/apply-schemas-check-flag.test.ts",
  "test/artifact/dist-specifiers.test.ts",
  // LEGITIMATELY ORPHAN, investigated not pasted: this file must load the package root the
  // way a CONSUMER loads it — in a plain `process.execPath` child process, deliberately
  // outside the Vitest resolver, which is precisely the shape that could not see the
  // defect it guards. It imports no repo module: only `vitest` and `node:child_process`,
  // `node:fs/promises`, `node:path`, `node:url`. So no `@repo/*` package filter can ever
  // select it and it runs in the full suite only. There is nothing to fix; a test written
  // this way lands here by construction, not as debt.
  "test/artifact/foundation-root-entry.test.ts",
  // LEGITIMATELY ORPHAN, investigated not pasted: this file is a STATIC TEXT GUARD over
  // the image recipe `packages/llmwiki-kg/Dockerfile` and its entry script
  // `packages/llmwiki-kg/docker/entry.sh`, both read as text through `readFile`/`stat`
  // under `REPO_ROOT`. It imports no repo module — only `vitest` and `node:fs/promises`,
  // `node:path`, `node:url` — so no `@repo/*` package filter can ever select it, which is
  // exactly the orphan rule. Its subject is the image entrypoint, and it exists so the
  // provider selection and embeddings split are baked in rather than supplied by a
  // hand-written `docker run` `Cmd`. There is nothing to fix; a test written this way
  // lands here by construction.
  "test/artifact/kg-container-entry.test.ts",
  "test/boundary-gate-visible-forms.test.ts",
  "test/build-stamp-source-coverage.test.ts",
  "test/ci/fallow-report-gate.test.ts",
  "test/config-prose-rot-guard.test.ts",
  "test/dimensions/kg-config-laziness.test.ts",
  // RETIRED as a DECREASE (T18b of `odd/tasks/wiki-topology-flip.md`), not as a relaxation: this file
  // used to sit here because its import closure was empty BY DESIGN, and since T18b it imports its
  // census scanner from `test/fixtures/`, which is a `META_ROOTS` directory — so the selection now
  // attributes it to `meta`, the bucket that exists for "a test of the tooling", and the orphan entry
  // became stale. A name DISAPPEARING is the decrease direction this ratchet's contract names. The
  // argument the entry also carried — that a FOUR-roots census must not be relocated under one of the
  // packages it censuses, or `turbo run test --filter=@repo/wiki` would run an assertion about kg and
  // foundation — is still true and now lives in that file's own header, beside the thing it constrains.
  // LEGITIMATELY ORPHAN, investigated not pasted: test/engines-node-range.test.ts and
  // test/hook-node-selection.test.ts are the hook-chain and `engines` guards added by
  // odd/tasks/fix-husky-gate-fails-open.md. Each imports no repo
  // module — only `vitest` and node builtins — and reaches its subject as TEXT or as a
  // spawned process (`.husky/*`, `package.json`), never through the import graph, so no
  // `@repo/*` package filter can select them and they run in the full suite only. There is
  // nothing to fix; a test written this way lands here by construction. The third hook-chain
  // guard, `test/hooks-wiring.test.ts`, was re-attributed from `orphan` to `meta` when commit
  // `71476f2d` made it import `test/fixtures/hooks-git-fixture.ts` under the `test/fixtures`
  // META_ROOT, and its frozen entry was removed per the decrease rule.
  "test/engines-node-range.test.ts",
  // LEGITIMATELY ORPHAN, investigated not pasted: this file pins the env example
  // files `packages/llmwiki-kg/.env.example`, `docker/hub.env.example`,
  // `docker/env.example`, `.env.synthetic.example` and the `dotenv` cwd resolution in
  // `packages/api/src/load-environment.ts`. It imports no repo module — only node
  // builtins and `vitest` — so it is cross-package by subject and package-less by
  // import graph: no package filter can select it and it runs in the full suite only.
  // There is nothing to fix; a test written this way lands here by construction.
  "test/env-examples-and-dotenv-cwd.test.ts",
  "test/gate-zone-paths-exist.test.ts",
  "test/hook-node-selection.test.ts",
  "test/kg-test-program-coverage.test.ts",
  "test/no-executable-root-src-walks.test.ts",
  "test/no-removed-cli-adverts.test.ts",
  "test/no-research-branch-in-core.test.ts",
  // LEGITIMATELY ORPHAN, investigated not pasted: this file pins `turbo.json` and
  // the workspace manifests as POLICY DATA. It imports no repo module at all — only
  // `node:fs`, `node:path` and `vitest` — and reads `turbo.json` and each
  // `packages/*/package.json` with `readFileSync`, so its closure is itself and
  // nothing else, which is exactly the orphan rule. There is nothing for a package
  // to attribute it to and nothing to fix; a test written this way lands here by
  // construction.
  "test/package-task-selection.test.ts",
  "test/pnpm-migration-wiring.test.ts",
  "test/provenance-metadata-shape.test.ts",
  "test/query-candidate-id-absent.test.ts",
  // LEGITIMATELY ORPHAN, investigated not pasted: added by T1 of compile-job as the shape pin
  // over `wiki.compile_job` in the migration SQL and its registration in the shell runner. It
  // imports no repo module - only node:fs and vitest - and reads the migration and
  // scripts/apply-schemas.sh as TEXT through readFileSync/import.meta.url, so no @repo/* package
  // filter can select it and it runs in the full suite only. There is nothing to fix; a test
  // written this way lands here by construction.
  "test/schema/compile-job-migration.test.ts",
  // LEGITIMATELY ORPHAN, investigated not pasted: added by e2f4c614 as the union pin over
  // scripts/apply-schemas.sh, which it reads as TEXT through readFileSync/statSync under
  // path. It imports no repo module - only node:fs, node:path and vitest - and its subject is
  // a `.sh` file that no module imports, so the related-file route cannot reach it either:
  // `vitest related scripts/apply-schemas.sh` selects ZERO files, because the runner's related
  // mode resolves importers of a module and a shell script has none. So no @repo/* package
  // filter can ever select it and it runs in the full suite only. There is nothing to fix; a
  // test written this way lands here by construction.
  "test/schema/merge-union-registry.test.ts",
  // LEGITIMATELY ORPHAN, investigated not pasted: this file imports no repo module - only
  // node:fs, node:path, node:url and vitest - and reads scripts/apply-schemas.sh as TEXT to
  // derive the tenant-table population, so no @repo/* package filter can select it and it runs
  // in the full suite only. A test written this way lands here by construction.
  "test/schema/tenant-registration-coverage.test.ts",
  // LEGITIMATELY ORPHAN, investigated not pasted: added by f2b2d96f; node builtins + vitest only.
  "test/scripts/fallow-base-precheck.test.ts",
  "test/sdk/published-dimensions-port.test.ts",
  "test/vendor-fonts-target.test.ts",
  // LEGITIMATELY ORPHAN, investigated not pasted: this file pins the FAIL-FAST refusal of
  // the root-owned preflight `scripts/vendor-preflight.ts`, not a workspace package. Its
  // import closure is empty — only `vitest`, `node:child_process` and `node:path` — so no
  // `--filter=@repo/<pkg>` clause can attribute it; the only route that could is a package
  // `directory` clause, which would falsely attribute a test of root tooling to a package.
  // It spawns a child process, so it is integration-tier, not unit. The root gate `//#test`,
  // which is what CI runs, collects it, so nothing is lost and nothing needs fixing.
  "test/vendor-preflight-failfast.test.ts",
  // LEGITIMATELY ORPHAN, investigated not pasted: this file pins the import FORMS that same
  // root-owned preflight must recognise, each in a throwaway temp root outside the checkout.
  // Its import closure is empty — only `vitest` and node builtins — so no `--filter=@repo/<pkg>`
  // clause can attribute it without the same false attribution of root tooling to a package.
  // It spawns a child process, so it is integration-tier, not unit. The root gate `//#test`
  // collects it, so nothing is lost and nothing needs fixing.
  "test/vendor-preflight-forms.test.ts",
  "test/viewer-client-graph.test.ts",
  "test/viewer-css-specificity.test.ts",
  "test/viewer-dom-helpers.test.ts",
  "test/viewer-format.test.ts",
  "test/viewer-graph-compact.test.ts",
  "test/viewer-graph-initial-fit.test.ts",
  "test/viewer-graph-theming.test.ts",
  "test/viewer-layout-css.test.ts",
  "test/viewer-narrow-chrome.test.ts",
  "test/viewer-stage-facts.test.ts",
  "test/viewer-theme-css.test.ts",
];

let server: GraphServer;
let collected: string[];
let result: PartitionResult;
let derivedPairs: readonly TypeOnlyPair[];

/** Repo-relative POSIX form of an absolute collected path. */
function repoRelative(absolute: string): string {
  return absolute.slice(REPO_ROOT.length + 1).split("\\").join("/");
}

/**
 * Ask the runner itself which files it collects.
 *
 * The universe must come from `vitest`, never from a glob: the partition has to
 * answer for exactly the files a real run would execute, including whatever
 * `vitest.config.ts` excludes and whatever `test:pack` keeps out of collection.
 * A bare `--json` prints the report to stdout, so there is no temp file to place
 * outside the repository and none to clean up.
 */
function collectedTestFiles(): string[] {
  const raw = execFileSync("corepack", ["pnpm", "exec", "vitest", "list", "--filesOnly", "--json"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const entries = JSON.parse(raw) as { file: string }[];
  return entries.map((entry) => repoRelative(entry.file));
}

beforeAll(async () => {
  collected = collectedTestFiles();
  server = await createGraphServer(REPO_ROOT);
  const closures = await crawlTestClosures(server, collected);
  result = partition({ collected, closures });
  derivedPairs = deriveTypeOnlyDependents(REPO_ROOT, { collected, result }).pairs;
}, 180_000);

afterAll(async () => {
  await closeGraphServer(server);
});

/** Every bucket member, deduplicated across the packages that legitimately overlap. */
function coveredTests(source: PartitionResult): Set<string> {
  return new Set([...[...source.packages.values()].flat(), ...source.meta, ...source.orphan]);
}

/** The collected universe the partition is required to attribute. */
function attributableUniverse(): string[] {
  return collected.filter((file) => !UNATTRIBUTABLE.includes(file));
}
/** How many tests more than one package claims, which is expected and kept. */
function multiPackageCount(source: PartitionResult): number {
  const claims = new Map<string, number>();
  for (const files of source.packages.values()) {
    for (const file of files) claims.set(file, (claims.get(file) ?? 0) + 1);
  }
  return [...claims.values()].filter((count) => count > 1).length;
}

/** The bucket census, printed so a reader sees the shape instead of a constant. */
function census(source: PartitionResult): string {
  const packages = [...source.packages].map(([name, files]) => `${name}=${files.length}`).join(" ");
  const distinct = coveredTests(source).size;
  return (
    `selection buckets: ${packages} meta=${source.meta.length} orphan=${source.orphan.length} ` +
    `uncovered=${source.uncovered.length} collected=${collected.length} distinct=${distinct} ` +
    `multiPackage=${multiPackageCount(source)}`
  );
}

/** Members of a list that also appear in a set, for disjointness assertions. */
function shared(list: readonly string[], set: ReadonlySet<string>): string[] {
  return list.filter((file) => set.has(file)).sort();
}

it("covers every collected test in a package, meta or orphan bucket", () => {
  const covered = coveredTests(result);
  const missed = attributableUniverse()
    .filter((file) => !covered.has(file))
    .sort();
  expect(missed, `collected but in no bucket: ${missed.join(", ")}`).toEqual([]);
  expect(result.uncovered).toEqual([...UNATTRIBUTABLE]);
  console.log(census(result));
});

it("declares four package surfaces and no bucket for the transitional core package", () => {
  const names = PACKAGE_SURFACES.map((surface) => surface.name);
  expect(names).toEqual(["@repo/foundation", "@repo/wiki", "@repo/kg", "@repo/api"]);
  expect([...result.packages.keys()]).toEqual(names);
  expect(names).not.toContain("@atomicstrata/llmwiki-core");
  // The meta roots are a DIRECTORY CLASS, so this pin exists to make adding one a
  // deliberate act: a new entry here means a tree that belongs to no package, and
  // `test/vendor` earned its place that way (see `META_ROOTS` in
  // `scripts/package-selection.ts` for why). This is NOT an accept-unattributed-file
  // list: `UNATTRIBUTABLE` below is, must stay empty, and a file no bucket claims
  // still fails the census above.
  expect(META_ROOTS).toEqual([
    "scripts",
    "test/fixtures",
    "test/sdk",
    "test/artifact",
    "test/vendor",
  ]);
});

it("keeps meta, orphan and package buckets disjoint while packages may overlap", () => {
  const packageMembers = new Set([...result.packages.values()].flat());
  expect(shared(result.meta, packageMembers)).toEqual([]);
  expect(shared(result.orphan, packageMembers)).toEqual([]);
  expect(shared(result.orphan, new Set(result.meta))).toEqual([]);
  expect(result.meta.length).toBeGreaterThan(0);
  expect(result.orphan.length).toBeGreaterThan(0);
});

/** A test the wiki package owns by derivation, preferring one no sibling says it owns. */
function wikiOwnedTest(): string {
  const wiki = result.packages.get("@repo/wiki") ?? [];
  const siblings = new Set(
    [...result.packages].filter(([name]) => name !== "@repo/wiki").flatMap(([, files]) => files),
  );
  expect(wiki.length).toBeGreaterThan(0);
  return wiki.filter((file) => !siblings.has(file))[0] ?? wiki[0];
}

/** The partition a narrowing regression produces: one owned test gone from every bucket. */
function withoutTest(source: PartitionResult, doomed: string): PartitionResult {
  const packages = new Map(
    [...source.packages].map(([name, files]) => [name, files.filter((file) => file !== doomed)]),
  );
  return {
    packages,
    meta: source.meta.filter((file) => file !== doomed),
    orphan: source.orphan.filter((file) => file !== doomed),
    uncovered: [],
  };
}

/** The message a throwing guard produced, or a failure naming the missing throw. */
function coverageFailure(source: PartitionResult): string {
  try {
    assertCoverage(source, attributableUniverse());
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected the coverage guard to throw, but it accepted the narrowed partition");
}

it("proves the coverage guard bites: one lost owned test fails the union check", () => {
  expect(() => assertCoverage(result, attributableUniverse())).not.toThrow();
  const doomed = wikiOwnedTest();
  const message = coverageFailure(withoutTest(result, doomed));
  expect(message).toContain("no bucket");
  expect(message).toContain(doomed);
});

it("reports the orphans the guards exist to surface, and no test a package now covers", () => {
  // `packages/api/src/main.test.ts` lives under @repo/api's own directory, so the
  // directory clause of the selection covers it, and it must never appear here.
  expect(result.orphan).not.toContain("packages/api/src/main.test.ts");
  expect(result.orphan).not.toContain("packages/api/src/main-subcommand-flags.test.ts");
});

it("freezes the orphan ratchet so a new unreachable test cannot slip in silently", () => {
  // Note what this pin CANNOT see: a test that reaches a package only through an elided
  // `import type` but is attributed to `meta` — `test/viewer-sidebar.test.ts` is one — is
  // not an orphan, so no name here would change when it appears. That shape is covered by
  // the derived type-only guard in the four tests below, not by this list.
  expect(result.orphan).toEqual([...FROZEN_ORPHANS]);
});

/** Sorted `testFile -> packageName` keys, so a set comparison cannot depend on order. */
function pairKeys(pairs: readonly TypeOnlyPair[]): string[] {
  return pairs.map(pairKey).sort();
}

/** The stable key of one pair, matching the scanner's own key shape. */
function pairKey(pair: TypeOnlyPair): string {
  return `${pair.testFile} -> ${pair.packageName}`;
}

/** Members of `left` that `right` does not hold, both sides as sorted keys. */
function difference(left: readonly string[], right: readonly string[]): string[] {
  const other = new Set(right);
  return left.filter((key) => !other.has(key));
}

/** Derived pairs no annotation explains: the direction that catches a NEW hole. */
function undeclared(pairs: readonly TypeOnlyPair[] = derivedPairs): string[] {
  return difference(pairKeys(pairs), pairKeys(TYPE_ONLY_DEPENDENTS));
}

/** Annotations whose type-only edge no longer exists: the stale-reason direction. */
function staleReasons(pairs: readonly TypeOnlyPair[] = derivedPairs): string[] {
  return difference(pairKeys(TYPE_ONLY_DEPENDENTS), pairKeys(pairs));
}

it("derives exactly the annotated type-only dependents, in both directions", () => {
  // THE ASSERTION REPLACES A FROZEN LIST. `deriveTypeOnlyDependents` parses every
  // collected test, so a type-only dependent appearing in ANY bucket — `orphan` or
  // `meta` — is a pair this must see. The declaration only supplies reasons, and the
  // two sets are required to be equal, so neither a missing annotation nor a stale one
  // can survive a run. The first version of this guard froze three names and was short
  // by fourteen, one of them in `meta` where no orphan pin could ever see it.
  const hint =
    "declare the pair in TYPE_ONLY_DEPENDENTS (scripts/package-selection.ts) with a reason, " +
    "or delete the annotation when the edge is gone";
  expect(undeclared(), `type-only dependents that reach a package and are NOT declared: ${hint}`).toEqual(
    [],
  );
  expect(staleReasons(), `annotations whose type-only edge no longer exists: ${hint}`).toEqual([]);
  expect(derivedPairs.length).toBeGreaterThan(0);
});

it("reports only pairs the selection cannot observe, not every type-only edge", () => {
  // THE DEFINITION, ASSERTED. A pair is a dependent only when the test has a type-only edge
  // into the package AND `partition` did not attribute it there. Asserting only the first half
  // is how an earlier version of this guard reported twelve tests that their own package
  // selection already runs — `test/query-stale-warning.test.ts` reaches wiki through
  // `test/fixtures/typed-grounding.ts` — and a notice that misinforms is worse than the
  // silence it replaced.
  const observed = derivedPairs.filter((pair) =>
    (result.packages.get(pair.packageName) ?? []).includes(pair.testFile),
  );
  expect(
    observed.map(pairKey),
    "claimed unobservable but IS in that package's selection",
  ).toEqual([]);
});

it("annotates every derived pair with a reason", () => {
  for (const entry of TYPE_ONLY_DEPENDENTS) {
    expect(
      entry.reason.trim().length,
      `${entry.testFile} -> ${entry.packageName} has no stated reason`,
    ).toBeGreaterThan(0);
  }
});

it("recognises every elided import and re-export form and no mixed declaration", () => {
  // One form per line, plus the three shapes that DO emit a real import. A scanner that
  // knows only `import type { … }` reports zero for the other three forms instead of
  // failing here, which is how a type-only guard goes quietly blind.
  const reaches = moduleReachesOf(
    [
      'import type { A } from "./a.js";',
      'import type B from "./b.js";',
      'import { type C } from "./c.js";',
      'export type { D } from "./d.js";',
      'import { type E, f } from "./e.js";',
      'import g from "./g.js";',
      'import * as h from "./h.js";',
      'import type * as W from "./w.js";',
      'export { type J } from "./j.js";',
      'export { type K, l } from "./k.js";',
    ].join("\n"),
  );
  expect(reaches.map((reach) => [reach.specifier, reach.elided, reach.names.join(",")])).toEqual([
    ["./a.js", true, "A"],
    ["./b.js", true, "B"],
    ["./c.js", true, "C"],
    ["./d.js", true, "D"],
    ["./e.js", false, "E,f"],
    ["./g.js", false, "g"],
    ["./h.js", false, "*"],
    ["./w.js", true, "*"],
    ["./j.js", true, "J"],
    ["./k.js", false, "K,l"],
  ]);
});

it("attributes every specifier shape to its package, so a type import cannot escape", () => {
  // Specifier attribution is where a type-only import escapes the scan: an exact-name match
  // misses `@repo/<pkg>/<subpath>`, and a source-root-only match misses a type import aimed at a
  // package's own `dist`. Both are pinned here, with a non-package specifier as the control.
  const cases: [string, string][] = [
    ["test/x.test.ts", "@repo/wiki"],
    ["test/x.test.ts", "@repo/wiki/sdk/compiler-composition.js"],
    ["test/x.test.ts", "@repo/kg/testing/per-run-database"],
    ["test/sdk/x.test.ts", "../../packages/wiki/src/dimensions/types.js"],
    ["test/sdk/x.test.ts", "../../packages/wiki/dist/index.d.ts"],
    ["test/x.test.ts", "../packages/llmwiki-kg/ts/src/core-index.js"],
    ["test/x.test.ts", "vitest"],
    ["test/x.test.ts", "./fixtures/local.js"],
  ];
  const attributed = cases.map(([testFile, specifier]) =>
    packageOfSpecifier(testFile, specifier, PACKAGE_SURFACES) ?? "(none)",
  );
  expect(attributed).toEqual([
    "@repo/wiki",
    "@repo/wiki",
    "@repo/kg",
    "@repo/wiki",
    "@repo/wiki",
    "@repo/kg",
    "(none)",
    "(none)",
  ]);
});

it("reports both directions of a mismatch, so the equality is not vacuous", () => {
  const probe: TypeOnlyPair = { testFile: "test/a-probe.test.ts", packageName: "@repo/wiki" };
  expect(undeclared([...derivedPairs, probe])).toEqual(["test/a-probe.test.ts -> @repo/wiki"]);
  const [first] = derivedPairs;
  expect(staleReasons(derivedPairs.slice(1))).toEqual([`${first.testFile} -> ${first.packageName}`]);
});
