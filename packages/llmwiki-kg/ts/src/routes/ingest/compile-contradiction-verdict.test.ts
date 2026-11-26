/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-contradiction-verdict.test.ts
 * @description S1, S2 and S4: the contradiction engine runs as part of the compile, over the diff
 * the compile itself produced, and what it reports travels on the compile's own result — an
 * ASSESSMENT, not a verdict. A contradiction no longer refuses the document: it is reported as a
 * `HIGH` finding after the graph committed, and an unconfigured engine adds nothing and costs
 * nothing.
 *
 * ## Why the compile is driven through the SEAM and not through the route
 *
 * The route answers its DTO and never exposes `CompiledChunks`, so the assessment is not visible
 * from it; the seam is where the engine is invoked, which is exactly what this file is about.
 * Everything else is production: the router stores the chunks, the transaction runner and the read
 * stage are the route's, and the graph rows the engine retrieves are the ones `prepareIngest` wrote
 * and tx1 committed.
 *
 * ## Why the fixture stores two edges that leave ONE subject
 *
 * The engine's input is the graph DIFF, and its candidates are pairs of edges asserting the same
 * thing about different objects. Two `cita` edges from `runbook` to two different policies are
 * therefore the smallest real ingestion that can contain a contradiction — nothing is inserted by
 * hand, and the neighbourhood the engine reads is the compile's own output. A fixture that inserted
 * the rows itself would prove the reader works and nothing about the wiring.
 *
 * The edges are written over classes the Stack's catalog does NOT declare, on purpose: once the
 * compile projects the diff's entity rows too, a touched entity of a declared class is a billed
 * `node-ontology` candidate, and this file is about the EDGE rule reaching the compile. The node
 * rules are pinned end to end by `compile-contradiction-nodes.test.ts`, where one request is the
 * difference the fixtures are built to make observable.
 *
 * ## Why the second case asserts a `proceed` verdict rather than "no error"
 *
 * With no `TYPESAFE_API_KEY` in the environment the defaulted runtime resolves `undefined`, and the
 * rule answers `[]` before it opens the neighbourhood. The measurable consequence is that the
 * compile's verdict is EVALUATED and clean: a `not-evaluated` outcome would also have let the
 * document through, so pinning `proceed` is what distinguishes "the engine reported nothing" from
 * "the gate never spoke".
 *
 * ## Why the unconfigured case also counts SYSTEM ONE requests
 *
 * A clean verdict is compatible with a compile that asked the vendor and discarded the answer, and
 * S4 is about SPEND, not about findings. The extraction harness records every `fetch` the process
 * makes, so the case reads that record: the compile's own extraction work is in it — the positive
 * control that the recorder is alive — and no entry is the System One endpoint. That is the no-spend
 * claim measured where it is claimed, on the compile path, instead of only at the rule's boundary.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// FIRST import, and it must stay first: the provider layer reads `process.env` once, so this
// module's side effect has to run before anything below reaches it. Measured, not assumed.
import "../../core/extraction-provider-env.js";

import request from "supertest";

import {
  citaPairNoNodeCandidates,
  contradictionAnswer,
  FIXTURE_BODY,
  FIXTURE_CREDENTIAL,
} from "../../core/contradiction/contradiction-test-fixtures.js";
import { parseContradictionEngineConfig } from "../../core/contradiction/engine-config.js";
import { loadStackCatalog } from "../../core/catalog/stack-catalog.js";
import {
  installFetchStub,
  recorded,
  setToolResponse,
  uninstallFetchStub,
} from "../../core/extraction-harness.js";
import { JEV_SYSTEM_ONE_PATH } from "../../core/jev/types.js";
import { scriptedJevClient } from "../../core/jev/doubles.js";
import type { ContradictionRuntime } from "../../core/lint/contradiction-runtime.js";
import { readStackFindings } from "../../core/lint/findings-on-transaction.js";
import { createTransactionRunner } from "../../db.js";
import { compileChunks } from "./compile-chunks.js";
import type { CompiledChunks } from "./compile-chunks.js";
import { buildApp } from "./compile-verdict-refusal-fixtures.js";
import { findDocument } from "./request.js";
import type { IngestParams } from "./request.js";
import { createDocument, createStack, database, deleteFixtureRows, ingestUrl, skipReason, storedChunks, useDomainPrefix } from "../ingest-harness.js";

useDomainPrefix("contradiction-verdict");

/** What one compile of the fixture document produced, or the refusal it raised. */
type CompileOutcome = CompiledChunks<{ readonly done: true }> | Error;

/**
 * Ingests one document and compiles it through the seam, with the given engine runtime.
 *
 * @param runtime - The contradiction runtime to inject, or absent for the environment's own answer.
 * @returns What the seam reported, or the refusal it raised.
 */
async function compileFixture(runtime?: ContradictionRuntime): Promise<CompileOutcome> {
  const stackId = await createStack();
  const documentId = await createDocument(stackId, FIXTURE_BODY);
  setToolResponse([citaPairNoNodeCandidates()]);
  await request(buildApp()).post(ingestUrl(stackId, documentId)).expect(200);
  uninstallFetchStub();
  installFetchStub();
  const run = createTransactionRunner(database());
  const params: IngestParams = {
    ok: true,
    stackId,
    docId: documentId,
    synthesizeDescriptions: false,
    ontologyContract: "open",
  };
  const read = await run(async (tx) => {
    const document = await findDocument(tx, stackId, documentId);
    if (document === undefined) throw new Error(`fixture document ${documentId} vanished`);
    return {
      document,
      chunks: await storedChunks(tx, stackId, documentId),
      catalog: await loadStackCatalog(tx, stackId),
    };
  });
  setToolResponse([citaPairNoNodeCandidates()]);
  return await compileChunks({
    chunks: read.chunks,
    input: { document: read.document, catalog: read.catalog, truncated: false },
    params,
    run,
    readFindings: readStackFindings,
    ...(runtime === undefined ? {} : { contradictions: runtime }),
    commitWith: () => Promise.resolve({ done: true } as const),
  }).catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));
}

/** The contradiction runtime a configured deployment would hand the rule. */
function configuredContradictions(): ContradictionRuntime {
  return {
    client: scriptedJevClient([contradictionAnswer()]),
    model: "jev-test",
    config: parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_ENGINE: "1" }),
  };
}

beforeEach(async () => {
  await deleteFixtureRows();
  installFetchStub();
});

afterEach(async () => {
  uninstallFetchStub();
  await deleteFixtureRows();
});

/**
 * Runs one compile with the given variables set for the duration of the run.
 *
 * A1 and A2 differ only in WHAT the environment carries, so the environment is the seam: the
 * compile is left to resolve its own runtime (`request.contradictions ?? contradictionRuntime()`),
 * which is the production door these two cases are about.
 *
 * @param env - The variables to set; each is put back where it was when the run settles.
 * @returns What the seam reported, or the refusal it raised.
 */
async function compileWithEnv(env: Readonly<Record<string, string>>): Promise<CompileOutcome> {
  const names = Object.keys(env);
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  for (const [name, value] of Object.entries(env)) process.env[name] = value;
  try {
    return await compileFixture();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

/**
 * Asserts the compile reached an evaluated, clean `proceed` and billed nothing to System One.
 *
 * `recorded.length > 0` is the positive control: the compile's own extraction is in the record, so
 * an empty System One list is evidence about the gate rather than about a recorder nothing called.
 *
 * @param outcome - What the seam answered.
 */
function expectCleanProceed(outcome: CompileOutcome): void {
  expect(outcome).not.toBeInstanceOf(Error);
  const compiled = outcome as CompiledChunks<{ readonly done: true }>;
  if (compiled.verdict.kind !== "evaluated") throw new Error("the gate offered no verdict");
  // A `proceed` with no cause is the rule's absence: a refused compile throws, and an evaluated
  // gate that carried a cause would have made the decision `review`.
  expect(compiled.verdict.verdict.decision).toBe("proceed");
  expect(compiled.verdict.verdict.causes).toEqual([]);
  expect(recorded.length).toBeGreaterThan(0);
  expect(recorded.filter((entry) => entry.url.endsWith(JEV_SYSTEM_ONE_PATH))).toEqual([]);
}

describe.skipIf(skipReason !== false)("the two engine doors are independent on the ingest path", () => {
  it("A2 — the switch alone never reaches the client factory, so the compile proceeds", async () => {
    // `createJevHttpClientFromEnv` throws `JevConfigError` on a missing key. Reaching it here would
    // surface as an `Error` outcome, so an evaluated `proceed` is the no-throw property itself.
    const outcome = await compileWithEnv({ LLMWIKI_CONTRADICTION_ENGINE: "1" });

    expectCleanProceed(outcome);
  });

  it("A1 — a credential alone buys no call, because the switch is the intent to bill", async () => {
    const outcome = await compileWithEnv({ TYPESAFE_API_KEY: FIXTURE_CREDENTIAL });

    expectCleanProceed(outcome);
  });
});

describe.skipIf(skipReason !== false)("the compile's own diff reaches the contradiction rule", () => {
  it("reports the contradiction as a HIGH finding and lets the document land", async () => {
    const outcome = await compileFixture(configuredContradictions());

    // The document is NOT refused any more (decision C): the graph committed in tx1 and the
    // finding is reported afterwards, which is what replaced the `409`.
    expect(outcome).not.toBeInstanceOf(Error);
    const compiled = outcome as CompiledChunks<{ readonly done: true }>;
    if (compiled.contradictions.kind !== "assessed") throw new Error("the engine ran");
    expect(compiled.contradictions.findings.map((finding) => [finding.rule, finding.threat])).toEqual([
      ["kg.semantic-contradiction", "HIGH"],
    ]);
    expect(compiled.contradictions.findings[0]?.id).toMatch(/^kgf:[0-9a-f]{16}$/);
    expect(compiled.contradictions.persisted).toBe(1);
    // The deterministic gate judged the same graph and cleared it: the rule is not folded in.
    if (compiled.verdict.kind !== "evaluated") throw new Error("the gate offered no verdict");
    expect(compiled.verdict.verdict.decision).toBe("proceed");
    expect(compiled.verdict.verdict.causes).toEqual([]);
  });

  it("reports no assessment when JEV is unconfigured, and proceeds unspent", async () => {
    const outcome = await compileFixture();

    expect(outcome).not.toBeInstanceOf(Error);
    const compiled = outcome as CompiledChunks<{ readonly done: true }>;
    expect(compiled.contradictions).toEqual({
      kind: "not-assessed",
      reason: "engine-unconfigured",
    });
    if (compiled.verdict.kind !== "evaluated") throw new Error("the gate offered no verdict");
    expect(compiled.verdict.verdict.decision).toBe("proceed");
    expect(compiled.verdict.verdict.causes).toEqual([]);
    // S4: the recorder saw this compile's own extraction, so an empty System One list below is
    // evidence about the compile rather than about a recorder nothing ever called.
    expect(recorded.length).toBeGreaterThan(0);
    expect(recorded.filter((entry) => entry.url.endsWith(JEV_SYSTEM_ONE_PATH))).toEqual([]);
  });
});
