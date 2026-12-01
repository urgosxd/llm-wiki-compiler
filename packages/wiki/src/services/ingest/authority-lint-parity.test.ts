/**
 * @file packages/wiki/src/services/ingest/authority-lint-parity.test.ts
 * @description S2 of `odd/tasks/file-authority-threat-gate.md`: ONE document, ingested once by each
 * of the two authorities, must produce the SAME lint observation.
 *
 * ## What this file still measures, and the claim it must not make any more
 *
 * The comparison below is still a byte diff of two payloads, and the diff is still the evidence:
 * `JSON.stringify(a) === JSON.stringify(b)`, with both sides in the failure message. What changed is
 * WHOSE two payloads they are. The row authority's `wiki` dimension here is a double whose `commit`
 * reports `classifyDocumentThreats`'s own answer (`./service.fixtures.ts`), and the file authority's
 * default classifier IS that same function, so "the two authorities agree on the findings" is now
 * true by construction: one function produced both sides, and no input makes that comparison fail.
 * A test that cannot fail is a comment with an `expect` in front of it.
 *
 * The parity claim is therefore SPLIT into the properties that can still break, and each is pinned
 * where it lives:
 *
 *   - the SHAPE both routes return — the verdict, the field set, the clean-document payload, the id
 *     withholding — stays here, because two authorities can still return different shapes;
 *   - the PRODUCER stays single, which is a structural fact about the shipped sources and not about
 *     any value either route returns: see "exactly one producer of the malformed-citation rule"
 *     below, which scans `packages/wiki/src` and fails on a second definition or a second call site
 *     of the rule OR of its ingest wrapper, each call site counted per module;
 *   - and the consequence of that ownership is pinned last: a run that disables the `wiki`
 *     dimension has no producer, so it reports no wiki finding at all.
 *
 * ## The one field that cannot be equal, and why it is NAMED rather than silently dropped
 *
 * A stamped finding id is `wf:` plus a hash over `[stackId, …content]` (`linter/finding-id.ts`), and
 * the row-backed authority mints one because a Stack exists to scope it to. The file authority has
 * no Stack at all — that IS its mode — so it mints none, and inventing one would be exactly the
 * implicit Stack `dimensions/stack-authority.ts` forbids. The comparison below therefore covers
 * every field the DOCUMENT determines and states, per case, that the row payload's `id` is the only
 * field withheld; an `expect` on the row payload's id shape keeps that from hiding a second
 * difference.
 *
 * ## Why the row authority keeps a real transaction
 *
 * `ingestSourceWithDimensions` reaches the coordinator on that path, and the coordinator judges the
 * state inside the transaction it wrote. The dimensions are doubles injected through the service's
 * own port seam (no rows, no compile), while the handle stays the real one the suite seeds.
 */
import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { lintVerdict } from "@repo/foundation";
import { SRC_DIR, srcTsFiles } from "../../../../../test/fixtures/src-tree.js";
import { stripComments } from "../../../../../test/fixtures/strip-comments.js";
import { DIMENSIONS_ENV_VAR, enabledDimensionNames } from "../../dimensions/activation.js";
import type { DimensionOutcome } from "../../dimensions/report.js";
import type {
  CommittedWrite,
  Dimension,
  DimensionInput,
  DimensionName,
  PreparedWrite,
} from "../../dimensions/types.js";
import type { LintResult } from "../../linter/types.js";
import type { DimensionsPort } from "../../sdk/core-types.js";
import { ingestSourceWithDimensions, type IngestSourceOutcome } from "./service.js";
import { makeProject, okWikiDimension, portOf, removeScratch } from "./service.fixtures.js";

/** A real Stack id, so the row authority is settled by the caller and never by a database. */
const STACK_ID = "11111111-1111-4111-8111-111111111111";

/** Long enough to clear the ingest floor, and carrying one citation the grammar cannot parse. */
const MARKED = "A document long enough to clear the ingest floor. Prose. ^[source.md:abc]\n";

/** The same length, and nothing the citation grammar objects to. */
const CLEAN = "A document long enough to clear the ingest floor. Prose. Nothing marked here.\n";

/** The one rule id the marked document earns, which is what makes its payload non-empty. */
const MALFORMED_RULE = "malformed-claim-citation";

/** Every scratch directory this suite created, removed in teardown so no state survives. */
afterEach(removeScratch);

/** The two roots this suite ingests the SAME two documents into, one authority each. */
async function makeProjects(): Promise<{
  marked: string;
  clean: string;
  fileRoot: string;
  rowRoot: string;
}> {
  const marked = await makeProject(MARKED, "marked.md");
  const clean = await makeProject(CLEAN, "clean.md");
  const [fileRoot, rowRoot] = [path.join(marked.parent, "file"), path.join(marked.parent, "row")];
  await Promise.all([mkdir(fileRoot), mkdir(rowRoot)]);
  return { marked: marked.source, clean: clean.source, fileRoot, rowRoot };
}

/** The same source ingested by the file authority: no Stack named, and no database configured. */
function ingestAsFile(root: string, source: string): Promise<IngestSourceOutcome> {
  return ingestSourceWithDimensions(root, source, undefined, {}, {});
}

/**
 * The same source ingested by the row-backed authority, over the same Stack every case names.
 *
 * The dimension double writes no file, so what it reports about its own run is `commits`: exactly
 * one commit is the row route's "the write happened once", and the artifact path it answers is what
 * the service turns into `savedPath`.
 */
async function ingestAsRow(
  root: string,
  source: string,
): Promise<{ outcome: IngestSourceOutcome; commits: readonly DimensionName[] }> {
  const commits: DimensionName[] = [];
  const outcome = await ingestSourceWithDimensions(
    root,
    source,
    undefined,
    process.env,
    { stackId: STACK_ID },
    portOf(okWikiDimension(root, "parity-doc", commits)),
  );
  return { outcome, commits };
}

/** The sources directory of one root, so "the write happened once" is a fact and not an assumption. */
async function sourcesOf(root: string): Promise<readonly string[]> {
  return [...(await readdir(path.join(root, "sources")).catch(() => [] as string[]))].sort();
}
/**
 * A payload with the Stack-scoped `id` withheld; see the header for why that field is singled out.
 *
 * Read through JSON rather than through the declared type on purpose: the declared shape is
 * `LintResult[]`, the `id` is a stamp the row-backed path adds at runtime, and a comparison that
 * only compiles one way would be a comparison of types rather than of payloads.
 *
 * `lintRuns` is removed with the SAME explicitness, and it is a second field that cannot be equal
 * rather than a field this comparison stopped caring about: a ledger row carries the real clock pair
 * of the run that wrote it (`services/ingest/jobs/types.ts`), so two runs of the SAME authority
 * differ there, and the two authorities record at different sites by construction -- the file
 * authority's own `writeAsFiles` versus the row authority's wiki dimension. Every case that removes
 * it asserts what each side's `lintRuns` actually is, so the divergence stays a stated fact instead
 * of an omission.
 *
 * @param outcome - What one authority reported.
 * @returns The observation's JSON, minus every finding `id` and minus `lintRuns`.
 */
function withoutStackScopedId(outcome: IngestSourceOutcome): string {
  const { lintRuns: _runs, ...payload } = (JSON.parse(JSON.stringify(outcome.lint ?? null)) ?? {}) as {
    decision?: string;
    findings: { id?: string }[];
    lintRuns?: unknown;
  };
  for (const finding of payload.findings ?? []) delete finding.id;
  return JSON.stringify(payload);
}

describe("one document, two authorities, one observation (S2)", () => {
  it("produces byte-identical lint payloads for a document that earns nothing", async () => {
    const { clean, fileRoot, rowRoot } = await makeProjects();

    const fileOutcome = await ingestAsFile(fileRoot, clean);
    const { outcome: rowOutcome, commits } = await ingestAsRow(rowRoot, clean);
    // The per-run ledger is DESTRUCTURED OUT here rather than ignored: it cannot be equal, because a
    // row carries the real clock pair of the run that wrote it and the two authorities record at
    // different sites. What each side's ledger IS is asserted below, so this exclusion states a fact.
    const { lintRuns: fileRuns, ...fileRest } = fileOutcome.lint ?? {};
    const { lintRuns: rowRuns, ...rowRest } = rowOutcome.lint ?? {};
    const filePayload = JSON.stringify(fileRest);

    // Both authorities REPORTED an observation: the file route used to report none at all.
    expect(fileOutcome.lint, `file=${filePayload}`).toBeDefined();
    expect(filePayload, `file=${JSON.stringify(fileRest)}\nrow=${JSON.stringify(rowRest)}`).toBe(JSON.stringify(rowRest));
    expect(filePayload).toBe('{"decision":"proceed","findings":[]}');
    // THE DIVERGENCE, asserted instead of absorbed. The file authority classifies the document
    // itself, so it records that run: one row, the classifier's own scope and its single entry.
    expect(fileRuns?.map((run) => ({ scope: run.scope, rulesRun: run.rulesRun }))).toEqual([
      { scope: "threat-classifier", rulesRun: 1 },
    ]);
    // The row authority's dimension here is a DOUBLE in `./service.fixtures.ts`, and a double writes
    // no row -- so its ledger is absent, which is what an ingest whose sites wrote nothing records.
    // A fixture that started writing rows would fail HERE rather than pass silently. Where the row
    // route's OWN row is pinned end to end: `test/services/ingest-job-lint-runs.test.ts`.
    expect(rowRuns).toBeUndefined();
    expect(await sourcesOf(fileRoot)).toHaveLength(1);
    expect(commits).toEqual(["wiki"]);
  }, 60_000);

  it("matches the response shape field for field, withholding only the Stack-scoped id", async () => {
    const { marked, fileRoot, rowRoot } = await makeProjects();

    const fileOutcome = await ingestAsFile(fileRoot, marked);
    const { outcome: rowOutcome, commits } = await ingestAsRow(rowRoot, marked);

    // SHAPE parity, which is the honest name for it: one function (`classifyDocumentThreats`)
    // produced both sides, so this pins the payload two authorities RETURN — verdict, field set,
    // ordering — and not that two implementations agreed. The producer is pinned structurally by
    // the source scan below; this comparison is what still measures a shape. The diff is the
    // evidence.
    expect(withoutStackScopedId(fileOutcome), `file=${JSON.stringify(fileOutcome.lint)}`).toBe(
      withoutStackScopedId(rowOutcome),
    );
    // The ledger halves again, on the case where the payload is NOT empty: the file authority records
    // its own classifier run with the count of what it found, and the row authority's double records
    // nothing. Same divergence, same reason, asserted rather than dropped.
    expect(fileOutcome.lint?.lintRuns?.map((run) => ({ scope: run.scope, findings: run.findings }))).toEqual([
      { scope: "threat-classifier", findings: 1 },
    ]);
    expect(rowOutcome.lint?.lintRuns).toBeUndefined();
    // The withheld field is withheld from ONE side only: a minted id on either side, or a missing
    // one on the row side, fails here instead of passing as a tidy comparison.
    expect(JSON.stringify(rowOutcome.lint)).toContain('"id":"wf:');
    expect(JSON.stringify(fileOutcome.lint)).not.toContain('"id"');
    expect(fileOutcome.lint?.findings.map((finding) => finding.rule)).toEqual([MALFORMED_RULE]);
    // The same verdict, through the coordinator's own derivation.
    expect(fileOutcome.lint?.decision).toBe("proceed");
    expect(lintVerdict(rowOutcome.lint?.findings ?? []).decision).toBe(fileOutcome.lint?.decision);
    expect(await sourcesOf(fileRoot)).toHaveLength(1);
    expect(commits).toEqual(["wiki"]);
  }, 60_000);
});

describe("the file authority classifies BEFORE it writes (S1)", () => {
  it("rejects with the classifier's own error and leaves no source and no journal", async () => {
    const { clean, fileRoot } = await makeProjects();
    const rootLog = (): Promise<string | null> =>
      readFile(path.join(fileRoot, "log.md"), "utf-8").catch(() => null);
    const logBefore = await rootLog();

    const thrown = await ingestSourceWithDimensions(fileRoot, clean, undefined, {}, {}, undefined, {
      classifyThreats: () => {
        throw new Error("parity-boom");
      },
    }).then(() => null, (error: unknown) => error);

    // The classifier's OWN error, unwrapped: a throw before the transaction is the caller's error.
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe("parity-boom");
    // Classification runs BEFORE the projection, so a throwing classifier writes nothing at all.
    expect(await sourcesOf(fileRoot)).toEqual([]);
    expect(await rootLog()).toBe(logBefore);
  }, 60_000);
});

/**
 * WHY THE `?? []` TOLERANCE EXISTS, and why it is pinned rather than trusted: `classifyThreats` is
 * TYPED `(input) => readonly LintResult[]`, and a type is a promise the runtime does not keep. A
 * classifier written in plain JavaScript, or one whose branch forgot its `return`, answers
 * `undefined`. The row-backed path has tolerated that since its own `?? []`; this pin holds the file
 * authority to the SAME tolerance, because one classifier must not raise a TypeError on one
 * authority and take a clean pass on the other. Remove the `?? []` and this case throws instead.
 */
describe("a classifier that answers undefined (S5 regression pin)", () => {
  it("does not throw on the file authority, and completes as an empty report does", async () => {
    const [toleratedRun, emptyRun] = await Promise.all([
      makeProject(CLEAN, "clean.md"),
      makeProject(CLEAN, "clean.md"),
    ]);
    /** The shape a classifier that forgot to answer has, cast because the type promises otherwise. */
    const answersNothing = (): readonly LintResult[] =>
      undefined as unknown as readonly LintResult[];

    const tolerated = await ingestSourceWithDimensions(
      toleratedRun.root, toleratedRun.source, undefined, {}, {}, undefined,
      { classifyThreats: answersNothing },
    );
    const empty = await ingestSourceWithDimensions(
      emptyRun.root, emptyRun.source, undefined, {}, {}, undefined,
      { classifyThreats: () => [] },
    );

    // The whole observable payload, so "did not throw" is not the only claim: the run COMPLETED.
    // `lintRuns` is destructured out because its clock pair is a real measurement of two different
    // runs, and asserted below instead: BOTH sides classify, so both record one classifier row.
    const { lintRuns: toleratedRuns, ...toleratedRest } = tolerated.lint ?? {};
    const { lintRuns: emptyRuns, ...emptyRest } = empty.lint ?? {};
    expect(JSON.stringify(toleratedRest)).toBe(JSON.stringify(emptyRest));
    expect(JSON.stringify(toleratedRest)).toBe('{"decision":"proceed","findings":[]}');
    expect(toleratedRuns?.map((run) => ({ scope: run.scope, findings: run.findings }))).toEqual([
      { scope: "threat-classifier", findings: 0 },
    ]);
    expect(emptyRuns?.map((run) => ({ scope: run.scope, findings: run.findings }))).toEqual([
      { scope: "threat-classifier", findings: 0 },
    ]);
    expect(tolerated.result.writeStatus).toBe(empty.result.writeStatus);
    expect(await sourcesOf(toleratedRun.root)).toHaveLength(1);
  }, 60_000);
});

/** The ONE module that defines the malformed-citation rule: its grammar call and its rule id. */
const RULE_MODULE = "linter/rules-citations.ts";

/** The ONE production module that invokes it: the ingest seam's document-scoped classifier. */
const PRODUCER_MODULE = "services/ingest/classify-document.ts";

/**
 * The modules that may NAME the rule id without producing the finding.
 *
 * `linter/remediation.ts` maps every rule id to the sentence that tells a human how to fix it, so it
 * spells the id out and emits no `LintResult`. `linter/rule-threats.ts` is the catalogue of declared
 * tiers: it keys the id to say which tier the rule declares, and constructs no finding either.
 * `linter/index.ts` reads that catalogue to stamp the tier onto the finding the RULE already built,
 * so it looks the id up and never produces one. All three are listed rather than filtered by a
 * pattern because the allowance is exactly this narrow, and a pattern broad enough to cover them
 * would blanket a real second producer.
 */
const RULE_ID_ALLOWED_IN: readonly string[] = [
  RULE_MODULE,
  "linter/remediation.ts",
  "linter/rule-threats.ts",
  "linter/index.ts",
];

/**
 * The two call shapes this pin counts, one per producer layer.
 *
 * `checkPageMalformedCitations` is the rule itself; `classifyDocumentThreats` is the ingest seam's
 * wrapper around it, and the wrapper is the layer production code actually invokes, so a second
 * module calling the WRAPPER is the realistic spelling of this duplication. Both are matched by
 * OCCURRENCE rather than by file: a per-file filter cannot see a second call inside a module that
 * already appears once, and a duplicate call is a second producer even beside the first.
 */
const INNER_CALL = /checkPageMalformedCitations\s*\(/;
const WRAPPER_CALL = /classifyDocumentThreats\s*\(/;

/**
 * Every module that CALLS the wrapper, and how many times it calls it.
 *
 * A new module added to this list is a second producer: one document would report every finding
 * twice, which stays invisible until a client's panel shows the duplicate. The counts are pinned
 * too, so a second call inside `store-dimension.ts` fails here even though the file would still be
 * a member of the list.
 *
 * `services/ingest/service.ts` is deliberately absent although it NAMES the function: it keeps
 * `classifyDocumentThreats` as the FILE authority's default (`:678-679`) without invoking it.
 */
const WRAPPER_CALL_SITES: ReadonlyArray<{ file: string; calls: number }> = [
  { file: "dimensions/wiki/store-dimension.ts", calls: 1 },
  { file: "services/ingest/service.fixtures.ts", calls: 1 },
];

/**
 * How many times one call pattern occurs in a module's comment-blanked code.
 *
 * A count rather than a boolean: "this file mentions the call" is equally true of a module that
 * calls it once and of a module that calls it three times, and only the first is the shipped shape.
 *
 * @param code - The module's comment-blanked source.
 * @param pattern - The call shape to count, matched globally here.
 * @returns The number of occurrences, `0` when the pattern is absent.
 */
function occurrences(code: string, pattern: RegExp): number {
  return code.match(new RegExp(pattern.source, "g"))?.length ?? 0;
}

/**
 * The modules that call one pattern, with their occurrence counts, in file order.
 *
 * @param sources - Every shipped module with its comment-blanked code.
 * @param pattern - The call shape to count.
 * @param excluding - The module that merely DEFINES the pattern and so never lists itself.
 * @returns One entry per module that calls it at least once.
 */
function callSitesOf(
  sources: ReadonlyArray<{ file: string; code: string }>,
  pattern: RegExp,
  excluding: string,
): ReadonlyArray<{ file: string; calls: number }> {
  return sources
    .filter(({ file }) => file !== excluding)
    .map(({ file, code }) => ({ file, calls: occurrences(code, pattern) }))
    .filter(({ calls }) => calls > 0)
    .sort((left, right) => left.file.localeCompare(right.file));
}

/**
 * Every module the wiki package SHIPS, with its comments blanked.
 *
 * The tree walk is `srcTsFiles()` (`test/fixtures/src-tree.ts:20`), the one walker the structural
 * gates share: a private copy here is how two gates' file sets quietly diverge, which is the same
 * argument that keeps this file from carrying its own comment-stripper.
 *
 * `.test.ts` files are excluded because a suite is exactly where a second spelling of the rule is
 * legitimate — this file names the rule id at the top, and the fixture dimension reports the shipped
 * producer's answer. What ships is what can produce a finding in production.
 *
 * @returns Each module's src-relative path and its comment-blanked code.
 */
async function shippedWikiSources(): Promise<ReadonlyArray<{ file: string; code: string }>> {
  const shipped = srcTsFiles().filter((file) => !file.endsWith(".test.ts"));
  return Promise.all(
    shipped.map(async (file) => ({
      file,
      code: stripComments(await readFile(path.join(SRC_DIR, file), "utf8")),
    })),
  );
}

/**
 * ## Why this pin is a WIRING property and not a value comparison
 *
 * The value comparison this file used to carry stopped being evidence. The row authority's `wiki`
 * dimension (`./service.fixtures.ts`) reports `classifyDocumentThreats`'s own answer, and the file
 * authority's default classifier IS `classifyDocumentThreats`, so "the two authorities report the
 * same finding" is true BY CONSTRUCTION: one function evaluated both sides, and no document any case
 * could supply makes the equality false. Parity has become structure.
 *
 * What can still break is WHO produces the finding. The requirement is one producer — the wiki
 * dimension's post-compile lint — because a second producer for one document reports every finding
 * twice, and the duplicate is invisible until a client's panel shows it. With one implementation
 * behind one call site there is nothing left for two authorities to disagree about, and the shape
 * comparison above is the part that still measures something.
 *
 * So this case asserts about the SOURCES, which is where a second producer would be written. It
 * walks every shipped wiki module, blanks comments so prose that discusses the rule cannot be
 * mistaken for a use of it, and requires the definition, the production call site and the modules
 * that name the rule id to be EXACTLY the ones listed. Each assertion is an exact list rather than a
 * subset, so it fails both when a second entry appears and when the expected one disappears: a scan
 * that stopped finding the producer would otherwise report "no offenders" for the wrong reason.
 *
 * The grammar the rule reads is NOT pinned to one file here, because it does not live in one file:
 * `CITATION_PATTERN` is `linter/rules-shared.ts`'s and the entry grammar is `utils/markdown.ts`'s
 * `isMalformedCitationEntry`. What belongs to this rule alone, and what this case holds to one
 * module, is the FINDING it constructs under its own rule id.
 *
 * ## The wrapper is pinned too, because pinning only the inner function left the real hole open
 *
 * A module calling `checkPageMalformedCitations` directly was caught, and so was a module naming the
 * rule id, but a module calling `classifyDocumentThreats` -- the wrapper that returns FULL findings
 * and is what production code actually calls -- passed the scan silently, which is the realistic way
 * a second producer gets written. The wrapper's definition list and its call-site list, with
 * occurrence COUNTS, are pinned beside the inner function's, so:
 *
 *   - a second module calling the wrapper FAILS, naming that module;
 *   - a second call inside a module already listed FAILS, because the count is asserted, not the
 *     mere presence of the file.
 *
 * What this case still does NOT catch, stated so the document does not overclaim: a re-implementation
 * of the citation grammar under a different variable name AND a different rule id. That is a new
 * rule, not a duplicate wiring, and only review catches it.
 */
describe("exactly one producer of the malformed-citation rule (S3)", () => {
  it("declares one implementation and one production call site", async () => {
    const sources = await shippedWikiSources();
    // A scan over an empty list reports no offender for the wrong reason.
    expect(sources.length).toBeGreaterThan(0);

    const definitions = sources
      .filter(({ code }) => /function\s+checkPageMalformedCitations\s*\(/.test(code))
      .map(({ file }) => file);
    const wrapperDefinitions = sources
      .filter(({ code }) => /function\s+classifyDocumentThreats\s*\(/.test(code))
      .map(({ file }) => file);
    const ruleIdNamed = sources
      .filter(({ code }) => code.includes(`"${MALFORMED_RULE}"`))
      .map(({ file }) => file);

    expect(definitions).toEqual([RULE_MODULE]);
    expect(wrapperDefinitions).toEqual([PRODUCER_MODULE]);
    expect(callSitesOf(sources, INNER_CALL, RULE_MODULE)).toEqual([
      { file: PRODUCER_MODULE, calls: 1 },
    ]);
    // A NEW MODULE CALLING THE WRAPPER IS A SECOND PRODUCER, and this assertion is what catches it.
    expect(callSitesOf(sources, WRAPPER_CALL, PRODUCER_MODULE)).toEqual(WRAPPER_CALL_SITES);
    expect(ruleIdNamed.sort()).toEqual([...RULE_ID_ALLOWED_IN].sort());
  });
});

/**
 * A `kg` lane that commits and reports nothing.
 *
 * It exists so a run's only possible producer of a wiki finding is the WIKI lane the environment
 * switch controls: a graph double that reported findings of its own would put a second producer in
 * the report and make the case below unable to say which lane answered. It answers an artifact path
 * because the service requires SOME file-backed dimension to name where the source landed.
 *
 * @param root - Project root the artifact path is reported under.
 * @param slug - The artifact's slug, so the path answers a real filename.
 * @param commits - Recorder for the commits, so "the kg lane still ran" is observed, not assumed.
 * @returns A dimension satisfying the port under the name `kg`.
 */
function graphLane(root: string, slug: string, commits: DimensionName[] = []): Dimension {
  return {
    name: "kg",
    prepare: async (input: DimensionInput): Promise<PreparedWrite> => ({
      unchanged: false,
      handle: { input, slug },
    }),
    commit: async (): Promise<CommittedWrite> => {
      commits.push("kg");
      return {
        idempotencyKey: `${slug}-kg`,
        summary: "kg:reported-nothing",
        afterCommit: async () => ({ artifactPath: path.join(root, "sources", `${slug}.md`) }),
      };
    },
    discard: async (): Promise<void> => undefined,
    forget: async (): Promise<void> => undefined,
  };
}

/**
 * A port answering the lanes the SWITCH enables, and nothing else.
 *
 * `enabledDimensionNames` is the one reader of `LLMWIKI_DIMENSIONS` (`dimensions/activation.ts`), so
 * a probe that wants "the switch decides which lanes run" asks it instead of parsing the variable a
 * second time. The lanes are handed in whole: the wiki lane is AVAILABLE to this port on every run,
 * which is what makes the switch — not the probe's argument list — the thing that removes it.
 *
 * @param env - The environment the run writes with, carrying the switch.
 * @param lanes - Every lane the probe offers this port.
 * @returns A port the service accepts.
 */
function portFromSwitch(
  env: NodeJS.ProcessEnv,
  lanes: readonly Dimension[],
): DimensionsPort<Dimension> {
  const enabled = enabledDimensionNames(env);
  return { resolve: () => lanes.filter((lane) => enabled.includes(lane.name)) };
}

/** One dimension's entry in a run's report, so two runs can be compared dimension by dimension. */
function reportEntryOf(
  outcome: IngestSourceOutcome,
  name: DimensionName,
): DimensionOutcome | undefined {
  return (outcome.dimensions ?? []).find((dimension) => dimension.name === name);
}

/**
 * The deliberate consequence of producer ownership: no wiki dimension, no wiki finding.
 *
 * ## Why this is a pinned behaviour and not a bug report
 *
 * A wiki finding is produced by the wiki dimension's own `commit`, after its compile (S1), and
 * `LLMWIKI_DIMENSIONS` is what decides whether that dimension runs at all. Switching the wiki
 * dimension off therefore removes the producer with it: nothing compiles into the wiki rows the
 * finding describes, so a citation finding about a document no wiki dimension compiled would name a
 * compile that did not happen. Anyone who notices the empty panel here later may be tempted to
 * "fix" it by installing the classifier for the kg lane; that would give one document a second
 * producer and re-open the defect this feature closed, which is why the case is named for its intent.
 */
describe("a run with the wiki dimension disabled (S1, S3)", () => {
  it("intentionally reports no wiki finding when the wiki dimension is disabled", async () => {
    const onlyKg = await makeProject(MARKED, "marked.md");
    const withWiki = await makeProject(MARKED, "marked.md");
    const kgOnlyEnv: NodeJS.ProcessEnv = { ...process.env, [DIMENSIONS_ENV_VAR]: "kg" };
    const bothEnv: NodeJS.ProcessEnv = { ...process.env, [DIMENSIONS_ENV_VAR]: "wiki,kg" };
    const kgCommits: DimensionName[] = [];
    const wikiCommits: DimensionName[] = [];

    // Both ports are OFFERED the two lanes; only the switch answers differently.
    const kgOnly = await ingestSourceWithDimensions(
      onlyKg.root, onlyKg.source, undefined, kgOnlyEnv, { stackId: STACK_ID },
      portFromSwitch(kgOnlyEnv, [
        okWikiDimension(onlyKg.root, "parity-doc", wikiCommits),
        graphLane(onlyKg.root, "parity-doc", kgCommits),
      ]),
    );
    const both = await ingestSourceWithDimensions(
      withWiki.root, withWiki.source, undefined, bothEnv, { stackId: STACK_ID },
      portFromSwitch(bothEnv, [
        okWikiDimension(withWiki.root, "parity-doc"),
        graphLane(withWiki.root, "parity-doc"),
      ]),
    );

    // The switch, through its one reader, is what decided this run.
    expect(enabledDimensionNames(kgOnlyEnv)).toEqual(["kg"]);
    // No wiki finding, and the stronger claim: with no producer nothing linted, so the observation
    // is ABSENT — the state that means "nobody looked", not "looked and found nothing".
    expect(kgOnly.lint).toBeUndefined();
    expect(JSON.stringify(kgOnly.lint ?? null)).not.toContain(MALFORMED_RULE);
    expect(wikiCommits).toEqual([]);
    // The report says WHY, in the switch's own words, and the kg lane still ran and committed.
    expect(kgOnly.dimensions?.map((dimension) => [dimension.name, dimension.status])).toEqual([
      ["wiki", "skipped"],
      ["kg", "succeeded"],
    ]);
    expect(kgCommits).toEqual(["kg"]);
    // "The kg lane behaves as it does today": its own entry is the one a wiki+kg run reports, and
    // the other half of the comparison proves that run DID have a producer to report.
    expect(reportEntryOf(kgOnly, "kg")).toEqual(reportEntryOf(both, "kg"));
    expect(reportEntryOf(both, "kg")).toBeDefined();
    expect(JSON.stringify(both.lint)).toContain(MALFORMED_RULE);
  }, 60_000);
});
