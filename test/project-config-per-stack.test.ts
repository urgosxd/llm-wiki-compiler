/**
 * @file test/project-config-per-stack.test.ts
 * @description Project config belongs to the STACK, not to the checkout.
 *
 * WHY THIS EXISTS
 *
 * `.llmwiki/config.json` holds how a wiki's sources are DISCOVERED (`sources`). That
 * is not a property of a checkout: two clones serving one Stack must discover
 * identically, and a file per clone let them disagree with nothing to report it.
 *
 * The `review` half travelled here until the review policy was retired: the key is
 * still parsed by the config reader and no longer decides anything, so nothing is
 * pinned about it here.
 *
 * These tests pin the three states that matter, because each fails silently in a
 * different way:
 *
 *   1. A Stack-configured project reads its config from `wiki.project_config`.
 *   2. A Stack with NO row does not fall back to the checkout's file — falling
 *      back reintroduces the divergence and does it quietly.
 *   3. A project with no Stack still reads the file, unchanged.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as store from "../packages/wiki/src/dimensions/wiki/project-config-store.js";
import { loadProjectConfig } from "../packages/wiki/src/project/config.js";
import { loadSourceSelection } from "../packages/wiki/src/sources/selection.js";

let dir: string;
afterEach(async () => {
  vi.restoreAllMocks();
  if (dir) await rm(dir, { recursive: true, force: true });
});

const STACK_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const STACK_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/** A project root carrying a FILE config that must not be used when a Stack is set. */
async function projectWithFileConfig(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "pcfg-"));
  await mkdir(path.join(root, ".llmwiki"), { recursive: true });
  await writeFile(
    path.join(root, ".llmwiki/config.json"),
    JSON.stringify({ version: 1, sources: { recursive: true, exclude: ["from-file.md"] } }),
  );
  return root;
}

/** Serve `wiki.project_config` from memory, keyed by stack id. */
function withStoredConfig(byStack: Record<string, Record<string, unknown>>) {
  return vi.spyOn(store, "readProjectConfig").mockImplementation(
    async (_db, stackId) => byStack[stackId],
  );
}

describe("config from the Stack", () => {
  it("reads the Stack's document, not the checkout's file", async () => {
    dir = await projectWithFileConfig();
    withStoredConfig({
      [STACK_A]: { version: 1, sources: { recursive: false, exclude: ["from-stack.md"] } },
    });

    const selection = await loadSourceSelection(dir, { AKS_STACK_ID: STACK_A });

    expect(selection.exclude).toEqual(["from-stack.md"]);
    expect(selection.recursive).toBe(false);
  });

  it("does not fall back to the file when the Stack holds no config", async () => {
    dir = await projectWithFileConfig();
    withStoredConfig({});

    // The file says `recursive: true` and excludes `from-file.md`. A fallback would
    // silently apply them to a Stack that never asked for them.
    const selection = await loadSourceSelection(dir, { AKS_STACK_ID: STACK_B });

    expect(selection).toEqual({ recursive: false, exclude: [] });
  });
});

/** The seam S3 names: the module that reads a Stack's config from its own database. */
const SEAM_SOURCE = fileURLToPath(
  new URL("../packages/wiki/src/dimensions/wiki/project-config-seam.ts", import.meta.url),
);

describe("the seam's connection string", () => {
  it("resolves through the shared resolver, not a precedence of its own", () => {
    // STRUCTURAL, and this is the drifting check S3 pairs with the seam. The seam
    // used to spell its own precedence (`AKS_DATABASE_URL` first, the memoised
    // `kgConfig.DATABASE_URL` as the fallback), which inverted the one the docker
    // entrypoints publish. No fixture here can see that by connecting: the store is
    // mocked, so the pooled client the seam builds is never dialled. Reading the
    // source is therefore the guard, exactly as the measurement script's is.
    const source = readFileSync(SEAM_SOURCE, "utf8");

    // ONE restricted specifier, and it is the barrel: the boundary ratchet counts
    // restricted specifiers per file, so a second one for a subpath would turn this
    // file's frozen allowance into a regression even though the DSN stayed right.
    expect(source.match(/["']@repo\/kg[^"']*["']/g)).toEqual(['"@repo/kg"']);
    expect(source).toMatch(/import\s*\{[^}]*\bresolveDatabaseUrl\b[^}]*\}\s*from\s*["']@repo\/kg["']/);
    // The DSN argument is the resolver's answer and nothing else: the comma right
    // after the call is what refuses a `|| someFallback` re-spelled beside it, which
    // is the shape this file used to carry.
    expect(source).toMatch(/createClient\(\s*resolveDatabaseUrl\(\s*env\s*\)\s*,/);
  });
});

describe("config with no Stack configured", () => {
  it("still reads .llmwiki/config.json", async () => {
    dir = await projectWithFileConfig();

    const selection = await loadSourceSelection(dir, {});

    expect(selection.exclude).toEqual(["from-file.md"]);
    expect(selection.recursive).toBe(true);
  });

  it("returns null when the file is absent", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "pcfg-empty-"));

    expect(await loadProjectConfig(dir, {})).toBeNull();
  });
});
