/**
 * @file packages/foundation/test/graph-events/event-store-suite.ts
 * @description The lifecycle every database-backed graph-event suite shares: start a throwaway
 * `pgvector:pg16` container with the repository's own schema applied, build the store over it, and
 * remove the container when the suite ends.
 *
 * ## Why this is a helper and not four identical hook pairs
 *
 * Each suite used to restate the same `beforeAll`/`afterAll` pair, which is the shape `fallow`'s
 * duplication gate reports and, worse, the shape that drifts: a suite that raised its own start
 * timeout, or forgot the stop, measures a different database than the rest. The timeouts are part of
 * the decision -- a container takes tens of seconds to accept connections, and a stop that races the
 * container's `rm` fails a passing suite -- so they live here, named, once.
 *
 * ## Why the accessors are getters
 *
 * The harness cannot exist before the hook has run, and a suite reads it inside `it` bodies, never at
 * module scope. A getter keeps that honest: reaching for the harness too early raises
 * {@link EVENT_STORE_SUITE_UNSTARTED} instead of reading `undefined` and failing one test later with
 * a message about a missing `.db`.
 */
import { afterAll, beforeAll } from "vitest";

import { createEventStore, type EventStore } from "@repo/foundation/graph-events";
import { startEventStoreHarness, type EventStoreHarness } from "./event-store-harness.js";

/** How long a fresh container may take to answer and have the schema applied. */
const START_TIMEOUT_MS = 120_000;

/** How long the container's pool may take to close and the container to be removed. */
const STOP_TIMEOUT_MS = 60_000;

/** The message a suite gets when it reads the harness before its `beforeAll` ran. */
const EVENT_STORE_SUITE_UNSTARTED =
  "the event-store suite's beforeAll has not run, so there is no harness and no store yet";

/** The throwaway database a suite owns, and the store built over it. */
export interface EventStoreSuite {
  /** The container, the handle over it, and its seeded Stack. */
  readonly harness: EventStoreHarness;
  /** The store over {@link harness}'s handle. */
  readonly store: EventStore;
}

/**
 * Register this suite's start and stop hooks, and hand back the accessors for what they build.
 *
 * @returns The harness and the store, readable once the suite's `beforeAll` has completed.
 */
export function useEventStoreSuite(): EventStoreSuite {
  let started: EventStoreSuite | null = null;
  const required = (): EventStoreSuite => {
    if (started === null) throw new Error(EVENT_STORE_SUITE_UNSTARTED);
    return started;
  };
  beforeAll(async () => {
    const harness = await startEventStoreHarness();
    started = { harness, store: createEventStore(harness.db) };
  }, START_TIMEOUT_MS);
  afterAll(async () => {
    await started?.harness.stop();
  }, STOP_TIMEOUT_MS);
  return {
    get harness() {
      return required().harness;
    },
    get store() {
      return required().store;
    },
  };
}
