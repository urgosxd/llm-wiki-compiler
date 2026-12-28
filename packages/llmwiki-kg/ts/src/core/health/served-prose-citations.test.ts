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
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { HEALTH_SCOPE_STATEMENT } from "./report.js";
import { STALENESS_REASON } from "./staleness.js";

/** This package's `ts/src` root: the tree a supersession writer would have to live in. */
const SRC_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** One production source as the designation scan reads it: its `ts/src`-relative path and text. */
interface ProductionSource {
  readonly path: string;
  readonly text: string;
}

/** Every production source under that root, tests excluded, read once. */
const PRODUCTION_SOURCES: readonly ProductionSource[] = (
  readdirSync(SRC_ROOT, { recursive: true }) as string[]
)
  .filter((entry) => entry.endsWith(".ts") && !entry.endsWith(".test.ts"))
  .map((entry) => ({ path: entry, text: readFileSync(join(SRC_ROOT, entry), "utf8") }));

/** Any naming of the designation: snake_case in SQL, camelCase in the drizzle maps. */
const DESIGNATION_NAMING = /\bsuperseded(?:_at|At|_by|By|_reason|Reason)\b/;

/** The same spelling as a source fragment, for the write rules built below. */
const DESIGNATION = String.raw`\bsuperseded(?:_at|At|_by|By|_reason|Reason)\b`;

/**
 * What a WRITE of the designation looks like, in the three dialects this package writes in.
 *
 * SQL: `update <table> … set <column>`, and `insert into <table> … <column>`, over a window that
 * spans newlines because the `sql` templates here are multi-line. Query builders: the object
 * literal handed to `.set(…)` or `.values(…)`, which carries the camelCase key. The projection
 * writes a row through a live-row object (`live-rows.ts`), whose keys are the snake_case column
 * names — so a bare `superseded_at:` / `superseded_by:` object key with a VALUE expression is a
 * write dialect too, and the row it fills is what `projectStack` binds. A type-only field
 * declaration (a `readonly` member or a primitive type after the colon) is not a write and is
 * excluded by the last rule's lookbehind and lookahead. A write has to NAME the column it assigns,
 * so this question asked of the sources the naming scan already found misses no writer.
 */
const DESIGNATION_WRITES: readonly RegExp[] = [
  new RegExp(`\\bupdate\\s+(?:only\\s+)?[\\w."']+[\\s\\S]{0,300}?\\bset\\b[\\s\\S]{0,500}?${DESIGNATION}`, "i"),
  new RegExp(`\\binsert\\s+into\\s+[\\w."']+[\\s\\S]{0,800}?${DESIGNATION}`, "i"),
  new RegExp(`\\bdelete\\s+from\\s+[\\w."']+[\\s\\S]{0,500}?${DESIGNATION}`, "i"),
  /\.set\s*\(\s*\{?[^\n]{0,200}?\bsuperseded(?:At|By|Reason)\b/,
  /\.values\s*\(\s*\{?[^\n]{0,200}?\bsuperseded(?:At|By|Reason)\b/,
  /(?<!\breadonly\s)\bsuperseded(?:_at|_by|_reason)\s*:\s*(?!(?:string|number|boolean|bigint|unknown|any|never|void)\b)/,
];

/**
 * The windows of one source a write could hide in: every template literal whole, and every
 * non-blank line. Templates rather than lines alone because a `sql` write here is multi-line; lines
 * as well because a builder call is one.
 *
 * @param text - One production source.
 * @returns The windows, templates first.
 */
function statementWindows(text: string): readonly string[] {
  const templates = [...text.matchAll(/`[^`]*`/g)].map((match) => match[0]);
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  return [...templates, ...lines];
}

/**
 * The sorted paths of the sources that NAME the designation: the population the pin accounts for.
 *
 * @param sources - The population to scan, so a synthetic one can be scanned too.
 * @returns The paths, sorted.
 */
function namingSources(sources: readonly ProductionSource[]): readonly string[] {
  return sources
    .filter(({ text }) => DESIGNATION_NAMING.test(text))
    .map(({ path }) => path)
    .sort();
}

/**
 * The sorted paths of the sources that WRITE the designation — the population the served reason
 * describes, and the subject the naming list is only an index into.
 *
 * @param sources - The population to scan, so a synthetic one can be scanned too.
 * @returns The paths of the writers, sorted.
 */
function designationWriters(sources: readonly ProductionSource[]): readonly string[] {
  const writers = sources
    .filter(({ text }) => DESIGNATION_NAMING.test(text))
    .filter(({ text }) =>
      statementWindows(text).some((window) => DESIGNATION_WRITES.some((rule) => rule.test(window))),
    )
    .map(({ path }) => path);
  return [...new Set(writers)].sort();
}

/**
 * Every source allowed to name the designation, with the role it names it in.
 *
 * The exact list is the accounting: a source that has not been classified as declarer, describer,
 * writer or reader has not been checked. A source that ARRIVES must therefore be added here together
 * with the role it plays, which is what reopens the served sentence for review.
 *
 * The roles: the two drizzle schema maps (`schema-kg-ontology.ts`, `schema.ts`) DECLARE the columns;
 * the two served strings (`core/health/report.ts`, `core/health/staleness.ts`) DESCRIBE them and now
 * name the writer that exists; `core/kg-events/column-policy.ts` DECLARES the policy labels for the
 * columns; the event vocabulary's own sources (`core/kg-events/vocabulary.ts`, `emissions.ts`,
 * `folds.ts`, `state.ts`, `canonical.ts`, `clock-projection.ts`, `fixtures.ts`,
 * `writer-inventory.ts`) name the event's `supersededBy` field or its `supersededAt` instant as the
 * vocabulary, its pure builder, its fold arm, its derived state, its canonical form, its dating
 * projection, its fixture and its inventory row; `core/kg-events/live-rows.ts` is the row builder
 * whose object literal the projector writes — the one real writer here; `core/rdf/projection.ts`
 * READS `superseded_at` and publishes the marker; and the two cycle-detection modules
 * (`core/rdf/cycle-detection.ts`, `core/lint/graph-cycles.ts`) skip an edge carrying it. The
 * supersession act's own invocation surface (T9, S11 part 3) adds three more: `mcp/override-tools.ts`
 * DECLARES the `supersededBy`, `reason` and `actor` input schema of `supersede_relationship` and
 * describes the mark the event carries; `mcp/supersede-relationship.ts` is the tool handler, which
 * READS `superseded_at` in its row lock and echoes the caller's `supersededBy` and the folded
 * `supersededAt` in its answer; and `routes/stacks-relationship-supersession.ts` DESCRIBES the three
 * body fields of its HTTP twin. None of the three is a writer: they hold no `insert`, `update` or
 * `delete` over the designation, and `projectStack` stays that table's single writer.
 *
 * The document axis (T10, S12) adds three more in the same three roles: `mcp/supersede-document.ts`
 * is the command that appends the `DocumentSuperseded` event and WRITES `superseded_at`/`superseded_by`
 * on `stack_documents` in the same transaction — the second real writer, because the document table
 * is not one `projectStack` projects; `routes/stacks-document-supersession.ts` DESCRIBES the three
 * body fields of the document route and maps the tool's refusal codes onto statuses; and
 * `routes/stacks.ts` names the route it REGISTERS beside the two relationship overrides. None of
 * the three holds a write against `ontology_relationships`, and `projectStack` stays that table's
 * single writer.
 *
 * The in-place source replacement (CAMINO 1) adds three sources, all three READERS of the
 * document mark (none of them assigns it): `routes/documents/replace-harness.ts` is the suites'
 * snapshot harness, which selects `superseded_at::text as superseded_at` and `superseded_by`;
 * `routes/documents/replace-target.ts` reads `(sd.superseded_at is not null) as superseded` to
 * refuse an already-superseded target (`already_superseded`); and
 * `routes/documents/replace-write.ts` keeps the mark as a GUARD, `and superseded_at is null` in the
 * `where` of the content update — it assigns the content fields, never the designation. The write
 * rules are left exactly as they were; the last two are the hits they measure on these files
 * (see {@link EXPECTED_DESIGNATION_WRITERS}).
 *
 * The relationship-list contract (S1) adds one more READER: `routes/stacks-relationships-list.ts`
 * is the read-only `GET /stacks/:stackId/relationships` route, which names the `superseded_at` /
 * `superseded_by` designation in its comments to say that its filter never touches those columns.
 * It serves the marks and writes nothing, and it is not a hit of any write rule.
 *
 * The document-identity rule adds one READER: `core/document-consolidation.ts` names `superseded_at`
 * only to READ it — the path-addressed lookup that finds the row a source addresses and refuses one
 * that is superseded — and never writes the mark.
 *
 * The whole-stack compile (T1 of `recompile-all-kg`) adds two sources, neither a hit of any write
 * rule: `routes/ingest/compile-kg.ts` is a READER whose live-document listing filters
 * `forgotten_at is null and superseded_at is null` and assigns nothing; and
 * `routes/ingest/compile-kg-fixtures.ts` is a test fixture helper module (not a `.test.ts`, so the
 * production scan sees it) whose `markDocument` helper sets the document designation for suite
 * setup through a dynamic `sql.identifier(column)` over a `"superseded_at" | "forgotten_at"`
 * union — it names the designation, matches no write rule because the column is computed, and so
 * leaves `EXPECTED_DESIGNATION_WRITERS` exactly as measured.
 *
 * The legacy-chunk heal (S3, S8 of `compile-kg-host-chunks`) adds one more READER:
 * `routes/ingest/heal-chunks.ts` joins a live document's `storage_path` to the wiki corpus row,
 * so its `storagePathOf` lookup carries `superseded_at is null` beside `forgotten_at is null` to
 * skip a superseded document, and its header comment names the mark. It writes no designation —
 * the statement is a `select`, and the chunks it writes are keyed by the document id alone — so
 * it is not a hit of any write rule and `EXPECTED_DESIGNATION_WRITERS` stays as measured. The
 * served sentence names the writers of the mark, and a reader arriving does not change that
 * claim, so neither served string changes.
 *
 * The prose pass adds one more READER: `core/contradiction/prose-pass.ts` selects live
 * `stack_documents` rows (`superseded_at is null`) to resolve a cited source's `documentId` and
 * assigns nothing, so `EXPECTED_DESIGNATION_WRITERS` stays as measured.
 */
const EXPECTED_NAMING_SOURCES: readonly string[] = [
  "core/contradiction/prose-pass.ts",
  "core/document-consolidation.ts",
  "core/health/report.ts",
  "core/health/staleness.ts",
  "core/kg-events/canonical.ts",
  "core/kg-events/clock-projection.ts",
  "core/kg-events/column-policy.ts",
  "core/kg-events/emissions.ts",
  "core/kg-events/fixtures.ts",
  "core/kg-events/folds.ts",
  "core/kg-events/live-rows.ts",
  "core/kg-events/state.ts",
  "core/kg-events/vocabulary.ts",
  "core/kg-events/writer-inventory.ts",
  "core/lint/graph-cycles.ts",
  "core/rdf/cycle-detection.ts",
  "core/rdf/projection.ts",
  "mcp/override-tools.ts",
  "mcp/supersede-document.ts",
  "mcp/supersede-relationship.ts",
  "routes/documents/replace-harness.ts",
  "routes/documents/replace-target.ts",
  "routes/documents/replace-write.ts",
  "routes/ingest/compile-kg-fixtures.ts",
  "routes/ingest/compile-kg.ts",
  "routes/ingest/heal-chunks.ts",
  "routes/stacks-document-supersession.ts",
  "routes/stacks-relationship-supersession.ts",
  "routes/stacks-relationships-list.ts",
  "routes/stacks.ts",
  "schema-kg-ontology.ts",
  "schema.ts",
].sort();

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
    line: 773,
    fact: /^alter table stack_documents add column if not exists superseded_at timestamptz;$/,
  },
  {
    stringName: "HEALTH_SCOPE_STATEMENT",
    line: 773,
    fact: /^alter table stack_documents add column if not exists superseded_at timestamptz;$/,
  },
  {
    stringName: "STALENESS_REASON",
    line: 778,
    fact: /^alter table ontology_relationships add column if not exists superseded_reason text;$/,
  },
  {
    stringName: "HEALTH_SCOPE_STATEMENT",
    line: 778,
    fact: /^alter table ontology_relationships add column if not exists superseded_reason text;$/,
  },
  {
    stringName: "STALENESS_REASON",
    line: 783,
    fact: /^create index if not exists idx_docs_current on stack_documents \(stack_id, storage_path\) where superseded_at is null;$/,
  },
  {
    stringName: "HEALTH_SCOPE_STATEMENT",
    line: 783,
    fact: /^create index if not exists idx_docs_current on stack_documents \(stack_id, storage_path\) where superseded_at is null;$/,
  },
  {
    stringName: "STALENESS_REASON",
    line: 784,
    fact: /^create index if not exists idx_rels_current on ontology_relationships \(stack_id\) where superseded_at is null;$/,
  },
  {
    stringName: "HEALTH_SCOPE_STATEMENT",
    line: 784,
    fact: /^create index if not exists idx_rels_current on ontology_relationships \(stack_id\) where superseded_at is null;$/,
  },
  {
    stringName: "STALENESS_REASON",
    line: 694,
    fact: /document_id uuid not null references stack_documents\(id\)/,
  },
];

/** The range ends and table boundaries the two strings cite by number. */
const BLOCK_ANCHORS: readonly Anchor[] = [
  {
    stringName: "STALENESS_REASON",
    line: 689,
    fact: /^create table if not exists kg_evidence \($/,
  },
  {
    stringName: "HEALTH_SCOPE_STATEMENT",
    line: 689,
    fact: /^create table if not exists kg_evidence \($/,
  },
  { stringName: "STALENESS_REASON", line: 710, fact: /char_end > char_start\)\)$/ },
  { stringName: "HEALTH_SCOPE_STATEMENT", line: 710, fact: /char_end > char_start\)\)$/ },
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
    expect(tableOf(694)).toBe("kg_evidence");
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

  it("adds only the classification, supersession and retirement stamps as timestamptz columns on that table", () => {
    // This is what makes "Nothing on a relationship row says when the edge was last EXTRACTED"
    // fail loudly: an extraction-side stamp added by a future migration breaks this pin.
    const stamps = DDL.filter((line) =>
      /^alter\s+table\s+ontology_relationships\s+add\s+column.*timestamptz/i.test(line.trimStart()),
    ).map((line) => /add\s+column\s+(?:if\s+not\s+exists\s+)?(\w+)\s+timestamptz/i.exec(line)?.[1]);
    // `superseded_at` is a SUPERSESSION stamp and not an extraction one: it records when a claim
    // was retired and how it was retired, never when the edge was last read out of a document.
    // `retired_at` is the SOURCE-side sibling of it (`db/migration_kg_retirement.sql`): it records
    // when the source that supported the edge stopped supporting it, which is likewise a fact
    // about the support and not about the reading. The list stays exact, so a fifth timestamptz —
    // in particular a last-extracted instant — is still what this pin catches.
    expect(stamps).toEqual([
      "jev_classified_at",
      "classification_updated_at",
      "superseded_at",
      "retired_at",
    ]);
  });
});

describe("S2 — the designation exists on both tables, and no bare version column beside it", () => {
  it("declares superseded_at on both tables, and no is_current flag beside it", () => {
    const stamps = DDL.filter((line) =>
      /add\s+column\s+(?:if\s+not\s+exists\s+)?superseded_at\s+timestamptz/i.test(line),
    ).map((line) => /^alter\s+table\s+(\w+)/i.exec(line.trimStart())?.[1]);
    // The existence claim the corrected prose makes, on exactly the two tables it names.
    expect(stamps).toEqual(["stack_documents", "ontology_relationships"]);
    // One timestamp is the single source of truth, so a second flag cannot disagree with it.
    expect(DDL.filter((line) => /\bis_current\b/.test(line))).toEqual([]);
  });

  it("has no bare version column anywhere", () => {
    const offending = DDL.filter((line) =>
      /(^|[ (])version\s+(text|integer|uuid|timestamptz)/.test(line),
    );
    expect(offending).toEqual([]);
  });
});

/**
 * The sources the row-builder/SQL dialect really matches in production, asserted EXACTLY.
 *
 * `core/kg-events/live-rows.ts` is the row builder whose `superseded_at:` / `superseded_by:` keys
 * with value expressions `projectStack` bind — the writer of the CLAIM axis, and `projectStack`
 * stays that table's single writer. `mcp/supersede-document.ts` is the command that writes the
 * DOCUMENT axis: its SQL `update stack_documents ... set superseded_at = ...` matches the same rule,
 * because `stack_documents` is not one of the four tables `projectStack` projects and the command
 * that appends the `DocumentSuperseded` event writes that row's mark in the same transaction. It is
 * the SECOND real writer, sorted after the first, and a type-only field declaration is still not a
 * writer, so `core/rdf/projection.ts`'s `readonly superseded_at: string | null;` row-shape
 * declaration does not match.
 *
 * The two `routes/documents/replace-*.ts` entries are the WRITE RULES' measured hits on CAMINO 1,
 * not assignments of the mark: `routes/documents/replace-write.ts` matches the `update … set …`
 * window because its `where` guard states `and superseded_at is null` (the statement assigns
 * `source_hash`, `size_bytes`, `content_type`, `truncated` and `original_length` only), and
 * `routes/documents/replace-harness.ts` matches the bare-key rule through its SELECT's
 * `superseded_at::text` cast, which the rule's type lookahead does not exclude. The rules are NOT
 * narrowed to hide them: the population they measure is pinned here as it is, and the two real
 * writers above stay the only ones that assign the designation.
 */
const EXPECTED_DESIGNATION_WRITERS: readonly string[] = [
  "core/kg-events/live-rows.ts",
  "mcp/supersede-document.ts",
  "routes/documents/replace-harness.ts",
  "routes/documents/replace-write.ts",
];

describe("S3 — the prose names its writers, and the accounting proves exactly which sources name the designation", () => {
  it("declares the designation across the classified sources and pins the exact writer population", () => {
    // The event vocabulary, its builder, fold, state, canonical form, dating projection, fixture and
    // inventory row all name the designation's fields, and the two schema maps, the two served strings
    // and the policy declare or describe it. Any OTHER source naming a supersession column is
    // unclassified, and that arrival must reopen the sentence rather than quietly make it false.
    expect(namingSources(PRODUCTION_SOURCES)).toEqual(EXPECTED_NAMING_SOURCES);
    // The naming list is an index, not the claim: measured directly, the exact set the write rules
    // match in production — non-empty, because each axis of the mark now has its writer.
    expect(designationWriters(PRODUCTION_SOURCES)).toEqual([...EXPECTED_DESIGNATION_WRITERS]);
  });

  it("does not count a type-only field declaration as a writer", () => {
    const typed = PRODUCTION_SOURCES.map((source) =>
      source.path === "core/kg-events/folds.ts"
        ? { ...source, text: `${source.text}\ninterface ProbeRow {\n  readonly superseded_at: string | null;\n}\n` }
        : source,
    );
    expect(designationWriters(typed)).toEqual(EXPECTED_DESIGNATION_WRITERS);
  });

  it("still rejects a twenty-fourth naming source and a writer hidden inside an already-named one", () => {
    const sixth = [
      ...PRODUCTION_SOURCES,
      { path: "core/lint/reads-current.ts", text: "select id from stack_documents where superseded_at is null" },
    ];
    // A twenty-fourth source — even another pure reader — breaks the accounting, so it reopens the sentence.
    expect(namingSources(sixth)).not.toEqual(EXPECTED_NAMING_SOURCES);
    expect(namingSources(sixth)).toContain("core/lint/reads-current.ts");

    // And a source that already names the designation can start WRITING it with the population
    // unchanged, which is the case the naming list alone cannot see. Four shapes, one per rule. The
    // target is a naming source the real writer set does NOT include, so each synthetic body changes
    // the writer set and a rule that stopped matching would fail here.
    const writing = (body: string): readonly ProductionSource[] =>
      PRODUCTION_SOURCES.map((source) =>
        source.path === "core/health/report.ts"
          ? { ...source, text: `${source.text}\n${body}\n` }
          : source,
      );
    const bodies = [
      "await tx.execute(sql`update ontology_relationships set superseded_at = now() where id = ${id}`);",
      "await tx.insert(ontologyRelationships).values({ supersededAt: instant, supersededReason: why });",
      "await tx.update(ontologyRelationships).set({ supersededBy: by });",
      "const row = { superseded_at: edge.supersededAt, superseded_by: edge.supersededBy };",
    ];
    const expected = ["core/health/report.ts", ...EXPECTED_DESIGNATION_WRITERS].sort();
    for (const body of bodies) {
      expect(namingSources(writing(body))).toEqual(EXPECTED_NAMING_SOURCES);
      expect(designationWriters(writing(body)), body).toEqual(expected);
    }
  });
});

describe("S3 — the current-version gap stays named in both served strings", () => {
  it("keeps the current-version gap named in both served strings", () => {
    for (const [name, text] of Object.entries(SERVED)) {
      expect(text, name).toContain("storage_path");
      expect(text, name).toContain("current version");
    }
  });
});

describe("S3 — storage_path is still not unique, and the current-row index cannot fix that", () => {
  it("mentions storage_path on the column line and on one partial, non-unique index", () => {
    const occurrences = DDL.filter((line) => line.includes("storage_path"));
    // Two now, not one: the column inside `create table`, and the current-row index that arrived
    // with the designation. Raising the count is the only thing this pin changes.
    expect(occurrences).toHaveLength(2);
    // The served claim is that nothing forces one row per path, so no line mentioning storage_path
    // may carry a uniqueness rule.
    for (const line of occurrences) expect(line).not.toMatch(/unique|primary key/i);
    // The index narrows the filter to `superseded_at is null` and is NOT unique: it cannot choose
    // among the several never-superseded rows a path legally has.
    const indexes = occurrences.filter((line) => /create\s+(?:unique\s+)?index/i.test(line));
    expect(indexes).toHaveLength(1);
    expect(indexes[0]).toMatch(/idx_docs_current/);
    expect(indexes[0]).not.toMatch(/\bunique\b/i);
    expect(indexes[0]).toMatch(/where\s+superseded_at\s+is\s+null/i);
    // And no unique index over the column exists on either table.
    expect(DDL.filter((line) => /create\s+unique\s+index[^;]*storage_path/i.test(line))).toEqual(
      [],
    );
  });
});
