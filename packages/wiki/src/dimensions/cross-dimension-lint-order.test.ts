/**
 * @file src/dimensions/cross-dimension-lint-order.test.ts
 * @description T3 of `odd/tasks/cross-dimension-lint-order.md` (S1.1, S2, S3, S4): the verdict is
 * folded INSIDE the one transaction that carries both dimensions' writes, after those writes, over
 * the findings each dimension reports for the state its own compile produced.
 *
 * ## Why the graph here is a double and the wiki is the shipped dimension
 *
 * The refusal is a property of the COORDINATOR: what it does with a finding a dimension reported.
 * `kg.relationship-cycle` in `packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts` DOES declare
 * `HIGH` today, reached through `lintKgStack`; a finding reaches `HIGH` only when a rule writes
 * `threat` explicitly, never by inference from `severity`. In THIS file the blocking class is only
 * fixture-reachable — a rule name local to this file — while the wiki side is SHIPPED and row-backed.
 *
 * The double writes a REAL `stack_documents` row on the shared transaction before it reports its
 * finding, which is what makes the rollback measurable: the finding names the id that write
 * returned, so the finding is provably about the state the compile produced, and the row it names
 * must not survive.
 *
 * ## Why S3 is a fingerprint and not an absence of exceptions
 *
 * A refusal that already wrote and then rolled back also leaves no rows at the level of a count, so
 * `0` proves less than it looks. The fingerprint below digests every column of every row of every
 * table either dimension writes, and the case compares it with the state a PRIOR successful ingest
 * left — so an `UPDATE` nobody asked for, which moves no count, fails it too.
 *
 * `stackFingerprint` (`packages/llmwiki-kg/ts/src/routes/ingest-harness.ts:334`) is the house helper
 * for this and is NOT reachable from here: a file in the wiki zone may not declare a `wiki -> kg`
 * import (`eslint.config.mjs`, `WIKI_TO_KG`; `eslint-baseline.json` freezes the three declarations
 * `dimensions/kg/index.ts` already holds), and no coordinator-adjacent suite imports it either. So
 * this file carries the same count-and-md5 shape as {@link stackState} over the same tables the KG's
 * `FINGERPRINT_TABLES` names, through the fixture's own handle.
 */
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";
import {
  provisionStack,
  wikiReachable,
  type ProvisionedStack,
} from "../../../../test/fixtures/stack-harness.js";
import { stripComments } from "../../../../test/fixtures/strip-comments.js";
import { IngestBlockedByThreat, ingestDimensions } from "./coordinator.js";
// The recording handle is the one the two provenance pins also build their ingests from: it was
// spelled out here and in both of them, and `fallow:ci` counted the copies as a clone group (L14 of
// `odd/tasks/wiki-medium-only.md`). That module declares no findings, so this file's `HIGH`
// fixture stays here, which is what keeps `S4: a wiki-only change can never block` below honest.
import { recordingDatabase } from "./finding-provenance.fixtures.js";
import type { AttemptReporter } from "../services/ingest/jobs/types.js";
import type { LintResult } from "../linter/types.js";
import type { Dimension, DimensionInput } from "./types.js";
import { createWikiStoreDimension } from "./wiki/database.js";

/** The rule that produces the blocking class. It exists in this file and nowhere else. */
const FIXTURE_HIGH_THREAT = "fixture-cross-dimension-high";

/** A Stack id the fake handle is given, so it is handed what production hands a real one. */
const FAKE_STACK_ID = "22222222-2222-4222-8222-222222222222";

/**
 * The `forget` both doubles below carry, and why it does nothing.
 *
 * The port's `forget` retires a source that no longer EXISTS, and it asks of an implementation only
 * that it be idempotent and tolerate a source it never knew. Neither double writes anything before
 * its `commit` and neither case below measures a removal, so the honest implementation is the one
 * the shipped wiki dimension also chooses (`wiki/store-dimension.ts:491-496`): nothing to retire.
 * A throwaway here would be a fake asserting a behaviour no case reads.
 */
const NOTHING_TO_RETIRE = async (): Promise<void> => {};

/**
 * Every table either dimension's `commit` writes on this path, named as the fingerprint reads them.
 *
 * It mirrors the KG's `FINGERPRINT_TABLES` (`routes/ingest-harness.ts`) for the KG-side half and
 * adds the wiki dimension's own two, plus the extraction ledger this dimension's `commit` records.
 * Two tables that list names are deliberately absent, and each for a reason: `kg_evidence` and
 * `kg_classification_log` belong to the classification and backfeed routes, which this path does
 * not call. `document_chunks` is absent because the graph here is a DOUBLE that writes no chunk
 * rows; the shipped kg compile now persists `document_chunks` in the same transaction as
 * `registerDocumentRow` (Option B), so this fingerprint does not cover that table — a known gap of
 * this snapshot, not a claim that no path writes it. A table nobody writes cannot distinguish a
 * clean refusal from a dirty one.
 */
const FINGERPRINT_TABLES = [
  "wiki.pages",
  "wiki.source_documents",
  "wiki.kg_extracted_chunks",
  "stack_documents",
  "ontology_entities",
  "ontology_relationships",
  "entity_source_documents",
] as const;

/** One document, shaped exactly as an ingest builds it. */
function inputFor(label: string): DimensionInput {
  return {
    source: `https://example.test/${label}`,
    title: `Cross ${label}`,
    document: `# Cross ${label}\n\nbody of ${label}\n`,
    body: `body of ${label}`,
  };
}

/**
 * A `HIGH` finding over the document row the compile just wrote.
 *
 * @param documentId - The id the graph write returned, so the cause names compiled state.
 * @returns A finding in the shape the dimension port carries.
 */
function highThreatOver(documentId: string): LintResult {
  return {
    rule: FIXTURE_HIGH_THREAT,
    severity: "error",
    file: `kg:document/${documentId}`,
    message: `${FIXTURE_HIGH_THREAT} saw the row the compile wrote`,
    threat: "HIGH",
  };
}

/**
 * The Stack the graph double writes to, set by each case.
 *
 * A module-level binding rather than a parameter because the port's `commit` receives a scope and
 * nothing else: the tenant is the dimension's own, captured at construction, which is the shape
 * production has.
 */
let stackIdInPlay = FAKE_STACK_ID;

/**
 * A graph dimension double that writes a REAL document row on the shared transaction.
 *
 * @param calls - Recorder of commit invocations, so a retry is visible as a second call.
 * @param findingFrom - Builds the finding to report from the written row id, or omits findings.
 * @returns A dimension satisfying the port.
 */
function graphWritingDimension(
  calls: string[],
  findingFrom?: (documentId: string) => LintResult,
): Dimension {
  return {
    name: "kg",
    prepare: async () => ({ unchanged: false, handle: {} }),
    commit: async (_prepared, scope) => {
      calls.push("kg");
      const tx = scope?.tx as DatabaseHandle | undefined;
      if (tx === undefined) throw new Error("kg commit received no transaction");
      const rows = await tx.execute<{ id: string }>(sql`
        insert into stack_documents
          (stack_id, filename, storage_path, size_bytes, content_type, source_hash)
        values (${stackIdInPlay}, 'compiled.md', 'https://example.test/compiled',
                4, 'text/markdown', ${`hash-${randomUUID()}`})
        returning id
      `);
      const finding = findingFrom?.(rows[0]?.id ?? "");
      return {
        idempotencyKey: "kg:key",
        summary: "kg:committed",
        ...(finding === undefined ? {} : { findings: [finding] }),
      };
    },
    discard: async () => {},
    forget: NOTHING_TO_RETIRE,
  };
}

/** One dimension that always commits, recording what it did. */
function healthyDimension(name: "wiki" | "kg", calls: string[]): Dimension {
  return {
    name,
    prepare: async () => ({ unchanged: false, handle: {} }),
    commit: async () => {
      calls.push(name);
      return { idempotencyKey: `${name}:key`, summary: `${name}:committed` };
    },
    discard: async () => {},
    forget: NOTHING_TO_RETIRE,
  };
}

/**
 * This Stack's stored state, table by table: how many rows, and a digest of every value in them.
 *
 * @param stack - The provisioned Stack to read.
 * @returns One `count:digest` string per table.
 */
async function stackState(stack: ProvisionedStack): Promise<Record<string, string>> {
  const stackId = stack.harness.stackId;
  const state: Record<string, string> = {};
  for (const table of FINGERPRINT_TABLES) {
    const rows = await stack.harness.db.execute<{ n: number; digest: string | null }>(sql`
      select count(*)::int as n,
             coalesce(md5(string_agg(t::text, '|' order by t::text)), '') as digest
        from ${sql.raw(table)} t where t.stack_id = ${stackId}
    `);
    state[table] = `${rows[0]?.n ?? 0}:${rows[0]?.digest ?? ""}`;
  }
  return state;
}

/**
 * Run `body` against a fresh Stack and a fresh projection root, and retire both afterwards.
 *
 * @param body - The case, given the Stack and the root the wiki projection writes into.
 * @returns Whatever the case produced.
 */
async function withBothDimensions<T>(
  body: (stack: ProvisionedStack, root: string) => Promise<T>,
): Promise<T> {
  const stack = await provisionStack("x-dim-lint");
  const root = await mkdtemp(path.join(tmpdir(), "x-dim-lint-"));
  stackIdInPlay = stack.harness.stackId;
  try {
    return await body(stack, root);
  } finally {
    await stack.release();
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * The two dimensions one ingest runs through: the shipped row-backed wiki and the graph double.
 *
 * @param stack - The provisioned Stack both dimensions are bound to.
 * @param root - Directory the wiki projection writes into.
 * @param calls - Recorder the graph double appends to.
 * @param findingFrom - Builds the graph's finding from its own written row id.
 * @returns The dimensions, in the order the caller passes them (the coordinator re-orders).
 */
function dimensionsFor(
  stack: ProvisionedStack,
  root: string,
  calls: string[],
  findingFrom?: (documentId: string) => LintResult,
): readonly Dimension[] {
  const { db, stackId } = stack.harness;
  return [
    createWikiStoreDimension({ db, stackId, root }),
    graphWritingDimension(calls, findingFrom),
  ];
}

/**
 * Leave a Stack holding one COMMITTED ingest of every table either dimension writes.
 *
 * @param stack - The provisioned Stack.
 * @param root - Projection root the wiki dimension writes into.
 * @returns The fingerprint of the state that ingest committed.
 */
async function committedBaseline(
  stack: ProvisionedStack,
  root: string,
): Promise<Record<string, string>> {
  await ingestDimensions(
    stack.harness.db,
    stack.harness.stackId,
    inputFor("kept"),
    dimensionsFor(stack, root, []),
  );
  return await stackState(stack);
}

/**
 * One ingest whose graph dimension reports a `HIGH` over the row it wrote.
 *
 * @param stack - The provisioned Stack.
 * @param root - Projection root the wiki dimension writes into.
 * @returns The ingest's outcome, which must be a refusal.
 */
function refusedIngest(stack: ProvisionedStack, root: string): Promise<unknown> {
  return ingestDimensions(
    stack.harness.db,
    stack.harness.stackId,
    inputFor("rolled-back"),
    dimensionsFor(stack, root, [], highThreatOver),
  );
}

/**
 * Assert that a run was refused, and hand back the refusal's payload.
 *
 * Extracted because two cases assert the same three facts about a refusal - the class, the exact
 * message, and the causes - and a third copy is how one of them silently stops checking the message.
 *
 * The message is the STRUCTURAL one because the fixture `HIGH` carries no provenance: a refusal
 * whose causes are not persisted judgements mints no token and names the exits a token could not
 * offer (`odd/tasks/wiki-hold-structural-refusal.md` S1, S2), so this helper reads the class and the
 * block-free payload instead of the held wording it used to assert.
 *
 * @param failure - The ingest's outcome, which must be a refusal.
 * @returns The refusal, for the case's own assertions.
 */
async function refusalOf(failure: Promise<unknown>): Promise<IngestBlockedByThreat> {
  await expect(failure).rejects.toBeInstanceOf(IngestBlockedByThreat);
  await expect(failure).rejects.toThrow(/^ingest blocked: refused by /);
  // Narrowed rather than asserted: `Promise<unknown>.catch` recovers the thrown value as `unknown`,
  // and an `as` here would let a payload of the wrong class reach the case's own assertions - the
  // two `expect`s above already fail the case, so this branch is a type guard, not a second check.
  const refusal: unknown = await failure.catch((thrown: unknown) => thrown);
  if (!(refusal instanceof IngestBlockedByThreat)) {
    throw new Error(`ingest did not refuse with an IngestBlockedByThreat: ${String(refusal)}`);
  }
  return refusal;
}

/** The probe that decides whether this environment can answer the question at all. */
const provisioned = await wikiReachable("x-dim-lint");

describe.skipIf(!provisioned)("a refusal rolls BOTH dimensions back", () => {
  it("refuses when the dimension that compiles SECOND reports a HIGH over what it wrote", async () => {
    await withBothDimensions(async (stack, root) => {
      const calls: string[] = [];
      const failure = ingestDimensions(
        stack.harness.db,
        stack.harness.stackId,
        inputFor("refusal"),
        dimensionsFor(stack, root, calls, highThreatOver),
      );
      // RED 1 (S1.1, S2): the finding comes from the dimension that runs LAST, so a verdict folded
      // BEFORE the commits - from `classifyThreats` alone, which supplies `[]` - proceeds and both
      // dimensions commit. Refusing at all is the property.
      const refusal = await refusalOf(failure);
      expect(refusal.verdict.decision).toBe("review");
      expect(refusal.verdict.causes.map((cause) => cause.rule)).toEqual([FIXTURE_HIGH_THREAT]);
      // Nothing landed, so no dimension may be reported as committed.
      expect(refusal.dimensionRuns.map((run) => run.state)).toEqual(["declined", "declined"]);
      // The projection runs after a commit, so a refused run writes no markdown either.
      expect(existsSync(path.join(root, "sources"))).toBe(false);
    });
  });

  it("leaves BOTH dimensions byte-identical to the state a prior ingest committed", async () => {
    await withBothDimensions(async (stack, root) => {
      const before = await committedBaseline(stack, root);
      // The fingerprint is only evidence if it holds something: a Stack with nothing in it would
      // pass the comparison below for the wrong reason.
      expect(before["wiki.pages"]?.startsWith("1:")).toBe(true);
      expect(before.stack_documents?.startsWith("1:")).toBe(true);
      expect(before.ontology_entities?.startsWith("0:")).toBe(true);

      await expect(refusedIngest(stack, root)).rejects.toBeInstanceOf(IngestBlockedByThreat);

      // RED 2 (S3): the proof is the stored state, not the absence of an exception. Both
      // dimensions' tables come back identical - no new page, no source document, no graph
      // document, no contribution row, and no changed column in the rows already there.
      expect(await stackState(stack)).toEqual(before);
    });
  });
});

describe.skipIf(!provisioned)("a refusal costs exactly ONE attempt", () => {
  it("does not retry the refusal", async () => {
    await withBothDimensions(async (stack, root) => {
      const calls: string[] = [];
      const attempts: AttemptReporter = { attemptStarted: vi.fn(), attemptSettled: vi.fn() };
      await expect(
        ingestDimensions(
          stack.harness.db,
          stack.harness.stackId,
          inputFor("one-attempt"),
          dimensionsFor(stack, root, calls, highThreatOver),
          { attempts, now: () => "2026-01-01T00:00:00.000Z" },
        ),
      ).rejects.toBeInstanceOf(IngestBlockedByThreat);
      // RED 3 (S2.2): a refusal is a decision, not a transient failure. A retry would re-run both
      // commits against a fresh transaction, so the graph's commit - the one that records itself -
      // must have run exactly once rather than once per attempt.
      expect(calls).toEqual(["kg"]);
      expect(attempts.attemptStarted).toHaveBeenCalledTimes(1);
      expect(attempts.attemptSettled).toHaveBeenCalledTimes(1);
    });
  });
});

describe.skipIf(!provisioned)("a clean ingest", () => {
  it("commits both dimensions exactly as before", async () => {
    await withBothDimensions(async (stack, root) => {
      const calls: string[] = [];
      const outcome = await ingestDimensions(
        stack.harness.db,
        stack.harness.stackId,
        inputFor("clean"),
        dimensionsFor(stack, root, calls),
      );
      // PRESERVE: the clean path keeps every fact it reported before the fold moved inside the
      // transaction - both summaries, the file status, and the projection's own path.
      expect([...outcome.summaries.keys()]).toEqual(["wiki", "kg"]);
      expect(outcome.writeStatus).toBe("created");
      expect(existsSync(outcome.artifactPath ?? "")).toBe(true);
      const stored = await stackState(stack);
      expect(stored["wiki.pages"]?.startsWith("1:")).toBe(true);
      expect(stored.stack_documents?.startsWith("1:")).toBe(true);
    });
  });
});

describe("the retry predicate", () => {
  it("still retries a dimension failure twice", async () => {
    const record = { transactions: 0 };
    const calls: string[] = [];
    const failing: Dimension = {
      ...healthyDimension("kg", calls),
      commit: async () => {
        calls.push("kg");
        throw new Error("kg commit exploded");
      },
    };
    // PRESERVE: the rethrow above is specific to a refusal. A transient failure still gets the two
    // attempts `MAX_TX_ATTEMPTS` promises, which is what must not be traded for the one-attempt
    // refusal - `test/lint-threat-blocking.test.ts` and the coordinator suite pin the same path.
    await expect(
      ingestDimensions(recordingDatabase(record), FAKE_STACK_ID, inputFor("retry"), [
        healthyDimension("wiki", calls),
        failing,
      ]),
    ).rejects.toThrow(/ingest failed after 2 attempts/);
    expect(calls).toEqual(["wiki", "kg", "wiki", "kg"]);
    expect(record.transactions).toBe(2);
  });
});

describe("a classifier's HIGH is wiki-origin: reported, never blocking", () => {
  it("commits both dimensions instead of refusing before the transaction", async () => {
    const record = { transactions: 0 };
    const calls: string[] = [];
    const outcome = await ingestDimensions(
      recordingDatabase(record),
      FAKE_STACK_ID,
      inputFor("classifier"),
      [healthyDimension("wiki", calls), healthyDimension("kg", calls)],
      { classifyThreats: () => [highThreatOver("classified-before-the-compile")] },
    );
    // The rule changed under this case and the assertion follows it: `classifyThreats` is the WIKI
    // linter's output, so what it returns is wiki-origin and can never form a blocking verdict
    // (`CLASSIFIER_DIMENSION` in `coordinator.ts`) - the wiki has no `HIGH` tier. What must NOT
    // happen is the old pre-transaction refusal, so the run completes and both dimensions commit.
    expect(outcome.dimensionRuns.map((run) => run.state)).toEqual(["committed", "committed"]);
    expect(calls).toEqual(["wiki", "kg"]);
    expect([...outcome.summaries.keys()]).toEqual(["wiki", "kg"]);
    expect(record.transactions).toBe(1);
  });
});

/**
 * The directory a wiki module ships from: `packages/wiki/src`, one level above this suite.
 *
 * Resolved from this file rather than from the process cwd so the scan reads the same sources
 * whichever directory the runner is started in.
 */
const WIKI_SOURCE_ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * Every module the wiki package ships, as written on disk.
 *
 * `.test.ts` files are excluded because a suite is exactly where a `HIGH` fixture is legitimate -
 * {@link FIXTURE_HIGH_THREAT} above is one - and a scan that counted suites would forbid the double
 * the other cases need. What ships is what can block.
 *
 * @returns Each module's path relative to {@link WIKI_SOURCE_ROOT}, and its source.
 */
async function shippedWikiSources(): Promise<ReadonlyArray<{ file: string; source: string }>> {
  const sources: Array<{ file: string; source: string }> = [];
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
        sources.push({
          file: path.relative(WIKI_SOURCE_ROOT, file),
          source: await readFile(file, "utf8"),
        });
      }
    }
  };
  await walk(WIKI_SOURCE_ROOT);
  return sources;
}

describe("S4: a wiki-only change can never block", () => {
  it("declares no threat HIGH in any module the wiki package ships", async () => {
    const sources = await shippedWikiSources();
    // A scan over an empty list reports no offender for the wrong reason. The pin is the only guard
    // standing between a future wiki rule and a blocking class the wiki was never meant to reach,
    // so it fails loudly if it ever stops reading files.
    expect(sources.length).toBeGreaterThan(0);

    // Comments are blanked first and string literals are kept: `coordinator.ts` DOCUMENTS the
    // absence of a wiki `HIGH` producer in prose that spells the literal out, and a guard that read
    // that prose would forbid the sentence explaining why there is nothing to find.
    const offenders = sources
      .filter(({ source }) => /threat:\s*["'`]HIGH["'`]/.test(stripComments(source)))
      .map(({ file }) => file);

    expect(offenders).toEqual([]);
  });
});
