/**
 * @file packages/llmwiki-kg/ts/src/core/lint/findings-on-transaction.ts
 * @description The finding read the ingest gate performs, published so it can be run on a
 * transaction the CALLER owns — and therefore over the rows a compile just wrote in it.
 *
 * ## Why this module exists at all: transaction visibility
 *
 * `routes/ingest/verdict-gate.ts` used to be the only door to this read, and it opened a short
 * transaction of its own through `run(...)`. That is right for a gate judging a Stack BEFORE a
 * compile writes: one pooled connection, one boundary to release it at, and nothing half-written
 * to look at. It stops being right the moment the lint has to judge what a compile PRODUCED,
 * because a second transaction is a different snapshot. Every connection here runs at the default
 * READ COMMITTED, under which no transaction can observe another's uncommitted rows — so a lint
 * on its own connection reads the graph as it stood before the compile and reports a clean Stack
 * over rows that are about to land. The failure is silent by construction: zero findings and a
 * clean bill of health, indistinguishable from a graph with nothing wrong with it. That is the
 * worst shape a gate can rot into, so the read is reachable on somebody else's transaction.
 *
 * This module publishes the READ and nothing else. A caller decides what the findings mean; the
 * gate keeps its own transaction, its own acceptance filter application point and its own
 * decision, and a compile that already holds a transaction passes its own and is judged on the
 * rows it wrote.
 *
 * ## Why there is no tenant binding here
 *
 * `set_config('app.stack_id', ..., true)` is TRANSACTION-scoped, so it belongs to whoever opened
 * the transaction. `readBoundVerdict` binds before it calls in; a compile running inside
 * `commitInOneTransaction` already had the tenant bound on the same handle. Binding here would be
 * a second, silently divergent idea of which tenant the read is about — and because every detector
 * queries a FORCE-RLS table, an UNBOUND read answers zero rows instead of failing, which is the
 * same silent clean bill in a different costume. The contract is therefore stated on
 * {@link readFindingsOnTransaction} for the caller to keep, and never re-implemented in it.
 *
 * ## Why the accepted findings are dropped HERE and not by the caller
 *
 * An acceptance is a human's decision about one finding and the whole escape hatch of the ingest
 * gate depends on it reaching every read of a lint's findings: judged over findings a human
 * already ruled on, the gate names a cause nobody can clear, forever. So the filter is not a
 * policy a caller may forget — it is part of what "the findings this Stack's rules report" means
 * on this path. `./finding-acceptances.ts` owns the store and the ids.
 *
 * ## Why the read itself is a port
 *
 * No shipped KG rule declares a `HIGH` threat (`./lint-stack.ts`), so the blocking tier is
 * reachable only from a fixture, and this port is how a test supplies one. It replaces the READ of
 * the Stack's stored rows and never the acceptance filter above it, so no injected reader can skip
 * that step.
 */
import type { Database } from "../../db.js";
import { loadAcceptedFindingIds } from "./finding-acceptances.js";
import type { KgIdentifiedFinding } from "./findings.js";
import { lintKgStack } from "./lint-stack.js";

/**
 * How a run obtains the findings a Stack's lint produced.
 *
 * A port rather than a direct call so a test can force the blocking tier: no shipped KG rule
 * emits a `HIGH` threat (`./lint-stack.ts`), so it is reachable only from a fixture. The port
 * supplies EVIDENCE, not a decision — the acceptance filter runs above it, unconditionally, and
 * the caller folds whatever survives — so no injected reader can skip either step.
 *
 * @param tx - The transaction the read runs in; the caller has bound the tenant on it.
 * @param stackId - The Stack whose stored rows are judged.
 * @returns Every finding that lint run composed, in its own order, each carrying its id.
 */
export type FindingReader = (
  tx: Database,
  stackId: string,
) => Promise<readonly KgIdentifiedFinding[]>;

/**
 * The production read: the findings `lintKgStack` composes, and nothing else from it.
 *
 * @param tx - The transaction the read runs in.
 * @param stackId - The Stack whose stored rows are judged.
 * @returns The findings of that lint run.
 */
export const readStackFindings: FindingReader = async (tx, stackId) =>
  (await lintKgStack(tx, stackId)).findings;

/**
 * The findings a Stack's rules report, minus the ones a human has accepted, read on the CALLER's
 * transaction.
 *
 * The caller owns the transaction, so it owns the visibility: called on the transaction a compile
 * is writing in, this sees that compile's uncommitted rows; called on a fresh one it sees only
 * committed state. The caller also owns the tenant binding — see the file header, and bind before
 * calling, because an unbound read on an RLS table answers nothing at all.
 *
 * The order is the contract: read the findings, load the ids this Stack has accepted, drop the
 * accepted ones. The acceptance read is not conditional and not behind the port — a Stack that
 * accepted nothing gets an empty set and the same findings the unfiltered list held.
 *
 * This function answers FINDINGS and never a judgement about them. What they decide is the
 * caller's to fold, which is what keeps the enforcement vocabulary confined to the module that
 * enforces it (`routes/ingest/verdict-gate.ts`).
 *
 * @param tx - The caller's transaction, with the Stack's tenant already bound on it.
 * @param stackId - The Stack whose stored rows are judged.
 * @param readFindings - The port that answers the findings; defaults to the production read.
 * @returns The findings this Stack's rules report and no human has accepted, in the lint's order.
 * @throws {OntologyError} When the stored declaration is present but malformed — propagated
 *   unchanged, so a caller that treats it as "no judgement to offer" can, and one that does not
 *   still learns the graph could not be compared.
 */
export async function readFindingsOnTransaction(
  tx: Database,
  stackId: string,
  readFindings: FindingReader = readStackFindings,
): Promise<readonly KgIdentifiedFinding[]> {
  const findings = await readFindings(tx, stackId);
  const accepted = await loadAcceptedFindingIds(tx, stackId);
  return findings.filter((finding) => !accepted.has(finding.id));
}
