# Feature: JEV claim classifier (Semantic Contradiction Engine, iteration 1)

Iteration 1 of the Semantic Contradiction Engine: a pure offline evaluator that classifies a pair of
semantic claims. It builds the evaluator, not the pipeline — no retrieval, no evidence engine, no
registry. Implementation home: `packages/llmwiki-kg/ts/src/core/semantic/`.

## Specs

### S1 — Iteration 1 is the classifier, and nothing else
**Requirement (human, verbatim):**
> JEV evaluates pairs of claims with known context — success criterion: distinguishes
> contradiction, compatibility and temporal change.

**Requirement (manager, verbatim):**
> **No retrieval, no evidence engine, no registry.** Build the evaluator, not the pipeline.

Not in scope: retrieval, evidence ingestion, a case registry, persistence, table writes, network
access beyond the injected JEV client. The evaluator is a pure function of two claims, the
caller-provided evidence set, and the JEV answers.

### S2 — The types, with exactly these names
**Requirement (human, verbatim):**
> ```ts
> type SemanticClassification =
>   | "compatible" | "equivalent" | "direct_contradiction"
>   | "temporal_change" | "context_mismatch" | "partial_conflict"
>   | "insufficient_information";
>
> interface SemanticClaim {
>   id: string; subjectId: string; predicate: string; objectId?: string;
>   statement: string;
>   polarity: "positive" | "negative";
>   modality: "asserted" | "possible" | "required" | "prohibited";
>   context: { domainId: string; environment?: string; version?: string;
>              validFrom?: string; validTo?: string };
>   provenance: { sourceId: string; evidenceSpan?: string };
> }
>
> interface SemanticConflictAssessment {
>   claimAId: string; claimBId: string;
>   classification: SemanticClassification;
>   confidence: number;
>   evidenceIds: string[];
>   explanation?: string;
>   recommendation: "no_action" | "preserve_both" | "investigate"
>                 | "propose_supersession" | "human_review";
> }
> ```

No field may be added to these three declarations.

### S3 — Three independent questions over one structured state
**Requirement (human, verbatim):**
> Three independent questions over one structured state, never one LLM call deciding the flow:
> - **`Choice`** — which classification best describes the semantic relation of the two claims.
> - **`Score`** — how severe the conflict would be if both were accepted as current knowledge.
> - **`Noul`** — whether there is enough contextual evidence to decide without further review.

All three questions travel in ONE `JevDecisionRequest` sharing one `state`. No call's answer may
be required to construct another call's question.

### S4 — Polarity
**Requirement (human, verbatim):**
> **Polarity**: *"AuthService requires Redis in production"* vs *"AuthService does not require
> Redis in production"* → `direct_contradiction`. Same subject, same context, opposite polarity.

### S5 — Modality, the case naive similarity fails
**Requirement (human, verbatim):**
> **Modality**: *"AuthService may use Redis"* vs *"AuthService does not require Redis"* → **NOT a
> contradiction.** `possible` vs `prohibited` are not opposites; optional use is compatible with not
> requiring. This is the case a naive similarity check fails, because the two strings are
> semantically very similar. Pin it.

### S6 — Context
**Requirement (human, verbatim):**
> **Context**: differing `environment`, `version`, or `validFrom/validTo` → `context_mismatch` or
> `temporal_change`, never `direct_contradiction`.

### S7 — Two different objects
**Requirement (human, verbatim):**
> **Two different objects, same subject and predicate** (`uses PostgreSQL` / `uses Redis`) →
> **`compatible`**, unless a source asserts exclusivity. The human's example is explicit about this.

### S8 — A contradiction opens a case; it never mutates
**Requirement (human, verbatim):**
> **`direct_contradiction` at high confidence opens a case. It never deletes or supersedes a row.**
> *"The final decision must not depend on a single JEV output without additional checks."*

### S9 — The model may not invent evidence ids
**Requirement (human, verbatim):**
> **The model may not invent `evidenceIds`.** It selects only from evidence already retrieved and
> validated. Enforce this structurally — an assessment naming an id outside the provided set must be
> rejected, not filtered.

### S10 — Confidence is not correctness
**Requirement (human, verbatim):**
> **Confidence is not correctness.** Do not let a policy treat a probability as a guarantee.

### S11 — One canonical pair key, order-independent, never a second hash
**Requirement (human/manager, verbatim):**
> **The canonical pair hash must be order-independent**: hashing (A,B) and (B,A) must yield the same
> key, pinned by a test. A bundle already exists at `packages/wiki/src/dimensions/...` named `cck:`
> doing exactly this for lint findings — **read it before writing a second one, and reuse or share it
> rather than creating a rival hash.** Two suppression keys that disagree means a resolved
> contradiction re-reports.

Note: the `cck:` bundle's real location is `packages/wiki/src/linter/contradiction-key.ts`; the
`dimensions/...` path in the requirement is stale. See L7.

### S12 — Tests use the scripted double, never the vendor
**Requirement (human/manager, verbatim):**
> Tests run against the **scripted JEV double**, not the real vendor.
> `packages/llmwiki-kg/ts/src/core/jev/vendor-contract.test.ts` is the only real-vendor test; it
> skips loudly without `TYPESAFE_API_KEY`. Do not make the suite depend on the vendor.

### S13 — Environment and gate of record
**Requirement (human/manager, verbatim):**
> Node 24 only: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`. No `--no-verify`, no
> `HUSKY=0`.
> Gate of record: `turbo run test --filter=//`, numeric `$?`, `TESTCONTAINERS_REUSE_ENABLE` unset,
> baseline **1043 files / 7572 tests**, every delta accounted.

## Tasks

| ID | Task | Specs | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Author this feature document | S1–S13 | gentle-ai-worker | recorded in L6 |
| T2 | Types verbatim + canonical order-independent pair ordering, test-first (RED then GREEN) | S2, S11 | gentle-ai-worker | — |
| T3 | One `JevDecisionRequest` carrying the three questions over one state | S3, S12 | gentle-ai-worker | — |
| T4 | Deterministic guards: polarity, modality, context, distinct-object compatibility | S4, S5, S6, S7 | gentle-ai-worker | — |
| T5 | Assessment assembly: evidence-id structural rejection, recommendation policy, confidence kept out of the policy | S8, S9, S10 | gentle-ai-worker | — |
| T6 | Independent verification against every `S#` by an Agent that wrote none of the code | S1–S13 | gentle-ai-verify | — |

## Log

**L1 (human design, as delivered by the manager, verbatim)**

> Project assignment for branch feat/jev-claim-classifier:
>
> LARGE tracked feature, iteration 1 of the Semantic Contradiction Engine. Create
> `odd/tasks/jev-claim-classifier.md` (header, numbered `## Specs`, `## Tasks`, `## Log` whose
> `L1` is the human's design text verbatim). Do not push, do not merge.
>
> ## Scope: iteration 1 only — the classifier
> The human's own implementation plan names four iterations; this is the first: *"JEV evaluates
> pairs of claims with known context — success criterion: distinguishes contradiction, compatibility
> and temporal change."* **No retrieval, no evidence engine, no registry.** Build the evaluator, not
> the pipeline.
>
> ## JEV usage, exactly as specified
> Three independent questions over one structured state, never one LLM call deciding the flow:
> - **`Choice`** — which classification best describes the semantic relation of the two claims.
> - **`Score`** — how severe the conflict would be if both were accepted as current knowledge.
> - **`Noul`** — whether there is enough contextual evidence to decide without further review.
>
> ## Hard constraints
> - **`direct_contradiction` at high confidence opens a case. It never deletes or supersedes a
>   row.** *"The final decision must not depend on a single JEV output without additional checks."*
> - **The model may not invent `evidenceIds`.** It selects only from evidence already retrieved and
>   validated. Enforce this structurally — an assessment naming an id outside the provided set must
>   be rejected, not filtered.
> - **Confidence is not correctness.** Do not let a policy treat a probability as a guarantee.
> - **The canonical pair hash must be order-independent**: hashing (A,B) and (B,A) must yield the
>   same key, pinned by a test. A bundle already exists at `packages/wiki/src/dimensions/...` named
>   `cck:` doing exactly this for lint findings — **read it before writing a second one, and reuse or
>   share it rather than creating a rival hash.** Two suppression keys that disagree means a resolved
>   contradiction re-reports.
> - Tests run against the **scripted JEV double**, not the real vendor.
>   `packages/llmwiki-kg/ts/src/core/jev/vendor-contract.test.ts` is the only real-vendor test; it
>   skips loudly without `TYPESAFE_API_KEY`. Do not make the suite depend on the vendor.
> - Node 24 only: `PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`. No `--no-verify`, no
>   `HUSKY=0`.
> - Gate of record: `turbo run test --filter=//`, numeric `$?`, `TESTCONTAINERS_REUSE_ENABLE` unset,
>   baseline **1043 files / 7572 tests**, every delta accounted.

**L2 (provenance)**

The original human design document was not available to this session. L1 is the Manager's
iteration-1 assignment reproduced verbatim, and every `S#` quotes from it. If the original design
text exists, it should replace L1 and the `S#` quotes re-checked against it.

**L3 (decision) — `Score` has no wire primitive, so severity is an ordered choice band**

Measured: `packages/llmwiki-kg/ts/src/core/jev/types.ts` documents *"The two primitives this adapter
uses are documented and only these are modelled"* — `choice` and `noul`. `JevQuestion` is
`JevChoiceQuestion | JevNoulQuestion`. The only numeric fields anywhere are
`JevChoiceAnswer.probabilities`, `JevChoiceAnswer.confidence` and `JevNoulAnswer.noul`: every one is
a probability or a dispersion measure. There is no graded severity primitive.

Rejected: inventing a `score` wire primitive. The advertised primitive set is the vendor's, the
real-vendor test skips in CI without `TYPESAFE_API_KEY`, and an undocumented payload could never be
verified offline. Extending a vendor contract to satisfy a design word is the high-risk direction.

Chosen: `Score` remains a genuine third, independent question, expressed as a `choice` over ORDERED
severity bands, mapped to a numeric severity inside the classifier. This uses only documented
primitives, and it yields more than a bare number — the answer carries the full band distribution
plus a confidence. No change to `doubles.ts` is needed: a scripted response already expresses all
three questions as three answer keys.

Owner: Manager may overrule; a numeric wire field instead of a band is a vendor-contract change and
a different task.

**L4 (decision) — the classifier lives in `packages/llmwiki-kg/ts/src/core/semantic/`**

Measured with `eslint --print-config` on a real file from each side (not by reading the config):

- wiki side forbids `"(^|/)packages/llmwiki-kg(/|$)"` and `"^@repo/kg(/|$)"`.
- kg side forbids `"^(\.\./){4,}packages/wiki/src(/|$)"` and `"^llmwiki-compiler(/|$)"`.
- `packages/api` is the only zone with `no-restricted-imports: [0]`; no repo-root `src/` exists.

Both directions are enforced, and `lint:update` is reduction-only, so a new module under
`packages/wiki` importing the JEV client would be a NEW violation the gate refuses. The classifier
therefore lives beside the JEV client in kg: native access to `JevDecisionClient` and the wire
types, zero boundary reach, no duplicated wire types.

**L5 (decision) — iteration 1 mints no hash; it canonicalises the pair and hands it to `cck:` later**

Measured: the single `cck:` implementation is
`packages/wiki/src/linter/contradiction-key.ts` — `contradictionKey(contradiction: Contradiction):
string`, `sha256` over `JSON.stringify([...].sort(compareIdentities))`, sliced to
`CONTRADICTION_KEY_HEX_LENGTH = 16`, prefixed `CONTRADICTION_KEY_PREFIX = "cck:"`. Its argument is a
`Contradiction` (`{ sides: readonly [ContradictionSide, ContradictionSide] }`, each side
`{ identity, evidence }`), not two bare ids.

Importing it from kg is forbidden by L4; copying it creates the rival key S11 forbids. So the
classifier mints NO digest. It exposes `orderClaimPair(a, b)` — the same code-unit comparator, no
hash — and every assessment carries the canonically ordered pair. Iteration 2's registry builds the
`cck:` key from that ordered pair through the existing `contradictionKey`, so exactly ONE hash exists
in the repository and divergence is impossible.

Pinned by test: (A,B) and (B,A) canonicalise identically, and their assessments agree field by field
except the two id fields.

**L6 (evidence) — T1**

Feature document authored at `odd/tasks/jev-claim-classifier.md`; commit recorded here by T1.

**L7 (discrepancy) — the `cck:` path in S11 is stale**

S11 names `packages/wiki/src/dimensions/...`. The definition is actually
`packages/wiki/src/linter/contradiction-key.ts`; `packages/wiki/src/dimensions/` only *consumes* it
(`review-hold.ts:48` imports `evidenceFingerprint, resolutionKey` from it). The behaviour described
in S11 is correct; only the path was wrong.

**L8 (decision) — recommendation policy, deterministic, confidence never gates**

| classification | recommendation |
| --- | --- |
| `compatible` | `no_action` |
| `equivalent` | `no_action` |
| `context_mismatch` | `preserve_both` |
| `temporal_change` | `propose_supersession` when the validity windows are ordered and non-overlapping, else `preserve_both` |
| `partial_conflict` | `investigate` |
| `direct_contradiction` | `human_review` (S8: opens a case, never supersedes) |
| `insufficient_information` | `human_review` |

Sufficiency (`noul`) below a named, documented threshold forces `human_review` regardless of
classification. `confidence` is carried on the assessment and is NEVER an input to this policy (S10):
the sufficiency question gates, a probability of correctness does not.

**L9 (decision) — the Score answer is observable, and severity escalates `investigate` to `human_review`**

S2 forbids adding a severity field to `SemanticConflictAssessment`, so the `Score` answer is reported through an exported `scoreSemanticSeverity` and consumed by the recommendation policy: a base recommendation of `investigate` escalates to `human_review` when the severity band is at or above `severe`. `confidence` remains outside the policy entirely (S10); sufficiency below `SUFFICIENCY_THRESHOLD` forces `human_review`.

**L10 (correction) — the assessment names the caller's claims; canonicalisation governs the state and the key**

L5's phrasing "every assessment carries the canonically ordered pair" was loose. The assessment reports
`claimAId`/`claimBId` in the caller's order, because it answers a question about the caller's A and B.
Canonical order (`orderClaimPair`) governs the request `state`, so (A,B) and (B,A) send identical
bytes, and it will govern the `cck:` key iteration 2 mints. Pinned by tests: the two assessments agree
field by field and the two requests carry one identical `state`.

**L11 (decision) — opposition is decided by the table alone, and S5's compatibility does not require a shared predicate**

The verifier found two blocking defects. First, rule 5 required differing polarity while the opposition table's keys already carry polarity, which made `required:positive` vs `prohibited:positive` — "must use" vs "must not use" — unreachable, so the contradiction was never reported. Rule 5 now decides from table membership alone. Second, S5's literal sentences use two predicates (`use` / `require`), so the old rule could not protect them and the guarantee rode on the model. A new rule decides `compatible` for the compatibility-table pair whenever the claims share subject, object and context, **without** requiring a shared predicate: S5's compatibilty is a property of the modality pair, not of the predicate. Both rules fire only on table entries, so neither is a general "not opposed implies compatible".

**L12 (decision) — compatibility requires a named, shared object; S2's field list is pinned at the type level**

The verifier proved that rule 6, as first written, treated two absent `objectId`s as a shared object and so decided two unrelated object-less claims `compatible` → `no_action`. An absent object is not a shared object, so rule 6 now requires both objects named and equal; a pair that omits `objectId` falls through to the judgement. Rule 6 also no longer tests polarity, because the compatibility table's keys already carry it — the same class of dead condition fixed in rule 5 by L11. Separately, the S2 "no field may be added" requirement is now pinned by a type-level exactness assertion, after the verifier showed the previous `Object.keys` assertion enumerated a test-built literal and could not fail when an optional field was added.

**L13 (decision) — no exported severity scorer, and no new baseline entries**

`fallow:kg` reported `scoreSemanticSeverity` and `SEVERITY_BAND_DESCRIPTIONS` as unused exports and one duplicated test block, all introduced by this feature. The response is code, not baselines: a baseline entry would have been an unreviewed allowance for a finding minutes old. `scoreSemanticSeverity` and its numeric 0..1 mapping are deleted — the severity band alone drives the escalation, and nothing consumed the number — so L9's "reported through an exported `scoreSemanticSeverity`" is superseded: the Score answer is observable through the band's effect on the recommendation. `SEVERITY_BAND_DESCRIPTIONS` stays as the substance of the Score question but is no longer exported.

**L14 (decision) — the S5 posture is a closed list that can only under-report**

`possible` appears in no opposition pair, so "AuthService may use Redis" is structurally incapable of being reported as a contradiction against any claim, whatever a model answers. Compatibility is equally closed: it comes only from `COMPATIBLE_MODALITY_POLARITY_PAIRS`'s single entry, so `possible:positive` versus `prohibited:positive` stays OPEN for JEV rather than being decided compatible. The governing principle, worth preserving beyond the tests: **"not opposed" never implies "compatible."** Both tables are closed lists that can only under-report a relation, never invent agreement — an unlisted pair asks for review instead of asserting consensus. Any future entry added to either table changes that posture and must be reviewed as a semantic decision, not a bug fix.
