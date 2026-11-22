/**
 * @file packages/wiki/src/linter/finding-id.ts
 * @description S6: the id a wiki lint finding carries — `wf:` plus sixteen hex characters of the
 * sha256 over the finding's own content, so a reader who never received the finding object can
 * name it.
 *
 * ## Why identity is derived from content and not assigned by a rule
 *
 * The report is the product, and a report that names nothing is one a caller cannot act on twice:
 * "justify the third finding" stops meaning anything the moment a second finding sorts ahead of it.
 * A rule could mint an id as it emits, and that is refused for the reason this module exists: it
 * would be one definition of identity per rule, and rules free to disagree about what makes two
 * findings the same are several definitions of a word the human-resolution surface has to agree
 * with. The list is stamped once, here, after every rule has spoken and before the report leaves
 * the linter.
 *
 * ## Why the id must be recomputable rather than looked up
 *
 * Nothing stores it, and that is a constraint rather than an omission: this module is pure and
 * writes nothing (S11 — the linter classifies, the ingest enforces), so there is no table to key an
 * id on. The honest consequence is that the id must be recomputable from the report alone. A
 * caller holding only the JSON of a lint run derives the same id for the same finding, and the
 * resolution surface introduced later can recompute it over a fresh lint instead of trusting an id
 * it was handed. A stale id — one whose underlying content changed between the report and the call
 * — therefore names NO finding rather than a different one, because the content it was derived
 * from is part of the derivation.
 *
 * ## Why `threat` is deliberately excluded from the hash
 *
 * `threat` is the axis that decides whether a finding blocks an ingest, and it is stored beside
 * `severity` while being derived from it when absent (see `threatOf` in `@repo/foundation`). Hashing
 * it would make identity depend on a classification decision rather than on what the document is
 * wrong about: the same finding, re-derived under a different default, would arrive with a new id
 * and a justification recorded against the old one would silently stop applying. An override is a
 * change of how much the finding threatens, never a change of which finding it is.
 *
 * ## Why the hash input is an ARRAY
 *
 * A canonical JSON array is the whole input, and the order is written down in `canonicalInput`. An
 * object would make the digest depend on key order and on a serialiser's opinion about it, and two
 * implementations that agreed about the fields would still disagree about the id. The separator
 * that would otherwise be needed between fields — the one that keeps `("ab", "c")` from hashing
 * like `("a", "bc")` — is the JSON quoting and comma the array already carries. Absent optionals
 * are hashed as `null` rather than dropped, so a finding with no `line` and a finding with
 * `line: null` cannot be told apart by a field that JSON would simply omit.
 *
 * ## Why `occurrence` exists at all
 *
 * Two findings of one report may be byte-identical in every content field — one broken wikilink
 * cited twice on one page produces exactly that. A content-only hash would give them one id, and a
 * justification could then never name which occurrence a human meant. `occurrence` is the 0-based
 * index of a finding among the findings that share its identical content tuple, assigned by
 * scanning the report in its OWN order, so the two get two ids and a second run over unchanged data
 * hands out the same two. Two content-identical findings at the same ordinal are, by definition,
 * indistinguishable; that is the limit of what an occurrence can tell apart, and it is stated
 * rather than hidden.
 *
 * Read-only and deterministic (S11): this module hashes strings and writes nothing.
 */
import { createHash } from "node:crypto";

import type { LintResult } from "./types.js";

/** The prefix every wiki finding id carries, so an id is recognisable out of context. */
export const LINT_FINDING_ID_PREFIX = "wf:";

/** How many hex characters of the digest an id keeps. */
export const LINT_FINDING_ID_HEX_LENGTH = 16;

/**
 * A finding plus the id its own content earns.
 *
 * The `id` is the string the human-resolution surface names: it is derived here and never stored,
 * so a caller can recompute it from the report it already holds and a justification recorded
 * against it keeps meaning the same finding for as long as the finding's content does. The finding
 * itself is carried through untouched.
 */
export interface IdentifiedLintResult extends LintResult {
  readonly id: string;
}

/**
 * The content fields an id is derived from, in the order the digest hashes them.
 *
 * One tuple, used twice: as the digest's input beside the stack, severity and occurrence, and as
 * the grouping key the occurrence counter counts within. Two spellings of "the same finding" would
 * drift, so there is one. `threat` is absent on purpose — see the file header.
 *
 * @param finding - The finding whose content is named.
 * @returns The content fields, in the order the canonical array carries them.
 */
function contentFields(finding: LintResult): readonly unknown[] {
  return [
    finding.rule,
    finding.severity,
    finding.file,
    finding.message,
    finding.line ?? null,
    finding.entityType ?? null,
  ];
}

/**
 * The canonical digest input for one finding.
 *
 * A JSON array, in this written-down order: `[stackId, rule, severity, file, message, line ?? null,
 * entityType ?? null, occurrence]`. The occurrence is the last field so that a reader can see the
 * grouping key before it and the ordinal after it.
 *
 * @param stackId - The Stack the report was composed for.
 * @param finding - The finding whose content is hashed. It carries no id of its own.
 * @param occurrence - Its 0-based ordinal among findings with an identical content tuple.
 * @returns The exact string the digest hashes.
 */
function canonicalInput(stackId: string, finding: LintResult, occurrence: number): string {
  return JSON.stringify([
    stackId,
    finding.rule,
    finding.severity,
    finding.file,
    finding.message,
    finding.line ?? null,
    finding.entityType ?? null,
    occurrence,
  ]);
}

/**
 * The id of one finding, as S6 defines it.
 *
 * @param stackId - The Stack the report was composed for; an id never names a finding of another.
 * @param finding - The finding whose content is hashed. It carries no id of its own.
 * @param occurrence - Its 0-based ordinal among findings with an identical content tuple.
 * @returns `wf:` and the first sixteen hex characters of the sha256 over the canonical input.
 */
export function deriveLintFindingId(
  stackId: string,
  finding: LintResult,
  occurrence: number,
): string {
  const digest = createHash("sha256").update(canonicalInput(stackId, finding, occurrence), "utf8");
  return `${LINT_FINDING_ID_PREFIX}${digest.digest("hex").slice(0, LINT_FINDING_ID_HEX_LENGTH)}`;
}

/**
 * Stamp a report: give every finding the id its own content earns.
 *
 * The list is scanned in ITS OWN order — the order the linter composed — so the occurrence counter
 * is reproducible for the same data without a sort of its own. The input list is not mutated: a
 * rule's answer stays the content it produced, and identity stays a stamping-time computation that
 * no rule performs (S6, S11).
 *
 * @param stackId - The Stack the report belongs to.
 * @param findings - The composed findings, in the report's own order.
 * @returns The same findings in the same order, each carrying its id.
 */
export function stampLintFindingIds(
  stackId: string,
  findings: readonly LintResult[],
): readonly IdentifiedLintResult[] {
  const counts = new Map<string, number>();
  return findings.map((finding) => {
    const tuple = JSON.stringify(contentFields(finding));
    const occurrence = counts.get(tuple) ?? 0;
    counts.set(tuple, occurrence + 1);
    return { ...finding, id: deriveLintFindingId(stackId, finding, occurrence) };
  });
}
