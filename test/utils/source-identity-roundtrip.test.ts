/**
 * @file test/utils/source-identity-roundtrip.test.ts
 * @description Pin the `source` frontmatter round-trip end to end through
 * PRODUCTION code — the real serializer, the real writer and the real parser —
 * so a serializer change that alters a source identifier cannot pass unnoticed.
 *
 * ## Why this pin exists
 *
 * `saveSource` does not key on the title; it keys on the source identity. It
 * looks for an existing file with `findFileBySourceIdentity`
 * (`packages/wiki/src/utils/source-writer.ts:95`), which parses each on-disk
 * source's frontmatter and compares `meta.source === source` at `:110`. If that
 * comparison is ever false, `findFileBySourceIdentity` returns `null` and
 * `saveSource` falls through to `resolveCollisionFreeFilename` (`:206`, defined
 * at `:51-55`, naming the file `slug-sha256(source)[:8].md`) and writes it with
 * `flag: "wx"` (`:214`). The result is not an error: **a second file appears
 * silently instead of the existing one being updated.** Re-ingesting the same
 * source would then fork a duplicate rather than update in place.
 *
 * That branch is unreachable for the values below at this revision, and this
 * file is what keeps it that way: it asserts the identity read back from disk is
 * byte-for-byte the value that was written, and that a second save with
 * identical arguments reports `"unchanged"` — a status only reachable when the
 * `:110` comparison actually ran and was true.
 *
 * `test/utils/source-identity.test.ts` does NOT cover this: it hand-writes its
 * frontmatter (the `doc()` helper at `:8`, the literal at `:9`), so it never
 * exercises the serializer at all. A hand-built string proves what the writer
 * does with a frontmatter block nobody produced.
 *
 * ## The route taken (and why)
 *
 * The document is built with the PRODUCTION `buildDocument`
 * (`packages/wiki/src/services/ingest/document.ts:76`), which puts `source`
 * into `meta` (`:84`), calls `buildFrontmatter(meta)` (`:94`) — whose
 * `yaml.dump(fields, { lineWidth: -1, quotingType: '"' })` lives at
 * `packages/wiki/src/utils/markdown.ts:96` — and composes the whole document
 * string (`:96`). `buildDocument` only READS its `TruncateResult` argument, so a
 * plain object literal is constructible without running `enforceCharLimit` or
 * `enforceMinContent`; that is why this route was chosen over calling
 * `buildFrontmatter` directly and composing the body by hand. The composed
 * string goes to `saveSource`, the file is re-read from disk, and the
 * frontmatter is parsed back with the PRODUCTION `parseFrontmatter`
 * (`markdown.ts:101` → `parseFrontmatterStatus` `:117-142`, `yaml.load` at
 * `:131`).
 *
 * `ingestedAt` is never asserted: it is volatile by design and excluded from the
 * `stableContent` comparison (`source-writer.ts:121-129`).
 *
 * ## Test-first reality and the sensitivity obligation
 *
 * This is a NEW pin on behaviour believed correct, and production may not be
 * mutated (even transiently) to manufacture a red run, so there is no RED to
 * observe here and none is claimed. The obligation that replaces it is
 * sensitivity: which SINGLE serializer change would make a case fail. Measured
 * against js-yaml 4 at this revision, per case:
 *
 * - Removing `lineWidth: -1` (default width 80) does NOT break any case in this
 *   table. Long values are then emitted as folded block scalars (`source: >-\n
 *    …`) and un-fold back to the identical string, because a single-break fold
 *   restores one space and these values have no ambiguous whitespace runs.
 *   Folding does cost the space of a long value that ENDS in a space, but only
 *   when `source` is the LAST dumped key: the trailing space then lands before
 *   the final newline and `buildFrontmatter`'s `.trimEnd()` strips it (measured
 *   142 → 141 characters). That object shape is not one this route produces.
 *   `buildDocument` builds `{title, source, ingestedAt}`, so `source` is never
 *   the last key, `.trimEnd()` never reaches the value, and the same
 *   142-character value round-trips identically (measured 142 → 142, with
 *   folding on or off). The 142-character trailing-space case in the table is
 *   what pins that ordering.
 * - Removing `quotingType: '"'` (falling back to js-yaml's `'` preference) is
 *   lossless for every case: js-yaml only escapes what the chosen quote style
 *   requires, and both styles reload identically. No case here fails from it.
 * - Mutating the value is the one class that breaks a case, and each mutator
 *   lands on its own cases: `source.trim()` breaks cases 3 and 4 (trailing
 *   space, and `#` plus query plus trailing space); `source.toLowerCase()`
 *   breaks case 8 (`%C3%B1` → `%c3%b1`); `decodeURIComponent()` breaks cases 7
 *   (`%20` → a space) and 8 (`%C3%B1` → `ñ`).
 *
 * The teeth of this pin are therefore exactly two things: the byte-for-byte
 * equality of the value read back from disk, and the fork detectors a false
 * comparison at `source-writer.ts:110` would trip — `writeStatus ===
 * "unchanged"` on the second save, the same `path` returned, and `readdir` on
 * `sources/` still `toEqual(["round-trip-source.md"])`. They are NOT the
 * serializer's options: measured across 5 option variants (folding on and off,
 * quote style default and `"`, plus two trim-the-dumped-string variants) × the
 * 11 values then in the table, all 55 cells round-trip byte-identically, so no
 * case here would fail if `lineWidth: -1` or `quotingType: '"'` were removed.
 * Nothing below pins the option set; what it pins is that a VALUE-mutating
 * change fails loudly instead of forking a second file.
 *
 * @see packages/wiki/src/utils/source-writer.ts
 * @see packages/wiki/src/utils/markdown.ts
 * @see packages/wiki/src/services/ingest/document.ts
 */

import { describe, expect, it } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { useManagedTempRoots } from "../fixtures/temp-root.js";
import { buildDocument } from "../../packages/wiki/src/services/ingest/document.js";
import { parseFrontmatter } from "../../packages/wiki/src/utils/markdown.js";
import { saveSource } from "../../packages/wiki/src/utils/source-writer.js";

/** Title shared by every case; its slug determines the expected filename. */
const TITLE = "Round Trip Source";

/** Filename the first write must produce: `slugify(TITLE)` + `.md`. */
const EXPECTED_NAME = "round-trip-source.md";

/** Body shared by every case, so `source` is the only varying field. */
const BODY = "Body text for the round-trip pin.";

/** Prefix of the generated long case. */
const LONG_BASE = "https://example.test/";

/** Exactly 140 characters: LONG_BASE padded with `a` to the boundary length. */
const LONG_SOURCE = LONG_BASE + "a".repeat(140 - LONG_BASE.length);

/** Exactly 142 characters ending in a space: the folding boundary, spaced. */
const LONG_TRAILING_SPACE = LONG_BASE + "a".repeat(142 - LONG_BASE.length - 1) + " ";

/** One source identity to push through serialize → write → read → parse. */
interface RoundTripCase {
  /** Short name used as the test title; kept free of `%` and shell metacharacters. */
  label: string;
  /** The exact source identity written to frontmatter and compared back. */
  source: string;
}

/**
 * The five core identities plus the boundary values an earlier probe already
 * exercised, so those measurements live in the suite instead of in a transcript.
 */
const CASES: RoundTripCase[] = [
  { label: "fragment-only value keeps its hash", source: "https://h/a.md#x" },
  { label: "query-only value keeps its ampersands", source: "https://h/a.md?a=1&b=2" },
  { label: "value with a trailing space keeps it", source: "https://h/a.md " },
  { label: "fragment plus query plus trailing space", source: "https://h/a.md?a=1&b=2#x " },
  { label: "plain URL is untouched", source: "https://h/a.md" },
  { label: "140-character URL survives the boundary", source: LONG_SOURCE },
  { label: "percent-encoded space survives", source: "https://h/a%20b.md" },
  { label: "percent-encoded non-ASCII survives", source: "https://h/a%C3%B1.md" },
  { label: "plus-encoded query survives", source: "https://h/a.md?q=a+b" },
  { label: "embedded double quotes survive", source: 'https://h/a.md?"x"' },
  { label: "embedded tab survives", source: "https://h/a\tb.md" },
  {
    label: "142-character trailing space survives (source is not the last key)",
    source: LONG_TRAILING_SPACE,
  },
];

/** Throwaway project roots, removed after every case by the shared composable. */
const { tempRoot } = useManagedTempRoots();

/**
 * Drive one source identity through the production pipeline.
 *
 * Builds the document with the production serializer, writes it with
 * `saveSource`, re-reads it from disk, parses the frontmatter with the
 * production parser, then saves the SAME arguments a second time so the
 * identity comparison must run against the file already on disk.
 *
 * @param source - Source identity to round-trip.
 * @returns Both write results, the value parsed back from disk, and the
 *          `sources/` listing after the second write.
 */
async function roundTrip(source: string) {
  const root = await tempRoot("src-id-rt");
  // `buildDocument` only reads `result`, so a plain literal stands in for a real
  // TruncateResult without invoking the truncator or its warnings.
  const document = buildDocument(TITLE, source, {
    content: BODY,
    truncated: false,
    originalChars: BODY.length,
  });
  const first = await saveSource(root, TITLE, document, source);
  const writtenSource = parseFrontmatter(await readFile(first.path, "utf-8")).meta.source;
  const second = await saveSource(root, TITLE, document, source);
  const files = (await readdir(path.join(root, "sources"))).filter((name) => name.endsWith(".md"));
  return { first, second, writtenSource, files };
}

describe("source frontmatter round-trips through the production serializer", () => {
  it.each(CASES)("$label", async ({ source }) => {
    const { first, second, writtenSource, files } = await roundTrip(source);

    expect(first.writeStatus).toBe("created");
    expect(path.basename(first.path)).toBe(EXPECTED_NAME);

    // Byte-for-byte: never trimmed, normalised or lowercased.
    expect(writtenSource).toBe(source);

    // "unchanged" is only reachable when findFileBySourceIdentity matched at
    // source-writer.ts:110 — a failed comparison forks instead.
    expect(second.writeStatus).toBe("unchanged");
    expect(second.path).toBe(first.path);

    // The silent fork: a `<slug>-<sha256(source)[:8]>.md` sibling would appear.
    expect(files).toEqual([EXPECTED_NAME]);
  });

  it("the long-value case really is 140 characters", () => {
    expect(LONG_SOURCE).toHaveLength(140);
    expect(CASES.some((entry) => entry.source === LONG_SOURCE)).toBe(true);
  });
});
