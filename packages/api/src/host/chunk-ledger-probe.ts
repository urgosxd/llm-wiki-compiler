/**
 * @file packages/api/src/host/chunk-ledger-probe.ts
 * @description The one instrument the two source-removal auth probes need: how many
 * chunk-reuse rows a Stack holds for ONE source identity.
 *
 * ## Why a probe exists instead of a public read
 *
 * The coherence cases never read a table: the claim they make is about the graph a client
 * draws, so they assert it through `GET /domain/kg/stacks/:stackId/graph`. The auth probes
 * make a different claim — "a refused removal left the skip decisions exactly where they
 * were" — and the ledger has no public read at all, by design: it is the cache that decides
 * whether extraction is paid for, not a surface any caller observes. So the only honest
 * evidence for that claim is the row count, and it is read here rather than duplicated in
 * each suite.
 *
 * ## Why the read binds its own tenant
 *
 * `wiki.kg_extracted_chunks` carries forced row-level security whose policy compares
 * `stack_id` against `app.stack_id`, and `set_config(..., true)` is TRANSACTION-local. A
 * bare pooled read would therefore answer `0` under the application role — the exact number
 * a probe asserting "nothing was deleted" must never manufacture. The count and the binding
 * share one transaction for that reason, through the repository's own `bindStack`.
 */
import { sql } from "drizzle-orm";
import { bindStack } from "../../../wiki/src/utils/embeddings-tenant.js";
import { withDatabase } from "./retraction-harness.js";

/**
 * How many chunk hashes this Stack recorded as extracted for one source.
 *
 * @param stackId - The Stack the ledger rows are scoped to.
 * @param source - Source identity, as `stack_documents.storage_path` records it.
 * @returns The ledger's row count for the pair.
 */
export async function extractedHashCount(stackId: string, source: string): Promise<number> {
  return withDatabase(async (db) =>
    db.transaction(async (tx) => {
      await bindStack(tx, stackId);
      const rows = await tx.execute<{ n: number }>(sql`
        select count(*)::int as n from wiki.kg_extracted_chunks
        where stack_id = ${stackId} and source = ${source}
      `);
      return rows[0]?.n ?? 0;
    }),
  );
}
