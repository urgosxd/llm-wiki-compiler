/**
 * @file test/services/ingest-job-contradictions.test.ts
 * @description What a settled job says about the semantic contradictions its `kg` dimension judged:
 * a member of their own beside the counts, one UNCAPPED question per HIGH, and a capped reported
 * list.
 *
 * ## What the base record carried, and why that is the RED this suite was written against
 *
 * Before this feature the job record carried NOTHING about a contradiction: the assessment ran only
 * on the graph's compile route, the job never reached it, and `byDimension.kg` was built from the
 * deterministic fold alone. So the case that opens the suite asserts the shape of that silence —
 * `Object.hasOwn(byDimension.kg, "contradictions") === false` — and the cases after it assert the
 * member that must appear instead. The first case is therefore the "NO TRAESTA EN EL PAYLOAD"
 * observation stated as an assertion, and it stays as the PRESERVE pin for a run whose dimension
 * assessed nothing: a member carrying `{ findings: [] }` for an engine nobody configured would claim
 * the graph was judged and found consistent.
 *
 * ## Why the member is beside the counts and never inside them
 *
 * A judged contradiction and a deterministic finding are DISJOINT sets, and the deterministic walk
 * composes nothing from the contradiction store (`stored-contradictions.ts` is a separate entry
 * point, not a rule inside `lintKgStack`). Counting one in the other would move `findingCount` and
 * the equality `Σ findingsByThreat + untieredCount === findingCount` that number owes, so the last
 * case here holds both facts at once on one record: the counts unchanged and the contradictions
 * visible.
 *
 * The harness is `test/fixtures/ingest-job-run.ts`, the one definition of how a job runs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dimensionNamed,
  jobOf,
  lintOf,
  releaseScratchRoots,
  runJob,
} from "../fixtures/ingest-job-run.js";
import type { Threat } from "@repo/foundation";
import { MAX_FINDINGS_PER_DIMENSION } from "../../packages/wiki/src/services/ingest/jobs/lint-findings.js";
import type { JobLintState } from "../../packages/wiki/src/services/ingest/jobs/types.js";
import type {
  AfterCommitContradictionFinding,
  AfterCommitContradictionOutcome,
} from "../../packages/wiki/src/dimensions/types.js";

/** One judged contradiction as the port carries it, so a case states the row it means. */
function judged(
  findingId: string,
  threat: Threat,
  rule = "kg.semantic-contradiction",
): AfterCommitContradictionFinding {
  return {
    findingId,
    rule,
    subject: `subject-of-${findingId}`,
    message: `"ada" MENTIONS "grace" contradicts "ada" MENTIONS "alan" (${findingId})`,
    threat,
  };
}

/** One dimension's assessment, with the open blocks a case declares. */
function assessed(
  findings: readonly AfterCommitContradictionFinding[],
  openBlocks: readonly { token: string; findingId: string }[] = [],
): AfterCommitContradictionOutcome {
  return { dimension: "kg", status: "evaluated", findings, openBlocks };
}

/** One dimension's assessment that could NOT run, with the cause class as the engine reported it. */
function notAssessed(reason: string): AfterCommitContradictionOutcome {
  return { dimension: "kg", status: "failed", reason };
}

/** One dimension's lint state, as a value, so a case never does arithmetic on `undefined`. */
type KgState = NonNullable<NonNullable<JobLintState["byDimension"]>["kg"]>;

/** The job's `kg` lint state, or a named failure instead of a vague one. */
function kgOf(lint: JobLintState): KgState {
  const kg = lint.byDimension?.["kg"];
  expect(kg, JSON.stringify(lint.byDimension)).toBeDefined();
  return kg as KgState;
}

/** Σ of one threat map's values. */
function threatTotal(counts: Readonly<Partial<Record<Threat, number>>>): number {
  return Object.values(counts).reduce((total, count) => total + (count ?? 0), 0);
}

beforeEach(() => {
  vi.stubEnv("AKS_DATABASE_URL", "postgres://fake.invalid:5432/fake");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await releaseScratchRoots();
});

describe("a run whose kg dimension assessed nothing carries NO contradictions member", () => {
  it("omits the member entirely rather than reporting an empty judgement", async () => {
    const lint = lintOf(
      jobOf(
        await runJob([
          // The `wiki` double is what makes a lint observation exist at all: a run with no classifier
          // and no wiki dimension records no lint phase, and this case is about the record's SHAPE
          // once a phase exists.
          dimensionNamed("wiki"),
          // No `contradictions` on the double: no assessment ran, which is the base shape.
          dimensionNamed("kg"),
        ]),
      ),
    );

    // THE BEFORE-STATE, as an assertion: NO TRAESTA EN EL PAYLOAD.
    expect(Object.hasOwn(kgOf(lint), "contradictions")).toBe(false);
    expect(kgOf(lint).contradictions).toBeUndefined();
  }, 30_000);
});

describe("a judged contradiction is visible in the job beside the deterministic findings", () => {
  it("carries a MEDIUM judgement on `byDimension.kg.contradictions.reported`", async () => {
    const medium = judged("kgf_medium_1", "MEDIUM");
    const lint = lintOf(
      jobOf(
        await runJob([
          dimensionNamed("wiki"),
          dimensionNamed("kg", { findings: [{ rule: "kg.orphan-entity", severity: "warning", message: "orphan", file: "entity:ada" }], contradictions: assessed([medium]) }),
        ]),
      ),
    );

    const state = kgOf(lint).contradictions;
    expect(state, JSON.stringify(kgOf(lint))).toBeDefined();
    // Both facts on one record, and in their own members: the deterministic finding is COUNTED and the
    // contradiction is LISTED.
    expect(kgOf(lint).findingCount).toBe(1);
    expect(state?.reported).toEqual([
      {
        // The identity the judgement was minted with, COPIED onto the listed surface: the same string
        // the question below carries, so the two entries are recognized as ONE finding by lookup.
        findingId: medium.findingId,
        rule: medium.rule,
        subject: medium.subject,
        message: medium.message,
        threat: "MEDIUM",
      },
    ]);
    // A MEDIUM IS asked about, and that is the widening this suite now pins: "todo viaja al job"
    // (human, 2026-12-01) moved every judged contradiction onto `questions`, at its own tier. The
    // capped `reported` side keeps its definition, so the same judgement is on both sides on purpose.
    expect(state?.questions).toHaveLength(1);
    expect(state?.questions?.[0]).toMatchObject({ findingId: medium.findingId, threat: "MEDIUM" });
    expect(state?.omittedCount).toBe(0);
  }, 30_000);
});

describe("every HIGH travels as its own question, each with its own token", () => {
  it("asks twice for two HIGHs, pairing each token with its finding", async () => {
    const first = judged("kgf_high_1", "HIGH");
    const second = judged("kgf_high_2", "HIGH");
    const questions = kgOf(await contradictionRecordOf([first, second])).contradictions?.questions ?? [];

    // The list length EQUALS the HIGH count, and each entry names its own finding and its own token:
    // a single reused token, or one entry for two judgements, fails here.
    expect(questions).toHaveLength(2);
    expect(questions.map((question) => question.findingId)).toEqual([first.findingId, second.findingId]);
    expect(questions.map((question) => question.token)).toEqual(["res_kgf_high_1", "res_kgf_high_2"]);
    expect(new Set(questions.map((question) => question.token)).size).toBe(2);
    // The finding travels with the question, so a panel can render what is being asked about.
    expect(questions[0]).toMatchObject({ rule: first.rule, subject: first.subject, message: first.message, threat: "HIGH" });
  }, 30_000);

  it(`lists ALL of them when the HIGH count is past the ${MAX_FINDINGS_PER_DIMENSION} cap the reported list takes`, async () => {
    // FORTY past the cap rather than one: a delivery that reused `MAX_FINDINGS_PER_DIMENSION` for
    // this list would keep the first `MAX_FINDINGS_PER_DIMENSION` and drop 40, and one past the cap
    // would not distinguish a cap of N from one of N+1. The batch is derived from the constant, so
    // the case keeps crossing the cap when the constant moves.
    const state = kgOf(
      await contradictionRecordOf(kindOf(MAX_FINDINGS_PER_DIMENSION + 40, "HIGH")),
    ).contradictions;

    // UNCAPPED: every HIGH is a question, and not one of them was dropped — a capped list would leave
    // the one past the cap blocking forever with nobody told it exists.
    expect(state?.questions).toHaveLength(MAX_FINDINGS_PER_DIMENSION + 40);
    expect(new Set(state?.questions.map((question) => question.token)).size).toBe(
      MAX_FINDINGS_PER_DIMENSION + 40,
    );
    expect(state?.omittedCount).toBe(0);
  }, 30_000);
});

describe("the frequent tier is bounded, and every dropped MEDIUM is counted", () => {
  it(`keeps ${MAX_FINDINGS_PER_DIMENSION} MEDIUMs and counts the rest in \`omittedQuestions\``, async () => {
    // Human decision: "HIGH sin cap, MEDIUM con cap: respeta la naturaleza de cada tier". The batch is
    // derived from the constant, so the case keeps crossing the cap when the constant moves — and it
    // crosses it by 40 rather than by one so a cap of N cannot be confused with N+1.
    const dropped = 40;
    const state = kgOf(await contradictionRecordOf(kindOf(MAX_FINDINGS_PER_DIMENSION + dropped, "MEDIUM")))
      .contradictions;

    // BOUNDED: the frequent tier travels up to the cap and no further.
    expect(state?.questions).toHaveLength(MAX_FINDINGS_PER_DIMENSION);
    // NOTHING IS SILENTLY LOST: what the cap dropped is a number on the record, named for the list it
    // was dropped from so it cannot be read as the `reported` cap's total.
    expect(state?.omittedQuestions).toBe(dropped);
    // The capped side keeps its own definition and its own count: the same MEDIUMs, bounded by the
    // same constant, with `omittedCount` measuring THAT list alone.
    expect(state?.reported).toHaveLength(MAX_FINDINGS_PER_DIMENSION);
    expect(state?.omittedCount).toBe(dropped);
  }, 30_000);
});

/**
 * The record a `kg` assessment carrying `count` judgements of one class produces.
 *
 * Every finding gets a token of its own, so a list that reused one handle for many questions fails an
 * assertion instead of passing on a repeated value.
 *
 * @param count - How many judgements the assessment reports.
 * @param threat - The class each one declares.
 * @returns The settled job's lint record.
 */
async function contradictionRecordOf(
  judgements: readonly AfterCommitContradictionFinding[],
): Promise<JobLintState> {
  const tokens = judgements.map((entry) => ({ token: `res_${entry.findingId}`, findingId: entry.findingId }));
  const kg = dimensionNamed("kg", { contradictions: assessed(judgements, tokens) });
  return lintOf(jobOf(await runJob([dimensionNamed("wiki"), kg])));
}

/**
 * A batch of judgements of one class, each with its own id.
 *
 * @param count - How many to build.
 * @param threat - The class each declares.
 * @returns The batch, in id order.
 */
function kindOf(count: number, threat: Threat): readonly AfterCommitContradictionFinding[] {
  return Array.from({ length: count }, (_, index) => judged(`kgf_${threat.toLowerCase()}_${index}`, threat));
}

describe("the reported list takes the deterministic page's cap", () => {
  it(`keeps ${MAX_FINDINGS_PER_DIMENSION} non-grave contradictions and counts the rest`, async () => {
    const state = kgOf(
      await contradictionRecordOf(kindOf(MAX_FINDINGS_PER_DIMENSION + 40, "MEDIUM")),
    ).contradictions;
    expect(state?.reported).toHaveLength(MAX_FINDINGS_PER_DIMENSION);
    expect(state?.omittedCount).toBe(40);
    // Ordering happens BEFORE the cap, exactly as the findings page does it: a client that sorted a
    // capped list would be showing the first entries that arrived, then sorted. Within one rule the
    // key is the subject, by code unit.
    const subjects = state?.reported.map((entry) => entry.subject) ?? [];
    expect(subjects).toEqual([...subjects].sort());
    expect(state?.reported[0]?.subject).toBe("subject-of-kgf_medium_0");
  }, 30_000);
});

describe("the record says WHETHER the engine ran, and never conflates the two empty answers", () => {
  it("carries `status: evaluated` with empty lists when the engine ran and found nothing", async () => {
    // The scripted engine judged the diff and kept nothing: the "sin contradicciones (verificado)"
    // case, which is a MEASUREMENT and must be readable as one.
    const state = kgOf(await contradictionRecordOf([])).contradictions;

    expect(state).toBeDefined();
    expect(state?.status).toBe("evaluated");
    // Empty lists AND the status that says the emptiness was verified.
    expect(state?.questions).toEqual([]);
    expect(state?.reported).toEqual([]);
    expect(state?.omittedCount).toBe(0);
  }, 30_000);

  it("carries `status: failed` and the cause class when the assessment could not run", async () => {
    const reason = "credentials: the provider refused the credential";
    const lint = lintOf(
      jobOf(await runJob([dimensionNamed("wiki"), dimensionNamed("kg", { contradictions: notAssessed(reason) })])),
    );

    const state = kgOf(lint).contradictions;
    expect(state, JSON.stringify(kgOf(lint))).toBeDefined();
    // THE DISTINCTION THIS MEMBER EXISTS FOR: the same two empty lists as a clear graph, and a status
    // that says they are not one.
    expect(state?.status).toBe("failed");
    expect(state?.reason).toBe(reason);
    expect(state?.questions).toEqual([]);
    expect(state?.reported).toEqual([]);
    // Two different sentences on screen, from two different values.
    expect(state?.status).not.toBe("evaluated");
  }, 30_000);

});

describe("the counts keep their meaning, and contradictions stay outside them", () => {
  it("reconciles `Σ findingsByThreat + untieredCount === findingCount` with contradictions present", async () => {
    const lint = lintOf(
      jobOf(
        await runJob([
          dimensionNamed("wiki"),
          dimensionNamed("kg", {
            findings: [{ rule: "kg.type-undeclared", severity: "error", message: "undeclared", file: "class:PERSON" }],
            contradictions: assessed(
              [judged("kgf_high_1", "HIGH"), judged("kgf_medium_1", "MEDIUM")],
              [{ token: "res_token_1", findingId: "kgf_high_1" }],
            ),
          }),
        ]),
      ),
    );

    const kg = kgOf(lint);
    // The deterministic finding is untiered and accounted for ONCE: the contradiction added nothing to
    // the count, which is the invariant `JobLintState` publishes.
    expect([kg.findingCount, kg.untieredCount, threatTotal(kg.findingsByThreat)]).toEqual([1, 1, 0]);
    expect(threatTotal(kg.findingsByThreat) + kg.untieredCount).toBe(kg.findingCount);
    // And the same three facts on the aggregate, which the record also publishes.
    expect(threatTotal(lint.findingsByThreat) + lint.untieredCount).toBe(lint.findingCount);
    // Visible all the same — on their own member, and BOTH judgements are now asked about: the
    // uncapped side is every judged contradiction, which is what the withdrawal of
    // `MEDIUM_IS_MCP_ONLY` means. The capped side still lists the non-grave one alone.
    expect(kg.contradictions?.questions).toHaveLength(2);
    expect(kg.contradictions?.reported).toHaveLength(1);
  }, 30_000);
});
