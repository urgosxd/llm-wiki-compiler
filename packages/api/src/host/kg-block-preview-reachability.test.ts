/**
 * @file packages/api/src/host/kg-block-preview-reachability.test.ts
 * @description T3 of `odd/tasks/wiki-medium-only.md` (S2, S6): the pending-resolution surface —
 * `GET /api/ingest/resolutions`, justify, reject and `POST .../{token}/preview` — is REACHABLE from
 * a KG refusal. L13 answered that question by READING (`packages/wiki/src/dimensions/kg/index.ts`
 * keeps `threat` and omits `contradiction`, `review-hold.ts` falls back to the stamped id, so a
 * KG-origin `HIGH` still mints a resolvable token). This file answers it by EXECUTION.
 *
 * ## Why the whole chain, over HTTP, through the real service
 *
 * Every link is asserted on the observable it produces rather than on a call:
 *
 *   1. a `kg`-origin `HIGH` reaching the fold refuses the ingest;
 *   2. the refusal is an `IngestBlockedByThreat` carrying a `pending` token;
 *   3. `pending.resolutionKeys` is NON-EMPTY — the claim L13 makes, and the one that would be
 *      false if the missing `contradiction` produced no key at all;
 *   4. the record it minted is readable back through the store's own read path;
 *   5. `POST /api/ingest/resolutions/{token}/preview` answers 200 for THAT token.
 *
 * `POST /api/ingest` is called on a bound host, so the request path, the api's own 409 mapping and
 * the preview route are the real ones. The service behind it is the real one too: `startHost`'s
 * `dimensionsPort` is the seam the container fills in, and this file fills it with two doubles —
 * nothing is mocked at the `ingestSource` boundary.
 *
 * ## Why the dimensions are doubles, and why their finding shape is not invented
 *
 * No shipped rule declares `HIGH` today: `kg.relationship-cycle`
 * (`packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts`), reached through `lintKgStack`, reports
 * its cycle at `MEDIUM`, so a real KG run blocks only when a finding writes `threat` explicitly.
 * This case still supplies its own finding, shaped by `portFindings` (`dimensions/kg/index.ts`)
 * at the fold: `threat` THROUGH, `contradiction` ABSENT — the absence forcing the `wf:` fallback in
 * `review-hold.ts:147-148`, the branch this file exists to prove by running it.
 */
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildViewerSnapshot } from "@repo/wiki/viewer-snapshot";
import { startHost } from "./server.js";
import type { IngestDimensionsPort } from "./api.js";
import { readPendingResolution } from "../../../wiki/src/services/resolution/pending-store.js";
import type { StoredWikiWrite } from "../../../wiki/src/dimensions/wiki/store-dimension.js";
import type {
  CommittedWrite,
  Dimension,
  DimensionInput,
} from "../../../wiki/src/dimensions/types.js";
import type { LintResult } from "../../../wiki/src/linter/types.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";

/** Enough body to clear the ingest's minimum source length. */
const BODY = "A document whose ingest is asked to write it, long enough to clear the minimum length.";

/** The slug the fake wiki dimension holds, so the pending record carries a real artifact. */
const SLUG = "kg-refused-doc";

/** Every project root this suite created, removed in teardown so no scratch state survives. */
const roots: string[] = [];

useStackEnv("kg-block-preview-reachability");

afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
});

/**
 * One `kg`-origin finding the fold may HOLD: the blocking threat plus the judgement provenance.
 *
 * `threat` is the field `portFindings` forwards (`packages/wiki/src/dimensions/kg/index.ts`), and
 * `tier` is the one it drops and a held block requires — a token names a STORED record, so only a
 * persisted judgement is holdable (`odd/tasks/wiki-hold-structural-refusal.md` S1). This suite is
 * about the pending surface, so its finding is the kind that reaches it; a structural `HIGH` is
 * refused tokenlessly and is proved in `wiki-hold-path-proof.test.ts`.
 *
 * @returns The blocking finding this suite's verdict is formed from.
 */
function kgHighFinding(): LintResult {
  return {
    rule: "kg.fixture-high",
    severity: "error",
    file: "entity:Alpha",
    message: "the graph states a claim the Stack's declaration forbids",
    threat: "HIGH",
    tier: "provider-judgement",
  } as LintResult;
}

/** The prepared write the fake `wiki` dimension holds; the shape `commit` consumes. */
function heldArtifact(input: DimensionInput): StoredWikiWrite {
  return { input, slug: SLUG, writeStatus: "created" };
}

/** A `wiki` dimension that prepares a serializable handle and writes nothing itself. */
function fakeWikiDimension(): Dimension {
  return {
    name: "wiki",
    prepare: async (input: DimensionInput) => ({ unchanged: false, handle: heldArtifact(input) }),
    commit: async (): Promise<CommittedWrite> => ({
      idempotencyKey: "fixture-wiki",
      summary: "wiki:created",
      writeStatus: "created",
    }),
    discard: async (): Promise<void> => undefined,
    forget: async (): Promise<void> => undefined,
  };
}

/** A `kg` dimension whose own lint reports the one finding the blocking tier lives on. */
function fakeKgDimension(): Dimension {
  return {
    name: "kg",
    prepare: async () => ({ unchanged: true, handle: { dimension: "kg" } }),
    commit: async (): Promise<CommittedWrite> => ({
      idempotencyKey: "fixture-kg",
      summary: "kg:committed",
      findings: [kgHighFinding()],
    }),
    discard: async (): Promise<void> => undefined,
    forget: async (): Promise<void> => undefined,
  };
}

/** A scratch project root with one real source file beside it, both removed in teardown. */
async function projectWithSource(): Promise<{ root: string; source: string }> {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kg-reachability-")));
  roots.push(root);
  const source = path.join(root, "incoming-doc.md");
  await writeFile(source, BODY, "utf-8");
  return { root, source };
}

/** What one case is handed: a bound host over a scratch root, and the source it can ingest. */
interface KgBlockContext {
  readonly origin: string;
  readonly root: string;
  readonly source: string;
  readonly stackId: string;
}

/**
 * Run one case against a bound host whose dimensions are the two doubles.
 *
 * @param run - Receives the bound origin and the scratch project; the host is closed afterwards.
 */
async function withKgHost(run: (context: KgBlockContext) => Promise<void>): Promise<void> {
  const { root, source } = await projectWithSource();
  const dimensionsPort: IngestDimensionsPort = {
    resolve: () => [fakeWikiDimension(), fakeKgDimension()],
  };
  const handle = await startHost({
    viewerSnapshot: await buildViewerSnapshot(root),
    port: 0,
    projectRoot: root,
    dimensionsPort,
  });
  try {
    const stackId = process.env.AKS_STACK_ID ?? "";
    await run({ origin: `http://${handle.host}:${handle.port}`, root, source, stackId });
  } finally {
    await handle.close();
  }
}

/** POST one ingest and answer its status and parsed body. */
async function postIngest(
  context: KgBlockContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${context.origin}/api/ingest?stackId=${context.stackId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source: context.source, compile: false }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** The `pending` payload the refusal carries, narrowed after it is asserted present. */
interface PendingPayload {
  readonly token?: string;
  readonly resolutionKeys?: readonly string[];
}

/**
 * Block one ingest and answer the token it minted, asserting the refusal happened at all.
 *
 * @param context - The bound host's context.
 * @returns The `pending` payload of the 409 that refused the run.
 */
async function blockedPending(context: KgBlockContext): Promise<PendingPayload> {
  const { status, body } = await postIngest(context);
  expect(status).toBe(409);
  expect(body["code"]).toBe("ingest_blocked_by_threat");
  const pending = body["pending"] as PendingPayload | null;
  expect(pending, "a KG refusal with no pending payload cannot be answered").not.toBeNull();
  return pending ?? {};
}

describe("a KG-origin HIGH refuses an ingest and leaves a resolvable record (S2)", () => {
  it("names a token and non-empty resolution keys, and the store reads the record back", async () => {
    await withKgHost(async (context) => {
      const pending = await blockedPending(context);

      expect(typeof pending.token).toBe("string");
      expect(pending.token).not.toBe("");
      expect(pending.token).toMatch(/^res_[A-Za-z0-9]+$/);
      // THE CLAIM L13 MAKES, by execution: the finding names no contradiction, so the key is the
      // `wf:` fallback — non-empty all the same, which is what makes the block answerable.
      expect(pending.resolutionKeys?.length ?? 0).toBeGreaterThan(0);
      expect(pending.resolutionKeys?.[0]?.startsWith("wf:")).toBe(true);

      const stored = await readPendingResolution(context.root, pending.token ?? "");
      expect(stored?.status).toBe("pending");
      expect(stored?.stackId).toBe(context.stackId);
      expect(stored?.resolutionKeys).toEqual(pending.resolutionKeys);
    });
  }, 60_000);
});

describe("the preview is reachable from that refusal (S2, S6)", () => {
  it("answers 200 with the token the blocked ingest minted", async () => {
    await withKgHost(async (context) => {
      const pending = await blockedPending(context);

      const res = await fetch(
        `${context.origin}/api/ingest/resolutions/${pending.token}/preview`,
        { method: "POST" },
      );
      const preview = (await res.json()) as { token?: string; status?: string };

      expect(res.status).toBe(200);
      expect(preview.token).toBe(pending.token);
      expect(preview.status).toBe("pending");
    });
  }, 60_000);
});
