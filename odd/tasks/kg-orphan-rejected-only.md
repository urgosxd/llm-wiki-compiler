# kg-orphan-rejected-only

A third connectivity state for the KG orphan rule: an entity whose every edge the ontology refused is reported, instead of silently counting as connected. Base 4473173c; merged 1f2caf43.

## Specs

S1. "Three mutually exclusive states: 1. connected by at least one `accepted` edge → no finding; 2. no edge at all → `kg.orphan-entity`; 3. has edges but NONE accepted → a NEW rule id — the state that today produces silence."

S2. "The three states must PARTITION: `kg.orphan-entity` + new rule == every live entity with no `accepted` edge. Nothing may fall in two states, and nothing may fall in none."

S3. "The finding's `subject`/`message` must name the entity and say plainly that its only connections were refused by the ontology. It must NOT say the entity is unconnected — it is connected, by claims the ontology rejects."

S4. "Do not filter by verdict anywhere else" — the population keeps no verdict filter; the verdict decides only which of the two rules speaks.

## Log

L1. `3bb1f412` + merge `1f2caf43`. New id `kg.orphan-entity-rejected-only` (catalog convention `kg.<subject>-<qualifier>`), severity `warning`, tier `deterministic`, threat undeclared at that commit (later declared MEDIUM by the tier-map unit). Message: `entity "<name>" is connected only by relationships this ontology rejected`.

L2. RED observed at base: `expected [] to deeply equal [ { …(8) }, { …(8) } ]`, `expected '' to contain 'connected only by relationships this …'`, partition `expected [ 'Lonely Ledger' ] to deeply equal [ 'Lonely Ledger', …(2) ]` — 3 failed | 6 passed. GREEN: 9/9; 45/45 over the 7 touched suites.

L3. Partition asserted cover+disjoint over a six-entity fixture incl. an accepted+refused mixed node that falls in neither list.

L4. Impact, measured: 54 distinct (fixture Stack, entity) pairs across 13 existing fixture Stacks move from silence to the new finding — an upper bound, the measurement window overlapped a sibling agent.

L5. Registered in four places in the same commit: `accept-finding.ts` RuleId union + RULE_ANCHORS, `rule-axis-binding.ts` declared absence, both docs tables; rule counts 12→13.
