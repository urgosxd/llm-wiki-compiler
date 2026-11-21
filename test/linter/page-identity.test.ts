/**
 * @file test/linter/page-identity.test.ts
 * @description Page identity for the maintenance axes (S3, S7 of
 * `odd/tasks/wiki-maintenance-checks.md`, T1): one derivation of a page's slug, title
 * and aliases from what the linter already holds, and ONE normalizer that C2 and C3
 * will share.
 *
 * WHY THE DERIVATION IS PINNED HERE AND NOT PER AXIS. C2 matches names and C3 compares
 * titles. If each axis derived "the page's names" for itself, the two could disagree
 * about what a page is called while both claiming to report on the same corpus — the
 * two-truths defect these axes exist to remove. So the derivation lives in one place
 * and this suite pins it, including its fallbacks: a page whose frontmatter says
 * nothing still has an identity, and it comes from the path, never from a guess.
 *
 * WHY THE NORMALIZER IS PINNED TWICE. Its convergences (case, surrounding and internal
 * whitespace) are what make exact matching possible at all, and its NON-convergences
 * (accents, punctuation) are a deliberate restraint: stripping them would widen every
 * comparison silently and turn a matcher into a fuzzy one nobody declared. The last case
 * below exists to make that restraint a test rather than a comment.
 */
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  derivePageIdentity,
  normalizeForMatching,
} from "../../packages/wiki/src/linter/page-identity.js";

/** A page markdown string: optional frontmatter lines, then a body. */
function page(frontmatter: readonly string[], body = "Body text.\n"): string {
  if (frontmatter.length === 0) return body;
  return `---\n${frontmatter.join("\n")}\n---\n\n${body}`;
}

/** The path one page is reported under inside `wiki/concepts`. */
function conceptPath(basename: string): string {
  return path.join("wiki", "concepts", `${basename}.md`);
}

describe("derivePageIdentity: title and slug", () => {
  it("takes the title from frontmatter when it carries one", () => {
    const identity = derivePageIdentity(
      conceptPath("transformers"),
      page(["title: Transformer Architecture", "slug: transformers"]),
    );
    expect(identity.title).toBe("Transformer Architecture");
  });

  it("falls back to the slug for the title when frontmatter has no title", () => {
    const identity = derivePageIdentity(
      conceptPath("transformers"),
      page(["slug: attention-is-all-you-need"]),
    );
    expect(identity.title).toBe("attention-is-all-you-need");
  });

  it("takes the slug from frontmatter meta.slug", () => {
    const identity = derivePageIdentity(
      conceptPath("some-file-name"),
      page(["title: Attention", "slug: attention-mechanism"]),
    );
    expect(identity.slug).toBe("attention-mechanism");
  });

  it("falls back to the file basename without extension for the slug", () => {
    const identity = derivePageIdentity(
      conceptPath("attention-mechanism"),
      page(["title: Attention"]),
    );
    expect(identity.slug).toBe("attention-mechanism");
  });
});

describe("derivePageIdentity: aliases and fallbacks", () => {
  it("reads aliases as the array of strings frontmatter carries", () => {
    const identity = derivePageIdentity(
      conceptPath("self-attention"),
      page(["title: Self attention", "aliases:", "  - self attention", "  - scaled dot product"]),
    );
    expect(identity.aliases).toEqual(["self attention", "scaled dot product"]);
  });

  it("filters non-string and empty entries out of aliases", () => {
    const identity = derivePageIdentity(
      conceptPath("self-attention"),
      page([
        "title: Self attention",
        "aliases:",
        '  - "kept"',
        "  - 42",
        '  - ""',
        "  - null",
        '  - "also kept"',
      ]),
    );
    expect(identity.aliases).toEqual(["kept", "also kept"]);
  });

  it("gives a page with no aliases an empty alias list", () => {
    const identity = derivePageIdentity(
      conceptPath("self-attention"),
      page(["title: Self attention"]),
    );
    expect(identity.aliases).toEqual([]);
  });

  it("derives identity for a page with no frontmatter at all", () => {
    const identity = derivePageIdentity(
      conceptPath("plain-page"),
      page([], "# Plain page\n\nNo frontmatter here.\n"),
    );
    expect(identity).toEqual({ slug: "plain-page", title: "plain-page", aliases: [] });
  });
});

describe("normalizeForMatching", () => {
  it("lowercases and collapses whitespace runs to one space", () => {
    expect(normalizeForMatching("  Attention   Is\tAll \n You Need  ")).toBe(
      "attention is all you need",
    );
  });

  it("leaves accents and punctuation untouched", () => {
    expect(normalizeForMatching("Café — Zürich,  naïve?")).toBe("café — zürich, naïve?");
  });
});
