/**
 * @file test/services/ingest-job-finding-identity.test.ts
 * @description ONE logical contradiction carries ONE `findingId` on every surface a settled job
 * publishes it on: the question a human answers (`questions[]`) and the entry the panel lists beside
 * it (`reported[]`).
 *
 * ## Equality across surfaces, not presence on each
 *
 * A per-surface presence case passes while the two ids DISAGREE, which is the defect this file is
 * written against: an id minted twice is two identities for one finding, and a renderer that wanted
 * to recognize the same finding twice would fall back to matching `rule`+`subject`+`message` — a
 * heuristic, and a heuristic merge hides one finding behind another. So every case here asserts the
 * SAME string on both sides, and names the upstream value it came from.
 *
 * ## Why the pairing needs no heuristic
 *
 * `questions` and `reported` are two projections of ONE list, `AfterCommitContradictionOutcome.findings`,
 * and a `MEDIUM` is the only tier that reaches both (a `HIGH` is asked and never listed). A case that
 * declares exactly ONE judgement therefore has exactly one correspondence to assert, and a case with
 * several pairs the two lists by their ID SETS — distinct ids, so set equality is a bijection and
 * never a merge.
 *
 * ## The id is COPIES, never minted here
 *
 * `findingId` already exists upstream of this record: `stampFindingIds`
 * (`packages/llmwiki-kg/ts/src/core/lint/finding-id.ts`) is the one generator, and
 * `AfterCommitContradictionFinding.findingId` carries its answer. This suite states realistic
 * `kgf:`-prefixed values as fixture INPUT for that reason, and asserts they arrive unchanged.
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
  type JobSettlement,
} from "../fixtures/ingest-job-run.js";
import type { IngestJob, JobLintState } from "../../packages/wiki/src/services/ingest/jobs/types.js";
import type {
  AfterCommitContradictionFinding,
  AfterCommitContradictionOutcome,
} from "../../packages/wiki/src/dimensions/types.js";

/**
 * The placeholder an id-less record would have to invent.
 *
 * Sixteen zeros is the value a `default` or a zero-filled column would hand out; no surface may ever
 * carry it, so every case asserts its absence beside the prefix.
 */
const SENTINEL = "kgf:0000000000000000";

/** The prefix `stampFindingIds` puts on every id, so an id is recognisable out of context. */
const PREFIX = "kgf:";

/**
 * One stored contradiction as the port carries it.
 *
 * `subject` is deliberately INDEPENDENT of `findingId`: a case whose subject embedded the id could
 * pass a comparison that matched the wrong field.
 */
function stored(
  findingId: string,
  subject: string,
  threat: AfterCommitContradictionFinding["threat"],
): AfterCommitContradictionFinding {
  return {
    findingId,
    rule: "kg.semantic-contradiction",
    subject,
    message: `"ada" MENTIONS "grace" contradicts "ada" MENTIONS "alan" (${subject})`,
    threat,
  };
}

/** One dimension's assessment over exactly these judgements, with no open block. */
function assessed(
  findings: readonly AfterCommitContradictionFinding[],
): AfterCommitContradictionOutcome {
  return { dimension: "kg", status: "evaluated", findings, openBlocks: [] };
}

/** One dimension's lint state, as a value, so a case never does arithmetic on `undefined`. */
type KgState = NonNullable<NonNullable<JobLintState["byDimension"]>["kg"]>;

/** The contradictions this job's `kg` dimension recorded, or a named failure instead of a vague one. */
function contradictionsOf(lint: JobLintState): KgState["contradictions"] {
  const kg = lint.byDimension?.["kg"];
  expect(kg, JSON.stringify(lint.byDimension)).toBeDefined();
  return kg?.contradictions;
}

/**
 * Run one job whose `kg` dimension judged these contradictions.
 *
 * `wiki` is declared beside `kg` because a run that records no dimension write path records no lint
 * phase at all, and this file is about the lint record a settled job carries.
 *
 * @param findings - The judgements the assessment reports.
 * @returns What the run settled into.
 */
async function settlementOf(
  findings: readonly AfterCommitContradictionFinding[],
): Promise<JobSettlement> {
  return runJob([
    dimensionNamed("wiki"),
    dimensionNamed("kg", { contradictions: assessed(findings) }),
  ]);
}

beforeEach(() => {
  vi.stubEnv("AKS_DATABASE_URL", "postgres://fake.invalid:5432/fake");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await releaseScratchRoots();
});

describe("the SAME contradiction carries the SAME findingId on both surfaces", () => {
  it("publishes the upstream id on `questions[]` and on `reported[]`, identically", async () => {
    const source = stored("kgf:7c1f9a2b3d4e5f60", "entity:ada", "MEDIUM");
    const state = contradictionsOf(lintOf(jobOf(await settlementOf([source]))));

    // ONE judgement reaches both surfaces — a MEDIUM is asked about AND listed, so this is the only
    // 1:1 correspondence in the record and it needs no matching to identify.
    expect(state?.questions).toHaveLength(1);
    expect(state?.reported).toHaveLength(1);
    const asked = state?.questions?.[0]?.findingId;
    const listed = state?.reported?.[0]?.findingId;

    // THE EQUALITY: one finding, one identity, whichever surface it is read from.
    expect(asked).toBe(source.findingId);
    expect(listed).toBe(asked);
    // And it is the marker an id carries, never the placeholder an id-less record would invent.
    expect(listed).toMatch(/^kgf:[0-9a-f]{16}$/);
    expect(listed).not.toBe(SENTINEL);
    expect(listed?.startsWith(PREFIX)).toBe(true);
  }, 30_000);

  it("keeps every listed id in the set the questions carry, for a batch of judgements", async () => {
    const batch = [
      stored("kgf:0000aaaa1111bbbb", "entity:ada", "MEDIUM"),
      stored("kgf:1111bbbb2222cccc", "entity:grace", "MEDIUM"),
      stored("kgf:2222cccc3333dddd", "entity:alan", "MEDIUM"),
    ];
    const state = contradictionsOf(lintOf(jobOf(await settlementOf(batch))));

    // Distinct ids, so set equality across the two surfaces is a BIJECTION and never a merge of two
    // findings into one row.
    const asked = (state?.questions ?? []).map((question) => question.findingId);
    const listed = (state?.reported ?? []).map((finding) => finding.findingId);
    expect(asked).toHaveLength(batch.length);
    expect(listed).toHaveLength(batch.length);
    expect([...listed].sort()).toEqual([...asked].sort());
    expect([...listed].sort()).toEqual(batch.map((finding) => finding.findingId).sort());
    // No surface invented an id, and no NEW record omits one: each is a `kgf:` value the port
    // carried. Absence on a listed entry is pre-cutover history, never this producer's output.
    expect(
      listed.every((id) => typeof id === "string" && id.startsWith(PREFIX) && id !== SENTINEL),
    ).toBe(true);
  }, 30_000);
});

describe("the listed entry's shape is PINNED, so no member moves silently", () => {
  it("keeps exactly the five members a panel renders", async () => {
    const source = stored("kgf:7c1f9a2b3d4e5f60", "entity:ada", "MEDIUM");
    const state = contradictionsOf(lintOf(jobOf(await settlementOf([source]))));

    // The KEY SET, not a deep equality: a member added to this shape later, or the identity lost
    // again, fails here instead of passing as an unremarked difference in what a panel receives.
    // `findingId` is PRESENT on every record written from now on — the member is declared optional
    // for rows written BEFORE the cutover, never because this producer withholds it.
    expect(Object.keys(state?.reported?.[0] ?? {}).sort()).toEqual([
      "findingId",
      "message",
      "rule",
      "subject",
      "threat",
    ]);
  }, 30_000);
});

describe("a SECOND read of the stored record answers with the same ids", () => {
  it("keeps every id when the record is re-materialised from its stored JSON", async () => {
    const source = stored("kgf:5e6f7a8b9c0d1e2f", "entity:ada", "MEDIUM");
    const settlement = await settlementOf([source]);
    const persisted = jobOf(settlement);

    // RE-MATERIALISED, not re-read by reference. `registry.get` answers with the SAME object on every
    // call (`registry.ts`: `return jobs.get(id)`), so an assertion between two of its answers cannot
    // fail and guards nothing. This rebuilds the record from the JSON TEXT the store persists
    // (`JSON.stringify(job)::jsonb`, `job-store.ts`), a DISTINCT object graph carrying what was
    // written. What it proves: every id survives serialisation with its value, and agrees across the
    // two surfaces on a freshly materialised object. What it does NOT prove: a Postgres parse or
    // `readIngestJob`'s row narrowing — this suite's database handle is a double, so neither is
    // reachable from here.
    const revived: IngestJob = JSON.parse(JSON.stringify(persisted)) as IngestJob;
    expect(revived).not.toBe(persisted);

    const before = contradictionsOf(lintOf(persisted));
    const after = contradictionsOf(lintOf(revived));

    expect(after?.reported?.[0]?.findingId).toBe(before?.reported?.[0]?.findingId);
    expect(after?.reported?.[0]?.findingId).toBe(after?.questions?.[0]?.findingId);
    expect(after?.reported?.[0]?.findingId).toBe(source.findingId);
  }, 30_000);
});
