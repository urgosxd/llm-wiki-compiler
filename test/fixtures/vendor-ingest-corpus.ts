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

/** One arm of the corpus: the names its graph must carry, and the document that produces them. */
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
function sectionOf(arm: Omit<VendorCorpusArm, "body">, section: number): string {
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
 * Eight sections is what brings the body to the measured TWO-chunk size: at roughly 460 characters
 * of authored markdown per section the document lands just under two chunks of 1024 tokens, so the
 * run pays for two and not for three. The broken wikilink is deliberate and is the wiki dimension's
 * half of the corpus: `[[no-such-page]]` names a page nothing in this document creates, so the corpus
 * lint has exactly one `broken-wikilink` finding to report over the page the compile just wrote.
 *
 * @param arm - The arm this document belongs to.
 * @returns The markdown body.
 */
function documentOf(arm: Omit<VendorCorpusArm, "body">): string {
  return [
    `# Procedimiento de ${arm.subject}`,
    "",
    "Este documento describe los requisitos declarados de un servicio y nada más. La página de",
    "referencia que este procedimiento cita no existe todavía: ver [[no-such-page]].",
    "",
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((section) => sectionOf(arm, section)),
  ].join("\n");
}

/** The arm whose two objects are each other's negation, so the engine has one candidate pair. */
export const CONTRADICTORY_ARM: VendorCorpusArm = {
  label: "contradictorio",
  file: "procedimiento-pagos.md",
  subject: "servicio-pagos",
  objects: ["redis-obligatorio", "redis-no-obligatorio"],
  body: documentOf({
    label: "contradictorio",
    file: "procedimiento-pagos.md",
    subject: "servicio-pagos",
    objects: ["redis-obligatorio", "redis-no-obligatorio"],
  }),
};

/** The control arm: two caches one service can plainly require at the same time. */
export const COMPATIBLE_ARM: VendorCorpusArm = {
  label: "compatible",
  file: "procedimiento-checkout.md",
  subject: "servicio-checkout",
  objects: ["cache-de-sesion", "cache-de-carrito"],
  body: documentOf({
    label: "compatible",
    file: "procedimiento-checkout.md",
    subject: "servicio-checkout",
    objects: ["cache-de-sesion", "cache-de-carrito"],
  }),
};

/** Both arms, so one loop drives the lane. */
export const ARMS: readonly VendorCorpusArm[] = [CONTRADICTORY_ARM, COMPATIBLE_ARM];
