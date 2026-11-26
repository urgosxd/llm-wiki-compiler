/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-required-relationship-refusal.test.ts
 * @description T4 of `odd/tasks/ontology-cardinality-requirements.md` (S2, S3, S7): a compile over a
 * Stack that violates a requirement its OWN ontology declares answers the STRUCTURAL refusal — the
 * `409` the verdict gate raises, with the write rolled back and no token — and a compliant compile
 * over the same declaration answers `200` and lands.
 *
 * ## Why every case drives a declaration the Stack itself states
 *
 * The verdict gate, `refuseUnlessClear` and the structural `409` existed before this feature with no
 * production producer: `kg.relationship-required-missing` is the first DETERMINISTIC rule to declare
 * `HIGH` (`core/rdf/rules.ts`), so the only honest way to prove the path is to declare a requirement
 * on a real Stack and let the real compile route, the real projection and the real shapes engine
 * produce the finding. Nothing here injects a reader, lifts a tier or writes a finding by hand.
 *
 * ## Why "nothing landed" is a DATABASE read and not only a status
 *
 * The two refusals this system answers are different on purpose (`odd/tasks/high-blocks-and-
 * quarantine.md` L5): the structural one rolls the write back and offers nothing to resolve, while a
 * grave semantic contradiction stores its rows and offers a `res_` token. A status alone cannot tell
 * them apart, so {@link entitiesOf} and {@link edgesOf} read the rows the compile WOULD have written
 * and require them absent, and the compliant case requires the same read to find them.
 *
 * ## Why S3's strictness is pinned as behaviour
 *
 * Validation runs over the WHOLE Stack's projection, not over the compile's change set (the user
 * chose scope A). So a Stack that already holds one unmet requirement refuses EVERY compile until it
 * is fixed, including one that touches none of the offending entities — an operational consequence
 * that must be a pinned fact rather than a discovery in production.
 */
import "../../core/extraction-provider-env.js";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Express } from "express";

import { installFetchStub, uninstallFetchStub } from "../../core/extraction-harness.js";
import { lintKg } from "../../mcp/lint-kg.js";
import { listFindings } from "../../mcp/list-findings.js";
import { payloadOf } from "../../mcp-harness.js";
import {
  createDocument,
  createStack,
  database,
  deleteFixtureRows,
  skipReason,
  stackFingerprint,
  useDomainPrefix,
} from "../ingest-harness.js";
import type { StackFingerprint } from "../ingest-harness.js";
import { withFixtureTenant } from "../fixture-tenant.js";
import {
  buildApp,
  compiled,
  declareOntology,
  ingested,
} from "./compile-verdict-refusal-fixtures.js";

useDomainPrefix("requirement");

/** The rule as a consumer filters on it, spelled as a literal so a rename fails here by value. */
const RULE = "kg.relationship-required-missing";

/**
 * S1's own sentence as a declaration: a use case needs at least one business rule.
 *
 * `MENTIONS` is declared and carries NO requirement, so the violating answer below can write a real
 * relationship that does not satisfy the one requirement — which is what makes the rollback proof
 * cover an edge as well as an entity.
 */
const DECLARATION = {
  entityTypes: ["USE_CASE", "BUSINESS_RULE", "PERSON"],
  relationshipTypes: ["REQUIRES", "MENTIONS"],
  requirements: [{ entityType: "USE_CASE", relationshipType: "REQUIRES", minCount: 1 }],
};

/** The prose both documents are chunked from. One sentence, so one chunk and one chat request. */
const BODY = "El caso de uso checkout menciona la regla de precios.";
const SECOND_BODY = "El auditor revisa el informe trimestral.";

/** One use case that MENTIONS a business rule instead of REQUIRING it: the unmet declaration. */
const VIOLATING = {
  triplets: [
    {
      subject: { type: "use case", name: "checkout" },
      relation: { type: "mentions" },
      object: { type: "business rule", name: "pricing" },
    },
  ],
  entities: [],
};

/** The same two entities, with the relationship the declaration requires. */
const COMPLIANT = {
  triplets: [
    {
      subject: { type: "use case", name: "checkout" },
      relation: { type: "requires" },
      object: { type: "business rule", name: "pricing" },
    },
  ],
  entities: [],
};

/** One person, touching neither entity of the stored violation: S3's off-scope compile. */
const UNRELATED = { triplets: [], entities: [{ type: "person", name: "auditor" }] };

/** The stack-scoped read a rollback proof needs: every entity name stored in one Stack. */
async function entitiesOf(stackId: string): Promise<readonly string[]> {
  return withFixtureTenant(database(), { stackId }, async (tx) =>
    (
      await tx.execute<{ name: string }>(sql`
        select name from ontology_entities where stack_id = ${stackId} order by name`)
    ).map((row) => row.name),
  );
}

/** Every relationship type stored in one Stack, read the same way and from the same transaction. */
async function edgesOf(stackId: string): Promise<readonly string[]> {
  return withFixtureTenant(database(), { stackId }, async (tx) =>
    (
      await tx.execute<{ type: string }>(sql`
        select type from ontology_relationships where stack_id = ${stackId} order by type`)
    ).map((row) => row.type),
  );
}

/** One Stack whose ontology declares the requirement, with a document stored and not yet compiled. */
async function declared(app: Express, answer: unknown): Promise<Declared> {
  const stackId = await createStack();
  const documentId = await createDocument(stackId, BODY);
  await ingested(app, stackId, documentId, answer);
  await declareOntology(stackId, DECLARATION);
  return { app, stackId, documentId, before: await stackFingerprint(stackId) };
}

/** A Stack the declaration already binds, and the stored state a refusal must leave untouched. */
interface Declared {
  readonly app: Express;
  readonly stackId: string;
  readonly documentId: string;
  readonly before: StackFingerprint;
}

/**
 * The S3 world: a Stack whose violation is already COMMITTED, and a second document that touches
 * none of the offending entities.
 *
 * The order is the only one in which a pre-existing violation can exist: the seed compile runs
 * BEFORE the declaration is stored, so its rows commit unjudged, exactly as every Stack ingested
 * before this feature would have.
 */
async function preexisting(app: Express): Promise<Declared> {
  const stackId = await createStack();
  const seed = await createDocument(stackId, BODY);
  await ingested(app, stackId, seed, VIOLATING);
  const seeded = await compiled(app, stackId, seed, VIOLATING);
  expect(seeded.status).toBe(200);
  expect(seeded.body.relationships_written).toBe(1);
  await declareOntology(stackId, DECLARATION);
  const documentId = await createDocument(stackId, SECOND_BODY);
  await ingested(app, stackId, documentId, UNRELATED);
  return { app, stackId, documentId, before: await stackFingerprint(stackId) };
}

beforeEach(async () => {
  await deleteFixtureRows();
  installFetchStub();
});

afterEach(async () => {
  uninstallFetchStub();
  await deleteFixtureRows();
});

describe.skipIf(skipReason !== false)("S2 — a declared requirement the compile does not carry", () => {
  it("answers the structural refusal, naming the requirement at the tier the rule declares", async () => {
    const world = await declared(buildApp(), VIOLATING);

    const response = await compiled(world.app, world.stackId, world.documentId, VIOLATING);

    expect(response.status).toBe(409);
    // The router's own state-conflict envelope, and NOT the withheld refusal's `code`/`pending`.
    expect(Object.keys(response.body)).toEqual(["detail"]);
    const detail = response.body.detail as string;
    expect(detail).toContain("the Stack's lint verdict is review");
    expect(detail).toContain(RULE);
    expect(detail).toContain("HIGH threat");
    expect(detail).toContain('subject "checkout"');
    expect(detail).toContain(
      'entity "checkout" of type USE_CASE carries 0 relationships of type "REQUIRES"',
    );
  });

  it("rolls the write back: neither the entity nor the relationship reaches the database", async () => {
    const world = await declared(buildApp(), VIOLATING);

    await expect(
      compiled(world.app, world.stackId, world.documentId, VIOLATING),
    ).resolves.toMatchObject({ status: 409 });

    // Read straight from the two tables the compile writes. The extraction stated two entities and
    // one `MENTIONS` edge; none of them may survive the rollback that IS the refusal.
    expect(await entitiesOf(world.stackId)).toEqual([]);
    expect(await edgesOf(world.stackId)).toEqual([]);
    // And nothing else of the run landed either: no evidence row, no ledger entry, no chunk rewrite.
    expect(await stackFingerprint(world.stackId)).toEqual(world.before);
  });

  it("offers no token and no pending block: there is nothing for a client to resolve", async () => {
    const world = await declared(buildApp(), VIOLATING);

    const response = await compiled(world.app, world.stackId, world.documentId, VIOLATING);

    expect(response.status).toBe(409);
    expect(response.body).not.toHaveProperty("pending");
    expect(response.body).not.toHaveProperty("code");
    expect(JSON.stringify(response.body)).not.toMatch(/res_/);
    // What the sentence does offer is the two resolutions this system has for a structural block.
    const detail = response.body.detail as string;
    expect(detail).toContain("accept_finding");
    expect(detail).toContain("Nothing was written");
  });

});

describe.skipIf(skipReason !== false)("S2 — the same declaration, satisfied", () => {
  it("admits a compliant compile over the same declaration, and lands its rows", async () => {
    const world = await declared(buildApp(), COMPLIANT);

    const response = await compiled(world.app, world.stackId, world.documentId, COMPLIANT);

    expect(response.status).toBe(200);
    expect(response.body.entities_in_stack).toBe(2);
    expect(response.body.relationships_written).toBe(1);
    // The same two reads that proved absence above find the rows here, so "absent" meant absent.
    expect(await entitiesOf(world.stackId)).toEqual(["checkout", "pricing"]);
    expect(await edgesOf(world.stackId)).toEqual(["REQUIRES"]);
  });
});

describe.skipIf(skipReason !== false)("S3 — strictness over the WHOLE Stack", () => {
  it("refuses a compile that touches none of the entities the violation names", async () => {
    const world = await preexisting(buildApp());
    // The world's own claim: the offending use case is stored, and so is its one relationship.
    expect(await entitiesOf(world.stackId)).toEqual(["checkout", "pricing"]);
    expect(await edgesOf(world.stackId)).toEqual(["MENTIONS"]);

    const response = await compiled(world.app, world.stackId, world.documentId, UNRELATED);

    expect(response.status).toBe(409);
    // The cause is the entity this compile never touched — the operational surprise of scope A.
    const detail = response.body.detail as string;
    expect(detail).toContain('subject "checkout"');
    expect(detail).not.toContain("auditor");
    // And the unrelated entity did not land: the strictness refuses the write, it does not warn.
    expect(await entitiesOf(world.stackId)).toEqual(["checkout", "pricing"]);
    expect(await stackFingerprint(world.stackId)).toEqual(world.before);
  });
});

describe.skipIf(skipReason !== false)("S2 — the read paths serve the finding without a model call", () => {
  it("reports it through lint_kg at HIGH and serves it through list_findings", async () => {
    const world = await preexisting(buildApp());

    const report = payloadOf(await lintKg({ stackId: world.stackId }, { database: database() })) as {
      readonly findings: readonly { rule: string; subject: string; threat: string }[];
      readonly verdict: { readonly decision: string };
    };
    const finding = report.findings.find((entry) => entry.rule === RULE);
    expect(finding?.subject).toBe("checkout");
    expect(finding?.threat).toBe("HIGH");
    expect(report.verdict.decision).toBe("review");

    const served = payloadOf(
      await listFindings({ stackId: world.stackId }, { database: database() }),
    ) as readonly { rule: string; threat?: string }[];
    expect(served.find((entry) => entry.rule === RULE)?.threat).toBe("HIGH");
  });
});
