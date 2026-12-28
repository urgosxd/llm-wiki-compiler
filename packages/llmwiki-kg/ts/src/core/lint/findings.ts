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
 * The one thing both shapes now take from the bottom layer is the THREAT AXIS — the `Threat`
 * union and the default table that fills it — because that axis is a decision about ingest, not
 * about either dimension's rows: `@repo/foundation` may declare the vocabulary and this file may
 * name it, which no `kg -> wiki` reach could. See the `threat` field below.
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
 * ## Why every finding names its engine and its assumption (S3)
 *
 * Two findings that look alike are not the same claim. A shape's `sh:minCount` reports a value the
 * graph REQUIRES and did not find — a closed-world reading of the rows, where absence is evidence.
 * An entailment reports what follows from what IS stored and says nothing about what is absent,
 * because the missing owner may simply be unknown to this graph — an open-world reading, where
 * absence is not evidence. Mixing the two in one report without labelling them is how a
 * missing-value defect becomes an "inferred" fact nobody can check.
 *
 * So the pair travels IN the finding and not in the documentation: {@link FindingEngine} names the
 * reasoning system that decided it and {@link FindingAssumption} names what that system assumed
 * about the values it did not find. Both are REQUIRED, for the reason `tier` is required — an
 * optional field lets a producer stay silent, and a silent producer is indistinguishable from one
 * nobody has looked at yet. The honest label for a rule a declared constraint settles is
 * `deterministic`, whatever expression of that constraint evaluated it: naming the engine a rule
 * WILL move to is the same defect as naming none at all, and moving a rule from code onto shapes
 * changes no reasoning, so it changes no label here.
 *
 * The two fields are NOT part of a finding's identity: `finding-id.ts` hashes an explicit array of
 * `[stackId, rule, class, subject, message, occurrence]`, so relabelling a rule onto another engine
 * cannot rename a finding a consumer already holds. Pinned by `lint-stack.test.ts` against a
 * literal id.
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
 *
 * ## Why a judgement's provenance travels on the finding (S3)
 *
 * A `provider-judgement` finding records what a MODEL asserted, and four facts about that assertion
 * were previously dropped between the assessment and the row: the confidence the model answered
 * with, the classification it chose, the severity band it named, and its explanation. The rule's own
 * severity and threat were written as literals instead, so the numbers a reader would need to weigh
 * the judgement never left the process. They travel here now, as OPTIONAL fields, because the fields
 * describe a judgement and only the semantic rules make one: the deterministic rules decide from
 * declared constraints, have nothing to be confident about, and must not be forced to invent a
 * value. An absent field is omitted by `JSON.stringify`, so no existing report or golden moves.
 *
 * They are NOT part of the finding's identity — `finding-id.ts` hashes an explicit array of
 * `[stackId, rule, class, subject, message, occurrence]` — so a re-assessment that answers 0.91 and
 * then 0.88 about the same pair keeps one id, which is the whole reason confidence is hashed
 * nowhere.
 *
 * ## Why the id lives on {@link KgIdentifiedFinding} and not on {@link KgFinding}
 *
 * A rule decides CONTENT; the report carries IDENTITY. {@link KgFinding} is what a detector
 * answers, and it holds no id, because a rule that minted its own id would be a second definition
 * of identity — one per rule, free to disagree with the others about what makes two findings the
 * same. The id is stamped once, over the whole composed report, by `finding-id.ts`, so there is
 * one derivation and every rule inherits it. The stamping also has to happen after composition:
 * the occurrence counter an id carries is assigned by scanning the report's own order, and no
 * single detector can see that order. Keeping the pre-id shape as its own type is what holds each
 * detector's return annotation honest rather than letting a rule claim it knows an id it does not.
 */
import type { Threat } from "@repo/foundation";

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
 * Which class a finding names when it crosses the store and DTO boundary: one of the two KG tables,
 * or the prose class a wiki page paragraph carries.
 *
 * ## Why `KgFindingClass` stays closed and this union is the boundary's
 *
 * `KgFindingClass` is the class-as-table vocabulary: `CLASS_TABLES` (`./classes.ts`) maps each
 * member to the table a rule reads with `sql.raw`, and `CLASS_WORDING`
 * (`./type-composition-axis.ts`) gives each one a noun, so widening THAT union would widen a raw
 * identifier path and an axis vocabulary the KG report counts. A prose finding is about no KG table
 * at all — its subject is a page paragraph and its citation — so it is a finding class the
 * STORE serves and a composed report carries, and never a table a rule reads.
 *
 * The boundary union is what `KgFinding.class`, `StoredContradictionFinding.class` and
 * `ContradictionFindingInput.class` name, so a stored prose row composes into a report and an
 * acceptance can find it by its `kgf:` id without either side learning to treat `prose` as a
 * table.
 */
export type FindingClass = KgFindingClass | "prose";

/**
 * Which of the two reasoning systems decided a finding — the reasoning, not the library.
 *
 * `deterministic` is everything a declared constraint settles: the rules this package evaluates in
 * code, and the shapes a shapes engine evaluates over the same declaration. Which of those two
 * expressed the rule is not a difference in ENGINE, because both read one closed set of stored
 * rows against one declared constraint; the axis that actually differs between them is
 * {@link FindingAssumption}, not this one.
 *
 * `semantic` is judgement rather than a constraint: a contradiction stated in natural language, a
 * question of context, of ambiguity, of two spellings meaning one thing. JEV and the model decide
 * those, and a library name is not what a reader weighs a finding by.
 *
 * Naming the engine is what lets a reader weigh a finding without reading the rule: two findings
 * can share a rule id, a severity and a class and still be different kinds of claim. OWL is
 * deliberately absent: this system never adopted a reasoner, so an `owl` value would claim a
 * capability nothing here has. If OWL is ever adopted it enters as `deterministic` + `open-world`.
 */
export type FindingEngine = "semantic" | "deterministic";

/**
 * What a validator assumed about the values it did not find.
 *
 * `closed-world` — absence is evidence: a required value nobody stored is reported as a violation,
 * which is the reading `sh:minCount` states and every rule in this package takes today.
 *
 * `open-world` — absence is NOT evidence: an entailment states what follows from the stored rows
 * and stays silent about what it cannot see, because the value it wants may exist where this graph
 * cannot look. An unknown owner does not make a missing owner.
 *
 * `assumption` is the axis that distinguishes a SHACL presence check from an OWL entailment: if
 * OWL is ever adopted it enters as `deterministic` + `open-world`, not as a third engine.
 */
export type FindingAssumption = "closed-world" | "open-world";

/**
 * One question a published finding asks, and the finding it must be answered against (S2).
 *
 * ## Why the entry repeats the finding's id
 *
 * So a consumer attaches a question to a ROW without matching on text. The id is the same string
 * {@link KgIdentifiedFinding.id} carries — copied, never re-derived here, because a second mint of
 * one identity is a second place it can stop agreeing (`finding-id.ts` states the derivation, and
 * that derivation does not read this entry). Without it a panel holding a late-arriving question
 * set could pair it to a drawn row only by comparing prose, which is a heuristic that hides one
 * finding behind another.
 *
 * ## Why `text` is the judged sentence and not a second generator
 *
 * The question channel this package already publishes is the contradictions member of a job record
 * (`JobContradictionState.questions`), and the text it carries for a finding is that finding's own
 * judged `message` — the sentence quoting both stored assertions. This entry serves that SAME
 * source, because a second wording of "what must a human answer" would be a second definition of
 * the question, and the two would drift the first time either was edited.
 */
export interface KgFindingQuestion {
  /** The stable `kgf:` id of the finding this question is about; the SAME string its row carries. */
  readonly findingId: string;
  /** What the human must answer to unblock, in the judged sentence the finding already states. */
  readonly text: string;
}

/**
 * One finding of the KG lint: a rule, a severity, a provenance tier, a class, a subject, a
 * sentence.
 *
 * This is the CONTENT a rule decides, and the type every detector answers. The id a report serves
 * is stamped over the composed list and belongs to {@link KgIdentifiedFinding}, never to a rule's
 * own answer — see the header for why that separation is the point.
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
  /** Which class the finding names: a KG table, or the prose class the store serves. */
  readonly class: FindingClass;
  /** The identity a reader recognizes: the type value, or a relationship's type and endpoints. */
  readonly subject: string;
  /** What the rule found, in one sentence, naming the subject and the declaration it judged. */
  readonly message: string;
  /**
   * Which reasoning system decided this finding. See {@link FindingEngine}.
   *
   * Required: a finding that cannot say what produced it leaves the reader guessing at how far to
   * trust it, and every rule in this package answers `deterministic`, because a declared constraint
   * settles them all — whether this package's code or a shapes engine evaluates that constraint. A
   * rule that ever judges meaning instead of a constraint answers `semantic`, in the commit that
   * wires the judgement and never before.
   */
  readonly engine: FindingEngine;
  /**
   * What that validator assumed about the values it did not find. See {@link FindingAssumption}.
   *
   * Required, and required beside `engine` rather than folded into it, because the assumption is
   * the part a reader must not have to infer. Closed-world presence says "this graph requires the
   * value and does not hold it"; open-world entailment says "this follows from what is stored" and
   * makes no claim about what is missing. Every finding here is `deterministic` and closed-world,
   * because all of them treat a row nobody stored as a defect.
   */
  readonly assumption: FindingAssumption;
  /**
   * How much this finding threatens an ingest, when the rule says more than its severity does.
   *
   * The same axis the wiki's `LintResult` carries, declared once in `@repo/foundation` with the
   * default table beside it. Stored, never derived: an ABSENT value means "the default for my
   * severity", so a reader must not read this field directly — `threatOf`
   * (`@repo/foundation`) fills the default in the one place it is filled. The blocking class is
   * then reachable only by a rule that declares it explicitly, so this axis's arrival changes no
   * shipped finding's class.
   *
   * Optional on the TYPE only: every rule builds a `KgFinding` unchanged, and a field that is not
   * there is omitted by `JSON.stringify`, so no report or golden moves.
   */
  readonly threat?: Threat;
  /**
   * How confident the model was in the classification, verbatim from its answer (S3).
   *
   * Present only on a judgement: a deterministic rule reproduces, so it has nothing to be confident
   * about. Never an input to the finding's id, and never read here — the reporting floor and the
   * `HIGH` arm read it (`core/contradiction/severity.ts`, `core/lint/semantic-judgement.ts`).
   */
  readonly confidence?: number | undefined;
  /** The classification the model chose, verbatim, for a reader weighing the message (S3). */
  readonly classification?: string | undefined;
  /**
   * The severity band the model answered, verbatim from the ordered scale (`SEVERITY_BANDS`).
   *
   * Carried as the model's own word rather than as a number, so the one scale stays the only table;
   * absent when the producer never asked the severity question.
   */
  readonly severityBand?: string | undefined;
  /**
   * Why the judgement came out this way, in the deterministic sentence the assessor built (S3).
   *
   * Built from structural facts — the guards' basis and the band — never from model prose, so it is
   * safe to serve: it says which rule decided the pair, not what a vendor felt about it.
   */
  readonly explanation?: string | undefined;
  /**
   * The questions a human owes about this finding, when the producer has DECIDED about them (S2).
   *
   * ## Present-and-empty is a different answer from absent, and this is the field that keeps them
   *
   * `[]` means the producer looked and there is genuinely nothing to ask — the shape of a `MEDIUM`
   * judgement, which is reported and never blocks. An ABSENT key means the producer did not decide
   * at all: the deterministic rules answer no questions, so their findings are published without
   * this member rather than with an empty list that would claim a decision nobody made. Absence and
   * emptiness are therefore two readings of one payload, and a consumer must branch on PRESENCE
   * (`"questions" in finding`), never on truthiness.
   *
   * ## Why it is optional on the TYPE and unconditional on the producer
   *
   * Optional because the member is additive: a finding a rule answered, and every report a
   * pre-cutover reader holds, carries no such key and must keep meaning exactly what it meant.
   * Unconditional in `stored-contradictions.ts`, the one composer that pairs a question with a
   * finding, so a judged row always STATES its answer.
   *
   * Nothing here is capped: capping would be a question never asked, and the grave tier is what a
   * human owes an answer for, one finding at a time.
   */
  readonly questions?: readonly KgFindingQuestion[] | undefined;
  /**
   * The `res_` block token the finding is held by, when one is still OPEN (S3).
   *
   * The same handle the block channel publishes (`list_contradiction_blocks`, the compile refusal's
   * `pending.tokens`), carried on the row so a reader that drew a finding already holds what
   * answers it. ABSENT when no block holds this finding — an answered block, or a judgement no
   * block was ever opened for — which is a statement, never an empty string.
   *
   * Never an input to the finding's id: `finding-id.ts` hashes an explicit array of
   * `[stackId, rule, class, subject, message, occurrence]`, so carrying a token cannot rename a
   * finding a consumer already holds.
   */
  readonly token?: string | undefined;
}

/**
 * A finding as the composed report serves it: the rule's content plus the id that names it.
 *
 * The id is derived from the content itself (see `core/lint/finding-id.ts`), so the report is
 * self-describing: a reader that received only the JSON can recompute the id of a finding it
 * holds, and a later accept call can name one finding without ever receiving the object. Nothing
 * in this package may invent an id another way — that is the whole reason the id is stamped in
 * one place, over the composed list, after every rule has spoken.
 *
 * Every detector, axis measurement and ordering helper keeps taking {@link KgFinding}, because
 * none of them has any business reading an id, and a rule cannot be tempted to mint one.
 */
export interface KgIdentifiedFinding extends KgFinding {
  /** `kgf:` and sixteen hex characters of the sha256 over the finding's own content. */
  readonly id: string;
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
