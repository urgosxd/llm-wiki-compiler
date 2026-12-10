/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/index.ts
 * @description The surface consumers import: the fold, the stream derivation, the envelope, the
 * emitter, the merge state, the comparison surface, and the two attribution statements.
 *
 * ## The rule this file obeys
 *
 * An index re-exports only what a consumer imports through it, and adding a name to it requires a
 * consumer. Twenty-three names satisfy that today, and they are exactly the names the import
 * statements name — measured, not chosen: `core/document-consolidation.ts` is the only module
 * OUTSIDE this directory that imports this file (it takes `declaredIdentityKey`, `declaredRowId`,
 * `declaredEndpoints`, `edgeClaimOf`, `incomingIdentityKey`, `stateEdge`, `stateEntity`,
 * `createKgEmitter`, `detachDocumentAttributions`, `markDocumentsForgotten`), and the sibling suites
 * plus `shadow-emission-harness.ts` take the rest (`initialKgState`, `kgGraphProjector`,
 * `KgGraphState`, `KgEdgeState`, `KgNodeState`, `openDocuments`, `streamOf`, `edgeKeyOf`,
 * `edgeIdentityOf`, `kgEnvelope`, `KgEventPayload`, `KgEventType`, `DocumentForgottenPayload`,
 * `canonicalJson`, `keyedGraphOf`). Everything else in this directory is imported from its DEFINING
 * module directly, which is the healthy shape: a sibling that needs `applyKgEvent` says so by naming
 * `projector.ts`, and a reader can see where the code lives instead of guessing at a floor.
 *
 * The rule is enforced by measurement, not by this comment. `pnpm run fallow:kg` counts unused
 * exports, so a name added here without a consumer fails that gate, naming the line. There is
 * deliberately NO test that asserts this list: a drift check would certify the comment's form
 * instead of its truth, and the gate that counts already runs.
 *
 * ## What this file used to be, and the two names that must not come back on a false match
 *
 * It re-exported the whole vocabulary — every payload type, every emission builder, every merge
 * helper, every writer-inventory row — which is how it accumulated 81 unused re-exports against a
 * base where the package was green, and how definitions behind those re-exports stayed `export`ed
 * while nothing imported them. Two of the 81 looked reachable and were not, so the reason is
 * recorded here rather than rediscovered:
 *
 * - `JsonValue` has a same-named LOCAL `export type JsonValue` at
 *   `packages/api/src/parity/openapi-ingest/document.ts:28` — a different type, declared in a
 *   different package, importing nothing from here.
 * - `DOCUMENTS` has a same-spelled STRING LITERAL — the relation type `"DOCUMENTS"` — in
 *   `core/default_ontology.ts:164`, which is ontology data and not this module's corpus constant.
 */
export { kgEnvelope } from "./envelope.js";

export { createKgEmitter } from "./emitter.js";

export { edgeIdentityOf, edgeKeyOf, streamOf } from "./streams.js";

export { kgGraphProjector } from "./projector.js";

export { cloneKgState, initialKgState, openDocuments } from "./state.js";
export type { KgEdgeState, KgGraphState, KgNodeState } from "./state.js";

export { canonicalJson, keyedGraphOf } from "./canonical.js";

export {
  declaredEndpoints,
  declaredIdentityKey,
  edgeClaimOf,
  incomingIdentityKey,
  stateEdge,
  stateEntity,
} from "./consolidation-emissions.js";

export { declaredRowId } from "./declared-ids.js";

export { detachDocumentAttributions, markDocumentsForgotten } from "./attribution-detach.js";

export type { DocumentForgottenPayload, KgEventPayload, KgEventType } from "./vocabulary.js";
