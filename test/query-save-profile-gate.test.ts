/**
 * @file The refusal precedes every gate, lock and write a save used to pass through.
 *
 * These cases used to pin FIX #6: `query --save` was disabled in profile-enabled projects,
 * and in a default project it wrote `wiki/queries/<slug>.md` while holding the project
 * lock. S6 removed the destination AND the save (`odd/tasks/wiki-concepts-only.md`), so the
 * surface these cases guard is now the ORDERING of the refusal: it answers before any
 * profile decision, before any lock and before any write. That ordering IS the "no debris"
 * claim - a refusal that ran after a lock or a profile read would have done work for an
 * outcome it already knew.
 *
 * The profile fixture stays on purpose. It is what makes "before any profile work" checkable
 * rather than asserted: if a second profile authority ever returned, a refusal that waited
 * for its answer would be the first thing to notice.
 */
import "./fixtures/file-mode.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import { maybeSaveQueryPage } from "../packages/wiki/src/commands/query-publication.js";
import type { QueryResult } from "../packages/wiki/src/utils/types.js";
import { acquireLock, releaseLock } from "../packages/wiki/src/utils/lock.js";
import { makeTempRoot } from "./fixtures/temp-root.js";
import { buildResearchLiteProject } from "./fixtures/profile-fixtures.js";

const QUESTION = "What is attention?";
const ANSWER = "Attention is a weighting mechanism over a sequence.";

/** The one refusal a save request receives, whatever condition surrounds the request. */
const REFUSAL = "query --save refused: the wiki stores concepts, and an answer is not one.";

/** The refusal, shaped exactly as `QueryResult` carries it. */
function refusal(): QueryResult["publicationRefusal"] {
  return { code: "answers-not-persisted", targets: [], message: REFUSAL };
}

/** What the save request produced, asserting every part of the refusal on the way. */
function requestSave(root: string, save = true): QueryResult["publicationRefusal"] {
  const result = maybeSaveQueryPage({ root, question: QUESTION, answer: ANSWER, save });
  expect(result.publicationRefusal).toEqual(refusal());
  return result.publicationRefusal;
}

describe("query --save refusal precedes every gate", () => {
  let root: string;

  beforeEach(async () => {
    root = await makeTempRoot("qsave-gate");
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("refuses a save request in a default project and writes no page or index", async () => {
    requestSave(root);

    expect(await readdir(path.join(root, "wiki/queries"))).toEqual([]);
    expect(await readdir(path.join(root, "wiki"))).not.toContain("index.md");
  });

  it("answers synchronously, so no profile read, lock or validation can run first", async () => {
    // A refusal that awaited anything - a profile decision, the mutation lock, a fresh
    // citation resolution - would hand back a promise. This asserts the absence of every
    // await point at once, which is the ordering claim in its strongest form.
    const pending = maybeSaveQueryPage({ root, question: QUESTION, answer: ANSWER, save: true });
    expect(pending).not.toBeInstanceOf(Promise);

    // And the same refusal arrives while a cooperating writer holds the project lock: the
    // refusal is not queued behind it, and it does not release what it never took.
    expect(await acquireLock(root, { quiet: true })).toBe(true);
    try {
      expect(requestSave(root)).toEqual(refusal());
      expect(await acquireLock(root, { quiet: true })).toBe(false);
    } finally {
      await releaseLock(root);
    }
  });

  it("refuses identically in a profile-enabled project", async () => {
    await buildResearchLiteProject(root);

    expect(requestSave(root)).toEqual(refusal());
    expect(await readdir(path.join(root, "wiki/queries"))).toEqual([]);
  });

  it("leaves a query that never asked to save with no publication fields at all", async () => {
    const result = maybeSaveQueryPage({ root, question: QUESTION, answer: ANSWER, save: false });

    expect(result).toEqual({});
    expect(await readdir(path.join(root, "wiki/queries"))).toEqual([]);
  });
});
