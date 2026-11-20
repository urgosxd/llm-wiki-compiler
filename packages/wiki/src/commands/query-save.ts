/**
 * @file src/commands/query-save.ts
 * @description The `query --save` write path — persists a generated answer as a
 * `wiki/queries/<slug>.md` page and refreshes the index/embeddings so the answer
 * is immediately retrievable.
 *
 * Split out of `query.ts` to keep that command file within the project size
 * budget; the answer-generation pipeline stays in `query.ts` and calls
 * {@link maybeSaveQueryPage} once the answer is produced.
 */

import path from "path";
import { atomicWrite, slugify } from "../utils/markdown.js";
export { summarizeAnswer } from "./query-document.js";
import { updateEmbeddingsLockedCore } from "../utils/embeddings.js";
import { qualifiedPageId } from "../utils/page-id.js";
import { handleSafeEmbeddingFailure } from "../utils/embeddings-batch.js";
import * as output from "../utils/output.js";
import { regenerateIndices } from "../dimensions/wiki/page-source-seam.js";

/**
 * Where a saved answer is written.
 *
 * `query --save` still targets `wiki/queries/` because WHERE saved answers live is
 * an OPEN product decision (`odd/tasks/wiki-concepts-only.md`, S6): either the verb
 * refuses, or answers persist under `concepts`. The literal is LOCAL on purpose — it
 * is a write destination for one verb, not a page category, and nothing may collect,
 * resolve or export it as one.
 */
const SAVED_ANSWER_DIR = "wiki/queries";

/**
 * Save a query answer as a wiki page in the queries/ directory,
 * then regenerate the wiki index so the answer is immediately retrievable.
 *
 * NOTE: This path writes directly to wiki/queries/ with NO trust-routed planner
 * evaluation. It is gated by {@link maybeSaveQueryPage}, which DISABLES the save
 * in profile-enabled (non-default-profile) projects and holds the project lock
 * around the default-profile decision and write. Do not call this directly from
 * an unlocked or profile-enabled context — route through {@link maybeSaveQueryPage}.
 *
 * @param root - Absolute path to the project root directory.
 * @param question - The original question used as the page title.
 * @param document - The canonical serialized query document.
 * @param env - Environment naming the Stack this save belongs to; `process.env` when
 *   omitted, which keeps the CLI caller (whose Stack IS the process) byte-identical.
 *   The index regeneration below is Stack-scoped, so a caller saving on behalf of a
 *   NAMED Stack must pass its own environment here or the index is rebuilt for the
 *   deployment's Stack instead of the tenant's.
 */
export async function saveQueryPageLocked(
  root: string,
  question: string,
  document: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const slug = slugify(question);
  const filePath = path.join(root, SAVED_ANSWER_DIR, `${slug}.md`);

  await atomicWrite(filePath, document);

  output.status("+", output.success(`Saved query → ${output.source(filePath)}`));

  // Regenerate the index so the saved query is immediately discoverable
  // by the next query's page-selection step.
  await regenerateIndices(root, env, { skipMoc: true });

  // Index the new query so semantic search retrieves it on the next question.
  // maybeSaveQueryPage already holds the project lock, so call the lock-free
  // core. The saved page lives under wiki/queries/, so qualify it under `queries/`.
  // Non-critical: embedding failures (e.g. missing VOYAGE_API_KEY) don't block save.
  try {
    await updateEmbeddingsLockedCore(root, [qualifiedPageId(path.basename(SAVED_ANSWER_DIR), slug)]);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    handleSafeEmbeddingFailure(err, `Skipped embeddings update: ${message}`);
  }

  return slug;
}
