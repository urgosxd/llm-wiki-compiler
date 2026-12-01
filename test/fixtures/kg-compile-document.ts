/**
 * @file test/fixtures/kg-compile-document.ts
 * @description The one document, chunk and extraction the compile-phase suites share, plus the
 * shipped graph dimension with its provider stage replaced.
 *
 * ## Why this is shared rather than repeated
 *
 * `kg-requirement-ingest-hold.test.ts` and `kg-compile-phase.test.ts` both drive the SHIPPED KG
 * dimension over one fixture document, replacing only `prepare` -- because that is where the provider
 * spend lives, and because a fixture of the finding's SHAPE would stop proving that the finding is the
 * one a stored violation derives. `fallow:ci` named their fixture block as a clone group, and a copy
 * that drifts is worse than a copy that repeats: each suite would keep passing against its own
 * private document while the shape the other exercises stops existing.
 *
 * ## What is deliberately NOT here
 *
 * Any finding, and any `HIGH` tier. A fixture module under `test/` cannot shadow the census that
 * counts `HIGH`-declaring rules, and these suites need real findings derived from real rows.
 */
import type { KgPostgresHarness } from "./kg-postgres.js";
import { createKgDimension } from "../../packages/wiki/src/dimensions/kg/index.js";
import type { CommittedGraphAssessor } from "../../packages/wiki/src/dimensions/kg/index.js";
import type {
  CommitScope,
  Dimension,
  DimensionInput,
  PreparedWrite,
} from "../../packages/wiki/src/dimensions/types.js";

/** One document, shaped exactly as an ingest builds it. */
export const COMPILE_INPUT: DimensionInput = {
  source: "https://example.test/compile-phase",
  title: "Compile phase",
  document: "# Compile phase\n\nThe checkout use case is described here.\n",
  body: "The checkout use case is described here.",
};

/** One use case, shaped as extraction returns it. */
export const COMPILE_USE_CASE = {
  name: "checkout",
  type: "USE_CASE",
  description: "A use case",
  confidence: 0.9,
  sourceChunkIndices: [0],
};

/** One chunk, shaped as `chunkAndEmbed` returns it. The compile never writes it as a row. */
export const COMPILE_CHUNK = {
  documentId: "label",
  stackId: "ignored-by-the-write",
  chunkIndex: 0,
  content: COMPILE_INPUT.body,
  contentHash: "b".repeat(64),
  tokenCount: 8,
  embedding: [0.1, 0.2],
  chunkerStrategy: "sentence",
};

/**
 * The extraction this run would have paid for, built by hand so no provider is called.
 *
 * This is the handle the compile phase consumes: the memory arm of D1b, unchanged from what the
 * ingest's own `prepare` produces.
 *
 * @param source - Source identity to register, defaulting to the shared document's.
 * @returns A prepared write carrying one chunk and one entity.
 */
export function compilePrepared(source: string = COMPILE_INPUT.source): PreparedWrite {
  return {
    unchanged: false,
    handle: {
      documentId: "label",
      registration: { source, body: COMPILE_INPUT.body, title: COMPILE_INPUT.title },
      chunks: [COMPILE_CHUNK],
      entities: [COMPILE_USE_CASE],
      relationships: [],
      rejected: [],
      failedChunks: 0,
      mangledChunks: 0,
      schemaViolations: 0,
      reusedChunks: 0,
      extractedChunks: 0,
      extractedHashes: [],
    },
  };
}

/**
 * What the port's after-commit thunk resolves to: the report, or `undefined` for NOT MEASURED.
 *
 * `CommittedGraphAssessor` is `(request) => thunk`, so the thunk is one `ReturnType` and the value
 * it resolves to is the second. Derived here rather than imported from the KG package, which a
 * `wiki`-side fixture may not reach (`no-restricted-imports`, "wiki must not import kg").
 */
type CommittedAssessment = ReturnType<ReturnType<CommittedGraphAssessor>>;

/**
 * The shipped graph dimension with its provider stage replaced by {@link compilePrepared}.
 *
 * @param harness - The provisioned Stack this dimension writes to.
 * @param stackName - The name the extraction prompt would have been contextualised with.
 * @param assess - The post-commit assessment to build, so a suite observes it without paying.
 *   Typed from the port's own aliases instead of restating the report shape: the answer is either
 *   the report or `undefined` for NOT MEASURED, and a local restatement is what let this fixture
 *   drift from the port. The thunk also takes the `CommitScope` the coordinator hands it when it
 *   invokes `afterCommit` (`packages/wiki/src/dimensions/projections.ts:60`), which is what the
 *   sampling suites read; it is optional because the port's published type declares no parameter.
 * @returns A dimension whose `prepare` is a fixture and whose every other member is shipped.
 */
export function graphDimensionFor(
  harness: KgPostgresHarness,
  stackName: string,
  assess: () => (scope?: CommitScope) => CommittedAssessment,
): Dimension {
  const shipped = createKgDimension({
    stackId: harness.stackId,
    stackName,
    databaseUrl: harness.url,
    assessAfterCommit: assess,
  });
  return { ...shipped, prepare: async () => compilePrepared() };
}
