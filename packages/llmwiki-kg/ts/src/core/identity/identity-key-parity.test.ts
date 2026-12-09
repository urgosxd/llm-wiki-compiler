/**
 * @file packages/llmwiki-kg/ts/src/core/identity/identity-key-parity.test.ts
 * @description The bare identity key must BE `lower(btrim(name))`, not merely resemble it: the
 * database's own expression is the oracle, and this file measures against it.
 *
 * ## WHY THIS FILE EXISTS (S4)
 *
 * `deriveIdentityKey` now supplies the key that the `kg_entity_identity_key` trigger used to derive
 * on every insert, so the two are two implementations of ONE contract: the value
 * `unique (stack_id, identity_key)` partitions on. "Close to the trigger" is not good enough, and
 * the first version of this module proved it. It folded the name with JavaScript's `trim()`, which
 * strips EVERY Unicode whitespace character, while PostgreSQL's one-argument `btrim()` strips the
 * ASCII space and nothing else:
 *
 * | name                | `deriveIdentityKey` (then) | `lower(btrim(name))` |
 * | ------------------- | -------------------------- | -------------------- |
 * | `<NBSP>Acme<NBSP>`  | `acme` (`61636d65`)        | `<NBSP>acme<NBSP>` (`c2a061636d65c2a0`) |
 * | `<TAB>Acme<TAB>`    | `acme` (`61636d65`)        | `<TAB>acme<TAB>` (`0961636d6509`) |
 *
 * The consequence was not academic: with `Acme` stored (key `acme`), a writer that supplies no key
 * and reaches this module — the in-process `packages/wiki/src/dimensions/kg/index.ts` path did, before
 * it was given one — would derive `acme` for `<NBSP>Acme<NBSP>` and be refused by
 * `duplicate key value violates unique constraint "unique_identity_per_stack"`, where the trigger
 * path inserted a second, distinct row. `findExistingEntity`'s `lower(name)` predicate does not
 * rescue it: `lower` does not strip spaces, so the lookup misses and the insert is what fails.
 *
 * The fix is in `key.ts`: the bare key trims ASCII spaces from both ends and nothing else. This file
 * is what keeps that true, and it keeps it by asking POSTGRES, not by restating the rule a second
 * time in TypeScript.
 *
 * ## What the parity claim COVERS, and what it does not
 *
 * The corpus below is the equality corpus: every member must derive, byte for byte, what
 * `select lower(btrim(n))` returns. It exercises the whole trim rule (leading spaces, trailing
 * spaces, both, none, empty, and the whitespace `btrim` REFUSES to strip) and internal runs that must
 * be PRESERVED rather than collapsed.
 *
 * It deliberately does NOT cover Unicode CASING at all, because the two sides implement it with two
 * different functions: PostgreSQL's `lower()` is collation-bound and one-to-one, while JavaScript's
 * `toLowerCase()` applies the Unicode SpecialCasing mappings. What is excluded is therefore the CLASS,
 * not one unlucky example, and two members of it have been MEASURED on this suite's database
 * (`datcollate = en_US.utf8`):
 *
 * - Greek final sigma — `lower('οΣ')` is `cebfcf83` (`ο` + U+03C3) while `'οΣ'.toLowerCase()` is
 *   `cebfcf82` (`ο` + U+03C2, the final form), one code point each, different values;
 * - U+0130 (`İ`) — `lower('İstanbul')` is `697374616e62756c` (`istanbul`) while
 *   `'İstanbul'.toLowerCase()` is `69cc877374616e62756c` (`i` + U+0307 + `stanbul`), so the two
 *   derivations differ by a combining mark and even by length.
 *
 * Neither member can be in the equality corpus, and neither is forced green: a case that cannot hold
 * would have to be weakened until it proved nothing. The U+0130 member is instead pinned by its own
 * case below, as a KNOWN disagreement, so that a future change closing the class makes this file and
 * the paragraph above fail deliberately rather than quietly false.
 *
 * Residual limitation, stated plainly as the class it is: name-only keys agree with the trigger for
 * the corpus below and for the trim rule exactly, and they can disagree for ANY name whose casing the
 * two runtimes map differently — not only the two measured members, since the class is defined by the
 * functions, not by the examples. The claim is relative to the COLLATION the database was measured
 * under (`en_US.utf8` here, the one the test suite and the dev container use): a server whose
 * `lower()` maps differently needs its own measurement, and `key.ts`'s header says so too. Closing the
 * class means deriving in SQL only — a schema decision recorded as a follow-up, not a patch here.
 *
 * ## Why the hex is what is compared
 *
 * A failed equality on invisible characters prints as two identical-looking strings, which reads as a
 * broken assertion rather than a finding. Every comparison here is over UTF-8 hex, so a padded name
 * and its trimmed twin are visibly different values in the failure output.
 */
import { describe, expect, it } from "vitest";

import { withClient } from "../../testing/per-run-database.js";
import { suiteDatabase } from "../../testing/suite-database.js";
import { deriveIdentityKey } from "./key.js";

/** This process's database, and the gate for the differential block below. */
const probe = await suiteDatabase("The identity-key parity check needs a Postgres database.");

/** UTF-8 hex, so a failure shows the invisible characters instead of two equal-looking strings. */
function hex(value: string): string {
  return Buffer.from(value, "utf8").toString("hex");
}

/**
 * The equality corpus: every member must derive exactly what `lower(btrim(name))` returns.
 *
 * The trailing comment records the half of the rule each member is here to exercise, because a
 * corpus nobody can read is a corpus nobody maintains.
 */
const CORPUS: readonly { readonly name: string; readonly because: string }[] = [
  { name: "Billing Service", because: "the ordinary case: case folded, nothing else touched" },
  { name: "  Billing Service  ", because: "spaces on both ends, which btrim strips" },
  { name: "   ", because: "only spaces: both sides derive the empty key" },
  { name: "", because: "the empty name, where no trim is possible" },
  { name: "  Acme", because: "leading spaces only" },
  { name: "Acme  ", because: "trailing spaces only" },
  { name: "\tAcme\t", because: "TAB, which btrim KEEPS and String.trim() used to eat" },
  { name: "\u00a0Acme\u00a0", because: "NBSP, same defect class as the TAB member" },
  { name: "\nAcme\r", because: "a newline and a carriage return, also kept by btrim" },
  { name: "Ada  Lovelace", because: "an internal double space, which must be PRESERVED" },
  { name: "Ada\tLovelace", because: "an internal tab, which must be PRESERVED" },
  { name: " O'Brien & Sons  Ltd. ", because: "punctuation between the two ends of the rule" },
  { name: "Über Straße", because: "non-ASCII letters whose lowercase mapping both sides agree on" },
];

/** One row of the differential: the two derivations, as hex, side by side. */
type ParityRow = {
  readonly name: string;
  readonly derived: string;
  readonly postgres: string;
};

/** Asks PostgreSQL for `lower(btrim(name))` over the corpus, in one round trip. */
async function postgresKeys(url: string): Promise<readonly string[]> {
  const names = CORPUS.map((member) => member.name);
  const rows = await withClient(url, (client) =>
    client<{ lower: string }[]>`select lower(btrim(n)) from unnest(${names}::text[]) as n`,
  );
  return rows.map((row) => row.lower);
}

describe("the bare key folds the whitespace btrim folds, and no other", () => {
  it("strips ASCII spaces from both ends and nothing else", () => {
    expect(deriveIdentityKey({ name: "  Acme  " })).toBe("acme");
    expect(deriveIdentityKey({ name: "\tAcme\t" })).toBe("\tacme\t");
    expect(deriveIdentityKey({ name: "\u00a0Acme\u00a0" })).toBe("\u00a0acme\u00a0");
  });

  it("keeps a padded name a DIFFERENT identity from its trimmed twin", () => {
    // This is the regression the trim fix closes: the same subject read through two derivations
    // must not compete for one `unique (stack_id, identity_key)` slot.
    expect(deriveIdentityKey({ name: "\u00a0Acme\u00a0" })).not.toBe(
      deriveIdentityKey({ name: "Acme" }),
    );
  });

  it("preserves internal whitespace runs instead of collapsing them", () => {
    expect(deriveIdentityKey({ name: "Ada  Lovelace" })).toBe("ada  lovelace");
  });
});

describe("the casing class this file does NOT claim parity for", () => {
  it("records the casing class it does NOT claim parity for, so the exception stays a decision", () => {
    // PostgreSQL's lower() is one-to-one; JavaScript applies the Unicode SpecialCasing mappings.
    // Measured on this suite's database (en_US.utf8): lower('İstanbul') is 'istanbul' (69 73 …)
    // while toLowerCase() is 'i̇stanbul' (69 cc87 …), so the two derivations disagree by one
    // combining mark. Pinned as a KNOWN disagreement: a future change that closes it (deriving in
    // SQL) must update this case deliberately instead of making the header quietly false.
    expect(Buffer.from(deriveIdentityKey({ name: "İstanbul" }), "utf8").toString("hex")).toBe(
      "69cc877374616e62756c",
    );
    expect(deriveIdentityKey({ name: "İstanbul" })).not.toBe("istanbul");
  });
});

describe.skipIf(probe.skipReason !== false)("the bare key IS the database's lower(btrim(name))", () => {
  it("derives, byte for byte, what Postgres derives for every corpus member", async () => {
    const keys = await postgresKeys(probe.url);

    // Collected rather than asserted one by one, so a failure lists EVERY disagreement at once and
    // in hex, which is the only way a padded name and its trimmed twin are distinguishable.
    const disagreements: ParityRow[] = CORPUS.map((member, position) => ({
      name: member.name,
      derived: hex(deriveIdentityKey({ name: member.name })),
      postgres: hex(keys[position] ?? ""),
    })).filter((row) => row.derived !== row.postgres);

    expect(disagreements).toEqual([]);
  });

  it("covers the whole trim rule, so the parity above is not a one-member coincidence", async () => {
    const keys = await postgresKeys(probe.url);
    const derivedForKey: Record<string, string> = Object.fromEntries(
      CORPUS.map((member, position) => [member.name, keys[position] ?? ""]),
    );

    // Stated as data: the members that must differ from `acme`, and the ones that must equal it.
    // A corpus that silently lost its TAB or NBSP member would keep the equality case green.
    expect(derivedForKey["\tAcme\t"]).toBe("\tacme\t");
    expect(derivedForKey["\u00a0Acme\u00a0"]).toBe("\u00a0acme\u00a0");
    expect(derivedForKey["  Acme"]).toBe("acme");
    expect(derivedForKey["Ada  Lovelace"]).toBe("ada  lovelace");
  });
});
