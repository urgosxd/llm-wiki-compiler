/**
 * @file src/commands/query-save.ts
 * @description The `query --save` destination, and the one sentence that refuses it.
 *
 * THE WRITE PATH IS GONE, and that is a decision, not an omission. S6 — the last open
 * ruling of `odd/tasks/wiki-concepts-only.md` — settled where a saved answer would go, and
 * the answer is NOWHERE: an answer is *derived*, while a concept is *compiled source
 * knowledge*, so persisting an answer under `concepts` would make generated material
 * indistinguishable from what a source actually said. The wiki therefore stores concepts,
 * and an answer is not one. The save is refused, never redirected.
 *
 * This module used to own `wiki/queries/<slug>.md` — a directory nothing collects,
 * resolves or exports any more — so it now owns the refusal instead of a producer pointed
 * at a dead destination. Keeping the sentence here means the CLI, the SDK result, the MCP
 * tool and the docs cannot drift apart.
 *
 * `summarizeAnswer` keeps its long-standing re-export from this module: consumers and
 * tests import it through `commands/query.js`, and the helper itself is unaffected by the
 * ruling.
 */

export { summarizeAnswer } from "./query-document.js";

/**
 * Why a requested save is refused, rendered verbatim by every caller and by the docs.
 *
 * One sentence, and it names the reason rather than the mechanics: the destination is not
 * missing, it is wrong.
 */
export const SAVED_ANSWER_REFUSAL =
  "query --save refused: the wiki stores concepts, and an answer is not one.";
