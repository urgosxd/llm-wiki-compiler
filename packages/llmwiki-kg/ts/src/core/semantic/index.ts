/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/index.ts
 * @description Public surface of the semantic claim classifier.
 *
 * The directory is one substitutable unit: the vocabulary (`types.ts`) and the
 * canonical ordering of a claim pair (`pair.ts`). Both are pure — no database, no
 * network, no filesystem — and this module mints no digest: the single pair key in
 * the repository is `cck:`, derived by the linter from the pair ordered here.
 */

export * from "./types.js";
export * from "./pair.js";
