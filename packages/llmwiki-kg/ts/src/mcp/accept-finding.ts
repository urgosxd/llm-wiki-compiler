/**
 * @file packages/llmwiki-kg/ts/src/mcp/accept-finding.ts
 * @description `accept_finding`: the repair path's own MCP surface for one lint finding. It
 * receives an id, recomputes the report itself, and records the decision in the durable acceptance
 * store — or answers a NAMED refusal and writes nothing.
 *
 * ## Why this is a separate surface and not an option on `lint_kg`
 *
 * The linter never writes (S5). A repair path bolted onto the detector would be a second writer
 * outside the mutation lock and outside the audit, and the campaign rejects it by rule — so the
 * action lives here, as its own tool, and the detector does not know it exists. The write goes
 * through `core/lint/finding-acceptances.ts`, which is reachable from this surface and from nothing
 * the report runs.
 *
 * ## Why it recomputes the finding instead of receiving it
 *
 * `findingId` is the ONLY value that crosses between the two surfaces (S3). This handler takes no
 * finding object, builds no intent from its arguments, and cannot be talked into judging one: it
 * runs the same report `lint_kg` serves over the same rows and looks the finding up by id — the
 * rules' findings and the contradictions the engine already persisted, composed from their rows
 * and never judged again. The argument is two strings, and its input schema declares no third
 * property, because a payload the detector composed and the writer consumed would be exactly the
 * shared shape the boundary forbids.
 *
 * ## Why a refusal is a DOMAIN OUTCOME and not an error envelope
 *
 * A well-formed request that this surface answers with a refusal is not a failed call: the caller
 * asked a question about a real report and got a real answer naming what stands in the way. So the
 * refusal is a JSON text result with `isError` unset, following the established idiom for a domain
 * outcome (`publicationRefusal` in the wiki, `state`+`reason` in the foundation health report), NOT
 * `errorResult`, whose text is prose only. Argument errors — an absent or malformed `stackId`, an
 * absent or non-string `findingId` — stay `errorResult`, because a call that named no subject was
 * never a question about a report.
 *
 * ## Why the rule registry is ONE total map, and what it no longer decides
 *
 * `RULE_ANCHORS` is `Readonly<Record<RuleId, RuleAnchor>>`, keyed by the detectors' own exported
 * rule constants — ALL FOURTEEN of them, which is every rule this package's lint can fire, the four
 * the shapes engine raises and the prose rule included — so a rule added to that union without an
 * entry here is a
 * COMPILE error. The union is hand-written, so that error only covers a rule somebody thought to
 * add to it; the runtime half is a test that derives the exported `KG_*_RULE` constants from the
 * package's own sources and requires this registry's key set to be exactly them, so a FIFTEENTH
 * rule nobody registers fails loudly instead of refusing a served finding at runtime (S3).
 *
 * What the map does NOT do any more is decide whether an acceptance is possible. The store is keyed
 * by finding id and scoped by Stack (S1), so acceptance does not need a row to land on and every
 * rule the lint can fire is accept-capable. The entry therefore keeps its other job: it is the
 * record of which row anchor a rule would have needed, so a refusal can name a concrete anchor and
 * a reader can see why eight of the fourteen have none. The FIVE `rowAnchored` rules keep one
 * CONSEQUENCE and no longer a precondition: their subjects are display NAMES that more than one row of
 * the Stack may carry, so this surface counts the rows that carry it and, when there are several,
 * says in the answer that the acceptance covers only the occurrence the finding names. The count
 * refuses nothing — a finding a human cannot close is a block with no exit — and it never guesses
 * which row was meant, because the store is keyed by finding id and that id already names one
 * occurrence (`core/lint/finding-id.ts`).
 *
 * A rule id the map does not classify still refuses BY NAME through {@link unsupportedRuleRefusal},
 * which is exported precisely so that refusal is reachable and testable without faking a report.
 *
 * ## The counts contract, which the store now satisfies (S3)
 *
 * The payload carries `findingCount` and `acceptedCount` together on purpose. An ACCEPTED finding
 * answers the Stack's total acceptances after its own insert — so `acceptedCount + 1` holds
 * literally, and a second acceptance of the same id answers the same total rather than `1` — while
 * `findingCount` stays the length of the report this call recomputed, unfiltered, because accepting
 * a finding never changes what the detector found. A REPAIRED finding would leave both counts
 * unchanged and be absent from the next report; this surface does not claim repair and could not
 * prove it from one call, so it never answers `repaired`.
 *
 * ## `verified` is not an acceptance store (S4)
 *
 * Nothing here writes an entity or relationship row, and nothing here reads or flips `verified`:
 * flipping it changes `?verified_only=true` export membership and permanently pushes the row into
 * `refused_verified`, which is a different judgement about the graph. The decision lives in
 * `kg_finding_acceptances` and nowhere else, which is why this surface's own test compares the
 * subject row's full stored content before and after an acceptance.
 *
 * ## What is verified before anything is written
 *
 * An id the current report does not carry is refused as `finding_not_found`; an id that is not
 * even a `kgf:` id is refused as `malformed_finding_id:<value>` using the store's own rule
 * (`isFindingId`), so the surface and the store cannot disagree about the format. Both refusals are
 * built from the report this call already recomputed, so a refused call reaches no transaction and
 * takes no lock. The store refuses a malformed id again — before its transaction opens — and that
 * error is translated here into the same named refusal, so a caller that somehow bypassed the
 * pre-check would still be answered rather than crashed.
 */
import { sql } from "drizzle-orm";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import {
  isFindingId,
  MalformedFindingIdError,
  recordAcceptance,
} from "../core/lint/finding-acceptances.js";
import type { KgIdentifiedFinding } from "../core/lint/findings.js";
import { lintKgStackWithContradictions } from "../core/lint/stored-contradictions.js";
import { retirementClause } from "../core/retirement-filter.js";
import { KG_MISSING_RELATION_RULE } from "../core/lint/missing-relation.js";
import {
  KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE,
  KG_ORPHAN_ENTITY_RULE,
} from "../core/lint/orphan-entity.js";
import { KG_RELATIONSHIP_DOMAIN_RANGE_RULE } from "../core/lint/relationship-consistency.js";
import {
  KG_ONTOLOGY_ACYCLICITY_RULE,
  KG_TYPE_UNDECLARED_RULE,
  KG_TYPE_UNUSED_RULE,
} from "../core/lint/type-consistency.js";
import {
  KG_RELATIONSHIP_CYCLE_RULE,
  KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE,
  KG_RELATIONSHIP_REQUIRED_MISSING_RULE,
  KG_RELATIONSHIP_UNATTRIBUTED_RULE,
} from "../core/rdf/rules.js";
import { KG_PROSE_CONTRADICTION_RULE } from "../core/lint/prose-contradiction-rule.js";
import { KG_SEMANTIC_CONTRADICTION_RULE } from "../core/lint/semantic-contradiction.js";
import { KG_SEMANTIC_TYPE_MISMATCH_RULE } from "../core/lint/semantic-contradiction.js";
import { db } from "../db.js";
import type { Database } from "../db.js";
import type { McpDependencies } from "./handlers.js";
import { checkedStackId, errorResult, textResult } from "./handlers.js";

/** No finding in the recomputed report carries the id: the data moved, or the id is not ours. */
const FINDING_NOT_FOUND = "finding_not_found";

/** The token an acceptance answers with, so both outcomes name themselves the same way. */
const ACCEPTED = "accepted";

/** The prefix of the refusal an id `deriveFindingId` could never emit earns. */
const MALFORMED_FINDING_ID_PREFIX = "malformed_finding_id:";

/** The prefix of the refusal a rule the registry does not classify earns. */
const UNSUPPORTED_RULE_PREFIX = "unsupported_finding_rule:";

/**
 * The refusal code for a finding whose rule the anchor registry does not classify.
 *
 * The rule id travels inside the code, so a caller learns WHICH rule is refused without parsing the
 * sentence beside it.
 *
 * @param rule - The finding's rule id, as the report spelled it.
 * @returns The refusal code, `unsupported_finding_rule:<rule>`.
 */
function unsupportedFindingRule(rule: string): string {
  return `${UNSUPPORTED_RULE_PREFIX}${rule}`;
}

/** What every graph tool answers when the client names no `findingId`. */
const MISSING_FINDING_ID_ERROR = "Error: 'findingId' must be provided.";

/**
 * The refusal for a `findingId` that is present and not a string.
 *
 * The MCP argument channel enforces nothing — the `inputSchema` is advice — and the value this
 * surface must never accept is a finding object: that is the shared payload S3 forbids. So a
 * non-string is refused before any read, with the same wording convention the sibling argument
 * refusals use.
 */
const FINDING_ID_TYPE_ERROR = "Error: 'findingId' must be a string.";

/** How one rule's subject relates to the stored rows an acceptance would have named. */
export interface RuleAnchor {
  /**
   * True when the subject names stored rows at all; only `kg.orphan-entity` does.
   *
   * It does NOT decide whether an acceptance is possible: the store is keyed by finding id, so
   * every classified rule is accept-capable. What it decides is whether the answer has to COUNT
   * the rows the subject names, so a name several rows carry is answered with the occurrence the
   * acceptance covers instead of leaving a caller to guess which row the decision was about.
   */
  readonly rowAnchored: boolean;
  /** What the subject IS, in one clause, so a refusal can name the concrete anchor. */
  readonly anchor: string;
  /** Why no row identity exists, in a clause that reads after `so`. */
  readonly why: string;
}

/**
 * The rule ids the anchor registry classifies: all FOURTEEN rules the lint can fire.
 *
 * Written as the rule constants' own literal types rather than as `string`, because that is what
 * makes {@link RULE_ANCHORS} a total record: a rule added to this union without an entry below is a
 * compile error rather than an unclassified rule at runtime.
 *
 * This union is one half of the totality guard and the WRITTEN half: it cannot notice a rule whose
 * module nobody opened. The derived half is the test that reads every exported `KG_*_RULE` constant
 * out of the package's sources and requires the registry's keys to be exactly that set.
 */
export type RuleId =
  | typeof KG_ORPHAN_ENTITY_RULE
  | typeof KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE
  | typeof KG_MISSING_RELATION_RULE
  | typeof KG_RELATIONSHIP_DOMAIN_RANGE_RULE
  | typeof KG_RELATIONSHIP_REQUIRED_MISSING_RULE
  | typeof KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE
  | typeof KG_RELATIONSHIP_UNATTRIBUTED_RULE
  | typeof KG_RELATIONSHIP_CYCLE_RULE
  | typeof KG_TYPE_UNDECLARED_RULE
  | typeof KG_TYPE_UNUSED_RULE
  | typeof KG_ONTOLOGY_ACYCLICITY_RULE
  | typeof KG_SEMANTIC_CONTRADICTION_RULE
  | typeof KG_SEMANTIC_TYPE_MISMATCH_RULE
  | typeof KG_PROSE_CONTRADICTION_RULE;

/**
 * The rule → anchor classification, declared once and read by every branch.
 *
 * Per rule: `kg.orphan-entity`'s subject is the entity NAME, which `ontology_entities` rows carry
 * — a row-anchored rule. So is `kg.orphan-entity-rejected-only`'s: it names the same kind of
 * thing, the entity whose every edge the ontology refused, so an acceptance has to count the rows
 * that name carries exactly as its sibling's does. `kg.missing-relation`'s subject is two entity names plus the chunk
 * they co-occur in, and no row records a missing edge. `kg.relationship-domain-range`'s subject is
 * a relationship TYPE, which many rows carry. `kg.type-undeclared`'s subject is a type VALUE, which
 * many rows share. `kg.type-unused`'s subject is a declared type NO row carries.
 * `kg.ontology-acyclicity-undeclared`'s subject is the Stack's own declaration, which carries no
 * verdict row a finding could land on. `kg.relationship-cycle`'s subject is a PATH over many
 * relationship rows, which no one row carries. `kg.relationship-unattributed-result`'s subject is
 * the focus node of a shapes result this projection could not resolve to a pair, so even the row it
 * points at is one the projection does not hold. `kg.relationship-required-missing`'s subject is
 * the NAME of the entity that does not carry the count its own ontology requires, which
 * `ontology_entities` rows carry — a row anchor like the orphan rule's, because what the finding
 * names is a stored entity rather than a pair, a path or the declaration.
 * `kg.relationship-max-count-exceeded` names the SAME kind of thing — the entity that asserted more
 * edges than its ontology permits, resolved at `core/rdf/validate.ts` from the projection's own
 * entity names for a max-count result exactly as for a min-count one — so it takes its sibling's
 * anchor. Only the SENTENCE differs (an excess, in `core/rdf/rules.ts`'s `maxCountExceededSentence`),
 * and an anchor is about which rows a subject names, never about which fact the sentence states.
 * `kg.semantic-contradiction`'s subject is the PAIR
 * key of two stored assertions the semantic classifier judged contradictory — two rows, not one, so
 * no single relationship row carries it. The prose rule's subject is a wiki page paragraph together
 * with the source span its citation names, held in the finding's `prose` object and in no entity or
 * relationship row, so it is a non-row anchor like the pair key.
 *
 * The keys are the detectors' own exported rule ids rather than repeats of those strings, so a
 * renamed rule cannot leave this map silently describing a rule the lint no longer emits.
 */
export const RULE_ANCHORS: Readonly<Record<RuleId, RuleAnchor>> = {
  [KG_ORPHAN_ENTITY_RULE]: {
    rowAnchored: true,
    anchor: "an entity name that ontology_entities rows carry",
    why: "the subject names rows this Stack holds, so an acceptance names one occurrence of that name rather than the row itself",
  },
  [KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE]: {
    rowAnchored: true,
    anchor: "an entity name that ontology_entities rows carry",
    why: "the subject names rows this Stack holds, so an acceptance names one occurrence of that name rather than the row itself — the same anchor as the orphan rule's, because the two rules differ in state and not in subject",
  },
  [KG_MISSING_RELATION_RULE]: {
    rowAnchored: false,
    anchor: "a pair of entity names plus the chunk they co-occur in",
    why: "no stored row records a missing edge",
  },
  [KG_RELATIONSHIP_DOMAIN_RANGE_RULE]: {
    rowAnchored: false,
    anchor: "a relationship type that many relationship rows carry",
    why: "no single row carries it",
  },
  [KG_TYPE_UNDECLARED_RULE]: {
    rowAnchored: false,
    anchor: "a type value that many rows share",
    why: "no single row carries it",
  },
  [KG_TYPE_UNUSED_RULE]: {
    rowAnchored: false,
    anchor: "a declared type that no row of this Stack carries",
    why: "the declaration's own field is the subject, and no row exists to name it",
  },
  [KG_ONTOLOGY_ACYCLICITY_RULE]: {
    rowAnchored: false,
    anchor: "the Stack's own ontology declaration",
    why: "the subject is the declaration's silence, and repairing a declaration is a different action",
  },
  [KG_RELATIONSHIP_CYCLE_RULE]: {
    rowAnchored: false,
    anchor: "a cycle key over the edges of one type the declaration calls acyclic",
    why: "the cycle is a PATH, so no single relationship row carries it",
  },
  [KG_RELATIONSHIP_REQUIRED_MISSING_RULE]: {
    rowAnchored: true,
    anchor: "an entity name that ontology_entities rows carry",
    why: "the subject is the entity's stored name, which more than one row of the Stack may carry, so the answer counts the rows that carry it",
  },
  [KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE]: {
    rowAnchored: true,
    anchor: "an entity name that ontology_entities rows carry",
    why: "the subject is the same stored entity name its sibling names — the rule reports an EXCESS on that entity rather than a shortfall, which changes the sentence and not the rows that carry the name — so the answer counts those rows exactly as the sibling's does",
  },
  [KG_RELATIONSHIP_UNATTRIBUTED_RULE]: {
    rowAnchored: false,
    anchor: "the focus node of a shapes result the adapter could not resolve to a pair",
    why: "the node names a row this projection does not hold, which is what made it unattributable",
  },
  [KG_SEMANTIC_CONTRADICTION_RULE]: {
    rowAnchored: false,
    anchor: "the pair key of two stored assertions the semantic classifier judged contradictory",
    why: "the subject is the PAIR's own order-independent key, so no single relationship row carries it",
  },
  [KG_SEMANTIC_TYPE_MISMATCH_RULE]: {
    rowAnchored: true,
    anchor: "an entity name that ontology_entities rows carry",
    why: "the subject is the entity's stored name, which more than one row of the Stack may carry, so the answer counts the rows that carry it",
  },
  [KG_PROSE_CONTRADICTION_RULE]: {
    rowAnchored: false,
    anchor: "a prose claim on a wiki page together with the source span its citation names",
    why: "the subject names a page paragraph and its citation, not an entity or relationship row",
  },
};

/**
 * The registry entry for `rule`, or `undefined` when the registry never classified it.
 *
 * The single lookup every branch uses, so "is this rule classified" is asked once and with the
 * registry's own keys (S3). Exported so a caller — and this surface's own test — can ask the
 * registry the same question the handler asks, without a lint report to stand behind it.
 *
 * @param rule - The finding's rule id, as the report spelled it.
 * @returns The entry, or `undefined` for a rule the registry does not name.
 */
export function anchorOf(rule: string): RuleAnchor | undefined {
  return Object.hasOwn(RULE_ANCHORS, rule) ? RULE_ANCHORS[rule as RuleId] : undefined;
}

/**
 * The answer to one well-formed request: an acceptance, or a refusal.
 *
 * The key order is part of the payload's contract and is the order declared here, because a caller
 * diffing two answers should not see churn from a serialiser's opinion. Both outcomes carry all
 * seven keys: `outcome` and `reason` name what happened, `rule` is `null` only when no finding
 * matched, `findingCount` is the report's own length, and `acceptedCount` is the Stack's total.
 * NOT exported: this is the shape {@link payloadResult} serialises, and only it may name it.
 */
interface AcceptancePayload {
  /** `accepted` when a decision was recorded, `refused` when nothing was written. */
  readonly outcome: "accepted" | "refused";
  /** The id the call carried, echoed so a caller can match the answer to its request. */
  readonly findingId: string;
  /** The rule the finding matched, or `null` when no finding carried the id. */
  readonly rule: string | null;
  /** `accepted`, or one of the refusal codes — `unsupported_finding_rule:<rule>` included. */
  readonly reason: string;
  /** How many findings the recomputed report held for that Stack, unfiltered. */
  readonly findingCount: number;
  /** How many acceptances the Stack holds after this call; `0` on every refusal. */
  readonly acceptedCount: number;
  /** One sentence naming what happened, in the caller's own vocabulary. */
  readonly message: string;
}

/**
 * The `findingId` argument, or the refusal to answer with.
 *
 * @param args - The tool arguments.
 * @returns The validated id, or the refusal text.
 */
function checkedFindingId(
  args: Record<string, unknown>,
): { readonly refusal: string } | { readonly findingId: string } {
  if (!("findingId" in args)) return { refusal: MISSING_FINDING_ID_ERROR };
  const value = args["findingId"];
  return typeof value === "string" ? { findingId: value } : { refusal: FINDING_ID_TYPE_ERROR };
}

/**
 * How many entity rows of one Stack carry `name` — the count the answer states when there are
 * several.
 *
 * `unique_name_per_stack` was dropped, so a name is a display value and two rows may share it (the
 * schema's only uniqueness is `unique_identity_per_stack`, and a homonym pair is disambiguated by
 * identity key rather than by spelling); counting is therefore the only honest way to say how many
 * rows the subject names. The figure decides the WORDING and never the outcome: a homonym pair is
 * accepted like any other finding, and this count is what lets the answer say the decision covers
 * one occurrence and not every row of that name. Read-only: one `select`, no verdict filter, the
 * same "a stored row is a row" premise every axis states.
 *
 * @param database - Handle carrying the read.
 * @param stackId - The Stack whose rows are counted.
 * @param name - The subject name the finding carried.
 * @returns The number of rows named.
 */
async function rowsNamed(database: Database, stackId: string, name: string): Promise<number> {
  const rows = await database.execute<{ total: number }>(sql`
    select count(*)::int as total
    from ontology_entities
    where stack_id = ${stackId} and name = ${name}
      ${retirementClause()}
  `);
  return rows[0]?.total ?? 0;
}

/** A well-formed acceptance request: the two values this surface reads, and nothing else. */
interface Acceptance {
  readonly stackId: string;
  readonly findingId: string;
}

/** What {@link checkedAcceptance} answers: the request, or the argument refusal it earned first. */
type CheckedAcceptance =
  | { readonly acceptance: Acceptance; readonly refusal?: undefined }
  | { readonly acceptance?: undefined; readonly refusal: CallToolResult };

/**
 * The two argument guards, in the one order they must run, and the request they accept.
 *
 * The Stack comes first and then the id: a call that got both wrong learns about the Stack, in
 * the same two sentences `lint_kg` answers with, because the prologue is {@link checkedStackId}
 * rather than a second copy of it. Both are argument errors, so both stay {@link errorResult}:
 * a call that named no subject was never a question about a report.
 *
 * @param args - The tool arguments; only `stackId` and `findingId` are read.
 * @returns The validated request, or the refusal result to answer with.
 */
function checkedAcceptance(args: Record<string, unknown>): CheckedAcceptance {
  const stack = checkedStackId(args);
  if (stack.refusal !== undefined) return { refusal: stack.refusal };
  const checked = checkedFindingId(args);
  if ("refusal" in checked) return { refusal: errorResult(checked.refusal) };
  return { acceptance: { stackId: stack.stackId, findingId: checked.findingId } };
}

/** The report an answer is about: its findings, and how many it held. */
interface RecomputedReport {
  readonly findings: readonly KgIdentifiedFinding[];
  readonly findingCount: number;
}

/**
 * Build the result: a JSON text block, `isError` unset — a domain outcome, not a failed call.
 *
 * @param payload - The answer, with its key order already fixed by the interface.
 * @returns The tool result, flagged neither as success nor as a failed call.
 */
function payloadResult(payload: AcceptancePayload): CallToolResult {
  return textResult(JSON.stringify(payload));
}

/**
 * The report the call is about, recomputed exactly as `lint_kg` computes it.
 *
 * No finding object is received: the writer runs the same entry point `lint_kg` serves and looks
 * the id up in what comes back (S3, S5). That entry point composes the contradictions the engine
 * already persisted and does not judge again, so the id of a judged finding — and of every rule's
 * finding — is validated against the report a client actually holds, at no model cost. The count is
 * the report's own length, so a caller can compare it against its own `lint_kg` answer without
 * trusting this surface's opinion.
 *
 * @param database - Handle carrying the read.
 * @param stackId - The Stack whose report is recomputed, already validated.
 * @returns The findings, and how many there are.
 */
async function recomputedReport(database: Database, stackId: string): Promise<RecomputedReport> {
  const lint = await lintKgStackWithContradictions(database, stackId);
  return { findings: lint.findings, findingCount: lint.findings.length };
}

/** The refusal for an id that no finding of the recomputed report carries. */
function notFoundRefusal(findingId: string, findingCount: number): CallToolResult {
  return payloadResult({
    outcome: "refused",
    findingId,
    rule: null,
    reason: FINDING_NOT_FOUND,
    findingCount,
    acceptedCount: 0,
    message:
      `no finding in this Stack's current report carries the id ${findingId}, so there is` +
      " nothing to accept: recompute the report with lint_kg and name an id from it",
  });
}

/**
 * The refusal for an id that is not a shape `deriveFindingId` can emit.
 *
 * The store's own pattern decides, through `isFindingId`, so the surface refuses exactly what the
 * store would refuse — the same value, named the same way, before either opens a transaction.
 *
 * @param findingId - The value the call carried.
 * @param findingCount - The report's own length, so the payload keeps its one shape.
 * @returns The refusal result.
 */
function malformedIdRefusal(findingId: string, findingCount: number): CallToolResult {
  return payloadResult({
    outcome: "refused",
    findingId,
    rule: null,
    reason: `${MALFORMED_FINDING_ID_PREFIX}${findingId}`,
    findingCount,
    acceptedCount: 0,
    message:
      `${findingId} is not a finding id: a lint_kg finding carries a "kgf:" id and sixteen` +
      " lowercase hex characters, so nothing was recorded",
  });
}

/**
 * The refusal for a rule id the anchor registry does not classify (S3).
 *
 * Exported and argument-driven on purpose: the refusal is reachable and testable WITHOUT a lint
 * report to fake, which is the only way to pin the registry's totality guard on its own. The rule
 * travels in the code as well as in the sentence, so a caller learns which rule was refused
 * without parsing prose.
 *
 * @param findingId - The id the call carried, echoed for the caller's own matching.
 * @param rule - The rule the registry never classified.
 * @param findingCount - The report's own length, so the payload keeps its one shape.
 * @returns The refusal result, `isError` unset because this is a domain outcome.
 */
export function unsupportedRuleRefusal(
  findingId: string,
  rule: string,
  findingCount: number,
): CallToolResult {
  return payloadResult({
    outcome: "refused",
    findingId,
    rule,
    reason: unsupportedFindingRule(rule),
    findingCount,
    acceptedCount: 0,
    message:
      `${rule} cannot be accepted: it is a subject this surface cannot resolve to a stored row,` +
      " so no anchor for it is declared in the rule registry, and nothing was recorded",
  });
}

/**
 * The acceptance message for a finding whose subject is a name SEVERAL rows of the Stack carry.
 *
 * One sentence carrying both halves a caller must not have to infer from the graph: how many rows
 * carry the name, and that the decision covers ONE occurrence rather than every row of that name.
 * It names no row, because this surface does not know which one a human meant and must not guess;
 * the finding id already names the occurrence the detector reported.
 *
 * It reads as an acceptance and never as a refusal: an answer that said the decision cannot be
 * made while a path exists would be the lie this campaign keeps deleting.
 *
 * @param finding - The finding whose subject is a shared name.
 * @param named - How many rows of this Stack carry that name.
 * @returns The message an acceptance of one occurrence carries.
 */
function occurrenceMessage(finding: KgIdentifiedFinding, named: number): string {
  return (
    `${finding.rule} names the entity "${finding.subject}", which ${String(named)} rows of this` +
    " Stack carry; this acceptance covers only the occurrence this finding names, not every row" +
    " of that name"
  );
}

/**
 * The acceptance message for every finding whose subject is not a name several rows carry.
 *
 * It states both halves a caller must not have to infer: the decision is durable, and the graph
 * was not touched.
 *
 * @param finding - The finding the decision is about.
 * @param acceptedCount - The Stack's stored total after this acceptance.
 * @returns The message an ordinary acceptance carries.
 */
function plainAcceptanceMessage(finding: KgIdentifiedFinding, acceptedCount: number): string {
  return (
    `the ${finding.rule} finding ${finding.id} is accepted for this Stack: the decision is` +
    ` stored and survives recompilation, this Stack now holds ${String(acceptedCount)}` +
    " acceptance(s), and no entity, relationship or verified flag was touched"
  );
}

/**
 * The answer to an acceptance that was recorded.
 *
 * `acceptedCount` is the store's own answer — the Stack's total after this call's insert — so it is
 * literally the previous value plus one, and `findingCount` is the report this call recomputed,
 * unfiltered: accepting a finding never changes what the detector found.
 *
 * @param finding - The finding the decision is about.
 * @param findingCount - The recomputed report's own length.
 * @param acceptedCount - The Stack's stored total after this acceptance.
 * @param message - The sentence this acceptance earned its branch.
 * @returns The accepted answer.
 */
function acceptedResult(
  finding: KgIdentifiedFinding,
  findingCount: number,
  acceptedCount: number,
  message: string,
): CallToolResult {
  return payloadResult({
    outcome: "accepted",
    findingId: finding.id,
    rule: finding.rule,
    reason: ACCEPTED,
    findingCount,
    acceptedCount,
    message,
  });
}

/**
 * Record the decision for a finding this call has already validated.
 *
 * The store opens its own transaction on the handle it is given — so the acceptance lock and the
 * insert ride the same DSN by construction — and answers the Stack's total after the insert. Its
 * one error is the malformed id, which the pre-check already refused; it is translated here anyway
 * so a caller that somehow skipped that check is answered rather than crashed, by `instanceof` and
 * never by parsing the message.
 *
 * @param database - Handle the write goes through.
 * @param acceptance - The validated request.
 * @param finding - The finding the request names.
 * @param findingCount - The recomputed report's own length.
 * @param named - How many rows carry the subject, when the rule is row-anchored; `undefined` for
 *   every rule whose subject is not a stored name.
 * @returns The accepted answer, or the malformed-id refusal the store raised.
 */
async function recordedResult(
  database: Database,
  acceptance: Acceptance,
  finding: KgIdentifiedFinding,
  findingCount: number,
  named?: number,
): Promise<CallToolResult> {
  try {
    const acceptedCount = await recordAcceptance(database, {
      stackId: acceptance.stackId,
      findingId: finding.id,
      rule: finding.rule,
    });
    const message =
      named !== undefined && named > 1
        ? occurrenceMessage(finding, named)
        : plainAcceptanceMessage(finding, acceptedCount);
    return acceptedResult(finding, findingCount, acceptedCount, message);
  } catch (error) {
    if (error instanceof MalformedFindingIdError) {
      return malformedIdRefusal(error.findingId, findingCount);
    }
    throw error;
  }
}

/**
 * What one well-formed request earns: an acceptance, or the refusal that stands in its way.
 *
 * The branches are ordered by what each one can already know, and every check that can refuse runs
 * BEFORE the store is called, so a refused request writes nothing and takes no lock:
 *
 * 1. the id is looked up in the report this call recomputed — an id the report does not carry
 *    names no finding, and one that is not even a `kgf:` id is refused by the store's own pattern;
 * 2. a rule the anchor registry never classified is refused by name, so no rule is silenced by
 *    omission;
 * 3. the one row-anchored rule has its subject COUNTED, so an acceptance of a name several rows
 *    carry says which occurrence it covers; the count refuses nothing, because a finding a human
 *    cannot close is a block with no exit;
 * 4. everything else is recorded by the store, which answers the Stack's total.
 *
 * @param database - Handle carrying the reads and the write.
 * @param acceptance - The validated request.
 * @param report - The report it is about, already recomputed.
 * @returns The answer to the request.
 */
async function decisionFor(
  database: Database,
  acceptance: Acceptance,
  report: RecomputedReport,
): Promise<CallToolResult> {
  const finding = report.findings.find((candidate) => candidate.id === acceptance.findingId);
  if (finding === undefined) {
    return isFindingId(acceptance.findingId)
      ? notFoundRefusal(acceptance.findingId, report.findingCount)
      : malformedIdRefusal(acceptance.findingId, report.findingCount);
  }
  const anchor = anchorOf(finding.rule);
  if (anchor === undefined) {
    return unsupportedRuleRefusal(finding.id, finding.rule, report.findingCount);
  }
  const named = anchor.rowAnchored
    ? await rowsNamed(database, acceptance.stackId, finding.subject)
    : undefined;
  return await recordedResult(database, acceptance, finding, report.findingCount, named);
}

/**
 * Answer one well-formed acceptance request, having recomputed the report it is about.
 *
 * Three small steps and no fourth: the arguments are checked, the report is recomputed from the
 * rows the detector would read, and the decision is either recorded in the acceptance store or
 * refused by name. Nothing about the graph is written at any step (S4), and the lint pass this
 * calls stays report-only (S5): the only row this surface can add is an acceptance.
 *
 * @param args - The tool arguments; only `stackId` and `findingId` are read.
 * @param dependencies - Where the reads and the write go through; the package's pool when none is
 *   injected.
 * @returns The acceptance or the refusal, as one payload shape; an argument refusal for an
 *   argument no question can be built from.
 */
export async function acceptFinding(
  args: Record<string, unknown>,
  dependencies: McpDependencies,
): Promise<CallToolResult> {
  const checked = checkedAcceptance(args);
  if (checked.refusal !== undefined) return checked.refusal;
  const database: Database = dependencies.database ?? db;
  const report = await recomputedReport(database, checked.acceptance.stackId);
  return await decisionFor(database, checked.acceptance, report);
}
