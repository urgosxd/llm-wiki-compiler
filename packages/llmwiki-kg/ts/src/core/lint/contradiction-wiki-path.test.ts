/**
 * @file packages/llmwiki-kg/ts/src/core/lint/contradiction-wiki-path.test.ts
 * @description S3 and S5: the read the WIKI's kg dimension performs can never report a
 * contradiction finding and can never report `HIGH`, and the rules it already served keep the
 * threat they already declared.
 *
 * ## Why this is the wiki path and not a mock of it
 *
 * `packages/wiki/src/dimensions/kg/index.ts:899` reads its findings through
 * `readFindingsOnTransaction` — that symbol, not a local copy — so a case over that function is a
 * case over the wiki dimension's own finding channel. The dimension cannot import the other way
 * (`eslint.config.mjs` KG_BOUNDARY refuses `kg -> wiki`), so the seam is measured here rather than
 * in a `packages/wiki` suite: the call is the dimension's, the assertion is this package's.
 *
 * ## Why "no HIGH" is stated as a scan and not as a membership check
 *
 * The contradiction rule is absent because it is never composed into `lintKgStack`, and that is a
 * structural fact this unit keeps rather than a list a test could forget to update. The scan is the
 * independent half: whatever a future rule adds, a wiki-side read that reported a `HIGH` would
 * block an ingest, so the case pins the blocking tier at zero over a graph with nothing blocking in
 * it. After `main` demoted `kg.relationship-cycle` to `MEDIUM`, the scan has NO positive control on
 * this path: the sole remaining `HIGH` producer is the contradiction rule, which `lintKgStack`
 * never composes, so this read can only ever answer zero. The positive control lives in
 * `contradiction-wiki-path-configured.test.ts`, which drives the engine directly over the same
 * graph and finds the `HIGH` there — the vocabulary works; this path just cannot carry it.
 *
 * ## Why the entry point's PARAMETERS are asserted, not only its output
 *
 * A case over findings cannot tell "the rule is absent" from "the rule is present and silent":
 * an unconfigured engine answers `[]` on every graph. So the boundary is also pinned where it is
 * STRUCTURAL — `lintKgStack` takes a transaction and a Stack id, and nothing else. There is no
 * parameter through which a compile's change set could arrive, and the type-level assertion below
 * is what fails the moment one is added, before any fixture runs.
 */
import { threatOf } from "@repo/foundation";
import { describe, expect, it } from "vitest";

import type { Database } from "../../db.js";
import { SERVICE_ROWS, idOf, serviceCycle, withKgAxisFixture } from "../../testing/kg-axis-suite.js";
import { KG_RELATIONSHIP_CYCLE_RULE } from "../rdf/rules.js";
import { readFindingsOnTransaction } from "./findings-on-transaction.js";
import { KG_RELATIONSHIP_CYCLE_THREAT } from "./graph-cycles.js";
import { lintKgStack } from "./lint-stack.js";
import { KG_ORPHAN_ENTITY_RULE } from "./orphan-entity.js";
import { KG_SEMANTIC_CONTRADICTION_RULE } from "./semantic-contradiction.js";

/** The relationship type the cycle case declares acyclic. */
const TYPE = "DEPENDS_ON";

/**
 * Type identity, spelled so two structurally different tuples cannot compare equal.
 *
 * The usual conditional-type form would answer `true` for `any` on either side; tying both sides
 * to one generic function keeps the comparison exact, which is what makes it a boundary assertion.
 */
type Equal<Left, Right> =
  (<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2 ? true : false;

/** A compile-time requirement: the argument may only be `true`. */
type Expect<AlwaysTrue extends true> = AlwaysTrue;

/**
 * The entry point's parameter list, as the compiler sees it.
 *
 * Adding ANY third parameter — a change set, a Stack id by another type, a runtime — moves this
 * tuple and makes the annotation below a type error, which `typecheck:kg` and `typecheck:tests`
 * both report. That is the assertion; the runtime case beside it states the same boundary in a
 * form a reader of the suite sees.
 */
const LINT_PARAMETERS: Expect<Equal<Parameters<typeof lintKgStack>, [Database, string]>> = true;

describe("S3 — the wiki's kg read reports no contradiction and no HIGH", () => {
  it("composes neither the contradiction rule nor any blocking threat over a graph with neither", async () => {
    const findings = await withKgAxisFixture("wiki-kg-read-quiet", async (fixture) => {
      await fixture.ontology({ entityTypes: ["PERSON"], relationshipTypes: ["MENTIONS"] });
      await fixture.entities([{ name: "Ada", type: "PERSON" }]);
      return await readFindingsOnTransaction(fixture.db, fixture.stackId);
    });

    expect(findings.map((finding) => finding.rule)).toContain(KG_ORPHAN_ENTITY_RULE);
    expect(findings.map((finding) => finding.rule)).not.toContain(KG_SEMANTIC_CONTRADICTION_RULE);
    // No acyclic type is declared here, so `kg.ontology-acyclicity-undeclared` fires — at `MEDIUM`,
    // never at the blocking class (`rule-catalog.ts`): `HIGH` refuses an ingest, and its remedy is
    // not in a document. So a graph with neither a contradiction nor a blocking threat answers none.
    expect(findings.filter((finding) => threatOf(finding) === "HIGH")).toEqual([]);
  });
});

describe("S5 — the wiki's read has no door a change set could arrive through", () => {
  it("takes exactly a transaction and a Stack id, so it cannot carry a compile's diff", () => {
    expect(LINT_PARAMETERS).toBe(true);
    expect(lintKgStack.length).toBe(2);
  });
});

describe("S5 — an existing rule's prior behaviour holds through the same read", () => {
  it("still reports kg.relationship-cycle with the threat it declares itself", async () => {
    const findings = await withKgAxisFixture("wiki-kg-read-cycle", async (fixture) => {
      await fixture.ontology({
        entityTypes: ["SERVICE"],
        relationshipTypes: [TYPE],
        acyclicRelationshipTypes: [TYPE],
      });
      const ids = await fixture.namedEntities(SERVICE_ROWS);
      await fixture.relationships(
        [idOf(ids, "service a"), idOf(ids, "service b"), idOf(ids, "service c")],
        serviceCycle(TYPE),
      );
      return await readFindingsOnTransaction(fixture.db, fixture.stackId);
    });
    const cycle = findings.find((finding) => finding.rule === KG_RELATIONSHIP_CYCLE_RULE);

    // Read from the rule's own constant, not retyped: `main` demoted this rule to `MEDIUM`, and the
    // extraction this branch added is what lets the assertion follow the constant instead of a
    // sentence. What this case still proves is that an existing rule flows through the wiki's read
    // unchanged, and that the contradiction rule is absent from it.
    expect(cycle?.threat).toBe(KG_RELATIONSHIP_CYCLE_THREAT);
    expect(cycle?.threat).toBe("MEDIUM");
    expect(cycle?.tier).toBe("deterministic");
    expect(findings.some((finding) => finding.rule === KG_SEMANTIC_CONTRADICTION_RULE)).toBe(false);
  });
});
