# Three HIGH tests: SHACL, another deterministic, and the engine's

Plan for the three tests the human asked for — one HIGH per KIND — and the measurement of what already
exists. Recon was read-only; the full suite was certifying on this machine, so nothing was run.

## Specs

**S1 — the request, verbatim.** *"quiero que se haga test de un high por SHACL, otro high determinístico
y un high no determinístico"*.

**S2 — each test names its KIND in the assertion, not in its title.** A test proves a HIGH is of a kind
only if its assertion reads the kind's own discriminator: for SHACL, the finding's `rule` and
`threat: "HIGH"` beside the declaration that produced it; for the engine, `rule:
kg.semantic-contradiction` with the request counter proving a call was made. A test that asserts only
"a refusal happened" cannot say which kind refused.

**S3 — the default (non-billed) lane wherever possible.** All three tests can run there: the SHACL path
is deterministic, the engine path takes a scripted double (`core/jev/doubles.ts:124`,
`scriptedJevClient`), and the two existing proofs already run in the default tier. No test below needs
the vendor.

**S4 — no test may fabricate its tier.** A finding whose `threat` a fixture wrote as a literal proves
nothing (`api/src/host/api-kg-engine-high.test.ts:14` says so). The tier must be produced by the
mechanism under test, and a counter or a declaration must show the mechanism ran.

**S5 — the second deterministic HIGH is registered, not decided.** Today exactly one exists. Adding a
second is a product/tier decision (O1) or a new rule (O2); this document measures both and recommends
one, without ruling on severity.

**S6 — Test 3 does not require the polarity slice.** A TEST can script the model's classification; only
the LIVE engine needs the polarity work to reach `direct_contradiction` on our corpus. The two questions
must not be paid for together.

## What already exists, measured

| Kind | Existing proof | File:line | Tier | Vendor? |
| --- | --- | --- | --- | --- |
| SHACL / deterministic | S8.a: declaration `VIOLATED` → compile refuses with the rule | `test/dimensions/kg-compile-phase.test.ts:48-52`, `:186-203` | default | no double — real DB, no provider |
| SHACL / deterministic (job record) | refusal recorded: `ingest=succeeded`, `compile=failed`, step `no-ejecutado`/`compile-failed` | `test/services/ingest-job-kg-compile-failed.test.ts` | default | no |
| Engine (non-deterministic) | **the engine's HIGH on the job record**, uncapped as a question with a token | `packages/api/src/host/api-kg-engine-high.test.ts:250-273` | default | `scriptedJevClient` + `scriptedRuntime` |

**Test 1 — SHACL.** The S8.a case states the shape (`{entityType: "USE_CASE", relationshipType:
"REQUIRES", minCount: 1}`), the adapter (`validateRelationshipsWithShapes` → `detectRelationshipConsistency`,
fourth of `LINT_DETECTORS`, `lint-stack.ts:157`), the rule (`kg.relationship-required-missing`, tier
`HIGH` at `core/rdf/rules.ts:209`) and the gate (`lintVerdict` over `refusalForFindings`,
`routes/ingest/verdict-gate.ts:429`). **It never asserts the tier by name**: `HIGH` is implied by the
refusal. So a dedicated test is NOT a duplicate — it adds exactly one assertion:

```ts
const findings = await detectRelationshipConsistency(tx, stackId);        // the adapter, directly
expect(findings.map((f) => [f.rule, f.threat])).toEqual([["kg.relationship-required-missing", "HIGH"]]);
```

**Test 2 — another deterministic HIGH.** The count is **one**, and the enumeration is exhaustive over
every `_THREAT` constant the package declares:

| Rule id constant | Tier | Path:line |
| --- | --- | --- |
| `KG_RELATIONSHIP_REQUIRED_MISSING_THREAT` | **HIGH** | `core/rdf/rules.ts:209` |
| `KG_RELATIONSHIP_DOMAIN_RANGE_THREAT` | MEDIUM | `core/rdf/rules.ts:102` |
| `KG_RELATIONSHIP_UNATTRIBUTED_THREAT` | LOW | `core/rdf/rules.ts:182` |
| `KG_RELATIONSHIP_CYCLE_THREAT` | MEDIUM | `core/lint/graph-cycles.ts:125` |
| `KG_ORPHAN_ENTITY_REJECTED_ONLY_THREAT` | MEDIUM | `core/lint/orphan-entity.ts:136` |
| `KG_ORPHAN_ENTITY_THREAT` | LOW | `core/lint/orphan-entity.ts:150` |
| `KG_MISSING_RELATION_THREAT` | LOW | `core/lint/missing-relation.ts:88` |
| `KG_TYPE_UNDECLARED_THREAT` | MEDIUM | `core/lint/type-consistency.ts:125` |
| `KG_TYPE_UNUSED_THREAT` | LOW | `core/lint/type-consistency.ts:146` |
| `KG_ONTOLOGY_ACYCLICITY_THREAT` | MEDIUM | `core/lint/type-consistency.ts:179` |

Ten deterministic ids, **one** at `HIGH`. `packages/foundation/src/lint-threat.ts` is the other door and
it does not mint one: a finding reaches the blocking class only when something WROTE `threat` (its own
comment), i.e. from this table or from the engine's judgement.

**Test 3 — the engine's HIGH.** Already green and already asserts the kind: `scriptedRuntime([classified
("direct_contradiction", 0.9, "severe")])` produces `threat: "HIGH"` on `questions` with a `res_` token,
a counter proves at least one request, and a second case scripts `"low"` to produce `MEDIUM` from the
same graph — so the pair proves the tier follows the BAND and not the fixture. No polarity needed: the
model's classification is scripted, which is exactly what a test may do and a corpus may not.

## Tasks

**Nothing here needs the polarity slice (≈830 lines, `odd/tasks/kg-claim-polarity.md`).** That slice is
the price of a LIVE engine reaching `direct_contradiction` on our corpus, not of a test proving the kind
exists. Total for the three tests: **≈ 150 authored lines: code 0, test ≈ 130, doc ≈ 20.**

| ID | S# | Task | File | Route | Code | Test | Doc |
| --- | --- | --- | --- | --- | --- | --- | --- |
| T1 | S2, S3 | SHACL HIGH, asserted by `[rule, threat]` on the adapter's own findings (the one assertion S8.a lacks) | `packages/llmwiki-kg/ts/src/core/lint/shape-high-tier.test.ts` | worker | 0 | 45 | — |
| T2 | S5 | Register the second-deterministic-HIGH decision (O1/O2) — **no test until the tier is ruled** | `odd/tasks/kg-shape-high.md` | human | 0 | 0 | 15 |
| T3 | S2, S3 | Engine HIGH, kind asserted by `rule: kg.semantic-contradiction` + the request counter (the existing case, pinned as the KIND's test if the human wants it in one place) | `packages/api/src/host/api-kg-engine-high.test.ts` | worker | 0 | 40 | — |
| T4 | S4 | Anti-fabrication pin: the same two cases with the double answering nothing must lose their HIGH (the red the existing file records in its header) | same file | worker | 0 | 45 | — |

If O1 is answered "raise an existing rule to HIGH", add **≈ 90 lines** (map row + prose + census test +
the golden `test/parity/__golden__/sdk.lint.json` + the suites that pin the old tier). If O2 is answered
"a second shape kind", add **≈ 160 lines** (the adapter splits its finding by
`sh:minCount`/`sh:maxCount` at `core/rdf/validate.ts:329`, a new id, its own tier constant, and its
tests).

## Recommendation for Test 2

**O2, a second shape kind, and specifically `sh:maxCount`** — because the vocabulary already carries it
(`RelationshipRequirement.maxCount`, `core/ontology-requirements.ts:54-60`) and the adapter already
knows which kind produced a result (`validate.ts:329`), so the new rule is a split of an existing
mapping rather than a new mechanism. Raising `domain-range` instead is cheaper in lines but changes what
an existing MEDIUM means for every Stack that already declares one — a product decision with golden
churn this session has no mandate to make.

## Open decisions

**O1 — may a second deterministic rule declare HIGH?** A: raise `kg.relationship-domain-range` (~90 lines
including census and goldens) — cheap, but reclassifies existing findings for every Stack. B: leave every
existing tier alone and add a new rule (O2) — no reclassification, ~160 lines.

**O2 — which shape kind is the second HIGH?** A: `sh:maxCount` — the declaration already supports it and
the adapter already distinguishes the kind. B: `sh:class` or `sh:closed` — more expressive, but neither
is read by `buildShapes` today (`core/rdf/shapes.ts:332`), so it is new generation work, not a split.

**O3 — does the engine test move?** A: leave `api-kg-engine-high.test.ts` where it is and add only the
anti-fabrication pin. B: duplicate its core case into `core/lint/` so the three kinds sit in one
directory — costs a second copy of a proven case, and this document recommends A.

## Log

**L1 — the request, verbatim.** *"quiero que se haga test de un high por SHACL, otro high determinístico
y un high no determinístico"*.

**L2 — what the recon found, and the two surprises.** (a) Test 1's mechanism is already proven twice; what
is missing is the tier asserted by name, one line. (b) Test 3 already exists, green, in the default tier,
and needs no polarity work — which retires the assumption that a non-deterministic HIGH is blocked behind
the ≈830-line slice. The only genuinely missing test is Test 2, because the package has exactly one
deterministic HIGH producer (`core/rdf/rules.ts:209`) and the other nine declare MEDIUM or LOW.

**L3 — why this is a new document and not a section of `kg-shape-high.md`.** That document owns the
question "does the SHACL route work at all"; this one owns "which three tests prove which three kinds",
and two of its three answers are about files that document never mentions (the engine's job-record test
and the anti-fabrication pin). Appending would hide the third test inside a spec about the first.
