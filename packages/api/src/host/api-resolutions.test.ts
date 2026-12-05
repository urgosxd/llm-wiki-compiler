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
 * No shipped rule declares `HIGH` today — `kg.relationship-cycle` in
 * `packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts` reports its cycle at `MEDIUM` through
 * `lintKgStack`, and only a written `threat` reaches it. This file measures the route mapping — status, body,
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
 * ## Why this file is split from the preview cases
 *
 * Both surfaces answered from one file until it outgrew the project's 400-line house rule. The seam
 * was already there — a decision commits, a preview must not — so the split follows it: the preview
 * cases are `api-resolutions-preview.test.ts`, and the fixtures, the host bootstrap and the body
 * readers both need are `api-resolutions-harness.ts`. The cases moved unchanged.
 *
 * WHAT THIS FILE DOES NOT PROVE. Each case here starts its own host over its own scratch root, so a
 * read-only case and a `justify` case would be DIFFERENT tokens: the control would show the
 * instruments are live, NOT that they were live on the token that was measured. That strict proof —
 * one token, one root, a fingerprint of the whole tree and the row count of every `wiki.*` table,
 * then a `justify` of that same token — is `test/services/preview-readonly.test.ts`.
 *
 * The KG's enforcement suites compare `stackFingerprint`
 * (`packages/llmwiki-kg/ts/src/routes/ingest-harness.ts:334`), which provisions ANOTHER package's
 * database and Express app at import time, so it is not reachable from a host-side suite. What is
 * reachable is what is used here: status, bytes, and two row counts.
 */
import { readFile } from "node:fs/promises";
import { LockBusyError } from "@repo/wiki/utils-lock";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IngestBlockedByThreat } from "../../../wiki/src/dimensions/coordinator.js";
import ingestWeb from "../../../wiki/src/ingest/web.js";
import type { FindingRemediation } from "../../../wiki/src/linter/remediation.js";
import type { LintResult } from "../../../wiki/src/linter/types.js";
import { findAcceptance } from "../../../wiki/src/services/resolution/acceptance-store.js";
import { readPendingResolution } from "../../../wiki/src/services/resolution/pending-store.js";
import { PENDING_RESOLUTIONS_DIR } from "../../../wiki/src/utils/constants.js";
import {
  bodyOf,
  entriesIn,
  errorEnvelopeOf,
  heldFor,
  UNKNOWN_TOKEN,
  useResolutionsEnv,
  WIRE_DOCUMENT,
  WIRE_MOTIVE,
  WIRE_REMEDIATION,
  withHost,
  type HostContext,
} from "./api-resolutions-harness.js";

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

/** The blocking finding the injected refusal names: a fixture of what `kg.relationship-cycle` writes, today's only route to `HIGH`. */
const WIRE_FINDING: LintResult = {
  rule: "fixture-high-threat",
  severity: "error",
  file: "sources/superseded-claim.md",
  message: "the blocked document restates a superseded claim",
  threat: "HIGH",
};

useResolutionsEnv("host-api-resolutions");

afterEach(() => {
  block.error = null;
});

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

/** A capability secret that exists only in this file. */
const CAPABILITY_SECRET = "probe-secret-do-not-use";

/**
 * The shape the capability route serves: an id, a secret and a filename.
 *
 * The filename is NOT `.md`: `ingestWeb` refuses a markdown path answered `text/html`, and that
 * refusal is not the error this case exists to drive. The subject is the 500 envelope, so the
 * fixture keeps the capability shape and the unparseable HTML body and only moves the extension,
 * which leaves a real extraction failure as the error the route receives.
 */
const CAPABILITY_URL = `https://docs.example.test/documents/e6d20161/${CAPABILITY_SECRET}/report.html`;

/**
 * The error `ingestWeb` really throws for a capability URL whose body will not extract.
 *
 * The throw site is what this case measures, so the error is not written by hand: one stubbed
 * response drives the real module, and the spy is restored before the host is started so no
 * other request in the case sees it.
 *
 * @param url - The capability URL the extraction fails on.
 * @returns The thrown error, as the route will receive it.
 */
async function capabilityUrlExtractionError(url: string): Promise<Error> {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    new Response("<html><body></body></html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    }),
  );
  try {
    await ingestWeb(url);
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  } finally {
    spy.mockRestore();
  }
  throw new Error("the extraction was expected to fail, and it resolved");
}

describe("a capability URL never reaches the wire (S1, S3)", () => {
  it("answers 500 internal_error without the secret, still naming host and reason", async () => {
    block.error = await capabilityUrlExtractionError(CAPABILITY_URL);

    await withHost(async (context) => {
      const res = await context.send(`/api/ingest?stackId=${context.stackId}`, { source: CAPABILITY_URL });
      const raw = await res.clone().text();
      const envelope = errorEnvelopeOf(await bodyOf(res));
      const message = envelope.message ?? "";

      expect(res.status).toBe(500);
      expect(envelope.code).toBe("internal_error");
      expect(raw).not.toContain(CAPABILITY_SECRET);
      // Still diagnosable: the host, the placeholder for the opaque segments, and the reason.
      expect(message).not.toContain(CAPABILITY_SECRET);
      expect(message).toContain("docs.example.test");
      expect(message).toContain("<redacted>");
      expect(message).toContain("Could not extract readable content");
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
