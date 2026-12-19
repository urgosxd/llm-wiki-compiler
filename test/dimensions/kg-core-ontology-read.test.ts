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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

/**
 * The REAL extractor, captured from the barrel inside the factory below.
 *
 * The contract-seam cases drive it instead of the stub, because what proves the
 * `open` path ran is the extractor's own behaviour and not a name that travelled:
 * the same canned model answer is refused under the enforcing path and admitted
 * under `open`.
 */
const realExtractor = vi.hoisted(() => ({
  current: undefined as undefined | ((...args: unknown[]) => Promise<unknown>),
}));

// `readStackOntology` is deliberately the REAL implementation, not a stub: the
// property under test is that a stored declaration is validated and a malformed
// one fails the run, and a stub could only assert that the dimension called
// something. Tests may import packages freely; only `src/` may not.
vi.mock("@repo/kg", async (importOriginal) => {
  const core = await import("@repo/kg/core-index");
  const { prepareCoreExports } = await import("./kg-core-mock.js");
  // The UNMOCKED extractor, for the contract-seam cases below: the barrel this
  // factory replaces is the only door this suite has to it, so the real function is
  // taken from `importOriginal` rather than from the mock being built here.
  const actual = await importOriginal<typeof core>();
  realExtractor.current = actual.extractGraphFromChunks as unknown as typeof realExtractor.current;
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

/** The chat backend a seam case installs, so the real extractor reaches a fetch stub. */
const CHAT_BACKEND = {
  baseURL: "https://wiki-chat.invalid/v1",
  apiKey: "test-key-not-real",
  model: "wiki-chat-model",
};

/** One triplet whose entity type the declaration never named. */
const OUT_OF_ONTOLOGY = {
  subject: { type: "ALIEN_CONSTRUCT", name: "Vex" },
  relation: { type: "SUPPLIES" },
  object: { type: "COMPANY", name: "Nobody" },
};

/** The rows a prepared run carries into its compile — the point the contract is consumed at. */
interface SeamRows {
  readonly entities: readonly { name: string; type: string; ontologyVerdict?: string }[];
  readonly relationships: readonly { type: string; ontologyVerdict?: string }[];
  readonly rejected: readonly unknown[];
}

/** The rows one prepared handle carries, narrowed from the port's opaque handle. */
function rowsOf(prepared: { readonly handle: unknown }): SeamRows {
  return prepared.handle as SeamRows;
}

/** The entity `type` field of the outgoing tool schema, read from a recorded request body. */
function entityTypeFieldOf(body: unknown): Record<string, unknown> {
  interface Schema {
    readonly tools?: readonly {
      readonly function?: {
        readonly parameters?: {
          readonly $defs?: {
            readonly Entity?: { readonly properties?: Record<string, Record<string, unknown>> };
          };
        };
      };
    }[];
  }
  const tools = (body as Schema | undefined)?.tools;
  return tools?.[0]?.function?.parameters?.$defs?.Entity?.properties?.["type"] ?? {};
}

/**
 * Stub the chat endpoint with one canned tool-call answer.
 *
 * The provider is the one seam these cases replace: the real extractor is driven
 * end to end, and a canned answer is the only way to make the model emit a type
 * the declaration never named.
 */
function stubModel(payload: unknown): { readonly bodies: unknown[] } {
  const bodies: unknown[] = [];
  const envelope = {
    choices: [
      {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            { type: "function", function: { name: "KGSchema", arguments: JSON.stringify(payload) } },
          ],
        },
      },
    ],
  };
  vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit): Promise<Response> => {
    bodies.push(JSON.parse(typeof init?.body === "string" ? init.body : "{}"));
    return new Response(JSON.stringify(envelope), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return { bodies };
}

/** Drive the REAL extractor, so the contract's effect is the extractor's own answer. */
function installRealExtractor(): void {
  const real = realExtractor.current;
  if (real === undefined) throw new Error("the barrel mock captured no real extractor");
  extractGraphFromChunks.mockImplementation(real);
}

/** A dimension bound to a declared Stack, driving the real extractor under `contract`. */
function seamDimension(contract?: "open" | "strict" | "persist") {
  return createKgDimension({
    stackId: "s",
    stackName: "demo",
    ontology: ONTOLOGY,
    readExtractedChunkHashes: async () => new Set<string>(),
    describeEmbeddingBackend: () => undefined,
    describeChatBackend: () => CHAT_BACKEND,
    ...(contract === undefined ? {} : { contract }),
  });
}

/** Case (a): absent stays byte-identical to today — three arguments, enforcing path. */
async function absentContractKeepsToday(): Promise<void> {
  const { bodies } = stubModel({ triplets: [OUT_OF_ONTOLOGY] });

  const rows = rowsOf(await seamDimension().prepare({ ...INPUT, document: INPUT.body }));

  // Call arity is observable to spies: absent stays byte-identical to today, which
  // is the enforcing path keeping the rows it refused, each with its class.
  expect(extractGraphFromChunks.mock.calls[0]).toHaveLength(3);
  expect(bodies).toHaveLength(1);
  expect(entityTypeFieldOf(bodies[0])["enum"]).toContain("COMPANY");
  expect(rows.entities).toEqual([
    expect.objectContaining({ name: "Vex", type: "ALIEN_CONSTRUCT", ontologyVerdict: "rejected" }),
    expect.objectContaining({ name: "Nobody", type: "COMPANY", ontologyVerdict: "accepted" }),
  ]);
  expect(rows.relationships).toEqual([
    expect.objectContaining({ type: "SUPPLIES", ontologyVerdict: "rejected" }),
  ]);
  expect(rows.rejected).toHaveLength(1);
}

/** Case (b): `strict` removes the refused rows at the seam before anything is written. */
async function strictRemovesRefusedRows(): Promise<void> {
  stubModel({ triplets: [OUT_OF_ONTOLOGY] });

  const rows = rowsOf(await seamDimension("strict").prepare({ ...INPUT, document: INPUT.body }));

  expect(extractGraphFromChunks.mock.calls[0]).toHaveLength(4);
  expect(extractGraphFromChunks.mock.calls[0]?.[3]).toEqual({ contract: "strict" });
  // The refused endpoint and its edge are gone from the rows this run carries into
  // the write, while the audit still counts what the ontology turned away.
  expect(rows.entities.map((entity) => entity.name)).toEqual(["Nobody"]);
  expect(rows.relationships).toEqual([]);
  expect(rows.rejected).toHaveLength(1);
}

/** Case (c): `open` really reaches the extractor's open path — no imposed ontology. */
async function openTakesTheOpenPath(): Promise<void> {
  const { bodies } = stubModel({ triplets: [OUT_OF_ONTOLOGY] });

  const rows = rowsOf(await seamDimension("open").prepare({ ...INPUT, document: INPUT.body }));

  // The catalog oriented the model instead of admitting: the entity type field
  // carries no `enum` to fall outside of, and the out-of-catalog type reaches the
  // graph as an admitted row with the wording the model proposed.
  expect(entityTypeFieldOf(bodies[0])["enum"]).toBeUndefined();
  expect(rows.entities.map((entity) => [entity.name, entity.type])).toEqual([
    ["Vex", "ALIEN_CONSTRUCT"],
    ["Nobody", "COMPANY"],
  ]);
  expect(rows.entities.every((entity) => entity.ontologyVerdict === "accepted")).toBe(true);
  expect(rows.rejected).toEqual([]);
}

describe("kg dimension ontology contract seam", () => {
  beforeEach(() => {
    stubCore();
    installRealExtractor();
    vi.stubEnv("EXTRACTION_PROVIDER", undefined);
    vi.stubEnv("EXTRACTION_MODEL", "");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("keeps the three-argument call and today's rows when no contract is named", absentContractKeepsToday);
  it("removes the rows the ontology refused when the contract is strict", strictRemovesRefusedRows);
  it("takes the open path — no imposed ontology — when the contract is open", openTakesTheOpenPath);
});
