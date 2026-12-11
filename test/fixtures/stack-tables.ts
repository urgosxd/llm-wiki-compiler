/**
 * @file The per-case state a row-backed topology suite owns: one Stack emptied, one scratch root removed.
 *
 * Every such case needs this and several of them have to state it identically: a case that inherited
 * another case's log would compare a projection it did not build, and exact counts would then depend
 * on the order the cases ran in. Children come first in the list — a page link, a node or a member
 * row outlives what it references otherwise.
 */
import { rm } from "node:fs/promises";

import { sql } from "drizzle-orm";
import { vi } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";

/** The tables a Stack owns, ordered so a child never outlives the row it points at. */
const STACK_TABLES = [
  "public.graph_events", "wiki.page_nodes", "wiki.page_links", "wiki.category_members", "wiki.categories",
  "wiki.curated_links", "wiki.pages", "wiki.fenced_block_chunks", "wiki.fenced_blocks",
  "wiki.removed_fenced_blocks", "wiki.source_compile_state", "wiki.source_documents",
  "wiki.compile_config",
];

/**
 * Delete every row one Stack owns.
 *
 * @param db - The handle that owns the Stack; row-level security is bypassed by it, deliberately.
 * @param stackId - The Stack to empty.
 */
export async function clearStackTables(db: DatabaseHandle, stackId: string): Promise<void> {
  for (const table of STACK_TABLES) await db.execute(sql.raw(`delete from ${table} where stack_id = '${stackId}'`));
}

/**
 * Undo one case's stubbing and remove the scratch root it ran against.
 *
 * The root is OUTSIDE the worktree by construction (`mkdtemp` in the system temp directory), so a
 * failing case leaves nothing behind in the repository — and a passing one leaves nothing anywhere.
 *
 * @param root - The scratch root the case created.
 */
export async function teardownCase(root: string): Promise<void> {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
}
