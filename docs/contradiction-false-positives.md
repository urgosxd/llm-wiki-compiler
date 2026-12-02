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
| 1 | Temporal difference | `guards.ts:432` (rule 2) reads `sharesValidityWindow` (`guards.ts:349`) over `context.validFrom`/`validTo` and decides `temporal_change` | **Starved** — `core/contradiction/normalize.ts:92` builds `context: { domainId }` and nothing else; there is no validity column to populate it from, so both bounds are always `undefined` on both sides | **AUTO-RESOLVE** with the windows present; **ASK** without them, because missing evidence is not the same as a conflict and a human may know the window ruling the pair needs | validity columns (or a source/document version) and a projection that fills them |
| 2 | Context difference | `guards.ts:426` (rule 1) reads `sharesContext` (`guards.ts:328`) over `domainId`, `environment`, `version` and decides `context_mismatch` | **Starved** — same projection, so `environment` and `version` are always absent on both sides; `domainId` is the Stack id and retrieval is scoped to ONE Stack (`candidates.ts:210`), so even that field cannot differ | **AUTO-RESOLVE** with the context present; **ASK** without it, for the same reason as 1 | environment/tenant/version on the claim, and a retrieval that can cross them |
| 3 | Non-exclusive relations | `guards.ts:449-462`, the three-state cardinality branch: asserted single-valued (`:360`) opens the pair, declared multi-valued (`:377`) decides `compatible`, nothing declared opens it with `compatible`/`equivalent` excluded | **Starved** for both DECLARED arms — the engine's declaration is caller-supplied and empty by default (`core/contradiction/engine-config.ts:158`, unset; a multi-valued list has no setting at all) and the lint allowlist is empty by decision (`core/lint/functional-relation-types.ts:73`). The UNDECLARED arm fires, and it asks rather than accuses | **AUTO-RESOLVE** by declaration — that is what declaring non-exclusivity IS. Undeclared stays **ASK**, since a ruling on the artefact can say the two coexist | a declared exclusivity/multi-valuedness per relationship type; the ontology is the natural home |
| 4 | Same-name concepts fused by entity resolution | identity keys keep homonyms apart (`core/identity/key.ts:97`, `:122`) and `unique_identity_per_stack` enforces one row per identity | **Absent** on the contradiction path — the engine consumes row ids (`candidates.ts`), so once a resolver has fused two concepts, no finding can see two things were meant | **ABORT / reprocess** — a ruling cannot split rows the graph already fused; the claim has to be re-resolved first, and the remedy is outside the artefact being judged | a fusion detector, or a resolution confidence the claim can carry |
| 5 | Possibility vs obligation | `guards.ts:466` (rule 6, `OPPOSED_MODALITY_POLARITY_PAIRS` at `:220`) decides `direct_contradiction`; `guards.ts:483` (rule 7, `COMPATIBLE_MODALITY_POLARITY_PAIRS` at `:280`) decides `compatible` | **Starved before this slice**: `normalize.ts` projected `positive`/`asserted` as constants, and `node-candidates.ts:169`, `:217` still do. Edge claims now read the row's force (`db/migration_relationship_polarity.sql`); node claims keep the constants on purpose (a class declaration has no force) | **AUTO-RESOLVE** once the claim carries force: the pair is decided from the fields, with no model and no human. Two thirds of the case: compatible modalities resolve, opposed ones become REAL contradictions and are then question 2's business | nothing further for edge claims; same-object pairs are still not retrieved (`candidates.ts:189`), so the selector is a later slice |
| 6 | Cited belief, not asserted fact | the claim carries `provenance` (`core/semantic/types.ts:93`) and the assessment carries `evidenceIds` (`core/contradiction/evaluate.ts:485`), validated upstream (`core/semantic/evidence.ts`) | **Starved** — no evidence store, so `evidenceIds` is `[]` on every run, and `provenance.sourceId` names the EDGE ROW, never a source's assertion | **ABORT / reprocess** — asking cannot conjure a source that was never recorded; the claim must arrive with its attribution or not be judged | an evidence store, and an attribution field the model must fill |
| 7 | Extraction error: the claim contradicts the source fragment | `kg_evidence` and `entity_source_documents` record WHICH document/chunk supported a row; retirement can withdraw support | **Absent** — nothing compares a stored claim to the fragment it came from. `normalize.ts` states plainly that no `evidenceSpan` is coined | **ABORT / reprocess** — the remedy is a fragment the document may not contain; unpicking it is extraction work, not a ruling on the artefact | a fragment-level check (span or quote match) before judging, and a place to record that it failed |
| 8 | Wrong SHACL/OWL rules | shape generation from the Stack's own declaration (`core/rdf/shapes.ts:332`); every deterministic finding names its rule, engine and assumption (`core/rdf/rules.ts`, `closed-world`); each rule declares its tier once (`core/lint/rule-catalog.ts`, `RULE_THREATS`) | **Absent** for the case as stated — the tree makes a deterministic answer RELATIVE to the declared rule, which is the honest half, but nothing validates the declaration against the domain and no claim records which rule or rule version judged it | **ABORT** — the remedy is the declaration or the rule, both outside the ingested artefact; a human asked about this document would have nothing to rule on | rule/declaration review, and a version on the claim's context — case 2's missing field again |

## The count, plainly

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
