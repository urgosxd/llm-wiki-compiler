/**
 * @file packages/llmwiki-kg/ts/src/core-index.ts
 * @description Library entry point for the AKS knowledge-graph core (first-party code
 * of this project).
 *
 * The upstream `index.ts` in this package is the standalone HTTP server's
 * startup module: it reads `process.env`, binds a port, and validates provider
 * credentials at import time. Importing THAT from the compiler would boot a
 * server as a side effect of a type import.
 *
 * This barrel exposes only the pure knowledge-graph surface the compiler's
 * `kg` dimension needs — chunking, embedding, extraction, and consolidation —
 * so the compiler can consume the KG in process without starting a server.
 *
 * Every export here is re-exported from the sibling `core/` modules inside THIS
 * package. The barrel exists to draw the consumption boundary between that core
 * and the compiler.
 */

export {
  splitText,
  composeSectionChunks,
  chunkAndEmbed,
  extractGraphFromChunks,
  DEFAULT_CHUNK_SIZE,
  DEFAULT_CHUNK_OVERLAP,
} from "./core/extraction.js";

export type {
  ChunkResult,
  ExtractedEntity,
  ExtractedRelationship,
  ExtractionResult,
  Triplet,
} from "./core/extraction.js";

// Declared ontology and its enforcement (contract core-index.ts@2).
//
// The values matter as much as the types: an ingest path handed a stored JSON
// declaration has to *call* `validateOntology` to turn it into an `Ontology`,
// and a hierarchy-aware read has to call `isEntityTypeAllowed`. Re-exporting
// only the interfaces would compile and do nothing.
export {
  validateOntology,
  isEntityTypeAllowed,
  ancestorsOf,
  parseTripletsWithOntology,
  OntologyError,
} from "./core/ontology.js";

export type {
  Ontology,
  RejectedTriplet,
  OntologyParseResult,
  SubtypeEdge,
  RejectionReason,
} from "./core/ontology.js";

// The stored-column round trip (contract core-index.ts@3).
//
// A consumer that holds the raw `stacks.ontology` value has to turn it into an
// `Ontology`, and the null-versus-absent rule that decides whether enforcement
// applies at all lives in that function, not in the consumer. `toStoredOntology`
// is what strips the derived index before anything is persisted.
export { readStackOntology, toStoredOntology } from "./core/stack_ontology.js";
export type { StoredOntology } from "./core/stack_ontology.js";

// The reader that hands `readStackOntology` the value it parses.
//
// Exported through this barrel because the compiler's `kg` dimension is the one
// consumer that fetches the column: it owns the query, and forcing that consumer
// to name a storage-shaped subpath would put an implementation detail on the
// package's public face for a symbol the face already describes.
export { loadStoredOntology } from "./ontology-store.js";

// The ontology an unconfigured Stack is enforced against (contract
// core-index.ts@2).
//
// Exported because the policy is now part of the contract a consumer can depend
// on: a caller that wants to know what an undeclared Stack permits reads this
// instead of inferring it from a rejection report. `readStackOntology` answers
// "what did the caller declare"; this answers "what is enforced when they
// declared nothing", and the two answers are deliberately different.
export {
  defaultOntology,
  withDefaultVocabulary,
  DEFAULT_ENTITY_TYPES,
  DEFAULT_RELATIONSHIP_TYPES,
} from "./core/default_ontology.js";

export {
  consolidateEntityRows,
  consolidateRelationshipRows,
  registerDocumentRow,
  forgetDocumentRows,
} from "./core/document-consolidation.js";
export type { DocumentRegistration } from "./core/document-consolidation.js";

export { createClient, createDatabase, createTransactionRunner } from "./db.js";
export type { Database, TransactionRunner } from "./db.js";
export { config as kgConfig, ConfigValidationError } from "./config.js";
export type { Config as KgConfig } from "./config.js";

// The graph's ONE connection-string resolution, and the variables that name it.
//
// Republished LEAF-WARD, from `database-url.js` — a module that imports nothing — so
// no cycle can be introduced by it. Exported through this barrel rather than left on
// the `config` subpath alone because of what a boundary gate counts: the wiki side
// reaches KG through this package specifier, and a file that also imported
// `@repo/kg/config` would hold TWO restricted specifiers instead of the one its
// allowance names. One publication point keeps that at one import per file without
// anyone having to remember the rule.
export {
  configuredDatabaseUrl,
  DATABASE_URL_ENV_VARS,
  DEFAULT_DATABASE_URL,
  resolveDatabaseUrl,
} from "./database-url.js";

// The graph's own API-key middleware, and the refusal detail it answers with.
//
// Exported through this barrel so the ONE `/mcp` endpoint can carry the graph's
// policy instead of a second copy of it: one endpoint cannot carry two policies,
// and the only honest way to say "the graph's" is to run the graph's middleware.
// Pure re-export — `auth.js` reads no config, opens no pool and fetches nothing at
// import time, so this line adds no side effect to a consumer's boot.
export { createRequireApiKey, INVALID_API_KEY_DETAIL } from "./auth.js";

// The wiki-to-KG credential bridge and its fail-closed check (shared-credential
// feature).
//
// Exported through this barrel because the compiler's `kg` dimension is the one
// consumer that has to REFUSE a configuration before it calls a provider, and
// `ConfigValidationError` is the error type it raises: re-exporting the message
// without the check would make every consumer re-derive the precedence rules.
export {
  findEmbeddingCredentialProblem,
  findEmbeddingModelProblem,
  KG_BACKEND_VARIABLES,
  KG_BRIDGED_VARIABLES,
} from "./wiki-credential-fallback.js";
export type { EmbeddingCredentialConfig } from "./wiki-credential-fallback.js";

// The embedding backend a HOST resolved, injected per call (shared-credential
// feature).
//
// Exported because the compiler is the consumer that resolves a provider the kg
// dimension must reuse: it decides when the descriptor is allowed to drive the
// run (`prepareEmbeddingBackend`), reports the reason when it cannot, and
// installs it around the one call that embeds (`withEmbeddingBackend`).
export {
  configuresOwnEmbeddingBackend,
  prepareEmbeddingBackend,
  withEmbeddingBackend,
} from "./embedding-backend.js";
export type {
  EmbeddingBackendDescriptor,
  EmbeddingBackendRun,
} from "./embedding-backend.js";

// The CHAT backend a HOST resolved, injected per call (shared-credential
// feature, extraction side).
//
// A separate surface from the embedding one on purpose: the two are different
// services in a real deployment, so a consumer installs each around its own
// call and neither can supply the other's request.
export {
  configuresOwnChatBackend,
  findExtractionCredentialProblem,
  KG_CHAT_BACKEND_VARIABLES,
  prepareChatBackend,
  withChatBackend,
} from "./chat-backend.js";
export type {
  ChatBackendDescriptor,
  ChatBackendRun,
  ExtractionCredentialConfig,
} from "./chat-backend.js";

export {
  parseTypeFilter,
  readEntities,
  readEntityByName,
  traverseGraph,
} from "./core/graph_read.js";
export type {
  GraphReadResult,
  ListEntitiesQuery,
  TraverseAnswer,
  TraverseQuery,
} from "./core/graph_read.js";

export { retrieveRelevantChunks, toVectorLiteral } from "./core/retrieval.js";
export type { RetrievedChunk } from "./core/retrieval.js";

export { embedQuery } from "./core/extraction.js";
export type { AKSEntityDto, AKSRelationshipDto } from "./dto.js";

// The open-classification surface (T1-T10b).
//
// One block, because these modules are one API: the versioned catalog the
// classifier is asked against, the open candidate model, the classification stage,
// the evidence and identity stages it consumes, the JEV adapter it calls, and the
// extraction contract that admits a candidate outside the catalog. They are
// re-exported together so a consumer of this barrel and the ingest pipeline
// describe the same surface, instead of the pipeline reaching for modules the
// barrel never mentions.
export { defaultTypeCatalog } from "./core/catalog/default_catalog.js";
export { parseTypeCatalog } from "./core/catalog/parse.js";
export {
  hasEntityType,
  hasRelationType,
  relationConstraintsFor,
  resolveEntityType,
  resolveRelationType,
} from "./core/catalog/lookup.js";
export { normalizeCatalogName } from "./core/catalog/names.js";
export { UNCLASSIFIED_ENTITY_TYPE } from "./core/catalog/types.js";
export type {
  EntityTypeDef,
  RelationConstraint,
  RelationTypeDef,
  TypeAlias,
  TypeCatalog,
} from "./core/catalog/types.js";

export { admitOpenTriplets, OpenAdmissionError } from "./core/open-admission.js";
export type { CatalogMismatch, OpenAdmissionResult, OpenRejection } from "./core/open-admission.js";
export { capTripletsPerChunk, DEFAULT_MAX_TRIPLETS_PER_CHUNK } from "./core/graph-prompt.js";
export type { TripletTruncation } from "./core/graph-prompt.js";
export type { ExtractionContract, ExtractionOptions, ExtractionOutcome } from "./core/graph-extraction.js";

// What the `strict` admission contract removes, published so NO caller re-implements it.
//
// Exported through this barrel because the compiler's `kg` dimension is the second consumer
// of the same rule: the graph's own ingest route applies it over its extraction
// (`routes/ingest/compile-chunks.ts`) and the dimension applies it over
// `extractGraphFromChunks`' answer, and two copies of "what strict drops" would let one path
// keep a row the other refused. The barrel is the door the dimension can name without
// putting a storage-shaped subpath on the package's public face.
export { admittedExtraction } from "./routes/ingest/compile-chunks.js";

export { buildCandidateSpans, candidateEvidence } from "./routes/ingest/candidates.js";
export type { CandidateSpan } from "./routes/ingest/candidates.js";

// The gate's ONE decision, for the caller that judges a graph on the transaction it just wrote.
//
// The compiler's `kg` dimension is that caller, and it must not fold a verdict itself: the
// confinement pin (`core/lint/lint-verdict.test.ts`) names every ingest-path file allowed to spell
// the verdict vocabulary, and a second folder of it is the violation that pin exists to catch.
// Publishing the fold here keeps `lintVerdict` and the blocking class inside `verdict-gate.ts` while
// the dimension keeps only the refusal it throws.
export { refusalForFindings } from "./routes/ingest/verdict-gate.js";
export { classifyCandidates } from "./core/classify/index.js";
export type {
  CandidateEvidence,
  CandidateDecision,
  ClassificationBatch,
  ClassificationState,
  ClassifyCandidatesInput,
  CompatibilityState,
  EntityClassificationDecision,
  RelationClassificationDecision,
  SupportState,
} from "./core/classify/index.js";

export { locateQuote, locateQuoteInChunks } from "./core/evidence/locate.js";
export { assessQuote, withSupport } from "./core/evidence/assessment.js";
export { evidenceProvenance } from "./core/evidence/provenance.js";
export type { EvidenceAssessment, EvidenceProvenance } from "./core/evidence/index.js";

export { deriveIdentityKey, isDisambiguatedIdentityKey } from "./core/identity/key.js";
export { deriveBlockEntityName } from "./core/identity/block-entity-name.js";
export { blockEntityType } from "./core/identity/block-entity-type.js";
export { createBlockEntities } from "./core/block-entities.js";
export type { BlockEntityWrite, FencedBlockDescriptor } from "./core/block-entities.js";
export { resolveIdentities } from "./core/identity/resolve.js";
export type { IdentityResolution, KnownIdentity } from "./core/identity/types.js";

export { createJevHttpClient, createJevHttpClientFromEnv } from "./core/jev/client.js";
export { DEFAULT_JEV_MODEL, jevConfig, parseJevConfig } from "./core/jev/config.js";
export { interpretClassification } from "./core/jev/interpret.js";
export type { JevConfig, JevDecisionClient, JevThresholds } from "./core/jev/index.js";

// The contradiction registry: what a claim pair was DIAGNOSED as, what a human decided, and
// what a pair was already asked — the whole public face of the Semantic Contradiction Engine.
//
// Exported through this barrel because the compiler's `kg` dimension is the caller: it holds the
// pairs, it is the one that can report a finding, and the registry has no other door — reaching a
// `core/registry/` module by path would put a storage-shaped subpath on the package's public face
// for symbols this block already names. Nothing here is a side effect at import time: the modules
// behind it take a transaction and call nothing.
//
// What this block deliberately does NOT publish is anything that PRODUCES a pair. Retrieval is
// iteration 3 and belongs to a different unit; pairs come from the caller, and the registry's
// surface is pinned by name in `core/registry/public-surface.test.ts` so a `retrieveCandidatePairs`
// added later fails a test instead of passing review. That absence is stated here on purpose: it is
// the boundary, not an oversight.
export {
  CASE_STATES,
  POLICY_VERSION,
  acceptCase,
  acceptanceStateOf,
  assessPairWithCache,
  blankReasonRefusal,
  cachedAssessmentOf,
  caseIdentityOf,
  contradictionKeyForPair,
  evidenceChangeOf,
  evidenceChangeReason,
  evidenceSetOf,
  invalidateAssessmentsForClaims,
  isCaseState,
  listTransitions,
  openCase,
  pathToState,
  recordAssessment,
  refreshCase,
  transitionCase,
  transitionRefusal,
} from "./core/registry/index.js";

export type {
  AcceptCaseInput,
  AcceptCaseOutcome,
  AcceptanceVerdict,
  AssessPairWithCacheInput,
  AssessPairOutcome,
  AssessmentCacheKey,
  AssessmentCacheMissReason,
  CacheLookupInput,
  CaseAcceptance,
  CaseIdentity,
  CaseState,
  CaseTransition,
  CachedAssessment,
  CachedAssessmentLookup,
  ContradictionCase,
  EvidenceChange,
  EvidenceIdentitySet,
  OpenCaseInput,
  OpenCaseOutcome,
  RecordAssessmentInput,
  RefreshCaseOutcome,
  RegistryRefusal,
  RegistryStack,
  TransitionCaseInput,
  TransitionCaseOutcome,
} from "./core/registry/index.js";

// The finding read the ingest gate runs, published so a CALLER can run it on its OWN
// transaction.
//
// Exported because the compiler's `kg` dimension is the caller: a compile that writes the graph
// inside a transaction has to be linted on THAT transaction, or the lint reads a snapshot that
// predates the rows it is judging — and under READ COMMITTED it cannot see them, so it reports a
// clean Stack over them instead of failing. The gate keeps its own transaction and consumes this
// read; the read carries the acceptance filter and no judgement, which keeps the verdict
// vocabulary in the one module that enforces it. `KgIdentifiedFinding` travels with it because a
// consumer folding those findings needs their type, and reaching `core/lint/` by path would put a
// storage-shaped subpath on the package's public face for a symbol this block already names.
export {
  readFindingsOnTransaction,
  readStackFindings,
} from "./core/lint/findings-on-transaction.js";
export type { FindingReader } from "./core/lint/findings-on-transaction.js";
export type { KgIdentifiedFinding } from "./core/lint/findings.js";

// How many rule entries one Stack lint dispatches, derived in the lint's own module from the detector
// list it walks.
//
// Exported for the same reason the read above is: a CALLER that runs this lint on its own transaction
// is the one that has to report what ran, and the compiler's `kg` dimension is that caller. It records
// the count on the ingest's lint ledger, and a copy on the compiler side would be a second list of the
// detectors -- the kind that keeps answering an old number after somebody adds one. The count is
// derived in `lint-stack.ts` from the array it dispatches, so the only way to change the answer is to
// change what actually runs.
export { KG_LINT_RULES_RUN } from "./core/lint/lint-stack.js";

// The semantic CONTRADICTION assessment, its store, and the change set it judges.
//
// Exported for the same reason the finding read above is: a caller that COMPILES a graph is the one
// that has to assess what it committed, and the compiler's `kg` dimension is now such a caller, on
// top of the graph's own compile route. `assessCommittedContradictions` bills a vendor outside any
// transaction, `persistContradictionFindings` writes its findings to `kg_contradiction_findings` —
// the ONE table `list_contradictions` reads — and `graphChangeFromCompile` is the diff projection the
// assessment takes. A copy of either on the compiler side would be a second definition free to
// disagree with this one about what was judged and where it was stored.
export { assessCommittedContradictions } from "./core/lint/semantic-contradiction.js";
export type {
  CommittedAssessmentDeps,
  ContradictionAssessment,
  ContradictionFindingRecord,
} from "./core/lint/semantic-contradiction.js";
export { contradictionRuntime } from "./core/lint/contradiction-runtime.js";
export type { ContradictionRuntime } from "./core/lint/contradiction-runtime.js";
export { persistContradictionFindings } from "./core/lint/contradiction-store.js";
export type {
  OpenContradictionBlock,
  PersistedContradictionFindings,
} from "./core/lint/contradiction-store.js";
export { contradictionEvidenceFingerprint } from "./core/lint/contradiction-evidence.js";
export { graphChangeFromCompile } from "./core/contradiction/changeset.js";
export type { CompileChangeInput } from "./core/contradiction/changeset.js";
export type { GraphChange } from "./core/contradiction/types.js";

// The post-commit assessment as ONE callable seam, for a caller that compiles the graph through the
// dimensions port instead of the graph's own compile route.
//
// The compiler's `kg` dimension is that caller, and it cannot import this package's internals: the
// topology keeps `wiki <-> kg` closed and the boundary ratchet counts every `@repo/kg` specifier per
// file. Publishing the orchestration here is the same direction `postCommitLint` takes on the wiki
// side — the caller composes a capability and the dimension decides when to invoke it, after its
// transaction committed and with none open across the billed request.
export {
  assessCommittedGraphChange,
  committedAssessmentAfterCommit,
} from "./core/lint/committed-graph-assessment.js";
export type {
  CommittedAssessmentAfterCommit,
  CommittedContradictionFinding,
  CommittedGraphAssessmentReport,
  CommittedGraphAssessmentRequest,
} from "./core/lint/committed-graph-assessment.js";

// The compile-time prose trigger: the compiler's `kg` dimension composes it around the after-commit
// assessment it already hands the coordinator, so the prose pass runs after the graph assessment,
// opens its own short transaction and never fails the committed compile.
export { withProsePass } from "./core/contradiction/prose-pass.js";

// The Stack-id rule both dimensions validate against (spec S1).
//
// Exported through this barrel because the compiler is the other consumer that has
// to apply the SAME rule: a copy on each side drifts, and the drift surfaces as one
// dimension refusing an id the other accepts. The compiler reaches it by importing
// the package name, which it already depends on, so nothing new is wired here.
export { isStackId, stackIdProblem, STACK_ID_PATTERN } from "./stack-id.js";

// The page-link candidates a Stack's stored evidence supports, and the record they are (S1, S2).
//
// Exported because the candidate set is a READ's output rather than a stored row: a consumer that
// wants the proposals for a Stack either takes them from `GET /aks/v1/link-candidates/:stackId` or
// calls this function on its own transaction. Publishing it adds no side effect to a consumer's boot
// — it embeds nothing, calls no provider, and writes nothing, so storing a candidate is a decision no
// consumer inherits from this line.
export { detectLinkCandidates } from "./core/link-candidates/detect.js";
export type { LinkCandidate } from "./core/link-candidates/types.js";

// The Stack AUTHORITY: which Stack a caller named, resolved through the one path (S1, S2, S3).
//
// Exported through this barrel because the adoption sites that must stop re-deciding the question
// live in this package and in the compiler's `kg` dimension, and neither can reach
// `core/stack_resolver.js` by path without putting a storage-shaped subpath on the package's public
// face for a symbol this block already names. The value travels with the entry point because a
// consumer holding the authority needs its type to branch on it; the request type travels with it
// for the same reason. Neither re-export is a side effect at import time: the module behind this
// block takes a transaction and calls nothing until it is called.
//
// What it deliberately does NOT publish is a second way to resolve a Stack. `bindTenant`,
// `bindCallerStack` and `resolveStack` stay off this face: an adoption site that could call the
// resolver directly would keep the duplication the entry point exists to remove.
export { resolveStackAuthority } from "./core/stack-authority.js";
export type { KgStackAuthority, StackAuthorityRequest } from "./core/stack-authority.js";
