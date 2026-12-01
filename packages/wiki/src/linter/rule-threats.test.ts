/**
 * @file packages/wiki/src/linter/rule-threats.test.ts
 * @description The wiki tier axis measured over a REAL lint run: `findingsByThreat` is populated and
 * `untieredCount` is `0`, where production measured `{ }` and `untieredCount === findingCount`.
 *
 * ## What was measured false, and where it is asserted true
 *
 * Every wiki finding used to carry no `threat` at all, because `threatForSeverity` (which invented
 * one from the severity) was deleted and nothing replaced it. A job record therefore published
 * `findingsByThreat: {}` beside `untieredCount === findingCount` on 100% of findings, and a flat
 * list is what a reader saw: a page linking to nothing and a citation to a source the corpus does
 * not hold rendered with the same weight.
 *
 * This file lints a real fixture tree, reduces the findings with the SAME reducer the job record
 * uses (`findingsByThreatOf`), and asserts the two halves of the fix: the buckets are populated, and
 * nothing is left untiered. It also pins that each finding carries the tier its own RULE declared,
 * not merely some tier — a stamped constant would satisfy "non-empty" while saying nothing.
 */

import "../../../../test/fixtures/file-mode.js";
import { rm } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Threat } from "@repo/foundation";

import { findingsByThreatOf } from "../services/ingest/jobs/lint-findings.js";
import { declaredRuleThreats, lint } from "./index.js";
import {
  WIKI_DETERMINISTIC_RULE_IDS,
  WIKI_DETERMINISTIC_THREATS,
  WIKI_UNTIERED_RULE_IDS,
  declaredThreatOf,
  type WikiDeterministicRuleId,
} from "./rule-threats.js";
import { makeLintTempRoot } from "../../../../test/fixtures/lint-temp-root.js";

/** The vocabulary the axis is allowed to use, quoted from `@repo/foundation`. */
const VOCABULARY: readonly Threat[] = ["HIGH", "MEDIUM", "LOW"];

describe("the wiki tier catalogue — total over the deterministic ids, empty for the rest", () => {
  it("declares one valid tier for every deterministic id, and nothing outside the vocabulary", () => {
    expect(Object.keys(WIKI_DETERMINISTIC_THREATS).sort()).toEqual(
      [...WIKI_DETERMINISTIC_RULE_IDS].sort(),
    );
    for (const [rule, threat] of Object.entries(WIKI_DETERMINISTIC_THREATS)) {
      expect(VOCABULARY, rule).toContain(threat);
    }
    // The ids that legitimately assign nothing are NAMED, so a rule that forgot cannot hide among
    // them: the two sets are disjoint and neither is the other's complement by accident.
    for (const untiered of Object.keys(WIKI_UNTIERED_RULE_IDS)) {
      expect(Object.keys(WIKI_DETERMINISTIC_THREATS)).not.toContain(untiered);
      expect(declaredThreatOf(untiered)).toBeUndefined();
    }
    expect(declaredThreatOf("not-a-rule")).toBeUndefined();
  });

  it("wires the registry so every deterministic entry carries its declared tier", () => {
    const declared = declaredRuleThreats();
    const deterministic = declared.filter((entry) => entry.tier === "deterministic");
    const other = declared.filter((entry) => entry.tier !== "deterministic");
    // The counts, as registered: the fence is a compile error, and this is the same fact made
    // visible — a deterministic entry with no threat would be `undefined` here.
    expect(deterministic).toHaveLength(12);
    expect(other).toHaveLength(5);
    for (const entry of deterministic) expect(entry.threat, entry.rule).toBeDefined();
    for (const entry of other) expect(entry.threat, entry.rule).toBeUndefined();
  });
});

describe("the wiki tier axis as measured — a real lint run leaves nothing untiered", () => {
  let fx: Awaited<ReturnType<typeof makeLintTempRoot>>;

  beforeEach(async () => {
    fx = await makeLintTempRoot("rule-threats");
    // A page that links nowhere, two that nothing links to, a citation to a source the corpus does
    // not hold, and a page with no summary: all deterministic states, none of them a judgement.
    await fx.writeConceptPage(
      "lonely-anchor",
      "---\ntitle: Lonely Anchor\nsummary: a page that links to a target nobody wrote\n---\nSee [[Unwritten Target]] and cite ^[missing-source.md].\n",
    );
    await fx.writeConceptPage("unreferenced-one", "---\ntitle: Unreferenced One\n---\nsome body text long enough to not be flagged as empty by the empty-page rule.\n");
    await fx.writeConceptPage("unreferenced-two", "---\ntitle: Unreferenced Two\n---\nanother body of plain text, likewise long enough to escape the empty-page rule.\n");
  });

  afterEach(async () => {
    await rm(fx.root, { recursive: true, force: true });
  });

  it("populates findingsByThreat and reports untieredCount 0", async () => {
    const summary = await lint(fx.root);
    const { counts, untieredCount } = findingsByThreatOf(summary.results);
    expect(summary.results.length).toBeGreaterThan(0);
    // The defect, stated as the two measurements production reported: `counts` was `{}` and
    // `untieredCount` equalled the finding count.
    expect(Object.keys(counts).length).toBeGreaterThan(0);
    expect(untieredCount).toBe(0);
    // The invariant, per run: every finding lands in exactly one of the two halves.
    const counted = Object.values(counts).reduce((sum, value) => sum + (value ?? 0), 0);
    expect(counted + untieredCount).toBe(summary.results.length);
  });

  it("carries each rule's own declared tier, and at more than one level", async () => {
    const summary = await lint(fx.root);
    for (const finding of summary.results) {
      expect(finding.threat, finding.rule).toBe(
        WIKI_DETERMINISTIC_THREATS[finding.rule as WikiDeterministicRuleId],
      );
    }
    const levels = new Set(summary.results.map((finding) => finding.threat));
    // A single level would mean the axis exists and says nothing: this fixture holds a gap (LOW)
    // and a claim its own corpus denies (MEDIUM), and the two must not render alike.
    expect(levels).toEqual(new Set(["LOW", "MEDIUM"]));
  });
});
