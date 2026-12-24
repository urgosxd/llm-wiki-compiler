/**
 * @file packages/llmwiki-kg/ts/src/core/catalog/canonical-entity-existing-identity.test.ts
 * @description D3: a pre-existing identity keeps precedence by its raw derived key over a canonical rewrite (S3).
 */
import { expect, it } from "vitest";

import { resolveIdentityKeys } from "../../routes/ingest/compile-chunks.js";

it("resolves a mention onto a pre-existing identity whose stored key predates canonicalization (S3)", () => {
  const known = [
    { id: "id-active", identityKey: "active", name: "Active" },
    { id: "id-jose", identityKey: "josé", name: "José" },
    { id: "id-status", identityKey: "status report", name: "Status Report" },
  ];
  const extraction = {
    entities: ["Active", "José", "Status Report"].map((name) => ({
      name,
      type: "STATE",
      description: "",
      confidence: 0.7,
      sourceChunkIndices: [],
    })),
    relationships: [],
  } as never;
  expect(Object.fromEntries(resolveIdentityKeys(extraction, known))).toEqual({
    active: "active",
    josé: "josé",
    status_report: "status report",
  });
});
