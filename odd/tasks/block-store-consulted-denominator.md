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
- T2 — S1, S2, S5: `StorePopulation` + `SearchStorePopulations` in `utils/search-discards.ts`, `population` on the block read's every return path, `population` forwarded by `retrieval.ts`, emitted as a SIBLING of `discards` by the MCP payload and forwarded by the SDK facade. Four-state pins written first, RED observed on 12 cases before any source edit. Route: inline, test-first. Commit: commit 2 (`fix(search)`); a commit cannot name itself, so commit 3 records its sha.
- T3 — S3, S4: the false MCP description sentence, the stale `SearchSelection.blocks` docstring, and every `docs/` copy of the claim, corrected in one commit; the four discard key names pinned as a regression. Route: inline. Commit: commit 3 (`docs(search)`).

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
