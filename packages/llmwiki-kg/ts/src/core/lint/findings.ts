/**
 * @file packages/llmwiki-kg/ts/src/core/lint/findings.ts
 * @description The one shape a KG lint finding has: which rule spoke, how loudly, on what
 * kind of row, about which subject, and in words a reader can act on.
 *
 * ## Why this shape is declared here and not in `@repo/foundation`
 *
 * The wiki linter declares its own finding shape beside its own rules
 * (`packages/wiki/src/linter/types.ts`), and this linter does the same beside its own. The
 * shared bottom layer deliberately may not name a wiki or a KG type, and its `HealthNamedItem`
 * is only `{ id, detail }` — an axis record's vocabulary, not a rule's. What the two dimensions
 * genuinely share is the axis record, and that is where the sharing stops.
 *
 * The deliberate divergence from the wiki's `LintResult` is `class` and `subject` in place of
 * `file` and `line`: a graph row has no file. Everything else — `rule`, `severity`, `message` —
 * is the wiki's vocabulary unchanged, because a reader who has read one of these reports must
 * not have to learn a second one.
 *
 * ## Why `tier` exists, and why a missing tier says nothing
 *
 * `severity` answers "how bad is this if true". It does not answer "can I reproduce it", and
 * those are different questions: an `error` a model asserted and an `error` a `select`
 * reproduced are not equally actionable, and a report that cannot tell them apart trains its
 * reader to distrust both. So every finding carries a tier:
 *
 * - `deterministic` — the finding is reproducible from stored rows alone. Run the same lint over
 *   the same data and it appears again, byte for byte, with no model in the loop. Every rule in
 *   this package ships this tier today, and saying so is the point: the consumer learns the
 *   finding can be trusted to be a fact about the graph rather than an opinion about it.
 * - `provider-judgement` — the finding records what a model or provider claimed, so it may not
 *   reproduce. Reserved; nothing in this package emits it yet.
 * - `derived-view` — the finding summarises a view derived from the rows rather than a rule
 *   applied to them. Reserved; nothing in this package emits it yet.
 *
 * The field is REQUIRED, not optional. An optional field would let a future rule omit it, and a
 * missing tier is not a neutral omission: it reads as "unknown provenance" in a report where
 * every other finding has one, which is exactly the ambiguity the field was added to remove.
 *
 * ## Why the union is declared locally instead of imported
 *
 * The wiki's `LintTierV1` is the same three values, and importing it is forbidden: `wiki -> kg`
 * and `kg -> wiki` are both refused by the dimension boundary rule (`eslint.config.mjs`,
 * `KG_BOUNDARY`), and the gate that enforces it is not negotiable for a type-level convenience.
 * So the union is declared here and pinned equal to the wiki's by the shape test in `@repo/api`,
 * the one package permitted to see both sides — the same arrangement that already holds the
 * axis shape to the wiki's contract.
 *
 * ## Why `class` is required
 *
 * A KG finding is a statement about one of TWO tables: `ontology_entities` or
 * `ontology_relationships`. The schema carries no discriminator column, so nothing downstream
 * can recover the class of a row from the row itself, and a count of "findings" that mixes both
 * is a number whose unit is unknown. "3 findings" over a graph with two classes is a lie by
 * omission; "3 entity findings and no relationship findings" is a fact. Every axis in the graph
 * health report names its population for the same reason
 * (`packages/llmwiki-kg/ts/src/core/health/class-composition.ts`), and this field is the
 * finding-level form of that obligation.
 *
 * The unused direction of A8 is where the field earns its keep hardest: a declared type with no
 * row has NO row to read a class from, so the class travels with the declaration's field
 * (`entityTypes` versus `relationshipTypes`) and this shape is the only place that survives into
 * the report.
 *
 * ## Why `subject` rather than a row id
 *
 * The subject is the identity a reader recognizes: the type value a rule judged, and — for a
 * rule about a relationship — the type plus its endpoints. An opaque uuid would make a finding
 * that a human must act on by editing a declaration unreadable without a second query.
 *
 * ## Why the reported order is declared here too
 *
 * Every rule's list is sorted by rule, then class, then subject, and never by the order rows
 * arrived in — that order is a property of PostgreSQL's heap and not of the graph, so a lint
 * that inherited it would report churn over unchanged data and a diff between two lints would
 * stop meaning anything. The key belongs to the finding's shape, not to any one rule, so it is
 * declared once here beside the shape and every rule sorts with it rather than writing its own
 * copy: four private copies of one comparator are four chances to disagree about what "the
 * report's order" is. Where one subject legitimately carries several findings, the message is
 * the final key and {@link sortFindingsByMessage} states that variant once.
 */

/** How loudly a finding speaks, in the wiki linter's vocabulary — never a provenance tier. */
export type KgSeverity = "error" | "warning" | "info";

/**
 * Where the finding came from, which is a different question from its severity.
 *
 * `deterministic` means it is reproducible from stored rows alone. `provider-judgement` means it
 * records what a model or provider asserted and may not reproduce. `derived-view` means it
 * summarises a derived view rather than a rule applied to rows. Both non-deterministic members
 * are reserved and unused today; the union names them so a future consumer never has to guess
 * what a value it has never seen means.
 */
export type KgTier = "deterministic" | "provider-judgement" | "derived-view";

/**
 * Which table the finding is about — the entity rows, or the relationship rows.
 *
 * The KG schema has no class column, so this is carried by the rule and by the ontology field a
 * declaration came from, and it is required because a count whose class is unnamed cannot be
 * interpreted by the reader who receives it.
 */
export type KgFindingClass = "entity" | "relationship";

/**
 * One finding of the KG lint: a rule, a severity, a provenance tier, a class, a subject, a
 * sentence.
 *
 * Every field is required and readonly. Required because each one answers a question a consumer
 * actually asks (which rule, how loud, can I reproduce it, over which class, about what, and
 * why), and readonly because a finding is a statement about a past read: a caller that edited
 * one afterwards would be editing a report.
 */
export interface KgFinding {
  /** The rule's stable id, e.g. `kg.type-undeclared`. What a consumer filters on. */
  readonly rule: string;
  /** How bad this is if true — the wiki's three, because severity is not provenance. */
  readonly severity: KgSeverity;
  /** Where the finding came from: `deterministic` today, and the other two reserved. */
  readonly tier: KgTier;
  /** Which table the finding is about; never inferable from the row, so it travels here. */
  readonly class: KgFindingClass;
  /** The identity a reader recognizes: the type value, or a relationship's type and endpoints. */
  readonly subject: string;
  /** What the rule found, in one sentence, naming the subject and the declaration it judged. */
  readonly message: string;
}

/**
 * Compare two strings by code unit, so the order is a property of the data and not of a locale.
 *
 * @param left - First string.
 * @param right - Second string.
 * @returns A negative, zero or positive number, as a comparator requires.
 */
export function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * Compare two findings on the three keys every rule shares: rule, then class, then subject.
 *
 * @param left - First finding.
 * @param right - Second finding.
 * @returns A negative, zero or positive number, as a comparator requires.
 */
function compareFindings(left: KgFinding, right: KgFinding): number {
  return (
    compareText(left.rule, right.rule) ||
    compareText(left.class, right.class) ||
    compareText(left.subject, right.subject)
  );
}

/**
 * Put findings in the one order the lint reports them.
 *
 * Sorted by rule, then class, then subject, so two runs over unchanged data produce identical
 * lists and a diff between two lints means something. One subject is deliberately NOT unique: two
 * entities of one Stack can carry the same name while holding distinct identity keys, and their
 * two findings are then indistinguishable — which is the honest statement, since the rule's
 * subject is the name.
 *
 * @param findings - The findings to order.
 * @returns A new, ordered list.
 */
export function sortFindings(findings: readonly KgFinding[]): readonly KgFinding[] {
  return [...findings].sort(compareFindings);
}

/**
 * The same order, with the message as the final key.
 *
 * For a rule whose findings share a subject: one pair carries one A6 finding per chunk, and one A9
 * relationship type may connect several pairs the declaration forbids. A subject is then not
 * unique, so the message decides between findings the three shared keys cannot tell apart, and two
 * runs over unchanged data still produce the same list.
 *
 * @param findings - The findings to order.
 * @returns A new, ordered list.
 */
export function sortFindingsByMessage(findings: readonly KgFinding[]): readonly KgFinding[] {
  return [...findings].sort(
    (left, right) => compareFindings(left, right) || compareText(left.message, right.message),
  );
}
