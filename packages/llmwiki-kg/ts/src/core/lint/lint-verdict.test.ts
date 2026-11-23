/**
 * @file packages/llmwiki-kg/ts/src/core/lint/lint-verdict.test.ts
 * @description S7: the KG lint now returns a verdict beside its findings, and NOTHING on the KG
 * ingest path reads it — the computation is the whole behaviour change this unit makes.
 *
 * ## Why the decision rules are asserted through `lintVerdict` AND through a real run
 *
 * The two halves answer different questions. `lintVerdict`'s cases pin what a decision MEANS: a
 * run with no `HIGH` threat proceeds with an empty `causes` — even when its findings include
 * `severity: "error"`, which the default table (`@repo/foundation`) makes yellow, because a medium
 * threat is a report and only a high one is a refusal — and a run holding one `HIGH` names exactly
 * that finding, because a verdict that only knew it was blocked would be a refusal with no reason.
 * A fixture HIGH is the only way to write those cases: no production KG rule declares one (S3),
 * and inventing a rule to make the red tier reachable is what S11 forbids.
 *
 * The real run answers the question the fixture cannot: is the field COMPUTED? A hardcoded
 * `{ decision: "proceed", causes: [] }` passes every fixture case above, because those cases call
 * `lintVerdict` directly rather than reading the result. So the last decision case lints a Stack
 * holding one orphan and asserts both halves at once — the verdict is `proceed` AND the finding
 * list is not empty — which is also the pin that a run's findings do not decide its verdict:
 * the run reports, and still passes.
 *
 * ## Why the absence of enforcement is a SOURCE SCAN, and not a fixture that expects no refusal
 *
 * S7 is a statement about a path that does not exist yet. A test that drove a `HIGH`-threat ingest
 * and expected it to complete would prove nothing about the next unit, which is free to wire a
 * refusal into that same path and leave the test green over a different fixture. So the pin is
 * structural: no non-test file on the KG ingest path may name the lint verdict at all.
 *
 * The reason it must stay unwired, quoted from the record: `routes/ingest/compile-chunks.ts:266`
 * commits entities and relationships (`prepareIngest`) BEFORE classification at `:271-285`
 * (`persistClassification`), so a refusal there would leave graph rows committed and the promise
 * "the ingest does not complete" would be false in this dimension while true in the wiki's. Moving
 * that earliest commit is its own unit; until it moves, a verdict that refuses would be a lie.
 *
 * ## Why the scan pattern is the lint's own vocabulary, and not the bare word `verdict`
 *
 * A bare-token scan would fail on the commit this test is added to, and fail for a reason that has
 * nothing to do with linting: `routes/` already names an unrelated concept called a verdict 41
 * times across 12 non-test files — the ontology's `ontology_verdict` column
 * (`routes/aks/context.ts:326-338`) and the support interpreter's judgement
 * (`routes/ingest/support-stage.ts:90-97`). A pin that must be relaxed by an allowlist the first
 * time it runs is not a pin. The vocabulary that can only come from THIS mechanism is what is
 * scanned: the verdict type and its one producer, the wiki's refusal class, and the two names a
 * reader would have to reach for to read a KG lint's decision out of the ingest path at all.
 *
 * The day someone wires a refusal into a path that has already committed, this scan fails and
 * names the file.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import type { Threat } from "@repo/foundation";
import { lintVerdict } from "@repo/foundation";
import { describe, expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import { freshDatabaseUrl, newStack } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import type { KgFinding, KgSeverity } from "./findings.js";
import type { KgLintResult } from "./lint-stack.js";
import { lintKgStack } from "./lint-stack.js";

/**
 * One fixture finding of a rule that declares no threat of its own.
 *
 * `threat` is omitted rather than set to `undefined`, because an absent field is what the default
 * table is defined against and what `JSON.stringify` drops from a report.
 *
 * @param severity - How loudly the fixture rule speaks; the threat follows from it.
 * @param subject - What the finding is about, visible in a failure message.
 * @param threat - The threat the rule declares, when it declares one.
 * @returns A KG finding with every other field fixed.
 */
function finding(severity: KgSeverity, subject: string, threat?: Threat): KgFinding {
  return {
    rule: "kg.orphan-entity",
    severity,
    tier: "deterministic",
    class: "entity",
    subject,
    message: `entity "${subject}" has no relationship in this index`,
    engine: "typescript",
    assumption: "closed-world",
    ...(threat === undefined ? {} : { threat }),
  };
}

/**
 * Build a Stack holding one entity nothing links, and lint it.
 *
 * The fixture is a helper rather than an inline body so the case that reads its result states the
 * claim and nothing else; the population is the one `lint-stack.test.ts` uses, for the same reason:
 * an empty Stack would let a verdict over no findings pass as a verdict over real ones.
 *
 * @param slug - Name of the Stack; visible in a failure message.
 * @returns The composed lint result, verdict included.
 */
async function lintOneOrphanStack(slug: string): Promise<KgLintResult> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, slug);
    await client`
      insert into ontology_entities (stack_id, name, type)
      values (${stackId}, 'Ledger', 'SYSTEM')`;
    return await lintKgStack(createDatabase(client), stackId);
  });
}

describe("the verdict a KG lint run computes", () => {
  it("proceeds with no cause over findings that include an error, because error is yellow", () => {
    const findings = [
      finding("info", "Ledger"),
      finding("warning", "Invoice"),
      // The case that matters: an `error` finding carries the MEDIUM threat, so the yellow tier
      // reports and does not block. A verdict that blocked on severity would fail here.
      finding("error", "Customer"),
    ];

    expect(lintVerdict(findings)).toEqual({ decision: "proceed", causes: [] });
  });

  it("names exactly the HIGH finding as the cause of a review, not merely that it is blocked", () => {
    const loud = finding("error", "Customer", "HIGH");
    const findings = [finding("info", "Ledger"), loud, finding("warning", "Invoice")];

    const verdict = lintVerdict(findings);

    expect(verdict.decision).toBe("review");
    // Exactly that finding, by content and by identity: a verdict that carried the whole list, or
    // an indistinguishable copy of something else, is a refusal that cannot name what it refused.
    expect(verdict.causes).toEqual([loud]);
    expect(verdict.causes).toHaveLength(1);
    expect(verdict.causes[0]).toBe(loud);
  });

  it("never produces dismiss, whatever the run holds", () => {
    const runs = [
      [],
      [finding("info", "Ledger")],
      [finding("error", "Customer")],
      [finding("error", "Customer", "HIGH")],
      [finding("info", "Ledger"), finding("error", "Customer", "HIGH"), finding("warning", "Invoice")],
    ];
    const decisions = runs.map((run) => lintVerdict(run).decision);

    expect(decisions).not.toContain("dismiss");
    expect(new Set(decisions)).toEqual(new Set(["proceed", "review"]));
  });

  it("fills the field from the run's own findings, so a run that reports still proceeds", async () => {
    const result = await lintOneOrphanStack("lint-verdict-field");

    // The wiring: the result carries a verdict, and it is the one its findings produce.
    expect(result.verdict).toEqual({ decision: "proceed", causes: [] });
    // And the run was not inert: findings exist, they simply threaten nothing that blocks (S7).
    expect(result.findings.map((entry) => entry.rule)).toEqual(["kg.orphan-entity"]);
    expect(result.verdict).toEqual(lintVerdict(result.findings));
  });
});

/**
 * The two trees a KG ingest path lives in: the KG's own routes, and the wiki dimension that
 * ingests into the KG. Neither may read the lint verdict (S7).
 */
const INGEST_TREES = [
  "packages/llmwiki-kg/ts/src/routes",
  "packages/wiki/src/dimensions/kg",
] as const;

/** One test file is not an ingest path: its fixtures and drivers may name anything. */
const TEST_FILE = /\.test\.ts$/;

/**
 * The vocabulary only this mechanism introduces: the type, its one producer, the wiki's refusal
 * class, and the two names a KG ingest path would have to use to obtain a decision at all.
 */
const LINT_VERDICT_VOCABULARY = /\blintVerdict\b|\bLintVerdict\b|\bKgLintResult\b|\blintKgStack\b|IngestBlockedByThreat/;

/**
 * Every non-test TypeScript source file under one tree, repository-relative and sorted.
 *
 * @param tree - The repository-relative directory to read.
 * @returns The files an ingest path could be wired in, sorted for a stable failure.
 */
async function sourceFiles(tree: string): Promise<string[]> {
  const names = await readdir(path.resolve(tree), { recursive: true });
  return names
    .filter((name) => name.endsWith(".ts") && !TEST_FILE.test(name))
    .map((name) => path.join(tree, name))
    .sort();
}

describe("nothing on the KG ingest path reads the verdict S7 computes", () => {
  it("scans both ingest trees and finds no file naming the lint verdict", async () => {
    const scanned: string[] = [];
    const offenders: string[] = [];
    for (const tree of INGEST_TREES) {
      for (const file of await sourceFiles(tree)) {
        scanned.push(file);
        if (LINT_VERDICT_VOCABULARY.test(await readFile(path.resolve(file), "utf8"))) {
          offenders.push(file);
        }
      }
    }

    // The file list, not a match count: a failure names the path that wired a refusal in.
    expect(
      offenders,
      `ingest-path file(s) naming the lint verdict:\n${offenders.join("\n")}`,
    ).toEqual([]);
    // And the scan is not vacuous: it reached the file S7 names as the earliest committing site,
    // it reached the wiki dimension that ingests into the KG, and its test files were excluded.
    expect(scanned).toContain(
      path.join("packages/llmwiki-kg/ts/src/routes/ingest", "compile-chunks.ts"),
    );
    expect(scanned).toContain(path.join("packages/wiki/src/dimensions/kg", "index.ts"));
    expect(scanned.filter((file) => TEST_FILE.test(file))).toEqual([]);
  });
});
