/**
 * @file packages/api/src/host/api-resolutions.test.ts
 * @description T7b of `odd/tasks/lint-resolution-store.md` (S1-S4): the HTTP surface a human uses to
 * answer a blocked ingest, and the 409 that tells a client the block is answerable at all.
 *
 * ## Why the assertions go through a bound host and real requests
 *
 * The requirement is a WIRE contract: a client learns the status, the body shape and the token from
 * bytes, not from a handler's return value. So every case starts the real host (`startHost`), sends
 * a real request to the bound port, and asserts the status code and the parsed body. A direct call
 * into the route function could pass while the mount that owns the path still answered 404.
 *
 * ## Why a blocked ingest is INJECTED at the service seam
 *
 * A production rule DOES declare `HIGH` — `kg.relationship-cycle` in
 * `packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts` via `lintKgStack`; only a written `threat`
 * reaches it, never inferred from `severity`. This file measures the route mapping — status, body,
 * busy and ordinary-failure branches — so `ingestSource` is replaced by a REAL
 * `IngestBlockedByThreat` on a store-built `pending` record; a provoked cyclic KG stack would measure the detector, not the route.
 *
 * ## Why the justify case asserts the FILE
 *
 * "If the human justifies, it commits" (S2). The commit is the wiki dimension's own row write plus
 * its `sources/<slug>.md` projection, so the held document appearing on disk byte for byte is the
 * commit; a mock there would only prove that a mock was called. The held body is deliberately
 * eccentric, so it cannot have been reproduced by a re-run compile (S11).
 *
 * ## The read-only preview, and why it is measured the same way (S2, S3, S5 of
 * `job-lint-and-artifact-preview.md`)
 *
 * `POST /api/ingest/resolutions/{token}/preview` answers what a held artifact would commit, before
 * the decision. "The handler contains no write" is not observable from outside, so the suite
 * measures three effects instead: the record's `status`, the record file's SHA-256, and the row
 * counts of the two tables a held commit writes. A preview must move none of them, and the
 * `justify` case below shows that all three do move when a token is decided.
 *
 * WHAT THIS FILE DOES NOT PROVE. Each case starts its own host over its own scratch root, so the
 * read-only case and that `justify` case are DIFFERENT tokens: the control proves the instruments
 * are live, NOT that they were live on the token the read-only case measured. The strict proof —
 * one token, one root, a fingerprint of the whole tree and the row count of every `wiki.*` table,
 * then a `justify` of that same token — is `test/services/preview-readonly.test.ts`.
 *
 * The KG's enforcement suites compare `stackFingerprint`
 * (`packages/llmwiki-kg/ts/src/routes/ingest-harness.ts:334`), which provisions ANOTHER package's
 * database and Express app at import time, so it is not reachable from a host-side suite. What is
 * reachable is what is used here: status, bytes, and two row counts.
 */
import { createHash } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { createClient, createDatabase } from "@repo/kg/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildViewerSnapshot } from "@repo/wiki/viewer-snapshot";
import { LockBusyError } from "@repo/wiki/utils-lock";
import { startHost } from "./server.js";
import { IngestBlockedByThreat } from "../../../wiki/src/dimensions/coordinator.js";
import type { StoredWikiWrite } from "../../../wiki/src/dimensions/wiki/store-dimension.js";
import type { FindingRemediation } from "../../../wiki/src/linter/remediation.js";
import type { LintResult } from "../../../wiki/src/linter/types.js";
import { findAcceptance } from "../../../wiki/src/services/resolution/acceptance-store.js";
import {
  createPendingResolution,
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
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";
import { scratchProjectRoot } from "../../../../test/fixtures/host-scratch.js";
import { DATABASE_URL } from "../../../../test/fixtures/kg-postgres.js";

/** The refusal the mocked ingest raises, while a case asks for one. */
const block = vi.hoisted(() => ({ error: null as Error | null }));

vi.mock("@repo/wiki/ingest-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@repo/wiki/ingest-service")>();
  return {
    ...actual,
    ingestSource: (...args: Parameters<typeof actual.ingestSource>) =>
      block.error === null ? actual.ingestSource(...args) : Promise.reject(block.error),
  };
});

/** What the wire decision states as its reason; a blank motive is refused before the store. */
const WIRE_MOTIVE = "release 4.2 supersedes the claim the blocked document restates";
/** The held document, deliberately unlike anything a compile would regenerate (S11). */
const WIRE_DOCUMENT = "---\ntitle: Superseded Claim\n---\n\nrelease 4.2 supersedes the contested claim\n";
/** The prepared write the record holds, replayed verbatim by the commit (S8). */
const WIRE_ARTIFACT: StoredWikiWrite = {
  input: {
    source: "https://example.test/superseded",
    title: "Superseded Claim",
    document: WIRE_DOCUMENT,
    body: "release 4.2 supersedes the contested claim",
  },
  slug: "superseded-claim",
  writeStatus: "created",
};
/** The per-finding text the record carries to the decision surface (S9). */
const WIRE_REMEDIATION: readonly FindingRemediation[] = [
  {
    findingId: "wf:0000000000000f01",
    whatIsWrong:
      "the blocked document restates a claim that release 4.2 has superseded " +
      "Reported at sources/superseded-claim.md:4: the document restates a superseded claim",
    whatMustChange: "replace the restated claim with the current one, then re-ingest the document",
  },
];
/** The blocking finding the injected refusal names: a fixture of what `kg.relationship-cycle` writes, today's only route to `HIGH`. */
const WIRE_FINDING: LintResult = {
  rule: "fixture-high-threat",
  severity: "error",
  file: "sources/superseded-claim.md",
  message: "the blocked document restates a superseded claim",
  threat: "HIGH",
};
/** A token that is a valid filename, so only a record's CONTENT can be what refuses it. */
const UNKNOWN_TOKEN = "res_00000000000000000000000000";
/** Every project root this suite created, removed in teardown. */
const roots: string[] = [];

useStackEnv("host-api-resolutions");

afterEach(async () => {
  block.error = null;
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A bound host's fetcher, as `withHost` hands it over. */
type Fetcher = (route: string, init?: RequestInit) => Promise<Response>;

/** What one case is handed: a scratch project, the Stack, and the host's fetchers. */
interface HostContext {
  /** The project root the host serves. */
  readonly root: string;
  /** The Stack the harness installed for this case. */
  readonly stackId: string;
  /** Plain GET. */
  readonly get: Fetcher;
  /** JSON POST; a string body is sent verbatim, which is how a malformed body is produced. */
  readonly send: (route: string, body: unknown) => Promise<Response>;
}

/**
 * Run one case against a bound host over a fresh project root, closing it afterwards.
 *
 * The root is registered for teardown before the host is built, so a host that fails to bind still
 * leaves nothing behind.
 *
 * @param run - Receives the scratch context; the host is closed even when the case throws.
 */
async function withHost(run: (context: HostContext) => Promise<void>): Promise<void> {
  const root = await scratchProjectRoot("host-resolutions-");
  roots.push(root);
  const handle = await startHost({
    viewerSnapshot: await buildViewerSnapshot(root), port: 0, projectRoot: root,
  });
  const origin = `http://${handle.host}:${handle.port}`;
  const get: Fetcher = (route, init) => fetch(`${origin}${route}`, init);
  const send = (route: string, body: unknown) =>
    get(route, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  try {
    await run({ root, stackId: process.env.AKS_STACK_ID ?? "", get, send });
  } finally {
    await handle.close();
  }
}

/** One blocked ingest, created through the store's own creation path. */
async function heldFor(
  root: string,
  stackId: string,
  held?: { readonly env: NodeJS.ProcessEnv; readonly now: Date },
) {
  return createPendingResolution({
    root,
    stackId,
    resolutionKeys: ["wf:0000000000000f01"],
    evidenceFingerprints: [""],
    findingIds: ["wf:0000000000000f01"],
    remediation: WIRE_REMEDIATION,
    artifact: WIRE_ARTIFACT,
    ...(held === undefined ? {} : { env: held.env, now: held.now }),
  });
}

/** The sorted entries of one directory under the project, or none when it does not exist. */
async function entriesIn(root: string, relative: string): Promise<readonly string[]> {
  return [...(await readdir(path.join(root, relative)).catch(() => [] as string[]))].sort();
}

/** One JSON body, read once so a case can assert several fields of it. */
async function bodyOf(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

/** The nested error envelope every `writeJsonError` refusal carries. */
function errorEnvelopeOf(body: Record<string, unknown>): { code?: string; message?: string } {
  return (body["error"] ?? {}) as { code?: string; message?: string };
}

/** POST one ingest through the mocked service, answered as its status and parsed body. */
async function postIngest(context: HostContext) {
  const res = await context.send(`/api/ingest?stackId=${context.stackId}`, {
    source: "https://example.test/superseded",
  });
  return { status: res.status, body: await bodyOf(res) };
}

describe("a blocked ingest is a 409 a client can act on (S1, S4)", () => {
  it("answers the token and the per-finding change", async () => {
    await withHost(async (context) => {
      const record = await heldFor(context.root, context.stackId);
      block.error = new IngestBlockedByThreat({ decision: "review", causes: [WIRE_FINDING] }, [], {
        token: record.token,
        resolutionKeys: record.resolutionKeys,
        remediation: WIRE_REMEDIATION,
      });

      const { status, body } = await postIngest(context);

      expect(status).toBe(409);
      expect(body["code"]).toBe("ingest_blocked_by_threat");
      const pending = body["pending"] as { token?: string; remediation?: readonly FindingRemediation[] };
      expect(pending.token).toBe(record.token);
      expect(pending.remediation?.[0]?.whatIsWrong).not.toBe(pending.remediation?.[0]?.whatMustChange);
    });
  }, 30_000);

  it("keeps 409 with a null pending when nothing was held", async () => {
    await withHost(async (context) => {
      block.error = new IngestBlockedByThreat({ decision: "review", causes: [WIRE_FINDING] }, []);

      const { status, body } = await postIngest(context);

      // The block is real even with nothing held: `null`, never an omitted field.
      expect(status).toBe(409);
      expect(body["code"]).toBe("ingest_blocked_by_threat");
      expect(body["pending"]).toBeNull();
    });
  }, 30_000);
});

describe("the two pre-existing throw branches are unchanged (PRESERVE)", () => {
  it("keeps busy at 409 and an ordinary failure at 500", async () => {
    await withHost(async (context) => {
      block.error = new LockBusyError(0);
      const busy = await postIngest(context);
      expect(busy.status).toBe(409);
      expect(errorEnvelopeOf(busy.body).code).toBe("busy");

      block.error = new Error("boom");
      const failed = await postIngest(context);
      expect(failed.status).toBe(500);
      expect(errorEnvelopeOf(failed.body)).toEqual({ code: "internal_error", message: "boom" });
    });
  }, 30_000);
});

describe("the pending list a surface reads (S4)", () => {
  it("returns the waiting record and never the held artifact", async () => {
    await withHost(async ({ root, stackId, get }) => {
      const record = await heldFor(root, stackId);

      const res = await get(`/api/ingest/resolutions?stackId=${stackId}`);
      const raw = await res.clone().text();
      const body = await bodyOf(res);

      expect(res.status).toBe(200);
      expect(body["pending"]).toEqual([
        {
          token: record.token,
          stackId,
          createdAt: record.createdAt,
          expiresAt: record.expiresAt,
          resolutionKeys: record.resolutionKeys,
          findingIds: record.findingIds,
          remediation: WIRE_REMEDIATION,
        },
      ]);
      expect(raw).not.toContain("artifact");
      expect(raw).not.toContain("supersedes the contested claim");
    });
  }, 30_000);

  it("refuses a listing that names no Stack", async () => {
    await withHost(async ({ get }) => {
      const res = await get("/api/ingest/resolutions");
      expect(res.status).toBe(400);
      expect(errorEnvelopeOf(await bodyOf(res)).code).toBe("invalid_request");
    });
  }, 30_000);
});

describe("justify commits the held artifact exactly once (S2)", () => {
  it("publishes the held document and refuses the second decision", async () => {
    await withHost(async ({ root, stackId, send }) => {
      const record = await heldFor(root, stackId);
      const route = `/api/ingest/resolutions/${record.token}/justify`;

      const res = await send(route, { motive: WIRE_MOTIVE });
      const body = await bodyOf(res);

      expect(res.status).toBe(200);
      expect(body["outcome"]).toBe("justified");
      expect(await readFile(String(body["artifactPath"]), "utf-8")).toBe(WIRE_DOCUMENT);
      expect(await entriesIn(root, "sources")).toEqual(["superseded-claim.md"]);
      expect((await readPendingResolution(root, record.token))?.status).toBe("resolved");

      const second = await send(route, { motive: "a second decision" });
      const refusal = await bodyOf(second);

      expect(second.status).toBe(409);
      expect(refusal["code"]).toBe("resolution_refused");
      expect(refusal["reason"]).toBe("not-pending");
      // The refusal happens before any commit: the published document is still the only one.
      expect(await entriesIn(root, "sources")).toEqual(["superseded-claim.md"]);
    });
  }, 30_000);
});

describe("reject publishes nothing and names what must change (S3)", () => {
  it("answers the per-finding change and writes no document", async () => {
    await withHost(async ({ root, stackId, send }) => {
      const record = await heldFor(root, stackId);

      const res = await send(`/api/ingest/resolutions/${record.token}/reject`, { motive: WIRE_MOTIVE });
      const body = await bodyOf(res);

      expect(res.status).toBe(200);
      expect(body["outcome"]).toBe("rejected");
      const remediation = body["remediation"] as readonly FindingRemediation[];
      expect(remediation[0]).toEqual(WIRE_REMEDIATION[0]);
      expect(String(body["nextStep"])).toContain("re-ingest");
      expect(await entriesIn(root, "sources")).toEqual([]);
      expect(await findAcceptance(root, stackId, record.resolutionKeys[0] ?? "")).toBeNull();
      expect((await readPendingResolution(root, record.token))?.status).toBe("rejected");
    });
  }, 30_000);
});

describe("a token that names nothing is refused by name (S2, S3)", () => {
  it("answers a malformed token with 400 and creates nothing", async () => {
    await withHost(async ({ root, stackId, send }) => {
      const record = await heldFor(root, stackId);

      const res = await send("/api/ingest/resolutions/bad.token/reject", { motive: WIRE_MOTIVE });
      const body = await bodyOf(res);

      expect(res.status).toBe(400);
      expect(body["code"]).toBe("resolution_refused");
      expect(body["reason"]).toBe("malformed-token");
      expect(await entriesIn(root, PENDING_RESOLUTIONS_DIR)).toEqual([`${record.token}.json`]);
      expect(await entriesIn(root, "sources")).toEqual([]);
    });
  }, 30_000);

  it("answers an unknown token with 404", async () => {
    await withHost(async ({ send }) => {
      const res = await send(`/api/ingest/resolutions/${UNKNOWN_TOKEN}/justify`, { motive: WIRE_MOTIVE });
      const body = await bodyOf(res);

      expect(res.status).toBe(404);
      expect(body["code"]).toBe("resolution_refused");
      expect(body["reason"]).toBe("unresolvable-record");
    });
  }, 30_000);
});

describe("a decision that states no motive is refused before the store (S2, S3)", () => {
  it("refuses a non-object body and a blank motive, leaving the record pending", async () => {
    await withHost(async ({ root, stackId, send }) => {
      const record = await heldFor(root, stackId);
      const route = `/api/ingest/resolutions/${record.token}/reject`;

      for (const body of ["not-an-object", {}, { motive: "   " }] as const) {
        const res = await send(route, body);
        expect(res.status).toBe(400);
        expect(errorEnvelopeOf(await bodyOf(res)).code).toBe("invalid_request");
      }
      expect((await readPendingResolution(root, record.token))?.status).toBe("pending");
      expect(await entriesIn(root, "sources")).toEqual([]);
    });
  }, 30_000);
});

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

describe("the preview shows what is being justified (S2, S3)", () => {
  it("answers the question, the evidence and the held write, and echoes no source document", async () => {
    await withHost(async (context) => {
      const { record } = await heldWithDigest(context);

      const res = await context.send(`/api/ingest/resolutions/${record.token}/preview`, undefined);
      const raw = await res.clone().text();
      const body = await bodyOf(res);

      expect(res.status).toBe(200);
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
      expect((await readPendingResolution(context.root, record.token))?.status).toBe("pending");
      expect(await recordDigest(context.root, record.token)).toBe(digest);
      expect(await rowsWrittenBy(context.stackId)).toEqual(rowsBefore);
      expect(await entriesIn(context.root, "sources")).toEqual([]);
      expect(await findAcceptance(context.root, context.stackId, record.resolutionKeys[0] ?? "")).toBeNull();
    });
  }, 30_000);

  it("moves all three for its own token, so the instruments above are live", async () => {
    await withHost(async (context) => {
      const { record, digest } = await heldWithDigest(context);

      const res = await context.send(`/api/ingest/resolutions/${record.token}/justify`, { motive: WIRE_MOTIVE });

      expect(res.status).toBe(200);
      expect((await readPendingResolution(context.root, record.token))?.status).toBe("resolved");
      expect(await recordDigest(context.root, record.token)).not.toBe(digest);
      expect(await rowsWrittenBy(context.stackId)).toEqual({ pages: 1, sources: 1 });
      expect(await findAcceptance(context.root, context.stackId, record.resolutionKeys[0] ?? "")).not.toBeNull();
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
