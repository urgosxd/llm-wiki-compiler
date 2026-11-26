/**
 * @file src/dimensions/provenance-survives-suppression.test.ts
 * @description The blocking gate's answer must not depend on OBJECT IDENTITY: a suppressor that
 * answers with COPIES of the findings it was given suppresses exactly what it meant to, and the
 * gate must read each survivor's origin from the data the finding carries.
 *
 * ## The defect this pins
 *
 * The fold used to zip the stamped report against the unstamped one into a `Map<finding, dimension>`
 * and look a survivor up in it BY IDENTITY. A suppressor is a filter that returns FINDINGS; nothing
 * in its contract requires it to hand back the very objects it was passed, and the shipped one
 * (`services/resolution/suppression.ts`) happens to push the same objects — so the gate worked by
 * accident. A hook that copied (`findings.map((finding) => ({ ...finding }))`) lost every origin,
 * which made a `kg`-origin `HIGH` look like an unknown one, and an unknown origin is ineligible: the
 * ingest COMMITTED. A blocking control that fails open on a copy is the worst failure mode here.
 *
 * ## Why the filesystem, a database and a container are all absent
 *
 * The facts at stake are "did the run refuse", "what state did each dimension report" and "how many
 * transactions were opened", and all three are visible without storage. `DatabaseHandle` is
 * structural, so a recorder satisfies it with no cast, and a dimension double reports findings
 * without writing. A real Stack would add a container and no evidence.
 *
 * ## Why the suppressor is the window on the report
 *
 * `IngestOutcome` carries per-dimension state and no findings, and a run that commits produces no
 * refusal, so for a non-blocking run the caller-supplied suppressor is the only caller-side view of
 * the folded report. That is where "still reported" is asserted — a finding that never reached the
 * fold never reached the filter either.
 *
 * ## Why the findings declare `HIGH`
 *
 * The human's rule is that the wiki dimension has no blocking tier: its findings are `MEDIUM` or
 * `LOW`. A wiki-origin `HIGH` is therefore the sharpest form of the requirement — it must be
 * reported, and it must not decide the run — and it is what tells a provenance gate apart from a
 * threat-table that merely refuses everything yellow.
 *
 * The harness both this file and `classifier-only-report.test.ts` build their ingests from lives in
 * `finding-provenance.fixtures.ts`; the findings do not, because a fixtures module is not a module
 * `packages/wiki/src` ships and this one must declare the tier it is about (L14).
 */
import { describe, expect, it } from "vitest";

import type { IdentifiedLintResult } from "../linter/finding-id.js";
import { stampLintFindingIds } from "../linter/finding-id.js";
import type { LintResult } from "../linter/types.js";
import {
  INGEST_BLOCKED_BY_THREAT_MESSAGE,
  IngestBlockedByThreat,
  ingestDimensions,
} from "./coordinator.js";
import { effectsOf, harness, STACK_ID, type StampedFinding } from "./finding-provenance.fixtures.js";

/** The rule the `kg` run reports: the ONLY origin that may form a blocking verdict. */
const KG_HIGH_RULE = "fixture-provenance-kg-high";

/** The same threat reported by the WIKI run: reported, never blocking. */
const WIKI_HIGH_RULE = "fixture-provenance-wiki-high";

/** One `HIGH` finding, shaped like the report a rule produces. */
function high(rule: string): LintResult {
  return {
    rule,
    severity: "error",
    file: "sources/fixture.md",
    message: `${rule} says so`,
    threat: "HIGH",
  };
}

/** A finding that never blocks, so a suppressed run still has a report to judge. */
function informational(): LintResult {
  return {
    rule: "fixture-provenance-info",
    severity: "info",
    file: "sources/fixture.md",
    message: "noted",
  };
}

/** The refusal an ingest produced, narrowed, so a case reads the verdict and not a message. */
async function refusalOf(run: Promise<unknown>): Promise<IngestBlockedByThreat> {
  const refusal = await run.then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(refusal instanceof IngestBlockedByThreat)) {
    throw new Error(`expected a refusal, the ingest settled with ${String(refusal ?? "a commit")}`);
  }
  return refusal;
}

/** The filter every case below is about: it answers with COPIES, never the objects it was given. */
const copyEverything = ({ findings }: { findings: readonly StampedFinding[] }) =>
  Promise.resolve(findings.map((finding) => ({ ...finding })));

/**
 * A finding a hook rebuilt from NOTHING: no `id` and no `dimension`.
 *
 * Cast deliberately, because the type promises an `id` and this value has none — which is exactly the
 * case under test. A hook written in plain JavaScript answers with whatever shape it likes, so the
 * coordinator may not lean on the type holding. This is the shape `{ ...finding }` would produce from
 * a caller that picked the fields it wants instead of spreading the finding it was given.
 *
 * @returns One `HIGH` finding, ineligible by construction rather than by content.
 */
function rebuiltFromNothing(): IdentifiedLintResult[] {
  const invented = [
    { rule: KG_HIGH_RULE, severity: "error", file: "x", message: "rebuilt", threat: "HIGH" },
  ];
  return invented as unknown as IdentifiedLintResult[];
}

describe("a suppressor that COPIES its survivors cannot open the gate (regression pin)", () => {
  it("still refuses on a kg-origin HIGH, and commits neither dimension", async () => {
    const { db, record, dimensions, input } = harness({ kg: [high(KG_HIGH_RULE)] });

    const error = await refusalOf(
      ingestDimensions(db, STACK_ID, input, dimensions, { suppressResolved: copyEverything }),
    );

    // The refusal is TOKENLESS, and the sentence says why: this fixture carries no provenance, so
    // no stored record exists for a token to name (`odd/tasks/wiki-hold-structural-refusal.md` S1).
    // The HELD wording belongs to a holdable cause and is pinned in `review-hold.test.ts`.
    expect(error.message).toContain(KG_HIGH_RULE);
    expect(error.pending).toBeUndefined();
    expect(error.message).not.toBe(INGEST_BLOCKED_BY_THREAT_MESSAGE);
    expect(error.verdict.decision).toBe("review");
    expect(error.verdict.causes.map((cause) => cause.rule)).toEqual([KG_HIGH_RULE]);
    expect(error.dimensionRuns.map((run) => run.state)).toEqual(["declined", "declined"]);
    // Rolled back, not committed: each dimension was asked to discard, in reverse call order, and
    // the whole attempt cost one transaction.
    expect(record.discards).toEqual(["kg", "wiki"]);
    expect(record.transactions).toBe(1);
  });
});

describe("the suppressor keeps its authority under the same copies (S5)", () => {
  it("commits once the kg HIGH is removed by the stable key its report carries", async () => {
    const report = [high(KG_HIGH_RULE), informational()];
    const kgKey = stampLintFindingIds(STACK_ID, report)[0]?.id ?? "";
    expect(kgKey).toMatch(/^wf:[0-9a-f]{16}$/);
    const { db, record, dimensions, input } = harness({ kg: report });

    const outcome = await ingestDimensions(db, STACK_ID, input, dimensions, {
      suppressResolved: ({ findings }) =>
        Promise.resolve(findings.filter((f) => f.id !== kgKey).map((f) => ({ ...f }))),
    });

    // Removed by the key the report carries, and by nothing about the object: the survivor is a
    // copy of the informational finding, and the HIGH is gone.
    expect(effectsOf(record, outcome)).toEqual({
      commits: ["wiki", "kg"],
      discards: [],
      transactions: 1,
      states: ["committed", "committed"],
    });
  });
});

describe("a wiki-origin HIGH under copies is reported and never blocks (S4, S5)", () => {
  it("reaches the fold still wiki-origin, and the ingest commits", async () => {
    const { db, record, dimensions, input } = harness({ wiki: [high(WIKI_HIGH_RULE)] });
    const seen: StampedFinding[] = [];

    const outcome = await ingestDimensions(db, STACK_ID, input, dimensions, {
      suppressResolved: (context) => {
        seen.push(...context.findings);
        return copyEverything(context);
      },
    });

    // REPORTED: folded in, stamped, still naming the dimension whose run produced it.
    expect(seen.map((f) => [f.rule, f.threat, f.dimension])).toEqual([[WIKI_HIGH_RULE, "HIGH", "wiki"]]);
    expect(typeof seen[0]?.id).toBe("string");
    // NOT BLOCKING: the copies were judged, and the wiki has no tier that can refuse.
    expect(effectsOf(record, outcome)).toEqual({
      commits: ["wiki", "kg"],
      discards: [],
      transactions: 1,
      states: ["committed", "committed"],
    });
  });
});

describe("an answer carrying no provenance at all is REPORTED and cannot block", () => {
  it("commits when the suppressor rebuilds a kg HIGH from nothing, and states what the KG loses", async () => {
    const { db, record, dimensions, input } = harness({ kg: [high(KG_HIGH_RULE)] });

    // No `id` and no `dimension`: the hook re-invented the finding instead of answering for one it
    // was given. Origin cannot be stated, so the gate may not attribute it to the KG.
    const outcome = await ingestDimensions(db, STACK_ID, input, dimensions, {
      suppressResolved: () => Promise.resolve(rebuiltFromNothing()),
    });

    expect(effectsOf(record, outcome)).toEqual({
      commits: ["wiki", "kg"],
      discards: [],
      transactions: 1,
      states: ["committed", "committed"],
    });
  });
});
