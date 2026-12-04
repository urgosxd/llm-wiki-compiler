/**
 * @file packages/llmwiki-kg/ts/src/core/identity/block-entity-name.test.ts
 * @description The name a fenced block's KG entity stores, and therefore its identity.
 *
 * WHY THIS FILE EXISTS. `identity_key` is `NOT NULL` under `unique (stack_id,
 * identity_key)` and the trigger derives it as `lower(btrim(name))`, so on the
 * block path the NAME is the identity: every property below is an observable
 * property of the name, and the two failure modes it must not have are these.
 *
 * 1. A name two recompiles spell differently is two rows for one block.
 * 2. A name that carries anything but the block's own key — its fence kind, the
 *    page that happens to hold it, a truncation of either digest — is an identity
 *    that moves when something unrelated to the block moves, and a truncated
 *    digest turns "two blocks are two entities" from a proof into a probability
 *    whose failure mode is two blocks silently merged into one row.
 *
 * So each case below names one property of S2 and would fail on an implementation
 * that got exactly that property wrong. `@ts-expect-error` is used the way
 * `core/lint/engine-values.test.ts` uses it: a widening of the input type is a
 * gate failure, not a code review note.
 */

import { describe, expect, it } from "vitest";

import { deriveBlockEntityName, type BlockIdentityKey } from "./block-entity-name.js";
import { isDisambiguatedIdentityKey } from "./key.js";

const SOURCE_IDENTITY = "sources/guide.md";

/** `sha256("sources/guide.md")`, computed independently of the module under test. */
const SOURCE_IDENTITY_SHA256 = "281b894882edaa7bfbe272242acc35e1370f11bff5f04ba2371b98158f1847e5";

/** A block's `content_hash`: `SHA-256 (hex) of block`, as the wiki stores it. */
const CONTENT_HASH = "9f".repeat(32);

const BLOCK: BlockIdentityKey = {
  sourceIdentity: SOURCE_IDENTITY,
  contentHash: CONTENT_HASH,
  occurrence: 1,
};

/** Two 64-hex source identities that differ only in their final hex character. */
const SHARED_SOURCE_PREFIX = "a".repeat(63);

describe("deriveBlockEntityName — the shape S2 fixes", () => {
  it("names the block as block#s<sha256hex(source)>. <content_hash>. <occurrence>", () => {
    expect(deriveBlockEntityName(BLOCK)).toBe(
      `block#s${SOURCE_IDENTITY_SHA256}.${CONTENT_HASH}.1`,
    );
  });

  it("uses lowercase hex and only . and # as separators, and nothing else", () => {
    expect(deriveBlockEntityName(BLOCK)).toMatch(/^block#s[0-9a-f]{64}\.[0-9a-f]{64}\.1$/);
  });
});

describe("deriveBlockEntityName — determinism across recompiles", () => {
  it("returns a byte-identical name for the same block key twice", () => {
    const once = deriveBlockEntityName(BLOCK);
    const twice = deriveBlockEntityName({
      sourceIdentity: SOURCE_IDENTITY,
      contentHash: CONTENT_HASH,
      occurrence: 1,
    });
    expect(twice).toBe(once);
    expect(deriveBlockEntityName(BLOCK)).toBe(once);
  });
});

describe("deriveBlockEntityName — case identity", () => {
  it("is already lower(btrim(name)), so the trigger's identity key is this name", () => {
    const name = deriveBlockEntityName(BLOCK);
    expect(name).toBe(name.trim().toLowerCase());
    expect(name).toBe(name.toLowerCase());
    expect(/[A-Z]/.test(name)).toBe(false);
  });
});

describe("deriveBlockEntityName — full length, never truncated", () => {
  it("keeps both hash segments at 64 lowercase hex characters", () => {
    const [, prefix, sourceSegment, contentSegment, occurrence] =
      /^(block#s)([0-9a-f]+)\.([0-9a-f]+)\.(\d+)$/.exec(deriveBlockEntityName(BLOCK)) ?? [];
    expect(prefix).toBe("block#s");
    expect(sourceSegment).toHaveLength(64);
    expect(contentSegment).toHaveLength(64);
    expect(occurrence).toBe("1");
  });

  it("gives source identities differing only in their final hex character different names", () => {
    const ending1 = deriveBlockEntityName({
      sourceIdentity: `${SHARED_SOURCE_PREFIX}1`,
      contentHash: CONTENT_HASH,
      occurrence: 1,
    });
    const ending2 = deriveBlockEntityName({
      sourceIdentity: `${SHARED_SOURCE_PREFIX}2`,
      contentHash: CONTENT_HASH,
      occurrence: 1,
    });
    expect(ending1).not.toBe(ending2);
  });
});

describe("deriveBlockEntityName — the fence's kind is not in the name", () => {
  it("takes no kind input, so a key carrying one does not compile", () => {
    // `kind` is not part of the block's key: a name built from it would give one
    // block two identities the day its fence is reclassified.
    // @ts-expect-error a fresh literal carrying `kind` is rejected, so widening
    // BlockIdentityKey with a kind is a gate failure rather than a review note.
    expect(deriveBlockEntityName({ ...BLOCK, kind: "code" })).toBe(deriveBlockEntityName(BLOCK));
  });

  it("yields the same name whether the key says code, diagram or nothing", () => {
    const asCode = { ...BLOCK, kind: "code" };
    const asDiagram = { ...BLOCK, kind: "diagram" };
    expect(deriveBlockEntityName(asCode)).toBe(deriveBlockEntityName(BLOCK));
    expect(deriveBlockEntityName(asDiagram)).toBe(deriveBlockEntityName(BLOCK));
    expect(deriveBlockEntityName(asCode)).toBe(deriveBlockEntityName(asDiagram));
  });
});

describe("deriveBlockEntityName — the block's own key is what moves the name", () => {
  it("gives a changed content_hash a different name", () => {
    expect(deriveBlockEntityName({ ...BLOCK, contentHash: CONTENT_HASH.replace(/^9f/, "af") })).not.toBe(
      deriveBlockEntityName(BLOCK),
    );
  });

  it("gives a changed occurrence a different name", () => {
    expect(deriveBlockEntityName({ ...BLOCK, occurrence: 2 })).not.toBe(deriveBlockEntityName(BLOCK));
    expect(deriveBlockEntityName({ ...BLOCK, occurrence: 2 })).toBe(
      `block#s${SOURCE_IDENTITY_SHA256}.${CONTENT_HASH}.2`,
    );
  });

  it("gives a changed source_identity a different name", () => {
    expect(deriveBlockEntityName({ ...BLOCK, sourceIdentity: "sources/other.md" })).not.toBe(
      deriveBlockEntityName(BLOCK),
    );
  });
});

describe("deriveBlockEntityName — the page is an ATTRIBUTE, not the identity", () => {
  it("yields the same name whatever page or slug the key happens to carry", () => {
    const withSlug = { ...BLOCK, slug: "deep-dive" };
    const withPage = { ...BLOCK, page: "guides/deep-dive.md", pageDirectory: "guides" };
    expect(deriveBlockEntityName(withSlug)).toBe(deriveBlockEntityName(BLOCK));
    expect(deriveBlockEntityName(withPage)).toBe(deriveBlockEntityName(BLOCK));
  });
});

describe("deriveBlockEntityName — the name reads as a disambiguated key", () => {
  it("is disambiguated, so no name folding can merge a model mention onto it", () => {
    const name = deriveBlockEntityName(BLOCK);
    expect(isDisambiguatedIdentityKey(name)).toBe(true);
    expect(name.startsWith("block#s")).toBe(true);
  });

  it("is not a legacy #<uuid> split key, so the two namespaces stay apart", () => {
    expect(deriveBlockEntityName(BLOCK)).not.toMatch(/#[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/);
  });
});
