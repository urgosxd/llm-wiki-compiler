-- ============================================================
-- Migration: the contradiction verdicts, one row per BILLED evaluation
-- ============================================================
-- Run once against an existing database, after `schema.sql` and after
-- `migration_contradiction_findings.sql`, or -- which is what an operator actually does -- let
-- `scripts/apply-schemas.sh` apply it in the order that file registers.
--
--   docker compose exec -T db psql -U aks -d aks -f /path/to/this/file
--
-- MIRRORED FROM `packages/llmwiki-kg/db/schema.sql`, in the same idempotent form and with the same
-- effect. `schema.sql` is the container's own init script, so a fresh volume gets this table from
-- it and never runs this file; this file is the upgrade a database that already exists needs. Keep
-- both in step, for the reason `migration_contradiction_findings.sql` states, and note that
-- `scripts/schema-parity-check.ts` compares a live database against every registered file, so drift
-- between the two shows up as a parity failure instead of as a silent difference.
--
-- ## Why a SIBLING table and not a flag on `kg_contradiction_findings`
--
-- The findings table holds CONCLUSIONS. A candidate the severity gate rejected produced no
-- conclusion, so recording it there would mean a row that is not a finding in a table every reader
-- treats as findings: `list_contradictions` serves those rows, the flow's `contradiction_cases`
-- operation names them, and `accept_finding` accepts one by id. A boolean column saying "this row is
-- not really a finding" would push that condition into every one of those readers, and the first one
-- that forgot would answer a withheld candidate as a contradiction somebody has to resolve.
--
-- An evaluation is a different thing from a finding, and a different table is how a schema states a
-- different thing. `kg_contradiction_verdicts` holds ONE ROW PER BILLED EVALUATION, whether or not it
-- became a finding, so the two facts never share a row and no reader has to ask which kind of row it
-- is holding.
--
-- ## Why `candidate_key` is the idempotency mechanism
--
-- Every candidate carries a stable key of its own: `stackId|subject|predicate|objectA|objectB` for
-- an edge pair (`core/contradiction/candidates.ts`) and `stackId|kind|left|right` for a node pair
-- (`core/contradiction/node-candidates.ts`), both order-independent. `(stack_id, candidate_key)` is
-- therefore the conflict target, and a re-evaluation UPDATES the row it already has instead of
-- appending a second one -- the same discipline, and the same primary-key shape, as the findings
-- table one file over. The Stack is part of the key for the reason `kg_finding_acceptances` states:
-- two Stacks holding one candidate key hold two evaluations.
--
-- ## What each column means, and why the judgement columns are NULLABLE
--
--   kind             which pass produced it: `edge-pair`, `node-node` or `node-ontology`
--   rule             the finding rule that pass would have raised (`kg.semantic-*`), so a client
--                    reads a verdict through the same vocabulary it reads a finding through
--   classification   the arm the model chose, verbatim
--   severity_band    the band it named (`none` .. `critical`), its own word rather than a number, so
--                    `core/semantic/questions.ts` stays the only scale
--   confidence       the vendor's confidence in the classification, verbatim
--   sufficiency      the vendor's own answer to the sufficiency question, verbatim
--   explanation      the assessor's DETERMINISTIC sentence (guards' basis and band), never prose
--   became_finding   whether THIS evaluation was kept by the severity gate
--   finding_id       the stored `kgf:` id when it was kept, and NULL when it was withheld
--
-- All five judgement columns are NULLABLE with NO default, because absence is honest and a zero is
-- not: a verdict whose answer carried no band was never asked the question, and 0 would read as an
-- answer nobody gave. There are no CHECK constraints, exactly as the findings table carries none:
-- the vocabulary lives in a closed TypeScript union (`core/lint/contradiction-verdict-store.ts`) and
-- a constraint over live rows is a migration failure waiting for the first unexpected value.
--
-- ## Why a SKIPPED candidate has no row here
--
-- This table records what was PAID for. The heuristics that run before a request -- an undeclared
-- class, a multi-valued predicate, an empty change set, the pair ceilings -- never billed anything, so
-- no model judged those candidates and they must not appear as evaluations. "We paid and this is what
-- came back" and "we never asked" are different facts, and the counter that reports the second one is
-- `suppressed` on the assessment outcome, not a row here.
--
-- ## `runs`, `first_seen_at` and `last_seen_at`
--
-- A re-evaluation moves `last_seen_at` and increments `runs`, and it must never move `first_seen_at`:
-- when the engine first judged this candidate is history, exactly as it is for a finding.
--
-- ## Nothing here alters an existing table
--
-- `create table if not exists` on a table no database holds, and the tenancy triple below, which is
-- idempotent by nature. No `alter table`, no column type change, no backfill and no data rewrite:
-- re-running this file on an up-to-date database is a no-op.
--
-- No extra index: every read and every write is `stack_id = ...`, and the primary key's first column
-- serves that prefix.
create table if not exists kg_contradiction_verdicts (
    stack_id uuid not null references stacks(id) on delete cascade,
    candidate_key text not null,
    kind text not null,
    rule text not null,
    classification text,
    severity_band text,
    confidence real,
    sufficiency real,
    explanation text,
    became_finding boolean not null default false,
    finding_id text,
    runs integer not null default 1,
    first_seen_at timestamptz not null default now(),
    last_seen_at timestamptz not null default now(),
    primary key (stack_id, candidate_key));

-- ------------------------------------------------------------
-- Tenancy
-- ------------------------------------------------------------
-- `migration_rls_tenancy.sql` lists the tables that existed when it was written, so this table
-- carries its own `enable`/`force`/`policy` triple here, as its sibling findings table does. The
-- predicate is that file's uniform id-only one, unchanged:
--
--   stack_id = nullif(current_setting('app.stack_id', true), '')::uuid
--
-- A missing binding fails CLOSED, which is why the store binds `app.stack_id` before it writes or
-- reads, and FORCE matters because the application connects as the table OWNER in some deployments.
alter table kg_contradiction_verdicts enable row level security;
alter table kg_contradiction_verdicts force row level security;

drop policy if exists tenant_isolation on kg_contradiction_verdicts;
create policy tenant_isolation on kg_contradiction_verdicts
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- ------------------------------------------------------------
-- The claim anchor: WHICH two claims a judgement was about
-- ------------------------------------------------------------
-- A verdict records what a judgement was about, and for the relationship pass that is two
-- `ontology_relationships` rows. `claim_a_id` / `claim_b_id` hold their ids, filled at the write
-- site from the candidate's own two edges; the two node passes write NULL for both, because a node
-- verdict's subject is an entity or a `class:<Name>` literal and not a claim at all.
--
-- NULLABLE on purpose: every row written before the anchor existed has no referent and a backfill is
-- not authorized, so `not null` would fail on those rows or force an invented claim id. NO foreign
-- key, also on purpose: a verdict must outlive the edge it judged -- `on delete cascade` would erase
-- the record of a judgement when the asserted row is retired, and `on delete restrict` would block
-- retiring a contradicted edge, which is what the retirement path exists to do. `finding_id` above
-- is bare `text` for the same family of reasons. A NULL anchor is a FACT about the row, rendered as
-- UNKNOWN by the reader (`core/lint/contradiction-verdict-store.ts`), never as an absent claim.
--
-- The two indexes serve the derived mark's per-row "which verdicts judged this" lookup, and both
-- lead with `stack_id`: the same shape, and the same reason, as `idx_cases_claim_a` /
-- `idx_cases_claim_b` on `contradiction_cases`.
--
-- MIRRORED FROM `packages/llmwiki-kg/db/schema.sql`, where the same four statements sit beside this
-- table's own RLS block; keep both in step. `migration_contradiction_verdict_claim_anchor.sql` is the
-- UPGRADE for a database that predates these columns, and it stays its own file because a migration
-- an operator already ran is never rewritten. This file must carry the same shape, or a fresh
-- database that applies only the registered file set would reach a `kg_contradiction_verdicts`
-- without them -- which is the drift `test/schema/kg-contradiction-findings-mirror.test.ts` refuses.
alter table kg_contradiction_verdicts add column if not exists claim_a_id text;
alter table kg_contradiction_verdicts add column if not exists claim_b_id text;

create index if not exists idx_verdicts_claim_a on kg_contradiction_verdicts (stack_id, claim_a_id);
create index if not exists idx_verdicts_claim_b on kg_contradiction_verdicts (stack_id, claim_b_id);
