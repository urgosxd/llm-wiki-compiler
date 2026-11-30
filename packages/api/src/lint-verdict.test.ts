/**
 * @file packages/api/src/lint-verdict.test.ts
 * @description The one place both dimensions are visible at once, pinning the verdict the threat
 * axis feeds: `proceed`, `review` with the findings that caused it, and a `dismiss` that is
 * declared with no producer.
 *
 * ## Why this test lives in `packages/api`, and could not live anywhere else
 *
 * `packages/api` is the sanctioned joiner: `eslint.config.mjs:311` turns `no-restricted-imports`
 * off for that zone with the comment that it "is the sanctioned joiner", while `wiki -> kg` and
 * `kg -> wiki` stay refused both ways (`:149-154`, `:173-178`). The verdict itself is declared in
 * `@repo/foundation` and named by NO dimension type, so the claim that must hold across both — that
 * one call produces one verdict over either dimension's findings — is only expressible where both
 * shapes are importable. That is here.
 *
 * ## What a verdict is, and why the causes are a tuple (S4)
 *
 * The decision vocabulary is the AKS oracle's own three, quoted from
 * `packages/llmwiki-kg/ts/oracle/aks-specification-v0.1.0/README.md:525`:
 * `**\`recommendation\`**: \`proceed\`, \`review\`, or \`dismiss\`.`
 *
 * A blocked verdict that cannot name its cause is a refusal with no reason, and S4 refuses it at
 * CONSTRUCTION rather than by convention: the `review` member's `causes` is
 * `readonly [T, ...T[]]`, so `{ decision: "review", causes: [] }` is not a `LintVerdict` and cannot
 * be written as one. The `proceed` member's `causes` is the empty tuple `readonly []`, so a pass
 * cannot carry a cause either. Both halves are pinned at the type level below, in the tuple-wrapped
 * `Extends` idiom `kg-lint-shape-compatibility.test.ts` already uses: the distributing form would
 * widen a drifted union to `boolean` and pass over exactly the drift it exists to catch.
 *
 * ## Why the LOW tier is the case that matters most (S3, S5)
 *
 * `proceed` means "no `HIGH` threat among the findings", never "no findings". An `error`-severity
 * finding carries `LOW` under foundation's default table — the deterministic tier, where nobody has
 * to act — and the ingest still completes. That case is asserted with an `error` severity on
 * purpose, because `error -> HIGH` is the derivation this unit rejected: it would have made four
 * shipped wiki rules blocking on arrival.
 *
 * ## Why `dismiss` is declared here and produced nowhere (S5)
 *
 * `dismiss` belongs with the human-review store, deferred and outside this unit. No deterministic
 * rule produces a `HIGH` — `kg.relationship-cycle`, in
 * `packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts`, reports `MEDIUM` via `lintKgStack`, and
 * only a written `threat` reaches the blocking tier, never a `severity` inference. This unit
 * produces the other two decisions, proved over a matrix, beside a source scan of the real files
 * rather than a `grep` absence claim in a comment.
 *
 * ## Why every case goes through the public door
 *
 * `lintVerdict` is imported from `@repo/foundation`, which is the only route a consumer has. A
 * relative import of the module would make every later consumer copy this test's private path into
 * the package's internals, which is how one declaration quietly becomes two.
 */
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { lintVerdict, threatOf } from "@repo/foundation";
import type { LintDecision, LintVerdict, ThreatBearing } from "@repo/foundation";
import type { KgFinding } from "../../llmwiki-kg/ts/src/core/lint/findings.js";
import type { LintResult } from "../../wiki/src/linter/types.js";

/** Repository root, from this file's own location rather than the runner's cwd. */
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** True when `A` is assignable to `B`, evaluated as ONE type: a union `A` is never split. */
type Extends<A, B> = [A] extends [B] ? true : false;

/** True when `A` and `B` accept exactly the same members, in both directions. */
type SetEquals<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/**
 * The three decisions, written out and held to foundation's union at once.
 *
 * The `satisfies` is the rename half: a decision renamed on that side stops this list from
 * type-checking. {@link THE_DECISION_UNION_IS_EXACTLY_THESE} is the other half, so an added member
 * fails too — a list that merely satisfies an array of a union cannot catch an addition.
 */
const DECISIONS = ["proceed", "review", "dismiss"] as const satisfies readonly LintDecision[];

/** Pinned (S1): the vocabulary is the oracle's three, and no fourth spelling is introduced. */
const THE_DECISION_UNION_IS_EXACTLY_THESE: SetEquals<LintDecision, (typeof DECISIONS)[number]> = true;

/**
 * Pinned (S4): a blocked verdict with an EMPTY causes list is not a verdict.
 *
 * This is the whole point of the tuple member, and it is a type error rather than a convention: if
 * the `review` member had been declared `causes: readonly T[]`, this constant would stop compiling,
 * which is exactly the drift it exists to catch.
 */
const A_BLOCKED_VERDICT_WITH_NO_CAUSE_IS_NOT_A_VERDICT: Extends<
  { readonly decision: "review"; readonly causes: readonly [] },
  LintVerdict<LintResult>
> = false;

/** Pinned: the same shape WITH one cause IS a verdict, so the pin above is not vacuous. */
const A_NAMED_CAUSE_IS_A_VERDICT: Extends<
  { readonly decision: "review"; readonly causes: readonly [LintResult] },
  LintVerdict<LintResult>
> = true;

/** Pinned: a pass cannot carry a cause — `proceed`'s `causes` is the empty tuple, not `readonly T[]`. */
const A_PASS_CANNOT_CARRY_A_CAUSE: Extends<
  { readonly decision: "proceed"; readonly causes: readonly [LintResult] },
  LintVerdict<LintResult>
> = false;

/** Pinned: the verdict is parameterised over each dimension's own findings, and over neither alone. */
const THE_VERDICT_IS_PARAMETERISED: Extends<LintVerdict<KgFinding>, LintVerdict<LintResult>> = false;

/**
 * A wiki finding with NO declared threat and an `error` severity: the tier nothing refuses on.
 *
 * Its severity is the loudest one either dimension has, and it still must not block — which is why
 * this literal, not a `warning`, is the case every pass assertion below is built on.
 */
const WIKI_LOW: LintResult = {
  rule: "A4-broken-wikilink",
  severity: "error",
  file: "concepts/widget.md",
  message: 'wikilink target "Widget" does not resolve to a page',
  line: 12,
};

/** The same finding once a rule declares the blocking class — the only route to `HIGH`. */
const WIKI_HIGH: LintResult = {
  ...WIKI_LOW,
  rule: "A9-contradiction",
  message: 'contradicts "concepts/gadget.md": the same property is stated twice, incompatibly',
  threat: "HIGH",
};

/** An informational finding, so a mixed set is never only its loudest member. */
const WIKI_INFO: LintResult = {
  ...WIKI_LOW,
  rule: "A6-orphan-concept",
  severity: "info",
};

/** The KG counterpart of {@link WIKI_LOW}: same severity, no declared threat. */
const KG_LOW: KgFinding = {
  rule: "kg.type-undeclared",
  severity: "error",
  tier: "deterministic",
  class: "entity",
  subject: "Widget",
  message: 'entity type "Widget" is not declared in the index ontology',
  engine: "deterministic",
  assumption: "closed-world",
};

/** The KG counterpart of {@link WIKI_HIGH}: the blocking class, declared by the rule. */
const KG_HIGH: KgFinding = {
  ...KG_LOW,
  rule: "kg.contradiction",
  message: 'contradicts "Gadget": the same property is stated twice, incompatibly',
  threat: "HIGH",
};

/** The KG counterpart of {@link WIKI_INFO}. */
const KG_INFO: KgFinding = {
  ...KG_LOW,
  rule: "kg.type-shadowed",
  severity: "info",
};

/**
 * The causes of a `review` verdict, narrowed through the discriminated union.
 *
 * A narrowed read rather than a cast: the decision is what selects the member, so a `proceed`
 * verdict passed here is a failed assertion naming what it actually decided.
 *
 * @param verdict - Any verdict this unit can produce.
 * @returns The findings the verdict refused over.
 * @throws When the verdict is not a `review`, naming the decision it carried instead.
 */
function reviewCauses<T extends ThreatBearing>(verdict: LintVerdict<T>): readonly T[] {
  if (verdict.decision !== "review") {
    throw new Error(`expected a review verdict, got "${verdict.decision}"`);
  }
  return verdict.causes;
}

describe("a finding set with no HIGH proceeds, whatever its severity says", () => {
  it("yields proceed with an EMPTY causes over an error-severity finding", () => {
    const verdict = lintVerdict([WIKI_INFO, WIKI_LOW]);

    // The fixture is the deterministic tier, measured rather than assumed: an `error` severity
    // carries NO tier at all, because nothing is inferred from loudness any more. If this ever
    // reads HIGH, the case below is dead.
    expect(WIKI_LOW.severity).toBe("error");
    expect(threatOf(WIKI_LOW)).toBeUndefined();
    expect(verdict.decision).toBe("proceed");
    expect(verdict.causes).toEqual([]);
  });

  it("yields proceed over an empty finding set, never a verdict with no decision", () => {
    const verdict = lintVerdict([]);

    expect(verdict.decision).toBe("proceed");
    expect(verdict.causes).toEqual([]);
  });
});

describe("a HIGH finding is refused, and the verdict names exactly what caused it", () => {
  it("yields review whose causes hold the HIGH findings and not the MEDIUM ones", () => {
    const verdict = lintVerdict([WIKI_LOW, WIKI_HIGH, WIKI_INFO]);

    expect(verdict.decision).toBe("review");
    expect(reviewCauses(verdict)).toEqual([WIKI_HIGH]);
    expect(reviewCauses(verdict)).not.toContain(WIKI_LOW);
    expect(reviewCauses(verdict)).not.toContain(WIKI_INFO);
  });

  it("yields one cause per HIGH finding, in input order", () => {
    const first: LintResult = { ...WIKI_HIGH, rule: "A9-contradiction-first" };
    const second: LintResult = { ...WIKI_HIGH, rule: "A9-contradiction-second" };
    const verdict = lintVerdict([second, WIKI_LOW, first]);

    expect(reviewCauses(verdict)).toHaveLength(2);
    expect(reviewCauses(verdict).map((finding) => finding.rule)).toEqual([
      "A9-contradiction-second",
      "A9-contradiction-first",
    ]);
  });
});

/** The three trees a producer of a decision lives in — both dimensions and the bottom layer. */
const VERDICT_TREES = [
  "packages/foundation/src",
  "packages/wiki/src",
  "packages/llmwiki-kg/ts/src",
] as const;

/** One test file is not a producer: its fixture may declare anything a case needs. */
const TEST_FILE = /\.test\.ts$/;

/**
 * A decision field assigned the third value, however the quotes are spelled.
 *
 * The trailing `[,}]` is what separates a PRODUCED verdict from a DECLARED one, and it is not
 * decoration: `lint-verdict.ts` must declare `dismiss` as a member of the decision union (S5), and
 * that member reads `readonly decision: "dismiss";` — a declaration, ending in `;`. An object
 * literal that produces a verdict goes on with a field or closes its brace. So the scan refuses the
 * third decision where it would be RETURNED, and the case below proves the pattern still sees the
 * declaration it deliberately does not count.
 */
const PRODUCES_DISMISS = /decision\s*:\s*["']dismiss["']\s*[,}]/;

/** The same field DECLARED in a type, which is required and is not a producer. */
const DECLARES_DISMISS = /decision\s*:\s*["']dismiss["']\s*;/;

/**
 * Every non-test TypeScript file under the three trees, repository-relative and sorted.
 *
 * The trees are read together rather than one at a time, because the claim this scan makes is
 * about the WHOLE set: a producer in any of the three is the failure, and a scan that visited one
 * tree and returned early would report the absence of the others as if it had checked them.
 *
 * @returns The files a decision could be produced in, sorted for a stable failure.
 */
async function scannedSources(): Promise<string[]> {
  const perTree = await Promise.all(
    VERDICT_TREES.map(async (tree) => {
      const names = await readdir(path.join(REPO_ROOT, tree), { recursive: true });
      return names
        .filter((name) => name.endsWith(".ts") && !TEST_FILE.test(name))
        .map((name) => path.join(tree, name));
    }),
  );
  return perTree.flat().sort();
}

/** Every finding set the "never dismiss" matrix reads, including the blocking ones. */
const DISMISS_MATRIX: readonly (readonly LintResult[])[] = [
  [],
  [WIKI_INFO],
  [WIKI_LOW],
  [WIKI_HIGH],
  [WIKI_LOW, WIKI_HIGH],
  [WIKI_HIGH, WIKI_HIGH, WIKI_INFO],
];

describe("dismiss is declared and never produced (S5)", () => {
  it("yields only proceed or review, over a matrix that does reach HIGH", () => {
    const decisions = DISMISS_MATRIX.map((findings) => lintVerdict(findings).decision);

    // Non-vacuous: the matrix contains a blocking set, so "never dismiss" is stated over a run that
    // does produce the other blocking decision.
    expect(decisions).toContain("review");
    expect(decisions).toContain("proceed");
    for (const decision of decisions) {
      expect(["proceed", "review"]).toContain(decision);
      expect(decision).not.toBe("dismiss");
    }
  });

  it("assigns decision: \"dismiss\" in no production file of either dimension", async () => {
    const scanned = await scannedSources();
    const sources = await Promise.all(
      scanned.map(async (file) => [file, await readFile(path.join(REPO_ROOT, file), "utf8")] as const),
    );
    const offenders = sources
      .filter(([, text]) => PRODUCES_DISMISS.test(text))
      .map(([file]) => file);

    // The file list, not a match count: a failure names the file that produced the third decision.
    expect(
      offenders,
      `production file(s) assigning decision: "dismiss":\n${offenders.join("\n")}`,
    ).toEqual([]);
    // And the scan is not vacuous: every tree contributed, this module is in the list, and the
    // test files beside it were excluded rather than scanned.
    expect(scanned).toContain(path.join("packages/foundation/src", "lint-verdict.ts"));
    for (const tree of VERDICT_TREES) {
      expect(scanned.filter((file) => file.startsWith(tree))).not.toHaveLength(0);
    }
    expect(scanned.filter((file) => TEST_FILE.test(file))).toEqual([]);
    // And the pattern is not blind to the word: the module that DEFINES the three decisions
    // declares the third one, which the producer pattern above deliberately does not count.
    const declared = await readFile(path.join(REPO_ROOT, "packages/foundation/src/lint-verdict.ts"), "utf8");
    expect(DECLARES_DISMISS.test(declared)).toBe(true);
  });
});

describe("one verdict type serves both dimensions (S10)", () => {
  it("yields the same decision and the same causes over a wiki set and a KG set", () => {
    const wiki = lintVerdict([WIKI_LOW, WIKI_HIGH, WIKI_INFO]);
    const kg = lintVerdict([KG_LOW, KG_HIGH, KG_INFO]);

    expect(wiki.decision).toBe("review");
    expect(kg.decision).toBe(wiki.decision);
    expect(reviewCauses(wiki).map((finding) => finding.rule)).toEqual(["A9-contradiction"]);
    expect(reviewCauses(kg).map((finding) => finding.rule)).toEqual(["kg.contradiction"]);
    expect(reviewCauses(wiki)).toHaveLength(reviewCauses(kg).length);
  });

  it("yields the same pass over the two dimensions' non-blocking findings", () => {
    const wiki = lintVerdict([WIKI_LOW]);
    const kg = lintVerdict([KG_LOW]);

    expect(wiki.decision).toBe("proceed");
    expect(kg.decision).toBe(wiki.decision);
    expect(wiki.causes).toEqual([]);
    expect(kg.causes).toEqual([]);
  });

  it("keeps the oracle's three decisions, and refuses a fourth", () => {
    expect(THE_DECISION_UNION_IS_EXACTLY_THESE).toBe(true);
    expect(DECISIONS).toEqual(["proceed", "review", "dismiss"]);
  });
});

describe("the type refuses what the convention would only discourage (S4)", () => {
  it("rejects a blocked verdict with no cause, as the compiler proves", () => {
    expect(A_BLOCKED_VERDICT_WITH_NO_CAUSE_IS_NOT_A_VERDICT).toBe(false);
    // The same pin with one cause compiles, so the refusal above is about the empty tuple alone.
    expect(A_NAMED_CAUSE_IS_A_VERDICT).toBe(true);
  });

  it("rejects a pass that carries a cause, as the compiler proves", () => {
    expect(A_PASS_CANNOT_CARRY_A_CAUSE).toBe(false);
  });

  it("parameterises the verdict per dimension, so neither finding type is the shared one", () => {
    expect(THE_VERDICT_IS_PARAMETERISED).toBe(false);
  });
});

