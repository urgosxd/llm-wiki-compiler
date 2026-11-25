/**
 * @file packages/api/src/lint-threat-axis.test.ts
 * @description The one place both dimensions are visible at once, pinning the threat axis they
 * now share: the three oracle values, the ONE default table, the stored override that is the only
 * route to `HIGH`, and the enumeration of the shipped rules that take it — an EMPTY enumeration on
 * this branch, asserted as such rather than dropped.
 *
 * ## Why this test lives in `packages/api`, and could not live anywhere else
 *
 * `packages/api` is the sanctioned joiner: `eslint.config.mjs:311` sets
 * `"no-restricted-imports": "off"` for the api zone with the comment that it "is the sanctioned
 * joiner", while `wiki -> kg` and `kg -> wiki` stay refused both ways (`:149-154`, `:173-178`).
 * The axis itself is declared once per dimension and once in the bottom layer, and the claim that
 * must hold across all three — that a finding of each severity gets the SAME threat in the wiki
 * and in the KG — is only expressible where both shapes are importable. That is here.
 *
 * ## What the axis is, and why `error` is not `HIGH` (S3)
 *
 * The values are the AKS oracle's, quoted from
 * `packages/llmwiki-kg/ts/oracle/aks-specification-v0.1.0/SCHEMA.json:393-400`: `HIGH`, `MEDIUM`,
 * `LOW`. The field is named `threat`, never `class`, because `KgFinding` already carries `class`
 * meaning entity-versus-relationship (`packages/llmwiki-kg/ts/src/core/lint/findings.ts`).
 *
 * `threat` is STORED beside `severity` and one constructor fills the default: `info` -> `LOW`,
 * `warning` -> `MEDIUM`, `error` -> `MEDIUM`. Deriving `HIGH` from `error` was rejected because it
 * would promote four shipped wiki `error` rules — broken wikilink, broken citation, duplicate
 * concept and the event-store integrity rules — to blocking on the day the mechanism lands. So
 * `HIGH` is reachable ONLY by a rule that declares it, which is why the enumeration below is the
 * whole population rather than a sample.
 *
 * ## Why that enumeration is EMPTY on this branch
 *
 * `kg.relationship-cycle` used to be the one shipped rule that declared `HIGH`, and it is now
 * `MEDIUM` (`packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts:129`, demoted by
 * `odd/tasks/kg-cycle-tier.md` S3: nothing consumes the declared acyclicity, so a cycle is a report
 * and must not refuse an ingest). No shipped lint rule in either dimension declares `HIGH` today,
 * so the expected enumeration is the empty list — a fact about production, asserted as a fact about
 * production, with a live `MEDIUM` control beside it proving the scan would have seen a declaration
 * in that very file. The tier was DECLARED where it existed; no severity was raised to produce it,
 * and none was lowered to remove it.
 *
 * ## Why the axis is taken from the published door
 *
 * `threatOf` is imported from `@repo/foundation`, which is where both linters take it: the module
 * is the declaration and the entry is the door. Importing the file by path would make every later
 * consumer copy this test's private route into the package's internals, which is how one
 * declaration quietly becomes two. The default table is asserted THROUGH that constructor rather
 * than through a second export of the table, so these cases read the same value a consumer gets.
 *
 * ## Why the source scan is a test and not a grep
 *
 * A `grep` in a comment is an absence claim nobody re-runs. The scan below reads the actual files
 * at test time, asserts on the FILE LIST so a failure names the offender rather than printing a
 * match line out of context, and proves the scan is non-vacuous by requiring both trees to
 * contribute files and by asserting test files were excluded. It reads files, never a shell.
 */
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { threatOf } from "@repo/foundation";
import type { KgFinding, KgSeverity } from "../../llmwiki-kg/ts/src/core/lint/findings.js";
import { KG_RELATIONSHIP_CYCLE_RULE } from "../../llmwiki-kg/ts/src/core/rdf/rules.js";
import type { LintResult } from "../../wiki/src/linter/types.js";
import type { Severity, Threat, ThreatBearing } from "@repo/foundation";

/** True when `A` is assignable to `B`, evaluated as ONE type: a union `A` is never split. */
type Extends<A, B> = [A] extends [B] ? true : false;

/** True when `A` and `B` accept exactly the same members, in both directions. */
type SetEquals<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/** True when `K` is one of `T`'s field names. One name per pin: a union would distribute. */
type IsKey<K extends string, T> = K extends keyof T ? true : false;

/**
 * The three threat values, written out and held to foundation's union at once.
 *
 * The `satisfies` is the rename half: a member renamed in `@repo/foundation` stops this list from
 * type-checking. {@link THE_THREAT_UNION_IS_EXACTLY_THESE} is the other half, so an added member
 * fails too — a list that merely satisfies an array of the union cannot catch an addition.
 */
const THREAT_MEMBERS = ["HIGH", "MEDIUM", "LOW"] as const satisfies readonly Threat[];

/** Pinned: the axis carries exactly three values, and they are the oracle's three. */
const THE_THREAT_UNION_IS_EXACTLY_THESE: SetEquals<Threat, (typeof THREAT_MEMBERS)[number]> = true;

/**
 * The three severities both dimensions already speak, in the order the default table reads them.
 *
 * Typed against foundation's `Severity`, so a fourth severity on that side is a compile error here
 * before it is a silent value no finding can produce.
 */
const SEVERITIES = ["info", "warning", "error"] as const satisfies readonly Severity[];

/**
 * Pinned (S10): the wiki's inline union, the KG's named union and foundation's `Severity` accept
 * exactly the same three literals. One pin per direction, because either side can drift alone.
 *
 * The equality is stated in one place as well, because the two dimensions never import each
 * other's union — the boundary rule forbids it — so nothing but a pin here holds them identical.
 */
const WIKI_SEVERITY_FITS_FOUNDATION: Extends<LintResult["severity"], Severity> = true;
const FOUNDATION_SEVERITY_FITS_WIKI: Extends<Severity, LintResult["severity"]> = true;
const KG_SEVERITY_FITS_FOUNDATION: Extends<KgSeverity, Severity> = true;
const FOUNDATION_SEVERITY_FITS_KG: Extends<Severity, KgSeverity> = true;
const THE_THREE_SEVERITY_UNIONS_ARE_ONE_SET: SetEquals<LintResult["severity"] & KgSeverity, Severity> =
  true;

/** Pinned: both finding shapes carry the axis, by that name. */
const THE_WIKI_RESULT_CARRIES_THE_THREAT_AXIS: IsKey<"threat", LintResult> = true;
const THE_KG_FINDING_CARRIES_THE_THREAT_AXIS: IsKey<"threat", KgFinding> = true;

/**
 * Pinned: both shapes are `ThreatBearing`, which is the whole structural requirement `threatOf`
 * makes. Making `threat` required on either side would break this and every producer with it.
 */
const THE_WIKI_RESULT_IS_THREAT_BEARING: Extends<LintResult, ThreatBearing> = true;
const THE_KG_FINDING_IS_THREAT_BEARING: Extends<KgFinding, ThreatBearing> = true;

/** A wiki finding that declares NO threat: the shape every shipped rule produces today. */
const WIKI_FINDING: LintResult = {
  rule: "A4-broken-wikilink",
  severity: "warning",
  file: "concepts/widget.md",
  message: 'wikilink target "Widget" does not resolve to a page',
  line: 12,
};

/** The KG equivalent, same three shared fields, no threat declared. */
const KG_FINDING: KgFinding = {
  rule: "kg.type-undeclared",
  severity: "warning",
  tier: "deterministic",
  class: "entity",
  subject: "Widget",
  message: 'entity type "Widget" is not declared in the index ontology',
  engine: "deterministic",
  assumption: "closed-world",
};

describe("the default table is one table, and its worst entry is not HIGH", () => {
  it("maps info to LOW, warning to MEDIUM and error to MEDIUM", () => {
    expect(threatOf({ ...WIKI_FINDING, severity: "info" })).toBe("LOW");
    expect(threatOf({ ...WIKI_FINDING, severity: "warning" })).toBe("MEDIUM");
    expect(threatOf({ ...WIKI_FINDING, severity: "error" })).toBe("MEDIUM");
  });

  it("never promotes error to HIGH, which is the ruling this unit rests on", () => {
    // Asserted twice on purpose: once as the positive value above, once as the explicit refusal,
    // because `error -> HIGH` is the one default that would make this unit a product change.
    expect(threatOf({ ...WIKI_FINDING, severity: "error" })).not.toBe("HIGH");
    for (const severity of SEVERITIES) {
      expect(threatOf({ ...WIKI_FINDING, severity })).not.toBe("HIGH");
    }
  });
});

describe("the wiki result takes the default, and an explicit declaration overrides it", () => {
  it("yields MEDIUM for a finding that declares no threat", () => {
    expect(Object.hasOwn(WIKI_FINDING, "threat")).toBe(false);
    expect(threatOf(WIKI_FINDING)).toBe("MEDIUM");
  });

  it("yields HIGH for the same finding once a rule declares it", () => {
    expect(threatOf({ ...WIKI_FINDING, threat: "HIGH" })).toBe("HIGH");
  });

  it("keeps the severity's own default when the declaration is MEDIUM or LOW", () => {
    expect(threatOf({ ...WIKI_FINDING, severity: "info" })).toBe("LOW");
    expect(threatOf({ ...WIKI_FINDING, severity: "info", threat: "MEDIUM" })).toBe("MEDIUM");
  });
});

describe("the KG finding behaves identically, through the same constructor", () => {
  it("yields MEDIUM for a finding that declares no threat", () => {
    expect(Object.hasOwn(KG_FINDING, "threat")).toBe(false);
    expect(threatOf(KG_FINDING)).toBe("MEDIUM");
  });

  it("yields HIGH for the same finding once a rule declares it", () => {
    expect(threatOf({ ...KG_FINDING, threat: "HIGH" })).toBe("HIGH");
  });
});

describe("one severity is one threat, in both dimensions (S10)", () => {
  it("yields the same threat for a finding of each severity from each dimension", () => {
    const rows = SEVERITIES.map((severity) => ({
      severity,
      wiki: threatOf({ ...WIKI_FINDING, severity }),
      kg: threatOf({ ...KG_FINDING, severity }),
    }));

    expect(rows).toEqual([
      { severity: "info", wiki: "LOW", kg: "LOW" },
      { severity: "warning", wiki: "MEDIUM", kg: "MEDIUM" },
      { severity: "error", wiki: "MEDIUM", kg: "MEDIUM" },
    ]);
  });

  it("accepts exactly the same three severities in the three unions, as the compiler proves", () => {
    expect(WIKI_SEVERITY_FITS_FOUNDATION).toBe(true);
    expect(FOUNDATION_SEVERITY_FITS_WIKI).toBe(true);
    expect(KG_SEVERITY_FITS_FOUNDATION).toBe(true);
    expect(FOUNDATION_SEVERITY_FITS_KG).toBe(true);
    expect(THE_THREE_SEVERITY_UNIONS_ARE_ONE_SET).toBe(true);
    expect(SEVERITIES).toHaveLength(THREAT_MEMBERS.length);
  });

  it("carries the axis on both shapes, and needs no field the other one lacks", () => {
    expect(THE_THREAT_UNION_IS_EXACTLY_THESE).toBe(true);
    expect(THE_WIKI_RESULT_CARRIES_THE_THREAT_AXIS).toBe(true);
    expect(THE_KG_FINDING_CARRIES_THE_THREAT_AXIS).toBe(true);
    expect(THE_WIKI_RESULT_IS_THREAT_BEARING).toBe(true);
    expect(THE_KG_FINDING_IS_THREAT_BEARING).toBe(true);
  });
});

/**
 * The two trees a production rule lives in. No rule in either tree declares `HIGH` on this branch.
 */
const RULE_TREES = ["packages/wiki/src/linter", "packages/llmwiki-kg/ts/src/core/lint"] as const;

/** One test file is not a production rule: its fixture may declare anything a test needs. */
const TEST_FILE = /\.test\.ts$/;

/** A `threat` field set to the blocking value, however the quotes are spelled. */
const DECLARED_HIGH = /threat\s*:\s*["']HIGH["']/;

/**
 * A `threat` field set to the tolerable value: the control that proves the scan can see a
 * declaration at all, so the empty answer above is about the tier and not about a broken reader.
 */
const DECLARED_MEDIUM = /threat\s*:\s*["']MEDIUM["']/;

/** A `severity` field set to the loudest value, which no KG rule states: `HIGH` is declared. */
const DECLARED_ERROR = /severity\s*:\s*["']error["']/;

/**
 * Every non-test TypeScript source file under one tree, repository-relative and sorted.
 *
 * @param tree - The repository-relative directory to read.
 * @returns The files a production rule could be declared in, sorted for a stable failure.
 */
async function sourceFiles(tree: string): Promise<string[]> {
  const names = await readdir(path.resolve(tree), { recursive: true });
  return names
    .filter((name) => name.endsWith(".ts") && !TEST_FILE.test(name))
    .map((name) => path.join(tree, name))
    .sort();
}

/** What one scan over the rule trees found: the files it read, and the ones that matched. */
interface TreeScan {
  /** Every non-test source file the scan read, so a case can prove the scan was not vacuous. */
  readonly scanned: readonly string[];
  /** The files whose source matched the pattern, in scan order. */
  readonly matching: readonly string[];
}

/**
 * Read every production rule file under the given trees and collect the ones that match.
 *
 * @param trees - The repository-relative directories to read.
 * @param pattern - What a matching file's source must contain.
 * @returns The files read and the files that matched.
 */
async function scanTrees(trees: readonly string[], pattern: RegExp): Promise<TreeScan> {
  const scanned: string[] = [];
  const matching: string[] = [];
  for (const tree of trees) {
    for (const file of await sourceFiles(tree)) {
      scanned.push(file);
      if (pattern.test(await readFile(path.resolve(file), "utf8"))) matching.push(file);
    }
  }
  return { scanned, matching };
}

describe("the production producers of HIGH: none on this branch (S1)", () => {
  it("enumerates no declaring rule in either tree, with a live control proving the scan reads", async () => {
    const high = await scanTrees(RULE_TREES, DECLARED_HIGH);

    // The file list, not a match count: every shipped rule that takes the blocking value is named
    // here, so a rule promoting itself fails naming its path. NO shipped rule takes it today — the
    // sibling contradiction unit is expected to make this enumeration non-empty again, and this
    // list is where that lands.
    expect(high.matching).toEqual([]);

    // NON-VACUITY, over the SAME files: the rule that used to take the blocking value declares the
    // tolerable one instead, in exactly the file that names it. So the empty list above is a
    // statement about the tier rather than about a reader that found nothing to read — and the
    // declaration is attributed to the rule the declaring module names, not to this file.
    expect(KG_RELATIONSHIP_CYCLE_RULE).toBe("kg.relationship-cycle");
    const tolerable = await scanTrees(RULE_TREES, DECLARED_MEDIUM);
    expect(tolerable.matching).toEqual([path.join(RULE_TREES[1], "graph-cycles.ts")]);
    const [declaring] = tolerable.matching;
    if (declaring === undefined) throw new Error("the control scan named no declaring rule");
    expect(await readFile(path.resolve(declaring), "utf8")).toContain(
      "rule: KG_RELATIONSHIP_CYCLE_RULE",
    );

    // And the scan is not vacuous: both trees contributed, the rule files are in the list, and the
    // test files beside them were excluded rather than scanned.
    expect(high.scanned).toContain(path.join("packages/wiki/src/linter", "rules.ts"));
    expect(high.scanned).toContain(
      path.join("packages/llmwiki-kg/ts/src/core/lint", "type-consistency.ts"),
    );
    expect(high.scanned.filter((file) => file.startsWith(RULE_TREES[1]))).not.toHaveLength(0);
    expect(high.scanned.filter((file) => TEST_FILE.test(file))).toEqual([]);
    // Both scans read ONE population, so the control answers for the very files the pin read.
    expect(tolerable.scanned).toEqual(high.scanned);
  });

  it("promotes no KG rule to `error`: the tier was declared, the severity was not raised", async () => {
    const loud = await scanTrees([RULE_TREES[1]], DECLARED_ERROR);

    expect(loud.matching).toEqual([]);
    // The scan walked the tree the declaring rule lives in, so an empty answer is a statement about
    // the same population the case above read rather than about a directory nobody opened.
    expect(loud.scanned).toContain(path.join(RULE_TREES[1], "graph-cycles.ts"));
  });
});
