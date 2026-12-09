/**
 * @file packages/foundation/src/graph-events/stream-key.ts
 * @description The single definition of stream identity: one `stream_key` per subject, derived once
 * and never from a mutable field.
 *
 * ## Why this derivation has exactly one home
 *
 * A stream key is the subject's DOMAIN identity (spec S3), and it is what the unique
 * `(stack_id, graph_kind, stream_kind, stream_key, stream_version)` constraint partitions on. Two
 * derivations would not "mostly agree": they would open two streams for one subject, so a
 * version-conflict check would never fire across them and a replay would see two half-histories that
 * each look complete. The topology forbids `wiki <-> kg`, so the derivation cannot live in a
 * dimension; it lives here, in the one package both dimensions may import.
 *
 * ## Why components are normalized, and why lowercase is not cosmetic
 *
 * Every component is trimmed, has internal whitespace runs collapsed, and is lowercased. The
 * lowercase rule is not a display choice -- it is agreement with the identity the KG already mints
 * for a node: `kg_entity_identity_key()` in `packages/llmwiki-kg/db/schema.sql` derives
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
 * ## Why the tuple is a JSON array, and why nothing is reserved any more
 *
 * The composite is a single TEXT column, so the encoding has to be unambiguous with no parser
 * available to help: the key is `JSON.stringify` of the component tuple, with each component
 * normalized and an absent polarity or modality kept as JSON `null`. This replaced a
 * separator-and-sentinel scheme (`U+001F` joining the components, `U+0000` marking absence) that had
 * two defects the previous slice measured. The sentinel made an edge with no polarity or modality
 * derive a key Postgres refuses in a `text` value -- `invalid byte sequence for encoding "UTF8":
 * 0x00`, SQLSTATE `22021` -- so that edge could not be appended at all; and refusing every component
 * that carried a reserved character made the encoding's legality a property of the caller's data,
 * with a typed error as the only answer.
 *
 * A JSON array is collision-free BY CONSTRUCTION and reserves no character:
 *
 * - the boundaries between components are the array's own `[`, `,` and `]`, which cannot be forged
 *   by a component because JSON escapes `"` and `\`, so a component that spells `","` stays one
 *   element;
 * - `null` is a JSON literal, so a component that is the STRING `"null"` is `"null"` in the array
 *   and never the absent component;
 * - every control character (`U+0000` through `U+001F`) is escaped, so the encoded key contains no
 *   raw control character and is always a legal `text` value;
 * - an empty component and a `null` component cannot collide, because the first is refused below
 *   (it names no subject) and the second is a JSON literal.
 *
 * ## Why ONE encoder serves both stream kinds
 *
 * A node key is the array of one component and an edge key is the array of five, and both go
 * through {@link encodeTuple}. That is not brevity: if a node key were left as a bare string and an
 * edge key encoded as an array, the two encodings would be two definitions of identity that happen
 * to disagree today, and the pair a future kind adds (`["x"]` versus `["x", null]`) is exactly where
 * a collision would appear. One encoder, one definition, no prefix and no special case.
 */
/** Why a component was refused: it names no subject once normalized. */
export type StreamKeyRejection = "empty-component";

/** One or more whitespace characters, collapsed to a single space before trimming. */
const WHITESPACE_RUN = /\s+/gu;

/**
 * A component that cannot be part of a stream key.
 *
 * Typed rather than a bare `Error` because the caller can act on it: a subject whose identity
 * normalizes to nothing has to be fixed upstream, and {@link component} says which one it was.
 */
export class InvalidStreamKeyError extends Error {
  /** The identity component that was refused (`identityKey`, `from`, `to`, `type`, `polarity`, `modality`). */
  readonly component: string;

  /** Why it was refused. */
  readonly reason: StreamKeyRejection;

  /**
   * @param component - The identity component that was refused.
   * @param reason - Why it was refused.
   */
  constructor(component: string, reason: StreamKeyRejection) {
    super(
      `stream key component "${component}" is empty after trimming and collapsing whitespace`,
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
 * Normalize one component: trim, collapse internal whitespace runs, lowercase.
 *
 * @param raw - The component as the caller spelled it.
 * @param component - Which component it is, named in the refusal.
 * @returns The normalized component.
 * @throws InvalidStreamKeyError when it normalizes to nothing, because it then names no subject.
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
  return normalized;
}

/**
 * One tuple element: the normalized component, or JSON `null` where the producer stated none.
 *
 * @param value - The caller's component, or `null`.
 * @param component - Which component it is, named in the refusal.
 * @returns The normalized string, or `null`.
 * @throws InvalidStreamKeyError when a stated component normalizes to nothing.
 */
function elementOf(value: string | null, component: string): string | null {
  return value === null ? null : normalizeComponent(value, component);
}

/**
 * The one encoder both stream kinds use: a component tuple as its JSON array.
 *
 * @param components - The tuple, each component paired with the name a refusal reports.
 * @returns The stream key.
 * @throws InvalidStreamKeyError when a stated component normalizes to nothing.
 */
function encodeTuple(
  components: readonly (readonly [string, string | null])[],
): string {
  return JSON.stringify(components.map(([component, value]) => elementOf(value, component)));
}

/**
 * The stream key of one node: its normalized identity, as a one-element JSON array.
 *
 * @param identityKey - The node's domain identity, e.g. an entity name.
 * @returns The stream key.
 * @throws InvalidStreamKeyError when the identity normalizes to nothing.
 */
export function nodeStreamKey(identityKey: string): string {
  return encodeTuple([["identityKey", identityKey]]);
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
 * The stream key of one edge: its FULL identity, normalized, as a five-element JSON array.
 *
 * Re-typing an edge, or re-stating it with another polarity or modality, therefore derives a
 * different key and opens a different stream. That is deliberate (spec S3): an edge's type and
 * claim force are part of what the edge IS, not fields it carries.
 *
 * @param identity - The edge identity.
 * @returns The composite stream key.
 * @throws InvalidStreamKeyError when any stated component normalizes to nothing.
 */
export function edgeStreamKey(identity: EdgeIdentity): string {
  return encodeTuple(edgeComponents(identity));
}
