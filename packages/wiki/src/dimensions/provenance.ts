/**
 * @file src/dimensions/provenance.ts
 * @description Where a surviving finding's ORIGIN comes from: read off the value the fold holds,
 * never off an object's identity, a position in the report, or the finding's rule name.
 *
 * ## Why the origin has to survive the suppression pass as DATA
 *
 * The gate that refuses an ingest is a question about ORIGIN — the wiki dimension has no `HIGH`
 * tier, so only a `kg`-origin finding may form a blocking verdict. The report is stamped once and
 * then handed to a caller-supplied FILTER that removes the findings a human already resolved, so
 * the gate only ever sees what came back from a hook it does not own.
 *
 * That hook is a filter over findings, and nothing in its contract requires it to hand back the very
 * objects it was passed: `findings.map((finding) => ({ ...finding }))` suppresses exactly what it
 * meant to. Reading an origin out of a `Map` keyed by OBJECT IDENTITY therefore made the gate's
 * answer depend on a choice the hook is free to make — and it failed OPEN, because a survivor with
 * no origin in that map is ineligible and an ineligible report proceeds. A blocking control that a
 * copy can switch off is the worst failure mode available to it.
 *
 * Two rules replace that, and this module is the one place they live:
 *
 *   1. the answer is reconciled with the report by the STABLE KEY every finding carries — the `id`
 *      stamped from its own content — so a survivor that names a finding of this report IS that
 *      finding, whether it arrived as the same object, a copy, or a re-serialised value;
 *   2. the origin is read OFF THE VALUE, from the `dimension` the producing run recorded on it.
 *
 * ## Why never a rule name and never a position
 *
 * Wiki and KG already collide on the rule ids `A6`/`A7`/`A8`, so a `kg.`-prefix test would
 * mis-attribute the first rule anybody renames: a provenance value that can be guessed wrong is
 * worse than none. Position is refused for the same reason — a filter may reorder or drop — and a
 * finding whose origin cannot be stated carries NO origin rather than a guessed one.
 */
import { stampLintFindingIds, type IdentifiedLintResult } from "../linter/finding-id.js";
import type { LintResult } from "../linter/types.js";
import type { DimensionName } from "./types.js";

/**
 * A finding that carries the dimension whose own run produced it.
 *
 * This is where provenance is BORN, and it is structural: the value is a `DimensionName` taken from
 * the run that returned the finding, stamped at the moment the run produced it. No later reader has
 * to infer it, and there is nothing about the finding's own text to infer it from.
 */
export interface DimensionFinding extends LintResult {
  readonly dimension: DimensionName;
}

/**
 * A stamped finding, carrying the provenance the report held when it was stamped.
 *
 * `dimension` is optional on this TYPE and present on every value the fold stamps, because stamping
 * COPIES each finding. The optionality is honest rather than defensive: a hook may answer with an
 * object rebuilt from nothing, and a type that promised the field would be lying about that value.
 */
export type StampedFinding = IdentifiedLintResult & { readonly dimension?: DimensionName };

/**
 * Stamp the report once, keeping each finding's structural provenance on the stamped copy.
 *
 * The stamp is a copy of the finding (`stampLintFindingIds` spreads it), so the `dimension` the run
 * recorded travels onto it untouched, together with the `id` the report's own occurrence numbering
 * earned. That is what lets a filter's answer be reconciled with this report afterwards: the stamp
 * is the join key, and the dimension is the fact being carried.
 *
 * @param stackId - The Stack the report belongs to.
 * @param findings - The folded report, in report order, each carrying its own dimension.
 * @returns The same findings in the same order, each carrying its id AND its dimension.
 */
export function stampedFindingsOf(
  stackId: string,
  findings: readonly DimensionFinding[],
): readonly StampedFinding[] {
  return stampLintFindingIds(stackId, findings);
}

/**
 * The provenance a finding carries, read from the VALUE and from nowhere else.
 *
 * There is no fallback and no inference (see the file header). A value that does not carry a string
 * `dimension` has NO provenance: it is still reported, and the caller refuses to form a blocking
 * verdict on it — the safe direction, because an unstated origin may be the wiki.
 *
 * @param finding - One finding of the report, stamped or not.
 * @returns The dimension whose run produced it, or `undefined` when the value does not say.
 */
export function stampedDimensionOf(
  finding: LintResult & { readonly dimension?: DimensionName },
): DimensionName | undefined {
  const { dimension } = finding as StampedFinding;
  return typeof dimension === "string" ? dimension : undefined;
}

/**
 * Reconcile the suppressor's answer with the report it was given, by the stamped `id`.
 *
 * A survivor naming a finding of this report IS that finding, so the report's OWN stamped value is
 * what is reported, held and judged: the gate's answer stops depending on whether the hook copied,
 * re-serialised or handed back the identical objects, and a hook cannot rewrite what is reported.
 * The id is derived from the finding's content and its occurrence within the report, so two findings
 * collide only by being the same finding.
 *
 * An answer that names no candidate — no id at all, or an id this report never produced — is kept
 * exactly as the hook returned it. It is still REPORTED, and it carries no provenance, so it can
 * never form a blocking verdict. That is a real loss and it is stated rather than hidden: a hook that
 * rebuilds its survivors from scratch strips the KG of a refusal it would otherwise have caused. The
 * loss is bounded to the direction of NOT blocking, which is the direction the wiki rule protects.
 *
 * @param survivors - What the suppressor answered with, in its own order.
 * @param stamped - The report the suppressor was given, each finding carrying its id.
 * @returns The report's own value for every finding the answer names, in the answer's order.
 */
export function reconcileWithReport(
  survivors: readonly IdentifiedLintResult[],
  stamped: readonly StampedFinding[],
): readonly StampedFinding[] {
  const candidates = new Map(stamped.map((finding) => [finding.id, finding]));
  return survivors.map((survivor) => candidates.get(survivor.id) ?? survivor);
}
