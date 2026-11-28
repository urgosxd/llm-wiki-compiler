/**
 * @file packages/wiki/src/services/ingest/classify-wiring.test.ts
 * @description T3 (S1, S2): the classifier reaches the coordinator on a real ingest, and the
 * verdict it reached reaches the caller even when nothing was refused.
 *
 * ## Why the three cases are a decision and a finding, not a call count
 *
 * S1 is about the PRODUCTION path, so the assertion that matters is not "the service passed a
 * function" but "a service ingest with no run options still reports what lint found". The case
 * therefore drives `ingestSourceWithDimensions` with no `runOptions` at all and reads the outcome,
 * which is the same door the host callers use.
 *
 * S2 is about a PASSING run becoming observable, so the case supplies a classifier whose findings
 * are all non-blocking and asserts a `proceed` decision arrives WITH its findings. Before this task that verdict was
 * computed and discarded, which is why a passing run was indistinguishable from no lint at all.
 *
 * ## Why the absent case now composes NO dimension
 *
 * An observation is absent exactly when NOTHING linted, and on the row path that state is no longer
 * reachable by omitting the classifier: the wiki dimension reports this document's lint from its own
 * `commit` (`odd/tasks/wiki-lint-after-compile.md` S1), so a run whose only dimension is `wiki`
 * always carries one. The distinction the record must keep is still pinned — `{decision, findings:
 * []}` says lint RAN and found nothing, while an absent field says nobody looked — and the case below
 * reaches it by composing no dimension at all, which is the one remaining shape with no producer.
 */
import { afterEach, describe, expect, it } from "vitest";
import { lintVerdict, type DatabaseHandle } from "@repo/foundation";
import { createDimensionsDatabase, ingestDimensions } from "../../dimensions/index.js";
import type { IngestLintObservation } from "../../dimensions/coordinator.js";
import type { DimensionInput } from "../../dimensions/types.js";
import type { LintResult } from "../../linter/types.js";
import { classifyDocumentThreats } from "./classify-document.js";
import { ingestSourceWithDimensions, type IngestRunOptions } from "./service.js";
import { makeProject, okWikiDimension, portOf, removeScratch } from "./service.fixtures.js";

/** A real Stack id, so the authority is settled by the caller and never by a database. */
const STACK_ID = "11111111-1111-4111-8111-111111111111";

/** Long enough to clear `MIN_SOURCE_CHARS`, and carrying one citation the grammar cannot parse. */
const BODY = "A document long enough to clear the ingest floor. Prose. ^[source.md:abc]\n";

/** The one rule id the document earns; the producer's own constant is not exported. */
const MALFORMED_RULE = "malformed-claim-citation";

/** One scratch directory per case, removed in teardown so no state survives. */
afterEach(removeScratch);

/** The outcome one service ingest produces; the shape both S1 and S2 are asserted on. */
type ServiceOutcome = Awaited<ReturnType<typeof ingestSourceWithDimensions>>;

/** Drive one ingest through the SERVICE, with no run options unless a case supplies them. */
async function runService(
  root: string,
  source: string,
  runOptions?: IngestRunOptions,
): Promise<ServiceOutcome> {
  return ingestSourceWithDimensions(
    root,
    source,
    undefined,
    process.env,
    { stackId: STACK_ID },
    portOf(okWikiDimension(root, "wired-doc")),
    runOptions,
  );
}

/** A non-blocking finding: `threatForSeverity` answers `LOW` at every severity. */
function nonBlockingFinding(): LintResult {
  return {
    rule: "fixture-medium",
    severity: "error",
    file: "sources/wired-doc.md",
    message: "the document could be clearer",
  };
}

describe("the observation a proceeding run carries (S2)", () => {
  it("reports the decision and the findings a supplied classifier produced", async () => {
    const { root, source } = await makeProject(BODY);

    const outcome = await runService(root, source, { classifyThreats: () => [nonBlockingFinding()] });

    expect(outcome.lint?.decision).toBe("proceed");
    // BOTH producers are in the report, in the fold's own order — the caller's classifier first,
    // then the wiki dimension's post-compile lint (`odd/tasks/wiki-lint-after-compile.md` S1). The
    // claim of this case is the FIRST entry: what a caller supplies still reaches the caller.
    expect(outcome.lint?.findings.map((finding) => finding.rule)).toEqual([
      "fixture-medium",
      MALFORMED_RULE,
    ]);
  }, 30_000);

  it("carries the wiki dimension's own lint when no classifier was supplied", async () => {
    const { root } = await makeProject(BODY);

    const outcome = await withCoordinator((db) =>
      ingestDimensions(db, STACK_ID, wiredInput(), [okWikiDimension(root, "wired-doc")]),
    );

    // The producer moved: an absent classifier used to mean an absent observation, and now the
    // wiki dimension's post-compile lint is what the caller receives.
    expectOneMalformedFinding(outcome);
  }, 30_000);

  it("omits the observation when nothing linted at all", async () => {
    // No classifier and no dimension: no linter ran, so there is nothing to observe, and an empty
    // observation would conflate that with a document lint found nothing in.
    const outcome = await withCoordinator((db) => ingestDimensions(db, STACK_ID, wiredInput(), []));

    expect(outcome).not.toHaveProperty("lint");
  }, 30_000);
});

/**
 * Assert the observation ONE document with one malformed marker earns.
 *
 * Spelled once because two cases now make that claim from two doors - the service and the
 * coordinator - and a second copy of the pair is how one of them silently stops checking the rule.
 *
 * @param outcome - What one run reported.
 */
function expectOneMalformedFinding(outcome: { readonly lint?: IngestLintObservation }): void {
  expect(outcome.lint?.decision).toBe("proceed");
  expect(outcome.lint?.findings.map((finding) => finding.rule)).toEqual([MALFORMED_RULE]);
}

/**
 * Run one coordinator-direct ingest on a real dimensions handle, closing it afterwards.
 *
 * @param body - The case, given the handle `ingestDimensions` opens its transaction on.
 * @returns Whatever the case produced.
 */
async function withCoordinator<T>(body: (db: DatabaseHandle) => Promise<T>): Promise<T> {
  const dimensionsDb = createDimensionsDatabase(process.env);
  try {
    return await body(dimensionsDb.db);
  } finally {
    await dimensionsDb.close();
  }
}

/**
 * The input one coordinator-direct run is judged on.
 *
 * @returns The document, its frontmatter and the source identity the finding names.
 */
function wiredInput(): DimensionInput {
  return {
    source: "https://example.test/wired.md",
    title: "Wired",
    document: `---\ntitle: Wired\n---\n${BODY}`,
    body: BODY,
  };
}

describe("the default classifier on the production path (S1)", () => {
  it("runs the wiki classifier on an ingest that supplies no run options", async () => {
    const { root, source } = await makeProject(BODY);

    // PRESERVE: the observation a production ingest carries is exactly what it carried before the
    // producer moved, because the wiki dimension reports the SAME document-scoped rule over the same
    // input. Only the lane that computes it changed.
    const outcome = await runService(root, source);

    expectOneMalformedFinding(outcome);
    expect(outcome.lint?.findings[0]?.file).toBe(source);
  }, 30_000);
});

/**
 * The classifier scans `document`, the FULL markdown, and not `body`, the derived extraction: a
 * marker that lives in the frontmatter is still a marker, and a body extraction that dropped it
 * would lose the finding silently, because a lost finding and a clean document are the same empty
 * array. `body` here carries only the prose occurrence, so two findings prove both halves of the
 * page were read.
 */
describe("the whole document, frontmatter included (S1)", () => {
  it("finds a malformed marker in the frontmatter and one in the prose, and proceeds", () => {
    const page = "---\ntitle: t\nnote: ^[source.md:abc]\n---\nProse ^[source.md:abc]\n";

    const findings = classifyDocumentThreats({
      source: "https://example.test/wired.md",
      title: "Wired",
      document: page,
      body: "Prose ^[source.md:abc]\n",
    });

    expect(findings).toHaveLength(2);
    expect(findings.map((finding) => finding.rule)).toEqual([MALFORMED_RULE, MALFORMED_RULE]);
    expect(lintVerdict(findings).decision).toBe("proceed");
  });
});
