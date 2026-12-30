/**
 * @file packages/api/src/host/api-compile-mode.test.ts
 * @description `POST /api/compile` exposes the wiki compile mode as `?mode=changed|all`
 * (default `changed`, query string only): an absent parameter forwards no `mode` key, an
 * explicit one is forwarded to `compileAndReport` and echoed in the additive `mode` key,
 * an unknown value answers `400 invalid_request` before any compile or Stack work, a
 * repeated parameter takes its last occurrence, and a database-configured request with an
 * invalid mode answers `400` instead of the Stack refusal.
 *
 * ## Why the dispatcher seam and a compiler double
 *
 * The route's whole mode behaviour is the options object it hands `compileAndReport` and
 * the response it writes, so a fake request/response pair driving `handleApiRequest`
 * observes both directly. The double records the options; the real compiler is left in
 * place for cases that prove the 200 body's resolved `mode` key and exact key set end to
 * end. Invalid input must leave the project tree untouched and call nothing — the counter
 * and the byte-identical tree hash are that claim, not the status code alone.
 */
import "../../../../test/fixtures/file-mode.js";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompileOptions, CompileResult } from "@repo/wiki/utils-types";
import {
  BAD_STACK_REFUSAL,
  MODE_REFUSAL,
  MODE_STACK_ID,
  STACK_UNNAMED_REFUSAL,
  postCompileMode,
} from "./api-compile-mode-harness.js";
import { scratchProjectRoot } from "../../../../test/fixtures/host-scratch.js";

/** What the compiler double recorded, and whether it is armed for one case. */
const recorded = vi.hoisted(() => ({
  armed: true,
  calls: [] as Array<{ root: string; options: CompileOptions }>,
}));

vi.mock("@repo/wiki/compiler", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const real = actual.compileAndReport as (root: string, options?: CompileOptions) => Promise<CompileResult>;
  return {
    ...actual,
    compileAndReport: (root: string, options: CompileOptions = {}): Promise<CompileResult> => {
      if (!recorded.armed) return real(root, options);
      recorded.calls.push({ root, options });
      return Promise.resolve({
        compiled: 2,
        skipped: 1,
        deleted: 0,
        concepts: ["alpha"],
        pages: ["alpha"],
        errors: [],
        mode: options.mode ?? "changed",
      });
    },
  };
});

let root: string;

beforeEach(async () => {
  root = await scratchProjectRoot("api-compile-mode-");
  recorded.armed = true;
  recorded.calls.length = 0;
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

/** A content hash over every file and directory name under `dir`. */
async function treeHash(dir: string): Promise<string> {
  const lines: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      lines.push(`D:${path.relative(dir, full)}`, await treeHash(full));
    } else {
      const bytes = await readFile(full);
      lines.push(`F:${path.relative(dir, full)}:${createHash("sha256").update(bytes).digest("hex")}`);
    }
  }
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

/** Assert one query is refused with the pinned envelope and no compiler call. */
async function expectRefusedQuery(query: string): Promise<void> {
  recorded.calls.length = 0;
  const answer = await postCompileMode(root, `/api/compile?${query}`);
  expect([answer.status, answer.body, recorded.calls.length], query).toEqual([400, MODE_REFUSAL, 0]);
}

describe("POST /api/compile mode forwarding", () => {
  it("forwards no mode key when ?mode is absent and echoes the changed default", async () => {
    const named = await postCompileMode(root, `/api/compile?stackId=${MODE_STACK_ID}`);
    expect(named.handled).toBe(true);
    expect(named.status).toBe(200);
    const first = recorded.calls[0];
    expect(recorded.calls).toHaveLength(1);
    expect(first?.options.env?.AKS_STACK_ID).toBe(MODE_STACK_ID);
    expect(Object.keys(first?.options ?? {})).toEqual(["env"]);
    expect(named.body.mode).toBe("changed");

    recorded.calls.length = 0;
    const unnamed = await postCompileMode(root, "/api/compile");
    expect(unnamed.status).toBe(200);
    expect(recorded.calls[0]?.options).toEqual({});
    expect(unnamed.body.mode).toBe("changed");
  });

  it("forwards ?mode=all and ?mode=changed and echoes the requested mode", async () => {
    for (const mode of ["all", "changed"] as const) {
      recorded.calls.length = 0;
      const answer = await postCompileMode(root, `/api/compile?stackId=${MODE_STACK_ID}&mode=${mode}`);
      expect(answer.status, mode).toBe(200);
      expect(recorded.calls[0]?.options.mode, mode).toBe(mode);
      expect(Object.keys(recorded.calls[0]?.options ?? {}).sort(), mode).toEqual(["env", "mode"]);
      expect(answer.body.mode, mode).toBe(mode);
    }
  });
});

describe("POST /api/compile invalid mode refusal", () => {
  it("answers 400 invalid_request for an invalid mode with no compile call and an untouched root", async () => {
    const before = await readdir(root);
    for (const raw of ["bogus", "ALL", ""]) {
      recorded.calls.length = 0;
      const answer = await postCompileMode(root, `/api/compile?stackId=${MODE_STACK_ID}&mode=${raw}`);
      expect(answer.handled, raw).toBe(true);
      expect(answer.status, raw).toBe(400);
      expect(answer.body, raw).toEqual(MODE_REFUSAL);
      expect(recorded.calls, raw).toHaveLength(0);
    }
    expect(await readdir(root)).toEqual(before);
  });

  it("refuses invalid mode before Stack settlement, including malformed stackIds", async () => {
    for (const url of [
      "/api/compile?mode=bogus&stackId=not-a-stack",
      "/api/compile?stackId=not-a-stack&mode=bogus",
    ]) {
      const answer = await postCompileMode(root, url);
      expect([answer.status, answer.body], url).toEqual([400, MODE_REFUSAL]);
    }
    expect(await postCompileMode(root, "/api/compile?mode=all&stackId=not-a-stack")).toEqual({
      status: 400,
      body: BAD_STACK_REFUSAL,
      handled: true,
    });

    vi.stubEnv("DATABASE_URL", "postgresql://configured@127.0.0.1:1/none");
    const invalid = await postCompileMode(root, "/api/compile?mode=bogus");
    expect([invalid.status, invalid.body]).toEqual([400, MODE_REFUSAL]);
    const valid = await postCompileMode(root, "/api/compile?mode=all");
    expect([valid.status, valid.body]).toEqual([409, STACK_UNNAMED_REFUSAL]);
    expect(recorded.calls).toHaveLength(0);
  });

});

describe("POST /api/compile refusal leaves the tree byte-identical", () => {
  it("leaves the project tree byte-identical and calls no compiler on any refusal", async () => {
    await mkdir(path.join(root, "sources"), { recursive: true });
    await writeFile(path.join(root, "sources", "alpha.md"), "# Alpha\n\nseed content\n");
    await writeFile(path.join(root, "seed.json"), '{"seed":true}\n');
    const before = await treeHash(root);
    const queries = [
      "stackId=not-a-stack&mode=bogus",
      `stackId=${MODE_STACK_ID}&mode=`,
      `stackId=${MODE_STACK_ID}&mode=all&mode=ALL`,
    ];
    for (const query of queries) await expectRefusedQuery(query);
    expect(await treeHash(root)).toBe(before);
  });
});

describe("POST /api/compile repeated mode", () => {
  it("takes the LAST occurrence of a repeated ?mode=", async () => {
    const accepted: Array<[string, string]> = [
      [`/api/compile?stackId=${MODE_STACK_ID}&mode=all&mode=changed`, "changed"],
      [`/api/compile?stackId=${MODE_STACK_ID}&mode=changed&mode=all`, "all"],
      [`/api/compile?stackId=${MODE_STACK_ID}&mode=bogus&mode=all`, "all"],
      [`/api/compile?stackId=${MODE_STACK_ID}&mode&mode=all`, "all"],
    ];
    for (const [url, mode] of accepted) {
      recorded.calls.length = 0;
      const answer = await postCompileMode(root, url);
      expect([answer.status, recorded.calls[0]?.options.mode, answer.body.mode], url).toEqual([200, mode, mode]);
    }
  });

  it("refuses blank, valueless and invalid-last mode queries exactly", async () => {
    const refused = [
      `stackId=${MODE_STACK_ID}&mode=all&mode=bogus`,
      `stackId=${MODE_STACK_ID}&mode=all&mode=`,
      `stackId=${MODE_STACK_ID}&mode=bogus&mode=`,
      `stackId=${MODE_STACK_ID}&mode=all&mode`,
      `stackId=${MODE_STACK_ID}&mode=%20`,
      `stackId=${MODE_STACK_ID}&mode=All`,
      `stackId=${MODE_STACK_ID}&mode=`,
    ];
    for (const query of refused) await expectRefusedQuery(query);
  });
});

describe("POST /api/compile resolved mode key", () => {
  it("answers 200 with the real compiler's additive resolved mode key when omitted", async () => {
    recorded.armed = false;
    vi.spyOn(console, "log").mockImplementation(() => {});
    const answer = await postCompileMode(root, "/api/compile");
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual(
      expect.objectContaining({ compiled: 0, skipped: 0, deleted: 0, mode: "changed" }),
    );
  });
});
