/**
 * @file packages/llmwiki-kg/ts/src/core/lint/lint-verdict.test.ts
 * @description S7 and S1: the KG lint returns a verdict beside its findings, and the KG ingest
 * path now ENFORCES it before the first write. This file pins the decision rules, then the
 * CONFINEMENT and ORDER of the one reader that enforcement introduced — and keeps, as recorded
 * history, the pin it replaced, which asserted the opposite and was honest while it held.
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
 * ## Why the CONFINEMENT of enforcement is a SOURCE SCAN, and the pin it replaced
 *
 * IT USED TO ASSERT that no non-test file on the KG ingest path named the lint verdict at all.
 * S7 was a statement about a path that did not exist yet, so the pin was structural rather than a
 * fixture that drove a `HIGH`-threat ingest and expected it to complete — a fixture the next unit
 * could have kept green over a different one.
 *
 * WHY IT NO LONGER HOLDS, quoted from the record it was written under:
 * `routes/ingest/compile-chunks.ts:266` committed entities and relationships (`prepareIngest`)
 * BEFORE classification at `:271-285` (`persistClassification`), so a refusal there would have
 * left graph rows committed while the caller was told the ingest did not complete — a promise that
 * is true in the wiki dimension and would have been a lie in this one. Keeping the verdict unread
 * was the honest answer while that order stood.
 *
 * WHO MOVED IT: `odd/tasks/kg-ingest-enforcement.md` S1 / T1. The gate now runs BEFORE extraction
 * and BEFORE the first write: `routes/ingest/verdict-gate.ts` reads the verdict and
 * `refuseUnlessClear` throws ahead of `extractAndSynthesize` and ahead of `prepareIngest`, so a
 * refusal leaves the graph exactly as it was. The reader the old pin forbade therefore exists, and
 * had to; what needs pinning is where that reader may live and when it must be called.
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
 * The confinement case fails, naming the file, the day a module other than the gate names this
 * vocabulary — a route mapping the refusal to an HTTP status is the concrete shape of that. The
 * ordering case fails the day the gate's call stops preceding the provider stage or the first
 * write, which is the failure the old pin was standing in for.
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
 * ingests into the KG. Only the named allowance below may read the lint verdict (S1).
 */
const INGEST_TREES = [
  "packages/llmwiki-kg/ts/src/routes",
  "packages/wiki/src/dimensions/kg",
] as const;

/** One test file is not an ingest path: its fixtures and drivers may name anything. */
const TEST_FILE = /\.test\.ts$/;

/**
 * The vocabulary only this mechanism introduces: the type, its one producer, the wiki's refusal
 * class, the two names a KG ingest path would have to use to obtain a decision at all, and — added
 * once the gate existed — the gate's own refusal vocabulary.
 *
 * The last three are the point of the extension. `IngestBlockedByVerdict` is what a module would
 * import to MAP the refusal onto an HTTP status, and a vocabulary that omitted it would let that
 * module pass a scan written to bound exactly that.
 */
const LINT_VERDICT_VOCABULARY =
  /\blintVerdict\b|\bLintVerdict\b|\bKgLintResult\b|\blintKgStack\b|IngestBlockedByThreat|\bIngestBlockedByVerdict\b|\breadBoundVerdict\b|\brefuseUnlessClear\b/;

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

/**
 * The CLOSED, exact set of ingest-path modules that are SUPPOSED to name the lint verdict
 * vocabulary, in the order {@link sourceFiles} yields them.
 *
 * Three modules, because the enforcement has three distinct roles and they are not copies of one:
 *
 * - `verdict-gate.ts` is the READER: it takes the Stack's findings, drops the ones a human has
 *   accepted, folds the verdict over what survives and raises the refusal.
 * - `compile-chunks.ts` is the CALLER: it invokes the gate ahead of the provider stage and ahead of
 *   the first write, which is the order asserted below.
 * - `compile.ts` is the TRANSLATOR: it catches the typed refusal and turns it into the router's
 *   `409` envelope, because a refusal has to reach a caller somehow.
 *
 * The list is exact on purpose and the comparison below is an EQUALITY, never a containment: a
 * fourth module that starts reading this vocabulary fails here by name, which is the whole reason
 * the vocabulary was extended. `routes/ingest/router.ts` was once assumed to belong here and does
 * not: it types the seam through `FindingReader`, which is not in the vocabulary, so it names
 * nothing — and a file that names nothing would fail this pin rather than pass it.
 *
 * ## The hole the extension closed
 *
 * `compile.ts` importing `IngestBlockedByVerdict` to map an HTTP status IS the concrete shape of
 * "a module imports the refusal type to map a status". While the vocabulary stopped at the verdict
 * type and its producer, that import was invisible to this scan; now the next module that does it
 * is caught here instead of passing.
 */
const ALLOWED_VERDICT_READERS: readonly string[] = [
  path.join("packages/llmwiki-kg/ts/src/routes/ingest", "compile-chunks.ts"),
  path.join("packages/llmwiki-kg/ts/src/routes/ingest", "compile.ts"),
  path.join("packages/llmwiki-kg/ts/src/routes/ingest", "verdict-gate.ts"),
];

/** The module whose call order is asserted: gate first, provider stage and first write after. */
const GATED_INGEST_FILE = path.join(
  "packages/llmwiki-kg/ts/src/routes/ingest",
  "compile-chunks.ts",
);

/**
 * What the pin this block replaces used to assert — recorded, because deleting it would erase the
 * evidence that the earlier refusal was honest.
 *
 * IT ASSERTED: no file under either ingest tree names the lint verdict vocabulary at all.
 * IT NO LONGER HOLDS: the verdict is now decided before the first write, so its reader exists and
 * must exist; what needs pinning is where that reader may live and when it must be called.
 * IT WAS MOVED BY: `odd/tasks/kg-ingest-enforcement.md` S1 / T1, which added
 * `routes/ingest/verdict-gate.ts` and called it before the provider stage in `compile-chunks.ts`.
 *
 * ## What this pin proves, and what it does NOT
 *
 * Both cases below are a STATIC scan of source text. They prove CONFINEMENT — only the gate names
 * the vocabulary — and ORDERING — the gate's call precedes the provider stage and the first write.
 * Neither proves that a refusal WRITES NOTHING. That is a behavioural claim about stored rows, and
 * `routes/ingest/compile-verdict-refusal.test.ts` proves it by fingerprinting the Stack's tables
 * across the refusal and comparing the counters the caller saw. A text scan and a database
 * fingerprint are different classes of evidence, and one may never stand in for the other.
 */

/**
 * Walk both ingest trees once, recording every non-test file examined and every file naming the
 * verdict vocabulary.
 *
 * @returns The files examined, in tree order, and the files that named the vocabulary.
 */
async function scanIngestTrees(): Promise<{ scanned: string[]; offenders: string[] }> {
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
  return { scanned, offenders };
}

describe("only the gate reads the verdict, and only before the first write", () => {
  it("scans both ingest trees and confines the vocabulary to the gate module", async () => {
    const { scanned, offenders } = await scanIngestTrees();

    // The file list, not a match count, and the exact expected list: a second module that started
    // reading the verdict fails here by name, the day it appears.
    expect(
      offenders,
      `ingest-path file(s) naming the lint verdict:\n${offenders.join("\n")}`,
    ).toEqual([...ALLOWED_VERDICT_READERS]);
    // The population is NAMED rather than counted: both trees were walked, and the failure message
    // carries every file examined. A tree that silently stopped yielding files fails here.
    const reached = INGEST_TREES.filter((tree) =>
      scanned.some((file) => file.startsWith(`${tree}${path.sep}`)),
    );
    expect(reached, `files examined (${scanned.length}):\n${scanned.join("\n")}`).toEqual([
      ...INGEST_TREES,
    ]);
    // And the scan is not vacuous: it reached the file the gate is called in — the site the old pin
    // named as the earliest committing site — and the gate itself is in the population it allows,
    // and the test files of both trees were excluded.
    expect(scanned).toContain(GATED_INGEST_FILE);
    expect(scanned).toEqual(expect.arrayContaining([...ALLOWED_VERDICT_READERS]));
    expect(scanned).toContain(path.join("packages/wiki/src/dimensions/kg", "index.ts"));
    expect(scanned.filter((file) => TEST_FILE.test(file))).toEqual([]);
  });

  it("orders the gate's refusal before the provider stage and before the first write", async () => {
    const source = await readFile(path.resolve(GATED_INGEST_FILE), "utf8");
    // `refuseUnlessClear` and not `readBoundVerdict`: the former is the call that THROWS, so its
    // position is the decision whose order matters. The read above it only reads.
    const refusal = source.indexOf("refuseUnlessClear(verdict");
    const provider = source.indexOf("await extractAndSynthesize(");
    const firstWrite = source.indexOf("prepareIngest(tx,");
    // Presence first, and separately: a vanished call would leave `indexOf` at -1 and make the two
    // comparisons below pass over a file that no longer has the shape this pin describes.
    expect(refusal).toBeGreaterThanOrEqual(0);
    expect(provider).toBeGreaterThanOrEqual(0);
    expect(firstWrite).toBeGreaterThanOrEqual(0);
    expect(refusal).toBeLessThan(provider);
    expect(refusal).toBeLessThan(firstWrite);
  });
});
