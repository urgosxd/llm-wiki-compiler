# Evidence rules for this project

## A green over inherited rows is the same defect as a green over zero compared files

The heading above is the rule, not a slogan: `unknown` is a legitimate cell in an evidence ledger
and not an admission. The next session will reach for a green unless the rule is where it looks.

## A red under contention is not a finding. A green over inherited rows is not evidence.

Contention between two runners produces false reds. Dirty inheritance produces false reds **and
can produce false greens** - a test asserting "at least one row exists", or a count the previous
run's leftovers satisfy, passes for a reason unrelated to the code.

**The only discharge is a declared reset.** Without one, a run is not evidence, however green.

## Consequences already learned the hard way here

- a `fallow:ci` that compared zero files is not a pass;
- a proof that compares a commit to itself is not a proof;

In each case the label is the deliverable, not the exit code.

## Reachability is the column that decides

Every assertion gets one question before its result counts: **can the shared resource reach it -
yes, no, or how?** Ask the tenant form, because it needs no history:

**The question is not "is it scoped" but: can a row belonging to a different tenant change this
assertion's outcome?** It is answerable without knowing anything about scheduling, and it is a
property of the assertion and its read path, so it survives every harness change.

- **No** - the red is real regardless of scheduling, and needs no isolation.
- **Yes** - isolate it, or the run is **suspect**.
- **How** - name what would have to be true for a foreign row to reach it: the scoping expression
  the assertion reads through, or the fixture key it queries by.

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

Work: **audit which suites resolve through `testDatabaseUrl()`, then bucket each one.**

- **(a) consumes the shared URL and is about the shared URL** - keep it, and say why:
  `test/dimensions/harness-lifecycle.ts` tests the harness, and moving it to a per-run database
  would leave it unable to test the thing it exists for.
- **(b) consumes it by inheritance or copy-paste** - move it.
- **(c) could move but depends on cross-suite state** - reset it, or investigate what it actually
  asserts.

Two buckets would have quietly broken the harness's own test, which is the kind of fix that looks
like progress and removes a detector.

Predicted consequence, scoped to that residue: moving those suites may turn currently-green
tests red, and those reds are **pre-existing false greens being exposed, not regressions
introduced**. Scope the prediction to the residue - a wider claim overstates it and will be
falsified by the first suite that was already isolated.

Lifting condition: when that lands, **the serialization rule is retired with it.**

**A registration is only as good as the cell under it.** The first version of this section was
filled by inference where evidence was owed, and it prescribed switching a default that was
already the default. Where a cell is unknown, write `unknown` - the first section of this page is
the reason that is a legitimate cell and not an admission.

**A supervisor's re-cost is also a cell, and this one was filled by inference.** Taken literally,
"switch to the per-run database that already exists" sends someone to fix a working module, find
nothing wrong, and conclude the finding was noise. At that level the errors multiply, because
instructions get executed rather than tested: a worker's bad inference is caught by the next read,
a supervisor's is carried out.

## The fail-before standard: an implementer's red is a rehearsal

An implementer's own reproduction is a **rehearsal**: it knows exactly which line to revert, so the
reproduction is **co-designed with the claim**. The citable form is a **verifier reproducing it in a
scratch worktree at the pinned base, with only the committed test file overlaid**.
Reproduce it as: an independent verifier, in a
scratch worktree at **`6d3a8339`** (pinned: it is in `main`'s ancestry and therefore cannot be
rewritten by a rebase of this branch), with **only
`test/services/ingest-job-lint-by-dimension.test.ts`** overlaid from **`92cffbfc`**; reds at
**`:211 :270 :403 :472`** plus the key-set pin at **`:516`**; **5 failed, 7 passed, exit 1** - the
verifier's numbers, not the implementer's.

Future sequence evidence requires that form. The implementer's own attempt counts only as a
rehearsal.
