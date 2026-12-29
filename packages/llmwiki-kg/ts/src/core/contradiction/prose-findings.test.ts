/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/prose-findings.test.ts
 * @description S2, S3, Q4, Q9 (A1): the prose gate and the finding a kept prose pair emits — the
 * MEDIUM axes, the identity `deriveFindingId` hashes, the `prose` detail and the resolved
 * documentId — and the stored finding's lifecycle at the store and HTTP boundaries: a
 * re-assessment keeps one row and bumps `runs`, and a prose `refuted` verdict flips the row with
 * no event, no retired edge and no edit to the wiki page or cited source row.
 *
 * WHY THE GATE IS MEASURED SEPARATELY FROM `keepsFinding`. The prose verdict is its own three-way
 * vocabulary (`supported` / `contradicted` / `insufficient_evidence`), not a `SemanticClassification`,
 * so the KG gate cannot answer for it: `SUPPORTED` and `INSUFFICIENT_EVIDENCE` must never become a
 * finding even at confidence 1, and `CONTRADICTED` below 0.7 must not either. The id assertions
 * prove identity comes from the candidate tuple alone: two judgements differing only in confidence
 * carry one id, and moving the claim one line moves it.
 *
 * WHY THE REFUTE CASES LIVE HERE. `routes/stacks-contradictions-refute.test.ts` already sits at
 * 377 of its 399 code-line budget, and the prose refuted verdict is a property of the prose
 * finding this module defines; the HTTP route is exercised through the fixture's own database and
 * the real `/stacks` router, so the 422 mapping and the untouched rows are asserted end to end.
 */
import { createEventStore } from "@repo/foundation/graph-events";
import { sql } from "drizzle-orm";
import express from "express";
import type { Express } from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import type { ProseCandidate } from "@repo/foundation/prose-candidates-port";
import { createRequireApiKey } from "../../auth.js";
import { parseConfig } from "../../config.js";
import { createRequestTransactionWrapper } from "../../db.js";
import { registerDocumentRow } from "../document-consolidation.js";
import { deriveFindingId } from "../lint/finding-id.js";
import type { KgFinding } from "../lint/findings.js";
import { persistContradictionFindings } from "../lint/contradiction-store.js";
import { KG_PROSE_CONTRADICTION_RULE } from "../lint/prose-contradiction-rule.js";
import { bindTenant } from "../stack_resolver.js";
import { createStacksRouter } from "../../routes/stacks.js";
import { withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../../testing/kg-axis-suite.js";
import {
  PROSE_CONTRADICTED_CLASSIFICATION,
  PROSE_SEVERITY_BAND,
  buildProseFinding,
  keepsProseFinding,
} from "./prose-findings.js";

/** One candidate as the wiki reader emits it. */
const CANDIDATE: ProseCandidate = {
  pageSlug: "policy",
  pageLine: 7,
  pageSourceIdentity: null,
  claimText: "The rule holds.",
  claimHash: "b023d6f70e6d62a4",
  citedFile: "notes.md",
  citation: "notes.md:5-6",
  lineStart: 5,
  lineEnd: 6,
  spanText: "alpha\nbeta",
  citedSourceIdentity: "https://prose.test/notes",
  contentHash: "hash-notes",
};

/** The ground a prose refutation states: reason and actor are validated at the boundary. */
const GROUND = { reason: "the cited span supports the claim", actor: "reviewer@example.test" };

/** The cited source identity the seeded wiki rows and the cited document share. */
const PROSE_SOURCE = "prose-refute/notes.md";

/** The candidate the boundary cases persist, citing the seeded source row. */
const BOUNDARY_CANDIDATE: ProseCandidate = { ...CANDIDATE, citedSourceIdentity: PROSE_SOURCE };

/** A contradicted judgement at the given confidence. */
function contradicted(confidence: number): { classification: "contradicted"; confidence: number } {
  return { classification: "contradicted", confidence };
}

/** The minimal KgFinding whose content `deriveFindingId` hashes for this finding. */
function idContentOf(finding: ReturnType<typeof buildProseFinding>): KgFinding {
  return {
    rule: finding.rule,
    severity: finding.severity,
    tier: finding.tier,
    class: finding.class,
    subject: finding.subject,
    message: finding.message,
    engine: "semantic",
    assumption: "open-world",
  };
}

describe("the prose gate", () => {
  it("keeps only a contradicted judgement at or above the 0.7 floor", () => {
    expect(keepsProseFinding(contradicted(0.7))).toBe(true);
    expect(keepsProseFinding(contradicted(0.69))).toBe(false);
    expect(keepsProseFinding({ classification: "supported", confidence: 0.99 })).toBe(false);
    expect(
      keepsProseFinding({ classification: "insufficient_evidence", confidence: 0.99 }),
    ).toBe(false);
    expect(keepsProseFinding(contradicted(0.5), 0.5)).toBe(true);
  });
});

describe("the axes and identity of a kept prose finding", () => {
  it("carries the prose axes, a MEDIUM threat and the identity derived from the candidate", () => {
    const finding = buildProseFinding({
      stackId: "stack-1",
      candidate: CANDIDATE,
      judgement: contradicted(0.86),
    });

    expect(finding).toMatchObject({
      rule: "prose-contradiction",
      class: "prose",
      tier: "provider-judgement",
      threat: "MEDIUM",
      severity: "warning",
      classification: PROSE_CONTRADICTED_CLASSIFICATION,
      severityBand: PROSE_SEVERITY_BAND,
      confidence: 0.86,
      affectedRows: [],
      documentId: null,
    });
    expect(finding.id).toBe(deriveFindingId("stack-1", idContentOf(finding), 0));
    expect(finding.id).toMatch(/^kgf:[0-9a-f]{16}$/);
    expect(finding.subject).toBe('["policy",7,"notes.md",5,6,"b023d6f70e6d62a4"]');
    expect(finding.message).toContain("policy:7");
    expect(finding.message).toContain("notes.md");
    expect(finding.explanation).toContain("contradicted");
  });
});

it("keeps one stable id whatever the confidence says, and moves it with the page line", () => {
  const low = buildProseFinding({
    stackId: "stack-1",
    candidate: CANDIDATE,
    judgement: contradicted(0.71),
  });
  const high = buildProseFinding({
    stackId: "stack-1",
    candidate: CANDIDATE,
    judgement: contradicted(0.99),
  });
  const moved = buildProseFinding({
    stackId: "stack-1",
    candidate: { ...CANDIDATE, pageLine: 8 },
    judgement: contradicted(0.99),
  });

  expect(low.id).toBe(high.id);
  expect(low.explanation).not.toBe(high.explanation);
  expect(moved.id).not.toBe(high.id);
});

describe("the prose detail and the threat ceiling", () => {
  it("carries the page, line, claim, citation and fragment in prose, and the resolved documentId", () => {
    const finding = buildProseFinding({
      stackId: "stack-1",
      candidate: CANDIDATE,
      judgement: contradicted(0.86),
      documentId: "doc-uuid",
    });

    expect(finding.documentId).toBe("doc-uuid");
    expect(finding.prose).toEqual({
      documentId: "doc-uuid",
      page: "policy",
      line: 7,
      claim: "The rule holds.",
      citation: "notes.md:5-6",
      fragment: "alpha\nbeta",
    });
  });

  it("never raises a prose finding above MEDIUM, even at certainty", () => {
    const finding = buildProseFinding({
      stackId: "stack-1",
      candidate: CANDIDATE,
      judgement: contradicted(1),
    });

    expect(finding.threat).toBe("MEDIUM");
    expect(finding.severity).toBe("warning");
  });
});

/** A minimal `/stacks` app over the fixture's database handle, with JSON bodies parsed. */
const stacksApp = (fixture: KgAxisFixture): Express =>
  express()
    .use(express.json())
    .use("/stacks", createStacksRouter({
      wrap: createRequestTransactionWrapper(fixture.db),
      apiKey: createRequireApiKey(parseConfig({})),
    }));

/** POST one body to the resolve route of a named finding. */
function postRefute(
  fixture: KgAxisFixture,
  findingId: string,
  body: Record<string, unknown>,
): request.Test {
  return request(stacksApp(fixture))
    .post(`/stacks/${fixture.stackId}/contradictions/${findingId}/resolve`)
    .send(body);
}

/** One seeded world: the emitted prose finding's id and the cited `stack_documents` row. */
interface ProseWorld {
  readonly findingId: string;
  readonly documentId: string;
}

/** Seed one wiki page, its cited source row and the prose finding emitted from the candidate. */
async function seedProseWorld(fixture: KgAxisFixture): Promise<ProseWorld> {
  const documentId = await fixture.db.transaction(async (tx) => {
    const id = await registerDocumentRow(tx, {
      stackId: fixture.stackId,
      source: PROSE_SOURCE,
      body: "alpha\nbeta",
      title: "notes.md",
    });
    await bindTenant(tx, fixture.stackId, null);
    await tx.execute(sql`
      insert into wiki.source_documents
        (stack_id, source_identity, title, filename, content, content_hash, size_bytes)
      values (${fixture.stackId}, ${PROSE_SOURCE}, 'notes.md', 'notes.md', ${"alpha\nbeta"},
              'hash-notes', 10)`);
    await tx.execute(sql`
      insert into wiki.pages (stack_id, page_directory, slug, title, source_identity, body)
      values (${fixture.stackId}, 'concepts', 'policy', 'Policy', ${PROSE_SOURCE},
              'The rule holds. ^[notes.md:5-6]')`);
    return id;
  });
  const finding = buildProseFinding({
    stackId: fixture.stackId,
    candidate: BOUNDARY_CANDIDATE,
    judgement: contradicted(0.86),
    documentId,
  });
  await fixture.db.transaction(async (tx) => {
    await persistContradictionFindings(tx, fixture.stackId, [finding], "ev1:0000000000000000", documentId);
  });
  return { findingId: finding.id, documentId };
}

/** Persist the same prose finding again at another confidence, as a re-assessment would. */
async function rePersist(fixture: KgAxisFixture, documentId: string): Promise<void> {
  const finding = buildProseFinding({
    stackId: fixture.stackId,
    candidate: BOUNDARY_CANDIDATE,
    judgement: contradicted(0.91),
    documentId,
  });
  await fixture.db.transaction(async (tx) => {
    await persistContradictionFindings(
      tx,
      fixture.stackId,
      [finding],
      "ev1:1111111111111111",
      documentId,
    );
  });
}

/** One stored finding as its own json text, for exact unchanged comparisons. */
async function rowJsonOf(fixture: KgAxisFixture, findingId: string): Promise<string> {
  const rows = await fixture.client<{ row: string }[]>`
    select row_to_json(f)::text as row from kg_contradiction_findings f
    where f.stack_id = ${fixture.stackId} and f.finding_id = ${findingId}`;
  return rows[0]?.row ?? "";
}

/** One stored finding parsed, for field-level assertions. */
async function rowOf(
  fixture: KgAxisFixture,
  findingId: string,
): Promise<Record<string, unknown>> {
  return JSON.parse(await rowJsonOf(fixture, findingId)) as Record<string, unknown>;
}

/** The Stack's wiki page rows and cited source document rows, serialised for comparison. */
async function wikiSnapshotOf(fixture: KgAxisFixture): Promise<string> {
  return await fixture.db.transaction(async (tx) => {
    await bindTenant(tx, fixture.stackId, null);
    const pages = await tx.execute<{ row: string }>(sql`
      select row_to_json(p)::text as row from wiki.pages p
      where p.stack_id = ${fixture.stackId} order by p.slug`);
    const docs = await tx.execute<{ row: string }>(sql`
      select row_to_json(d)::text as row from wiki.source_documents d
      where d.stack_id = ${fixture.stackId} order by d.source_identity`);
    return JSON.stringify([pages.map((row) => row.row), docs.map((row) => row.row)]);
  });
}

/** The Stack log's total length and any refutation-shaped event types it carries. */
async function logShapeOf(
  fixture: KgAxisFixture,
): Promise<{ readonly total: number; readonly refute: readonly string[] }> {
  const entries = await createEventStore(fixture.db).readFrom<Record<string, unknown>>(
    fixture.stackId,
    "kg",
    "0",
  );
  const refute = entries
    .map((entry) => entry.eventType)
    .filter((type) => type === "ResolutionRecorded" || type === "EdgeRetired");
  return { total: entries.length, refute };
}

/** Every relationship row's retired mark of the Stack, in id order. */
async function retiredMarksOf(fixture: KgAxisFixture): Promise<readonly (string | null)[]> {
  const rows = await fixture.client<{ retired: string | null }[]>`
    select retired_at::text as retired from ontology_relationships
    where stack_id = ${fixture.stackId} order by id`;
  return rows.map((row) => row.retired);
}

it("refutes a prose finding with no event, no retired edge and no wiki edit (A1)", async () => {
  await withKgAxisFixture("prose-refute-a1", async (fixture) => {
    const world = await seedProseWorld(fixture);
    const entityIds = await fixture.entities([{ name: "Alpha" }, { name: "Beta" }]);
    await fixture.relationships(entityIds, [["RELATES_TO", 0, 1]]);
    const wikiBefore = await wikiSnapshotOf(fixture);
    const logBefore = await logShapeOf(fixture);
    const marksBefore = await retiredMarksOf(fixture);

    const response = await postRefute(fixture, world.findingId, { status: "refuted", ...GROUND });
    expect(response.status).toBe(200);
    const body = response.body as Record<string, unknown>;
    expect(Object.keys(body)).toEqual([
      "outcome", "findingId", "status", "reason", "resolvedAt", "message", "refutedRelationshipIds",
      "refutedSourceDocumentIds",
    ]);
    expect(body["outcome"]).toBe("resolved");
    expect(body["status"]).toBe("refuted");
    expect(body["refutedRelationshipIds"]).toEqual([]);
    expect(body["refutedSourceDocumentIds"]).toEqual([world.documentId]);
    const row = await rowOf(fixture, world.findingId);
    expect(row["status"]).toBe("refuted");
    expect(row["resolved_at"]).not.toBeNull();
    expect(await logShapeOf(fixture)).toEqual(logBefore);
    expect(await retiredMarksOf(fixture)).toEqual(marksBefore);
    expect(await wikiSnapshotOf(fixture)).toBe(wikiBefore);
  });
});

it("refuses a non-empty refutedBy on a prose finding 422, changing nothing", async () => {
  await withKgAxisFixture("prose-refute-refutedby", async (fixture) => {
    const world = await seedProseWorld(fixture);
    const rowBefore = await rowJsonOf(fixture, world.findingId);
    const logBefore = await logShapeOf(fixture);
    const wikiBefore = await wikiSnapshotOf(fixture);

    const response = await postRefute(fixture, world.findingId, {
      status: "refuted",
      ...GROUND,
      refutedBy: ["99999999-9999-4999-8999-999999999999"],
    });
    expect(response.status).toBe(422);
    const detail = (response.body as { detail: string }).detail;
    expect(detail).toContain("not_an_affected_relationship");
    expect(await rowJsonOf(fixture, world.findingId)).toBe(rowBefore);
    expect(await logShapeOf(fixture)).toEqual(logBefore);
    expect(await wikiSnapshotOf(fixture)).toBe(wikiBefore);
  });
});

it("still requires a non-blank reason and actor for a prose refutation", async () => {
  await withKgAxisFixture("prose-refute-ground", async (fixture) => {
    const world = await seedProseWorld(fixture);
    const rowBefore = await rowJsonOf(fixture, world.findingId);

    const response = await postRefute(fixture, world.findingId, {
      status: "refuted",
      reason: "   ",
      actor: GROUND.actor,
    });
    expect(response.status).toBe(422);
    expect(await rowJsonOf(fixture, world.findingId)).toBe(rowBefore);
  });
});

it("keeps one prose row across re-assessments and never resets a refuted status", async () => {
  await withKgAxisFixture("prose-refute-rerun", async (fixture) => {
    const world = await seedProseWorld(fixture);
    const first = await rowOf(fixture, world.findingId);
    await rePersist(fixture, world.documentId);
    const second = await rowOf(fixture, world.findingId);
    expect(second["runs"]).toBe((first["runs"] as number) + 1);
    expect(second["first_seen_at"]).toBe(first["first_seen_at"]);
    expect(second["status"]).toBe("reported");

    await postRefute(fixture, world.findingId, { status: "refuted", ...GROUND }).expect(200);
    await rePersist(fixture, world.documentId);
    const after = await rowOf(fixture, world.findingId);
    expect(after["status"]).toBe("refuted");
    expect(after["runs"]).toBe((second["runs"] as number) + 1);
    expect(after["first_seen_at"]).toBe(first["first_seen_at"]);
  });
});

it("stores the emitted finding under the prose rule with its prose object", async () => {
  await withKgAxisFixture("prose-finding-stored", async (fixture) => {
    const world = await seedProseWorld(fixture);
    const stored = await rowOf(fixture, world.findingId);
    expect(stored).toMatchObject({
      finding_id: world.findingId,
      rule: KG_PROSE_CONTRADICTION_RULE,
      class: "prose",
      threat: "MEDIUM",
      tier: "provider-judgement",
      classification: "contradicted",
      severity_band: "moderate",
      document_id: world.documentId,
    });
  });
});
