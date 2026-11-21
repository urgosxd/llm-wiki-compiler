/**
 * @file packages/llmwiki-kg/ts/src/core/health/served-prose-citations.test.ts
 * @description S7: every `db/schema.sql:N` the two SERVED strings cite must carry the fact the
 * sentence attributes to it, read from the file on disk rather than from a comment.
 *
 * ## Why a pin on the strings is not enough
 *
 * Every other suite in this directory pins the prose's WORDS. None of them can see the schema, so
 * all of them stay green if a migration inserts ten lines above `:159` and the reason goes on
 * citing a number that now points at an unrelated column. A line number is a claim about a file
 * that moves independently of the claim's author, and this is the only place a wrong one is
 * caught. The failure mode is the one this unit exists to correct: a sentence asserting something
 * about the schema that the schema does not say.
 *
 * ## The three ways it is checked, because one of them is not enough
 *
 * 1. **The prose cites the line.** An anchor whose number never appears in the sentence is a pin
 *    on the schema, not on the prose — a test that only did this once passed a mutated citation.
 * 2. **The line carries the fact.** "Line 159 exists" is worth nothing; the file is long and
 *    every number under its length exists.
 * 3. **No citation escapes anchoring.** Every number either string cites must have an anchor, so
 *    a new citation added to the prose cannot arrive unverified.
 *
 * Read-only and deterministic: one file, no database, so it cannot rot with fixture data.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { HEALTH_SCOPE_STATEMENT } from "./report.js";
import { STALENESS_REASON } from "./staleness.js";

/** The schema, one entry per line, so a citation's line number is a zero-based array read. */
const SCHEMA_LINES: readonly string[] = readFileSync(
  fileURLToPath(new URL("../../../../db/schema.sql", import.meta.url)),
  "utf8",
).split("\n");

/** Both served strings with their names, so neither can be pinned and the other forgotten. */
const SERVED: Readonly<Record<string, string>> = {
  STALENESS_REASON,
  HEALTH_SCOPE_STATEMENT,
};

/** The schema with comment lines removed: S3's claims are about columns, not about prose. */
const DDL: readonly string[] = SCHEMA_LINES.filter((line) => !line.trimStart().startsWith("--"));

/** One citation a served string makes, the string making it, and the fact at that line. */
interface Anchor {
  readonly stringName: string;
  readonly line: number;
  readonly fact: RegExp;
}

/** The schedule of cited lines the column-level facts are asserted against. */
const COLUMN_ANCHORS: readonly Anchor[] = [
  { stringName: "STALENESS_REASON", line: 61, fact: /^\s*source_hash text not null,$/ },
  { stringName: "HEALTH_SCOPE_STATEMENT", line: 61, fact: /^\s*source_hash text not null,$/ },
  {
    stringName: "STALENESS_REASON",
    line: 75,
    fact: /constraint unique_hash_per_stack unique \(stack_id, source_hash\)/,
  },
  {
    stringName: "HEALTH_SCOPE_STATEMENT",
    line: 75,
    fact: /constraint unique_hash_per_stack unique \(stack_id, source_hash\)/,
  },
  { stringName: "STALENESS_REASON", line: 101, fact: /^\s*content_hash text not null,$/ },
  {
    stringName: "STALENESS_REASON",
    line: 159,
    fact: /^\s*last_seen_at timestamptz not null default now\(\),$/,
  },
  {
    stringName: "HEALTH_SCOPE_STATEMENT",
    line: 159,
    fact: /^\s*last_seen_at timestamptz not null default now\(\),$/,
  },
  {
    stringName: "STALENESS_REASON",
    line: 162,
    fact: /^\s*extracted_at timestamptz not null default now\(\),$/,
  },
  {
    stringName: "STALENESS_REASON",
    line: 168,
    fact: /^\s*updated_at timestamptz not null default now\(\),$/,
  },
  {
    stringName: "STALENESS_REASON",
    line: 194,
    fact: /^\s*extracted_at timestamptz not null default now\(\),$/,
  },
  {
    stringName: "STALENESS_REASON",
    line: 417,
    fact: /add column if not exists jev_classified_at timestamptz/,
  },
  {
    stringName: "HEALTH_SCOPE_STATEMENT",
    line: 417,
    fact: /add column if not exists jev_classified_at timestamptz/,
  },
  {
    stringName: "STALENESS_REASON",
    line: 420,
    fact: /add column if not exists classification_updated_at timestamptz/,
  },
  {
    stringName: "HEALTH_SCOPE_STATEMENT",
    line: 420,
    fact: /add column if not exists classification_updated_at timestamptz/,
  },
  {
    stringName: "STALENESS_REASON",
    line: 593,
    fact: /document_id uuid not null references stack_documents\(id\)/,
  },
];

/** The range ends and table boundaries the two strings cite by number. */
const BLOCK_ANCHORS: readonly Anchor[] = [
  {
    stringName: "STALENESS_REASON",
    line: 588,
    fact: /^create table if not exists kg_evidence \($/,
  },
  {
    stringName: "HEALTH_SCOPE_STATEMENT",
    line: 588,
    fact: /^create table if not exists kg_evidence \($/,
  },
  { stringName: "STALENESS_REASON", line: 609, fact: /char_end > char_start\)\)$/ },
  { stringName: "HEALTH_SCOPE_STATEMENT", line: 609, fact: /char_end > char_start\)\)$/ },
  {
    stringName: "STALENESS_REASON",
    line: 181,
    fact: /^create table if not exists ontology_relationships \($/,
  },
  {
    stringName: "HEALTH_SCOPE_STATEMENT",
    line: 181,
    fact: /^create table if not exists ontology_relationships \($/,
  },
  { stringName: "STALENESS_REASON", line: 204, fact: /^\s*\);$/ },
  { stringName: "HEALTH_SCOPE_STATEMENT", line: 204, fact: /^\s*\);$/ },
];

/** Every anchor, both schedules in one list for the closure check. */
const ANCHORS: readonly Anchor[] = [...COLUMN_ANCHORS, ...BLOCK_ANCHORS];

/** Every `N` a string cites, from both `:N` and the ends of a range `:A-B`. */
function citedLines(text: string): readonly number[] {
  const cited = new Set<number>();
  for (const match of text.matchAll(/db\/schema\.sql:(\d+)(?:-(\d+))?/g)) {
    cited.add(Number(match[1]));
    if (match[2] !== undefined) cited.add(Number(match[2]));
  }
  return [...cited].sort((left, right) => left - right);
}

/** The schema line a citation points at. One-based, the way the prose cites it. */
function lineAt(number: number): string {
  return SCHEMA_LINES[number - 1] ?? "";
}

/** The table a column line belongs to, from the nearest `create table` above it. */
function tableOf(number: number): string {
  for (let index = number - 1; index >= 0; index -= 1) {
    const match = /^create table if not exists (\w+) \($/.exec(SCHEMA_LINES[index] ?? "");
    if (match?.[1] !== undefined) return match[1];
  }
  return "";
}

describe("S7 — every cited line exists, in both served strings", () => {
  it("cites at least one line per string, and no line past the end of the file", () => {
    for (const [name, text] of Object.entries(SERVED)) {
      const lines = citedLines(text);
      expect(lines.length, `${name} cites no schema line`).toBeGreaterThan(0);
      expect(Math.max(...lines), `${name} cites past the end`).toBeLessThanOrEqual(
        SCHEMA_LINES.length,
      );
    }
  });
});

describe("S7 — the prose and the schema are linked in both directions", () => {
  it("requires each anchored citation to appear in the string that makes it", () => {
    for (const { stringName, line } of ANCHORS) {
      const text = SERVED[stringName] ?? "";
      expect(citedLines(text), `${stringName} does not cite db/schema.sql:${line}`).toContain(line);
    }
  });

  it("anchors every line either string cites, so no citation escapes verification", () => {
    for (const [name, text] of Object.entries(SERVED)) {
      const anchored = ANCHORS.filter((anchor) => anchor.stringName === name).map((a) => a.line);
      const unanchored = citedLines(text).filter((line) => !anchored.includes(line));
      expect(unanchored, `${name} cites lines with no anchor`).toEqual([]);
    }
  });

  it("finds the cited fact at every anchored line, column and block anchors alike", () => {
    for (const { stringName, line, fact } of ANCHORS) {
      expect(lineAt(line), `${stringName}: db/schema.sql:${line} does not carry ${String(fact)}`)
        .toMatch(fact);
    }
  });
});

describe("S2 and S5 — each timestamp citation sits in the table it is about", () => {
  it("places last_seen_at, updated_at and entity extracted_at on ontology_entities", () => {
    expect(tableOf(159)).toBe("ontology_entities");
    expect(tableOf(162)).toBe("ontology_entities");
    expect(tableOf(168)).toBe("ontology_entities");
  });

  it("places relationship extracted_at on ontology_relationships, not the entity twin", () => {
    // The defect this pins: `:194` answers for a claim about BOTH tables, and the twin is `:162`.
    expect(tableOf(194)).toBe("ontology_relationships");
    expect(STALENESS_REASON).toContain("db/schema.sql:162 on entities, db/schema.sql:194 on");
  });

  it("places the document, chunk and evidence citations on their own tables", () => {
    expect(tableOf(61)).toBe("stack_documents");
    expect(tableOf(75)).toBe("stack_documents");
    expect(tableOf(101)).toBe("document_chunks");
    expect(tableOf(593)).toBe("kg_evidence");
  });
});

describe("S2 — no migration gives a relationship row an extraction-side stamp", () => {
  it("adds neither last_seen_at nor updated_at to ontology_relationships", () => {
    // Case-insensitive and whitespace-tolerant on purpose: the guard is about what the DDL says,
    // not about how it is typed. A by-hand uppercase paste or a re-indented migration must be
    // caught exactly like a house-style lowercase line.
    const additions = DDL.filter((line) =>
      /^alter\s+table\s+ontology_relationships\s+add\s+column/i.test(line.trimStart()),
    );
    // Non-vacuity: the filter must be reading the migration block, not an empty list.
    expect(additions.length).toBeGreaterThan(0);
    const forbidden = additions.filter((line) =>
      /add\s+column\s+(?:if\s+not\s+exists\s+)?(?:last_seen_at|updated_at)\s/i.test(line),
    );
    expect(forbidden).toEqual([]);
  });

  it("adds only the two classification stamps as timestamptz columns on that table", () => {
    // This is what makes "Nothing on a relationship row says when the edge was last EXTRACTED"
    // fail loudly: an extraction-side stamp added by a future migration breaks this pin.
    const stamps = DDL.filter((line) =>
      /^alter\s+table\s+ontology_relationships\s+add\s+column.*timestamptz/i.test(line.trimStart()),
    ).map((line) => /add\s+column\s+(?:if\s+not\s+exists\s+)?(\w+)\s+timestamptz/i.exec(line)?.[1]);
    expect(stamps).toEqual(["jev_classified_at", "classification_updated_at"]);
  });
});

describe("S3 — the absence the prose names is still absent from the schema", () => {
  it("has no is_current, superseded or bare version column anywhere", () => {
    // Backed by `grep -nE "\\b(is_current|superseded)\\b|(^|[ (])version\\s+(text|integer|uuid|
    // timestamptz)" db/schema.sql`: empty output, exit 1, at the time of writing.
    const offending = DDL.filter((line) =>
      /\b(is_current|superseded)\b|(^|[ (])version\s+(text|integer|uuid|timestamptz)/.test(line),
    );
    expect(offending).toEqual([]);
  });

  it("mentions storage_path on exactly one DDL line, with no uniqueness on it", () => {
    const occurrences = DDL.filter((line) => line.includes("storage_path"));
    expect(occurrences).toHaveLength(1);
    expect(occurrences[0]).not.toMatch(/unique|primary key/);
  });

  it("keeps the current-version gap named in both served strings", () => {
    for (const [name, text] of Object.entries(SERVED)) {
      expect(text, name).toContain("storage_path");
      expect(text, name).toContain("current version");
    }
  });
});
