/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/ontology-contract.ts
 * @description Resolving the Stack's ontology AND the admission contract it implies, in one place.
 *
 * ## Why the resolution lives here and not in the request parser
 *
 * The conditional default — an absent `ontology_contract` is `open` for a Stack that
 * declared an ontology and `strict` for one that declared none — can only be decided
 * where the declaration is known, and that is the seam that already holds the Stack's
 * row. Resolving it once, into one pair, is what makes the extraction options and the
 * admission filter impossible to disagree about: both read the same `contract` value.
 *
 * ## The shape: the ontology plus the one bit the default needs
 *
 * `declared` is the single fact the conditional default turns on, and it travels WITH
 * the resolved ontology rather than being recomputed at every consumer. It means "the
 * Stack's row carried a declaration" — a `null` column is not a declaration, so the
 * run uses the documented default vocabulary and is admitted against it.
 */

import { defaultOntology, withDefaultVocabulary } from "../../core/default_ontology.js";
import type { ExtractionContract } from "../../core/graph-extraction.js";
import type { Ontology } from "../../core/ontology.js";
import { readStackOntology } from "../../core/stack_ontology.js";

/**
 * One resolution of a Stack's ontology: what to extract against, and whether the Stack
 * declared it.
 */
export interface ResolvedOntology {
  /** The ontology to extract against: the declared one with the default floor, or the default. */
  readonly ontology: Ontology;
  /** True when the Stack's row carried a declaration; false when it fell back to the default. */
  readonly declared: boolean;
}

/**
 * The admission contract one run uses: the caller's explicit choice, or the conditional default.
 *
 * Absent resolves to `open` when the Stack declared an ontology — the declaration orients
 * the model and nothing is refused, which is the behaviour every declared Stack had — and
 * to `strict` when it declared none, so an unconfigured Stack is closed against the
 * documented default vocabulary instead of admitting every candidate. `open`, `strict` and
 * `persist` supplied by a caller are returned untouched.
 *
 * @param explicit - The `ontology_contract` the caller named, or `undefined` when absent.
 * @param declared - Whether the Stack declared an ontology ({@link ResolvedOntology.declared}).
 * @returns Exactly one contract; never `undefined`.
 */
export function resolveOntologyContract(
  explicit: ExtractionContract | undefined,
  declared: boolean,
): ExtractionContract {
  if (explicit !== undefined) return explicit;
  return declared ? "open" : "strict";
}

/**
 * The Stack's ontology, used as ORIENTATION for the extraction prompt.
 *
 * A null column resolves to the documented default rather than to "no vocabulary",
 * and the difference is only what the model is told: a proposal outside it is kept
 * and reported in the document's `audit`, never dropped.
 *
 * @param stored - The Stack's `ontology` column, or null/undefined when unset.
 * @returns Exactly one validated ontology: the declared one, or the default.
 * @throws {OntologyError} When the stored value is present but not a valid declaration.
 */
export function ontologyArgument(stored: unknown): Ontology {
  return resolveStackOntology(stored).ontology;
}

/**
 * Resolves the Stack's ontology and whether it was declared, reading the column ONCE.
 *
 * The floor is applied HERE and not in the reader: the reader answers "what is stored"
 * and the linters read that answer, while admission is this boundary's question. A
 * declaration that is present but malformed still throws, so a Stack that declared a
 * schema never quietly runs against the default.
 *
 * @param stored - The Stack's `ontology` column, or null/undefined when unset.
 * @returns The ontology to extract against and whether the Stack declared one.
 * @throws {OntologyError} When the stored value is present but not a valid declaration.
 */
export function resolveStackOntology(stored: unknown): ResolvedOntology {
  const declared = readStackOntology(stored);
  return {
    ontology: withDefaultVocabulary(declared ?? defaultOntology()),
    declared: declared !== undefined,
  };
}
