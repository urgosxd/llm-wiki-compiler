/**
 * @file packages/wiki/src/services/ingest/classify-document.test.ts
 * @description T2 (S1, S3, S4): what the wiki dimension's threat classifier reports for one document.
 *
 * ## Why the assertions are threats and a verdict, not a rule count
 *
 * The classifier is the value the ingest seam will default as `classifyThreats`, so the question
 * worth pinning is not "did a function run" but what the rest of the pipeline OBSERVES: a finding's
 * rule, its severity, the file it names, the threat `threatOf` fills, and the decision `lintVerdict`
 * reaches from that threat set. Every assertion therefore goes through those three public doors and
 * never through the module's internals, which leaves the classifier free to compose a different
 * producer later without weakening the pin.
 *
 * ## Why the fixture is `^[source.md:abc]`
 *
 * It is derived from the predicate that actually rejects it, not from imagination:
 * `isMalformedCitationEntry` (`utils/markdown.ts`) returns true when an entry carries `:` or `#`
 * yet `parseCitationLineRanges` answers `null`. `abc` cannot satisfy the digits the span grammar
 * demands, so the entry is malformed by the rule's own definition, and `splitCitationMarker` splits
 * no comma here, so one marker yields exactly one finding.
 *
 * ## What this file deliberately does NOT assert
 *
 * There is no test that a `HIGH` blocks, because no wiki rule produces one (S4) and this unit does
 * not invent one to make a green test. The absence is pinned instead: across every fixture the
 * declared `threat` stays `undefined`, `threatOf` answers exactly that absence, and the resulting set
 * — every finding UNTIERED, since `odd/tasks/untiered-findings.md` S1 removed the fabricated `LOW` —
 * is pinned to PROCEED (S3) rather than merely "not blocked".
 */
import { describe, expect, it } from "vitest";
import { lintVerdict, threatOf } from "@repo/foundation";
import type { DimensionInput } from "../../dimensions/types.js";
import { classifyDocumentThreats } from "./classify-document.js";

/** The one rule id a wiki document can earn today; the producer's own constant is not exported. */
const MALFORMED_RULE = "malformed-claim-citation";

/** Build the input the seam hands a classifier, with frontmatter so `document` is the full page. */
function inputOf(body: string, source = "https://example.test/source.md"): DimensionInput {
  return {
    source,
    title: "A Page",
    document: `---\ntitle: A Page\n---\n${body}`,
    body,
  };
}

/** A page whose claim marker names a span the citation grammar cannot parse (`:abc`). */
const MALFORMED = inputOf("Prose. ^[source.md:abc]\n");

/** A page whose only marker is the paragraph form the grammar accepts, so nothing is reported. */
const CLEAN = inputOf("Prose. ^[source.md]\n");

/** Every document this file reasons about, so the S4 sweep cannot miss a fixture. */
const FIXTURES: readonly DimensionInput[] = [MALFORMED, CLEAN];

describe("classifyDocumentThreats", () => {
  it("reports one UNTIERED malformed-claim-citation finding naming the source", () => {
    const findings = classifyDocumentThreats(MALFORMED);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.rule).toBe(MALFORMED_RULE);
    expect(findings[0]?.severity).toBe("error");
    expect(findings[0]?.file).toBe(MALFORMED.source);
    // No tier is ASSIGNED by this producer, and nothing fills one in: the finding is `error` by
    // severity and carries no threat class at all (`odd/tasks/untiered-findings.md` S1, S4).
    expect(threatOf(findings[0]!)).toBeUndefined();
  });

  it("reports nothing for a clean document", () => {
    expect(classifyDocumentThreats(CLEAN)).toEqual([]);
  });

  it("never declares a threat and never reaches HIGH", () => {
    for (const fixture of FIXTURES) {
      for (const finding of classifyDocumentThreats(fixture)) {
        expect(finding.threat).toBeUndefined();
        expect(threatOf(finding)).not.toBe("HIGH");
      }
    }
  });

  it("lets the finding set proceed", () => {
    expect(lintVerdict(classifyDocumentThreats(MALFORMED)).decision).toBe("proceed");
  });

  it("never reaches the blocking tier on any fixture", () => {
    const seen = FIXTURES.flatMap((fixture) => classifyDocumentThreats(fixture));

    expect(seen.length, "an empty sweep would prove nothing").toBeGreaterThan(0);
    for (const finding of seen) {
      expect(threatOf(finding), `${finding.rule} must not reach HIGH`).not.toBe("HIGH");
    }
  });
});
