/**
 * @file packages/llmwiki-kg/ts/src/core/extraction-prompt.fixture.ts
 * @description The default strict extraction prompt, pinned once for both suites
 * that assert it.
 *
 * WHY THIS FILE EXISTS. The strict prompt's bytes are a regression boundary, and
 * two suites pin them: `ontology-prompt.test.ts` guards default rendering and
 * `open-extraction-contract.test.ts` guards the strict path against the open one.
 * One shared literal keeps a single expectation instead of two copies that could
 * drift apart while both looked green.
 */

/**
 * The default strict extraction prompt, byte for byte, with the absence clause.
 *
 * Departs from the Python oracle's text on purpose; the departure is registered in
 * `odd/findings/aks-spec-conformance.md`.
 */
export const DEFAULT_STRICT_EXTRACTION_PROMPT =
  "Given the following text, extract the knowledge graph according to the provided schema. " +
  "A relation or attribute the text does not assert must NOT be emitted: do not connect an " +
  "entity to a type or property the text leaves unspecified. " +
  'An explicitly stated denial is still a relation: emit it with polarity "negative". ' +
  "When the text states no polarity or modality force, answer null for polarity and modality " +
  "together instead of rounding to positive/asserted. " +
  "Try to limit to the output 20 extracted triplets\n" +
  "-------\n" +
  "chunk_index: 0\nstack_name: demo\n\nbody\n" +
  "-------\n";
