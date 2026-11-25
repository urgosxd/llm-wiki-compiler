/**
 * @file packages/wiki/src/linter/contradiction-surface.test.ts
 * @description The human's rule, tested at the resolve-time seam: a wiki-origin finding decides on
 * its own `wf:` id, and never on a `cck:` key.
 *
 * ## Why the rule needs a test at all
 *
 * The human's rule is that a contradiction is `HIGH`, that only the KG may report `HIGH`, and
 * therefore that contradictions are DISABLED for the wiki and ENABLED for the KG. The wiki used to
 * carry the channel a KG-origin contradiction would arrive on — a `contradiction` field on
 * `LintResult`, its `cck:` adapter and a branch in `resolutionKeyOf` — and that channel is now
 * GONE, because nothing ever produced it: every reachable value was `undefined`, so every wiki
 * finding already resolved on its `wf:` id and no stored byte depended on the field.
 *
 * What survives is the seam itself, and it is what this file pins: `resolutionKeyOf` is where a
 * finding's key is decided, so it is where "the wiki mints no `cck:` key" can still be measured.
 * The `cck:` family remains recognised on the READ path (`resolution-actions.ts`), so a hand-written
 * `cck:` record is judged rather than discarded; `services/resolution/suppression.test.ts` covers
 * that direction.
 *
 * ## Why it drives the PUBLIC entry point, and not a rule module
 *
 * `lint` is what `lint_wiki` calls (`../mcp/wiki-read-tools.ts`) and what the report-only half of the
 * product sees. A pin written against a rule module would pass while the assembled report still
 * carried an unexpected key, because the defect this file exists for is a finding LEAVING the
 * linter, not a rule returning one. So the fixture is linted and stamped exactly the way the
 * resolution machinery does it: `stampLintFindingIds` gives each finding its `wf:` id, and
 * `resolutionKeyOf` is the function that decides which key the human's decision is recorded under.
 *
 * ## Why every case states its POPULATION
 *
 * "No result resolves on a `cck:` key" over an empty report is not a measurement. Each case
 * therefore asserts that its run produced findings, and that the closest thing the wiki has to a
 * contradiction producer — `contradicted-page`, the rule that reads a page's own `contradictedBy`
 * frontmatter — is among them. Without that, the exclusion would hold by covering nothing.
 */
import "../../../../test/fixtures/file-mode.js";
import { describe, expect, it } from "vitest";
import { resolutionKeyOf } from "../dimensions/review-hold.js";
import { useLintTempRoot } from "../../../../test/fixtures/lint-temp-root.js";
import { CONTRADICTION_KEY_PREFIX } from "./contradiction-key.js";
import {
  LINT_FINDING_ID_PREFIX,
  stampLintFindingIds,
  type IdentifiedLintResult,
} from "./finding-id.js";
import { lint } from "./index.js";

/**
 * The Stack the report is read under.
 *
 * A literal rather than a configured Stack: these cases prove an ABSENCE, and the key derivation is
 * a pure function of the stack string, so the value only has to be stable within the file — it never
 * reaches storage.
 */
const STACK_ID = "33333333-3333-4333-8333-333333333333";

/** The rule that reports a page whose own frontmatter declares a contradiction. */
const CONTRADICTED_PAGE_RULE = "contradicted-page";

/** The sanctioned lint fixture owns the temp root and removes it in afterEach. */
const env = useLintTempRoot("contradiction-surface-");

/**
 * The markdown one concept page is seeded with.
 *
 * `contradictedBy` is present on ONE page and absent on the others, because the rule under test only
 * reports a page that declares it: a page without the field would silently prove nothing about the
 * rule that consumes it.
 *
 * @param title - The page title, written quoted so surrounding space would survive.
 * @param contradicted - Whether the page declares the contradicting slug.
 * @returns Full page markdown, frontmatter block included.
 */
function pageMarkdown(title: string, contradicted: boolean): string {
  const body = "A body long enough that the empty-page rule has nothing to report about it.";
  const frontmatter = contradicted ? "contradictedBy:\n  - slug: alpha\n" : "";
  return `---\ntitle: "${title}"\nsummary: A page.\n${frontmatter}---\n\n# A heading\n\n${body}\n`;
}

/**
 * Seed the fixture and lint it through the public entry point, stamped the way the machinery does.
 *
 * Two pages share a title so the shipped duplicate-title rule has something to report, and one of
 * them also declares a contradiction in its frontmatter, so the run is populated by real findings
 * from more than one rule.
 *
 * @returns Every finding the assembled report carried, each with its `wf:` id.
 */
async function lintFixture(): Promise<readonly IdentifiedLintResult[]> {
  await env.writeConcept("alpha", pageMarkdown("Alpha", true));
  await env.writeConcept("alpha-copy", pageMarkdown("alpha", false));
  await env.writeConcept("beta", pageMarkdown("Beta", false));
  const summary = await lint(env.dir);
  return stampLintFindingIds(STACK_ID, summary.results);
}

describe("a wiki-origin finding never resolves on a contradiction key (S4)", () => {
  it("resolves every finding of a populated report on its wf: id, never on a cck: key", async () => {
    const stamped = await lintFixture();
    const rules = stamped.map((finding) => finding.rule);

    // The population, stated before the absence: an empty report would satisfy the assertion below
    // while proving nothing, and the rule closest to a contradiction producer must have run.
    expect(stamped.length, "the fixture must produce findings").toBeGreaterThan(0);
    expect(rules, `the fixture must reach ${CONTRADICTED_PAGE_RULE}`).toContain(
      CONTRADICTED_PAGE_RULE,
    );

    const keys = stamped.map((finding) => ({
      rule: finding.rule,
      id: finding.id,
      resolved: resolutionKeyOf(STACK_ID, finding),
    }));

    for (const key of keys) {
      // The `wf:` id is what a wiki finding is decided under; a `cck:` value here would mean the
      // wiki minted a contradiction key, which is the KG's alone.
      expect(key.id.startsWith(LINT_FINDING_ID_PREFIX), `${key.rule} id must be a wf: id`).toBe(
        true,
      );
      expect(key.resolved.startsWith(CONTRADICTION_KEY_PREFIX), `${key.rule} used a cck: key`).toBe(
        false,
      );
      expect(key.resolved, `${key.rule} must resolve on its own wf: id`).toBe(key.id);
    }
  });
});
