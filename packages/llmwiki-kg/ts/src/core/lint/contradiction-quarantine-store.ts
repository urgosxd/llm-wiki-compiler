/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-quarantine-store.ts
 * @description The write half of a quarantine: the rows a finding affects, and the BLOCK a grave
 * judgement opens and a resolver answers (S3, S4).
 *
 * ## Why a block is a row of its own, and not a column on the finding
 *
 * A finding says what the graph disagrees about. A BLOCK says that acting on that disagreement has
 * been suspended, by whom (nobody yet), until when, and how it ended — a lifecycle whose first
 * instant is not the finding's first sighting and whose end is not the finding's resolution. The
 * six verdicts a finding can be resolved with (`contradiction-store.ts`) are decisions about the
 * CLAIM; a block's three states are decisions about the DOCUMENT or row set that was held back
 * because of it. Folding one into the other would make "this claim is disputed" and "this write is
 * still waiting for an answer" the same word, and the first reader that wanted only one of them
 * would have to unpick it.
 *
 * The block references the finding by its own identity, so a block cannot outlive what it holds:
 * `on delete cascade` on `(stack_id, finding_id)` means a removed finding takes its block with it,
 * and the Stack takes both.
 *
 * ## Why the TOKEN lives on the block, and not on the finding
 *
 * The token is the handle a human submits to answer a block ("justify `res_…`"), exactly as the
 * wiki's hold does. A finding already has an identity of its own (`kgf:` + a content hash) and that
 * identity is DERIVED — it changes when the finding's content does, which is precisely what a
 * handle for an open decision cannot do. A block's token is MINTED once, stored, and never moved,
 * so a decision recorded tomorrow still names the block a caller was refused by today.
 *
 * The mint follows the repository's resolution-token convention: the `res_` prefix
 * (`packages/wiki/src/services/resolution/pending-store.ts` mints `res_` + a ULID), and a
 * `randomUUID()`-derived suffix rather than a ULID, because the wiki's generator is unreachable from
 * this package — `kg → wiki` imports are forbidden by the dimension boundary gate — and
 * `@repo/foundation` ships no id mint. The token is OPAQUE: nothing parses it, nothing joins it into
 * a path, and its only two requirements are uniqueness (the primary key enforces it) and stability
 * (the row is inserted once and never re-minted).
 *
 * ## Why the AFFECTED ROWS are a table and not an array
 *
 * The quarantine question is asked per ROW — "is this entity, or this relationship, held?" — by
 * every retrieval surface that serves the graph, and a `jsonb` array on the finding cannot be
 * indexed for that question without a GIN index over elements nobody can join to. A join table with
 * `(stack_id, row_kind, row_id)` as its secondary index answers it as one index probe, and it is
 * many-to-many in the direction that matters: two candidates that name one row are two rows here,
 * one per finding, so answering one block never silently unblocks the other.
 *
 * ## What this module does, and what it does NOT do
 *
 * It records a block, lists one Stack's blocks, and performs the ONE-WAY transition that answers
 * one of them. That is the whole answer surface (S4): a block that cannot be listed cannot be
 * answered, and a refusal nobody can answer is a deadlock (S5), so the record and the answer landed
 * BEFORE anything started blocking.
 *
 * The ENFORCEMENT is not here either, and it is one predicate rather than a rule in this file: every
 * read path that serves the graph splices `quarantineClause`
 * (`core/lint/contradiction-quarantine-filter.ts`), which asks these two tables whether the row in
 * front of it is held. So a block recorded here changes what `query_stack`, `traverse_stack`,
 * `get_entities`, the render payload and `POST /aks/v1/context` answer — and a block answered here
 * is what changes it back.
 *
 * ## Why the transition is one-way, and why a second answer is a refusal
 *
 * `status = 'open'` sits in the UPDATE's predicate, so exactly one caller can move a block and the
 * loser of two concurrent resolutions updates no row at all. A second resolution is REFUSED rather
 * than applied, because a verdict is a human's decision: overwriting it would erase something
 * nobody can reconstruct, and the row keeps no history of what it used to hold. A human who changes
 * their mind is a different operation, and this module does not ship one.
 *
 * The `note` is the resolver's own words and is written on BOTH verdicts — a justification and a
 * rejection are equally answerable, and a rejection with no reason is the one a later reader
 * cannot weigh.
 *
 * ## Why a block that does not exist is a refusal and not a no-op
 *
 * An UPDATE that matched nothing and reported success would tell a caller it answered a block that
 * nothing holds, and the two causes — no such token, and a token a human already answered — are
 * different answers, so the second is asked instead of guessed.
 *
 * ## Tenancy
 *
 * Both tables carry the forced `tenant_isolation` policy every tenant relation carries, and the
 * predicate compares against the `app.stack_id` GUC **including for the table owner**. The binding
 * is not re-implemented here: {@link persistContradictionFindings} binds it once per call through
 * `bindTenant` (`core/stack_resolver.ts`), which is why the functions below take a transaction and
 * document that the binding has already happened.
 */
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";

import type { Database } from "../../db.js";
import type { AffectedRowInput, AffectedRowKind } from "../contradiction/affected-rows.js";
import { bindTenant } from "../stack_resolver.js";
import { compareText } from "./findings.js";

/** The closed vocabulary the `status` column holds: a block is answered, never re-opened here. */
export const BLOCK_STATUSES = ["open", "justified", "rejected"] as const;

/** One state of a block's lifecycle, as the column spells it. */
export type ContradictionBlockStatus = (typeof BLOCK_STATUSES)[number];

/** The one status this module writes UNPROMPTED: every block starts unanswered. */
const OPEN_STATUS: ContradictionBlockStatus = "open";

/**
 * The two verdicts a resolver may record.
 *
 * A tuple so the union below is derived from the same list the boundary parses: `open` is
 * deliberately absent, because it is the state BEFORE an answer and resolving a block back to it
 * would be a reset dressed as a decision.
 */
export const BLOCK_RESOLUTIONS = ["justified", "rejected"] as const;

/** One verdict a resolver records about a block. */
export type ContradictionBlockResolution = (typeof BLOCK_RESOLUTIONS)[number];

/** The columns one stored block carries, for the two readers below. */
const BLOCK_COLUMNS = sql.raw(
  "stack_id, block_id, finding_id, status, note, created_at, resolved_at",
);

/** The prefix every block token carries, mirroring the repository's `res_` resolution tokens. */
const TOKEN_PREFIX = "res_";

/** The closed vocabulary the `row_kind` column holds, in the order a reader should expect it. */
const ROW_KINDS: readonly AffectedRowKind[] = ["entity", "relationship"];

/**
 * Narrow one row kind onto the closed vocabulary before it reaches the database.
 *
 * The table carries no check constraint — its siblings carry none either, and a constraint over
 * live rows is a migration failure waiting for the first unexpected value — so this is where a
 * projection that named a third table would be refused instead of stored as prose.
 *
 * @param kind - The kind a projection asked for.
 * @returns The kind, narrowed.
 * @throws {Error} When the value is not one the table may hold.
 */
function storedKind(kind: AffectedRowKind): AffectedRowKind {
  if (!ROW_KINDS.includes(kind)) {
    throw new Error(`kg_contradiction_affected_rows.row_kind cannot hold "${String(kind)}"`);
  }
  return kind;
}

/**
 * Mint the handle a block is answered by.
 *
 * @returns `res_` and a dash-free UUID, unique per call and never re-derived.
 */
function mintToken(): string {
  return `${TOKEN_PREFIX}${randomUUID().replace(/-/g, "")}`;
}

/**
 * Record which rows one finding affects, idempotently.
 *
 * `on conflict do nothing` because the primary key already states the fact: a re-assessment of the
 * same pair names the same rows, and a second row for one `(finding, kind, row)` would be a
 * duplicate nobody could tell from a genuine second sighting.
 *
 * @param tx - The caller's transaction, with this Stack's tenant ALREADY bound.
 * @param stackId - The Stack both the finding and the rows belong to.
 * @param findingId - The `kgf:` id of the finding the rows are affected by.
 * @param rows - The rows the judged candidate named; an empty list writes nothing.
 * @returns How many rows this call wrote.
 */
export async function persistAffectedRows(
  tx: Database,
  stackId: string,
  findingId: string,
  rows: readonly AffectedRowInput[],
): Promise<number> {
  let written = 0;
  for (const row of rows) {
    const inserted = await tx.execute<{ row_id: string }>(sql`
      insert into kg_contradiction_affected_rows (stack_id, finding_id, row_kind, row_id)
      values (${stackId}, ${findingId}, ${storedKind(row.kind)}, ${row.rowId})
      on conflict (stack_id, finding_id, row_kind, row_id) do nothing
      returning row_id
    `);
    written += inserted.length;
  }
  return written;
}

/** The handle a resolver submits and the state it currently answers, as the writer reports them. */
export interface RecordedContradictionBlock {
  /** The `res_` token a caller submits to answer this block. */
  readonly token: string;
  /** The state the block is in: `open` when this call created it, a verdict when it did not. */
  readonly status: ContradictionBlockStatus;
}

/**
 * Open the block a grave judgement is answered through, ONCE, and report the handle of the one that
 * exists afterwards.
 *
 * A finding that is re-assessed keeps the block it already has, because a block records a HUMAN's
 * pending decision and not the latest judgement: the `do update` branch assigns the status to
 * itself, which changes nothing while still RETURNING the row — so an answered block stays
 * answered, and a second compile cannot undo a justification by observing the same contradiction
 * again.
 *
 * The status is returned rather than assumed: a caller that reported `open` for a block a human had
 * already justified would offer an answer to a question nobody is still asking, which is the second
 * deadlock in a new shape.
 *
 * @param tx - The caller's transaction, with this Stack's tenant ALREADY bound.
 * @param stackId - The Stack the finding belongs to.
 * @param findingId - The `kgf:` id of the finding this block holds.
 * @returns The token and the state the block holds after this call; a row was written or it
 *   already existed, and this statement cannot tell the two apart for the caller's purposes.
 */
export async function recordContradictionBlock(
  tx: Database,
  stackId: string,
  findingId: string,
): Promise<RecordedContradictionBlock> {
  const written = await tx.execute<{ block_id: string; status: string }>(sql`
    insert into kg_contradiction_blocks (stack_id, block_id, finding_id, status)
    values (${stackId}, ${mintToken()}, ${findingId}, ${OPEN_STATUS})
    on conflict (stack_id, finding_id) do update
      set status = kg_contradiction_blocks.status
    returning block_id, status
  `);
  const [row] = written;
  if (row === undefined) throw new Error(`no kg_contradiction_blocks row for ${findingId}`);
  return { token: row.block_id, status: storedBlockStatus(row.status) };
}

/**
 * Narrow one stored status onto the closed vocabulary it is supposed to hold.
 *
 * The table carries no check constraint, so a hand-edited row could hold a value nothing can
 * interpret. Failing here names the column and the value, which is what the migration's own comment
 * promises of the read path.
 *
 * @param value - The stored text.
 * @returns The status, narrowed.
 * @throws {Error} When the value is not one the table may hold.
 */
function storedBlockStatus(value: string): ContradictionBlockStatus {
  if (!(BLOCK_STATUSES as readonly string[]).includes(value)) {
    throw new Error(
      `kg_contradiction_blocks.status holds "${value}", which is not one of ${BLOCK_STATUSES.join(", ")}`,
    );
  }
  return value as ContradictionBlockStatus;
}

/** One block as a client reads it: the handle, what it holds, and when each thing happened. */
export interface StoredContradictionBlock {
  /** The Stack the block belongs to; half of its identity. */
  readonly stackId: string;
  /** The `res_` token a resolver submits. */
  readonly token: string;
  /** The `kgf:` finding the block holds. */
  readonly findingId: string;
  /** Its lifecycle state: `open` until a human answers it. */
  readonly status: ContradictionBlockStatus;
  /** What the resolver attached to its decision, or `null` while nobody has. */
  readonly note: string | null;
  /** When the judgement opened the block. */
  readonly createdAt: string;
  /** When a human answered it, or `null` while it is open. */
  readonly resolvedAt: string | null;
}

/**
 * What one block row holds, as the driver returns it.
 *
 * An ALIAS and not an interface: `execute` constrains its row type to `Record<string, unknown>`, and
 * only aliases of object types get TypeScript's implicit index signature.
 */
type StoredBlockRow = {
  readonly stack_id: string;
  readonly block_id: string;
  readonly finding_id: string;
  readonly status: string;
  readonly note: string | null;
  readonly created_at: string;
  readonly resolved_at: string | null;
};

/**
 * Map one stored row onto the value a client reads.
 *
 * @param row - The driver's row.
 * @returns The block as a caller sees it.
 */
function asStoredBlock(row: StoredBlockRow): StoredContradictionBlock {
  return {
    stackId: row.stack_id,
    token: row.block_id,
    findingId: row.finding_id,
    status: storedBlockStatus(row.status),
    note: row.note,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
  };
}

/**
 * List one Stack's blocks, optionally narrowed to one state.
 *
 * Ordered by token in CODE UNITS after the read, never by the database's collation: the same rows
 * must come back in the same order on every host, or the listing would change with the server's
 * locale.
 *
 * The state is a parameter because the two questions a client asks are different ones: the queue a
 * human works from is the OPEN blocks, and the record of what was decided is the answered ones.
 * Folding them into one unfiltered list would answer neither, and a caller filtering a mixed list
 * would have to know which state means "still waiting".
 *
 * @param tx - The caller's transaction; the tenant is bound here, so a forced policy is satisfied.
 * @param stackId - The Stack whose blocks are wanted; another Stack's rows never contribute.
 * @param status - The one state to list, or absent for every block this Stack holds.
 * @returns The blocks, or an empty list when the Stack holds none in that state.
 */
export async function readContradictionBlocks(
  tx: Database,
  stackId: string,
  status?: ContradictionBlockStatus,
): Promise<readonly StoredContradictionBlock[]> {
  await bindTenant(tx, stackId, null);
  const rows =
    status === undefined
      ? await tx.execute<StoredBlockRow>(sql`
          select ${BLOCK_COLUMNS} from kg_contradiction_blocks where stack_id = ${stackId}
        `)
      : await tx.execute<StoredBlockRow>(sql`
          select ${BLOCK_COLUMNS} from kg_contradiction_blocks
          where stack_id = ${stackId} and status = ${status}
        `);
  return rows.map(asStoredBlock).sort((left, right) => compareText(left.token, right.token));
}

/**
 * What one resolution attempt did to the block it named.
 *
 * A tagged union instead of `StoredContradictionBlock | undefined`, because the two refusals are
 * DIFFERENT answers and only one of them still has a row to report — the same reason
 * `contradiction-store.ts` splits its own outcome.
 */
export type BlockResolutionOutcome =
  | { readonly kind: "resolved"; readonly block: StoredContradictionBlock }
  | { readonly kind: "already_resolved"; readonly block: StoredContradictionBlock }
  | { readonly kind: "absent" };

/**
 * Record one human verdict about one open block, and stamp the instant it was reached.
 *
 * `and status = 'open'` in the predicate is the whole transition rule, enforced in ONE statement so
 * two concurrent resolutions cannot both win: the loser updates no row and falls through to the
 * read below, which reports the verdict that got there first.
 *
 * @param tx - The caller's transaction; the tenant is bound here, so a forced policy is satisfied.
 * @param stackId - The Stack the block belongs to.
 * @param token - The `res_` token the caller named.
 * @param resolution - The verdict, already narrowed to the closed vocabulary at the boundary.
 * @param note - The resolver's own words, when it attached any.
 * @returns The block as the resolution left it, the block that was already answered, or `absent`.
 */
export async function resolveContradictionBlock(
  tx: Database,
  stackId: string,
  token: string,
  resolution: ContradictionBlockResolution,
  note?: string,
): Promise<BlockResolutionOutcome> {
  await bindTenant(tx, stackId, null);
  const updated = await tx.execute<StoredBlockRow>(sql`
    update kg_contradiction_blocks
    set status = ${resolution}, note = ${note ?? null}, resolved_at = now()
    where stack_id = ${stackId} and block_id = ${token} and status = ${OPEN_STATUS}
    returning ${BLOCK_COLUMNS}
  `);
  const [written] = updated;
  if (written !== undefined) return { kind: "resolved", block: asStoredBlock(written) };

  // Nothing moved: either no row carries the token or a human already answered it. Asked instead of
  // guessed, because the two refusals are different answers and only one of them has a row.
  const existing = await tx.execute<StoredBlockRow>(sql`
    select ${BLOCK_COLUMNS} from kg_contradiction_blocks
    where stack_id = ${stackId} and block_id = ${token}
  `);
  const [found] = existing;
  return found === undefined
    ? { kind: "absent" }
    : { kind: "already_resolved", block: asStoredBlock(found) };
}

/**
 * Narrow one caller-supplied state onto the closed vocabulary, or refuse it.
 *
 * The boundary the union above cannot cover: a value arriving from a query string or an MCP
 * argument is `unknown` whatever TypeScript says. `undefined` answers `undefined`, which is how an
 * absent argument and a malformed one become the same refusal.
 *
 * @param value - Whatever the caller sent.
 * @returns The state, or `undefined` when it is not one.
 */
export function blockStatusOf(value: unknown): ContradictionBlockStatus | undefined {
  return (BLOCK_STATUSES as readonly unknown[]).includes(value)
    ? (value as ContradictionBlockStatus)
    : undefined;
}

/**
 * Narrow one caller-supplied verdict onto the closed vocabulary, or refuse it.
 *
 * @param value - Whatever the caller sent.
 * @returns The verdict, or `undefined` when it is not one.
 */
export function blockResolutionOf(value: unknown): ContradictionBlockResolution | undefined {
  return (BLOCK_RESOLUTIONS as readonly unknown[]).includes(value)
    ? (value as ContradictionBlockResolution)
    : undefined;
}
