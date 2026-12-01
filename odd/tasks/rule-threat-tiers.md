# rule-threat-tiers

Every deterministic lint rule declares its threat tier, in both dimensions, via an exhaustive map: a deterministic rule registered without a tier does not compile. Base 1f2caf43; merged e8be99d1.

## Specs

S1. "Declare a `threat` for every DETERMINISTIC lint rule so the tier axis stops being empty."

S2. "A declared threat per deterministic rule id, in both dimensions."

S3. "Registering a new deterministic rule without declaring its tier is a compile error, not a runtime throw and not a silent `undefined`."

S4. "Semantic rules (`kg.semantic-*`) stay OUT of the map" — their tier is the engine's per-finding judgement; the ids are NAMED in `SEMANTIC_RULE_IDS` and absent from `RULE_THREATS`.

S5. Ruling, quoted from the Manager: "`kg.ontology-acyclicity-undeclared` is MEDIUM. HIGH is the tier that refuses an ingest; this rule fires on the common case and the remedy is not in the document being ingested. A human ruling on one ingest cannot fix a declaration." Criterion corrected to: "HIGH — a finding whose remedy requires a human ruling BEFORE an ingest may proceed."

S6. "The census is derived from the constants actually set, never from arithmetic on expectations."

## Log

L1. `08c4ffbe` + merge `e8be99d1`. Exhaustive map: KG 10 deterministic / 3 semantic (`rule-catalog.ts`); wiki 12 deterministic registry entries / 5 deliberately untiered (`rule-threats.ts`). Compile-error proof quoted: TS2741 (`Property '"kg.type-unused"' is missing…`) on KG, TS2322 on wiki; both restored byte-identically (sha256 before = after).

L2. RED legs observed: `expected 3 to be +0` (KG untieredCount), `expected 0 to be greater than 0` (wiki findingsByThreat empty), `broken-wikilink: expected undefined to be 'MEDIUM'`. GREEN: census 4/4, rule-threats 4/4, lint-findings 3/3.

L3. Before/after: wiki `untieredCount 7 → 0`, `{}` → `{MEDIUM:2, LOW:5}`; KG `untieredCount 3 → 0`, `{MEDIUM:1}` → `{LOW:2, MEDIUM:2}`. Σ invariant holds in both. Census triple `[2,5,4]`, `UNTIERED_RULES = []`.

L4. Causal measurement for S5: at HIGH, 66 ingest/api tests failed `expected 200 "OK", got 409 "Conflict"`; flipping the one constant to MEDIUM made the probed suite 6/6 and flipping back reproduced 5 failures (sha256 restored identical).

L5. Golden `sdk.lint.json` regenerated under Manager approval: structural diff = exactly 8 added `threat:"LOW"` keys, no count/message/rule/order change. `retired-parity-payloads.test.ts:205` updated to two legal payload shapes with a non-vacuity requirement.

L6. Gates at commit: tsc 0, typecheck:tests 2212 files 0 regression, typecheck:kg 671 files 0, lint 2308 files 0 regression, fallow:ci/fallow:kg 0/0/0 introduced with changed_files_count 29, broad run 102 files / 536 tests. Certification of `e8be99d1`: 1231 files / 8630 tests / 0 failed / 5 skipped / 10m50s, `1 successful`, real pgvector.
