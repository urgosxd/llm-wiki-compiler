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
 * S2 is about a PASSING run becoming observable, so the case supplies a MEDIUM-only classifier and
 * asserts a `proceed` decision arrives WITH its findings. Before this task that verdict was
 * computed and discarded, which is why a passing run was indistinguishable from no lint at all.
 *
 * ## Why the absent case goes through the coordinator
 *
 * The service now supplies a default classifier, so "no classifier was supplied" is only reachable
 * one level down, by calling `ingestDimensions` with no options — which is exactly the shape the
 * CLI, the MCP server and the host's job runner had before this task. The observation must be
 * ABSENT there, not an empty object: a run where lint did not execute has to stay distinguishable
 * from a run where lint executed and found nothing.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { lintVerdict } from "@repo/foundation";
import { createDimensionsDatabase, ingestDimensions } from "../../dimensions/index.js";
import type { CommittedWrite, Dimension, DimensionInput, PreparedWrite } from "../../dimensions/types.js";
import type { DimensionsPort } from "../../sdk/core-types.js";
import type { LintResult } from "../../linter/types.js";
import { classifyDocumentThreats } from "./classify-document.js";
import { ingestSourceWithDimensions, type IngestRunOptions } from "./service.js";

/** A real Stack id, so the authority is settled by the caller and never by a database. */
const STACK_ID = "11111111-1111-4111-8111-111111111111";

/** Long enough to clear `MIN_SOURCE_CHARS`, and carrying one citation the grammar cannot parse. */
const BODY = "A document long enough to clear the ingest floor. Prose. ^[source.md:abc]\n";

/** The one rule id the document earns; the producer's own constant is not exported. */
const MALFORMED_RULE = "malformed-claim-citation";

/** One scratch directory per case, removed in teardown so no state survives. */
const scratch: string[] = [];

afterEach(async () => {
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A project root and the markdown file to ingest, both inside one fresh scratch directory. */
async function makeProject(): Promise<{ root: string; source: string }> {
  const parent = await mkdtemp(path.join(os.tmpdir(), "classify-wiring-"));
  scratch.push(parent);
  const [root, inbox] = [path.join(parent, "project"), path.join(parent, "inbox")];
  await Promise.all([mkdir(root), mkdir(inbox)]);
  const source = path.join(inbox, "wired-doc.md");
  await writeFile(source, BODY, "utf-8");
  return { root, source };
}

/** A `wiki` dimension that prepares a real handle and commits without touching a row. */
function wikiDimension(root: string): Dimension {
  return {
    name: "wiki",
    prepare: async (input: DimensionInput): Promise<PreparedWrite> => ({
      unchanged: false,
      handle: { input, slug: "wired-doc", writeStatus: "created" },
    }),
    commit: async (): Promise<CommittedWrite> => ({
      idempotencyKey: "wired-wiki",
      summary: "wiki:created",
      writeStatus: "created",
      afterCommit: async () => ({ artifactPath: path.join(root, "sources", "wired-doc.md") }),
    }),
    discard: async (): Promise<void> => undefined,
    forget: async (): Promise<void> => undefined,
  };
}

/** The dimensions this run may write, as the caller's own port would answer. */
function portOf(dimension: Dimension): DimensionsPort<Dimension> {
  return { resolve: () => [dimension] };
}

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
    portOf(wikiDimension(root)),
    runOptions,
  );
}

/** A yellow finding: `threatForSeverity` answers `MEDIUM` for `error`, so this cannot block. */
function mediumFinding(): LintResult {
  return {
    rule: "fixture-medium",
    severity: "error",
    file: "sources/wired-doc.md",
    message: "the document could be clearer",
  };
}

describe("the observation a proceeding run carries (S2)", () => {
  it("reports the decision and the findings a supplied classifier produced", async () => {
    const { root, source } = await makeProject();

    const outcome = await runService(root, source, { classifyThreats: () => [mediumFinding()] });

    expect(outcome.lint?.decision).toBe("proceed");
    expect(outcome.lint?.findings.map((finding) => finding.rule)).toEqual(["fixture-medium"]);
  }, 30_000);

  it("omits the observation when no classifier was supplied", async () => {
    const { root } = await makeProject();
    const input: DimensionInput = {
      source: "https://example.test/wired.md",
      title: "Wired",
      document: `---\ntitle: Wired\n---\n${BODY}`,
      body: BODY,
    };
    const dimensionsDb = createDimensionsDatabase(process.env);

    try {
      const outcome = await ingestDimensions(dimensionsDb.db, STACK_ID, input, [wikiDimension(root)]);

      expect(outcome).not.toHaveProperty("lint");
    } finally {
      await dimensionsDb.close();
    }
  }, 30_000);
});

describe("the default classifier on the production path (S1)", () => {
  it("runs the wiki classifier on an ingest that supplies no run options", async () => {
    const { root, source } = await makeProject();

    const outcome = await runService(root, source);

    expect(outcome.lint?.decision).toBe("proceed");
    expect(outcome.lint?.findings.map((finding) => finding.rule)).toEqual([MALFORMED_RULE]);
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
