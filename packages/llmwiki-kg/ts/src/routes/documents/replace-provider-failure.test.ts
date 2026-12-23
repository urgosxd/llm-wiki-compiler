/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-provider-failure.test.ts
 * @description S1, S2, S4: the provider stage of `PUT /stacks/:stackId/documents/:documentId` answers
 * `503 provider_unavailable` instead of leaking a provider status or a generic 500, and the existing
 * 200/409/422 contracts keep their exact bodies.
 *
 * ## Why the mapping is measured through the route
 *
 * The route harness mounts the router WITHOUT the server's terminal error middleware, so a mapping
 * placed only in `server.ts` is invisible here: a 500 or a provider `401` on the wire is what an
 * unmapped provider failure looks like. Only the `LlmBudgetExhaustedError` case mounts `handleError`,
 * because that error is the documented exception that KEEPS the terminal middleware's `502`.
 *
 * ## Why three ways to answer the provider
 *
 * The shared stub answers the extraction and embedding calls the accepted cases need. The 401 and
 * transport cases need a response the shared stub cannot express (a provider status with a planted
 * secret in its body, and a request that never completes), so they install their own. The malformed
 * embedding payload is answered through the harness's `setEmbeddingResponse` seam instead, so the
 * refusal it pins comes from the EMBEDDING parse and the extraction call still answers normally.
 * That case answers a SHORT vector: before the width rule existed it reached the write transaction
 * and the `vector(768)` column answered `500`, which is the failure the case now pins as `503`. */
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import type { Express } from "express";
import type request from "supertest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  embeddingCalls,
  setEmbeddingResponse,
  setToolFailure,
  setToolResponse,
} from "../../core/extraction-harness.js";
import { computeSha256 } from "../../core/files.js";
import { BUDGET_EXHAUSTED_DETAIL } from "../../core/llm/errors.js";
import { handleError } from "../../server.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  database,
  insertStack,
  skipReason,
  uniqueDomain,
  useDomainPrefix,
} from "../documents-harness.js";
import {
  chunkRows,
  cleanReplaceSuite,
  documentRow,
  edgeRows,
  expectAcceptedReplacement,
  expectMissingFileRefusal,
  freshReplaceApp,
  nodeRows,
  putFile,
  retirementEvents,
  snapshot,
  uploadVia,
  wikiRows,
} from "./replace-harness.js";

useDomainPrefix("replace-provider");

/** The provider budget-exhaustion seam: off for every case but the 502 preservation one. */
const SEAM = vi.hoisted(() => ({ budgetExhausted: false }));

vi.mock("../../core/llm_clients.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../core/llm_clients.js")>();
  return {
    ...actual,
    embedTexts: async (texts: readonly string[]) => {
      if (SEAM.budgetExhausted) {
        throw new actual.LlmBudgetExhaustedError("https://gateway.invalid/v1/chat/completions", 4096);
      }
      return await actual.embedTexts(texts);
    },
  };
});

/** The replacement bytes every case sends. */
const NEW_BODY = "the replacement body\n";

/** One entity the extraction answers for an accepted replacement. */
const ANSWER = { triplets: [], entities: [{ type: "role", name: "replacement" }] };

/** A Stack with one uploaded `.txt` document: the Class I world the provider stage runs on. */
interface World {
  readonly stackId: string;
  readonly id: string;
  readonly storagePath: string;
}

/** A Class I world: the stored bytes exist on disk, so the snapshot covers them too. */
async function world(app: Express): Promise<World> {
  const stackId = await insertStack(uniqueDomain("replace-provider"));
  const uploaded = await uploadVia(app, stackId, "the original body\n", "notes.txt");
  return { stackId, ...uploaded };
}

/** Runs `work` with the named environment variables set, restoring the ambient values after. */
async function withEnv<T>(
  values: Readonly<Record<string, string>>,
  work: () => Promise<T>,
): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(values)) {
    saved.set(name, process.env[name]);
    process.env[name] = value;
  }
  try {
    return await work();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

/** Answers every provider request with one status and body, so a provider status reaches the wire. */
function stubProviderResponse(status: number, body: unknown): void {
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  );
}

/** Asserts one refusal's exact body and that the whole stored world is byte-for-byte unchanged. */
async function expectRefused(
  app: Express,
  target: World,
  status: number,
  expected: Record<string, unknown>,
  filename = "notes.txt",
): Promise<request.Response> {
  const before = await snapshot(target.stackId, target.id, target.storagePath);
  const response = await putFile(app, target.stackId, target.id, NEW_BODY, filename);
  expect(response.status).toBe(status);
  expect(response.body).toEqual(expected);
  expect(await snapshot(target.stackId, target.id, target.storagePath)).toEqual(before);
  return response;
}

/** Seeds one Class II source document: its `storage_path` is an identity, not a file. */
async function classTwoWorld(): Promise<World> {
  const stackId = await insertStack(uniqueDomain("replace-provider-source"));
  const id = randomUUID();
  const storagePath = "text://docs/provider-failure";
  const original = "the original source body\n";
  await withFixtureTenant(database(), { stackId }, (tx) =>
    tx.execute(sql`
      insert into stack_documents (id, stack_id, filename, storage_path, size_bytes, source_hash)
      values (${id}::uuid, ${stackId}, 'Guide', ${storagePath},
              ${Buffer.byteLength(original)}, ${computeSha256(Buffer.from(original))})
    `),
  );
  return { stackId, id, storagePath };
}

/**
 * The rows a Class II refusal must leave unchanged: what `snapshot` compares EXCEPT the file hash,
 * which cannot be computed for a source identity because a Class II document has no file on disk.
 */
async function classTwoState(doc: World): Promise<Record<string, unknown>> {
  return {
    documentId: doc.id,
    doc: await documentRow(doc.stackId, doc.id),
    chunks: await chunkRows(doc.stackId, doc.id),
    nodes: await nodeRows(doc.stackId),
    relations: await edgeRows(doc.stackId),
    events: await retirementEvents(doc.stackId),
    wikiSources: await wikiRows(doc.stackId),
  };
}

let app: Express;

beforeEach(async () => {
  app = await freshReplaceApp();
});

afterEach(async () => {
  SEAM.budgetExhausted = false;
  await cleanReplaceSuite();
});

it.skipIf(skipReason !== false)("S1(i): an empty provider variable answers 503 provider_unavailable", async () => {
  const target = await world(app);
  const callsBefore = embeddingCalls();
  await withEnv({ GATEWAY_EMBEDDINGS_API_KEY: "", GATEWAY_API_KEY: "" }, async () => {
    await expectRefused(app, target, 503, {
      detail: "Provider is not configured: GATEWAY_EMBEDDINGS_API_KEY is empty. Set it and retry.",
      code: "provider_unavailable",
    });
  });
  expect(embeddingCalls()).toBe(callsBefore);
});

it.skipIf(skipReason !== false)("S1(iii): a provider HTTP 500 answers 503 provider_unavailable", async () => {
  const target = await world(app);
  setToolFailure();
  await expectRefused(app, target, 503, {
    detail: "The provider answered HTTP 500: stub failure.",
    code: "provider_unavailable",
  });
});

it.skipIf(skipReason !== false)("S1(iii): a provider 401 answers 503 and leaks no planted secret", async () => {
  const target = await world(app);
  const planted = "sk-test-planted-secret";
  stubProviderResponse(401, {
    error: {
      message: `rejected key ${planted} (credential https://user:${planted}@gateway.invalid/v1)`,
    },
  });
  const response = await withEnv({ GATEWAY_EMBEDDINGS_API_KEY: planted }, () =>
    expectRefused(app, target, 503, {
      detail: "The provider answered HTTP 401: rejected key [REDACTED] (credential ).",
      code: "provider_unavailable",
    }),
  );
  expect(JSON.stringify(response.body)).not.toContain(planted);
  expect(JSON.stringify(response.body)).not.toContain("gateway.invalid");
});

it.skipIf(skipReason !== false)("S1(ii): a provider transport failure answers 503 provider_unavailable", async () => {
  const target = await world(app);
  vi.stubGlobal("fetch", async () => {
    throw new Error("connect ECONNREFUSED 127.0.0.1:1");
  });
  await expectRefused(app, target, 503, {
    detail: "The provider call failed: connect ECONNREFUSED 127.0.0.1:1.",
    code: "provider_unavailable",
  });
});

it.skipIf(skipReason !== false)("S1(ii): a short embedding vector answers 503 provider_unavailable", async () => {
  const target = await world(app);
  setEmbeddingResponse(() => ({ data: [{ index: 0, embedding: [1, 2] }] }));
  const response = await expectRefused(app, target, 503, {
    detail: "The provider call failed: returned a 2-dimensional embedding where 768 were expected.",
    code: "provider_unavailable",
  });
  expect(response.body.detail.startsWith("The provider call failed: ")).toBe(true);
  expect(JSON.stringify(response.body)).not.toContain("gateway.invalid");
  expect(JSON.stringify(response.body)).not.toContain("test-key-not-a-credential");
});

it.skipIf(skipReason !== false)("S1(iv): LlmBudgetExhaustedError keeps the terminal 502 detail shape", async () => {
  const target = await world(app);
  app.use(handleError);
  SEAM.budgetExhausted = true;
  const before = await snapshot(target.stackId, target.id, target.storagePath);
  const response = await putFile(app, target.stackId, target.id, NEW_BODY, "notes.txt");
  expect(response.status).toBe(502);
  expect(response.body).toEqual({ detail: BUDGET_EXHAUSTED_DETAIL });
  expect(await snapshot(target.stackId, target.id, target.storagePath)).toEqual(before);
});

it.skipIf(skipReason !== false)("S4: an accepted replacement still answers the exact 200 body", async () => {
  const target = await world(app);
  setToolResponse([ANSWER]);
  await expectAcceptedReplacement(app, target, NEW_BODY, "notes.txt");
});

it.skipIf(skipReason !== false)("S4: a different extension still answers 409 extension_mismatch", async () => {
  const target = await world(app);
  await expectRefused(
    app,
    target,
    409,
    {
      detail: "Replacement file extension does not match the stored document extension",
      code: "extension_mismatch",
    },
    "notes.md",
  );
});

it.skipIf(skipReason !== false)("S4: a Class II document with no wiki row still answers 409 source_not_updatable", async () => {
  const doc = await classTwoWorld();
  const before = await classTwoState(doc);
  const response = await putFile(app, doc.stackId, doc.id, NEW_BODY, "guide.md");
  expect(response.status).toBe(409);
  expect(response.body).toEqual({
    detail: `Source document ${doc.id} has no live wiki corpus row: the replacement bytes have nowhere to be persisted`,
    code: "source_not_updatable",
  });
  expect(await classTwoState(doc)).toEqual(before);
  expect(embeddingCalls()).toBe(0);
});

it.skipIf(skipReason !== false)("S4: a missing file field still answers 422 invalid_file", async () => {
  const target = await world(app);
  await expectMissingFileRefusal(app, target);
});
