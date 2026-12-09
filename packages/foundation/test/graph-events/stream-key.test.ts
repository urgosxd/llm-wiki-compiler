/**
 * @file packages/foundation/test/graph-events/stream-key.test.ts
 * @description The stream-key derivation, held to the properties the log depends on: the encoding's
 * exact bytes, the pairs that must collapse, the pairs that must stay apart, and the one refusal.
 *
 * ## Why these cases and not others
 *
 * A stream key is the DOMAIN identity of one subject's history (spec S3), so the only way it can
 * be wrong is silently: two writers that mean the same subject derive two keys and open two
 * streams, or two subjects that differ derive one key and share a stream. Both failures are
 * invisible at write time -- the log still appends, the read model still projects -- and they
 * surface later as a history with a hole in it or a version conflict nobody can explain. So the
 * cases below are exactly the pairs that must collapse and the pairs that must stay apart.
 *
 * ## Why the exact bytes are pinned, and why the tuple is decoded back
 *
 * The key is `JSON.stringify` of the normalized component tuple, and that is load-bearing: the
 * array's own `[`, `,` and `]` are the component boundaries, so a key that merely happened to agree
 * with itself would prove nothing about whether a component can forge one. Pinning
 * `'["ada lovelace","analytical engine","designed","positive","asserted"]'` states the encoding,
 * and decoding through `JSON.parse` states the structural claim: five elements, and the expected
 * value in each.
 *
 * ## Why the old sentinel scheme's cases survive in a new form
 *
 * This file used to assert that a component carrying `U+001F` or `U+0000` was REFUSED, because the
 * composite joined components with `U+001F` and encoded an absent component as `U+0000` + `null`.
 * Both characters are now unremarkable -- JSON escapes them, and the encoded key contains no raw
 * control character -- so the same cases are asserted the other way round: a separator-bearing
 * component cannot impersonate a boundary, and the STRING `"null"` is not the absent component.
 * Refusal survives for the one case that is not about encoding at all: a component that normalizes
 * to nothing names no subject.
 *
 * ## Why lowercasing is asserted rather than assumed
 *
 * The lowercase rule is not cosmetic: `kg_entity_identity_key()` in `db/schema.sql` derives
 * `lower(btrim(name))`, so a key that kept case would disagree with the identity the KG's own
 * trigger mints for the same subject. The test states the rule the trigger states.
 */
import { describe, expect, it } from "vitest";

import {
  InvalidStreamKeyError,
  edgeStreamKey,
  nodeStreamKey,
} from "../../src/graph-events/index.js";

/** The complete identity of one edge, as the KG stores it. */
const EDGE = {
  from: "Ada Lovelace",
  to: "Analytical Engine",
  type: "Designed",
  polarity: "positive",
  modality: "asserted",
} as const;

/** The components a refusal is reported against, so each one is exercised rather than assumed. */
const COMPONENTS = ["from", "to", "type", "polarity", "modality"] as const;

/**
 * The component tuple a stream key encodes, decoded through the public surface.
 *
 * @param key - A stream key.
 * @returns Its components, in key order.
 */
function decodedTuple(key: string): readonly (string | null)[] {
  const parsed: unknown = JSON.parse(key);
  if (!Array.isArray(parsed)) throw new Error(`a stream key must encode a JSON array: ${key}`);
  return parsed as readonly (string | null)[];
}

/**
 * Whether a string carries a raw control character, which a `text` column will not always hold.
 *
 * @param value - The string to inspect.
 * @returns `true` for any character below `U+0020`.
 */
function hasRawControlCharacter(value: string): boolean {
  return [...value].some((character) => character.charCodeAt(0) < 0x20);
}

describe("nodeStreamKey", () => {
  it("lowercases, trims and collapses internal whitespace runs into a one-element array", () => {
    expect(nodeStreamKey("  Ada   Lovelace \t ")).toBe('["ada lovelace"]');
  });

  it("is a fixed point: encoding an already normalized component changes nothing", () => {
    const key = nodeStreamKey("  Ada \t\t Lovelace  ");
    const [component] = decodedTuple(key);
    expect(nodeStreamKey(component ?? "")).toBe(key);
  });

  it("rejects an identity that normalizes to nothing", () => {
    expect(() => nodeStreamKey("   ")).toThrow(InvalidStreamKeyError);
    expect(() => nodeStreamKey("")).toThrow(InvalidStreamKeyError);
  });

  it("escapes control characters rather than refusing them", () => {
    const key = nodeStreamKey("ada\u0000\u001flovelace");
    expect(hasRawControlCharacter(key)).toBe(false);
    expect(decodedTuple(key)).toEqual(["ada\u0000\u001flovelace"]);
  });
});

describe("edgeStreamKey", () => {
  it("encodes the full edge identity as a JSON array", () => {
    expect(edgeStreamKey(EDGE)).toBe(
      '["ada lovelace","analytical engine","designed","positive","asserted"]',
    );
  });

  it("derives one key from two spellings of the same identity", () => {
    const respelled = { ...EDGE, from: " ADA  LOVELACE ", to: "analytical engine" };
    expect(edgeStreamKey(respelled)).toBe(edgeStreamKey(EDGE));
  });

  it("keeps a re-typed edge on its own stream", () => {
    const retyped = { ...EDGE, type: "requires" };
    expect(edgeStreamKey(retyped)).not.toBe(edgeStreamKey(EDGE));
  });
});

describe("edgeStreamKey: direction and claim force", () => {
  it("keeps the two directions of an edge apart", () => {
    const reversed = { ...EDGE, from: EDGE.to, to: EDGE.from };
    expect(edgeStreamKey(reversed)).not.toBe(edgeStreamKey(EDGE));
  });

  it("encodes a null modality as JSON null, apart from an asserted one", () => {
    const absent = edgeStreamKey({ ...EDGE, modality: null });
    expect(absent).toBe('["ada lovelace","analytical engine","designed","positive",null]');
    expect(decodedTuple(absent)).toHaveLength(5);
    expect(absent).not.toBe(edgeStreamKey(EDGE));
  });

  it("encodes a null polarity apart from a stated one", () => {
    const absent = edgeStreamKey({ ...EDGE, polarity: null });
    expect(absent).toBe('["ada lovelace","analytical engine","designed",null,"asserted"]');
    expect(absent).not.toBe(edgeStreamKey(EDGE));
  });
});

describe("edgeStreamKey: no component can forge a boundary", () => {
  it("keeps a separator-bearing component inside its own element", () => {
    for (const component of COMPONENTS) {
      const key = edgeStreamKey({ ...EDGE, [component]: `x\u001fy` });
      expect(decodedTuple(key)).toHaveLength(5);
      expect(decodedTuple(key)[COMPONENTS.indexOf(component)]).toBe("x\u001fy");
      expect(hasRawControlCharacter(key)).toBe(false);
    }
  });

  it("keeps a component that spells the JSON boundary inside its own element", () => {
    const forged = edgeStreamKey({ ...EDGE, type: 'designed","positive' });
    expect(decodedTuple(forged)).toHaveLength(5);
    expect(decodedTuple(forged)[2]).toBe('designed","positive');
    expect(forged).not.toBe(edgeStreamKey(EDGE));
  });

  it("keeps the STRING \"null\" apart from an absent component", () => {
    const spelled = edgeStreamKey({ ...EDGE, polarity: "null" });
    expect(decodedTuple(spelled)[3]).toBe("null");
    expect(decodedTuple(edgeStreamKey({ ...EDGE, polarity: null }))[3]).toBeNull();
    expect(spelled).not.toBe(edgeStreamKey({ ...EDGE, polarity: null }));
  });
});

describe("stream key collisions", () => {
  it("derives a distinct key for every distinct tuple", () => {
    const tuples = [
      EDGE,
      { ...EDGE, polarity: null },
      { ...EDGE, modality: null },
      { ...EDGE, polarity: null, modality: null },
      { ...EDGE, polarity: "null" },
      { ...EDGE, modality: "null" },
      { ...EDGE, type: "designed\u001fpositive" },
      { ...EDGE, type: 'designed","positive' },
      { ...EDGE, from: EDGE.to, to: EDGE.from },
    ] as const;

    expect(new Set(tuples.map(edgeStreamKey)).size).toBe(tuples.length);
  });

  it("refuses an empty component where it encodes an absent one, so they never agree", () => {
    expect(() => edgeStreamKey({ ...EDGE, type: "   " })).toThrow(InvalidStreamKeyError);
    expect(decodedTuple(edgeStreamKey({ ...EDGE, polarity: null }))[3]).toBeNull();
  });
});
