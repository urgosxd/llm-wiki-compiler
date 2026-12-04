# Block store — report a population, not only its discards

Branch `fix/block-store-consulted-denominator`. `discards` attributes what was DISCARDED and carries no denominator, so four zeros over zero rows read are byte-identical to four zeros over a store that was never asked. This task adds the denominator to the one store whose population the read actually owns, and corrects every copy of the contract text that told a consumer an empty `blocks` was the whole story.
Every S below quotes the Manager's wording verbatim; the Log carries the consumer report verbatim and the decisions taken before implementation started.

## Specs

**S1 — three cases, distinguishable by measurement, never by a constant.**

```
S1 — three cases, distinguishable by measurement, never by a constant. The response must let a consumer tell apart, from the payload alone: (i) the store was consulted and holds zero rows for this stack; (ii) the store was consulted, holds rows, and they were all attributed away; (iii) the read failed. No fixed string, no boolean flag welded on: each must fall out of counts actually read.
```

**S2 — every store carries a population, not only its discards.**

```
S2 — every store carries a population, not only its discards. Each store's report gains the rows considered and the rows returned, and the existing per-reason discards must partition `considered - returned` exactly, with no bucket named "other". An unreconciled partition is the same defect one level down.
```

**S3 — the tool contract text that lied gets corrected.**

```
S3 — the tool contract text that lied gets corrected. Find it (it is in the MCP tool description and possibly HTTP docs), quote it, and correct it to match what the payload now proves.
```

**S4 — additions only.**

```
S4 — additions only. The four discard key names stay, spelled and shaped as they are. Do not rename, remove or re-nest anything an existing consumer reads. `vector_missing` keeps meaning "row exists with a NULL vector". `block-search-unavailable` keeps meaning "the read failed", and it must still be visible even when every count is zero.
```

**S5 — a pin that can tell its two sides apart.**

```
S5 — a pin that can tell its two sides apart. A stack with zero block rows and a stack whose rows are all attributed away must produce different payloads, asserted by a test that fails if the new field is present but constant.
```

## Tasks

- T1 — this document: specs S1-S5 quoted, the consumer report verbatim, the Manager's decisions as constraints. Route: inline. Commit: `ebb9a94c` (commit 1, `docs(odd)`).
- T2 — S1, S2, S5: `StorePopulation` + `SearchStorePopulations` in `utils/search-discards.ts`, `population` on the block read's every return path, `population` forwarded by `retrieval.ts`, emitted as a SIBLING of `discards` by the MCP payload and forwarded by the SDK facade. Four-state pins written first, RED observed on 12 cases before any source edit. Route: inline, test-first. Commit: `8356ea13` (commit 2, `fix(search)`).
- T3 — S3, S4: the false MCP description sentence, the stale `SearchSelection.blocks` docstring, the `withBlockHits` docstring that admitted the limitation this change removed, every `docs/` copy of the claim, and the three doc-comments that enumerate the envelope with four keys; plus the S4 regression pin. Route: inline. Commit: `954357cc` (`docs(search)`). REJECTED by independent verification — see L2.
- T4 — F1, F2, F3 of L2: the fifth empty-`blocks` situation stated in every copy of the state table, `returned` declared as "admitted to ranking", the invented caller `limit` replaced by the fixed top-K constant, and the stale envelope comment refreshed; plus two PRESERVE pins (not REDs: the change is prose). Route: inline. Commit: `d7ebb9c7` (`docs(search)`).
- T5 — F1's overcorrection and the leftover "four": the consumer-facing count corrected to five, and every copy of the "not a bijection / cannot deny" claim replaced by the identification `blocks: []` with `returned > 0` is state (v). Route: inline. Commit: commit 5 (`docs(search)`); a commit cannot name itself.

Slice boundary: commit 2 (`8356ea13`) closes the behaviour slice — 614 authored changed lines across commits 1 and 2, which is past the ~400-line reviewable slice. Commit 3 is prose and pins only, so it is the smaller second slice rather than a mixed one.

Reported gap, not delivered work: C2's `page_body` and `search_index` denominators. Both report `null`/`null` because this read owns no candidate population for them, which is stated in prose at the field and in the corrected contract text.

Structural finding, stated and not fixed: this repo has no exhaustiveness aid for the envelope (no `Record<keyof SearchSelection, …>`, no `satisfies` on `SearchPagesPayload`), so a hand-built payload literal that forgets a member is a silent trim only a test catches.

## Log

L1 — the consumer's report, verbatim (2026-12-04, production install):

> El contrato del tool dice que `blocks` está siempre presente y viene vacío cuando (a) nada coincidió, (b) este proyecto no mantiene índice de bloques, o (c) la lectura falló. Desde la salida sola no puedo distinguir esos tres casos, y no voy a fingir que sí.
> los ceros de `discards.block_chunks` los leo como «atribuido, nada descartado», no como prueba de que el almacén de bloques se consultó.

with the measured payload, verbatim:

```json
"discards": { "page_body": {...0}, "search_index": {...0},
              "block_chunks": { "unknown_key": 0, "source_retracted": 0, "stale_entry": 0, "vector_missing": 0 } }
```

C1 (Manager-confirmed) — S1 named three states, the code has FOUR. The fourth, `withBlockHits` returning early when `options.blockSource === undefined`, is the same defect one field over: byte-identical to "consulted, zero rows". A spec enumerating three of four states is the bug it was written to fix.

| state | `population.block_chunks` | warning |
| --- | --- | --- |
| consulted, zero rows | `{considered: 0, returned: 0}` | none |
| consulted, rows all attributed away | `{considered: n>0, returned: 0}` | none |
| read failed | `{considered: null, returned: null}` | `block-search-unavailable` |
| never consulted | `{considered: null, returned: null}` | none |

C2 (Manager-confirmed) — Only `block_chunks` carries a measured denominator. `page_body`: the candidate population does not exist at the counting site. `search_index`: the four reasons do not reconcile because `stale_entry` comes from a different walk over a population this read does not own; emitting a denominator there would be the unreconciled partition S2 itself forbids. Both report `{considered: null, returned: null}`. **`null`, never `0`, never an absent key** — "not measured" must not be readable as "measured zero". The reason lives in prose (module docstring + corrected contract text), never as a per-response reason string, because a constant welded into every reply is what S1 forbids. This is a REPORTED GAP, not delivered work.

C3 (Manager-confirmed) — Shipping `search_index` with `stale_entry` excluded from its own partition is an "other" bucket wearing a different name. A partition that closes because a term was deleted is not a partition. Rejected.

L2 — user correction, 2026-12-04. The behaviour slice `8356ea13` is ACCEPTED. The prose slice `954357cc` is **REJECTED**: independent verification found three false statements in the contract text this task was given to write — the same defect class the task exists to fix.

- **F1** — a FIFTH empty-`blocks` situation exists and the state table denied it. `rankServableRows` (`block-search.ts`) keeps only rows the similarity read answered (`entry.score !== undefined`), while `population.returned` is computed from `rankable` before it, so a servable row that HAS a vector but is absent from the similarity read is counted in `returned`, appears in `blocks` nowhere, and lands in no bucket. Measured (PROBE-B): `considered: 2, returned: 2, blocks: ["present"]`, every bucket 0. Measured (PROBE-A): `blocks: []`, `{considered: 1, returned: 1}`, every bucket 0, NO warning — a payload that matches no row of the four-row table. DECISION: prose, NOT a fifth bucket. S4 guarantees the four reason names, and a state reachable only by a concurrent write between the two reads is not worth breaking that guarantee. `returned` means "survived attribution and was ADMITTED TO RANKING", never "came back in `blocks`".
- **F2** — invented caller input. `wiki-read-tools.ts` and `docs/mcp-payload-pins.md` said `blocks` may hold fewer entries than `returned` "because the caller's `limit` truncates the ranking". `search_pages` accepts `question` and `stackId` only; the one limit is the constant `BLOCK_TOP_K` (`utils/constants.ts`).
- **F3** — `search-pages-payload.ts` still said "`blocks` is ADDED beside the four existing keys", a stale enumeration the earlier pass missed.

The docs copy of the state table carried F1's overclaim verbatim ("The four situations an empty `blocks` can come from are therefore visible from the payload alone"), so it is corrected in the same commit: correcting one copy and leaving the other lying is the defect this whole task exists to fix.

Both T4 pins are PRESERVES, not REDs: the commit changes prose only, so each passes before it and after it. `servableRowAbsentFromSimilarityReadCase` pins the documented meaning of `returned` (2 admitted, not 1 answered) so a later writer cannot "fix" it into a fantasy; `neverConsultedIsTheOnlyWarninglessNullCase` pins the nulls-and-silence equivalence so a sixth disappearance cannot hide.

L3 — user correction, 2026-12-04. `d7ebb9c7` corrected F1-F3 but OVERCORRECTED one of them: T4's instruction said the table was not a bijection, and the truth is the opposite, verified against the code:

- `BLOCK_TOP_K = 10` (`packages/wiki/src/utils/constants.ts:860`) is the ONLY limit in the shipped path (`retrieval.ts:379`), and `rankServableRows` slices a NON-EMPTY scored set to 10 (`block-search.ts:437`), which always yields at least one entry.
- Therefore `blocks: []` together with `returned > 0` is reachable ONLY when every admitted row was absent from the similarity read -- state (v). It is IDENTIFIED by that pair, not "the one the payload cannot deny".
- Rows (i) `{0,0}`, (ii) `{n,0}`, (iii) nulls+warning, (iv) nulls-without-warning and (v) `{n, r>0}` with empty `blocks` are five mutually exclusive, payload-distinguishable situations. The table IS resolvable, and it now says so.

The lesson, recorded because it is this task's own defect class: a claim about what the payload CANNOT prove was the false one, twice. Every such sentence must be derived from a `path:line` in the read that produces the numbers.

T5 is prose only. The single test-file change is a doc-comment (`test/mcp/search-pages-blocks.test.ts`'s "four situations" heading), no assertion or test name was touched.
