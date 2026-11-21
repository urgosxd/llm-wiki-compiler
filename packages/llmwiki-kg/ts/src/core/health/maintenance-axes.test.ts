/**
 * @file packages/llmwiki-kg/ts/src/core/health/maintenance-axes.test.ts
 * @description The maintenance axes that COUNT read over fixtures built HERE, because the shared
 * route harness cannot exercise one of them: it records two `candidate_kind='relationship'`
 * evidence rows and zero `entity` ones, so A6's pair population is 0 in every route-level pin
 * and a broken A6 would still produce those numbers. Widening `health-harness.ts` is not an
 * option — seven shipped axes pin exact populations over it, and one added evidence row would
 * move them all — so this suite inserts its own rows.
 *
 * ## Why this suite drives the LINT and not a health module
 *
 * S7 made the lint the one detector of A5 and A6: the axis record is a measurement over the
 * findings `detectOrphanEntities` and `detectMissingRelations` produced, so that is the path these
 * cases run — detect, then measure the findings, exactly as `lintKgStack` does. The two health
 * modules this file was written against are deleted, and every assertion they uniquely carried was
 * ported here rather than dropped: the refused edge that still links (A5 and A6), the rejected
 * entity that is a valid pair half and a valid population member, and the exact-ref soundness that
 * keeps a bare identity key from absorbing an anchored one. Nothing in this file is a second
 * opinion about behaviour another suite already pins; it is the coverage that had exactly one home.
 *
 * ## Why A7 is not in this file
 *
 * The third maintenance axis refuses rather than counts: duplicate identity is inexpressible
 * under `unique_identity_per_stack`, so it has no population to build a fixture for and no figure
 * a broken module could get wrong. There is nothing here for a fixture to exercise, and its own
 * suite (`../lint/duplicate-entity-axis.test.ts`) pins the refusal, its reason and its write-free
 * call. The no-fold block at the end of this file therefore lists A5 and A6 only, which is a
 * statement about which modules carry code that could fold — not a claim that A7 was skipped.
 *
 * ## What each case protects, and where that clause lives
 *
 * - The self-pair guard: A6 pairs over a chunk's DISTINCT entity ids (`../lint/missing-relation.ts`,
 *   `entities.slice(index + 1)`), so an entity carrying two evidence rows in one chunk is still
 *   one member of one pair. Without the guard the axis reports a pair whose two halves are the
 *   same id — a missing relation between an entity and itself.
 * - A5's two-sidedness: the orphan test is `not exists` over BOTH endpoint columns
 *   (`../lint/orphan-entity.ts`), so a source-only entity and a target-only entity are both
 *   connected. A one-column check reports the graph upside down.
 * - A6's chunk scope: the pair population is grouped by `(document_id, chunk_index)`, so two
 *   entities in one document but different chunks are not a pair; and a REFUSED edge is a
 *   stored edge, so it links the pair it joins rather than leaving it reported as missing.
 * - A6's exact ref equality: an `entity` evidence ref is rebuilt and compared with `=`, never
 *   matched by suffix, or an entity keyed `legal` absorbs the evidence of `jordan#ctx:legal`.
 *
 * ## There is no RED for this file, and none was staged
 *
 * Both axes shipped with their own unit suites, so this file pins behaviour that already exists
 * and no honest failing-first run exists for it. The cases were proved to bite by MUTATION
 * instead: for each one the clause it protects was broken, the case was observed failing, and
 * the module was restored byte-identically. Dropping the self-pair guard (`slice(index + 1)` →
 * `slice(index)`) fails case 1 on a population of 3 instead of 1; dropping A5's `to_entity_id`
 * half fails case 2 with a count of 4 instead of 2; grouping A6 by document alone fails case 3
 * on a population of 3 instead of 1.
 *
 * ## The evidence-kind predicate is defense in depth, and this suite says so
 *
 * Case 3 also carries a `candidate_kind='relationship'` row in the shared document. Dropping
 * `and e.candidate_kind = 'entity'` from the read changes nothing — the suites stay green —
 * because the join already rebuilds an exact `entity:` ref and no relationship ref can equal
 * one. The predicate is the cheaper earlier gate on the same partition, not the load-bearing
 * one; the case pins the outcome (`population` 1, not 2) and names the clause that produces it
 * rather than claiming a pin the mutation does not support.
 *
 * ## Why the fixtures use the shipped ref builders
 *
 * `entityRef` and `relationRef` (`routes/ingest/candidates.ts`) are what ingest actually
 * persists. A fixture that spelled a ref itself could agree with an axis about a ref the writer
 * never emits, which is the failure mode that makes a green suite meaningless.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import type { HealthAxisRecord } from "@repo/foundation/health-report";

import { createDatabase } from "../../db.js";
import { entityRef, relationRef } from "../../routes/ingest/candidates.js";
import { freshDatabaseUrl, newStack } from "../../schema-open-classification-harness.js";
import { withClient } from "../../testing/per-run-database.js";
import { detectMissingRelations } from "../lint/missing-relation.js";
import { measureMissingRelations } from "../lint/missing-relation-axis.js";
import { detectOrphanEntities } from "../lint/orphan-entity.js";
import { measureOrphanEntities } from "../lint/orphan-entity-axis.js";

/** One entity a fixture creates: its display name, its identity key and its verdict. */
interface EntitySpec {
  readonly name: string;
  readonly identityKey: string;
  readonly verdict?: "accepted" | "rejected";
}

/** One `kg_evidence` row: either an entity span, or a relation candidate, in one chunk. */
type EvidenceSpec =
  | { readonly kind: "entity"; readonly identityKey: string; readonly chunkIndex: number }
  | {
      readonly kind: "relationship";
      readonly from: string;
      readonly predicate: string;
      readonly to: string;
      readonly chunkIndex: number;
    };

/** One edge, as `[fromName, toName, verdict]`, linked in declaration order. */
type EdgeSpec = readonly [string, string, "accepted" | "rejected"];

/** What a fixture created, so a case can assert on ids instead of on prose. */
interface Fixture {
  readonly stackId: string;
  readonly ids: Readonly<Record<string, string>>;
}

/** Run A6 over a Stack the way the lint does: detect first, then measure the findings. */
async function measureMissing(stackId: string): Promise<HealthAxisRecord> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const db = createDatabase(client);
    const findings = await detectMissingRelations(db, stackId);
    return await measureMissingRelations(db, stackId, findings);
  });
}

/** Run A5 over a Stack the way the lint does: detect first, then measure the findings. */
async function measureOrphans(stackId: string): Promise<HealthAxisRecord> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const db = createDatabase(client);
    const findings = await detectOrphanEntities(db, stackId);
    return await measureOrphanEntities(db, stackId, findings);
  });
}

/** The entity id a fixture created under `name`, refusing a name it never used. */
function idOf(ids: Readonly<Record<string, string>>, name: string): string {
  const id = ids[name];
  if (id === undefined) throw new Error(`the fixture created no entity named ${name}`);
  return id;
}

/** Insert the one document every span of a fixture belongs to, and return its id. */
async function insertDocument(client: Sql, stackId: string, slug: string): Promise<string> {
  const rows = await client<{ id: string }[]>`
    insert into stack_documents (stack_id, filename, storage_path, size_bytes, source_hash)
    values (${stackId}, ${`${slug}.md`}, ${`${stackId}/${slug}.md`}, ${1024},
            ${`hash-${slug}`})
    returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`document insert lost ${slug}.md`);
  return id;
}

/** Insert one entity with an EXPLICIT identity key, and return its id. */
async function insertEntity(client: Sql, stackId: string, entity: EntitySpec): Promise<string> {
  const rows =
    entity.verdict === "rejected"
      ? await client<{ id: string }[]>`
          insert into ontology_entities
            (stack_id, name, type, identity_key, ontology_verdict, ontology_rejection_reason)
          values (${stackId}, ${entity.name}, 'SYSTEM', ${entity.identityKey}, 'rejected',
                  'UNKNOWN_ENTITY_TYPE')
          returning id`
      : await client<{ id: string }[]>`
          insert into ontology_entities (stack_id, name, type, identity_key)
          values (${stackId}, ${entity.name}, 'SYSTEM', ${entity.identityKey})
          returning id`;
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`entity insert lost ${entity.name}`);
  return id;
}

/** Insert one `kg_evidence` row through the ref builder ingest uses for its kind. */
async function insertEvidence(
  client: Sql,
  stackId: string,
  documentId: string,
  spec: EvidenceSpec,
): Promise<void> {
  const [kind, ref, text] =
    spec.kind === "entity"
      ? ["entity", entityRef(documentId, spec.identityKey), spec.identityKey]
      : [
          "relationship",
          relationRef(documentId, spec.from, spec.predicate, spec.to),
          `${spec.from} ${spec.predicate} ${spec.to}`,
        ];
  await client`
    insert into kg_evidence
      (stack_id, candidate_kind, candidate_ref, document_id, chunk_index, evidence_text)
    values (${stackId}, ${kind}, ${ref}, ${documentId}, ${spec.chunkIndex}, ${text})`;
}

/** Insert one directed edge of the given verdict. A rejected row MUST carry a reason. */
async function insertEdge(
  client: Sql,
  stackId: string,
  from: string,
  to: string,
  type: string,
  verdict: "accepted" | "rejected",
): Promise<void> {
  if (verdict === "accepted") {
    await client`
      insert into ontology_relationships (stack_id, from_entity_id, to_entity_id, type)
      values (${stackId}, ${from}, ${to}, ${type})`;
    return;
  }
  await client`
    insert into ontology_relationships
      (stack_id, from_entity_id, to_entity_id, type, ontology_verdict,
       ontology_rejection_reason)
    values (${stackId}, ${from}, ${to}, ${type}, 'rejected', 'UNKNOWN_RELATIONSHIP_TYPE')`;
}

/**
 * Build one Stack whose single document carries the entities, evidence and edges a case names.
 *
 * A fresh Stack per case, so an exact population assertion cannot be spoiled by another case's
 * rows: several suites share one test database and only the Stack id scopes them.
 *
 * @param slug - Name of the Stack and of its document; visible in a failure message.
 * @param entities - Each entity's name, identity key and verdict, in creation order.
 * @param evidence - One `kg_evidence` row per entry, all in the one document.
 * @param edges - Directed edges as `[fromName, toName, verdict]`, linked in order.
 * @returns The Stack id and the ids of every entity created, keyed by name.
 */
async function fixture(
  slug: string,
  entities: readonly EntitySpec[],
  evidence: readonly EvidenceSpec[],
  edges: readonly EdgeSpec[],
): Promise<Fixture> {
  return await withClient(freshDatabaseUrl(), async (client) => {
    const stackId = await newStack(client, slug);
    const documentId = await insertDocument(client, stackId, slug);
    const ids: Record<string, string> = {};
    for (const entity of entities) {
      ids[entity.name] = await insertEntity(client, stackId, entity);
    }
    for (const spec of evidence) {
      await insertEvidence(client, stackId, documentId, spec);
    }
    for (const [index, [from, to, verdict]] of edges.entries()) {
      await insertEdge(client, stackId, idOf(ids, from), idOf(ids, to), `links-${String(index)}`, verdict);
    }
    return { stackId, ids };
  });
}

describe("maintenance axes — an A6 self-pair guard over two evidence rows in one chunk", () => {
  it("A6 does not pair an entity with itself when it carries two evidence rows in one chunk", async () => {
    const { stackId } = await fixture(
      "maintenance-self-pair",
      [
        { name: "Alpha", identityKey: "alpha" },
        { name: "Beta", identityKey: "beta" },
      ],
      [
        { kind: "entity", identityKey: "alpha", chunkIndex: 0 },
        { kind: "entity", identityKey: "alpha", chunkIndex: 0 },
        { kind: "entity", identityKey: "beta", chunkIndex: 0 },
      ],
      [],
    );

    const axis = await measureMissing(stackId);

    // One chunk, two DISTINCT entities: one pair, one missing relation — not two pairs and not
    // a pair whose halves are the same id. The item's id is the finding's SUBJECT, because the
    // measurement names what the detector reported and names it the way the detector did.
    expect(axis.state).toBe("measured");
    expect(axis.population).toBe(1);
    expect(axis.count).toBe(1);
    expect(axis.items).toHaveLength(1);
    const halves = (axis.items[0]?.id ?? "").split(" and ");
    expect(halves).toHaveLength(2);
    expect(halves[0]).not.toBe(halves[1]);
    expect(axis.items[0]?.id).toBe("'Alpha' and 'Beta'");
  });
});

describe("maintenance axes — an A5 fixture carrying both endpoint columns in one Stack", () => {
  it("A5 counts both endpoint columns, so only the two untouched entities are orphans", async () => {
    const orphans = ["Accepted Orphan", "Rejected Orphan"] as const;
    const { stackId } = await fixture(
      "maintenance-both-sides",
      [
        { name: "Source Only", identityKey: "source only" },
        { name: "Target Only", identityKey: "target only" },
        { name: "Refused From", identityKey: "refused from" },
        { name: "Refused To", identityKey: "refused to" },
        { name: orphans[0], identityKey: "accepted orphan" },
        { name: orphans[1], identityKey: "rejected orphan", verdict: "rejected" },
      ],
      [],
      [
        ["Source Only", "Target Only", "accepted"],
        ["Refused From", "Refused To", "rejected"],
      ],
    );

    const axis = await measureOrphans(stackId);

    // Every entity row is the population, its rejected one included.
    expect(axis.population).toBe(6);
    // The source-only entity is connected through `from_entity_id` and the target-only one
    // through `to_entity_id`; the refused pair is a stored edge like any other. The items carry
    // the entity NAMES, which is the finding's subject and therefore the measurement's item id.
    expect(axis.count).toBe(2);
    expect(axis.items.map((item) => item.id)).toEqual([...orphans]);
  });
});

describe("maintenance axes — an A6 fixture pinning chunk scope and a refused link", () => {
  it("A6 scopes co-occurrence to one chunk and reads a refused edge as a link", async () => {
    const { stackId } = await fixture(
      "maintenance-chunk-scope",
      [
        { name: "Alpha", identityKey: "alpha" },
        { name: "Beta", identityKey: "beta" },
        { name: "Gamma", identityKey: "gamma" },
      ],
      [
        { kind: "entity", identityKey: "alpha", chunkIndex: 0 },
        { kind: "entity", identityKey: "beta", chunkIndex: 1 },
        { kind: "entity", identityKey: "alpha", chunkIndex: 2 },
        { kind: "entity", identityKey: "gamma", chunkIndex: 2 },
        // A relation candidate in the same document: not an entity span, so it co-observes
        // nothing and contributes no pair.
        { kind: "relationship", from: "Alpha", predicate: "links", to: "Gamma", chunkIndex: 2 },
      ],
      [["Alpha", "Gamma", "rejected"]],
    );

    const axis = await measureMissing(stackId);

    // One pair — Alpha and Gamma sharing chunk 2 — and it is linked by the REFUSED edge, so the
    // count is zero over a population of one rather than a measurement of nothing.
    expect(axis.state).toBe("measured");
    expect(axis.population).toBe(1);
    expect(axis.count).toBe(0);
    expect(axis.items).toEqual([]);
  });
});

describe("maintenance axes — A6 resolves evidence by exact ref equality", () => {
  it("A6 does not let a bare identity key absorb the evidence of an anchored one", async () => {
    // `legal` is the tail of `jordan#ctx:legal`, so a suffix comparison reads the anchored ref as
    // evidence for BOTH and invents a pair in a chunk the bare-keyed entity never occupied. That
    // is the second name fold this campaign already paid for once, and the ref is rebuilt and
    // compared with `=` instead: exact equality reads it for the anchored entity alone.
    const { stackId } = await fixture(
      "maintenance-ref-soundness",
      [
        { name: "Legal Team", identityKey: "legal" },
        { name: "Jordan Legal", identityKey: "jordan#ctx:legal" },
        { name: "Contract Review", identityKey: "contract review" },
      ],
      [
        { kind: "entity", identityKey: "jordan#ctx:legal", chunkIndex: 0 },
        { kind: "entity", identityKey: "contract review", chunkIndex: 0 },
      ],
      [],
    );

    const axis = await measureMissing(stackId);

    // One pair, not three: the phantom pair is absent AND the real one is present, so a guard
    // that silenced both would be a different bug wearing the same test.
    expect(axis.state).toBe("measured");
    expect(axis.population).toBe(1);
    expect(axis.count).toBe(1);
    expect(axis.items[0]?.id).toBe("'Contract Review' and 'Jordan Legal'");
    expect(axis.items[0]?.detail).toContain("Jordan Legal");
  });
});

describe("maintenance axes — no verdict filter on either side", () => {
  it("A6 pairs a rejected entity with an accepted one that shares a chunk", async () => {
    const { stackId } = await fixture(
      "maintenance-rejected-cooccurrence",
      [
        { name: "Alpha", identityKey: "alpha" },
        { name: "Beta", identityKey: "beta" },
        { name: "Rogue Import", identityKey: "rogue import", verdict: "rejected" },
      ],
      [
        { kind: "entity", identityKey: "alpha", chunkIndex: 0 },
        { kind: "entity", identityKey: "rogue import", chunkIndex: 0 },
        { kind: "entity", identityKey: "beta", chunkIndex: 1 },
      ],
      [],
    );

    const axis = await measureMissing(stackId);

    // One pair — chunk 0's two entities — and chunk 1's loner contributes none. A rejected entity
    // was extracted from its chunk like any other; its refusal is A4's finding, not a filter here.
    expect(axis.population).toBe(1);
    expect(axis.count).toBe(1);
    expect(axis.items[0]?.detail).toContain("Rogue Import");
  });

  it("A5 counts a rejected entity in the population and reports it as an orphan", async () => {
    const { stackId } = await fixture(
      "maintenance-a5-verdict-classes",
      [
        { name: "Alpha", identityKey: "alpha" },
        { name: "Beta", identityKey: "beta" },
        { name: "Rejected Orphan", identityKey: "rejected orphan", verdict: "rejected" },
      ],
      [],
      [["Alpha", "Beta", "accepted"]],
    );

    const axis = await measureOrphans(stackId);

    // Three entity rows, no verdict filter: the rejected row is an orphan like any other would be.
    expect(axis.population).toBe(3);
    expect(axis.count).toBe(1);
    expect(axis.items.map((item) => item.id)).toEqual(["Rejected Orphan"]);
  });
});

/**
 * A second fold pin, because the shipped one is per-file.
 *
 * `evidence-presence-fold-parity.test.ts` does pin "no second fold" — but over exactly one
 * source file (`./attribution.ts`, its `ATTRIBUTION_SOURCE`). A fold born in a NEW module
 * passes it untouched, so what that suite guarantees is "A1c does not fold twice", never "the
 * health directory folds once". Each module added beside it therefore carries its own pin,
 * which is why this block exists. Widening the A1c pin to the whole directory belongs to the
 * unit that owns it and is deliberately not done here.
 *
 * Neither maintenance axis normalizes anything: A5 compares entity ids against the two endpoint
 * columns, and A6 rebuilds an exact `entity:` ref and compares it with `=`. That is true of the
 * code today, and a property that is only true is one an edit can quietly falsify, so it is
 * asserted rather than described.
 *
 * ## Why the assertions read the source with its comments removed
 *
 * Both module headers discuss normalization at length — that is the house style here — and a
 * pin that failed on a sentence ABOUT a fold would teach the next author to loosen the
 * assertion instead of leaving the sentence out. So the comments are stripped first and the
 * assertions run over the code the compiler sees, where the three shapes cannot occur by
 * accident: `toLowerCase` needs a receiver and a call, and the SQL function needs a word
 * boundary, so neither prose nor an ordinary identifier matches. The stripper's own limit is
 * stated rather than hidden: it drops everything after a `//` to the end of the line, so a `//`
 * inside a string literal would truncate that line's tail. The first case of each module's
 * block exists to catch that — if stripping ever ate the source, the entry point would be gone.
 */

/** One module this unit adds: how a failure names it, where it lives, and its entry point. */
interface MaintenanceModule {
  /** The axis the module measures, as a failure message names it. */
  readonly label: string;
  /** Absolute path of the module's source. */
  readonly path: string;
  /** The export the stripped source must still carry, so a stripped view cannot be empty. */
  readonly entryPoint: string;
}

/** The maintenance modules that carry code at all. Each carries its own pin; no directory-wide one. */
const MAINTENANCE_MODULES: readonly MaintenanceModule[] = [
  {
    label: "A5 orphan entity",
    path: fileURLToPath(new URL("../lint/orphan-entity.ts", import.meta.url)),
    entryPoint: "export async function detectOrphanEntities(",
  },
  {
    label: "A6 missing relation",
    path: fileURLToPath(new URL("../lint/missing-relation.ts", import.meta.url)),
    entryPoint: "export async function detectMissingRelations(",
  },
];

/**
 * A module's source with its comments removed, so a sentence about a fold cannot fail the pin.
 *
 * Block comments become a newline, so line numbers of what follows are untouched; line comments
 * lose the rest of their line. That is enough for TypeScript whose literals carry no `//`, and
 * the blocks below prove the stripped view still carries the module's export.
 *
 * @param source - The module's source text, comments included.
 * @returns The same text with `/* *\/` and `//` comments removed.
 */
function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "\n").replace(/\/\/[^\n]*/g, "");
}

describe("neither maintenance axis folds, and each module carries its own pin", () => {
  for (const axisModule of MAINTENANCE_MODULES) {
    describe(axisModule.label, () => {
      const code = codeOnly(readFileSync(axisModule.path, "utf8"));

      it("still reads as code once its comments are removed", () => {
        // Not decoration: this is what makes the three assertions below statements about the
        // module rather than about an empty string.
        expect(code).toContain(axisModule.entryPoint);
      });

      it("rebuilds no fold in SQL", () => {
        // The shape A1c had to delete: a normalizing expression rebuilt inside a statement.
        expect(code).not.toMatch(/regexp_replace/i);
      });

      it("calls no toLowerCase", () => {
        expect(code).not.toMatch(/\.\s*toLowerCase\s*\(/);
      });

      it("issues no SQL lower", () => {
        expect(code).not.toMatch(/\blower\s*\(/i);
      });
    });
  }
});
