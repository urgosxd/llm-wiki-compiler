/**
 * @file packages/api/src/host/api-source-retraction-cors.test.ts
 * @description The record of a DELIBERATE absence: `DELETE /stacks/:stackId/sources/:identity`
 * answers with no `Access-Control-Allow-Origin`, and this file is what stops a future author from
 * "fixing" that into a cross-origin contract this repository never offered.
 *
 * ## The absence is a decision, not a bug
 *
 * The retraction route is CLAIMED by the compiler mount
 * (`packages/api/src/host/server.ts:657-661`, `claimSourceRetractionRoute`) BEFORE the dispatcher
 * hands `/stacks` to the graph app (`packages/api/src/host/server.ts:633-638`, `/stacks` is in
 * `GRAPH_PATH_PREFIXES`). The graph app's own CORS middleware — `installMiddleware`'s `app.use(cors)`
 * in `packages/llmwiki-kg/ts/src/server.ts`, which writes the literal `*` only when the request
 * carries an `Origin` header — therefore never runs for this request. Nothing is broken: the claim
 * is what makes the endpoint reachable at all, and CORS was never part of its contract.
 *
 * ## Why there is deliberately no CORS here
 *
 * Zero browser consumers of `/stacks/*` exist in this repository: every caller is a server, a test
 * or an agent. Adding the header would advertise a cross-origin surface nobody asked for, and the
 * first browser client would then depend on it.
 *
 * ## What a future author MUST do if a browser client ever appears
 *
 * Either change the routing so the retraction request passes the graph app's middleware, or install
 * the CORS middleware on this path — and then UPDATE THIS TEST. The test is now the record of the
 * contract, so a diff that adds the header without touching this file is a silent contract change,
 * and a diff that touches this file has to say why.
 *
 * ## Why the control is mandatory, and how it is built without a new harness
 *
 * An absence assertion alone would pass on a server that stopped setting CORS anywhere, which proves
 * nothing. So the same file, the same bound host, the same path and the same `Origin` header are
 * used for a sibling `GET`, which IS answered by the graph app: it must carry the exact literal `*`.
 * The pair pins the ASYMMETRY (method-gated claim), not a global hole.
 *
 * ## Why the `Origin` value is the host's own
 *
 * A browser sends `Origin` on every non-`GET` request, including same-origin ones, so an
 * own-origin header is the realistic shape for this method — and it is the value `deleteSource`
 * already sends (`retraction-harness.ts`). The graph app's middleware writes `*` for ANY `Origin`, so
 * the control holds for this value exactly as it would for a foreign one. The response body is
 * asserted as well, because a header-less answer alone cannot distinguish the retraction module from
 * a request that never reached it.
 *
 * `retraction-harness.ts` boots the world exactly as the rest of the family does, and needs no
 * change: `startHost` mounts `createGraphApp()` unless `includeGraph: false` is passed
 * (`packages/api/src/host/server.ts:784`), which is why the control is possible at all. The header is
 * read from raw `fetch` responses here because `deleteSource` returns status and body only, and
 * widening that return shape for one suite would change a harness five other suites share.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanupRetractionHosts, startRetractionHost } from "./retraction-harness.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";

useStackEnv("api-source-retraction-cors");

/** An identity the Stack does not hold: the retraction module answers it, so the claim is provable. */
const IDENTITY = "notes/never-stored.md";

afterEach(cleanupRetractionHosts);

describe("the retraction route answers with no CORS, deliberately (contract pin)", () => {
  it("omits access-control-allow-origin on the DELETE, while a sibling GET on the same path sets it", async () => {
    const world = await startRetractionHost("e7-cors-");
    const path = `/stacks/${world.stackId}/sources/${encodeURIComponent(IDENTITY)}`;
    // Present on BOTH requests, so the only variable between the two is the method.
    const browser = { origin: world.origin };

    const retraction = await fetch(`${world.origin}${path}`, { method: "DELETE", headers: browser });
    const answer = (await retraction.json()) as Record<string, unknown>;

    // The claim is proven by the module's own error vocabulary, not merely by an absent header: a
    // request that had fallen through to the viewer would also look header-less.
    expect(retraction.status).toBe(404);
    expect(answer).toEqual({ error: { code: "source_not_found", message: expect.any(String) } });
    expect(retraction.headers.get("access-control-allow-origin")).toBeNull();

    const sibling = await fetch(`${world.origin}${path}`, { headers: browser });

    // The graph app answered, so its middleware ran: the exact literal the oracle's `*` policy sets.
    await sibling.arrayBuffer();
    expect(sibling.headers.get("access-control-allow-origin")).toBe("*");
  });
});
