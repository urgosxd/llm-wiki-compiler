/**
 * @file test/mcp/journal-isolation.test.ts
 * @description A tool's journal entry lands in the Stack the CALLER named.
 *
 * ## The condition this pins
 *
 * The journal write (`appendLog` -> `withJournalSource`) resolved its Stack from
 * `process.env`, while every read on the same call resolved it from the `stackId`
 * argument. One process serving several Stacks therefore answered from the named
 * tenant and journalled into the ambient one: a cross-tenant WRITE, which is worse
 * than a wrong read because it survives the call.
 *
 * ## Why both sides are asserted
 *
 * "The entry is in A" alone would pass if the code wrote to BOTH journals. "The entry
 * is not in B" alone would pass if it wrote nowhere at all. Only the pair proves the
 * write was routed. The third assertion — no `log.md` in the shared root — rules out
 * the file backend covering for a lost row.
 *
 * ## A third case left with its subject
 *
 * "rebuilds the index from the Stack it names when the answer is saved" asserted that a
 * SAVED answer rebuilt `index` as the named Stack's row. S6 refuses `query --save`, so no
 * query rebuilds an index at all and the case's subject no longer exists; keeping it would
 * mean asserting a rebuild that cannot happen. Its surface is covered by the two cases here
 * (Stack-scoped addressing and journalling) and by
 * `test/dimensions/regenerate-indices.test.ts`, whose "indexes a row-backed page" and
 * "falls back to disk when no Stack is configured" pin that artifact's row content and the
 * file's absence for the compile path, now its only producer.
 *
 * ## Why the tool is driven through MCP
 *
 * The defect lived in the wiring between the registered tool and the journal writer.
 * A helper that builds its own environment would pass while that wiring stayed broken,
 * so every case below calls the tool a caller actually calls.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { journalDescriptions, rowOnlyProviderModule, seedConceptPage } from "../fixtures/mcp-stack-rows.js";
import { buildServer, callTool } from "../fixtures/mcp-test-env.js";
import { createProbeStack } from "../dimensions/harness-lifecycle.js";
import type { ProbeStack } from "../dimensions/harness-lifecycle.js";
import { scratchProjectRoot } from "../fixtures/host-scratch.js";

/**
 * The page the stubbed selector picks; it only exists as a row.
 *
 * `vi.hoisted` because the `vi.mock` factory below runs while this file's imports are
 * being linked — before a module-body `const` would be initialized — and the factory
 * has to capture the id at that moment.
 */
const SELECTED_PAGE_ID = vi.hoisted(() => "concepts/journal-page");

/** The question text the journal entry must carry. */
const QUESTION = "what does the journal isolate?";

/**
 * Stub the LLM boundary only: page selection and the answer text.
 *
 * Retrieval, the registry seam, the tenant bind, the journal write and the row reads
 * stay production code, because they are what this file measures.
 */
vi.mock("../../packages/wiki/src/utils/llm.js", () => rowOnlyProviderModule(SELECTED_PAGE_ID));

describe("tool journal isolation", () => {
  let named: ProbeStack;
  let ambient: ProbeStack;
  let root: string;
  let saved: NodeJS.ProcessEnv;

  beforeEach(async () => {
    named = await createProbeStack("journal-named");
    ambient = await createProbeStack("journal-ambient");
    // No wiki/ tree: the page exists only as a row, so disk cannot answer either.
    root = await scratchProjectRoot("journal-isolation-");
    saved = { ...process.env };
    vi.stubEnv("LLMWIKI_PROVIDER", "anthropic");
    vi.stubEnv("ANTHROPIC_API_KEY", "offline-key");
    vi.stubEnv("LLMWIKI_EMBEDDINGS", "off");
  });

  afterEach(async () => {
    process.env = saved;
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    await named.harness.cleanup();
    await ambient.harness.cleanup();
    await rm(root, { recursive: true, force: true });
  });

  it("journals the question to the Stack it names, not the ambient one", async () => {
    await seedRowOnlyPage(named);
    // The process is bound to the OTHER Stack, exactly as a multi-tenant host is.
    process.env.AKS_STACK_ID = ambient.harness.stackId;
    const answered = await askViaTool(buildServer(root), named.harness.stackId);

    expect(answered.answer).toContain("ANSWER_FROM_ROWS");
    // Both sides: NOT in the ambient Stack...
    expect(await journalDescriptions(ambient.harness.stackId)).toEqual([]);
    // ...and written to the named one.
    expect(await journalDescriptions(named.harness.stackId)).toEqual([QUESTION]);
    // The rows path answered, so the shared file must not exist either.
    expect(existsSync(path.join(root, "log.md"))).toBe(false);
  }, 60_000);

  it("keeps journalling in place when the ambient environment names the same Stack", async () => {
    await seedRowOnlyPage(named);
    process.env.AKS_STACK_ID = named.harness.stackId;
    const answered = await askViaTool(buildServer(root), named.harness.stackId);

    expect(answered.answer).toContain("ANSWER_FROM_ROWS");
    // Exactly one entry: the control must not journal twice, once per route.
    expect(await journalDescriptions(named.harness.stackId)).toEqual([QUESTION]);
    expect(await journalDescriptions(ambient.harness.stackId)).toEqual([]);
  }, 60_000);

  // A third case here used to assert that a saved answer rebuilt `index` as the NAMED
  // Stack's row rather than the deployment's file. Its subject is gone with the save: S6
  // refuses `query --save`, so no query rebuilds an index at all, and a case kept for it
  // would be asserting a rebuild that cannot happen. The surface it observed is carried by
  // the two cases above (Stack-scoped addressing and journalling) plus
  // `test/dimensions/regenerate-indices.test.ts`, whose "indexes a row-backed page" and
  // "falls back to disk when no Stack is configured" assert the index artifact's row
  // CONTENT and the file's ABSENCE together for the compile path, which is now the only
  // producer of that artifact.
});

/** Seed the page the stubbed selector picks, as a row inside `stack`. */
async function seedRowOnlyPage(stack: ProbeStack): Promise<void> {
  await seedConceptPage(
    stack.harness,
    "journal-page",
    `---\ntitle: Journal Page\nsummary: lives in postgres\n---\n\nROW_ONLY_BODY\n`,
  );
}

/** Ask the registered tool one question naming `stackId`, returning the payload. */
async function askViaTool(
  server: ReturnType<typeof buildServer>,
  stackId: string,
  extra: Record<string, unknown> = {},
): Promise<{ answer?: string; saved?: unknown }> {
  const envelope = await callTool(server, "query_wiki", { question: QUESTION, stackId, ...extra });
  return JSON.parse(envelope.content[0]?.text ?? "{}") as { answer?: string; saved?: unknown };
}
