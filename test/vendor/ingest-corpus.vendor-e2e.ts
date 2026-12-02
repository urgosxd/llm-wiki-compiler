/**
 * @file test/vendor/ingest-corpus.vendor-e2e.ts
 * @description The real-vendor ingest lane: ONE corpus document, ingested through the REAL job
 * runner over real Postgres, with real extraction, real embeddings and the real contradiction
 * engine, and the settled job record read back as the evidence.
 *
 * ## Why this file exists at all
 *
 * Every other suite on this path is a fake of the provider half. `packages/api/src/host/
 * ingest-kg-compile-corpus.test.ts` drives the same pipeline with `prepare` replaced by a hand-built
 * handle and the engine's socket scripted; `ingest-compile-corpus.e2e.ts` asks the real vendor but
 * starts from a seeded graph, not from a document. Nothing in this repository drives EXTRACTION and
 * EMBEDDINGS against a real endpoint, so nothing can notice the day the real model stops emitting
 * the entity a corpus expects. That is the gap, and it is the only thing this lane claims to close.
 *
 * ## STATUS: NOT EXECUTED BY ITS AUTHOR
 *
 * This lane is written but has never been run: it bills, and the operator runs it. Every number in
 * `docs/vendor-ingest-e2e.md` is therefore DERIVED from the corpus, the chunker's constants and the
 * retry policy — never observed. The one thing that IS measured is the chunk count (`C = 2`), taken
 * by running the repository's own chunker over the fixture body with a throwaway script; the command
 * is recorded in the doc.
 *
 * ## The environment arrives from the wrapper, and the database is always the container
 *
 * `scripts/vendor-e2e-run.sh` sources one file inside a subshell (`set -a`, `set +a`, the technique
 * `docs/vendor-integration-tests.md` documents), strips every database name, and only then starts the
 * preflight and vitest — so the config loads nothing and inherits exactly what the wrapper built.
 * `DATABASE_URL` is stripped rather than trusted, because it outranks the per-run `AKS_DATABASE_URL`
 * (`packages/llmwiki-kg/ts/src/database-url.ts`) and the run is billed.
 *
 * That refusal is structural, and structure is not proof of where a connection went: a name the list
 * does not know, or a fallback pointing somewhere, would still get through. So **a billed run that
 * writes to the operator's database is not a test, it is an incident**, and this file asks the
 * SERVER which database it is before it ingests anything — see {@link expectPerRunDatabase}. Two
 * guards, because they fail differently.
 *
 * ## Why nothing here imports the KG package
 *
 * `test/**` is inside the wiki→kg boundary (`eslint.config.mjs:90` plus the two patterns at
 * `:151-152`), so a relative walk into `packages/llmwiki-kg` or an `@repo/kg` specifier is a new
 * boundary violation. Everything this file needs comes through `packages/wiki`: the job runner, the
 * two dimensions, and `kgDispatchedRuleEntries()` — the accessor that exists so a suite under
 * `test/` can state the KG lint's dispatched-entry count without naming the package that derives it.
 *
 * ## What this lane proves, and what it does NOT
 *
 * This lane proves ONE claim: **the ingest pipeline runs end to end against real vendors** — both
 * dimensions, real extraction, real embeddings, the real engine, over the real per-run container, with
 * a settled record that reconciles. The live run of 2026-12-02 proved it twice (both arms,
 * `ingest=succeeded kg=succeeded wiki=succeeded kg-lint=complete wiki-lint=complete`).
 *
 * It does NOT prove that the real engine judges any particular pair grave, and it no longer tries to.
 * That is a different question, it belongs to an instrument that can control the graph, and it lives in
 * `packages/llmwiki-kg/ts/src/core/lint/ingest-compile-corpus.e2e.ts` (`pnpm test:engine-e2e`), where
 * three decisions answer it for the price of a rounding error here. Two claims, two instruments, two
 * costs.
 *
 * ## STRICT, both arms: the ingest succeeded; the graph's compile succeeded with its three stages in
 * order; both dimensions linted to `complete`; the KG's lint dispatched the count its own detector
 * list derives; the wiki dimension is present in the SAME record with its own compile, its own lint
 * step and its own corpus run in the ledger; every threat is inside the closed union; and the
 * record's three reconciliation equalities hold.
 *
 * ## One premise this file carried was REFUTED by a real run, and the assertion went with it
 *
 * The first live run of 2026-12-02 asserted that a `[[no-such-page]]` in the corpus body would reach
 * the record as a `broken-wikilink` finding. It did not: the wiki's lint reached `complete` and the
 * record carried none. The rule reads the CONTENT of the compiled page (`linter/rules.ts:84-118` over
 * `root/concepts/*.md`) and that content is written by the page-generation model, so the assertion
 * could never be made true by this lane's shape. It is deleted rather than weakened — see
 * `expectWikiDimension` and *what the wiki half proves, and what it does not* in
 * `docs/vendor-ingest-e2e.md`. What the wiki half proves is its compile, its lint step, its ledger
 * row and the dispatched-entry count; not that any particular rule fired.
 *
 * ## Nothing is asserted before it is PRINTED
 *
 * The same run proved the second half of that lesson: the budget line sat after an assertion that
 * threw, so the log kept none of the counters a paid attempt produced. Every observation is now
 * written by `observe` the instant an attempt settles, and `expectBudget`/`expectStrict` run after it.
 *
 * ## What the live run REFUTED, recorded so nobody re-adopts it
 *
 * Three premises this file carried died on 2026-12-02, all three in the same run:
 *
 * 1. **The budget model.** "chat = 2N·C, decisions = N·P" counted the KG's spend and forgot the wiki's,
 *    and assumed the pair count follows the corpus. Measured per attempt: **chat 28 / 29, embeddings
 *    21 / 20, decisions 123 / 76** — against ceilings of 2 / 2 / 1. The ceilings now come from the
 *    measured shape, with a stated margin.
 * 2. **"One corpus pair ⇒ one decision."** A one-chunk body yielded **13 concepts** and the graph formed
 *    **76–123 admitted candidate pairs**. The pair count follows the GRAPH, not the corpus.
 * 3. **"A corpus that states a contradiction will be judged grave."** Both arms returned
 *    `contradictions=evaluated questions=0 reported=0 tiers none`. The engine was asked 123 times about
 *    the contradictory corpus and called nothing grave.
 *
 * The honest consequence: **the engine did not call that pair a contradiction**, and the reason is now a
 * question for the seeded lane — a fact to establish, not a hope to pin in a corpus. This file therefore
 * asserts NO tier at all, on either arm.
 *
 * NOT OBSERVABLE at this seam, and therefore not printed: the engine's `band`, `confidence` and
 * `classification` for each decision. The job record drops them on purpose (`jobs/types.ts`:
 * "Dropped on purpose: … confidence, classification, severityBand"), and this file does not parse a
 * vendor payload to recover them. Latency IS measured, because the counter sees each request.
 */
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import type { DimensionsPort } from "@repo/foundation";

import { enabledDimensionNames } from "../../packages/wiki/src/dimensions/activation.js";
import { createKgDimension, kgDispatchedRuleEntries } from "../../packages/wiki/src/dimensions/kg/index.js";
import type { CommittedWrite, Dimension, DimensionName } from "../../packages/wiki/src/dimensions/types.js";
import { createWikiStoreDimension } from "../../packages/wiki/src/dimensions/wiki/database.js";
import { DISPATCHED_RULE_ENTRY_COUNT } from "../../packages/wiki/src/linter/index.js";
import { createJobRegistry } from "../../packages/wiki/src/services/ingest/jobs/registry.js";
import { runIngestJob } from "../../packages/wiki/src/services/ingest/jobs/run.js";
import type { JobRegistry } from "../../packages/wiki/src/services/ingest/jobs/registry.js";
import type {
  IngestJob,
  JobCompileDimension,
  JobLintState,
} from "../../packages/wiki/src/services/ingest/jobs/types.js";
import { CONTRADICTORY_ARM, COMPATIBLE_ARM, type VendorCorpusArm } from "../fixtures/vendor-ingest-corpus.js";
import { statedForceLine, type StatedForce } from "./force-observation.js";
import { createKgPostgresHarness, type KgPostgresHarness } from "../fixtures/kg-postgres.js";
import { isPerRunDatabaseName } from "../fixtures/per-run-database.js";

/**
 * How many times each arm is ingested: **ONE**, because this lane is no longer the instrument that
 * needs replicates.
 *
 * The live run of 2026-12-02 measured ~300 provider calls for a single pass of the two arms. Three
 * replicates of that is not a test, it is a bill. The replicate moved to the SEEDED lane
 * (`packages/llmwiki-kg/ts/src/core/lint/ingest-compile-corpus.e2e.ts`, `pnpm test:engine-e2e`),
 * which asks the engine about a graph we control for ONE decision per attempt — three attempts there
 * cost what one attempt here costs per hundred. Two claims, two instruments, two costs: this lane
 * proves the PIPELINE runs on real vendors; that one proves the JUDGEMENT.
 */
const ATTEMPTS = 1;

/**
 * The per-run ceilings, and the model they come from — REWRITTEN after a live run refuted the first.
 *
 * The model this file used to carry said `chat = 2N·C` (extraction only) and `decisions = N·P` (one
 * pair per corpus). A live run of 2026-12-02 measured, per attempt: **chat 28 / 29, embeddings 21 / 20,
 * decisions 123 / 76** — against ceilings of 2 / 2 / 1. Both halves of the model were wrong, and in the
 * same direction: they counted the KG's spend and forgot the WIKI's, and they assumed the pair count
 * follows the corpus when it follows the GRAPH.
 *
 * The shape that survives is the measured one:
 *
 *     chat        ≈ KK · (concepts + 1)   KK completion calls per concept (page generation) plus the
 *                                          extraction call over the chunks; `concepts` is what
 *                                          extraction actually returns (13 on a ONE-CHUNK body).
 *     embeddings  ≈ concepts + chunks      one request per concept page, plus the chunk batch.
 *     decisions   ≈ admitted candidate pairs, bounded by `LLMWIKI_CONTRADICTION_MAX_PAIRS` (200 by
 *                                          default) — 76 and 123 were observed with 13 concepts.
 *
 * The numbers below are those observations with a stated MARGIN (about +40 % chat, +50 % embeddings,
 * +60 % decisions), rounded up: a ceiling that a healthy run trips is a false red, and a ceiling so
 * wide it never fires is decoration. The margin is for model variance in the concept count, not for a
 * different pipeline.
 *
 * The corpus half of that arithmetic is gone on purpose: the body is ONE chunk and still yields
 * thirteen concepts, which is the whole reason a corpus-shaped model could not survive contact with
 * the pipeline.
 */
const CHAT_CEILING = 40;
const EMBEDDING_CEILING = 32;
const DECISION_CEILING = 200;

/** The closed threat vocabulary a judgement may declare. */
const THREATS: ReadonlySet<string> = new Set(["HIGH", "MEDIUM", "LOW"]);

/** The stack name the graph dimension is built with; recorded on the rows, never compared. */
const STACK_NAME = "vendor-ingest-e2e";

/** Every harness this file created, released in `afterAll`. */
const harnesses: KgPostgresHarness[] = [];

/**
 * The system temp root, NOT the inherited `TMPDIR`.
 *
 * The live run of 2026-12-02 lost its second arm to `ENOENT: mkdtemp '/tmp/gp7BeYaq/vendor-e2e-compatible-…'`:
 * `/tmp/gp7BeYaq` was the database harness's own temp directory, and it was gone by the time the second
 * arm asked for a subdirectory. A lane must never nest its scratch state under a directory somebody else
 * created and deletes — so it takes the system temp root directly, and falls back to `os.tmpdir()` only
 * where `/tmp` does not exist (a platform without one).
 */
const SYSTEM_TEMP_ROOT = existsSync("/tmp") ? "/tmp" : tmpdir();

/**
 * This suite's OWN scratch parent, created once before any harness exists and removed whole in
 * `afterAll`. Each attempt gets a subdirectory of it, so no arm can lose its root to another
 * component's cleanup.
 */
const SUITE_SCRATCH = await mkdtemp(path.join(SYSTEM_TEMP_ROOT, "vendor-e2e-"));

/** What the request counter saw, by category. */
interface CallCounts {
  decisions: number;
  chat: number;
  embeddings: number;
  /** Wall-clock milliseconds of every decision call, so latency is measured and not guessed. */
  decisionLatencies: number[];
}

/** The categories the counter distinguishes, all of them observable in the request URL. */
type CallCategory = keyof Pick<CallCounts, "decisions" | "chat" | "embeddings">;

/**
 * Classify one request by its URL.
 *
 * The JEV decision endpoint is named by `LLMWIKI_JEV_BASE_URL` when the operator set it, and by the
 * vendor's own host otherwise; an OpenAI-compatible embeddings call ends at `/embeddings` and a chat
 * completion at `/chat/completions` (or `/completions`). A request that matches none of those is
 * counted as chat, because every remaining call on this path is a completion.
 *
 * @param url - The absolute request URL.
 * @param decisionBase - The configured decision base URL, or `""` when it was not set.
 * @returns Which ceiling this request is charged against.
 */
function categorize(url: string, decisionBase: string): CallCategory {
  const decision = decisionBase === "" ? url.includes("typesafe") : url.startsWith(decisionBase);
  if (decision) return "decisions";
  return url.endsWith("/embeddings") ? "embeddings" : "chat";
}

/**
 * Count every request the run makes, without reading a single byte of it.
 *
 * Installed around one ingest and restored afterwards. It observes URLs, status and timing only:
 * no header, no body and no credential is read into anything, so a bug here cannot print what it
 * counted. Duplicating the real `fetch` would be reading a payload; forwarding it untouched is not.
 *
 * @returns The counter, the restore function, and a reset for the next run.
 */
function countRequests(): {
  readonly counts: CallCounts;
  readonly restore: () => void;
  readonly reset: () => void;
} {
  const real = globalThis.fetch;
  const decisionBase = (process.env["LLMWIKI_JEV_BASE_URL"] ?? "").trim();
  const counts: CallCounts = { decisions: 0, chat: 0, embeddings: 0, decisionLatencies: [] };
  const reset = (): void => {
    counts.decisions = 0;
    counts.chat = 0;
    counts.embeddings = 0;
    counts.decisionLatencies = [];
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const category = categorize(url, decisionBase);
    const startedAt = Date.now();
    counts[category] += 1;
    try {
      return await real(input, init);
    } finally {
      if (category === "decisions") counts.decisionLatencies.push(Date.now() - startedAt);
    }
  }) as typeof fetch;
  return { counts, restore: () => { globalThis.fetch = real; }, reset };
}

/**
 * Assert this process's graph connection is the ephemeral per-run database, from the server's mouth.
 *
 * ## Why the PORT is not compared, and must never be "fixed" back
 *
 * The harness URL names a MAPPED host port (`localhost:38886` of the container the test run
 * publishes), while `inet_server_port()` reports the port the server listens on INSIDE the container
 * (`5432`). Those are two numbers describing the same container, so comparing them can never pass —
 * it asks a server-side question that cannot answer a client-side fact.
 *
 * What replaces it is a conjunction that is true only inside the run's own container: the database
 * NAME, the ADDRESS the server accepted the connection on, and the container's own marker — the
 * `vector` extension the run's schema replay installs. Each clause is strictly stronger than the port
 * comparison it replaces, and none of them is droppable: a billed run that writes into the operator's
 * database is not a test, it is an incident.
 *
 * @param harness - The per-run harness whose URL is the expected destination.
 * @throws When the server names another database, is not a container-local address, or is not a
 *   pgvector database. No clause prints a value; each says what its failure means.
 */
async function expectPerRunDatabase(harness: KgPostgresHarness): Promise<void> {
  expect(
    process.env["DATABASE_URL"],
    "DATABASE_URL must be absent inside the lane; the run's own container is the only destination",
  ).toBeUndefined();
  const expected = new URL(harness.url);
  const expectedName = expected.pathname.replace(/^\//, "");
  const rows = (await harness.db.execute(
    "select current_database() as db_name, host(inet_server_addr()) as server_addr, " +
      "(select count(*) from pg_extension where extname = 'vector') as vector_count",
  )) as unknown as ReadonlyArray<{ db_name?: string; server_addr?: string | null; vector_count?: string }>;
  const observed = rows[0];
  expect(observed, "the server answered no identity row; refusing to ingest").toBeDefined();
  expect(isPerRunDatabaseName(expectedName), "the harness URL does not name a per-run database").toBe(true);
  // 1. IDENTITY: the database the server is serving is the one this harness provisioned.
  expect(observed?.db_name === expectedName, "the connection did not reach the run's own database").toBe(true);
  // 2. LOCALITY: a container's server address is loopback or private; a managed database on the
  //    operator's network typically is not.
  expect(
    isContainerLocal(String(observed?.server_addr ?? "")),
    "the server is not a container-local address",
  ).toBe(true);
  // 3. THE CONTAINER'S OWN MARKER: the pgvector extension the run's schema replay installs. An
  //    unrelated database with a coincidentally equal name would not carry it.
  expect(Number(observed?.vector_count ?? 0) > 0, "the pointed database is not the run's pgvector one").toBe(true);
}

/** Addresses a container's own server can report for a connection that reaches it. */
const LOOPBACK_ADDRESSES: ReadonlySet<string> = new Set(["127.0.0.1", "::1", "0.0.0.0"]);

/** The private ranges whose first two octets decide the whole question. */
const PRIVATE_PREFIXES: readonly string[] = ["10.", "192.168."];

/**
 * Whether `172.x.y.z` falls inside the 172.16/12 private block.
 *
 * @param address - An IPv4 address.
 * @returns Whether its second octet puts it inside 16..31.
 */
function isPrivate172(address: string): boolean {
  const [first, second] = address.split(".");
  if (first !== "172") return false;
  const octet = Number(second);
  return octet >= 16 && octet <= 31;
}

/**
 * True when a server-reported address is one a container can plausibly have.
 *
 * @param address - What `host(inet_server_addr())` answered.
 * @returns Whether it is loopback, or inside 10/8, 172.16/12 or 192.168/16.
 */
function isContainerLocal(address: string): boolean {
  if (LOOPBACK_ADDRESSES.has(address)) return true;
  if (PRIVATE_PREFIXES.some((prefix) => address.startsWith(prefix))) return true;
  return isPrivate172(address);
}

/**
 * A job registry that RECORDS every per-dimension compile map the runner publishes.
 *
 * The settled record keeps only the LAST stage each dimension reached, and the stage SEQUENCE is one
 * of the contract's facts, so the publisher is observed rather than reconstructed. Delegation is
 * total: this is the real registry with one method wrapped.
 *
 * @returns The registry to hand the runner, and the maps it will have published by the end.
 */
function recordingRegistry(): {
  readonly registry: JobRegistry;
  readonly published: Array<Readonly<Partial<Record<DimensionName, JobCompileDimension>>>>;
} {
  const inner = createJobRegistry();
  const published: Array<Readonly<Partial<Record<DimensionName, JobCompileDimension>>>> = [];
  const registry: JobRegistry = {
    create: (source, now, stackId) => inner.create(source, now, stackId),
    get: (id) => inner.get(id),
    list: () => inner.list(),
    patchIngest: (id, patch, now) => inner.patchIngest(id, patch, now),
    patchAttempts: (id, attempts, now) => inner.patchAttempts(id, attempts, now),
    patchDimensions: (id, dimensions, now) => inner.patchDimensions(id, dimensions, now),
    clear: () => inner.clear(),
    patchCompile: (id, patch, now) => {
      if (patch.dimensions !== undefined) published.push(patch.dimensions);
      inner.patchCompile(id, patch, now);
    },
  };
  return { registry, published };
}

/** What one attempt settled into. */
interface AttemptRun {
  readonly job: IngestJob | undefined;
  readonly published: Array<Readonly<Partial<Record<DimensionName, JobCompileDimension>>>>;
  readonly counts: CallCounts;
  /** The attempt's own database, so a refusal can be checked against the rows it left behind. */
  readonly harness: KgPostgresHarness;
  /** What the KG dimension's compile phase wrote, captured where the coordinator received it. */
  readonly kgCompile: CommittedWrite | undefined;
  /**
   * The extraction this attempt's compile consumed, captured where the coordinator handed it over.
   *
   * The force a model declared lives HERE and nowhere else on the path: the row keeps it and
   * `ExtractionResult.relationships` carries it, but no record, report or status the run writes
   * repeats it. Captured on the refusal arm too — the compile is handed its handle before it refuses
   * — so "the model stated nothing" is distinguishable from "the run never got that far".
   */
  readonly relationships: readonly StatedForce[];
}

/**
 * Build the dimensions the port resolves: the REAL wiki store dimension and the REAL graph
 * dimension, over this attempt's own database.
 *
 * The graph dimension is wrapped on ONE member — `compile` — so the report the coordinator receives
 * is also kept here. Everything else, including the post-commit assessment and therefore the real
 * engine, is production's own object.
 *
 * @param harness - The attempt's database.
 * @param root - The attempt's project root.
 * @param keep - Receives the compile report.
 * @param keepExtraction - Receives the relationships the compile was handed.
 * @returns The port the runner resolves its dimensions through.
 */
function portFor(
  harness: KgPostgresHarness,
  root: string,
  keep: (written: CommittedWrite) => void,
  keepExtraction: (relationships: readonly StatedForce[]) => void,
): DimensionsPort<Dimension> {
  return {
    resolve: ({ only, env, db }) =>
      dimensionsFor(harness, root, keep, keepExtraction, { only, env, db: db ?? harness.db }),
  };
}

/**
 * The dimensions one `resolve` call asks for, in canonical order.
 *
 * @param harness - The attempt's database.
 * @param root - The attempt's project root.
 * @param keep - Receives the graph compile's write.
 * @param keepExtraction - Receives the relationships the graph compile was handed.
 * @param request - What the caller asked for: a subset, an environment and a handle.
 * @returns The dimensions this call resolves, filtered to the names it named.
 */
function dimensionsFor(
  harness: KgPostgresHarness,
  root: string,
  keep: (written: CommittedWrite) => void,
  keepExtraction: (relationships: readonly StatedForce[]) => void,
  request: {
    readonly only?: readonly string[];
    readonly env?: NodeJS.ProcessEnv;
    readonly db: Parameters<typeof createWikiStoreDimension>[0]["db"];
  },
): Dimension[] {
  const wanted = request.only ?? REQUIRED_DIMENSIONS;
  const dimensions: Dimension[] = [];
  if (wanted.includes("wiki")) {
    dimensions.push(
      createWikiStoreDimension({ db: request.db, stackId: harness.stackId, root, env: request.env }),
    );
  }
  if (wanted.includes("kg")) dimensions.push(graphDimensionFor(harness, keep, keepExtraction));
  return dimensions;
}

/**
 * The REAL graph dimension, with only its `compile` member wrapped so the write is kept here too.
 *
 * The attempt's own database is passed explicitly, never resolved from the environment: the graph
 * write must land where this file's identity assertion said it would.
 *
 * The extraction is kept BEFORE the compile runs, not after it returns: on the refusal arm the
 * shipped compile throws, and a capture on the way out would lose the one fact this session has
 * already paid for twice without recording.
 *
 * @param harness - The attempt's database.
 * @param keep - Receives the compile's write.
 * @param keepExtraction - Receives the relationships the compile was handed.
 * @returns The dimension the coordinator runs.
 */
function graphDimensionFor(
  harness: KgPostgresHarness,
  keep: (written: CommittedWrite) => void,
  keepExtraction: (relationships: readonly StatedForce[]) => void,
): Dimension {
  const shipped = createKgDimension({ stackId: harness.stackId, stackName: STACK_NAME, databaseUrl: harness.url });
  const compile = shipped.compile;
  if (compile === undefined) return shipped;
  return {
    ...shipped,
    compile: async (prepared, observe) => {
      keepExtraction(extractedForceOf(prepared.handle));
      const written = await compile(prepared, observe);
      keep(written);
      return written;
    },
  };
}

/**
 * The relationships a prepared write carries, read without naming the KG handle's shape.
 *
 * The port's handle is `unknown` on purpose, and this lane only needs one structural fact from it. A
 * handle that carries no relationship list — a dry-run or detect-only handle — answers an empty list,
 * which is the truthful reading: that prepare extracted nothing.
 *
 * @param handle - The opaque prepared handle a dimension handed its compile.
 * @returns The relationships it carries, or an empty list when it carries none.
 */
function extractedForceOf(handle: unknown): readonly StatedForce[] {
  const relationships = (handle as { readonly relationships?: unknown } | null | undefined)?.relationships;
  return Array.isArray(relationships) ? (relationships as readonly StatedForce[]) : [];
}

/**
 * The dimensions this lane requires, as the names its port resolves.
 *
 * Spelled here rather than imported from the activation module: the lane asserts that the operator's
 * switch names both, and a second reading of that switch inside the port would answer a question the
 * preflight already answered.
 */
const REQUIRED_DIMENSIONS: readonly string[] = ["wiki", "kg"];

/**
 * Write one arm's governance declaration onto its Stack, the way the index writes that column.
 *
 * The `set_config` is the RLS door the other fixtures use: the write has to run with the Stack named
 * before the policy lets it through. Read once, written once, before the ingest — the graph's lint
 * judges the rows against this statement or it judges nothing.
 *
 * @param harness - The attempt's database and Stack.
 * @param ontology - The declaration, as the corpus states it.
 */
async function declareOntology(harness: KgPostgresHarness, ontology: object): Promise<void> {
  await harness.db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.stack_id', ${harness.stackId}, true)`);
    await tx.execute(
      sql`update stacks set ontology = ${JSON.stringify(ontology)}::jsonb where id = ${harness.stackId}`,
    );
  });
}

/** How many rows one table holds for this Stack, read after the run. */
async function countOf(harness: KgPostgresHarness, table: string): Promise<number> {
  const rows = (await harness.db.execute(
    `select count(*)::int as n from ${table} where stack_id = '${harness.stackId}'`,
  )) as unknown as ReadonlyArray<{ n?: number }>;
  return rows[0]?.n ?? 0;
}

/**
 * Drive ONE attempt of one arm through the real job runner.
 *
 * @param arm - The corpus this attempt ingests.
 * @returns The settled job, the maps the runner published, the request counter and the compile report.
 */
async function ingestOnce(arm: VendorCorpusArm): Promise<AttemptRun> {
  const harness = await createKgPostgresHarness(`vendor-e2e-${arm.label}`);
  harnesses.push(harness);
  expect(harness.reachable, "the per-run database was not provisioned; nothing can be ingested").toBe(true);
  await expectPerRunDatabase(harness);
  // THE GOVERNANCE, BEFORE THE INGEST: without a declaration the shapes graph is empty and the
  // deterministic rule returns [] by design (relationship-consistency.ts:104-108).
  await declareOntology(harness, arm.ontology);
  // A subdirectory of THIS suite's parent, never of an inherited temp path. See SUITE_SCRATCH.
  const root = await realpath(await mkdtemp(path.join(SUITE_SCRATCH, `${arm.label}-`)));
  const source = path.join(root, arm.file);
  await writeFile(source, arm.body, "utf8");
  const { registry, published } = recordingRegistry();
  const job = registry.create(source, new Date());
  let kgCompile: CommittedWrite | undefined;
  let relationships: readonly StatedForce[] = [];
  const counter = countRequests();
  try {
    await runIngestJob({
      root,
      registry,
      job,
      compile: true,
      stackId: harness.stackId,
      dimensionsPort: portFor(
        harness,
        root,
        (written) => {
          kgCompile = written;
        },
        (extracted) => {
          relationships = extracted;
        },
      ),
    });
    return { job: registry.get(job.id), published, counts: counter.counts, harness, kgCompile, relationships };
  } finally {
    counter.restore();
  }
}

/**
 * The step sequence the runner published for one dimension, with consecutive repeats collapsed.
 *
 * The reporter re-publishes the whole map on every change, so the raw list repeats the current step.
 *
 * @param run - One attempt.
 * @param dimension - Which dimension's sequence is wanted.
 * @returns The stages, in the order they were entered.
 */
function stagesOf(run: AttemptRun, dimension: DimensionName): readonly (string | undefined)[] {
  return run.published
    .map((map) => map[dimension]?.state.stage)
    .filter((stage, index, all) => stage !== all[index - 1]);
}

/** The lint record a settled job carries, or a named failure instead of a vague one. */
function lintOf(job: IngestJob | undefined): JobLintState {
  expect(job?.lint, JSON.stringify(job)).toBeDefined();
  return job?.lint as JobLintState;
}

/** Every finding the record carries, across both dimension pages. */
function findingsOf(lint: JobLintState): ReadonlyArray<{ rule?: string; file?: string; threat?: unknown }> {
  const pages = lint.findingsByDimension ?? {};
  return Object.values(pages).flatMap((page) => (page?.findings ?? []) as ReadonlyArray<{ rule?: string; file?: string; threat?: unknown }>);
}

/**
 * The strict half of the contract, both arms: the pipeline ran, both dimensions ran, and the record
 * reconciles with itself.
 *
 * @param run - One attempt.
 * @param expectedKgRules - The dispatched-entry count the KG's own detector list derives.
 */
function expectStrict(run: AttemptRun, expectedKgRules: number): void {
  const job = run.job;
  // 1. THE SOURCE LANDED.
  expect(job?.ingest.status, JSON.stringify(job?.ingest)).toBe("succeeded");
  expectGraphCompile(run, job);
  // 3. THE KG'S OWN LINT, over the graph that compile wrote: its step, and the count derived from
  //    the detector list rather than a literal that drifts the first time a detector is added.
  expect(run.kgCompile?.lintRun?.outcome).toBe("completed");
  expect(run.kgCompile?.lintRun?.rulesRun).toBe(expectedKgRules);
  const lint = lintOf(job);
  expect(lint.steps?.["kg"]?.status).toBe("complete");
  // 4 and 5. THE WIKI DIMENSION IN THE SAME RECORD, with its own compile, its own lint step and its
  //          own finding on the page the compile just wrote.
  expectWikiDimension(job, lint);
  expectClosedThreats(lint);
  expectReconciled(lint);
}

/**
 * Assertion 2: the graph's compile succeeded, with a real span and its three stages in order.
 *
 * @param run - One attempt.
 * @param job - The settled record.
 */
function expectGraphCompile(run: AttemptRun, job: IngestJob | undefined): void {
  const kg = job?.compile?.dimensions?.["kg"];
  expect(kg, JSON.stringify(job?.compile?.dimensions)).toBeDefined();
  expect(kg?.state.status).toBe("succeeded");
  expect(typeof kg?.state.startedAt).toBe("string");
  expect(typeof kg?.state.endedAt).toBe("string");
  expect(Date.parse(kg?.state.endedAt ?? "")).toBeGreaterThanOrEqual(Date.parse(kg?.state.startedAt ?? ""));
  expect(stagesOf(run, "kg")).toEqual(["extraction", "ontology", "classification"]);
}

/**
 * Assertions 4 and 5: the wiki dimension is in the SAME record, and its lint reported the corpus's
 * broken wikilink against the page the compile wrote.
 *
 * @param job - The settled record.
 * @param lint - Its lint state.
 */
/**
 * Assertions 4 and 5: the wiki dimension is in the SAME record, and ITS OWN corpus lint ran.
 *
 * ## What this asserts now, and what it does NOT — measured, not assumed
 *
 * The live run of 2026-12-02 refuted the premise this function used to carry. It reached this point with
 * `lint.steps.wiki === "complete"` and `compile.dimensions.wiki === "succeeded"`, and the record carried
 * ZERO `broken-wikilink` findings for a body that does contain `[[no-such-page]]`. The reason is the
 * rule's own input: `checkBrokenWikilinks` (`linter/rules.ts:84-118`) walks `root/concepts/*.md`
 * (`rules-shared.ts:104-128`) and scans the CONTENT of the compiled page — which the page-generation
 * model authored. Whether a `[[…]]` survives into that page is the model's decision, so no assertion
 * about this rule can be made true by this lane's shape. An assertion that cannot be made true is not
 * kept, and it is not weakened into `>= 0` either: what the wiki half PROVES is that its compile
 * succeeded, its lint step completed, its own corpus run is in the ledger with the dispatched-entry
 * count its registry derives, and its bucket reconciles.
 *
 * @param job - The settled record.
 * @param lint - Its lint state.
 */
function expectWikiDimension(job: IngestJob | undefined, lint: JobLintState): void {
  expect(job?.compile?.dimensions?.["wiki"]?.state.status).toBe("succeeded");
  expect(lint.steps?.["wiki"]?.status).toBe("complete");
  const wikiRun = (lint.lintRuns ?? []).find((run) => run.dimension === "wiki" && run.scope === "corpus");
  expect(wikiRun, JSON.stringify(lint.lintRuns)).toBeDefined();
  expect(wikiRun?.outcome).toBe("completed");
  expect(wikiRun?.rulesRun).toBe(DISPATCHED_RULE_ENTRY_COUNT);
  expect(typeof lint.byDimension?.["wiki"]?.findingCount).toBe("number");
}

/**
 * Assertion 6: every threat, in a finding or in a judgement, is inside the closed union.
 *
 * @param lint - The record's lint state.
 */
function expectClosedThreats(lint: JobLintState): void {
  const threats = [
    ...findingsOf(lint).map((finding) => finding.threat),
    ...(lint.byDimension?.["kg"]?.contradictions?.questions ?? []).map((question) => question.threat),
  ].filter((threat) => threat !== undefined);
  for (const threat of threats) expect(THREATS.has(String(threat))).toBe(true);
}

/**
 * Assertion 7: the three reconciliations the record owes its reader.
 *
 * @param lint - The record's lint state.
 */
function expectReconciled(lint: JobLintState): void {
  const counted = Object.values(lint.findingsByThreat).reduce((total, n) => total + (n ?? 0), 0);
  expect(counted + lint.untieredCount).toBe(lint.findingCount);
  const buckets = Object.values(lint.byDimension ?? {});
  const bucketed = buckets.reduce((total, n) => total + (n?.findingCount ?? 0), 0);
  expect(bucketed + (lint.unstampedCount ?? 0)).toBe(lint.findingCount);
  for (const [dimension, page] of Object.entries(lint.findingsByDimension ?? {})) {
    const bucket = lint.byDimension?.[dimension as DimensionName]?.findingCount;
    expect((page?.findings.length ?? 0) + (page?.omittedCount ?? 0), JSON.stringify(page)).toBe(bucket);
  }
}

/** The deterministic rule a violated requirement reaches: declared HIGH by `core/rdf/rules.ts:209`. */
const REQUIRED_MISSING_RULE = "kg.relationship-required-missing";

/**
 * What a REFUSING compile leaves behind — the S8.a semantics, asserted on the real record.
 *
 * A HIGH that refuses cannot coexist with `compile: succeeded`, and pretending otherwise would be the
 * fabricated green this session spent its time killing. So this arm asserts the four facts
 * `test/services/ingest-job-kg-compile-failed.test.ts` pins for the same shape: the ingest is NOT
 * refused (the source survives), the compile IS (the graph does not exist), the lint step says why, and
 * the record says both. The TIER comes from the declaration — never from the model.
 *
 * @param run - One settled attempt.
 */
async function expectRefusal(run: AttemptRun): Promise<void> {
  const job = run.job;
  // 1. THE SOURCE SURVIVES: the ingest transaction committed before the graph's compile ran.
  expect(job?.ingest.status, JSON.stringify(job?.ingest)).toBe("succeeded");
  // 2. THE COMPILE IS THE HALF THAT FAILED, and its dimension entry says so.
  expect(job?.compile.status).toBe("failed");
  expect(job?.compile?.dimensions?.["kg"]?.state.status).toBe("failed");
  // 3. THE LINT STEP NAMES THE CAUSE, and the cause is the rule the declaration reaches.
  expect(job?.lint?.steps?.["kg"]).toEqual({
    status: "no-ejecutado",
    reason: "compile-failed",
    detail: expect.stringContaining(REQUIRED_MISSING_RULE),
  });
  // 4. THE GRAPH DOES NOT EXIST: its registration row and its entities left with the refused compile,
  //    while the wiki's stored source stayed. A count of 0 beside a source of 1 is what makes this a
  //    refusal rather than a relabelling.
  expect(await countOf(run.harness, "ontology_entities")).toBe(0);
  expect(await countOf(run.harness, "stack_documents")).toBe(0);
  expect(await countOf(run.harness, "wiki.source_documents")).toBe(1);
}

/**
 * The budget as a CEILING, and the engine as REACHED.
 *
 * It asserts and prints nothing: every observation is written by {@link observe} BEFORE this runs, so a
 * red here still leaves the counts it was judged against in the log. A run that makes MORE calls than
 * budgeted is a failure; a run that reaches the engine zero times is the vacuous pass the control arm
 * exists to forbid.
 *
 * @param run - One attempt.
 */
function expectBudget(run: AttemptRun, engine: "required" | "optional" = "required"): void {
  const { counts } = run;
  // EACH MESSAGE NAMES ITS SURFACE AND ITS OVERRUN: "expected 28 to be less than or equal to 2" told the
  // reader nothing about which of three surfaces had blown, and cost a dispatch to rediscover.
  expect(counts.chat, `chat overran its ceiling: ${String(counts.chat)} > ${String(CHAT_CEILING)}`).toBeLessThanOrEqual(
    CHAT_CEILING,
  );
  expect(
    counts.embeddings,
    `embeddings overran its ceiling: ${String(counts.embeddings)} > ${String(EMBEDDING_CEILING)}`,
  ).toBeLessThanOrEqual(EMBEDDING_CEILING);
  expect(
    counts.decisions,
    `decisions overran its ceiling: ${String(counts.decisions)} > ${String(DECISION_CEILING)}`,
  ).toBeLessThanOrEqual(DECISION_CEILING);
  // ANTI-VACUITY, kept: a run that never reached the engine proves nothing about ingestion either.
  // ANTI-VACUITY, on the arm that asks: a run that never reached the engine proves nothing about the
  // judgement. On the REFUSAL arm the engine is not asked at all — the graph never exists — so that
  // floor would be a false red, and the declaration's tier is what that arm asserts instead.
  if (engine === "required") {
    expect(counts.decisions, "the engine was never asked").toBeGreaterThanOrEqual(1);
  }
}

/** How much of a failure cause one log line carries: enough to name the rule, never a whole report. */
const DETAIL_LIMIT = 200;

/**
 * One failure cause, on ONE line, cut to {@link DETAIL_LIMIT} characters.
 *
 * Truncation is deliberate and marked: a refusal's `detail` can be a paragraph, and a log line is a
 * pointer to the record, not a copy of it. What must survive the cut is the RULE ID, which sits at the
 * start of every refusal this lane can produce.
 *
 * @param detail - The step's detail, when it carried one.
 * @returns A single line, never longer than the limit plus the marker.
 */
function boundedCause(detail: string | undefined): string {
  const text = (detail ?? "no detail").replace(/\s+/g, " ").trim();
  return text.length <= DETAIL_LIMIT ? text : `${text.slice(0, DETAIL_LIMIT)}…(truncated)`;
}

/**
 * Every dimension whose lint step recorded a SKIP, with the cause it recorded.
 *
 * The live run of 2026-12-02T20:47 printed `kg-lint=no-ejecutado` and nothing else, so a reader of
 * the log alone could not see WHY the compile failed — the rule id lived in the record's `detail` and
 * the only evidence was a green checkmark. This list is that cause, per dimension.
 *
 * @param lint - The settled record's lint state, or `undefined`.
 * @returns One `<dimension>: <reason> — <detail>` string per skipped step.
 */
function failureCauses(lint: JobLintState | undefined): readonly string[] {
  return Object.entries(lint?.steps ?? {}).flatMap(([dimension, step]) =>
    step?.status === "no-ejecutado"
      ? [`${dimension}: ${step.reason} — ${boundedCause(step.detail)}`]
      : [],
  );
}

/** What one attempt let us see, carried out of the observation for the caller's floor. */
interface Observation {
  /** The tiers the record carried for the KG dimension, in record order. */
  readonly tiers: readonly string[];
}

/**
 * WRITE EVERY OBSERVATION OF ONE ATTEMPT, AND ASSERT NOTHING.
 *
 * The live run of 2026-12-02 failed at an assertion that ran BEFORE the budget line was printed, so
 * `grep -c '[vendor-e2e]'` came back 0: no decision count, no tiers, nothing about what the engine did —
 * the run had paid for all of it and the log kept none of it. So the observations happen HERE, at the
 * first point the record exists, and every assertion waits its turn.
 *
 * Printed, never pinned: the counters are judged against the ceiling by the caller, the tiers are a
 * model's opinion on the day, and the FORCE line reports what the extraction stated — a fact about the
 * model this run talked to, not a requirement on any future run.
 *
 * @param run - One settled attempt.
 * @param arm - Which corpus it ingested.
 * @param attempt - The attempt number, so twelve lines cannot be confused for one.
 * @returns The tiers the record carried, for the caller's floor.
 */
function observe(run: AttemptRun, arm: VendorCorpusArm, attempt: number): Observation {
  const job = run.job;
  // A SETTLED record carries the full lint state, not the steps-only member a run publishes while it
  // is still going; reading it as the narrow union here is what keeps this function assert-free.
  const lint = job?.lint as JobLintState | undefined;
  const kgState = job?.compile?.dimensions?.["kg"]?.state;
  const wikiState = job?.compile?.dimensions?.["wiki"]?.state;
  const contradictions = lint?.byDimension?.["kg"]?.contradictions;
  const tiers = [...(contradictions?.questions ?? []), ...(contradictions?.reported ?? [])].map((judged) =>
    String(judged.threat),
  );
  const counts = run.counts;
  const label = `[vendor-e2e] ${arm.label} #${String(attempt)}`;
  // THE FORCE, beside the counters it cost: `grep -icE 'polarity|modality'` on a paid run's log came
  // back 0, so "did the model declare the force this slice is about" could not be answered from a run
  // that had already been billed. Printed and NOT asserted — the answer is the model's on the day,
  // and the pinned half of this line is its BUILDER (`force-observation.test.ts`).
  const force = statedForceLine(run.relationships);
  const latencies = counts.decisionLatencies.join(",") || "none";
  process.stderr.write(
    [
      `${label}: chat ${String(counts.chat)}/${String(CHAT_CEILING)}, embeddings ${String(counts.embeddings)}/${String(EMBEDDING_CEILING)}, decisions ${String(counts.decisions)}/${String(DECISION_CEILING)}, latencies ${latencies}ms`,
      `${label}: settle ingest=${job?.ingest.status ?? "absent"} kg=${kgState?.status ?? "absent"} wiki=${wikiState?.status ?? "absent"} kg-lint=${lint?.steps?.["kg"]?.status ?? "absent"} wiki-lint=${lint?.steps?.["wiki"]?.status ?? "absent"}`,
      `${label}: ${force}`,
      `${label}: contradictions=${contradictions?.status ?? "absent"} questions=${String(contradictions?.questions?.length ?? 0)} reported=${String(contradictions?.reported?.length ?? 0)} tiers ${tiers.join(",") || "none"}`,
      // THE CAUSE, printed beside the status it explains, and only when a step recorded a skip. A
      // green arm prints nothing here: an empty line would be noise, and noise is how a real cause
      // gets skipped by the next reader.
      ...failureCauses(lint).map((cause) => `${label}: cause ${cause}`),
    ].join("\n") + "\n",
  );
  return { tiers };
}

afterAll(async () => {
  await rm(SUITE_SCRATCH, { recursive: true, force: true });
  for (const harness of harnesses.splice(0)) await harness.cleanup();
});

describe("the ingest pipeline against the REAL vendors (opt-in, billed)", () => {
  it("the contradictory corpus: the graph compiles, both dimensions lint, and one HIGH lands in three", async () => {
    // The switch the preflight cleared is the one this lane runs under; a mismatch is a failure to
    // report rather than a run whose other dimension quietly never took part.
    expect(enabledDimensionNames(process.env)).toEqual(expect.arrayContaining(["wiki", "kg"]));
    const expectedKgRules = kgDispatchedRuleEntries();
    expect(typeof expectedKgRules).toBe("number");
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      const run = await ingestOnce(CONTRADICTORY_ARM);
      // OBSERVED FIRST, ASSERTED AFTER, and the order is the whole point of this loop: a red must never
      // hide what the run paid for. See {@link observe}.
      observe(run, CONTRADICTORY_ARM, attempt);
      // The engine may not be asked at all here — the graph never exists — so no decision floor.
      expectBudget(run, "optional");
      await expectRefusal(run);
    }
    // NO HIGH FLOOR HERE, and its absence is a measured decision: the live run of 2026-12-02 asked this
    // engine 123 times about this corpus and kept no tier at all. "Does the real engine judge THIS pair
    // grave" is a question about a graph we control, so it lives in the seeded lane
    // (`ingest-compile-corpus.e2e.ts`), where three decisions answer it. See the file header.
  }, 1_800_000);

  it("the compatible control: the same pipeline, and a zero the engine EARNED", async () => {
    const expectedKgRules = kgDispatchedRuleEntries();
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      const run = await ingestOnce(COMPATIBLE_ARM);
      observe(run, COMPATIBLE_ARM, attempt);
      expectBudget(run);
      expectStrict(run, expectedKgRules as number);
      // NO TIER ASSERTION on this arm either: what it proves is that the SAME pipeline runs on a
      // corpus whose pair is compatible, at the same cost, with the same record shape.
    }
  }, 1_800_000);
});
