/**
 * @file packages/llmwiki-kg/ts/src/core/identity/block-entity-name.ts
 * @description The name of a fenced block's KG entity — which is its identity.
 *
 * ## Why the name has to be the identity, and not a label beside one
 *
 * `ontology_entities.identity_key` is `NOT NULL` under `unique (stack_id,
 * identity_key)` (`db/schema.sql:524-525`, `:610`) and the `kg_entity_identity_key`
 * trigger derives it as `lower(btrim(name))` whenever the caller supplied nothing
 * (`:585-586`) — which is what the wiki→KG path does. So for a block entity the
 * stored identity IS the name, byte for byte: this module's whole job is to make
 * the name it emits already be a valid identity key, so `lower(btrim(·))` is the
 * identity function on it and no second identity can be forked out of the same
 * block. `core/identity/key.ts:7-16` makes the same argument for name-only keys
 * and `storedNameKey` (`:63-65`) is the rule being satisfied here.
 *
 * ## Where every part of the shape comes from, and why nothing else may enter it
 *
 * `block#s<sha256hex(source_identity)>.<content_hash>.<occurrence>`
 *
 * - `source_identity` is namespaced by a digest rather than pasted in: it is a
 *   path or URL whose alphabet cannot be relied on to stay inside the name's, and
 *   the digest keeps the name in `[0-9a-f]`, `.` and `#` whatever the source calls
 *   itself.
 * - `content_hash` goes in **verbatim and in full**. It is already
 *   `SHA-256 (hex) of block` (`packages/wiki/src/dimensions/wiki/schema.sql:379-381`),
 *   so re-hashing it would only hide which block this is. Neither digest may be
 *   truncated: a shortened key changes "two blocks are two entities" from a proof
 *   under `unique_identity_per_stack` into a probability whose failure mode is two
 *   blocks silently merged into one row.
 * - `occurrence` (`:385`, `check (occurrence >= 1)` at `:415`) is the third part
 *   of the block's own key, so two identical blocks in one source stay two.
 * - `#` is the repository's anchor separator (`core/identity/key.ts:49`) and its
 *   presence is what makes `isDisambiguatedIdentityKey` true (`:122-124`), so an
 *   undecided model mention can never be folded onto a block entity by name.
 * - the `s` before the digest keeps this namespace disjoint from the legacy
 *   `#<uuid>` split keys (`:36-42`): a uuid anchor starts with a hex digit, and
 *   this one starts with a letter no uuid can.
 * - the fence's `kind` is deliberately absent. It is not in the block's key
 *   (`schema.sql:425-426`), so naming by it would give one block two identities
 *   the day the same fence is reclassified, and `type` is what carries the kind.
 *
 * ## Purity
 *
 * Same key in, same name out: no clock, no randomness, no key material, no I/O.
 * The one dependency is `sha256`, which is a function of its input alone.
 */

import { createHash } from "node:crypto";

/**
 * The parts of a captured block that decide its entity's identity.
 *
 * These are `wiki.fenced_blocks`' own key columns and nothing else — no slug, no
 * page, no model title, no kind. `unique_fenced_block_per_source unique
 * (stack_id, source_identity, content_hash, occurrence)` is the constraint that
 * fixes them, and `stack_id` is a scope rather than a name component because
 * `unique_identity_per_stack` already scopes the identity by stack.
 */
export interface BlockIdentityKey {
  /** The block's `source_identity`: the source it was captured from. */
  readonly sourceIdentity: string;
  /** The block's `content_hash`: `SHA-256 (hex) of block`, as stored. */
  readonly contentHash: string;
  /** The block's `occurrence`: 1-based position among identical blocks in its source. */
  readonly occurrence: number;
}

/** The literal that opens every block entity name, and keeps it out of `#<uuid>`. */
const BLOCK_ENTITY_NAME_PREFIX = "block#s";

/** Separator between the name's parts. */
const PART_SEPARATOR = ".";

/**
 * The name, and therefore the identity, of a fenced block's KG entity.
 *
 * @param key - The block's own key: source identity, content hash and occurrence.
 * @returns The name a single `ontology_entities` row for this block must store.
 */
export function deriveBlockEntityName(key: BlockIdentityKey): string {
  const sourceDigest = createHash("sha256").update(key.sourceIdentity, "utf8").digest("hex");
  return [
    `${BLOCK_ENTITY_NAME_PREFIX}${sourceDigest}`,
    key.contentHash,
    String(key.occurrence),
  ].join(PART_SEPARATOR);
}
