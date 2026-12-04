/**
 * @file test/dimensions/kg-core-ontology-read.test.ts
 * @description The kg dimension loads a Stack's stored ontology before extracting.
 *
 * WHY THIS FILE EXISTS. Slice 2 shipped a reader and a writer with nothing in
 * between: the column could be populated by `POST /stacks` and read by the HTTP
 * ingest route, but the dimension path — the one the compiler actually runs —
 * never looked at it. A Stack configured through the API was therefore unenforced
 * whenever the document arrived through the dimension.
 *
 * The four behaviours that decide whether closing that gap is safe:
 *
 *   - no declaration means the oracle's two-argument call, so an unconfigured
 *     Stack behaves exactly as it did before this feature existed;
 *   - a stored declaration is loaded and passed, changing what gets extracted;
 *   - an explicit option still wins, because that is how a caller overrides the
 *     database without editing it;
 *   - a malformed declaration fails the run instead of quietly falling back to
 *     permissive extraction. Partial enforcement is worse than none: an operator
 *     who declared a schema and got default behaviour without being told would
 *     believe the graph is constrained when it is not.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const chunkAndEmbed = vi.fn();
const extractGraphFromChunks = vi.fn();
const createClient = vi.fn(() => ({ end: vi.fn() }));
const createDatabase = vi.fn(() => ({
  transaction: async (run: (tx: unknown) => Promise<void>) => run({}),
}));

/**
 * The stub a case installs for the barrel's stored-ontology read.
 *
 * The dimension reaches that read through `@repo/kg`, so the seam belongs in the
 * barrel factory below and not in a `vi.doMock` on the module behind it: a
 * module-level stub there is invisible from inside a hoisted factory, and the
 * real read would reach Postgres instead. Held mutably and consulted per CALL,
 * because a factory-time read would freeze the first case's stub into every
 * case after it.
 */
const storedOntologyStub = vi.hoisted(() => ({
  current: undefined as
    | undefined
    | ((stackId: string, databaseUrl?: string) => Promise<unknown>),
}));

// `readStackOntology` is deliberately the REAL implementation, not a stub: the
// property under test is that a stored declaration is validated and a malformed
// one fails the run, and a stub could only assert that the dimension called
// something. Tests may import packages freely; only `src/` may not.
vi.mock("@repo/kg", async () => {
  const core = await import("@repo/kg/core-index");
  const { prepareCoreExports } = await import("./kg-core-mock.js");
  return {
    chunkAndEmbed,
    extractGraphFromChunks,
    registerDocumentRow: vi.fn(),
    consolidateEntityRows: vi.fn(),
    consolidateRelationshipRows: vi.fn(),
    forgetDocumentRows: vi.fn(),
    createClient,
    createDatabase,
    OntologyError: core.OntologyError,
    ...prepareCoreExports(core, "postgres://invalid/none"),
    // The default source `resolveOntology` falls back to. Wrapped rather than
    // spread through: a case stubs it by setting the holder, and this reads the
    // holder when the dimension CALLS the read.
    loadStoredOntology: (stackId: string, databaseUrl?: string) =>
      storedOntologyStub.current
        ? storedOntologyStub.current(stackId, databaseUrl)
        : core.loadStoredOntology(stackId, databaseUrl),
  };
});

const { createKgDimension } = await import("../../packages/wiki/src/dimensions/kg/index.js");
const { OntologyError } = await import(
  "@repo/kg/core/ontology"
);

/** The declaration a configured Stack carries. */
const DECLARATION = {
  entityTypes: ["COMPANY"],
  relationshipTypes: ["SUPPLIES"],
  subtypes: [],
};

/** A validated ontology, in the shape `readStackOntology` returns. */
const ONTOLOGY = {
  ...DECLARATION,
  parentsOf: new Map(),
  constraintsOf: new Map(),
  acyclicRelationshipTypes: [],
  requirements: [],
};

const INPUT = { source: "src/a.md", title: "A", body: "body" };

/** One chunk and a clean extraction, so only the ontology wiring varies. */
function stubCore(): void {
  chunkAndEmbed.mockResolvedValue([{ documentId: "d", stackId: "s", chunkIndex: 0, content: "b" }]);
  extractGraphFromChunks.mockResolvedValue({
    entities: [],
    relationships: [],
    model: "m",
    pipeline: "p",
  });
}

/**
 * Build a dimension whose stored-ontology read is stubbed.
 *
 * Deliberately NOT in detect-only mode. Every case below asserts what reaches
 * `extractGraphFromChunks`, and a detect-only run now reaches it with no extraction at
 * all — so `dryRun: true` here would make those assertions vacuous rather than cheap.
 * The real path costs nothing either: the vendored core is replaced wholesale, so both
 * `chunkAndEmbed` and `extractGraphFromChunks` are stubs, and this suite never calls
 * `commit`, so no database is touched.
 */
function build(loadOntology: () => Promise<unknown>) {
  return createKgDimension({
    stackId: "s",
    stackName: "demo",
    loadOntology,
    // Injected for the same reason as `loadOntology`: the default ledger reader opens
    // the graph database, and this suite never calls `commit`, so nothing here needs one.
    readExtractedChunkHashes: async () => new Set<string>(),
    // This suite replaces the provider layer, so it reports no embedding
    // backend: the default resolver would consult the machine's own provider
    // environment, which has nothing to do with what is under test here.
    describeEmbeddingBackend: () => undefined,
  });
}

beforeEach(() => {
  // The model door `prepare` opens with the credential one: a model the
  // operator named, so this suite measures the ontology wiring.
  vi.stubEnv("LLMWIKI_EMBEDDING_MODEL", "test-model-not-real");
  // Reset call history only. `clearAllMocks` would also drop the `createDatabase`
  // and `createClient` implementations this suite installs at module scope, and a
  // suite whose assertions read call history must not inherit the previous test's.
  chunkAndEmbed.mockReset();
  extractGraphFromChunks.mockReset();
  createClient.mockReset();
  createClient.mockReturnValue({ end: vi.fn() });
  createDatabase.mockReset();
  createDatabase.mockReturnValue({
    transaction: async (run: (tx: unknown) => Promise<void>) => run({}),
  });
  // No case may inherit another's stored-ontology stub.
  storedOntologyStub.current = undefined;
  stubCore();
});

describe("kg dimension ontology wiring", () => {
  it("enforces the default ontology when the Stack has no declaration", async () => {
    // An undeclared Stack used to reach extraction with two arguments and no
    // constraint at all. It now receives the documented default, which is the
    // whole point of having one: the vocabulary is never absent, only unenforced.
    await build(async () => undefined).prepare(INPUT);

    expect(extractGraphFromChunks).toHaveBeenCalledWith(
      expect.anything(),
      "demo",
      expect.objectContaining({ entityTypes: expect.arrayContaining(["COMPANY"]) }),
    );
  });

  it("passes the Stack's stored declaration as the third argument, floor included", async () => {
    await build(async () => ONTOLOGY).prepare(INPUT);

    expect(extractGraphFromChunks).toHaveBeenCalledWith(
      expect.anything(),
      "demo",
      expect.objectContaining({
        entityTypes: expect.arrayContaining(["COMPANY", "CODE", "DIAGRAM"]),
        relationshipTypes: ["SUPPLIES"],
      }),
    );
  });

  it("reads the declaration for the dimension's own Stack", async () => {
    const loadOntology = vi.fn(async () => undefined);

    await createKgDimension({
      stackId: "stack-under-test",
      stackName: "demo",
      dryRun: true,
      loadOntology,
      describeEmbeddingBackend: () => undefined,
    }).prepare(INPUT);

    expect(loadOntology).toHaveBeenCalledWith("stack-under-test", undefined);
  });

  it("fails the run rather than silently falling back when the declaration is malformed", async () => {
    // A real malformed document, so the failure comes from the actual validator
    // and not from a stub that was told to throw.
    const dimension = build(async () => ({ entityTypes: [], relationshipTypes: [] }));

    await expect(dimension.prepare(INPUT)).rejects.toThrow(OntologyError);
    expect(extractGraphFromChunks).not.toHaveBeenCalled();
  });

  it("fails before spending an embedding call when the declaration is malformed", async () => {
    const dimension = build(async () => ({ entityTypes: [], relationshipTypes: [] }));

    await expect(dimension.prepare(INPUT)).rejects.toThrow(OntologyError);
    expect(chunkAndEmbed).not.toHaveBeenCalled();
  });

  it("prefers an explicitly supplied ontology over the stored one", async () => {
    const loadOntology = vi.fn(async () => undefined);
    const explicit = {
      ...DECLARATION,
      parentsOf: new Map(),
      constraintsOf: new Map(),
      acyclicRelationshipTypes: [],
      requirements: [],
    };

    await createKgDimension({
      stackId: "s",
      stackName: "demo",
      ontology: explicit,
      loadOntology,
      readExtractedChunkHashes: async () => new Set<string>(),
      describeEmbeddingBackend: () => undefined,
    }).prepare(INPUT);

    expect(loadOntology).not.toHaveBeenCalled();
    // The override wins as the SOURCE, but it is a Stack too: the floor is merged
    // into it, so an override that omits `CODE`/`DIAGRAM` cannot reject block entities.
    expect(extractGraphFromChunks).toHaveBeenCalledWith(
      expect.anything(),
      "demo",
      expect.objectContaining({
        entityTypes: expect.arrayContaining(["COMPANY", "CODE", "DIAGRAM"]),
      }),
    );
  });
});

describe("kg dimension default ontology source", () => {
  it("reads the Stack's declaration without any caller wiring it", async () => {
    // The guarantee this feature exists for: a Stack configured through
    // `POST /stacks` is enforced by the compiler, with no caller having to know
    // the ontology column exists. The read is stubbed to a real declaration so
    // this asserts the DEFAULT source is reachable, not that wiring happens to
    // be present at one call site.
    const loadStoredOntology = vi.fn(async () => DECLARATION);
    // Installed on the BARREL seam the dimension actually reads through, and
    // read per call, so no second module graph is needed.
    storedOntologyStub.current = loadStoredOntology;
    stubCore();

    // Real path on purpose: this asserts what extraction RECEIVES, and a detect-only
    // run no longer extracts. The core is stubbed, so the assertion still costs nothing.
    // The ledger reader is stubbed, but only the READ is: the default ontology source
    // below is still the one nobody wired, which is what this case proves.
    await createKgDimension({
      stackId: "s",
      stackName: "demo",
      readExtractedChunkHashes: async () => new Set<string>(),
    }).prepare(INPUT);

    expect(loadStoredOntology).toHaveBeenCalledWith("s", undefined);
    expect(extractGraphFromChunks).toHaveBeenCalledWith(
      expect.anything(),
      "demo",
      expect.objectContaining({ entityTypes: expect.arrayContaining(["COMPANY"]) }),
    );
  });
});
