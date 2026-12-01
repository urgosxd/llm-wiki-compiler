/**
 * @file test/services/ingest-job-lint-findings.test.ts
 * @description A settled job carries the FINDINGS themselves, per dimension, already ordered and
 * already capped — and the page it carries owes its own count an exact reconciliation.
 *
 * ## Why the record needed a second field instead of a wider bucket
 *
 * `byDimension[d]` answers "how much did this dimension find"; it cannot answer "which findings".
 * A count is not a list, and a client that renders a panel has to name the rule, the threat and the
 * place. So the page arrives beside the bucket rather than inside it, and the bucket keeps the
 * meaning it already had.
 *
 * ## What is asserted here, and where each assertion is allowed to live
 *
 * The reconciliation `findings.length + omittedCount === byDimension[d].findingCount` is asserted
 * HERE and in any client that reads the field, never in the producer: a producer that throws on a
 * reporting inconsistency turns a wrong panel into a lost ingest. The deliberately broken leg at the
 * bottom is what proves this is a guard and not a sentence.
 *
 * The rest is the producer's own contract: ordering before capping (a client that sorts a capped
 * list shows the first fifty that arrived, then sorted), `threat` COPIED when the finding declares
 * one and ABSENT when it declares none (never a filled-in default), and a page key that is ABSENT —
 * never an empty page — for a dimension that did not run.
 *
 * ## The harness comes from one fixture
 *
 * `test/fixtures/ingest-job-run.ts` supplies the module doubles, the dimension doubles, the scratch
 * project root and the run itself. A copy per suite would be a second definition of how a job runs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dimensionNamed,
  fixtureFinding,
  jobOf,
  lintOf,
  pageOf,
  releaseScratchRoots,
  runJob,
} from "../fixtures/ingest-job-run.js";
import { MAX_FINDINGS_PER_DIMENSION } from "../../packages/wiki/src/services/ingest/jobs/lint-findings.js";
import type {
  DimensionFindingsPage,
  IngestJob,
  JobLintFinding,
  JobLintState,
} from "../../packages/wiki/src/services/ingest/jobs/types.js";
import type { DimensionName } from "../../packages/wiki/src/dimensions/types.js";
import type { LintResult } from "../../packages/wiki/src/linter/types.js";

/** The page keys the record carries, so absence is stated as a key set and not only as `undefined`. */
function pageKeys(state: JobLintState): readonly string[] {
  return Object.keys(state.findingsByDimension ?? {});
}

/**
 * The reconciliation one page owes its own bucket's count, asserted over a whole record.
 *
 * TEST-LOCAL, and never in the producer (S5): the invariant is a reader's check. `truncated` is
 * tied to `omittedCount` here too, because a page that says it dropped something without saying how
 * much cannot render "showing the kept count of N".
 *
 * @param state - The record a job carries, or a deliberately corrupted copy of one.
 */
function assertPagesReconcile(state: JobLintState): void {
  for (const dimension of pageKeys(state) as DimensionName[]) {
    const page = pageOf(state, dimension) as DimensionFindingsPage;
    const counted = state.byDimension?.[dimension]?.findingCount;
    const measured = `${dimension}: ${page.findings.length} + ${page.omittedCount}`;
    expect(page.findings.length + page.omittedCount, measured).toBe(counted);
    expect(page.truncated, `${dimension} truncated`).toBe(page.omittedCount > 0);
  }
}

/** One finding a case declares, so a case states a rule, a threat, a file and a line in one place. */
function finding(rule: string, extra: Partial<LintResult> = {}): LintResult {
  return { rule, severity: "error", file: "sources/note.md", message: `${rule} says so`, ...extra };
}

/**
 * The rule name `manyFindings` gives the finding at `index`.
 *
 * Zero-padded to FOUR digits because the cap is four digits: a three-digit pad stops sorting
 * numerically the moment a fixture crosses 999 findings, and every ordering assertion in this suite
 * reads that order. A case builds its expected names through this function rather than spelling
 * them, so the width and the cap move together.
 *
 * @param index - The finding's position in the generated batch.
 * @returns The rule name that position carries.
 */
function ruleOf(index: number): string {
  return `kg.finding-${String(index).padStart(4, "0")}`;
}

/**
 * `count` findings over one `kg` double, one rule each, zero-padded so code-unit order is numeric.
 *
 * `severeAt` is the index of the one finding declared more grave than its severity, and a case puts
 * it LAST in insertion order on purpose: a cap applied before ordering would drop it.
 *
 * @param count - How many findings the double reports.
 * @param severeAt - The index raised to `MEDIUM`, or `-1` for none.
 * @returns The findings, all of them UNTIERED unless the index names one.
 */
function manyFindings(count: number, severeAt = -1): readonly LintResult[] {
  return Array.from({ length: count }, (_unused, index) =>
    finding(ruleOf(index), {
      line: index + 1,
      ...(index === severeAt ? { threat: "MEDIUM" } : {}),
    }),
  );
}

/**
 * Assert the trimmed shape a page carries for a finding that declares NO tier.
 *
 * The key set is the assertion that cannot go vacuous as the type shrinks, which is what a
 * `"subject" in entry` check did: `threat` is ABSENT here because the finding assigned none, and
 * absence is the statement this record makes rather than a filled-in default.
 *
 * @param entry - One finding the producer emitted into a page.
 */
function expectNoThreatKey(entry: JobLintFinding): void {
  expect(Object.hasOwn(entry, "threat")).toBe(false);
  expect(Object.keys(entry).sort()).toEqual(["file", "message", "rule", "severity"]);
}

/**
 * The record a run produces for a `kg` bucket holding exactly these findings.
 *
 * @param findings - The findings the `kg` double reports.
 * @returns The settled job's lint record.
 */
async function kgLintOf(findings: readonly LintResult[]): Promise<JobLintState> {
  return lintOf(jobOf(await runJob([dimensionNamed("wiki"), dimensionNamed("kg", { findings })])));
}

/**
 * The record a run produces for a `kg` batch of `count` generated findings.
 *
 * @param count - How many findings to generate.
 * @returns The settled job's lint record.
 */
async function kgLintOfCount(count: number): Promise<JobLintState> {
  return kgLintOf(manyFindings(count));
}

/**
 * The page the real producer emits for a `kg` bucket holding exactly these findings.
 *
 * @param findings - The findings the `kg` double reports.
 * @returns The page the record carries for `kg`.
 */
async function kgPageOf(findings: readonly LintResult[]): Promise<DimensionFindingsPage> {
  return pageOf(await kgLintOf(findings), "kg") as DimensionFindingsPage;
}

/** The page the real producer emits for a `wiki` bucket holding exactly these findings. */
async function wikiPageOf(findings: readonly LintResult[]): Promise<DimensionFindingsPage> {
  const lint = lintOf(
    jobOf(await runJob([dimensionNamed("wiki", { findings }), dimensionNamed("kg")])),
  );
  return pageOf(lint, "wiki") as DimensionFindingsPage;
}

beforeEach(() => {
  vi.stubEnv("AKS_DATABASE_URL", "postgres://fake.invalid:5432/fake");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await releaseScratchRoots();
});

describe("a settled job carries the findings themselves (S1, S7)", () => {
  it("emits a page per dimension that ran, and the page owes its bucket's count", async () => {
    const lint = lintOf(
      jobOf(
        await runJob(
          [
            dimensionNamed("wiki"),
            dimensionNamed("kg", { findings: [fixtureFinding("fixture-kg-threat", "MEDIUM")] }),
          ],
          () => [fixtureFinding("fixture-classifier-threat", "MEDIUM")],
        ),
      ),
    );

    // The trimmed shape, exactly: no `id`, no `tier`, no `engine`, no `confidence`. A list needs
    // none of them, and a whole-record pin is how their return would be noticed.
    expect(pageOf(lint, "kg")).toStrictEqual({
      findings: [
        {
          rule: "fixture-kg-threat",
          severity: "error",
          threat: "MEDIUM",
          message: "fixture-kg-threat says so",
          file: "sources/note.md",
        },
      ],
      truncated: false,
      omittedCount: 0,
    });
    // The kg lane measured: its lint finished, so the STATE that carries the count says so. The
    // completeness claim lives with the count and never on the page beside it.
    expect(lint.byDimension?.kg?.measurement).toStrictEqual({ status: "complete" });
    expect(lint.byDimension?.wiki?.measurement).toStrictEqual({ status: "complete" });
    expect(pageOf(lint, "wiki")?.findings.map((entry) => entry.rule)).toEqual([
      "fixture-classifier-threat",
    ]);
    assertPagesReconcile(lint);
  }, 30_000);
});

describe("a finding that declares no tier is COUNTED, never dressed in one", () => {
  it("omits the threat key and accounts for the finding in untieredCount", async () => {
    // The pin this case used to be asserted the opposite of: an `error` finding with no declared
    // threat arrived as `LOW`, which is a tier no rule chose. It now arrives with NO key at all —
    // never `threat: undefined` — and the record accounts for it in `untieredCount` instead.
    const lint = lintOf(
      jobOf(await runJob([dimensionNamed("wiki"), dimensionNamed("kg", { findings: [finding("kg.severity-only")] })])),
    );
    expectNoThreatKey((pageOf(lint, "kg") as DimensionFindingsPage).findings[0] ?? {});
    // Counted, not dropped: the bucket's map has no key at all, which is what says no tier was
    // observed, and the finding is accounted for in the untiered total beside it.
    expect(lint.byDimension?.kg?.findingsByThreat).toEqual({});
    expect(lint.byDimension?.kg?.untieredCount).toBe(1);
    expect(lint.byDimension?.kg?.findingCount).toBe(1);
  }, 30_000);
});

describe("the producer orders before it caps (S3)", () => {
  it("ranks threat descending, then rule ascending by CODE UNIT", async () => {
    // `B` sorts before `b` by code unit and AFTER it under a locale collation, which is exactly the
    // difference this leg pins. The wiki bucket is the one that can hold a `HIGH` without refusing.
    const page = await wikiPageOf([
      finding("b.low"),
      finding("B.low"),
      finding("z.medium", { threat: "MEDIUM" }),
      finding("m.high", { threat: "HIGH" }),
    ]);
    expect(page.findings.map((entry) => entry.rule)).toEqual([
      "m.high",
      "z.medium",
      "B.low",
      "b.low",
    ]);
  }, 30_000);

  it("breaks a rule tie by file, and the wire carries exactly one substrate key", async () => {
    const page = await kgPageOf([
      finding("kg.tie", { file: "sources/note.md" }),
      finding("kg.tie", { file: "sources/a.md" }),
    ]);
    expect(page.findings.map((entry) => entry.file)).toEqual(["sources/a.md", "sources/note.md"]);
    // The trimmed shape, stated as its whole key set: there is no third substrate member that could
    // be absent, because the record declares none. A key set is the assertion that cannot go vacuous
    // as the type shrinks, which is what a `"subject" in entry` check did.
    expectNoThreatKey(page.findings[0] ?? {});
  }, 30_000);

  it("sorts an UNTIERED finding AFTER one that declares LOW", async () => {
    // At base threatOf filled LOW, so both shared rank 2 and the rule key decided.
    // Rank 3 must now outrank a declared LOW, which the rule names are chosen to
    // expose: a.untiered would WIN the tie under the old code.
    const page = await wikiPageOf([finding("a.untiered"), finding("z.low", { threat: "LOW" })]);
    expect(page.findings.map((entry) => entry.rule)).toEqual(["z.low", "a.untiered"]);
    expect(Object.hasOwn(page.findings[0] ?? {}, "threat")).toBe(true);
    expect(Object.hasOwn(page.findings[1] ?? {}, "threat")).toBe(false);
  }, 30_000);
});

describe("the substrate the wire carries (S1)", () => {
  it("copies a graph finding's packed substrate into file and never decomposes it", async () => {
    // `portFindings` (`packages/wiki/src/dimensions/kg/index.ts`) hands a graph finding to this port
    // as `file: "<class>:<subject>"`. That producer needs a real database, so it is NOT reachable from
    // this harness: the fixture's dimension double reports the `LintResult` a case declares. What is
    // pinned here is this layer's half — the packed value is copied verbatim and no `class`/`subject`
    // key is invented from it.
    const page = await kgPageOf([finding("kg.type-undeclared", { file: "entity:Ada Lovelace" })]);
    expect(page.findings[0]?.file).toBe("entity:Ada Lovelace");
    expectNoThreatKey(page.findings[0] ?? {});
  }, 30_000);
});

describe("the cap VALUE is pinned, so moving it is a decision and never a drift (S10, S3-bis)", () => {
  it("pins MAX_FINDINGS_PER_DIMENSION to 1000, the one constant both capped lists read", () => {
    // ONE assertion covers BOTH capped lists, and that is a reading of the producer rather than a
    // hope: `findingsPageOf` caps the findings page at `lint-findings.ts:253` and
    // `contradictionsStateOf` caps the non-grave `reported` list at `lint-findings.ts:372`, and each
    // reads THIS constant — there is no second `reported` cap to pin beside it.
    //
    // The teeth are FUTURE-facing: 1000 holds today, so this passes on arrival. What it buys is that a
    // change to the cap turns RED, which is the moment three other places owe an update — the spec
    // (S10 and S3-bis in `odd/tasks/semantic-findings-in-job.md`) and the byte cost stated in
    // `docs/ingest-lint-contract.md` — so the edit is deliberate instead of a quiet drift.
    //
    // Every other case in this suite builds its fixtures FROM this constant instead of spelling the
    // number, which is what keeps the truncation cases actually crossing the cap when it moves. That
    // property is exactly why this assertion has to exist: nothing else here would notice the value
    // changing, and nothing else would refuse the change that forgets its documents.
    expect(MAX_FINDINGS_PER_DIMENSION).toBe(1000);
  });
});

describe("the cap drops the tail of the ORDER, never the tail of the arrival (S4)", () => {
  it("keeps the 5 HIGH findings that arrived LAST, which a slice-then-sort would drop", async () => {
    // The severity is in the TAIL of the input array, so a page built by `slice` before `sort` loses
    // every one of them: the cap would be keeping the least grave of what happened to arrive first.
    // The WIKI bucket is used because it can hold a `HIGH` without refusing the run.
    // The batch is derived from the cap — 50 past it — so the dropped tail stays a NON-ZERO number
    // this case asserts, instead of a page that fits and truncates nothing.
    const batch = MAX_FINDINGS_PER_DIMENSION + 50;
    const declared = manyFindings(batch).map((entry, index) =>
      index < batch - 5 ? entry : { ...entry, threat: "HIGH" as const },
    );
    const page = await wikiPageOf(declared);
    expect([page.findings.length, page.omittedCount, page.truncated]).toEqual([
      MAX_FINDINGS_PER_DIMENSION,
      50,
      true,
    ]);
    expect(page.findings.slice(0, 5).map((entry) => entry.threat)).toEqual([
      "HIGH",
      "HIGH",
      "HIGH",
      "HIGH",
      "HIGH",
    ]);
    expect(page.findings.slice(0, 5).map((entry) => entry.rule)).toEqual([
      ruleOf(batch - 5),
      ruleOf(batch - 4),
      ruleOf(batch - 3),
      ruleOf(batch - 2),
      ruleOf(batch - 1),
    ]);
  }, 60_000);
});

describe(`the cap flips at exactly ${MAX_FINDINGS_PER_DIMENSION} (S4)`, () => {
  it("flips exactly at the cap boundary, with the invariant holding on both", async () => {
    // The boundary is asserted on both sides, because an off-by-one in either direction still reads
    // as "capped" on the far side: the cap must arrive WHOLE, and one more must lose exactly one.
    const runOf = async (count: number) =>
      lintOf(
        jobOf(
          await runJob([
            dimensionNamed("wiki"),
            dimensionNamed("kg", { findings: manyFindings(count) }),
          ]),
        ),
      );
    const shape = (state: JobLintState) => {
      const page = pageOf(state, "kg") as DimensionFindingsPage;
      return [page.findings.length, page.omittedCount, page.truncated];
    };
    const atCap = await runOf(MAX_FINDINGS_PER_DIMENSION);
    const overCap = await runOf(MAX_FINDINGS_PER_DIMENSION + 1);
    expect(shape(atCap)).toEqual([MAX_FINDINGS_PER_DIMENSION, 0, false]);
    expect(shape(overCap)).toEqual([MAX_FINDINGS_PER_DIMENSION, 1, true]);
    assertPagesReconcile(atCap);
    assertPagesReconcile(overCap);
  }, 90_000);

  it(`keeps the most severe ${MAX_FINDINGS_PER_DIMENSION} of ${MAX_FINDINGS_PER_DIMENSION + 50}, capped AFTER ordering`, async () => {
    // The `MEDIUM` is LAST by insertion order and FIRST by rank: a cap applied before ordering
    // would drop it, which is the defect this case exists to catch.
    const page = await kgPageOf(manyFindings(MAX_FINDINGS_PER_DIMENSION + 50, MAX_FINDINGS_PER_DIMENSION + 49));
    expect(page.findings.length).toBe(MAX_FINDINGS_PER_DIMENSION);
    expect(page.truncated).toBe(true);
    expect(page.omittedCount).toBe(50);
    expect(page.findings[0]?.rule).toBe(ruleOf(MAX_FINDINGS_PER_DIMENSION + 49));
    expect(page.findings[1]?.rule).toBe(ruleOf(0));
    // The last entry the cap KEPT of the ordered list — and it is NOT the severe one.
    expect(page.findings.at(-1)?.rule).toBe(ruleOf(MAX_FINDINGS_PER_DIMENSION - 2));
  }, 60_000);
});

describe("the page reconciles with its own count (S5)", () => {
  it("holds on a page that fits, where omittedCount is 0", async () => {
    const lint = await kgLintOfCount(3);
    expect(pageOf(lint, "kg")?.omittedCount).toBe(0);
    expect(pageOf(lint, "kg")?.truncated).toBe(false);
    assertPagesReconcile(lint);
  }, 30_000);

  it("holds on a page over the cap and states the pair a client renders", async () => {
    const lint = await kgLintOfCount(MAX_FINDINGS_PER_DIMENSION + 50);
    const page = pageOf(lint, "kg") as DimensionFindingsPage;
    // "Showing the kept count of N": the two members and the authoritative count, asserted together
    // so a page that fits alone cannot satisfy this case.
    expect([page.findings.length, page.omittedCount, lint.byDimension?.kg?.findingCount]).toEqual([
      MAX_FINDINGS_PER_DIMENSION,
      50,
      MAX_FINDINGS_PER_DIMENSION + 50,
    ]);
    assertPagesReconcile(lint);
  }, 60_000);

  it("goes RED when a page drops an entry without adjusting omittedCount", async () => {
    const lint = await kgLintOfCount(MAX_FINDINGS_PER_DIMENSION + 50);
    // The uncorrupted record passes, so the RED below is the corruption and not a broken guard.
    expect(() => assertPagesReconcile(lint)).not.toThrow();
    const page = pageOf(lint, "kg") as DimensionFindingsPage;
    const broken = { ...page, findings: page.findings.slice(0, -1) };
    const corrupted: JobLintState = {
      ...lint,
      findingsByDimension: { ...lint.findingsByDimension, kg: broken },
    };
    expect(() => assertPagesReconcile(corrupted)).toThrow(
      new RegExp(`kg: ${MAX_FINDINGS_PER_DIMENSION - 1} \\+ 50`),
    );
  }, 60_000);
});

describe("the refusal arm is asymmetric by construction (S6)", () => {
  it("carries a wiki page that is empty because only the causes were passed", async () => {
    const lint = lintOf(
      jobOf(
        await runJob([
          dimensionNamed("wiki", { findings: [finding("fixture-wiki-high", { threat: "HIGH" })] }),
          dimensionNamed("kg", { findings: [fixtureFinding("fixture-kg-threat", "HIGH")] }),
        ]),
      ),
    );
    expect(lint.verdict).toBe("review");
    // The wiki double DID report a `HIGH` here, and the refusal path carries `verdict.causes` only
    // — the blocking-eligible subset. So this page is empty by CONSTRUCTION, not because the wiki
    // found nothing. Pinned as the declared asymmetry; not fixed.
    expect(pageOf(lint, "wiki")).toStrictEqual({
      findings: [],
      truncated: false,
      omittedCount: 0,
    });
    // The claim that page makes is on its BUCKET, which is the object a panel reads.
    expect(lint.byDimension?.wiki?.measurement).toStrictEqual({ status: "complete" });
    expect(pageOf(lint, "kg")?.findings.map((entry) => entry.rule)).toEqual(["fixture-kg-threat"]);
    assertPagesReconcile(lint);
  }, 30_000);
});

describe("a dimension that did not run has no page at all (S2)", () => {
  it("omits the key instead of writing an empty page", async () => {
    vi.stubEnv("LLMWIKI_DIMENSIONS", "wiki");
    const lint = lintOf(jobOf(await runJob([dimensionNamed("wiki")])));
    expect(lint.byDimension?.kg?.skippedReason).toBe("disabled");
    // ABSENT, spelled twice: no page object, and no key on the record either.
    expect(pageOf(lint, "kg")).toBeUndefined();
    expect("kg" in (lint.findingsByDimension ?? {})).toBe(false);
    // The OTHER claim keeps its own spelling: the wiki RAN and found nothing, so it has a page and
    // that page is empty because there is nothing to list -- and its bucket says it WAS measured,
    // which is the member a panel reads beside the count.
    expect([pageOf(lint, "wiki"), lint.byDimension?.wiki?.measurement]).toStrictEqual([
      { findings: [], truncated: false, omittedCount: 0 },
      { status: "complete" },
    ]);
    expect(pageKeys(lint)).toEqual(["wiki"]);
  }, 30_000);

  it("carries an empty record on the route that runs no dimension", async () => {
    const lint = lintOf(jobOf(await runJob([dimensionNamed("wiki")], undefined, "file")));
    expect(lint.findingsByDimension).toStrictEqual({});
    expect(pageKeys(lint)).toEqual([]);
  }, 30_000);

  it("keys the pages exactly like the buckets that ran, in both directions", async () => {
    vi.stubEnv("LLMWIKI_DIMENSIONS", "wiki");
    const lint = lintOf(jobOf(await runJob([dimensionNamed("wiki")])));
    // The rule read off the record itself, so the comparison is not a list copied from the producer.
    const ran = Object.entries(lint.byDimension ?? {})
      .filter(([, entry]) => entry?.skippedReason === undefined)
      .map(([name]) => name);
    // Equality is BOTH directions at once: a page for a dimension that did not run fails it, and so
    // does a missing page for one that did.
    expect(pageKeys(lint)).toEqual(ran);
    expect(ran).toEqual(["wiki"]);
    expect(lint.byDimension?.kg?.skippedReason).toBe("disabled");
  }, 30_000);
});

describe("the page's serialized size is MEASURED, not estimated (S9)", () => {
  it(`states the real byte length at 50, 118 and ${MAX_FINDINGS_PER_DIMENSION} findings`, async () => {
    const measured: Record<string, number> = {};
    // The last point IS the cap, read from the constant: the number a client's payload bound needs
    // is the one at the cap, and a spelled literal would stop measuring it the moment the cap moves.
    for (const count of [50, 118, MAX_FINDINGS_PER_DIMENSION]) {
      const page = await kgPageOf(manyFindings(count));
      expect(page.findings.length).toBe(count);
      expect(page.truncated, `page of ${count}`).toBe(false);
      // The measured shape carries an optional `line` and NO `threat`, because nothing in this batch
      // declares a tier — which is the shape the wiki corpus produces today. A page whose findings DO
      // declare a tier is larger by one key, and a KG row carries no line, so the real numbers can only
      // be smaller than the bound asserted below.
      expect(Object.hasOwn(page.findings[0] ?? {}, "threat")).toBe(false);
      expect(page.findings[0]?.line).toBe(1);
      measured[count] = Buffer.byteLength(JSON.stringify(page), "utf8");
      // Generous and still falsifiable: a shape carrying kilobytes per finding is not trimmed.
      expect(measured[count], `page of ${count}`).toBeLessThan(count * 512);
    }
    // eslint-disable-next-line no-console -- the numbers ARE the deliverable of this case.
    console.log("measured page bytes by finding count", JSON.stringify(measured));
  }, 120_000);
});
