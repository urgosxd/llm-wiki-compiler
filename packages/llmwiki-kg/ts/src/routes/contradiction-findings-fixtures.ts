/**
 * @file packages/llmwiki-kg/ts/src/routes/contradiction-findings-fixtures.ts
 * @description The one read the whole-stack compile and the Class II replacement suites share: a
 * Stack's stored contradiction findings, read through the store's own reader rather than through a
 * route's echo.
 *
 * ## Why this is its own module
 *
 * A compile suite and a replacement suite witness the SAME fact — the rows the engine stored — and
 * reading them back is `readContradictionFindings` inside a transaction with the tenant bound. The
 * binding is the fixture tenant helper's job (`withFixtureTenant`), not a second `set_config` call
 * this module would have to keep in step, so the read is one expression over two existing seams.
 *
 * Fixtures only: nothing here asserts anything, and nothing here writes a row.
 */
import { readContradictionFindings } from "../core/lint/contradiction-store.js";
import type { StoredContradictionFinding } from "../core/lint/contradiction-store.js";
import type { Database } from "../db.js";
import { withFixtureTenant } from "./fixture-tenant.js";

/**
 * The Stack's persisted contradiction findings, in the order the store holds them.
 *
 * @param db - The suite's own pool, so the read runs in the database the case seeded.
 * @param stackId - The Stack whose findings are read.
 * @returns Every finding row the Stack holds.
 */
export async function storedFindings(
  db: Database,
  stackId: string,
): Promise<readonly StoredContradictionFinding[]> {
  return await withFixtureTenant(db, { stackId }, (tx) => readContradictionFindings(tx, stackId));
}
