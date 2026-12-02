/**
 * @file test/fixtures/settled-record/normalise-settled-record.ts
 * @description The ONE normaliser the committed settled-record fixtures are compared through, on
 * BOTH sides of that comparison.
 *
 * ## Why one function and not a "normalise the fresh one" step
 *
 * The fixture test asks whether a regenerated record equals a committed one. A helper that cleaned
 * only the fresh side would answer a different question — "does the fresh record survive my
 * cleaning?" — and would keep passing while the committed file said anything at all. So the same
 * function is applied to the parsed committed JSON and to the regenerated record, which makes the
 * two sides symmetric by construction rather than by discipline.
 *
 * ## What it replaces, and what it must never do
 *
 * ONLY values a panel does not need to be real: identity minted per run (`id`), the scratch path a
 * run happened to use (`source`), wall-clock instants, the store's own handles (`findingId`,
 * `token`), the entity ids embedded in a contradiction's `subject`, and a measured span
 * (`durationMs`). Every replacement KEEPS the member's key and its TYPE: an ISO instant becomes a
 * fixed ISO instant, a ULID-shaped job id becomes a ULID-shaped placeholder, a number stays a
 * number. Deleting a member or changing its type is how a renderer learns a false shape, and the
 * redacted value is therefore real in shape and unreal in value — which
 * `settled-record.meta.json` states per member, because a panel must not draw one as a fact.
 *
 * ## Idempotence is a property, not a hope
 *
 * Applying this twice equals applying it once, because every placeholder is itself a value this
 * function maps to itself: the ISO placeholder is a well-formed instant, the job id and handle
 * placeholders carry the prefixes the producer mints, `0` is a number, and the `subject`
 * placeholders are UUID-shaped, distinct, and assigned in first-appearance order (so a second pass
 * reproduces the same order). The idempotence test pins that, which is the structural guarantee
 * that the two sides of the equality cannot silently diverge.
 *
 * The declaration is not a repository-wide sanitiser: it depends on `IngestJob` only, and a member
 * added to that record is normalised here when — and only when — a real run proves it varies.
 */
import type { DimensionName } from "../../../packages/wiki/src/dimensions/types.js";
import type {
  AttemptRecord,
  CompileDimensionState,
  DimensionLintState,
  IngestDimensionState,
  IngestJob,
  JobCompileDimension,
  JobCompileStepState,
  JobContradictionQuestion,
  JobContradictionState,
  JobLintState,
  JobLintStep,
  JobLintSteps,
  LintRun,
} from "../../../packages/wiki/src/services/ingest/jobs/types.js";

/** The placeholder every ISO-8601 instant is replaced with: a well-formed instant, pinned to the epoch. */
const ISO_PLACEHOLDER = "1970-01-01T00:00:00.000Z";

/** The placeholder a job id is replaced with: the `ing_` prefix plus a 26-character ULID-shaped body. */
const JOB_ID_PLACEHOLDER = "ing_00000000000000000000000000";

/** The placeholder the run's scratch source path is replaced with: a path that resolves nowhere. */
const SOURCE_PLACEHOLDER = "/tmp/llmwiki-settled-record-fixture/note.md";

/** The placeholder a stored finding's id is replaced with, in the repository's own absent-id spelling. */
const FINDING_ID_PLACEHOLDER = "kgf:0000000000000000";

/** The placeholder a resolution token is replaced with, in the repository's own absent-token spelling. */
const TOKEN_PLACEHOLDER = "res_00000000000000000000000000000000";

/** The placeholder a measured span is replaced with: the same type, and obviously not a measurement. */
const DURATION_MS_PLACEHOLDER = 0;

/** Lower-case UUIDs, the only identity shape a judged `subject` embeds. */
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu;

/**
 * The placeholder that stands in for the `index`-th distinct UUID of one string.
 *
 * A version-4-shaped UUID, so a consumer that parses the member still parses it, and it maps to
 * itself on a second pass, which is what makes {@link normaliseSubject} idempotent.
 *
 * @param index - Zero-based position among the DISTINCT UUIDs of the string being normalised.
 * @returns The placeholder for that position.
 */
function uuidPlaceholder(index: number): string {
  return `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
}

/**
 * Replace every UUID in a judged `subject`, keeping which occurrences were the SAME one.
 *
 * The subject is `id|id|TYPE|id|id|force|force`, and the ids are minted by the store on every run,
 * so the string varies while its structure does not. Distinct ids get distinct placeholders in
 * first-appearance order, which preserves the one thing a reader can still learn from it: two
 * components that were the same row still are.
 *
 * @param subject - The judged identity, as the producer wrote it.
 * @returns The same identity with every UUID replaced.
 */
function normaliseSubject(subject: string): string {
  const seen = new Map<string, string>();
  return subject.replace(UUID_PATTERN, (match: string) => {
    const known = seen.get(match);
    if (known !== undefined) return known;
    const placeholder = uuidPlaceholder(seen.size);
    seen.set(match, placeholder);
    return placeholder;
  });
}

/**
 * Apply a transform to every present entry of a keyed-by-dimension map, keeping its keys and order.
 *
 * @param entries - The map to transform, which may omit dimensions.
 * @param transform - What to do with each present entry.
 * @returns A new map with the same keys in the same order.
 */
function restampedEntries<T>(
  entries: Readonly<Partial<Record<DimensionName, T>>>,
  transform: (value: T) => T,
): Readonly<Partial<Record<DimensionName, T>>> {
  const out: Partial<Record<DimensionName, T>> = {};
  for (const name of Object.keys(entries) as DimensionName[]) {
    const value = entries[name];
    if (value !== undefined) out[name] = transform(value);
  }
  return out;
}

/**
 * Restamp one transaction attempt's instants.
 *
 * @param attempt - The attempt the coordinator recorded.
 * @returns The same attempt with both instants replaced.
 */
function normaliseAttempt(attempt: AttemptRecord): AttemptRecord {
  return {
    ...attempt,
    startedAt: ISO_PLACEHOLDER,
    ...(attempt.endedAt === undefined ? {} : { endedAt: ISO_PLACEHOLDER }),
  };
}

/**
 * Restamp the ingest half's instants, attempts included.
 *
 * @param state - The ingest half of the record.
 * @returns The same state with every wall-clock member replaced.
 */
function normaliseIngestState(state: IngestDimensionState): IngestDimensionState {
  return {
    ...state,
    ...(state.startedAt === undefined ? {} : { startedAt: ISO_PLACEHOLDER }),
    ...(state.endedAt === undefined ? {} : { endedAt: ISO_PLACEHOLDER }),
    attempts: state.attempts.map(normaliseAttempt),
  };
}

/**
 * Restamp one dimension's own compile step state.
 *
 * @param state - The step state, with that dimension's step vocabulary.
 * @returns The same state with both instants replaced.
 */
function normaliseStepState(state: JobCompileStepState): JobCompileStepState {
  return {
    ...state,
    ...(state.startedAt === undefined ? {} : { startedAt: ISO_PLACEHOLDER }),
    ...(state.endedAt === undefined ? {} : { endedAt: ISO_PLACEHOLDER }),
  };
}

/**
 * Restamp one dimension's own compile entry.
 *
 * @param entry - The per-dimension compile entry.
 * @returns The same entry with its state's instants replaced.
 */
function normaliseCompileDimension(entry: JobCompileDimension): JobCompileDimension {
  return { ...entry, state: normaliseStepState(entry.state) };
}

/**
 * Restamp the compile half's instants, per-dimension entries included.
 *
 * @param state - The compile half of the record.
 * @returns The same state with every wall-clock member replaced.
 */
function normaliseCompileState(state: CompileDimensionState): CompileDimensionState {
  return {
    ...state,
    ...(state.startedAt === undefined ? {} : { startedAt: ISO_PLACEHOLDER }),
    ...(state.endedAt === undefined ? {} : { endedAt: ISO_PLACEHOLDER }),
    ...(state.dimensions === undefined
      ? {}
      : { dimensions: restampedEntries(state.dimensions, normaliseCompileDimension) }),
  };
}

/**
 * Replace one question's run-minted handles, keeping the prefixes a consumer branches on.
 *
 * @param question - The question the record carried.
 * @returns The same question with its id, its token and its subject's UUIDs replaced.
 */
function normaliseQuestion(question: JobContradictionQuestion): JobContradictionQuestion {
  return {
    ...question,
    findingId: FINDING_ID_PLACEHOLDER,
    ...(question.token === undefined ? {} : { token: TOKEN_PLACEHOLDER }),
    subject: normaliseSubject(question.subject),
  };
}

/**
 * Replace the handles inside one dimension's contradictions member, leaving its arms intact.
 *
 * @param state - The contradictions member, whichever arm it settled on.
 * @returns The same member with every question's handles replaced.
 */
function normaliseContradictions(state: JobContradictionState): JobContradictionState {
  const questions = state.questions.map(normaliseQuestion);
  return { ...state, questions };
}

/**
 * Replace the handles inside one dimension's lint state.
 *
 * @param state - One dimension's lint contribution.
 * @returns The same state, with its contradictions member normalised when it carries one.
 */
function normaliseDimensionLintState(state: DimensionLintState): DimensionLintState {
  return {
    ...state,
    ...(state.contradictions === undefined
      ? {}
      : { contradictions: normaliseContradictions(state.contradictions) }),
  };
}

/**
 * Restamp one lint step, on the arm that carries an instant.
 *
 * @param step - The step that dimension's lint reached.
 * @returns The same step with its instant replaced.
 */
function normaliseLintStep(step: JobLintStep): JobLintStep {
  switch (step.status) {
    case "pendiente":
    case "running":
      return { ...step, startedAt: ISO_PLACEHOLDER };
    case "complete":
      return { ...step, endedAt: ISO_PLACEHOLDER };
    case "no-ejecutado":
      return step;
  }
}

/**
 * Restamp one lint ledger row.
 *
 * @param run - The row the run that performed the lint wrote.
 * @returns The same row with both instants and the derived span replaced.
 */
function normaliseLintRun(run: LintRun): LintRun {
  return {
    ...run,
    startedAt: ISO_PLACEHOLDER,
    endedAt: ISO_PLACEHOLDER,
    durationMs: DURATION_MS_PLACEHOLDER,
  };
}

/**
 * Restamp the steps a lint phase reported, whichever half of its life it is in.
 *
 * @param lint - The record's lint member: steps only while running, results once settled.
 * @returns The same lint member with every run-dependent member replaced.
 */
function normaliseLint(lint: JobLintSteps | JobLintState): JobLintSteps | JobLintState {
  const steps = lint.steps === undefined ? {} : { steps: restampedEntries(lint.steps, normaliseLintStep) };
  if (!("verdict" in lint)) return { ...lint, ...steps };
  return {
    ...lint,
    ...steps,
    ...(lint.byDimension === undefined
      ? {}
      : { byDimension: restampedEntries(lint.byDimension, normaliseDimensionLintState) }),
    ...(lint.lintRuns === undefined ? {} : { lintRuns: lint.lintRuns.map(normaliseLintRun) }),
  };
}

/**
 * Return the record with every run-dependent member replaced by a same-typed placeholder.
 *
 * Call this on the freshly regenerated record AND on the parsed committed JSON; a comparison that
 * normalised one side only would pass while the committed file said anything at all.
 *
 * @param record - A settled job record, as the producer wrote it.
 * @returns A new record: same members, same order, same types, run-dependent values replaced.
 */
export function normaliseSettledRecord(record: IngestJob): IngestJob {
  return {
    ...record,
    id: JOB_ID_PLACEHOLDER,
    source: SOURCE_PLACEHOLDER,
    createdAt: ISO_PLACEHOLDER,
    updatedAt: ISO_PLACEHOLDER,
    ingest: normaliseIngestState(record.ingest),
    compile: normaliseCompileState(record.compile),
    ...(record.lint === undefined ? {} : { lint: normaliseLint(record.lint) }),
  };
}
