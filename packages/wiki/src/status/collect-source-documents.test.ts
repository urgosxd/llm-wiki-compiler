/**
 * @file packages/wiki/src/status/collect-source-documents.test.ts
 * @description `WikiStatus.sourceDocuments` is OMITTED, never `[]`, when the status cannot report
 * what the Stack holds. Sibling of `collect.test.ts`, which pins the counts and the state guards.
 *
 * ## Why the absence has to be asserted as a PROPERTY, not as a value
 *
 * `expect(status.sourceDocuments).toBeUndefined()` passes for both of the two answers this feature
 * must keep apart: "nobody can tell me which rows this Stack holds" and "this list is empty". An
 * empty list spells the SECOND, so a status that cannot report states and answers `[]` is claiming
 * a fact it does not have — and it is exactly the answer that makes a retracted source invisible
 * while appearing to work. The assertion is therefore `Object.hasOwn`, which rejects `[]` too.
 *
 * The precedent in `collect.ts` is `warnings`, absent (key omitted) for a healthy project, so a
 * clean envelope stays byte-identical. This file pins the same discipline for the state read.
 */
import "../../../../test/fixtures/file-mode.js";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { collectStatus } from "./collect.js";

/** A scratch project root with nothing in it, which is what makes the file backend answerable. */
async function scratchRoot(): Promise<string> {
  return await mkdtemp(path.join(tmpdir(), "wiki-status-states-"));
}

describe("WikiStatus.sourceDocuments is omitted unless states can be reported", () => {
  it("omits the key for a status built with no listing at all", async () => {
    const status = await collectStatus(await scratchRoot());

    // No Stack, no seam: nobody can say which rows exist, so the key must not exist. `[]` would
    // read as "this Stack holds no rows", which is a different and unverified claim.
    expect(Object.hasOwn(status, "sourceDocuments")).toBe(false);
  });

  it("omits the key when the injected listing reports documents but no states", async () => {
    const status = await collectStatus(await scratchRoot(), {
      // The shape every implementor of the seam had before this unit: live documents only, and no
      // way to answer for a retracted one. Optionality is what keeps such an implementor compiling
      // AND honest — it says nothing rather than saying "no rows".
      sourceDocuments: {
        list: async () => [{ sourceIdentity: "https://a.test/1", contentHash: "hash-a" }],
      },
    });

    expect(Object.hasOwn(status, "sourceDocuments")).toBe(false);
  });
});
