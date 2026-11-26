/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-block-refusal.ts
 * @description The refusal a compile answers when it persisted a GRAVE provider judgement: the
 * status, the tokens that answer it, and the sentence that stops it lying about the write.
 *
 * ## Why this refusal exists at all
 *
 * A `HIGH` contradiction used to leave nothing behind but a row in `kg_contradiction_findings`: the
 * response said `200` with `contradiction_findings: 1`, and the only way to learn that a human had to
 * decide something was to read the table. So the grave conflict was neither refused nor answerable,
 * which is the deadlock S5 forbids. The run now REFUSES and carries the block tokens, mirroring the
 * wiki hold's `ingest_blocked_by_threat`, with one deliberate difference stated below.
 *
 * ## Why the refusal may not say "nothing was stored"
 *
 * The judgement happens AFTER the write transaction has committed, because an open transaction
 * across a billed provider call is exactly the shape this architecture refuses. So unlike the
 * verdict gate — whose throw IS the rollback — this refusal leaves every row where it put it: the
 * graph, the findings, the affected-row join rows and the blocks are all STORED. A client that read
 * this as "my compile failed and nothing landed" would re-ingest a document that is already stored,
 * and its body therefore states, in its own words, that the write landed and that the run is
 * withheld rather than undone.
 *
 * ## Why the tokens are PLURAL
 *
 * One compile can judge several candidates and find more than one grave conflict, so one refusal can
 * hold several blocks. A singular `token` would have forced a client to pick one and silently leave
 * the rest unanswered, which is the same deadlock in a smaller shape.
 *
 * ## Why an ANSWERED block is not named here
 *
 * A block a human already justified or rejected is not a decision anyone still owes, so naming it
 * would refuse a run with a token its resolver refuses in turn. Only OPEN blocks appear, which is
 * also what makes a re-compile of the same unchanged document answer `200` once its findings have
 * been answered.
 */
import type { ContradictionOutcome } from "./compile-chunks.js";

/**
 * The status a withheld compile answers.
 *
 * `409 Conflict`, the same status the verdict gate's refusal uses and the status the API host
 * answers a blocked ingest with, so a client that already understands one block understands this
 * one. The `code` is what separates the two: this one left rows behind and the verdict gate's did
 * not.
 */
export const WITHHELD_STATUS = 409;

/** The `code` that separates this refusal from the verdict gate's, pinned by the route's suite. */
const WITHHELD_CODE = "compile_withheld_by_contradiction";

/**
 * What one withheld compile tells a client.
 *
 * `message` is the sentence a human reads and `nextStep` is the one an agent acts on: the first
 * describes what already happened, the second what is still owed. Both name a surface, because a
 * refusal that did not say where to answer would be a block nobody can close.
 */
export interface WithheldCompileBody {
  /** `compile_withheld_by_contradiction`, so a client branches on the code and not on a status. */
  readonly code: string;
  /** What happened, in words that state the write landed and the run is withheld. */
  readonly message: string;
  /** The handles this refusal holds, and where to use them. */
  readonly pending: {
    /** One `res_` token per open block, in the order the findings were persisted. */
    readonly tokens: readonly string[];
    /** The `kgf:` finding each token holds, in the same order. */
    readonly findingIds: readonly string[];
    /** The one instruction that closes the run's block. */
    readonly nextStep: string;
  };
}

/**
 * The sentence that stops this refusal from lying about the write.
 *
 * Four claims, each one something a client would otherwise assume the other way: the rows were
 * WRITTEN, the transaction was NOT rolled back, the run is WITHHELD pending an answer, and nothing
 * about the graph was silently rewritten by the judgement that withheld it.
 *
 * @param stackId - The Stack the run wrote to.
 * @param blocks - How many open blocks the run left.
 * @returns The operator-facing sentence.
 */
function withheldMessage(stackId: string, blocks: number): string {
  return (
    `The compile was WRITTEN, not rolled back: this run persisted ${String(blocks)} grave ` +
    `(HIGH) contradiction finding${blocks === 1 ? "" : "s"} in Stack ${stackId}, together with ` +
    `the graph rows they judge, and those rows are stored. The run is withheld: each open block ` +
    `below waits for a human to justify or reject it, until then this Stack is not cleared as ` +
    `consistent, and no entity and no relationship was changed by the judgement.`
  );
}

/**
 * The `nextStep` an agent acts on: where the tokens go, and what each verdict means.
 *
 * @param stackId - The Stack the tokens belong to.
 * @returns The instruction.
 */
function withheldNextStep(stackId: string): string {
  return (
    `Answer each token with resolve_contradiction_block (MCP) or ` +
    `POST /stacks/${stackId}/contradiction-blocks/:token/resolve (HTTP): justified records that ` +
    `both claims stand, rejected records that the pair is a real conflict. Nothing is re-ingested.`
  );
}

/**
 * The refusal one compile outcome earns, or `undefined` when it may answer normally.
 *
 * @param stackId - The Stack the compile wrote to.
 * @param outcome - What the semantic assessment persisted, or why it persisted nothing.
 * @returns The body to answer `409` with, or `undefined` when no open block is waiting.
 */
export function withheldCompileRefusal(
  stackId: string,
  outcome: ContradictionOutcome,
): WithheldCompileBody | undefined {
  if (outcome.kind !== "assessed" || outcome.openBlocks.length === 0) return undefined;
  return {
    code: WITHHELD_CODE,
    message: withheldMessage(stackId, outcome.openBlocks.length),
    pending: {
      tokens: outcome.openBlocks.map((block) => block.token),
      findingIds: outcome.openBlocks.map((block) => block.findingId),
      nextStep: withheldNextStep(stackId),
    },
  };
}
