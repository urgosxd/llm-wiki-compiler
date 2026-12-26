import { z } from "zod";

import { OntologyError } from "./core/ontology.js";
import type { RejectionReason } from "./core/ontology.js";
import type { OntologyVerdict } from "./schema.js";
import { toStoredOntology } from "./core/stack_ontology.js";
import {
  pydanticBoolean,
  pydanticDict,
  pydanticFloat,
  pydanticInt,
  pydanticString,
  pydanticUuid,
} from "./errors.js";
import type { PydanticErrorDetail, ValidationFailure } from "./errors.js";

/**
 * Request and response DTOs — the TypeScript mirror of `app/models/api.py`.
 *
 * One schema stands in for what each Pydantic model gives FastAPI three times
 * over: validating a request body, serializing a response, and describing both
 * in OpenAPI.
 *
 * ## Field names are snake_case verbatim, except the Stack field
 *
 * `app/models/api.py` declares no aliases and no alias generator, so the JSON
 * keys are the Python attribute names exactly, and no `.transform` renames keys.
 *
 * The one exception is the Stack field on a request model, which is `stackId`:
 * the single name this project settled on for that concept in both dimensions.
 * It is not the Python attribute name, so it is stated here rather than inferred,
 * and a caller still sending the old key is told so — see
 * {@link legacyStackFieldFailure}.
 *
 * ## Declaration order is load-bearing
 *
 * Every schema repeats the field order of the Python class. FastAPI reports
 * validation failures in declaration order, and `toFastApiValidationError`
 * preserves Zod's issue order rather than sorting, so this ordering is what
 * keeps multi-field 422 responses byte-identical to the oracle. Reordering a
 * field here is a contract change, not a style choice.
 *
 * ## Unknown fields are stripped, not rejected
 *
 * Zod objects strip unknown keys by default, which is what Pydantic does by
 * default too. The oracle answers `201` for a body carrying an unexpected
 * `bogus` key (recorded as `unknown_field` in the validation corpus). Do **not**
 * add `.strict()` / `.passthrough()`.
 *
 * The retired Stack key is the single deliberate exception, and it is refused by
 * an explicit check rather than by tightening these models: see
 * {@link legacyStackFieldFailure}.
 *
 * ## Timestamps are `string`, never `Date`
 *
 * Every `datetime` field is validated as a string. `Date` stores milliseconds
 * while Postgres `timestamptz` and Pydantic carry microseconds, so parsing into
 * `Date` and formatting back would silently drop the last three digits and
 * mismatch the oracle on almost every row. See `db.ts`, `schema.ts` and
 * `odd/findings/timestamp-precision.md`.
 *
 * All `datetime` fields in the Python models are response-only, so a plain
 * string is the whole contract; there is no request body that parses a date.
 *
 * ## Required-nullable versus optional
 *
 * Two shapes that look alike in Python are not alike, and are kept apart here:
 *
 * - `Optional[X]` with **no** default is *required but nullable*: a missing key
 *   fails, an explicit `null` passes. Written as `X.nullable()`.
 * - `Optional[X] = None` is *optional*: both a missing key and `null` pass.
 *   Written as `X.nullable().default(null)`.
 *
 * This is reproduced by the primitives in `errors.ts` emitting `missing` for an
 * absent key, plus `.nullable()` at the call site for `null`.
 *
 * ## Mutable defaults
 *
 * Pydantic's `= {}` and `= []` are evaluated per instance, so every model gets
 * its own container. Zod's `.default()` stores whatever value it is handed, so a
 * literal `{}` or `[]` would be shared across every parse. All such fields use
 * `.default(() => ({}))` / `.default(() => [])` instead; `dto.test.ts` pins this
 * behaviour.
 */

// ---------------------------------------------------------------------------
// Shared building blocks
// ---------------------------------------------------------------------------

/**
 * A `datetime` field, carried as its wire string.
 *
 * Deliberately **not** `z.iso.datetime()` or `z.coerce.date()`. The server never
 * has to parse a timestamp out of a request, and the only correctness risk here
 * is losing microseconds — which any date parse would do. `db.ts` already
 * normalizes Postgres text into the exact string Pydantic emits.
 */
const Timestamp = pydanticString();

/** `dict` with Pydantic's `= {}` default, fresh per parse. */
const JsonDictDefault = pydanticDict().default(() => ({}));

// ---------------------------------------------------------------------------
// The Stack field's one name
// ---------------------------------------------------------------------------

/**
 * The Stack field's name on a request body.
 *
 * One concept, one name: the wiki dimension's MCP tools and this HTTP API both
 * call it `stackId`. Response models keep `stack_id`, because those keys come
 * from the oracle's own models and renaming an outbound field is a separate
 * decision.
 */
export const STACK_FIELD = "stackId";

/**
 * The name {@link STACK_FIELD} retired, kept only so a stale caller is told.
 *
 * Zod strips unknown keys, which is the right default — a consumer may send extra
 * fields — but the wrong answer for THIS key: `stack_id` would vanish, the Stack
 * would go unresolved, and the request would fall through to domain-only
 * resolution. That is a wrong answer instead of a refusal, which is the one
 * outcome a breaking rename must not produce.
 */
export const LEGACY_STACK_FIELD = "stack_id";

/**
 * The 422 entry a body still carrying {@link LEGACY_STACK_FIELD} produces.
 *
 * `value_error` is what Pydantic emits for a validator that raised, and the
 * message keeps Python's `"Value error, " + str(exc)` convention. The `loc` names
 * the key the caller actually sent, so the entry points at their mistake.
 */
function legacyStackEntry(value: unknown): PydanticErrorDetail {
  return {
    type: "value_error",
    loc: ["body", LEGACY_STACK_FIELD],
    msg:
      `Value error, \`${LEGACY_STACK_FIELD}\` was renamed to \`${STACK_FIELD}\`; ` +
      `send \`${STACK_FIELD}\` instead`,
    input: value,
  };
}

/**
 * Refuses a request body that still carries {@link LEGACY_STACK_FIELD}.
 *
 * Narrow on purpose: exactly one key is refused and every other unknown key is
 * still stripped silently, so a consumer sending extra fields keeps working.
 * Applied by the two endpoints whose body model carries the field —
 * `POST /aks/v1/context` and `POST /aks/v1/backfeed/flag` — before any parse, so
 * the refusal is what reaches the caller rather than a stripped body.
 *
 * @param rawBody - The request body exactly as received, before any parse.
 * @returns The 422 to send, or `undefined` when the body is free of the old key.
 */
export function legacyStackFieldFailure(rawBody: unknown): ValidationFailure | undefined {
  if (typeof rawBody !== "object" || rawBody === null) {
    return undefined;
  }
  if (!Object.hasOwn(rawBody, LEGACY_STACK_FIELD)) {
    return undefined;
  }
  const legacyValue = Reflect.get(rawBody, LEGACY_STACK_FIELD);
  return { status: 422, body: { detail: [legacyStackEntry(legacyValue)] } };
}

// ============================================================
// Stack models (Group 1, extended with synthesize_descriptions in Group 5b)
// ============================================================

/** `Literal["stack", "workspace", "domain"]` — `StackCreate.scope`. */
export const STACK_SCOPES = ["stack", "workspace", "domain"] as const;

/** `Literal["incremental", "global"]` — compilation strategy. */
export const COMPILATION_STRATEGIES = ["incremental", "global"] as const;

/**
 * A declared ontology as it appears inside a Stack request body.
 *
 * Deliberately UNVALIDATED: the response must stay total, because one malformed
 * row written before write-time validation existed would otherwise make every
 * `GET /stacks` throw for the whole tenant. {@link OntologyInput} is what keeps
 * new rows valid, so the read path never has to be the validator.
 */
const OntologyDocument = pydanticDict();

/**
 * A declared ontology as it arrives in a Stack request body.
 *
 * ## Why this rejects at the boundary
 *
 * Accepting any object here used to push every semantic failure to ingest time:
 * a declaration with a cycle or an undeclared subtype endpoint was stored
 * happily, then threw inside the ingest transaction — a 500 on every later
 * ingest of that Stack, at the one moment the caller can no longer fix it by
 * editing the config. Validation runs here so a declaration that cannot be
 * enforced is refused while the caller still holds the request.
 *
 * ## Why the error is `value_error`
 *
 * This field is an extension over the Python oracle, so there is no measured
 * Python behaviour to reproduce, and inventing a dedicated code would be a
 * contract this package owns alone. `value_error` is exactly what Pydantic emits
 * for a validator that raised, and the message keeps Python's
 * `"Value error, " + str(exc)` convention.
 *
 * The object-ness check stays `pydanticDict`'s, so a string or an array where a
 * declaration belongs is still rejected with Pydantic's `dict_type` exactly as
 * before. Only what happens *after* the shape is right changes, which is why this
 * is a transform on the existing primitive rather than a second schema that could
 * disagree with it.
 *
 * ## Why the output is normalised, and stored-shaped
 *
 * `validateOntology` upper-cases and underscore-joins every type name. Returning
 * its output is what makes "stored at creation" and "compared at ingest" agree:
 * the ingest path validates the same column with the same function, so a caller
 * who wrote `organic organization` is not silently left with a declaration that
 * never matches the `ORGANIC_ORGANIZATION` the extractor emits.
 *
 * `toStoredOntology` rather than a bare `validateOntology` call, because the
 * validated value carries a derived `parentsOf` index that must never reach the
 * column: it is a cache over `subtypes`, and a `Map` stringifies to `{}`, so
 * persisting it would write `parentsOf: {}` and let a stale copy outlive an edit
 * to the list it summarises. This is the one place that module was written for.
 *
 * Deliberately `.optional()` with NO default, unlike every other request field:
 * omitting it must stay distinguishable from sending `null`. `null` means
 * "clear the declaration" on PATCH; absence means "leave it alone".
 */
const OntologyInput = OntologyDocument.transform((declaration, ctx) => {
  try {
    return toStoredOntology(declaration);
  } catch (error) {
    if (!(error instanceof OntologyError)) throw error;
    ctx.addIssue({
      code: "custom",
      message: error.message,
      params: {
        pydantic: { type: "value_error", msg: `Value error, ${error.message}` },
      },
    });
    return z.NEVER;
  }
})
  .nullable()
  .optional();

/** Request body for `POST /stacks`. */
export const StackCreate = z.object({
  // Field(..., min_length=1, max_length=200) — both bounds are contractual.
  name: pydanticString({ minLength: 1, maxLength: 200 }),
  // Field(..., pattern=r"^[a-z0-9-]+$") — lowercase hyphenated slug.
  domain: pydanticString({
    pattern: { regex: /^[a-z0-9-]+$/, source: "^[a-z0-9-]+$" },
  }),
  description: pydanticString().nullable().default(null),
  scope: z.literal(STACK_SCOPES).default("stack"),
  compilation_strategy: z.literal(COMPILATION_STRATEGIES).default("incremental"),
  synthesize_descriptions: pydanticBoolean().default(false),
  // Extension, not oracle: absent keeps the response byte-identical.
  ontology: OntologyInput,
});

/**
 * The JSON declaration the launcher's `--stacks-declaration` flag names.
 *
 * ## Why this wraps the HTTP body instead of restating it
 *
 * Provisioning from a file and provisioning from `POST /stacks` are the SAME act, so the
 * element schema is `StackCreate` itself: one validator, two entry points (S8 of
 * `odd/tasks/stack-authority-per-request.md`). A second schema would let a declaration name a
 * Stack the route refuses, and the two would drift the moment either one changed.
 *
 * ## Why the document holds an ARRAY
 *
 * A multi-tenant deployment declares N Stacks and a single-Stack deployment declares 1, so
 * `tenant = stack` stays one mechanism rather than two. `{"stacks": []}` is VALID and seeds
 * nothing: an empty array is a statement, not an error.
 *
 * ## Why the wrapper carries no Pydantic primitives
 *
 * No FastAPI model produces this document and no request parses it, so there is no oracle to
 * reproduce: `stacks` is a plain `z.array` with no default. A declaration that does not say which
 * Stacks it means is a mistake, and `{}` is refused rather than read as "none".
 *
 * ## What this schema does NOT say
 *
 * Nothing here is a rule about what the boot does with the parsed Stacks. It is a seed, applied
 * once per boot, and it never updates a row that already exists; the loader is where that lives.
 */
// Consumed by `packages/api/src/host/stacks-declaration.ts`, which reaches this file by relative
// path because `@repo/kg` publishes no `./dto` subpath — so a kg-rooted dead-code audit cannot see
// the consumer and reports this export as unused.
// fallow-ignore-next-line unused-export
export const StacksDeclaration = z.object({ stacks: z.array(StackCreate) });

/** Request body for `PATCH /stacks/{id}`. Every field is optional. */
export const StackUpdate = z.object({
  // Optional[str] = Field(None, min_length=1, max_length=200): the bounds apply
  // to a supplied string, and `null` is accepted as "leave unchanged".
  name: pydanticString({ minLength: 1, maxLength: 200 }).nullable().default(null),
  description: pydanticString().nullable().default(null),
  scope: z.literal(STACK_SCOPES).nullable().default(null),
  compilation_strategy: z.literal(COMPILATION_STRATEGIES).nullable().default(null),
  synthesize_descriptions: pydanticBoolean().nullable().default(null),
  // Extension, not oracle. Absence (not `null`) is what means "unchanged" here:
  // PATCH turns `undefined` into "not present" and `null` into "write NULL".
  ontology: OntologyInput,
  /**
   * The reactivation switch, and the only way back from `DELETE`.
   *
   * `DELETE /stacks/:id` inactivates rather than deletes, and `domain` is `unique`, so an
   * inactive row keeps its domain forever: without this field a retired Stack's slug
   * would be burned with no way to reclaim it.
   *
   * `.optional()` and NOT `.nullable().default(null)` like its siblings, and the reason is
   * the column: `active` is `not null`, so `null` is not a state it can hold. Accepting it
   * here would defer the refusal to a constraint violation inside the UPDATE, which
   * surfaces as a 500; as an optional boolean, `{"active": null}` is a 422 on the field
   * and nothing is written.
   */
  active: pydanticBoolean().optional(),
});

/**
 * Response shape for all Stack endpoints. Mirrors the `stacks` table.
 *
 * `description` is `Optional[str]` with no default, so it is required and
 * nullable: the oracle always emits the key, with `null` when absent.
 */
export const StackResponse = z.object({
  id: pydanticUuid(),
  name: pydanticString(),
  domain: pydanticString(),
  description: pydanticString().nullable(),
  scope: pydanticString(),
  compilation_strategy: pydanticString(),
  synthesize_descriptions: pydanticBoolean(),
  created_at: Timestamp,
  updated_at: Timestamp,
  /**
   * The Stack's ontology declaration, or `null` when unconfigured.
   *
   * APPENDED LAST, matching `STACK_COLUMNS`: the oracle's nine keys keep their
   * exact order and positions, so a consumer diffing against a Python response
   * sees an addition rather than a reshuffle, and there is one order rather than
   * two that can drift.
   *
   * Required and nullable, so the key is always emitted. Omitting it would make
   * "unconfigured" indistinguishable from "this server predates the field", and
   * `null` is the state that means the oracle's permissive extraction.
   *
   * The value is what the column holds, unchanged. Normalising it here was
   * rejected: the response would then disagree with what the caller sent, and
   * because this schema runs on every read, a single malformed stored row would
   * turn `GET /stacks` into a 500 for the whole tenant. `OntologyInput` is what
   * guarantees new rows are valid.
   */
  ontology: OntologyDocument.nullable(),
  /**
   * False when the Stack has been retired, true while it is usable.
   *
   * APPENDED LAST for the same reason as `ontology`: the oracle's nine keys keep their
   * exact order and positions, so a consumer diffing against a Python response sees an
   * addition rather than a reshuffle. This IS a deliberate contract addition — `DELETE`
   * inactivates instead of destroying the row, so an operator who cannot see this flag
   * cannot discover that a Stack needs reactivating, nor tell a retired Stack from a live
   * one in a listing.
   *
   * Required, like every other column: `STACK_COLUMNS` selects it on every read, so a
   * missing key here means the projection and the response drifted, and the parse failure
   * inside the request transaction is what names it.
   */
  active: pydanticBoolean(),
});

// ============================================================
// Document models (Group 2)
// ============================================================

/** `content_type` and `original_length` are required-nullable, like `StackResponse.description`. */
export const DocumentResponse = z.object({
  id: pydanticUuid(),
  stack_id: pydanticUuid(),
  filename: pydanticString(),
  size_bytes: pydanticInt(),
  content_type: pydanticString().nullable(),
  source_hash: pydanticString(),
  truncated: pydanticBoolean(),
  original_length: pydanticInt().nullable(),
  ingested_at: Timestamp,
  audit: pydanticDict().nullable().default(null),
});

/**
 * Response shape for `POST /stacks/:stackId/documents` only.
 *
 * ## Why this is a separate model instead of a field on `DocumentResponse`
 *
 * `DocumentResponse` serves three endpoints — the upload that returns a row, the
 * list that returns many, and the by-id read — and only the upload holds the
 * bytes in hand. `text_extractable` is computed from the uploaded buffer, which
 * neither read endpoint has: they would have to fetch the stored file back off
 * disk to answer, so a field there could only be a guess or a lie.
 *
 * Extending the shared model would also have made the field appear in the read
 * contract without any deliberate decision to publish it there, which is what
 * `RESPONSE_KEYS` and `UPLOAD_RESPONSE_KEYS` exist to catch.
 *
 * ## What the field answers
 *
 * Whether the ingest surface can extract text from these bytes
 * (`hasExtractableText`). `true` means the document has a readable body as far
 * as this surface is concerned; `false` means ingest will refuse it, and the
 * caller now learns that at upload time instead of from a `415` on a later
 * request. It is a report, not a refusal: a `false` upload is still stored and
 * still answers `201`.
 *
 * APPENDED LAST, so the ten keys the oracle already returned keep their exact
 * order and positions — a consumer diffing a Python response against this one
 * sees an addition, never a reshuffle.
 *
 * Required, not optional: the route always knows the answer, because it has the
 * bytes. An absent key would be indistinguishable from an older server.
 */
export const DocumentUploadResponse = DocumentResponse.extend({
  text_extractable: pydanticBoolean(),
});

/**
 * One relationship a replacement retired, as `EdgeRetired` states it.
 *
 * The five components are the edge's identity: `from` and `to` are entity identity keys, never row
 * uuids, and `polarity` / `modality` are required-nullable because an edge that states no force
 * stores two NULLs rather than an empty string.
 */
const RetiredEdgeRef = z.object({
  from: pydanticString(),
  to: pydanticString(),
  type: pydanticString(),
  polarity: pydanticString().nullable(),
  modality: pydanticString().nullable(),
});

/**
 * The three facts a replacement's 200 can publish about the wiki corpus (S4).
 *
 * Collapsing them into one boolean conflated two states the consumer must tell apart: `not_linked`
 * means the document feeds no wiki page at all, while `unchanged` means the same-hash no-op wrote
 * nothing although the document may well feed one. `wikiSourceUpdated` stays beside the tri-state
 * because it is the answer the earlier contract named, and it is ALWAYS `wikiSource === "updated"`.
 */
const WIKI_SOURCE_STATES = ["updated", "not_linked", "unchanged"] as const;

/** The published tri-state of {@link WIKI_SOURCE_STATES}. */
export type WikiSourceState = (typeof WIKI_SOURCE_STATES)[number];

/**
 * The two states the additive `assessment` member can carry (S2).
 *
 * A deployment with a configured contradiction engine or classifier that FAILED is `failed`; a
 * measurement that ran is `succeeded`. A deployment that configured neither has nothing to report at
 * all, so the member is ABSENT there — the same meaning `undefined` keeps everywhere else in this
 * surface: NOT MEASURED, never "judged and clear".
 */
const REPLACE_ASSESSMENT_STATUSES = ["succeeded", "failed"] as const;

/** The published union of {@link REPLACE_ASSESSMENT_STATUSES}. */
export type ReplaceAssessmentStatus = (typeof REPLACE_ASSESSMENT_STATUSES)[number];

/**
 * The outcome of the post-replacement assessment and classification of the affected document (S2).
 *
 * `findingsCreated` is the count of contradiction finding rows the assessment actually stored, and
 * it is ABSENT when no engine ran (an unconfigured engine measures nothing, and an optional field
 * means unknown rather than zero). `error` is present only on the `failed` arm and carries the
 * bounded cause sentence of the failure that was caught.
 */
export const ReplaceAssessment = z.object({
  status: z.enum(REPLACE_ASSESSMENT_STATUSES),
  findingsCreated: pydanticInt().optional(),
  error: pydanticString().optional(),
});

/**
 * Response shape for `PUT /stacks/:stackId/documents/:documentId` only (S2, S4).
 *
 * `documentId` is the SAME id the caller named — a replacement never mints a second document — and
 * `sourceHash` is the SHA-256 of the bytes that were just stored. `chunks` is the number of chunk
 * rows the document holds after the replacement, which the same-hash no-op reports from the current
 * stored count. `retiredEdges` lists the relationships this act retired, in the deterministic order
 * the reconciliation reports them; an empty array is the ordinary answer. `wikiSourceUpdated` and
 * `wikiSource` close the body: they state what the act did to the document's wiki corpus row, and
 * they are APPENDED so every field before them keeps its position.
 *
 * `assessment` is the last APPENDED member and is OPTIONAL: a Class II replacement runs the
 * assessment and classification of the affected document after its write committed and publishes
 * their outcome here, while the same-hash no-op — which runs neither — and a deployment that
 * configured neither runtime omit the member entirely and keep the body byte-identical to the one
 * every earlier client was built against.
 *
 * The camelCase names are the contract's own, matching the supersede route's payloads rather than
 * the snake_case document rows: this is a new route and S2 fixed its body.
 */
export const DocumentReplaceResponse = z.object({
  documentId: pydanticString(),
  sourceHash: pydanticString(),
  chunks: pydanticInt(),
  retiredEdges: z.array(RetiredEdgeRef),
  wikiSourceUpdated: z.boolean(),
  wikiSource: z.enum(WIKI_SOURCE_STATES),
  assessment: ReplaceAssessment.optional(),
});

// ============================================================
// AKS endpoint models (Group 4)
// ============================================================

/**
 * The two classes a graph row carries: the ontology either accepted it or refused it.
 *
 * Mirrors the `ontology_verdict` CHECK constraint (`accepted` | `rejected`). The
 * vocabulary is stated here, in the module that puts it on the wire, and a compile-time
 * `satisfies` keeps it identical to the stored column's own union instead of letting a
 * third spelling appear.
 */
const ONTOLOGY_VERDICTS = ["accepted", "rejected"] as const satisfies readonly OntologyVerdict[];

/**
 * The four reasons the classifier records for a refused triplet.
 *
 * Each element is a member of the stored reason union (`RejectionReason` in
 * `core/ontology.ts`), so a rename there fails this declaration's typecheck rather
 * than silently disagreeing with the rows. The reason is the SPECIFIC one — never the
 * word `rejected`, which is the class and not a reason.
 */
export const ONTOLOGY_REJECTION_REASONS = [
  "UNKNOWN_ENTITY_TYPE",
  "UNKNOWN_RELATIONSHIP_TYPE",
  "SUBJECT_TYPE_NOT_IN_DOMAIN",
  "OBJECT_TYPE_NOT_IN_RANGE",
] as const satisfies readonly RejectionReason[];

/**
 * The ontology's verdict on one entity or edge, as every response carries it.
 *
 * ## Why this is a declared DTO field and not a mapper's extra key
 *
 * Zod objects here strip unknown keys (see the file header), so a classification a
 * mapper sets on a plain object and does not DECLARE on the model never reaches a
 * client and raises no error anywhere. Declaring it is what makes the marker exist.
 *
 * ## Why it is an object and not a bare flag
 *
 * A reader in a hurry gets three answers from one place: the class (`verdict`), the
 * classifier's own reason (`reason`, `null` when accepted), and the type the ontology
 * refused (`offending_type`, `null` when accepted). A boolean would collapse the
 * reason and the offending type, and S1 requires both to survive onto the wire.
 *
 * ## Why `accepted` carries it too
 *
 * An accepted item states `accepted` explicitly rather than omitting the block: a
 * reader must be able to tell WHICH class it holds without knowing that absence means
 * accepted. That is also why every real projection states the value instead of leaning
 * on the model's default, which exists only so a hand-built fixture still parses.
 *
 * ## Why it is not `properties.kg_classification`
 *
 * `kg_classification` is the read projection of `classification_state` — the CATALOG
 * axis — and it is a different question from the ontology's verdict. Reusing or
 * extending that block would report one axis as the other.
 */
export const AKSClassification = z.object({
  verdict: z.enum(ONTOLOGY_VERDICTS),
  reason: z.enum(ONTOLOGY_REJECTION_REASONS).nullable(),
  offending_type: pydanticString().nullable(),
});

/**
 * What an item with nothing decided against it carries.
 *
 * The wire block for an accepted row, and the DTO's own default: a hand-built payload
 * (a test fixture, an older caller's body) still parses, while every projection in
 * this package states the value explicitly and a test pins it per surface.
 */
export const ACCEPTED_CLASSIFICATION: AKSClassificationDto = Object.freeze({
  verdict: "accepted",
  reason: null,
  offending_type: null,
});

/** Traceability block on every entity and relationship. */
export const AKSSource = z.object({
  document_id: pydanticUuid().nullable().default(null),
  connector_id: pydanticUuid().nullable().default(null),
  source_kind: pydanticString().nullable().default(null),
  extracted_at: Timestamp.nullable().default(null),
  model: pydanticString().nullable().default(null),
  verified: pydanticBoolean().default(false),
  pipeline: pydanticString().nullable().default(null),
});

/**
 * An entity as it appears in AKS Bundle exports and query responses.
 *
 * ## Why an entity's ontology class does NOT live here
 *
 * AKS 0.1.0 closes this object: `SCHEMA.json:484` sets `additionalProperties: false`
 * for `AKSEntity`, so a field added at this level is not an extension of the standard
 * but a different payload, and the vendored schema's own prose binds `/aks/v1/entities`
 * to this type (`CONFORMANCE.md:30`) as well as the context response
 * (`README.md:397-398`). The class travels instead inside {@link AKSEntity.properties},
 * the ONE map the specification leaves open — `SCHEMA.json:520` gives it
 * `additionalProperties: true` — under the reserved key
 * `ontology_classification`, beside `kg_classification` and never merged into it.
 */
export const AKSEntity = z.object({
  id: pydanticUuid(),
  name: pydanticString(),
  type: pydanticString(),
  description: pydanticString().nullable().default(null),
  properties: JsonDictDefault,
  confidence: pydanticFloat(),
  contributing_documents: z.array(pydanticUuid()).default(() => []),
  last_seen_at: Timestamp.nullable().default(null),
  source: AKSSource,
});

/**
 * A relationship as it appears in AKS Bundle exports and query responses.
 *
 * ## Edge marking is impossible on this object, and that is a contract fact
 *
 * `SCHEMA.json:562` sets `additionalProperties: false` for `AKSRelationship`, and
 * `AKSRelationship` has NO `properties` map — unlike `AKSEntity`, whose `properties`
 * the specification leaves open. So there is no lawful channel for an edge's ontology
 * class on any AKS JSON surface: neither a declared field nor a reserved property.
 *
 * Where an edge's class IS published: the rendered MCP text, the page prompt, the
 * stack-graph edge projection, and the traverse step model — none of which is an AKS
 * `$defs` type. See `odd/findings/aks-spec-conformance.md` for the finding and the
 * proposed 0.2.0 fields.
 */
export const AKSRelationship = z.object({
  id: pydanticUuid(),
  from_entity_id: pydanticUuid(),
  to_entity_id: pydanticUuid(),
  type: pydanticString(),
  description: pydanticString().nullable().default(null),
  confidence: pydanticFloat(),
  source: AKSSource,
});

/** Request body for `POST /aks/v1/context`. */
export const AKSContextRequest = z.object({
  // Field(..., min_length=1): an empty query is a 422, not a 400.
  query: pydanticString({ minLength: 1 }),
  // The one renamed field: `pydanticUuid` is untouched, so every text form the
  // oracle accepted — 32-hex, `{8-4-4-4-12}`, `urn:uuid:` — still parses here.
  stackId: pydanticUuid().nullable().default(null),
  domain: pydanticString().nullable().default(null),
  // Field(default=8, ge=1, le=50) — the bounds are inclusive on both ends.
  max_entities: pydanticInt({ ge: 1, le: 50 }).default(8),
  include_relationships: pydanticBoolean().default(true),
  // Declared LAST, so the order in which a multi-field 422 reports its entries is
  // unchanged for every field the oracle already had. Its default is the WIDE graph:
  // an edge the ontology refused is returned like any other unless a caller narrows.
  accepted_only: pydanticBoolean().default(false),
});

/** `Literal["HIGH", "MEDIUM", "LOW"]`. */
export const CONFIDENCE_LEVELS = ["HIGH", "MEDIUM", "LOW"] as const;

/** `Literal["compiled", "live", "hybrid"]`. */
export const SOURCE_TYPES = ["compiled", "live", "hybrid"] as const;

/** Response from `POST /aks/v1/context`. */
export const AKSContextResponse = z.object({
  query: pydanticString(),
  entities: z.array(AKSEntity),
  relationships: z.array(AKSRelationship),
  traversal_path: z.array(pydanticString()),
  reasoning: pydanticString(),
  confidence: z.literal(CONFIDENCE_LEVELS),
  source_type: z.literal(SOURCE_TYPES).default("compiled"),
});

/**
 * One step in a traversal result.
 *
 * A step IS an edge, so it carries the same ontology block a relationship does: the
 * walk crosses refused edges by default, and a step that does not say which class it
 * crossed hides exactly the thing a reader needs. Declared last, as on the two models
 * above, so no existing key moves.
 */
export const AKSTraverseStep = z.object({
  from_entity: pydanticString(),
  relationship: pydanticString(),
  to_entity: pydanticString(),
  depth: pydanticInt(),
  confidence: pydanticFloat(),
  ontology_classification: AKSClassification.default(() => ACCEPTED_CLASSIFICATION),
});

/** Response from `GET /aks/v1/traverse`. */
export const AKSTraverseResponse = z.object({
  start: pydanticString(),
  max_depth: pydanticInt(),
  steps: z.array(AKSTraverseStep),
  entity_count: pydanticInt(),
});

/**
 * `AKSDocument` as it appears in a Bundle export.
 *
 * Note this is *not* `DocumentResponse`: it has no `content_type`, no
 * `stack_id`, and a nullable `original_length`, and it mirrors
 * `AKSDocumentSummary` in the Python file rather than the `documents` table.
 */
export const AKSDocumentSummary = z.object({
  id: pydanticUuid(),
  filename: pydanticString(),
  ingested_at: Timestamp,
  source_hash: pydanticString(),
  truncated: pydanticBoolean(),
  original_length: pydanticInt().nullable().default(null),
  audit: pydanticDict().nullable().default(null),
});

/** The full AKS Bundle export shape. */
export const AKSBundle = z.object({
  aks_version: pydanticString().default("0.2.0"),
  domain: pydanticString(),
  stack_id: pydanticUuid(),
  stack_name: pydanticString(),
  compiled_at: Timestamp,
  scope: pydanticString(),
  entity_count: pydanticInt(),
  relationship_count: pydanticInt(),
  document_count: pydanticInt().default(0),
  compilation_strategy: pydanticString().nullable().default(null),
  documents: z.array(AKSDocumentSummary).default(() => []),
  entities: z.array(AKSEntity).default(() => []),
  relationships: z.array(AKSRelationship).default(() => []),
});

// ============================================================
// Entity page models (Group 5)
// ============================================================

/** A single generated entity page. */
export const AKSEntityPage = z.object({
  entity_name: pydanticString(),
  markdown: pydanticString(),
  generated_at: Timestamp,
  source_entity_id: pydanticUuid(),
  graph_version: pydanticString(),
  source_type: pydanticString().default("compiled"),
  cached: pydanticBoolean().nullable().default(null),
});

// ============================================================
// Backfeed models (Group 6)
// ============================================================

/** `Literal["run", "direct"]` — `BackfeedFlagRequest.origin`. */
export const BACKFEED_ORIGINS = ["run", "direct"] as const;

/** `Literal["manual", "auto", "api"]` — `BackfeedFlagRequest.trigger_type`. */
export const BACKFEED_TRIGGER_TYPES = ["manual", "auto", "api"] as const;

/** A proposed entity inside a backfeed item. */
export const BackfeedEntityProposal = z.object({
  name: pydanticString(),
  type: pydanticString(),
  description: pydanticString().nullable().default(null),
  // Field(default=0.7, ge=0.0, le=1.0) — a probability, so the bounds are real.
  confidence: pydanticFloat({ ge: 0, le: 1 }).default(0.7),
  properties: JsonDictDefault,
});

/**
 * A proposed relationship inside a backfeed item.
 *
 * The keys are `from_entity` / `to_entity`, **not** the `from` / `to` used by
 * the `backfeed_queue.proposal` JSONB comment in `schema.ts`. The API model is
 * the contract here.
 */
export const BackfeedRelationshipProposal = z.object({
  from_entity: pydanticString(),
  to_entity: pydanticString(),
  type: pydanticString(),
  description: pydanticString().nullable().default(null),
  confidence: pydanticFloat({ ge: 0, le: 1 }).default(0.7),
});

/** The structured payload of a backfeed item. */
export const BackfeedProposal = z.object({
  entities: z.array(BackfeedEntityProposal).default(() => []),
  relationships: z.array(BackfeedRelationshipProposal).default(() => []),
});

/** Request body for `POST /aks/v1/backfeed/flag`. */
export const BackfeedFlagRequest = z.object({
  // The renamed Stack field — see `legacyStackFieldFailure` above.
  stackId: pydanticUuid().nullable().default(null),
  domain: pydanticString().nullable().default(null),
  origin: z.literal(BACKFEED_ORIGINS).default("direct"),
  trigger_type: z.literal(BACKFEED_TRIGGER_TYPES).default("manual"),
  // Required: no default, so a missing `proposal` is a `missing` 422 entry.
  proposal: BackfeedProposal,
  note: pydanticString().nullable().default(null),
  metadata: JsonDictDefault,
});

/**
 * A backfeed queue item as returned by the API.
 *
 * `note`, `reviewed_at`, `reviewed_by` and `review_note` are `Optional[...]` with
 * no default, so they are required-nullable: the response always contains the
 * key, `null` when the item has not been reviewed.
 */
export const BackfeedItemResponse = z.object({
  id: pydanticUuid(),
  stack_id: pydanticUuid(),
  origin: pydanticString(),
  trigger_type: pydanticString(),
  proposal: BackfeedProposal,
  note: pydanticString().nullable(),
  metadata: pydanticDict(),
  status: pydanticString(),
  reviewed_at: Timestamp.nullable(),
  reviewed_by: pydanticString().nullable(),
  review_note: pydanticString().nullable(),
  created_at: Timestamp,
});

/** Request body for `POST /aks/v1/backfeed/approve`. */
export const BackfeedApprovalRequest = z.object({
  item_id: pydanticUuid(),
  reviewed_by: pydanticString().nullable().default(null),
  review_note: pydanticString().nullable().default(null),
});

/** Result of approving a backfeed item. */
export const BackfeedApprovalResult = z.object({
  item_id: pydanticUuid(),
  entities_absorbed: pydanticInt(),
  relationships_absorbed: pydanticInt(),
  /** Always `"approved"` on success. */
  status: pydanticString(),
});

/** Request body for `POST /aks/v1/backfeed/reject`. */
export const BackfeedRejectionRequest = z.object({
  item_id: pydanticUuid(),
  reviewed_by: pydanticString().nullable().default(null),
  review_note: pydanticString().nullable().default(null),
});

// ---------------------------------------------------------------------------
// Inferred types
// ---------------------------------------------------------------------------

/**
 * Structural types for each schema, derived with `z.infer` so they cannot drift
 * from the schemas above. Exported under a `Dto` suffix because the schema
 * constants already occupy the Pydantic class names.
 */
export type StackCreateDto = z.infer<typeof StackCreate>;
export type StackUpdateDto = z.infer<typeof StackUpdate>;
export type StackResponseDto = z.infer<typeof StackResponse>;
export type DocumentResponseDto = z.infer<typeof DocumentResponse>;
export type ReplaceAssessmentDto = z.infer<typeof ReplaceAssessment>;
export type DocumentReplaceResponseDto = z.infer<typeof DocumentReplaceResponse>;
export type AKSSourceDto = z.infer<typeof AKSSource>;
export type AKSClassificationDto = z.infer<typeof AKSClassification>;
export type AKSEntityDto = z.infer<typeof AKSEntity>;
export type AKSRelationshipDto = z.infer<typeof AKSRelationship>;
export type AKSContextRequestDto = z.infer<typeof AKSContextRequest>;
export type AKSContextResponseDto = z.infer<typeof AKSContextResponse>;
export type AKSTraverseStepDto = z.infer<typeof AKSTraverseStep>;
export type AKSTraverseResponseDto = z.infer<typeof AKSTraverseResponse>;
export type AKSDocumentSummaryDto = z.infer<typeof AKSDocumentSummary>;
export type AKSBundleDto = z.infer<typeof AKSBundle>;
export type AKSEntityPageDto = z.infer<typeof AKSEntityPage>;
export type BackfeedEntityProposalDto = z.infer<typeof BackfeedEntityProposal>;
export type BackfeedRelationshipProposalDto = z.infer<typeof BackfeedRelationshipProposal>;
export type BackfeedProposalDto = z.infer<typeof BackfeedProposal>;
export type BackfeedFlagRequestDto = z.infer<typeof BackfeedFlagRequest>;
export type BackfeedItemResponseDto = z.infer<typeof BackfeedItemResponse>;
export type BackfeedApprovalRequestDto = z.infer<typeof BackfeedApprovalRequest>;
export type BackfeedApprovalResultDto = z.infer<typeof BackfeedApprovalResult>;
export type BackfeedRejectionRequestDto = z.infer<typeof BackfeedRejectionRequest>;
