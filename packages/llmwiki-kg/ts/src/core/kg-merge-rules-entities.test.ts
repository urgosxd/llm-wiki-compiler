/**
 * @file packages/llmwiki-kg/ts/src/core/kg-merge-rules-entities.test.ts
 * @description The NODE half of the KG merge-rule table: R3, R4 and R5's node side, pinned
 * against the behaviour `document-consolidation.ts` has TODAY, before anything is rewritten.
 *
 * ## Why these tests exist at all
 *
 * The feature that makes `graph_events` the source of truth replaces the deciding write path with a
 * pure `apply(state, event)` projector, so every merge rule stops being SQL and becomes code. A rule
 * nobody wrote down is a rule the rewrite is free to change — and today the node rules live inside
 * `consolidateEntityRows`: `min(1.0, stored + 0.05)` gated on `recordContribution` returning `true`,
 * a description replaced only when strictly longer, and `staysAdmitted` deciding whether a stored
 * verdict survives. This file pins those three:
 *
 * - **R3** the node confidence is `min(1.0, stored + 0.05)` per NEW contribution: a second document
 *   bumps it, the SAME document re-contributing bumps nothing (the `entity_source_documents`
 *   dedup), and the bump stops at 1.0.
 * - **R4** a node's description is replaced only when strictly longer: an equal-length candidate
 *   loses, an empty one never wins, and a stored NULL reads as the empty string.
 * - **R5** verdict precedence on a node: a stored acceptance is never downgraded by a later refusal,
 *   a stored rejection IS upgraded when a later ingest admits the identity (with the type, and with
 *   the reason and offending type cleared), and two refusals keep the FIRST one's reason.
 *
 * ## How they are observed
 *
 * Only through the public write path — `registerDocumentRow` → `consolidateEntityRows` → the
 * relationship pass — and then by reading the columns back. No assertion here touches internal
 * storage, and no rule is restated in the test: the documents and the expected graph are the shared
 * table in `kg-merge-rule-cases.ts`, which the projector's tests (T4) will be measured against. A
 * change of rule turns a case red; `odd/tasks/kg-event-sourced-graph.md` records the mutation that
 * was measured for each one.
 *
 * The edge half of the table lives in `kg-merge-rules-relationships.test.ts`, because the two halves
 * pin rules that share no statement and the house limit is 399 lines per file.
 */
import { afterAll, describe, expect, it } from "vitest";

import { suiteDatabase } from "../testing/suite-database.js";
import { casesFor, expectedOf, mergeRuleDriver } from "./kg-merge-rule-cases.js";

/** This process's database, and the gate for the block below. */
const probe = await suiteDatabase("The node merge-rule pins need a Postgres database.");

/** The observer for this process's database, and the fixtures it owns. */
const driver = mergeRuleDriver(probe.url);

afterAll(async () => {
  if (probe.skipReason === false) await driver.dropFixtureStacks();
});

describe.skipIf(probe.skipReason !== false)("the node merge rules (R3, R4, R5)", () => {
  for (const ruleCase of casesFor("node")) {
    it(`${ruleCase.rule} — ${ruleCase.title}`, async () => {
      // One case is ONE whole projection: every node (and edge) its Stack ends up holding, on the
      // columns the event log is expected to rebuild. A partial expectation would leave the rest of
      // the projection free to drift.
      expect(await driver.observeCase(ruleCase)).toEqual(expectedOf(ruleCase));
    });
  }
});
