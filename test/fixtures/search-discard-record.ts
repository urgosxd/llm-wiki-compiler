/**
 * @file test/fixtures/search-discard-record.ts
 * @description The discard record a search that discarded nothing must carry, in one place.
 *
 * ## Why this is a fixture and not three literals
 *
 * Every search surface -- `pickSearchRefs`, the MCP tool and the SDK facade -- pins the SAME
 * record, and each pin is deliberately whole-object: a sparse map, an omitted store or a summed
 * total is exactly what the record exists to make impossible, so a relaxed pin would stop
 * protecting the shape. Three copies of that literal means three places to update when a store or
 * a reason is added, and the one that is forgotten keeps asserting a shape nobody produces.
 *
 * ## What it pins
 *
 * Three stores (`page_body`, `search_index`, `block_chunks`) and four reasons (`unknown_key`,
 * `source_retracted`, `stale_entry`, `vector_missing`), every one at zero. `block_chunks` is the
 * fenced-block index and `vector_missing` is the reason a servable block chunk still awaiting its
 * vector is counted under -- both ADDED to the record, not a restructuring of it.
 */
export const NOTHING_DISCARDED = {
  page_body: { unknown_key: 0, source_retracted: 0, stale_entry: 0, vector_missing: 0 },
  search_index: { unknown_key: 0, source_retracted: 0, stale_entry: 0, vector_missing: 0 },
  block_chunks: { unknown_key: 0, source_retracted: 0, stale_entry: 0, vector_missing: 0 },
} as const;
