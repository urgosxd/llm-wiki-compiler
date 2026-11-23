/**
 * @file packages/api/src/host/api-lint.test.ts
 * @description S0 of `odd/tasks/flow-surface-parity.md`: `POST /api/lint` — "el linter también vía
 * api".
 *
 * ## What this route is for, and what it must not become
 *
 * The human's requirement (verbatim in the feature document) is that the whole flow be reachable
 * over HTTP as well as over MCP, "el linter también vía api". The wiki lint was reachable only
 * through the `lint_wiki` tool, so this route is the wiki half of the same gap the graph half fills
 * with `POST /stacks/:stackId/lint`. It calls the SAME `lint(root, env)` the tool calls and answers
 * what the tool answers; it composes nothing, because a second composer would be free to disagree
 * about which rules a wiki was judged by.
 *
 * ## Why the body is compared with the linter's own result
 *
 * A hand-written expectation beside a hand-written route is two opinions about one payload. The
 * comparison below runs the same entry point the route runs, on the same root, and requires the
 * answer to be equal — the route can only pass by serving the linter's own result.
 *
 * ## Why the last case asserts the ROOT IS UNCHANGED
 *
 * A read path that writes is the defect this repository has paid for more than once, and the lint
 * cache (`.llmwiki/last-lint.json`) is written by the CLI command and by nothing else
 * (`packages/wiki/src/linter/cache.ts`, called from the command, pinned by
 * `test/read-path-no-mkdir.test.ts`). A GET-like read arriving over HTTP is the easiest place for
 * that rule to be broken by accident, so the route's own case checks the directory listing before
 * and after instead of trusting the call graph.
 *
 * ## Why file mode
 *
 * The lint is a filesystem check as much as a row check, and a suite that wants the file backend
 * says so the way production does — no database configured (`test/fixtures/file-mode.ts`). The
 * `beforeAll` wraps its own boot in `withFileMode` because the file-wide hook is a `beforeEach` and
 * cannot cover a hook that runs earlier.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildViewerSnapshot } from "@repo/wiki/viewer-snapshot";
import { lint } from "../../../wiki/src/linter/index.js";
import { startHost, type HostHandle } from "./server.js";
import { useFileMode, withFileMode } from "../../../../test/fixtures/file-mode.js";

// The file-wide declaration: every case of this suite runs with no database configured.
useFileMode();

/** The keys the lint summary carries, in the order `summarize` builds them. */
const SUMMARY_KEYS = ["errors", "warnings", "info", "results", "health"] as const;

/** A live host on a scratch project, plus the scratch directory teardown removes. */
let hosted: { handle: HostHandle; root: string; base: string } | undefined;

/**
 * A scratch project with the `sources/` directory every read path expects.
 *
 * @returns The realpath of a fresh temp directory, outside the worktree.
 */
async function scratchProject(): Promise<string> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "api-lint-")));
  await mkdir(path.join(root, "sources"), { recursive: true });
  return root;
}

/**
 * Boot a real host on `root` and answer the base URL it listens on.
 *
 * @param root - The scratch project the host is bound to.
 * @returns The handle, the root, and `http://host:port`.
 */
async function hostOn(root: string): Promise<{ handle: HostHandle; root: string; base: string }> {
  const handle = await startHost({
    viewerSnapshot: await buildViewerSnapshot(root),
    port: 0,
    projectRoot: root,
  });
  return { handle, root, base: `http://${handle.host}:${handle.port}` };
}

beforeAll(async () => {
  await withFileMode(async () => {
    hosted = await hostOn(await scratchProject());
  });
});

afterAll(async () => {
  if (hosted === undefined) return;
  await hosted.handle.close();
  await rm(hosted.root, { recursive: true, force: true });
});

/** The running host, refusing a suite whose boot failed. */
function running(): { handle: HostHandle; root: string; base: string } {
  if (hosted === undefined) throw new Error("the host did not start");
  return hosted;
}

/**
 * `POST /api/lint` on the live listener.
 *
 * @param body - Raw request body; `undefined` sends none at all, which is the shape the tool's
 *   caller uses, since the only argument a lint takes is the Stack and that travels in the query.
 * @returns The response, unread.
 */
async function postLint(body?: string): Promise<Response> {
  return await fetch(`${running().base}/api/lint`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body }),
  });
}

/**
 * The lint summary a response carries, asserting the status and the key list every answer has.
 *
 * The body IS the summary: five keys, no `{content: [{type: "text"}]}` envelope. One helper because
 * three cases make that claim, and a copy per case is three opinions about one payload.
 *
 * @param response - The response to read.
 * @returns The parsed body, for a case that has more to assert.
 */
async function summaryOf(response: Response): Promise<Record<string, unknown>> {
  expect(response.status).toBe(200);
  const body = (await response.json()) as Record<string, unknown>;
  expect(Object.keys(body)).toEqual([...SUMMARY_KEYS]);
  return body;
}

describe("POST /api/lint", () => {
  it("answers 200 with the lint payload the tool answers, unwrapped", async () => {
    const { root } = running();
    const body = await summaryOf(await postLint());
    const health = body["health"] as { axes?: readonly unknown[] } | undefined;
    expect(Array.isArray(health?.axes)).toBe(true);
    expect(health?.axes?.length).toBeGreaterThan(0);
    // One opinion, not two: the same entry point, the same root, therefore the same answer.
    await withFileMode(async () => {
      expect(body).toEqual(await lint(root));
    });
  }, 30_000);

  it("answers a request that carries no body and no query at all", async () => {
    const response = await postLint();
    expect(response.status).toBe(200);
    expect(typeof (await response.json())).toBe("object");
  }, 30_000);

  it("answers an unparseable body rather than crashing, because it reads none", async () => {
    await summaryOf(await postLint("{not json"));
  }, 30_000);

  it("writes nothing: the project root is the same before and after the call", async () => {
    const { root } = running();
    const before = (await readdir(root)).sort();
    expect((await postLint()).status).toBe(200);
    const after = (await readdir(root)).sort();
    // `.llmwiki/last-lint.json` belongs to the CLI command; a read over HTTP must not create it.
    expect(after).toEqual(before);
    expect(after).not.toContain(".llmwiki");
  }, 30_000);
});
