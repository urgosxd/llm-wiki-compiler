/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/t4-probe.test.ts
 * @description Independent T4 probes (S2, S3, S6): judgement budget/gate/boundaries, the MEDIUM
 * finding shape, and the prose `refuted` A1 verdict at the HTTP boundary with byte-identical rows.
 *
 * ## Why these probes are phrased this way
 *
 * Every case measures an observable the T4 brief names: the 0.7/0.699 gate boundary with
 * SUPPORTED/INSUFFICIENT_EVIDENCE at 1.0; one call per unique pair under an ambient env that would
 * cap at 1 if it were read; the cache key covering claimHash + contentHash + model with zero calls
 * on a second pass; the English choice question over the three labels with the source-language
 * instruction and a claim+citedSpan state; malformed or missing answers rejecting without a
 * finding; an always-MEDIUM finding at confidence 1.0 with a stable id that moves with the page
 * line; the prose `refuted` A1 verdict (200, 8 keys, no log event, wiki rows byte-identical); the
 * 422 refusals leaving row and log unchanged; the KG invariants (zero-side 409, one-side still
 * retiring and logging); and the reader's 22-key prose row with `prose` LAST beside the 21-key KG
 * row. No vendor is called: every judgement runs on `ScriptedJevClient`.
 */
import { createEventStore } from "@repo/foundation/graph-events";
import type { ProseCandidate } from "@repo/foundation/prose-candidates-port";
import { proseCandidateClaimHash } from "@repo/foundation/prose-candidates-port";
import { sql } from "drizzle-orm";
import express from "express";
import type { Express } from "express";
import request from "supertest";
import { expect, it } from "vitest";

import { createRequireApiKey } from "../../auth.js";
import { parseConfig } from "../../config.js";
import { createRequestTransactionWrapper } from "../../db.js";
import { payloadOf } from "../../mcp-harness.js";
import { listContradictions } from "../../mcp/contradictions.js";
import { createStacksRouter } from "../../routes/stacks.js";
import { withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../../testing/kg-axis-suite.js";
import { ScriptedJevClient, choiceAnswer, vendorResponse } from "../jev/doubles.js";
import type { JevDecisionResponse } from "../jev/types.js";
import {
  consolidateEntityRows,
  consolidateRelationshipRowsDetailed,
  registerDocumentRow,
} from "../document-consolidation.js";
import { edge, node } from "../kg-events/shadow-emission-harness.js";
import { deriveFindingId } from "../lint/finding-id.js";
import type { ContradictionFindingInput } from "../lint/contradiction-store.js";
import { persistContradictionFindings } from "../lint/contradiction-store.js";
import { KG_PROSE_CONTRADICTION_RULE } from "../lint/prose-contradiction-rule.js";
import { bindTenant } from "../stack_resolver.js";
import {
  PROSE_JUDGEMENT_LABELS,
  PROSE_JUDGEMENT_QUESTION_ID,
  assessProseCandidates,
} from "../semantic/prose-assess.js";
import type { ProseAssessmentInput } from "../semantic/prose-assess.js";
import { buildProseFinding } from "./prose-findings.js";
import type { ProseJudgement } from "./prose-findings.js";

/** The default candidate the probes judge: the Spanish claim the fixture page carries. */
const BASE_CANDIDATE: ProseCandidate = {
  pageSlug: "policy",
  pageLine: 3,
  pageSourceIdentity: null,
  claimText: "La regla se cumple.",
  claimHash: proseCandidateClaimHash("La regla se cumple.", "linea uno\nlinea dos"),
  citedFile: "notes.md",
  citation: "notes.md:4-5",
  lineStart: 4,
  lineEnd: 5,
  spanText: "linea uno\nlinea dos",
  citedSourceIdentity: "src/notes.md",
  contentHash: "h1",
};

/** One candidate, optionally with fields changed; a changed claim re-hashes the pair. */
function candidate(overrides: Partial<ProseCandidate> = {}): ProseCandidate {
  const claimText = overrides.claimText ?? BASE_CANDIDATE.claimText;
  const spanText = overrides.spanText ?? BASE_CANDIDATE.spanText;
  const claimHash = proseCandidateClaimHash(claimText, spanText);
  return { ...BASE_CANDIDATE, claimText, spanText, claimHash, ...overrides };
}

/** One scripted vendor response for the prose choice question. */
function answer(label: string, confidence: number): JevDecisionResponse {
  const spread = Object.fromEntries(PROSE_JUDGEMENT_LABELS.map((entry) => [entry, 0.05]));
  const probabilities = { ...spread, [label]: confidence };
  return vendorResponse({
    [PROSE_JUDGEMENT_QUESTION_ID]: choiceAnswer(label, probabilities, confidence),
  });
}

/** Run one prose pass with the fixture Stack and model filled in. */
function assess(
  client: ScriptedJevClient,
  candidates: readonly ProseCandidate[],
  extra: Partial<ProseAssessmentInput> = {},
): ReturnType<typeof assessProseCandidates> {
  return assessProseCandidates({
    client,
    model: "jev-test",
    stackId: "stack-1",
    candidates,
    ...extra,
  });
}

/** Set env vars for one case and restore the previous values afterwards. */
async function withEnv(values: Record<string, string>, body: () => Promise<void>): Promise<void> {
  const keys = Object.keys(values);
  const before = keys.map((key) => [key, process.env[key]] as const);
  for (const key of keys) process.env[key] = values[key];
  try {
    await body();
  } finally {
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/** A `/stacks` app over the fixture's database handle, with JSON bodies parsed. */
function stacksAppOf(fixture: KgAxisFixture): Express {
  const app = express();
  app.use(express.json());
  const router = createStacksRouter({
    wrap: createRequestTransactionWrapper(fixture.db),
    apiKey: createRequireApiKey(parseConfig({})),
  });
  app.use("/stacks", router);
  return app;
}

/** POST one resolve body to a finding. */
function postResolve(
  fixture: KgAxisFixture,
  id: string,
  body: Record<string, unknown>,
): request.Test {
  return request(stacksAppOf(fixture))
    .post(`/stacks/${fixture.stackId}/contradictions/${id}/resolve`)
    .send(body);
}

/** One findings row as its own JSON text. */
async function storedRowJson(fixture: KgAxisFixture, id: string): Promise<string> {
  const rows = await fixture.client<{ row: string }[]>`
    select to_jsonb(f)::text as row
      from kg_contradiction_findings as f
     where f.stack_id = ${fixture.stackId}
       and f.finding_id = ${id}`;
  return rows[0]?.row ?? "";
}

/** Seed one stack document plus the wiki page and cited source the prose finding names. */
async function seedProbeWorld(
  fixture: KgAxisFixture,
): Promise<{ readonly docId: string; readonly probeCandidate: ProseCandidate }> {
  const docId = await fixture.db.transaction(async (tx) => {
    const id = await registerDocumentRow(tx, {
      stackId: fixture.stackId,
      source: "probe/notes.md",
      body: "linea uno\nlinea dos",
      title: "notes.md",
    });
    await bindTenant(tx, fixture.stackId, null);
    await tx.execute(sql`
      insert into wiki.source_documents
        (stack_id, source_identity, title, filename, content, content_hash, size_bytes)
      values (${fixture.stackId}, 'probe/notes.md', 'notes.md', 'notes.md', ${"linea uno\nlinea dos"}, 'h1', 21)`);
    await tx.execute(sql`
      insert into wiki.pages (stack_id, page_directory, slug, title, source_identity, body)
      values (${fixture.stackId}, 'concepts', 'policy', 'Policy', 'probe/notes.md', 'La regla se cumple. ^[notes.md:4-5]')`);
    return id;
  });
  return { docId, probeCandidate: candidate({ citedSourceIdentity: "probe/notes.md" }) };
}

/** Every wiki page and cited source row, serialised for an exact comparison. */
async function wikiRowsSnapshot(fixture: KgAxisFixture): Promise<string> {
  return await fixture.db.transaction(async (tx) => {
    await bindTenant(tx, fixture.stackId, null);
    const rows = await tx.execute<{ snapshot: unknown }>(sql`
      select json_build_object(
        'pages', (select json_agg(json_build_object(
                    'slug', slug, 'title', title, 'source_identity', source_identity,
                    'body', body, 'updated_at', updated_at::text) order by slug)
                  from wiki.pages where stack_id = ${fixture.stackId}),
        'docs', (select json_agg(json_build_object(
                   'source_identity', source_identity, 'filename', filename, 'content', content,
                   'content_hash', content_hash, 'changed_at', changed_at::text,
                   'retracted_at', retracted_at::text) order by source_identity)
                 from wiki.source_documents where stack_id = ${fixture.stackId})
      ) as snapshot`);
    return JSON.stringify(rows[0]?.snapshot ?? null);
  });
}

/** Every event type the Stack's log holds, in order. */
async function logEventTypes(fixture: KgAxisFixture): Promise<readonly string[]> {
  const stream = await createEventStore(fixture.db).readFrom<Record<string, unknown>>(
    fixture.stackId,
    "kg",
    "0",
  );
  return stream.map((event) => event.eventType);
}

/** Persist one prose finding built from the fixture world. */
async function seedProse(fixture: KgAxisFixture) {
  const world = await seedProbeWorld(fixture);
  const finding = buildProseFinding({
    stackId: fixture.stackId,
    candidate: world.probeCandidate,
    judgement: { classification: "contradicted", confidence: 0.9 },
    documentId: world.docId,
  });
  await fixture.db.transaction((tx) =>
    persistContradictionFindings(tx, fixture.stackId, [finding], "ev1:0000000000000000"),
  );
  return finding;
}

it("S2: 0.7 boundary keeps only CONTRADICTED; SUPPORTED/INSUFFICIENT at 1.0 emit nothing", async () => {
  const client = new ScriptedJevClient([
    answer("CONTRADICTED", 0.7),
    answer("CONTRADICTED", 0.699),
    answer("SUPPORTED", 1),
    answer("INSUFFICIENT_EVIDENCE", 1),
  ]);
  const candidates = ["a", "b", "c", "d"].map((claimText) => candidate({ claimText }));
  const outcome = await assess(client, candidates);
  expect(client.requests).toHaveLength(4);
  expect(outcome.findings).toHaveLength(1);
  expect(outcome.findings[0]?.message).toContain("policy:3");
});

it("S2: one call per unique pair, cap defaults to 200 and ambient env is never read", async () => {
  await withEnv({ LLMWIKI_CONTRADICTION_MAX_PAIRS: "1", LLMWIKI_CONTRADICTION_ENGINE: "0" }, async () => {
    const first = candidate();
    const twin = candidate({ pageSlug: "other", pageLine: 9 });
    const others = ["x", "y"].map((claimText) => candidate({ claimText }));
    const answers = [0, 1, 2].map(() => answer("CONTRADICTED", 0.9));
    const client = new ScriptedJevClient(answers);
    const outcome = await assess(client, [first, twin, ...others]);
    expect(client.requests).toHaveLength(3);
    expect(outcome.judgedPairs).toBe(3);
    expect(outcome.findings).toHaveLength(4);
  });
});

it("S2: cache key covers claimHash + contentHash + model; second pass bills 0", async () => {
  const cache = new Map<string, ProseJudgement>();
  const client = new ScriptedJevClient([
    answer("CONTRADICTED", 0.9),
    answer("SUPPORTED", 0.9),
    answer("CONTRADICTED", 0.9),
  ]);
  const one = await assess(client, [candidate()], { cache });
  expect(one.findings).toHaveLength(1);
  expect(client.requests).toHaveLength(1);
  const two = await assess(client, [candidate()], { cache });
  expect(client.requests).toHaveLength(1);
  expect(two.judgedPairs).toBe(0);
  expect(two.findings).toHaveLength(1);
  const movedHash = await assess(client, [candidate({ contentHash: "h2" })], { cache });
  expect(movedHash.findings).toEqual([]);
  expect(client.requests).toHaveLength(2);
  const movedModel = await assess(client, [candidate()], { cache, model: "jev-other" });
  expect(movedModel.findings).toHaveLength(1);
  expect(client.requests).toHaveLength(3);
  expect(cache.size).toBe(3);
});

it("S2: one English choice question over three labels, source-language instruction, claim+span state", async () => {
  const client = new ScriptedJevClient([answer("CONTRADICTED", 0.9)]);
  await assess(client, [candidate()]);
  const request = client.requests.at(0);
  if (request === undefined) throw new Error("no request was sent");
  const entries = Object.entries(request.questions);
  expect(entries).toHaveLength(1);
  const question = entries[0]?.[1];
  if (question?.type !== "choice") throw new Error("not a choice question");
  expect(question.instructions).toContain("source's own language");
  const labels = Object.keys(question.criteria);
  expect(labels).toEqual(["SUPPORTED", "CONTRADICTED", "INSUFFICIENT_EVIDENCE"]);
  const state = JSON.parse(request.state) as {
    claim: Record<string, unknown>;
    citedSpan: Record<string, unknown>;
  };
  expect(state.claim["text"]).toBe("La regla se cumple.");
  expect(state.citedSpan["text"]).toBe("linea uno\nlinea dos");
  expect(state.citedSpan["lineStart"]).toBe(4);
});

it("S2: malformed or missing answers reject without emitting a finding", async () => {
  await expect(assess(new ScriptedJevClient([answer("MAYBE", 0.9)]), [candidate()])).rejects.toThrow();
  await expect(assess(new ScriptedJevClient([vendorResponse({})]), [candidate()])).rejects.toThrow();
});

it("S3: finding is always MEDIUM at 1.0, stable id across confidence, moves with page line", () => {
  const high = buildProseFinding({
    stackId: "s", candidate: candidate(), documentId: "doc-1",
    judgement: { classification: "contradicted", confidence: 1 },
  });
  const low = buildProseFinding({
    stackId: "s", candidate: candidate(),
    judgement: { classification: "contradicted", confidence: 0.7 },
  });
  const moved = buildProseFinding({
    stackId: "s", candidate: candidate({ pageLine: 4 }),
    judgement: { classification: "contradicted", confidence: 1 },
  });
  expect(high).toMatchObject({ rule: "prose-contradiction", class: "prose", tier: "provider-judgement", threat: "MEDIUM", severity: "warning", classification: "contradicted", severityBand: "moderate", confidence: 1, affectedRows: [], documentId: "doc-1" });
  const content = { rule: high.rule, severity: high.severity, tier: high.tier, class: high.class, subject: high.subject, message: high.message, engine: "semantic" as const, assumption: "open-world" as const };
  expect(high.id).toBe(deriveFindingId("s", content, 0));
  expect(high.id).toMatch(/^kgf:[0-9a-f]{16}$/);
  expect(high.id).toBe(low.id);
  expect(high.id).not.toBe(moved.id);
  expect(low.documentId).toBeNull();
  expect(low.prose).toEqual({ documentId: null, page: "policy", line: 3, claim: "La regla se cumple.", citation: "notes.md:4-5", fragment: "linea uno\nlinea dos" });
  expect(high.explanation).toContain("contradicted");
  expect(high.explanation).toContain("1");
});

it("S3/S6 A1: prose refuted flips status/resolved_at, no event, no edge retired, wiki byte-identical", async () => {
  await withKgAxisFixture("probe-prose-a1", async (fixture) => {
    const finding = await seedProse(fixture);
    const wikiBefore = await wikiRowsSnapshot(fixture);
    const logBefore = await logEventTypes(fixture);
    const response = await postResolve(fixture, finding.id, {
      status: "refuted",
      reason: "the span agrees",
      actor: "rev@example.test",
    });
    expect(response.status).toBe(200);
    expect(Object.keys(response.body)).toEqual([
      "outcome",
      "findingId",
      "status",
      "reason",
      "resolvedAt",
      "message",
      "refutedRelationshipIds",
      "refutedSourceDocumentIds",
    ]);
    expect(response.body.status).toBe("refuted");
    expect(response.body.refutedRelationshipIds).toEqual([]);
    expect(response.body.refutedSourceDocumentIds).toEqual([finding.documentId]);
    const row = JSON.parse(await storedRowJson(fixture, finding.id)) as Record<string, unknown>;
    expect(row["status"]).toBe("refuted");
    expect(row["resolved_at"]).not.toBeNull();
    expect(await logEventTypes(fixture)).toEqual(logBefore);
    expect(await wikiRowsSnapshot(fixture)).toBe(wikiBefore);
  });
});

it("S3 A1: non-empty refutedBy and blank actor refuse 422 with row and log unchanged", async () => {
  await withKgAxisFixture("probe-prose-refusals", async (fixture) => {
    const finding = await seedProse(fixture);
    const rowBefore = await storedRowJson(fixture, finding.id);
    const logBefore = await logEventTypes(fixture);
    const foreign = await postResolve(fixture, finding.id, {
      status: "refuted",
      reason: "r",
      actor: "a",
      refutedBy: ["99999999-9999-4999-8999-999999999999"],
    });
    expect(foreign.status).toBe(422);
    expect(String((foreign.body as { detail?: string }).detail)).toContain("not_an_affected_relationship");
    const blankActor = await postResolve(fixture, finding.id, {
      status: "refuted",
      reason: "r",
      actor: "   ",
    });
    expect(blankActor.status).toBe(422);
    expect(await storedRowJson(fixture, finding.id)).toBe(rowBefore);
    expect(await logEventTypes(fixture)).toEqual(logBefore);
  });
});

it("S3/S6: KG zero-side still 409 no_refutable_claim; KG one-side still retires and logs", async () => {
  await withKgAxisFixture("probe-kg-invariants", async (fixture) => {
    const world = await seedProbeWorld(fixture);
    const zero: ContradictionFindingInput = { id: "kgf:00000000000000aa", rule: "kg.semantic-contradiction", severity: "warning", threat: "MEDIUM", tier: "provider-judgement", class: "relationship", subject: "s0", message: "m0" };
    const edgeId = await fixture.db.transaction(async (tx) => {
      const docId = await registerDocumentRow(tx, { stackId: fixture.stackId, source: `probe/${fixture.stackId}/doc.md`, body: "body", title: "doc.md" });
      const names = await consolidateEntityRows(tx, fixture.stackId, docId, [node("Alpha"), node("Beta")]);
      await consolidateRelationshipRowsDetailed(tx, fixture.stackId, [edge("Alpha", "Beta", "RELATES_TO")], names);
      const rows = await tx.execute<{ id: string }>(sql`select id from ontology_relationships where stack_id = ${fixture.stackId}`);
      return rows[0]?.id as string;
    });
    const one: ContradictionFindingInput = { ...zero, id: "kgf:00000000000000bb", subject: "s1", message: "m1", affectedRows: [{ kind: "relationship", rowId: edgeId }] };
    await fixture.db.transaction((tx) => persistContradictionFindings(tx, fixture.stackId, [zero, one], "ev1:0000000000000000", world.docId));
    const zeroBefore = await storedRowJson(fixture, zero.id);
    const refused = await postResolve(fixture, zero.id, { status: "refuted", reason: "r", actor: "a" });
    expect(refused.status).toBe(409);
    expect(String((refused.body as { detail?: string }).detail)).toContain("no_refutable_claim");
    expect(await storedRowJson(fixture, zero.id)).toBe(zeroBefore);
    const logBefore = await logEventTypes(fixture);
    const resolved = await postResolve(fixture, one.id, { status: "refuted", reason: "r", actor: "a" });
    expect(resolved.status).toBe(200);
    const logAfter = await logEventTypes(fixture);
    expect(logAfter.slice(logBefore.length).sort()).toEqual(["EdgeRetired", "ResolutionRecorded"]);
    const retired = await fixture.client<{ retired: string | null }[]>`select retired_at::text as retired from ontology_relationships where stack_id = ${fixture.stackId} and id = ${edgeId}`;
    expect(retired[0]?.retired).not.toBeNull();
  });
});

it("S3/S6: reader serves a prose row with prose LAST and a KG row without it", async () => {
  await withKgAxisFixture("probe-reader-order", async (fixture) => {
    const prose = await seedProse(fixture);
    const kg: ContradictionFindingInput = {
      id: "kgf:00000000000000cc",
      rule: "kg.semantic-contradiction",
      severity: "warning",
      threat: "MEDIUM",
      tier: "provider-judgement",
      class: "relationship",
      subject: "sk",
      message: "mk",
    };
    await fixture.db.transaction((tx) =>
      persistContradictionFindings(tx, fixture.stackId, [kg], "ev1:0000000000000000"),
    );
    const rows = payloadOf(
      await listContradictions({ stackId: fixture.stackId }, { database: fixture.db }),
    ) as readonly Record<string, unknown>[];
    const servedProse = rows.find((row) => row["findingId"] === prose.id) ?? {};
    const servedKg = rows.find((row) => row["findingId"] === kg.id) ?? {};
    expect(Object.keys(servedProse)).toHaveLength(22);
    expect(Object.keys(servedProse).at(-1)).toBe("prose");
    expect(Object.keys(servedKg)).toHaveLength(21);
    expect("prose" in servedKg).toBe(false);
    expect(servedProse["rule"]).toBe(KG_PROSE_CONTRADICTION_RULE);
  });
});
