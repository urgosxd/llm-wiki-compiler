# Evidence rules for this project

## A green over inherited rows is the same defect as a green over zero compared files

This sentence is the reason `unknown` is a legitimate cell in an evidence ledger and not an
admission. The next session will reach for a green unless this sentence is where it looks.

## A red under contention is not a finding. A green over inherited rows is not evidence.

Contention between two runners produces false reds. Dirty inheritance produces false reds **and
can produce false greens** - a test asserting "at least one row exists", or a count the previous
run's leftovers satisfy, passes for a reason unrelated to the code.

**The only discharge is a declared reset.** Without one, a run is not evidence, however green.

## Consequences already learned the hard way here

- a `fallow:ci` that compared zero files is not a pass;
- a proof that compares a commit to itself is not a proof;
- a green over rows nobody declared is not evidence.

In each case the label is the deliverable, not the exit code.

## Reachability is the column that decides

Every assertion gets one question before its result counts: **can the shared resource reach it -
yes, no, or how?**

- **No** - the red is real regardless of scheduling, and needs no isolation.
- **Yes** - isolate it, or the run is **suspect**.
- **The question is not "is it scoped" but: can a row belonging to a different tenant change this assertion's outcome?** It is answerable without knowing anything about scheduling, and it is a property of the assertion and its read path, so it survives every harness change.

Re-running is **not** the arbiter. It is the fallback for the case where reachability cannot be
established.

Mechanism-classification is **durable**, because it is a property of the assertion: a `toEqual`
over a record produced in memory cannot gain a member from inherited rows; inheritance changes
what exists in a database, it cannot add a key to an object literal. "Re-ran alone and went green"
is **ephemeral** - true of one moment, re-derivable by nobody, and it decays the moment the
harness changes.

**The column is mandatory, not merely better.** Containers **can be** reused **across runs** when a
run enables reuse, so for those runs the affected window is **unbounded in time**: evidence from
yesterday can sit under today's green. A rule that asks "did anything overlap" **cannot see
that**. A rule that asks "can this assertion be reached by the shared database" can.

## Durable fix, registered

The isolated per-run database **exists and is already the path most suites take**
(`kg-postgres.ts:77` `perRunDatabase()`, `per-run-database.ts:570-587` creates and drops a
fresh database per suite). What remains is the residue:

**Suites that resolve through `testDatabaseUrl()`** reach ONE database named `test` that nothing
resets, and a run that explicitly enables reuse adopts the container an earlier run left behind
(`test/fixtures/testcontainers-postgres.ts:74-100`; an UNSET switch means no adoption at all - the
run starts its own container and replays the schema). `test/dimensions/harness-lifecycle.ts:17,42`
is a literal consumer.

Work: **audit which suites resolve through `testDatabaseUrl()` and either move them to
`perRunDatabase()` or make them reset.**

Predicted consequence, scoped to that residue: moving those suites may turn currently-green
tests red, and those reds are **pre-existing false greens being exposed, not regressions
introduced**. Scope the prediction to the residue - a wider claim overstates it and will be
falsified by the first suite that was already isolated.

Lifting condition: when that lands, **the serialization rule is retired with it.**

**A registration is only as good as the cell under it.** The first version of this section was
filled by inference where evidence was owed, and it prescribed switching a default that was
already the default. Where a cell is unknown, write `unknown` - the first section of this page is
the reason that is a legitimate cell and not an admission.
