/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-veracity.ts
 * @description The derived VERACITY VIEW of one Stack: how the contradictions its classifier judged
 * are distributed over the vocabulary that judgement uses, over the population it was read from.
 *
 * ## Why the source is `kg_contradiction_verdicts` and never `contradiction_cases`
 *
 * The registry table holds the six-state vocabulary a human-facing view would want, and it has NO
 * production writer: `openCase` is reached only by a test harness, while
 * `routes/ingest/compile-stages.ts` writes verdicts and never a case. A count over it would report
 * zeros for a Stack nobody wrote — the exact false green this whole feature exists to remove — so
 * the population is the table the engine actually fills.
 *
 * ## Why the population is STATED, and why a zero population REFUSES
 *
 * `Zero rows read is not zero contradictions.` A table of zeros cannot distinguish "this Stack was
 * read and holds no judgement" from "nothing was read at all", so {@link readContradictionVeracity}
 * answers `{ ok: false }` with a named sentence when the aggregate returns no row, and every
 * consumer turns that into a refusal rather than into a document. The view states its own
 * population for the same reason: `count` without a denominator is uninterpretable, which is the
 * argument `@repo/foundation/health-report` makes with `population` beside `count`.
 *
 * ## Why no scalar confidence is served
 *
 * A single number cannot tell "a model that was unsure" from "a deterministic rule that was wrong"
 * — both produce `0.6` — which is the same argument that keeps `polarity` and `modality` separate
 * fields (`core/semantic/types.ts`). So the distribution over the EXISTING `classification` is
 * reported instead, and neither `confidence` nor `sufficiency` reaches the payload, not even
 * averaged: an average of an absent answer is a number nobody gave.
 *
 * ## Why one statement, and why a NULL judgement is a NAMED bucket
 *
 * The three axes are one `group by`, folded once in code: a query per bucket would read the same
 * rows three times and could disagree with itself between reads. Every judgement column is
 * NULLABLE, and absence is honest — a verdict whose answer carried no band was never asked — so the
 * NULL is counted under {@link UNANSWERED} instead of being dropped, because dropping it would make
 * the buckets silently under-sum the population they are reported beside.
 *
 * Read-only: one `select`, no write of any kind.
 */
import { sql } from "drizzle-orm";

import type { Database } from "../../db.js";
import { bindTenant } from "../stack_resolver.js";
import { storedKind } from "./contradiction-verdict-store.js";
import { compareText } from "./findings.js";

/** The table every figure of this view is counted over, named in the payload itself. */
export const VERDICT_POPULATION_TABLE = "kg_contradiction_verdicts";

/** The bucket a NULL judgement column is counted under, so the buckets sum to the population. */
export const UNANSWERED = "unanswered";

/** What the population counted, in words: a bare figure has no unit. */
export const VERDICT_POPULATION_LABEL =
  "every kg_contradiction_verdicts row this Stack stores, each one counted under the" +
  " classification, the severity band and the rule the model answered";

/** What was READ, stated on every answered view so no breakdown can be read without it. */
export interface VerdictPopulation {
  /** The table the rows came from. */
  readonly table: string;
  /** How many of its rows, for this Stack, this answer was formed over. Never zero when answered. */
  readonly verdictRowsRead: number;
  /** What that number counted, in words. */
  readonly label: string;
}

/**
 * How much of the population carries a recorded claim pair, and how much does not.
 *
 * `A NULL anchor has two incompatible meanings` (`contradiction-verdict-store.ts`), and this triple
 * keeps them countable: `recordedPair` is the part the claim evidence covers (an `edge-pair`
 * verdict with BOTH anchors stored), `notEdgePair` is the anchorless-by-design part (the node pass
 * and the historical `node-node` rows, which judge entities and a `class:<Name>` literal and so
 * have no claim to name), and `nullAnchor` is every row without a recorded pair — so
 * `nullAnchor - notEdgePair` is exactly the part whose anchor was never recorded.
 * `nullAnchor + recordedPair` is the population.
 */
export interface VerdictAnchorCounts {
  /** Rows carrying no recorded claim pair: the anchor columns are NULL, or the kind has no claim. */
  readonly nullAnchor: number;
  /** Of those, the node kind and historical `node-node` rows: anchorless BY DESIGN. */
  readonly notEdgePair: number;
  /** Rows whose two anchors are both recorded: the part the claim evidence reaches. */
  readonly recordedPair: number;
}

/** One Stack's derived veracity view: its population, its three distributions, its anchor split. */
export interface ContradictionVeracityView {
  /** The Stack the view was measured over. */
  readonly stackId: string;
  /** What was read, and how much of it. */
  readonly population: VerdictPopulation;
  /** Verdict rows per `classification`, `unanswered` included. */
  readonly byClassification: Readonly<Record<string, number>>;
  /** Verdict rows per `severity_band`, `unanswered` included. */
  readonly bySeverityBand: Readonly<Record<string, number>>;
  /** Verdict rows per `rule`. */
  readonly byRule: Readonly<Record<string, number>>;
  /** How much of the population carries a claim pair, and how the rest divides. */
  readonly anchors: VerdictAnchorCounts;
}

/**
 * What one read answers: the view, or the sentence refusing a population this read did not find.
 *
 * A discriminated union rather than `view | string`, because both transports must answer the SAME
 * sentence — one as an error result, one as a status — and a caller that tested `typeof` would be
 * one refactor away from reading a refusal as a view.
 */
export type VeracityReading =
  | { readonly ok: false; readonly refusal: string }
  | { readonly ok: true; readonly view: ContradictionVeracityView };

/**
 * The refusal an unreadable population earns, spelled once so both transports say one sentence.
 *
 * @param stackId - The Stack the call named.
 * @returns The sentence the tool's `isError` and the route's status both carry.
 */
export function noVerdictRowsRefusal(stackId: string): string {
  return (
    `No contradiction verdict rows were read for Stack '${stackId}' in ` +
    `${VERDICT_POPULATION_TABLE}: zero rows read is not zero contradictions.`
  );
}

/**
 * One group of the aggregate, as the driver returns it.
 *
 * An ALIAS rather than an interface, for the reason the verdict store states: `execute` constrains
 * its row type to `Record<string, unknown>`, and only aliases of object types get TypeScript's
 * implicit index signature.
 */
type AggregateRow = {
  readonly kind: string;
  readonly rule: string;
  readonly classification: string | null;
  readonly severity_band: string | null;
  readonly has_null_anchor: boolean;
  readonly rows: number;
};

/** The running tallies one fold keeps, before they are turned into the served document. */
interface Tallies {
  readonly classification: Map<string, number>;
  readonly severityBand: Map<string, number>;
  readonly rule: Map<string, number>;
  population: number;
  nullAnchor: number;
  notEdgePair: number;
  recordedPair: number;
}

/**
 * Read the aggregate in ONE statement.
 *
 * The four axes are grouped together, so the population and all three distributions come from the
 * same read of the same rows: three statements could answer three populations, and a view whose
 * breakdowns are over different denominators is the defect this shape cannot have.
 *
 * `has_null_anchor` is computed in SQL because it is the row's own fact, and it is TRUE when
 * EITHER anchor is NULL: half a pair is not a pair (`contradiction-verdict-store.ts`).
 *
 * @param tx - The caller's transaction, with this Stack's tenant already bound.
 * @param stackId - The Stack the read is scoped to; another Stack's rows never contribute.
 * @returns One row per distinct combination of the four axes.
 */
async function aggregateByStack(tx: Database, stackId: string): Promise<readonly AggregateRow[]> {
  return tx.execute<AggregateRow>(sql`
    select kind,
           rule,
           classification,
           severity_band,
           (claim_a_id is null or claim_b_id is null) as has_null_anchor,
           count(*)::int as rows
    from kg_contradiction_verdicts
    where stack_id = ${stackId}
    group by kind, rule, classification, severity_band, has_null_anchor
  `);
}

/**
 * Add one group's rows to one distribution.
 *
 * @param counts - The distribution being built.
 * @param value - The stored value, possibly NULL.
 * @param rows - How many rows carry that combination.
 */
function addRows(counts: Map<string, number>, value: string | null, rows: number): void {
  const key = value ?? UNANSWERED;
  counts.set(key, (counts.get(key) ?? 0) + rows);
}

/**
 * Fold the aggregate's groups into the running tallies.
 *
 * The kind is narrowed through the store's own {@link storedKind}, so an uninterpretable `kind`
 * fails loudly HERE for the same reason it fails loudly there: the column carries no CHECK
 * constraint, and a count that silently classified an unknown pass as "not an edge pair" would be
 * an assertion nothing supports.
 *
 * @param rows - The aggregate's groups.
 * @returns The tallies, with every axis, the population and the anchor split.
 * @throws {Error} When a stored `kind` is not one of the engine's passes.
 */
function accumulate(rows: readonly AggregateRow[]): Tallies {
  const tallies: Tallies = {
    classification: new Map(),
    severityBand: new Map(),
    rule: new Map(),
    population: 0,
    nullAnchor: 0,
    notEdgePair: 0,
    recordedPair: 0,
  };
  for (const row of rows) {
    const kind = storedKind(row.kind);
    addRows(tallies.classification, row.classification, row.rows);
    addRows(tallies.severityBand, row.severity_band, row.rows);
    addRows(tallies.rule, row.rule, row.rows);
    tallies.population += row.rows;
    if (kind === "edge-pair" && !row.has_null_anchor) tallies.recordedPair += row.rows;
    else tallies.nullAnchor += row.rows;
    if (kind !== "edge-pair") tallies.notEdgePair += row.rows;
  }
  return tallies;
}

/**
 * One distribution as a served document, ordered by code unit.
 *
 * The order is a property of the values, never of the order PostgreSQL returned the groups in, so
 * the same rows answer the same document on every host.
 *
 * @param counts - The distribution being served.
 * @returns Its entries, ascending by name.
 */
function servedCounts(counts: Map<string, number>): Readonly<Record<string, number>> {
  const served: Record<string, number> = {};
  for (const key of [...counts.keys()].sort(compareText)) {
    served[key] = counts.get(key) ?? 0;
  }
  return served;
}

/**
 * The document one measured Stack answers.
 *
 * @param stackId - The Stack the view was measured over.
 * @param tallies - The folded aggregate.
 * @returns The view, with its population stated first.
 */
function viewOf(stackId: string, tallies: Tallies): ContradictionVeracityView {
  return {
    stackId,
    population: {
      table: VERDICT_POPULATION_TABLE,
      verdictRowsRead: tallies.population,
      label: VERDICT_POPULATION_LABEL,
    },
    byClassification: servedCounts(tallies.classification),
    bySeverityBand: servedCounts(tallies.severityBand),
    byRule: servedCounts(tallies.rule),
    anchors: {
      nullAnchor: tallies.nullAnchor,
      notEdgePair: tallies.notEdgePair,
      recordedPair: tallies.recordedPair,
    },
  };
}

/**
 * Measure one Stack's veracity view, or refuse a population nothing was read over.
 *
 * @param tx - The caller's transaction; the tenant is bound here, so a forced policy is satisfied.
 * @param stackId - The Stack to measure; another Stack's rows never contribute.
 * @returns The view, or the named refusal for a Stack whose read answered no verdict row.
 */
export async function readContradictionVeracity(
  tx: Database,
  stackId: string,
): Promise<VeracityReading> {
  await bindTenant(tx, stackId, null);
  const tallies = accumulate(await aggregateByStack(tx, stackId));
  if (tallies.population === 0) return { ok: false, refusal: noVerdictRowsRefusal(stackId) };
  return { ok: true, view: viewOf(stackId, tallies) };
}
