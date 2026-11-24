/**
 * @file packages/api/src/host/wiki-hold-path-proof.fixtures.ts
 * @description T1 of `odd/tasks/wiki-hold-path-proof.md` (S1, S6): the world the hold proof is
 * driven over, built ENTIRELY through the host's own `POST /api/ingest`.
 *
 * ## Why this world is built through the route instead of the KG's compile route
 *
 * The KG's enforcement suites build their cycle with `POST /stacks/:id/documents/:id/compile`
 * (`packages/llmwiki-kg/ts/src/routes/ingest/compile-verdict-refusal-fixtures.ts`), which refuses
 * at the KG's OWN gate and never reaches the wiki coordinator. That is a different route with a
 * different refusal (S6, L5), so a world built there cannot answer the question this unit asks:
 * whether a `HIGH` folds into the COORDINATOR and mints a `res_` hold on `POST /api/ingest`.
 * Here the same documents go through the host, the real service picks both dimensions, the real
 * `kg` dimension writes the graph and lints it on the write's own transaction, and the real wiki
 * coordinator folds what it reports. Nothing between the request and the rows is a double.
 *
 * The order is the one the KG fixture already established, and it is the only one in which a
 * stored cycle can exist: the three edges commit BEFORE the declaration that calls their type
 * acyclic, so the ingest that stores them is admitted; the declaration is written afterwards. The
 * held document is then ingested with the cycle already stored, which is the state the producer
 * judges.
 *
 * ## Why the provider double is installed and never a finding
 *
 * The `kg` dimension pays for chunking, embedding and extraction on every ingest, so a run needs a
 * provider; `installFetchStub` answers both calls deterministically. The findings are NOT stubbed:
 * they come from `detectGraphCycles` over the rows the compile wrote, at the tier the rule
 * declares. The only thing the double decides is what the model says, which is what a fixture must
 * decide for any extraction to exist at all.
 */

import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { buildViewerSnapshot } from "@repo/wiki/viewer-snapshot";
import { expect } from "vitest";

import { AKS_VAR } from "../graph-dsn-harness.js";
import { startHost } from "./server.js";
import type { HostHandle } from "./server.js";
import {
  installFetchStub,
  setToolResponse,
  uninstallFetchStub,
} from "../../../llmwiki-kg/ts/src/core/extraction-harness.js";
import {
  createStack,
  stackFingerprint,
  TEST_DATABASE_URL,
} from "../../../llmwiki-kg/ts/src/routes/ingest-harness.js";
import type { StackFingerprint } from "../../../llmwiki-kg/ts/src/routes/ingest-harness.js";
import {
  CYCLE_ANSWER,
  CYCLE_BODY,
  CYCLE_ONTOLOGY,
  declareOntology,
  SECOND_ANSWER,
  SECOND_BODY,
} from "../../../llmwiki-kg/ts/src/routes/ingest/compile-verdict-refusal-fixtures.js";

/**
 * The shape a pending-resolution token is minted with.
 *
 * Read from the two producers, not guessed: `mintToken` (`services/resolution/pending-store.ts:255`)
 * writes `res_` + `ulid()`, and `ulid()` (`utils/ulid.ts:32,37-38`) is 10 Crockford time characters
 * plus 16 random ones over the alphabet at `:34`.
 */
export const TOKEN_SHAPE = /^res_[0-9A-HJKMNP-TV-Z]{26}$/;

/**
 * The REAL `fetch`, captured before any provider double replaces the global.
 *
 * `installFetchStub` replaces `globalThis.fetch` with an answerer for `/embeddings` and
 * `/chat/completions` and a 404 for everything else, so a request to the host under test sent
 * through the global would be answered by the provider double instead of by the server. One
 * reference, taken at import time, is what keeps the two wires apart.
 */
const WIRE_FETCH = globalThis.fetch;

/** The motive a decision body must carry; the route refuses a blank one before touching a record. */
const HELD_MOTIVE = "the documented cycle is accepted for this release of the Stack";

/** Every project root and host this file created, released by {@link cleanupProofState}. */
const roots: string[] = [];
const hosts: HostHandle[] = [];
/** The ambient Stack this file installed, and what it replaced, both restored on cleanup. */
let previousStack: string | undefined;
let installedStack = false;
/** The DSN this file installed, and what it replaced, both restored on cleanup. */
const previousDsn: [string, string | undefined][] = [];

/** Remove every scratch root and close every host, so no state outlives the suite. */
export async function cleanupProofState(): Promise<void> {
  for (const host of hosts.splice(0)) await host.close();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  for (const [name, value] of previousDsn.splice(0)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  if (!installedStack) return;
  installedStack = false;
  if (previousStack === undefined) delete process.env["AKS_STACK_ID"];
  else process.env["AKS_STACK_ID"] = previousStack;
  previousStack = undefined;
}

/** What one request answered, as the route wrote it. */
export interface WireAnswer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

/**
 * POST one ingest to the host and answer its status with its parsed body.
 *
 * `compile: false` is deliberate: the compile PHASE is the wiki's projections, and the verdict this
 * unit proves is decided inside the dimensions' one transaction, before that phase exists.
 *
 * @param origin - The bound host's base URL.
 * @param stackId - The Stack the request names.
 * @param source - Absolute path of the document to ingest.
 * @returns The status and the body, whatever they are.
 */
async function postIngest(
  origin: string,
  stackId: string,
  source: string,
): Promise<WireAnswer> {
  const res = await WIRE_FETCH(`${origin}/api/ingest?stackId=${stackId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source, compile: false }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/**
 * Answer one held token over the resolution route the host serves.
 *
 * @param origin - The bound host's base URL.
 * @param token - The token the refusal named.
 * @param action - The decision the path addresses.
 * @returns The status and the body, whatever they are.
 */
export async function decide(origin: string, token: string, action: "justify" | "reject"): Promise<WireAnswer> {
  const res = await WIRE_FETCH(`${origin}/api/ingest/resolutions/${token}/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ motive: HELD_MOTIVE }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/**
 * The decisions a Stack is still waiting on, read over the listing route.
 *
 * @param origin - The bound host's base URL.
 * @param stackId - The Stack whose decisions are listed.
 * @returns The token of every record the listing names, in its order.
 */
export async function listedTokens(origin: string, stackId: string): Promise<readonly string[]> {
  const res = await WIRE_FETCH(`${origin}/api/ingest/resolutions?stackId=${stackId}`);
  const body = (await res.json()) as { pending?: { token?: string }[] };
  return (body.pending ?? []).map((entry) => entry.token ?? "");
}

/**
 * Write one source document into the scratch project and answer its absolute path.
 *
 * @param root - The scratch project root.
 * @param name - The file name to create.
 * @param body - The prose the document carries.
 * @returns The absolute path the request names as its source.
 */
async function sourceFile(root: string, name: string, body: string): Promise<string> {
  const file = path.join(root, name);
  await writeFile(file, body, "utf-8");
  return file;
}

/**
 * Point the DIMENSION layer at the database the KG harness provisioned for this process.
 *
 * `ingest-harness` provisions a per-run database and hands it back as `TEST_DATABASE_URL`, but it
 * publishes nothing: the worker's `AKS_DATABASE_URL` still names the SERVER, which is where
 * `createDimensionsDatabase()` (the one the host calls) would connect. Measured before this
 * function existed: the Stack the harness inserted existed in the per-run database while the host
 * answered `unknown_stack` for it, and `startHost` served a project whose rows were nowhere.
 * `test/fixtures/per-run-database.ts` publishes exactly these two variables for the same reason;
 * this file reaches the harness directly, so it publishes them itself, and `cleanupProofState`
 * puts them back.
 *
 * THE GRAPH NAME IS NOT WRITTEN HERE. `AKS_VAR` (`packages/api/src/graph-dsn-harness.ts`) is the one
 * declaration of it outside the reviewed allow-list of `test/database-url-resolver-scope.test.ts`,
 * and writing it a second time here is exactly what that pin hunts: the gate of record reported
 * this file at the moment a literal named the name. `LLMWIKI_TEST_DATABASE_URL` is a test-run
 * variable, not a member of the precedence pair the pin guards, so it stays a literal.
 *
 * Why not `useGraphDsnEnvGuard` itself: it CLEARS both names before every case and resets the
 * module graph, which is right for a probe that must not inherit a DSN and wrong here — this
 * fixture has to SET the DSN for its case and the dimension singletons already hold the
 * connections it is proving against. What is reusable from that module is the NAME, and that is
 * what is reused.
 */
const DSN_NAMES: readonly string[] = [AKS_VAR, "LLMWIKI_TEST_DATABASE_URL"];

/** Point the run's two DSN names at this process's suite database, remembering what they were. */
function installSuiteDsn(): void {
  for (const name of DSN_NAMES) {
    previousDsn.push([name, process.env[name]]);
    process.env[name] = TEST_DATABASE_URL;
  }
}

/** One ingest with its own single extraction answer queued, then the double emptied again. */
async function ingestOnce(
  root: string,
  origin: string,
  stackId: string,
  name: string,
  body: string,
  answer: unknown,
): Promise<WireAnswer> {
  const source = await sourceFile(root, name, body);
  setToolResponse([answer]);
  const answered = await postIngest(origin, stackId, source);
  uninstallFetchStub();
  installFetchStub();
  return answered;
}

/** What every case is handed: a bound host, a Stack holding a real cycle, and the held document. */
export interface HoldWorld {
  /** Base URL of the host under test. */
  readonly origin: string;
  /** The scratch project the host serves, and where the pending record lands. */
  readonly root: string;
  /** The Stack both ingests write to. */
  readonly stackId: string;
  /** The stored state after the seeding ingest and the declaration: what a refusal must not move. */
  readonly before: StackFingerprint;
  /** Absolute path of the document the next ingest will be asked to store. */
  readonly heldSource: string;
}

/**
 * Build the world: ingest the cycle, declare its type acyclic, prepare the document that trips it.
 *
 * The seed's own preconditions are asserted HERE, in the fixture, because every case inherits them
 * and none may skip them: the seeding ingest was admitted and the three edges are STORED.
 *
 * @returns The bound host, the Stack, the frozen fingerprint and the held document's path.
 */
export async function holdWorld(): Promise<HoldWorld> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "wiki-hold-proof-")));
  roots.push(root);
  await mkdir(path.join(root, "sources"), { recursive: true });
  installFetchStub();
  installSuiteDsn();
  const stackId = await createStack();
  // The viewer snapshot resolves the Stack from the ENVIRONMENT (`buildViewerSnapshot` -> the
  // authority resolver), while every mutating request names its own. One value serves both here,
  // and `cleanupProofState` puts the environment back.
  previousStack = process.env["AKS_STACK_ID"];
  installedStack = true;
  process.env["AKS_STACK_ID"] = stackId;
  const handle = await startHost({
    viewerSnapshot: await buildViewerSnapshot(root),
    port: 0,
    projectRoot: root,
  });
  hosts.push(handle);
  const origin = `http://${handle.host}:${handle.port}`;
  const seeded = await ingestOnce(root, origin, stackId, "cycle.md", CYCLE_BODY, CYCLE_ANSWER);
  expect(seeded.status, JSON.stringify(seeded.body)).toBe(200);
  // No declaration is stored yet, so nothing can refuse the compile that stores the three edges.
  const stored = await stackFingerprint(stackId);
  expect(stored.relationships).toBe(3);
  await declareOntology(stackId, CYCLE_ONTOLOGY);
  return {
    origin,
    root,
    stackId,
    before: await stackFingerprint(stackId),
    heldSource: await sourceFile(root, "held.md", SECOND_BODY),
  };
}

/**
 * Ingest the held document once, with its own extraction answer queued.
 *
 * @param world - The built world.
 * @returns What the route answered.
 */
export async function ingestHeld(world: HoldWorld): Promise<WireAnswer> {
  setToolResponse([SECOND_ANSWER]);
  const answered = await postIngest(world.origin, world.stackId, world.heldSource);
  uninstallFetchStub();
  installFetchStub();
  return answered;
}

/**
 * The `pending` payload a refusal carries, or `null` when it held nothing.
 *
 * @param body - The refusal's parsed body.
 * @returns The token and keys the refusal named.
 */
export function pendingOf(body: Record<string, unknown>): { token?: string; resolutionKeys?: string[] } | null {
  return (body["pending"] ?? null) as { token?: string; resolutionKeys?: string[] } | null;
}
