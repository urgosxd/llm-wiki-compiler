/**
 * @file packages/llmwiki-kg/ts/src/core/lint/stored-contradictions.ts
 * @description S1: the entry point that makes the engine's findings reachable through the linter
 * by COMPOSING the rows the assessment persisted into the report `lintKgStack` composes from the
 * rules.
 *
 * ## Why composition, and never an invocation
 *
 * The requirement is that `lint_kg` and `list_findings` can see a judged contradiction. The
 * obvious reading — run the engine inside the lint pass — is refused, and three facts about this
 * tree are why:
 *
 * 1. **The lint has readers that must not pay.** `accept_finding` recomputes the report with
 *    `lintKgStack` (`mcp/accept-finding.ts`) purely to validate an id, and `findings-on-transaction.ts`
 *    serves the same findings to the wiki dimension's ingest. A lint that judged would place one
 *    billed System One call per candidate on every acceptance, every listing and every ingest read.
 * 2. **An id has to name the same finding twice.** A finding's `kgf:` id is derived from its own
 *    content (`./finding-id.ts`), so a finding whose EXISTENCE depends on a fresh model answer
 *    stops being accept-by-id stable: the same id would name a different finding the moment the
 *    vendor answered differently.
 * 3. **It would widen a read path's contract.** `lintKgStack` takes `[Database, string]` and
 *    nothing else, guarded by a type-level pin (`contradiction-wiki-path.test.ts`); the engine needs
 *    a `TransactionRunner` and a runtime. Threading a billing dependency through the read path is a
 *    contract change nobody asked for.
 *
 * Reading the stored rows is not judging again. The engine bills once, at the assessment, in a
 * short transaction of its own (`./contradiction-store.ts`); every reader after that reads what it
 * wrote. So this module issues two `select`s — the judgements, and the blocks that still hold them
 * — and no provider call, and the report it answers is the same report on every run over unchanged
 * data.
 *
 * ## Why this is a sibling and not a third parameter on `lintKgStack`
 *
 * Every existing caller of `lintKgStack` keeps calling it unchanged: the ingest gate still folds
 * the deterministic report inside the write transaction, the health report still serves the rules'
 * own axes, and the wiki's read still composes nothing. Only the surfaces that must SEE the engine
 * adopt this entry point. That is also why the arity of `lintKgStack` stays two: composition needs
 * neither a runtime nor a change set, so the boundary that says so is untouched.
 *
 * ## Why the stored id is CARRIED and not re-derived
 *
 * A row carries its `finding_id`, and that id is what `accept_finding`, the resolve route and
 * `list_contradictions` already name. Re-stamping a composed finding would be a second mint of one
 * identity — it happens to agree today, because both derive from the same four content fields, but
 * it would be a second place that could stop agreeing (an occurrence counter over a list order a
 * reader cannot see is exactly how two mints diverge). So the rules' findings are stamped, the
 * stored ones are carried, and `accept-finding-composed.test.ts` proves the carried id is also the
 * one `deriveFindingId` answers for that content.
 *
 * ## Why the QUESTION and the TOKEN travel on the finding itself (S2, S3)
 *
 * A judged contradiction used to reach a reader with the sentence that demands an answer and no
 * channel to answer it: the questions a human owed lived in the job record's contradictions member,
 * and the handle that closes one lived in the block table, so a consumer holding this report had to
 * reconstruct both. Both are now published ON the composed finding, additively and optionally:
 * `questions` states what is asked (an EMPTY list where nothing is, ABSENT on the rules' own
 * findings, which ask nobody anything) and `token` names the open block when one still holds it.
 * Nothing is derived a second time: the text is the row's judged sentence and the token is the
 * handle the write collected, so this module still composes and never re-mints.
 *
 * ## Why the verdict is recomputed over the composed list
 *
 * Because a report whose `findings` and whose `verdict` were produced from different lists is a
 * report that can name a refusal it does not hold. `lintVerdict` is imported rather than
 * re-implemented, and the composition DOES move the decision now: a stored `HIGH` is a grave
 * judgement a human still owes an answer to, and `blocks` is the threat test alone
 * (`packages/foundation/src/lint-verdict.ts`), so a Stack holding one serves `review` here. That is
 * the same decision the compile route already answers as a withheld run with a resolvable block
 * (`routes/ingest/compile-block-refusal.ts`), which is what keeps the report and the route saying
 * one thing: before this, `lint_kg` said `proceed` about a Stack whose compile had just been
 * refused. What the composition still cannot do is refuse the compile that made the finding — this
 * is a read, and the ingest gate folds `lintKgStack`'s deterministic findings, never these rows.
 *
 * ## Why the read opens a transaction
 *
 * `readContradictionFindings` takes a transaction, not a pool, because tenancy is bound with
 * `set_config(..., is_local = true)`. On a pool that binding evaporates between the `set_config`
 * and the `select`, and the forced `tenant_isolation` policy would answer an empty list — a Stack
 * that looked contradiction-free because the tenant was never bound. So the caller's handle is
 * wrapped in one transaction (a savepoint when it is already a transaction), and the rules' reads
 * run inside it too, which is what makes the two halves of one report a single snapshot.
 *
 * Read-only and deterministic: two `select`s, no model call, nothing written.
 */
import { lintVerdict } from "@repo/foundation";

import { createTransactionRunner } from "../../db.js";
import type { Database } from "../../db.js";
import type { SemanticSeverityBand } from "../semantic/questions.js";
import { SEVERITY_BANDS } from "../semantic/questions.js";
import { readContradictionBlocks } from "./contradiction-quarantine-store.js";
import { AUTO_RETIRED_STATUS, readContradictionFindings } from "./contradiction-store.js";
import type { StoredContradictionFinding } from "./contradiction-store.js";
import type { KgFinding, KgIdentifiedFinding, KgTier } from "./findings.js";
import { lintKgStack } from "./lint-stack.js";
import type { KgLintResult } from "./lint-stack.js";
import { judgedSeverity } from "./semantic-judgement.js";

/**
 * How each provenance tier reads as the two labels a finding states about its own reasoning.
 *
 * Total over {@link KgTier}, so a tier the store's closed vocabulary grows is a compile error here
 * rather than an unlabelled finding. Every row written today is `provider-judgement` — the semantic
 * engine is the only producer that persists findings — and the other two are declared because the
 * row, not the rule, is the input: a composer that guessed from the rule id would be a second
 * definition of which rules judge.
 *
 * `derived-view` reads as the deterministic engine over an open world for the reason the tier
 * itself gives: a view derived from the rows is computed from what is stored and makes no claim
 * about what is absent.
 */
const READING_OF_TIER: Readonly<Record<KgTier, Pick<KgFinding, "engine" | "assumption">>> = {
  deterministic: { engine: "deterministic", assumption: "closed-world" },
  "provider-judgement": { engine: "semantic", assumption: "open-world" },
  "derived-view": { engine: "deterministic", assumption: "open-world" },
};

/**
 * A stored band, narrowed onto the ordered scale the assessor answered in, or `undefined`.
 *
 * The store serves `severity_band` verbatim because the read path refuses nothing a row already
 * holds; the composer needs a band it can read, so a value outside `SEVERITY_BANDS` is treated as
 * no band at all — the middle reading an unasked question earns, which is the one rule that keeps
 * an uninterpretable value from manufacturing a loud finding.
 *
 * @param stored - The row's `severity_band`.
 * @returns The band, or `undefined` when the row states none this tree can read.
 */
function bandOf(stored: string | null): SemanticSeverityBand | undefined {
  return stored !== null && (SEVERITY_BANDS as readonly string[]).includes(stored)
    ? (stored as SemanticSeverityBand)
    : undefined;
}

/**
 * One stored row as the report serves it: the rule's content, from the row, with the row's id.
 *
 * `rule`, `threat`, `tier`, `class`, `subject`, `message` and the four judgement fields are the
 * row's own values, verbatim — the point of a composed finding is that it reports what was judged,
 * not what a reader would judge again. `severity` has no column, so it is read from the band the
 * row DID record, through the assessor's own table (`judgedSeverity`), and never recomputed from
 * the stored `threat`: the threat is the row's, always.
 *
 * ## `questions` is STATED on every judged row, and the two answers are different ones
 *
 * A `HIGH` is the class a human owes an answer for, so its list carries the one question the judged
 * sentence already states, and it is uncapped: every `HIGH` travels, because capping would leave a
 * block nobody was told about. A non-grave judgement is reported and asks nothing, and so is a
 * HIGH finding the assessment sweep auto-retired (`auto_retired`): the row stays published as
 * history, but there is nothing left to answer, so its list is EMPTY too. Both carry an EMPTY list
 * rather than no member — the producer decided, and `[]` is how a decided "nothing to ask" is
 * spelled. That distinction is load-bearing: the rules' own findings, composed by `lintKgStack`
 * and published beside these, carry NO such member, and a consumer must read the KEY PRESENCE,
 * not the length.
 *
 * The two halves need no second generator: the text is the row's own `message`, which is the
 * sentence the contradictions member of a job record publishes as its question text.
 *
 * ## The token is PAIRED, never inferred
 *
 * `token` is the `res_` handle of the block that still holds this finding, collected by the write
 * that stored the judgement and read here from the block table: a lookup on the id, never a
 * re-derivation. A `HIGH` whose block a human already answered has no open block and therefore no
 * token, and stays published all the same — it is still a stored finding.
 *
 * @param row - The stored finding.
 * @param token - The open block's `res_` handle for this finding, or `undefined` when none is open.
 * @returns The finding the report carries, identified by the id the row already holds.
 */
function composedFindingOf(row: StoredContradictionFinding, token: string | undefined): KgIdentifiedFinding {
  const band = bandOf(row.severityBand);
  return {
    id: row.findingId,
    rule: row.rule,
    severity: judgedSeverity(band),
    threat: row.threat,
    tier: row.tier,
    class: row.class,
    subject: row.subject,
    message: row.message,
    ...READING_OF_TIER[row.tier],
    confidence: row.confidence ?? undefined,
    classification: row.classification ?? undefined,
    severityBand: row.severityBand ?? undefined,
    explanation: row.explanation ?? undefined,
    questions:
      row.threat === "HIGH" && row.status !== AUTO_RETIRED_STATUS
        ? [{ findingId: row.findingId, text: row.message }]
        : [],
    ...(token === undefined ? {} : { token }),
  };
}

/**
 * One Stack's lint as the surfaces that must SEE the engine's findings ask for it: the rules' own
 * report with every persisted contradiction composed into it.
 *
 * @param database - The handle the report is read through; a transaction is opened on it, because
 *   the contradiction table's tenancy is bound transaction-locally.
 * @param stackId - The Stack whose stored rows are read and judged.
 * @returns The rules' findings followed by the composed ones, the nine axis records, and the
 *   verdict the WHOLE list decides.
 * @throws {OntologyError} When the stored declaration is present but malformed — propagated from
 *   {@link lintKgStack} unchanged, as every other caller of it sees it.
 */
export async function lintKgStackWithContradictions(
  database: Database,
  stackId: string,
): Promise<KgLintResult> {
  const inTransaction = createTransactionRunner(database);
  return await inTransaction(async (tx) => {
    const lint = await lintKgStack(tx, stackId);
    const stored = await readContradictionFindings(tx, stackId);
    // The blocks that still hold a judgement, read from the table that minted the handles: an
    // answered block is deliberately not in this read, so a resolved finding is published with no
    // token rather than with the one that already closed it.
    const open = await readContradictionBlocks(tx, stackId, "open");
    const tokens = new Map(open.map((block) => [block.findingId, block.token]));
    const findings = [
      ...lint.findings,
      ...stored.map((row) => composedFindingOf(row, tokens.get(row.findingId))),
    ];
    return { findings, verdict: lintVerdict(findings), axes: lint.axes };
  });
}
