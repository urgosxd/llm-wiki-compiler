/**
 * @file packages/llmwiki-kg/ts/src/core/registry/index.ts
 * @description Public surface of the contradiction registry.
 *
 * The directory is one substitutable unit: the vocabulary (`types.ts`), the single key derivation
 * (`case-key.ts`), the one evidence-set derivation (`evidence.ts`), the state machine
 * (`lifecycle.ts`), the store that persists cases over it (`case-store.ts`), and the acceptance store
 * that records the evidence a decision covered and reopens it when that evidence moves
 * (`acceptance-store.ts`). Everything here is about recording what was DIAGNOSED and what a human
 * decided; nothing here judges a pair, caches an assessment, or writes to the knowledge graph.
 *
 * `case-rows.ts` is deliberately NOT exported: it is the statement-level plumbing the two stores
 * share, and a caller able to name it could move a case without recording why.
 *
 * The one import that matters is `@repo/foundation`'s contradiction-key derivation, reached through
 * `case-key.ts` and nowhere else, so the `cck:` this dimension mints is the byte-identical one the
 * wiki linter resolves a disagreement by. A second hash in this directory would be the silent
 * re-report this whole feature exists to prevent.
 */

export * from "./types.js";
export * from "./case-key.js";
export * from "./evidence.js";
export * from "./lifecycle.js";
export * from "./case-store.js";
export * from "./acceptance-store.js";
