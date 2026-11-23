/**
 * @file packages/llmwiki-kg/ts/src/core/registry/pair-sourcing-sources.test.ts
 * @description S7, structurally: no module in this directory imports a retrieval, chunking,
 * claim-listing or page module, and no module iterates a claim POPULATION — so the all-pairs
 * comparison the spec forbids cannot be written here without failing a test.
 *
 * ## Why a source scan when the caller-supplied behaviour is already asserted
 *
 * `./pair-sourcing.test.ts` proves that today's lifecycle asks the assessor about the pairs it was
 * handed. It cannot prove the next change will: a `retrieveCandidatePairs` or a loop over a claims
 * query added to a module would pass that suite, because the lifecycle it drives would simply not
 * call the new code, and it would fail no other test either. This file makes the boundary a
 * property of the sources, the way `./graph-immutability-sources.test.ts` makes S5 one.
 *
 * ## Why the import allowlist is pinned per file, EXACTLY
 *
 * A scan that matches nothing passes every assertion put to it, and this guard's whole point is that
 * something is absent. So each module's specifier set is pinned: a module with no pin fails, a pin
 * naming a specifier the module dropped fails, and any specifier a module ADDS fails until someone
 * writes it down on purpose. The forbidden family below says out loud what the pin enforces, and its
 * own positive control keeps it from passing vacuously if the pattern is ever broken.
 *
 * ## Why "no claim population" is the loop assertion
 *
 * An all-pairs comparison needs a collection of claims to iterate. Every collection-shaped token in
 * these modules is one of: a claim id, the two stored pair columns, or `claimIds` — the caller's own
 * list of changed claims — so a loop over a claim-naming expression is exactly the shape S7 forbids.
 * One admission is documented and confined: `claimIds.map(...)` in `assessment-cache.ts`, which
 * parameterises a tombstone update with the caller's list and queries nothing. It is pinned to that
 * file, so it cannot spread into a second module and become a door.
 *
 * ## What this does NOT prove
 *
 * That no pair can ever be produced outside this directory, or that a database statement cannot
 * select claims from a table: `./graph-immutability-sources.test.ts` pins the tables these modules
 * may name, which is the other half of the same wall.
 */
import { expect, it } from "vitest";

import { moduleSources } from "./source-scan.js";

/**
 * Every module specifier each module may name, pinned exactly and reviewed by eye.
 *
 * `case-harness.ts` is test plumbing and is pinned like any other module: a retriever imported
 * there would be just as reachable from a suite.
 */
const IMPORT_ALLOWLIST: Readonly<Record<string, readonly string[]>> = {
  "acceptance-store.ts": [
    "../../db.js",
    "../stack_resolver.js",
    "./case-rows.js",
    "./evidence.js",
    "./lifecycle.js",
    "./types.js",
    "drizzle-orm",
  ],
  "assessment-cache.ts": [
    "../../db.js",
    "../semantic/types.js",
    "../stack_resolver.js",
    "./case-key.js",
    "./types.js",
    "drizzle-orm",
  ],
  "case-harness.ts": [
    "../../db.js",
    "../../testing/per-run-database.js",
    "../stack_resolver.js",
    "./case-store.js",
    "./types.js",
    "drizzle-orm",
    "node:crypto",
  ],
  "case-key.ts": ["../semantic/pair.js", "@repo/foundation"],
  "case-rows.ts": [
    "../../db.js",
    "../semantic/types.js",
    "../stack_resolver.js",
    "./lifecycle.js",
    "./types.js",
    "drizzle-orm",
  ],
  "case-store.ts": [
    "../../db.js",
    "../stack_resolver.js",
    "./case-key.js",
    "./case-rows.js",
    "./lifecycle.js",
    "./types.js",
    "drizzle-orm",
  ],
  "evidence.ts": ["@repo/foundation"],
  "index.ts": [
    "./acceptance-store.js",
    "./assessment-cache.js",
    "./case-key.js",
    "./case-store.js",
    "./evidence.js",
    "./lifecycle.js",
    "./types.js",
  ],
  "lifecycle.ts": ["./types.js"],
  "source-scan.ts": ["node:fs/promises", "node:path", "node:url"],
  "types.ts": ["../semantic/types.js"],
};

/** A specifier shaped like the modules a pair could be SOURCED from, none of which may appear. */
const FORBIDDEN_FAMILY = /(?:retriev|chunk|candidate|claim|page)/iu;

/** The specifiers this control uses to prove {@link FORBIDDEN_FAMILY} still matches. */
const FORBIDDEN_SAMPLES = [
  "../retrieval.js",
  "../chunking/split.js",
  "./claim-listing.js",
  "../../routes/pages/read.js",
];

/** The static `from` clause, covering both a value and a type declaration. */
const STATIC_FROM = /\bfrom\s+["']([^"']+)["']/gu;

/** A dynamic import call, which no module here uses and which a guard must still see. */
const DYNAMIC_IMPORT = /\bimport\s*\(\s*["']([^"']+)["']/gu;

/** A side-effect import, which no module here uses and which a guard must still see. */
const SIDE_EFFECT_IMPORT = /\bimport\s+["']([^"']+)["']/gu;

/** A loop whose iterable names a claim. This is the all-pairs shape. */
const CLAIM_ITERABLE_LOOP = /\b(?:for|while)\s*\([^)]*\b(?:of|in)\s+[^)]*claim[\w$]*/giu;

/** A callback whose receiver is a claim-naming collection. This is the all-pairs shape too. */
const CLAIM_COLLECTION_CALLBACK =
  /\b[\w$]*claim[\w$]*\s*\.\s*(?:map|flatMap|forEach|reduce|filter|sort)\s*\(/giu;

/** Any identifier, so a site's claim-naming tokens can be named individually. */
const IDENTIFIER = /[A-Za-z_$][\w$]*/gu;

/** Three claim-shaped iterations: two the guard must reject and one it must allow. */
const SAMPLE_ALL_PAIRS = [
  "for (const row of claimRows) { assess(row); }",
  "claimRows.map((row) => row.id);",
  "claimIds.map((claimId) => claimId);",
].join("\n");

/** Every module in this directory, read once: three cases below scan the same text. */
const SOURCES = await moduleSources();

/**
 * Every module specifier one module's executable text names.
 *
 * @param code - One module's comment-free text.
 * @returns The specifiers, in the order they appear, repeats included.
 */
function importSpecifiers(code: string): readonly string[] {
  const found: string[] = [];
  for (const pattern of [STATIC_FROM, DYNAMIC_IMPORT, SIDE_EFFECT_IMPORT]) {
    for (const match of code.matchAll(pattern)) found.push(match[1] as string);
  }
  return found;
}

/**
 * Every loop or callback in one module whose subject is a claim-naming expression.
 *
 * @param code - One module's comment-free text.
 * @returns The matching source text, whitespace collapsed so a failure reads on one line.
 */
function claimIterationSites(code: string): readonly string[] {
  const found: string[] = [];
  for (const pattern of [CLAIM_ITERABLE_LOOP, CLAIM_COLLECTION_CALLBACK]) {
    for (const match of code.matchAll(pattern)) found.push(match[0].replace(/\s+/gu, " "));
  }
  return found;
}

/**
 * Is this site the caller's OWN changed-claim list, rather than a query result?
 *
 * The only permitted shape is `claimIds.<collection method>(`, where `claimIds` is the parameter
 * `invalidateAssessmentsForClaims` receives: it is handed over, never read from anywhere.
 *
 * @param site - One site from {@link claimIterationSites}.
 * @returns `true` when every claim-naming token in it is `claimIds`.
 */
function isCallerSuppliedClaimList(site: string): boolean {
  const tokens = [...site.matchAll(IDENTIFIER)]
    .map((match) => match[0])
    .filter((token) => /claim/iu.test(token));
  return tokens.length > 0 && tokens.every((token) => token === "claimIds");
}

it("reads every module in the directory, none of the suites, and has a pin for each", () => {
  const files = SOURCES.map((source) => source.file);

  expect(files.filter((file) => file.endsWith(".test.ts"))).toEqual([]);
  expect(files).toEqual(Object.keys(IMPORT_ALLOWLIST).sort());
});

it("imports nothing a pair could be sourced from", () => {
  const specifiers = [...new Set(SOURCES.flatMap((source) => importSpecifiers(source.code)))].sort();

  expect(specifiers.filter((specifier) => FORBIDDEN_FAMILY.test(specifier))).toEqual([]);
  // Positive control: the family is not a pattern that matches nothing.
  expect(FORBIDDEN_SAMPLES.filter((sample) => FORBIDDEN_FAMILY.test(sample))).toEqual(
    FORBIDDEN_SAMPLES,
  );
  // Positive control: the extractor reads real specifiers, so the filter above is not vacuous.
  expect(specifiers).toEqual(expect.arrayContaining(["@repo/foundation", "drizzle-orm"]));
});

it("imports only the specifiers pinned for that module", () => {
  const offenders = SOURCES.flatMap((source) => {
    const allowed = IMPORT_ALLOWLIST[source.file] ?? [];
    return importSpecifiers(source.code)
      .filter((specifier) => !allowed.includes(specifier))
      .map((specifier) => `${source.file}: ${specifier}`);
  });

  expect(offenders).toEqual([]);
});

it("iterates no claim population, so no all-pairs loop can exist here", () => {
  const sites = SOURCES.flatMap((source) =>
    claimIterationSites(source.code).map((site) => ({ file: source.file, site })),
  );
  const offenders = sites
    .filter((entry) => !isCallerSuppliedClaimList(entry.site))
    .map((entry) => `${entry.file}: ${entry.site}`);
  const permitted = [...new Set(sites.filter((e) => isCallerSuppliedClaimList(e.site)).map((e) => e.file))];

  expect(offenders).toEqual([]);
  // The one admitted exception, confined to the module that owns it.
  expect(permitted).toEqual(["assessment-cache.ts"]);
  // Positive control: the matcher catches an all-pairs loop, and still recognises the caller's list.
  const sample = claimIterationSites(SAMPLE_ALL_PAIRS);
  const control = { found: sample.length, offenders: sample.filter((s) => !isCallerSuppliedClaimList(s)).length };
  expect(control).toEqual({ found: 3, offenders: 2 });
});
