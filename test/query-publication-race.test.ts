/**
 * @file A race cannot decide a save, because no save happens.
 *
 * These cases raced a real publication: a target could be deleted or have its alias
 * removed while the answer was being generated, and a second resolution UNDER the project
 * lock decided whether the document was written. S6 removed the write
 * (`odd/tasks/wiki-concepts-only.md`), so there is no under-lock resolution and no lock to
 * pause at - and the surface worth pinning is precisely that: **the refusal does not depend
 * on under-lock state, because there is no write for that state to authorize.**
 *
 * The two properties below are the observable half of the same claim:
 *
 *   1. NO LOCK IS TAKEN. A cooperating writer's lock, held for the whole call, neither
 *      blocks the answer nor is released by it. A regression that reintroduced
 *      `acquireMutationLockBlocking` would hang here against a 30 s timeout, and a
 *      regression that acquired and released would fail the "still ours" assertion.
 *   2. NO FRESH RESOLUTION DECIDES ANYTHING. Deleting the cited page mid-answer - the exact
 *      change the old race used to force a `broken` refusal - leaves the outcome unchanged:
 *      the answer, its advisory report and the refusal are the same, and no page appears.
 *
 * Only provider generation is stubbed; retrieval, hydration, the advisory report, the
 * refusal and the activity log are production code.
 */
import "./fixtures/file-mode.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { unlinkSync } from "node:fs";
import path from "node:path";
import { generateAnswer } from "../packages/wiki/src/commands/query.js";
import { callClaude } from "../packages/wiki/src/utils/llm.js";
import { acquireLock, releaseLock } from "../packages/wiki/src/utils/lock.js";
import { useTempRoot } from "./fixtures/temp-root.js";
import { stageCitationWorkspace } from "./fixtures/query-answer-citations.js";

vi.mock("../packages/wiki/src/utils/llm.js", () => ({ callClaude: vi.fn() }));
const ctx = useTempRoot();
const ANSWER = "The answer cites [[Target]].";
const REFUSAL = "query --save refused: the wiki stores concepts, and an answer is not one.";

/** The page the answer's only citation resolves to, written per case. */
function targetPage(): string {
  return path.join(ctx.dir, "wiki/concepts/target.md");
}

/** Assert no page and no index regeneration was produced for the answer. */
async function expectNoPageWritten(): Promise<void> {
  expect(await readdir(path.join(ctx.dir, "wiki/queries"))).toEqual([]);
  expect(await readFile(path.join(ctx.dir, "wiki/index.md"), "utf8")).toBe("# Wiki\n");
}

beforeEach(async () => {
  vi.stubEnv("VOYAGE_API_KEY", "");
  await stageCitationWorkspace(ctx.dir);
  await writeFile(targetPage(), "---\naliases: [Target]\n---\nTarget body.");
  vi.mocked(callClaude).mockReset().mockImplementation(async (options) => options.tools
    ? JSON.stringify({ pages: ["concepts/alpha"], reasoning: "Selected alpha" }) : ANSWER);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(ctx.dir, { recursive: true, force: true });
});

it("neither waits for nor releases the project lock a save used to hold", async () => {
  // A cooperating writer holds the lock for the whole call.
  expect(await acquireLock(ctx.dir, { quiet: true })).toBe(true);
  try {
    const result = await generateAnswer(ctx.dir, "Explain Target", { save: true });

    expect(result.answer).toBe(ANSWER);
    expect(result.publicationRefusal?.message).toBe(REFUSAL);
    expect(result.saved).toBeUndefined();
    // The refusal did not queue behind the lock, and it did not release what it never took.
    expect(await acquireLock(ctx.dir, { quiet: true })).toBe(false);
  } finally {
    await releaseLock(ctx.dir);
  }
  await expectNoPageWritten();
}, 30_000);

it("is not decided by a target that vanishes after the answer was generated", async () => {
  const result = await generateAnswer(ctx.dir, "Explain Target", {
    save: true,
    // The mid-answer change the old race forced: the cited page is gone before the save
    // decision runs. It can no longer decide anything, because nothing is authorized.
    onToken: () => unlinkSync(targetPage()),
  });

  expect(result.answer).toBe(ANSWER);
  // The advisory report was taken while the page still existed, and the refusal is the
  // product rule rather than the citation verdict a fresh resolution would have produced.
  expect(result.answerCitations?.citations[0].status).toBe("resolved");
  expect(result.publicationRefusal?.message).toBe(REFUSAL);
  expect(result.publicationRefusal?.code).toBe("answers-not-persisted");
  expect(result.saved).toBeUndefined();
  await expectNoPageWritten();
  expect(await readFile(path.join(ctx.dir, "log.md"), "utf8")).toContain("query | Explain Target");
  expect(callClaude).toHaveBeenCalledTimes(2);
}, 30_000);
