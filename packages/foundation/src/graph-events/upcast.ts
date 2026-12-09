/**
 * @file packages/foundation/src/graph-events/upcast.ts
 * @description Versioned replay: `schema_version` travels with every event, and this module moves an
 * old payload forward one version at a time until it is readable by the current build.
 *
 * ## Why upcasting exists at all, and the one thing it may never do
 *
 * An append-only log is never rewritten, so an event written by yesterday's build stays byte for
 * byte what it was. When its payload shape changes, the reader has three bad options and one good
 * one: rewrite the log (destroys the evidence), dual-read two shapes forever (every consumer grows
 * a branch), reject old events (a rebuild fails on its own history), or upcast on read -- which is
 * what happens here.
 *
 * **An upcaster must never read the read model.** That is spec S7, and it is the difference
 * between a replay and a re-derivation: if the meaning of an old event depended on the projection
 * built from it, a rebuild could not converge -- each pass would read a projection made by the
 * previous pass, and a bug in the projection would become a permanent reinterpretation of history
 * instead of a defect your rebuild fixes. An upcaster is a pure function of the event it is given,
 * and of nothing else in the world.
 *
 * ## Why the chain advances the version itself
 *
 * An upcaster returns a payload, not an envelope: this module sets `schemaVersion` from the version
 * it moved FROM (`n` -> `n + 1`). Two reasons, both about not trusting the wrong thing. A function
 * that could return any version would let one misbehaving upcaster stall the loop or skip a step,
 * and a stalled loop is an infinite replay -- the failure mode that makes an operator kill the
 * process instead of reading the log. And a chain that advances by exactly one is what makes "the
 * upcaster registered for version n" mean one thing: `n` is a version, not a claim about what the
 * function did.
 *
 * ## Why this registry is process-wide, when other seams in this package are injected
 *
 * `providers.ts` and `dimensions-port.ts` refuse module-level singletons for a good reason: they
 * carry a CAPABILITY, and a capability installed by side effect silently reaches a second caller.
 * A version table carries no capability -- it carries what a payload MEANT, and two registries in
 * one process would mean two answers to that question for the same event, which is exactly how a
 * rebuild stops being reproducible. So it is process-wide, registration is append-only (a second
 * upcaster for one `type@version` is refused rather than replacing the first), and nothing removes
 * an entry.
 *
 * ## Why {@link createUpcasterRegistry} is public
 *
 * {@link SCHEMA_VERSION} is `1` today, so nothing can legally be registered against the
 * process-wide registry: there is no version below the first one to move FROM. A chain that cannot
 * be observed is a chain nobody has tested, so the target version is a parameter of the registry
 * VALUE the tests build, while the process-wide functions are that same implementation bound to
 * {@link SCHEMA_VERSION}. See `test/graph-events/upcast.test.ts`.
 */
import type { GraphEventEnvelope } from "./types.js";

/**
 * The payload shape this build understands.
 *
 * Every event is stored WITH the version it was written as, so this constant is only half of the
 * pair: `schema_version` says what an event IS, and this says what a reader can read. Raising it
 * is what obliges an upcaster from the previous version for every event type that changed.
 */
export const SCHEMA_VERSION = 1;

/** Why an event could not be brought to the target version. */
export type UpcastFailure =
  | "unknown-event-type"
  | "missing-upcaster"
  | "unreadable-schema-version";

/**
 * A version that cannot be replayed, stated as a condition instead of a message.
 *
 * The three reasons are distinct on purpose: an unknown event type means this build has never
 * heard of it (a downgrade, or a type removed too early), a missing upcaster means the type is
 * known but one step in the chain was never written, and an unreadable version means the row's
 * `schema_version` is not a version at all (newer than this build, or not a positive integer).
 * An operator reads the message; a caller branches on the reason.
 */
export class UpcastError extends Error {
  /** Which condition was met. */
  readonly reason: UpcastFailure;

  /** The event type that could not be upcast. */
  readonly eventType: string;

  /** The `schema_version` the event carried. */
  readonly fromVersion: number;

  /**
   * @param reason - The condition that stopped the replay.
   * @param eventType - The event type that could not be upcast.
   * @param fromVersion - The `schema_version` the event carried.
   */
  constructor(reason: UpcastFailure, eventType: string, fromVersion: number) {
    super(failureMessage(reason, eventType, fromVersion));
    this.name = "UpcastError";
    this.reason = reason;
    this.eventType = eventType;
    this.fromVersion = fromVersion;
  }
}

/**
 * The operator-facing sentence for one failure.
 *
 * @param reason - The condition that stopped the replay.
 * @param eventType - The event type that could not be upcast.
 * @param fromVersion - The `schema_version` the event carried.
 * @returns A sentence naming the event, the version and the remedy where there is one.
 */
function failureMessage(reason: UpcastFailure, eventType: string, fromVersion: number): string {
  if (reason === "unknown-event-type") {
    return `no upcaster is registered for event type "${eventType}", so a replay cannot read it at schema version ${fromVersion}`;
  }
  if (reason === "missing-upcaster") {
    return `event type "${eventType}" has no upcaster from schema version ${fromVersion}, so the replay chain stops one step short`;
  }
  return `event type "${eventType}" carries schema version ${fromVersion}, which is not a version this build can read`;
}

/**
 * One step of a replay: the payload at version `n` in, the payload at version `n + 1` out.
 *
 * The envelope is passed beside the payload so a step that needs a field outside the body (the
 * event type, the metadata) does not have to be written as a closure over it.
 */
export type Upcaster = (
  payload: unknown,
  event: GraphEventEnvelope<unknown>,
) => unknown;

/** An event at whatever version the log holds, with no claim about its payload. */
export type UnversionedEvent = GraphEventEnvelope<unknown>;

/**
 * The upcaster table for one target version.
 *
 * A value rather than a set of module functions so a test -- or a one-off migration tool that
 * understands a newer schema -- can drive its own chain without editing
 * {@link SCHEMA_VERSION} or the process-wide table.
 */
export interface UpcasterRegistry {
  /** The version this registry upcasts TO. */
  readonly targetVersion: number;

  /**
   * Add one step to the chain.
   *
   * @param eventType - The event type the step applies to.
   * @param fromVersion - The version the step reads; it moves the payload to `fromVersion + 1`.
   * @param upcast - The step itself. Pure: the event in, the payload out, nothing else read.
   * @throws RangeError when `fromVersion` is not below the target version.
   * @throws Error when a step is already registered for this event type and version.
   */
  register(eventType: string, fromVersion: number, upcast: Upcaster): void;

  /**
   * Bring one event to {@link UpcasterRegistry.targetVersion}.
   *
   * @param event - The event as the log holds it.
   * @returns The event at the target version, every other field untouched.
   * @throws UpcastError when the chain cannot reach the target version.
   * @typeParam TPayload - The caller's assertion about the payload it expects back.
   */
  apply<TPayload>(event: GraphEventEnvelope<TPayload>): GraphEventEnvelope<TPayload>;
}

/** What a registry holds: the steps, the event types it knows, and the version it reaches. */
interface RegistryState {
  readonly steps: ReadonlyMap<string, Upcaster>;
  readonly eventTypes: ReadonlySet<string>;
  readonly targetVersion: number;
}

/**
 * The table key of one step.
 *
 * @param eventType - The event type.
 * @param fromVersion - The version the step reads.
 * @returns A key that cannot collide across types or versions.
 */
function stepKey(eventType: string, fromVersion: number): string {
  return `${eventType}@${fromVersion}`;
}

/**
 * Is `value` a version number at all?
 *
 * @param value - The candidate.
 * @returns `true` for a positive integer.
 */
function isVersion(value: number): boolean {
  return Number.isInteger(value) && value >= 1;
}

/**
 * The step for one event's current version, or the refusal that stops the replay.
 *
 * @param state - The registry's contents.
 * @param event - The event at its current version.
 * @returns The step that reads this type at this version.
 * @throws UpcastError when no step can be applied.
 */
function requireStep(state: RegistryState, event: UnversionedEvent): Upcaster {
  const step = state.steps.get(stepKey(event.eventType, event.schemaVersion));
  if (step !== undefined) return step;
  const reason: UpcastFailure = state.eventTypes.has(event.eventType)
    ? "missing-upcaster"
    : "unknown-event-type";
  throw new UpcastError(reason, event.eventType, event.schemaVersion);
}

/**
 * Walk the chain from the event's version to the target version.
 *
 * @param state - The registry's contents.
 * @param event - The event as the log holds it.
 * @returns The event at the target version.
 * @throws UpcastError when the version is unreadable or the chain cannot be completed.
 */
function upcastToTarget<TPayload>(
  state: RegistryState,
  event: GraphEventEnvelope<TPayload>,
): GraphEventEnvelope<TPayload> {
  if (!isVersion(event.schemaVersion) || event.schemaVersion > state.targetVersion) {
    throw new UpcastError("unreadable-schema-version", event.eventType, event.schemaVersion);
  }
  let current: UnversionedEvent = event;
  while (current.schemaVersion < state.targetVersion) {
    const payload = requireStep(state, current)(current.payload, current);
    current = { ...current, schemaVersion: current.schemaVersion + 1, payload };
  }
  return current as GraphEventEnvelope<TPayload>;
}

/**
 * Build an upcaster table that reaches `targetVersion`.
 *
 * @param targetVersion - The version events are brought to. Must be a positive integer.
 * @returns A registry value, bound to nothing outside itself.
 * @throws RangeError when `targetVersion` is not a positive integer.
 */
export function createUpcasterRegistry(targetVersion: number): UpcasterRegistry {
  if (!isVersion(targetVersion)) {
    throw new RangeError(`an upcaster registry needs a positive target version, got ${targetVersion}`);
  }
  const steps = new Map<string, Upcaster>();
  const eventTypes = new Set<string>();
  const state: RegistryState = { steps, eventTypes, targetVersion };
  return {
    targetVersion,
    register(eventType, fromVersion, upcast) {
      if (!isVersion(fromVersion) || fromVersion >= targetVersion) {
        throw new RangeError(
          `an upcaster must read a version below the target ${targetVersion}, got ${fromVersion}`,
        );
      }
      const key = stepKey(eventType, fromVersion);
      if (steps.has(key)) {
        throw new Error(`an upcaster for "${eventType}" from version ${fromVersion} is already registered`);
      }
      steps.set(key, upcast);
      eventTypes.add(eventType);
    },
    apply<TPayload>(event: GraphEventEnvelope<TPayload>) {
      return upcastToTarget(state, event);
    },
  };
}

/**
 * The table every replay in this process uses.
 *
 * Built at {@link SCHEMA_VERSION}, which is the current build's own version. See the header for why
 * this is a process-wide value and why registration is append-only.
 */
const PROCESS_WIDE: UpcasterRegistry = createUpcasterRegistry(SCHEMA_VERSION);

/**
 * Register one step of the process-wide chain.
 *
 * @param eventType - The event type the step applies to.
 * @param fromVersion - The version the step reads.
 * @param upcast - The step itself.
 * @throws RangeError when `fromVersion` is not below {@link SCHEMA_VERSION}.
 * @throws Error when the step is already registered.
 */
export function registerUpcaster(
  eventType: string,
  fromVersion: number,
  upcast: Upcaster,
): void {
  PROCESS_WIDE.register(eventType, fromVersion, upcast);
}

/**
 * Bring one event to the version this build reads, through the process-wide chain.
 *
 * @param event - The event as the log holds it.
 * @returns The event at {@link SCHEMA_VERSION}, every other field untouched.
 * @throws UpcastError when the chain cannot be completed.
 * @typeParam TPayload - The caller's assertion about the payload it expects back.
 */
export function applyUpcasters<TPayload>(
  event: GraphEventEnvelope<TPayload>,
): GraphEventEnvelope<TPayload> {
  return PROCESS_WIDE.apply(event);
}
