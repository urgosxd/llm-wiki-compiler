/**
 * @file packages/llmwiki-kg/ts/src/core/lint/finding-id.ts
 * @description S24: the id a composed finding carries — `kgf:` plus sixteen hex characters of the
 * sha256 over the finding's own content, so a reader who never received the finding object can
 * name it.
 *
 * ## Why identity is derived and not assigned
 *
 * The report is the product, and a report that names nothing is one a caller cannot act on twice:
 * "accept the third finding" stops meaning anything the moment a second orphan sorts ahead of it.
 * So a finding carries an id. The obvious alternative — the detector mints one as it emits — is
 * refused for the reason this module exists: it would be one definition of identity per rule, and
 * six rules free to disagree about what makes two findings the same is six definitions of a word
 * the accept surface has to agree with. The composed list is stamped once, here, after every rule
 * has spoken and before the report leaves the aggregate entry point.
 *
 * ## Why the id must be derivable by a reader, and not a lookup key
 *
 * Nothing stores it. That is a constraint, not an omission: the linter never writes (S1), so there
 * is no table to key an id on, and the honest consequence is that the id must be recomputable from
 * the report alone. A caller holding only the JSON of `lint_kg` can derive the same id for the same
 * finding, and the accept surface introduced later can recompute it over a fresh lint instead of
 * trusting an id it was handed. A stale id — one whose underlying rows changed between the report
 * and the call — therefore names NO finding rather than a different one, because the content it was
 * derived from is part of the derivation.
 *
 * ## Why the hash input is an ARRAY
 *
 * A canonical JSON array, `[stackId, rule, class, subject, message, occurrence]`, is the whole
 * input. An object would make the digest depend on key order and on a serialiser's opinion about
 * it, and two implementations that agreed about the fields would still disagree about the id. An
 * array has one order, and the order is written down here. The separator that would otherwise be
 * needed between fields — the one that keeps `("ab", "c")` from hashing like `("a", "bc")` — is
 * the JSON quoting and comma the array already carries.
 *
 * ## Why `occurrence` exists at all
 *
 * Two entities of one Stack may carry one name and two identity keys, because homonyms are
 * disambiguated by key and not by spelling (see `core/identity/key.ts`). `kg.orphan-entity`'s
 * subject is the NAME, so its two findings are byte-identical in all four content fields, and a
 * content-only hash would give them one id — an accept call could then never name which row a
 * human meant. `occurrence` is the 0-based index of a finding among the findings that share its
 * identical `(rule, class, subject, message)` tuple, assigned by scanning the report in its OWN
 * order, so the two get two ids and a second run over unchanged data hands out the same two. Two
 * content-identical findings at the same ordinal are, by definition, indistinguishable; that is
 * the limit of what an occurrence can tell apart, and it is stated rather than hidden.
 *
 * Read-only and deterministic (S1): this module hashes strings and writes nothing.
 */
import { createHash } from "node:crypto";

import type { KgFinding } from "./findings.js";

/** The prefix every finding id carries, so an id is recognisable out of context. */
const FINDING_ID_PREFIX = "kgf:";

/** How many hex characters of the digest an id keeps. */
const FINDING_ID_HEX_LENGTH = 16;

/**
 * The content fields an id is derived from, in the order the digest hashes them.
 *
 * One tuple, used twice: as the digest's input beside the Stack and the occurrence, and as the
 * grouping key the occurrence counter counts within. Two spellings of "the same finding" would
 * drift, so there is one.
 *
 * @param finding - The finding whose content is named.
 * @returns The four content fields, in the order the canonical array carries them.
 */
function contentFields(finding: KgFinding): readonly string[] {
  return [finding.rule, finding.class, finding.subject, finding.message];
}

/**
 * The id of one finding, as S24 defines it.
 *
 * @param stackId - The Stack the report was composed for; an id never names a finding of another.
 * @param finding - The finding whose content is hashed. It carries no id of its own.
 * @param occurrence - Its 0-based ordinal among findings with an identical content tuple.
 * @returns `kgf:` and the first sixteen hex characters of the digest.
 */
export function deriveFindingId(stackId: string, finding: KgFinding, occurrence: number): string {
  const canonical = JSON.stringify([stackId, ...contentFields(finding), occurrence]);
  const digest = createHash("sha256").update(canonical, "utf8").digest("hex");
  return `${FINDING_ID_PREFIX}${digest.slice(0, FINDING_ID_HEX_LENGTH)}`;
}

/**
 * Stamp the composed report: give every finding the id its own content earns.
 *
 * The list is scanned in ITS OWN order — the order the aggregate entry point composed — so the
 * occurrence counter is reproducible for the same data without a sort of its own.
 *
 * The input list is not mutated: a rule's answer stays the content it produced.
 *
 * Generic in the element type so the id is ADDED to what the caller built rather than replacing it
 * with a widened `KgIdentifiedFinding`: a producer that declared its blocking class (a judgement
 * always does) still carries that declaration after stamping, which is what lets the write boundary
 * require it. Callers that pass a plain `KgFinding` get exactly the old answer.
 *
 * @param stackId - The Stack the report belongs to.
 * @param findings - The composed findings, in the report's own order.
 * @returns The same findings in the same order, each carrying its id.
 */
export function stampFindingIds<TFinding extends KgFinding>(
  stackId: string,
  findings: readonly TFinding[],
): readonly (TFinding & { readonly id: string })[] {
  const counts = new Map<string, number>();
  return findings.map((finding) => {
    const tuple = JSON.stringify(contentFields(finding));
    const occurrence = counts.get(tuple) ?? 0;
    counts.set(tuple, occurrence + 1);
    return { ...finding, id: deriveFindingId(stackId, finding, occurrence) };
  });
}
