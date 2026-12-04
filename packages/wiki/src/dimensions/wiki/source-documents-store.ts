/**
 * @file src/dimensions/wiki/source-documents-store.ts
 * @description Row-backed replacement for `sources/` — the wiki's raw document corpus.
 *
 * ## What this replaces
 *
 * `saveSource` wrote markdown into `sources/<slug>.md` and returned the path. The
 * directory carried two jobs at once: the bytes, and the answer to "what work has
 * not been compiled yet", which `compiler/hasher.ts` derived by listing it. The
 * second is why the first could not move; with discovery from rows, the directory
 * has nothing left to do.
 *
 * ## The guarantees `saveSource` carried, kept one for one
 *
 * That function was not a plain file write, and losing any of these silently would
 * be worse than keeping the directory:
 *
 *  - **Identity, not title, is the key.** Re-ingesting the same source under a new
 *    title updates the same document. Here that is the primary key
 *    `(stack_id, source_identity)`.
 *  - **The empty-slug guard.** A title of pure punctuation cannot produce a
 *    filename, and a silently empty one would land at `sources/.md`. The guard is
 *    preserved because `filename` is stored and later read back by the compiler.
 *  - **Collision disambiguation.** Two distinct sources that slugify identically
 *    must not overwrite each other. Uniqueness of `source_identity` gives this for
 *    free: two identities are two rows, whatever their slugs.
 *  - **`unchanged` is a real answer.** Re-ingesting identical bytes (ignoring the
 *    volatile `ingestedAt`) must report `unchanged` and write nothing, because the
 *    coordinator treats that as a no-op dimension. The one exception is a row whose
 *    retraction mark is still set: that is an UPDATE, because the source is coming back.
 *
 *  - **A retraction is a mark, not a delete** ({@link markSourceRetracted}). It keeps the
 *    row so "already removed" and "never ingested" stay distinguishable, and it hides
 *    the row from the listing the compile's change detector reads, which is what applies
 *    the deletion.
 *
 * ## What is deliberately NOT carried
 *
 * Symlink and confinement checks. Those exist because a path could point outside
 * the project; a row has no path to escape, so the property holds by construction
 * rather than by refusal.
 */
import { sql } from "drizzle-orm";
import type { DatabaseHandle } from "@repo/foundation";
import { createHash } from "node:crypto";
import { captureSourceBlocks } from "../../utils/fenced-blocks-store.js";
import { parseFrontmatterStatus, slugify } from "../../utils/markdown.js";
import { stableContent } from "../../utils/source-writer.js";
import { bindStack } from "../../utils/embeddings-tenant.js";
import type { ChangeDetectionSource, SourceContentSource } from "../../compiler/hasher.js";
import type { RuleCorpus } from "../../compiler/rule-extractor.js";

/** Outcome of writing one document, matching the file writer's vocabulary. */
export type SourceWriteStatus = "created" | "updated" | "unchanged";

/** A document as the compiler reads it back. */
export interface StoredSourceDocument {
  readonly sourceIdentity: string;
  readonly title: string;
  readonly filename: string;
  readonly content: string;
  readonly contentHash: string;
  readonly sizeBytes: number;
}

/**
 * Whether a Stack currently holds a given source, as the retraction path asks it.
 *
 * Three answers because there are three facts, and collapsing any two of them lies to
 * whoever asked: `ingested` means the source is live, `retracted` means this Stack HAS
 * held it and has since retired it, and `absent` means it never held it at all. A
 * caller that only knew "present or not" could not tell a second removal of the same
 * source from a removal of something that never arrived, and one of those must not be
 * an error.
 */
export type SourceRetractionState = "ingested" | "retracted" | "absent";

/** A row shape as the driver returns it. */
interface SourceDocumentRow extends Record<string, unknown> {
  source_identity: string;
  title: string;
  filename: string;
  content: string;
  content_hash: string;
  size_bytes: number;
}

/**
 * Run `work` on the caller's transaction when one is given, or in a new one.
 *
 * The distinction matters for atomicity and cannot be left to the caller: a nested
 * `db.transaction` takes a different pooled connection, so its writes commit on
 * their own and a later failure in the sibling dimension leaves this one visible.
 *
 * @param db - Pooled handle, used only to open a scope when none was supplied.
 * @param callerTx - Ambient transaction from the coordinator, when there is one.
 * @param work - Statements to run inside the chosen scope.
 * @returns Whatever `work` produced.
 */
async function runInScope<T>(
  db: DatabaseHandle,
  callerTx: DatabaseHandle | undefined,
  work: (tx: DatabaseHandle) => Promise<T>,
): Promise<T> {
  if (callerTx !== undefined) return work(callerTx);
  return db.transaction(async (tx) => work(tx as unknown as DatabaseHandle));
}

/**
 * Hash a document for change detection.
 *
 * SHA-256 over the exact bytes, because that is what `detectChanges` compares to
 * decide whether a document needs recompiling. Any normalization here would make a
 * changed document look unchanged, which is the one failure incremental
 * compilation cannot recover from: the stale page would survive forever.
 *
 * @param content - The document text.
 * @returns Lowercase hex digest.
 */
export function hashSourceContent(content: string): string {
  return createHash("sha256").update(content, "utf-8").digest("hex");
}

/**
 * Strip fields that must not count as a change.
 *
 * `saveSource` did the same before comparing: `ingestedAt` moves on every ingest,
 * so including it would report every re-ingest as an update and make the
 * coordinator think the dimension did work it did not do.
 *
 * @param document - Full markdown including frontmatter.
 * @returns The document with volatile frontmatter fields removed.
 */
export function stableSourceContent(document: string): string {
  return stableContent(document);
}

/**
 * Derive the filename a document is stored under.
 *
 * Preserved from the file writer for two reasons: existing compiler state keys
 * documents by filename, and the empty-slug guard is a real correctness rule rather
 * than a formatting preference — a title of pure punctuation has no filename to
 * derive.
 *
 * @param title - Human-readable title.
 * @returns A slug safe to store.
 * @throws When the title yields no slug at all.
 */
export function sourceFilename(title: string): string {
  const slug = slugify(title);
  if (!slug) {
    throw new Error(
      `Could not derive a filename from title "${title}". ` +
        "The title contains no letter or number characters. " +
        "Rename the source file to one with at least one letter or digit.",
    );
  }
  return `${slug}.md`;
}

/**
 * A filename no OTHER document in this Stack already holds.
 *
 * `saveSource` disambiguated basename collisions with a stable hash suffix (#36),
 * and a row store needs the same guarantee: `alpha` and `Alpha!` both slugify to
 * `alpha.md`, and citations address a source by filename. Without the suffix two
 * documents would share a name and every citation naming it would be ambiguous --
 * the file writer's suffix was the only thing preventing that, and rows have no
 * directory to fall back on.
 *
 * A document keeping its OWN filename is not a collision, so the lookup excludes it
 * by identity: otherwise re-ingesting under an unchanged title would suffix its own
 * name on every run.
 *
 * @param tx - Transaction handle.
 * @param stackId - Stack that owns the document.
 * @param candidate - Filename derived from the title.
 * @param sourceIdentity - Identity of the document being written.
 * @returns The candidate, or a hash-suffixed variant already free.
 */
async function uniqueFilename(
  tx: DatabaseHandle,
  stackId: string,
  candidate: string,
  sourceIdentity: string,
): Promise<string> {
  const taken = await tx.execute<{ one: number }>(
    sql`select 1 as one from wiki.source_documents
        where stack_id = ${stackId} and filename = ${candidate}
          and source_identity <> ${sourceIdentity}
        limit 1`,
  );
  if (taken.length === 0) return candidate;
  const stem = candidate.replace(/\.md$/, "");
  return `${stem}-${createHash("sha256").update(sourceIdentity).digest("hex").slice(0, 8)}.md`;
}

/**
 * What the stored row says before a write decides whether there is any work to do.
 *
 * Three answers in one value because the write needs them TOGETHER: a row that is still
 * marked retracted must be written even when its bytes are identical, and a row nobody has
 * ever captured must be captured even when nothing else changes -- so neither the mark nor
 * the capture marker can be judged against a hash read at a different instant.
 */
interface StoredSourceState {
  /** Stored content hash, or undefined when this Stack holds no row for the source. */
  readonly priorHash: string | undefined;
  /** True when the row still carries its retraction mark, which makes any write an update. */
  readonly retracted: boolean;
  /**
   * True when no capture has ever measured this row -- `fenced_blocks_captured_at` is null.
   *
   * This is the only state that licenses a capture on the otherwise no-op path: a stamp with
   * zero block rows is a MEASURED zero and must be left alone, while a null marker means
   * "nobody looked" (see `docs/fenced-blocks.md:372-376`).
   */
  readonly capturePending: boolean;
}

/**
 * Read one source's stored hash, retraction mark and capture marker, on the caller's transaction.
 *
 * The three columns are read in ONE statement on purpose: they answer one question -- what may
 * this write skip -- and a value read at a different instant could describe a row that no longer
 * exists. The caller is responsible for the tenant binding; this helper issues statements on the
 * transaction it is handed for the reason {@link bindStack} documents.
 *
 * @param tx - Stack-bound transaction.
 * @param stackId - Stack that owns the source.
 * @param source - Source identity the ingest used.
 * @returns The stored hash, whether the row is retracted, and whether capture ever measured it.
 */
async function readStoredSourceState(
  tx: DatabaseHandle,
  stackId: string,
  source: string,
): Promise<StoredSourceState> {
  const rows = await tx.execute<{ content_hash: string; live: boolean; capture_pending: boolean }>(
    sql`select content_hash, retracted_at is null as live,
               fenced_blocks_captured_at is null as capture_pending
        from wiki.source_documents
        where stack_id = ${stackId} and source_identity = ${source}`,
  );
  const row = rows[0];
  return {
    priorHash: row?.content_hash,
    retracted: row?.live === false,
    capturePending: row?.capture_pending === true,
  };
}

/**
 * Answer the identical-bytes path: measure a source nobody has captured, then report the no-op.
 *
 * The marker is the entire condition, and it is a semantic one rather than an optimization: a
 * stamped row whose block count is zero is a MEASURED zero and must be left exactly as it is,
 * while a null marker means nobody has read these bytes for fences yet (`docs/fenced-blocks.md`
 * states the contract). That is what makes the otherwise no-op path the one place a source
 * ingested before capture shipped can still be measured.
 *
 * Capture only reads the body it is given: it writes no source text, so the caller's `content`,
 * `content_hash` and `changed_at` stay untouched, and it stamps the marker on the caller's
 * transaction -- so the marker can never claim a capture that did not commit. The status stays
 * `unchanged`, which is what the coordinator's no-op and its journal suppression read.
 *
 * @param tx - Bound transaction that already decided this write is a no-op.
 * @param stackId - Stack that owns the source.
 * @param write - Filename to report, source identity the blocks hang off, and the stripped body.
 * @param stored - The state read in the SAME transaction, whose marker decides the capture.
 * @returns The filename and the `unchanged` status the caller reports.
 */
async function reportUnchanged(
  tx: DatabaseHandle,
  stackId: string,
  write: { filename: string; source: string; body: string },
  stored: StoredSourceState,
): Promise<{ filename: string; writeStatus: "unchanged" }> {
  if (stored.capturePending) await captureSourceBlocks(tx, stackId, write.source, write.body);
  return { filename: write.filename, writeStatus: "unchanged" };
}

/**
 * Write one wiki document, creating or updating by source identity.
 *
 * Runs inside a transaction so the "did it change" read and the write cannot be
 * interleaved by a concurrent ingest of the same identity.
 *
 * ## Joining the coordinator's transaction
 *
 * When `callerTx` is supplied, the work runs on it instead of opening a nested
 * `db.transaction`. A nested call would take a DIFFERENT pooled connection, so its
 * writes would commit separately from the graph's -- which is precisely the half
 * state atomic ingest removes. The tenant is still bound here, for the reason
 * {@link bindStack} documents.
 *
 * @param db - The database handle.
 * @param stackId - Stack that owns this document.
 * @param document - Title, full markdown (frontmatter + body), and source identity.
 * @param callerTx - Ambient transaction to join, when the coordinator owns one.
 * @returns The stored filename and whether anything changed.
 */
export async function saveSourceDocument(
  db: DatabaseHandle,
  stackId: string,
  document: { title: string; document: string; source: string },
  callerTx?: DatabaseHandle,
): Promise<{ filename: string; writeStatus: SourceWriteStatus }> {
  const baseFilename = sourceFilename(document.title);
  const contentHash = hashSourceContent(stableSourceContent(document.document));
  const sizeBytes = Buffer.byteLength(document.document, "utf-8");
  // Parsed ONCE, because both branches below capture from it: the update path always, and the
  // unchanged path whenever the row has never been measured. A second parse would be a second
  // chance for the two to disagree about the same bytes.
  const body = parseFrontmatterStatus(document.document).body;

  return runInScope(db, callerTx, async (tx) => {
    await bindStack(tx, stackId);
    const stored = await readStoredSourceState(tx, stackId, document.source);
    const filename = await uniqueFilename(tx, stackId, baseFilename, document.source);

    // Identical bytes: report it and write nothing, so the coordinator sees a
    // no-op rather than work that did not happen. `changed_at` therefore only
    // moves when the content really changed, which is what lets `detectChanges`
    // trust it as the needs-recompiling signal. A row still carrying its retraction
    // mark is the exception: it is not a no-op, the source is coming back.
    //
    // The ONE exception inside the branch is a row no capture has ever measured -- see
    // {@link reportUnchanged}: without it a source that predates capture keeps zero block
    // rows forever while `search_pages` answers `blocks: []` with every discard bucket at
    // zero, because "identical bytes" says nothing about whether anyone ever looked.
    if (stored.priorHash === contentHash && !stored.retracted) {
      return await reportUnchanged(tx, stackId, { filename, source: document.source, body }, stored);
    }

    await tx.execute(sql`
      insert into wiki.source_documents
        (stack_id, source_identity, title, filename, content, content_hash, size_bytes, changed_at)
      values (${stackId}, ${document.source}, ${document.title}, ${filename},
              ${document.document}, ${contentHash}, ${sizeBytes}, now())
      on conflict (stack_id, source_identity) do update set
        title = excluded.title,
        filename = excluded.filename,
        content = excluded.content,
        content_hash = excluded.content_hash,
        size_bytes = excluded.size_bytes,
        changed_at = now(),
        -- Re-ingesting a source makes it a source again. Without this a Stack could
        -- retract a document and never get it back: the row would keep the retraction
        -- mark, the compile's detector would keep treating it as deleted, and every
        -- later ingest of the same origin would report a write that nothing compiles.
        retracted_at = null
    `);

    // Capture the fenced blocks the body states, on the SAME transaction that wrote the
    // row above: the block rows hang off `(stack_id, source_identity)`, so a capture
    // outside this transaction could outlive a rolled-back ingest or be lost by a commit
    // that never saw it. Capture only READS the markdown just stored -- it writes no text
    // back and returns nothing, which is what keeps phase 1 invisible to its readers.
    await captureSourceBlocks(tx, stackId, document.source, body);

    return { filename, writeStatus: stored.priorHash === undefined ? ("created" as const) : ("updated" as const) };
  });
}

/**
 * Mark one source as retracted from a Stack, and report how many rows that changed.
 *
 * ## What the mark means
 *
 * A retracted source is still a row this Stack holds, and is no longer one of its
 * sources. That distinction is the whole reason the mark exists instead of a delete: the
 * compile's change detector lists this table, so an identity the listing no longer
 * returns counts as a DELETED source, and the existing reconcile path orphans the pages
 * that source alone owned and retires the graph rows it alone supported. Nothing else in
 * the system has to learn a second notion of "gone" (S2).
 *
 * ## Why the update is conditional and the count is returned
 *
 * `retracted_at is null` makes the statement idempotent: retracting an already retracted
 * source changes no row, so a caller can tell a first removal from a second one without a
 * read-then-write race, and the timestamp keeps recording the FIRST retraction instead of
 * being rewritten by every later click. The count is therefore 0 or 1 --
 * `(stack_id, source_identity)` is this table's primary key -- and `0` is also the answer
 * for a source the Stack never held, which the caller tells apart by asking
 * {@link sourceRetractionState} rather than by guessing from the count.
 *
 * ## Why it runs where it does
 *
 * Same rule as every other write in this module: `bindStack` sets a transaction-LOCAL
 * GUC and the table carries forced row-level security, so the binding and the statement
 * must share one transaction -- {@link runInScope} is the module's helper for that. A
 * fresh connection would be an unbound one and would update nothing under a policied
 * role.
 *
 * @param db - The database handle.
 * @param stackId - Stack that owns the source.
 * @param source - Source identity the ingest used, which is this table's key.
 * @returns `1` when this call retracted a live source, `0` otherwise.
 */
export async function markSourceRetracted(
  db: DatabaseHandle,
  stackId: string,
  source: string,
): Promise<number> {
  return runInScope(db, undefined, async (tx) => {
    await bindStack(tx, stackId);
    const rows = await tx.execute<{ source_identity: string }>(
      sql`update wiki.source_documents
          set retracted_at = now()
          where stack_id = ${stackId} and source_identity = ${source}
            and retracted_at is null
          returning source_identity`,
    );
    return rows.length;
  });
}

/**
 * Answer what a Stack currently holds for one source: live, retracted, or never had.
 *
 * Three answers rather than a boolean, because a removal request has three outcomes and
 * two of them must NOT fail: removing a source twice is a "nothing more to do" answer,
 * while removing a source that was never ingested is a refusal (S4). After the removal
 * compiles, the per-source traces are gone -- `stack_documents` cascades its chunks,
 * `entity_source_documents`, `kg_evidence` -- so this row's presence and its
 * `retracted_at` are the only evidence that can still tell those two apart.
 *
 * Reads the row's existence and its marker in ONE statement, so the answer never comes
 * from a snapshot stitched out of two: a concurrent re-ingest clears `retracted_at`, and
 * two statements could otherwise report "a row exists" and "retracted" from different
 * instants.
 *
 * The binding rule of {@link markSourceRetracted} applies unchanged -- forced row-level
 * security, transaction-local GUC, so the read runs on a bound transaction.
 *
 * @param db - The database handle.
 * @param stackId - Stack to ask about.
 * @param source - Source identity the ingest used.
 * @returns `ingested` for a live row, `retracted` for a marked one, `absent` for none.
 */
export async function sourceRetractionState(
  db: DatabaseHandle,
  stackId: string,
  source: string,
): Promise<SourceRetractionState> {
  const rows = await runInScope(db, undefined, async (tx) => {
    await bindStack(tx, stackId);
    return tx.execute<{ live: boolean }>(
      sql`select retracted_at is null as live from wiki.source_documents
          where stack_id = ${stackId} and source_identity = ${source}`,
    );
  });
  const row = rows[0];
  if (row === undefined) return "absent";
  return row.live ? "ingested" : "retracted";
}

/**
 * Read one document by its identity.
 *
 * Returns `undefined` rather than throwing when the row is absent: compile asks for
 * content by a key it just discovered, and a document deleted between detection and
 * extraction is a race the caller can report as a finding, not a crash.
 *
 * @param db - The database handle.
 * @param stackId - Stack the document belongs to.
 * @param sourceIdentity - Unique identity of the document.
 * @returns The document, or undefined when the Stack no longer holds it.
 */
async function readSourceDocument(
  db: DatabaseHandle,
  stackId: string,
  sourceIdentity: string,
): Promise<StoredSourceDocument | undefined> {
  // The binding must be issued INSIDE the transaction that reads. `bindStack` sets
  // a transaction-LOCAL GUC, so calling it on the pooled handle applies to a
  // different implicit transaction and is discarded -- measured: the GUC reads
  // back empty on the next statement even with a pool of one connection. Under a
  // policied role that turns this read into a silent zero-row answer.
  const rows = await runInScope(db, undefined, async (tx) => {
    await bindStack(tx, stackId);
    return tx.execute<SourceDocumentRow>(
      sql`select source_identity, title, filename, content, content_hash, size_bytes
          from wiki.source_documents
          where stack_id = ${stackId} and source_identity = ${sourceIdentity}`,
    );
  });
  const row = rows[0];
  if (row === undefined) return undefined;
  return {
    sourceIdentity: row.source_identity,
    title: row.title,
    filename: row.filename,
    content: row.content,
    contentHash: row.content_hash,
    sizeBytes: row.size_bytes,
  };
}

/**
 * Read every live document in a Stack, ordered so a compile is reproducible.
 *
 * This is the replacement for `readdir` over `sources/`: same set, same order, but the
 * answer comes from rows.
 *
 * ## Why a retracted row is not listed
 *
 * This listing IS the compile's change detector (`sourceDocumentsChangeSource`), and
 * that detector treats an identity missing from the list as a DELETED source. So
 * excluding a retracted row is not a display preference -- it is the entire mechanism
 * by which a retraction is applied: the identity disappears from this answer, the
 * compiler reconciles, orphans the pages the source alone owned and retires the graph
 * rows it alone supported. A retracted source listed here would compile as a live
 * source forever and the removal would do nothing at all.
 *
 * @param db - The database handle.
 * @param stackId - Stack whose corpus to read.
 * @returns Live documents ordered by filename.
 */
export async function listSourceDocuments(db: DatabaseHandle, stackId: string): Promise<StoredSourceDocument[]> {
  // Both the binding and an explicit predicate: under a superuser owner the policy
  // is inert, so a query relying on it alone would return every Stack's corpus.
  // The binding must run inside the transaction; see {@link readSourceDocument}.
  const rows = await readOnBoundStack(db, stackId, async (tx) =>
    tx.execute<SourceDocumentRow>(
      sql`select source_identity, title, filename, content, content_hash, size_bytes
          from wiki.source_documents
          where stack_id = ${stackId} and retracted_at is null
          order by filename asc`,
    ),
  );
  return rows.map((row) => ({
    sourceIdentity: row.source_identity,
    title: row.title,
    filename: row.filename,
    content: row.content,
    contentHash: row.content_hash,
    sizeBytes: row.size_bytes,
  }));
}

/**
 * Run one statement against this Stack's rows on a transaction the tenant is BOUND in.
 *
 * ONE home for the pair every read of this table needs. `bindStack` sets a transaction-LOCAL GUC and
 * the table carries forced row-level security, so the binding and the statement must share one
 * transaction -- issued on the pooled handle instead, the GUC is discarded and a policied role reads
 * zero rows. That pair was copied into every read here, and a copy is only as reliable as the next
 * person who remembers it; the two reads this module exposes now differ only in their statement.
 *
 * @param db - The database handle.
 * @param stackId - Stack to bind for the duration of one transaction.
 * @param statement - The read to run on the bound transaction.
 * @returns Whatever the statement returned.
 */
async function readOnBoundStack<T>(
  db: DatabaseHandle,
  stackId: string,
  statement: (tx: DatabaseHandle) => Promise<T>,
): Promise<T> {
  return await runInScope(db, undefined, async (tx) => {
    await bindStack(tx, stackId);
    return await statement(tx);
  });
}

/**
 * One stored source ROW, reduced to the two answers a reader can act on.
 *
 * `live` is a row whose retraction mark is unset, `retracted` is one that carries it. There is
 * deliberately no third value: a source this Stack never held has no row at all, so the third fact
 * is expressed by the identity's ABSENCE from the listing rather than by a value invented here.
 */
export type StoredSourceRetractionState = "live" | "retracted";

/** A stored row's identity with its {@link StoredSourceRetractionState}. */
export interface StoredSourceRetractionEntry {
  readonly identity: string;
  readonly state: StoredSourceRetractionState;
}

/**
 * Read EVERY stored source row this Stack holds, retracted ones included, with its state.
 *
 * ## Why this is a second read and not a widened `listSourceDocuments`
 *
 * {@link listSourceDocuments} IS the compile's change detector (`sourceDocumentsChangeSource`), and
 * that detector treats an identity missing from its answer as a DELETED source: the reconcile path
 * then orphans the pages the source alone owned and retires the graph rows it alone supported. That
 * absence is the entire mechanism by which a retraction is applied, so a retracted row listed there
 * would compile as a live source forever and the removal would do nothing at all.
 *
 * The state a reader needs is therefore a DIFFERENT question over the same table, answered beside
 * the filtered listing instead of inside it: which rows does this Stack hold, and which of them is
 * marked. The filter stays exactly where it is.
 *
 * ## Why the order is the caller's
 *
 * The statement imposes none. Ordering this payload is a property of the read surface that publishes
 * it (`status/collect.ts` sorts by code unit, because a `localeCompare` order would depend on the
 * host's collation), and a second ordering rule here would be a second answer to one question.
 *
 * The binding rule of every read in this module applies unchanged -- forced row-level security, a
 * transaction-local GUC, so the read runs on a bound transaction (see {@link readSourceDocument}).
 *
 * @param db - The database handle.
 * @param stackId - Stack whose rows to read.
 * @returns One entry per stored row, live and retracted alike.
 */
export async function listSourceDocumentStates(
  db: DatabaseHandle,
  stackId: string,
): Promise<StoredSourceRetractionEntry[]> {
  // `retracted_at is not null` rather than a nullable column: the question is the boolean, and
  // reading the instant would make every caller decide what a timestamp means.
  const rows = await readOnBoundStack(db, stackId, async (tx) =>
    tx.execute<{ source_identity: string; retracted: boolean }>(
      sql`select source_identity, retracted_at is not null as retracted
          from wiki.source_documents
          where stack_id = ${stackId}`,
    ),
  );
  return rows.map((row): StoredSourceRetractionEntry => ({
    identity: row.source_identity,
    state: row.retracted ? "retracted" : "live",
  }));
}

/**
 * Adapt the document table to the compiler's change-detection seam.
 *
 * Returns the identity and the stored hash together, because handing back only
 * identities would force the compiler to re-read every document to hash it -- which
 * is the `readdir` cost this migration exists to remove.
 *
 * @param db - The database handle.
 * @param stackId - Stack whose corpus to scan.
 * @returns A source the compiler can diff against its previous state.
 */
export function sourceDocumentsChangeSource(
  db: DatabaseHandle,
  stackId: string,
): ChangeDetectionSource {
  return {
    list: async () => {
      const documents = await listSourceDocuments(db, stackId);
      return documents.map((doc) => ({
        sourceIdentity: doc.sourceIdentity,
        contentHash: doc.contentHash,
      }));
    },
  };
}

/**
 * Adapt the document table to the compiler's content-read seam.
 *
 * Separate from {@link sourceDocumentsChangeSource} because the two questions are
 * asked at different times and only the second is expensive: change detection needs
 * every hash on every run, while content is read only for the documents that
 * actually get extracted.
 *
 * @param db - The database handle.
 * @param stackId - Stack whose corpus to read.
 * @returns A reader the compiler can use instead of `readFile`.
 */
export function sourceDocumentsContentSource(
  db: DatabaseHandle,
  stackId: string,
): SourceContentSource {
  return {
    read: async (sourceIdentity: string) => {
      const document = await readSourceDocument(db, stackId, sourceIdentity);
      return document === undefined
        ? undefined
        : { content: document.content, hash: document.contentHash };
    },
  };
}

/**
 * Build the corpus a rule extraction needs, or undefined when no Stack is configured.
 *
 * Bundles detection and content together because the two must agree: a run that
 * listed documents from one place and read them from another would ask for keys the
 * reader never had.
 *
 * @param db - The database handle.
 * @param stackId - Stack whose corpus to extract from.
 * @returns The paired corpus source.
 */
export function sourceDocumentsRuleCorpus(db: DatabaseHandle, stackId: string): RuleCorpus {
  return {
    detection: sourceDocumentsChangeSource(db, stackId),
    content: sourceDocumentsContentSource(db, stackId),
  };
}
