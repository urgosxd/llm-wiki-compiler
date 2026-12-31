/**
 * @file test/dimensions/kg-dimension.test.ts
 * @description Unit tests for `createKgDimension` — the adapter that maps the
 * vendored knowledge-graph core onto the dimension port.
 *
 * WHY THIS FILE EXISTS. The coordinator suite exercises the port with a mock
 * dimension, and the activation suite builds the real KG dimension but only in
 * `dryRun`, where `commit` returns before touching a database. Neither ever ran
 * the code path that actually writes a graph. That left the adapter's three
 * decisions unverified: what document id it derives, what it reports as
 * unchanged, and whether `commit` reaches Postgres when it is not a dry run.
 *
 * The vendored core is replaced wholesale so these tests need no Postgres, no
 * provider credentials, and no network. What is under test is the ADAPTER's
 * sequencing and reporting, not the extraction model.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

/** One chunk, shaped like the vendored `ChunkResult` the adapter consumes. */
const CHUNK = { text: "body", embedding: [0.1], index: 0 };
/** One extracted entity, shaped like the vendored extraction result. */
const ENTITY = { name: "Alpha", kind: "concept" };
/** One extracted relationship between two entities. */
const RELATIONSHIP = { from: "Alpha", to: "Beta", kind: "relates" };

const chunkAndEmbed = vi.fn();
const extractGraphFromChunks = vi.fn();
const createClient = vi.fn();
const createDatabase = vi.fn();
const consolidateEntityRows = vi.fn();
const consolidateRelationshipRows = vi.fn();
const registerDocumentRow = vi.fn();

// The adapter imports the barrel by package name, which the vitest alias maps
// to `core-index.ts`. Mocking that same specifier intercepts the adapter's view.
vi.mock("@repo/kg", async () => {
  // The ontology reader is the REAL one: the dimension's default `loadOntology`
  // routes through it, and a stub would make the import fail rather than let the
  // suite state its own `loadOntology`. Tests may import packages freely.
  const core = await import("@repo/kg/core-index");
  const { prepareCoreExports } = await import("./kg-core-mock.js");
  return {
    chunkAndEmbed,
    extractGraphFromChunks,
    createClient,
    createDatabase,
    consolidateEntityRows,
    consolidateRelationshipRows,
    registerDocumentRow,
    // The prose-pass hook wraps the after-commit step; a pass-through of the step is the honest
    // double here, so the adapter's sequencing is measured with no second pass layered on.
    withProsePass: (step: unknown, _request: unknown) => step,
    // The finding read the graph dimension's `commit` performs on the coordinator's transaction.
    // Stubbed for the same reason the rest of the core is replaced wholesale: this suite measures
    // the adapter's sequencing, and the real read would query a transaction handle it does not have.
    readFindingsOnTransaction: vi.fn(async () => []),
    // The GATE `compile` asks after that read, forwarded REAL rather than stubbed. The decision is
    // the package's (`verdict-gate.ts:429`), and this adapter deliberately does not restate the
    // fold -- `kg/index.ts:1105-1108` confines the verdict vocabulary to `@repo/kg` -- so a stub
    // here would let the suite pass while the shipped gate was never consulted. Forwarded for the
    // same reason `findEmbeddingCredentialProblem` is: a gate is not a stub. No case in this file
    // reaches the blocking branch, because the read above always answers `[]`; a non-empty block
    // throws `KgCompileRefusal`, and no suite in this repository asserts that throw today.
    refusalForFindings: core.refusalForFindings,
    ...prepareCoreExports(core, "postgres://from-config"),
  };
});

const { createKgDimension } = await import("../../packages/wiki/src/dimensions/kg/index.js");

/** Build the dimension under test with a stable stack binding. */
function dimension(options: { dryRun?: boolean; databaseUrl?: string } = {}) {
  return createKgDimension({
    stackId: "stack-1",
    stackName: "Stack One",
    ...(options.databaseUrl === undefined ? {} : { databaseUrl: options.databaseUrl }),
    ...(options.dryRun === true ? { dryRun: true } : {}),
    // This suite is about sequencing, not the ontology read. Stating "no stored
    // declaration" keeps it free of a database without pretending the default
    // reader does not exist — the default is what a real run uses.
    loadOntology: async () => undefined,
    // The chunk-hash reader is injected for the same reason: the default one opens
    // the graph database, and this suite replaces the vendored core wholesale.
    readExtractedChunkHashes: async () => new Set<string>(),
    // This suite is about sequencing, not the provider resolution it replaces,
    // so it reports no embedding backend and stays independent of the machine's
    // own provider environment.
    describeEmbeddingBackend: () => undefined,
  }) as unknown as ReturnType<typeof createKgDimension>;
}

/**
 * What the compile phase observes, for the cases that drive it.
 *
 * Nothing is recorded here: these pins are about the adapter's sequencing, and the stage vocabulary
 * has its own case in `kg-compile-phase.test.ts`. The clock is the phase's own contract, so it is
 * supplied rather than read inside the adapter.
 */
const OBSERVE = { stage: () => undefined, now: () => new Date().toISOString() };

/** A dimension input with distinct source and body, as an ingest would supply. */
const INPUT = { source: "https://example.test/a", title: "A", document: "# A\nbody", body: "body" };

/**
 * The handle the mocked `database.transaction` hands its callback.
 *
 * Module-level and shared so a case can assert the writes landed on THIS handle: `commit`
 * now records the run's extracted chunk hashes on the caller's own handle as well, and that
 * ledger write is a statement issued on it rather than a barrel function, so the handle needs
 * the `execute` the real one carries. Asserting against the same object keeps the cases below
 * pinned to the identity of the transaction rather than to its shape.
 */
const GRAPH_TX = { execute: vi.fn(async () => []) };

/**
 * A transaction handle shaped like the vendored `database.transaction` callback's.
 *
 * Fresh per call, so the coordinator-path case can assert on a handle of its own without
 * inheriting call history from the cases that use {@link GRAPH_TX}.
 *
 * @returns A handle with the one method the graph write reaches for.
 */
function fakeGraphTx(): { execute: ReturnType<typeof vi.fn> } {
  return { execute: vi.fn(async () => []) };
}

beforeEach(() => {
  // The model the operator named: `prepare` refuses a model nobody chose, and
  // this suite measures the adapter, not that door.
  vi.stubEnv("LLMWIKI_EMBEDDING_MODEL", "test-model-not-real");
  vi.clearAllMocks();
  chunkAndEmbed.mockResolvedValue([CHUNK]);
  extractGraphFromChunks.mockResolvedValue({ entities: [ENTITY], relationships: [RELATIONSHIP] });
  createClient.mockReturnValue({ end: vi.fn().mockResolvedValue(undefined) });
  createDatabase.mockReturnValue({
    transaction: (fn: (tx: unknown) => Promise<void>) => fn(GRAPH_TX),
  });
  consolidateEntityRows.mockResolvedValue(
    Object.assign(new Map([["Alpha", "id-alpha"]]), { rejectedRows: 0 }),
  );
  // The dimension now carries the write's own rejected-row count into its summary, so the
  // stub answers with the shape the real write returns. Load-bearing: a test that reads the
  // summary is asserting a number the write reported, which is the point of S6.
  consolidateRelationshipRows.mockResolvedValue({ written: 1, collisions: [], rejectedRows: 0 });
  // Postgres owns the document id; the adapter must adopt it, never invent it.
  registerDocumentRow.mockResolvedValue("row-id-from-postgres");
});

/** The one contradiction this suite's assessment port reports. */
const ASSESSED = {
  dimension: "kg" as const,
  findings: [
    { findingId: "kgf_1", rule: "kg.semantic-contradiction", subject: "ada|MENTIONS|grace|alan", message: "two assertions", threat: "HIGH" as const },
  ],
  openBlocks: [{ token: "res_1", findingId: "kgf_1" }],
};

/**
 * The dimension under test with a SCRIPTED post-commit assessment.
 *
 * @param openNow - Reads how many transactions are open at the instant it is called.
 * @returns The dimension, and every request its assessment port received.
 */
function assessmentSubject(openNow: () => number) {
  const observed: { request: unknown; transactionsOpen: number }[] = [];
  const subject = createKgDimension({
    stackId: "stack-1",
    stackName: "Stack One",
    loadOntology: async () => undefined,
    readExtractedChunkHashes: async () => new Set<string>(),
    describeEmbeddingBackend: () => undefined,
    // A FACTORY: it receives the request at commit time and answers the step to run afterwards.
    assessAfterCommit: (request: unknown) => async () => {
      observed.push({ request, transactionsOpen: openNow() });
      return { contradictions: ASSESSED };
    },
  } as never);
  return { subject, observed };
}

describe("the kg dimension adapter", () => {
  it("is named kg so the coordinator can order and key it", () => {
    expect(dimension().name).toBe("kg");
  });

  it("labels in-memory chunks by source alone, so editing a body keeps the label", async () => {
    const first = await dimension().prepare(INPUT);
    const sameSourceNewBody = await dimension().prepare({ ...INPUT, body: "other" });

    const labelOf = (prepared: Awaited<ReturnType<ReturnType<typeof dimension>["prepare"]>>): string =>
      (prepared.handle as { documentId: string }).documentId;

    // Metadata only: the authoritative id is assigned by Postgres at commit, so a
    // content-derived label would be a second, divergent identity for one source.
    expect(labelOf(first)).toBe(labelOf(sameSourceNewBody));
    expect(labelOf(first)).toMatch(/^[0-9a-f]{32}$/);
  });

  it("takes the document id Postgres assigns instead of inventing one", async () => {
    const prepared = await dimension().prepare(INPUT);
    await dimension().compile!(prepared, OBSERVE);

    // The foreign key `entity_source_documents.document_id` references this row, so
    // consolidation must receive the REAL id, not a digest that merely looks like a UUID.
    expect(registerDocumentRow).toHaveBeenCalledWith(
      GRAPH_TX,
      { stackId: "stack-1", source: INPUT.source, body: INPUT.body, title: INPUT.title },
    );
    expect(consolidateEntityRows).toHaveBeenCalledWith(
      GRAPH_TX, "stack-1", "row-id-from-postgres", [ENTITY],
    );
  });

  it("reports unchanged when extraction yields no chunks, without writing", async () => {
    chunkAndEmbed.mockResolvedValue([]);
    extractGraphFromChunks.mockResolvedValue({ entities: [], relationships: [] });
    const prepared = await dimension().prepare(INPUT);

    expect(prepared.unchanged).toBe(true);
    expect(consolidateEntityRows).not.toHaveBeenCalled();
  });

  it("passes the stack binding to chunking and extraction", async () => {
    await dimension().prepare(INPUT);

    expect(chunkAndEmbed).toHaveBeenCalledWith(
      INPUT.body,
      "stack-1",
      expect.stringMatching(/^[0-9a-f]{32}$/),
      { title: INPUT.title },
    );
    // The third argument is the ontology in force: the Stack's own declaration
    // when it has one, the documented default otherwise. Either way extraction is
    // never called with only the name, which is how an undeclared Stack used to
    // reach the parser with nothing to check against. The fourth is the contract the
    // conditional default resolved — this Stack declared none, so it is `strict`.
    expect(extractGraphFromChunks).toHaveBeenCalledWith(
      expect.anything(),
      "Stack One",
      expect.objectContaining({ entityTypes: expect.any(Array) }),
      { contract: "strict" },
    );
  });

  it("writes both node kinds in one transaction and reports the counts", async () => {
    const prepared = await dimension().prepare(INPUT);
    const committed = await dimension().compile!(prepared, OBSERVE);

    expect(createClient).toHaveBeenCalledWith("postgres://from-config", expect.any(Number));
    // Parent row first: the FK rejects a contribution row for a missing document.
    expect(registerDocumentRow.mock.invocationCallOrder[0]).toBeLessThan(
      consolidateEntityRows.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
    expect(consolidateEntityRows).toHaveBeenCalledWith(GRAPH_TX, "stack-1", expect.any(String), [ENTITY]);
    expect(consolidateRelationshipRows).toHaveBeenCalledWith(GRAPH_TX, "stack-1", [RELATIONSHIP], expect.any(Map));
    expect(committed.summary).toBe("kg:1 chunks, 1 entities");
    expect(committed.idempotencyKey).toBe("kg:row-id-from-postgres");
  });

  it("fails prepare when extraction fails, so the coordinator commits nothing", async () => {
    // This is the atomic-transaction contract: `prepare` throwing is what stops
    // the whole ingest. Before this, a provider outage produced an empty graph
    // and the document was committed anyway.
    extractGraphFromChunks.mockRejectedValue(new Error("provider unavailable after 3 attempts"));

    await expect(dimension().prepare(INPUT)).rejects.toThrow(/provider unavailable/);
    // Nothing was written, because nothing reached `commit`.
    expect(registerDocumentRow).not.toHaveBeenCalled();
  });

  it("reports partially failed extraction in the summary instead of hiding it", async () => {
    // A document survives a few bad chunks (oracle tolerance), but the commit
    // summary must say so: 'thin extraction' and 'impaired extraction' are not
    // the same fact.
    extractGraphFromChunks.mockResolvedValue({
      entities: [ENTITY],
      relationships: [RELATIONSHIP],
      failedChunks: 2,
    });

    const prepared = await dimension().prepare(INPUT);
    const committed = await dimension().compile!(prepared, OBSERVE);

    expect(committed.summary).toContain("2 chunks failed extraction");
    // The entities it DID extract are still written.
    expect(consolidateEntityRows).toHaveBeenCalled();
  });

  it("prefers an explicit database url over the vendored config default", async () => {
    const prepared = await dimension({ databaseUrl: "postgres://explicit" }).prepare(INPUT);
    await dimension({ databaseUrl: "postgres://explicit" }).compile!(prepared, OBSERVE);

    expect(createClient).toHaveBeenCalledWith("postgres://explicit", expect.any(Number));
  });

  /**
   * THE SEPARATION THE COMPILE PHASE INTRODUCED, where the atomic-join rule used to be.
   *
   * This case used to assert that a SCOPED commit joined the coordinator's transaction, because the
   * graph write lived in it. The write moved (`odd/tasks/kg-compile-phase.md` S3.b), so `commit`
   * accepts no scope at all and writes nothing -- and the rule that replaces it is the negative one:
   * a compile inside a caller's transaction is exactly the coupling the phase removed, so the compile
   * opens its own client, its own transaction, and never touches a handle it was not given.
   */
  it("writes nothing at commit, and compiles on a transaction of its own", async () => {
    const prepared = await dimension().prepare(INPUT);
    const coordinatorTx = { name: "coordinator-tx", ...fakeGraphTx() };

    await dimension().commit(prepared);

    // THE INGEST'S HALF: no connection opened, no row written, nothing to undo.
    expect(createClient).not.toHaveBeenCalled();
    expect(registerDocumentRow).not.toHaveBeenCalled();

    await dimension().compile!(prepared, OBSERVE);

    // THE COMPILE'S HALF: its OWN client and transaction, and every write on THAT handle.
    expect(createClient).toHaveBeenCalledWith("postgres://from-config", expect.any(Number));
    expect(registerDocumentRow).toHaveBeenCalledWith(
      GRAPH_TX,
      expect.objectContaining({ stackId: "stack-1", source: INPUT.source }),
    );
    expect(consolidateEntityRows).toHaveBeenCalledWith(
      GRAPH_TX, "stack-1", "row-id-from-postgres", [ENTITY],
    );
    expect(consolidateRelationshipRows).toHaveBeenCalledWith(
      GRAPH_TX, "stack-1", [RELATIONSHIP], expect.any(Map),
    );
    // And the caller's handle was never written through.
    expect(coordinatorTx.execute).not.toHaveBeenCalled();
  });

  it("closes the database client even when the transaction fails", async () => {
    const end = vi.fn().mockResolvedValue(undefined);
    createClient.mockReturnValue({ end });
    createDatabase.mockReturnValue({ transaction: () => Promise.reject(new Error("consolidation failed")) });
    const prepared = await dimension().prepare(INPUT);

    await expect(dimension().compile!(prepared, OBSERVE)).rejects.toThrow("consolidation failed");
    expect(end).toHaveBeenCalled();
  });

  it("writes nothing in dry run but still reports what it would have sent", async () => {
    const prepared = await dimension({ dryRun: true }).prepare(INPUT);
    const committed = await dimension({ dryRun: true }).commit(prepared);

    expect(createClient).not.toHaveBeenCalled();
    // `0 entities` is the honest count: a detect-only run does not extract, so it has
    // no entities to report and says so instead of borrowing the number an extraction
    // would have produced. What it WOULD have sent is the report fragment, which is the
    // whole point of the mode: chunk count, one chat request per chunk, one batched
    // embedding request, and the cap the count was judged against.
    expect(committed.summary).toBe(
      "kg:dry-run(1 chunks, 0 entities, would send 1 chat request, 1 embedding request, " +
        "within the 1000 request cap)",
    );
  });

  it("discards without touching the graph, since prepare writes no rows", async () => {
    const prepared = await dimension().prepare(INPUT);
    await dimension().discard(prepared);

    expect(createClient).not.toHaveBeenCalled();
    expect(consolidateEntityRows).not.toHaveBeenCalled();
  });

  /**
   * THE SEMANTIC ASSESSMENT ON THE JOB SURFACE, which had no caller before it existed.
   *
   * The engine used to run only on the graph's own compile route, so an ingest through the
   * dimensions port judged its change set nowhere. This case states the wiring that closes it: the
   * commit hands the post-commit step the change set it JUST wrote, and the step runs AFTER the
   * transaction committed, with `{ tx: undefined }` — so the billed request can never be inside one.
   * The assessment itself is measured by its own suite, against a real graph and a recorded
   * transport; here the port is injected and the question is only what it receives.
   */
  it("assesses the committed change set after the commit, with no transaction open", async () => {
    // Every transaction this mocked graph database opens, counted while it is open.
    let open = 0;
    createDatabase.mockReturnValue({
      transaction: async (fn: (tx: unknown) => Promise<void>) => {
        open += 1;
        try {
          return await fn(GRAPH_TX);
        } finally {
          open -= 1;
        }
      },
    });
    const { subject, observed } = assessmentSubject(() => open);
    const prepared = await subject.prepare(INPUT);
    const committed = await subject.compile!(prepared, OBSERVE);

    // Nothing runs while the compile's transaction is open: the assessment is a POST-commit step.
    expect(observed).toHaveLength(0);
    expect(committed.afterCommit).toBeDefined();
    const effect = await committed.afterCommit?.({ tx: undefined });

    expect(observed).toHaveLength(1);
    // The change set is the write's OWN report: the folded name→id map it resolved endpoints with,
    // and the count it wrote. Re-reading the graph here would answer "which rows exist now".
    expect(observed[0]?.request).toMatchObject({
      stackId: "stack-1",
      documentId: "row-id-from-postgres",
      change: { entityIds: new Map([["Alpha", "id-alpha"]]), writtenRelationships: 1 },
      databaseUrl: "postgres://from-config",
    });
    // NO TRANSACTION OPEN while the assessment runs: the commit's transaction is closed by now.
    expect(observed[0]?.transactionsOpen).toBe(0);
    // And what the coordinator collects: the findings and the block that answers the grave one.
    expect(effect).toEqual({ contradictions: ASSESSED });
  });

  it("reports NO contradictions member when the assessment measured nothing", async () => {
    const subject = createKgDimension({
      stackId: "stack-1",
      stackName: "Stack One",
      loadOntology: async () => undefined,
      readExtractedChunkHashes: async () => new Set<string>(),
      describeEmbeddingBackend: () => undefined,
      // A FACTORY that answers a step reporting NOT MEASURED.
      assessAfterCommit: () => async () => undefined,
    });
    const prepared = await subject.prepare(INPUT);
    const committed = await subject.commit(prepared);

    // `undefined` is NOT MEASURED. An empty `{ findings: [] }` would claim the graph was judged and
    // found consistent, which nothing observed.
    expect(await committed.afterCommit?.({ tx: undefined })).toBeUndefined();
  });
});
