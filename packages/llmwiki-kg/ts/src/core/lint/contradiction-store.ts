/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts
 * @description The durable contradiction findings store: the one writer that turns a contradiction
 * the engine judged into a row, and the reader an endpoint serves it from later.
 *
 * ## Why a store at all, when every other rule's finding is re-derivable
 *
 * `lintKgStack` (`core/lint/lint-stack.ts:132`) takes `[Database, string]` and that arity is guarded
 * by a type test, so the report cannot reach the contradiction engine: no lint pass can recompute a
 * contradiction. Every other rule's finding is a function of stored rows and reappears on the next
 * lint; a contradiction is the answer to a BILLED call that is never repeated for free. Without a
 * row, the finding is told to the user once, in one response body, and is unreachable forever —
 * report-once-and-forget. This module is the row.
 *
 * It writes one table and reads that table back. It does not judge anything, does not call the
 * engine, and does not touch the graph: the assessment happens outside any transaction
 * (`assessSemanticConflict`, `core/semantic/assess.ts:334`) and lands here in a short transaction of
 * its own, which is why nothing in this file holds a lock across a network call.
 *
 * ## Why the primary key is the idempotency mechanism
 *
 * A finding id is the `kgf:` hash `core/lint/finding-id.ts` derives from the finding's own content,
 * so the same contradiction assesses to the same id on every compile. `(stack_id, finding_id)` is
 * therefore the conflict target: a re-assessment UPDATES the row it already has instead of appending
 * a second one, and the findings endpoint reports one disagreement once no matter how many compiles
 * saw it.
 *
 * The update is deliberately narrow — it moves `threat`, `tier`, `class`, `subject`, `message`,
 * `evidence_fingerprint` and `last_seen_at`, and increments `runs`. It does NOT touch
 * `first_seen_at`, because when the graph first disagreed is history, and it does NOT touch
 * `status`, because a human's decision about a finding must not be erased by the next compile
 * re-observing it. `runs` is what keeps the reminder: the row is one, but the fact that the graph
 * KEEPS disagreeing is counted rather than hidden.
 *
 * The Stack is part of the key and part of every statement, for the reason
 * `finding-acceptances.ts` states: two Stacks holding the same finding id hold two findings, and one
 * Stack's row must never answer the other's read.
 *
 * ## Why the SQL is written with `sql` tags and not through a typed table
 *
 * `../../schema.ts` is where the typed mirrors live, and a mirror nobody compares is a second
 * definition of the table. The raw statements here follow the convention the registry stores already
 * use (`core/registry/case-store.ts:85`): `tx.execute<T>(sql\`...\`)` with parameter binding, so no
 * value is ever spliced into the statement text.
 *
 * ## Why tenancy is bound here
 *
 * The table carries the same forced `tenant_isolation` policy as its sibling tenant tables, and the
 * policy compares against the `app.stack_id` GUC **including for the table owner**. The binding is
 * not re-implemented: {@link bindTenant} (`core/stack_resolver.ts:113`) is the one place that knows
 * the GUC's name and the `is_local` flag, and it is transaction-scoped — which is why both functions
 * take a transaction and not a pool.
 */
import { sql } from "drizzle-orm";

import { threatOf } from "@repo/foundation";
import type { Threat } from "@repo/foundation";

import type { Database } from "../../db.js";
import { bindTenant } from "../stack_resolver.js";
import { compareText } from "./findings.js";
import type { KgFindingClass, KgSeverity, KgTier } from "./findings.js";

/** The closed vocabulary the `threat` column holds, as `@repo/foundation` declares it. */
const STORED_THREATS: readonly Threat[] = ["HIGH", "MEDIUM", "LOW"];

/** The closed vocabulary the `tier` column holds (`core/lint/findings.ts`). */
const STORED_TIERS: readonly KgTier[] = ["deterministic", "provider-judgement", "derived-view"];

/** The closed vocabulary the `class` column holds (`core/lint/findings.ts`). */
const STORED_CLASSES: readonly KgFindingClass[] = ["entity", "relationship"];

/** The columns one stored finding carries, for the read below. */
const STORED_COLUMNS = sql.raw(
  "stack_id, finding_id, rule, threat, tier, class, subject, message," +
    " evidence_fingerprint, status, runs, first_seen_at, last_seen_at",
);

/**
 * One finding as the contradiction rule hands it over.
 *
 * Structurally satisfied by `KgIdentifiedFinding` (`core/lint/findings.ts`), which is what the rule
 * produces, so the caller passes its findings unchanged: the `id` becomes `finding_id`, and the
 * threat axis is resolved by {@link threatOf} rather than read directly, because an absent `threat`
 * means "the default for my severity" and the column is `not null`.
 */
export interface ContradictionFindingInput {
  /** `kgf:` and sixteen hex characters, from `deriveFindingId` (`core/lint/finding-id.ts`). */
  readonly id: string;
  /** The rule that raised it. */
  readonly rule: string;
  /** How bad it is if true, in the linter's vocabulary. */
  readonly severity: KgSeverity;
  /** The blocking class, when the rule declares one; `HIGH` for a contradiction. */
  readonly threat?: Threat | undefined;
  /** Where the finding came from: a contradiction is `provider-judgement`. */
  readonly tier: KgTier;
  /** Which table the finding is about. */
  readonly class: KgFindingClass;
  /** The identity a reader recognizes. */
  readonly subject: string;
  /** What the engine judged, in one sentence. */
  readonly message: string;
}

/** One finding as it came back out of the table. */
export interface StoredContradictionFinding {
  /** The Stack the finding belongs to; half of its identity. */
  readonly stackId: string;
  /** Its derived `kgf:` id. */
  readonly findingId: string;
  /** The rule that raised it. */
  readonly rule: string;
  /** The blocking class the rule declared. */
  readonly threat: Threat;
  /** Where the finding came from. */
  readonly tier: KgTier;
  /** Which table the finding is about. */
  readonly class: KgFindingClass;
  /** The identity a reader recognizes. */
  readonly subject: string;
  /** The judged sentence, as the latest assessment wrote it. */
  readonly message: string;
  /** The `ev1:` fingerprint of the change set the latest assessment judged
   * (`./contradiction-evidence.js`). */
  readonly evidenceFingerprint: string;
  /** The row's lifecycle state; `reported` until a human decides otherwise. */
  readonly status: string;
  /** How many assessments have seen this finding, including the first. */
  readonly runs: number;
  /** When the graph first disagreed; never moved by a re-assessment. */
  readonly firstSeenAt: string;
  /** When an assessment last saw it. */
  readonly lastSeenAt: string;
}

/**
 * What one row of the table holds, as the driver returns it.
 *
 * An ALIAS and not an interface: `execute` constrains its row type to `Record<string, unknown>`, and
 * only aliases of object types get TypeScript's implicit index signature
 * (`core/registry/case-harness.ts:70`).
 */
type StoredFindingRow = {
  readonly stack_id: string;
  readonly finding_id: string;
  readonly rule: string;
  readonly threat: string;
  readonly tier: string;
  readonly class: string;
  readonly subject: string;
  readonly message: string;
  readonly evidence_fingerprint: string;
  readonly status: string;
  readonly runs: number;
  readonly first_seen_at: string;
  readonly last_seen_at: string;
};

/**
 * Narrow one stored text column onto the closed vocabulary it is supposed to hold.
 *
 * The table carries no check constraint (its shape is additive and frozen), so a hand-edited row
 * could hold a value nothing can interpret. Failing loudly here beats serving a finding whose threat
 * nothing downstream can weigh.
 *
 * @param value - The stored text.
 * @param allowed - The closed vocabulary for that column.
 * @param column - The column's name, so the failure says which one.
 * @returns The value, narrowed.
 */
function storedOneOf<T extends string>(value: string, allowed: readonly T[], column: string): T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new Error(
      `kg_contradiction_findings.${column} holds "${value}", which is not one of ${allowed.join(", ")}`,
    );
  }
  return value as T;
}

/**
 * Map one stored row onto the value a caller reads.
 *
 * @param row - The driver's row.
 * @returns The finding as a reader sees it.
 */
function asStoredFinding(row: StoredFindingRow): StoredContradictionFinding {
  return {
    stackId: row.stack_id,
    findingId: row.finding_id,
    rule: row.rule,
    threat: storedOneOf(row.threat, STORED_THREATS, "threat"),
    tier: storedOneOf(row.tier, STORED_TIERS, "tier"),
    class: storedOneOf(row.class, STORED_CLASSES, "class"),
    subject: row.subject,
    message: row.message,
    evidenceFingerprint: row.evidence_fingerprint,
    status: row.status,
    runs: row.runs,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
  };
}

/**
 * The blocking class to store: the rule's own when it declared one, otherwise the axis's default.
 *
 * `threatOf` (`@repo/foundation`) is the ONE door to that axis — an absent `threat` means "the
 * default for my severity", never "no class" — so it is called rather than re-derived, and it is
 * called with the severity alone because `exactOptionalPropertyTypes` makes an optional property
 * holding `undefined` a different type from an absent one.
 *
 * @param finding - The finding whose blocking class is wanted.
 * @returns The declared threat, or the severity's default.
 */
function storedThreat(finding: ContradictionFindingInput): Threat {
  return finding.threat ?? threatOf({ severity: finding.severity });
}

/**
 * Upsert one finding and answer whether the write landed.
 *
 * The conflict target is the primary key. `excluded` carries the values this call judged, so the
 * re-assessment's words and its evidence reference replace the stored ones, while `first_seen_at`
 * and `status` are simply absent from the `do update` list and therefore survive untouched.
 *
 * @param tx - The caller's transaction, with this Stack's tenant bound.
 * @param stackId - The Stack the finding belongs to.
 * @param finding - The finding to store.
 * @param evidenceFingerprint - The `ev1:` fingerprint of the change set it was judged against.
 * @returns One, because an upsert either inserts or updates exactly one row.
 */
async function upsertFinding(
  tx: Database,
  stackId: string,
  finding: ContradictionFindingInput,
  evidenceFingerprint: string,
): Promise<number> {
  const rows = await tx.execute<{ finding_id: string }>(sql`
    insert into kg_contradiction_findings
      (stack_id, finding_id, rule, threat, tier, class, subject, message, evidence_fingerprint)
    values (${stackId}, ${finding.id}, ${finding.rule}, ${storedThreat(finding)}, ${finding.tier},
            ${finding.class}, ${finding.subject}, ${finding.message}, ${evidenceFingerprint})
    on conflict (stack_id, finding_id) do update set
      threat = excluded.threat,
      tier = excluded.tier,
      class = excluded.class,
      subject = excluded.subject,
      message = excluded.message,
      evidence_fingerprint = excluded.evidence_fingerprint,
      last_seen_at = now(),
      runs = kg_contradiction_findings.runs + 1
    returning finding_id
  `);
  return rows.length;
}

/**
 * Store the findings of one assessment, idempotently.
 *
 * One statement per finding: an assessment yields a handful of findings, and a hand-built multi-row
 * `values` list would be a second, unread version of the same upsert for no measurable gain. The
 * whole call rides the caller's transaction, so either every finding of the assessment is stored or
 * none is.
 *
 * @param tx - The caller's transaction; the tenant is bound here, so a forced policy is satisfied.
 * @param stackId - The Stack whose graph was assessed.
 * @param findings - The findings the assessment produced; an empty list writes nothing.
 * @param evidenceFingerprint - The `ev1:` fingerprint of the change set they were judged against.
 * @returns How many rows this call wrote, which is one per finding.
 */
export async function persistContradictionFindings(
  tx: Database,
  stackId: string,
  findings: readonly ContradictionFindingInput[],
  evidenceFingerprint: string,
): Promise<number> {
  if (findings.length === 0) return 0;
  await bindTenant(tx, stackId, null);
  let written = 0;
  for (const finding of findings) {
    written += await upsertFinding(tx, stackId, finding, evidenceFingerprint);
  }
  return written;
}

/**
 * Read one Stack's stored findings back.
 *
 * Ordered by finding id in CODE UNITS after the read, never by the database's collation and never by
 * the order rows arrived in: the same rows must come back in the same order on every host, or a
 * findings endpoint's output would change with the server's locale.
 *
 * @param tx - The caller's transaction; the tenant is bound here, so a forced policy is satisfied.
 * @param stackId - The Stack whose findings are wanted; another Stack's rows never contribute.
 * @returns The Stack's findings, or an empty list when it has none.
 */
export async function readContradictionFindings(
  tx: Database,
  stackId: string,
): Promise<readonly StoredContradictionFinding[]> {
  await bindTenant(tx, stackId, null);
  const rows = await tx.execute<StoredFindingRow>(sql`
    select ${STORED_COLUMNS} from kg_contradiction_findings
    where stack_id = ${stackId}
  `);
  return rows
    .map(asStoredFinding)
    .sort((left, right) => compareText(left.findingId, right.findingId));
}
