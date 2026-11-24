/**
 * @file packages/wiki/src/linter/contradiction-key.ts
 * @description The wiki-side face of the ONE contradiction-key derivation: the `cck:` key a
 * CONTRADICTION is resolved by, and the `ev1:` fingerprint that decides whether that resolution is
 * still true. Both derivations are pure and both are computed elsewhere; this module is the shape
 * the wiki linter and the review store already call.
 *
 * ## What this module IS, and what it is NOT (declared, not vestigial)
 *
 * It is the wiki-side face of the ONE channel a KG-origin contradiction finding would reach the
 * wiki's resolution machinery through. A contradiction is `HIGH`, only the KG may report `HIGH`,
 * and the human's rule is therefore that contradictions are DISABLED for the wiki and ENABLED for
 * the KG — this adapter exists for the enabled half. It is **not** a wiki feature, and the wiki
 * dimension must never fill `LintResult.contradiction`; `./contradiction-surface.test.ts` is the
 * pin that fails if it ever does.
 *
 * Nothing fills the field in production today, and the reason is specific rather than forgotten:
 * **there is no pair source.** The semantic engine assesses a pair of claims and nothing supplies
 * one (the KG package's `core-index.ts`: "pairs come from the caller"), and `portFindings`
 * (`../dimensions/kg/index.ts`) does not yet copy the field across from a KG finding. So
 * `resolutionKeyOf` always takes its `wf:` fallback and no stored record is keyed on a `cck:`
 * value.
 *
 * DELETING this adapter was considered and rejected: it would change no behaviour, since nothing
 * produces the input, and it would foreclose the enabled-for-KG path and remove the only proof that
 * a KG-origin finding resolves on a `cck:` key. `evidenceFingerprint` below is LIVE regardless —
 * `acceptanceState` (`../services/resolution/acceptance-store.ts`) compares it to decide `live`
 * versus `stale` — so it is not vestigial and must not be removed with the rest.
 *
 * ## Why the derivation is no longer here
 *
 * It used to be. That was right while the wiki linter was the only minter, and it stopped being
 * right when the conflict registry arrived: the registry runs in the KG dimension, persists cases
 * keyed on the same `cck:`, and the topology forbids `wiki <-> kg` in both directions, so it cannot
 * reach this file. Copying the derivation across would be the rival key this project has already
 * refused, and the refusal is not stylistic: suppression is an equality on a string, so a second
 * derivation that differs by one byte does not fail loudly — it re-reports a disagreement the human
 * already ruled on, or announces a suppression that does not exist, and reports success either way.
 *
 * So the derivation lives in `@repo/foundation` — the one package both dimensions may import and
 * that imports neither — and this module is the wiki-side face of it: the same constants, the same
 * key, reached through the object shape the wiki already passes. One hash, two callers, and the
 * wiki's golden value is what holds the two to the same bytes.
 *
 * ## Why the key must be order-free
 *
 * A contradiction is reported by whichever source arrived second, and "second" is not a property of
 * the disagreement: the same two assertions disagree just as much when B is ingested before A. The
 * derivation hashes the two side identities SORTED, so A-then-B lands on exactly the key B-then-A
 * landed on. An order-dependent key fails in two directions, and both are silent:
 *
 * - **A duplicate re-report.** The human justifies the disagreement seen as A-then-B; later B-then-A
 *   mints a different key, no acceptance matches it, and the ingest is blocked again for a decision
 *   that was already taken. Nothing errors — the human is simply asked twice about one thing.
 * - **A false "already resolved".** The same defect with the sides swapped in the other direction:
 *   a key computed over the wrong arrangement cannot match the acceptance it should, and the
 *   suppression is announced as stale or as resolved when it is neither, with no trace of which.
 *
 * Sorting happens over the identities rather than over the sides, and it is a plain code-unit
 * comparison rather than `localeCompare`, so the host's collation cannot make two machines disagree
 * about a key. Both are the shared module's behaviour now; this module only feeds it.
 *
 * ## Why this is NOT the finding id
 *
 * The finding id (`./finding-id.js`, S6) is per-OCCURRENCE: it names one row of one report, and it
 * exists so a human can point at a finding. The thing the human decides about is not the row. It is
 * the disagreement itself, which outlives any single compilation and may be reported by sources
 * that have never heard of each other. Resolution therefore keys on this contradiction key, and
 * `resolutionKey` states that binding in one place instead of leaving each caller to choose.
 *
 * The fallback is not an afterthought (S1 — the user is ALWAYS asked): a `HIGH` that is not a
 * contradiction is still blocked, still resolvable, and resolves on the finding id it already has.
 * The two families are told apart by their prefix — `cck:` never equals a `wf:` id — so a caller
 * holding a key can say which kind of decision it is holding without a flag beside it.
 *
 * ## What the key deliberately does NOT cover
 *
 * Evidence. The sides' evidence is the population that grows as sources accumulate, and a key that
 * moved with it would make every new source a new disagreement, which is the opposite of S5. Its
 * CHANGE is what staleness means, so it gets its own derivation: the fingerprint hashes the sorted,
 * deduped union of both sides' evidence identities, so it depends on which evidence exists and not
 * on which side listed what or in what order. An acceptance records the fingerprint it covered;
 * when the fingerprint moves, the acceptance is stale and the finding re-reports (S10). This module
 * only collects the identities — deriving and persisting belong elsewhere.
 *
 * Pure and deterministic (S11): it imports the shared derivation and its own finding-id module, and
 * nothing that reads, writes or reaches across the `wiki` <-> `kg` boundary. This module writes
 * nothing.
 */
import {
  CONTRADICTION_KEY_HEX_LENGTH,
  CONTRADICTION_KEY_PREFIX,
  EVIDENCE_FINGERPRINT_HEX_LENGTH,
  EVIDENCE_FINGERPRINT_PREFIX,
  contradictionKeyOfIdentities,
  evidenceFingerprintOfIdentities,
} from "@repo/foundation";

import { deriveLintFindingId } from "./finding-id.js";
import type { Contradiction, ContradictionSide, LintResult } from "./types.js";

/**
 * The prefix every contradiction key carries, so a key is recognisable out of context.
 *
 * Re-exported from `@repo/foundation` rather than redeclared: a local copy would be a second
 * spelling of the constant the shared hash is built from, which is the defect this file's header
 * is about.
 */
export { CONTRADICTION_KEY_HEX_LENGTH, CONTRADICTION_KEY_PREFIX };
export { EVIDENCE_FINGERPRINT_HEX_LENGTH, EVIDENCE_FINGERPRINT_PREFIX };

/**
 * The key one contradiction is resolved by (S7).
 *
 * @param contradiction - The disagreement, whose two side identities are hashed SORTED.
 * @returns `cck:` and the first sixteen hex characters of the sha256 over the sorted identities.
 */
export function contradictionKey(contradiction: Contradiction): string {
  // @cite-anchor: wiki-contradiction-key
  return contradictionKeyOfIdentities(contradiction.sides[0].identity, contradiction.sides[1].identity);
}

/**
 * The key a pending record and an acceptance are keyed on (S7, with the S1 fallback).
 *
 * A finding carrying a contradiction resolves on the contradiction key, so the same disagreement
 * detected by another source finds the decision already taken. A finding without one still
 * resolves — on its own stable finding id — because the user is always asked, and a `HIGH` that is
 * not a contradiction must not become an unresolvable dead end. The `occurrence` is therefore used
 * only on that fallback: it tells two indistinguishable report rows apart, which is meaningless for
 * a contradiction that has no row of its own.
 *
 * @param stackId - The Stack the report was composed for; used by the fallback only.
 * @param finding - The finding being resolved. It carries no id of its own.
 * @param occurrence - Its 0-based ordinal among findings with an identical content tuple.
 * @returns The `cck:` key when the finding names a contradiction, else its `wf:` finding id.
 */
export function resolutionKey(stackId: string, finding: LintResult, occurrence: number): string {
  // @cite-anchor: wiki-resolution-key
  if (finding.contradiction !== undefined) return contradictionKey(finding.contradiction);
  return deriveLintFindingId(stackId, finding, occurrence);
}

/**
 * The fingerprint of the evidence a contradiction stands on (S10).
 *
 * An acceptance records this value at the moment it is taken. If a later compilation of another
 * source changes the evidence population, the fingerprint changes with it, the recorded acceptance
 * no longer covers the contradiction, and the finding re-reports. One accept therefore cannot
 * silence a contradiction that keeps growing behind it.
 *
 * Both sides' evidence is handed over as one population; the shared derivation dedupes and sorts it,
 * so an identity listed twice — or by both sides — counts once and which side listed it is not part
 * of the value.
 *
 * @param contradiction - The disagreement whose evidence population is fingerprinted.
 * @returns `ev1:` and the first sixteen hex characters of the sha256 over the sorted union.
 */
export function evidenceFingerprint(contradiction: Contradiction): string {
  // @cite-anchor: wiki-evidence-fingerprint
  const identities: string[] = [];
  for (const side of contradiction.sides as readonly ContradictionSide[]) {
    identities.push(...side.evidence);
  }
  return evidenceFingerprintOfIdentities(identities);
}
