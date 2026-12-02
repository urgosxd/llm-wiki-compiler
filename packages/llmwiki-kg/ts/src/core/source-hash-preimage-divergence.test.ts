/**
 * @file packages/llmwiki-kg/ts/src/core/source-hash-preimage-divergence.test.ts
 * @description Pins the TWO preimages `stack_documents.source_hash` accepts, so the pair
 * cannot be "tidied" into one without a named failure.
 *
 * ## The divergence is the contract, not an oversight
 *
 * `stack_documents.source_hash` is a bare 64-hex column, and two producers write it from
 * DIFFERENT things:
 *
 * - upload — `computeSha256(file.data)` at `routes/documents/upload.ts:208`, which is
 *   `createHash("sha256").update(data).digest("hex")` over the raw uploaded bytes
 *   (`core/files/hashing.ts:22-24`);
 * - compiler ingest — `sha256(source + "\u0000" + body)` over the registration's source
 *   identity and body, inline in `registerDocumentRow`
 *   (`core/document-consolidation.ts:878-882`), reached from the wiki graph dimension at
 *   `packages/wiki/src/dimensions/kg/index.ts:564`.
 *
 * THE DIVERGENCE IS DELIBERATE — two producers feed one column and neither preimage is the
 * column's meaning. Upload counts bytes alone because `unique_hash_per_stack` keys an
 * uploaded FILE; the compiler counts `source`, a NUL terminator and `body` because a source
 * whose text CHANGED has to be a different document (soft deletes key off `source`, not off
 * the hash; see the `registerDocumentRow` docblock).
 *
 * Unifying the two preimages would silently change the identity of EVERY compiler-ingested
 * row: a re-ingest of unchanged text would stop resolving to the existing row through
 * `unique_hash_per_stack` and mint a new document id instead, orphaning the chunks,
 * contributions and evidence still attributed to the old one. That is why each preimage is
 * asserted SEPARATELY, in a case named after its producer, against a digest computed OUTSIDE
 * this file — a failure says which producer moved rather than that "the hash" changed.
 *
 * ## What these cases do NOT assert
 *
 * No fixture, seed or dump in this tree holds a stored `source_hash`, so nothing here speaks
 * about a historical row. The ingest case asserts what the real producer computes for a
 * registration THIS case supplies, read back from the row that producer writes.
 *
 * ## Why only the ingest case needs Postgres, and refuses to skip without one
 *
 * The upload preimage is an exported pure helper, so that case runs with no database. The
 * ingest preimage exists ONLY inline inside a database-writing function, so reaching it means
 * calling `registerDocumentRow` itself — never a copy of its three `.update()` calls, which
 * would keep passing after the producer moved and therefore pin nothing. The probe resolves
 * at module load, so a missing database fails this file loudly instead of leaving the ingest
 * pin as a green skip (`testing/no-database.ts`).
 */
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { createDatabase } from "../db.js";
import { FixtureStacks } from "../routes/fixture-tenant.js";
import { withClient } from "../testing/per-run-database.js";
import { suiteDatabase } from "../testing/suite-database.js";
import { registerDocumentRow } from "./document-consolidation.js";
import { computeSha256 } from "./files.js";

/** This process's database, and the gate on the one case that needs it. */
const probe = await suiteDatabase(
  "Pinning the compiler-ingest preimage needs a Postgres database: that digest lives inline inside a writer.",
);

/** Every Stack this file created, dropped before it ends. */
const stacks = new FixtureStacks();

/**
 * The source identity and the document text both producers hash in the cases below.
 *
 * The SAME text appears in both: upload hashes it alone, the compiler hashes it behind
 * `SOURCE` and a NUL terminator. One input text, two digests, and that difference is the
 * whole point of this file.
 */
const SOURCE = "https://example.test/pin-source-hash-divergence.md";
const BODY = "# Pinned\n\nThe column has two preimages.\n";

/** One Stack to write into, so no case can reach another case's rows. */
async function newStack(): Promise<string> {
  const stackId = randomUUID();
  const name = `hash-preimage-${stackId.slice(0, 8)}`;
  await withClient(probe.url, (client) =>
    createDatabase(client).execute(
      sql`insert into stacks (id, name, domain) values (${stackId}, ${name}, ${name})`,
    ),
  );
  stacks.add(stackId);
  return stackId;
}

/** Drop this file's Stacks; their documents cascade, so nothing needs deleting by pattern. */
afterAll(async () => {
  if (probe.skipReason !== false) return;
  await withClient(probe.url, (client) => stacks.deleteAll(createDatabase(client)));
});

describe("upload producer: sha256 over the raw uploaded bytes", () => {
  it("hashes the file's bytes alone, with no source identity in the preimage", () => {
    // The literal was derived with the producer OUT of the loop, so this case cannot agree
    // with a broken producer by computing the same thing twice:
    //   printf '# Pinned\n\nThe column has two preimages.\n' > body
    //   openssl dgst -sha256 body
    // and independently with `node:crypto` over the same UTF-8 bytes. Both answered with
    // the hex below, so the TARGET is an independent fact and the call is only the claim.
    expect(computeSha256(new TextEncoder().encode(BODY))).toBe(
      "b1c669bf5a04d922d0e3fb96203cdff8a14553c59ca0340a72aa94f3f524e177",
    );
  });
});

describe.skipIf(probe.skipReason !== false)(
  "compiler-ingest producer: sha256 over source + NUL + body",
  () => {
    it("hashes the source identity and the body, so one text is a different document", async () => {
      const stackId = await newStack();
      // The REAL producer, on the REAL writer. `registerDocumentRow` computes the digest
      // inline and never returns it, so the row it stores is where the value is read from.
      const stored = await withClient(probe.url, async (client) => {
        const db = createDatabase(client);
        const documentId = await registerDocumentRow(db, {
          stackId,
          source: SOURCE,
          body: BODY,
          title: "Pinned.md",
        });
        const rows = await db.execute<{ source_hash: string }>(
          sql`select source_hash from stack_documents where id = ${documentId}`,
        );
        return rows[0]?.source_hash;
      });
      // Independently derived, again outside this file, with the producer's own framing. The
      // three lines below are the whole derivation and can be pasted as they are — the two
      // values are RESTATED here instead of being cross-referenced, because BODY's leading
      // blank line is the first thing a hand-typed copy loses (and an empty $BODY + empty
      // $SOURCE still prints a plausible 64-hex answer). Run in bash:
      //   SOURCE=https://example.test/pin-source-hash-divergence.md
      //   BODY=$'# Pinned\n\nThe column has two preimages.\n'
      //   { printf '%s' "$SOURCE"; printf '\0'; printf '%s' "$BODY"; } | openssl dgst -sha256
      //   -> SHA2-256(stdin)= eb9eb7f4...dea77a9, over 50 + 1 + 40 = 91 bytes
      // It differs from the upload literal above for the SAME `BODY`, which is the divergence
      // this file exists to keep visible rather than to resolve.
      expect(stored).toBe("eb9eb7f49344b593581485a77c11c63c12c44021db8021fcfd9d764acdea77a9");
    });
  },
);
