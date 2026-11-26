/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/contradiction-transport-fixtures.ts
 * @description The one place a route-level suite turns the contradiction engine ON and answers its
 * transport seam, so two suites cannot drift in how they simulate the same deployment.
 *
 * ## Why the transport and not the client
 *
 * The HTTP compile resolves its runtime from the environment (`contradictionRuntime()`,
 * `routes/ingest/compile-chunks.ts`), so a suite that wants the PRODUCTION door open cannot inject a
 * `ScriptedJevClient` — that door exists only below the seam. Replacing `fetch` keeps every other
 * layer real: the environment is asked both questions, the real adapter composes and parses, and the
 * only thing a case decides is what comes back on the socket.
 *
 * ## Why it delegates everything that is not System One
 *
 * A compile issues its own provider calls (extraction, embeddings) through whatever `fetch` already
 * is. Delegating keeps the ingest suites' recording stub in charge of those, so the URL list a case
 * reads is evidence about the ENGINE rather than about a transport this helper replaced wholesale.
 *
 * Fixtures only. Nothing here asserts anything, and nothing here writes a row.
 */
import { vi } from "vitest";

import { JEV_SYSTEM_ONE_PATH } from "../jev/types.js";
import { contradictionAnswer, FIXTURE_CREDENTIAL } from "./contradiction-test-fixtures.js";

/**
 * What one System One call resolves to.
 *
 * A thunk rather than a value because a case that simulates an outage answers the same call with a
 * rejection, and the helper must not decide which of the two a case meant.
 */
export type SystemOneAnswer = () => Promise<Response>;

/**
 * The response envelope shape the JEV adapter parses, built without the extraction harness.
 *
 * The harness is not imported here on purpose: `contradiction-test-fixtures.ts` is loaded by pure
 * unit suites, and reaching the harness from this module would drag its database provisioning into
 * every one of them.
 *
 * @param body - The vendor-shaped payload.
 * @returns A JSON response carrying it.
 */
function jsonBody(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Opens both engine doors and answers every System One call the run makes.
 *
 * @param answer - What one System One call resolves to; the default answers the most severe
 *   contradiction, which is what a case about a FINDING wants.
 * @returns The System One URLs the run issued, in call order. A call that was attempted and
 *   rejected is recorded too, because it was still a call the deployment paid for.
 */
export function enableEngineTransport(
  answer: SystemOneAnswer = () => Promise.resolve(jsonBody(contradictionAnswer())),
): string[] {
  const urls: string[] = [];
  const inner = globalThis.fetch.bind(globalThis);
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.endsWith(JEV_SYSTEM_ONE_PATH)) return inner(input, init);
    urls.push(url);
    return answer();
  });
  process.env["LLMWIKI_CONTRADICTION_ENGINE"] = "1";
  process.env["TYPESAFE_API_KEY"] = FIXTURE_CREDENTIAL;
  return urls;
}

/** Puts the two engine variables back where they were, so the next case starts unconfigured. */
export function disableEngine(): void {
  delete process.env["LLMWIKI_CONTRADICTION_ENGINE"];
  delete process.env["TYPESAFE_API_KEY"];
}
