/**
 * Independent T3 probes for the POST /api/compile `?mode=` contract (S3/S5/S6).
 * Keeps the two cases that need the real compiler end to end: query-only precedence over
 * a JSON body (over a real HTTP listener) and the exact additive 200 key set for both
 * modes. The query-settlement matrix, malformed-stackId ordering and byte-identical-root
 * refusal probes live in `api-compile-mode.test.ts` and use the shared dispatcher seam in
 * `api-compile-mode-harness.ts`.
 */
import "../../../../test/fixtures/file-mode.js";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { rm } from "node:fs/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { handleApiRequest } from "./api.js";
import { postCompileMode } from "./api-compile-mode-harness.js";
import { scratchProjectRoot } from "../../../../test/fixtures/host-scratch.js";

let root: string;

beforeEach(async () => {
  root = await scratchProjectRoot("api-compile-mode-probes-");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Serve the api mount on a real listener for the duration of one case. */
async function withHttpServer(rootDir: string, run: (base: string) => Promise<void>): Promise<void> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void handleApiRequest(rootDir, req, res).then((handled) => {
      if (!handled) {
        res.statusCode = 404;
        res.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no address");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

it("reads mode from the query only, ignoring a JSON body", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  await withHttpServer(root, async (base) => {
    const post = (url: string, body: unknown) =>
      fetch(`${base}${url}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const bodyOnly = await post("/api/compile", { mode: "all" });
    expect([bodyOnly.status, ((await bodyOnly.json()) as Record<string, unknown>).mode]).toEqual([200, "changed"]);
    const queryWins = await post("/api/compile?mode=all", { mode: "changed" });
    expect([queryWins.status, ((await queryWins.json()) as Record<string, unknown>).mode]).toEqual([200, "all"]);
    const badBody = await post("/api/compile", { mode: "bogus" });
    expect([badBody.status, ((await badBody.json()) as Record<string, unknown>).mode]).toEqual([200, "changed"]);
  });
});

it("returns the base 200 key set plus mode and dimensions from the real compiler", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const keys = ["compiled", "concepts", "deleted", "dimensions", "errors", "mode", "pages", "skipped"];
  for (const [url, mode] of [["/api/compile", "changed"], ["/api/compile?mode=all", "all"]] as const) {
    const answer = await postCompileMode(root, url);
    expect([answer.status, Object.keys(answer.body).sort(), answer.body.mode], url).toEqual([200, keys, mode]);
  }
});
