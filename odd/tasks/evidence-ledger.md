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
- **How** - name the path (a table, a row key, a container, a port), not the suspicion.

Re-running is **not** the arbiter. It is the fallback for the case where reachability cannot be
established.

Mechanism-classification is **durable**, because it is a property of the assertion: a `toEqual`
over a record produced in memory cannot gain a member from inherited rows; inheritance changes
what exists in a database, it cannot add a key to an object literal. "Re-ran alone and went green"
is **ephemeral** - true of one moment, re-derivable by nobody, and it decays the moment the
harness changes.

**The column is mandatory, not merely better.** Containers are reused **across runs**, so the
affected window is **unbounded in time**: evidence from yesterday can sit under today's green. A
rule that asks "did anything overlap" **cannot see that**. A rule that asks "can this assertion be
reached by the shared database" can.

## The durable fix, re-costed: switch, do not build

An isolated per-run database **already exists** (`per-run-database.ts`) and is **not the default**,
and the shared database is **never reset**. So the work is not building isolation: it is switching
to the one that exists, plus a reset on setup - far cheaper than the price this was originally
registered at.

**Predicted first consequence.** Because the database is never reset, some currently-green tests
may be green **because of** inherited rows. Flipping the default **will turn them red, and those
reds are pre-existing false greens being exposed, not regressions introduced.** Read that before
reading the wave.

**Lifting condition.** When that switch lands, the serialization rule is retired with it.
