/**
 * @file packages/foundation/src/graph-events/index.ts
 * @description The one door to the shared graph event store contract: the event vocabulary, the one
 * stream-key derivation, the upcast chain, the projector interface, the replay harness and the
 * store's surface.
 *
 * ## Why a barrel, and why it is the only specifier a consumer needs
 *
 * Both dimensions write the same log and neither may import the other, so every name below has
 * exactly one home -- this package -- and a consumer that reached the five modules individually
 * would be free to take one of them from somewhere else later. The manifest publishes the barrel as
 * `@repo/foundation/graph-events`, so `@repo/wiki` and `@repo/kg` both write one specifier and get
 * one definition. The module layout inside is an implementation detail: it is split by
 * responsibility (vocabulary, identity, versions, projection, storage) so no file carries two
 * reasons to change.
 *
 * ## Why the VALUE re-exports name a `#` specifier and the type-only ones do not
 *
 * The manifest publishes raw TypeScript -- `"exports"` points at `./src/**.ts`, and no `dist/` is
 * built for this package -- so these specifiers are resolved by NODE at runtime, not by a bundler.
 * A relative `./stream-key.js` asks for a file that does not exist, because the `.js` -> `.ts`
 * remap is a TypeScript and esbuild rule that Node's ESM resolver does not apply; measured in this
 * repository on the root entry, as `ERR_MODULE_NOT_FOUND` for `foundation/src/stack-id.js`. So
 * every load-bearing (value) re-export resolves through this manifest's `imports` map
 * (`#graph-events-stream-key`, `#graph-events-upcast`), whose targets name the real `./src/**.ts`
 * files: Node resolves that map natively and strips the types on the way in, and TypeScript
 * resolves it under `moduleResolution: "bundler"`.
 *
 * A type-only re-export is ERASED before any resolution happens, so either form works for those
 * and the missing `#` names are not a hazard -- `types.ts`, `projector.ts` and `store.ts` publish
 * their names only as types, which is why no interior name was minted for them.
 *
 * ## What is deliberately absent
 *
 * No `update`/`delete` anywhere: the log is append-only by contract, and `store.ts` explains why the
 * type is where that contract lives. There is no CHECKPOINT on the primary graph's projection
 * either, and no outbox: spec S8 writes that projection in the appending transaction, and
 * `replay.ts` explains why a checkpoint there could only ever disagree with the commit it rode in
 * on. The STORE itself is published here (`createEventStore` and the two errors it raises) and its
 * implementation lives in `event-store.ts`, one module with one reason to change -- the SQL.
 */
export type {
  EventMetadata,
  EventSeq,
  GraphEventEnvelope,
  GraphKind,
  StoredEvent,
  StreamKind,
} from "./types.js";

/**
 * The one stream-key derivation. `nodeStreamKey`/`edgeStreamKey` are VALUES and therefore travel
 * through the interior name; the error they raise is exported beside them so a caller can tell a
 * refused identity from an accepted one. There is no separator and no sentinel to publish: the key
 * is a JSON array, and the encoding reserves no character at all.
 */
export { InvalidStreamKeyError, edgeStreamKey, nodeStreamKey } from "#graph-events-stream-key";
export type { EdgeIdentity, StreamKeyRejection } from "#graph-events-stream-key";

/**
 * Versioned replay: the version this build reads, the chain that moves an old payload to it, and
 * the typed refusal a replay raises when the chain cannot reach it.
 */
export {
  SCHEMA_VERSION,
  UpcastError,
  applyUpcasters,
  createUpcasterRegistry,
  registerUpcaster,
} from "#graph-events-upcast";
export type {
  UpcastFailure,
  Upcaster,
  UpcasterRegistry,
  UnversionedEvent,
} from "#graph-events-upcast";

/** What a derived projection is: a name, a starting state and one pure step per event. */
export type { Projector } from "./projector.js";

/**
 * The append-only store: the surface, its one implementation, and the refusals it raises.
 *
 * `EventStore` is a TYPE, so it travels through the relative specifier above every other type in
 * this barrel does; `createEventStore` and the two error classes are VALUES, so they resolve through
 * the interior `#graph-events-store` name for the reason the header states -- a relative
 * `./event-store.js` would ask Node for a file that does not exist, and this package ships raw
 * `.ts` with no `dist/` behind it.
 *
 * The three names are published together because they are one decision seen from three sides: the
 * factory is the only way to obtain the surface, `ConcurrencyError` is the only race a caller may
 * retry, and `EventAppendError` is the family of bugs it must not. A caller that had the factory and
 * not the errors could not tell those two apart except by matching on a message.
 */
export type { EventStore } from "./store.js";
export { ConcurrencyError, EventAppendError, createEventStore } from "#graph-events-store";
export type { AppendRefusal } from "#graph-events-store";

/**
 * The replay/rebuild harness: the pure fold, and the checkpointed wrapper a derived projection uses.
 *
 * Both names are VALUES, so they resolve through the interior `#graph-events-replay` name for the
 * reason the header states -- this package ships raw `.ts` and a relative `./replay.js` would ask
 * Node for a file that does not exist. The `REPLAY_START` cursor is published with them because a
 * caller comparing a checkpoint against "nothing consumed" needs the value the harness itself uses
 * rather than a `"0"` of its own.
 */
export { REPLAY_START, replayAll, replayFromCheckpoint } from "#graph-events-replay";
export type {
  CheckpointedProjection,
  CheckpointedReplayOutcome,
  CheckpointedReplayRequest,
  ReplayOutcome,
  ReplayRequest,
} from "./replay.js";
