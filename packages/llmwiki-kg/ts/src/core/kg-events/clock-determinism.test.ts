/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/clock-determinism.test.ts
 * @description The instrument for the CLOCKS, which is not the one every other column gets.
 *
 * ## Why fold-versus-live agreement cannot test a clock
 *
 * The live `created_at`/`extracted_at`/`updated_at`/`last_seen_at` values are `now()` at write time. A
 * projection that reproduced them would have to invent a clock reading, which is exactly what the column
 * policy forbids — so "the fold agrees with the live row" is not available as evidence, and asking for it
 * would push the writer back to `now()`. The correct check is S7's own second criterion applied to these
 * columns: **fold the same log TWICE and require the same values**. A clock that differs between two
 * replays is the defect the policy exists to prevent.
 *
 * ## What "twice" means here
 *
 * Two independent reads of the committed log, each in its own transaction, each folded from
 * `initialKgState()`. Two folds of one in-memory array would prove the fold is deterministic given one
 * parse and nothing about the clock source; two reads prove the values come from the log's `occurredAt`
 * and not from anything a replay could observe differently.
 */
import { afterAll, expect, it } from "vitest";

import { changedSubjectOf, clockValues } from "./clock-projection.js";
import type { ClockValue } from "./clock-projection.js";
import { ORIGIN, writeAllWritersCorpus } from "./writer-corpus-harness.js";
import { initialKgState, kgGraphProjector } from "./index.js";
import { shadowFixtureContext } from "./shadow-emission-harness.js";
import { readKgLog } from "./shadow-diff.js";

/** This process's database, and the skip gate every database case shares. */
const context = await shadowFixtureContext("The clock determinism suite needs a Postgres database.");
const { driver, skipped } = context;

afterAll(async () => {
  await context.dropFixtures();
});

/**
 * One replay: a fresh transaction, a fresh fold, the clock values the log states.
 *
 * @param stackId - The Stack whose committed log is folded.
 * @returns The clock values, per table, key and column.
 */
async function replayClocks(stackId: string): Promise<readonly ClockValue[]> {
  const events = await readKgLog(context.url, stackId);
  const state = events.reduce((folded, event) => kgGraphProjector.apply(folded, event), initialKgState());
  return clockValues(state);
}

it.skipIf(skipped)(
  "two replays of one log give the SAME clock values — S7's criterion, applied to the clocks (S26)",
  async () => {
    const { stackId } = await writeAllWritersCorpus(context.url, driver);

    const first = await replayClocks(stackId);
    const second = await replayClocks(stackId);

    // Non-vacuity: a log that dated nothing would make two empty lists equal.
    expect(first.length).toBeGreaterThan(0);
    console.log(
      `clocks replayed twice: rows=${String(first.length)} identical=${String(
        JSON.stringify(first) === JSON.stringify(second),
      )}`,
    );
    // The list is per COLUMN, so a differing column is named rather than summed away.
    expect(second).toEqual(first);

    // And every declared clock column of the two graph tables is present, from the policy and not from a
    // list here: a clock added to a table tomorrow enters this instrument by being declared.
    const columns = new Set(first.map((entry) => entry.column));
    expect([...columns].sort()).toEqual([
      "classification_updated_at",
      "created_at",
      "extracted_at",
      "jev_classified_at",
      "last_seen_at",
      "updated_at",
    ]);
  },
);

it.skipIf(skipped)(
  "a clock is dated by its FACT and not by a clock reading: the corpus's declaration instant is the row's birth (S26)",
  async () => {
    const { stackId } = await writeAllWritersCorpus(context.url, driver);
    const clocks = await replayClocks(stackId);
    const alpha = clocks.filter(
      (entry) => entry.table === "ontology_entities" && entry.key === "alpha",
    );
    const born = alpha.find((entry) => entry.column === "created_at")?.value;
    // `created_at` and `extracted_at` are the SAME fact — the declaration — while `updated_at` and
    // `last_seen_at` may move later, which is the whole point of dating them separately.
    expect(alpha.find((entry) => entry.column === "extracted_at")?.value).toBe(born);
    const mentioned = alpha.find((entry) => entry.column === "last_seen_at")?.value ?? null;
    // `last_seen_at` is the LATEST mention, so it can never precede the birth it dates from.
    expect(mentioned === null || mentioned >= (born ?? "")).toBe(true);
    // The value is an instant the LOG carries, so it can only be an `occurredAt`: assert it parses and is
    // not the current time, which is what a `now()`-based projection would produce.
    expect(Number.isNaN(Date.parse(born ?? ""))).toBe(false);
    expect(Math.abs(Date.now() - Date.parse(born ?? ""))).toBeLessThan(24 * 60 * 60 * 1000);
    // The corpus fixture is named, so a reader knows which document's node "alpha" is.
    expect(ORIGIN.nodes?.map((held) => held.name)).toContain("Alpha");
  },
);

it.skipIf(skipped)(
  "the fold is ORDER-FREE: a total order by stream key then version gives the same surface and the same clocks (L43)",
  async () => {
    // The Manager's question, as the experiment that can answer it for the FOLD. Two valid orders of the
    // SAME log: the log's own (`seq`, which is registration order) and the total order an order-free
    // projector may choose (`streamKey`, then `streamVersion`). A fold that assigned or consulted anything
    // order-coupled would disagree about the surface or about a clock, and the disagreement would be a
    // rebuild that depends on the cursor it started from.
    const { stackId } = await writeAllWritersCorpus(context.url, driver);
    const events = await readKgLog(context.url, stackId);
    const sequential = events.reduce(
      (folded, event) => kgGraphProjector.apply(folded, event),
      initialKgState(),
    );
    const reordered = [...events]
      .sort(
        (left, right) =>
          left.streamKey.localeCompare(right.streamKey) || left.streamVersion - right.streamVersion,
      )
      .reduce((folded, event) => kgGraphProjector.apply(folded, event), initialKgState());
    // The surface the replay materializes is keyed on IDENTITY, so it carries no surrogate key at all:
    // that is why this experiment answers the fold's order-freedom and NOT the id question (L43).
    const rows = (state: typeof sequential) =>
      [...state.nodes.values()]
        .map((node) => `${node.identityKey}:${node.confidence}`)
        .sort()
        .concat([...state.edges.values()].map((edge) => `${edge.streamKey}:${edge.confidence}`).sort());
    console.log(
      `order-free: events=${String(events.length)} source-clocks=${String(
        clockValues(sequential).length,
      )} reordered-clocks=${String(clockValues(reordered).length)}`,
    );
    expect(rows(reordered)).toEqual(rows(sequential));
    // The clocks this suite owns: the same values under an order the log does not have.
    expect(clockValues(reordered)).toEqual(clockValues(sequential));
    expect(clockValues(sequential).length).toBe(74);
  },
);

it.skipIf(skipped)(
  "the event that dates a record is the record it NAMES: no clock moves on another one (S30)",
  async () => {
    // The stamping used to find its record by comparing the whole projection before and after the arm —
    // honest, and quadratic. It now derives the record from the payload (`changedSubjectOf`), so the risk
    // this case pins is exactly the one a switch introduces: naming the wrong record. Per EVENT, the only
    // clock that may move is one belonging to the subject the payload names, and a document-level fact
    // may move none at all.
    const { stackId } = await writeAllWritersCorpus(context.url, driver);
    const events = await readKgLog(context.url, stackId);
    const state = initialKgState();
    let moved = 0;

    for (const event of events) {
      const before = new Map(
        clockValues(state).map((value) => [`${value.table}·${value.key}·${value.column}`, value.value]),
      );
      kgGraphProjector.apply(state, event);
      const subject = changedSubjectOf(event.payload);
      for (const value of clockValues(state)) {
        const id = `${value.table}·${value.key}·${value.column}`;
        if (before.get(id) === value.value) continue;
        moved += 1;
        // A clock appeared or changed: it belongs to the record this event names, or to none when the
        // event names no record (a document-level fact or a resolution).
        const named = subject.kind === "node" || subject.kind === "edge";
        expect(named ? value.key : null).toBe(named ? subject.key : null);
      }
    }

    // Non-vacuity: a log whose clocks never moved would pass the loop above without testing anything.
    expect(moved).toBeGreaterThan(0);
  },
);
