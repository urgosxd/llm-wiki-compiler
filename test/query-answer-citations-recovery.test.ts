/**
 * @file Query recovery witnesses use real unreadable unrelated pages and real saves.
 * Only the LLM provider is mocked: strict collection, retrieval, persistence,
 * activity logging, and SDK quiet scopes all exercise production code.
 *
 * The save half of this file was RE-POINTED by S6 (`odd/tasks/wiki-concepts-only.md`): a
 * requested save is refused, with the answer preserved and nothing written, so the recovery
 * claims that used to be phrased as "and then the save still succeeded" are now phrased as
 * "and then the refusal is still the refusal". The citation-recovery claims are unchanged.
 *
 * One case is gone with its subject: "saves when advisory reporting fails but authoritative
 * validation succeeds" existed because the save ran its OWN fresh validation, so an advisory
 * failure could be recovered while publication still succeeded. There is no save-time
 * validation any more (nothing is written, so nothing is authorized), which makes that case
 * indistinguishable from the unreadable-collection case above it - and that case asserts
 * everything it asserted: answer preserved, collection unavailable, log written, no page.
 */
import "./fixtures/file-mode.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createWiki } from "../packages/wiki/src/index.js";
import { generateAnswer } from "../packages/wiki/src/commands/query.js";
import { reportAnswerCitations } from "../packages/wiki/src/citations/answer-report.js";
import { callClaude } from "../packages/wiki/src/utils/llm.js";
import * as activityLog from "../packages/wiki/src/utils/activity-log.js";
import type { QueryResult } from "../packages/wiki/src/utils/types.js";
import { useTempRoot } from "./fixtures/temp-root.js";
import { stageCitationWorkspace, citationWorkspaceBytes } from "./fixtures/query-answer-citations.js";

vi.mock("../packages/wiki/src/utils/llm.js", () => ({ callClaude: vi.fn() }));
const ctx = useTempRoot();
const ANSWER = "The answer cites [[Alpha]].";
const REFUSAL = "query --save refused: the wiki stores concepts, and an answer is not one.";
beforeEach(async () => {
  vi.stubEnv("LLMWIKI_PROVIDER", "anthropic");
  vi.stubEnv("ANTHROPIC_API_KEY", "offline-test-key");
  vi.stubEnv("VOYAGE_API_KEY", "");
  await stageCitationWorkspace(ctx.dir);
  vi.mocked(callClaude).mockReset().mockImplementation(async (options) => {
    if (options.tools) return JSON.stringify({ pages: ["concepts/alpha"], reasoning: "Selected alpha" });
    options.onToken?.(ANSWER);
    return ANSWER;
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** Prove a real permission failure before exercising the query boundary. */
async function unreadablePage(): Promise<string> {
  const file = path.join(ctx.dir, "wiki/concepts/unrelated.md");
  await writeFile(file, "---\ntitle: Unrelated\n---\nUnrelated body.\n");
  await chmod(file, 0o000);
  await expect(readFile(file)).rejects.toMatchObject({ code: "EACCES" });
  return file;
}

it("preserves the paid answer and log but refuses the save when authoritative collection is unavailable", async () => {
  const file = await unreadablePage();
  await chmod(file, 0o644);
  const before = await citationWorkspaceBytes(ctx.dir);
  const indexBefore = await readFile(path.join(ctx.dir, "wiki/index.md"));
  const embeddings = path.join(ctx.dir, ".llmwiki/embeddings.json");
  await writeFile(embeddings, "sentinel embeddings");
  await chmod(file, 0o000);
  await expect(reportAnswerCitations(ctx.dir, ANSWER)).rejects.toMatchObject({ code: "EACCES" });
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const result = await createWiki({ root: ctx.dir }).query("Explain alpha", { save: true });
  expect(result.answer).toBe(ANSWER);
  expect(result.pageIds).toEqual(["concepts/alpha"]);
  expect(result).not.toHaveProperty("answerCitations");
  expect(JSON.parse(JSON.stringify(result))).not.toHaveProperty("answerCitations");
  expect(result.saved).toBeUndefined();
  // The refusal is the product rule, not the collection failure: an unavailable index used to
  // become a `unavailable` refusal, and nothing is validated now, so it cannot.
  expect(result.publicationRefusal).toEqual({ code: "answers-not-persisted", targets: [], message: REFUSAL });
  await expect(readFile(path.join(ctx.dir, "wiki/queries/explain-alpha.md"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(path.join(ctx.dir, "log.md"), "utf8")).toContain("query | Explain alpha\n- Pages: [[concepts/alpha]]");
  expect(callClaude).toHaveBeenCalledTimes(2);
  expect(log).not.toHaveBeenCalled();
  expect(warn).not.toHaveBeenCalled();
  await chmod(file, 0o644);
  expect(await citationWorkspaceBytes(ctx.dir)).toEqual(before);
  expect(await readFile(path.join(ctx.dir, "wiki/index.md"))).toEqual(indexBefore);
  expect(await readFile(embeddings, "utf8")).toBe("sentinel embeddings");
});

it("returns unavailable quietly without saving or changing page/candidate bytes", async () => {
  const file = await unreadablePage();
  await chmod(file, 0o644);
  const before = await citationWorkspaceBytes(ctx.dir);
  await chmod(file, 0o000);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const result = await createWiki({ root: ctx.dir }).query("Explain alpha");
  expect(result.answer).toBe(ANSWER);
  expect(result).not.toHaveProperty("answerCitations");
  expect(result.saved).toBeUndefined();
  // A query that did not ask to save carries no publication fields at all.
  expect(result).not.toHaveProperty("publicationRefusal");
  await chmod(file, 0o644);
  expect(await citationWorkspaceBytes(ctx.dir)).toEqual(before);
  expect(await readFile(path.join(ctx.dir, "log.md"), "utf8")).toContain("query | Explain alpha");
  expect(callClaude).toHaveBeenCalledTimes(2);
  expect(log).not.toHaveBeenCalled();
  expect(warn).not.toHaveBeenCalled();
});

it("distinguishes successful no-link collection from unavailable no-link collection", async () => {
  vi.mocked(callClaude).mockImplementation(async (options) => options.tools
    ? JSON.stringify({ pages: ["concepts/alpha"], reasoning: "Selected alpha" }) : "Plain answer.");
  const wiki = createWiki({ root: ctx.dir });
  expect((await wiki.query("Explain alpha")).answerCitations).toEqual({ version: 1, citations: [] });
  await unreadablePage();
  const result = await wiki.query("Explain alpha");
  expect(result.answer).toBe("Plain answer.");
  expect(result).not.toHaveProperty("answerCitations");
  expect(callClaude).toHaveBeenCalledTimes(4);
});

it("cannot be turned into a failure by a directory sitting at the page path", async () => {
  await unreadablePage();
  // The path the save used to occupy is a DIRECTORY, which is what made the old write path
  // reject with `EISDIR`. Nothing is attempted now, so the request resolves with the refusal
  // instead of rejecting - and the failure that used to be surfaced is gone with the write.
  const target = path.join(ctx.dir, "wiki/queries/explain-alpha.md");
  await mkdir(target);
  const result: QueryResult = await createWiki({ root: ctx.dir }).query("Explain alpha", { save: true });
  expect(result.publicationRefusal).toEqual({ code: "answers-not-persisted", targets: [], message: REFUSAL });
  expect(result.answer).toBe(ANSWER);
  expect(result.saved).toBeUndefined();
  expect(callClaude).toHaveBeenCalledTimes(2);
  expect(await readFile(path.join(ctx.dir, "log.md"), "utf8")).toContain("query | Explain alpha");
  expect(await readFile(path.join(ctx.dir, "wiki/index.md"), "utf8")).toBe("# Wiki\n");
});

it("propagates generation failure before collection, saving, or logging", async () => {
  await unreadablePage();
  const failure = new Error("provider generation failed");
  vi.mocked(callClaude).mockImplementation(async (options) => {
    if (options.tools) return JSON.stringify({ pages: ["concepts/alpha"], reasoning: "Selected alpha" });
    throw failure;
  });
  await expect(createWiki({ root: ctx.dir }).query("Explain alpha", { save: true })).rejects.toBe(failure);
  await expect(readFile(path.join(ctx.dir, "wiki/queries/explain-alpha.md"))).rejects.toMatchObject({ code: "ENOENT" });
  await expect(readFile(path.join(ctx.dir, "log.md"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("preserves the existing warning-only behavior of real activity-log write failure", async () => {
  await unreadablePage();
  await mkdir(path.join(ctx.dir, "log.md"));
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const result = await generateAnswer(ctx.dir, "Explain alpha", { save: true });
  expect(result.answer).toBe(ANSWER);
  expect(result.publicationRefusal?.code).toBe("answers-not-persisted");
  expect(log.mock.calls.flat().join(" ")).toContain("Skipped log.md update:");
  await expect(readFile(path.join(ctx.dir, "wiki/queries/explain-alpha.md"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("propagates an error escaping the activity-log boundary without turning it into refusal", async () => {
  const failure = new Error("activity-log boundary failure");
  vi.spyOn(activityLog, "appendLog").mockRejectedValueOnce(failure);
  await expect(createWiki({ root: ctx.dir }).query("Explain alpha")).rejects.toBe(failure);
});
