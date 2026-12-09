/**
 * @file packages/foundation/test/graph-events/stream-key.test.ts
 * @description The stream-key derivation, held to the three properties the log depends on.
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
 * ## Why the exact bytes are pinned
 *
 * `U+001F` is the separator and `U+0000` followed by `null` is the absent-component encoding, and
 * both are load-bearing: the composite is only unambiguous while no component may contain either.
 * Asserting `toBe("ada lovelace\u001fanalytical engine\u001f...")` pins the encoding, while a
 * `toEqual` over an array would pass for any separator that happened to agree with itself.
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

/** The component separator the composite uses. */
const SEP = "\u001f";

/** The encoding of an absent (`null`) polarity or modality. */
const NULL_COMPONENT = "\u0000null";

/** The complete identity of one edge, as the KG stores it. */
const EDGE = {
  from: "Ada Lovelace",
  to: "Analytical Engine",
  type: "Designed",
  polarity: "positive",
  modality: "asserted",
} as const;

describe("nodeStreamKey", () => {
  it("lowercases, trims and collapses internal whitespace runs", () => {
    expect(nodeStreamKey("  Ada   Lovelace \t ")).toBe("ada lovelace");
  });

  it("is idempotent", () => {
    const once = nodeStreamKey("  Ada \t\t Lovelace  ");
    expect(nodeStreamKey(once)).toBe(once);
  });

  it("rejects the separator and the null marker inside an identity", () => {
    expect(() => nodeStreamKey(`ada${SEP}lovelace`)).toThrow(InvalidStreamKeyError);
    expect(() => nodeStreamKey("ada\u0000lovelace")).toThrow(InvalidStreamKeyError);
  });

  it("rejects an identity that normalizes to nothing", () => {
    expect(() => nodeStreamKey("   ")).toThrow(InvalidStreamKeyError);
  });
});

describe("edgeStreamKey", () => {
  it("composes the full edge identity with U+001F", () => {
    expect(edgeStreamKey(EDGE)).toBe(
      "ada lovelace\u001fanalytical engine\u001fdesigned\u001fpositive\u001fasserted",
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

  it("encodes a null modality as U+0000 + null, apart from an asserted one", () => {
    const absent = edgeStreamKey({ ...EDGE, modality: null });
    expect(absent).toBe(
      `ada lovelace${SEP}analytical engine${SEP}designed${SEP}positive${SEP}${NULL_COMPONENT}`,
    );
    expect(absent).not.toBe(edgeStreamKey(EDGE));
  });

  it("encodes a null polarity apart from a stated one", () => {
    const absent = edgeStreamKey({ ...EDGE, polarity: null });
    expect(absent).not.toBe(edgeStreamKey(EDGE));
    expect(absent).toBe(
      `ada lovelace${SEP}analytical engine${SEP}designed${SEP}${NULL_COMPONENT}${SEP}asserted`,
    );
  });
});

describe("edgeStreamKey refusal", () => {
  it("rejects a separator injected into any component", () => {
    const components = ["from", "to", "type", "polarity", "modality"] as const;
    for (const component of components) {
      const injected = { ...EDGE, [component]: `x${SEP}y` };
      expect(() => edgeStreamKey(injected)).toThrow(InvalidStreamKeyError);
    }
  });

  it("rejects the null marker injected into any component", () => {
    const components = ["from", "to", "type", "polarity", "modality"] as const;
    for (const component of components) {
      const injected = { ...EDGE, [component]: "x\u0000y" };
      expect(() => edgeStreamKey(injected)).toThrow(InvalidStreamKeyError);
    }
  });

  it("rejects a component that normalizes to nothing", () => {
    expect(() => edgeStreamKey({ ...EDGE, type: "   " })).toThrow(InvalidStreamKeyError);
  });
});
