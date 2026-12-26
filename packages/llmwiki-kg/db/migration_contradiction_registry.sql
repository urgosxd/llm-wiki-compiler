-- ============================================================
-- Migration: the contradiction registry (cases, transitions, acceptances, assessment cache)
-- ============================================================
-- Run once against an existing database, after `schema.sql` and after the tenancy
-- migration, or -- which is what an operator actually does -- let
-- `scripts/apply-schemas.sh` apply it in the order that file registers.
--
--   docker compose exec -T db psql -U aks -d aks -f /path/to/this/file
--
-- MIRRORED FROM `packages/llmwiki-kg/db/schema.sql`, in the same idempotent form and with
-- the same effect. `schema.sql` is the container's own init script, so a fresh volume gets
-- these three tables from it and never runs this file; this file is the upgrade a database
-- that already exists needs. Keep both in step, for the reason `migration_claim_supersession.sql`
-- states: an operator migration the runner never applies is a deployment that silently
-- misses the tables, and a mirror that drifts from its migration is two shapes of one schema.
-- `scripts/schema-parity-check.ts` compares a live database against every registered file and
-- reports the LAST one in apply order as the provider, so drift between the two shows up as a
-- parity failure instead of as a silent difference.
--
-- ## Four tables, four different jobs -- do not fold them together
--
--   contradiction_cases          one row per disagreement, per Stack. Current state only.
--   contradiction_case_transitions  append-only audit: every state change, with its reason.
--   contradiction_acceptances    the evidence-fingerprinted acceptance S4 stales and
--                                re-reports; at most one live acceptance per case.
--   semantic_assessment_cache    the S6 verdict cache: one row per (canonical pair, model,
--                                policy), TOMBSTONED when a claim it pairs changes. Never
--                                deleted, so the instant a verdict stopped counting survives.
--
-- Folding transitions into a `history jsonb` column on the case would make "every transition
-- is recorded with its reason" a property of whatever code remembered to append, instead of a
-- property of the table. Folding the acceptance into the case would lose the `on delete
-- restrict` that makes history undeletable (below).
--
-- ## Cascade on STACK teardown is correct; nothing else cascades
--
-- `contradiction_cases.stack_id` and `contradiction_acceptances.stack_id` are
-- `on delete cascade`, matching the nine pre-existing `stacks(id)` references -- and so is
-- `semantic_assessment_cache.stack_id`, whose rows are answers rather than evidence. The S3 rule
-- "a case is never deleted" constrains the REGISTRY API -- there is no delete path in the
-- store -- not tenant deletion: when an operator physically removes a Stack, its rows go,
-- and a foreign key that refused would make Stack teardown impossible. What must never
-- cascade is a case's own history, and that is where `on delete restrict` is used: see the
-- transition and acceptance tables below.
--
-- ## The state vocabulary is stored lower snake_case, deliberately
--
-- S3 names six states. Their display forms (`Detected`, `Under Review`, `Resolved`,
-- `unresolved`, `false positive`, `reopened`) are the API's business; storage uses the
-- lower-case shape every other closed vocabulary in this schema uses (`valid_scope`,
-- `valid_status`, `valid_evidence_kind`, ...), so a value comparison never depends on case:
--
--   detected        <- S3 `Detected`
--   under_review    <- S3 `Under Review`
--   resolved        <- S3 `Resolved`
--   unresolved      <- S3 `unresolved`
--   false_positive  <- S3 `false positive`
--   reopened        <- S3 `reopened`
--
-- The check is on the storage form, so a caller that passes a display string gets a
-- constraint violation rather than a row nobody can transition out of.
--
-- ## Tenancy: row-level security, the same predicate as every other tenant table
--
-- `migration_rls_tenancy.sql` lists the tables that existed when it was written, so these
-- tables carry their own `enable`/`force`/`policy` triple here, as `kg_evidence` and
-- `kg_classification_log` do at the bottom of `schema.sql`. The predicate is that file's
-- uniform id-only one, unchanged:
--
--   stack_id = nullif(current_setting('app.stack_id', true), '')::uuid
--
-- NULLIF is not decoration: a setting explicitly reset to the empty string would otherwise
-- raise 22P02 on `''::uuid` instead of failing closed. A tenant table without this policy is
-- a cross-tenant read, not a formatting defect.
--
-- `contradiction_case_transitions` carries NO `stack_id`: its tenancy is inherited through
-- `case_id`, and the policy below follows the reference rather than duplicating the column.
-- A duplicated `stack_id` would be a second copy of the same fact that can disagree with the
-- case it belongs to.

-- ------------------------------------------------------------
-- Cases
-- ------------------------------------------------------------
create table if not exists contradiction_cases (
    id uuid primary key default gen_random_uuid(),
    stack_id uuid not null references stacks(id) on delete cascade,

    -- The `cck:` value minted by the ONE derivation in `@repo/foundation`
    -- (`contradictionKey` over `orderClaimPair`'s output). Stored as text, not re-derived,
    -- so a reader never needs the claim payload to recognise a case.
    contradiction_key text not null,

    -- Storage form of S3's state vocabulary; see the mapping in the header.
    state text not null default 'detected',

    -- The assessment that opened the case. `classification` is one of the semantic
    -- assessor's seven classes and `confidence` its score, kept as the assessment recorded
    -- them: neither is a gate, and neither is recomputed here.
    classification text not null,
    confidence real not null,

    -- The pair, in the canonical order `orderClaimPair` produces. Deliberately NOT part of
    -- the unique constraint: the key already encodes the ordered pair.
    claim_a_id text not null,
    claim_b_id text not null,

    detected_at timestamptz not null default now(),
    -- Defaulted here and updated BY THE STORE, not by a trigger: T3 sets it explicitly on every
    -- transition, so the case's timestamp and its transition row are written in one statement.
    updated_at timestamptz not null default now(),

    constraint valid_case_state check (state in
        ('detected', 'under_review', 'resolved', 'unresolved', 'false_positive', 'reopened')),

    -- STACK-SCOPED, NEVER GLOBAL. Two Stacks that contain the same claim identities hold
    -- two different disagreements: a global unique on `contradiction_key` alone would make
    -- the first Stack to accept silence the second Stack's identical disagreement, and the
    -- silencing would be invisible -- the second Stack would simply never report. The
    -- duplicate-prevention this constraint exists for is per tenant.
    constraint unique_case_per_stack unique (stack_id, contradiction_key),

    -- THE REFERENCE TARGET FOR A CHILD THAT ALSO STORES THE TENANT. Redundant with the
    -- primary key as a uniqueness rule, and deliberate: an acceptance carries `stack_id` of
    -- its own, and this is what lets the database refuse an acceptance whose duplicated
    -- tenant disagrees with its case's tenant. Without it the two columns are unrelated
    -- copies and a cross-tenant row is accepted silently.
    constraint unique_case_id_per_stack unique (id, stack_id)
);

-- Cases are read as "this Stack's cases in this state" (an open-case list, a review queue),
-- so the pair is the index. Without it the filter is correct and scans the whole Stack.
create index if not exists idx_cases_stack_state on contradiction_cases (stack_id, state);

-- The pair lookup: "every case whose claim is edge X", which is what a derived mark over a served
-- row reads. `stack_id` leads, exactly as on `idx_assessment_cache_claim_a` / `_b` below, because
-- every read of this registry is already scoped to one Stack. The predicate these serve is TEXT
-- equality against the rendered uuid -- `claim_a_id = ontology_relationships.id::text` -- never a
-- cast on the indexed column.
--
-- MIRRORED FROM `packages/llmwiki-kg/db/schema.sql`, where the same two statements sit beside
-- `idx_cases_stack_state`; keep both in step. They are ALSO declared in
-- `migration_contradiction_case_claim_indexes.sql`, the upgrade an operator runs for a database
-- that already holds the registry, and every copy is `create index if not exists`, so applying the
-- registered file set is a no-op here and no ordering of the two files can fail. Additive on
-- purpose: `idx_cases_stack_state` stays, because replacing it would charge these indexes to every
-- `(stack_id, state)` read.
create index if not exists idx_cases_claim_a on contradiction_cases (stack_id, claim_a_id);
create index if not exists idx_cases_claim_b on contradiction_cases (stack_id, claim_b_id);

-- ------------------------------------------------------------
-- Transitions: append-only, and undeletable by construction
-- ------------------------------------------------------------
create table if not exists contradiction_case_transitions (
    id uuid primary key default gen_random_uuid(),

    -- `on delete restrict` is DELIBERATE and is how S3's "a case is never deleted" becomes
    -- structural instead of a code convention: a case that has any history cannot be
    -- deleted, by this store or by anything else holding a connection.
    case_id uuid not null references contradiction_cases(id) on delete restrict,

    -- NULL only for the opening transition, which is the one change that has no
    -- predecessor state.
    from_state text,

    to_state text not null,

    -- Every transition is recorded WITH its reason. The check makes an empty reason
    -- unrepresentable rather than merely discouraged: a transition log that says "state
    -- changed" is the failure S3 exists to prevent. btrim, not `<> ''`, so a whitespace-only
    -- reason is rejected too.
    reason text not null,

    recorded_at timestamptz not null default now(),

    constraint valid_transition_from_state check (from_state is null or from_state in
        ('detected', 'under_review', 'resolved', 'unresolved', 'false_positive', 'reopened')),
    constraint valid_transition_to_state check (to_state in
        ('detected', 'under_review', 'resolved', 'unresolved', 'false_positive', 'reopened')),
    constraint transition_reason_not_blank check (btrim(reason) <> '')
);

-- The audit is read one case at a time, newest first.
create index if not exists idx_case_transitions_case
    on contradiction_case_transitions (case_id, recorded_at desc);

-- ------------------------------------------------------------
-- Acceptances: the S4 record, one live per case
-- ------------------------------------------------------------
create table if not exists contradiction_acceptances (
    id uuid primary key default gen_random_uuid(),

    -- The pair, not the case alone. `on delete restrict` for the same reason as the
    -- transition table: an acceptance is evidence that a human closed a case, and deleting the
    -- case must not erase it. The COMPOSITE reference is what makes the duplicated `stack_id`
    -- below unable to disagree with its case -- the database validates both columns against
    -- `contradiction_cases (id, stack_id)` in one check, so an acceptance naming another
    -- tenant's case is refused with 23503 instead of occupying that case's single
    -- live-acceptance slot and silencing another Stack's finding.
    case_id uuid not null,
    stack_id uuid not null references stacks(id) on delete cascade,

    -- S4's evidence identity set and its fingerprint. The set is stored sorted and deduped
    -- by the writer; the fingerprint is derived from it, so a changed set is visible as a
    -- changed fingerprint and the acceptance re-reports.
    evidence_ids jsonb not null,
    evidence_fingerprint text not null,

    accepted_at timestamptz not null default now(),

    -- The column holds a SET, so anything but an array is a shape the reader would have to
    -- guess at. Same style as `valid_ontology_is_object` on `stacks`.
    constraint valid_acceptance_evidence_ids check (jsonb_typeof(evidence_ids) = 'array'),

    -- THE TENANT CHECK. `stack_id` is duplicated from the case on purpose (the policy needs a
    -- local column, and reads take the tenant without a join), and this reference is what keeps
    -- the copy honest: case and tenant are validated together or not at all.
    constraint contradiction_acceptance_case_tenant_fkey
        foreign key (case_id, stack_id) references contradiction_cases (id, stack_id)
        on delete restrict,

    -- One live acceptance per case. The staleness rule is expressed by replacing or
    -- invalidating that row, never by appending a second live one that a reader might pick
    -- the wrong side of.
    constraint unique_acceptance_per_case unique (case_id)
);

-- ------------------------------------------------------------
-- Assessment cache: the S6 verdict, keyed on pair, model and policy
-- ------------------------------------------------------------
-- The tuple (stack_id, contradiction_key, model_version, policy_version) IS the cache key, and it is
-- the unique slot: a second row for the same tuple would be two answers to one question with no way
-- to choose between them. Each component is there for a reason a later "simplification" would erase:
-- the Stack because one tenant's verdict is not another's; the `cck:` because it is the identity a
-- case is opened under, minted by the ONE derivation in `@repo/foundation`; the model because a
-- different model holds a different opinion; the policy version because a moved threshold makes the
-- stored answer an answer to a question nobody asks any more.
--
-- ALL FOUR STATEMENTS BELOW ARE IDEMPOTENT, which L4 makes non-negotiable for anything that touches
-- an existing database: `create table if not exists` is safe HERE because the table is NEW (no
-- database holds an older shape of it), `create index if not exists` likewise, `enable`/`force row
-- level security` are idempotent by nature, and the policy is made idempotent by the
-- `drop policy if exists` immediately before `create policy`, the pattern every tenant table in this
-- repository uses. Nothing here alters the three tables that already exist.
--
-- `invalidated_at` IS A TOMBSTONE, NEVER A DELETE. S3 says a case is never deleted, and the
-- registry's own source guard (`ts/src/core/registry/graph-immutability-sources.test.ts`) refuses a
-- `delete` in its modules; a tombstone is also the only form that keeps the audit trail, because it
-- answers WHEN a verdict stopped counting. Every cache hit requires `invalidated_at is null`, so a
-- tombstoned row can never be served as an answer.
--
-- The two claim ids are stored in CANONICAL order (`orderClaimPair`), which is what makes S6's
-- "only the affected assessments" decidable: invalidation takes the changed claim ids and tombstones
-- exactly the rows whose `claim_a_id` or `claim_b_id` is one of them.
create table if not exists semantic_assessment_cache (
    id uuid primary key default gen_random_uuid(),
    stack_id uuid not null references stacks(id) on delete cascade,

    -- The `cck:` over the canonical pair: the same identity a case is opened under.
    contradiction_key text not null,

    -- The pair this row assessed, in canonical order. Part of no uniqueness rule of its own -- the
    -- key already encodes the ordered pair -- but it is what invalidation matches on.
    claim_a_id text not null,
    claim_b_id text not null,

    model_version text not null,
    policy_version text not null,

    -- The assessment, as the assessor produced it.
    classification text not null,
    confidence real not null,
    recommendation text not null,
    explanation text,
    evidence_ids jsonb not null,

    computed_at timestamptz not null default now(),

    -- NULL means the verdict still counts; a timestamp is when it stopped counting.
    invalidated_at timestamptz,

    -- A set, so anything but an array is a shape the reader would have to guess at.
    constraint valid_cache_evidence_ids check (jsonb_typeof(evidence_ids) = 'array'),

    -- The two closed vocabularies the read path hands back as an assessment. A cached value outside
    -- them would be SERVED as a verdict nothing can interpret, so the database refuses it at the
    -- write instead of leaving it for the reader to trip over. The classification list is the WHOLE
    -- eight-member union (`core/semantic/types.ts`);
    -- `migration_contradiction_cache_classification.sql` widens the same CHECK on a database that
    -- applied the earlier seven-value version, and `schema.sql` mirrors this block.
    constraint valid_cache_classification check (classification in
        ('compatible', 'equivalent', 'direct_contradiction', 'temporal_change', 'context_mismatch',
         'partial_conflict', 'inverted_ordering', 'insufficient_information')),
    constraint valid_cache_recommendation check (recommendation in
        ('no_action', 'preserve_both', 'investigate', 'propose_supersession', 'human_review')),

    constraint unique_assessment_per_key
        unique (stack_id, contradiction_key, model_version, policy_version)
);

-- Invalidation is `claim_a_id in (...) or claim_b_id in (...)`, so the two claim columns carry the
-- index. Without them one changed claim scans the Stack's whole cache.
create index if not exists idx_assessment_cache_claim_a
    on semantic_assessment_cache (stack_id, claim_a_id);
create index if not exists idx_assessment_cache_claim_b
    on semantic_assessment_cache (stack_id, claim_b_id);

-- ------------------------------------------------------------
-- Tenancy
-- ------------------------------------------------------------
alter table contradiction_cases enable row level security;
alter table contradiction_cases force row level security;
alter table contradiction_case_transitions enable row level security;
alter table contradiction_case_transitions force row level security;
alter table contradiction_acceptances enable row level security;
alter table contradiction_acceptances force row level security;
alter table semantic_assessment_cache enable row level security;
alter table semantic_assessment_cache force row level security;

drop policy if exists tenant_isolation on contradiction_cases;
create policy tenant_isolation on contradiction_cases
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- The single-column predicate here is BACKED BY THE DATABASE, not by convention: the composite
-- `contradiction_acceptance_case_tenant_fkey` makes `stack_id` unable to disagree with its
-- case's tenant, so checking this column is checking the case's tenant. The duplicated column
-- exists because reads take the tenant without a join; the reference is why it cannot drift.
drop policy if exists tenant_isolation on contradiction_acceptances;
create policy tenant_isolation on contradiction_acceptances
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);

-- Transitions have no `stack_id` of their own, so tenancy follows the case rather than
-- duplicating a column that could drift from it. The predicate is the SAME uniform one, just
-- applied to the owning case: the setting is still what decides, still through NULLIF, so an
-- unbound session still sees nothing rather than everything.
drop policy if exists tenant_isolation on contradiction_case_transitions;
create policy tenant_isolation on contradiction_case_transitions
    using (exists (
        select 1 from contradiction_cases
        where contradiction_cases.id = contradiction_case_transitions.case_id
          and contradiction_cases.stack_id = nullif(current_setting('app.stack_id', true), '')::uuid
    ));

-- The cache carries its own `stack_id`, so the uniform id-only predicate applies unchanged: a
-- session bound to one Stack can neither read nor tombstone another Stack's assessments.
drop policy if exists tenant_isolation on semantic_assessment_cache;
create policy tenant_isolation on semantic_assessment_cache
    using (stack_id = nullif(current_setting('app.stack_id', true), '')::uuid);
