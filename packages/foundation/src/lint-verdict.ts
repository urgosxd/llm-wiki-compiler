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
 * Classify a run's findings into the verdict the ingest acts on — the ONE producer of a verdict.
 *
 * Any finding whose threat is `HIGH` blocks: the verdict is `review` and `causes` holds exactly
 * those findings, in input order. Everything else — including findings whose SEVERITY is `error`,
 * which carry the yellow `MEDIUM` threat under `lint-threat.ts`'s default table — proceeds with an
 * empty `causes`. That asymmetry is the requirement, not an accident: a medium threat is a report,
 * a high threat is a refusal.
 *
 * `dismiss` is never returned; see the file header for why it is declared anyway.
 *
 * @param findings - Every finding the run produced, in the run's own order.
 * @returns A `proceed` verdict with no cause, or a `review` verdict naming its high-threat causes.
 */
export const lintVerdict = <T extends ThreatBearing>(findings: readonly T[]): LintVerdict<T> => {
  const [cause, ...rest] = findings.filter((finding) => threatOf(finding) === "HIGH");
  if (cause === undefined) return { decision: "proceed", causes: [] };
  return { decision: "review", causes: [cause, ...rest] };
};
