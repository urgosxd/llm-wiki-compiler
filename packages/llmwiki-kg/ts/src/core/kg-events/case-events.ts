/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/case-events.ts
 * @description The events one pinned merge-rule case's writes imply: the bridge that lets T2's table
 * be observed twice — once by the live SQL write path, once by the fold.
 *
 * ## Why this is a DERIVATION and not a hand-written list per case
 *
 * Sixteen hand-written event lists would be sixteen restatements of the same three decisions, and the
 * first one edited without the others would leave the table silently unobserved. So the events are
 * derived from what a case already states, mechanically:
 *
 * - a node's or an edge's FIRST assertion in a case is a DECLARATION, which fixes its identity, its
 *   type and the class that document gave it;
 * - every later assertion of the same subject is a CORROBORATION plus the verdict that assertion
 *   carried, because that is what the write path's UPDATE does in one statement;
 * - the document LABEL is the document id, which is the table's own rule: two steps carrying one
 *   label are one document re-stating, never corroboration.
 *
 * The mapping is asserted, not assumed: `projector-cases.test.ts` compares the fold's result with the
 * case's expectation, and a derivation that invented a fact the log does not carry would show up
 * there as a divergence rather than as a green suite.
 *
 * ## Why the identity key comes from `deriveIdentityKey`
 *
 * A case names its subjects by NAME, and the column the graph stores is `lower(btrim(name))`. That
 * derivation already lives in `core/identity/key.ts` and is measured byte-for-byte against the
 * database's own (`identity-key-parity.test.ts`), so re-spelling it here would be a second definition
 * of the thing S4 is about. An edge's `identityKey` is the predicate's, which is the same derivation
 * with the predicate as its name.
 *
 * ## One thing this file makes visible about the vocabulary
 *
 * An EDGE assertion's class rides on the edge event, because S3 defines verdict events for nodes
 * only. The pinned edge cases (R5 on the edge table) expect an edge's class to survive, so this is
 * where the asymmetry shows: a `NodeTypeRejected` has an event of its own, an edge refusal does not.
 * `vocabulary.ts` states the extension and T4's report names it as a Spec gap.
 */
import type { StoredEvent } from "@repo/foundation/graph-events";

import { deriveIdentityKey } from "../identity/key.js";
import type {
  AssertedEdge,
  AssertedNode,
  MergeRuleCase,
  StoredClass,
} from "../kg-merge-rule-cases.js";
import {
  classifiedNode,
  corroboratedEdge,
  corroboratedNode,
  declaredEdge,
  declaredNode,
  rejectedNode,
  sequenceEvents,
} from "./fixtures.js";
import { edgeKeyOf } from "./streams.js";
import type { KgClass, KgEventPayload } from "./vocabulary.js";

/** The type an assertion that states none carries: the generic concept. */
const CONCEPT = "concept";

/** The default confidence the write path applies when a document states none. */
const DEFAULT_CONFIDENCE = 0.7;

/**
 * The class one assertion carries, as a `KgClass`.
 *
 * An absent state is `accepted`: that is the column's own default and the state every row a caller
 * that never classified is in.
 *
 * @param state - The class the table states for this assertion, if it states one.
 * @returns The class as the vocabulary spells it.
 */
function classOf(state: StoredClass | undefined): KgClass {
  if (state === undefined) return { verdict: "accepted", reason: null, offending: null };
  return { verdict: state.verdict, reason: state.reason, offending: state.offending };
}

/**
 * The description one assertion states, with "absent" and "NULL" kept apart.
 *
 * `null` is the NULL column; an absent description is the empty string a document that states none
 * produces. `??` would collapse the two, which is exactly the distinction R4's NULL facet measures.
 *
 * @param asserted - One node or edge assertion.
 * @returns The description as the write path binds it.
 */
function descriptionOf(asserted: { readonly description?: string | null }): string | null {
  return asserted.description === undefined ? "" : asserted.description;
}

/**
 * The verdict event that states the class a corroborating assertion carried.
 *
 * @param identityKey - The node the assertion was about.
 * @param type - The type the assertion stated.
 * @param klass - The class the assertion carried.
 * @returns The classified or rejected event.
 * @throws {Error} When a refusal states no reason, which the row's CHECK would refuse anyway.
 */
function verdictOf(identityKey: string, type: string, klass: KgClass): KgEventPayload {
  if (klass.verdict === "accepted") return classifiedNode({ identityKey, type });
  const reason = klass.reason;
  if (reason === null) throw new Error("a rejected assertion must state its reason");
  // A refused row stores the OFFENDING type as its `type`, which is what the assertion refused.
  return rejectedNode({ identityKey, type: klass.offending ?? type, reason });
}

/**
 * The events one document's node assertions produce.
 *
 * @param asserted - One asserted node.
 * @param documentId - The document asserting it.
 * @param declared - The identities declared so far in this case, extended in place.
 * @returns The declaration, or the corroboration and its verdict.
 */
function nodeEventsOf(
  asserted: AssertedNode,
  documentId: string,
  declared: Set<string>,
): readonly KgEventPayload[] {
  const identityKey = deriveIdentityKey({ name: asserted.name });
  const type = asserted.type ?? CONCEPT;
  const confidence = asserted.confidence ?? DEFAULT_CONFIDENCE;
  const klass = classOf(asserted.state);
  if (!declared.has(identityKey)) {
    declared.add(identityKey);
    return [
      declaredNode({
        identityKey,
        name: asserted.name,
        type,
        description: descriptionOf(asserted),
        confidence,
        documentId,
        class: klass,
      }),
    ];
  }
  return [
    corroboratedNode({ identityKey, confidence, description: descriptionOf(asserted), documentId }),
    verdictOf(identityKey, type, klass),
  ];
}

/**
 * The events one document's edge assertions produce.
 *
 * @param asserted - One asserted edge.
 * @param documentId - The document asserting it.
 * @param declared - The edge slots declared so far in this case, extended in place.
 * @returns The declaration, or the corroboration carrying the class.
 */
function edgeEventsOf(
  asserted: AssertedEdge,
  documentId: string,
  declared: Set<string>,
): readonly KgEventPayload[] {
  const claim = {
    from: deriveIdentityKey({ name: asserted.from }),
    to: deriveIdentityKey({ name: asserted.to }),
    type: asserted.type,
    polarity: null,
    modality: null,
  };
  const streamKey = edgeKeyOf(claim);
  const confidence = asserted.confidence ?? DEFAULT_CONFIDENCE;
  const predicate = asserted.predicate ?? asserted.type;
  const klass = classOf(asserted.state);
  if (!declared.has(streamKey)) {
    declared.add(streamKey);
    return [
      declaredEdge({
        ...claim,
        predicate,
        description: descriptionOf(asserted),
        confidence,
        documentId,
        class: klass,
      }),
    ];
  }
  return [
    corroboratedEdge({
      ...claim,
      description: descriptionOf(asserted),
      confidence,
      documentId,
      class: klass,
    }),
  ];
}

/**
 * The stored events one pinned case's writes imply, in the order the write path performs them.
 *
 * Node assertions precede edge assertions within one document, because the write path consolidates
 * entities before it resolves relationships against them.
 *
 * @param ruleCase - One pinned case.
 * @returns Its events, each stream numbered from 1.
 */
export function eventsFor(ruleCase: MergeRuleCase): readonly StoredEvent<KgEventPayload>[] {
  const declared = new Set<string>();
  const payloads: KgEventPayload[] = [];
  for (const document of ruleCase.documents) {
    for (const node of document.nodes ?? []) {
      payloads.push(...nodeEventsOf(node, document.document, declared));
    }
    for (const edge of document.edges ?? []) {
      payloads.push(...edgeEventsOf(edge, document.document, declared));
    }
  }
  return sequenceEvents(payloads);
}
