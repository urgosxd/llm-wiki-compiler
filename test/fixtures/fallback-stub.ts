/**
 * @file test/fixtures/fallback-stub.ts
 * @description Shared helpers for the embeddings-unavailable fallback-selection
 * tests: stub `callClaude` (under `selectPages`) to echo a fixed list of pageId
 * tokens, and seed a NO-embeddings project with concept/typed pages so a
 * test can drive `selectFallbackRefs`/`pickSearchRefs` deterministically. Callers
 * `vi.mock("../src/utils/llm.js")` themselves; the stub only sets the resolved value.
 */

import { mkdir, writeFile } from "fs/promises";
import path from "path";
import { vi } from "vitest";
import { makeTempRoot, useManagedTempRoots } from "./temp-root.js";
import { writePage } from "./write-page.js";
import { writeProfileFile } from "./profile-fixtures.js";
import type { ProfilePack } from "../../packages/wiki/src/profile/types.js";

/** Stub callClaude (under selectPages) to echo the given pageId tokens. */
export async function stubSelectPages(tokens: string[]): Promise<void> {
  const { callClaude } = await import("../../packages/wiki/src/utils/llm.js");
  vi.mocked(callClaude).mockResolvedValue(JSON.stringify({ pages: tokens, reasoning: "test" }));
}

/** A profile whose single `papers` type opts INTO search. */
export const SEARCH_PAPERS_PROFILE: ProfilePack = {
  schemaVersion: 1,
  profileId: "papers-test",
  entities: { papers: { directory: "wiki/papers", retrieval: { includeInSearch: true } } },
};

/**
 * Seed a NO-embeddings project with one concept and one typed `papers` page
 * (plus a placeholder index.md), under the given profile.
 *
 * @param prefix - Temp-root name prefix.
 * @param slugs - `{ concept, typed }` slugs to seed.
 * @param profile - Profile to write (defaults to {@link SEARCH_PAPERS_PROFILE}).
 * @returns The created project root.
 */
export async function seedFallbackProject(
  prefix: string,
  slugs: { concept: string; typed: string },
  profile: ProfilePack = SEARCH_PAPERS_PROFILE,
): Promise<string> {
  return seedFallbackIntoRoot(await makeTempRoot(prefix), slugs, profile);
}

/**
 * Write the fallback corpus into an EXISTING root (see {@link seedFallbackProject}).
 *
 * Local, not exported: it exists so a caller that already owns a root can seed it
 * without minting a second one, and every such caller is in this file.
 *
 * @param root - Project root to write the pages, profile, and index into.
 * @param slugs - `{ concept, typed }` slugs to seed.
 * @param profile - Profile to write (defaults to {@link SEARCH_PAPERS_PROFILE}).
 * @returns The same root, for chaining.
 */
async function seedFallbackIntoRoot(
  root: string,
  slugs: { concept: string; typed: string },
  profile: ProfilePack = SEARCH_PAPERS_PROFILE,
): Promise<string> {
  await mkdir(path.join(root, "wiki/papers"), { recursive: true });
  await writePage(path.join(root, "wiki/concepts"), slugs.concept, { title: "Concept Page", summary: "s" }, "Concept body.");
  await writePage(path.join(root, "wiki/papers"), slugs.typed, { title: "Typed Page", summary: "s" }, "Typed body.");
  await writeProfileFile(root, profile);
  await writeFile(path.join(root, "wiki", "index.md"), "# Knowledge Wiki\n");
  return root;
}

/**
 * Register a per-case fallback project: each call seeds a fresh root and the case's
 * teardown removes it.
 *
 * A suite that seeds one project per case wrote the same create-then-remove lifecycle
 * by hand in every file, and two copies of a teardown drift (one forgets, and the
 * leftover roots pile up under the system temp directory).
 *
 * @param prefix - Temp-root name prefix.
 * @param slugs - `{ concept, typed }` slugs to seed per case.
 * @returns An async factory for the current case's project root.
 */
export function useFallbackProject(
  prefix: string,
  slugs: { concept: string; typed: string },
): () => Promise<string> {
  // The lifecycle is the shared temp-root manager's, so a case that fails still leaves
  // nothing behind and this file does not restate a teardown that already exists.
  const roots = useManagedTempRoots();
  return async () => seedFallbackIntoRoot(await roots.tempRoot(prefix), slugs);
}
