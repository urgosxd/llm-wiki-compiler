/**
 * @file packages/wiki/src/services/ingest/classify-document.ts
 * @description The wiki dimension's threat classifier: the value the ingest seam defaults as
 * `classifyThreats`, so the wiki linter actually runs on a normal ingest instead of falling
 * through the coordinator's `?? []`.
 *
 * ## Why this exists at all
 *
 * `IngestDimensionsOptions.classifyThreats` (`dimensions/coordinator.ts:220`) is a SYNCHRONOUS,
 * document-scoped function over `DimensionInput`, called once per ingest at `:778`. Until now no
 * production caller supplied it, so the linter never ran and a `proceed` verdict was
 * indistinguishable from "no lint ran". This module is the supplied half; the wiring lives in the
 * ingest service, which is the layer that owns run options.
 *
 * ## Why this scans `input.document` and not `input.body`
 *
 * `document` is the FULL markdown, frontmatter block included, and `body` is a derived extraction
 * of it. Scanning the derived value would make every finding depend on the extractor's fidelity: a
 * body that dropped a paragraph — for any reason, today or after a later change — would silently
 * lose the malformed marker inside it, and a lost finding is invisible, because "no finding" and
 * "the text was not seen" produce the same empty array. Scanning the wider value cannot lose text
 * the narrower one would have kept.
 *
 * The wider value is also safe here, which is the other half of the argument: the rule composed
 * below is a pure regex scan for `^[...]` markers (`CITATION_PATTERN`, `linter/rules-shared.ts`),
 * so a frontmatter key that happened to contain `^[` could only be read as one more candidate
 * marker, judged by the same grammar as any other, and never as a false structural signal. A rule
 * that interpreted section structure or page metadata would have to reconcile with frontmatter;
 * this one has nothing to reconcile.
 *
 * ## Why exactly this producer
 *
 * `checkPageMalformedCitations` (`linter/rules-citations.ts:223`) is the only exported synchronous
 * document-scoped `LintResult[]` producer in the wiki linter: it takes `(content, filePath)`, opens
 * no root, needs no corpus, no `SchemaConfig` and no stack id, and holds no module-level cache on
 * its call path. The corpus-walking siblings of this rule family cannot be substituted — they
 * answer about a project, and this seam may only answer about one document.
 *
 * The findings carry no `threat` field on purpose. `threatForSeverity` (`@repo/foundation`) reads
 * `LOW` at every severity — the deterministic tier, where nobody has to act — so an absent field is
 * the correct spelling of "this finding cannot block", and declaring `HIGH` here would invent a
 * refusal no wiki rule is entitled to demand.
 */

import type { DimensionInput } from "../../dimensions/types.js";
import { checkPageMalformedCitations } from "../../linter/rules-citations.js";
import type { LintResult } from "../../linter/types.js";

/**
 * Classify one document's lint threats, synchronously, from its text alone.
 *
 * Called by the ingest seam once per run, before the transaction opens: the findings it returns
 * become the run's verdict, and only a `HIGH` threat can refuse the run.
 *
 * @param input - The dimension input; `document` is scanned in full, `source` is the diagnostic path.
 * @returns Every finding the document earned, in document order; `[]` when it earned none.
 */
export function classifyDocumentThreats(input: DimensionInput): readonly LintResult[] {
  return checkPageMalformedCitations(input.document, input.source);
}
