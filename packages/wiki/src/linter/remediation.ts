/**
 * @file packages/wiki/src/linter/remediation.ts
 * @description S9: what is wrong with ONE finding, and what that document must change — two
 * fields, per finding, because the two answers are different questions.
 *
 * ## Why the split exists
 *
 * The word "blocked" is not an answer a human can act on. The ingest refusal carries
 * `INGEST_BLOCKED_BY_THREAT_MESSAGE` (`packages/wiki/src/dimensions/coordinator.ts`), and that
 * sentence is correct and complete as the ERROR's own message: it says an ingest stopped and that
 * a person has to look. It is also, exactly, the answer a human refuses to accept, because it
 * names neither the defect nor the edit. Those are two questions — "what is wrong here" and "what
 * would make it pass" — and one string can only ever answer the one it was written for. So there
 * are two, and the second one is the one the human actually asked for.
 *
 * ## Why the text is per FINDING and not per report
 *
 * A report is a list, and the refusal names the list. A human resolving a block works finding by
 * finding: the disagreement about `alpha` is not repaired by an edit to `beta`, so a report-level
 * sentence would send them to the wrong document and, worse, would read as if it had told them
 * where to go. Each entry therefore names the file and line its own finding was reported at, while
 * the guidance for the RULE stays shared — the same defect is cleared the same way wherever it
 * appears.
 *
 * ## Why a table keyed by rule id, with a default
 *
 * The defect is a property of the rule, not of the document, so it is written once per rule id and
 * looked up. The ids are the ones the rules themselves emit (enumerated statically from
 * `packages/wiki/src/linter/*.ts`), never invented here: a key that no rule produces would be dead
 * text, and a rule id this table does not know must still be answerable. Hence the DEFAULT: a rule
 * nobody has written yet produces actionable text rather than the aggregate sentence it was meant
 * to replace. Nothing in this module returns `INGEST_BLOCKED_BY_THREAT_MESSAGE`; that string stays
 * the error's message and is not repeated per finding.
 *
 * ## What this module does NOT do
 *
 * It does not rewrite, reword or suppress any rule's own diagnostic. The linter's `message` is the
 * rule speaking about its own detection and stays as the rule wrote it; this module ADDS the
 * actionable pair beside it. A remediation that paraphrased the diagnostic would be a second
 * spelling of a defect, free to drift from the first.
 *
 * ## Purity (S11)
 *
 * Every function here is a pure mapping from values to values: no fs, no network, no database, no
 * model call, nothing written and nothing read. That is a constraint of the feature rather than an
 * accident — the linter classifies and the ingest enforces, so a module in `linter/` that touched
 * disk would hand the report-only layer a write it is forbidden to have.
 */
import { stampLintFindingIds } from "./finding-id.js";
import type { LintResult } from "./types.js";

/**
 * What is wrong with one finding, and what that document must change to clear it (S9).
 *
 * The two fields answer DIFFERENT questions and are never the same string: `whatIsWrong` is a
 * diagnosis of the defect that was detected, and `whatMustChange` is the edit to the document that
 * would make the finding stop reporting. A caller that rendered one of them in place of the other
 * would be answering a question the human did not ask, which is the exact failure the split exists
 * to end — a single `message` cannot say "the link points nowhere" and "create the page or repoint
 * the link" at once, and the aggregate refusal manages neither.
 *
 * `findingId` is the stamped `wf:` identity the pending record stores (S6), so a decision taken
 * about one entry names one finding and no other.
 */
export interface FindingRemediation {
  /** The stamped finding identity (`wf:`) this text is about. */
  readonly findingId: string;
  /** The defect this rule detected in THIS finding's document. */
  readonly whatIsWrong: string;
  /** The edit to that document which would clear the finding. */
  readonly whatMustChange: string;
}

/**
 * The rule-level half of a remediation: the same defect and the same fix for every finding of one
 * rule.
 *
 * The per-finding half — where it was reported, and what this occurrence said — is added by
 * {@link remediationFor}, so a rule authors its guidance once and every occurrence still arrives
 * anchored to its own document.
 */
interface RuleGuidance {
  readonly whatIsWrong: string;
  readonly whatMustChange: string;
}

/**
 * The guidance for every rule id the linter emits today.
 *
 * Keyed by the id the rule itself passes to `LintResult.rule`; the ids were read off the rule
 * modules (`rules.ts`, `rules-citations.ts`, `rules-crosslinks.ts`, `rules-events.ts`,
 * `journal-rule.ts`, `pending-embeddings-rule.ts`, `orphan-concept.ts`, `missing-link.ts` and the
 * `*_RULE` constants beside them) rather than chosen here.
 *
 * A Map, not an object literal, so an unknown id can never resolve to an inherited member:
 * `RULE_GUIDANCE["constructor"]` on a plain object is a function, and a rule id that collided with
 * `Object.prototype` would return nonsense instead of falling back to the default.
 */
const RULE_GUIDANCE: ReadonlyMap<string, RuleGuidance> = new Map<string, RuleGuidance>([
  [
    "broken-citation",
    {
      whatIsWrong:
        "A citation names a source file that is not present, or lines beyond the end of the file it names.",
      whatMustChange:
        "Point the citation at a source file that exists and at lines within it, or restore the missing source, then recompile.",
    },
  ],
  [
    "broken-wikilink",
    {
      whatIsWrong: "A wikilink targets a slug that no page in this wiki has.",
      whatMustChange:
        "Create the page the link names, point the wikilink at a page that exists, or remove the link.",
    },
  ],
  [
    "contradicted-page",
    {
      whatIsWrong:
        "The page's provenance records a disagreement with another page, so the wiki asserts two incompatible things.",
      whatMustChange:
        "Settle the disagreement: correct the claim that is wrong in one of the two pages, or drop one of them, then recompile.",
    },
  ],
  [
    "duplicate-concept",
    {
      whatIsWrong:
        "Another page's title normalizes to the same text as this page's, so one concept is documented twice.",
      whatMustChange:
        "Merge the two pages into one, or retitle this page so its title normalizes to text no other page uses.",
    },
  ],
  [
    "empty-page",
    {
      whatIsWrong:
        "The page has a title but a body shorter than the minimum, so it states nothing a reader can use.",
      whatMustChange: "Write the page's body from its sources, or delete the page if the concept needs none.",
    },
  ],
  [
    "event-chain-broken",
    {
      whatIsWrong:
        "A stored event does not hash-chain to its predecessor, or the head anchor does not match, which is a tamper signal.",
      whatMustChange:
        "Restore the event store from a trusted backup and re-ingest what it lost; never edit the chain by hand.",
    },
  ],
  [
    "event-store-corrupt",
    {
      whatIsWrong: "The event store holds records that cannot be parsed, so its recorded history cannot be trusted.",
      whatMustChange: "Restore the event store from a backup, or rebuild it by re-ingesting the sources it recorded.",
    },
  ],
  [
    "event-store-full",
    {
      whatIsWrong: "The event store has reached its size limit and can no longer accept appends.",
      whatMustChange:
        "Archive older events out of the store or raise its configured limit, then re-run the interrupted operation.",
    },
  ],
  [
    "event-store-graph-dir",
    {
      whatIsWrong: "The graph directory resolves outside the stack it belongs to, so the store refuses to open it.",
      whatMustChange: "Move the graph directory back inside the stack root and remove the path that escapes it.",
    },
  ],
  [
    "event-store-private-dir",
    {
      whatIsWrong:
        "A private directory the store depends on resolves outside the stack, so the store refuses to use it.",
      whatMustChange: "Move that private directory back inside the stack root and remove the path that escapes it.",
    },
  ],
  [
    "event-store-symlink",
    {
      whatIsWrong:
        "The event store path is a symlink, which the store refuses because following it could leave the stack.",
      whatMustChange: "Replace the symlink with a regular file inside the stack's graph directory.",
    },
  ],
  [
    "event-store-too-new",
    {
      whatIsWrong: "The event store was written in a newer format than this version can read.",
      whatMustChange:
        "Upgrade to a version that understands the store's format; do not downgrade the store by rewriting it.",
    },
  ],
  [
    "event-store-torn",
    {
      whatIsWrong: "The event store ends in a torn trailing line, so its last append was interrupted.",
      whatMustChange:
        "Complete the interrupted append by re-running the write that produced it, or truncate the torn line and re-run it.",
    },
  ],
  [
    "excess-inferred-paragraphs",
    {
      whatIsWrong:
        "More prose paragraphs are uncited than the page limit allows, so the page asserts more than its sources support.",
      whatMustChange: "Cite the sources behind those paragraphs, or remove or rewrite the unsupported ones.",
    },
  ],
  [
    "journal-health",
    {
      whatIsWrong:
        "The compile journal is pending or unavailable, so this wiki cannot show that its last compile finished.",
      whatMustChange: "Finish or discard the interrupted compile so the journal records one complete run.",
    },
  ],
  [
    "low-confidence",
    {
      whatIsWrong: "The page's declared confidence is below the threshold, so the wiki does not vouch for its claims.",
      whatMustChange:
        "Add corroborating sources and recompile, or raise the declared confidence once the claims are actually backed.",
    },
  ],
  [
    "malformed-claim-citation",
    {
      whatIsWrong:
        "A claim-level citation matches no accepted citation form, so it names no span a reader can check.",
      whatMustChange: "Rewrite the citation as `file.md`, `file.md:N-N`, `file.md:N,N-M,…` or `file.md#LN-LN`.",
    },
  ],
  [
    "missing-link",
    {
      whatIsWrong: "The page names a concept that has its own page but does not link to that page.",
      whatMustChange: "Turn the mention into a wikilink to that concept's page.",
    },
  ],
  [
    "missing-summary",
    {
      whatIsWrong: "The page's frontmatter carries no summary, so index and search views have nothing to show for it.",
      whatMustChange: "Add a non-empty `summary` field to the page's frontmatter.",
    },
  ],
  [
    "orphan-concept",
    {
      whatIsWrong: "This concept page links to no other concept page, and no other concept page links to it.",
      whatMustChange:
        "Link this page to a related concept, or link it from a related concept page that should mention it.",
    },
  ],
  [
    "orphaned-page",
    {
      whatIsWrong:
        "The page is orphaned: either its frontmatter says so, or every source it was compiled from has been deleted.",
      whatMustChange: "Recompile the page from a live source, or delete the page and remove the flag that kept it.",
    },
  ],
  [
    "pending-embeddings",
    {
      whatIsWrong: "The durable embedding refresh marker is non-empty, so pages are still waiting to be embedded.",
      whatMustChange: "Run the pending embedding refresh so the marker drains.",
    },
  ],
  [
    "pending-target",
    {
      whatIsWrong: "The wikilink targets a slug that only a pending candidate owns, so the target is not readable yet.",
      whatMustChange:
        "Review or approve the pending candidate that owns this slug, or point the wikilink at a page that already exists.",
    },
  ],
  [
    "quarantined-embeddings",
    {
      whatIsWrong:
        "An embedding retry stopped, or its quarantine record cannot be read, so those pages stay unembedded.",
      whatMustChange: "Inspect the quarantined embedding entries, fix or drop them, then clear the quarantine.",
    },
  ],
  [
    "schema-cross-link-minimum",
    {
      whatIsWrong: "The page's kind requires a minimum number of wikilinks and its body carries fewer.",
      whatMustChange: "Add wikilinks to related pages until the body meets the minimum its kind requires.",
    },
  ],
  [
    "stale-page",
    {
      whatIsWrong:
        "A source this page was compiled from has changed since the last compile, so the page no longer matches it.",
      whatMustChange: "Recompile the page from its current sources so the rendered body matches them again.",
    },
  ],
]);

/**
 * The location a finding was reported at, as `file` or `file:line`.
 *
 * @param finding - The finding whose document is named.
 * @returns The location, for text that has to send a human to one place.
 */
function whereOf(finding: LintResult): string {
  return finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`;
}

/**
 * The guidance for a rule nobody has written guidance for yet.
 *
 * Actionable rather than apologetic: the only statement that is true of every unknown rule is the
 * one its own diagnostic makes, so the defect is taken from the finding's message and the edit is
 * "make that condition stop holding here". It names the document, so it is still per finding, and
 * it deliberately never falls back to the aggregate refusal — a rule the table has not met is not
 * a reason to stop telling the human what to change.
 *
 * @param finding - The finding whose rule has no entry in {@link RULE_GUIDANCE}.
 * @returns Two distinct strings, the first a diagnosis, the second an edit to this document.
 */
function defaultGuidance(finding: LintResult): RuleGuidance {
  return {
    whatIsWrong:
      "This build carries no documented remediation for the rule that reported it, so the defect is known only from its own message.",
    whatMustChange:
      `Edit ${whereOf(finding)} so the condition its message describes no longer holds, then re-run the ingest; ` +
      "if the message names no condition in that document, the rule itself needs a recorded remediation.",
  };
}

/**
 * The remediation for one already-identified finding.
 *
 * The guidance is the rule's, the location and the rule's own message are this finding's, so two
 * findings of one rule on two documents arrive with two different `whatIsWrong` texts and the same
 * `whatMustChange`. The rule's `message` is quoted as the rule wrote it: this module adds the
 * actionable pair beside the diagnostic rather than restating it in its own words.
 *
 * @param findingId - The stamped identity this text is about; carried through unchanged.
 * @param finding - The finding the text is derived for.
 * @returns The pair, plus the identity it was handed.
 */
export function remediationFor(findingId: string, finding: LintResult): FindingRemediation {
  const guidance = RULE_GUIDANCE.get(finding.rule) ?? defaultGuidance(finding);
  return {
    findingId,
    whatIsWrong: `${guidance.whatIsWrong} Reported at ${whereOf(finding)}: ${finding.message}`,
    whatMustChange: guidance.whatMustChange,
  };
}

/**
 * The remediation payload for one lint report (S9), one entry per finding, in report order.
 *
 * The ids come from {@link stampLintFindingIds} and from nowhere else, so an entry names exactly
 * the id the pending record persists (S6) — including the `occurrence` ordinal that makes two
 * content-identical findings two names. Deriving those ids here a second way would be a second
 * definition of identity, free to disagree with the one the record was written under.
 *
 * The input list is not mutated: a rule's answer stays the content it produced, and identity stays
 * a stamping-time computation (S6, S11).
 *
 * @param stackId - The Stack the report was composed for; ids are scoped to it.
 * @param findings - The composed findings, in the report's own order.
 * @returns One remediation per finding, in the same order.
 */
export function remediationsFor(
  stackId: string,
  findings: readonly LintResult[],
): readonly FindingRemediation[] {
  return stampLintFindingIds(stackId, findings).map((stamped) => remediationFor(stamped.id, stamped));
}
