/**
 * @file test/fixtures/vendor-ingest-corpus.ts
 * @description The TWO documents the real-vendor ingest lane loads: one whose extracted graph
 * carries a contradictory pair, and the compatible control beside it.
 *
 * ## Why the corpus is small, stated as a cost decision
 *
 * Every chunk this document produces is a billed request: one extraction call over the chunk, and
 * one page-generation call when the wiki dimension compiles it. The chunker's unit is 1024 tokens
 * with 200 tokens of overlap (`packages/llmwiki-kg/ts/src/core/chunking.ts:22-24`, pinned at
 * `core/extraction-splitting.test.ts:57-58`). This body measures **C = 2 chunks**, taken by running
 * that chunker over it rather than by estimating (the command is in `docs/vendor-ingest-e2e.md`), and
 * the documented budget uses that measured number as its ceiling. A larger corpus would buy nothing —
 * the two facts under test are "one pair reached the engine" and "one page carried a broken
 * wikilink", and neither needs a second document.
 *
 * ## Why the corpus lives in the NAMES, and why the body still has to exist
 *
 * The contradiction path hands the model nothing but the two stored statements, rendered
 * `"<fromName>" <TYPE> "<toName>"` (`core/lint/semantic-contradiction.ts:125-129`), so prose can
 * never make a pair compatible or incompatible. What the prose CAN do is decide what extraction
 * emits: the body states each requirement in a plain sentence so the one subject and its two
 * objects are the salience of the document, and nothing else in it is worth an entity.
 *
 * ## Why one template emits both arms
 *
 * The two arms must differ in the DATA and not in the path — that is what makes the control run a
 * control. A hand-written second body drifts the moment somebody edits the first, so both documents
 * come from {@link documentOf} and differ only by the names substituted into it.
 */

/** One `requirements` entry: a relationship count this Stack's declaration makes mandatory. */
export interface VendorRequirement {
  /** The declared entity type the requirement binds, by its stored type string. */
  readonly entityType: string;
  /** The relationship type whose distinct targets are counted. */
  readonly relationshipType: string;
  /** The minimum number of distinct targets every entity of that type must reach. */
  readonly minCount: number;
}

/**
 * The governance declaration a lane's Stack carries in `stacks.ontology`.
 *
 * One declaration per arm, written before the ingest, so the graph's LINT judges it against a
 * statement the Stack made about itself rather than against the model's mood: the shapes adapter
 * (`detectRelationshipConsistency`) compiles these `requirements` into SHACL min-count shapes and
 * reports a violation at the tier the rule DECLARES — `HIGH`, from `core/rdf/rules.ts:209`.
 */
export interface VendorOntology {
  /** Entity types this Stack admits. Enforcement drops a triplet outside this set. */
  readonly entityTypes: readonly string[];
  /** Relationship types this Stack admits. */
  readonly relationshipTypes: readonly string[];
  /** The counts the declaration makes mandatory — the deterministic HIGH's only source. */
  readonly requirements: readonly VendorRequirement[];
}

/** One arm of the corpus: the names its graph must carry, the document, and the Stack's governance. */
export interface VendorCorpusArm {
  /** Short label, used in file names and in the printed observations. */
  readonly label: string;
  /** Basename of the document inside the run's scratch root. */
  readonly file: string;
  /** The subject both objects are required by. */
  readonly subject: string;
  /** The two objects: contradictory in one arm, compatible in the other. */
  readonly objects: readonly [string, string];
  /** The document itself. */
  readonly body: string;
  /** The Stack's own governance declaration, written before the ingest. See {@link VendorOntology}. */
  readonly ontology: VendorOntology;
}

/**
 * One section of the document: a heading, a paragraph that repeats the two requirements, and a
 * sentence that carries no entity at all.
 *
 * The requirements are repeated in every section on purpose. Extraction reads chunks, and a
 * requirement stated once lands in exactly one of them; stating it in each section is what makes a
 * three-chunk document produce the SAME three entities three times instead of only in the chunk
 * that happened to carry the sentence.
 *
 * @param arm - The arm whose names the section states.
 * @param section - Which section this is, for the heading.
 * @returns One markdown section.
 */
function sectionOf(arm: Pick<VendorCorpusArm, "subject" | "objects" | "label" | "file">, section: number): string {
  const [first, second] = arm.objects;
  return [
    `## ${String(section)}. Registro de requisitos`,
    "",
    `El sujeto de este procedimiento es ${arm.subject}. Toda instancia de ${arm.subject} declara sus`,
    `dependencias por escrito antes de entrar en producción, y la declaración se archiva con el`,
    "número de cambio que la autorizó.",
    "",
    `El ${arm.subject} requiere ${first}. Esta afirmación es literal: no admite excepciones por`,
    "entorno ni por ventana de mantenimiento, y quien la revise debe poder citarla sin parafrasearla.",
    "",
    `El ${arm.subject} requiere ${second}. La segunda afirmación tiene el mismo rango que la primera:`,
    "las dos se registran juntas, se aprueban juntas y se auditan juntas.",
    "",
    "La revisión de este registro es manual. No hay automatización que decida por el operador, y el",
    "resultado de la revisión se adjunta al expediente del cambio. El procedimiento no describe",
    "infraestructura, ni versiones, ni proveedores: sólo los requisitos declarados.",
    "",
  ].join("\n");
}

/**
 * The whole document for one arm.
 *
 * FOUR sections, not eight. A live run of this corpus with eight produced nine concepts and twenty
 * `kg.orphan-entity` findings — a graph noisier than the two facts under test need — so the body was
 * halved. The pair survives at this size or it does not; that is MEASURED by the lane run, never
 * assumed here, and the shorter body is the cheaper question to ask. The extra sections were only
 * ever repetition of the same two sentences.
 *
 * @param arm - The arm this document belongs to.
 * @returns The markdown body.
 */
function documentOf(arm: Pick<VendorCorpusArm, "subject" | "objects" | "label" | "file">): string {
  return [
    `# Procedimiento de ${arm.subject}`,
    "",
    "Este documento describe los requisitos declarados de un servicio y nada más. La página de",
    "referencia que este procedimiento cita no existe todavía: ver [[no-such-page]].",
    "",
    ...[1, 2, 3, 4].map((section) => sectionOf(arm, section)),
  ].join("\n");
}

/**
 * The arm whose two objects are each other's negation, so the engine has one candidate pair.
 *
 * ## Its declaration states a requirement the document does NOT meet, and that is the point
 *
 * "Every `servicio` declares at least three dependencies; fewer is an incomplete registry" is a
 * governance statement a real operations document could carry, and this document states two — so the
 * SHACL min-count shape is violated by arithmetic, not by a model's opinion. That violation is
 * `kg.relationship-required-missing` at the tier the rule declares, `HIGH`, which refuses the graph's
 * compile. The semantic engine's answer on this arm is now an OBSERVATION: no tier is asserted from it.
 */
export const CONTRADICTORY_ARM: VendorCorpusArm = {
  label: "contradictorio",
  file: "procedimiento-pagos.md",
  subject: "servicio-pagos",
  objects: ["redis-obligatorio", "redis-no-obligatorio"],
  ontology: {
    entityTypes: ["servicio", "componente"],
    relationshipTypes: ["REQUIERE"],
    requirements: [{ entityType: "servicio", relationshipType: "REQUIERE", minCount: 3 }],
  },
  body: documentOf({
    label: "contradictorio",
    file: "procedimiento-pagos.md",
    subject: "servicio-pagos",
    objects: ["redis-obligatorio", "redis-no-obligatorio"],
  }),
};

/**
 * The control arm: two caches one service can plainly require at the same time.
 *
 * Its declaration states the SAME shape with a bound the document meets (`minCount: 1` against the two
 * dependencies it declares), so this arm keeps proving the full success path — ingest, compile, both
 * lints — beside the arm that proves the refusal. One declaration per arm, never one shared: a single
 * declaration that both satisfied would prove nothing about the gate.
 */
export const COMPATIBLE_ARM: VendorCorpusArm = {
  label: "compatible",
  file: "procedimiento-checkout.md",
  subject: "servicio-checkout",
  objects: ["cache-de-sesion", "cache-de-carrito"],
  ontology: {
    entityTypes: ["servicio", "componente"],
    relationshipTypes: ["REQUIERE"],
    requirements: [{ entityType: "servicio", relationshipType: "REQUIERE", minCount: 1 }],
  },
  body: documentOf({
    label: "compatible",
    file: "procedimiento-checkout.md",
    subject: "servicio-checkout",
    objects: ["cache-de-sesion", "cache-de-carrito"],
  }),
};

/** Both arms, so one loop drives the lane. */
export const ARMS: readonly VendorCorpusArm[] = [CONTRADICTORY_ARM, COMPATIBLE_ARM];
