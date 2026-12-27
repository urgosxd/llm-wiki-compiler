/**
 * @file test/dimensions/kg-runtime-e2e.test.ts
 * @description The `kg` dimension's REAL path, end to end: one ingest attempt,
 * from raw text to rows Postgres can be asked about.
 *
 * ## Why this file exists
 *
 * Both defects it guards were found by measuring the dimension by hand, never by
 * the suite:
 *
 *   - a provider outage was swallowed into a successful commit with an empty
 *     graph, and
 *   - passage retrieval answered `ok: true` with `chunks: []` forever, because no
 *     KG reader served `document_chunks` (this path did not persist them at the time;
 *     it does now — Option B — and the reader still serves no passages).
 *
 * `kg-dimension.test.ts` could not catch either: it replaces the whole vendored
 * core with mocks, so it proves the adapter calls functions and nothing about
 * what those calls do. A mocked `extractGraphFromChunks` never fails, and a
 * mocked `consolidateEntityRows` never violates a foreign key. So this suite
 * imports the dimension UNMOCKED and the core UNMOCKED, and asserts on rows.
 *
 * ## Where exactly the "end" is, and why
 *
 * The only thing stubbed is the NETWORK BOUNDARY: `fetch` is replaced by the
 * vendored package's own harness, which speaks the real wire format
 * (`/embeddings`, `/chat/completions` returning a tool call). Everything from
 * that boundary inward is shipped code: the real chunker, prompt builder, tool
 * schema, triplet parser, ontology admission, consolidation SQL, and the real
 * foreign keys and unique constraints.
 *
 * Stubbing the harness's MODULES instead would reproduce the mock suite and prove
 * nothing new. Stubbing nothing would spend provider money and make the suite
 * depend on an account. The network edge is the only cut that leaves the defect
 * surface under test — and the outage case is exactly why: a 500 from the fake
 * reaches the dimension through the same code path a real one would.
 *
 * ## Why it lives under `kg-runtime-*`
 *
 * That is this role's namespace for suites that run REAL runtime behaviour
 * against a real database, beside `kg-runtime-rls-trap` and
 * `kg-runtime-savepoint-binding`. Scope ownership and semantics agree here.
 */

import { afterAll, describe, expect, it } from "vitest";

// FIRST import, and it must stay first: the vendored `config` reads `process.env`
// once at import time, so this module's side effect has to run before anything
// below reaches the provider layer. Measured, not assumed.
import "./kg-runtime-provider-env.js";

// The dimension, the reader and Postgres are imported UNMOCKED, on purpose.
import { createKgDimension } from "../../packages/wiki/src/dimensions/kg/index.js";
import { createKgReader } from "../../packages/wiki/src/dimensions/kg/reader.js";
import { setToolFailure, setToolResponse, toolCalls } from "@repo/kg/core/extraction-harness";
import { createKgPostgresHarness } from "../fixtures/kg-postgres.js";
import { compileWith } from "../fixtures/kg-compile-document.js";
import { testDatabaseUrl } from "../fixtures/test-database.js";

const harness = await createKgPostgresHarness("kg-e2e");
const { db, stackId, reachable } = harness;

/**
 * A SECOND Stack, for the status-line cases at the end of this file.
 *
 * Its own Stack on purpose: those cases ingest refusals into the graph, and the cases above
 * assert this suite's Stack holds exactly three entities and one edge.
 */
const statusHarness = await createKgPostgresHarness("kg-status-line");

afterAll(async () => {
  await harness.cleanup();
  await statusHarness.cleanup();
});

/** A source identity unique to this suite, so assertions cannot collide. */
const SOURCE = `https://e2e.test/${stackId}.md`;

/** One document body, short enough to produce exactly one chunk. */
const BODY = "The gateway routes embedding traffic. Nomic Embed produces vectors for every chunk.";

/** A tool-call payload naming two endpoints and one standalone entity. */
const EXTRACTION = {
  triplets: [
    {
      subject: { name: "Gateway", type: "TECHNOLOGY" },
      relation: { type: "USES" },
      object: { name: "Nomic Embed", type: "TECHNOLOGY" },
    },
  ],
  entities: [{ name: "Rate Limiting", type: "CONCEPT" }],
};

/** One document input, with the body under test. */
function input(source: string, title: string) {
  return { source, title, document: `---\ntitle: ${title}\n---\n`, body: BODY };
}

/** A dimension bound to this suite's Stack, pointing at the test database. */
function dimension() {
  return createKgDimension({ stackId, stackName: "kg-e2e", databaseUrl: testDatabaseUrl() });
}

/** Parallel-safe row counts for one Stack, so an assertion can compare before/after. */
async function rowsWritten(): Promise<{ docs: number; entities: number; edges: number }> {
  const rows = (await db.execute(
    `select
       (select count(*)::int from stack_documents where stack_id = '${stackId}') as docs,
       (select count(*)::int from ontology_entities where stack_id = '${stackId}') as entities,
       (select count(*)::int from ontology_relationships where stack_id = '${stackId}') as edges`,
  )) as { docs: number; entities: number; edges: number }[];
  return rows[0] ?? { docs: 0, entities: 0, edges: 0 };
}

/** The entity names this Stack holds, sorted for a stable comparison. */
async function entityNames(): Promise<string[]> {
  const rows = (await db.execute(
    `select name from ontology_entities where stack_id = '${stackId}' order by name`,
  )) as { name: string }[];
  return rows.map((row) => row.name);
}

describe("the kg dimension end to end", () => {
  it.skipIf(!reachable)("collects the extracted entities into rows and reports the counts", async () => {
    setToolResponse([EXTRACTION]);
    const prepared = await dimension().prepare(input(SOURCE, "E2E"));
    await dimension().commit(prepared);
    // THE GRAPH IS THE COMPILE'S since `odd/tasks/kg-compile-phase.md` S3.b: `commit` reports what
    // it prepared and writes no row, so a case that reads entities must drive the phase that owns
    // them. The summary still describes this document, and now counts the rows that really landed.
    const compiled = await compileWith(dimension(), prepared);

    // Three nodes: both triplet endpoints, plus the standalone entity.
    expect(await entityNames()).toEqual(["Gateway", "Nomic Embed", "Rate Limiting"]);
    expect(compiled.summary).toBe("kg:1 chunks, 3 entities");
    // The edge resolved, which only happens after both endpoints are consolidated.
    expect((await rowsWritten()).edges).toBe(1);
  }, 60_000);

  it.skipIf(!reachable)("is idempotent: a re-ingest of identical bytes adds no rows", async () => {
    const before = await rowsWritten();
    const prepared = await dimension().prepare(input(SOURCE, "E2E"));
    await dimension().commit(prepared);
    await compileWith(dimension(), prepared);

    // `unique_hash_per_stack` collapses the document and consolidation upserts by
    // name, so a replay must not fork a second copy of the graph.
    expect(await rowsWritten()).toEqual(before);
  }, 60_000);

  it.skipIf(!reachable)("refuses a text query instead of answering an empty list", async () => {
    // The capability this dimension lacks must not look like a search that found
    // nothing: that is the defect this pins shut.
    const result = await createKgReader({ stackId, databaseUrl: testDatabaseUrl() }).read({
      text: "how is Gateway connected to Nomic Embed",
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("unavailable");
  }, 60_000);

  it.skipIf(!reachable)("serves the entities and the walk through the reader", async () => {
    const reader = createKgReader({ stackId, databaseUrl: testDatabaseUrl() });

    const listed = await reader.read({ limit: 50 });
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.value.entities.map((entity) => entity.name).sort()).toEqual([
      "Gateway",
      "Nomic Embed",
      "Rate Limiting",
    ]);

    const walked = await reader.read({ name: "Gateway", depth: 2 });
    expect(walked.ok).toBe(true);
    if (!walked.ok) return;
    // This reads the edge THIS suite's ingest wrote, which is the point of
    // asserting here rather than against hand-seeded rows.
    expect(walked.value.relationships).toEqual([
      { from: "Gateway", to: "Nomic Embed", kind: "USES", confidence: expect.any(Number) },
    ]);
  }, 60_000);
});

describe("the kg dimension end to end when the provider is down", () => {
  it.skipIf(!reachable)("fails the run and writes nothing, which is the atomic contract", async () => {
    const before = await rowsWritten();
    const callsBefore = toolCalls();

    setToolFailure();
    await expect(
      dimension().prepare(input(`${SOURCE}?outage`, "Outage")),
    ).rejects.toThrow(/extraction failed for all/);

    // Retried before giving up: one chunk, three attempts.
    expect(toolCalls() - callsBefore).toBe(3);
    // And nothing landed, because `prepare` never returned a handle to commit.
    expect(await rowsWritten()).toEqual(before);
  }, 60_000);
});

describe("the kg dimension end to end keeps Stacks apart", () => {
  it.skipIf(!reachable)("writes into its own Stack and never into another", async () => {
    const other = await createKgPostgresHarness("kg-e2e-other");
    try {
      if (!other.reachable) return;
      const otherDimension = createKgDimension({
        stackId: other.stackId,
        stackName: "kg-e2e-other",
        databaseUrl: testDatabaseUrl(),
      });

      setToolResponse([EXTRACTION]);
      const prepared = await otherDimension.prepare(
        input(`https://e2e.test/other-${other.stackId}.md`, "Other"),
      );
      await otherDimension.commit(prepared);
      await compileWith(otherDimension, prepared);

      const foreign = (await other.db.execute(
        `select name from ontology_entities where stack_id = '${other.stackId}' order by name`,
      )) as { name: string }[];
      // Same body and extraction, so the same names -- in ITS Stack.
      expect(foreign.map((row) => row.name)).toEqual(["Gateway", "Nomic Embed", "Rate Limiting"]);
      // This suite's Stack still holds its own three, not six.
      expect(await entityNames()).toHaveLength(3);
    } finally {
      await other.cleanup();
    }
  }, 90_000);
});

/**
 * Ingests one stubbed extraction into {@link statusHarness} and returns its summary.
 *
 * @param source - A source identity unique to the case.
 * @param payload - The tool-call payload the fake gateway answers with.
 * @returns The commit summary under test.
 */
async function statusSummary(source: string, payload: unknown): Promise<string> {
  setToolResponse([payload]);
  const statusDimension = createKgDimension({
    stackId: statusHarness.stackId,
    stackName: "kg-status-line",
    databaseUrl: testDatabaseUrl(),
    // These cases count the rows an enforcing run STORES as rejected, which is `persist`'s
    // answer. The Stack declares no ontology, so the conditional default would be `strict`
    // and would DROP them; the contract is therefore named explicitly rather than defaulted.
    contract: "persist",
  });
  const prepared = await statusDimension.prepare(input(source, "Status"));
  await statusDimension.commit(prepared);
  const compiled = await compileWith(statusDimension, prepared);
  return compiled.summary;
}

/**
 * How many of that Stack's edges carry one verb and one class.
 *
 * @param type - The folded verb.
 * @param verdict - `accepted` or `rejected`.
 * @returns The row count.
 */
async function storedEdges(type: string, verdict: string): Promise<number> {
  const rows = (await statusHarness.db.execute(
    `select count(*)::int as n from ontology_relationships
     where stack_id = '${statusHarness.stackId}' and type = '${type}' and ontology_verdict = '${verdict}'`,
  )) as { n: number }[];
  return rows[0]?.n ?? 0;
}

/**
 * How many of that Stack's ENTITY rows carry one type and one class.
 *
 * The second table the summary counts, read the same way as {@link storedEdges}: the line
 * names both tables, so both numbers have to be checkable against the graph it describes.
 *
 * @param type - The stored `type` column.
 * @param verdict - `accepted` or `rejected`.
 * @returns The row count.
 */
async function storedEntities(type: string, verdict: string): Promise<number> {
  const rows = (await statusHarness.db.execute(
    `select count(*)::int as n from ontology_entities
     where stack_id = '${statusHarness.stackId}' and type = '${type}' and ontology_verdict = '${verdict}'`,
  )) as { n: number }[];
  return rows[0]?.n ?? 0;
}

/**
 * Two refusals of ONE identity: two triplets, one row.
 *
 * A named function rather than an inline arrow because this file's `max-lines-per-function`
 * allowance is already spent: three 15-line callbacks inside one `describe` would breach the
 * limit for the describe's own callback instead.
 *
 * @returns Nothing; every assertion is in the body.
 */
async function reportsBothNumbersWhenRefusalsCollapse(): Promise<void> {
  // The SAME identity twice: `unique_edge_per_stack` admits one row, and
  // `mergeRelationships` folds the pair before the write ever sees it. The triplet count is
  // 2 because the classifier refused two triplets.
  const refused = {
    subject: { name: "Cache", type: "SYSTEM" },
    relation: { type: "OWNS" },
    object: { name: "Ledger", type: "SYSTEM" },
  };

  const summary = await statusSummary(`https://e2e.test/collapse-${statusHarness.stackId}.md`, {
    triplets: [refused, refused],
  });

  expect(summary).toBe(
    "kg:1 chunks, 2 entities, 2 triplets rejected by ontology, " +
      "1 ontology_relationships row and 0 ontology_entities rows stored as rejected",
  );
  // The line is only worth anything if the row it names EXISTS, and there is exactly ONE:
  // the collapse is what makes 2 and 1 both true at the same time.
  expect(await storedEdges("OWNS", "rejected")).toBe(1);
}

/**
 * One identity refused once and admitted once: the refusal is counted, the row is accepted.
 *
 * @returns Nothing; every assertion is in the body.
 */
async function reportsTheRefusalThatLeftNoRejectedRow(): Promise<void> {
  // Same names, same verb, different subject type: the accepted triplet passes the pair
  // constraint and the other one does not, so accepted-wins stores the ACCEPTED row. Uses a
  // verb the case above does not, so `storedEdges` reads only this case's edges.
  const admitted = {
    subject: { name: "Ada", type: "PERSON" },
    relation: { type: "WORKS_AT" },
    object: { name: "Initech", type: "COMPANY" },
  };
  const refused = {
    subject: { name: "Ada", type: "CONCEPT" },
    relation: { type: "WORKS_AT" },
    object: { name: "Initech", type: "COMPANY" },
  };

  const summary = await statusSummary(`https://e2e.test/wins-${statusHarness.stackId}.md`, {
    // The refused triplet comes FIRST, so a fold-order rule could not fake this.
    triplets: [refused, admitted],
  });

  expect(summary).toBe(
    "kg:1 chunks, 2 entities, 1 triplet rejected by ontology, " +
      "0 ontology_relationships rows and 0 ontology_entities rows stored as rejected",
  );
  expect(await storedEdges("WORKS_AT", "rejected")).toBe(0);
  expect(await storedEdges("WORKS_AT", "accepted")).toBe(1);
}

/**
 * A run with nothing refused renders the head alone, byte for byte as it read before S6.
 *
 * @returns Nothing; every assertion is in the body.
 */
async function keepsACleanSummaryUnchanged(): Promise<void> {
  const summary = await statusSummary(`https://e2e.test/clean-${statusHarness.stackId}.md`, {
    triplets: [
      {
        subject: { name: "Gateway", type: "TECHNOLOGY" },
        relation: { type: "USES" },
        object: { name: "Nomic Embed", type: "TECHNOLOGY" },
      },
    ],
    entities: [{ name: "Rate Limiting", type: "CONCEPT" }],
  });

  expect(summary).toBe("kg:1 chunks, 3 entities");
}

/**
 * One refusal that stored an ENTITY row as well as an edge: two rows, two tables.
 *
 * This is the case S6 was still half-checkable without. A reader who counted rejected rows
 * in `ontology_entities` used to find rows the line never mentioned, because the line's
 * second number counted relationship rows only. Now the same triplet's two rows are both
 * reported, each against the table it lives in.
 *
 * @returns Nothing; every assertion is in the body.
 */
async function reportsTheEntityRowTheSameRefusalStored(): Promise<void> {
  // `ALIEN_CONSTRUCT` is not a type the default ontology declares, so the SUBJECT's type is
  // the only fault: the edge is stored rejected, and so is the endpoint that carries the
  // refused type, while the object endpoint stays accepted. One triplet, two rejected rows,
  // two different tables — which is why the line counts them separately and promises nothing
  // about them matching. The closing fragment is not a second failure: an invented type is
  // also a model-side schema violation, so that note reports it beside the ontology's verdict.
  const summary = await statusSummary(`https://e2e.test/endpoint-${statusHarness.stackId}.md`, {
    triplets: [
      {
        subject: { name: "Zorp", type: "ALIEN_CONSTRUCT" },
        relation: { type: "PART_OF" },
        object: { name: "Beacon", type: "SYSTEM" },
      },
    ],
  });

  expect(summary).toBe(
    "kg:1 chunks, 2 entities, 1 triplet rejected by ontology, " +
      "1 ontology_relationships row and 1 ontology_entities row stored as rejected, " +
      "1 types outside the declared schema",
  );
  // Both numbers are the graph's own: `storedEntities` reads the row the entity write made,
  // not a count derived from the extraction the test handed in.
  expect(await storedEdges("PART_OF", "rejected")).toBe(1);
  expect(await storedEntities("ALIEN_CONSTRUCT", "rejected")).toBe(1);
}

describe("the kg commit summary counts triplets AND the rows they became", () => {
  it.skipIf(!reachable)(
    "reports both numbers when two refusals collapse",
    reportsBothNumbersWhenRefusalsCollapse,
    60_000,
  );
  it.skipIf(!reachable)(
    "reports a refusal that left no rejected row",
    reportsTheRefusalThatLeftNoRejectedRow,
    60_000,
  );
  it.skipIf(!reachable)(
    "keeps a clean summary exactly as it reads today",
    keepsACleanSummaryUnchanged,
    60_000,
  );
  it.skipIf(!reachable)(
    "reports the entity row the same refusal stored",
    reportsTheEntityRowTheSameRefusalStored,
    60_000,
  );
});
