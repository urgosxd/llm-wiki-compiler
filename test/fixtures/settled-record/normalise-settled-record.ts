/**
 * @file test/fixtures/settled-record/normalise-settled-record.ts
 * @description The ONE normaliser the committed settled-record fixtures are compared through, plus
 * the DECLARED data that drives it: a NAME-shaped rule table, a PATH-shaped provenance table, and the
 * honesty note the panel reads.
 *
 * ## The shape is decided by NAMES, not by a list of members
 *
 * The members that vary between runs are named alike: every wall-clock instant ends in `At`, the
 * store's handles carry a prefix (`ing_`, `kgf:`, `res_`), a span ends in `Ms`, a filesystem path
 * starts at `/`. So {@link ruleForName} maps a member's NAME to a rule and the walker applies it at
 * every depth, which means a member these tables have never seen is normalised because of what it is
 * CALLED, not because somebody remembered to add it. A new `queuedAt` or `retriedAt` costs ZERO lines
 * here; the only line it costs at all is its provenance entry in {@link SETTLED_RECORD_MEMBERS},
 * which is what the panel reads.
 *
 * `settled-record-contract.test.ts` pins that property: it adds a dummy instant member to a record in
 * the test and asserts the comparison still treats it as an instant, without touching this file.
 *
 * ## Two tables, and why they are not one
 *
 * {@link SETTLED_RECORD_NAME_RULES} is MECHANISM: a name → how its value is replaced.
 * {@link SETTLED_RECORD_MEMBERS} is DISCLOSURE: a path → the per-member label and reason that ship in
 * `settled-record.meta.json`, which is generated from it and asserted equal to it. Neither can be
 * derived from the other: "every member whose name ends in At" is not a sentence a panel author can
 * act on, and a rule table alone cannot tell that author which drawn value is unreal.
 *
 * ## A placeholder keeps every member's key and TYPE
 *
 * An ISO instant becomes a fixed ISO instant, a ULID-shaped job id becomes a ULID-shaped placeholder,
 * a span stays a number. No member is deleted and none changes type, because deleting one is how a
 * renderer learns a false shape. Every rule is TYPE-GUARDED as well: a member named `id` whose value
 * is not `ing_`-shaped is left alone rather than made to look like a job id, so the name a value
 * happens to carry can never change its type.
 *
 * ## Idempotence is a property, not a hope
 *
 * Every placeholder is itself a value this module maps to itself: the ISO placeholder is a
 * well-formed instant, each handle keeps the prefix its rule requires, `0` is a number, and the
 * `subject` placeholders are UUID-shaped, distinct, and assigned in first-appearance order. Applying
 * the normaliser twice therefore equals applying it once, which is what makes the two sides of the
 * fixture equality unable to diverge silently. The contract test asserts it.
 */
import type { IngestJob } from "../../../packages/wiki/src/services/ingest/jobs/types.js";

/** Every placeholder rule this module knows, as a closed vocabulary. */
export const SETTLED_RECORD_RULES = [
  "instant",
  "job-id",
  "finding-id",
  "resolution-token",
  "absolute-path",
  "duration-ms",
  "judged-subject",
] as const;

/** How one member's value is replaced. */
export type SettledRecordRule = (typeof SETTLED_RECORD_RULES)[number];

/** The two provenance labels a declared member may carry, and the only two the meta may use. */
export const SETTLED_RECORD_LABELS = ["measured", "derived from the redaction rule"] as const;

/** What a member's provenance rests on. */
export type SettledRecordLabel = (typeof SETTLED_RECORD_LABELS)[number];

/**
 * The sentence a panel's author must read before drawing a normalised member.
 *
 * It ships as a FIELD of `settled-record.meta.json`, never as a comment: a comment is stripped by
 * every parser, and the panel reads the file, not this file.
 */
export const SETTLED_RECORD_HONESTY_NOTE =
  "a member marked normalised keeps its key and its type and carries an unreal value — do not draw it as fact.";

/**
 * What an ABSENT `findingId` means, as a field of the meta a panel author reads.
 *
 * Three statements look alike and render differently: an id we withheld (this fixture), an id a record
 * predates (UNKNOWN), and "this finding has no identity" — which nothing in the record can assert.
 * Only the first two permit a join attempt at all, so the middle one has to be spelled rather than
 * inferred from a missing key.
 */
export const SETTLED_RECORD_ABSENT_FINDING_ID_MEANS =
  "Absent `findingId` means PRE-CUTOVER, UNKNOWN — never 'this finding has no identity.'";

/**
 * What a token in this fixture IS NOT, as a field of the meta a panel author reads.
 *
 * A token is the only actionable handle on the record: a human submits it to answer a block. Ours is
 * a placeholder, so it names no open block and answers nothing — a panel that offered it would look
 * complete and behave as if the block were unanswerable, which is a worse lie than a fake instant.
 */
export const SETTLED_RECORD_FIXTURE_TOKEN_IS_NOT_A_REAL_HANDLE =
  "a token in this fixture is not a real handle — it does not name an open block and cannot be submitted.";

/** One declared member: where it lives, how it is replaced, and what a panel owes it. */
export interface SettledRecordMember {
  /** Member path in the declared grammar: `.` between members, `[]` into an array, `*` into a keyed map. */
  readonly path: string;
  /** The rule its name resolves to; asserted equal to {@link ruleForName} by the contract test. */
  readonly rule: SettledRecordRule;
  /** What its normalisation rests on. */
  readonly label: SettledRecordLabel;
  /** One line a panel author can act on. */
  readonly reason: string;
  /** False when this record never carries the member, so no placeholder exists where nothing exists. */
  readonly presentInFixture: boolean;
  /** May a panel pair an entry of one surface with an entry of another by THIS member? */
  readonly joinKeyUsableAcrossSurfaces: boolean;
  /**
   * Must a panel refuse to present this value as a measurement or a live handle?
   *
   * Every declared member is normalised, so every entry in this table declares `true`: none of them
   * is a real value.
   *
   * `findingId` is the record's only finding IDENTITY, and it appears on `questions[]` only: every
   * other finding surface carries a count (`findingsByThreat`) or a row with no id at all
   * (`findingsByDimension.*.findings[]`), so it joins nothing INSIDE this record — it is the handle a
   * resolver takes from outside it. `token` is the handle a human submits to answer a block. A
   * placeholder in either one does not degrade — it silently does the wrong thing: a panel that
   * grouped findings by the id would merge them into one row, and a submission of the token would
   * answer nothing. So each of them says so in its own entry, in a FIELD, because the panel author
   * reads the file and not this comment.
   * It is an ADDITIONAL field and never a third label: the label vocabulary stays the two values.
   */
  readonly panelMustTreatAsNotReal: boolean;
}

/**
 * Every member this fixture DISCLOSES as normalised, in the order the meta lists them.
 *
 * `presentInFixture: false` is not a mistake and is never deleted: the rule still covers the member
 * the day an arm writes it, and the flag says no placeholder stands in the committed file — a panel
 * must not read the entry as if one did.
 */
export const SETTLED_RECORD_MEMBERS: readonly SettledRecordMember[] = [
  { path: "id", rule: "job-id", label: "measured", presentInFixture: true, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "minted per run as ing_<ULID>; nothing a panel draws depends on the particular value" },
  { path: "source", rule: "absolute-path", label: "measured", presentInFixture: true, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "the absolute path of the per-run scratch project root; varies with every run and names no real document" },
  { path: "createdAt", rule: "instant", label: "measured", presentInFixture: true, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "wall-clock instant of the run; a fixture cannot carry one and stay comparable" },
  { path: "updatedAt", rule: "instant", label: "measured", presentInFixture: true, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "wall-clock instant of the last transition, measured from the same clock as createdAt" },
  { path: "stalledSince", rule: "instant", label: "derived from the redaction rule", presentInFixture: false, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "attached by a status READ rather than written by the mirror, so a panel sees it on a read record and never in this fixture" },
  { path: "ingest.endedAt", rule: "instant", label: "measured", presentInFixture: true, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "wall-clock instant the ingest half settled" },
  { path: "ingest.startedAt", rule: "instant", label: "derived from the redaction rule", presentInFixture: false, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "absent on both arms, and an instant wherever a producer writes one; replaced by rule, never observed to vary" },
  { path: "ingest.attempts[].startedAt", rule: "instant", label: "measured", presentInFixture: true, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "wall-clock instant the coordinator's transaction attempt opened" },
  { path: "ingest.attempts[].endedAt", rule: "instant", label: "measured", presentInFixture: true, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "wall-clock instant that attempt settled" },
  { path: "compile.endedAt", rule: "instant", label: "measured", presentInFixture: true, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "wall-clock instant the compile half settled" },
  { path: "compile.startedAt", rule: "instant", label: "derived from the redaction rule", presentInFixture: false, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "absent on both arms, and an instant wherever a producer writes one; replaced by rule, never observed to vary" },
  { path: "compile.dimensions.*.state.startedAt", rule: "instant", label: "measured", presentInFixture: true, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "wall-clock instant that dimension's own compile began" },
  { path: "compile.dimensions.*.state.endedAt", rule: "instant", label: "measured", presentInFixture: true, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "wall-clock instant that dimension's own compile settled" },
  { path: "lint.steps.*.endedAt", rule: "instant", label: "measured", presentInFixture: true, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "wall-clock instant that dimension's lint produced its result" },
  { path: "lint.steps.*.startedAt", rule: "instant", label: "derived from the redaction rule", presentInFixture: false, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "carried only by the pendiente/running arms, which neither arm of this fixture reached; replaced by rule, never observed" },
  { path: "lint.lintRuns[].startedAt", rule: "instant", label: "measured", presentInFixture: true, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "wall-clock instant one lint invocation began" },
  { path: "lint.lintRuns[].endedAt", rule: "instant", label: "measured", presentInFixture: true, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "wall-clock instant that lint invocation settled" },
  { path: "lint.lintRuns[].durationMs", rule: "duration-ms", label: "measured", presentInFixture: true, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "the span of one measured run, in milliseconds; a number stays a number and this one is not a measurement" },
  { path: "lint.byDimension.kg.contradictions.questions[].findingId", rule: "finding-id", label: "measured", presentInFixture: true, joinKeyUsableAcrossSurfaces: true, panelMustTreatAsNotReal: true, reason: "kgf:<hex> id DERIVED by the linter (sha256 over stack, rule, class, subject, message and occurrence) and never stored; the prefix is what a consumer branches on, the body is per run — this id is a placeholder: it is a valid cross-surface identity, and its value names no stored row." },
  { path: "lint.byDimension.kg.contradictions.questions[].token", rule: "resolution-token", label: "measured", presentInFixture: true, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "res_<hex> resolution token minted for the open block and stored with it; the prefix is what a consumer branches on, the body is per run — this token is a placeholder and cannot be submitted to answer a block." },
  { path: "lint.byDimension.kg.contradictions.questions[].subject", rule: "judged-subject", label: "measured", presentInFixture: true, joinKeyUsableAcrossSurfaces: false, panelMustTreatAsNotReal: true, reason: "the judged pair's candidate key embeds row UUIDs the store minted; the structure and the forces are real, the ids are not" },
];

/** One name-shaped rule: a member whose NAME matches is replaced, at any depth, by this rule. */
export interface SettledRecordNameRule {
  /** The member name this rule claims. */
  readonly name: RegExp;
  /** What a matching member's value becomes. */
  readonly rule: SettledRecordRule;
}

/**
 * The rules a member's NAME decides, in the order the first match wins.
 *
 * This is the table that makes the normaliser declarative: a member the disclosure table has never
 * seen is still normalised when its name is one of these, so the producer may add a wall-clock
 * member without touching this module. `stalledSince` is the one timestamp whose name is not
 * `At`-shaped, which is exactly why it needs its own line.
 */
export const SETTLED_RECORD_NAME_RULES: readonly SettledRecordNameRule[] = [
  { name: /At$/, rule: "instant" },
  { name: /^stalledSince$/, rule: "instant" },
  { name: /^id$/, rule: "job-id" },
  { name: /^findingId$/, rule: "finding-id" },
  { name: /^token$/, rule: "resolution-token" },
  { name: /^source$/, rule: "absolute-path" },
  { name: /Ms$/, rule: "duration-ms" },
  { name: /^subject$/, rule: "judged-subject" },
];

/** The placeholder every ISO-8601 instant is replaced with: a well-formed instant, pinned to the epoch. */
const ISO_PLACEHOLDER = "1970-01-01T00:00:00.000Z";

/** The placeholder a job id is replaced with: the `ing_` prefix plus a 26-character ULID-shaped body. */
const JOB_ID_PLACEHOLDER = "ing_00000000000000000000000000";

/** The placeholder the run's scratch source path is replaced with: a path that resolves nowhere. */
const SOURCE_PLACEHOLDER = "/tmp/llmwiki-settled-record-fixture/note.md";

/**
 * The placeholder a finding's id is replaced with: two `deadbeef` canary words, sixteen hex characters.
 *
 * NOT the repository's `ABSENT_FINDING` spelling (`kgf:` + sixteen zeros). That string means "a
 * well-formed id no row carries", and this record DOES carry an id, so borrowing it would make the
 * fixture state something false — and let a test pass for the sentinel's reasons. Length and alphabet
 * stay a real digest slice's; the content is a word nobody can produce by hashing anything.
 */
const FINDING_ID_PLACEHOLDER = "kgf:deadbeefdeadbeef";

/**
 * The placeholder a resolution token is replaced with: `cafebabe` four times, thirty-two hex characters.
 *
 * NOT the repository's `UNKNOWN_TOKEN` spelling (`res_` + thirty-two zeros), which means "a
 * token-shaped id no block carries" and is used to expect a 404. This record's block IS open, so
 * borrowing that spelling would tell a resolver the only answerable handle here answers nothing.
 * Length and alphabet stay a real token's; the content is a word that reads as synthetic on sight.
 */
const TOKEN_PLACEHOLDER = "res_cafebabecafebabecafebabecafebabe";

/** The placeholder a measured span is replaced with: the same type, and obviously not a measurement. */
const DURATION_MS_PLACEHOLDER = 0;

/** Lower-case UUIDs, the only identity shape a judged `subject` embeds. */
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu;

/** True when `value` is a plain object this walker may copy and re-key. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** True when `value` is a string carrying `prefix`, which is how a handle states which handle it is. */
function prefixed(value: unknown, prefix: string): boolean {
  return typeof value === "string" && value.startsWith(prefix);
}

/**
 * The placeholder that stands in for the `index`-th distinct UUID of one judged subject.
 *
 * A version-4-shaped UUID, so a consumer that parses the member still parses it, and it maps to
 * itself on a second pass, which is what makes {@link subjectPlaceholder} idempotent.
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
function subjectPlaceholder(subject: string): string {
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
 * The transforms, one per rule, keyed by the closed vocabulary.
 *
 * This is DATA: each entry is a total function of a value, and every one of them is type-guarded, so
 * a member whose VALUE is not the shape its NAME promises is returned unchanged instead of being
 * coerced into a placeholder of another type.
 */
const PLACEHOLDER_TRANSFORMS: Readonly<Record<SettledRecordRule, (current: unknown) => unknown>> = {
  instant: (current) => (typeof current === "string" ? ISO_PLACEHOLDER : current),
  "job-id": (current) => (prefixed(current, "ing_") ? JOB_ID_PLACEHOLDER : current),
  "finding-id": (current) => (prefixed(current, "kgf:") ? FINDING_ID_PLACEHOLDER : current),
  "resolution-token": (current) => (prefixed(current, "res_") ? TOKEN_PLACEHOLDER : current),
  "absolute-path": (current) => (prefixed(current, "/") ? SOURCE_PLACEHOLDER : current),
  "duration-ms": (current) => (typeof current === "number" ? DURATION_MS_PLACEHOLDER : current),
  "judged-subject": (current) => (typeof current === "string" ? subjectPlaceholder(current) : current),
};

/**
 * The rule one member's NAME resolves to, or `undefined` when the name promises nothing.
 *
 * A member no rule claims is left byte-for-byte alone, which is the correct default: most of this
 * record is data a panel draws, and a normaliser that touched an unknown member would be redacting
 * something nobody declared.
 *
 * @param name - The member's own key, at whatever depth it sits.
 * @returns The rule that claims it, or `undefined`.
 */
export function ruleForName(name: string): SettledRecordRule | undefined {
  return SETTLED_RECORD_NAME_RULES.find((candidate) => candidate.name.test(name))?.rule;
}

/**
 * One member's value, replaced by its rule when the name claims one.
 *
 * @param name - The member's key.
 * @param value - Its value, as the producer wrote it.
 * @returns The placeholder, or the value itself when no rule claims it or the guard refuses it.
 */
function valueUnderName(name: string, value: unknown): unknown {
  const rule = ruleForName(name);
  return rule === undefined ? value : PLACEHOLDER_TRANSFORMS[rule](value);
}

/**
 * Walk one node, applying the name rules at every depth and leaving shapes untouched.
 *
 * Arrays keep their order and objects keep their key order, because `Object.entries` iterates
 * insertion order and every copy here re-inserts in that order. A member claimed by a rule is
 * replaced and NOT descended into: a placeholder is a leaf by construction.
 *
 * @param node - Any node of the record.
 * @returns The same node with every rule-claimed member replaced.
 */
function normalised(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(normalised);
  if (!isRecord(node)) return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    const replaced = valueUnderName(key, value);
    out[key] = replaced === value ? normalised(value) : replaced;
  }
  return out;
}

/**
 * The segments of a declared path: the ONE grammar every path in this fixture is written in.
 *
 * @param path - A declared member path.
 * @returns Its segments, outermost first.
 */
function segmentsOf(path: string): readonly string[] {
  return path.split(".");
}

/**
 * The same record with ONE declared member replaced by `value` — the contract test's probe.
 *
 * Exported so that probe never re-implements the path grammar: a second walker in a test is a second
 * definition of what a path means, and the two could disagree exactly where it matters. A member the
 * record does not carry is left absent rather than created: injecting a value there would fabricate
 * the member this fixture exists to prove is not being fabricated. A probe that MEANS to add a member
 * builds the object it wants directly, and asserts the member was absent before it did.
 *
 * @param record - Any node of the record.
 * @param path - The declared member path to write at.
 * @param value - The value to write at every node the path addresses.
 * @returns The record with that member replaced, or the record unchanged when it is absent.
 */
export function withValueAtPath(record: unknown, path: string, value: unknown): unknown {
  if (!isRecord(record)) return record;
  const [head, ...rest] = segmentsOf(path);
  if (head === undefined) return record;
  const last = rest.length === 0;
  const deeper = rest.join(".");
  if (head === "*") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(record)) {
      out[key] = last ? value : withValueAtPath(child, deeper, value);
    }
    return out;
  }
  const listKey = head.endsWith("[]") ? head.slice(0, -2) : undefined;
  if (listKey !== undefined) return replacedInList(record, listKey, deeper, last, value);
  if (!(head in record)) return record;
  return { ...record, [head]: last ? value : withValueAtPath(record[head], deeper, value) };
}

/**
 * One array member, with each element replaced or descended into.
 *
 * Split out of {@link withValueAtPath} so neither function carries the other's branches: the walk
 * says WHERE it goes and this says WHAT an array does, which is also what keeps each small enough to
 * read in one screen.
 *
 * @param record - The object holding the array.
 * @param listKey - The array member's name.
 * @param deeper - The remaining path inside each element.
 * @param last - Whether this segment is the leaf.
 * @param value - What to write at the leaf.
 * @returns The object with its array rewritten, or unchanged when the member is not an array.
 */
function replacedInList(
  record: Record<string, unknown>,
  listKey: string,
  deeper: string,
  last: boolean,
  value: unknown,
): unknown {
  const list = record[listKey];
  if (!Array.isArray(list)) return record;
  const items = list as readonly unknown[];
  return {
    ...record,
    [listKey]: items.map((item) => (last ? value : withValueAtPath(item, deeper, value))),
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
  return normalised(record) as IngestJob;
}
