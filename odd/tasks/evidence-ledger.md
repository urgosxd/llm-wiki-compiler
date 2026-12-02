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
