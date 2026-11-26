/**
 * @file packages/foundation/src/lint-verdict.ts
 * @description The verdict a lint run returns beside its findings: `proceed`, or `review` with the
 * findings that caused the refusal, parameterised over the dimension's own finding type so this
 * package names no dimension at all.
 *
 * ## The decision vocabulary is the oracle's, not a fourth one
 *
 * `severity` says how loud a finding is and `threat` (`lint-threat.ts`) says how much it menaces an
 * ingest. Neither answers the question the ingest actually asks: may this document finish, or does
 * a human have to rule on it first. The answer is a decision, and it carries the three values the
 * AKS oracle already declares — quoted from
 * `packages/llmwiki-kg/ts/oracle/aks-specification-v0.1.0/README.md:525`:
 * `**\`recommendation\`**: \`proceed\`, \`review\`, or \`dismiss\`.`
 *
 * A code vocabulary minted beside a specification that already names these three is how two
 * vocabularies start disagreeing, so {@link LintDecision} is exactly those three words and no
 * fourth spelling is introduced.
 *
 * ## Why a blocking finding also has to be reproducible
 *
 * A `HIGH` threat used to be enough to refuse an ingest, because the only way to reach it was a
 * rule writing it by hand about a row the linter had just read. The KG's semantic engine broke that
 * premise: its findings record what a MODEL answered about two stored assertions, so a `HIGH` there
 * is a judgement a second run may not reproduce. Refusing a compile over one would make an answer
 * that was paid for once, and can never be re-run for free, into a structural refusal of the very
 * compile that paid for it.
 *
 * So the decision asks two questions instead of one: the threat (`threatOf`) says how much the
 * finding menaces an ingest, and the provenance `tier` says whether the rows reproduce it. Only
 * `deterministic` — the tier that means "this follows from stored rows alone" — may block. A
 * `provider-judgement` is REPORTED: it reaches the caller in `findings`, it is weighed by a human,
 * and it does not decide. That is not a weakening of "a HIGH requires human review"; it is what
 * keeps that promise true, because a review of an irreproducible opinion is not a gate, it is a
 * coin toss with a large invoice attached. The `tier` field is read structurally and optionally
 * (`#lint-threat`), because the wiki declares its tier per rule and its findings carry none.
 *
 * ## Why `causes` is a tuple, and why it is not a convention
 *
 * A blocked verdict that cannot name its cause is a refusal with no reason: a caller told "review"
 * and nothing else has to re-derive why, which means running the detectors twice and being free to
 * disagree with them the second time. So {@link LintVerdict} is a DISCRIMINATED UNION in which the
 * `review` member's `causes` is `readonly [T, ...T[]]` — a non-empty tuple — and the `proceed`
 * member's is the empty tuple `readonly []`.
 *
 * The consequence is the point: `{ decision: "review", causes: [] }` is not a `LintVerdict` and
 * cannot be written as one. A refusal with no cause is a TYPE ERROR here, not a style note in a
 * code review, and the same union refuses a pass that smuggles a cause into it. Widening `causes`
 * to `readonly T[]` on both members would compile, look harmless, and delete the property.
 *
 * ## Why `dismiss` is declared here and produced nowhere
 *
 * The union carries `dismiss` because the oracle does, and because a union that omitted it would
 * have to change shape the day the review store lands. It is DECLARED AND UNPRODUCED in this unit:
 * {@link lintVerdict} produces `proceed` or `review` and never a third decision, because `dismiss`
 * is the outcome of a human review of a blocked document — it belongs with the review store, which
 * is deferred. It is recorded as unproduced rather than aliased onto `review`: an alias would make
 * "a human dismissed this" and "a human has not ruled yet" the same value, and nothing later could
 * tell them apart.
 *
 * ## Why the verdict is parameterised, and why this package names no dimension type
 *
 * `@repo/wiki` and `@repo/kg` may not import each other, so a verdict declared against one
 * dimension's finding would be unusable by the other and would put a dimension type in the bottom
 * layer — which `index.ts` forbids and which
 * `packages/foundation/src/health-report.ts:18-22` already records as a decision: the shared record
 * "deliberately declares no `verdict`, no severity, no `direction`". That sentence stays true
 * because the verdict is not a field of that record at all: it is its own type, generic over
 * whatever carries a threat, and {@link lintVerdict} classifies through the structural contract
 * {@link ThreatBearing} rather than through a named finding shape.
 *
 * ## Why this file is type-strippable
 *
 * `packages/foundation/package.json` publishes raw TypeScript and the root entry is loaded by a
 * plain Node child in `test/artifact/foundation-root-entry.test.ts`, so this module uses only what
 * Node strips without a compiler: `type` aliases and `const` arrow functions. No enum, no
 * namespace, no parameter properties, no decorators.
 */
import { threatOf, type ThreatBearing } from "#lint-threat";

/**
 * The three decisions a lint run may return, in the oracle's own words.
 *
 * `proceed` — the ingest may complete. `review` — it may not, and a human decides. `dismiss` — a
 * human decided it should not be ingested at all; declared for that future producer, and produced
 * by nothing in this unit.
 */
export type LintDecision = "proceed" | "review" | "dismiss";

/**
 * What a lint run decided, together with the findings that caused the decision.
 *
 * A discriminated union rather than one shape with `decision: LintDecision; causes: readonly T[]`,
 * because the loose form admits the two verdicts that mean nothing: a `review` with no cause, and a
 * `proceed` carrying one. Each member fixes `causes` to the shape its decision requires, so both
 * are rejected at construction instead of by a caller's good manners.
 *
 * @typeParam T - The dimension's finding type; whatever it is, it carries a threat.
 */
export type LintVerdict<T> =
  | {
      /** Nothing blocks: the ingest may complete, and there is nothing to name. */
      readonly decision: "proceed";
      /** Always empty — a pass has no cause, and the empty tuple says so in the type. */
      readonly causes: readonly [];
    }
  | {
      /** Blocked: the ingest does not complete until a human review decides. */
      readonly decision: "review";
      /** At least one finding, in input order — the refusal always names what it refused. */
      readonly causes: readonly [T, ...T[]];
    }
  | {
      /** Dismissed by a human review. Declared for the deferred review store; unproduced today. */
      readonly decision: "dismiss";
      /** Whatever the human reviewer saw, in input order. */
      readonly causes: readonly T[];
    };

/**
 * The provenance a `HIGH` threat must name for the finding to decide an ingest.
 *
 * Quoted from the KG's tier union (`packages/llmwiki-kg/ts/src/core/lint/findings.ts`) and stated
 * as the one literal this package compares against, because the package may not name that union.
 * `deterministic` is the tier that means "reproducible from stored rows alone", and reproducibility
 * is the property a refusal needs: a compile may not be refused over an answer nothing can re-run.
 */
const BLOCKING_TIER = "deterministic";

/**
 * Whether one finding's threat decides an ingest.
 *
 * Two questions, both required. The threat says how much the finding menaces an ingest; the tier
 * says whether it can be reproduced. A `HIGH` judgement is a MODEL's opinion about the rows, so it
 * is reported and never refuses.
 *
 * An ABSENT tier keeps blocking, and that is not an oversight. The wiki declares its tier per rule
 * and its findings carry none (`packages/wiki/src/linter/index.ts`), so absence here means "this
 * dimension answers the provenance question elsewhere", not "unknown provenance"; no shipped wiki
 * rule declares a `HIGH` at all, and the rules that are `provider-judgement` there declare none.
 * A dimension that states its tier per finding — the KG — is asked exactly the question this
 * function states, because its `tier` is required.
 *
 * @param finding - A finding of either dimension.
 * @returns True when the finding's `HIGH` is one an ingest may be refused for.
 */
const blocks = (finding: ThreatBearing): boolean =>
  threatOf(finding) === "HIGH" && (finding.tier === undefined || finding.tier === BLOCKING_TIER);

/**
 * Classify a run's findings into the verdict the ingest acts on — the ONE producer of a verdict.
 *
 * Any finding whose threat is `HIGH` AND whose provenance is reproducible blocks: the verdict is
 * `review` and `causes` holds exactly those findings, in input order. Everything else — a finding
 * whose threat is `MEDIUM`, and a `HIGH` that records what a model asserted — proceeds with an
 * empty `causes`. That asymmetry is the requirement, not an accident: a medium threat is a report,
 * and a JUDGEMENT is a report even when it is loud, which is what lets a paid answer be served
 * without turning it into a structural refusal of the compile that paid for it.
 *
 * `dismiss` is never returned; see the file header for why it is declared anyway.
 *
 * @param findings - Every finding the run produced, in the run's own order.
 * @returns A `proceed` verdict with no cause, or a `review` verdict naming its blocking causes.
 */
export const lintVerdict = <T extends ThreatBearing>(findings: readonly T[]): LintVerdict<T> => {
  const [cause, ...rest] = findings.filter((finding) => blocks(finding));
  if (cause === undefined) return { decision: "proceed", causes: [] };
  return { decision: "review", causes: [cause, ...rest] };
};
