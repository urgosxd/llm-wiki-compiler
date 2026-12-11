/**
 * @file T11 — `materialize()` REFUSES to run without the transaction it must join.
 *
 * ## Why this case exists
 *
 * The projection's write side is derived state, so it is only correct when it is rewritten in the
 * SAME unit of work that appended the facts it folds: `rebuildWikiPageLinks` deletes and re-inserts
 * both tables from the log, and a rebuild that ran outside the batch transaction would fold a log the
 * transaction has not committed — writing tables that lag by exactly one compile, with no error and
 * no red anywhere. So the port's contract is "throw, never skip": a materialize that quietly did
 * nothing when it could not write would be the silent zero this task repairs, wearing a different
 * mask, and it would leave a Stack serving a graph nobody derived.
 *
 * ## What it asserts, and how
 *
 * Three facts, in the order that makes the case non-vacuous:
 *
 * 1. `activePageBatchTransaction()` is `undefined` in THIS case's scope — the premise, asserted rather
 *    than assumed, so the rejection below cannot be an accident of some ambient transaction;
 * 2. the port is the production one (`createPageTopologyEmitter`), built over a handle that names no
 *    connection: nothing here runs a statement, and the case needs no database at all;
 * 3. `materialize()` REJECTS, and the message names the condition.
 *
 * The message is asserted as a substring rather than in full: the first clause is the condition, and
 * the rest is an explanation that a later writer may sharpen without making this case a copy of a
 * sentence.
 *
 * No clock, no database, no external service, nothing left behind.
 */
import { expect, it } from "vitest";

import { activePageBatchTransaction } from "../packages/wiki/src/dimensions/wiki/page-batch-transaction.js";
import { createPageTopologyEmitter } from "../packages/wiki/src/dimensions/wiki/topology-emission.js";

/** A Stack id of the shape the port takes, for a handle that will never issue a statement. */
const ANY_STACK_ID = "00000000-0000-0000-0000-000000000001";

/** The condition the port's contract names, asserted as a substring of the thrown message. */
const OUTSIDE_BATCH = "wiki topology materialization ran outside a page batch transaction";

const REQUIRES_BATCH_CASE =
  "refuses to materialize outside a page batch transaction, because the log it would fold is uncommitted";

it(REQUIRES_BATCH_CASE, async () => {
  expect(
    activePageBatchTransaction(),
    "the premise: this case runs in no page batch scope, so the port has no transaction to join",
  ).toBeUndefined();
  const emitter = createPageTopologyEmitter({} as never, ANY_STACK_ID);
  await expect(
    emitter.materialize(),
    "a materialize that resolved here would rebuild the projection from a log nobody committed",
  ).rejects.toThrow(OUTSIDE_BATCH);
});
