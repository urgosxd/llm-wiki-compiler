/**
 * @file test/no-generic-graph-mutation.test.ts
 * @description Guards the owner's hard prohibition: no generic graph-mutation
 * operation anywhere in the tree, no second writer of `public.graph_events`, and an
 * `EventStore` surface that declares no update, delete or remove.
 *
 * Spec: odd/tasks/resolution-half.md — S4, S6, S8 (the prohibition) and L11, L12
 * (the Manager's audit finding this file keeps closed).
 *
 * ## Why a scan and not a type
 *
 * The prohibition is negative: "no `addNode` / `addEdge` / `removeNode` / `removeEdge`
 * / `updateEdge` operation exists". A negative that lives in prose is affirmed by
 * whoever last read the tree, and L11 records exactly that failure — an audit
 * falsified a sentence asserting an absence nobody had re-measured. So the absence is
 * measured here, every run, over the files as they are.
 *
 * ## What is allowed, and how the allowlist stays honest
 *
 * The Manager verified two non-mutation hits before this file existed: a private
 * in-memory adjacency helper under `packages/` and a test-only fixture helper under
 * `test/`. Both are named by path in {@link ALLOWED_NON_MUTATION_FILES}, and each one
 * carries an assertion that its hit line holds no `insert`, `update` or `delete`, so
 * an allowlisted path cannot quietly grow into a real mutation later. Every allowlist
 * entry must still produce a hit: a path that stops being a hit fails the suite, so
 * the list cannot go stale.
 *
 * ## Why the guard's own file is the one exclusion
 *
 * This gate names the five identifiers it forbids, so it would otherwise be its own
 * first violation. {@link GUARD_FILE} is therefore excluded from the walked
 * population, and one case asserts the walk still reaches it — an exclusion is a
 * hole unless something proves the hole is where it claims to be.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stripComments } from "./fixtures/strip-comments.js";

/** Repository root, from this file, so the caller's cwd cannot decide what is read. */
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The guard's own file: it names what it forbids, so it is not its own subject. */
const GUARD_FILE = "test/no-generic-graph-mutation.test.ts";

/** The five identifiers the prohibition names, verbatim. */
const MUTATION_IDENTIFIERS = ["addNode", "addEdge", "removeNode", "removeEdge", "updateEdge"] as const;

/** The trees the scan walks — the two verified non-mutation hits live one in each. */
const SCAN_ROOTS = ["packages", "test"] as const;

/** Extensions read: TypeScript sources, their JavaScript mirrors, and SQL. */
const SCAN_EXTENSIONS = [".ts", ".tsx", ".js", ".mjs", ".cjs", ".sql"] as const;

/** Dependency trees and build output: `ts/dist` is compiled from `ts/src` and gitignored. */
const SKIPPED_DIRECTORIES = new Set(["node_modules", "dist", "build", "coverage", ".git"]);

/** The one production writer of the event log. */
const EVENT_STORE_IMPLEMENTATION = "packages/foundation/src/graph-events/event-store.ts";

/** The append-only surface every consumer of the log is typed against. */
const EVENT_STORE_SURFACE = "packages/foundation/src/graph-events/store.ts";

/** The single test fixture that plants a `graph_events` row directly. */
const EVENT_STORE_TEST_FIXTURE = "packages/foundation/test/graph-events/event-store.test.ts";

/**
 * The ONLY two files the five identifiers may appear in, and why neither is a mutation.
 *
 * Path-keyed, not line-keyed: a comment added above the helper must not turn a correct
 * change red, while a second file naming any identifier is a violation by construction.
 */
const ALLOWED_NON_MUTATION_FILES = new Map<string, string>([
  [
    "packages/llmwiki-kg/ts/src/core/rdf/cycle-detection.ts",
    "private in-memory adjacency helper addEdge(edges, from, to) over a Map of Sets: computes, writes nothing",
  ],
  [
    "test/dimensions/kg-graph-hash-includes-class.test.ts",
    "test-only fixture helper that plants rows for the graph-hash pin; test tree, no production caller",
  ],
]);

/** One line of one file in which a generic graph-mutation identifier is named. */
interface Violation {
  /** 1-based line number inside the scanned text. */
  line: number;
  /** Which of {@link MUTATION_IDENTIFIERS} the line names. */
  identifier: string;
  /** The line itself, trimmed. */
  text: string;
}

/** The one write statement's leading text, as `event-store.ts` spells it. */
const GRAPH_EVENTS_INSERT = /insert into public\.graph_events/i;

/** A `pg_stat_activity` filter NAMES that statement as a pattern; it writes no row. */
const INSERT_AS_PATTERN = /\bilike\s+'/i;

/** A write keyword on the same line as an allowlisted identifier: the allowlist's red line. */
const SQL_MUTATION = /\b(insert|update|delete)\b/i;

/** A member name that would make the append-only log mutable. */
const MUTATING_MEMBER = /update|delete|remove|patch|put|replace/i;

/**
 * Every line of one file's text that names a generic graph-mutation identifier.
 *
 * Comment bytes are blanked first: a doc comment explaining WHY the operation is
 * forbidden is not the operation. Identifiers match on word boundaries, so
 * `addEdgeCount` is not `addEdge`; string literals are kept, so a name smuggled
 * through a string still trips the gate.
 *
 * @param source - One file's text, comments included.
 * @returns One entry per identifier per line, in line order.
 */
function graphMutationViolations(source: string): Violation[] {
  const out: Violation[] = [];
  stripComments(source)
    .split("\n")
    .forEach((text, index) => {
      for (const identifier of MUTATION_IDENTIFIERS) {
        if (new RegExp(`\\b${identifier}\\b`).test(text)) {
          out.push({ line: index + 1, identifier, text: text.trim() });
        }
      }
    });
  return out;
}

/**
 * The line numbers of one file's text that write a `public.graph_events` row.
 *
 * A `pg_stat_activity` wait filter names the same statement under `ilike` and writes
 * nothing, so a line carrying the pattern is not counted as a writer.
 *
 * @param source - One file's text.
 * @returns 1-based line numbers of the write statements, in order.
 */
function graphEventsWriteLines(source: string): number[] {
  return stripComments(source)
    .split("\n")
    .flatMap((text, index) =>
      GRAPH_EVENTS_INSERT.test(text) && !INSERT_AS_PATTERN.test(text) ? [index + 1] : [],
    );
}

/**
 * The member names an interface declares, in declaration order.
 *
 * Comments are blanked first, so a documented or commented-out member is not a
 * declared one. Only members indented one level are read, which is how every
 * interface in this tree is written.
 *
 * @param source - The file's text.
 * @param name - The interface name, without `export`.
 * @returns The declared member names; empty when the interface is not in the text.
 */
function interfaceMemberNames(source: string, name: string): string[] {
  const text = stripComments(source);
  const open = text.search(new RegExp(`export interface ${name} \\{`));
  if (open < 0) return [];
  const bodyStart = text.indexOf("{", open) + 1;
  const bodyEnd = text.indexOf("\n}", bodyStart);
  return text
    .slice(bodyStart, bodyEnd < 0 ? text.length : bodyEnd)
    .split("\n")
    .map((line) => /^ {2}(?:readonly\s+)?([A-Za-z_$][\w$]*)\s*[<(?:]/.exec(line)?.[1])
    .filter((member): member is string => member !== undefined);
}

/**
 * Every scanned source file under one directory.
 *
 * @param dir - Absolute directory to walk.
 * @param out - Accumulator of absolute file paths.
 * @returns Absolute paths of every file with a scanned extension.
 */
function listSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) listSourceFiles(full, out);
    } else if (SCAN_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) {
      out.push(full);
    }
  }
  return out;
}

/** Every source file the walk reaches, repository-relative, POSIX separators. */
const WALKED_FILES = SCAN_ROOTS.flatMap((root) => listSourceFiles(path.join(REPO_ROOT, root)))
  .map((full) => path.relative(REPO_ROOT, full).split(path.sep).join("/"))
  .sort();

/** What the scan reads: the walk minus the guard's own file. */
const SCANNED_FILES = WALKED_FILES.filter((file) => file !== GUARD_FILE);

/**
 * Read one scanned file with its SQL line comments blanked.
 *
 * `stripComments` is TypeScript-shaped, so `--` lines are blanked here; the callers
 * blank the rest through the predicates.
 *
 * @param file - Repository-relative path.
 * @returns The file's text.
 */
function readSource(file: string): string {
  const raw = readFileSync(path.join(REPO_ROOT, file), "utf8");
  return file.endsWith(".sql") ? raw.replace(/--[^\n]*/g, " ") : raw;
}

describe("the generic graph-mutation identifier scanner", () => {
  it.each([...MUTATION_IDENTIFIERS])("reports a line that names %s", (identifier) => {
    const line = `await db.execute(sql\`select ${identifier}(1)\`);`;
    const source = ["const before = 1;", "", line, ""].join("\n");

    const hits = graphMutationViolations(source);

    expect(hits).toHaveLength(1);
    expect(hits[0]?.identifier).toBe(identifier);
    expect(hits[0]?.line).toBe(3);
    expect(hits[0]?.text).toBe(line);
  });

  it("ignores prose and longer names that merely contain an identifier", () => {
    const source = [
      "// addEdge is forbidden here",
      "/* removeNode must never be declared */",
      "const addEdgeCount = 0;",
      "function addEdges() {}",
      "",
    ].join("\n");

    expect(graphMutationViolations(source)).toEqual([]);
  });
});

describe("the event-store write predicate", () => {
  it("reports the line that writes a public.graph_events row", () => {
    const source = ["const statement = `", "  insert into public.graph_events (stack_id)", "`;"].join("\n");

    expect(graphEventsWriteLines(source)).toEqual([2]);
  });

  it("does not count a pg_stat_activity filter that names the insert as a pattern", () => {
    const source = [
      "const rows = await db.execute(sql`",
      "  select count(*)::int from pg_stat_activity",
      "   where query ilike 'insert into public.graph_events%'",
      "`);",
    ].join("\n");

    expect(graphEventsWriteLines(source)).toEqual([]);
  });
});

describe("the repository scan", () => {
  it("walks a non-empty population and excludes only the guard's own file", () => {
    expect(WALKED_FILES.length).toBeGreaterThan(200);
    expect(WALKED_FILES).toContain(GUARD_FILE);
    expect(WALKED_FILES.length - SCANNED_FILES.length).toBe(1);
  });

  it("names no mutation identifier except in the two verified non-mutation files", () => {
    const byFile = new Map<string, string[]>();
    for (const file of SCANNED_FILES) {
      const hits = graphMutationViolations(readSource(file));
      if (hits.length > 0) byFile.set(file, hits.map((hit) => hit.identifier));
    }

    expect([...byFile.keys()].sort()).toEqual([...ALLOWED_NON_MUTATION_FILES.keys()].sort());
    expect([...new Set([...byFile.values()].flat())]).toEqual(["addEdge"]);
  });

  it("keeps every allowlisted hit free of insert, update or delete on the same line", () => {
    for (const file of ALLOWED_NON_MUTATION_FILES.keys()) {
      for (const hit of graphMutationViolations(readSource(file))) {
        expect(hit.text, `${file}:${hit.line}`).not.toMatch(SQL_MUTATION);
      }
    }
  });
});

describe("the single writer of public.graph_events", () => {
  it("writes the log from exactly one production file, the shared event store", () => {
    const production = SCANNED_FILES.filter(
      (file) => file.startsWith("packages/") && !file.includes("/test/"),
    );
    const writers = production.filter((file) => graphEventsWriteLines(readSource(file)).length > 0);

    expect(writers).toEqual([EVENT_STORE_IMPLEMENTATION]);
    const writeLines = graphEventsWriteLines(readSource(EVENT_STORE_IMPLEMENTATION));
    expect(writeLines).toHaveLength(1);
    const statement = readSource(EVENT_STORE_IMPLEMENTATION).split("\n")[(writeLines[0] ?? 0) - 1] ?? "";
    expect(statement).toContain("sql`insert into public.graph_events");
  });

  it("has no second writer anywhere: the one other site is the allowlisted test fixture", () => {
    const writers = SCANNED_FILES.filter((file) => file.startsWith("packages/"))
      .filter((file) => graphEventsWriteLines(readSource(file)).length > 0)
      .sort();

    expect(writers).toEqual([EVENT_STORE_IMPLEMENTATION, EVENT_STORE_TEST_FIXTURE]);
  });
});

describe("the append-only EventStore surface", () => {
  it("reads declared members and ignores documented and commented-out ones", () => {
    const source = [
      "export interface Probe {",
      "  /** the only write */",
      "  append(value: string): void;",
      "  // delete(value: string): void;",
      "  read(): string[];",
      "}",
      "",
    ].join("\n");

    expect(interfaceMemberNames(source, "Probe")).toEqual(["append", "read"]);
  });

  it("declares append and no update, delete, remove, patch or put member", () => {
    const members = interfaceMemberNames(readSource(EVENT_STORE_SURFACE), "EventStore");

    expect(members.length).toBeGreaterThan(0);
    expect(members).toContain("append");
    expect(members.filter((member) => MUTATING_MEMBER.test(member))).toEqual([]);
  });
});
