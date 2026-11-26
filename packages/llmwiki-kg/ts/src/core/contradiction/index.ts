/**
 * @file packages/llmwiki-kg/ts/src/core/contradiction/index.ts
 * @description Public surface of the contradiction engine's MVP 1: the change set,
 * the neighbourhood port, the claim normalizer, the free pair grouping and the
 * JEV-backed evaluation (S1, S6, S7, S8, S9, S10).
 *
 * The directory is one substitutable unit and mirrors `core/semantic/index.ts`: the
 * vocabulary (`types.ts`), the compile change set (`changeset.ts`), retrieval
 * (`neighbourhood.ts`), normalization (`normalize.ts`), free pair grouping
 * (`candidates.ts`), the compile's NODE pairs (`node-candidates.ts`), the switch
 * (`engine-config.ts`) and the evaluation (`evaluate.ts`) that ties them together.
 *
 * Everything here is pure except two injected boundaries: no module constructs a JEV
 * client, reads `TYPESAFE_API_KEY` or performs embeddings work. The neighbourhood is a
 * port the caller satisfies — `neighbourhood-on-transaction.ts` is the production one,
 * which reads through a transaction the CALLER owns — the decision client is a
 * dependency the caller injects, and the engine is OFF by default, so a suite drives the
 * whole engine with a fixed edge list and the scripted double, and a deployment that
 * configures nothing reaches none of it (S10, S12).
 *
 * Deliberately absent, because they are MVP 2-4: the evidence verifier, the conflict
 * registry, result fusion, the RDF adapter, SHACL, the OWL reasoner, the policy
 * engine and the trusted graph view (S13).
 *
 * `severity.ts` is the reporting gate that decides which assessments are reported as
 * findings (S17). It is published here because it is part of the engine's answer, not
 * because a caller is expected to apply it a second time: the run result already
 * carries its record.
 */

export * from "./types.js";
export * from "./changeset.js";
export * from "./candidates.js";
export * from "./node-candidates.js";
export * from "./normalize.js";
export * from "./neighbourhood.js";
export * from "./neighbourhood-on-transaction.js";
export * from "./severity.js";
export * from "./evaluate.js";
export * from "./engine-config.js";
