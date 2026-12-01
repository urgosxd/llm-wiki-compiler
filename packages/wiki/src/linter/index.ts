/**
 * Wiki linter orchestrator.
 *
 * Imports all lint rules, runs them concurrently, and aggregates
 * results into a summary with error/warning/info counts.
 * This is the main entry point for programmatic lint access.
 */

import type { LintResult, LintRule, LintSummary, SchemaAwareLintRule } from "./types.js";
import {
  checkBrokenWikilinks,
  checkOrphanedPages,
  checkMissingSummaries,
  checkDuplicateConcepts,
  checkEmptyPages,
  checkBrokenCitations,
  checkMalformedClaimCitations,
  checkLowConfidencePages,
  checkContradictedPages,
  checkInferredWithoutCitations,
  checkSchemaCrossLinks,
  checkStalePages,
} from "./rules.js";
import { checkJournalHealth } from "./journal-rule.js";
import { checkPendingEmbeddings } from "./pending-embeddings-rule.js";
import { loadSchema } from "../schema/index.js";
import { buildProjectFreshnessSnapshot } from "../freshness/index.js";
import type { FreshnessSnapshot } from "../freshness/types.js";
import { loadProfile } from "../profile/load.js";
import {
  tieredReport, type LintTierV1, type TieredLintReportV1, type TieredResultGroupV1,
} from "./tiers.js";
import { checkEventChain } from "./rules-events.js";
import { WIKI_DETERMINISTIC_THREATS } from "./rule-threats.js";
import type { Threat } from "@repo/foundation";
import { collectAllPages, readLintPages, type PageScope } from "./rules-shared.js";
import { corpusFromRawPages, withLintCorpus, type LintCorpus } from "./corpus.js";
import {
  readStateClassifiedFor,
  withSourceDocuments,
} from "../dimensions/wiki/page-source-seam.js";
import { withPageContentSeam } from "../dimensions/wiki/page-content-seam.js";
import type { PageContentSeam } from "../dimensions/wiki/page-content-seam.js";
import type { RawWikiPage } from "../wiki/collect.js";
import { buildHealthReportV1, type HealthAxisEntryV1, type HealthAxisIdV1, type HealthAxisMeasurementV1, type HealthAxisMeasurementsV1, type HealthReportV1 } from "./health.js";
import { measurePageSourceAxes, type PageSourceAxesV1 } from "./coverage.js";
import { measureFreshness } from "./freshness-axis.js";
import { measureBrokenWikilinks } from "./links-axis.js";
import { checkOrphanConcepts, measureOrphanConcepts } from "./orphan-concept.js";
import { checkMissingLinks, measureMissingLinks } from "./missing-link.js";
import { measureDuplicateTitles } from "./duplicate-title.js";
import { measureExportAgreement } from "./export-axis.js";
import { collectExportPages } from "../export/collect.js";

/** Rule-only lint checks that don't depend on the schema layer. */
/**
 * Every rule with the KIND of claim it makes (section §4.6 tiering).
 *
 * The tier sits beside the function rather than in a lookup keyed by rule id,
 * because rule ids are computed in places (`profile/${kind}`) and a table keyed
 * by them could never be proven complete. Ordering is load-bearing: `lint`
 * flattens these in registry order and suites pin that output byte-for-byte.
 */
/**
 * A registered plain rule that needs more of the run than the root: the request
 * environment its tenant resolves from, and the page scope it claims.
 *
 * `checkBrokenWikilinks` is the only such rule today. It stays registered as the ATOMIC
 * function rather than a pre-bound lambda because {@link declaredRuleTiers} reads the
 * rule's own `name`, which a property-assigned closure would replace with `"rule"`. The
 * run's `env` and `scope` exist only inside {@link collectGroupsInScope}, so that is
 * where they are bound.
 */
type ScopedLintRule = (
  root: string,
  env: NodeJS.ProcessEnv,
  scope: PageScope,
) => Promise<LintResult[]>;

/**
 * One registry entry.
 *
 * The `scoped` tag is what tells the two shapes apart. It cannot be inferred from the
 * signature: a one-parameter `LintRule` is structurally ASSIGNABLE to
 * {@link ScopedLintRule} (it simply ignores the arguments it never declares), so a bare
 * union of the two collapses to the wider type and the plain branch narrows to `never`.
 */
/**
 * The threat a rule declares, which is REQUIRED exactly when the rule is deterministic.
 *
 * `tier` and `threat` answer different questions and are declared at the same granularity: `tier`
 * says where the finding came from, `threat` says what a reader may conclude from it. Both are
 * properties of the RULE, so both are stated once per registry entry.
 *
 * The union is the compile-time fence this change exists for. A new deterministic rule registered
 * without `threat` fails to compile (the `deterministic` arm requires it), and a non-deterministic
 * one that invents a default fails too (that arm forbids it, because a `provider-judgement` finding
 * is judged per finding by the engine that judged it and a `derived-view` finding has no gravity to
 * state). There is no third arm and no optional field, so neither mistake has a way to compile.
 */
type ThreatDeclaration =
  | { readonly tier: "deterministic"; readonly threat: Threat }
  | { readonly tier: Exclude<LintTierV1, "deterministic">; readonly threat?: undefined };

type RegisteredPlainRule = (
  | { readonly rule: LintRule; readonly scoped?: false }
  | { readonly rule: ScopedLintRule; readonly scoped: true }
) &
  ThreatDeclaration;

const RULES_WITHOUT_SCHEMA: ReadonlyArray<RegisteredPlainRule> = [
  {
    rule: checkBrokenWikilinks,
    tier: "deterministic",
    threat: WIKI_DETERMINISTIC_THREATS["broken-wikilink"],
    scoped: true,
  },
  {
    rule: checkOrphanedPages,
    tier: "deterministic",
    threat: WIKI_DETERMINISTIC_THREATS["orphaned-page"],
  },
  {
    rule: checkMissingSummaries,
    tier: "deterministic",
    threat: WIKI_DETERMINISTIC_THREATS["missing-summary"],
  },
  {
    rule: checkDuplicateConcepts,
    tier: "deterministic",
    threat: WIKI_DETERMINISTIC_THREATS["duplicate-concept"],
  },
  {
    rule: checkEmptyPages,
    tier: "deterministic",
    threat: WIKI_DETERMINISTIC_THREATS["empty-page"],
  },
  {
    rule: checkBrokenCitations,
    tier: "deterministic",
    threat: WIKI_DETERMINISTIC_THREATS["broken-citation"],
  },
  {
    rule: checkMalformedClaimCitations,
    tier: "deterministic",
    threat: WIKI_DETERMINISTIC_THREATS["malformed-claim-citation"],
  },
  // A model's assessment of a page, not a fact about it.
  { rule: checkLowConfidencePages, tier: "provider-judgement" },
  { rule: checkContradictedPages, tier: "provider-judgement" },
  { rule: checkInferredWithoutCitations, tier: "provider-judgement" },
  {
    rule: checkJournalHealth,
    tier: "deterministic",
    threat: WIKI_DETERMINISTIC_THREATS["journal-health"],
  },
  // The event chain's own integrity: tamper-VISIBLE, not a judgement about a page.
  // It used to run inside the profile lint group, which made a security property
  // depend on a profile being installed. The chain survives the profile system, so
  // its check belongs here, beside the other store-health rules.
  {
    rule: checkEventChain,
    tier: "deterministic",
    threat: WIKI_DETERMINISTIC_THREATS["event-chain-broken"],
  },
  // Embeddings not yet computed: a derived view is behind, nothing is wrong.
  { rule: checkPendingEmbeddings, tier: "derived-view" },
  // The maintenance checks of `odd/tasks/wiki-maintenance-checks.md` that are RULES: deterministic
  // observations over the pages themselves, each measured on its own axis (A6, A7). They are
  // appended so the registry order the frozen parity suites pin cannot shift beneath them.
  //
  // C3 IS NOT HERE AND NEVER WILL BE. A8 measures the findings the SHIPPED
  // `checkDuplicateConcepts` above already produces, because a second detector beside a shipped
  // one is the defect the owner ruled on (`odd/tasks/wiki-maintenance-checks.md` L12): one
  // detector, one severity, one set of findings, one measurement.
  {
    rule: checkOrphanConcepts,
    tier: "deterministic",
    threat: WIKI_DETERMINISTIC_THREATS["orphan-concept"],
  },
  {
    rule: checkMissingLinks,
    tier: "deterministic",
    threat: WIKI_DETERMINISTIC_THREATS["missing-link"],
  },
];

/** Lint rules that need the resolved schema to know per-kind expectations. */
const RULES_WITH_SCHEMA: ReadonlyArray<{ rule: SchemaAwareLintRule } & ThreatDeclaration> = [
  {
    rule: checkSchemaCrossLinks,
    tier: "deterministic",
    threat: WIKI_DETERMINISTIC_THREATS["schema-cross-link-minimum"],
  },
];

type FreshnessLintRule = (root: string, snapshot: FreshnessSnapshot) => Promise<LintResult[]>;
const RULES_WITH_FRESHNESS: ReadonlyArray<{ rule: FreshnessLintRule } & ThreatDeclaration> = [
  // A page whose sources moved on: regenerating fixes it.
  { rule: checkStalePages, tier: "derived-view" },
];

/**
 * How many rule ENTRIES one corpus lint dispatches, derived from the three registries above.
 *
 * ## Entries, not ids, and the difference is not cosmetic
 *
 * These registries hold 17 entries today (15 + 1 + 1) and those entries can emit 26 DIFFERENT rule
 * ids, because one entry may report several: `checkEventChain` alone emits 8 (`event-chain-broken`
 * plus the seven `event-store-*` arms). So this number answers "how much does one lint actually
 * execute" and is never comparable with a count of distinct ids a report happened to show.
 *
 * ## Why it is a sum and not the number
 *
 * Written as the three lengths so it cannot drift the first time a rule is registered: a literal 17
 * would keep answering the old number silently, and the only thing that would change is a ledger row
 * nobody diffs. Every entry is dispatched by {@link lint}'s fan-out exactly once, so the sum of the
 * registries IS the dispatched count -- including the `provider-judgement` and `derived-view` tiers,
 * which are dispatched on every run and differ only in how their findings are grouped.
 */
export const DISPATCHED_RULE_ENTRY_COUNT =
  RULES_WITHOUT_SCHEMA.length + RULES_WITH_SCHEMA.length + RULES_WITH_FRESHNESS.length;

/**
 * Count occurrences of a specific severity level in the results.
 */
function countBySeverity(
  results: LintResult[],
  severity: LintResult["severity"],
): number {
  return results.filter((r) => r.severity === severity).length;
}

/**
 * Build a summary from a flat result list, computing the severity counts.
 *
 * The health block is REQUIRED here rather than optional: every run states what it
 * measured and what it could not, so no caller of this function can build a summary
 * that silently omits the axes (see `./health.ts`).
 */
function summarize(results: LintResult[], health: HealthReportV1): LintSummary {
  return {
    errors: countBySeverity(results, "error"),
    warnings: countBySeverity(results, "warning"),
    info: countBySeverity(results, "info"),
    results,
    health,
  };
}


/**
 * Run every registered rule once, keeping each rule's results paired with the
 * tier its registry entry declared.
 *
 * ORDER IS THE CONTRACT. `lint` flattens these groups in exactly the order the
 * registries and the profile appendix produce them, which is the order the
 * frozen parity suites pin — so this must never sort or regroup.
 */
/**
 * Index a Stack's documents by the filename a page cites.
 *
 * A page cites the source FILENAME (`^[abc123.md]`), while a document row is keyed
 * by its source IDENTITY (a capability URL). `filename` is the column that joins
 * them, and it is what lands in `sources/` on the file-backed path — so a citation
 * resolves to the same document on both backends.
 *
 * @param documents - The Stack's documents.
 * @returns Filename → document text, for the documents that carry text.
 */
function sourceTextByFilename(
  documents: ReadonlyArray<{ filename?: string; content?: string }>,
): Map<string, string> {
  const byFilename = new Map<string, string>();
  for (const document of documents) {
    if (document.filename === undefined || document.content === undefined) continue;
    byFilename.set(document.filename, document.content);
  }
  return byFilename;
}

/**
 * One run's page corpus, and whether the run resolved recorded source ROWS.
 *
 * The second half exists because of what a count means without it: the health axes
 * that join a page against its recorded source (A1, A2, A3) have nothing to join on
 * a Stack with no source rows, and reporting them as `0` there would be a green that
 * proves nothing. `false` is what makes those axes say `no-verificado` instead.
 */
interface ResolvedLintCorpus {
  readonly corpus: LintCorpus;
  readonly hasRecordedSources: boolean;
  /**
   * A5's entries: the derived view against what it derives from.
   *
   * NOT gated on recorded sources, deliberately: the export document is built from the pages
   * the project has, so a file-backed project can measure it while its source-backed axes
   * stay unknown (`packages/wiki/src/linter/export-axis.ts`).
   */
  readonly linkGraph: readonly HealthAxisEntryV1[];
}

/**
 * One lint run: the findings, and what the run resolved for its health block.
 */
interface CollectedLintRun {
  readonly groups: TieredResultGroupV1[];
  readonly hasRecordedSources: boolean;
  /**
   * The page-to-source axes, resolved from the Stack's pages, documents and compile state.
   *
   * ONE object, not two imports at the call site, because ONE Stack resolution produced it:
   * A1's two directions and A3's single measurement all join `wiki.pages` against the source
   * rows of the same tenant, and reading them from two resolutions would let them disagree
   * about which rows exist. Absent entirely on a file-backed project, which has no rows to
   * measure: there those axes stay `no-verificado` rather than reporting a coverage nobody
   * measured.
   */
  readonly pageSources?: PageSourceAxesV1;
  /**
   * A2's measurement: the stale concept pages, over the pages the snapshot compared.
   *
   * A VIEW of the freshness snapshot the existing `stale-page` rule consumed in this same
   * run, never a second comparison: `packages/wiki/src/linter/freshness-axis.ts` derives
   * both its numerator and its denominator from that one {@link FreshnessSnapshot} object,
   * so the axis and the rule cannot claim two different truths about one Stack.
   */
  readonly freshness?: HealthAxisMeasurementV1;
  /**
   * A4's measurement: the unresolved wikilinks, over every link this run examined.
   *
   * Taken from the findings the existing `broken-wikilink` rule produced in THIS run, never
   * from a second resolution: `packages/wiki/src/linter/links-axis.ts` counts the numerator
   * in the rule's own findings and the denominator with the rule's own extractor, so the axis
   * and the rule cannot claim two different truths about one Stack.
   */
  readonly links?: HealthAxisMeasurementV1;
  /**
   * A6's measurement: the orphan concepts, over the concept pages this run examined.
   *
   * The rule decides which pages are orphans and this axis counts what it reported against the
   * pages it read (`packages/wiki/src/linter/orphan-concept.ts`), so the axis and the rule
   * cannot claim two different truths about one Stack.
   */
  readonly orphans?: HealthAxisMeasurementV1;
  /**
   * A7's measurement: the unlinked mentions, over the candidate pairs this run examined.
   *
   * The population is PAIRS, not pages: the count is one finding per (page, concept) pair, and a
   * page count could not bound it (`packages/wiki/src/linter/missing-link.ts`, S5a).
   */
  readonly missingLinks?: HealthAxisMeasurementV1;
  /**
   * A8's measurement: the `duplicate-concept` findings, over every page this run examined.
   *
   * The axis DETECTS NOTHING: the shipped rule owns the comparison, so no second normalizer can
   * disagree with it inside one report (`packages/wiki/src/linter/duplicate-title.ts`, L12).
   * Its population carries no title filter either (L14): the pages the rule reported are pages
   * this run read, and an axis that refused one of them for being named nothing would go dark on
   * a run that had already reported it.
   */
  readonly duplicateTitles?: HealthAxisMeasurementV1;
  /**
   * A5's entries: the export document's references that no node in it declares, and the
   * direction this repository cannot produce at all.
   *
   * Built from the REAL exporter (`packages/wiki/src/linter/export-axis.ts` calls
   * `buildJsonLd`), never from a re-derived IRI: an axis about identity disagreement cannot
   * hold a second opinion about identity.
   */
  readonly linkGraph?: readonly HealthAxisEntryV1[];
}

/**
 * The health block for one run.
 *
 * Only the axes this run MEASURED ride in, and they ride in through the `measured` input rather
 * than being written into the report here: the substrate owns what a measurement must prove, and
 * this function must not be able to hand it one that does not. An axis nothing measured is still
 * reported — as `no-verificado`, with its own reason — because {@link buildHealthReportV1} always
 * lists all eight.
 *
 * @param run - What this run collected.
 * @returns The health block, with an explicit state on every axis.
 */
function healthFor(run: CollectedLintRun): HealthReportV1 {
  const {
    hasRecordedSources, pageSources, freshness, links, orphans, missingLinks, duplicateTitles,
    linkGraph,
  } = run;
  const measured: Partial<Record<HealthAxisIdV1, HealthAxisMeasurementsV1>> = {
    ...(pageSources === undefined
      ? {}
      : { "A1-coverage": pageSources.coverage, "A3-fake-source": pageSources.fakeSources }),
    ...(freshness === undefined ? {} : { "A2-freshness": freshness }),
    ...(links === undefined ? {} : { "A4-broken-wikilink": links }),
    ...(linkGraph === undefined ? {} : { "A5-link-graph": linkGraph }),
    ...(orphans === undefined ? {} : { "A6-orphan-concept": orphans }),
    ...(missingLinks === undefined ? {} : { "A7-missing-link": missingLinks }),
    ...(duplicateTitles === undefined ? {} : { "A8-duplicate-title": duplicateTitles }),
  };
  if (Object.keys(measured).length === 0) return buildHealthReportV1({ hasRecordedSources });
  return buildHealthReportV1({ hasRecordedSources, measured });
}

/**
 * The seam with its `collect` projection PINNED to pages this run already read.
 *
 * The A5 axis and the rule corpus must describe ONE read, never two: the same Stack read
 * twice can answer with a page set the rules never saw, and then a single run reports two
 * corpora. So the run reads once and hands the axis the seam whose `collect` answers that
 * one array — the same seam, the same resolved backend, the same pages, no second query.
 *
 * The axis is handed a SEAM rather than a `{ collect }` stub because the stub was a way
 * around an interface that had no seam; there is one now, and the only thing left to say
 * is which pages it answers with.
 *
 * @param seam - The page-content seam this run's single backend resolution produced.
 * @param pages - The pages this run read, once.
 * @returns The same seam, pinned to those pages.
 */
function pinnedToPages(seam: PageContentSeam, pages: RawWikiPage[]): PageContentSeam {
  return { ...seam, collect: async () => pages };
}

/**
 * Resolve the pages this run may inspect, from whichever corpus the project has.
 *
 * On a Stack the pages are rows; `collectAllPages` would walk an empty `wiki/`
 * and every page-scoped rule would report nothing — a clean verdict for a corpus
 * nobody read. The corpus is put in scope by {@link collectTieredGroups}, so the
 * rules keep their signatures and still see the right pages.
 *
 * @param root - Project root, used only by the on-disk fallback.
 * @param scope - Which pages this run claims.
 * @returns The corpus, ready for {@link withLintCorpus}, and whether any recorded
 *   source row exists to measure it against.
 */
async function resolveLintCorpus(
  root: string,
  scope: PageScope,
  env: NodeJS.ProcessEnv,
): Promise<ResolvedLintCorpus> {
  // The backend is decided ONCE, by this run's authority, and every read below comes from the
  // seam THAT call resolved. Choosing here is how the linter came to judge a Stack's pages
  // from rows and export them from a `wiki/` a Stack does not have.
  return await withPageContentSeam(env, async (seam, backend) => {
    if (backend === "file") {
      // File-backed: no corpus override for sources either, so the citation rules
      // keep reading `sources/` exactly as they always have. A file-backed project
      // has no Stack, hence no RECORDED sources — the health axes say so rather
      // than reporting unknown coverage as perfect coverage.
      //
      // The CORPUS keeps the linter's own file walk: a rule reads raw markdown with its
      // frontmatter block intact, while the seam's `collect` has already parsed it. Same
      // files, same bytes, one less reconstruction.
      return {
        corpus: { pages: (await collectAllPages(root, scope)).map((page) => ({ ...page })) },
        hasRecordedSources: false,
        // A5 does not wait for a Stack: the export document is built from the pages this
        // project has, and a file-backed project has them on disk — read through THIS call's
        // seam, so the axis cannot be looking at a backend the corpus did not come from.
        linkGraph: measureExportAgreement(await collectExportPages(root, seam, env)),
      };
    }
    // A Stack's citation targets are its `source_documents` rows. Without this the
    // citation rules join every cited filename against `sources/`, where a Stack
    // has nothing, and report EVERY citation as broken.
    const documents = await withSourceDocuments(env, async (listing) => {
      if (listing === undefined) return undefined;
      const rows = await listing.list();
      // COUNTED SEPARATELY from the text map: a row that carries no text is still a
      // recorded source, so it must not be what makes a Stack look sourceless.
      return { count: rows.length, text: sourceTextByFilename(rows) };
    });
    // The rows are read ONCE and handed to both consumers: the corpus the rules walk and the
    // export the A5 axis reads. A second read could export a page set the rules never saw.
    const rawPages = await seam.collect();
    return {
      corpus: corpusFromRawPages(rawPages, scope, documents?.text),
      hasRecordedSources: (documents?.count ?? 0) > 0,
      linkGraph: measureExportAgreement(
        await collectExportPages(root, pinnedToPages(seam, rawPages), env),
      ),
    };
  }, { root });
}

async function collectTieredGroups(
  root: string,
  scope: PageScope,
  env: NodeJS.ProcessEnv,
): Promise<CollectedLintRun> {
  const { corpus, hasRecordedSources, linkGraph } = await resolveLintCorpus(root, scope, env);
  // Sequential on purpose: one row-read seam, one open handle at a time, in an order
  // that keeps the page-source queries out of the corpus scope they do not read.
  const pageSources = await measurePageSourceAxes(env);
  const collected = await withLintCorpus(
    corpus, () => collectGroupsInScope(root, scope, env),
  );
  return {
    groups: collected.groups,
    hasRecordedSources,
    pageSources,
    freshness: collected.freshness,
    links: collected.links,
    orphans: collected.orphans,
    missingLinks: collected.missingLinks,
    duplicateTitles: collected.duplicateTitles,
    linkGraph,
  };
}

/** One rule fan-out's findings, and the axis measurements that read the same run's data. */
interface CollectedGroups {
  readonly groups: TieredResultGroupV1[];
  /** A2, measured over the freshness snapshot this run built for its rule. */
  readonly freshness: HealthAxisMeasurementV1;
  /** A4, measured over the pages this run examined and the findings its rule reported. */
  readonly links: HealthAxisMeasurementV1;
  /** A6, measured over the same pages and the same findings object, in the same run. */
  readonly orphans: HealthAxisMeasurementV1;
  /** A7, measured over the candidate pairs those pages put in front of the matcher. */
  readonly missingLinks: HealthAxisMeasurementV1;
  /** A8, measured over the shipped rule's findings on every page this run examined. */
  readonly duplicateTitles: HealthAxisMeasurementV1;
}

/** The rule fan-out itself, run with a corpus already in scope. */
/**
 * Stamp a rule's DECLARED threat onto every finding that rule produced.
 *
 * One seam, at the only place a rule is dispatched, so no rule module has to know the axis exists
 * and no caller can choose a finding's gravity: the value comes from the registry entry, which
 * `ThreatDeclaration` makes compulsory for a deterministic rule and forbidden for any other.
 *
 * A non-deterministic entry's results are returned UNCHANGED, and that is the point of the axis
 * having no default: `provider-judgement` findings are judged per finding by the engine that judged
 * them, and `derived-view` findings state that a view lags, so neither has a rule-level gravity to
 * copy. Filling one in here would be the fabricated `LOW` this axis removed
 * (`packages/foundation/src/lint-threat.ts`). The findings therefore stay untiered, and the job
 * record's `untieredCount` accounts for them.
 *
 * The result objects are COPIED rather than mutated: a rule returns the array it built, and a
 * dispatch that wrote through it would edit a value another axis in the same run still reads.
 *
 * @param entry - The registry entry whose rule just ran, with its declared threat if it has one.
 * @param results - The findings that rule returned, in the rule's own order.
 * @returns The same findings, each carrying the rule's declared threat when it declares one.
 */
function withDeclaredThreat(
  entry: ThreatDeclaration,
  results: readonly LintResult[],
): LintResult[] {
  if (entry.tier !== "deterministic") return [...results];
  const { threat } = entry;
  return results.map((finding) => ({ ...finding, threat }));
}

async function collectGroupsInScope(
  root: string,
  scope: PageScope,
  env: NodeJS.ProcessEnv,
): Promise<CollectedGroups> {
  const schema = await loadSchema(root);
  // BOTH halves of the snapshot resolve from `env`, for the reason `status` records at
  // its own call site: the corpus is the Stack's SOURCE DOCUMENTS (a Stack's source
  // identity is a capability URL that no `sources/` file can match), and the compile
  // state it is compared against is Stack-scoped too. Leaving either on `process.env`
  // made a lint of Stack A run by a process bound to Stack B compare A's pages against
  // B's sources and report ZERO stale findings, while `wiki_status` — handed the same
  // request env — reported that page stale. Same rows, two answers.
  const classified = await readStateClassifiedFor(root, env);
  const freshness = await buildProjectFreshnessSnapshot(root, classified, undefined, env);
  // The pages are read ONCE for both axes that ride on this run: A2 needs them to judge each
  // page against the snapshot, and A4 needs the same set to count the links it examined. A
  // second read could describe a tree the other one never saw.
  const pages = await readLintPages(root, scope);
  // A2 rides on THE SAME snapshot OBJECT the rule below is handed, deliberately: two builds
  // in one run can legitimately disagree if the tree changes between them, and two answers
  // for one run is the defect this repository already fixed once for `env`. Those reads are
  // sequential because an axis reading pages needs the corpus already in scope and the corpus
  // is not async-safe to interleave with the rule fan-out it also serves.
  const freshnessAxis = measureFreshness(freshness, pages);
  const [plain, schemaGroups, freshnessGroups] = await Promise.all([
    Promise.all(RULES_WITHOUT_SCHEMA.map(async (entry) => ({
      tier: entry.tier,
      results: withDeclaredThreat(entry, await (entry.scoped === true ? entry.rule(root, env, scope) : entry.rule(root))),
    }))),
    Promise.all(RULES_WITH_SCHEMA.map(async (entry) => ({ tier: entry.tier, results: withDeclaredThreat(entry, await entry.rule(root, schema)) }))),
    Promise.all(RULES_WITH_FRESHNESS.map(async (entry) => ({ tier: entry.tier, results: withDeclaredThreat(entry, await entry.rule(root, freshness)) }))),
  ]);
  const defaultResults = [...plain, ...schemaGroups, ...freshnessGroups];
  // A4 and the three maintenance axes read the findings THIS run produced and the pages THIS run
  // read, so no axis can describe a different execution than the one whose rules reported them.
  const findings = defaultResults.flatMap((group) => group.results);
  const linksAxis = measureBrokenWikilinks(pages, findings);
  return {
    groups: defaultResults,
    freshness: freshnessAxis,
    links: linksAxis,
    orphans: measureOrphanConcepts(pages, findings),
    missingLinks: measureMissingLinks(pages, findings),
    duplicateTitles: measureDuplicateTitles(pages, findings),
  };
}

/**
 * Run all lint rules concurrently against the wiki at the given root.
 * Loads the project schema (or defaults) so schema-aware rules can enforce
 * per-kind cross-link minimums alongside structural checks. When the project
 * declares a NON-default profile, profile-aware entity findings are appended;
 * a default profile leaves the output byte-identical to the pre-profile linter.
 * @param root - Absolute path to the project root directory.
 * @returns A summary containing all diagnostics and severity counts.
 */
export async function lint(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<LintSummary> {
  // lint is intentionally not journaled to log.md — it is a read-only check,
  // and the MCP `lint_wiki` tool documents it as non-mutating.
  const run = await collectTieredGroups(root, "generic", env);
  return summarize(run.groups.flatMap((group) => group.results), healthFor(run));
}

/**
 * The same check, split by the KIND of claim each finding makes (§4.6).
 *
 * Same rules, same order, same findings as {@link lint} — only the grouping
 * differs, so the two can never disagree about what is wrong with a wiki.
 * Read-only, like `lint`.
 *
 * @param root - Absolute path to the project root directory.
 * @returns Findings split into deterministic, provider-judgement and derived-view.
 */
/**
 * Every registered rule with the tier its registry entry declares.
 *
 * EXPOSED SO A CONTROL CAN PIN THE COMPLETE SET. Mis-tiering is silent by
 * nature — a model's judgement filed as `deterministic` makes
 * {@link TieredLintReportV1.deterministic} claim a wiki is broken when it
 * only holds an opinion — and no behavioural test catches it, because the rule
 * still runs and still reports. The label is the rule FUNCTION's own name, so
 * the list is derived from the registry rather than hand-written beside it and
 * a newly registered rule shows up here without anyone remembering to add it.
 *
 * @returns One entry per registered rule, in registry order.
 */
export function declaredRuleTiers(): ReadonlyArray<{ rule: string; tier: LintTierV1 }> {
  return [...RULES_WITHOUT_SCHEMA, ...RULES_WITH_SCHEMA, ...RULES_WITH_FRESHNESS]
    .map((entry) => ({ rule: entry.rule.name, tier: entry.tier }));
}

/**
 * Every registered rule with the threat its entry declares, `undefined` when it declares none.
 *
 * The runtime half of {@link ThreatDeclaration}: the entry TYPE makes a deterministic rule without
 * a threat impossible to compile, and this accessor makes the wiring observable — a registry entry
 * that carried a threat the dispatcher never read would still show up here, and the census test
 * compares these values against the catalogue in `rule-threats.ts`.
 *
 * `undefined` is a DECISION here (a `provider-judgement` or `derived-view` rule assigns no gravity)
 * and never a lookup failure: the map is keyed by the entry, not consulted by id.
 *
 * @returns One row per registered rule, in registry order.
 */
export function declaredRuleThreats(): ReadonlyArray<{
  rule: string;
  tier: LintTierV1;
  threat: Threat | undefined;
}> {
  return [...RULES_WITHOUT_SCHEMA, ...RULES_WITH_SCHEMA, ...RULES_WITH_FRESHNESS].map((entry) => ({
    rule: entry.rule.name,
    tier: entry.tier,
    threat: entry.threat,
  }));
}

export async function lintByTier(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<TieredLintReportV1> {
  return tieredReport((await collectTieredGroups(root, "generic", env)).groups);
}

/**
 * Both views of ONE run: the flat summary and the tiered report.
 *
 * A caller that needs both — the CLI writes the summary to the lint cache and
 * prints the tiers — would otherwise run every rule twice, and two runs of a
 * filesystem check can legitimately disagree if the tree changes between them.
 *
 * @param root - Absolute path to the project root directory.
 */
export async function lintBothViews(
  root: string,
  scope: PageScope = "generic",
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ summary: LintSummary; tiered: TieredLintReportV1 }> {
  const run = await collectTieredGroups(root, scope, env);
  return {
    summary: summarize(run.groups.flatMap((group) => group.results), healthFor(run)),
    tiered: tieredReport(run.groups),
  };
}
