/**
 * @file A reference into the removed category is `broken` — visible, counted, and never a throw.
 *
 * The wiki declares one page category, `concepts` (`odd/tasks/wiki-concepts-only.md`, S2),
 * and the `queries` rows were DELETED on the human's ruling (S3). What S4 refuses is
 * silence: a body that names `queries/x` must reach the report as one `broken` citation,
 * inside the count, not dropped and not thrown. The tree this file drives is the one
 * product code reads:
 *
 *   - recognition: `recognizedWikilinkTargets` (`wiki/wikilink-tokens.ts`), reached through
 *     {@link classifyAnswerCitations} — `queries/x` is syntactically a qualified id
 *     (`utils/page-id.ts:63` is syntactic-only), so the target survives normalization
 *     verbatim instead of being folded into the unusable `queriesx`;
 *   - resolution: `resolveBareSlug` (`viewer/collect.ts:81`), whose namespace guard
 *     (`:98`) answers `null` for every namespace but `concepts` and whose bare and alias
 *     legs search `concepts` only (`:110`, `:115`);
 *   - collection: `collectAnswerCitationIndex` (`answer-index.ts`), which walks
 *     `CONCEPTS_DIR` and nothing else.
 *
 * R11 — NO PHANTOM RETAINED TARGETS. A retained entry naming `queries/<slug>` can still exist
 * at the TYPE layer (`answer-types.ts:9-26`) because a persisted answer manifest written before
 * the category was removed mints that identity, and that manifest must keep parsing. So the
 * index CAN hold an id with no page behind it, and resolution must be grounded in pages that
 * exist NOW. The grounding is the resolver's guard above — one shared decision, not a second
 * filter in the collector — and this file proves it on all three legs a citation can take
 * (qualified, bare, alias). R16 removes the other source of such an id: publication projects
 * nothing any more, so no id is minted beside a write that cannot happen.
 *
 * The count is asserted EXPLICITLY in every case below. A report that silently dropped the
 * target would satisfy `toEqual({ citations: [] })` and a length-blind match; asserting the
 * length, the exact entry, and the printed diagnostic is what makes a drop a failure.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AnswerCitationIndexUnreadableError, collectAnswerCitationIndex } from "./answer-index.js";
import { classifyAnswerCitations, reportAnswerCitations } from "./answer-report.js";
import { CitationPublicationError, validateCitationPublication } from "./answer-publication.js";
import type { AnswerCitationReport, RetainedCitationTarget } from "./answer-types.js";
import { printAnswerCitationReport } from "../commands/query-citation-report.js";
import { resolveBareSlug } from "../viewer/collect.js";
import * as output from "../utils/output.js";

const created: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (created.length > 0) await fs.rm(created.pop() as string, { recursive: true, force: true });
});

/** A fresh temp project root, holding no `wiki/` content of its own. */
async function makeRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "answer-citation-removed-")));
  created.push(root);
  return root;
}

/**
 * Write one real page file under `wiki/<directory>/`.
 *
 * `directory` is a plain string because one case writes into the REMOVED directory on
 * purpose: a leftover `wiki/queries/*.md` from before the migration must stay a file the
 * collector no longer reads.
 */
async function writePage(root: string, directory: string, stem: string): Promise<void> {
  const file = path.join(root, "wiki", directory, `${stem}.md`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `---\ntitle: "${stem}"\n---\n\nThe body of ${stem}.\n`);
}

/**
 * Assert the report holds EXACTLY ONE citation and that it is `broken` for `target`.
 *
 * The length is asserted on its own line, on purpose: a report that dropped the target
 * would deep-equal a list it never contained, so the count is what makes a drop fail.
 *
 * @param report - Report produced by the production chain.
 * @param target - The normalized target the body named.
 */
function expectOneBrokenCitation(report: AnswerCitationReport, target: string): void {
  expect(report.citations).toHaveLength(1);
  expect(report.citations[0]).toEqual({ target, status: "broken" });
  expect(report).toEqual({ version: 1, citations: [{ target, status: "broken" }] });
}

describe("R10 — a reference into the removed category is one counted broken citation", () => {
  it("reports exactly one broken citation for [[queries/gone]] and does not throw", async () => {
    const root = await makeRoot();
    await writePage(root, "concepts", "alpha");

    expectOneBrokenCitation(await reportAnswerCitations(root, "Grounded in [[queries/gone]]."), "queries/gone");
  });

  it("reports it broken even when a file still sits in the removed directory", async () => {
    const root = await makeRoot();
    await writePage(root, "concepts", "alpha");
    // Left over from before the migration, and not a page any more: the collector reads
    // `concepts` and nothing else, so this file backs no retained target.
    await writePage(root, "queries", "gone");

    expect((await collectAnswerCitationIndex(root)).retained.map((entry) => entry.id)).toEqual(["concepts/alpha"]);
    expectOneBrokenCitation(await reportAnswerCitations(root, "Grounded in [[queries/gone]]."), "queries/gone");
  });

  it("keeps it in the printed diagnostic, not only in the report array", async () => {
    const root = await makeRoot();
    const status = vi.spyOn(output, "status").mockImplementation(() => {});

    printAnswerCitationReport(await reportAnswerCitations(root, "Grounded in [[queries/gone]]."));

    expect(status.mock.calls.map(([level, message]) => `${level} ${message}`)).toEqual([
      "i Answer citations: 0 resolved, 0 pending, 1 broken",
      "· broken: queries/gone",
    ]);
  });
});

describe("R11 — a retained entry naming the removed directory resolves to no page", () => {
  /**
   * The phantom: an identity a persisted manifest or a projected publication minted for a
   * page that no longer exists, beside a page that does. `queries/gone` is exactly what
   * `answer-publication.ts` projects, so it is the identity a real report can hold.
   */
  const phantom: RetainedCitationTarget[] = [
    { id: "queries/gone", pageDirectory: "queries", slug: "gone", aliases: ["Ghost Alias"] },
    { id: "concepts/real", pageDirectory: "concepts", slug: "real" },
  ];

  it("resolves no leg of the phantom, and counts each leg as broken", () => {
    // The grounding decision, read straight from the production resolver: a qualified id
    // in any namespace but `concepts` is refused (`viewer/collect.ts:98`), and the bare
    // slug (:110) and alias (:115) legs search `concepts` only.
    expect(resolveBareSlug("queries/gone", phantom)).toBeNull();
    expect(resolveBareSlug("gone", phantom)).toBeNull();
    expect(resolveBareSlug("ghost-alias", phantom)).toBeNull();
    // Control: the SAME index still answers for the page that does exist.
    expect(resolveBareSlug("real", phantom)).toBe("concepts/real");

    const report = classifyAnswerCitations(
      "[[queries/gone]] [[gone]] [[Ghost Alias]] [[real]]", { retained: phantom, pending: [] },
    );

    expect(report.citations).toHaveLength(4);
    expect(report.citations).toEqual([
      { target: "queries/gone", status: "broken" },
      { target: "gone", status: "broken" },
      { target: "ghost-alias", status: "broken" },
      { target: "real", status: "resolved", pageId: "concepts/real" },
    ]);
  });

  it("mints no queries/<slug> identity for the document it validates", async () => {
    const root = await makeRoot();
    await writePage(root, "concepts", "alpha");
    const document = `---\ntitle: An answer\n---\n\nGrounded in [[queries/saved]] and [[alpha]].\n`;

    // R16: the projection that minted `queries/<slug>` for the page publication was about to
    // write is DELETED with the destination. The index the body is judged against is the pages
    // that exist, before and after — so the old identity the projection used to add is not
    // there to resolve anything, and `queries/saved` stays one counted `broken` citation.
    const retainedIds = async (): Promise<string[]> =>
      (await collectAnswerCitationIndex(root)).retained.map((entry) => entry.id);
    expect(await retainedIds()).toEqual(["concepts/alpha"]);

    const failure: unknown = await validateCitationPublication(root, document, "direct")
      .then(() => null, (error: unknown) => error);

    expect(failure).toBeInstanceOf(CitationPublicationError);
    expect(failure).toMatchObject({ code: "broken", targets: ["queries/saved"] });
    expect(await retainedIds()).toEqual(["concepts/alpha"]);
  });
});

describe("an empty index and an empty Stack stay different answers", () => {
  it("reports a counted broken citation for a readable root that holds no pages", async () => {
    const root = await makeRoot();

    // The empty index: read successfully, found nothing to retain.
    expect(await collectAnswerCitationIndex(root)).toEqual({ retained: [], pending: [] });
    // And that emptiness is NOT "nothing to report": the reference is still a citation.
    expectOneBrokenCitation(await reportAnswerCitations(root, "Grounded in [[queries/gone]]."), "queries/gone");
  });

  it("still throws for a root it cannot read instead of returning the empty index", async () => {
    const root = await makeRoot();
    const absent = path.join(root, "no-such-stack");

    await expect(collectAnswerCitationIndex(absent)).rejects.toBeInstanceOf(AnswerCitationIndexUnreadableError);
    await expect(reportAnswerCitations(absent, "Grounded in [[queries/gone]]."))
      .rejects.toBeInstanceOf(AnswerCitationIndexUnreadableError);
  });
});
