/**
 * @file packages/api/src/host/ontology-contract-fixture.ts
 * @description The one document and the one stubbed model answer the ontology-contract suites
 * share: the host surface suite (`ingest-ontology-contract.test.ts`) and the KG-route parity
 * suite (`kg-ontology-contract-parity.test.ts`).
 *
 * ## Why the corpus is shared rather than written twice
 *
 * Both suites assert the classifier's arithmetic over the SAME three triplets — one admitted, one
 * unknown verb, one unknown entity type — and a second copy is how the two drift into proving
 * different things about the same contract. Keeping the corpus here makes "the same document"
 * literal, and it is the only thing these suites have in common: the hosts, the Stack fixtures
 * and the assertions stay in their own files.
 *
 * ## Why the types are the strings the model proposed
 *
 * `COMPANY`, `PERSON` and `EMPLOYS` are in the default ontology, so they are admitted under every
 * contract. `ACQUIRED` (the default admits `ACQUIRES`, not this verb) and `ALIEN_CONSTRUCT` are
 * not, so `strict` drops them, `persist`/absent keeps them classed `rejected`, and `open` admits
 * the entity type as the model named it. Nothing here declares a Stack ontology: the default
 * vocabulary is the enforcement these suites measure.
 */

/** One document body, short enough to chunk once, so extraction makes exactly one call. */
export const ONTOLOGY_CONTRACT_BODY = "Acme employs Ada. Globex acquired Nobody. Zorp employs Beacon.";

/** The stubbed model answer: one admitted triplet, one unknown verb, one out-of-catalog type. */
export const ONTOLOGY_CONTRACT_TRIPLETS = [
  {
    subject: { name: "Acme", type: "COMPANY" },
    relation: { type: "EMPLOYS" },
    object: { name: "Ada", type: "PERSON" },
  },
  {
    subject: { name: "Globex", type: "COMPANY" },
    relation: { type: "ACQUIRED" },
    object: { name: "Nobody", type: "PERSON" },
  },
  {
    subject: { name: "Zorp", type: "ALIEN_CONSTRUCT" },
    relation: { type: "EMPLOYS" },
    object: { name: "Beacon", type: "PERSON" },
  },
] as const;
