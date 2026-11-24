/**
 * @file packages/llmwiki-kg/ts/src/core/lint/finding-id.test.ts
 * @description S24: every finding the composed report serves carries an id derived from its own
 * content, so a reader that never received the finding object can name it and a later accept tool
 * can look one up.
 *
 * ## Why every case runs a real lint over stored rows
 *
 * The id is a property of the REPORT, not of a helper: the thing a caller receives is what
 * `lintKgStack` returns. A case that called the derivation directly would pin a function and leave
 * the composition free to omit the field, which is the failure that matters — an id nobody serves.
 * So each case stores rows, composes the report, and reads the ids off it.
 *
 * ## Why the position case and the content case are two cases
 *
 * "The id is derived from content" is half a claim; the other half is "and not from the finding's
 * index in the array", and each half fails in its own direction. Selling the first without the
 * second would leave an implementation that hashed the index free to pass, and the report's order
 * changes as soon as a second orphan sorts ahead of a finding that did not move at all.
 *
 * ## Why the homonym case is the one that needs `occurrence`
 *
 * Two entities of one Stack may carry one name and two identity keys, and this rule's subject is
 * the NAME — so the two findings are byte-identical in rule, class, subject and message. Without
 * an occurrence counter they would share one id and an accept tool could not tell which row a
 * human meant; with it, the pair is distinguishable and still reproducible, because the scan that
 * assigns the counter runs over the report's own order.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import type { KgAxisFixture } from "../../testing/kg-axis-suite.js";
import { withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import type { KgFinding, KgIdentifiedFinding } from "./findings.js";
import { deriveFindingId, stampFindingIds } from "./finding-id.js";
import { lintKgStack } from "./lint-stack.js";

/** The id format S24 fixes: the `kgf:` prefix and sixteen lowercase hex characters. */
const FINDING_ID = /^kgf:[0-9a-f]{16}$/;

/** Compose the Stack's report and answer its findings, as any consumer receives them. */
async function lint(fixture: KgAxisFixture): Promise<readonly KgIdentifiedFinding[]> {
  return (await lintKgStack(fixture.db, fixture.stackId)).findings;
}

/** The ids of a composition, in the report's own order. */
function idsOf(findings: readonly KgIdentifiedFinding[]): readonly string[] {
  return findings.map((finding) => finding.id);
}

/** The subjects of a composition, in the report's own order. */
function subjectsOf(findings: readonly KgIdentifiedFinding[]): readonly string[] {
  return findings.map((finding) => finding.subject);
}

/**
 * Every finding carries an id in the pinned format.
 *
 * Stated in the cases that compare ids as well as in the format case, because `undefined` equals
 * `undefined`: a pair of id comparisons alone would pass over a report that served no id at all.
 *
 * @param findings - The composition whose ids are checked.
 */
function expectPinnedIds(findings: readonly KgIdentifiedFinding[]): void {
  for (const finding of findings) expect(finding.id).toMatch(FINDING_ID);
}

/** Rename one stored entity, the way an ingest write replaces a spelling. */
async function rename(fixture: KgAxisFixture, from: string, to: string): Promise<void> {
  await fixture.client`
    update ontology_entities set name = ${to}
    where stack_id = ${fixture.stackId} and name = ${from}`;
}

describe("S24 — the id a finding carries", () => {
  it("gives every finding of a real lint an id in the one format the spec fixes", async () => {
    await withKgAxisFixture("finding-id-format", async (fixture) => {
      await fixture.entities([{ name: "Billing Service" }, { name: "Ledger" }]);

      const findings = await lint(fixture);

      expect(findings).toHaveLength(2);
      expectPinnedIds(findings);
    });
  });

  it("returns the identical id sequence on two consecutive runs over unchanged data", async () => {
    await withKgAxisFixture("finding-id-determinism", async (fixture) => {
      await fixture.entities([{ name: "Ledger" }, { name: "Billing Service" }, { name: "Gateway" }]);

      const findings = await lint(fixture);
      const first = idsOf(findings);
      const second = idsOf(await lint(fixture));

      expect(first).toHaveLength(3);
      expect(new Set(first).size).toBe(3);
      expectPinnedIds(findings);
      expect(second).toEqual(first);
    });
  });
});

describe("S24 — two findings with identical content", () => {
  it("gives two content-identical findings two ids, and reproduces both on a second run", async () => {
    await withKgAxisFixture("finding-id-homonym", async (fixture) => {
      await fixture.entities([
        { name: "Jordan", identityKey: "jordan#ctx:legal" },
        { name: "Jordan", identityKey: "jordan#ctx:finance" },
      ]);

      const first = await lint(fixture);
      const second = await lint(fixture);

      expect(first.map((finding) => [finding.rule, finding.class, finding.subject])).toEqual([
        ["kg.orphan-entity", "entity", "Jordan"],
        ["kg.orphan-entity", "entity", "Jordan"],
      ]);
      expect(first[0]?.message).toBe(first[1]?.message);
      expectPinnedIds(first);
      expect(first[0]?.id).not.toBe(first[1]?.id);
      expect(idsOf(second)).toEqual(idsOf(first));
    });
  });
});

describe("S24 — an id derived from content, not from position", () => {
  it("keeps a finding's id when another finding is composed ahead of it", async () => {
    await withKgAxisFixture("finding-id-position", async (fixture) => {
      await fixture.entities([{ name: "Mango" }, { name: "Zebra" }]);
      const before = await lint(fixture);

      await fixture.entities([{ name: "Aaa" }]);
      const after = await lint(fixture);

      expect(subjectsOf(before)).toEqual(["Mango", "Zebra"]);
      expect(subjectsOf(after)).toEqual(["Aaa", "Mango", "Zebra"]);
      expectPinnedIds(before);
      expectPinnedIds(after);
      expect(after[1]?.id).toBe(before[0]?.id);
      expect(after[2]?.id).toBe(before[1]?.id);
    });
  });

  it("changes the id when the content at the same index changes", async () => {
    await withKgAxisFixture("finding-id-content", async (fixture) => {
      await fixture.entities([{ name: "Mango" }, { name: "Zebra" }]);
      const before = await lint(fixture);

      await rename(fixture, "Mango", "Mango Prime");
      const after = await lint(fixture);

      expect(subjectsOf(before)).toEqual(["Mango", "Zebra"]);
      expect(subjectsOf(after)).toEqual(["Mango Prime", "Zebra"]);
      expectPinnedIds(before);
      expectPinnedIds(after);
      expect(after[0]?.id).not.toBe(before[0]?.id);
      expect(after[1]?.id).toBe(before[1]?.id);
    });
  });
});

describe("the engine a finding names, and the id it cannot move", () => {
  /**
   * The id this exact content earned on the base of this branch, measured there rather than here.
   *
   * A comparison of two derivations proves only that the hash ignores one field; it would still
   * pass if the hash input itself moved. This literal is what pins identity to the id the base
   * derived, so an existing human acceptance that named this finding keeps naming it.
   */
  const PINNED_ID = "kgf:eeffd0606d16a349";

  it("gives the identical kgf: id, the one the base derived, to the same content under either engine", () => {
    const content: Omit<KgFinding, "engine"> = {
      rule: "kg.type-undeclared",
      severity: "warning",
      tier: "deterministic",
      class: "entity",
      subject: "Widget",
      message: 'entity type "Widget" is not declared in the index ontology',
      assumption: "closed-world",
    };
    const semantic: KgFinding = { ...content, engine: "semantic" };
    const deterministic: KgFinding = { ...content, engine: "deterministic" };

    expect(deriveFindingId("stack-1", semantic, 0)).toMatch(FINDING_ID);
    expect(deriveFindingId("stack-1", semantic, 0)).toBe(PINNED_ID);
    expect(deriveFindingId("stack-1", deterministic, 0)).toBe(PINNED_ID);
    expect(deriveFindingId("stack-1", semantic, 0)).toBe(
      deriveFindingId("stack-1", deterministic, 0),
    );
    expect(stampFindingIds("stack-1", [semantic])[0]?.id).toBe(PINNED_ID);
    expect(stampFindingIds("stack-1", [deterministic])[0]?.id).toBe(PINNED_ID);
  });
});

describe("S24 — the canonical array the id hashes", () => {
  it("hashes the canonical array the spec names, not some other spelling of it", async () => {
    await withKgAxisFixture("finding-id-derivation", async (fixture) => {
      await fixture.entities([{ name: "Ledger" }]);

      const [finding] = await lint(fixture);
      if (finding === undefined) throw new Error("the fixture stored no finding");

      const canonical = [
        fixture.stackId,
        finding.rule,
        finding.class,
        finding.subject,
        finding.message,
        0,
      ];
      const digest = createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex");

      expect(finding.id).toBe(`kgf:${digest.slice(0, 16)}`);
    });
  });
});
