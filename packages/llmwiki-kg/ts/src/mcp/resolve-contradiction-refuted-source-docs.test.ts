/**
 * @file packages/llmwiki-kg/ts/src/mcp/resolve-contradiction-refuted-source-docs.test.ts
 * @description T2 S1/S2/S4/S5: `resolve_contradiction` answers `refutedSourceDocumentIds` LAST on
 * every payload — the source documents that backed the refuted claims — while the seven existing
 * keys keep their names, order and prior behaviour.
 *
 * ## Why the KG cases drive the real write paths
 *
 * The attribution rows under test are the ones the product writes: documents are registered and
 * edges consolidated through `core/document-consolidation.ts`, findings are stored through
 * `persistContradictionFindings`, a forgotten document is closed through `forgetDocumentRow` (the
 * closure the delete route reaches), and every assertion reads only the MCP transport. The two
 * cross-Stack attribution rows are operator shapes the product never writes — setup for the two
 * scope filters the read must keep.
 *
 * ## Why the cases are top-level `it`s and not `describe` groups
 *
 * The package's `max-lines-per-function` ceiling counts a `describe` callback's whole span, so two
 * cases under one `describe` exceed it; top-level cases keep every function inside the budget.
 */
import { expect, it } from "vitest";

import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import {
  consolidateEntityRows,
  consolidateRelationshipRowsDetailed,
  forgetDocumentRow,
  registerDocumentRow,
} from "../core/document-consolidation.js";
import { persistContradictionFindings } from "../core/lint/contradiction-store.js";
import type { ContradictionFindingInput } from "../core/lint/contradiction-store.js";
import { KG_PROSE_CONTRADICTION_RULE } from "../core/lint/prose-contradiction-rule.js";
import { edge, node } from "../core/kg-events/shadow-emission-harness.js";
import { connectMcpClient, payloadOf } from "../mcp-harness.js";
import { kgAxisStack, withKgAxisFixture } from "../testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../testing/kg-axis-suite.js";

/** The KG finding every refutation case seeds. */
const FINDING: ContradictionFindingInput = {
  id: "kgf:0123456789abcdef", rule: "kg.semantic-contradiction", severity: "error", threat: "HIGH",
  tier: "provider-judgement", class: "relationship", subject: "USES",
  message: "USES carries two values the assessor judged contradictory.",
};

/** A sibling KG finding, for the two-sided cases. */
const SIBLING: ContradictionFindingInput = { ...FINDING, id: "kgf:fedcba9876543210" };

/** The prose detail every prose case stores, `documentId` overridden per case. */
const PROSE_DETAIL = { documentId: null, page: "policy", line: 7, claim: "The rule holds.", citation: "notes.md:5-6", fragment: "alpha\nbeta" };

/** The prose finding shape these cases resolve. */
const PROSE_FINDING: ContradictionFindingInput = {
  id: "kgf:2222222222222222", rule: KG_PROSE_CONTRADICTION_RULE, severity: "warning",
  threat: "MEDIUM", tier: "provider-judgement", class: "prose",
  subject: '["policy",7,"notes.md",5,6,"b023d6f70e6d62a4"]',
  message: "The claim at policy:7 contradicts the cited notes.md lines 5-6.",
  confidence: 0.86, classification: "contradicted", severityBand: "moderate",
  explanation: "contradicted: severity band moderate", prose: PROSE_DETAIL,
};

/** The ground every accepted refutation states. */
const GROUND = { reason: "a newer source contradicts this edge", actor: "reviewer@example.test" };

/** The eight keys every resolve answer carries, in the payload interface's order. */
const PAYLOAD_KEYS = ["outcome", "findingId", "status", "reason", "resolvedAt", "message", "refutedRelationshipIds", "refutedSourceDocumentIds"];

/** One tool answer, as these cases read it. */
type Answer = Record<string, unknown>;

/** Sort strings in code units, the order the payload promises. */
function codeUnitSorted(values: readonly string[]): readonly string[] {
  return [...values].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

/** Store findings through the real write path, with the call-level document id when given. */
async function seedFindings(
  fixture: KgAxisFixture,
  findings: readonly ContradictionFindingInput[],
  documentId?: string,
): Promise<void> {
  await fixture.db.transaction(async (tx) => {
    await persistContradictionFindings(tx, fixture.stackId, findings, "ev1:0000000000000000", documentId);
  });
}

/** Register one fixture document through the compiler's own registration path. */
async function registerDoc(fixture: KgAxisFixture, name: string): Promise<string> {
  return await fixture.db.transaction(async (tx) =>
    await registerDocumentRow(tx, {
      stackId: fixture.stackId,
      source: `refute-docs/${fixture.stackId}/${name}`,
      body: `body of ${name}`,
      title: name,
    }),
  );
}

/** Consolidate the fixture entities and claims for one document, attributing every claim to it. */
async function citeEdges(
  fixture: KgAxisFixture,
  documentId: string,
  claims: Parameters<typeof consolidateRelationshipRowsDetailed>[2],
): Promise<void> {
  await fixture.db.transaction(async (tx) => {
    const names = await consolidateEntityRows(tx, fixture.stackId, documentId, [node("Alpha"), node("Beta"), node("Gamma")]);
    await consolidateRelationshipRowsDetailed(tx, fixture.stackId, claims, names);
  });
}

/** One relationship row id by its type, the only edge of that type the fixture writes. */
async function edgeIdOf(fixture: KgAxisFixture, type: string): Promise<string> {
  const rows = await fixture.client<{ id: string }[]>`
    select id::text as id from ontology_relationships
    where stack_id = ${fixture.stackId} and type = ${type}`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`fixture stored no edge of type ${type}`);
  return id;
}

/** Ask the resolver through the connected client with an arbitrary argument record. */
async function callResolve(client: Client, args: Record<string, unknown>): Promise<Answer> {
  return payloadOf(await client.callTool({ name: "resolve_contradiction", arguments: args })) as Answer;
}

/** Connect a client, run one resolver call, and close the client. */
async function resolveOnce(
  fixture: KgAxisFixture,
  slug: string,
  args: Record<string, unknown>,
): Promise<Answer> {
  const mcp = await connectMcpClient({ database: fixture.db }, slug);
  try {
    return await callResolve(mcp.client, args);
  } finally {
    await mcp.close();
  }
}

/** Connect a client, hand it to the case, and close it whatever the case does. */
async function withResolveClient<T>(
  fixture: KgAxisFixture,
  slug: string,
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const mcp = await connectMcpClient({ database: fixture.db }, slug);
  try {
    return await work(mcp.client);
  } finally {
    await mcp.close();
  }
}

/** One live edge attributed to one document, plus a one-sided finding naming it. */
async function seedSingleSide(
  fixture: KgAxisFixture,
): Promise<{ readonly edgeId: string; readonly documentId: string }> {
  const documentId = await registerDoc(fixture, "doc.md");
  await citeEdges(fixture, documentId, [edge("Alpha", "Beta", "RELATES_TO")]);
  const edgeId = await edgeIdOf(fixture, "RELATES_TO");
  await seedFindings(fixture, [
    { ...FINDING, threat: "MEDIUM", affectedRows: [{ kind: "relationship", rowId: edgeId }] },
  ]);
  return { edgeId, documentId };
}

/** A recorded refutation and the second call's refusal, over one fixture and client. */
async function refutedThenRefused(
  fixture: KgAxisFixture,
  slug: string,
): Promise<{ recorded: Answer; refusal: Answer; edgeId: string; documentId: string }> {
  const { edgeId, documentId } = await seedSingleSide(fixture);
  const mcp = await connectMcpClient({ database: fixture.db }, slug);
  try {
    const args = { stackId: fixture.stackId, findingId: FINDING.id, status: "refuted", ...GROUND };
    return {
      recorded: await callResolve(mcp.client, args),
      refusal: await callResolve(mcp.client, args),
      edgeId,
      documentId,
    };
  } finally {
    await mcp.close();
  }
}

/** Run one recorded refutation and its refusal in a fresh fixture Stack. */
async function preservedPair(
  slug: string,
): Promise<{ recorded: Answer; refusal: Answer; edgeId: string }> {
  return await withKgAxisFixture(slug, async (fixture) => {
    const { edgeId, recorded, refusal } = await refutedThenRefused(fixture, slug);
    return { edgeId, recorded, refusal };
  });
}

/** Two edges backed by three documents, a fourth forgotten, and the ids the cases assert. */
async function seedMultiDocWorld(
  fixture: KgAxisFixture,
): Promise<{ docOne: string; docTwo: string; docThree: string; firstEdge: string; secondEdge: string }> {
  const docOne = await registerDoc(fixture, "one.md");
  const docTwo = await registerDoc(fixture, "two.md");
  const docThree = await registerDoc(fixture, "three.md");
  const gone = await registerDoc(fixture, "gone.md");
  await citeEdges(fixture, docOne, [edge("Alpha", "Beta", "RELATES_TO")]);
  await citeEdges(fixture, docTwo, [edge("Alpha", "Beta", "RELATES_TO"), edge("Alpha", "Gamma", "CONNECTS")]);
  await citeEdges(fixture, docThree, [edge("Alpha", "Gamma", "CONNECTS")]);
  await citeEdges(fixture, gone, [edge("Alpha", "Beta", "RELATES_TO")]);
  const firstEdge = await edgeIdOf(fixture, "RELATES_TO");
  const secondEdge = await edgeIdOf(fixture, "CONNECTS");
  await fixture.db.transaction((tx) => forgetDocumentRow(tx, fixture.stackId, gone));
  return { docOne, docTwo, docThree, firstEdge, secondEdge };
}

/** A one-sided finding on the first edge and a two-sided sibling on both edges. */
async function seedSubsetWorld(
  fixture: KgAxisFixture,
): Promise<{ retiredDoc: string; liveDoc: string; firstEdge: string; secondEdge: string }> {
  const retiredDoc = await registerDoc(fixture, "retired.md");
  await citeEdges(fixture, retiredDoc, [edge("Alpha", "Beta", "RELATES_TO")]);
  const firstEdge = await edgeIdOf(fixture, "RELATES_TO");
  const liveDoc = await registerDoc(fixture, "live.md");
  await citeEdges(fixture, liveDoc, [edge("Alpha", "Gamma", "CONNECTS")]);
  const secondEdge = await edgeIdOf(fixture, "CONNECTS");
  const oneSide = [{ kind: "relationship" as const, rowId: firstEdge }];
  const twoSides = [...oneSide, { kind: "relationship" as const, rowId: secondEdge }];
  await seedFindings(fixture, [
    { ...FINDING, threat: "MEDIUM", affectedRows: oneSide },
    { ...SIBLING, threat: "MEDIUM", affectedRows: twoSides },
  ]);
  return { retiredDoc, liveDoc, firstEdge, secondEdge };
}

it("appends refutedSourceDocumentIds LAST after the seven existing keys, recorded and refused", async () => {
  await withKgAxisFixture("source-docs-order", async (fixture) => {
    const { recorded, refusal } = await refutedThenRefused(fixture, "source-docs-order");
    expect(Object.keys(recorded)).toEqual(PAYLOAD_KEYS);
    expect(Object.keys(refusal)).toEqual(PAYLOAD_KEYS);
    expect(recorded["refutedSourceDocumentIds"]).toHaveLength(1);
    expect(refusal["refutedSourceDocumentIds"]).toEqual([]);
  });
});

it("keeps all eight keys on a record-only verdict whose finding names no relationship side", async () => {
  await withKgAxisFixture("source-docs-order-record-only", async (fixture) => {
    await seedFindings(fixture, [FINDING]);
    const answer = await resolveOnce(fixture, "source-docs-order-record-only", {
      stackId: fixture.stackId,
      findingId: FINDING.id,
      status: "mark_disputed",
    });
    expect(Object.keys(answer)).toEqual(PAYLOAD_KEYS);
    expect(answer["refutedRelationshipIds"]).toEqual([]);
    expect(answer["refutedSourceDocumentIds"]).toEqual([]);
  });
});

it("dedupes and sorts in code units the open attribution rows of the refuted sides, excluding a forgotten document", async () => {
  await withKgAxisFixture("source-docs-kg", async (fixture) => {
    const world = await seedMultiDocWorld(fixture);
    await seedFindings(fixture, [{
      ...FINDING,
      threat: "MEDIUM",
      affectedRows: [
        { kind: "relationship", rowId: world.firstEdge },
        { kind: "relationship", rowId: world.secondEdge },
      ],
    }]);
    const answer = await resolveOnce(fixture, "source-docs-kg", {
      stackId: fixture.stackId,
      findingId: FINDING.id,
      status: "refuted",
      ...GROUND,
      refutedBy: [world.firstEdge, world.secondEdge],
    });
    expect(answer["outcome"]).toBe("resolved");
    expect(answer["refutedRelationshipIds"]).toEqual(codeUnitSorted([world.firstEdge, world.secondEdge]));
    expect(answer["refutedSourceDocumentIds"]).toEqual(codeUnitSorted([world.docOne, world.docTwo, world.docThree]));
  });
});

it("keeps both stack scope filters: a sibling Stack's document and a foreign support row never contribute", async () => {
  await withKgAxisFixture("source-docs-kg-scope", async (fixture) => {
    const world = await seedMultiDocWorld(fixture);
    const other = await kgAxisStack(fixture.client, "source-docs-kg-other");
    const foreignDoc = await other.document();
    const liarDoc = await registerDoc(fixture, "liar.md");
    await fixture.client`
      insert into relationship_source_documents (relationship_id, document_id, stack_id)
      values (${world.firstEdge}, ${foreignDoc}, ${fixture.stackId})`;
    await fixture.client`
      insert into relationship_source_documents (relationship_id, document_id, stack_id)
      values (${world.firstEdge}, ${liarDoc}, ${other.stackId})`;
    await seedFindings(fixture, [{
      ...FINDING,
      threat: "MEDIUM",
      affectedRows: [{ kind: "relationship", rowId: world.firstEdge }],
    }]);
    const answer = await resolveOnce(fixture, "source-docs-kg-scope", {
      stackId: fixture.stackId,
      findingId: FINDING.id,
      status: "refuted",
      ...GROUND,
    });
    expect(answer["refutedSourceDocumentIds"]).toEqual(codeUnitSorted([world.docOne, world.docTwo]));
  });
});

it("derives only from the finding's refuted sides, never from an unretired affected side", async () => {
  await withKgAxisFixture("source-docs-kg-subset", async (fixture) => {
    const world = await seedSubsetWorld(fixture);
    await withResolveClient(fixture, "source-docs-kg-subset", async (client) => {
      const refute = await callResolve(client, {
        stackId: fixture.stackId,
        findingId: FINDING.id,
        status: "refuted",
        ...GROUND,
      });
      expect(refute["refutedRelationshipIds"]).toEqual([world.firstEdge]);
      const held = await callResolve(client, {
        stackId: fixture.stackId,
        findingId: SIBLING.id,
        status: "keep_both",
      });
      expect(held["outcome"]).toBe("resolved");
      expect(held["refutedRelationshipIds"]).toEqual([world.firstEdge]);
      expect(held["refutedSourceDocumentIds"]).toEqual([world.retiredDoc]);
    });
  });
});

it("answers [prose.documentId] when non-null, not the row's own documentId", async () => {
  await withKgAxisFixture("source-docs-prose", async (fixture) => {
    const cited = await registerDoc(fixture, "cited.md");
    const assessment = await registerDoc(fixture, "assessment.md");
    const finding: ContradictionFindingInput = {
      ...PROSE_FINDING,
      documentId: assessment,
      prose: { ...PROSE_DETAIL, documentId: cited },
    };
    await seedFindings(fixture, [finding]);
    const answer = await resolveOnce(fixture, "source-docs-prose", {
      stackId: fixture.stackId,
      findingId: PROSE_FINDING.id,
      status: "refuted",
      ...GROUND,
    });
    expect(answer["outcome"]).toBe("resolved");
    expect(answer["refutedSourceDocumentIds"]).toEqual([cited]);
    expect(answer["refutedRelationshipIds"]).toEqual([]);
  });
});

it("answers [] when prose.documentId is null", async () => {
  await withKgAxisFixture("source-docs-prose-null", async (fixture) => {
    await seedFindings(fixture, [PROSE_FINDING]);
    const answer = await resolveOnce(fixture, "source-docs-prose-null", {
      stackId: fixture.stackId,
      findingId: PROSE_FINDING.id,
      status: "refuted",
      ...GROUND,
    });
    expect(answer["outcome"]).toBe("resolved");
    expect(answer["refutedSourceDocumentIds"]).toEqual([]);
  });
});

it("uses the prose predicate on the rule alone: rule prose-contradiction under class relationship answers [prose.documentId]", async () => {
  await withKgAxisFixture("source-docs-prose-rule", async (fixture) => {
    const cited = await registerDoc(fixture, "cited.md");
    const finding: ContradictionFindingInput = {
      ...FINDING,
      id: "kgf:3333333333333333",
      rule: KG_PROSE_CONTRADICTION_RULE,
      class: "relationship",
      threat: "MEDIUM",
      prose: { ...PROSE_DETAIL, documentId: cited },
    };
    await seedFindings(fixture, [finding]);
    const answer = await resolveOnce(fixture, "source-docs-prose-rule", {
      stackId: fixture.stackId,
      findingId: finding.id,
      status: "refuted",
      ...GROUND,
    });
    expect(answer["refutedRelationshipIds"]).toEqual([]);
    expect(answer["refutedSourceDocumentIds"]).toEqual([cited]);
    expect(answer["outcome"]).toBe("resolved");
  });
});

it("answers [] for stack_not_found and finding_not_found", async () => {
  await withKgAxisFixture("source-docs-refusal-absent", async (fixture) => {
    await seedFindings(fixture, [FINDING]);
    await withResolveClient(fixture, "source-docs-refusal-absent", async (client) => {
      const absentStack = await callResolve(client, {
        stackId: "00000000-0000-4000-8000-000000000000",
        findingId: FINDING.id,
        status: "keep_both",
      });
      expect(Object.keys(absentStack)).toEqual(PAYLOAD_KEYS);
      expect(absentStack["outcome"]).toBe("refused");
      expect(absentStack["reason"]).toBe("stack_not_found");
      expect(absentStack["refutedSourceDocumentIds"]).toEqual([]);
      const absentFinding = await callResolve(client, {
        stackId: fixture.stackId,
        findingId: "kgf:0000000000000000",
        status: "keep_both",
      });
      expect(absentFinding["reason"]).toBe("finding_not_found");
      expect(absentFinding["refutedSourceDocumentIds"]).toEqual([]);
    });
  });
});

it("answers [] for already_resolved even when the standing row has retired sides with documents", async () => {
  await withKgAxisFixture("source-docs-refusal-already", async (fixture) => {
    const { recorded, refusal } = await refutedThenRefused(fixture, "source-docs-refusal-already");
    expect(recorded["refutedSourceDocumentIds"]).toHaveLength(1);
    expect(refusal["outcome"]).toBe("refused");
    expect(refusal["reason"]).toBe("already_resolved");
    expect(refusal["refutedRelationshipIds"]).toHaveLength(1);
    expect(refusal["refutedSourceDocumentIds"]).toEqual([]);
  });
});

it("answers [] for a refused refutation whose finding already names a retired side", async () => {
  await withKgAxisFixture("source-docs-refusal-refuted", async (fixture) => {
    const world = await seedSubsetWorld(fixture);
    await withResolveClient(fixture, "source-docs-refusal-refuted", async (client) => {
      await callResolve(client, {
        stackId: fixture.stackId,
        findingId: FINDING.id,
        status: "refuted",
        ...GROUND,
      });
      const refused = await callResolve(client, {
        stackId: fixture.stackId,
        findingId: SIBLING.id,
        status: "refuted",
        ...GROUND,
      });
      expect(refused["outcome"]).toBe("refused");
      expect(refused["reason"]).toBe("refuted_by_required");
      expect(refused["refutedRelationshipIds"]).toEqual([world.firstEdge]);
      expect(refused["refutedSourceDocumentIds"]).toEqual([]);
    });
  });
});

/** One preserved string key per row: field, fixture slug, recorded value, refusal value. */
const PRESERVED_VALUES: readonly [string, string, string, string][] = [
  ["outcome", "source-docs-preserve-outcome", "resolved", "refused"],
  ["findingId", "source-docs-preserve-finding", FINDING.id, FINDING.id],
  ["status", "source-docs-preserve-status", "refuted", "refuted"],
  ["reason", "source-docs-preserve-reason", "resolved", "already_resolved"],
  ["message", "source-docs-preserve-message", `Finding '${FINDING.id}' recorded as refuted`, `Finding '${FINDING.id}' is already resolved as refuted`],
];

it.each(PRESERVED_VALUES)("keeps %s on recorded and refused answers", async (field, slug, recordedValue, refusalValue) => {
  const { recorded, refusal } = await preservedPair(slug);
  expect(recorded[field]).toBe(recordedValue);
  expect(refusal[field]).toBe(refusalValue);
});

it("keeps resolvedAt on recorded and refused answers", async () => {
  const { recorded, refusal } = await preservedPair("source-docs-preserve-resolved-at");
  expect(String(recorded["resolvedAt"])).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  expect(refusal["resolvedAt"]).toBe(recorded["resolvedAt"]);
});

it("keeps refutedRelationshipIds on recorded and refused answers", async () => {
  const { recorded, refusal, edgeId } = await preservedPair("source-docs-preserve-ids");
  expect(recorded["refutedRelationshipIds"]).toEqual([edgeId]);
  expect(refusal["refutedRelationshipIds"]).toEqual([edgeId]);
});
