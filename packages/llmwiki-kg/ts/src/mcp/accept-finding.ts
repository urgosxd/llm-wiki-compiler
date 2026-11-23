/**
 * @file packages/llmwiki-kg/ts/src/mcp/accept-finding.ts
 * @description `accept_finding`: the repair path's own MCP surface for one lint finding. It
 * receives an id, recomputes the report itself, and answers a NAMED refusal. It writes nothing.
 *
 * ## Why this is a separate surface and not an option on `lint_kg`
 *
 * The linter never writes (S1). A repair path bolted onto the detector would be a second writer
 * outside the mutation lock and outside the audit, and the campaign rejects it by rule — so the
 * action lives here, as its own tool (S2, S5), and the detector does not know it exists.
 *
 * ## Why it recomputes the finding instead of receiving it
 *
 * `findingId` is the ONLY value that crosses between the two surfaces (S3). This handler takes no
 * finding object, builds no intent from its arguments, and cannot be talked into judging one: it
 * runs `lintKgStack` over the same rows `lint_kg` read and looks the finding up by id. The
 * argument is two strings, and its input schema declares no third property, because a payload the
 * detector composed and the writer consumed would be exactly the shared shape the boundary forbids.
 *
 * ## Why a refusal is a DOMAIN OUTCOME and not an error envelope
 *
 * A well-formed request that this unit answers with a refusal is not a failed call: the caller
 * asked a question about a real report and got a real answer naming what stands in the way. So the
 * refusal is a JSON text result with `isError` unset, following the established idiom for a domain
 * outcome (`publicationRefusal` in the wiki, `state`+`reason` in the foundation health report), NOT
 * `errorResult`, whose text is prose only. Argument errors — an absent or malformed `stackId`, an
 * absent or non-string `findingId` — stay `errorResult`, because a call that named no subject was
 * never a question about a report.
 *
 * ## Why the rule classification is ONE registry and not a chain of `if`s
 *
 * S25's vocabulary is per rule and five of the six rules share one answer, so the classification is
 * a single map every branch reads: `kg.orphan-entity` is the only rule whose subject names a row,
 * and the other five say in one line each why their subject cannot (S23 measured that `subject` is
 * a display value, never an identity, and that `unique_name_per_stack` was dropped, so one name can
 * legitimately be several rows). A chain of `if`s would put that fact at the branch that happens to
 * be reached first, and a rule added later would silently inherit whatever the last `else` said.
 *
 * ## The counts contract a later store has to satisfy
 *
 * The payload carries `findingCount` and `acceptedCount` together on purpose (S26). In this unit
 * every answer is `outcome: "refused"` with `acceptedCount: 0`, so nothing hidden is ever counted
 * as resolved and nothing repaired is ever counted as hidden. The successor's contract: an
 * ACCEPTED finding increments `acceptedCount` by one while `findingCount` stays what the report
 * said; a REPAIRED finding leaves both counts unchanged and is absent from the next report. A store
 * that could only say "gone" could not tell those two apart, which is why the pair is here before
 * the store is.
 *
 * ## No store, no write (S28)
 *
 * This unit adds no table, no column and no assertion: every statement it issues is a `select`
 * through {@link McpDependencies.database}, and the report-only pin in
 * `core/lint/lint-report-only.test.ts` fingerprints every row it can reach before and after these
 * calls. `Risk: none` — because it writes nothing. `Risk: item 1` (data) and `Risk: item 4`
 * (mutation lock) are the successor's, and they do not arise here.
 */
import { sql } from "drizzle-orm";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { lintKgStack } from "../core/lint/lint-stack.js";
import type { KgIdentifiedFinding } from "../core/lint/findings.js";
import { KG_MISSING_RELATION_RULE } from "../core/lint/missing-relation.js";
import { KG_ORPHAN_ENTITY_RULE } from "../core/lint/orphan-entity.js";
import { KG_RELATIONSHIP_DOMAIN_RANGE_RULE } from "../core/lint/relationship-consistency.js";
import {
  KG_ONTOLOGY_ACYCLICITY_RULE,
  KG_TYPE_UNDECLARED_RULE,
  KG_TYPE_UNUSED_RULE,
} from "../core/lint/type-consistency.js";
import { db } from "../db.js";
import type { Database } from "../db.js";
import type { McpDependencies } from "./handlers.js";
import { checkedStackId, errorResult, textResult } from "./handlers.js";

/** No finding in the recomputed report carries the id: the data moved, or the id is not ours. */
const FINDING_NOT_FOUND = "finding_not_found";

/** The rule anchors to rows, but its subject names zero rows or more than one of them. */
const SUBJECT_AMBIGUOUS = "subject_ambiguous";

/** The rule anchors to exactly one row, and this unit has no store in which to record it. */
const ACCEPTANCE_UNAVAILABLE = "acceptance_unavailable";

/** The prefix of the refusal a rule whose subject is not a row identity earns. */
const UNSUPPORTED_RULE_PREFIX = "unsupported_finding_rule:";

/**
 * The refusal code for a finding whose rule has no row identity to accept against.
 *
 * The rule id travels inside the code, so a caller learns WHICH rule cannot be accepted without
 * parsing the sentence beside it.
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

/** How one rule's subject relates to the stored rows an acceptance would have to land on. */
interface RuleAnchor {
  /** True when the subject names stored rows at all; only `kg.orphan-entity` does. */
  readonly rowAnchored: boolean;
  /** What the subject IS, in one clause, so a refusal can name the concrete anchor. */
  readonly anchor: string;
  /** Why no row identity exists, in a clause that reads after `so` (S23). */
  readonly why: string;
}

/**
 * The rule → anchor classification, declared once and read by every branch.
 *
 * S23, per rule: `kg.orphan-entity`'s subject is the entity NAME, which `ontology_entities` rows
 * carry — the one row-anchored rule. `kg.missing-relation`'s subject is two entity names plus the
 * chunk they co-occur in, and no row records a missing edge. `kg.relationship-domain-range`'s
 * subject is a relationship TYPE, which many rows carry. `kg.type-undeclared`'s subject is a type
 * VALUE, which many rows share. `kg.type-unused`'s subject is a declared type NO row carries.
 * `kg.ontology-acyclicity-undeclared`'s subject is the Stack's own declaration, which carries no
 * verdict row a finding could be accepted into.
 *
 * The keys are the detectors' own exported rule ids rather than repeats of those strings, so a
 * renamed rule cannot leave this map silently describing a rule the lint no longer emits.
 */
const RULE_ANCHORS: Readonly<Record<string, RuleAnchor>> = {
  [KG_ORPHAN_ENTITY_RULE]: {
    rowAnchored: true,
    anchor: "an entity name that ontology_entities rows carry",
    why: "the subject names rows, so an acceptance has a row to land on",
  },
  [KG_MISSING_RELATION_RULE]: {
    rowAnchored: false,
    anchor: "a pair of entity names plus the chunk they co-occur in",
    why: "no stored row records a missing edge for an acceptance to attach to",
  },
  [KG_RELATIONSHIP_DOMAIN_RANGE_RULE]: {
    rowAnchored: false,
    anchor: "a relationship type that many relationship rows carry",
    why: "no single row could hold it",
  },
  [KG_TYPE_UNDECLARED_RULE]: {
    rowAnchored: false,
    anchor: "a type value that many rows share",
    why: "no single row could hold it",
  },
  [KG_TYPE_UNUSED_RULE]: {
    rowAnchored: false,
    anchor: "a declared type that no row of this Stack carries",
    why: "the declaration's own field is the subject, and no row exists to hold it",
  },
  [KG_ONTOLOGY_ACYCLICITY_RULE]: {
    rowAnchored: false,
    anchor: "the Stack's own ontology declaration",
    why: "the subject is the declaration's silence, and repairing a declaration is a different action",
  },
};

/**
 * How a rule the registry does not name is described.
 *
 * REACHABLE, not defensive: this registry classifies the rules that existed when it was written,
 * and a rule id added later — `kg.relationship-unattributed-result`, A9's shapes adapter, is one —
 * has no accept anchor here, so a finding of it is refused through this entry and says so.
 */
const UNRESOLVABLE_ANCHOR: RuleAnchor = {
  rowAnchored: false,
  anchor: "a subject this surface cannot resolve to a stored row",
  why: "no anchor for it is declared in the rule registry",
};

/**
 * The answer to a well-formed request this unit refuses.
 *
 * The key order is part of the payload's contract and is the order declared here, because a caller
 * diffing two answers should not see churn from a serialiser's opinion.
 *
 * `findingCount` is the recomputed report's own length and `acceptedCount` is what this unit
 * recorded — always `0` here, because it has no store (S26). A later store must keep the pair
 * distinguishable: `accepted` increments `acceptedCount` while `findingCount` stays, and `repaired`
 * leaves both unchanged with the finding absent from the next report.
 */
interface FindingRefusal {
  /** Always `refused` in this unit: nothing was accepted, so nothing may be reported as accepted. */
  readonly outcome: "refused";
  /** The id the call carried, echoed so a caller can match the answer to its request. */
  readonly findingId: string;
  /** The rule the finding matched, or `null` when no finding carried the id. */
  readonly rule: string | null;
  /** One of the four S25 codes, `unsupported_finding_rule:<rule>` included. */
  readonly reason: string;
  /** How many findings the recomputed report held for that Stack. */
  readonly findingCount: number;
  /** How many acceptances were recorded: `0`, always, in this unit. */
  readonly acceptedCount: number;
  /** One sentence naming the concrete anchor that stood in the way. */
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
 * How many entity rows of one Stack carry `name` — the resolution S25's ambiguity test needs.
 *
 * `unique_name_per_stack` was dropped, so a name is a display value and two rows may share it;
 * counting is therefore the only honest way to say whether the subject names one row, none, or
 * several. Read-only: one `select`, no verdict filter, the same "a stored row is a row" premise
 * every axis states.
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
  `);
  return rows[0]?.total ?? 0;
}

/**
 * Build the refusal result: a JSON text block, `isError` unset (S27).
 *
 * @param payload - The refusal, with its key order already fixed by the interface.
 * @returns The tool result, flagged neither as success nor as a failed call.
 */
function refusalResult(payload: FindingRefusal): CallToolResult {
  return textResult(JSON.stringify(payload));
}

/**
 * One sentence saying why an acceptance cannot be recorded, for a rule with no row anchor.
 *
 * @param rule - The finding's rule id.
 * @param anchor - Its registry entry.
 * @returns The sentence naming the concrete anchor.
 */
function unsupportedMessage(rule: string, anchor: RuleAnchor): string {
  return `${rule} cannot be accepted: its subject is ${anchor.anchor}, so ${anchor.why}, and nothing was recorded`;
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
 * rather than a second copy of it. Both are argument errors, so both stay {@link errorResult}
 * (S27): a call that named no subject was never a question about a report.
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

/** The report a refusal is about: its findings, and how many it held. */
interface RecomputedReport {
  readonly findings: readonly KgIdentifiedFinding[];
  readonly findingCount: number;
}

/**
 * The report the call is about, recomputed exactly as `lint_kg` computes it.
 *
 * No finding object is received: the writer runs the same aggregate entry point over the same rows
 * and looks the id up in what comes back (S3, S5). The count is the report's own length, so a
 * caller can compare it against its own `lint_kg` answer without trusting this surface's opinion.
 *
 * @param database - Handle carrying the read.
 * @param stackId - The Stack whose report is recomputed, already validated.
 * @returns The findings, and how many there are.
 */
async function recomputedReport(database: Database, stackId: string): Promise<RecomputedReport> {
  const lint = await lintKgStack(database, stackId);
  return { findings: lint.findings, findingCount: lint.findings.length };
}

/** The refusal for an id that no finding of the recomputed report carries. */
function notFoundRefusal(findingId: string, findingCount: number): CallToolResult {
  return refusalResult({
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

/** The refusal for a rule whose subject is not a row identity; `anchor` unset if unclassified. */
function unsupportedRefusal(
  finding: KgIdentifiedFinding,
  anchor: RuleAnchor | undefined,
  findingCount: number,
): CallToolResult {
  return refusalResult({
    outcome: "refused",
    findingId: finding.id,
    rule: finding.rule,
    reason: unsupportedFindingRule(finding.rule),
    findingCount,
    acceptedCount: 0,
    message: unsupportedMessage(finding.rule, anchor ?? UNRESOLVABLE_ANCHOR),
  });
}

/** The refusal for a row-anchored rule whose subject resolves to zero rows or more than one. */
function ambiguousRefusal(
  finding: KgIdentifiedFinding,
  named: number,
  findingCount: number,
): CallToolResult {
  return refusalResult({
    outcome: "refused",
    findingId: finding.id,
    rule: finding.rule,
    reason: SUBJECT_AMBIGUOUS,
    findingCount,
    acceptedCount: 0,
    message:
      `${finding.rule} names the entity "${finding.subject}", which ${String(named)} rows of` +
      " this Stack carry, so an acceptance has no single row to record against",
  });
}

/** The refusal for a row-anchored rule that resolves to one row, with no store to record it. */
function unavailableRefusal(finding: KgIdentifiedFinding, findingCount: number): CallToolResult {
  return refusalResult({
    outcome: "refused",
    findingId: finding.id,
    rule: finding.rule,
    reason: ACCEPTANCE_UNAVAILABLE,
    findingCount,
    acceptedCount: 0,
    message:
      `${finding.rule} names the entity "${finding.subject}", which exactly one row carries, but` +
      " this unit has no acceptance store, so nothing was recorded",
  });
}

/**
 * Which of S25's four codes one well-formed request earns, and the payload that says so.
 *
 * The branches are ordered by what each one can already know: an id the report does not carry is
 * refused before any rule is named, a rule with no row identity is refused before a row is looked
 * for, and only the one row-anchored rule reaches the ambiguity count. Each branch builds its
 * payload through its own named builder, so the key order S26 pins is written once per code and
 * no branch can spell the envelope differently from its siblings.
 *
 * @param database - Handle carrying the ambiguity count.
 * @param acceptance - The validated request.
 * @param report - The report it is about, already recomputed.
 * @returns The refusal result; never a success, because this unit accepts nothing.
 */
async function findingRefusal(
  database: Database,
  acceptance: Acceptance,
  report: RecomputedReport,
): Promise<CallToolResult> {
  const finding = report.findings.find((candidate) => candidate.id === acceptance.findingId);
  if (finding === undefined) return notFoundRefusal(acceptance.findingId, report.findingCount);
  const anchor = RULE_ANCHORS[finding.rule];
  if (anchor === undefined || !anchor.rowAnchored) {
    return unsupportedRefusal(finding, anchor, report.findingCount);
  }
  const named = await rowsNamed(database, acceptance.stackId, finding.subject);
  return named === 1
    ? unavailableRefusal(finding, report.findingCount)
    : ambiguousRefusal(finding, named, report.findingCount);
}

/**
 * Refuse one well-formed request, having recomputed the report it is about.
 *
 * Three small steps and no fourth: the arguments are checked, the report is recomputed from the
 * rows the detector would read, and the refusal is classified. Nothing is written at any step
 * (S28), and the answer is never a success, because this unit has no store in which to record an
 * acceptance.
 *
 * @param args - The tool arguments; only `stackId` and `findingId` are read.
 * @param dependencies - Where the reads go through; the package's pool when none is injected.
 * @returns The refusal payload, or the argument refusal for an argument no question can be built
 *   from. Never a success: this unit accepts nothing.
 */
export async function acceptFinding(
  args: Record<string, unknown>,
  dependencies: McpDependencies,
): Promise<CallToolResult> {
  const checked = checkedAcceptance(args);
  if (checked.refusal !== undefined) return checked.refusal;
  const database: Database = dependencies.database ?? db;
  const report = await recomputedReport(database, checked.acceptance.stackId);
  return findingRefusal(database, checked.acceptance, report);
}
