/**
 * @file packages/api/src/host/api-source-retraction-auth.test.ts
 * @description The KG app refused an unauthenticated DELETE under `/stacks` at base
 * (`packages/llmwiki-kg/ts/src/auth.ts:63`, `router.use(deps.apiKey)`); the compiler host's
 * interception claims that path BEFORE the graph hand-off, so it has to apply the same guard or it
 * silently hands every `/stacks/:id/sources/:identity` deletion to a caller with no credential.
 *
 * ## Why the key is installed before any import
 *
 * The guard is `createRequireApiKey(config)` bound to the KG's module-level config singleton, parsed
 * from the environment when that module is first imported. `vi.hoisted` runs before the import
 * graph, which is the only way to have a configured key rather than the fail-open default — so it
 * stays in THIS file even though the host lifecycle moved to `test/fixtures/host-retraction.js`.
 *
 * ## Why both cases exist
 *
 * A refusal alone cannot tell a correct guard from a guard that refuses everything, so the second
 * case presents the key and asserts the route still works. The no-key pass-through — the behaviour
 * every other focused suite exercises — is not re-asserted here.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { isSettled } from "@repo/wiki/job-registry";
import type { IngestJob } from "@repo/wiki/job-types";
import {
  cleanupRetractionHosts,
  deleteSource,
  documentsFor,
  seedDocumentRow,
  startRetractionHost,
  type HostWorld,
} from "../../../../test/fixtures/host-retraction.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";

// BEFORE any module reads the KG config: `requireApiKey` is bound to that singleton.
vi.hoisted(() => {
  process.env["AKS_API_KEY"] = "retraction-auth-test-key";
});

useStackEnv("api-source-retraction-auth");

/** The identity both cases name. */
const IDENTITY = "notes/auth.md";

afterEach(cleanupRetractionHosts);

/** Wait, bounded, until the reconciliation job a 202 named stops moving. */
async function settle(world: HostWorld, jobId: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const res = await fetch(`${world.origin}/api/ingest/jobs/${jobId}?stackId=${world.stackId}`);
    const job = (await res.json()) as Record<string, unknown>;
    if (isSettled(job as unknown as IngestJob) || Date.now() > deadline) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe("the retraction route keeps the KG app's api-key guard (V1)", () => {
  it("refuses an unauthenticated DELETE and leaves the row in place", async () => {
    await seedDocumentRow(IDENTITY, `h-${crypto.randomUUID()}`);
    const world = await startRetractionHost("e7-auth-");

    const answer = await deleteSource(world, IDENTITY);

    expect(answer.status).toBe(401);
    expect(answer.body).toEqual({
      detail: "Invalid or missing API key. Provide it in the X-API-Key header.",
    });
    expect(await documentsFor(IDENTITY)).toBe(1);
  });

  it("admits the caller that presents the configured key", async () => {
    await seedDocumentRow(IDENTITY, `h-${crypto.randomUUID()}`);
    const world = await startRetractionHost("e7-auth-");

    const answer = await deleteSource(world, IDENTITY, "retraction-auth-test-key");

    expect(answer.status).toBe(202);
    expect(await documentsFor(IDENTITY)).toBe(0);
    await settle(world, String(answer.body["jobId"]));
  });
});
