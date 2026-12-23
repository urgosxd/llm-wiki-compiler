/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-wiki-source.ts
 * @description The wiki-corpus bridge port: how a source replacement reaches the wiki dimension's
 * own corpus (`wiki.source_documents`) without this package importing `@repo/wiki`.
 *
 * ## Why a port and not an import
 *
 * The corpus a replacement has to keep in step is the WIKI's table, with the wiki store's own hash
 * formula and retraction mark. `kg -> wiki` is forbidden in both directions of that boundary and
 * `packages/api` is the sanctioned joiner, so this route declares what it NEEDS -- a function that
 * rewrites one corpus row on the caller's transaction and answers whether it did -- and the API
 * host injects the implementation.
 *
 * ## Why the default answers `false` instead of refusing
 *
 * The standalone KG container is provisioned from the KG-only schema (`packages/llmwiki-kg/db/
 * schema.sql`, replayed by the header of `scripts/apply-schemas.sh`), which has no wiki schema at
 * all. A deployment with no wiki corpus is therefore a real shape, not a misconfiguration: for a
 * Class I upload document its replacement route has nothing to link to, and `false` is the honest
 * answer ("not linked"), which the 200 body publishes as `wikiSource: "not_linked"` instead of a
 * 500 on every replacement. For a Class II source document the bytes live ONLY in the wiki corpus,
 * so the default probe answers `false` too and the route refuses `409 source_not_updatable` before
 * accepting bytes it could never persist — the honest answer for that deployment.
 */
import type { Database } from "../../db.js";

/**
 * Rewrites the LIVE wiki corpus row that corresponds to one replaced document.
 *
 * The predicate is the correspondence the API already publishes: `stack_id` plus
 * `source_identity = the document's storage_path`. A row that is marked retracted is NOT matched, so
 * a replacement never resurrects a source the wiki removed.
 *
 * @param tx - The replacement's own transaction; the corpus write commits or rolls back with it.
 * @param stackId - The Stack that owns the document.
 * @param sourceIdentity - The document's `storage_path`.
 * @param content - The full replacement text (not a truncated extraction).
 * @returns `true` when a live matching corpus row was rewritten, `false` when none matched.
 */
export type WikiSourceUpdate = (
  tx: Database,
  stackId: string,
  sourceIdentity: string,
  content: string,
) => Promise<boolean>;

/**
 * The read-only probe the replacement route consults before accepting a Class II source
 * replacement: whether a LIVE wiki corpus row matches this Stack and source identity.
 *
 * Additive to the update port: it writes nothing, opens no transaction of its own and is called
 * inside the route's READ transaction, so a refusal costs no provider call and no write.
 *
 * @param tx - The route's read transaction.
 * @param stackId - The Stack that owns the document.
 * @param sourceIdentity - The document's `storage_path`, which IS the corpus `source_identity`.
 * @returns `true` when a live matching corpus row exists, `false` when none does.
 */
export type WikiSourceProbe = (
  tx: Database,
  stackId: string,
  sourceIdentity: string,
) => Promise<boolean>;

/**
 * The KG-only deployment's corpus: there is no wiki schema, so no row can be linked.
 *
 * @returns `false`, always: the document lives only in the knowledge-graph corpus.
 */
export async function noWikiCorpus(): Promise<boolean> {
  return false;
}

/**
 * The default probe: there is no wiki corpus, so no live corpus row exists for any Class II source
 * document and its replacement is refused `409 source_not_updatable` instead of being accepted
 * with nowhere to persist the bytes.
 *
 * @returns `false`, always.
 */
export async function noWikiCorpusRow(): Promise<boolean> {
  return false;
}

/** What one replacement did to the wiki corpus: a live row rewritten, or nothing to link. */
export type WikiSourceOutcome = "updated" | "not_linked";
