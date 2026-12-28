/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-store.test.ts
 * @description What the contradiction findings store does to real rows in a real database: the
 * finding survives the response body, a re-assessment updates it instead of duplicating it, the
 * Stack takes it away on teardown, and the migration that creates the table is additive against a
 * database that already holds rows.
 *
 * ## Why a database is the only honest fixture
 *
 * The whole point of the store is that a finding outlives the response that reported it. An
 * in-memory fake would assert the fake. So every case drives the public write path
 * (`persistContradictionFindings`) and then reads the rows back through the public read path
 * (`readContradictionFindings`) or through SQL when the assertion is about the DATABASE — the
 * `runs` counter, the preserved `first_seen_at`, the cascade.
 *
 * ## Why the idempotency case is the important one
 *
 * The finding id is a `kgf:` hash of the finding's own content, so the same contradiction assesses
 * to the same id on every compile. The primary key `(stack_id, finding_id)` is what turns that into
 * an upsert: without it, every compile would append a second row for one disagreement and the
 * findings endpoint would report the same contradiction forever. The `runs` counter is what keeps
 * the REMINDER: the row is updated, but the fact that the graph keeps disagreeing is counted rather
 * than erased.
 *
 * ## Why the fingerprint has to move
 *
 * A finding's evidence is the change set it was judged against. The store overwrites the fingerprint
 * on conflict and never the `status`, so a human decision outlives a re-assessment while the
 * evidence reference follows the graph. Both halves are asserted here.
 *
 * ## Why nothing is cleaned up
 *
 * Each test process owns its own database (`suiteDatabase`), which is dropped when the process ends,
 * so no suite can see another's rows. Every case that needs a Stack creates a fresh one with a
 * unique domain.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import { createDatabase } from "../../db.js";
import type { Database } from "../../db.js";
import { newStack, twoEntities } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import { suiteDatabase } from "../../testing/suite-database.js";
import { contradictionEvidenceFingerprint } from "./contradiction-evidence.js";
import { retireStaleContradictionFindings } from "./contradiction-retirement.js";
import {
  persistContradictionFindings,
  readContradictionFindings,
  resolveContradictionFinding,
} from "./contradiction-store.js";
import type {
  ContradictionFindingInput,
  PersistedContradictionFindings,
  StoredContradictionFinding,
} from "./contradiction-store.js";
import { KG_PROSE_CONTRADICTION_RULE } from "./prose-contradiction-rule.js";

/** This process's database, and the gate for every case below. */
const probe = await suiteDatabase("The contradiction findings store needs a Postgres database.");

/** The migration an operator runs, read from the file they would run. */
const MIGRATION_SQL = await readFile(
  new URL("../../../../db/migration_contradiction_findings.sql", import.meta.url),
  "utf-8",
);

/**
 * The LATER registered file that adds the resolution columns this store writes.
 *
 * Read from its own file, and applied after the one above, because that is the order
 * `scripts/apply-schemas.sh` registers them in: a migration that already ran is never rewritten, so
 * a column added after it arrives through a file of its own.
 */
const RESOLUTION_SQL = await readFile(
  new URL("../../../../db/migration_contradiction_resolution.sql", import.meta.url),
  "utf-8",
);

/**
 * The LATER registered file that adds the four judgement columns this store writes (S3).
 *
 * Read from its own file and applied last, because that is where `scripts/apply-schemas.sh`
 * registers it: the columns describe a judgement, so they arrive after the table and its earlier
 * additions exist.
 */
const JUDGEMENT_SQL = await readFile(
  new URL("../../../../db/migration_contradiction_judgement.sql", import.meta.url),
  "utf-8",
);

/**
 * The LAST registered file, which adds the finding's provenance and the two quarantine tables the
 * store now writes. Applied after the three above, because it alters the table they shape and its
 * own tables reference it.
 */
const QUARANTINE_SQL = await readFile(
  new URL("../../../../db/migration_contradiction_quarantine.sql", import.meta.url),
  "utf-8",
);

/** The operator file that adds the nullable `prose` payload a prose finding carries (T3). */
const PROSE_SQL = await readFile(
  new URL("../../../../db/migration_contradiction_prose.sql", import.meta.url),
  "utf-8",
);

/** Every file an operator's database applies, in registration order, to reach this shape. */
const UPGRADE_SQL = `${MIGRATION_SQL}\n${RESOLUTION_SQL}\n${JUDGEMENT_SQL}\n${QUARANTINE_SQL}\n${PROSE_SQL}`;

/** The columns the table must carry, in the order `information_schema` lists them. */
const EXACT_COLUMNS = [
  "class",
  "classification",
  "confidence",
  "document_id",
  "evidence_fingerprint",
  "explanation",
  "finding_id",
  "first_seen_at",
  "last_seen_at",
  "message",
  "prose",
  "resolved_at",
  "rule",
  "runs",
  "severity_band",
  "stack_id",
  "status",
  "subject",
  "threat",
  "tier",
];

/** The Stack whose change set the fingerprints below are derived from. */
const GRAPH_STACK_ID = "55555555-5555-4555-8555-555555555555";

/** The evidence a first assessment was judged against. */
const FINGERPRINT_ONE = contradictionEvidenceFingerprint({
  stackId: GRAPH_STACK_ID,
  touchedEntityIds: ["66666666-6666-4666-8666-666666666666"],
  writtenRelationships: 1,
});

/** The evidence a re-assessment is judged against: the graph moved, so the reference moves. */
const FINGERPRINT_TWO = contradictionEvidenceFingerprint({
  stackId: GRAPH_STACK_ID,
  touchedEntityIds: ["66666666-6666-4666-8666-666666666666"],
  writtenRelationships: 2,
});

/** One contradiction finding, as the rule hands it over. */
const FINDING: ContradictionFindingInput = {
  id: "kgf:0123456789abcdef",
  rule: "kg.semantic-contradiction",
  severity: "error",
  threat: "HIGH",
  tier: "provider-judgement",
  class: "relationship",
  subject: "USES",
  message: "USES carries two values the assessor judged contradictory.",
  // The judgement itself (S3): what the model answered, which used to be dropped before the write.
  confidence: 0.91,
  classification: "direct_contradiction",
  severityBand: "severe",
  explanation: "direct_contradiction: left open by the guards (unknown-cardinality); severity band severe",
};

/** A second finding of the same assessment, with an id that sorts after {@link FINDING}'s. */
const OTHER_FINDING: ContradictionFindingInput = {
  ...FINDING,
  id: "kgf:fedcba9876543210",
  subject: "OWNS",
};

/** One prose finding, as the prose rule hands it over (T3). */
const PROSE_FINDING: ContradictionFindingInput = {
  id: "kgf:1111222233334444",
  rule: KG_PROSE_CONTRADICTION_RULE,
  severity: "warning",
  threat: "MEDIUM",
  tier: "provider-judgement",
  class: "prose",
  subject: '["concept-page",7,"doc.md",1,2,"abc"]',
  message: "the claim on concept-page contradicts the span doc.md names",
  confidence: 0.86,
  classification: "contradicted",
  severityBand: "moderate",
  explanation: "contradicted: severity band moderate",
  prose: {
    documentId: null,
    page: "concept-page",
    line: 7,
    claim: "The claim.",
    citation: "doc.md:1-2",
    fragment: "The source span.",
  },
};

/** The 21 keys every stored finding serves, in the row's own order (append-only from here). */
const SERVED_KEYS = [
  "stackId",
  "findingId",
  "rule",
  "threat",
  "tier",
  "class",
  "subject",
  "message",
  "confidence",
  "classification",
  "severityBand",
  "explanation",
  "evidenceFingerprint",
  "status",
  "resolvedAt",
  "runs",
  "firstSeenAt",
  "lastSeenAt",
  "documentId",
  "affectedRelationshipIds",
  "refutedRelationshipIds",
];

/** The same finding after a second compile judged it again, in different words. */
const JUDGED_AGAIN: ContradictionFindingInput = {
  ...FINDING,
  message: "USES carries two values the assessor judged contradictory on the second compile.",
  // A fresh judgement: the row's opinion follows the LATEST assessment, unlike `first_seen_at`.
  confidence: 0.72,
};

/** Run `work` against this process's database through a client that outlives the statements. */
async function onDatabase<T>(work: (client: Sql) => Promise<T>): Promise<T> {
  return await withClient(probe.url, work);
}

/**
 * Run `work` in its own transaction.
 *
 * The store takes a transaction and not a pool: `set_config(..., true)` is transaction-local, so a
 * tenant bound on one pooled connection is gone before the next statement lands on another.
 */
async function inTransaction<T>(work: (tx: Database) => Promise<T>): Promise<T> {
  return await withClient(probe.url, async (client) =>
    createDatabase(client).transaction(async (tx) => work(tx)),
  );
}

/** A fresh Stack, so no assertion can see another case's rows. */
async function freshStack(label: string): Promise<string> {
  return await onDatabase((client) => newStack(client, `${label}-${randomUUID().slice(0, 8)}`));
}

/**
 * One persist call, in its own transaction and therefore at its own `now()`.
 *
 * The whole result is returned, not the bare count: the write also reports the blocks a grave
 * judgement opened, and a helper that dropped half of an answer would make this suite blind to the
 * half the compile route refuses on.
 */
async function persist(
  stackId: string,
  findings: readonly ContradictionFindingInput[],
  evidenceFingerprint: string,
): Promise<PersistedContradictionFindings> {
  return await inTransaction((tx) =>
    persistContradictionFindings(tx, stackId, findings, evidenceFingerprint),
  );
}

/** The Stack's stored findings, read back through the public reader. */
async function stored(stackId: string): Promise<readonly StoredContradictionFinding[]> {
  return await inTransaction((tx) => readContradictionFindings(tx, stackId));
}

/** The only row of a list, or a failure saying the list did not hold exactly one. */
function only<T>(rows: readonly T[]): T {
  const [row] = rows;
  if (row === undefined) throw new Error("expected one stored row, found none");
  return row;
}

/** What `work` threw, or `undefined` when it returned — the error read as a value, not re-raised. */
async function rejectionOf(work: () => Promise<unknown>): Promise<Error | undefined> {
  try {
    await work();
    return undefined;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

/** The row a resolution left behind, as the database answers it once the attempt is over. */
type ResolutionRow = { readonly status: string; readonly resolved_at: string | null; readonly runs: number };

/**
 * Resolve a finding whose stored `column` holds `bad`, and report what the DATABASE kept.
 *
 * The refusal is caught INSIDE the resolution's transaction, so the callback resolves and that
 * transaction COMMITS: a write sent before the refusal is then durable, and the read below happens
 * outside it. Reading inside instead would let a rollback hide the defect, and a write that
 * committed before an uncaught throw cannot be hidden at all.
 *
 * @param column - One of the three columns `asStoredFinding` narrows onto a closed vocabulary.
 * @param bad - A value absent from that column's vocabulary, seeded by raw SQL: no column carries
 *   a check constraint, so this is the hand-edited row the read path has to refuse.
 * @returns The error the attempt raised, and the row as the database holds it afterwards.
 */
async function refusedResolution(
  column: string,
  bad: string,
): Promise<{ readonly thrown: Error | undefined; readonly row: ResolutionRow | undefined }> {
  const stackId = await freshStack(`resolution-${column}`);
  expect((await persist(stackId, [FINDING], FINGERPRINT_ONE)).persisted).toBe(1);
  await onDatabase((client) =>
    client`update kg_contradiction_findings set ${client(column)} = ${bad} where stack_id = ${stackId}`,
  );
  const thrown = await inTransaction((tx) =>
    rejectionOf(() => resolveContradictionFinding(tx, stackId, FINDING.id, "keep_both")),
  );
  const [row] = await onDatabase((client) =>
    client<ResolutionRow[]>`
      select status, resolved_at, runs from kg_contradiction_findings where stack_id = ${stackId}`,
  );
  return { thrown, row };
}

/** One Stack's entity rows, as the database stores them: what an upgrade must not rewrite. */
async function entityRows(stackId: string): Promise<readonly { id: string; name: string; type: string }[]> {
  return await onDatabase(async (client) =>
    client<{ id: string; name: string; type: string }[]>`
      select id, name, type from ontology_entities where stack_id = ${stackId} order by id`,
  );
}

/** The columns of the findings table, sorted, or an empty list when it does not exist. */
async function storedColumns(): Promise<string[]> {
  const columns = await onDatabase(async (client) =>
    client<{ column_name: string }[]>`
      select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'kg_contradiction_findings'`,
  );
  return columns.map((row) => row.column_name).sort();
}

/**
 * One finding assessed, then assessed again at a LATER instant.
 *
 * `now()` is the transaction timestamp, so a second instant needs a second transaction; a real
 * clock separates two transactions without a sleep long enough to slow the suite.
 *
 * @param stackId - The Stack to assess in.
 * @returns The row as the first assessment left it, and as the second one did.
 */
async function assessTwice(
  stackId: string,
): Promise<{ first: StoredContradictionFinding; second: StoredContradictionFinding }> {
  expect((await persist(stackId, [FINDING], FINGERPRINT_ONE)).persisted).toBe(1);
  const first = only(await stored(stackId));
  await onDatabase((client) => client`select pg_sleep(0.01)`);
  expect((await persist(stackId, [JUDGED_AGAIN], FINGERPRINT_TWO)).persisted).toBe(1);
  return { first, second: only(await stored(stackId)) };
}

describe("what a re-assessment does to a stored finding", () => {
  it("keeps one row when a finding is assessed twice, counting the second run", async () => {
    const stackId = await freshStack("findings-idempotent");
    const { first, second } = await assessTwice(stackId);

    const rows = await stored(stackId);
    expect(rows.length).toBe(1);
    expect(second.findingId).toBe(FINDING.id);
    expect(second.stackId).toBe(stackId);
    // The REMINDER is counted, not erased.
    expect(second.runs).toBe(2);
    // The first sighting is history and never moves; the last sighting is what advanced.
    expect(second.firstSeenAt).toBe(first.firstSeenAt);
    expect(second.lastSeenAt > first.lastSeenAt).toBe(true);
    expect(second.status).toBe("reported");
  });
});

describe("what a re-assessment preserves", () => {
  it("writes every finding of one assessment, answering how many it wrote", async () => {
    const stackId = await freshStack("findings-batch");

    expect((await persist(stackId, [FINDING, OTHER_FINDING], FINGERPRINT_ONE)).persisted).toBe(2);
    // The read is ordered by finding id in code units, so the same rows keep the same order on
    // every host rather than following the server's collation.
    expect((await stored(stackId)).map((row) => row.findingId)).toEqual([
      FINDING.id,
      OTHER_FINDING.id,
    ]);
  });

  it("re-judges the content and the evidence reference, leaving the rule and the axis alone", async () => {
    const stackId = await freshStack("findings-rejudged");
    const { second } = await assessTwice(stackId);

    expect(second.rule).toBe(FINDING.rule);
    expect(second.threat).toBe("HIGH");
    expect(second.tier).toBe("provider-judgement");
    expect(second.class).toBe("relationship");
    expect(second.subject).toBe(FINDING.subject);
    // The verdict's own words follow the latest assessment.
    expect(second.message).toBe(JUDGED_AGAIN.message);
    // And so does the judgement it recorded, which is the half the row used to lose entirely (S3).
    expect([second.confidence, second.classification, second.severityBand]).toEqual([
      JUDGED_AGAIN.confidence,
      FINDING.classification,
      FINDING.severityBand,
    ]);
    expect(second.explanation).toBe(FINDING.explanation);
    // The evidence reference follows the graph that was judged.
    expect(second.evidenceFingerprint).toBe(FINGERPRINT_TWO);
  });

  it("never overwrites the status a row already carries", async () => {
    const stackId = await freshStack("findings-status");
    await persist(stackId, [FINDING], FINGERPRINT_ONE);
    await onDatabase(
      (client) => client`
        update kg_contradiction_findings set status = 'accepted' where stack_id = ${stackId}`,
    );

    await persist(stackId, [JUDGED_AGAIN], FINGERPRINT_TWO);

    const row = only(await stored(stackId));
    expect(row.status).toBe("accepted");
    expect(row.runs).toBe(2);
  });
});

describe("the Stack scope of a stored finding", () => {
  it("keeps one Stack's findings out of another's read and out of its key", async () => {
    const one = await freshStack("findings-scoped-a");
    const other = await freshStack("findings-scoped-b");

    // The SAME finding id in two Stacks: two disagreements, so two rows.
    await persist(one, [FINDING], FINGERPRINT_ONE);
    await persist(other, [FINDING], FINGERPRINT_ONE);

    expect(only(await stored(one)).stackId).toBe(one);
    expect(only(await stored(other)).stackId).toBe(other);
  });

  it("takes a Stack's findings with it when the Stack is deleted", async () => {
    const doomed = await freshStack("findings-cascade-a");
    const keeper = await freshStack("findings-cascade-b");
    await persist(doomed, [FINDING], FINGERPRINT_ONE);
    await persist(keeper, [FINDING], FINGERPRINT_ONE);

    await onDatabase((client) => client`delete from stacks where id = ${doomed}`);

    expect(await stored(doomed)).toEqual([]);
    expect(only(await stored(keeper)).findingId).toBe(FINDING.id);
  });
});

describe("the migration that creates the findings table", () => {
  it("applies to a database that already holds rows without rewriting a single one", async () => {
    const stackId = await freshStack("findings-upgrade");
    await onDatabase(async (client) => {
      await twoEntities(client, stackId, ["Gateway", "Edge"]);
      // The upgrade scenario: a database created BEFORE this table existed. The per-run database
      // already has it from the `schema.sql` mirror, so the table is dropped to reach the shape an
      // operator's database actually has, and this suite's own database is the only one affected.
      // `cascade` because the quarantine tables reference `(stack_id, finding_id)`: the upgrade below
      // recreates them, which is exactly the path an operator takes.
      await client.unsafe("drop table if exists kg_contradiction_findings cascade");
    });

    const rowsBefore = await entityRows(stackId);
    await onDatabase((client) => client.unsafe(UPGRADE_SQL));
    expect(await storedColumns()).toEqual(EXACT_COLUMNS);
    expect(await entityRows(stackId)).toEqual(rowsBefore);

    // A second application is a no-op: every statement is `if not exists` or `drop ... if exists`.
    await onDatabase((client) => client.unsafe(UPGRADE_SQL));
    expect(await storedColumns()).toEqual(EXACT_COLUMNS);
    expect(await entityRows(stackId)).toEqual(rowsBefore);

    // And the table the migration created is the one the store writes, so the whole path works.
    await persist(stackId, [FINDING], FINGERPRINT_ONE);
    expect(only(await stored(stackId)).findingId).toBe(FINDING.id);
  });
});

describe("the prose payload a prose finding carries", () => {
  it("serves a KG finding with exactly its 21 keys in order and no prose key", async () => {
    const stackId = await freshStack("findings-kg-keys");
    await persist(stackId, [FINDING], FINGERPRINT_ONE);

    const row = only(await stored(stackId));
    expect(Object.keys(row)).toEqual(SERVED_KEYS);
    expect("prose" in row).toBe(false);
  });

  it("appends prose LAST on a prose finding, after the same 21 keys", async () => {
    const stackId = await freshStack("findings-prose-keys");
    await persist(stackId, [PROSE_FINDING], FINGERPRINT_ONE);

    expect(Object.keys(only(await stored(stackId)))).toEqual([...SERVED_KEYS, "prose"]);
  });

  it("round-trips a prose finding and every field of its prose object", async () => {
    const stackId = await freshStack("findings-prose-roundtrip");
    await persist(stackId, [PROSE_FINDING], FINGERPRINT_ONE);

    const row = only(await stored(stackId));
    expect([row.rule, row.class, row.tier, row.threat]).toEqual([
      "prose-contradiction",
      "prose",
      "provider-judgement",
      "MEDIUM",
    ]);
    expect([row.classification, row.severityBand]).toEqual(["contradicted", "moderate"]);
    expect(row.prose).toEqual(PROSE_FINDING.prose);
  });
});

describe("the stored prose value the reader validates", () => {
  it("accepts class prose beside entity and relationship", async () => {
    const stackId = await freshStack("findings-class-prose");
    await persist(stackId, [FINDING, PROSE_FINDING], FINGERPRINT_ONE);

    const rows = await stored(stackId);
    expect(rows.map((row) => [row.findingId, row.class])).toEqual([
      [FINDING.id, "relationship"],
      [PROSE_FINDING.id, "prose"],
    ]);
    const [first] = rows;
    expect(first?.prose).toBeUndefined();
  });

  it("drops an unusable stored value and keeps only the six known, well-typed keys", async () => {
    const stackId = await freshStack("findings-prose-shape");
    await persist(stackId, [PROSE_FINDING], FINGERPRINT_ONE);
    // `client.json` marks each value as jsonb: a pre-stringified parameter makes the driver cache
    // the inferred type and double-encode the second write.
    await onDatabase(
      (client) => client`
        update kg_contradiction_findings set prose = ${client.json("not an object")}
        where stack_id = ${stackId}`,
    );
    expect("prose" in only(await stored(stackId))).toBe(false);

    await onDatabase(
      (client) => client`
        update kg_contradiction_findings
        set prose = ${client.json({ page: "kept", line: "bad", unknown: 1 })}
        where stack_id = ${stackId}`,
    );
    expect(only(await stored(stackId)).prose).toEqual({ page: "kept" });
  });
});

describe("the prose finding's own lifecycle", () => {
  it("is never retired by the auto_retired sweep", async () => {
    const stackId = await freshStack("findings-prose-sweep");
    await persist(stackId, [PROSE_FINDING], FINGERPRINT_ONE);

    await inTransaction((tx) => retireStaleContradictionFindings(tx, stackId));

    expect(only(await stored(stackId)).status).toBe("reported");
  });
});

describe("a stored row whose own column vocabulary cannot interpret", () => {
  it.each([
    ["threat", "CRITICAL"],
    ["tier", "model-guess"],
    ["class", "attribute"],
  ])("refuses a bad %s before the resolution has written anything", async (column, bad) => {
    const { thrown, row } = await refusedResolution(column, bad);
    expect(thrown?.message).toContain(`kg_contradiction_findings.${column} holds "${bad}"`);
    expect(row?.status).toBe("reported");
    expect(row?.resolved_at).toBeNull();
    expect(row?.runs).toBe(1);
  });
});
