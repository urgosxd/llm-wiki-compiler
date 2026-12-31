/**
 * @file test/dimensions/kg-core-mock.ts
 * @description The vendored-core exports a kg dimension's `prepare` needs, taken
 * from the REAL barrel so a suite that replaces the provider layer still
 * exercises the shipped credential, width and backend rules.
 *
 * Shared rather than restated per suite: four copies of this block would let one
 * suite silently drift to a stub of a rule another suite verifies. Every value
 * below is fake — `test-key-not-real`, an unreachable database URL — because no
 * provider or database is reached by these suites.
 *
 * Not a test file: it declares no cases and is imported by the suites that mock
 * `llmwiki-kg`.
 */

import type * as Core from "@repo/kg/core-index";

/** The barrel shape a `vi.mock("@repo/kg")` factory receives. */
type CoreModule = typeof Core;

/**
 * Barrel members `prepare` reads, forwarded from the real module.
 *
 * @param core - The real barrel, imported by the caller's mock factory.
 * @param databaseUrl - The vendored config's database URL for this suite.
 * @returns An object spreadable into the mock's return value.
 */
export function prepareCoreExports(core: CoreModule, databaseUrl: string) {
  return {
    kgConfig: {
      DATABASE_URL: databaseUrl,
      // A usable embedding credential: these suites exercise wiring, not the
      // fail-closed door `prepare` opens with first.
      EMBEDDING_PROVIDER: "openai",
      OPENAI_API_KEY: "test-key-not-real",
      GATEWAY_URL: "",
      GATEWAY_API_KEY: "",
    } as const,
    readStackOntology: core.readStackOntology,
    // The floor the reader merges into a declaration. Forwarded for the same reason as the
    // reader itself: the dimension reaches it through the BARREL, and a factory that omitted
    // it would answer `undefined` at access time instead of failing at the type level.
    withDefaultVocabulary: core.withDefaultVocabulary,
    // The reader that supplies it. Forwarded because the dimension reaches it
    // through the BARREL: a factory that omitted it would hand the dimension an
    // undefined function and fail at runtime, not at the type level.
    loadStoredOntology: core.loadStoredOntology,
    defaultOntology: core.defaultOntology,
    // The semantic assessment the dimension's `commit` reaches through the BARREL when a caller
    // injects no port of its own. Forwarded for the same reason as the two above: a factory that
    // omitted it would answer `undefined` at ACCESS time, so the production default has to exist
    // even in a suite that always injects one.
    committedAssessmentAfterCommit: core.committedAssessmentAfterCommit,
    // The credential and width doors are the SHIPPED ones: a suite that replaces
    // the provider layer must not also replace the rules that refuse a
    // configuration, or it would prove its own stub.
    findEmbeddingCredentialProblem: core.findEmbeddingCredentialProblem,
    findEmbeddingModelProblem: core.findEmbeddingModelProblem,
    ConfigValidationError: core.ConfigValidationError,
    // The injected-backend seam, straight through: these suites state their
    // provider wiring explicitly instead of resolving one.
    configuresOwnEmbeddingBackend: core.configuresOwnEmbeddingBackend,
    prepareEmbeddingBackend: core.prepareEmbeddingBackend,
    withEmbeddingBackend: core.withEmbeddingBackend,
    // The same seam on the EXTRACTION side. Its canonical lookups read
    // `EXTRACTION_PROVIDER` from the config above (absent here), so these
    // wiring suites are refused by nothing: the door exists but stays open.
    configuresOwnChatBackend: core.configuresOwnChatBackend,
    findExtractionCredentialProblem: core.findExtractionCredentialProblem,
    prepareChatBackend: core.prepareChatBackend,
    withChatBackend: core.withChatBackend,
    // The CHUNKER and its section composer, forwarded REAL for a reason of their own:
    // `prepare` counts chunks with them before any provider call — the request cap and the
    // detect-only report both read that count — so a stub here would let a suite's count
    // disagree with the paid path's boundaries. Re-exporting them here repairs every factory
    // that spreads this helper at once, instead of four copies of the same line drifting apart.
    splitText: core.splitText,
    composeSectionChunks: core.composeSectionChunks,
    // The block-entity writer the `kg` dimension's compile calls (phase 3, T3). Forwarded for the same
    // reason as the two readers above: the adapter reaches it through the BARREL, so a factory that
    // omitted it would answer `undefined` at ACCESS time rather than fail at the type level.
    createBlockEntities: core.createBlockEntities,
    // The `strict` drop filter the dimension applies over the extraction it just paid for.
    // Forwarded for the same reason as the three above: the adapter reaches it through the
    // BARREL, and a stub here would prove a rule the shipped one never ran.
    admittedExtraction: core.admittedExtraction,
  };
}
