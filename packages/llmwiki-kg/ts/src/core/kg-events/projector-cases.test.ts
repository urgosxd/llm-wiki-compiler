/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/projector-cases.test.ts
 * @description T2's merge-rule table, observed through the PROJECTOR: the same cases that pin
 * today's SQL write path, folded from the events those writes imply.
 *
 * ## Why this file is the whole point of the slice
 *
 * The table in `../kg-merge-rule-cases.ts` was pinned against the behaviour that exists — SQL
 * `greatest()`, an `on conflict` clause, a `staysAdmitted` case expression, a `+0.05` in TypeScript.
 * The projector replaces every one of those with a pure step, and a projector proved only against
 * its own hand-written examples would prove whatever its author expected. So this suite imports the
 * one table and asserts, per case, that folding the case's events from the empty state yields the
 * case's expectation on B2's compared surface. One table, two paths, one expectation:
 * `expectedOf(case)` is compared RAW by `../kg-merge-rules-entities.test.ts` and
 * `../kg-merge-rules-relationships.test.ts` against rows the database produced, and here it is
 * compared identity-keyed against a fold that never sees a row.
 *
 * ## What it does NOT assert, and why that is not a gap
 *
 * The `collisions` a case can state are absent: an absorbed predicate is what the write path
 * REPORTS (S43), not a fact the projection holds. The projection keeps the surviving predicate,
 * which is the observable R6 pins, and R6 is asserted both here and by name in
 * `projector-rules.test.ts`. `id` is absent for B2's own reason: it is database-owned and cannot be
 * rebuilt, which is exactly why the compared surface is the identity the log can derive.
 */
import type { StoredEvent } from "@repo/foundation/graph-events";
import { describe, expect, it } from "vitest";

import { casesFor, expectedGraph } from "../kg-merge-rule-cases.js";
import type { MergeRuleCase } from "../kg-merge-rule-cases.js";
import { eventsFor } from "./case-events.js";
import { initialKgState, keyedGraphOf, kgGraphProjector } from "./index.js";
import type { KgEventPayload, KgGraphState } from "./index.js";

/** Fold one case's events from the empty state, exactly as a rebuild from the log would. */
function foldCase(ruleCase: MergeRuleCase): KgGraphState {
  const events: readonly StoredEvent<KgEventPayload>[] = eventsFor(ruleCase);
  return events.reduce((state, event) => kgGraphProjector.apply(state, event), initialKgState());
}

describe("the merge-rule table, folded from the events the write path implies", () => {
  const everyCase: readonly MergeRuleCase[] = [...casesFor("node"), ...casesFor("edge")];

  it("covers every case the write path pins", () => {
    // A table half this suite silently stopped reading would still be green per remaining case.
    expect(everyCase.length).toBe(16);
  });

  for (const ruleCase of everyCase) {
    it(`${ruleCase.rule} — ${ruleCase.title}`, () => {
      expect(keyedGraphOf(foldCase(ruleCase))).toEqual(expectedGraph(ruleCase));
    });
  }
});
