/**
 * @file packages/llmwiki-kg/ts/src/routes/contradiction-block-fixtures.ts
 * @description The one read both quarantine-block suites share: every `ResolutionRecorded` event in
 * a Stack's log, read from the event store.
 *
 * ## Why this is its own module
 *
 * The MCP suite and the HTTP suite witness the SAME fact — the resolution event the answer IS (S5,
 * Q4) — and each one reads it the same way, through the real event store rather than through the
 * resolver's echo. A second copy of that read would be a second opinion about where the log lives
 * and which event type names a resolution, so it lives here beside the other shared suites'
 * fixture modules and both suites import it.
 */
import { createEventStore } from "@repo/foundation/graph-events";
import type { StoredEvent } from "@repo/foundation/graph-events";

import type { KgAxisFixture } from "../testing/kg-axis-suite.js";

/**
 * Every `ResolutionRecorded` event in one Stack's log, read from the event store.
 *
 * @param fixture - The fixture Stack whose log is read.
 * @returns The resolution events, in the order the store holds them.
 */
export async function resolutionEvents(
  fixture: KgAxisFixture,
): Promise<readonly StoredEvent<Record<string, unknown>>[]> {
  const events = await createEventStore(fixture.db).readFrom<Record<string, unknown>>(
    fixture.stackId,
    "kg",
    "0",
  );
  return events.filter((event) => event.eventType === "ResolutionRecorded");
}
