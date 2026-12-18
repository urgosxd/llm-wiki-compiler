/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/writer-inventory.test.ts
 * @description S20a and S20d, MACHINE-CHECKED: the mapping from every writer of
 * `ontology_entities` / `ontology_relationships` to the event kind that states its fact, the
 * vocabulary's own list of kinds, and the feature document's table, all against each other.
 *
 * ## The defect this file exists to prevent
 *
 * An inventory is a claim about the WHOLE tree, and a claim of that shape rots silently: a sixth
 * writer appears (`verdict-writers.test.ts` reds, its author is told the writer set moved, and the
 * mapping is not updated), or a kind is dropped from the inventory while its producer still emits it
 * (nothing reds at all), or the document keeps a table from three commits ago. Every one of those is
 * a sentence somebody had to remember. Here each is an assertion.
 *
 * ## Why the document is read at all
 *
 * The spec asks for the mapping in TWO places -- the payload types in code, because T11/T12 need
 * them, and the `## Writer inventory` section of the feature document, because that is what a
 * reviewer reads. Two copies drift unless something compares them, so the table's writer paths and
 * kind names are checked against {@link WRITER_INVENTORY}, and the table itself is checked to exist
 * as a table rather than as prose.
 *
 * ## Why the scan is shared with `verdict-writers.test.ts`
 *
 * A second transcription of "which statements count as a write" is a second definition that could
 * disagree with the first, and the whole point of both suites is that one population is measured.
 * `writer-scan.ts` holds it once and both suites import it.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { KG_EVENT_SAMPLES } from "./fixtures.js";
import { streamOf } from "./index.js";
import type { KgEventType } from "./index.js";
import {
  FORMER_WRITERS,
  INVENTORIED_KINDS,
  MINTED_KINDS,
  PRODUCED_OUTSIDE_WRITERS,
  UNPRODUCED_KINDS,
  WRITER_INVENTORY,
} from "./writer-inventory.js";
import { productionFiles, productionWriters } from "./writer-scan.js";

/** The feature document this mapping is required to appear in, from the repository root. */
const FEATURE_DOCUMENT = fileURLToPath(
  new URL("../../../../../../odd/tasks/kg-event-sourced-graph.md", import.meta.url),
);

/** The `## Writer inventory` section, or `undefined` when the document does not carry one. */
function inventorySection(): string | undefined {
  const document = readFileSync(FEATURE_DOCUMENT, "utf8");
  const start = document.indexOf("\n## Writer inventory");
  if (start === -1) return undefined;
  const end = document.indexOf("\n## ", start + 1);
  return document.slice(start, end === -1 ? undefined : end);
}

/** Every kind the vocabulary declares, from the samples that must cover it exactly. */
const VOCABULARY_KINDS: readonly KgEventType[] = Object.keys(KG_EVENT_SAMPLES) as KgEventType[];

describe("S20a — every writer of the two tables is in the inventory", () => {
  it("the inventory names exactly the writers the source scan finds", () => {
    // Non-vacuity first: a scan that walked nothing would make the comparison below empty on both
    // sides, which is the shape a broken measurement takes.
    expect(productionFiles().length).toBeGreaterThan(300);
    const mapped = WRITER_INVENTORY.map((row) => row.writer);
    expect(mapped.length).toBeGreaterThan(0);
    expect(mapped).toEqual(productionWriters());
  });

  it("the population is ONE writer, and every former writer is still here and no longer writes", () => {
    // The flip's census, derived from the same scan: five files used to write these tables and the
    // projection is now the only one. Each former writer must still BE a production file — a migration
    // that deleted them would be a different change — and must no longer appear in the writer set.
    expect(productionWriters()).toEqual(["core/kg-events/live-projection.ts"]);
    expect(FORMER_WRITERS).toHaveLength(5);
    const files = productionFiles();
    for (const former of FORMER_WRITERS) {
      expect(files).toContain(former.writer);
      expect(productionWriters()).not.toContain(former.writer);
      expect(former.role.length).toBeGreaterThan(20);
    }
  });

  it("every writer states at least one fact, and every fact names a kind", () => {
    for (const row of WRITER_INVENTORY) {
      expect(row.fact.length).toBeGreaterThan(20);
      expect(row.kinds.length).toBeGreaterThan(0);
      for (const entry of row.kinds) expect(entry.why.length).toBeGreaterThan(20);
    }
  });
});

describe("S20d — the mapping and the vocabulary agree", () => {
  it("every kind a writer states exists in the vocabulary and derives a stream", () => {
    for (const entry of INVENTORIED_KINDS) {
      const sample = KG_EVENT_SAMPLES[entry.kind];
      expect(sample.eventType).toBe(entry.kind);
      expect(streamOf(sample).streamKey.length).toBeGreaterThan(0);
    }
  });

  it("every kind the vocabulary declares is inventoried, produced outside the writers, or pinned as unproduced", () => {
    const accounted = [
      ...INVENTORIED_KINDS.map((entry) => entry.kind),
      ...PRODUCED_OUTSIDE_WRITERS.map((entry) => entry.kind),
      ...UNPRODUCED_KINDS.map((entry) => entry.kind),
    ];
    expect([...accounted].sort()).toEqual([...VOCABULARY_KINDS].sort());
  });

  it("names the producer of the resolution event, and it is a production file", () => {
    const produced = PRODUCED_OUTSIDE_WRITERS.find((entry) => entry.kind === "ResolutionRecorded");
    expect(produced?.producer).toBe("core/lint/contradiction-quarantine-store.ts");
    expect(productionFiles()).toContain(String(produced?.producer));
    expect(UNPRODUCED_KINDS.some((entry) => entry.kind === "ResolutionRecorded")).toBe(false);
  });

  it("the minted kinds are exactly the ones declared here, each with its own reason", () => {
    expect([...MINTED_KINDS].sort()).toEqual([
      "DocumentDetached",
      "DocumentForgotten",
      "DocumentSuperseded",
      "EdgeClassificationRecorded",
      "EdgeSuperseded",
      "NodeApproved",
      "NodeClassificationRecorded",
      "NodeDescriptionSynthesized",
    ]);
    for (const kind of MINTED_KINDS) {
      const entry = INVENTORIED_KINDS.find((candidate) => candidate.kind === kind);
      expect(entry?.source).toBe("minted");
    }
  });
});

describe("the feature document carries the same mapping", () => {
  it("has a `## Writer inventory` table naming every writer and every distinct kind", () => {
    const section = inventorySection();
    expect(section).toBeDefined();
    expect(section).toContain("| ---");
    for (const row of WRITER_INVENTORY) expect(section).toContain(`\`${row.writer}\``);
    for (const kind of new Set(INVENTORIED_KINDS.map((entry) => entry.kind))) {
      expect(section).toContain(kind);
    }
  });

  it("states plainly that no edge verdict kind is minted, and why", () => {
    // S20d's hardest call: an absent kind is only correct while somebody can find the reason.
    const section = inventorySection() ?? "";
    expect(section).toContain("EdgeTypeClassified");
    expect(section).toContain("EdgeTypeRejected");
  });
});
