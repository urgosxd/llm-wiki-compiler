/**
 * @file packages/llmwiki-kg/ts/src/core/retirement-filter.test.ts
 * @description A row carrying the retirement mark is absent from a graph read, and a row without it
 * is still served (S3).
 *
 * ## Why the mark is written by the case and not by the product
 *
 * Nothing marks a row yet: retraction still deletes (T3 replaces those two statements), so the only
 * way to prove the filter does anything is for the case to stamp `retired_at` itself. The stamp is a
 * fixture write on the case's own connection, which is exactly the seam the product will use later —
 * the column, not a second table, is the whole mechanism.
 *
 * ## Why the cases read through `readStackGraph`
 *
 * The claim under test is a property of the READ, not of the clause: an entity read that forgets the
 * fragment still answers, and only the payload shows it. `readStackGraph` is the public read that
 * carries one entity statement and one relationship statement (plus the count that must agree with
 * the page), so one call proves the three statements answer the same population.
 *
 * ## Why the edge also has to be proved on the PAGE context
 *
 * The page context is a second pair of reads over the same edge rows, anchored on
 * `from ontology_relationships r` and reaching the entity only through an INNER join. Filtering the
 * joined entity alone leaves a retired EDGE on the page while `core/lint/missing-relation.ts`,
 * spliced at that same edge, treats it as absent — one edge existing for one surface and not the
 * other. Only `gatherEntityContext` shows that, and it reads both directions, so one case covers
 * the outgoing and the incoming statement.
 *
 * ## Why the orphan case reads through the lint instead
 *
 * One reach is NESTED rather than statement-level: `core/lint/orphan-entity.ts` decides orphaning
 * with a `not exists` subquery over `ontology_relationships` inside an already-spliced statement, so
 * an unfiltered subquery lets a retired edge satisfy the existence test and hides an entity that
 * every other read treats as unconnected — two lint rules disagreeing about whether the same edge
 * connects two entities. Only that lint's own entry point shows it, so the case calls
 * `detectOrphanEntities`.
 *
 * ## Why the label case reads a LABEL join and not a visibility statement
 *
 * `core/contradiction/neighbourhood-on-transaction.ts` resolves each endpoint name through a
 * `left join ontology_entities`, and S3 says that join must NOT be filtered: the deciding row is the
 * relationship, so a retired endpoint leaves a visible edge whose name is still its own. Splicing the
 * clause there would be a one-line "consistency" edit that every other case in this file passes, and
 * the row it breaks is a visible relationship with a null name — which is why the case asserts the
 * NAME and the population together rather than the edge's presence alone.
 *
 * ## Why one case needs no database at all
 *
 * Splicing a fragment into a statement that already binds parameters is safe only because the
 * fragment binds NONE of its own: it is `sql.raw` inside a `sql` template, so it cannot renumber a
 * `$1`/`$2` written anwhere around it. That is a property of the rendered query, so `PgDialect`
 * alone proves it and no row has to exist.

 * ## What each case would have proved without the mark
 *
 * Both cases assert the UNMARKED rows are still returned beside the marked one's absence. A filter
 * that dropped the table — the plausible bug, since splicing `retired_at is null` onto the wrong
 * alias produces an error or an empty page rather than a wrong name — would pass a bare absence
 * assertion and fail the second half.
 */
import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { idOf, withKgAxisFixture } from "../testing/kg-axis-suite.js";
import type { KgAxisFixture } from "../testing/kg-axis-suite.js";
import { relationshipEdgesOnTransaction } from "./contradiction/neighbourhood-on-transaction.js";
import { measureEndpointIntegrity } from "./health/endpoint-integrity.js";
import { detectOrphanEntities } from "./lint/orphan-entity.js";
import { gatherEntityContext } from "./page/context-read.js";
import type { EntityPageContext } from "./page/context.js";
import { retirementClause } from "./retirement-filter.js";
import type { StackGraphDto } from "./stack_graph.js";
import { readStackGraph } from "./stack_graph.js";

/** Everything a caller does not narrow: the wide confidence floor and a page above both cases. */
const WIDE = { minConfidence: 0, limit: 50 } as const;

/** The payload of one read, refusing the resolver's error instead of asserting around it. */
async function readGraph(fixture: KgAxisFixture): Promise<StackGraphDto> {
  const result = await readStackGraph(fixture.db, { ...WIDE, stackId: fixture.stackId });
  if (!result.ok) throw new Error(`readStackGraph refused the fixture Stack: ${result.error.body.detail}`);
  return result.value;
}

describe("a retired graph row is absent from the read that would serve it (S3)", () => {
  it("drops the marked entity and keeps the entities beside it", async () => {
    await withKgAxisFixture("retirement-entity", async (fixture) => {
      const ids = await fixture.namedEntities([{ name: "Acme" }, { name: "Ada" }, { name: "Ledger" }]);
      const ada = ids.get("Ada");
      if (ada === undefined) throw new Error("the fixture stored no entity named Ada");
      await fixture.client`update ontology_entities set retired_at = now() where id = ${ada}`;

      const graph = await readGraph(fixture);

      expect(graph.nodes.map((node) => node.label)).toEqual(["Acme", "Ledger"]);
      expect(graph.node_count).toBe(2);
      expect(graph.truncated).toBe(false);
    });
  });

  it("drops the marked edge and keeps the edge beside it", async () => {
    await withKgAxisFixture("retirement-edge", async (fixture) => {
      const ids = await fixture.namedEntities([{ name: "Acme" }, { name: "Ada" }]);
      const [kept, retired] = await fixture.relationships(
        [...ids.values()],
        [
          ["EMPLOYS", 0, 1],
          ["MENTIONS", 0, 1],
        ],
      );
      if (kept === undefined || retired === undefined) {
        throw new Error("the fixture stored fewer than the two edges the case names");
      }
      await fixture.client`update ontology_relationships set retired_at = now() where id = ${retired}`;

      const graph = await readGraph(fixture);

      expect(graph.edges.map((edge) => edge.type)).toEqual(["EMPLOYS"]);
      expect(graph.edge_count).toBe(1);
      expect(graph.node_count).toBe(2);
    });
  });
});

/** Every edge a page context carries, as `direction type`, so one assertion names both reads. */
function edgesOn(context: EntityPageContext | null): string[] {
  if (context === null) throw new Error("the page read answered no context for a stored entity");
  return [...context.outgoing, ...context.incoming].map((row) => `${row.direction} ${row.type}`);
}

describe("a retired edge is not an edge on the page of either endpoint (S3)", () => {
  it("drops the marked edge from the outgoing and the incoming page read", async () => {
    await withKgAxisFixture("retirement-page", async (fixture) => {
      const ids = await fixture.namedEntities([{ name: "Acme" }, { name: "Ada" }]);
      const [edge] = await fixture.relationships([...ids.values()], [["EMPLOYS", 0, 1]]);
      if (edge === undefined) throw new Error("the fixture stored no edge named EMPLOYS");

      // The unmarked graph is the control: the pages below lose the edge because of the mark, and
      // never because the fixture stored nothing or a statement dropped the row for another reason.
      expect(edgesOn(await gatherEntityContext(fixture.db, idOf(ids, "Acme")))).toEqual(["outgoing EMPLOYS"]);
      expect(edgesOn(await gatherEntityContext(fixture.db, idOf(ids, "Ada")))).toEqual(["incoming EMPLOYS"]);

      await fixture.client`update ontology_relationships set retired_at = now() where id = ${edge}`;

      // The case's own precondition: the row still exists and its mark is set, so the absence below
      // is the mark's and not a deletion's.
      const marked = await fixture.client<{ retired_at: Date | null }[]>
        `select retired_at from ontology_relationships where id = ${edge}`;
      expect(marked.map((row) => row.retired_at)).toHaveLength(1);
      expect(marked[0]?.retired_at).not.toBeNull();

      expect(edgesOn(await gatherEntityContext(fixture.db, idOf(ids, "Acme")))).toEqual([]);
      expect(edgesOn(await gatherEntityContext(fixture.db, idOf(ids, "Ada")))).toEqual([]);
    });
  });
});

describe("a retired edge is not an edge in a NESTED reach either (S3)", () => {
  it("reports both endpoints of the only edge between them as orphans", async () => {
    await withKgAxisFixture("retirement-orphan", async (fixture) => {
      const ids = await fixture.namedEntities([{ name: "Acme" }, { name: "Ada" }]);
      const [edge] = await fixture.relationships([...ids.values()], [["EMPLOYS", 0, 1]]);
      if (edge === undefined) throw new Error("the fixture stored no edge named EMPLOYS");
      await fixture.client`update ontology_relationships set retired_at = now() where id = ${edge}`;

      // The case's own precondition: the row still exists and still names both endpoints, so what
      // it asserts cannot be true because the edge went away — only because it is retired.
      const marked = await fixture.client<{ retired_at: Date | null }[]>
        `select retired_at from ontology_relationships where id = ${edge}`;
      expect(marked.map((row) => row.retired_at)).toHaveLength(1);
      expect(marked[0]?.retired_at).not.toBeNull();

      const findings = await detectOrphanEntities(fixture.db, fixture.stackId);

      expect(findings.map((finding) => finding.subject)).toEqual(["Acme", "Ada"]);
    });
  });
});

describe("a retired endpoint still names the edge it terminates (S3)", () => {
  it("keeps a live edge named by both endpoints, the retired one included", async () => {
    await withKgAxisFixture("retirement-label", async (fixture) => {
      const ids = await fixture.namedEntities([{ name: "Acme" }, { name: "Ada" }]);
      const [edge] = await fixture.relationships([...ids.values()], [["EMPLOYS", 0, 1]]);
      if (edge === undefined) throw new Error("the fixture stored no edge named EMPLOYS");

      // The mark goes on the TARGET ENTITY, never on the edge: the edge stays live, so only a
      // label join that was wrongly filtered can leave it unnamed.
      const ada = idOf(ids, "Ada");
      await fixture.client`update ontology_entities set retired_at = now() where id = ${ada}`;

      // The case's own preconditions: the edge row exists and the marked entity row still exists
      // with its mark set, so nothing below can hold because a row went away.
      const marked = await fixture.client<{ retired_at: Date | null }[]>
        `select retired_at from ontology_entities where id = ${ada}`;
      expect(marked.map((row) => row.retired_at)).toHaveLength(1);
      expect(marked[0]?.retired_at).not.toBeNull();

      const change = {
        stackId: fixture.stackId,
        touchedEntityIds: [...ids.values()],
        writtenRelationships: 1,
      };
      const edges = await relationshipEdgesOnTransaction(fixture.db).edgesFor(change);

      // The label joins are not the visibility decision: the edge is visible AND both names resolve.
      expect(edges.map((row) => row.type)).toEqual(["EMPLOYS"]);
      expect(edges[0]?.id).toBe(edge);
      expect(edges[0]?.fromName).toBe("Acme");
      expect(edges[0]?.toName).toBe("Ada");

      // The other label join: a retired endpoint is NOT a missing one, and the edge still counts.
      const axis = await measureEndpointIntegrity(fixture.db, fixture.stackId);
      expect(axis.state).toBe("measured");
      expect(axis.population).toBe(1);
      expect(axis.count).toBe(0);
    });
  });
});

describe("the fragment binds no parameter (S3)", () => {
  it("renders between two bind parameters without renumbering either of them", () => {
    const rendered = new PgDialect().sqlToQuery(
      sql`select 1 from t where a = ${1} ${retirementClause("r")} and b = ${2}`,
    );

    const fragment = rendered.sql.indexOf("r.retired_at is null");
    expect(rendered.sql).toContain("r.retired_at is null");
    expect(rendered.sql).toContain("a = $1");
    expect(rendered.sql).toContain("b = $2");
    expect(fragment).toBeGreaterThan(rendered.sql.indexOf("a = $1"));
    expect(fragment).toBeLessThan(rendered.sql.indexOf("b = $2"));
    expect(rendered.params).toEqual([1, 2]);
  });
});
