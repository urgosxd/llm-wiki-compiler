/**
 * @file packages/llmwiki-kg/ts/src/mcp/replace-document-refusals.test.ts
 * @description `replace_document` refusals (S1, S2, S11, S12): argument errors in the MCP error
 * idiom, the 25 MiB UTF-8 content cap, and every domain refusal mapped from the shared PUT core
 * into the existing MCP mutation-tool refusal payload — each observed to leave the stored world
 * byte-for-byte unchanged.
 */
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";

import { setToolFailure } from "../core/extraction-harness.js";
import { stackIdProblem } from "../stack-id.js";
import { connectMcpClient } from "../mcp-harness.js";
import { withFixtureTenant } from "../routes/fixture-tenant.js";
import { database, insertStack, skipReason, uniqueDomain, useDomainPrefix } from "../routes/documents-harness.js";
import { snapshot, uploadVia } from "../routes/documents/replace-harness.js";
import {
  callReplace,
  replaceOnce,
  untouchedDatabase,
  uploadDocument,
  useReplaceApp,
  type UploadedDocument,
} from "./replace-document-harness.js";

useDomainPrefix("mcp-replace-refusal");

/** The 25 MiB BFF cap S11 mirrors for the MCP tool. */
const CAP = 25 * 1024 * 1024;

/** Valid UUIDs that name no row. */
const UNKNOWN_STACK = "55555555-5555-4555-8555-555555555555";
const UNKNOWN_DOCUMENT = "44444444-4444-4444-8444-444444444444";

/** The replacement content for accepted-shape refusal calls. */
const NEW_BODY = "the replacement body\n";

/** The fixture app's getter, bound to the app lifecycle hooks. */
const app = useReplaceApp();

/** One uploaded Class I document in a fresh Stack. */
async function uploaded(body = "the original body\n"): Promise<UploadedDocument> {
  return await uploadDocument(app(), "mcp-replace-refusal", "notes.txt", body);
}

/** Assert the exact refusal payload and that the whole stored world is unchanged. */
async function expectRefusedUnchanged(
  target: UploadedDocument,
  args: Record<string, unknown>,
  expected: Record<string, unknown>,
): Promise<void> {
  const before = await snapshot(target.stackId, target.id, target.storagePath);
  const answer = await replaceOnce(
    { database: database() },
    { stackId: target.stackId, documentId: target.id, ...args },
  );
  expect(answer.isError).toBe(false);
  expect(answer.payload).toEqual(expected);
  expect(await snapshot(target.stackId, target.id, target.storagePath)).toEqual(before);
}

/** Every argument-shape refusal and the exact MCP error text it answers. */
const ARGUMENT_CASES: ReadonlyArray<readonly [Record<string, unknown>, string]> = [
  [{ documentId: UNKNOWN_DOCUMENT, content: NEW_BODY }, "Error: 'stackId' must be provided."],
  [
    { stackId: "not-a-uuid", documentId: UNKNOWN_DOCUMENT, content: NEW_BODY },
    `Error: ${stackIdProblem("not-a-uuid")}`,
  ],
  [{ stackId: UNKNOWN_STACK, content: NEW_BODY }, "Error: 'documentId' must be provided."],
  [
    { stackId: UNKNOWN_STACK, documentId: 7, content: NEW_BODY },
    "Error: 'documentId' must be a string.",
  ],
  [
    { stackId: UNKNOWN_STACK, documentId: "   ", content: NEW_BODY },
    "Error: 'documentId' must not be blank.",
  ],
  [{ stackId: UNKNOWN_STACK, documentId: UNKNOWN_DOCUMENT }, "Error: 'content' must be provided."],
  [
    { stackId: UNKNOWN_STACK, documentId: UNKNOWN_DOCUMENT, content: 5 },
    "Error: 'content' must be a string.",
  ],
  [
    { stackId: UNKNOWN_STACK, documentId: UNKNOWN_DOCUMENT, content: NEW_BODY, filename: 5 },
    "Error: 'filename' must be a string.",
  ],
  [
    { stackId: UNKNOWN_STACK, documentId: UNKNOWN_DOCUMENT, content: NEW_BODY, filename: "  " },
    "Error: 'filename' must not be blank.",
  ],
  [
    { stackId: UNKNOWN_STACK, documentId: UNKNOWN_DOCUMENT, content: NEW_BODY, reason: 5 },
    "Error: 'reason' must be a string.",
  ],
  [
    { stackId: UNKNOWN_STACK, documentId: UNKNOWN_DOCUMENT, content: NEW_BODY, reason: " " },
    "Error: 'reason' must not be blank.",
  ],
  [
    { stackId: UNKNOWN_STACK, documentId: UNKNOWN_DOCUMENT, content: NEW_BODY, actor: 5 },
    "Error: 'actor' must be a string.",
  ],
  [
    { stackId: UNKNOWN_STACK, documentId: UNKNOWN_DOCUMENT, content: NEW_BODY, actor: " " },
    "Error: 'actor' must not be blank.",
  ],
];

it("S1: argument-shape violations answer the MCP error idiom before any query", async () => {
  const mcp = await connectMcpClient({ database: untouchedDatabase() }, "mcp-replace-args");
  try {
    for (const [args, expected] of ARGUMENT_CASES) {
      const answer = await callReplace(mcp.client, args);
      expect(answer.isError, JSON.stringify(args)).toBe(true);
      expect(answer.text, JSON.stringify(args)).toBe(expected);
    }
  } finally {
    await mcp.close();
  }
});

it("S2: a non-UUID documentId is document_not_found without querying", async () => {
  const answer = await replaceOnce({ database: untouchedDatabase() }, {
    stackId: UNKNOWN_STACK,
    documentId: "not-a-uuid",
    content: NEW_BODY,
  });
  expect(answer.isError).toBe(false);
  expect(answer.payload).toEqual({
    outcome: "refused",
    documentId: "not-a-uuid",
    reason: "document_not_found",
    message: `Document not-a-uuid not found in Stack ${UNKNOWN_STACK}`,
  });
});

it("S11: UTF-8 content over 25 MiB refuses payload_too_large without querying", async () => {
  const answer = await replaceOnce({ database: untouchedDatabase() }, {
    stackId: UNKNOWN_STACK,
    documentId: UNKNOWN_DOCUMENT,
    content: "é".repeat(CAP / 2 + 1),
  });
  expect(answer.isError).toBe(false);
  expect(answer.payload).toEqual({
    outcome: "refused",
    documentId: UNKNOWN_DOCUMENT,
    reason: "payload_too_large",
    message: `File exceeds ${String(CAP)} byte limit`,
  });
});

it.skipIf(skipReason !== false)("S11: exactly 25 MiB of ASCII and of multibyte UTF-8 pass the cap", async () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["ascii", "a".repeat(CAP)],
    ["multibyte", "é".repeat(CAP / 2)],
  ];
  for (const [name, content] of cases) {
    const answer = await replaceOnce(
      { database: database() },
      { stackId: UNKNOWN_STACK, documentId: UNKNOWN_DOCUMENT, content },
      `mcp-replace-cap-${name}`,
    );
    expect(answer.isError, name).toBe(false);
    expect(answer.payload["reason"], name).toBe("stack_not_found");
  }
});

it.skipIf(skipReason !== false)("S2: stack_not_found and document_not_found use the PUT tokens and sentences", async () => {
  const stack = await replaceOnce({ database: database() }, {
    stackId: UNKNOWN_STACK,
    documentId: UNKNOWN_DOCUMENT,
    content: NEW_BODY,
  });
  expect(stack.isError).toBe(false);
  expect(stack.payload).toEqual({
    outcome: "refused",
    documentId: UNKNOWN_DOCUMENT,
    reason: "stack_not_found",
    message: `Stack ${UNKNOWN_STACK} not found`,
  });
  const target = await uploaded();
  const doc = await replaceOnce({ database: database() }, {
    stackId: target.stackId,
    documentId: UNKNOWN_DOCUMENT,
    content: NEW_BODY,
  });
  expect(doc.isError).toBe(false);
  expect(doc.payload).toEqual({
    outcome: "refused",
    documentId: UNKNOWN_DOCUMENT,
    reason: "document_not_found",
    message: `Document ${UNKNOWN_DOCUMENT} not found in Stack ${target.stackId}`,
  });
});

it.skipIf(skipReason !== false)("S2: already_superseded refuses and changes nothing", async () => {
  const target = await uploaded();
  await withFixtureTenant(database(), { stackId: target.stackId }, (tx) =>
    tx.execute(sql`update stack_documents set superseded_at = now()
      where id = ${target.id}::uuid`),
  );
  await expectRefusedUnchanged(target, { content: NEW_BODY, filename: "notes.txt" }, {
    outcome: "refused",
    documentId: target.id,
    reason: "already_superseded",
    message: `Document ${target.id} is already superseded`,
  });
});

it.skipIf(skipReason !== false)("S2: extension_mismatch refuses with the Class I sentence and changes nothing", async () => {
  const target = await uploaded();
  await expectRefusedUnchanged(target, { content: NEW_BODY, filename: "notes.md" }, {
    outcome: "refused",
    documentId: target.id,
    reason: "extension_mismatch",
    message: "Replacement file extension does not match the stored document extension",
  });
});

it.skipIf(skipReason !== false)("S2: hash_conflict carries existingDocumentId and changes nothing", async () => {
  const stackId = await insertStack(uniqueDomain("mcp-replace-hash"));
  const first = await uploadVia(app(), stackId, "first body\n", "first.txt");
  const second = await uploadVia(app(), stackId, "second body\n", "second.txt");
  const target: UploadedDocument = { stackId, ...first };
  await expectRefusedUnchanged(target, { content: "second body\n", filename: "first.txt" }, {
    outcome: "refused",
    documentId: first.id,
    reason: "hash_conflict",
    message: `Replacement content already belongs to document ${second.id}`,
    existingDocumentId: second.id,
  });
});

it.skipIf(skipReason !== false)("S2: empty content refuses invalid_file and changes nothing", async () => {
  const target = await uploaded();
  await expectRefusedUnchanged(target, { content: "" }, {
    outcome: "refused",
    documentId: target.id,
    reason: "invalid_file",
    message: "Uploaded file is empty",
  });
});

it.skipIf(skipReason !== false)("S2: a provider failure refuses provider_unavailable and changes nothing", async () => {
  const target = await uploaded();
  setToolFailure();
  await expectRefusedUnchanged(target, { content: NEW_BODY, filename: "notes.txt" }, {
    outcome: "refused",
    documentId: target.id,
    reason: "provider_unavailable",
    message: "The provider answered HTTP 500: stub failure.",
  });
});
