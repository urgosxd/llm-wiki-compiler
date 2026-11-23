/**
 * @file packages/llmwiki-kg/ts/src/core/registry/index.ts
 * @description Public surface of the contradiction registry.
 *
 * The directory is one substitutable unit: the vocabulary (`types.ts`), the single key derivation
 * (`case-key.ts`), the one evidence-set derivation (`evidence.ts`), the state machine
 * (`lifecycle.ts`), the store that persists cases over it (`case-store.ts`), the acceptance store
 * that records the evidence a decision covered and reopens it when that evidence moves
 * (`acceptance-store.ts`), and the assessment cache that keeps a pair's verdict and tombstones it
 * when a claim it names changes (`assessment-cache.ts`). Everything here is about recording what
 * was DIAGNOSED, what a human decided and what a pair was already asked; nothing here writes to the
 * knowledge graph.
 *
 * The cache module is the ONE place in this directory that remembers a model's opinion, and it is
 * keyed so that no other question can be answered by it: the canonical pair, the model version and
 * the policy version are the key, and a verdict that stopped counting is tombstoned rather than
 * deleted, so `graph-immutability-sources.test.ts` keeps refusing every destructive statement here.
 *
 * `case-rows.ts` is deliberately NOT exported: it is the statement-level plumbing the two stores
 * share, and a caller able to name it could move a case without recording why.
 *
 * ## What this surface does not publish, and why the absence is tested
 *
 * Pairs come from the caller (S7). Retrieval is a later iteration and a different unit, so nothing
 * here produces, lists or combines claims: no claim store, no candidate generator, no loop over a
 * claim population. `pair-sourcing-sources.test.ts` refuses the imports and the iteration that would
 * introduce one, `pair-sourcing.test.ts` counts the assessor calls a caller-supplied pair costs, and
 * `public-surface.test.ts` pins the names below — so a `retrieveCandidatePairs` or a `listClaims`
 * added to this directory fails a test instead of passing review.
 *
 * The one import that matters is `@repo/foundation`'s contradiction-key derivation, reached through
 * `case-key.ts` and nowhere else, so the `cck:` this dimension mints is the byte-identical one the
 * wiki linter resolves a disagreement by. A second hash in this directory would be the silent
 * re-report this whole feature exists to prevent.
 *
 * `source-scan.ts` is the two source guards' shared reader, not part of the published surface, and
 * deliberately not exported below.
 */

export * from "./types.js";
export * from "./case-key.js";
export * from "./evidence.js";
export * from "./lifecycle.js";
export * from "./case-store.js";
export * from "./acceptance-store.js";
export * from "./assessment-cache.js";
