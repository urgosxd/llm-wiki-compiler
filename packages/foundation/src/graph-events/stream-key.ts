/**
 * @file packages/foundation/src/graph-events/stream-key.ts
 * @description The single definition of stream identity: one `stream_key` per subject, derived once
 * and never from a mutable field.
 *
 * ## Why this derivation has exactly one home
 *
 * A stream key is the subject's DOMAIN identity (spec S3), and it is what the unique
 * `(stack_id, stream_kind, stream_key, stream_version)` constraint partitions on. Two derivations
 * would not "mostly agree": they would open two streams for one subject, so a version-conflict
 * check would never fire across them and a replay would see two half-histories that each look
 * complete. The topology forbids `wiki <-> kg`, so the derivation cannot live in a dimension; it
 * lives here, in the one package both dimensions may import.
 *
 * ## Why components are normalized, and why lowercase is not cosmetic
 *
 * Every component is trimmed, has internal whitespace runs collapsed, and is lowercased. The
 * lowercase rule is not a display choice -- it is agreement with the identity the KG already mints
 * for a node: `kg_entity_identity_key()` in `packages/llmwiki-kg/db/schema.sql:581-590` derives
 * `lower(btrim(name))` in a trigger. A key that preserved case would disagree with the identity the
 * database itself computes for the same subject, and the disagreement would be silent, because
 * both values are valid-looking text.
 *
 * Collapsing is the second half of the same argument: `Ada  Lovelace` and `Ada Lovelace` are one
 * person, and the log must not hold two histories because a source double-spaced a name.
 *
 * ## Why the edge key composes the FULL edge identity
 *
 * The key carries (from, to, type, polarity, modality), so re-typing an edge, or re-stating it
 * with a different polarity or modality, does NOT update a stream -- it closes one and opens
 * another. That is the whole of spec S3, and it is why the type and the claim force are in the key
 * rather than in the payload: `requires X` and `opposes X` are different claims about the same two
 * objects, each with its own history, and folding them into one stream would make a correction
 * indistinguishable from a contradiction.
 *
 * ## Why U+001F, and why nothing may contain it
 *
 * The composite is a single TEXT column, so the encoding has to be unambiguous without a parser:
 * `U+001F` (unit separator) joins the five normalized components, and an absent polarity or
 * modality is encoded as `U+0000` + `null`. Both characters are therefore reserved, and a component
 * carrying either is REFUSED rather than escaped: escaping would mint two spellings of one
 * identity, which is the failure this module exists to prevent. Rejection is a typed error, because
 * it is a caller's data problem and not this module's internal impossibility.
 *
 * A node key cannot collide with an edge key, and no prefix is needed to keep them apart: a node
 * key is one normalized component and may contain no `U+001F`, while every edge key contains four
 * of them. The two encodings are disjoint by construction.
 */
/** The unit separator that joins the components of a composite (edge) stream key. */
export const STREAM_KEY_COMPONENT_SEPARATOR = "\u001f";

/** The encoding of an absent (`null`) polarity or modality: `U+0000` followed by `null`. */
export const STREAM_KEY_NULL_COMPONENT = "\u0000null";

/** Why a component was refused, so a caller can branch on the condition rather than on a message. */
export type StreamKeyRejection = "empty-component" | "reserved-character";

/** The characters a component may not contain, because the composite's encoding reserves them. */
const RESERVED_CHARACTERS = [STREAM_KEY_COMPONENT_SEPARATOR, "\u0000"] as const;

/** One or more whitespace characters, collapsed to a single space before trimming. */
const WHITESPACE_RUN = /\s+/gu;

/**
 * A component that cannot be part of a stream key.
 *
 * Typed rather than a bare `Error` because the caller can act on it: a subject whose name contains
 * `U+001F` or `U+0000` has to be normalized or refused upstream, and the component name says which
 * one it was.
 */
export class InvalidStreamKeyError extends Error {
  /** The identity component that was refused (`identityKey`, `from`, `to`, `type`, `polarity`, `modality`). */
  readonly component: string;

  /** Why it was refused. */
  readonly reason: StreamKeyRejection;

  /**
   * @param component - The identity component that was refused.
   * @param reason - Whether it was empty after normalization or carried a reserved character.
   */
  constructor(component: string, reason: StreamKeyRejection) {
    super(
      reason === "empty-component"
        ? `stream key component "${component}" is empty after trimming and collapsing whitespace`
        : `stream key component "${component}" contains U+001F or U+0000, which the composite encoding reserves`,
    );
    this.name = "InvalidStreamKeyError";
    this.component = component;
    this.reason = reason;
  }
}

/**
 * The full identity of one edge, as both graphs state it.
 *
 * `polarity` and `modality` are `string | null` rather than a closed union so this module stays
 * dimension-agnostic: the KG's vocabularies live in its own schema constraints, and a dimension
 * that states a third axis does not need a change here.
 */
export interface EdgeIdentity {
  /** The identity of the edge's source node. */
  readonly from: string;
  /** The identity of the edge's target node. */
  readonly to: string;
  /** The relation type (the verb phrase). */
  readonly type: string;
  /** The claim's polarity, or `null` when the producer stated none. */
  readonly polarity: string | null;
  /** The claim's modality, or `null` when the producer stated none. */
  readonly modality: string | null;
}

/**
 * Normalize one identity component: trim, collapse internal whitespace runs, lowercase.
 *
 * @param raw - The component as the caller spelled it.
 * @param component - Which component it is, named in the refusal.
 * @returns The normalized component.
 * @throws InvalidStreamKeyError when it normalizes to nothing or carries a reserved character.
 *
 * Three transformations and no fourth. Unicode canonical folding (`normalize("NFC")`) was
 * considered and left OUT on purpose: it is a separate identity decision with its own consequence
 * (two byte-different spellings of one name becoming one subject), and the rule this module
 * implements is the one the specs state -- trim, collapse, lowercase. Adding it here would make a
 * key depend on a form nobody declared.
 */
function normalizeComponent(raw: string, component: string): string {
  const normalized = raw.replace(WHITESPACE_RUN, " ").trim().toLowerCase();
  if (normalized.length === 0) throw new InvalidStreamKeyError(component, "empty-component");
  const reserved = RESERVED_CHARACTERS.some((character) => normalized.includes(character));
  if (reserved) throw new InvalidStreamKeyError(component, "reserved-character");
  return normalized;
}

/**
 * The stream key of one node: its normalized identity.
 *
 * @param identityKey - The node's domain identity, e.g. an entity name.
 * @returns The stream key, which contains no `U+001F` and so cannot collide with an edge's.
 * @throws InvalidStreamKeyError when the identity normalizes to nothing or carries a reserved character.
 */
export function nodeStreamKey(identityKey: string): string {
  return normalizeComponent(identityKey, "identityKey");
}

/**
 * The five components of an edge identity, paired with the names a refusal reports.
 *
 * @param identity - The edge identity.
 * @returns Pairs in key order: from, to, type, polarity, modality.
 */
function edgeComponents(
  identity: EdgeIdentity,
): readonly (readonly [string, string | null])[] {
  return [
    ["from", identity.from],
    ["to", identity.to],
    ["type", identity.type],
    ["polarity", identity.polarity],
    ["modality", identity.modality],
  ];
}

/**
 * The stream key of one edge: its FULL identity, normalized and joined with `U+001F`.
 *
 * Re-typing an edge, or re-stating it with another polarity or modality, therefore derives a
 * different key and opens a different stream. That is deliberate (spec S3): an edge's type and
 * claim force are part of what the edge IS, not fields it carries.
 *
 * @param identity - The edge identity.
 * @returns The composite stream key.
 * @throws InvalidStreamKeyError when any component normalizes to nothing or carries a reserved character.
 */
export function edgeStreamKey(identity: EdgeIdentity): string {
  return edgeComponents(identity)
    .map(([component, value]) =>
      value === null ? STREAM_KEY_NULL_COMPONENT : normalizeComponent(value, component),
    )
    .join(STREAM_KEY_COMPONENT_SEPARATOR);
}
