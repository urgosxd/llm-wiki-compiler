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
 * ## The strict half, and the probed half
 *
 * STRICT, both arms: the ingest succeeded; the graph's compile succeeded with its three stages in
 * order; both dimensions linted to `complete`; the KG's lint dispatched the count its own detector
 * list derives; the wiki dimension is present in the SAME record with its own compile and its own
 * lint step, and the `broken-wikilink` finding for the page the compile just wrote; every threat is
 * inside the closed union; and the record's three reconciliation equalities hold.
 *
 * PROBED, printed and never pinned: how many requests the run actually made, per category, against
 * the documented ceiling — a run that makes MORE calls than budgeted fails, and a run that makes
 * none fails too; and the judged contradictions the record carries. The HIGH claim is a FLOOR over
 * three attempts, never `expect(threat).toBe("HIGH")`.
 *
 * NOT OBSERVABLE at this seam, and therefore not printed: the engine's `band`, `confidence` and
 * `classification` for each decision. The job record drops them on purpose (`jobs/types.ts`:
 * "Dropped on purpose: … confidence, classification, severityBand"), and this file does not parse a
 * vendor payload to recover them. Latency IS measured, because the counter sees each request.
 */
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import type { DimensionsPort } from "@repo/foundation";

import { enabledDimensionNames } from "../../packages/wiki/src/dimensions/activation.js";
import { createKgDimension, kgDispatchedRuleEntries } from "../../packages/wiki/src/dimensions/kg/index.js";
import type { CommittedWrite, Dimension, DimensionName } from "../../packages/wiki/src/dimensions/types.js";
import { createWikiStoreDimension } from "../../packages/wiki/src/dimensions/wiki/database.js";
import { createJobRegistry } from "../../packages/wiki/src/services/ingest/jobs/registry.js";
import { runIngestJob } from "../../packages/wiki/src/services/ingest/jobs/run.js";
import type { JobRegistry } from "../../packages/wiki/src/services/ingest/jobs/registry.js";
import type {
  IngestJob,
  JobCompileDimension,
  JobLintState,
} from "../../packages/wiki/src/services/ingest/jobs/types.js";
import { CONTRADICTORY_ARM, COMPATIBLE_ARM, type VendorCorpusArm } from "../fixtures/vendor-ingest-corpus.js";
import { createKgPostgresHarness, type KgPostgresHarness } from "../fixtures/kg-postgres.js";
import { isPerRunDatabaseName } from "../fixtures/per-run-database.js";

/** How many times each arm is ingested: a FLOOR, because one model answer is a coin toss. */
const ATTEMPTS = 3;

/** The chunk count of one corpus document, MEASURED with the repository's chunker (see the doc). */
const CHUNKS_PER_DOCUMENT = 2;

/** The broader of the two embedding batch sizes the KG client uses; only the count matters here. */
const EMBEDDING_BATCH = 256;

/**
 * The per-run request ceilings, derived from the corpus rather than written as totals.
 *
 * `chat = 2C`: one extraction call and one page-generation call per chunk. `embeddings =
 * ceil(C / 256) + 1`: the batch call plus the query embedding. `engine = P = 1`: one decision per
 * admitted candidate pair, and this corpus forms one.
 */
const CHAT_CEILING = 2 * CHUNKS_PER_DOCUMENT;
const EMBEDDING_CEILING = Math.ceil(CHUNKS_PER_DOCUMENT / EMBEDDING_BATCH) + 1;
const DECISION_CEILING = 1;

/** The closed threat vocabulary a judgement may declare. */
const THREATS: ReadonlySet<string> = new Set(["HIGH", "MEDIUM", "LOW"]);

/** The stack name the graph dimension is built with; recorded on the rows, never compared. */
const STACK_NAME = "vendor-ingest-e2e";

/** Every scratch root and harness this file created, released in `afterAll`. */
const scratchRoots: string[] = [];
const harnesses: KgPostgresHarness[] = [];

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
  /** What the KG dimension's compile phase wrote, captured where the coordinator received it. */
  readonly kgCompile: CommittedWrite | undefined;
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
 * @returns The port the runner resolves its dimensions through.
 */
function portFor(
  harness: KgPostgresHarness,
  root: string,
  keep: (written: CommittedWrite) => void,
): DimensionsPort<Dimension> {
  return {
    resolve: ({ only, env, db }) =>
      dimensionsFor(harness, root, keep, { only, env, db: db ?? harness.db }),
  };
}

/**
 * The dimensions one `resolve` call asks for, in canonical order.
 *
 * @param harness - The attempt's database.
 * @param root - The attempt's project root.
 * @param keep - Receives the graph compile's write.
 * @param request - What the caller asked for: a subset, an environment and a handle.
 * @returns The dimensions this call resolves, filtered to the names it named.
 */
function dimensionsFor(
  harness: KgPostgresHarness,
  root: string,
  keep: (written: CommittedWrite) => void,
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
  if (wanted.includes("kg")) dimensions.push(graphDimensionFor(harness, keep));
  return dimensions;
}

/**
 * The REAL graph dimension, with only its `compile` member wrapped so the write is kept here too.
 *
 * The attempt's own database is passed explicitly, never resolved from the environment: the graph
 * write must land where this file's identity assertion said it would.
 *
 * @param harness - The attempt's database.
 * @param keep - Receives the compile's write.
 * @returns The dimension the coordinator runs.
 */
function graphDimensionFor(harness: KgPostgresHarness, keep: (written: CommittedWrite) => void): Dimension {
  const shipped = createKgDimension({ stackId: harness.stackId, stackName: STACK_NAME, databaseUrl: harness.url });
  const compile = shipped.compile;
  if (compile === undefined) return shipped;
  return {
    ...shipped,
    compile: async (prepared, observe) => {
      const written = await compile(prepared, observe);
      keep(written);
      return written;
    },
  };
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
  const root = await realpath(await mkdtemp(path.join(tmpdir(), `vendor-e2e-${arm.label}-`)));
  scratchRoots.push(root);
  const source = path.join(root, arm.file);
  await writeFile(source, arm.body, "utf8");
  const { registry, published } = recordingRegistry();
  const job = registry.create(source, new Date());
  let kgCompile: CommittedWrite | undefined;
  const counter = countRequests();
  try {
    await runIngestJob({
      root,
      registry,
      job,
      compile: true,
      stackId: harness.stackId,
      dimensionsPort: portFor(harness, root, (written) => {
        kgCompile = written;
      }),
    });
    return { job: registry.get(job.id), published, counts: counter.counts, kgCompile };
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
function expectWikiDimension(job: IngestJob | undefined, lint: JobLintState): void {
  expect(job?.compile?.dimensions?.["wiki"]?.state.status).toBe("succeeded");
  expect(lint.steps?.["wiki"]?.status).toBe("complete");
  const findings = findingsOf(lint);
  const broken = findings.filter((finding) => finding.rule === "broken-wikilink");
  expect(broken.length, JSON.stringify(findings)).toBeGreaterThanOrEqual(1);
  expect(broken.every((finding) => typeof finding.file === "string" && finding.file !== "")).toBe(true);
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

/**
 * The probed half: the budget is an UPPER bound that a run must not exceed, and the engine must have
 * been ASKED — the zero of the control arm is earned by a call, never by absence.
 *
 * @param run - One attempt.
 * @param arm - Which arm this attempt ingested.
 * @param attempt - The attempt number, for the printed line.
 */
function expectBudget(run: AttemptRun, arm: VendorCorpusArm, attempt: number): void {
  const { counts } = run;
  process.stderr.write(
    `[vendor-e2e] ${arm.label} #${String(attempt)}: chat ${String(counts.chat)}/${String(CHAT_CEILING)}, ` +
      `embeddings ${String(counts.embeddings)}/${String(EMBEDDING_CEILING)}, ` +
      `decisions ${String(counts.decisions)}/${String(DECISION_CEILING)}, ` +
      `latencies ${counts.decisionLatencies.join(",") || "none"}ms\n`,
  );
  // A run that makes MORE calls than budgeted is a failure, not a note.
  expect(counts.chat).toBeLessThanOrEqual(CHAT_CEILING);
  expect(counts.embeddings).toBeLessThanOrEqual(EMBEDDING_CEILING);
  expect(counts.decisions).toBeLessThanOrEqual(DECISION_CEILING);
  // ANTI-VACUITY: the engine was reached. Without this line the control arm's zero would also pass
  // on a run whose retrieval found nothing, and that is the vacuous pass this lane must not allow.
  expect(counts.decisions).toBeGreaterThanOrEqual(1);
}

/** Every judgement tier the record carries for the KG dimension. */
function tiersOf(lint: JobLintState): readonly string[] {
  const state = lint.byDimension?.["kg"]?.contradictions;
  expect(state?.status, JSON.stringify(state)).toBe("evaluated");
  const questions = state?.questions ?? [];
  const reported = state?.reported ?? [];
  return [...questions, ...reported].map((judged) => String(judged.threat));
}

afterAll(async () => {
  for (const root of scratchRoots.splice(0)) await rm(root, { recursive: true, force: true });
  for (const harness of harnesses.splice(0)) await harness.cleanup();
});

describe("the ingest pipeline against the REAL vendors (opt-in, billed)", () => {
  it("the contradictory corpus: the graph compiles, both dimensions lint, and one HIGH lands in three", async () => {
    // The switch the preflight cleared is the one this lane runs under; a mismatch is a failure to
    // report rather than a run whose other dimension quietly never took part.
    expect(enabledDimensionNames(process.env)).toEqual(expect.arrayContaining(["wiki", "kg"]));
    const expectedKgRules = kgDispatchedRuleEntries();
    expect(typeof expectedKgRules).toBe("number");
    const observed: string[] = [];
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      const run = await ingestOnce(CONTRADICTORY_ARM);
      expectStrict(run, expectedKgRules as number);
      expectBudget(run, CONTRADICTORY_ARM, attempt);
      const tiers = tiersOf(lintOf(run.job));
      observed.push(tiers.join("+"));
      // PRINTED, never pinned: which tier a model declares is an observation about the model.
      process.stderr.write(`[vendor-e2e] ${CONTRADICTORY_ARM.label} #${String(attempt)}: tiers ${tiers.join(",") || "none"}\n`);
    }
    // THE FLOOR over three attempts. Never `expect(threat).toBe("HIGH")`.
    expect(observed.some((tiers) => tiers.split("+").includes("HIGH"))).toBe(true);
  }, 1_800_000);

  it("the compatible control: the same pipeline, and a zero the engine EARNED", async () => {
    const expectedKgRules = kgDispatchedRuleEntries();
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      const run = await ingestOnce(COMPATIBLE_ARM);
      expectStrict(run, expectedKgRules as number);
      // The pair WAS retrieved and the engine WAS asked — the counter asserts both.
      expectBudget(run, COMPATIBLE_ARM, attempt);
      expect(tiersOf(lintOf(run.job))).not.toContain("HIGH");
    }
  }, 1_800_000);
});
