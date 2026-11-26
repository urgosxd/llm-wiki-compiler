/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-verdict-store.ts
 * @description The durable contradiction VERDICTS: one row per evaluation the engine was BILLED
 * for, written beside the findings in the same transaction and read back by a reader of its own.
 *
 * ## Why this table is a sibling of `kg_contradiction_findings` and not a flag on it
 *
 * The findings table holds CONCLUSIONS. A candidate the severity gate rejected produced no
 * conclusion: the model answered, the answer was paid for, and the gate declined to report it. A
 * boolean column on the findings table saying "this row is not really a finding" would push that
 * condition into every reader that already treats those rows as findings — `list_contradictions`,
 * the flow's `contradiction_cases` operation, `accept_finding` — and the first reader that forgot
 * would answer a withheld candidate as a contradiction somebody has to resolve. A finding and an
 * evaluation are different things, so they are different tables, different stores and different
 * payloads.
 *
 * ## What a row here means, and what it deliberately does not
 *
 * It records what was PAID for. Only a candidate that reached the classifier is written: the
 * heuristics that run BEFORE a request — an undeclared class, a multi-valued predicate, an empty
 * change set, the pair ceilings — never billed anything, so no model judged them, and they must not
 * appear here as evaluations. That distinction is structural rather than a check: the caller
 * receives its rows from the list the engine produced by AWAITING a request per candidate, so a
 * skipped candidate has nothing to hand over. "We paid and this is what came back" and "we never
 * asked" are different facts, and only the first is a verdict.
 *
 * The five judgement columns are nullable because absence is honest and a zero is not: a verdict
 * whose answer carried no severity band was never asked the question. `became_finding` and
 * `finding_id` say what the gate decided, so the audit trail is complete on its own — a reader can
 * tell a confirmed contradiction from a rejected judgement without joining anything.
 *
 * ## The upsert discipline, unchanged from the findings table
 *
 * `(stack_id, candidate_key)` is the conflict target because every candidate already carries a
 * stable, order-independent key: `stackId|subject|predicate|objectA|objectB` for an edge pair
 * (`core/contradiction/candidates.ts`) and `stackId|kind|left|right` for a node pair
 * (`core/contradiction/node-candidates.ts`). A re-evaluation therefore UPDATES the row it already
 * has, moves `last_seen_at` and increments `runs`, and never touches `first_seen_at` — when the
 * engine first judged this candidate is history. The judgement itself IS re-written on conflict,
 * `became_finding` and `finding_id` included: a re-evaluation is a fresh answer, and this row states
 * the LATEST one, exactly as `message` and the judgement columns do on the findings table.
 *
 * ## Why the SQL is written with `sql` tags, and why tenancy is bound here
 *
 * The same two reasons `contradiction-store.ts` gives. `../../schema.ts` is where typed mirrors live
 * and a mirror nobody compares is a second definition of the table, so the statements follow the
 * convention the registry stores already use: `tx.execute<T>(sql\`...\`)` with parameter binding,
 * never a spliced value. And the table carries the forced `tenant_isolation` policy, whose predicate
 * compares against the `app.stack_id` GUC **including for the table owner**, so {@link bindTenant}
 * — the one place that knows the GUC's name and the transaction-local flag — is called rather than
 * re-implemented, which is why both functions take a transaction and not a pool.
 */
import { sql } from "drizzle-orm";

import type { Database } from "../../db.js";
import { bindTenant } from "../stack_resolver.js";
import type { BilledEvaluationKind } from "../contradiction/evaluate.js";
import { compareText } from "./findings.js";

/** The closed vocabulary the `kind` column holds: one member per engine pass. */
const STORED_KINDS: readonly BilledEvaluationKind[] = ["edge-pair", "node-node", "node-ontology"];

/** The columns one stored verdict carries, for the read below. */
const STORED_COLUMNS = sql.raw(
  "stack_id, candidate_key, kind, rule, classification, severity_band, confidence, sufficiency," +
    " explanation, became_finding, finding_id, runs, first_seen_at, last_seen_at",
);

/**
 * One billed evaluation, as the engine's own run hands it over.
 *
 * Everything but `candidateKey`, `kind`, `becameFinding` and `findingId` is the model's verbatim
 * answer, nullable, because absence is honest: a column nobody answered keeps NULL rather than a
 * zero that would read as an answer.
 */
export interface ContradictionVerdictInput {
  /** The candidate's own stable key; half of its identity. */
  readonly candidateKey: string;
  /** Which pass produced it. */
  readonly kind: BilledEvaluationKind;
  /** The finding rule that pass raises, so a client reads a verdict in the same vocabulary. */
  readonly rule: string;
  /** The arm the model chose, or `null` when it answered nothing to this. */
  readonly classification: string | null;
  /** The band the model named, or `null`. */
  readonly severityBand: string | null;
  /** The vendor's confidence in the classification, or `null`. */
  readonly confidence: number | null;
  /** The vendor's answer to the sufficiency question, or `null`. */
  readonly sufficiency: number | null;
  /** The assessor's deterministic sentence about why, or `null`. */
  readonly explanation: string | null;
  /** Whether the severity gate kept it as a finding. */
  readonly becameFinding: boolean;
  /** The stored `kgf:` id when it was kept, and `null` when it was withheld. */
  readonly findingId: string | null;
}

/** One verdict as it came back out of the table. */
export interface StoredContradictionVerdict {
  /** The Stack the evaluation belongs to; half of its identity. */
  readonly stackId: string;
  /** The candidate's own stable key. */
  readonly candidateKey: string;
  /** Which pass produced it. */
  readonly kind: BilledEvaluationKind;
  /** The finding rule that pass raises. */
  readonly rule: string;
  /** The arm the model chose, or `null`. */
  readonly classification: string | null;
  /** The band the model named, or `null`. */
  readonly severityBand: string | null;
  /** The vendor's confidence, or `null`. */
  readonly confidence: number | null;
  /** The vendor's sufficiency answer, or `null`. */
  readonly sufficiency: number | null;
  /** The assessor's sentence about why, or `null`. */
  readonly explanation: string | null;
  /** Whether the severity gate kept it as a finding. */
  readonly becameFinding: boolean;
  /** The stored `kgf:` id when it was kept, `null` when it was withheld. */
  readonly findingId: string | null;
  /** How many evaluations have seen this candidate, including the first. */
  readonly runs: number;
  /** When the engine first judged it; never moved by a re-evaluation. */
  readonly firstSeenAt: string;
  /** When an evaluation last judged it. */
  readonly lastSeenAt: string;
}

/**
 * What one row of the table holds, as the driver returns it.
 *
 * An ALIAS and not an interface, for the reason `contradiction-store.ts` states: `execute` constrains
 * its row type to `Record<string, unknown>`, and only aliases of object types get TypeScript's
 * implicit index signature.
 */
type StoredVerdictRow = {
  readonly stack_id: string;
  readonly candidate_key: string;
  readonly kind: string;
  readonly rule: string;
  readonly classification: string | null;
  readonly severity_band: string | null;
  readonly confidence: number | null;
  readonly sufficiency: number | null;
  readonly explanation: string | null;
  readonly became_finding: boolean;
  readonly finding_id: string | null;
  readonly runs: number;
  readonly first_seen_at: string;
  readonly last_seen_at: string;
};

/**
 * Narrow one stored `kind` onto the closed vocabulary the engine declares.
 *
 * The table carries no check constraint — its shape is the sibling table's, and a new constraint
 * over live rows is a migration failure waiting for the first unexpected value — so a hand-edited
 * row could hold a pass nothing can interpret. Failing loudly beats serving a verdict whose origin
 * nothing downstream can weigh.
 *
 * @param value - The stored text.
 * @returns The pass, narrowed.
 * @throws {Error} When the stored value is not one of the engine's passes.
 */
function storedKind(value: string): BilledEvaluationKind {
  if (!(STORED_KINDS as readonly string[]).includes(value)) {
    throw new Error(
      `kg_contradiction_verdicts.kind holds "${value}", which is not one of ${STORED_KINDS.join(", ")}`,
    );
  }
  return value as BilledEvaluationKind;
}

/**
 * Map one stored row onto the value a caller reads.
 *
 * @param row - The driver's row.
 * @returns The verdict as a reader sees it.
 */
function asStoredVerdict(row: StoredVerdictRow): StoredContradictionVerdict {
  return {
    stackId: row.stack_id,
    candidateKey: row.candidate_key,
    kind: storedKind(row.kind),
    rule: row.rule,
    classification: row.classification,
    severityBand: row.severity_band,
    confidence: row.confidence,
    sufficiency: row.sufficiency,
    explanation: row.explanation,
    becameFinding: row.became_finding,
    findingId: row.finding_id,
    runs: row.runs,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
  };
}

/**
 * Upsert one verdict and answer whether the write landed.
 *
 * The conflict target is the primary key, and `excluded` carries what this evaluation answered, so
 * a re-evaluation replaces the judgement while `first_seen_at` survives untouched — it is absent
 * from the `do update` list on purpose. `runs` counts the evaluations that saw the candidate.
 *
 * @param tx - The caller's transaction, with this Stack's tenant bound.
 * @param stackId - The Stack the evaluation belongs to.
 * @param verdict - The evaluation to store.
 * @returns One, because an upsert either inserts or updates exactly one row.
 */
async function upsertVerdict(
  tx: Database,
  stackId: string,
  verdict: ContradictionVerdictInput,
): Promise<number> {
  const rows = await tx.execute<{ candidate_key: string }>(sql`
    insert into kg_contradiction_verdicts
      (stack_id, candidate_key, kind, rule, classification, severity_band, confidence, sufficiency,
       explanation, became_finding, finding_id)
    values (${stackId}, ${verdict.candidateKey}, ${verdict.kind}, ${verdict.rule},
            ${verdict.classification}, ${verdict.severityBand}, ${verdict.confidence},
            ${verdict.sufficiency}, ${verdict.explanation}, ${verdict.becameFinding},
            ${verdict.findingId})
    on conflict (stack_id, candidate_key) do update set
      kind = excluded.kind,
      rule = excluded.rule,
      classification = excluded.classification,
      severity_band = excluded.severity_band,
      confidence = excluded.confidence,
      sufficiency = excluded.sufficiency,
      explanation = excluded.explanation,
      became_finding = excluded.became_finding,
      finding_id = excluded.finding_id,
      last_seen_at = now(),
      runs = kg_contradiction_verdicts.runs + 1
    returning candidate_key
  `);
  return rows.length;
}

/**
 * Store the verdicts of one assessment, idempotently, inside the caller's transaction.
 *
 * One statement per verdict: an assessment yields a handful of them, and a hand-built multi-row
 * `values` list would be a second, unread version of the same upsert for no measurable gain. The
 * call rides the caller's transaction — the same one the findings of that assessment are written in
 * — so a rollback loses both and the two tables cannot disagree about what the run concluded.
 *
 * @param tx - The caller's transaction; the tenant is bound here, so a forced policy is satisfied.
 * @param stackId - The Stack whose change set was judged.
 * @param verdicts - The billed evaluations; an empty list writes nothing.
 * @returns How many rows this call wrote, which is one per evaluation.
 */
export async function persistContradictionVerdicts(
  tx: Database,
  stackId: string,
  verdicts: readonly ContradictionVerdictInput[],
): Promise<number> {
  if (verdicts.length === 0) return 0;
  await bindTenant(tx, stackId, null);
  let written = 0;
  for (const verdict of verdicts) {
    written += await upsertVerdict(tx, stackId, verdict);
  }
  return written;
}

/**
 * Read one Stack's stored verdicts back.
 *
 * Ordered by candidate key in CODE UNITS after the read, never by the database's collation: the same
 * rows must come back in the same order on every host, or the endpoint's output would change with
 * the server's locale — the rule the findings reader already keeps.
 *
 * @param tx - The caller's transaction; the tenant is bound here, so a forced policy is satisfied.
 * @param stackId - The Stack whose verdicts are wanted; another Stack's rows never contribute.
 * @returns The Stack's verdicts, or an empty list when it has none.
 */
export async function readContradictionVerdicts(
  tx: Database,
  stackId: string,
): Promise<readonly StoredContradictionVerdict[]> {
  await bindTenant(tx, stackId, null);
  const rows = await tx.execute<StoredVerdictRow>(sql`
    select ${STORED_COLUMNS} from kg_contradiction_verdicts
    where stack_id = ${stackId}
  `);
  return rows
    .map(asStoredVerdict)
    .sort((left, right) => compareText(left.candidateKey, right.candidateKey));
}
