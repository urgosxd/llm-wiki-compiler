/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/rejected-edge-scan.test.ts
 * @description T3 (S2): the contradiction scan reads no edge whose ontology verdict is `rejected`.
 *
 * ## What the prod-shaped pair is
 *
 * Two `CONTAINS` edges leaving one `DOCUMENT` subject toward one object, both rejected
 * `SUBJECT_TYPE_NOT_IN_DOMAIN`, differing only in polarity (`positive`/`negative`, both
 * `asserted`). Before the filter they became a same-object opposed-force candidate and a HIGH
 * `direct_contradiction`; after it they are absent before candidate derivation.
 *
 * The decision under test is the broad one: EVERY `rejected` edge is excluded whatever its
 * rejection reason, because a rejected edge was never admitted to the graph. The control pair
 * (explicitly accepted verdict) still yields a candidate, a finding and a verdict, the mixed
 * boundary keeps only the accepted edge of a same-endpoint pair, and the boundary case shows a
 * rejected edge never disturbs the pairing of the valid edges beside it.
 */
import { describe, expect, it } from "vitest";

import { idOf, withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../../testing/kg-axis-suite.js";
import { scriptedJevClient } from "../jev/doubles.js";
import { assessCommittedContradictions } from "../lint/semantic-contradiction.js";
import type { ContradictionAssessment } from "../lint/semantic-contradiction.js";
import { selectCandidatePairs } from "./candidates.js";
import type { CandidateSelection } from "./candidates.js";
import { contradictionAnswer } from "./contradiction-test-fixtures.js";
import { parseContradictionEngineConfig } from "./engine-config.js";
import { relationshipEdgesOnTransaction } from "./neighbourhood-on-transaction.js";
import type { GraphChange, RelationshipEdge } from "./types.js";

/** The engine as a deployment switches it on, declaring no predicate cardinality. */
const ENABLED = parseContradictionEngineConfig({ LLMWIKI_CONTRADICTION_ENGINE: "1" });

/** The model id the scripted runtime carries; no case resolves it to anything. */
const MODEL = "jev-test";

/** The ontology both fixtures declare, so the seeded `CONTAINS` rows are coherent. */
const ONTOLOGY = { entityTypes: ["DOCUMENT", "USER_STORY"], relationshipTypes: ["CONTAINS"] };

/** What one scan observed: the retrieved edges, the selection, the assessment and the call count. */
interface ScanResult {
  readonly edges: readonly RelationshipEdge[];
  readonly selection: CandidateSelection;
  readonly assessment: ContradictionAssessment;
  readonly requests: number;
}

/** One stored `CONTAINS` edge's endpoints, force and optional ontology verdict. */
interface EdgeSpec {
  readonly from: string;
  readonly to: string;
  readonly polarity: "positive" | "negative";
  readonly verdict?: "accepted" | "rejected" | undefined;
  readonly reason?: string | undefined;
}

/** Insert one `CONTAINS` edge with its stored force and ontology verdict. */
async function insertEdge(fixture: KgAxisFixture, spec: EdgeSpec): Promise<string> {
  const rows =
    spec.verdict === "rejected"
      ? await fixture.client<{ id: string }[]>`
          insert into ontology_relationships
            (stack_id, from_entity_id, to_entity_id, type, polarity, modality,
             ontology_verdict, ontology_rejection_reason)
          values (${fixture.stackId}, ${spec.from}, ${spec.to}, 'CONTAINS', ${spec.polarity},
                  'asserted', 'rejected', ${spec.reason ?? "SUBJECT_TYPE_NOT_IN_DOMAIN"})
          returning id`
      : await fixture.client<{ id: string }[]>`
          insert into ontology_relationships
            (stack_id, from_entity_id, to_entity_id, type, polarity, modality, ontology_verdict)
          values (${fixture.stackId}, ${spec.from}, ${spec.to}, 'CONTAINS', ${spec.polarity},
                  'asserted', ${spec.verdict ?? "accepted"})
          returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error("the fixture stored no relationship row");
  return id;
}

/** The change set that names every seeded entity as touched, unless a case narrows the touched set. */
function changeOf(
  fixture: KgAxisFixture,
  ids: ReadonlyMap<string, string>,
  written: number,
  touched: readonly string[] = [...ids.values()],
): GraphChange {
  return { stackId: fixture.stackId, touchedEntityIds: touched, writtenRelationships: written };
}

/** Run the production scan over one Stack's change set and report every observable stage. */
async function scanOf(
  fixture: KgAxisFixture,
  ids: ReadonlyMap<string, string>,
  written: number,
  touched?: readonly string[],
): Promise<ScanResult> {
  const change = changeOf(fixture, ids, written, touched);
  const edges = await relationshipEdgesOnTransaction(fixture.db).edgesFor(change);
  const selection = selectCandidatePairs(edges, change);
  const client = scriptedJevClient(Array.from({ length: 8 }, () => contradictionAnswer()));
  const assessment = await assessCommittedContradictions(change, {
    runtime: { client, model: MODEL, config: ENABLED },
    run: (work) => fixture.db.transaction(work),
  });
  return { edges, selection, assessment, requests: client.requests.length };
}

/** Seed the prod-shaped subject and object pair and return their stored ids. */
async function seedProdPair(fixture: KgAxisFixture): Promise<{ from: string; to: string; ids: ReadonlyMap<string, string> }> {
  await fixture.ontology(ONTOLOGY);
  const ids = await fixture.namedEntities([
    { name: "MoSCoW Priority for User Stories", type: "DOCUMENT" },
    { name: "HU-13 is Should", type: "USER_STORY" },
  ]);
  return { from: idOf(ids, "MoSCoW Priority for User Stories"), to: idOf(ids, "HU-13 is Should"), ids };
}

describe("the contradiction scan excludes every rejected edge (S2)", () => {
  it("yields no candidate, finding or verdict for the prod-shaped rejected opposed pair", async () => {
    await withKgAxisFixture("rejected-edge-prod-pair", async (fixture) => {
      const { from, to, ids } = await seedProdPair(fixture);
      await insertEdge(fixture, { from, to, polarity: "positive", verdict: "rejected" });
      await insertEdge(fixture, { from, to, polarity: "negative", verdict: "rejected" });

      const scan = await scanOf(fixture, ids, 2);

      expect(scan.edges).toEqual([]);
      expect(scan.selection.totalCandidates).toBe(0);
      expect(scan.selection.candidates).toEqual([]);
      expect(scan.requests).toBe(0);
      expect(scan.assessment.kind).toBe("assessed");
      if (scan.assessment.kind !== "assessed") return;
      expect(scan.assessment.findings).toEqual([]);
      expect(scan.assessment.verdicts).toEqual([]);
    });
  });
});

describe("the accepted control pair is still scanned (S2)", () => {
  it("keeps candidates, findings and verdicts when the same opposed pair is accepted", async () => {
    await withKgAxisFixture("rejected-edge-control", async (fixture) => {
      const { from, to, ids } = await seedProdPair(fixture);
      await insertEdge(fixture, { from, to, polarity: "positive", verdict: "accepted" });
      await insertEdge(fixture, { from, to, polarity: "negative", verdict: "accepted" });

      const scan = await scanOf(fixture, ids, 2);

      expect(scan.edges).toHaveLength(2);
      expect(scan.selection.totalCandidates).toBe(1);
      expect(scan.requests).toBe(1);
      expect(scan.assessment.kind).toBe("assessed");
      if (scan.assessment.kind !== "assessed") return;
      expect(scan.assessment.findings).toHaveLength(1);
      expect(scan.assessment.findings[0]?.rule).toBe("kg.semantic-contradiction");
      expect(scan.assessment.findings[0]?.threat).toBe("HIGH");
      expect(scan.assessment.verdicts).toHaveLength(1);
    });
  });
});

describe("a mixed-endpoint pair keeps only the accepted edge (S2)", () => {
  it("returns only the accepted edge and yields no candidate, request, finding or verdict", async () => {
    await withKgAxisFixture("rejected-edge-mixed-pair", async (fixture) => {
      const { from, to, ids } = await seedProdPair(fixture);
      const accepted = await insertEdge(fixture, { from, to, polarity: "positive", verdict: "accepted" });
      const rejected = await insertEdge(fixture, { from, to, polarity: "negative", verdict: "rejected" });
      const raw = await fixture.client<{ id: string; ontology_verdict: string; ontology_rejection_reason: string | null }[]>`
        select id::text as id, ontology_verdict, ontology_rejection_reason
        from ontology_relationships where id in (${accepted}, ${rejected}) order by id`;

      const scan = await scanOf(fixture, ids, 2);

      expect(raw).toHaveLength(2);
      expect(raw.find((row) => row.id === accepted)).toMatchObject({ ontology_verdict: "accepted", ontology_rejection_reason: null });
      expect(raw.find((row) => row.id === rejected)).toMatchObject({ ontology_verdict: "rejected", ontology_rejection_reason: "SUBJECT_TYPE_NOT_IN_DOMAIN" });
      expect(scan.edges.map((edge) => edge.id)).toEqual([accepted]);
      expect(scan.selection.totalCandidates).toBe(0);
      expect(scan.selection.candidates).toEqual([]);
      expect(scan.requests).toBe(0);
      expect(scan.assessment.kind).toBe("assessed");
      if (scan.assessment.kind !== "assessed") return;
      expect(scan.assessment.findings).toEqual([]);
      expect(scan.assessment.verdicts).toEqual([]);
    });
  });
});

/** The four rejection reasons the relationship table's CHECK admits. */
const REJECTION_REASONS = [
  "SUBJECT_TYPE_NOT_IN_DOMAIN",
  "OBJECT_TYPE_NOT_IN_RANGE",
  "UNKNOWN_ENTITY_TYPE",
  "UNKNOWN_RELATIONSHIP_TYPE",
] as const;

describe("every rejection reason excludes the pair (S2)", () => {
  for (const [index, reason] of REJECTION_REASONS.entries()) {
    it(`excludes a rejected pair whose reason is ${reason}`, async () => {
      await withKgAxisFixture(`rejected-reason-${String(index)}`, async (fixture) => {
        const { from, to, ids } = await seedProdPair(fixture);
        await insertEdge(fixture, { from, to, polarity: "positive", verdict: "rejected", reason });
        await insertEdge(fixture, { from, to, polarity: "negative", verdict: "rejected", reason });

        const scan = await scanOf(fixture, ids, 2);

        expect(scan.edges).toEqual([]);
        expect(scan.selection.totalCandidates).toBe(0);
        expect(scan.selection.candidates).toEqual([]);
        expect(scan.requests).toBe(0);
        expect(scan.assessment.kind).toBe("assessed");
        if (scan.assessment.kind !== "assessed") return;
        expect(scan.assessment.findings).toEqual([]);
        expect(scan.assessment.verdicts).toEqual([]);
      });
    });
  }
});

describe("only the to-side endpoint touched still excludes the rejected pair (S2)", () => {
  it("yields no edge, candidate, request, finding or verdict for a to-side-only change", async () => {
    await withKgAxisFixture("rejected-edge-to-side", async (fixture) => {
      const { from, to, ids } = await seedProdPair(fixture);
      await insertEdge(fixture, { from, to, polarity: "positive", verdict: "rejected" });
      await insertEdge(fixture, { from, to, polarity: "negative", verdict: "rejected" });

      const scan = await scanOf(fixture, ids, 2, [to]);

      expect(scan.edges).toEqual([]);
      expect(scan.selection.totalCandidates).toBe(0);
      expect(scan.requests).toBe(0);
      expect(scan.assessment.kind).toBe("assessed");
      if (scan.assessment.kind !== "assessed") return;
      expect(scan.assessment.findings).toEqual([]);
      expect(scan.assessment.verdicts).toEqual([]);
    });
  });
});

describe("a rejected edge never disturbs valid pairing (S2)", () => {
  it("keeps pairing the valid edges of a subject beside a rejected edge", async () => {
    await withKgAxisFixture("rejected-edge-boundary", async (fixture) => {
      await fixture.ontology(ONTOLOGY);
      const ids = await fixture.namedEntities([
        { name: "epic", type: "DOCUMENT" },
        { name: "story a", type: "USER_STORY" },
        { name: "story b", type: "USER_STORY" },
        { name: "story c", type: "USER_STORY" },
      ]);
      const from = idOf(ids, "epic");
      const valid = [
        await insertEdge(fixture, { from, to: idOf(ids, "story a"), polarity: "positive" }),
        await insertEdge(fixture, { from, to: idOf(ids, "story b"), polarity: "positive" }),
      ];
      // A different rejection reason than the prod pair proves ALL rejected verdicts are excluded.
      const reason = "UNKNOWN_RELATIONSHIP_TYPE";
      await insertEdge(fixture, { from, to: idOf(ids, "story c"), polarity: "negative", verdict: "rejected", reason });

      const scan = await scanOf(fixture, ids, 3);

      expect(scan.edges.map((edge) => edge.id).sort()).toEqual([...valid].sort());
      expect(scan.selection.totalCandidates).toBe(1);
      const candidate = scan.selection.candidates[0];
      expect([candidate?.touchedEdge.id, candidate?.peerEdge.id].sort()).toEqual([...valid].sort());
      expect(scan.requests).toBe(1);
      expect(scan.assessment.kind).toBe("assessed");
      if (scan.assessment.kind !== "assessed") return;
      expect(scan.assessment.findings).toHaveLength(1);
      expect(scan.assessment.verdicts).toHaveLength(1);
    });
  });
});
