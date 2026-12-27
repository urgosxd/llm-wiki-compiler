# Contradiction false positives: the eight classes, the three dispositions, and what the tree does about each

A contradiction is not the same fact as two apparently incompatible assertions. This file is the
reference for that difference: the eight classes that make an apparent contradiction false, the
policy that decides what to DO about one, the mechanism (if any) that handles each class today, and
whether a guard that exists can actually fire.

## The doctrine, as given

> Detecting two *apparently* incompatible assertions is not the same as there being a contradiction.
> Eight false-positive classes: (1) temporal difference — different validity periods/versions,
> possibly evolution not conflict; (2) context difference — environment/tenant/domain/version may
> make both true; (3) non-exclusive relations — two technologies can coexist unless exclusivity is
> DECLARED; (4) same-name concepts fused by entity resolution; (5) possibility vs obligation —
> modality/polarity lost during normalization; (6) a cited belief attributed to a source, not
> asserted as fact; (7) LLM extraction error — the claim contradicts the source fragment; (8) wrong
> SHACL/OWL rules — deterministic results are correct relative to their rules, and the rules may
> misrepresent the domain.

And the resolution policy:

> Most false positives should be auto-resolved; human review is for conflicts where evidence is
> insufficient and impact is material. The two problems are separate — confirming an incompatibility,
> and deciding which assertion prevails.

## The disposition policy, as refined

A conflict's disposition is a POLICY with **three outcomes**, not one:

> con lo que te pasé se crea una política de fallback, no un fallback rígido como antes; entonces la
> pregunta de HIGH solo se daría en ciertos casos, o sea habrían HIGHs que no tendrían oportunidad y
> la única solución sería abortar, y habrían HIGHs en que se le pregunte al humano y poder continuar

1. **AUTO-RESOLVE** — the evidence settles it: a different validity window, a different context, a
   predicate declared non-exclusive, a modality/polarity pair declared compatible, an extraction
   error corrected. **No tier rises, nothing is asked, the pipeline proceeds.** This is the majority
   path and it must be the majority path: a policy that escalates everything is a rigid fallback
   wearing a new name.
2. **ASK** — the conflict is real enough to matter, and a human ruling **on this artefact** could
   unblock it. Then: a pending resolution with a token, nothing written, the ingest left intact, and
   **after the ruling the pipeline continues.** This is the arm that was deleted with the
   token-bearing hold (S3.b); the doctrine restores it, at the COMPILE.
3. **ABORT** — no ruling on this artefact can help, because the remedy lies outside it: a wrong
   declaration, a rule that misrepresents the domain, a fragment the document does not contain.
   Then: tokenless refusal, the reason named, **no question asked** — offering a question whose
   answer cannot unblock anything is worse than refusing plainly.

### The criterion, and it is not a feeling

The distinction is ONE question asked of the finding itself: **can a human ruling on the ingested
artefact make this proceed?** If yes ⇒ ASK. If the remedy is outside the artefact ⇒ ABORT.

Mechanically, the answer is read from the finding's own shape and remedy, **never from a tier
table**: a finding whose deterministic basis is a declared fact (context, window, declared
multi-valuedness, a compatible modality pair) is already auto-resolved and never reaches a door; a
semantic finding whose pair stayed open carries the guard basis `unsettled` or `exclusive_predicate`
and can be asked about; a finding whose remedy names something outside the artefact — an undeclared
type, a rule the domain disagrees with, a source fragment nobody holds — has nothing to ask.

### What this does to HIGH

**The tier alone no longer decides the door.** Two findings at the same tier can get different
dispositions, and a finding a ruling cannot fix must never mint a token: a token promises "answer
this and we continue", and minting one where continuing is impossible is a promise the system cannot
keep. Today the compile has ONE door (`KgCompileRefusal`) and one HIGH that refuses the run
(`BLOCKING_DIMENSIONS = ["kg"]`), which is exactly the rigid fallback this policy replaces.

**Not implemented in the claim-force slice.** See "The next slice" below.

## The two questions, kept apart

1. **Is this a contradiction at all?** Evidence and structure: context, window, exclusivity,
   identity, force, attribution. The answer can be a structural fact, which is what
   `core/semantic/guards.ts` decides, or genuinely open, which is what it leaves to the judgment.
2. **Which assertion prevails?** Authority and impact: a human ruling, or a policy that names who
   wins. None of the eight classes answers this, and no guard should.

Disposition sits between them and belongs to neither: it is not "is it a contradiction" (that is
question 1) and not "who wins" (that is question 2). It is "what do we do with it now".

## Three states of a mechanism, and why "starved" is the important one

- **Handled** — a mechanism exists and fires on the input the engine actually builds.
- **Starved** — a mechanism exists and CANNOT fire, because the field it reads is a constant, is
  never populated, or is empty by construction. A guard that cannot fire is indistinguishable from a
  guard that does not exist, which is why this state is named instead of being counted as handled.
- **Absent** — no mechanism at all.

## The table

Disposition is written for the case **once its evidence exists**; the parenthetical says what
happens when it does not.

| # | Case | Mechanism | Status | Disposition | What it needs |
| --- | --- | --- | --- | --- | --- |
| 1 | Temporal difference | `guards.ts:542` (rule 2) reads `sharesValidityWindow` (`guards.ts:396`) over `context.validFrom`/`validTo` and decides `temporal_change` | **Starved** — `core/contradiction/normalize.ts:92` builds `context: { domainId }` and nothing else; there is no validity column to populate it from, so both bounds are always `undefined` on both sides | **AUTO-RESOLVE** with the windows present; **ASK** without them, because missing evidence is not the same as a conflict and a human may know the window ruling the pair needs | validity columns (or a source/document version) and a projection that fills them |
| 2 | Context difference | `guards.ts:536` (rule 1) reads `sharesContext` (`guards.ts:375`) over `domainId`, `environment`, `version` and decides `context_mismatch` | **Starved** — same projection, so `environment` and `version` are always absent on both sides; `domainId` is the Stack id and retrieval is scoped to ONE Stack (`candidates.ts:210`), so even that field cannot differ | **AUTO-RESOLVE** with the context present; **ASK** without it, for the same reason as 1 | environment/tenant/version on the claim, and a retrieval that can cross them |
| 3 | Non-exclusive relations | `guards.ts:506-518` (`cardinalityVerdict`, rules 4-6, called at `:567`), the three-state cardinality branch: asserted single-valued (`:512`) opens the pair, declared multi-valued (`:515`) decides `compatible`, nothing declared (`:518`) opens it with `compatible`/`equivalent` excluded | **Populatable** for both DECLARED arms — each has its own environment variable (`LLMWIKI_CONTRADICTION_EXCLUSIVE_PREDICATES` and `LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES`, `core/contradiction/engine-config.ts:186-187`), both empty by default, so until a deployment declares one the DECLARED arms stay starved; the lint allowlist is still empty by decision (`core/lint/functional-relation-types.ts:73`). The UNDECLARED arm fires, and it asks rather than accuses | **AUTO-RESOLVE** by declaration — that is what declaring non-exclusivity IS. Undeclared stays **ASK**, since a ruling on the artefact can say the two coexist | a declared exclusivity/multi-valuedness per relationship type; today a deployment states it in its environment, and the ontology is the natural home |
| 4 | Same-name concepts fused by entity resolution | identity keys keep homonyms apart (`core/identity/key.ts:97`, `:122`) and `unique_identity_per_stack` enforces one row per identity | **Absent** on the contradiction path — the engine consumes row ids (`candidates.ts`), so once a resolver has fused two concepts, no finding can see two things were meant | **ABORT / reprocess** — a ruling cannot split rows the graph already fused; the claim has to be re-resolved first, and the remedy is outside the artefact being judged | a fusion detector, or a resolution confidence the claim can carry |
| 5 | Possibility vs obligation | `guards.ts:577` (rule 7, `OPPOSED_MODALITY_POLARITY_PAIRS` at `:244`) decides `direct_contradiction`; `guards.ts:594` (rule 8, `COMPATIBLE_MODALITY_POLARITY_PAIRS` at `:304`) decides `compatible` | **Starved before this slice**: `normalize.ts` projected `positive`/`asserted` as constants, and `node-candidates.ts:169`, `:217` still do. Edge claims now read the row's force (`db/migration_relationship_polarity.sql`); node claims keep the constants on purpose (a class declaration has no force) | **AUTO-RESOLVE** once the claim carries force: the pair is decided from the fields, with no model and no human. Two thirds of the case: compatible modalities resolve, opposed ones become REAL contradictions and are then question 2's business | nothing further for edge claims; same-object pairs are still not retrieved (`candidates.ts:189`), so the selector is a later slice |
| 6 | Cited belief, not asserted fact | the claim carries `provenance` (`core/semantic/types.ts:96`) and the assessment carries `evidenceIds` (`core/contradiction/evaluate.ts:517`), validated upstream (`core/semantic/evidence.ts`) | **Starved** — no evidence store, so `evidenceIds` is `[]` on every run, and `provenance.sourceId` names the EDGE ROW, never a source's assertion | **ABORT / reprocess** — asking cannot conjure a source that was never recorded; the claim must arrive with its attribution or not be judged | an evidence store, and an attribution field the model must fill |
| 7 | Extraction error: the claim contradicts the source fragment | `kg_evidence` and `entity_source_documents` record WHICH document/chunk supported a row; retirement can withdraw support | **Absent** — nothing compares a stored claim to the fragment it came from. `normalize.ts` states plainly that no `evidenceSpan` is coined | **ABORT / reprocess** — the remedy is a fragment the document may not contain; unpicking it is extraction work, not a ruling on the artefact | a fragment-level check (span or quote match) before judging, and a place to record that it failed |
| 8 | Wrong SHACL/OWL rules | shape generation from the Stack's own declaration (`core/rdf/shapes.ts:332`); every deterministic finding names its rule, engine and assumption (`core/rdf/rules.ts`, `closed-world`); each rule declares its tier once (`core/lint/rule-catalog.ts`, `RULE_THREATS`) | **Absent** for the case as stated — the tree makes a deterministic answer RELATIVE to the declared rule, which is the honest half, but nothing validates the declaration against the domain and no claim records which rule or rule version judged it | **ABORT** — the remedy is the declaration or the rule, both outside the ingested artefact; a human asked about this document would have nothing to rule on | rule/declaration review, and a version on the claim's context — case 2's missing field again |

## The count, plainly

The table above lists the eight classes that make an apparent contradiction FALSE, so it is not the
list of guard arms. Rule 3 (`guards.ts:550`, `inverted_ordering`) is the one arm that lives in the
COMPARABILITY tier for a different reason than rules 1 and 2 do: it asks about DIRECTION over one
unordered endpoint pair, and it is the only arm in the whole list gated on a Stack-DECLARED axiom
(the antisymmetric relationship types) rather than on the claims' own fields. Two claims that
assert the SAME relationship type in opposite directions (`A -> B` and `B -> A`) cannot both hold
when the ontology declares that type antisymmetric, so the guard decides `inverted_ordering` from
the declaration and the ordered endpoints alone — no vendor answer, no human. It sits above the
cardinality branch (rules 4-6, `guards.ts:567`) on purpose: an inverted pair's two objects always
differ, so a predicate declared multi-valued would otherwise decide it `compatible` before the
reversal was read. An UNDECLARED type is never paired this way, because a two-way `PART_OF` may be
a true statement. It is not the only arm that ACCUSES: rule 7 (`guards.ts:577`, `opposed_polarity`)
also decides `direct_contradiction` from the fields alone.

**Zero of the eight are handled end-to-end today.** Five have a mechanism that cannot fire on the
input the engine builds (1, 2, 3, 5, 6) and three have no mechanism at all (4, 7, 8).

That reading is the useful one because it separates two kinds of work. Cases 1, 2, 3 and 5 are
**payload** problems — a column, a declaration, a projected field — and the guards that read them
already exist and are already tested. Cases 4, 6, 7 and 8 are **mechanism** problems: no amount of
data makes them work, because nothing in the tree asks the question.

On dispositions, and counting only what the mechanism would settle if its evidence existed:
**four auto-resolve** (1, 2, 3, 5 — 1 and 2 only with their evidence), **two can ask** (1 and 2
without it), and **four cannot ask at all** (4, 6, 7, 8). The split is not the tier's: an `ABORT`
and an `ASK` can sit at the same tier, which is why the tier alone must not open the door.

## What a serving surface asserts, and what it withholds

This file is about DETECTION: which classes the tree can decide, and with what evidence. The serving
consequence is narrower than "the contradiction is shown", and it is recorded here because a reader
who finds a mark, an absence or a count on a graph read needs to know what that surface is entitled to
mean. None of the eight classes is decided on a read path, and none of the five statements below
closes one.

- **`contested` is the only assertion a served edge makes, and everything else is `unknown`.** The
  linter buys one evaluation per candidate PAIR, so `kg_contradiction_verdicts` holds a row only for a
  pair that was actually judged. An edge with no row naming it was therefore either never considered
  or considered and found compatible, and nothing in the tree can tell those apart — so the ABSENCE of
  a row cannot mean clean. The graph payload
  (`packages/llmwiki-kg/ts/src/core/stack_graph.ts`, `StackGraphEdgeMark`) serves
  `{ resolution: "contested", rules }` or `{ resolution: "unknown" }`, and `"uncontested"` is emitted
  nowhere. A row that names the edge with no contradicting classification is `unknown` too, because a
  clean evaluation of one PAIR is not a clean EDGE. A verdict whose finding the assessment sweep
  auto-retired (`kg_contradiction_findings.status = 'auto_retired'`, because the pair stopped being
  a candidate) is excluded from the mark: the verdict row stays stored, but it no longer asserts
  anything about the edge. Nodes carry no mark at all: a verdict anchors relationship rows, and
  inferring an entity's state from its incident edges would manufacture a claim the data does not
  contain. Recorded in `docs/mcp-payload-pins.md` (A mark that asserts one state, and a summary that
  names a judgement instead of a row).
- **Detection stays offline in the linter, and no read path detects or chooses.** Retrieval cannot
  detect contradiction even in principle: similarity and opposition are orthogonal axes, so two
  contradictory claims are near-identical in subject and predicate and opposite in force, and a
  relevance search ranks them as near-DUPLICATES — conflict disguises itself as redundancy. Every mark
  and every count a read path serves is DERIVED from a judgement the linter already recorded; none of
  them forms a judgement, ranks two cases, or picks which of two contradictions a result carries.
  There is no order to rank on either: no verdict carries a score, and a scalar strength is the wrong
  instrument for the reason case 5 is about two axes rather than one.
- **A claim's evidence is a named state, and absence is `unknown`, never `unsupported`.** A row in
  `relationship_source_documents` is evidence of SUPPORT. Zero rows is not a measurement of no
  support: an edge written before that table existed, or by a path holding no document, has none. The
  verdict payload (`packages/llmwiki-kg/ts/src/mcp/contradiction-verdicts.ts`) therefore serves each
  claim's `evidence` as `{ resolution, documents }`, with `resolution: "unknown"` and
  `documents: null` rather than an empty list — the empty array is a count nobody took wearing the
  shape of a measurement, and a caller's `documents ?? []` converts "not measured" into "measured
  zero". This is class 6's mechanism problem stated on the wire: the claim arrives with the
  attribution it has, or says that it has none. The verdict's own `claimAnchor` keeps the two readings
  of a missing anchor apart — `not-a-claim` for a node pass, whose subject is not a claim at all, and
  `unrecorded` for an `edge-pair` verdict written before the anchor column existed. Recorded in
  `docs/mcp-payload-pins.md` (ABSENCE IS UNKNOWN, NEVER "UNSUPPORTED": a claim's evidence is a named
  state and a list; and A NULL anchor has two meanings, and one field cannot carry both).
- **A held row keeps hiding, and the payload reports the count and the judgement instead.** A row
  under a `kg_contradiction_blocks` row whose status is not `justified` is still filtered out of every
  serving surface, unchanged: un-hiding a human-resolved block is a contract change nobody asked for.
  What the graph payload adds is `withheld` — how many rows of each kind the Stack holds under a
  non-justified block, with the `finding_id` and `rule` of each judgement holding them. It names the
  judgement and never the withheld row, so "why is this absent" becomes answerable without becoming a
  disclosure. Absence stops being silent; it does not become visible. Recorded in
  `docs/mcp-payload-pins.md` (A mark that asserts one state, and a summary that names a judgement
  instead of a row) and in `docs/kg-mcp.md` (The tools the flow-parity work added, and the
  contradiction reader).
- **An auto-retired finding closes its open HIGH block to `justified`, with no resolution event.**
  When the assessment sweep finds a `reported` edge-pair finding's pair is no longer a candidate
  (edges retired or rejected, or the predicate declaration now suppresses the collision), the finding
  becomes `auto_retired` and any open HIGH block on it becomes `justified` — the only block status
  that lifts the quarantine hold and leaves the default open queue — so the withheld rows are served
  again. No `ResolutionRecorded` event is appended: that event is the human-answer record with only
  `justified`/`rejected` and one pinned producer, and no human answered; the finding's own `status`
  and `resolved_at` are the recorded fact. A human-resolved finding and an already answered block
  are never rewritten, and `auto_retired` is terminal: a later candidate re-assessment refreshes the
  row's `runs` without reopening it, its questions stay empty and its verdicts stay uncontesting.
- **The aggregate states its own population, and refuses to answer over zero rows.**
  `contradiction_veracity` counts over `kg_contradiction_verdicts` — `contradiction_cases` has no
  production writer, so a count over it would report a clean Stack nobody wrote. It carries the table
  it read, how many rows the answer was formed over, and a label saying what that number counted; for
  a Stack with no verdict row it answers `409` over HTTP and `isError` over MCP instead of a table of
  zeros, because zero rows read is not zero contradictions. Recorded in `docs/mcp-payload-pins.md` (A
  view that states its population, and refuses a population of zero).

The statements above share one shape: a surface may REPORT a judgement, and may never SUPPLY one, and
every absence it shows is a named state rather than a zero. A reader who wants a verdict should ask the
linter; a reader who wants to know what the linter said should read the mark.

## What the claim-force slice covers, and what it does not

The slice that added `polarity`/`modality` to `ontology_relationships` closes **case 5 only**, and
only its edge half: two stored rows that differ solely in force are now two different claims, so
`opposed_polarity` can decide `direct_contradiction` from the fields alone, with no vendor call. It
closes none of the other seven, and it implements **no** disposition split — the compile still has
one door.

A reader who finds this file because a contradiction was reported wrongly should first ask which row
of the table their case belongs to; seven of the eight will need work this feature did not do.

## The next slice (registered, NOT sized)

**The disposition split at the compile door.** Today a `HIGH` finding has one outcome —
`KgCompileRefusal` — which is the rigid fallback this policy replaces. The next slice makes the door
two: a token-bearing pending resolution (ASK) and a tokenless refusal with its reason named (ABORT),
with the criterion above read from the finding's own shape.

**The open question, named and unsized:** does a disposition need a wire member of its own, or does
the existing pending-resolution machinery carry it? Either answer changes the ingest contract, so it
needs its own RED, its own decision and its own cost estimate. **No estimate is given here.** It is
deliberately outsized from the claim-force slice, because a policy change that redefines HIGH must
not ride in on a payload change.

## The ordering inside the pipeline: measured, then deferred

One question sits beside the eight classes and is not one of them: **which pairs reach the vendor,
and does the engine ask before or after the guards run?** The guards are a pure function of the claim
fields, so a pair they settle needs no model — yet the request goes out first
(`core/semantic/assess.ts`: `deps.client.decide(request)`, and only then `guardVerdictOf`), so a
`compatible` verdict is paid for and its answer discarded.

MEASURED, with the real selector plus the real guards, per candidate, over the two shapes the
selector suite already uses (2026-12-01):

| Shape | candidates | settled compatible | decided contradiction | open | calls before | calls after a reorder | saved |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 30 rows about one object, alternating force | 225 | 0 | 225 | 0 | 225 | 225 | **0 (0.0%)** |
| 13 concepts, one subject, 13 distinct objects | 78 | 0 | 0 | 78 | 78 | 78 | **0 (0.0%)** |

**0 of 303 calls.** The reason is structural rather than incidental, and it is the same fact three
times: a same-object pair is admitted only when its two stored forces are OPPOSED (so the
`compatible_modality` arm can never be why that pair became a candidate), the one declaration-settled
compatible arm (`multi_valued_predicate`) is already skipped BEFORE the request by
`evaluateAdmitted`, and `context_divergence`/`temporal_divergence` cannot differ on claims built by
`normalize.ts:92`. So no candidate the current selectors produce can reach the compatible arm, and
moving the guards ahead of the vendor would save nothing while reshaping
`SemanticConflictAssessment.confidence` — a REQUIRED number — to express an assessment that has no
vendor confidence to report.

**Ruling: do not reorder, do not pre-check in `evaluateAdmitted`, leave `assess.ts` alone.** The
reorder is DEFERRED WITH ITS NUMBER, not dropped: it is worth revisiting *after* the payload slice
below, with this same probe. A change that reshapes a required field for a measured saving of zero is
cost without benefit.

### The probe, so the next slice re-measures instead of inventing a second method

The instrument is recorded here rather than committed, deliberately: a non-billed harness that
nothing imports is dead code under the `fallow` gate, and turning the measurement into a test would
pin today's `0.0%` as an expectation — brittle, and wrong the moment the payload slice lands (which is
exactly when it should be re-measured, not asserted).

The shape, in full:

- **Inputs.** Shape A: 30 edges of one subject and one predicate to ONE object, force alternating
  `positive:required` / `negative:required`. Shape B: 13 edges of one subject and one predicate to 13
  distinct objects, stating no force.
- **Per candidate.** Take `selectCandidatePairs(edges, change, { maxPairs: unbounded })`, then for
  each candidate build both claims with `normalizeEdge`, call `evaluateSemanticGuards`, and count the
  outcome: `decided && classification === "direct_contradiction"` (paid, tier needed), `decided`
  anything else (**saved** — this is the only arm a reorder can remove), or `open` (paid).
  Count the declaration-suppressed candidates separately, with `isDeclaredMultiValued`.
- **The figure.** `callsBefore = candidates.length` (every admitted candidate is asked today);
  `callsAfter = contradiction + open`; `saved = before - after`, and the percentage of it.
- **The two directions of the RED.** One `assessSemanticConflict` call on
  `possible:positive` vs `required:negative` over one object (1 request, `compatible` from the guard,
  the model's `direct_contradiction` discarded), and one on two objects under a `required` assertion
  (1 request, the model's `direct_contradiction` and band kept).

## The next slice, in dependency order

The disposition split above is one registration; **the payload arms are the other, and they come
first**, because every one of them is what would give the pipeline something to settle:

1. **Case 1** — `validFrom`/`validTo` on the claim: `normalize.ts:92` fills only `domainId`, and no
   column carries a window.
2. **Case 2** — context on the claim (`environment`, `version`) AND retrieval that can span more than
   one Stack (`candidates.ts:210` drops other stacks' edges).
3. **Case 3** — a NON-EMPTY declaration: `packages/llmwiki-kg/ts/src/core/contradiction/engine-config.ts:186-187`
   reads BOTH cardinality lists — `LLMWIKI_CONTRADICTION_EXCLUSIVE_PREDICATES` (single-valued) and
   `LLMWIKI_CONTRADICTION_MULTI_VALUED_PREDICATES` (multi-valued) — each empty by default, each
   parsed the same way (trim, drop blanks, dedupe, freeze), and a predicate named on both lists is
   single-valued. A multi-valued declaration is what stops the `C(n,2)` fan-out before any request:
   the engine skips those pairs and reports them as `suppressedCandidates` rather than paying for a
   verdict the guards would override. The declaration is a deployment setting — nothing in this tree
   derives it — so it is populated by the deployment's environment, and
   `functional-relation-types.ts:73` is still empty by decision.

**Until one of those carries real data, the reorder saves nothing (0/303, measured above).** So the
order of work is: payload arms first, then the reorder — re-measured with the probe recorded here
rather than assumed to have improved.
