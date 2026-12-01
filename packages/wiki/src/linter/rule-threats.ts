/**
 * @file packages/wiki/src/linter/rule-threats.ts
 * @description The threat every DETERMINISTIC wiki rule declares, keyed by rule id — and the ids
 * that legitimately declare none, named so their absence is a decision instead of an oversight.
 *
 * ## Why the declaration lives here and not on each finding
 *
 * A deterministic rule reads pages or rows, applies one declared check, and reports the same shape
 * every run. Its gravity is therefore a property of the RULE: there is no per-instance verdict to
 * ask for, and asking would be inventing one. That is exactly the fabricated `LOW` this axis was
 * freed from — `threatForSeverity` in `@repo/foundation` mapped `info`, `warning` and `error` to one
 * answer and published it as though a rule had chosen it, and it was deleted with its only caller.
 *
 * So the value is stated once, per rule, here; the linter's registry
 * (`packages/wiki/src/linter/index.ts`) reads it and stamps it onto every finding that rule
 * produces. The registry's entry type is a discriminated union on `tier`, which is what makes the
 * declaration COMPULSORY: `{ tier: "deterministic" }` without a `threat` does not compile, so a new
 * deterministic rule cannot ship untiered, and a non-deterministic one cannot claim a default it has
 * no right to.
 *
 * ## The criterion behind each band
 *
 * - `HIGH` — a property that makes the whole graph untrustworthy. No deterministic wiki rule
 *   qualifies: the wiki dimension is outside `BLOCKING_DIMENSIONS` (`dimensions/blocking-eligibility.ts`),
 *   so a wiki finding cannot refuse an ingest, and none of these rules reports the absence of the
 *   machinery that would judge the corpus.
 * - `MEDIUM` — the corpus asserts something its own model denies: a link that does not resolve, a
 *   citation to a source the corpus does not hold, a page below the minimum its own schema declares,
 *   a store whose history cannot be substantiated.
 * - `LOW` — information about the model or the corpus, asserting nothing false.
 *
 * ## Which ids declare NO tier, and why that is honest
 *
 * The linter also registers rules whose gravity is not a property of the rule:
 * `provider-judgement` rules report what a model judged (and a per-finding verdict belongs to the
 * engine that judged it, exactly as `kg.semantic-*` does), and `derived-view` rules report that a
 * derived view lags (pending embeddings, a page whose sources moved on). Those entries declare no
 * threat, so their findings stay untiered and `untieredCount` accounts for them — the honest record
 * of a finding nobody assigned a gravity to. They are listed below so a reader can tell them from a
 * rule that simply forgot.
 *
 * One consequence is worth stating because it is visible in the numbers: `orphaned-page` is emitted
 * by BOTH `checkOrphanedPages` (deterministic) and `checkStalePages` (derived-view). The id alone
 * cannot say which rule produced a finding, which is why the tier is attached where the rule is
 * registered rather than inferred from the id at read time.
 */

import type { Threat } from "@repo/foundation";

/**
 * The ids whose threat is a property of the rule, so each one declares exactly one below.
 *
 * Written as a tuple because it IS the map's key type: an id added here without a row below fails to
 * compile, and a row whose id is not here fails too (an excess property).
 */
export const WIKI_DETERMINISTIC_RULE_IDS = [
  "broken-wikilink",
  "orphaned-page",
  "missing-summary",
  "duplicate-concept",
  "empty-page",
  "broken-citation",
  "malformed-claim-citation",
  "journal-health",
  "event-chain-broken",
  "orphan-concept",
  "missing-link",
  "schema-cross-link-minimum",
] as const;

/** One id a deterministic wiki rule produces, and therefore one id that must declare a tier. */
export type WikiDeterministicRuleId = (typeof WIKI_DETERMINISTIC_RULE_IDS)[number];

/**
 * The ids the linter can emit that declare NO tier, each with the reason its gravity is not a
 * property of the rule.
 *
 * Data rather than a comment so a reader (and the census test) can tell a rule that correctly
 * assigns nothing from a rule nobody classified.
 */
export const WIKI_UNTIERED_RULE_IDS: Readonly<Record<string, string>> = {
  "low-confidence": "provider-judgement: the model scored the page, so the gravity is its verdict",
  "contradicted-page": "provider-judgement: the contradiction engine found the conflict",
  "excess-inferred-paragraphs":
    "provider-judgement: the model's judgement about how much was inferred",
  "pending-embeddings": "derived-view: embeddings not yet computed, nothing is wrong",
  "quarantined-embeddings": "derived-view: an embedding row was quarantined, the view is behind",
  "stale-page": "derived-view: the page's sources moved on, regenerating fixes it",
};

/**
 * The threat each deterministic wiki rule declares.
 *
 * Every row is the rule's OWN statement, not a derivation from its severity: `broken-wikilink` is an
 * `error` and `missing-summary` is a `warning`, and both facts are about loudness. What a reader may
 * conclude differs — a page that links to nothing is a gap (`orphaned-page`, `LOW`) while a page
 * that links to a target the corpus does not contain asserts an edge its own model denies
 * (`broken-wikilink`, `MEDIUM`) — and that difference is what this map records.
 *
 * `event-chain-broken` is the one entry that spans several ids: `checkEventChain` reports nine
 * states from a store written by a newer version to an unreadable history. `MEDIUM` is the band they
 * all share (a store asserting a history it cannot substantiate), and it is chosen deliberately over
 * `HIGH`, which would rank a full-disk notice beside a declaration that removes all validation.
 * Splitting that entry, and so its threats, is a follow-up this map cannot do alone: the value is
 * declared per registered rule, which is the granularity `tier` already uses.
 */
export const WIKI_DETERMINISTIC_THREATS: Readonly<Record<WikiDeterministicRuleId, Threat>> = {
  "broken-wikilink": "MEDIUM",
  "orphaned-page": "LOW",
  "missing-summary": "LOW",
  "duplicate-concept": "LOW",
  "empty-page": "LOW",
  "broken-citation": "MEDIUM",
  "malformed-claim-citation": "LOW",
  "journal-health": "MEDIUM",
  "event-chain-broken": "MEDIUM",
  "orphan-concept": "LOW",
  "missing-link": "LOW",
  "schema-cross-link-minimum": "MEDIUM",
};

/**
 * The threat one registered rule declares, or `undefined` when its gravity is not a rule property.
 *
 * A function rather than direct map access at the registry, because `undefined` here is a STATE
 * (this rule assigns no tier) and not a missing lookup: the caller's entry type decides which of the
 * two it is asking about, and a rating that came from a fallback would be the fabricated `LOW` this
 * axis removed.
 *
 * @param rule - The canonical rule id of one registry entry.
 * @returns The declared threat, or `undefined` for an id that declares none.
 */
export function declaredThreatOf(rule: string): Threat | undefined {
  return Object.hasOwn(WIKI_DETERMINISTIC_THREATS, rule)
    ? WIKI_DETERMINISTIC_THREATS[rule as WikiDeterministicRuleId]
    : undefined;
}
