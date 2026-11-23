/**
 * @file packages/api/src/parity/openapi-ingest/locator.test.ts
 * @description Pins what {@link REPO_ROOT} resolves to, so a wrong number of `..` cannot hide
 * as "the file is missing" everywhere else in this suite.
 *
 * WHY THIS FILE EXISTS AT ALL. This suite moved from `test/docs/openapi-ingest/` to
 * `packages/api/src/parity/openapi-ingest/`, which is two levels deeper, so `REPO_ROOT` had to
 * be recomputed. A root that is one level short does not throw: every `x-source` resolves to a
 * path under `packages/api/` that does not exist, and `readSource` reports a file that "does
 * not exist" — which is exactly what a genuinely deleted source file reports. The pins would
 * all still fail loudly, but they would fail for the wrong reason and point a reader at the
 * wrong repair.
 *
 * WHY THE SHAPE ASSERTIONS AND NOT JUST EXISTENCE. `packages/api/` also contains a
 * `package.json`, so "a package.json exists under REPO_ROOT" is true for two of the five wrong
 * answers. The assertions therefore name the three sibling trees a repository root has and a
 * package directory does not, and refuse the two plausible mis-counts by name.
 *
 * Unit tier: `node:fs` existence checks. No child process, no git, no network.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { documentAbsolutePath, DOCUMENT_PATH } from "./document.js";
import { repoPath, REPO_ROOT } from "./source-text.js";

/** The directories a repository root has and neither `packages/api` nor `packages` has. */
const ROOT_ONLY_TREES = ["packages/wiki", "packages/api", "packages/llmwiki-kg", "test"];

describe("the suite resolves the repository root it actually lives in", () => {
  it("lands on a root that holds every sibling tree, not on a package directory", () => {
    const missing = ROOT_ONLY_TREES.filter((tree) => !existsSync(path.join(REPO_ROOT, tree)));
    expect(missing, missing.join("\n") + ` — ${REPO_ROOT} is not the repository root`).toEqual([]);
  });

  it("refuses the two plausible miscounts by name", () => {
    expect(path.basename(REPO_ROOT)).not.toBe("api");
    expect(path.basename(REPO_ROOT)).not.toBe("packages");
    expect(path.basename(REPO_ROOT)).not.toBe("parity");
  });

  it("resolves the document inside the root it found", () => {
    const absolute = documentAbsolutePath();
    expect(absolute.startsWith(REPO_ROOT + path.sep)).toBe(true);
    expect(absolute.endsWith(DOCUMENT_PATH.split("/").join(path.sep))).toBe(true);
    expect(repoPath(DOCUMENT_PATH)).toBe(absolute);
  });

  it("keeps the suite at its new home, so the pin above cannot pass by accident", () => {
    expect(existsSync(path.join(REPO_ROOT, "packages/api/src/parity/openapi-ingest/locator.test.ts"))).toBe(true);
    expect(existsSync(path.join(REPO_ROOT, "test/docs/openapi-ingest"))).toBe(false);
  });
});
