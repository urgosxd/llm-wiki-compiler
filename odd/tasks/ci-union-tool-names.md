# The CI image gate's union record, brought back to the set the image serves

Branch `fix/ci-union-tool-names`, base `main` = `fd0f7ae506a5d2aa714c5e83fa00883b7b60d448`.

## Specs

### S1 — `UNION_TOOL_NAMES` equals the set the image actually serves

Quoted verbatim from the assignment:

> UNION_TOOL_NAMES equals the set the image actually serves.

Binding consequence: every name in the array is one the built image was observed to advertise, and every name the image advertises is in the array. A name adopted from a list, a registry grep or another record is not evidence — the measurement is the running container. Quoted verbatim, the constraint that makes this non-negotiable:

> Do not add a name to the CI list that you have not observed the image serve.

### S2 — The check must FAIL when a served name is absent from the record

Quoted verbatim from the assignment:

> the check must FAIL when a served name is absent from the record (bidirectional set equality), not pass on presence alone.

Binding consequence: the comparison runs in both directions. `image ⊇ record` alone is satisfied by a record that has drifted behind the image, which is precisely how the 21-name record stayed green against 25 served tools. Quoted verbatim, the reason the second direction is the point:

> That second half is the point - a list that cannot fail is documentation, not a gate.

### S3 — A Docker-free test guards the third copy against drift

Quoted verbatim from the assignment:

> a Docker-free test guards the third copy of the record against drift, comparing it to EXPECTED_UNION_TOOLS only.

Binding consequence: `test/artifact/docker-images-check-union-record.test.ts` parses the shell array and compares it to `EXPECTED_UNION_TOOLS` as sorted sets. It does not compare against the MCP registries (`test/mcp/union-inventory-matches-registries.test.ts` already owns that claim), it does not assert shell implementation strings, and it never invokes Docker, the network, a child process or git history. A parse that silently yields `[]` fails instead of passing vacuously.

### S4 — Recorded, not fixed: the root image build breakage keeps the gate unreachable in CI

Recorded plainly, in the assignment's own terms:

> Dockerfile:84 RUN pnpm install --frozen-lockfile precedes :87 COPY scripts ./scripts, and root package.json:47 prepare runs node scripts/hooks-wiring.ts, which is absent because .git is dockerignored (.dockerignore:22); the root image build therefore exits 1 at base fd0f7ae. ci.yml:179 is red on main before any union assertion runs, so the gate made falsifiable by this change cannot yet run in CI. Out of scope here; separate unit.

Binding consequence: nothing in this slice touches `Dockerfile` or `package.json`. The breakage is recorded so the next unit starts from a known cause, not from a rediscovery.

### S5 — Scope: the script, one new test, this document; no product surface

Quoted verbatim, the boundary of the assignment:

> Do not touch test/mcp/union-inventory.ts, the served union, mcp/tools.ts, or any MCP schema. You are fixing the CI check's record, not the product.

and

> No --no-verify anywhere. Do not weaken any existing assertion in that script.

The allowed file set is exactly `.github/scripts/docker-images-check.sh`, `test/artifact/docker-images-check-union-record.test.ts` and this document. Push and pull requests stay the owner's action.

## Tasks

- T1 — `UNION_TOOL_NAMES` raised to the 25 image-measured names and the presence loop replaced by bidirectional set equality — S1, S2 — route: gentle-ai-worker — commit 1 (`fix(ci): …`)
- T2 — this document: specs, task record and evidence log — S1-S5 — route: gentle-ai-worker — commit 1 (`fix(ci): …`)
- T3 — `test/artifact/docker-images-check-union-record.test.ts`, the Docker-free guard on the third copy — S3 — route: gentle-ai-worker — commit 2 (`test(ci): …`)
- T4 — the root image build breakage recorded, not fixed — S4 — route: gentle-ai-worker — commit 1 (`fix(ci): …`)

## Log

### L1

The Manager's assignment excerpt, verbatim and complete:

```
'.github/scripts/docker-images-check.sh:90-95 holds UNION_TOOL_NAMES with 21 names. It is genuinely consumed: read at :241, called at :319, and run from .github/workflows/ci.yml:179. The served union is 25 names ... So the CI list is 4 names behind - graph_health, kg_maintenance, list_findings, list_link_candidates - and the presence-only loop cannot fail on them.'
```

### L2 — What the image serves, measured, not copied

The served set was established from a real container, not from a list: `Dockerfile` built into an image, then one stdio session through `docker run --interactive --rm` (`initialize`, its `initialized` notification, `tools/list`), with the names parsed out of the `id:2` reply. The reply carried **25 names, no duplicates**.

The build context was a `mktemp -d` copy of this tree with exactly one line removed — root `package.json:47 prepare` — because of the build breakage recorded in S4/L4. Source, registries and `Dockerfile` were otherwise byte-identical to base (Dockerfile sha256 `eb4f105b…`). Evidence: `result:ci-union-tool-names#1`; independently reproduced by `result:verify-ci-union-check#1` (`COUNT=25`, no duplicates, separate probe image).

### L3 — The three-way reconciliation, and which record was wrong

Three records describe one fact: what the image serves (25, measured), `EXPECTED_UNION_TOOLS` (25), and `UNION_TOOL_NAMES` in the CI script (21 before this change). The measured set, the inventory and the corrected script list are the same sorted 25-name set — `ci===inv`, `ci===served`, `inv===served`, all true.

So the inventory was right and **the CI script's list was the wrong record**: four names behind (`graph_health`, `kg_maintenance`, `list_findings`, `list_link_candidates`) and structurally incapable of noticing, because it only walked its own entries.

### L4 — The gate could not fail, and now can; the image build keeps it out of CI

The mutation that matters, on the pre-change script: deleting `compile_wiki` from the record left it at **exit 0**, printing "tools/list: all 18 union names present". The same deletion against the post-change script exits **1**, "served but unrecorded: compile_wiki"; a phantom name added to the record exits **1**, "recorded but served nowhere: no_such_tool". An unmodified 25-name record exits **0**. Observed evidence: `result:verify-ci-union-check#1`.

What is NOT proved: that this gate runs in CI today. `Dockerfile:84` installs before `Dockerfile:87` copies `scripts`, and root `prepare` (`node scripts/hooks-wiring.ts`) cannot run without `.git` (`.dockerignore:22`), so the root image build exits 1 at base `fd0f7ae` and `ci.yml:179` is red before any union assertion executes. Recorded as S4; a separate unit fixes it.

### L5 — The third copy now has a Docker-free guard

`test/artifact/docker-images-check-union-record.test.ts` reads `.github/scripts/docker-images-check.sh` as text, parses the `UNION_TOOL_NAMES=( … )` array, and asserts it equals `EXPECTED_UNION_TOOLS` as a sorted set — plus a non-vacuity assertion (non-empty, one entry per expected tool) so a parse that silently produced `[]` fails.

Prove it bites, against the real file: GREEN (unmodified 25-name record) = 2 passed, exit 0; RED after deleting `compile_wiki` from the script's array = 2 failed, exit 1, "served but unrecorded: expected [ 'compile_wiki' ] to deeply equal []"; GREEN again after restoring the name by hand, with `git diff --stat` back to the pre-mutation `64 insertions(+), 30 deletions(-)` and the restored file byte-identical to a pre-mutation copy.

### L6 — Gates, with the observed output

- `pnpm run lint` → exit **0**, "ESLint ratchet: 2161 files scanned; 554 baseline violations in 393 files across 420 rule/file entries; no regression." The triple is unchanged at **554 / 393 / 420**; the scanned-file count moved 2160 → 2161 because this slice adds one file, and no rule/file entry was added.
- `pnpm run typecheck:tests` → exit **0**, "Test type-check: 2070 files checked; 234 baseline diagnostics in 85 files; no regression." The new test enters that ratchet with no new diagnostics.
- `pnpm exec vitest run test/artifact/docker-images-check-union-record.test.ts` → exit **0**, 2 tests passed (see L5 for the mutation RED).
