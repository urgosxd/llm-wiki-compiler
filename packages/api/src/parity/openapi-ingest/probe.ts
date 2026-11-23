/**
 * @file packages/api/src/parity/openapi-ingest/probe.ts
 * @description The RUNTIME half of S1: ask the real dispatcher whether it claims a request,
 * so "the path exists" is answered by the code that serves it rather than by a comment.
 *
 * WHY THE PROBE SENDS AN UNACCEPTABLE ORIGIN AND READS THE CLAIM. `handleApiRequest` returns
 * `Promise<boolean>`: `true` means "this mount owned the request", `false` means "fall through
 * to the viewer". Every claimed branch calls `passesOriginPolicy` FIRST, before it reads a
 * body or touches a database. So a request whose `Host` the mount cannot accept is answered
 * `403` and the return value is still `true` — the path is proved claimed with no ingest run,
 * no lock taken, no row written. Probing with a well-formed request instead would start real
 * work against the repository, which a pin must never do.
 *
 * WHY THE VIEWER'S TWO READS NEED A DIFFERENT PROBE. `GET /api/ingest/jobs` is claimed by the
 * viewer, not by the mutation mount, and the viewer's path sets are module-private. Its public
 * claim predicate is `isIngestJobsPath`, which is what `server.ts` dispatches on, so the pin
 * calls that AND asserts the mutation mount does not claim the same path. The pair is the
 * assertion: one mount owns it, the other declines.
 *
 * Unit tier: in-process function calls with stub `IncomingMessage`/`ServerResponse` objects.
 * No listener is bound, no socket is opened, no database is touched.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleApiRequest } from "../../host/api.js";
import { isIngestJobsPath } from "@repo/wiki/viewer-api-ingest-jobs";
import { REPO_ROOT } from "./source-text.js";
import { PARAM } from "./host-routes.js";

/** A Host header the configured bind can never accept, so the origin policy short-circuits. */
const FORGED_HOST = "drift-pin.invalid";

/** The bind the probe pretends to run behind. Nothing listens on it. */
const BIND = { host: "127.0.0.1", port: 4173 };

/** A value satisfying every parameter segment and both path grammars the surface accepts. */
const PROBE_PARAM = "ing_01JDRIFTPIN00000000000000";

/** What a stub response captured, so a claim can be told apart from a 404 fall-through. */
interface ProbeSink {
  status?: number;
}

/**
 * A request stub carrying only the fields the dispatcher and origin policy read.
 *
 * @param method - Upper-case HTTP method.
 * @param pathname - Request path.
 * @returns The stub, narrowed to `IncomingMessage`.
 */
function fakeRequest(method: string, pathname: string): IncomingMessage {
  return { method, url: pathname, headers: { host: FORGED_HOST } } as unknown as IncomingMessage;
}

/**
 * A response stub that records the status a handler wrote.
 *
 * @param sink - Receiver for the status code.
 * @returns The stub, narrowed to `ServerResponse`.
 */
function fakeResponse(sink: ProbeSink): ServerResponse {
  const stub = {
    statusCode: 200,
    headersSent: false,
    setHeader: () => stub,
    end: () => {
      sink.status = stub.statusCode;
      return stub;
    },
  };
  return stub as unknown as ServerResponse;
}

/** A fresh sink for one probe. */
function sink(): ProbeSink {
  return {};
}

/**
 * Ask the mutation mount whether it claims one request.
 *
 * @param method - Upper-case HTTP method.
 * @param pathname - A concrete path, with no remaining placeholders.
 * @returns True when `handleApiRequest` reported it owned the request.
 */
export async function claimsViaApiMount(method: string, pathname: string): Promise<boolean> {
  return handleApiRequest(REPO_ROOT, fakeRequest(method, pathname), fakeResponse(sink()), { viewerConfig: BIND });
}

/**
 * Ask the viewer's exported claim predicate whether it serves one ingest-job path.
 *
 * @param pathname - A concrete path.
 * @returns True when the viewer's dispatch would route it to `handleApiIngestJobs`.
 */
export function claimsViaViewerMount(pathname: string): boolean {
  return isIngestJobsPath(pathname);
}

/**
 * Make a template addressable: every `{param}` becomes a value both grammars accept.
 *
 * @param template - A normalised path template.
 * @returns A concrete path.
 */
export function concretePath(template: string): string {
  return template.split(PARAM).join(PROBE_PARAM);
}
