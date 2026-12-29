/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-refutation.ts
 * @description The `refuted` verdict's ACT: one transaction that flips the finding, appends one
 * `EdgeRetired` per named relationship side and one `ResolutionRecorded`, and leaves the HIGH block
 * exactly as it was.
 *
 * ## Why this is its own module
 *
 * The six record-only verdicts write a status and an instant and change no graph row. `refuted` is
 * the one verdict that applies something, and applying it means reading the edge identities, building
 * `EdgeRetired` payloads through the emitter and letting the single projector write the marks —
 * weight the store that writes the finding column does not carry. Keeping the act here keeps
 * `contradiction-store.ts` the one writer of `status`/`resolved_at` and this module the one place
 * that decides WHICH edges a refutation retires.
 *
 * ## Why the edge is read and never written
 *
 * The lock is a READ (`for update of rel`), the payload is built from the row's five-part identity,
 * and the `retired_at` mark is projected by `projectStack` from the folded log. Nothing here issues
 * an `insert`, `update` or `delete` over `ontology_*`: the row is MARKED and still exists after the
 * refutation, exactly as `retire_relationship` leaves it.
 *
 * ## Why `ResolutionRecorded` goes through the quarantine store's helper
 *
 * That store is the producer the writer inventory pins for the kind, and one helper is the only
 * place that builds the payload and calls `emitAndApply`, so the block answer and the refutation
 * append the same event the same way. This module never calls `projectResolution`: that function
 * updates `kg_contradiction_blocks` and throws when no open block moved, so a finding with no block
 * would be impossible to refute through it. The block stays open until someone answers it through
 * `resolve_contradiction_block`; the log is the historical evidence.
 *
 * ## Why the refusals are decided BEFORE anything is written
 *
 * A refusal is a payload, not a rollback: the caller's transaction keeps going. So the finding row
 * is read, its relationship sides are derived and `refutedBy` is validated before the status flips
 * or an event is appended, and a refused call leaves every table and the log untouched. A KG
 * finding whose affected rows name no relationship side is refused `no_refutable_claim`: a
 * `refuted` row with no retired edge would be a verdict the log cannot support.
 *
 * ## The prose exception (Q9 option A1): a finding-level verdict only
 *
 * A prose finding names a page paragraph and a cited span, and has NO `ontology_relationships`
 * side at all (`affectedRows` is empty). So the branch below reads the row, and when the row is
 * prose it refuses a NON-EMPTY `refutedBy` with `not_an_affected_relationship`, flips the status
 * and `resolved_at` through the same store function and appends NO `ResolutionRecorded` and NO
 * `EdgeRetired`: refuting a prose finding records the human's verdict on the finding and never
 * edits the page, the claim or any edge. `reason` and `actor` stay required non-blank at the
 * boundary and are validated there; for a prose finding they are not persisted anywhere, the same
 * as the other six verdicts, which write only `status` and `resolved_at`
 * (`core/lint/contradiction-store.ts`). The 409 `no_refutable_claim` stays exactly as it is for a
 * KG finding with zero relationship sides.
 *
 * ## Why an already-retired edge is idempotent
 *
 * An affected edge that already carries `retired_at` is not retired a second time — no second
 * `EdgeRetired` is appended — while the finding is still refuted and the `ResolutionRecorded` is
 * still appended, because the decision itself is a fact the log did not hold yet.
 */
import { sql } from "drizzle-orm";

import type { Database } from "../../db.js";
import { pydanticUuid } from "../../pydantic/uuid-text.js";
import { foldedStack } from "../kg-events/declared-ids.js";
import { edgeRetirement } from "../kg-events/emissions.js";
import { createKgEmitter } from "../kg-events/emitter.js";
import { projectStack } from "../kg-events/live-projection.js";
import { bindTenant } from "../stack_resolver.js";
import {
  appendResolutionRecorded,
  findingResolutionSides,
} from "./contradiction-quarantine-store.js";
import {
  readContradictionFinding,
  REPORTED_STATUS,
  resolveContradictionFinding,
} from "./contradiction-store.js";
import type { StoredContradictionFinding } from "./contradiction-store.js";
import { KG_PROSE_CONTRADICTION_RULE } from "./prose-contradiction-rule.js";

/** The refusal code for a `refutedBy` id that is not one of the finding's relationship sides. */
const NOT_AN_AFFECTED_RELATIONSHIP = "not_an_affected_relationship";

/** The refusal code for a refutation that names no side while more than one could be refuted. */
const REFUTED_BY_REQUIRED = "refuted_by_required";

/** The refusal code for a finding whose affected rows name no relationship side. */
const NO_REFUTABLE_CLAIM = "no_refutable_claim";

/** The three domain refusal codes a refutation can answer. */
export type RefutationRefusalCode =
  | typeof NOT_AN_AFFECTED_RELATIONSHIP
  | typeof REFUTED_BY_REQUIRED
  | typeof NO_REFUTABLE_CLAIM;

/** What one call asks a refutation to do: the finding, the ground and the sides it names. */
export interface RefutationRequest {
  /** The `kgf:` finding to refute. */
  readonly findingId: string;
  /** The REASON the refutation was reached; log only, never a column. */
  readonly reason: string;
  /** The ACTOR as the caller supplied it — PROVIDED, NOT VERIFIED (Q1); log only. */
  readonly actor: string;
  /** The sides to retire, or absent to retire the single side a one-sided finding names. */
  readonly refutedBy?: readonly string[] | undefined;
}

/** What one refutation attempt did: recorded, refused on the row, or refused on the request. */
export type RefutationOutcome =
  | { readonly kind: "refuted"; readonly finding: StoredContradictionFinding }
  | { readonly kind: "already_resolved"; readonly finding: StoredContradictionFinding }
  | { readonly kind: "absent" }
  | {
      readonly kind: "refused";
      readonly code: RefutationRefusalCode;
      readonly finding: StoredContradictionFinding;
      readonly message: string;
    };

/** One relationship row as the lock read it: its five-part identity and its validity mark. */
type StoredEdgeRow = {
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly polarity: string | null;
  readonly modality: string | null;
  readonly retired_at: string | null;
};

/** The repository's canonical uuid text parser, so id variants compare in one spelling. */
const UUID_TEXT = pydanticUuid();

/** One domain refusal, carrying the row as it stands and a message naming its code verbatim. */
function refused(
  finding: StoredContradictionFinding,
  code: RefutationRefusalCode,
  detail: string,
): RefutationOutcome {
  return {
    kind: "refused",
    code,
    finding,
    message: `Finding '${finding.findingId}' was not refuted: ${code} — ${detail}`,
  };
}

/**
 * Narrow the caller's `refutedBy` onto the finding's affected relationship sides.
 *
 * Each id is parsed through the repository's uuid text parser first, so an uppercase or simple-form
 * spelling matches the canonical value the table stores and duplicates fold on that form. A value
 * that does not parse is compared verbatim and therefore refuses as not an affected relationship.
 *
 * @param finding - The finding row as read, with its affected relationship sides.
 * @param refutedBy - The caller's ids, or absent.
 * @returns The deduplicated canonical ids, or the refusal that stands in their place.
 */
function effectiveRefutedBy(
  finding: StoredContradictionFinding,
  refutedBy: readonly string[] | undefined,
): { readonly ids: readonly string[] } | { readonly outcome: RefutationOutcome } {
  const affected = finding.affectedRelationshipIds ?? [];
  if (affected.length === 0) {
    return {
      outcome: refused(finding, NO_REFUTABLE_CLAIM, "its affected rows name no relationship side."),
    };
  }
  if (refutedBy === undefined) {
    return affected.length === 1
      ? { ids: affected }
      : {
          outcome: refused(
            finding,
            REFUTED_BY_REQUIRED,
            `it names ${String(affected.length)} relationship sides, so refutedBy must name which.`,
          ),
        };
  }
  return deduplicatedIds(finding, refutedBy, affected);
}

/**
 * Validate and deduplicate the caller's ids against the allowed set.
 *
 * @param finding - The finding row, quoted in a refusal.
 * @param refutedBy - The caller's ids.
 * @param affected - The finding's affected relationship ids.
 * @returns The canonical distinct ids, or the refusal for the first foreign id.
 */
function deduplicatedIds(
  finding: StoredContradictionFinding,
  refutedBy: readonly string[],
  affected: readonly string[],
): { readonly ids: readonly string[] } | { readonly outcome: RefutationOutcome } {
  const allowed = new Set(affected);
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const raw of refutedBy) {
    const parsed = UUID_TEXT.safeParse(raw);
    const id = parsed.success ? parsed.data : raw;
    if (!allowed.has(id)) {
      return {
        outcome: refused(
          finding,
          NOT_AN_AFFECTED_RELATIONSHIP,
          `'${raw}' is not one of its affected relationships.`,
        ),
      };
    }
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids.length === 0
    ? {
        outcome: refused(
          finding,
          REFUTED_BY_REQUIRED,
          "refutedBy names no relationship side to retire.",
        ),
      }
    : { ids };
}

/**
 * Lock and read one live edge of the Stack: a READ, never a write.
 *
 * @param tx - The caller's transaction, tenant already bound.
 * @param stackId - The Stack the row belongs to.
 * @param relationshipId - The canonical row id the finding named.
 * @returns The row as it stands, or `undefined` when no row of this Stack carries the id.
 */
async function lockedEdge(
  tx: Database,
  stackId: string,
  relationshipId: string,
): Promise<StoredEdgeRow | undefined> {
  const rows = await tx.execute<StoredEdgeRow>(sql`
    select src.identity_key as "from", dst.identity_key as "to",
           rel.type, rel.polarity, rel.modality, rel.retired_at
      from ontology_relationships rel
      join ontology_entities src on src.id = rel.from_entity_id
      join ontology_entities dst on dst.id = rel.to_entity_id
     where rel.stack_id = ${stackId} and rel.id = ${relationshipId}
       for update of rel
  `);
  return rows.at(0);
}

/**
 * Append one `EdgeRetired` per named edge that is not retired yet, chaining ONE folded state.
 *
 * @param tx - The caller's transaction, tenant already bound.
 * @param stackId - The Stack the events belong to.
 * @param ids - The canonical edges to retire.
 * @param reason - Why the edges are retired; log only.
 * @param actor - Who supplied the refutation; log only.
 */
async function retireEdges(
  tx: Database,
  stackId: string,
  ids: readonly string[],
  reason: string,
  actor: string,
): Promise<void> {
  const instant = new Date();
  const emitter = createKgEmitter(tx, stackId, { clock: () => instant });
  let state = await foldedStack(tx, stackId);
  for (const relationshipId of ids) {
    const row = await lockedEdge(tx, stackId, relationshipId);
    if (row === undefined || row.retired_at !== null) continue;
    const payload = edgeRetirement(
      { from: row.from, to: row.to, type: row.type, polarity: row.polarity, modality: row.modality },
      { reason, actor },
    );
    state = await emitter.emitAndApply(state, payload);
  }
}

/**
 * Whether a stored finding is a prose finding, which names no relationship side to retire.
 *
 * Read off the stored row's own `class` and `rule`, the two fields the store already serves for a
 * prose row (`class: "prose"` under `rule: "prose-contradiction"`).
 *
 * @param finding - The finding row as read.
 * @returns `true` for a prose finding.
 */
export function isProseFinding(finding: StoredContradictionFinding): boolean {
  return finding.class === "prose" || finding.rule === KG_PROSE_CONTRADICTION_RULE;
}

/**
 * Refute a prose finding: a finding-level verdict with no event and no edge retirement (A1).
 *
 * A non-empty `refutedBy` is refused `not_an_affected_relationship`, because a prose finding has
 * no relationship side; an empty list and an absent one mean the same thing and are accepted. The
 * status flip and the re-read are the store's own, and nothing else is written: no
 * `ResolutionRecorded`, no `EdgeRetired`, no graph projection — the page, the claim and every edge
 * stay exactly as they were.
 *
 * @param tx - The caller's transaction, tenant already bound.
 * @param stackId - The Stack the finding belongs to.
 * @param finding - The prose finding row as read.
 * @param request - The validated refutation call.
 * @returns The finding as the act left it, or the refusal.
 */
async function refuteProseFinding(
  tx: Database,
  stackId: string,
  finding: StoredContradictionFinding,
  request: RefutationRequest,
): Promise<RefutationOutcome> {
  if (request.refutedBy !== undefined && request.refutedBy.length > 0) {
    return refused(
      finding,
      NOT_AN_AFFECTED_RELATIONSHIP,
      "a prose finding names no relationship side to refute.",
    );
  }
  const flipped = await resolveContradictionFinding(tx, stackId, request.findingId, "refuted");
  if (flipped.kind !== "resolved") return flipped;
  const refuted = await readContradictionFinding(tx, stackId, request.findingId);
  return { kind: "refuted", finding: refuted ?? flipped.finding };
}

/**
 * Refute one stored contradiction finding: flip it, retire the named edges, record the decision.
 *
 * A prose finding branches to {@link refuteProseFinding} before the KG side checks: it has no
 * affected relationship side, so the zero-side `no_refutable_claim` refusal is the KG path's alone.
 *
 * @param tx - The caller's transaction; the tenant is bound here, so a forced policy is satisfied.
 * @param stackId - The Stack the finding belongs to.
 * @param request - The validated refutation: the finding, the ground and the sides it names.
 * @returns The finding as the act left it, the row that already stands, `absent`, or a refusal.
 */
export async function refuteContradictionFinding(
  tx: Database,
  stackId: string,
  request: RefutationRequest,
): Promise<RefutationOutcome> {
  await bindTenant(tx, stackId, null);
  const finding = await readContradictionFinding(tx, stackId, request.findingId);
  if (finding === undefined) return { kind: "absent" };
  if (finding.status !== REPORTED_STATUS) return { kind: "already_resolved", finding };
  if (isProseFinding(finding)) return await refuteProseFinding(tx, stackId, finding, request);

  const chosen = effectiveRefutedBy(finding, request.refutedBy);
  if ("outcome" in chosen) return chosen.outcome;
  const sides = await findingResolutionSides(tx, stackId, request.findingId);
  if (sides.length < 1 || sides.length > 2) {
    return refused(
      finding,
      NO_REFUTABLE_CLAIM,
      `its affected rows name ${String(sides.length)} sides, and a resolution records one or two.`,
    );
  }
  const flipped = await resolveContradictionFinding(tx, stackId, request.findingId, "refuted");
  if (flipped.kind !== "resolved") return flipped;

  await retireEdges(tx, stackId, chosen.ids, request.reason, request.actor);
  await appendResolutionRecorded(tx, stackId, {
    findingId: request.findingId,
    sides,
    decision: "rejected",
    reason: request.reason,
    actor: request.actor,
  });
  await projectStack(tx, stackId);
  const refuted = await readContradictionFinding(tx, stackId, request.findingId);
  return { kind: "refuted", finding: refuted ?? flipped.finding };
}
