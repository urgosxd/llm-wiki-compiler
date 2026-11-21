/**
 * @file test/linter/link-resolution.test.ts
 * @description S7 of `odd/tasks/wiki-maintenance-checks.md`, pinned directly: the ONE answer
 * to "which page does this wikilink name?", as `link-resolution.ts` gives it, so the shared
 * resolution is a tested contract rather than a convention three checks happen to follow.
 *
 * WHY IT IS PINNED HERE AND NOT ONLY THROUGH THE RULES. C1 and A4 call these functions, and
 * a case inside either suite would fail if they changed — but only for the inputs THAT
 * fixture happens to carry. S7's whole point is that one resolution serves every reader, so
 * its edges are pinned where they are decided: the display half, the order of the two
 * normalization steps, the blank capture, the two sides' different normalizers, and the
 * order of the page set. A rule suite asserts a finding; this suite asserts the resolution
 * the finding was computed from.
 *
 * WHY THE ASYMMETRY IS A TEST AND NOT A DISCLAIMER. `pageSlug` lowercases a file stem and
 * `linkTargetSlug` slugifies a link target, so a page file named "Spaced Name.md" is keyed
 * "spaced name" while a link to `[[Spaced Name]]` resolves to "spaced-name" and finds
 * nothing. That is PRE-EXISTING behavior, not something this feature introduced, and a
 * comment about it can drift while a test cannot: the case below states the behavior as it
 * is today, so changing it is a visible decision instead of an accident.
 */
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  linkTargetSlug,
  pageSlug,
  pageSlugSet,
} from "../../packages/wiki/src/linter/link-resolution.js";

/** A page path as the lint run reports it, inside `wiki/concepts`. */
function conceptPath(basename: string): string {
  return path.join("wiki", "concepts", `${basename}.md`);
}

describe("linkTargetSlug: which target the capture names", () => {
  it("cuts the display half at the FIRST pipe", () => {
    expect(linkTargetSlug("concepto|texto")).toBe("concepto");
    // Two pipes: the first one ends the target, so the display half keeps the second.
    expect(linkTargetSlug("concepto|texto|más texto")).toBe("concepto");
    // Whitespace around the target is not part of the slug.
    expect(linkTargetSlug(" spaced  name |Display")).toBe("spaced-name");
  });

  it("splits before slugifying, so the pipe never reaches the slug", () => {
    // Slugifying the capture FIRST would delete the pipe and glue the halves into one
    // token. That glued string is what this resolution must never produce.
    expect(linkTargetSlug("concepto|texto")).toBe("concepto");
    expect(linkTargetSlug("concepto|texto")).not.toBe("conceptotexto");
    expect(linkTargetSlug("concepto|texto")).not.toContain("texto");
  });

  it("slugifies a blank capture to the empty string", () => {
    expect(linkTargetSlug("")).toBe("");
    expect(linkTargetSlug("   ")).toBe("");
    // A capture that is display only: the target half is blank, so the slug is blank.
    expect(linkTargetSlug("|Just the display")).toBe("");
  });
});

describe("pageSlug: which page the key names", () => {
  it("keys a page by its lowercased file stem, which a slugified target cannot match", () => {
    expect(pageSlug(conceptPath("Spaced Name"))).toBe("spaced name");
    // The target side applies a different normalizer to the same words.
    expect(linkTargetSlug("Spaced Name")).toBe("spaced-name");
    // So the pair does not meet, and the page set agrees with the keys it was built from.
    const slugs = pageSlugSet([{ filePath: conceptPath("Spaced Name") }]);
    expect(slugs.has(linkTargetSlug("Spaced Name"))).toBe(false);
  });

  it("keeps the input order of the page set", () => {
    const slugs = pageSlugSet([
      { filePath: conceptPath("Zulu") },
      { filePath: path.join("wiki", "queries", "Alpha") },
      { filePath: conceptPath("Mid") },
    ]);

    expect([...slugs]).toEqual(["zulu", "alpha", "mid"]);
    expect(slugs.size).toBe(3);
  });
});
