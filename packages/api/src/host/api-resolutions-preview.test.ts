/**
 * @file packages/api/src/host/api-resolutions-preview.test.ts
 * @description S2, S3 and S5 of `odd/tasks/job-lint-and-artifact-preview.md`: the read-only preview a
 * human sees before deciding a held ingest, and the refusals it answers with.
 *
 * ## Why the assertions go through a bound host and real requests
 *
 * As in `api-resolutions.test.ts`: the requirement is a WIRE contract, so every case starts the real
 * host over a scratch project, sends a real request to the bound port, and asserts the status code
 * and the parsed body. The fixtures, the host bootstrap and the body readers come from
 * `api-resolutions-harness.ts`, which is why this file is the part that stayed small when the two
 * surfaces were split.
 *
 * ## What the preview case measures
 *
 * "The handler contains no write" is not observable from outside, so the suite measures three
 * effects instead: the record's `status`, the record file's SHA-256, and the row counts of the two
 * tables a held commit writes. A preview must move none of them, and the `justify` case below shows
 * that all three do move when a token is decided — which is what keeps the silence meaningful.
 *
 * WHAT THIS FILE DOES NOT PROVE. Each case starts its own host over its own scratch root, so the
 * read-only case and that `justify` case are DIFFERENT tokens: the control proves the instruments
 * are live, NOT that they were live on the token the read-only case measured. The strict proof —
 * one token, one root, a fingerprint of the whole tree and the row count of every `wiki.*` table,
 * then a `justify` of that same token — is `test/services/preview-readonly.test.ts`.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { createClient, createDatabase } from "@repo/kg/db";
import { describe, expect, it } from "vitest";
import type { FindingRemediation } from "../../../wiki/src/linter/remediation.js";
import { findAcceptance } from "../../../wiki/src/services/resolution/acceptance-store.js";
import {
  isExpired,
  markPendingResolutionStatus,
  readPendingResolution,
  resolvePendingResolutionTtlMs,
} from "../../../wiki/src/services/resolution/pending-store.js";
import type { PendingResolution } from "../../../wiki/src/services/resolution/types.js";
import {
  PENDING_RESOLUTIONS_DIR,
  PENDING_RESOLUTION_TTL_ENV_VAR,
} from "../../../wiki/src/utils/constants.js";
import { DATABASE_URL } from "../../../../test/fixtures/kg-postgres.js";
import {
  bodyOf,
  entriesIn,
  heldFor,
  UNKNOWN_TOKEN,
  useResolutionsEnv,
  WIRE_ARTIFACT,
  WIRE_MOTIVE,
  WIRE_REMEDIATION,
  withHost,
  type HostContext,
} from "./api-resolutions-harness.js";

useResolutionsEnv("host-api-resolutions-preview");

/** The bytes of a record file, as a digest no assertion has to read. */
async function recordDigest(root: string, token: string): Promise<string> {
  const absolute = path.join(root, PENDING_RESOLUTIONS_DIR, `${token}.json`);
  return createHash("sha256").update(await readFile(absolute)).digest("hex");
}

/**
 * One held record and the digest of its file: the pair every read-only case starts from.
 *
 * @param context - The bound host's scratch project and Stack.
 * @param held - The block instant and TTL environment, when a case needs to age the record.
 * @returns The record, and the SHA-256 of the file that holds it.
 */
async function heldWithDigest(
  context: HostContext,
  held?: { readonly env: NodeJS.ProcessEnv; readonly now: Date },
): Promise<{ readonly record: PendingResolution; readonly digest: string }> {
  const record = await heldFor(context.root, context.stackId, held);
  return { record, digest: await recordDigest(context.root, record.token) };
}

/** POST a preview of one token, answered as its status and parsed body. */
async function previewOf(context: HostContext, token: string) {
  const res = await context.send(`/api/ingest/resolutions/${token}/preview`, undefined);
  return { status: res.status, body: await bodyOf(res) };
}

/** Assert that a preview answered with the module's own refusal envelope and reason. */
function expectRefusal(
  refusal: { readonly status: number; readonly body: Record<string, unknown> },
  status: number,
  reason: string,
): void {
  expect(refusal.status).toBe(status);
  expect(refusal.body["code"]).toBe("resolution_refused");
  expect(refusal.body["reason"]).toBe(reason);
}

/**
 * The whole answer a preview of one held record must carry: the record, the Stack, the block's
 * instant and lifetime, the per-finding change, and the held write's slug — never its input (S2, S3).
 *
 * @param body - The parsed preview body.
 * @param context - The bound host's Stack, which the answer must name.
 * @param record - The record the preview answered about.
 */
function expectPreviewAnswer(
  body: Record<string, unknown>,
  context: HostContext,
  record: PendingResolution,
): void {
  expect(body).toEqual({
    token: record.token,
    stackId: context.stackId,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    status: "pending",
    resolutionKeys: record.resolutionKeys,
    evidenceFingerprints: record.evidenceFingerprints,
    remediation: WIRE_REMEDIATION,
    artifact: { slug: WIRE_ARTIFACT.slug, writeStatus: WIRE_ARTIFACT.writeStatus },
  });
}

/**
 * How many rows the two tables a held commit writes hold for one Stack.
 *
 * Filtered by `stack_id` in SQL rather than by a tenant policy: the test role OWNS these tables,
 * so a plain count is not narrowed by `set_config`, and an unscoped query would silently return
 * every Stack's rows in the run database.
 *
 * @param stackId - The Stack to count.
 * @returns The row count per table.
 */
async function rowsWrittenBy(stackId: string): Promise<{ readonly pages: number; readonly sources: number }> {
  const client = createClient(DATABASE_URL, 5);
  try {
    const db = createDatabase(client);
    const pages = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from wiki.pages where stack_id = ${stackId}::uuid`,
    );
    const sources = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from wiki.source_documents where stack_id = ${stackId}::uuid`,
    );
    return { pages: Number(pages[0]?.n ?? 0), sources: Number(sources[0]?.n ?? 0) };
  } finally {
    await client.end({ timeout: 10 });
  }
}

/**
 * Assert that a preview moved nothing: the record's status, its bytes, the wiki rows, the sources
 * directory and the acceptance store all stand as they did before it (S2).
 *
 * @param context - The bound host's scratch project and Stack.
 * @param record - The record the preview answered about.
 * @param digest - The SHA-256 the record file had before the preview.
 * @param rows - The wiki row counts taken before the preview.
 */
async function expectNothingMoved(
  context: HostContext,
  record: PendingResolution,
  digest: string,
  rows: { readonly pages: number; readonly sources: number },
): Promise<void> {
  expect((await readPendingResolution(context.root, record.token))?.status).toBe("pending");
  expect(await recordDigest(context.root, record.token)).toBe(digest);
  expect(await rowsWrittenBy(context.stackId)).toEqual(rows);
  expect(await entriesIn(context.root, "sources")).toEqual([]);
  expect(await findAcceptance(context.root, context.stackId, record.resolutionKeys[0] ?? "")).toBeNull();
}

/**
 * Assert that a `justify` moved all three signals, so the silence `expectNothingMoved` measures is
 * a property of the preview and not of a blind instrument (S2).
 *
 * @param context - The bound host's scratch project and Stack.
 * @param record - The record that was justified.
 * @param digest - The SHA-256 the record file had before the decision.
 */
async function expectAllThreeMoved(
  context: HostContext,
  record: PendingResolution,
  digest: string,
): Promise<void> {
  expect((await readPendingResolution(context.root, record.token))?.status).toBe("resolved");
  expect(await recordDigest(context.root, record.token)).not.toBe(digest);
  expect(await rowsWrittenBy(context.stackId)).toEqual({ pages: 1, sources: 1 });
  expect(await findAcceptance(context.root, context.stackId, record.resolutionKeys[0] ?? "")).not.toBeNull();
}

describe("the preview shows what is being justified (S2, S3)", () => {
  it("answers the question, the evidence and the held write, and echoes no source document", async () => {
    await withHost(async (context) => {
      const { record } = await heldWithDigest(context);

      const res = await context.send(`/api/ingest/resolutions/${record.token}/preview`, undefined);
      const raw = await res.clone().text();
      const body = await bodyOf(res);

      expect(res.status).toBe(200);
      expectPreviewAnswer(body, context, record);
      // The finding, the location it was reported at and the fix all travel: an id alone is not a
      // preview (S3), and `whatIsWrong` carries both the place and the rule's own message.
      const remediation = body["remediation"] as readonly FindingRemediation[];
      expect(remediation[0]?.whatIsWrong).toContain("sources/superseded-claim.md:4");
      expect(remediation[0]?.whatIsWrong).not.toBe(remediation[0]?.whatMustChange);
      // The caller's OWN source document is not echoed back (S5), by name or by content.
      expect(raw).not.toContain('"input"');
      expect(raw).not.toContain("supersedes the contested claim");
    });
  }, 30_000);

  it("leaves the status, the record bytes and the wiki rows exactly as it found them", async () => {
    await withHost(async (context) => {
      const { record, digest } = await heldWithDigest(context);
      const rowsBefore = await rowsWrittenBy(context.stackId);

      const refusal = await previewOf(context, record.token);

      expect(refusal.status).toBe(200);
      expect(rowsBefore).toEqual({ pages: 0, sources: 0 });
      await expectNothingMoved(context, record, digest, rowsBefore);
    });
  }, 30_000);

  it("moves all three for its own token, so the instruments above are live", async () => {
    await withHost(async (context) => {
      const { record, digest } = await heldWithDigest(context);

      const res = await context.send(`/api/ingest/resolutions/${record.token}/justify`, { motive: WIRE_MOTIVE });

      expect(res.status).toBe(200);
      await expectAllThreeMoved(context, record, digest);
    });
  }, 30_000);
});

describe("a token the preview cannot answer (S2)", () => {
  it("answers an unknown token with 404 under the module's own refusal envelope", async () => {
    await withHost(async (context) => {
      const refusal = await previewOf(context, UNKNOWN_TOKEN);

      expectRefusal(refusal, 404, "unresolvable-record");
      expect(refusal.body["message"]).toContain("it holds no artifact");
    });
  }, 30_000);

  it("answers a malformed token the way the decision routes do, and creates nothing", async () => {
    await withHost(async (context) => {
      const { record } = await heldWithDigest(context);

      const refusal = await previewOf(context, "bad.token");

      expectRefusal(refusal, 400, "malformed-token");
      expect(await entriesIn(context.root, PENDING_RESOLUTIONS_DIR)).toEqual([`${record.token}.json`]);
      expect(await rowsWrittenBy(context.stackId)).toEqual({ pages: 0, sources: 0 });
    });
  }, 30_000);

  it("answers an expired record with 409 expired, and keeps it on disk for the sweep", async () => {
    await withHost(async (context) => {
      const ttlEnv = { [PENDING_RESOLUTION_TTL_ENV_VAR]: "1" };
      const { record } = await heldWithDigest(context, { env: ttlEnv, now: new Date(Date.now() - 10_000) });
      expect(isExpired(record)).toBe(true);
      expect(resolvePendingResolutionTtlMs(ttlEnv)).toBe(1);

      const refusal = await previewOf(context, record.token);

      expectRefusal(refusal, 409, "expired");
      expect((await readPendingResolution(context.root, record.token))?.status).toBe("pending");
    });
  }, 30_000);

  it("answers a record that already carries a decision with 409 not-pending", async () => {
    await withHost(async (context) => {
      const { record } = await heldWithDigest(context);
      await markPendingResolutionStatus(context.root, record.token, "rejected");

      const refusal = await previewOf(context, record.token);

      expectRefusal(refusal, 409, "not-pending");
      expect(refusal.body["message"]).toContain("rejected");
    });
  }, 30_000);
});
