/**
 * @file packages/llmwiki-kg/ts/src/core/rdf/differential-corpus.ts
 * @description The one Stack both A9 implementations are compared over: a corpus whose every row
 * exists to make a specific difference visible, so agreement between the TypeScript rule and the
 * shapes engine is evidence rather than a coincidence.
 *
 * ## Why a shared corpus and not two suites
 *
 * A differential is only worth its name if both implementations judge the SAME rows under the SAME
 * declaration. Two suites that each build their own fixture can agree while reading different data,
 * and the disagreement the migration must catch — a shape that misses a row, or a rule that admits
 * a pair a shape forbids — would stay invisible because nothing compared the two answers over one
 * input. So the rows live here, once, and the differential test feeds them to both implementations
 * (Manager ruling, L5).
 *
 * ## Why every case is named
 *
 * Each edge below carries the case it proves, because a corpus is read more often than it is run:
 * the permitted pair establishes that agreement is not "both sides report everything", the two
 * violations establish that both sides report a real violation of each direction, the subtype pair
 * establishes that the closure over `rdfs:subClassOf` agrees, the free-form rows establish that a
 * type nobody declared is judged by neither side (S4), and the superseded row establishes that a
 * row which is stale is still READ rather than treated as absent (L2).
 *
 * ## Why the corpus survives the migration
 *
 * T4b deletes the TypeScript A9 and the differential with it — keeping both forever would violate
 * S2 — but the corpus is the fixture the surviving engine's tests still need: it is the only place
 * that states, in data, which cases a relationship rule has to answer. So it is exported from its
 * own module rather than declared inside the differential test.
 *
 * ## Why the superseded row is a VIOLATION and not a permitted pair
 *
 * A superseded row that produced no finding would be indistinguishable from a row nobody read: both
 * answers are "nothing", and the case that reads it would pass over a projection that dropped it.
 * Storing the designation on a row whose pair the declaration forbids makes the difference
 * observable — the row must still produce a finding, in the same words.
 *
 * ## Why the corpus DESCRIBES the designation and never writes it
 *
 * Seeding a stale row is test work. This module sits in the production tree, which is exactly the
 * tree the served health sentence counts when it says no statement marks a row as no longer
 * current — so an `update … set` here made that sentence literally false the day a fixture moved
 * beside the code. The corpus therefore only NAMES what it means to retire
 * ({@link SeededCorpus.retiredRelationshipId}) and when ({@link RETIRED_AT}), and the suite that
 * consumes the corpus issues the write on its own connection. The fixture ends with the one retired
 * row it always had, and the production tree still writes nothing.
 */
import type { EntityRow, KgAxisFixture, RelationshipTriple } from "../../testing/kg-axis-suite.js";

/** The entity type nothing declares, so `S4`'s "free-form" case has a row that proves it. */
export const FREE_FORM_TYPE = "GHOST";

/** The entity type the ontology declares and no entity row uses, so `S4`'s silence is pinned. */
export const DECLARED_UNUSED_TYPE = "VENDOR";

/** The relationship type nothing declares, so an undeclared edge is present in the corpus. */
export const FREE_FORM_RELATIONSHIP_TYPE = "TOUCHES";

/**
 * When the corpus' designated row was retired. Supersession is a timestamp, never a delete.
 *
 * The value is DESCRIBED here and applied by the consuming suite: this module is not a writer of
 * the designation, and the row it names is the one {@link SeededCorpus.retiredRelationshipId}
 * identifies.
 */
export const RETIRED_AT = "2026-02-03T04:05:06Z";

/**
 * The declaration both implementations judge the corpus against.
 *
 * Plain JSON, because that is what `stacks.ontology` stores and what `validateOntology` parses —
 * a corpus that hand-built an `Ontology` would skip the parsing every real Stack goes through.
 *
 * `EMPLOYS` and `REQUIRES` declare both sides; `APPROVES` exists to carry the superseded violation
 * on a pair nothing else states; `MENTIONS` is declared and constrains nothing, which is the case
 * whose correct answer is silence rather than a wall of warnings; `TOUCHES` is not declared at all.
 * `STARTUP` is a declared subtype of `COMPANY`, so a `STARTUP` endpoint is a permitted `EMPLOYS`
 * domain only if the closure over the hierarchy is honoured. `VENDOR` is declared and never used.
 */
export const CORPUS_ONTOLOGY = {
  entityTypes: ["COMPANY", "PERSON", "STARTUP", "CLAIM", "SYSTEM", DECLARED_UNUSED_TYPE],
  relationshipTypes: ["EMPLOYS", "REQUIRES", "APPROVES", "MENTIONS"],
  subtypes: [{ child: "STARTUP", parent: "COMPANY" }],
  relationships: [
    { type: "EMPLOYS", domains: ["COMPANY"], ranges: ["PERSON"] },
    { type: "REQUIRES", domains: ["COMPANY"], ranges: ["SYSTEM"] },
    { type: "APPROVES", domains: ["PERSON"], ranges: ["CLAIM"] },
  ],
} as const;

/** The corpus' entity rows: one per case a domain or range rule has to tell apart. */
export const CORPUS_ENTITIES: readonly EntityRow[] = [
  { name: "Acme", type: "COMPANY" },
  { name: "Ada", type: "PERSON" },
  { name: "Rocket", type: "STARTUP" },
  { name: "Claim one", type: "CLAIM" },
  { name: "Ledger", type: "SYSTEM" },
  { name: "Mystery", type: FREE_FORM_TYPE },
];

/** One relationship the corpus stores, with the case it exists to prove. */
export interface CorpusEdge {
  /** The relationship type as stored. */
  readonly type: string;
  /** The `from` entity's name; the name, not an index, so the corpus survives row reordering. */
  readonly from: string;
  /** The `to` entity's name. */
  readonly to: string;
  /**
   * Set on the one edge the corpus DESIGNATES as retired: stored, no longer current, still read.
   *
   * The stamp is not applied by this module — a fixture that lives in the production tree must not
   * write the designation — so this field describes the intent and
   * {@link SeededCorpus.retiredRelationshipId} names the stored row it applies to.
   */
  readonly retiredAt?: string;
  /** True when the declaration forbids this edge's pair, so both sides must report it. */
  readonly violates?: boolean;
  /** The case this edge exists to prove, in one line. */
  readonly proves: string;
}

/**
 * The corpus' relationship rows.
 *
 * Ordered so a reader sees the permitted cases before the violations; the order carries no meaning
 * to either implementation, which both key their answer by the pair rather than by the row.
 */
export const CORPUS_EDGES: readonly CorpusEdge[] = [
  { type: "EMPLOYS", from: "Acme", to: "Ada", proves: "a permitted pair: neither side reports it" },
  {
    type: "REQUIRES",
    from: "Acme",
    to: "Ledger",
    proves: "a permitted pair on a type whose both sides are declared",
  },
  {
    type: "REQUIRES",
    from: "Ada",
    to: "Ledger",
    violates: true,
    proves: "a DOMAIN violation: PERSON is outside REQUIRES' declared domains",
  },
  {
    type: "REQUIRES",
    from: "Acme",
    to: "Claim one",
    violates: true,
    proves: "a RANGE violation: CLAIM is outside REQUIRES' declared ranges",
  },
  {
    type: "EMPLOYS",
    from: "Rocket",
    to: "Ada",
    proves: "a subtype-permitted pair: STARTUP descends from COMPANY, so closure must admit it",
  },
  {
    type: "MENTIONS",
    from: "Mystery",
    to: "Claim one",
    proves: "a declared relationship type that constrains nothing: silence, not a warning",
  },
  {
    type: FREE_FORM_RELATIONSHIP_TYPE,
    from: "Mystery",
    to: "Claim one",
    proves: "S4: an undeclared relationship type between an undeclared entity type, judged by nobody",
  },
  {
    type: "APPROVES",
    from: "Acme",
    to: "Claim one",
    retiredAt: RETIRED_AT,
    violates: true,
    proves: "L2: a superseded row is still read, so its domain violation must still be reported",
  },
];

/** What the corpus left stored, so a case can name the ids without re-reading the tables. */
export interface SeededCorpus {
  /** The fixture the rows were stored through. */
  readonly fixture: KgAxisFixture;
  /** Every entity id, keyed by the name {@link CORPUS_ENTITIES} gave it. */
  readonly entityIds: ReadonlyMap<string, string>;
  /** Every relationship id, in {@link CORPUS_EDGES} order. */
  readonly relationshipIds: readonly string[];
  /**
   * The id of the one row the corpus designates as retired, so a caller can stamp it itself.
   *
   * The row is stored like every other edge and arrives with the designation NULL: applying it is a
   * WRITE, and this module is in the production tree, where the served health sentence says no
   * statement marks a row superseded. The consuming suite performs it through {@link RETIRED_AT} on
   * its own connection, which leaves the fixture with exactly the one retired row it had before.
   */
  readonly retiredRelationshipId: string;
}

/**
 * Store the whole corpus in one Stack.
 *
 * The order is the order the schema's foreign keys require — declaration, then entities, then
 * relationships. The designated row is stored like every other edge and NOT stamped: the caller
 * applies the designation through {@link SeededCorpus.retiredRelationshipId}, because stamping it
 * here would put a writer of the designation inside the production tree.
 *
 * @param fixture - The fixture whose Stack receives the rows.
 * @returns The ids the database minted, so a case can name a row it wants to look at.
 */
export async function seedDifferentialCorpus(fixture: KgAxisFixture): Promise<SeededCorpus> {
  await fixture.ontology(CORPUS_ONTOLOGY);
  const entityIds = await fixture.namedEntities(CORPUS_ENTITIES);
  const indexOf = (name: string): number => {
    const index = CORPUS_ENTITIES.findIndex((row) => row.name === name);
    if (index < 0) throw new Error(`the corpus names no entity "${name}"`);
    return index;
  };
  const entityIdList = CORPUS_ENTITIES.map((row) => {
    const id = entityIds.get(row.name);
    if (id === undefined) throw new Error(`the fixture stored no entity "${row.name}"`);
    return id;
  });
  const triples: readonly RelationshipTriple[] = CORPUS_EDGES.map((edge) => [
    edge.type,
    indexOf(edge.from),
    indexOf(edge.to),
  ]);
  const relationshipIds = await fixture.relationships(entityIdList, triples);
  const retiredIndex = CORPUS_EDGES.findIndex((edge) => edge.retiredAt !== undefined);
  const retiredRelationshipId = relationshipIds[retiredIndex];
  if (retiredIndex < 0 || retiredRelationshipId === undefined) {
    throw new Error("the corpus designates exactly one retired row, and stored none for it");
  }
  return { fixture, entityIds, relationshipIds, retiredRelationshipId };
}

/** Every edge whose pair the declaration FORBIDS — the answer both implementations must produce. */
export const VIOLATING_EDGES: readonly CorpusEdge[] = CORPUS_EDGES.filter(
  (edge) => edge.violates === true,
);
