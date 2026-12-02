/**
 * @file test/fixtures/settled-record/settled-lists.ts
 * @description The ONE loader for the two lists `settled-record.meta.json` publishes, so every pin
 * that reads them across both lists reads them the same way, and a list that failed to load fails in
 * one place instead of passing as an agreeing one inside three separate prologues.
 *
 * ## Why the guards live here and not at each call site
 *
 * A pin that reads "both lists" states two things beyond its own expectation: the artifact publishes
 * the expected PAIR of lists, and each of them carries at least one entry. Repeated per call site,
 * that prologue was duplicated verbatim; kept here, it runs once per read and no pin can quietly read
 * one list and call it a pair. The failure text names the list, so an unread family still fails
 * loudly — it just fails in the loader instead of in whichever pin happened to notice.
 *
 * ## Why this is a plain module and not a shared `.test.ts`
 *
 * A test file imported by another test file re-registers the importing file's `describe`s, so the
 * counts stop meaning what they say. This carries no cases of its own: it only loads and guards.
 */
import { readFile } from "node:fs/promises";
import { expect } from "vitest";

/** The two lists the settled-record meta publishes; a panel reads both. */
export const SETTLED_LISTS = ["listA", "listB"] as const;

/** The name one published list is published under. */
export type SettledListName = (typeof SETTLED_LISTS)[number];

/** Where the settled-record meta lives, resolved from this module rather than a working directory. */
const SETTLED_META = new URL("./settled-record.meta.json", import.meta.url);

/** The artifact's name, as a failure message must spell it. */
const SETTLED_META_FILE = "settled-record.meta.json";

/** One fixture entry as a reader of the raw artifact sees it: keys and values, nothing typed. */
export type SettledEntry = Record<string, unknown>;

/** One published list of the settled-record meta, with the name it is published under. */
export interface SettledList<Entry = SettledEntry> {
  readonly list: SettledListName;
  readonly entries: readonly Entry[];
}

/**
 * The settled-record meta's two published lists, parsed from the committed file.
 *
 * Read as text and `JSON.parse`d, like the contract test does: a pin must be able to see a missing
 * member or an unread list, so it cannot go through the declaration table that generates the file.
 *
 * Both guards of the prologue live here. FIRST the artifact must publish both named lists — the pair
 * is the fact, and a pin reading one of them would state half of it. THEN neither list may be empty,
 * because an unread list would satisfy every per-entry assertion below it without proving anything.
 *
 * @returns Each published list with its entries, typed as the caller reads them.
 */
export async function loadSettledLists<Entry = SettledEntry>(): Promise<readonly SettledList<Entry>[]> {
  const meta = JSON.parse(await readFile(SETTLED_META, "utf8")) as Record<string, unknown>;
  const unpublished = SETTLED_LISTS.filter((list) => !Array.isArray(meta[list]));
  expect(
    unpublished,
    `${SETTLED_META_FILE} must publish ${SETTLED_LISTS.join(" and ")}; these are missing`,
  ).toStrictEqual([]);
  const families: readonly SettledList<Entry>[] = SETTLED_LISTS.map((list) => ({
    list,
    entries: meta[list] as readonly Entry[],
  }));
  for (const family of families) {
    // NON-VACUOUS per list: a list that failed to load must not pass as an agreeing one.
    expect(family.entries.length, `no entry was examined in ${family.list}`).toBeGreaterThan(0);
  }
  return families;
}
