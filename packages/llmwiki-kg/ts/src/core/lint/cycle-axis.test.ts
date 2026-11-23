/**
 * @file packages/llmwiki-kg/ts/src/core/lint/cycle-axis.test.ts
 * @description S5, A10's one record: a REFUSAL carrying the ontology's silence when nothing is
 * declared acyclic, and a measurement over the declared types' graph once something is.
 *
 * ## Why the refusal shape is pinned and not only the reason
 *
 * A refusal is only honest while its figures are absent: a `count` of `0` under `measured` is
 * the false zero this axis exists to prevent, and a `population` a reader could divide by is the
 * same lie wearing a denominator. So the refusal cases assert the state, both figures, the empty
 * item list and the key set — every place a repair could turn a refusal into a result — beside
 * the reason, which is the record's whole content.
 *
 * ## Why the reason is compared twice
 *
 * The sentence is quoted verbatim here and compared with the exported constant: a module that
 * reworded it would pass one assertion and fail the other, which is the only way a test can hold
 * a string that no consumer can otherwise check.
 *
 * ## Why a refusal case takes a Stack id no row holds
 *
 * The refusal is knowledge about the DECLARATION, not a result about any data, so a Stack nobody
 * created must answer it. A refusal that needed readable rows would be a measurement wearing a
 * refusal's word — and the id is a valid uuid on purpose, so the read can ask and nothing answers.
 *
 * ## Why the measured cases assert the finding and the record together
 *
 * A10 is one rule with two products: the per-finding list a consumer accepts one cycle from, and
 * the one record the graph-health report states. A case that checked only the record could not
 * tell a correct finding from a wrong one, and a case that checked only the finding could not
 * tell whether the axis counted it. Every measured case therefore asserts both, and the silent
 * cases assert the findings are EXACTLY empty as well as the record's figure — silence is a
 * result, and `[]` is what makes it one.
 *
 * ## Why the identity case exists
 *
 * S3 is the spec that makes a cycle actionable: three rotations of one cycle is one defect, and
 * one defect must yield one finding id or the human justifies the same cycle three times. The
 * case derives the id from each rotation directly AND compares it with the id the composed report
 * earns for the same graph stored in a different order — because a traversal that depended on row
 * order would pass the first half and fail the second.
 *
 * ## Why the paths are compared with a rotation rule written out here
 *
 * The finding's message must state the FULL ordered path (S4), and the assertion is exact rather
 * than a `toContain`, so the canonical rotation D4 defines is spelled out in this file instead of
 * being imported from the implementation under test: a case that called `cycleKey` to build its
 * own expectation would agree with any rotation the implementation chose.
 */
import { describe, expect, it } from "vitest";

import {
  expectMeasured,
  expectMeasuredEmpty,
  expectRefused,
  idOf,
  withKgAxisFixture,
} from "../../testing/kg-axis-suite.js";
import type { EntityRow, KgAxisFixture, RelationshipTriple } from "../../testing/kg-axis-suite.js";
import { cycleKey } from "../rdf/cycle-detection.js";
import { KG_RELATIONSHIP_CYCLE_RULE } from "../rdf/rules.js";
import {
  CYCLES_POPULATION_LABEL,
  GRAPH_CYCLES_AXIS,
  NO_ACYCLIC_TYPE_REASON,
  acyclicTypesZeroReason,
  measureGraphCycles,
} from "./cycle-axis.js";
import { cycleFinding, detectGraphCycles } from "./graph-cycles.js";
import { deriveFindingId, stampFindingIds } from "./finding-id.js";
import type { KgFinding, KgIdentifiedFinding } from "./findings.js";

/** The axis id A10 is served under, pinned VERBATIM. */
const PINNED_AXIS = "A10-graph-cycles";

/** The refusal, pinned VERBATIM: the ontology declares no acyclic relationship type. */
const PINNED_REASON =
  "the ontology declares no acyclic relationship type, so cycle validation is unavailable";

/** The rule id this axis counts, pinned VERBATIM beside the module's own constant. */
const PINNED_RULE = "kg.relationship-cycle";

/** The declared acyclic relationship type every case stores its edges under. */
const TYPE = "DEPENDS_ON";

/** A second relationship type, declared but NOT declared acyclic. */
const OTHER_TYPE = "CONTAINS";

/** The declaration the measured cases store: exactly one relationship type is acyclic. */
const ACYCLIC_ONTOLOGY = {
  entityTypes: ["SERVICE"],
  relationshipTypes: [TYPE, OTHER_TYPE],
  acyclicRelationshipTypes: [TYPE],
};

/** The declaration a refusal case stores: relationship types, none of them declared acyclic. */
const NO_ACYCLIC_ONTOLOGY = {
  entityTypes: ["SERVICE"],
  relationshipTypes: [TYPE],
};

/** Three service entities, in the order every triple indexes them: a, b, c. */
const SERVICES: readonly EntityRow[] = [
  { name: "service a", type: "SERVICE" },
  { name: "service b", type: "SERVICE" },
  { name: "service c", type: "SERVICE" },
];

/** `a→b→c→a`, stored in that order: one cycle of the declared acyclic type. */
const THREE_CYCLE: readonly RelationshipTriple[] = [
  [TYPE, 0, 1],
  [TYPE, 1, 2],
  [TYPE, 2, 0],
];

/** The same three edges, stored starting from the edge that closes the cycle. */
const CYCLE_FROM_C: readonly RelationshipTriple[] = [
  [TYPE, 2, 0],
  [TYPE, 0, 1],
  [TYPE, 1, 2],
];

/** The same three edges again, stored starting from the middle one. */
const CYCLE_FROM_B: readonly RelationshipTriple[] = [
  [TYPE, 1, 2],
  [TYPE, 2, 0],
  [TYPE, 0, 1],
];

/** The instant a supersession case stamps, fixed so nothing in this file depends on the clock. */
const SUPERSEDED_AT = "2026-01-02T03:04:05Z";

/**
 * A Stack id no table holds: a valid uuid, so the read can ask, and no row, so nothing answers.
 */
const ABSENT_STACK_ID = "00000000-0000-0000-0000-000000000000";

/** One measured Stack: what the detector answered, what the axis stated, and the ids it used. */
interface MeasuredStack {
  /** The findings the detector produced, before any id was stamped. */
  readonly findings: readonly KgFinding[];
  /** The record the axis stated over those findings. */
  readonly record: Awaited<ReturnType<typeof measureGraphCycles>>;
  /** The three entity ids, in the order a, b, c — what the expectation sentences spell out. */
  readonly path: readonly string[];
}

/** One Stored Stack whose findings carry the ids a report would serve. */
interface StoredStack {
  readonly stackId: string;
  readonly findings: readonly KgIdentifiedFinding[];
  readonly path: readonly string[];
}

/** One case's Stack: what to declare, what to store, and what to do to it before measuring. */
interface StackCase {
  /** The Stack, document and hash name; unique per case. */
  readonly slug: string;
  /** The relationship rows to store, indexed into the three service entities. */
  readonly triples: readonly RelationshipTriple[];
  /** The declaration to store; {@link ACYCLIC_ONTOLOGY} when the case does not say. */
  readonly ontology?: unknown;
  /** An extra step between storing and measuring — how a case supersedes an edge. */
  readonly act?: (fixture: KgAxisFixture) => Promise<void>;
}

/**
 * Store the ontology and three service entities, and answer their ids in the order a, b, c.
 *
 * @param fixture - The fixture Stack to write through.
 * @param ontology - The declaration to store.
 * @returns The three entity ids, indexed as the relationship triples are.
 */
async function services(
  fixture: KgAxisFixture,
  ontology: unknown,
): Promise<readonly [string, string, string]> {
  await fixture.ontology(ontology);
  const ids = await fixture.namedEntities(SERVICES);
  return [idOf(ids, "service a"), idOf(ids, "service b"), idOf(ids, "service c")];
}

/** The findings a composed run would stamp for this Stack, ids included. */
async function stamped(fixture: KgAxisFixture): Promise<readonly KgIdentifiedFinding[]> {
  return await stampFindingIds(
    fixture.stackId,
    await detectGraphCycles(fixture.db, fixture.stackId),
  );
}

/** The ids of the Stack's CURRENT relationship rows, in the order PostgreSQL returns them. */
async function currentRelationshipIds(fixture: KgAxisFixture): Promise<readonly string[]> {
  const rows = await fixture.client<{ id: string }[]>`
    select id from ontology_relationships
    where stack_id = ${fixture.stackId} and superseded_at is null`;
  return rows.map((row) => row.id);
}

/**
 * Mark relationship rows superseded: the three columns, and nothing else.
 *
 * The same marking `schema-claim-supersession.test.ts` pins, written here because supersession is
 * a state a case must be able to create and no axis fixture writes it.
 *
 * @param fixture - The fixture Stack whose rows are marked.
 * @param ids - The relationship rows to retire.
 */
async function supersede(fixture: KgAxisFixture, ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    await fixture.client`
      update ontology_relationships
      set superseded_at = ${SUPERSEDED_AT},
        superseded_by = ${`relationship:${id}`},
        superseded_reason = 'contradicted'
      where id = ${id}`;
  }
}

/**
 * Build one case's Stack and measure it exactly the way `lintKgStack` composes the two steps.
 *
 * @param stackCase - What to declare, what to store, and any step before measuring.
 * @returns The detector's findings, the axis record, and the entity ids the case used.
 */
async function measureStack(stackCase: StackCase): Promise<MeasuredStack> {
  return await withKgAxisFixture(stackCase.slug, async (fixture) => {
    const path = await services(fixture, stackCase.ontology ?? ACYCLIC_ONTOLOGY);
    await fixture.relationships(path, stackCase.triples);
    if (stackCase.act !== undefined) await stackCase.act(fixture);
    const findings = await detectGraphCycles(fixture.db, fixture.stackId);
    return {
      findings,
      record: await measureGraphCycles(fixture.db, fixture.stackId, findings),
      path,
    };
  });
}

/**
 * Store one graph in one order on a fresh Stack and answer the ids a report would serve for it.
 *
 * @param slug - The Stack's name; unique per ordering.
 * @param triples - The relationship rows, in the order the case wants them stored.
 * @returns The Stack id, the stamped findings, and the entity ids.
 */
async function storeInOrder(
  slug: string,
  triples: readonly RelationshipTriple[],
): Promise<StoredStack> {
  return await withKgAxisFixture(slug, async (fixture) => {
    const path = await services(fixture, ACYCLIC_ONTOLOGY);
    await fixture.relationships(path, triples);
    return { stackId: fixture.stackId, findings: await stamped(fixture), path };
  });
}

/**
 * The cycle rotated to start at its smallest entity id, direction preserved — D4, written out.
 *
 * @param path - The cycle's entity ids, OPEN: a self-loop is the one-id cycle `[A]`.
 * @returns The same cycle, starting at its smallest id.
 */
function rotateToSmallest(path: readonly string[]): readonly string[] {
  let start = 0;
  for (let index = 1; index < path.length; index += 1) {
    if (path[index]! < path[start]!) start = index;
  }
  return [...path.slice(start), ...path.slice(0, start)];
}

/** The closed path a finding states: the canonical rotation, its first id repeated at the end. */
function closedPath(path: readonly string[]): readonly string[] {
  const open = rotateToSmallest(path);
  return [...open, open[0]!];
}

/**
 * The finding's message, spelled out from S4's template.
 *
 * @param path - The cycle, open in the direction the edges state it.
 * @returns The sentence the finding must carry, verbatim.
 */
function expectedMessage(path: readonly string[]): string {
  return (
    `declared acyclic relationship type "${TYPE}" forms a cycle: ` + closedPath(path).join(" -> ")
  );
}

/**
 * The finding's subject, spelled out from S3's requirement: the cycle key of the canonical cycle.
 *
 * @param path - The cycle, open in the direction the edges state it.
 * @returns `<type>:<id1>-><id2>->...-><id1>`.
 */
function expectedSubject(path: readonly string[]): string {
  return `${TYPE}:${closedPath(path).join("->")}`;
}

/** The three rotations of a three-entity cycle, starting at each entity in turn. */
function rotationsOf(path: readonly string[]): readonly (readonly string[])[] {
  const [a, b, c] = path as readonly [string, string, string];
  return [
    [a, b, c],
    [b, c, a],
    [c, a, b],
  ];
}

/**
 * Assert that every rotation of one cycle and the report itself name ONE finding (S3).
 *
 * @param stack - The Stack whose report was stamped.
 * @param rotations - The same cycle, rotated to start at each of its entities.
 * @returns The three rotation ids, so a caller can quote them.
 */
function expectOneCycleId(
  stack: StoredStack,
  rotations: readonly (readonly string[])[],
): readonly string[] {
  const ids = rotations.map((rotation) =>
    deriveFindingId(stack.stackId, cycleFinding(TYPE, rotation), 0),
  );
  expect(stack.findings).toHaveLength(1);
  // One cycle, one id: three rotations, one derivation, and the report earns the same one.
  expect(new Set(ids).size).toBe(1);
  expect(stack.findings[0]!.id).toBe(ids[0]!);
  // The stored order cannot reach the CONTENT either, and the content is what the id hashes.
  expect(stack.findings[0]!.subject).toBe(expectedSubject(stack.path));
  return ids;
}

/**
 * Assert the whole shape of one cycle finding: which rule spoke, how loudly, on what, and why.
 *
 * @param finding - The finding the detector produced.
 * @param path - The cycle, open in the direction its edges state it.
 */
function expectCycleFinding(finding: KgFinding, path: readonly string[]): void {
  // The rule id is pinned twice: the sentence in this file and the constant the module serves.
  expect(KG_RELATIONSHIP_CYCLE_RULE).toBe(PINNED_RULE);
  expect(finding.rule).toBe(PINNED_RULE);
  expect(finding.class).toBe("relationship");
  expect(finding.severity).toBe("warning");
  expect(finding.tier).toBe("deterministic");
  // The axiom is declared and the edges are stored, so a found cycle is a violation rather than
  // an open-world possibility.
  expect(finding.assumption).toBe("closed-world");
  // The traversal this package runs itself: not a shape, and not an entailment.
  expect(finding.engine).toBe("typescript");
  expect(finding.message).toBe(expectedMessage(path));
  // S3: the subject IS the cycle key, so every rotation of this cycle names one finding.
  expect(finding.subject).toBe(expectedSubject(path));
  expect(finding.subject).toBe(cycleKey(TYPE, path));
}

describe("A10 — no relationship type is declared acyclic, so the record refuses", () => {
  it("reports no-verificado under its own axis id, carrying the reason and no readable figure", async () => {
    // A Stack exists and is still not read: this refusal is knowledge about the declaration, not a
    // result about any data.
    const record = await withKgAxisFixture("a10-refusal", async (fixture) =>
      measureGraphCycles(fixture.db, ABSENT_STACK_ID, []),
    );

    expect(record.axis).toBe(PINNED_AXIS);
    expect(record.axis).toBe(GRAPH_CYCLES_AXIS);
    expectRefused([record], { pinned: PINNED_REASON, served: NO_ACYCLIC_TYPE_REASON });
  });

  it("still refuses when the declaration names relationship types but declares none acyclic (S1)", async () => {
    // The default must not move: a Stack whose ontology declares relationship types but no
    // acyclicity axiom is never silently measured, however many cycles its rows happen to hold.
    const { findings, record } = await measureStack({
      slug: "a10-declared-not-acyclic",
      ontology: NO_ACYCLIC_ONTOLOGY,
      triples: THREE_CYCLE,
    });

    expect(findings).toEqual([]);
    expect(record.axis).toBe(PINNED_AXIS);
    expectRefused([record], { pinned: PINNED_REASON, served: NO_ACYCLIC_TYPE_REASON });
  });
});

describe("A10 — a declared acyclic type is measured over its own graph", () => {
  it("reports the one cycle it finds, naming the type and the full ordered path (S2, S4)", async () => {
    const { findings, record, path } = await measureStack({
      slug: "a10-one-cycle",
      triples: THREE_CYCLE,
    });

    expect(findings).toHaveLength(1);
    const finding = findings[0]!;
    expectCycleFinding(finding, path);

    // The axis counts the finding over the three edges of the declared type's graph.
    expectMeasured(record, 3, 1);
    expect(record.populationLabel).toBe(CYCLES_POPULATION_LABEL);
    expect(record.items).toEqual([{ id: finding.subject, detail: finding.message }]);
    // A cycle was found, so nothing explains away a structural zero.
    expect(record.reason).toBeUndefined();
  });

  it("derives one finding id for every rotation of one cycle, whichever order it was stored in (S3)", async () => {
    // The projection reads rows `order by id` and the ids are minted per Stack, so two stores of
    // one graph hand the detector two different quad orders.
    const first = await storeInOrder("a10-rotation-identity", CYCLE_FROM_C);
    const second = await storeInOrder("a10-rotation-identity-again", CYCLE_FROM_B);

    const rotationIds = expectOneCycleId(first, rotationsOf(first.path));
    expect(rotationIds).toHaveLength(3);
    // The same graph, stored in another order: another Stack, so its own id, derived from the
    // same canonical cycle over its own entity ids. The ids of two Stacks are never comparable:
    // the Stack id is part of the derivation (`finding-id.ts`) and an id names one Stack.
    expectOneCycleId(second, [second.path]);
  });
});

describe("A10 — a self-loop is a cycle of length one (S5)", () => {
  it("reports a self-loop as a cycle of length one", async () => {
    const { findings, record, path } = await measureStack({
      slug: "a10-self-loop",
      triples: [[TYPE, 0, 0]],
    });
    // One edge from an entity to itself: the closed path states that entity twice.
    const selfLoop = [path[0]!];

    expect(findings).toHaveLength(1);
    const finding = findings[0]!;
    expect(finding.subject).toBe(expectedSubject(selfLoop));
    expect(finding.subject).toBe(cycleKey(TYPE, [path[0]!, path[0]!]));
    expect(finding.message).toBe(expectedMessage(selfLoop));
    expect(finding.message).toBe(
      `declared acyclic relationship type "${TYPE}" forms a cycle: ${path[0]!} -> ${path[0]!}`,
    );
    expectMeasured(record, 1, 1);
    expect(record.items).toEqual([{ id: finding.subject, detail: finding.message }]);
  });
});

describe("A10 — what the declared types' graph does not contain (S7, D7)", () => {
  it("reports nothing when a chain is not closed, and says why the zero is structural", async () => {
    const { findings, record } = await measureStack({
      slug: "a10-chain",
      triples: [
        [TYPE, 0, 1],
        [TYPE, 1, 2],
      ],
    });

    // A chain is not a cycle: nothing is derived from it, so no third edge and no violation.
    expect(findings).toEqual([]);
    expectMeasured(record, 2, 0);
    expect(record.items).toEqual([]);
    expect(record.populationLabel).toBe(CYCLES_POPULATION_LABEL);
    expect(record.reason).toBe(acyclicTypesZeroReason([TYPE]));
    expect(record.reason).toBe(
      "no cycle was found among the relationships of the declared acyclic relationship types " +
        "[DEPENDS_ON], counting only relationships that are not superseded",
    );
  });

  it("measures a declared acyclic type that has no relationships at all as measured-empty (D7)", async () => {
    const { findings, record } = await measureStack({ slug: "a10-no-edges", triples: [] });

    expect(findings).toEqual([]);
    expectMeasuredEmpty(record);
    // With nothing to measure there is no figure to explain: the state says it.
    expect(record.reason).toBeUndefined();
    expect(record.populationLabel).toBe(CYCLES_POPULATION_LABEL);
  });

  it("measures-empty when only a type nobody declared acyclic holds edges (D7, D2)", async () => {
    // Two edges forming a cycle, but of a type the ontology does not declare acyclic: the declared
    // types' graph is empty, so the axis states measured-empty rather than borrowing a reason.
    const { findings, record } = await measureStack({
      slug: "a10-only-other-type-edges",
      triples: [
        [OTHER_TYPE, 0, 1],
        [OTHER_TYPE, 1, 0],
      ],
    });

    expect(findings).toEqual([]);
    expectMeasuredEmpty(record);
    expect(record.reason).toBeUndefined();
  });
});

describe("A10 — only the declared acyclic types are measured (S1, D2)", () => {
  it("does not report a cycle among a type the ontology does not declare acyclic", async () => {
    const { findings, record } = await measureStack({
      slug: "a10-other-type",
      triples: [
        // Two edges of the declared acyclic type: a chain, so no cycle of that type.
        [TYPE, 0, 1],
        [TYPE, 1, 2],
        // A cycle of the type nobody declared acyclic.
        [OTHER_TYPE, 0, 1],
        [OTHER_TYPE, 1, 2],
        [OTHER_TYPE, 2, 0],
      ],
    });

    expect(findings).toEqual([]);
    // The population is the declared type's edges only: the other type's three rows are not
    // measured, so they are not counted either.
    expectMeasured(record, 2, 0);
    expect(record.reason).toBe(acyclicTypesZeroReason([TYPE]));
  });
});

describe("A10 — a superseded edge does not participate in a cycle (S6)", () => {
  it("reports nothing when every edge of the cycle is superseded", async () => {
    const { findings, record } = await measureStack({
      slug: "a10-all-superseded",
      triples: THREE_CYCLE,
      act: async (fixture) => {
        await supersede(fixture, await currentRelationshipIds(fixture));
      },
    });

    // A retracted edge is history: the asserted graph holds no edges of this type at all.
    expect(findings).toEqual([]);
    expectMeasuredEmpty(record);
  });
});

describe("A10 — one superseded edge is enough to break a cycle (S6)", () => {
  it("reports nothing when exactly one edge of the cycle is superseded", async () => {
    const { findings, record } = await measureStack({
      slug: "a10-one-superseded",
      triples: THREE_CYCLE,
      act: async (fixture) => {
        const ids = await currentRelationshipIds(fixture);
        await supersede(fixture, [ids[ids.length - 1]!]);
      },
    });

    expect(findings).toEqual([]);
    // The two live edges were measured, and the zero is structural.
    expectMeasured(record, 2, 0);
    expect(record.reason).toBe(acyclicTypesZeroReason([TYPE]));
  });

  it("reports the cycle when the same edge is not superseded", async () => {
    const { findings, record, path } = await measureStack({
      slug: "a10-edge-not-superseded",
      triples: THREE_CYCLE,
    });

    expect(findings).toHaveLength(1);
    expect(findings[0]!.message).toBe(expectedMessage(path));
    expectMeasured(record, 3, 1);
  });
});
