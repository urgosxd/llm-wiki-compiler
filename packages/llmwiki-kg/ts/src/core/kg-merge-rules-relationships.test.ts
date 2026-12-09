/**
 * @file packages/llmwiki-kg/ts/src/core/kg-merge-rules-relationships.test.ts
 * @description The EDGE half of the KG merge-rule table: R1, R2, R5's edge side and R6, pinned
 * against the behaviour `document-consolidation.ts` has TODAY, before anything is rewritten.
 *
 * ## Why these tests exist at all
 *
 * The edge rules are the ones a rewrite can lose silently: they are not TypeScript, they are four
 * fragments of one `on conflict … do update set` clause, and nothing in the tree states them except
 * that clause. This file pins them, one case each:
 *
 * - **R1** the edge confidence is `greatest(stored, incoming)`: a stronger assertion raises it and a
 *   weaker one never lowers it.
 * - **R2** the description is replaced only when the incoming confidence is STRICTLY higher — an
 *   equal confidence keeps the stored description, because the clause compares with `>`, not `>=`.
 * - **R5** verdict precedence on an edge (`ACCEPTED_WINS_SET`): a stored acceptance is never
 *   downgraded by a later refusal, a stored rejection IS upgraded when a later ingest admits the
 *   identity, and two refusals on one identity keep the FIRST one's reason.
 * - **R6** the first predicate survives a collision: two different verbs that fold onto one
 *   `(from, to, type, polarity, modality)` slot produce ONE edge whose `predicate` is the first one
 *   written, and the absorbed assertion is reported in `collisions` with its own verb and the stored
 *   one. `do update` deliberately does not list `predicate`, which is the rule.
 *
 * ## How they are observed
 *
 * Only through the public write path — `registerDocumentRow` → `consolidateEntityRows` →
 * `consolidateRelationshipRowsDetailed` — and then by reading the columns back, never by asserting on
 * internal storage. The documents and the expected graph come from the shared table in
 * `kg-merge-rule-cases.ts`, so the projector's tests (T4) are measured against the same cases; the
 * mutation measured for each rule is recorded in `odd/tasks/kg-event-sourced-graph.md`.
 *
 * The node half of the table lives in `kg-merge-rules-entities.test.ts`.
 */
import { afterAll, describe, expect, it } from "vitest";

import { suiteDatabase } from "../testing/suite-database.js";
import { casesFor, expectedOf, mergeRuleDriver } from "./kg-merge-rule-cases.js";

/** This process's database, and the gate for the block below. */
const probe = await suiteDatabase("The edge merge-rule pins need a Postgres database.");

/** The observer for this process's database, and the fixtures it owns. */
const driver = mergeRuleDriver(probe.url);

afterAll(async () => {
  if (probe.skipReason === false) await driver.dropFixtureStacks();
});

describe.skipIf(probe.skipReason !== false)("the edge merge rules (R1, R2, R5, R6)", () => {
  for (const ruleCase of casesFor("edge")) {
    it(`${ruleCase.rule} — ${ruleCase.title}`, async () => {
      // One case is ONE whole projection, collisions included: the absorbed assertion is part of
      // what the write reports, so an edge case that lost a collision would still have to say so.
      expect(await driver.observeCase(ruleCase)).toEqual(expectedOf(ruleCase));
    });
  }
});
