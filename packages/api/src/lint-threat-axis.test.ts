/**
 * @file packages/api/src/lint-threat-axis.test.ts
 * @description The one place both dimensions are visible at once, pinning the threat axis they
 * now share: the three oracle values, the ONE default table, the stored override that is the only
 * route to `HIGH`, and the enumeration of the files that spell it — written out literally, one
 * entry per file, each entry saying why it is expected, rather than derived from the scan.
 *
 * ## What S3 changed here, and what it did not
 *
 * The blocking tier used to be a literal on every contradiction finding
 * (`core/lint/semantic-contradiction.ts`), so the enumeration named that rule. The engine-honesty
 * unit (S3) DERIVES it instead: `core/lint/semantic-judgement.ts` maps the model's severity band
 * onto the finding's severity and lets `HIGH` through only for an `error` the model was confident
 * about, and the rule spreads the result onto its findings. The number of files that spell the
 * blocking value went from one to one — the DECIDER — while the rule stopped spelling it at all,
 * which is why the lists below name `semantic-judgement.ts` rather than the rule. The ruling this
 * file defends is unchanged: `HIGH` is never something a rule inherits from its severity.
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
 * ## What the axis is, and why no severity implies a threat (S3, S1 of the next feature)
 *
 * The values are the AKS oracle's, quoted from
 * `packages/llmwiki-kg/ts/oracle/aks-specification-v0.1.0/SCHEMA.json:393-400`: `HIGH`, `MEDIUM`,
 * `LOW`. The field is named `threat`, never `class`, because `KgFinding` already carries `class`
 * meaning entity-versus-relationship (`packages/llmwiki-kg/ts/src/core/lint/findings.ts`).
 *
 * `threat` is STORED beside `severity` and one constructor fills the default, which is `LOW` at
 * every severity: the axis answers WHO must act, and a finding a rule decided from stored rows has
 * already been answered by the deterministic engine. So `MEDIUM` and `HIGH` are reachable ONLY by a
 * producer that declares one, which is why the enumeration below is the whole population rather
 * than a sample. Deriving `HIGH` from `error` was rejected for the reason that still holds — it
 * would promote four shipped wiki `error` rules (broken wikilink, broken citation, duplicate
 * concept and the event-store integrity rules) to blocking on the day the mechanism landed — and
 * the default moved DOWN rather than up, so no shipped rule blocks by inheritance either.
 *
 * ## What that enumeration names today, and why it is written out
 *
 * `kg.relationship-cycle` used to be the one shipped rule that declared `HIGH`, and it is now
 * `MEDIUM` (`packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts:129`, demoted by
 * `odd/tasks/kg-cycle-tier.md` S3: nothing consumes the declared acyclicity, so a cycle is a report
 * and must not refuse an ingest).
 *
 * TWO shipped modules spell `HIGH` today, and they are two different kinds of producer. The one is
 * the judgement DECIDER, `packages/llmwiki-kg/ts/src/core/lint/semantic-judgement.ts`, whose
 * `judgedThreat` answers `HIGH` when — and only when — the model's band reads as an `error` and its
 * confidence clears the reported-confidence threshold; `kg.semantic-contradiction` (the package's
 * first `provider-judgement` rule, assessed AFTER the ingest commits) applies that result and spells
 * no literal of its own. The other is a RULE that declares the tier as a typed constant beside its
 * finding: `packages/llmwiki-kg/ts/src/core/rdf/rules.ts`, `KG_RELATIONSHIP_REQUIRED_MISSING_THREAT`
 * (`kg.relationship-required-missing`, S2 of `ontology-cardinality-requirements`) — a declared value
 * that beats the default its `error` severity would otherwise derive. No module in the wiki tree
 * declares it.
 *
 * The scan matches source TEXT, so it also matches the doc comment on the stack's `verdict` field
 * (`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:109`), which quotes the literal while
 * explaining why the contradiction rule never reaches `lintVerdict`. The expected list names that
 * file and says what it is, rather than leaving a reader to infer that a second blocking rule
 * shipped. The list itself is written out under the assertion because a list derived from the scan
 * would agree with itself and guard nothing: a rule that takes the tier has to be added to it in
 * that same commit. A live `MEDIUM` control beside it proves the reader saw a declaration in the
 * very file that used to carry the blocking one.
 *
 * ## Why the axis is taken from the published door
 *
 * `threatOf` is imported from `@repo/foundation`, which is where both linters take it: the module
 * is the declaration and the entry is the door. Importing the file by path would make every later
 * consumer copy this test's private route into the package's internals, which is how one
 * declaration quietly becomes two. What the axis answers for a finding is asserted THROUGH that
 * constructor rather than through a second door, so these cases read the same value a consumer
 * gets — and since `odd/tasks/untiered-findings.md` S4 that value is the DECLARED tier alone, with
 * `undefined` for a finding that assigns none.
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

describe("no severity derives a threat, and none reaches the blocking class", () => {
  // The case that used to stand here asserted `info`, `warning` and `error` all mapped to `LOW`,
  // which was the axis's `severity -> threat` table stated as three expectations. The table is
  // deleted (`odd/tasks/untiered-findings.md` S4) and so is that case: a test of a removed default
  // is a test that can only be repaired into its own opposite.
  it("never promotes error to HIGH, which is the ruling this unit rests on", () => {
    // `error -> HIGH` is the one derivation that would make a shipped rule blocking, and with the
    // table gone nothing is derived at all — stated here as the explicit refusal, which is the
    // shape that stays true either way.
    expect(threatOf({ ...WIKI_FINDING, severity: "error" })).not.toBe("HIGH");
    for (const severity of SEVERITIES) {
      expect(threatOf({ ...WIKI_FINDING, severity })).not.toBe("HIGH");
    }
  });
});

describe("the wiki result carries only what a rule declares", () => {
  it("answers NO tier for a finding that declares none", () => {
    expect(Object.hasOwn(WIKI_FINDING, "threat")).toBe(false);
    // Not `LOW`: an absent declaration is a finding no tier was assigned to, and the axis no longer
    // dresses that in a default.
    expect(threatOf(WIKI_FINDING)).toBeUndefined();
  });

  it("yields HIGH for the same finding once a rule declares it", () => {
    expect(threatOf({ ...WIKI_FINDING, threat: "HIGH" })).toBe("HIGH");
  });

  it("keeps the DECLARATION whatever the severity, and invents none beside it", () => {
    expect(threatOf({ ...WIKI_FINDING, severity: "info" })).toBeUndefined();
    expect(threatOf({ ...WIKI_FINDING, severity: "info", threat: "MEDIUM" })).toBe("MEDIUM");
  });
});

describe("the KG finding behaves identically, through the same constructor", () => {
  it("answers NO tier for a finding that declares none", () => {
    expect(Object.hasOwn(KG_FINDING, "threat")).toBe(false);
    expect(threatOf(KG_FINDING)).toBeUndefined();
  });

  it("yields HIGH for the same finding once a rule declares it", () => {
    expect(threatOf({ ...KG_FINDING, threat: "HIGH" })).toBe("HIGH");
  });
});

describe("one severity is one non-answer, in both dimensions (S10)", () => {
  it("answers NO tier for a finding of each severity from each dimension", () => {
    const rows = SEVERITIES.map((severity) => ({
      severity,
      wiki: threatOf({ ...WIKI_FINDING, severity }),
      kg: threatOf({ ...KG_FINDING, severity }),
    }));

    // The two dimensions answer alike because both go through one door, and the answer is that a
    // severity implies nothing: a tier reaches this record only from a declaration.
    expect(rows).toEqual([
      { severity: "info", wiki: undefined, kg: undefined },
      { severity: "warning", wiki: undefined, kg: undefined },
      { severity: "error", wiki: undefined, kg: undefined },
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
 * The three trees a production rule lives in: the whole population the `HIGH` enumeration censuses.
 *
 * The third is where the shapes adapter's rules live, and it joined on the day a rule there began
 * DECLARING the blocking tier: a census over two of the three trees a rule can be written in would
 * answer "one module spells it" while a second sat one directory away.
 */
const RULE_TREES = [
  "packages/wiki/src/linter",
  "packages/llmwiki-kg/ts/src/core/lint",
  "packages/llmwiki-kg/ts/src/core/rdf",
] as const;

/** One test file is not a production rule: its fixture may declare anything a test needs. */
const TEST_FILE = /\.test\.ts$/;

/**
 * The blocking value, however a rule declares it: as a `threat` field, or — the house style for a
 * rule that DECLARES a tier — as the typed constant its own finding reads.
 *
 * The second alternation was added when a shipped rule began declaring the tier that way: the field
 * form is what a producer writes inline, and the constant form is what a rule exports for the
 * census in `core/lint/rule-tier-census.test.ts` to read. Matching only the first would have left
 * this enumeration answering about a shape no declaring rule uses any more.
 */
const DECLARED_HIGH = /threat\s*:\s*["']HIGH["']|THREAT\s*(?::\s*Threat\s*)?=\s*["']HIGH["']/;

/**
 * The live control: a tier DECLARED as tolerable.
 *
 * The demoted rule states it as a typed constant its own finding reads (`graph-cycles.ts:123`, read
 * at `:150`), so the control matches the DECLARATION rather than a field literal no rule writes any
 * more. It proves the scan can see a tier declaration at all, which is what makes the answer above a
 * statement about the tier instead of about a broken reader. Since every deterministic rule declares
 * a tier, four modules answer this pattern, and the list below names each one.
 */
const DECLARED_MEDIUM = /THREAT\s*(?::\s*Threat\s*)?=\s*["']MEDIUM["']/;

/**
 * A `severity` field set to the loudest value: exactly one KG rule states it, and the `threat` it
 * states beside it — not this field — is what blocks.
 */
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

describe("the production producers of HIGH: two shipped modules, declared (S1)", () => {
  it("names both declaring modules in the three trees, with a live control proving the scan reads", async () => {
    const high = await scanTrees(RULE_TREES, DECLARED_HIGH);

    // The file list, not a match count: every file that spells the blocking value is named here, so
    // a rule promoting itself fails naming its path and an unexpected file fails by its own name.
    // Written out rather than derived from `high.matching`, which would agree with itself.
    expect(high.matching).toEqual([
      // The DECIDER: `judgedThreat` returns `HIGH` when — and only when — the model's band reads as
      // an `error` and its confidence clears the reported-confidence threshold (S3), and
      // `kg.semantic-contradiction` applies that result to its findings without spelling the literal.
      "packages/llmwiki-kg/ts/src/core/lint/semantic-judgement.ts",
      // And the RULE that declares it for itself, as a typed constant:
      // `KG_RELATIONSHIP_REQUIRED_MISSING_THREAT` on `kg.relationship-required-missing`. A declared
      // value beats the default, so this file is a producer no severity could have inferred — the
      // second entry this list exists to name.
      "packages/llmwiki-kg/ts/src/core/rdf/rules.ts",
    ]);

    // NON-VACUITY, over the SAME files: the rule that used to take the blocking value declares the
    // tolerable one instead, in exactly the file that names it. So the list above is a statement
    // about the tier rather than about a reader that found nothing to read — and the declaration is
    // attributed to the rule the declaring module names, not to this file.
    expect(KG_RELATIONSHIP_CYCLE_RULE).toBe("kg.relationship-cycle");
    const tolerable = await scanTrees(RULE_TREES, DECLARED_MEDIUM);
    expect(tolerable.matching).toEqual([
      // `kg.relationship-cycle`, demoted to `MEDIUM` (`graph-cycles.ts:123`): the rule this control
      // was originally written for, and one of the four modules that now declare a tolerable tier.
      "packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts",
      // `kg.orphan-entity-rejected-only` (`KG_ORPHAN_ENTITY_REJECTED_ONLY_THREAT`): a stale-only
      // entity is reported, never refused, so an ingest that would otherwise pass is untouched.
      "packages/llmwiki-kg/ts/src/core/lint/orphan-entity.ts",
      // TWO rules in one module: `kg.type-undeclared` (`KG_TYPE_UNDECLARED_THREAT`, the graph
      // contradicting its own type model) and `kg.ontology-acyclicity-undeclared`
      // (`KG_ONTOLOGY_ACYCLICITY_THREAT`, held at `MEDIUM` deliberately — `HIGH` is the tier that
      // refuses an ingest and this one fires on the common case, so the ruling lives in the constant).
      "packages/llmwiki-kg/ts/src/core/lint/type-consistency.ts",
      // `kg.relationship-domain-range` (`KG_RELATIONSHIP_DOMAIN_RANGE_THREAT`): the same module that
      // declares the `HIGH` producer above declares this rule's tolerable tier.
      "packages/llmwiki-kg/ts/src/core/rdf/rules.ts",
    ]);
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

  it("states `error` in exactly one KG module, whose blocking tier is the derived threat", async () => {
    const loud = await scanTrees([RULE_TREES[1]], DECLARED_ERROR);

    // The loudest severity is no longer stated by a rule either: `SEVERITY_OF_BAND` in
    // `semantic-judgement.ts` is the table that reads the model's top two bands as `error`, and the
    // blocking tier is the `threat` that same module derives beside it (S3). A second module
    // promoting a band to `error` fails here naming its own file.
    expect(loud.matching).toEqual([
      "packages/llmwiki-kg/ts/src/core/lint/semantic-judgement.ts",
    ]);
    // The scan walked the tree the declaring rule lives in, so the answer above is a statement
    // about the same population the case above read rather than about a directory nobody opened.
    expect(loud.scanned).toContain(path.join(RULE_TREES[1], "graph-cycles.ts"));
  });
});
