/**
 * @file packages/llmwiki-kg/ts/src/core/lint/finding-acceptances.ts
 * @description The durable acceptance store (S1, S2, S3): the one writer that turns a human's
 * "I accept this finding" into a row, and the two readers a report consults before it repeats it.
 *
 * ## Why a store at all, and why it is separate from the linter
 *
 * `core/lint/finding-id.ts` states the constraint this module exists to relax safely: "Nothing
 * stores it. That is a constraint, not an omission: the linter never writes (S1), so there is no
 * table to key an id on." A decision to accept a finding is not a fact about the graph, so no rule
 * can re-derive it — it survives only if it is written down. Writing it down inside the lint pass
 * would make a report-only pass a writer (S5), which is why the write lives here, is called only by
 * the acceptance surface, and is reachable by nothing the report runs.
 *
 * ## S1: keyed by finding id, scoped by Stack
 *
 * The uniqueness of an acceptance is `(stack_id, finding_id)`, never `finding_id` alone. `stackId`
 * is currently inside the id `deriveFindingId` hashes, and this module must NOT depend on that: an
 * id that later stops naming its Stack would otherwise let one Stack's decision silence another's,
 * and the failure would look like a correct report. So every statement below filters on
 * `stack_id`, including the reads — a bare `finding_id` lookup is the bug this file refuses.
 *
 * ## S2: the lock rides the transaction that inserts
 *
 * A `pg_advisory_lock` taken on a different database than the work is no lock at all, and worse
 * than none because it fails by racing instead of loudly. The lock here is
 * {@link acceptanceLockKey} through `pg_advisory_xact_lock`, issued as the FIRST statement of the
 * transaction that inserts the row. A transaction-scoped lock cannot be held on a connection other
 * than the one running its transaction, and this module never builds a connection of its own: it
 * receives the caller's {@link Database} handle and opens its transaction there, so the lock and
 * the insert are the same handle, the same pool and therefore the same DSN by construction rather
 * than by intent. The equivalent session-level call (`pg_advisory_lock`) is deliberately unused —
 * it would outlive the call and leak whenever a caller forgot to release it.
 *
 * ## S3: the count a call answers is the Stack's TOTAL, read inside the same transaction
 *
 * The acceptance surface reports `acceptedCount + 1`, so the number this module returns has to be
 * the exact number the next call adds one to. That forbids answering "rows this call inserted":
 * an idempotent second acceptance inserts nothing, and the surface would then answer `0 + 1` for a
 * Stack holding one acceptance. So {@link recordAcceptance} counts the Stack's acceptances after
 * its own insert, in its own transaction, and returns that.
 *
 * ## Why drizzle expresses the insert and raw SQL the lock
 *
 * `kgFindingAcceptances` in `../../schema.js` is the typed mirror of the table, and
 * `onConflictDoNothing` with the primary key's own two columns is exactly the idempotency S3
 * needs, so expressing it as SQL text would be a second definition of the conflict target the
 * database already owns. `pg_advisory_xact_lock` has no builder — the repository's existing lock
 * convention issues it through `sql` (`routes/reclassify/persist.ts:200`,
 * `routes/classification-log/prune.ts:244`) — so that one statement stays raw.
 *
 * ## Why every statement below binds the tenant first
 *
 * The table carries `enable row level security` AND `force row level security` with the same
 * uniform `tenant_isolation` policy every other tenant relation has
 * (`db/schema.sql`, end of the file), so the policy compares `stack_id` against the
 * `app.stack_id` GUC **including for the table owner**. A statement issued with no binding
 * therefore matches no row: an insert is refused with 42501 and both reads answer zero, which is
 * how a store that skipped this step would break rewriting nothing and reporting every accepted
 * finding again. The binding is not re-implemented here — {@link bindTenant} in
 * `core/stack_resolver.ts` is the one place that knows the GUC's name and the `is_local` flag
 * that scopes it to the transaction, and every other tenanted write in this package calls it.
 * Because `set_config(..., true)` is TRANSACTION-scoped, the readers open a transaction of their
 * own rather than issuing a bare `select`: on a pooled handle two statements can land on two
 * connections, and the second one would carry no binding.
 *
 * Read-only readers ({@link countAcceptances}, {@link loadAcceptedFindingIds}) still issue
 * `select` and nothing else; only {@link recordAcceptance} writes.
 */
import { eq, sql } from "drizzle-orm";

import type { Database } from "../../db.js";
import { kgFindingAcceptances } from "../../schema.js";
import { bindTenant } from "../stack_resolver.js";

/**
 * The shape `deriveFindingId` emits, and nothing else.
 *
 * Derived from `core/lint/finding-id.ts` rather than guessed: the id is
 * `` `${FINDING_ID_PREFIX}${digest.slice(0, FINDING_ID_HEX_LENGTH)}` `` where the prefix is
 * `"kgf:"` and the length is `16`, and the digest is `createHash("sha256").digest("hex")`, whose
 * output is lowercase hexadecimal. So an id is the prefix and exactly sixteen `[0-9a-f]`
 * characters — no more, no fewer, never uppercase.
 */
const FINDING_ID_PATTERN = /^kgf:[0-9a-f]{16}$/;

/** The prefix every acceptance lock key carries, so a lock is recognisable in `pg_locks`. */
const ACCEPTANCE_LOCK_PREFIX = "kg-finding-accept";

/** What one acceptance records: which Stack decided, which finding, and for which rule. */
export interface AcceptanceInput {
  /** The Stack whose report the finding came from. Half of the uniqueness; never optional. */
  readonly stackId: string;
  /** The finding's derived id, as `lint_kg` served it. */
  readonly findingId: string;
  /** The rule that raised it, kept so a reader can explain the decision without a second lint. */
  readonly rule: string;
}

/**
 * The id is not one `deriveFindingId` can produce, so it names no finding.
 *
 * A named error rather than a plain one because the acceptance surface has to tell this refusal
 * apart from a database failure: the first is a caller mistake to report, the second is not.
 */
export class MalformedFindingIdError extends Error {
  /** The refused value, so the caller can say which id it sent. */
  readonly findingId: string;

  /**
   * @param findingId - The value that failed {@link isFindingId}.
   */
  constructor(findingId: string) {
    super(`malformed_finding_id:${findingId}`);
    this.name = "MalformedFindingIdError";
    this.findingId = findingId;
  }
}

/**
 * Whether `value` has the shape every finding id has.
 *
 * The single place the `kgf:` format is known, so the acceptance surface validates a caller's id
 * with the same rule the store applies instead of re-declaring the pattern (S3's "refuses by
 * name" needs both to agree). A malformed id is storable at the database level — the column is
 * `text` — so refusing it here is the only place that can.
 *
 * @param value - The candidate id.
 * @returns True when the value is exactly a `kgf:` prefix and sixteen lowercase hex characters.
 */
export function isFindingId(value: string): boolean {
  return FINDING_ID_PATTERN.test(value);
}

/**
 * The advisory lock key that serializes two acceptances of one Stack.
 *
 * Exported so a test can assert the lock this store takes without re-typing the string: two
 * spellings of one key would make the pin agree with itself and with nothing the store does. The
 * form mirrors the repository's existing lock convention
 * (`kg-classification-log-prune:<stackId>`).
 *
 * @param stackId - The Stack whose acceptances are being serialized.
 * @returns The lock key, `kg-finding-accept:` followed by the Stack id.
 */
export function acceptanceLockKey(stackId: string): string {
  return `${ACCEPTANCE_LOCK_PREFIX}:${stackId}`;
}

/**
 * Records one acceptance and answers the Stack's total afterwards.
 *
 * Idempotent by construction: the insert carries `on conflict (stack_id, finding_id) do nothing`,
 * so accepting the same finding twice leaves one row and answers the same count both times.
 *
 * The lock is taken first, inside this transaction, so two writers of one Stack serialize: the
 * second waits for the first to commit, then counts a table the first already wrote. A hash
 * collision between two Stacks costs a wait, never a row.
 *
 * The tenant is bound behind the lock and before the insert: the policy is forced, so the row
 * this statement writes is checked against `app.stack_id` even though this handle is the table
 * owner. Binding after the lock keeps the lock the transaction's first statement (S2) while
 * still leaving nothing between the binding and the write that depends on it.
 *
 * @param tx - The caller's database handle; this function opens its own transaction on it and
 *   builds no connection of its own, which is what keeps the lock on the work's own DSN (S2).
 * @param input - Which Stack accepted which finding, for which rule.
 * @returns How many acceptances the Stack holds after this call.
 * @throws MalformedFindingIdError if `input.findingId` is not a shape `deriveFindingId` emits.
 */
export async function recordAcceptance(
  tx: Database,
  input: AcceptanceInput,
): Promise<number> {
  if (!isFindingId(input.findingId)) {
    throw new MalformedFindingIdError(input.findingId);
  }
  return tx.transaction(async (inside) => {
    await inside.execute(
      sql`select pg_advisory_xact_lock(hashtext(${acceptanceLockKey(input.stackId)}))`,
    );
    await bindTenant(inside, input.stackId, null);
    await inside
      .insert(kgFindingAcceptances)
      .values({ stackId: input.stackId, findingId: input.findingId, rule: input.rule })
      .onConflictDoNothing({
        target: [kgFindingAcceptances.stackId, kgFindingAcceptances.findingId],
      });
    return countRows(inside, input.stackId);
  });
}

/**
 * How many acceptances one Stack holds, on a handle that is already inside its own transaction.
 *
 * The tenant is the CALLER's to have bound: {@link countAcceptances} and {@link recordAcceptance}
 * both bind before they reach here, and each of them owns the transaction this counts in.
 *
 * @param tx - The bound database handle to read through.
 * @param stackId - The Stack to count; another Stack's rows never contribute.
 * @returns The row count, as a number.
 */
async function countRows(tx: Database, stackId: string): Promise<number> {
  const rows = await tx
    .select({ total: sql<number>`count(*)::int` })
    .from(kgFindingAcceptances)
    .where(eq(kgFindingAcceptances.stackId, stackId));
  return rows[0]?.total ?? 0;
}

/**
 * How many acceptances one Stack holds.
 *
 * Opens its own transaction so the tenant binding can be established for exactly these
 * statements: on a pooled handle a `set_config` and a later `select` can land on two different
 * connections, and the select would then be unbound and match nothing.
 *
 * @param tx - The database handle to read through.
 * @param stackId - The Stack to count; another Stack's rows never contribute.
 * @returns The row count, as a number.
 */
export async function countAcceptances(tx: Database, stackId: string): Promise<number> {
  return tx.transaction(async (inside) => {
    await bindTenant(inside, stackId, null);
    return countRows(inside, stackId);
  });
}

/**
 * The finding ids one Stack has accepted, on a handle that is already inside its own transaction.
 *
 * The tenant is the CALLER's to have bound; see {@link loadAcceptedFindingIds}.
 *
 * @param tx - The bound database handle to read through.
 * @param stackId - The Stack whose decisions are being read.
 * @returns The accepted ids; an empty set when the Stack accepted nothing, never `undefined`.
 */
async function loadRows(tx: Database, stackId: string): Promise<ReadonlySet<string>> {
  const rows = await tx
    .select({ findingId: kgFindingAcceptances.findingId })
    .from(kgFindingAcceptances)
    .where(eq(kgFindingAcceptances.stackId, stackId));
  return new Set(rows.map((row) => row.findingId));
}

/**
 * The finding ids one Stack has accepted.
 *
 * Stack-scoped on purpose (S1): a caller filtering a report must not see a decision another Stack
 * made about a finding that happens to carry the same id. Both scopes now apply — the `stack_id`
 * predicate below, and the policy that reads `app.stack_id`, which this call binds for the
 * transaction it opens for exactly these statements.
 *
 * @param tx - The database handle to read through.
 * @param stackId - The Stack whose decisions are being read.
 * @returns The accepted ids; an empty set when the Stack accepted nothing, never `undefined`.
 */
export async function loadAcceptedFindingIds(
  tx: Database,
  stackId: string,
): Promise<ReadonlySet<string>> {
  return tx.transaction(async (inside) => {
    await bindTenant(inside, stackId, null);
    return loadRows(inside, stackId);
  });
}
