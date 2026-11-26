/**
 * @file packages/llmwiki-kg/ts/src/routes/quarantine-seams.ts
 * @description The two provider seams `quarantine-filter.test.ts` replaces, as plain factories.
 *
 * ## Why they are a module of their own, with no imports
 *
 * A `vi.mock` factory is hoisted above the test file's imports, so it cannot close over a helper the
 * file imported: by the time the factory would run, that binding is not initialized yet (measured —
 * `ReferenceError: Cannot access '__vi_import_1__' before initialization`). Reaching this module
 * through `await import(...)` inside the factory is what defers the read, and the module therefore
 * holds no imports of its own: the mocked module is being resolved while the factory runs, so a
 * helper that pulled in the app would close that cycle.
 *
 * ## Why the two exports are ignored by the dead-code analyzer
 *
 * They ARE used — `quarantine-filter.test.ts` reaches them through `await import(...)` inside two
 * `vi.mock` factories — but a dynamic import inside a hoisted factory is not a reference the
 * analyzer can follow, so it reports both as unused exports. The ignore comments below state that
 * limitation at the two lines it applies to, which is narrower than dropping the extraction and
 * copying both factories back into the test file (the duplication group the analyzer reported for
 * exactly those two blocks).
 *
 * ## Why the graph is not mocked
 *
 * What `quarantine-filter.test.ts` observes is which ROWS a surface serves, so only the two calls
 * that would leave the process are replaced. The retrieved chunk is a constant and names no graph
 * row; the selection names every seeded entity, which is what makes the context answer cover the
 * whole graph rather than one branch of it.
 */

/**
 * The retrieval seam: one chunk, whatever the query, so no embedding is paid for.
 *
 * @returns The retrieval module's exports, with the query replaced by a constant.
 */
// fallow-ignore-next-line unused-export
export function retrievalSeam(): Record<string, unknown> {
  return {
    toVectorLiteral: (vector: readonly number[]): string => `[${vector.map(String).join(",")}]`,
    retrieveRelevantChunks: async () => [
      {
        id: "00000000-0000-4000-8000-000000000000",
        content: "the gateway routes traffic to the embedding model",
        document_id: "00000000-0000-4000-8000-000000000001",
        chunk_index: 0,
        similarity: 1,
      },
    ],
  };
}

/**
 * The provider seam: no embedding call and no chat call, one answer naming every seeded entity.
 *
 * The real module is re-exported beside the two stubs, so `context.ts`'s import of the budget error
 * class still resolves: a double that replaced the whole module would turn a route's error handling
 * into a `TypeError` nobody was testing.
 *
 * @param actual - The module being replaced, as `vi.mock`'s `importOriginal` returns it.
 * @returns The module's exports with the two provider calls replaced.
 */
// fallow-ignore-next-line unused-export
export function llmSeam(actual: Record<string, unknown>): Record<string, unknown> {
  return {
    ...actual,
    embedQuery: async () => new Array<number>(768).fill(0),
    complete: async () =>
      JSON.stringify({
        entity_names: ["Gateway", "Embedding Model", "Rate Limit", "Quota Policy", "Orphan"],
        reasoning: "every compiled entity",
        confidence: "HIGH",
      }),
  };
}
