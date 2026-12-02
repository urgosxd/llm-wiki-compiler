# The shape route to a deterministic HIGH

The SHACL/shape rule that would make a HIGH reachable **already ships, already declares HIGH, and is
already refused at the ingest gate**. What our corpus lanes lack is a declared ontology, not a code
path. This note records that finding and the fixture-only slice that follows from it.

## Specs

**S1 — the authorization, verbatim.** *"The human authorized: verify the shape/SHACL route before
spending the ~830 lines of claim-polarity, and follow the recommendation."*

**S2 — the premise is refuted; there is ONE rule and ONE tier.** `kg.relationship-required-missing` is
declared once, at `core/rdf/rules.ts:185` (id), `:195` (severity `error`), `:198` (tier
`deterministic`) and `:209` (`KG_RELATIONSHIP_REQUIRED_MISSING_THREAT: Threat = "HIGH"`). The rule
catalogue agrees with it and never contradicts it: `core/lint/rule-catalog.ts:172` maps the id to that
constant inside `RULE_THREATS`, and the catalogue's own prose lists it **under HIGH**
(`rule-catalog.ts:147-148`: *"the Stack's own declaration states a mandatory count and the graph does
not meet it, so a human ruling on the document being ingested is meaningful"*). There is **no
`MEDIUM` statement about this rule anywhere in the tree** (grep over `docs/` and `odd/`: no match), so
"one rule wearing two tiers" is not what the code says. Tiers are not derived from severity here —
`threatForSeverity` was deleted for exactly that reason (`rule-catalog.ts:18-23`).

**S3 — it is in the detectors, and the list is a list of DETECTORS.** `LINT_DETECTORS`
(`core/lint/lint-stack.ts:153-159`) names five *functions*, not rule ids; the fourth is
`detectRelationshipConsistency`, and that function **is** this rule's producer:
`core/lint/relationship-consistency.ts:110-116` calls `validateRelationshipsWithShapes(tx, stackId)`
and returns `outcome.findings`. `lint-stack.ts:108` states it in prose: *"THE PRODUCER is
`kg.relationship-required-missing` (`../rdf/rules.ts`, emitted by the shapes adapter)"*. A rule id
absent from that array is expected: one detector emits several ids by design
(`lint-stack.ts:166-171`, "Entries and rule ids are different numbers").

**S4 — it is reachable, and the reach is proven.** Path: `validateRelationshipsWithShapes`
(`core/rdf/validate.ts:500`) → `validateWithShapes` (`:469`) → shapes generated from the declaration
(`core/rdf/shapes.ts:332`, `requirementCountShapeIri` at `:163`) → a `sh:minCount`/`sh:maxCount` result
becomes a finding at `validate.ts:329`. Existing proofs: `routes/ingest/compile-required-relationship-
refusal.test.ts` (the compile route's tokenless `409`), `test/dimensions/kg-requirement-ingest-hold.test.ts`
(driven in `odd/tasks/ontology-cardinality-requirements.md` L15: `IngestBlockedByThreat`,
`verdict.decision: "review"`, cause `kg.relationship-required-missing` at `threat: "HIGH"`, both
dimensions rolled back, 0 entity rows afterwards), and the MCP bindings
(`mcp/accept-finding.ts:272`, `mcp/rule-axis-binding.ts:183`). It is not dead code with a declared tier.

**S5 — what it validates, and against what.** The declaration key is `requirements`
(`core/ontology.ts:124`, read at `:480`), shape `RelationshipRequirement { entityType,
relationshipType, minCount, maxCount? }` (`core/ontology-requirements.ts:54-60`), compiled into SHACL
min/max-count shapes on the entity's focus node. **`kg.relationship-required-missing` reads exactly
that declaration and nothing else** — same input, same rule, one definition. When the declaration
carries no `requirements`, the shapes graph is empty, the engine conforms, and the detector returns
`[]` (`relationship-consistency.ts:104-108`) — which is precisely the state both corpus lanes are in
today (`stacks.ontology` NULL; measured in the previous recon).

**S6 — the route needs no production code.** Everything S2–S5 names already ships. The slice below is
fixtures and docs only; if a task in `## Tasks` starts touching `core/`, `routes/` or `db/`, the route
has been mis-scoped and must be re-read.

**S7 — the polarity spec is the LATER step.** `odd/tasks/kg-claim-polarity.md` stays as written and is
not the first step: it is the answer to a different question (can the engine judge a *negation*), and
it keeps its place behind this one.

**S8 — a HIGH that refuses is not a success record.** A declared requirement the graph misses makes the
compile REFUSE, so the vendor lanes' positive assertions (`ingest=succeeded`,
`compile.dimensions.kg.state.status === "succeeded"`) cannot hold on the same case. The acceptance case
is a separate, negative case asserting the refusal; the existing success case stays as it is.

**S9 — the MAXIMUM is a second deterministic HIGH, and it is a second RULE.** The human's slice (b),
verbatim: *"`MaxCountConstraintComponent` → a new builder whose sentence names the excess and the
declared maximum, built from `requirement.maxCount` and `observed`; `MinCountConstraintComponent` →
the existing builder; every non-count kind untouched. The sentence must say what the graph DID
(asserted too many), never what to do about it."* And on the tier: *"`KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_THREAT:
Threat = "HIGH"` and its `RULE_THREATS` row mapping the id to it. **No other row in `RULE_THREATS`
may change**"* — the band is justified by the SAME test the minimum's is, a remedy that needs a human
ruling on the document being ingested, because an entity asserting an edge its own Stack forbids is
an assertion the declaration denied. Read with S5: the declaration is still ONE `requirements` entry,
so **two counts are two facts and therefore two rules** — an absence and an excess are never the same
sentence. `kgDispatchedRuleEntries()` does NOT move (S3: entries count DETECTORS, and the ids this
detector mints went from one to two); the censuses are what carry a new id.

**S10 — the id goes in before the tier, and the compile error is the evidence.** Verbatim: *"Add the
id first … Then run `pnpm run typecheck:kg` and **quote the exhaustive-`Record` error verbatim** —
that error is the guarantee that no deterministic rule can exist untiered, and it must be captured
BEFORE the tier row exists."* The order is the proof, so the transcript is part of the deliverable.

## Tasks

**Total ≈ 120 authored lines: code 0, test ≈ 75, docs ≈ 45.** Each task is under the ~150 split rule;
the whole slice is fixture-and-prose, so it can be taken in one sitting. Slicing point if the human
wants one: T1 alone produces the first deterministic HIGH.

| ID | S# | Task | Route | Code | Test | Doc |
| --- | --- | --- | --- | --- | --- | --- |
| T1 | S2, S4, S5 | Seeded lane: declare `requirements` in the Stack the fixture builds (`testing/kg-axis-suite.ts:385`'s `fixture.ontology`), with a case whose graph misses it, asserting the HIGH finding and `threat: "HIGH"` — deterministic, no vendor | worker | 0 | 35 | — |
| T2 | S4, S8 | Ingest lane: declare a requirement the corpus graph misses, and place it in a case that asserts the REFUSAL (not `succeeded`), keeping the current success case unchanged | worker | 0 | 40 | — |
| T3 | S2 | Docs: `docs/vendor-ingest-e2e.md` gains "the deterministic HIGH is a declaration away"; `odd/tasks/kg-claim-polarity.md` gains one line pointing here as the step taken first | worker | 0 | — | 45 |
| T4 | S1 | Acceptance, run by the human: the seeded case (free) and, if wanted, the ingest refusal case (one billed pass) | human | — | — | — |
| T5 | S9, S10 | Slice (b): `kg.relationship-max-count-exceeded` — the id, its tier, the adapter split by constraint component, the censuses, and the prose that says two counts are two rules | worker | ≈ 165 | ≈ 90 | ≈ 40 |

## Open decisions

**O1 — is the remedy of a missing required relationship inside the document, or outside it?** The
session's ruling: HIGH = *a finding whose remedy requires a human ruling BEFORE an ingest may
proceed*, and `kg.ontology-acyclicity-undeclared` is MEDIUM because its remedy is not in the ingested
document. Apply it here and both answers are defensible:

- **A — remedy is IN the document (⇒ HIGH stands).** The document failed to assert an edge its own
  Stack declared mandatory, so a human can add the edge and continue. Same shape as a missing
  quotation: the fix is a change to what is being ingested. Implies `minCount` violations are grave and
  the refusal is the correct door.
- **B — remedy is OUTSIDE the document (⇒ HIGH becomes MEDIUM).** If the graph cannot ever meet the
  requirement — a declaration written for a corpus this document is not part of — the fix is a change
  to `stacks.ontology`, exactly the `kg.ontology-acyclicity-undeclared` case. Implies a
  `requirements` violation is a statement about the DECLARATION, and refusing an ingest over it
  punishes the wrong artifact.

This document does not decide it. It is registered because the route's whole value depends on which
answer the human gives: under B the deterministic HIGH we would be wiring is the wrong tier, and the
polarity route becomes primary again.

**O2 — what does the acceptance case assert?** A: the finding's tier alone (`threat: "HIGH"`), at the
lint level, with no refusal. B: the refusal itself (`IngestBlockedByThreat`, both dimensions rolled
back, 0 rows), which is what `kg-requirement-ingest-hold.test.ts` already does. B is stronger and
already proven there, so this slice may only need A plus a pointer.

**O3 — which requirement to declare?** A: `{ entityType: <the corpus subject's class>,
relationshipType: "REQUIERE", minCount: 3 }` — the corpus already carries 2, so the violation is
guaranteed by arithmetic, not by the model. B: a requirement on a class the graph never populates
(`minCount: 1`) — equally guaranteed, but it also proves the class vocabulary is reached. A is the
cheaper demonstration and the one this slice assumes.

## Correction to the earlier claim (L5)

The claim that "the deterministic HIGH is not wired" was **wrong** and is corrected here and in
`docs/vendor-ingest-e2e.md`. It is wired through `detectRelationshipConsistency` (fourth of five
`LINT_DETECTORS`), its tier is `HIGH` as its rule declares it (`core/rdf/rules.ts:209`,
`core/lint/rule-catalog.ts:172`), and the gap was always the DECLARATION: a Stack with no
`stacks.ontology` has an empty shapes graph and the detector answers `[]` by design.

**What the two lanes now declare.** The ingest lane's violated arm: entity types `servicio`,
`componente`; relationship type `REQUIERE`; requirement `{servicio, REQUIERE, minCount: 3}` against a
document that states two. Its control arm: the same shape with `minCount: 1`, met. The seeded
judgement lane: entity types `servicio`, `componente`, `insumo`; the same relationship type; and
`{servicio, REQUIERE, minCount: 2}`, met by its two accepted edges — because that lane must measure the
ENGINE, and a violated shape there would answer a different question.

## Log

**L1 — the request, verbatim.** *"READ-ONLY RECON + FINE SPEC: the SHACL/shape route to a deterministic
HIGH. … The human authorized: verify the shape/SHACL route before spending the ~830 lines of
claim-polarity, and follow the recommendation."*

**L2 — the premise this recon was handed, and what the tree says instead.** The brief stated that
`KG_RELATIONSHIP_REQUIRED_MISSING_THREAT = "HIGH"` (`rdf/rules.ts:209`) names a rule *not* in
`LINT_DETECTORS`, while `core/lint/rule-catalog.ts` carries the same id at **MEDIUM**. Measured: the
detector list holds FUNCTIONS and the producer is one of them (`relationship-consistency.ts:110-116`,
listed at `lint-stack.ts:157`); the catalogue carries the id at HIGH in both prose and map
(`rule-catalog.ts:147-148`, `:172`); and no MEDIUM statement about this rule exists in `docs/` or
`odd/`. So there is no two-tier defect to report, and no dead rule to revive — the wiring question
below dissolves rather than being answered.

**L3 — the wiring enumeration, answered as "nothing to add".** (a) `kgDispatchedRuleEntries()`
(`wiki/src/dimensions/kg/index.ts`) derives from `LINT_DETECTORS.length` and would move 5 → 6 only if a
detector were ADDED, which this slice does not do; its assertions live in
`packages/api/src/host/ingest-kg-compile-corpus.test.ts`, `test/services/ingest-job-lint-runs.test.ts`,
`test/vendor/ingest-corpus.vendor-e2e.ts`. (b) The id is already in `DETERMINISTIC_RULE_IDS`
(`rule-catalog.ts:116-125`) and `RULE_THREATS` is total over it, so no compile error is pending. (c) The
untiered invariant (`untieredCount === 0`) is satisfied by that map row. (d) Goldens — the only
`kg.*`-carrying snapshot is `test/parity/__golden__/sdk.lint.json` — do not move, because no rule id or
tier changes. (e) Suites that mention the rule and would only be READ, not changed: 10 files, 14
mentions (`compile-required-relationship-refusal.test.ts` 2, `required-relationship-stack.test.ts` 1,
`rdf/required-relationship.test.ts` 1, `lint-verdict-holdable.test.ts` 2, `commit-findings.test.ts` 1,
`structural-refusal-message.test.ts` 2, `lint-threat-axis.test.ts` 2, `flow-surface-parity.test.ts` 1,
`ingest-job-kg-compile-failed.test.ts` 1, `kg-compile-phase.test.ts` 2). (f) Blocked-ingest semantics
do not change: the rule already reaches `refusalForFindings` (`routes/ingest/verdict-gate.ts:429`) and
`lintVerdict`, and it blocks at the COMPILE gate — the accept-or-reject door the human authorised — on
`BLOCKING_DIMENSIONS = ["kg"]` (`packages/wiki/src/dimensions/blocking-eligibility.ts:40`).

**L5 — the implementation of T1/T2 (this dispatch).** The claim corrected above was made in L2 and is
wrong; the fixture slice landed instead of new code, exactly as S6 required (code 0).

**L6 — slice (b), the maximum as its own HIGH, dispatched.** The human's brief, quoted in the parts
this document records: *"**Split `cardinalityFinding`**: `MaxCountConstraintComponent` → a new builder
whose sentence names the **excess and the declared maximum**, built from `requirement.maxCount` and
`observed`; `MinCountConstraintComponent` → the existing builder; every non-count kind untouched. The
sentence must say what the graph DID (asserted too many), never what to do about it."* Measured before
the change: the RED (`core/lint/shape-high-tier.test.ts`, uncommitted, 4 cases) reported
`kg.relationship-required-missing` over a graph that EXCEEDED a declared maximum — the WRONG RULE, not
silence — which the earlier slices could not see because a minted `sh:maxCount` shape was attributed by
`cardinalityFinding`'s single `return`. The sentence that adapter produced was already about an excess,
and that is the defect in one line: the sentence could be right while the RULE was wrong, because
`requirementSentence` re-derived the bound from `observed < minCount` instead of reading which
constraint the engine had tested. After the change the kind comes from the constraint COMPONENT, the
two rules are separate, and the minimum's sentence no longer carries an excess branch to be wrong
about.

**L4 — what this changes about the polarity work.** Nothing in its specs; only its ORDER. If O1 answers
A, the deterministic HIGH is a fixture declaration away and the polarity feature answers a strictly
narrower question (can the engine judge a negation) at ~830 lines. If O1 answers B, the polarity work
is the only remaining route to HIGH and returns to first place.
