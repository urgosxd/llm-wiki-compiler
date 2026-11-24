/**
 * @file packages/wiki/src/services/ingest/authority-lint-parity.test.ts
 * @description S2 of `odd/tasks/file-authority-threat-gate.md`: ONE document, ingested once by each
 * of the two authorities, must produce the SAME lint observation.
 *
 * ## Why the assertion is a diff of two payloads and not "the classifier was called"
 *
 * A call count proves a function ran. The requirement is that the same document reveals the same
 * thing whichever authority wrote it, and the honest form of that claim is
 * `JSON.stringify(a) === JSON.stringify(b)`. The failure message carries both payloads, so the diff
 * IS the evidence.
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
import type { DimensionName } from "../../dimensions/types.js";
import type { LintResult } from "../../linter/types.js";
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
 * @param outcome - What one authority reported.
 * @returns The observation's JSON, with any `id` field removed from every finding.
 */
function withoutStackScopedId(outcome: IngestSourceOutcome): string {
  const payload = JSON.parse(JSON.stringify(outcome.lint ?? null)) as
    | { decision?: string; findings: { id?: string }[] }
    | null;
  for (const finding of payload?.findings ?? []) delete finding.id;
  return JSON.stringify(payload);
}

describe("one document, two authorities, one observation (S2)", () => {
  it("produces byte-identical lint payloads for a document that earns nothing", async () => {
    const { clean, fileRoot, rowRoot } = await makeProjects();

    const fileOutcome = await ingestAsFile(fileRoot, clean);
    const { outcome: rowOutcome, commits } = await ingestAsRow(rowRoot, clean);
    const filePayload = JSON.stringify(fileOutcome.lint);

    // Both authorities REPORTED an observation: the file route used to report none at all.
    expect(fileOutcome.lint, `file=${filePayload}`).toBeDefined();
    expect(filePayload, `file=${filePayload}\nrow=${JSON.stringify(rowOutcome.lint)}`).toBe(
      JSON.stringify(rowOutcome.lint),
    );
    expect(filePayload).toBe('{"decision":"proceed","findings":[]}');
    expect(await sourcesOf(fileRoot)).toHaveLength(1);
    expect(commits).toEqual(["wiki"]);
  }, 60_000);

  it("agrees on the finding itself, field for field, and on the verdict", async () => {
    const { marked, fileRoot, rowRoot } = await makeProjects();

    const fileOutcome = await ingestAsFile(fileRoot, marked);
    const { outcome: rowOutcome, commits } = await ingestAsRow(rowRoot, marked);

    // Every field the DOCUMENT determines, byte for byte. The diff is the evidence.
    expect(withoutStackScopedId(fileOutcome), `file=${JSON.stringify(fileOutcome.lint)}`).toBe(
      withoutStackScopedId(rowOutcome),
    );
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
    expect(JSON.stringify(tolerated.lint)).toBe(JSON.stringify(empty.lint));
    expect(JSON.stringify(tolerated.lint)).toBe('{"decision":"proceed","findings":[]}');
    expect(tolerated.result.writeStatus).toBe(empty.result.writeStatus);
    expect(await sourcesOf(toleratedRun.root)).toHaveLength(1);
  }, 60_000);
});
