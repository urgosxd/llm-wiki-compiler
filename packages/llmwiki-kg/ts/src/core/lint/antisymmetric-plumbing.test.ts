/**
 * @file packages/llmwiki-kg/ts/src/core/lint/antisymmetric-plumbing.test.ts
 * @description The declared antisymmetric list reaches candidate retrieval through the lint seams
 * (S1, S5): `assessCommittedContradictions` forwards an explicit list to the engine, and
 * `assessCommittedGraphChange` resolves the effective ontology's list — the default ontology's
 * `PRECEDES` when no `classVocabulary` is handed, and no axiom for an explicit vocabulary that
 * declares none unless the request carries one.
 *
 * WHY THIS FILE EXISTS. The pure selector and the engine suites prove the pairing rule; only a seam
 * test proves the Stack's declaration actually travels. The graph is stored in the fixture database
 * so the neighbourhood read is the real one, while every classifier answer is scripted.
 */
import { describe, expect, it } from "vitest";

import { defaultTypeCatalog } from "../catalog/default_catalog.js";
import { defaultOntology } from "../default_ontology.js";
import {
  contradictionAnswer,
  enabledRuntime,
} from "../contradiction/contradiction-test-fixtures.js";
import type { ContradictionRuntime } from "./contradiction-runtime.js";
import { withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import { assessCommittedContradictions } from "./semantic-contradiction.js";
import { assessCommittedGraphChange } from "./committed-graph-assessment.js";

const PRECEDES_DECLARATION = {
  entityTypes: ["ACTIVO", "FIRMA"],
  relationshipTypes: ["PRECEDES"],
  antisymmetricRelationshipTypes: ["PRECEDES"],
};

/** `ACTIVO`/`FIRMA` are absent from the default catalog, so no node candidate can form. */
const ENTITIES = [
  { name: "activo", type: "ACTIVO" },
  { name: "firma", type: "FIRMA" },
];

/** The two change-set shapes the seams below take, built from one stored fixture. */
interface StoredReversal {
  readonly compileChange: { entityIds: Map<string, string>; writtenRelationships: number };
  readonly graphChange: {
    stackId: string;
    touchedEntityIds: readonly string[];
    writtenRelationships: number;
  };
}

/**
 * Store the CU-01 shape — `activo PRECEDES firma` and `firma PRECEDES activo` — and run one case.
 *
 * @param slug - Unique fixture Stack name.
 * @param body - The case, handed the fixture and both change-set shapes touching both entities.
 * @returns Whatever `body` answers.
 */
async function withPrecedesReversal<T>(
  slug: string,
  body: (
    fixture: Parameters<Parameters<typeof withKgAxisFixture>[1]>[0],
    changes: StoredReversal,
  ) => Promise<T>,
): Promise<T> {
  return await withKgAxisFixture(slug, async (fixture) => {
    const ids = await fixture.build({
      ontology: PRECEDES_DECLARATION,
      entities: ENTITIES,
      relationships: [
        ["PRECEDES", 0, 1],
        ["PRECEDES", 1, 0],
      ],
    });
    const changes: StoredReversal = {
      compileChange: {
        entityIds: new Map([
          ["activo", ids[0]!],
          ["firma", ids[1]!],
        ]),
        writtenRelationships: 2,
      },
      graphChange: {
        stackId: fixture.stackId,
        touchedEntityIds: [ids[0]!, ids[1]!],
        writtenRelationships: 2,
      },
    };
    return await body(fixture, changes);
  });
}

/** A scripted runtime with one grave contradiction answer available per candidate. */
function runtimeWithAnswers(count: number): { runtime: ContradictionRuntime; requests: () => number } {
  const enabled = enabledRuntime(
    Array.from({ length: count }, () => contradictionAnswer(0.9)),
  );
  return {
    runtime: enabled.runtime,
    requests: () => enabled.client.requests.length,
  };
}

/**
 * Run `assessCommittedContradictions` over the stored reversal with an optional explicit list.
 *
 * @param slug - Unique fixture Stack name.
 * @param antisymmetricRelationshipTypes - The explicit list, when the case supplies one.
 * @returns The assessment outcome.
 */
async function assessDepsReversal(
  slug: string,
  antisymmetricRelationshipTypes?: readonly string[],
): Promise<Awaited<ReturnType<typeof assessCommittedContradictions>>> {
  return await withPrecedesReversal(slug, async (fixture, changes) => {
    const { runtime } = runtimeWithAnswers(1);
    return await assessCommittedContradictions(changes.graphChange, {
      runtime,
      run: (work) => fixture.db.transaction(work),
      classVocabulary: defaultTypeCatalog(),
      ...(antisymmetricRelationshipTypes === undefined
        ? {}
        : { antisymmetricRelationshipTypes }),
    });
  });
}

describe("assessCommittedContradictions forwards the declared antisymmetric list", () => {
  it("finds the PRECEDES reversal when the list is supplied and nothing when it is absent", async () => {
    const declared = await assessDepsReversal("antisym-deps-declared", ["PRECEDES"]);
    const absent = await assessDepsReversal("antisym-deps-absent");

    expect(declared.kind).toBe("assessed");
    if (declared.kind !== "assessed") return;
    expect(declared.findings.length).toBeGreaterThan(0);
    expect(absent.kind).toBe("assessed");
    if (absent.kind !== "assessed") return;
    expect(absent.findings).toEqual([]);
    expect(absent.verdicts).toEqual([]);
  }, 30_000);
});

/** The request fields the effective-ontology cases vary. */
type DeclarationFields = Pick<
  Parameters<typeof assessCommittedGraphChange>[0],
  "classVocabulary" | "antisymmetricRelationshipTypes"
>;

/**
 * Run the committed-graph seam over the stored reversal with the given declaration fields.
 *
 * @param slug - Unique fixture Stack name.
 * @param fields - The optional vocabulary and explicit antisymmetric list.
 * @returns The seam report and how many classifier requests it made.
 */
async function assessStoredReversal(
  slug: string,
  fields: DeclarationFields,
): Promise<{ report: Awaited<ReturnType<typeof assessCommittedGraphChange>>; requests: number }> {
  return await withPrecedesReversal(slug, async (fixture, changes) => {
    const { runtime, requests } = runtimeWithAnswers(1);
    const report = await assessCommittedGraphChange({
      stackId: fixture.stackId,
      change: changes.compileChange,
      ...fields,
      runtime,
      databaseUrl: "postgres://never-dialled-by-this-case",
      run: (work) => fixture.db.transaction(work),
    });
    return { report, requests: requests() };
  });
}

describe("assessCommittedGraphChange resolves the effective ontology's declaration", () => {
  it("uses PRECEDES from defaultOntology when no classVocabulary is handed", async () => {
    const observed = await assessStoredReversal("antisym-default-ontology", {});

    expect(observed.report?.status).toBe("evaluated");
    if (observed.report?.status !== "evaluated") return;
    expect(observed.report.findings.length).toBeGreaterThan(0);
    expect(observed.requests).toBe(1);
  }, 30_000);

  it("declares no axiom for an explicit classVocabulary without one, and honours the request list", async () => {
    const silent = await assessStoredReversal("antisym-explicit-vocab", {
      classVocabulary: defaultTypeCatalog(),
    });
    const declared = await assessStoredReversal("antisym-request-list", {
      classVocabulary: defaultTypeCatalog(),
      antisymmetricRelationshipTypes: ["PRECEDES"],
    });

    expect(silent.report?.status).toBe("evaluated");
    if (silent.report?.status === "evaluated") expect(silent.report.findings).toEqual([]);
    expect(silent.requests).toBe(0);

    expect(declared.report?.status).toBe("evaluated");
    if (declared.report?.status !== "evaluated") return;
    expect(declared.report.findings.length).toBeGreaterThan(0);
    expect(declared.requests).toBe(1);
  }, 30_000);

  it("lets an explicit empty list override the default ontology's PRECEDES axiom", async () => {
    const observed = await assessStoredReversal("antisym-explicit-empty", {
      classVocabulary: defaultOntology(),
      antisymmetricRelationshipTypes: [],
    });

    expect(observed.report?.status).toBe("evaluated");
    if (observed.report?.status === "evaluated") expect(observed.report.findings).toEqual([]);
    expect(observed.requests).toBe(0);
  }, 30_000);
});
