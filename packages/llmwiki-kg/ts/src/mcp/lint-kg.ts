/**
 * @file packages/llmwiki-kg/ts/src/mcp/lint-kg.ts
 * @description `lint_kg`: one Stack's `findings`, the nine axis records and a `verdict`, computed
 * and NOT enforced, served through the SAME aggregate entry point the graph health report runs.
 *
 * ## Why a tool exists beside a route that already serves the same records
 *
 * The record shape has one declaration and one producer, and this tool adds neither: it calls
 * `lintKgStack(tx, stackId)` and serialises what comes back. What it adds is REACHABILITY. The
 * health report answers over HTTP, and the client that acts on a lint finding is often an agent
 * that only speaks MCP — a lint an agent cannot call is a lint nobody acts on. Its twin is
 * `lint_wiki` in the wiki dimension, which is likewise MCP-only for the same reason.
 *
 * ## Why it composes nothing
 *
 * A tool that ran the detectors itself, or that assembled its own axis list, would be the second
 * composer this campaign removed once already: two surfaces would then be free to disagree about
 * which rules a Stack was judged by, and a rule quietly dropped from one of them would look
 * exactly like a graph with nothing wrong in it. So the entry point is imported, never rebuilt.
 *
 * ## Why the database handle is a dependency, and why the Stack is resolved through it
 *
 * The other tools in this surface format JSON they received over HTTP; this one reads stored rows,
 * because the lint is a query over the graph and the route's envelope carries the records without
 * the findings. The handle arrives through {@link McpDependencies} so a test can point it at its
 * own per-run database, and defaults to this package's own pool. Nothing is written through it
 * (S1), and the acceptances it is filtered by are READ through it too (S5).
 * *
 * ## Why the answer is filtered by the Stack's acceptances (S6)
 *
 * A human's decision to accept a finding is not a fact about the graph, so no rule re-derives it
 * and no recompilation loses it: it lives in `kg_finding_acceptances` (`core/lint/
 * finding-acceptances.ts`), written by `accept_finding` and by nothing else. "Accepted" has to
 * MEAN something to the party that reports, and this tool is the only surface that reports
 * findings — so this is where the decision is applied: the Stack's accepted ids are loaded and
 * their findings are dropped from the answer.
 *
 * Two boundaries are what make that safe rather than convenient:
 *
 * - **The filtering is here and not in `lintKgStack`.** `accept_finding` validates a submitted id
 *   against the report the aggregate composes, so a lint that had already deleted accepted
 *   findings would answer `finding_not_found` for the very id it just accepted, and a second
 *   acceptance of one id would be impossible. The internal result stays the unfiltered truth;
 *   only what this surface SERVES is narrowed.
 * - **The read is the whole of it (S5).** `loadAcceptedFindingIds` issues one `select`, takes no
 *   lock and writes nothing, and the write itself is unreachable from here: a report-only pass
 *   that could write would not be report-only, and the store's writer is called by the acceptance
 *   surface alone.
 *
 * ## Why the decision and the axes are recomputed from the FILTERED set
 *
 * A payload whose `findings` list and whose `verdict` disagree is worse than either half alone:
 * `verdict` is the decision an ingest path would act on, and a run that dropped the only `HIGH`
 * finding from the list while still answering `review` would report a refusal whose cause the
 * caller cannot see — which is not "the finding is not reported". So the decision is taken from
 * the filtered array through the ONE producer of a verdict (`lintVerdict`, in
 * `packages/foundation/src/lint-verdict.ts`), never re-implemented here: the `HIGH` rule has one
 * home and this surface only supplies a shorter list to it.
 *
 * The axes carry the same obligation in a different shape. Six of the nine records are
 * measurements OVER the findings their own rule produced — `count` is the length of that rule's
 * items and `items` are those findings named — so leaving them whole would publish a count that
 * includes a finding the list beside it no longer holds. Those six are therefore re-measured from
 * the filtered list, through the same `measure…` functions `lintKgStack` calls, and spliced back
 * into the served order by axis id: the aggregate still decides WHICH records exist and in what
 * order, and this surface only refreshes the ones whose content derives from findings. The other
 * three are left exactly as composed, because they do not derive from findings at all — `A7` is a
 * REFUSAL explaining why duplicate identity is unrepresentable, while `A11`'s two records compose
 * declared types over stored rows — and re-measuring a record that counts rows would be a second
 * composition of a figure the findings cannot change.
 *
 * ## Why a Stack that accepted nothing is answered with the lint's own serialisation
 *
 * The filtering is skipped outright when nothing drops out of the list, so the payload is
 * `JSON.stringify(lint)` — the aggregate's own answer, byte for byte, with no refolded record and
 * no second read. That is the no-regression case stated as code rather than as an intention, and
 * it also covers a stored id that names no finding of the current report: an acceptance the data
 * moved out from under is not a reason to reshape the payload.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { LintVerdict } from "@repo/foundation";
import { lintVerdict } from "@repo/foundation";
import type { HealthAxisRecord } from "@repo/foundation/health-report";

import { db } from "../db.js";
import type { Database } from "../db.js";
import { measureGraphCycles } from "../core/lint/cycle-axis.js";
import { loadAcceptedFindingIds } from "../core/lint/finding-acceptances.js";
import type { KgIdentifiedFinding } from "../core/lint/findings.js";
import { lintKgStack } from "../core/lint/lint-stack.js";
import { measureMissingRelations } from "../core/lint/missing-relation-axis.js";
import { measureOrphanEntities } from "../core/lint/orphan-entity-axis.js";
import { measureRelationshipConsistency } from "../core/lint/relationship-consistency-axis.js";
import { measureTypeConsistency } from "../core/lint/type-consistency-axis.js";
import { resolveStack } from "../core/stack_resolver.js";
import type { McpDependencies } from "./handlers.js";
import { checkedStackId, errorResult, textResult } from "./handlers.js";

/** What a report says once the Stack's recorded acceptances are taken out of it. */
export interface AcceptedFilteredReport {
  /** Every finding the lint composed, minus the ones this Stack accepted (S6). */
  readonly findings: readonly KgIdentifiedFinding[];
  /**
   * The decision the FILTERED findings reach, computed by the one producer of a verdict.
   *
   * Exported beside the list rather than left to the caller so the two cannot be paired wrongly:
   * a caller that filtered the findings and kept the unfiltered verdict would be publishing a
   * refusal whose cause its own list does not hold.
   */
  readonly verdict: LintVerdict<KgIdentifiedFinding>;
}

/**
 * Drop the findings one Stack has accepted, and decide the verdict on what is left.
 *
 * Exported because the `HIGH` branch of that decision has no production producer yet — every
 * shipped KG rule declares no threat and caps at the yellow `MEDIUM` tier — so a fixture cannot
 * move a real report's decision, and the shapes that DO move it are reachable only through this
 * function. It is the same function the tool calls, so pinning it here pins the tool's rule rather
 * than a copy of it, exactly as `accept-finding.ts` exports its own refusal helper for the same
 * reason.
 *
 * @param findings - Every finding the aggregate composed, in its own order.
 * @param accepted - The finding ids this Stack accepted; another Stack's ids never travel here.
 * @returns The surviving findings in the order they arrived, and the verdict they decide.
 */
export function withoutAcceptedFindings(
  findings: readonly KgIdentifiedFinding[],
  accepted: ReadonlySet<string>,
): AcceptedFilteredReport {
  const kept = findings.filter((finding) => !accepted.has(finding.id));
  return { findings: kept, verdict: lintVerdict(kept) };
}

/**
 * The six axis records that are measured OVER their own rule's findings, re-measured from a
 * filtered list, spliced back into the order the aggregate served.
 *
 * `A7` and `A11` are deliberately absent: neither derives from findings (see the file header), so
 * the records the aggregate composed for them are the served ones.
 *
 * @param database - The handle the population denominators are read through; read-only.
 * @param stackId - The Stack whose rows the records describe.
 * @param served - The nine records the aggregate composed, in the report's fixed order.
 * @param findings - The findings that survived the acceptances, in the report's own order.
 * @returns The nine records in the served order, with the finding-derived ones refreshed.
 */
async function refoldedAxes(
  database: Database,
  stackId: string,
  served: readonly HealthAxisRecord[],
  findings: readonly KgIdentifiedFinding[],
): Promise<readonly HealthAxisRecord[]> {
  const orphans = await measureOrphanEntities(database, stackId, findings);
  const missing = await measureMissingRelations(database, stackId, findings);
  const [undeclared, unused] = await measureTypeConsistency(database, stackId, findings);
  const pairs = await measureRelationshipConsistency(database, stackId, findings);
  const cycles = await measureGraphCycles(database, stackId, findings);
  const refolded = new Map(
    [orphans, missing, undeclared, unused, pairs, cycles].map((record) => [record.axis, record]),
  );
  return served.map((record) => refolded.get(record.axis) ?? record);
}

/**
 * Lint one Stack and answer with the composition, as JSON.
 *
 * The refusals come first and come from the shared prologue: {@link checkedStackId} answers an
 * absent `stackId` with the wording every graph tool uses and a malformed one with the sentence
 * `stackIdProblem` produces. This tool refuses in the same words as its siblings instead of
 * inventing a third phrasing for one argument, and shares that prologue with `accept_finding`. Only
 * a well-formed id reaches the database, and only one it HOLDS is measured: `graph_health`'s own
 * sentence refuses the rest, as the HTTP twin's 404 does — a clean report reads as a healthy graph.
 *
 * The answer is the lint's own result, serialised in its own shape: `findings` in rule order and
 * `axes` in the lint's fixed order. A payload assembled field by field here would be a second
 * envelope around one result, and the two could drift the first time the result gained a field.
 *
 * One thing narrows it: the findings this Stack has ACCEPTED are dropped, and the decision and the
 * finding-derived axis records are recomputed over what is left (S6) — see the file header for why
 * that belongs here, why it is read-only, and why `A7` and `A11` travel unchanged. A Stack that
 * accepted nothing is answered with the aggregate's own serialisation, untouched.
 *
 * @param args - The tool arguments; only `stackId` is read.
 * @param dependencies - Where the reads go through; the package's pool when none is injected.
 * @returns The lint result as one text block, or a refusal marked `isError`.
 */
export async function lintKg(
  args: Record<string, unknown>,
  dependencies: McpDependencies,
): Promise<CallToolResult> {
  const checked = checkedStackId(args);
  if (checked.refusal !== undefined) return checked.refusal;
  const database: Database = dependencies.database ?? db;
  const resolved = await resolveStack(database, checked.stackId, null);
  if (!resolved.ok) return errorResult(`Error: ${resolved.error.body.detail}`);
  const lint = await lintKgStack(database, checked.stackId);
  const accepted = await loadAcceptedFindingIds(database, checked.stackId);
  const report = withoutAcceptedFindings(lint.findings, accepted);
  if (report.findings.length === lint.findings.length) {
    return textResult(JSON.stringify(lint));
  }
  const axes = await refoldedAxes(database, checked.stackId, lint.axes, report.findings);
  return textResult(
    JSON.stringify({ ...lint, findings: report.findings, verdict: report.verdict, axes }),
  );
}
