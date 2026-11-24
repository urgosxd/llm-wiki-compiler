/**
 * @file packages/wiki/src/linter/contradiction-surface.test.ts
 * @description S4 of `odd/tasks/contradiction-surface-cleanup.md`: a contradiction finding cannot be
 * minted from a WIKI origin.
 *
 * ## Why this file exists
 *
 * The human's rule is that a contradiction is `HIGH`, that only the KG may report `HIGH`, and
 * therefore that contradictions are DISABLED for the wiki and ENABLED for the KG. The wiki still
 * carries the channel a KG-origin contradiction would arrive on — the `contradiction` field on
 * `LintResult`, its `cck:` adapter in `./contradiction-key.ts`, and the guard in
 * `../dimensions/review-hold.ts` — and it is DECLARED rather than deleted, because deleting it would
 * foreclose the enabled-for-KG path and remove the only proof a KG-origin finding resolves on a
 * `cck:` key. A declaration nobody can test is a comment, so this file is the test: it fails if a
 * wiki rule ever sets that field or mints a `cck:`-keyed finding.
 *
 * ## Why it drives the PUBLIC entry point, and not a rule module
 *
 * `lint` is what `lint_wiki` calls (`../mcp/wiki-read-tools.ts`) and what the report-only half of the
 * product sees. A pin written against a rule module would pass while the assembled report still
 * carried a contradiction, because the defect this file exists for is a finding LEAVING the linter,
 * not a rule returning one. So the fixture is linted, stamped and resolved exactly the way the
 * resolution machinery does it: `stampLintFindingIds` gives each finding its `wf:` id, and
 * `resolutionKeyOf` is the function that decides which key the human's decision is recorded under.
 *
 * ## Why every case states its POPULATION
 *
 * "No result carries a contradiction" over an empty report is not a measurement. Each case therefore
 * asserts that its run produced findings, and that the closest thing the wiki has to a contradiction
 * producer — `contradicted-page`, the rule that reads a page's own `contradictedBy` frontmatter — is
 * among them. Without that, the exclusion would hold by covering nothing.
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

describe("a contradiction finding cannot be minted from a wiki origin (S4)", () => {
  it("leaves the contradiction field unset on every finding of a populated report", async () => {
    const stamped = await lintFixture();
    const rules = stamped.map((finding) => finding.rule);

    // The population, stated before the absence: an empty report would satisfy the assertion below
    // while proving nothing, and the rule closest to a contradiction producer must have run.
    expect(stamped.length, "the fixture must produce findings").toBeGreaterThan(0);
    expect(rules, `the fixture must reach ${CONTRADICTED_PAGE_RULE}`).toContain(
      CONTRADICTED_PAGE_RULE,
    );

    const carrying = stamped.filter((finding) => finding.contradiction !== undefined);
    expect(
      carrying.map((finding) => `${finding.rule} in ${finding.file}`),
      "no wiki rule may set `contradiction`: the wiki has no contradiction surface",
    ).toEqual([]);
    for (const finding of stamped) expect(finding.contradiction).toBeUndefined();
  });

  it("resolves every wiki-origin finding on its wf: id, never on a cck: key", async () => {
    const stamped = await lintFixture();
    expect(stamped.length, "the fixture must produce findings").toBeGreaterThan(0);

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

/**
 * The other half of the same declaration: the branch S2 KEPT still works.
 *
 * The cases above prove the wiki cannot MINT a contradiction. None of them proves the `cck:` branch
 * in `resolutionKeyOf` still RESOLVES one, so deleting that branch later would leave all of them
 * green while removing the only path a KG-origin finding will ever travel. Without this block,
 * "kept, not deleted" would be a claim no test could contradict.
 */
describe("the kept contradiction branch still resolves a finding (S2)", () => {
  it("resolves a finding that DOES carry a contradiction on its cck: key, not its wf: id", async () => {
    const stamped = await lintFixture();
    const first = stamped[0] as IdentifiedLintResult | undefined;
    expect(first, "the fixture must yield at least one finding").toBeDefined();

    // The SAME finding the cases above proved carried no contradiction, now carrying the one a
    // KG origin would attach: everything else about it is unchanged, so only this field can move
    // the key. That is what makes the case discriminating rather than merely green.
    const carried: IdentifiedLintResult = {
      ...(first as IdentifiedLintResult),
      contradiction: {
        sides: [
          { identity: "alpha", evidence: ["src:1"] },
          { identity: "beta", evidence: ["src:2"] },
        ],
      },
    };

    const resolved = resolutionKeyOf(STACK_ID, carried);
    expect(resolved.startsWith(CONTRADICTION_KEY_PREFIX), "the kept branch must survive").toBe(true);
    expect(resolved, "a carried contradiction must not resolve on the plain wf: id").not.toBe(
      carried.id,
    );
  });
});
