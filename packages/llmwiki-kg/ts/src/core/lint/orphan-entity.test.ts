/**
 * @file packages/llmwiki-kg/ts/src/core/lint/orphan-entity.test.ts
 * @description S7, A5's detector: every entity of one Stack that no relationship row names on
 * either side, as a finding naming the entity — the one rule the orphan axis measures.
 *
 * ## Why the direction case is the load-bearing one
 *
 * `ontology_relationships` is DIRECTED: `from_entity_id` and `to_entity_id` are two separate
 * foreign keys into `ontology_entities` (`db/schema.sql:185-186`), so an entity that is only
 * ever the target of an edge is connected, and one that is only ever its source is connected
 * too. A predicate that looked at one column would not report a smaller list — it would report
 * the graph upside down, turning every sink into an orphan while every source looked clean. The
 * case below stores one edge and requires both of its endpoints to be absent from the findings.
 *
 * ## Why the stack-scope case exists
 *
 * The two endpoint columns are foreign keys into `ontology_entities(id)`, not into the pair
 * `(stack_id, id)`, so a relationship row stored under ANOTHER Stack can name this Stack's
 * entity. It must not count as a connection: the predicate carries
 * `relationship.stack_id = entity.stack_id` for exactly that reason, and the ported `not exists`
 * is the one place that condition can be lost.
 *
 * ## Why the ordering case is separate
 *
 * The finding list is the lint's public product, so its order is part of it: a caller diffing
 * two runs must not see churn because PostgreSQL returned a name in a different heap order. The
 * case therefore names its orphans out of alphabetical order and requires the ordered list.
 */
import { describe, expect, it } from "vitest";

import { freshDatabaseUrl } from "../../schema-open-classification-harness.js";
import { kgAxisStack, withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import { withClient } from "../../testing/per-run-database.js";
import type { KgFinding } from "./findings.js";
import {
  KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE,
  KG_ORPHAN_ENTITY_RULE,
  detectOrphanEntities,
} from "./orphan-entity.js";

/** The rule id S7 names for A5, pinned VERBATIM. */
const PINNED_RULE = "kg.orphan-entity";

/**
 * The third state's rule id, also pinned VERBATIM and not read from the module.
 *
 * The literals are the pin: a renamed constant has to move this line, so the id a consumer
 * filters on cannot change inside a passing test.
 */
const PINNED_REJECTED_ONLY_RULE = "kg.orphan-entity-rejected-only";

/** The finding for an entity nothing touches, in the exact words the rule emits. */
function orphan(name: string): KgFinding {
  return {
    rule: PINNED_RULE,
    severity: "info",
    tier: "deterministic",
    // The declared tier, pinned as a literal like every other field: this rule reports a gap, so it
    // speaks at `LOW`, and a rule that started declaring something else has to move this line.
    threat: "LOW",
    class: "entity",
    subject: name,
    message: `entity "${name}" has no relationship in this index`,
    engine: "deterministic",
    assumption: "closed-world",
  };
}

/** The finding for an entity whose every stored edge the ontology refused, in the rule's words. */
function rejectedOnly(name: string): KgFinding {
  return {
    rule: PINNED_REJECTED_ONLY_RULE,
    severity: "warning",
    tier: "deterministic",
    // A connection the graph claims and every stored fact denies: the middle band, and the whole
    // reason this rule is not the orphan's sibling in tier as well as in state.
    threat: "MEDIUM",
    class: "entity",
    subject: name,
    message: `entity "${name}" is connected only by relationships this ontology rejected`,
    engine: "deterministic",
    assumption: "closed-world",
  };
}

/** One edge a case stores: its endpoints by entity index, and the verdict the row carries. */
type VerdictEdge = readonly [number, number, "accepted" | "rejected"];

/** Build the Stack a case describes, with each edge's verdict, and run the detector over it. */
async function lintVerdicts(
  slug: string,
  names: readonly string[],
  edges: readonly VerdictEdge[],
): Promise<readonly KgFinding[]> {
  return await withKgAxisFixture(slug, async ({ db, stackId, entities, relationships }) => {
    const ids = await entities(names.map((name) => ({ name })));
    // One edge per entry, typed by its position so two rows never share a type by accident.
    await relationships(
      ids,
      edges.map(
        ([from, to, verdict], index) => [`links-${String(index)}`, from, to, verdict] as const,
      ),
    );
    return await detectOrphanEntities(db, stackId);
  });
}

/**
 * Build the Stack a case describes and run the detector over it, every edge `accepted`.
 *
 * The two-edge cases state no verdict because the stored default IS `accepted`; they share
 * {@link lintVerdicts} so the one insert path is written once.
 */
async function lint(
  slug: string,
  names: readonly string[],
  pairs: readonly (readonly [number, number])[],
): Promise<readonly KgFinding[]> {
  return await lintVerdicts(
    slug,
    names,
    pairs.map(([from, to]) => [from, to, "accepted"] as const),
  );
}

describe("A5 — an entity no relationship row names, on either side", () => {
  it("reports it as an info entity finding naming the entity, in the rule's exact words", async () => {
    const findings = await lint(
      "lint-orphan-positive",
      ["Billing Service", "Payment Gateway", "Ledger"],
      [[0, 1]],
    );

    expect(findings).toEqual([orphan("Ledger")]);
    expect(findings[0]?.rule).toBe(KG_ORPHAN_ENTITY_RULE);
  });

  it("counts BOTH endpoint columns, so either side of one edge is a connection", async () => {
    const findings = await lint(
      "lint-orphan-directions",
      ["Billing Service", "Payment Gateway"],
      [[0, 1]],
    );

    // Billing Service is only ever `from_entity_id`, Payment Gateway only ever `to_entity_id`.
    expect(findings).toEqual([]);
  });
});

describe("A5 — determinism: one order, whatever the rows say", () => {
  it("orders the findings by rule, class and subject, and never by row arrival", async () => {
    const findings = await lint(
      "lint-orphan-order",
      ["Zebra", "Alias", "Middle"],
      [],
    );

    expect(findings.map((finding) => finding.subject)).toEqual(["Alias", "Middle", "Zebra"]);
    expect(findings).toEqual([orphan("Alias"), orphan("Middle"), orphan("Zebra")]);
  });
});

describe("S3 — the finding names the engine that produced it and the assumption it rests on", () => {
  it("says deterministic and closed-world: the rule reads absence as a violation", async () => {
    const findings = await lint("lint-orphan-engine", ["Ledger"], []);

    // A6's rule reads stored rows and reports a value nobody stored as a violation, so its pair is
    // the deterministic closed-world one. Pinned here so that relabelling the rule is a visible
    // change to this line rather than a silent rewrite of what the finding claims.
    expect(findings.map((finding) => [finding.engine, finding.assumption])).toEqual([
      ["deterministic", "closed-world"],
    ]);
  });
});

describe("A5 — the Stack is the scope of the connection", () => {
  it("does not let another Stack's relationship row save an entity from being an orphan", async () => {
    const findings = await withClient(freshDatabaseUrl(), async (client) => {
      const homeStack = await kgAxisStack(client, "lint-orphan-scope-home");
      const otherStack = await kgAxisStack(client, "lint-orphan-scope-other");
      const [home] = await homeStack.entities([{ name: "Ledger" }]);
      const [source] = await otherStack.entities([{ name: "Billing Service" }]);
      if (home === undefined || source === undefined) throw new Error("fixture lost an entity");
      await client`
        insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
        values (${otherStack.stackId}, ${source}, ${home}, 'foreign-edge')`;
      return await detectOrphanEntities(homeStack.db, homeStack.stackId);
    });

    expect(findings).toEqual([orphan("Ledger")]);
  });
});

describe("A5 — an entity whose every stored edge the ontology refused", () => {
  it("reports it under the rejected-only rule, naming the entity", async () => {
    const findings = await lintVerdicts(
      "lint-orphan-rejected-only",
      ["Billing Service", "Payment Gateway"],
      [[0, 1, "rejected"]],
    );

    // BEFORE this rule existed the list was EMPTY: the refused row is a stored row, so the
    // existence test found a connection and the graph reported these two entities as connected
    // by facts its own ontology denies. Both endpoints move, because the edge is one row and it
    // names both of them.
    expect(findings).toEqual([rejectedOnly("Billing Service"), rejectedOnly("Payment Gateway")]);
    expect(findings[0]?.rule).toBe(KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE);
    // And it is NOT an orphan: the graph does hold edges naming these entities.
    expect(findings.map((finding) => finding.rule)).not.toContain(KG_ORPHAN_ENTITY_RULE);
  });

  it("says the connections were refused, and never that the entity is unconnected", async () => {
    const findings = await lintVerdicts(
      "lint-orphan-rejected-only-words",
      ["Ledger", "Payment Gateway"],
      [[0, 1, "rejected"]],
    );
    const message = findings[0]?.message ?? "";

    // The claim is about the VERDICT, not about absence: these entities carry edges.
    expect(message).toContain("connected only by relationships this ontology rejected");
    expect(message).toContain('"Ledger"');
    expect(message).not.toContain("no relationship");
  });

  it("stays silent when ONE accepted edge names the entity, refused edges and all", async () => {
    const findings = await lintVerdicts(
      "lint-orphan-rejected-only-mixed",
      ["Billing Service", "Payment Gateway", "Ledger"],
      [
        [0, 1, "accepted"],
        [1, 2, "accepted"],
        [0, 2, "rejected"],
      ],
    );

    // Billing Service's refused edge is A4's finding, not this rule's: one accepted edge is a
    // connection, and the state this rule names is "none of them was accepted". Every entity here
    // carries one, which is why the list is empty.
    expect(findings).toEqual([]);
  });
});

describe("the three states PARTITION every entity no accepted edge names", () => {
  it("puts each such entity under exactly one rule, and the accepted ones under neither", async () => {
    // Six entities, all three states, and one entity carrying an accepted AND a refused edge:
    //   accepted:  Accepted Source → Accepted Target, Mixed Node → Accepted Target
    //   refused:   Refused Source → Refused Target, Mixed Node → Refused Target
    //   no edge:   Lonely Ledger
    const findings = await lintVerdicts(
      "lint-orphan-partition",
      [
        "Accepted Source",
        "Accepted Target",
        "Lonely Ledger",
        "Refused Source",
        "Refused Target",
        "Mixed Node",
      ],
      [
        [0, 1, "accepted"],
        [3, 4, "rejected"],
        [5, 1, "accepted"],
        [5, 4, "rejected"],
      ],
    );
    const subjectsOf = (rule: string): readonly string[] =>
      findings.filter((finding) => finding.rule === rule).map((finding) => finding.subject);
    const orphans = subjectsOf(PINNED_RULE);
    const rejectedOnlySubjects = subjectsOf(PINNED_REJECTED_ONLY_RULE);

    // The population the two rules must cover, named here rather than counted from them: every
    // entity no ACCEPTED edge names. `Mixed Node` is out because one of its edges was accepted.
    const noAcceptedEdge = ["Lonely Ledger", "Refused Source", "Refused Target"];

    // COVER: the union is the whole population, so nothing falls in NO state.
    expect([...orphans, ...rejectedOnlySubjects].sort()).toEqual(noAcceptedEdge);
    // DISJOINT: nothing falls in TWO states.
    expect(orphans.filter((name) => rejectedOnlySubjects.includes(name))).toEqual([]);
    // And each rule reports its own state, so the union is not covering by accident.
    expect(orphans).toEqual(["Lonely Ledger"]);
    expect(rejectedOnlySubjects).toEqual(["Refused Source", "Refused Target"]);
  });
});
