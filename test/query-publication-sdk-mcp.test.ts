/**
 * SDK and registered MCP query handlers share the real publication outcome. Only the
 * provider boundary is stubbed; admission, output scopes and the refusal are production
 * code. The MCP schema remains save-only with no review option.
 *
 * `save` is REFUSED (`odd/tasks/wiki-concepts-only.md`, S6): the wiki stores concepts, and an
 * answer is not one. So the cases here pin that the refusal - not a page - is what both
 * surfaces return, quietly and with the answer preserved.
 *
 * The two surfaces read DIFFERENT backends, on purpose. `createWiki`/`queryCommand`
 * resolve their corpus from `process.env`, which is left unbound, so the SDK cases
 * keep exercising the staged `wiki/` tree — and because the runner seeds a database
 * into every worker, those cases declare the no-database mode for themselves with
 * `withFileMode` rather than inheriting one they never use. `query_wiki` takes a
 * REQUIRED `stackId`, and a named Stack resolves its pages and its review candidates
 * from Postgres — so the MCP cases seed those same rows on a provisioned Stack and
 * pass its id, and they keep the database this file was seeded with.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWiki, ProviderUnavailableError } from "../packages/wiki/src/index.js";
import type { QueryResult } from "../packages/wiki/src/utils/types.js";
import queryCommand, { generateAnswer } from "../packages/wiki/src/commands/query.js";
import { insertCandidateRow } from "./fixtures/candidate-rows.js";
import { journalEntries, seedConceptPage } from "./fixtures/mcp-stack-rows.js";
import { callClaude } from "../packages/wiki/src/utils/llm.js";
import { useTempRoot } from "./fixtures/temp-root.js";
import { stageCitationWorkspace, citationWorkspaceBytes } from "./fixtures/query-answer-citations.js";
import { SAMPLE_PROFILE } from "./fixtures/profile-fixtures.js";
import { buildServer } from "./fixtures/mcp-test-env.js";
import { createProbeStack } from "./dimensions/harness-lifecycle.js";
import type { ProbeStack } from "./dimensions/harness-lifecycle.js";
import { withFileMode, usePerCaseFileMode } from "./fixtures/file-mode.js";

// The SDK/CLI cases read the staged `wiki/` tree and declare file mode each; the MCP cases
// seed rows on a provisioned Stack and keep the database this worker was seeded with.
usePerCaseFileMode();

vi.mock("../packages/wiki/src/utils/llm.js", () => ({ callClaude: vi.fn() }));
const ctx = useTempRoot();

/** The refusal every save request receives, wherever it is made. */
const REFUSAL = "query --save refused: the wiki stores concepts, and an answer is not one.";

let stack: ProbeStack;

beforeEach(async () => {
  vi.stubEnv("LLMWIKI_PROVIDER", "anthropic");
  vi.stubEnv("ANTHROPIC_API_KEY", "offline-key");
  vi.stubEnv("VOYAGE_API_KEY", "");
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "");
  vi.stubEnv("LLMWIKI_CLAUDE_SETTINGS_PATH", path.join(ctx.dir, "no-settings.json"));
  vi.stubEnv("LLMWIKI_EMBEDDINGS", "off");
  await stageCitationWorkspace(ctx.dir);
  answerWith("Retained [[alpha]].");
  stack = await createProbeStack("query-publication-mcp");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await stack.harness.cleanup();
});

/**
 * Mirror the staged workspace into the fixture Stack's rows.
 *
 * A Stack-scoped query reads its corpus and its pending candidates from Postgres, so
 * the staged `wiki/concepts/alpha.md` file and `.llmwiki/candidates/pending-beta.json`
 * are invisible to it. The page is seeded through the sink production uses; the review
 * queue has no production writer left (the store's write half is retired), so its row
 * comes from test-only SQL and the citation report below (resolved / pending / broken)
 * stays meaningful.
 *
 * @param probe - The provisioned Stack to seed.
 */
async function seedStackCorpus(probe: ProbeStack): Promise<void> {
  await seedConceptPage(
    probe.harness,
    "alpha",
    "---\ntitle: Alpha\nsummary: Retained grounding\nsources: []\n---\nAlpha body.\n",
  );
  await insertCandidateRow(probe.harness.db, probe.harness.stackId, {
    id: "pending-beta",
    slug: "beta",
    title: "Beta",
    summary: "Pending",
    sources: [],
    body: "Beta body.",
    generatedAt: "2026-09-18T00:00:00Z",
    reviewMode: "forced",
    heldReasons: [{ code: "manual-review-requested" }],
  });
}

/**
 * The journal headings `stackId` holds, rendered as `operation | description`.
 *
 * @param stackId - The Stack whose journal to read.
 * @returns Heading lines, oldest first.
 */
async function journalHeadings(stackId: string): Promise<string[]> {
  return (await journalEntries(stackId)).map((entry) => `${entry.operation} | ${entry.description}`);
}

/**
 * The deployment's journal: `log.md` at the project root, or empty when absent.
 *
 * @param root - Project root directory.
 * @returns The whole file, or `""` when this deployment wrote no file journal.
 */
async function deploymentJournal(root: string): Promise<string> {
  return readFile(path.join(root, "log.md"), "utf8").catch(() => "");
}

/** Stub the two provider requests without replacing retrieval or publication. */
function answerWith(answer: string): void {
  vi.mocked(callClaude).mockReset().mockImplementation(async (options) => {
    if (options.tools) return JSON.stringify({ pages: ["concepts/alpha"], reasoning: "Alpha" });
    options.onToken?.(answer);
    return answer;
  });
}

it("guards missing credentials at the SDK entrypoint", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "");
  const wiki = createWiki({ root: ctx.dir });
  await expect(wiki.query("Explain alpha")).rejects.toBeInstanceOf(ProviderUnavailableError);
  expect(callClaude).not.toHaveBeenCalled();
});

it("refuses the query command on a project with no compiled pages", async () => {
  await withFileMode(async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const status = vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(queryCommand(path.join(ctx.dir, "uncompiled"), "Explain alpha", { save: true })).resolves.toBeUndefined();
    expect(status.mock.calls.flat().join(" ")).toContain("No compiled pages found");
    expect(callClaude).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});

it.each([
  { save: true, answer: "Retained [[alpha]].", field: "publicationRefusal" },
  { save: true, answer: "Pending [[beta]].", field: "publicationRefusal" },
  { save: false, answer: "Broken [[missing]].", field: undefined },
])("returns distinct quiet SDK result $field for $answer", async ({ save, answer, field }) => {
  answerWith(answer);
  await withFileMode(async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const stdout = vi.spyOn(process.stdout, "write");
    const stderr = vi.spyOn(process.stderr, "write");
    const { query } = createWiki({ root: ctx.dir });
    const result = await query("Explain alpha", { save });
    expect(result.answer).toBe(answer);
    for (const key of ["saved", "publicationRefusal"] as const) {
      if (key === field) expect(result[key]).toBeTruthy();
      else expect(result).not.toHaveProperty(key);
    }
    expect(result).not.toHaveProperty("candidateId");
    expect(callClaude).toHaveBeenCalledTimes(2);
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
  });
});


it("refuses a save request and writes no page, never a review candidate", async () => {
  await writeFile(path.join(ctx.dir, ".llmwiki/profile.json"), JSON.stringify(SAMPLE_PROFILE));
  await withFileMode(async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const result: QueryResult = await createWiki({ root: ctx.dir }).query("Explain alpha", { save: true });
    expect(result.answer).toBe("Retained [[alpha]].");
    expect(result.saved).toBeUndefined();
    expect(result.publicationRefusal).toEqual({
      code: "answers-not-persisted",
      targets: [],
      message: REFUSAL,
    });
    expect(result).not.toHaveProperty("candidateId");
    // Neither a page nor a review candidate: the request produced no persisted artefact at all.
    await expect(readFile(path.join(ctx.dir, "wiki/queries/explain-alpha.md"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(log).not.toHaveBeenCalled();
    expect(callClaude).toHaveBeenCalledTimes(2);
  });
});

it("surfaces the refusal for an unwritable page path instead of swallowing the request", async () => {
  // The path the save used to occupy is a DIRECTORY, which is what made the old write path
  // reject with `EISDIR`. A swallow would be the dangerous outcome: the caller asked for a
  // page, and a quiet success would tell it the page exists. Nothing is written now, so the
  // refusal is what comes back, and the directory is untouched.
  const target = path.join(ctx.dir, "wiki/queries/explain-alpha.md");
  await mkdir(target);
  await withFileMode(async () => {
    const result: QueryResult = await createWiki({ root: ctx.dir }).query("Explain alpha", { save: true });
    expect(result.publicationRefusal?.message).toBe(REFUSAL);
    expect(result.saved).toBeUndefined();
    expect(await readdir(target)).toEqual([]);
    expect(callClaude).toHaveBeenCalledTimes(2);
  });
});

it.each([false, true])("real MCP query returns the answer with save=%s and observable refusal only when requested", async (save) => {
  if (!stack.harness.reachable) return;
  await seedStackCorpus(stack);
  answerWith("Both [[beta]] [[missing]].");
  const before = await citationWorkspaceBytes(ctx.dir);
  const server = buildServer(ctx.dir);
  const client = new Client({ name: "publication-test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const query = (await client.listTools()).tools.find((tool) => tool.name === "query_wiki")!;
  expect(query.inputSchema.properties).toHaveProperty("save");
  expect(query.inputSchema.properties).not.toHaveProperty("review");
  const envelope = await client.callTool({
    name: "query_wiki",
    arguments: { question: "Explain alpha", save, stackId: stack.harness.stackId },
  });
  const result = (envelope.structuredContent as { result: QueryResult }).result;
  expect(result.answer).toBe("Both [[beta]] [[missing]].");
  expect(result.saved).toBeUndefined();
  if (save) {
    expect(result.publicationRefusal).toEqual({ code: "answers-not-persisted", targets: [], message: REFUSAL });
  } else expect(result).not.toHaveProperty("publicationRefusal");
  const content = envelope.content as Array<{ type: string; text: string }>;
  expect(JSON.parse(content[0].text)).toEqual(result);
  expect(await citationWorkspaceBytes(ctx.dir)).toEqual(before);
  // Both sides, because either alone passes for the wrong reason. The entry IS in the
  // journal of the Stack the call named...
  expect(await journalHeadings(stack.harness.stackId)).toEqual(["query | Explain alpha"]);
  // ...and it is NOT in the deployment's journal. That is `log.md`, which is what a
  // project whose environment binds no Stack writes; nothing else in the workspace
  // changed above, so the file must not have gained the entry.
  expect(await deploymentJournal(ctx.dir)).not.toContain("query | Explain alpha");
  expect(callClaude).toHaveBeenCalledTimes(2);
  await client.close();
  await server.close();
});
