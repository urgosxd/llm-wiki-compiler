/**
 * @file packages/llmwiki-kg/ts/src/core/semantic/index.ts
 * @description Public surface of the semantic claim classifier.
 *
 * The directory is one substitutable unit: the vocabulary (`types.ts`), the
 * canonical ordering of a claim pair (`pair.ts`), the single Jev request that asks
 * the classification, severity and sufficiency questions over one state
 * (`questions.ts`), the deterministic guards over the structured claim fields
 * (`guards.ts`), the structural evidence-id rejection (`evidence.ts`), the
 * recommendation policy (`policy.ts`), and the assessment that ties them together
 * (`assess.ts`). Every one of them is pure — no database, no filesystem — and the
 * only network-shaped dependency, the Jev client, is injected rather than reached
 * for, so a suite can assess a pair with no vendor and no credential (S12).
 *
 * This module mints no digest: the single pair key in the repository is `cck:`,
 * derived by the linter from the pair ordered here.
 */

export * from "./types.js";
export * from "./pair.js";
export * from "./questions.js";
export * from "./guards.js";
export * from "./evidence.js";
export * from "./policy.js";
export * from "./assess.js";
