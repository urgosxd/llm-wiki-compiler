/**
 * @file packages/llmwiki-kg/ts/src/core/lint/lint-verdict.test.ts
 * @description S7 and S1: the KG lint returns a verdict beside its findings, and the KG ingest
 * path ENFORCES it over the graph the compile produced. This file pins the decision rules, the
 * CONFINEMENT of the one reader that enforcement introduced and the DEPENDENCY EDGES the compile
 * may hold — and keeps, as recorded history, the pin it replaced, which was honest while it held.
 *
 * ## Why the decision rules are asserted through `lintVerdict` AND through a real run
 *
 * The two halves answer different questions. `lintVerdict`'s cases pin what a decision MEANS: a
 * run with no `HIGH` threat proceeds with an empty `causes` — even when its findings include
 * `severity: "error"`, which the default table (`@repo/foundation`) reads as `LOW` — and a run
 * holding one `HIGH` names exactly that finding, because a verdict that only knew it was blocked
 * would be a refusal with no reason. A fixture HIGH keeps those cases independent of any shipped
 * rule's message and class: no deterministic KG rule produces one, and inventing a rule is what S11
 * forbids.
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
 * WHO MOVED IT: `odd/tasks/kg-ingest-enforcement.md` S1 / T1. The gate first ran BEFORE extraction
 * and BEFORE the first write: `routes/ingest/verdict-gate.ts` read the verdict and
 * `refuseUnlessClear` threw ahead of `extractAndSynthesize` and ahead of `prepareIngest`. The reader
 * the old pin forbade therefore exists, and had to; what needs pinning is where that reader may live
 * and when it must be called.
 *
 * AND IT MOVED AGAIN, to a DEPENDENCY-GRAPH pin: `odd/tasks/lint-triggers-the-engine.md` S7 replaced
 * the ordering case with the edges it was really protecting, because the call order it pinned is the
 * source text this slice rewrites (the call-order rationale is in that document and in git history).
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
 * dependency case fails the day the compile imports an entry point directly again, or stops
 * depending on the lint orchestrator.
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
    engine: "deterministic",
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
  it("proceeds with no cause over findings that include an error, because no severity blocks", () => {
    const findings = [
      finding("info", "Ledger"),
      finding("warning", "Invoice"),
      // The case that matters: an `error` finding carries the LOW threat — the deterministic tier,
      // where nobody has to act — so nothing blocks. A verdict that blocked on severity would fail.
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

describe("a HIGH blocks on its threat alone, whatever its provenance says", () => {
  it("reviews a HIGH provider judgement, the tier the verdict used to exempt", () => {
    // `odd/tasks/high-blocks-and-quarantine.md` S1 unifies the vocabulary: a deterministic finding
    // is LOW, a judgement is MEDIUM when the model called the loss mild and HIGH when it called it
    // grave, and HIGH blocks. The earlier unit divided a HIGH by provenance for exactly one unit,
    // while a judgement could also reach a verdict; asking the tier again would switch the block
    // off for the only producer supposed to raise it.
    const judged: KgFinding = {
      ...finding("error", "Customer", "HIGH"),
      tier: "provider-judgement",
      engine: "semantic",
      assumption: "open-world",
    };

    expect(lintVerdict([judged])).toEqual({ decision: "review", causes: [judged] });
    // The other side of the same rule: a HIGH the rows reproduce still refuses, so the removal of
    // the tier test did not make the block depend on being a judgement.
    expect(lintVerdict([finding("error", "Customer", "HIGH")]).decision).toBe("review");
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
 * - `compile-chunks.ts` is the CALLER: after the provider stage it invokes the gate inside the
 *   transaction that wrote the graph.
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

/** The module whose dependency edge into the lint layer is asserted. */
const GATED_INGEST_FILE = path.join(
  "packages/llmwiki-kg/ts/src/routes/ingest",
  "compile-chunks.ts",
);

/** `import`/`export ... from "..."` (any clause shape) and `import "..."`, by specifier. */
const IMPORT_DECLARATION = /^[ \t]*(?:import|export)\b([^;"'`]*?)\bfrom\s*["']([^"']+)["']/gm;
const SIDE_EFFECT_IMPORT = /^[ \t]*import\s*["']([^"']+)["']/gm;

/**
 * Every import edge of a module: the specifier and the names it brings in, parsed from the
 * declarations rather than grepped for a call, so the pin below asserts a DEPENDENCY EDGE and never
 * a call spelling. A named list, a default binding and a namespace binding all yield a name, so no
 * clause shape can report "imports nothing" and pass.
 *
 * @param file - Repository-relative module to read.
 * @returns One edge per declaration, in source order.
 */
async function importEdges(file: string): Promise<{ specifier: string; bindings: string[] }[]> {
  const source = await readFile(path.resolve(file), "utf8");
  const edges: { specifier: string; bindings: string[] }[] = [];
  for (const [, clause = "", specifier = ""] of source.matchAll(IMPORT_DECLARATION)) {
    const named = /\{([\s\S]*?)\}/.exec(clause)?.[1] ?? "";
    const outside = clause.replace(/\{[\s\S]*?\}/, " ").split(/[\s,]+/);
    const bindings = [...named.split(","), ...outside]
      .flatMap((name) => name.trim().replace(/^type\s+/, "").split(/\bas\b|\s+/))
      .filter((name) => /^[A-Za-z_$][\w$]*$/.test(name) && name !== "type" && name !== "as");
    edges.push({ specifier, bindings });
  }
  for (const [, specifier = ""] of source.matchAll(SIDE_EFFECT_IMPORT)) {
    edges.push({ specifier, bindings: [] });
  }
  return edges;
}

/** The module that owns the decision: it must evaluate on the CALLER's transaction, not its own. */
const GATE_MODULE = path.join("packages/llmwiki-kg/ts/src/routes/ingest", "verdict-gate.ts");

/**
 * What the pin this block replaces used to assert — recorded, because deleting it would erase the
 * evidence that the earlier refusal was honest.
 *
 * IT ASSERTED: no file under either ingest tree names the lint verdict vocabulary at all.
 * IT NO LONGER HOLDS: the verdict is now enforced, so its reader exists and must exist; what needs
 * pinning is where that reader may live and when it must be called.
 * IT WAS MOVED BY: `odd/tasks/kg-ingest-enforcement.md` S1 / T1, which added
 * `routes/ingest/verdict-gate.ts` and called it before the provider stage in `compile-chunks.ts`.
 * IT WAS MOVED AGAIN BY: `odd/tasks/cross-dimension-lint-order.md` S1.2 / T2, which put the
 * provider stage first and moved the read and the refusal INSIDE the transaction that writes the
 * graph, so the lint judges the compiled result and the refusal is that transaction's rollback.
 *
 * ## What this pin proves, and what it does NOT
 *
 * Both cases below are a STATIC scan of source text. They prove CONFINEMENT — only the gate names
 * the vocabulary — and the DEPENDENCY GRAPH of the seam — the compile reaches the lint layer
 * through ONE module and imports neither entry point itself (S1/S7).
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

describe("only the gate reads the verdict", () => {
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

});

/** The seam's import edges: the dependency graph these pins ask about, read once. */
const seamEdges = importEdges(GATED_INGEST_FILE);

// WHAT THE REPLACED PIN ASSERTED (`odd/tasks/lint-triggers-the-engine.md` S7), and why it could not
// survive: it read the seam as SOURCE TEXT, asserting one literal call expression against literal
// block headers — a content pin, which is not evidence (`AGENTS.md:322`). The module path below is
// asserted as a DEPENDENCY EDGE, not a call spelling, so any call site may be rewritten. The RUNTIME
// half — no billed engine call with a transaction open, and the seam's transaction count — lives in
// `routes/ingest/compile-contradiction-assessment.test.ts`.
describe("the compile reaches the lint layer through ONE entry point", () => {
  it("does not import the deterministic gate", async () => {
    const gate = (await seamEdges).filter((edge) =>
      edge.bindings.includes("evaluateVerdictOnTransaction"),
    );
    expect(gate.map((edge) => edge.specifier)).toEqual([]);
  });
  it("does not import the semantic assessment", async () => {
    const semantic = (await seamEdges).filter((edge) =>
      edge.bindings.includes("assessCommittedContradictions"),
    );
    expect(semantic.map((edge) => edge.specifier)).toEqual([]);
  });
  it("imports the lint orchestrator, its one entry point", async () => {
    const orchestrator = (await seamEdges).filter(
      (edge) => edge.specifier.endsWith("/core/lint/compile-lint.js") && edge.bindings.length > 0,
    );
    expect(orchestrator.length).toBeGreaterThan(0);
  });
});

describe("the decision is made on the caller's transaction, never on a second snapshot", () => {
  it("evaluates the verdict on the caller's transaction, binding the tenant before it reads", async () => {
    const source = await readFile(path.resolve(GATE_MODULE), "utf8");
    // The other half of the same claim, in the module that owns the decision: the caller-owned
    // entry point takes a `tx`, not a runner, so it cannot open a second snapshot of its own.
    expect(source).toMatch(
      /export async function evaluateVerdictOnTransaction\(\s*tx: Database,/,
    );
    const entry = source.indexOf("export async function evaluateVerdictOnTransaction(");
    const bind = source.indexOf("bindCallerStack(tx, stackId, null)");
    const read = source.indexOf("findingsOrReason(tx, readFindings, stackId)");
    // The bind precedes the read for the reason the module header gives: an unbound read on a
    // FORCE-RLS table answers nothing, and a gate refusing or admitting on nothing is worse than
    // no gate at all.
    expect(entry).toBeGreaterThanOrEqual(0);
    expect(bind).toBeGreaterThan(entry);
    expect(read).toBeGreaterThan(bind);
    // And the read that runs is the shared one, which carries the acceptance filter with it.
    expect(source).toContain("readFindingsOnTransaction(tx, stackId, readFindings)");
  });
});
