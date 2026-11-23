/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/index.ts
 * @description Public surface of the semantic claim classifier.
 *
 * The directory is one substitutable unit: the vocabulary (`types.ts`), the
 * canonical ordering of a claim pair (`pair.ts`), and the single Jev request that
 * asks the classification, severity and sufficiency questions over one state
 * (`questions.ts`). All three are pure — no database, no network, no filesystem —
 * and this module mints no digest: the single pair key in the repository is
 * `cck:`, derived by the linter from the pair ordered here.
 */

export * from "./types.js";
export * from "./pair.js";
export * from "./questions.js";
export * from "./guards.js";
