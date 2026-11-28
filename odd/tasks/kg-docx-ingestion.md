# KG DOCX ingestion — honest failure reporting and markdown-equivalent DOCX conversion

Feature: fix the three defects that made a DOCX upload look like an unsupported binary dump on the KG server surface, and make a `.docx` produce the same downstream outcome as an equivalent `.md`.
Owner: Lead. Branch: `fix/kg-docx-ingestion`. Base commit: `a64161dc`.

## Specs

**S1 — The 415 message promises a roadmap this surface does not own.** At base commit `a64161dc`, `packages/llmwiki-kg/ts/src/routes/ingest/request.ts:296-298` returns this body verbatim:

```text
Document is not UTF-8 text. Binary format support (PDF, DOCX) is planned for a later release.
```

The claim is false at this same commit: the repo ships a working DOCX converter at `packages/wiki/src/ingest/docx.ts:74`. The message must state only what is true on this surface, and must not name a format as unsupported when another surface of this repo supports it.

**S2 — The upload accepts silently what the ingest will refuse.** `packages/llmwiki-kg/ts/src/routes/documents/upload.ts:171-173` computes `tryDecodeAsText(file.data)` and discards the `null` result into `{truncated:false, originalLength:null}`; `:250` then answers **201**. A caller must learn at upload time that this surface cannot read the file's content, instead of discovering it later as a 415.

**S3 — The phase-one counters are indistinguishable from a real zero.** `packages/llmwiki-kg/ts/src/routes/ingest/pipeline.ts:130-141` reports `entities_extracted: 0` and `relationships_extracted: 0` before `compile` runs, so every successful first-phase ingest — Markdown included — reports zero extracted entities. A client must be able to tell "not computed yet" from a real zero, and no number may be invented.

**S4 — A `.docx` must flow like the equivalent `.md`.** User requirement, quoted verbatim: "to be checked that docx converts to markdown, the source is saved as markdown, and the flow is the same." A `.docx` whose content equals a `.md` source must yield the same observable downstream outcome on the KG surface: same chunk presence, same chunk text, retrievable. The DOCX path is not a special path; it is the markdown path fed by a converter. Known limitation, measured: a Word table becomes consecutive paragraphs with its cell text intact in every candidate measured (`extractRawText`, `mammoth.convertToMarkdown`, `convertToHtml` + Turndown); no candidate emits pipe-table syntax, so table STRUCTURE is not preserved, and assertions state what is true rather than promising table support.

**S5 — One converter, and no boundary crossed.** The gate forbids `wiki -> kg` and `kg -> wiki` (`eslint.config.mjs:151-152,173-176`, and its KG half `:223-227`). The converter must live in a package both sides already declare — `@repo/foundation` (`packages/wiki/package.json:48`, `packages/llmwiki-kg/ts/package.json:41`) — published through its enumerated subpath `exports` map (`packages/foundation/package.json:12-19`). A second `mammoth` call site is a defect, not a shortcut. The change is possible only because `@repo/foundation` is the bottom layer both sides already declare (`packages/wiki/package.json:48`, `packages/llmwiki-kg/ts/package.json:41`) and neither boundary pattern matches it (`eslint.config.mjs:151-152,173-176,223-227`); importing `packages/wiki/src/ingest/docx.ts` from kg is forbidden outright, and a second `mammoth` call inside `packages/llmwiki-kg` would duplicate the converter.

**S6 — Additive only, no schema migration.** The upload signal of S2 and the counter honesty of S3 are additive response fields. `documents` / `document_ingests` semantics are untouched. If either fix can only be done with a column, stop and report instead.

## Tasks

| ID | Specs | Description | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | — | Write this feature document. | worker | cd463e14 |
| T2 | S1 | Make the 415 body state the truth on this surface; RED test first. | worker | 333242e8 |
| T3 | S2, S6 | Additive upload-response field carrying the discarded `tryDecodeAsText` signal; RED test first. | worker | a6a6a673 |
| T4 | S3, S6 | Additive field marking phase-one counters as not-yet-computed; real count stays real; RED test first. | worker | 11cf3918 |
| T5 | S5, S4 | One DOCX-to-markdown converter in `@repo/foundation` as a new subpath export; `packages/wiki` delegates to it instead of calling `mammoth` itself. | worker | 4e0e50e8, d72042ec |
| T6 | S4, S1 | KG decode seam: attempt DOCX conversion before refusing; distinct message for a DOCX that cannot be read; same-flow `.docx` vs `.md` test. | worker | 4a43260c |
| T7 | all | Mandated gates, scope reported per gate. | Lead + verifier | |
| T8 | all | Clear the gate run's reds: envelope oracle, oversized tests, KG dead code and duplication, lint, stale docs. | worker | 93d6ced8 |

## Log

**L1 — the reported symptom, verbatim from the assignment.** "A user uploaded a `.docx`. Search returned nothing relevant and the knowledge graph extracted no entities. They concluded DOCX is unsupported and gets stored as a binary dump."

**L2 — Manager scope clarification, quoted verbatim.** The user states: markdown ingestion works end to end, they have tested it. "to be checked that docx converts to markdown, the source is saved as markdown, and the flow is the same."

**L3 — Manager acceptance rule for S4.** The same-flow test is not "the DOCX was accepted": one `.docx` carrying a heading, a bulleted list and a table plus one `.md` with equivalent content must assert the SAME observable outcome for both; where markdown structure survives, assert it survives; where the converter flattens it, assert what is true and record the flattening as a known limitation rather than writing a test that hides it.

**L4 — Q1/Q2 findings: compile is NOT automatic.** `IngestQuery` (`routes/ingest/models.ts:287-290`) carries no compile flag; `ingestDocument` (`routes/ingest/pipeline.ts:159-172`) contains no compile call; compilation is reachable only through `router.post(".../compile", createCompileHandler(deps))` (`routes/ingest/router.ts:189`), whose own comment at `:186-188` reads that it "is never called by this router, by the ingest handler or by anything automatic". `routes/ingest.ts:26-30` says the same. The real counts are `processed.extraction.entities.length` (`compile.ts:390`) and `.relationships.length` (`:392`), returned in `CompileResult` (`models.ts:56-65,156-185`) by `POST /stacks/{stack_id}/documents/{doc_id}/compile` — a different JSON body.

**L5 — Q3 finding: a DOCX cannot compile on the KG surface.** `readDocumentText` (`routes/ingest/request.ts:285-286`) throws on ZIP bytes; `:293-300` answers 415; `pipeline.ts:166` returns before `chunkAndEmbed` (`:168`), so `storeChunksAndReport` (`:170`) — the flow's only write — is unreachable and no chunk row is created. Compile then refuses with 409 (`compile.ts:342-349`, `NO_STORED_CHUNKS_STATUS` at `:195`). An uningested DOCX therefore leaves a `documents` row and stored bytes from upload, and nothing else, which is why both "No relevant chunks found in the Stack." (`routes/aks/context.ts:470`) and "No relevant entities found." (`mcp/format.ts:107`) were the correct output of that state.

**L6 — Q4 finding: flattening, not the pipeline, explains empty extraction on the wiki surface.** `services/ingest/service.ts:826` passes `body: result.content` unchanged; `dimensions/kg/index.ts:947` chunks that same string, and `core/graph-extraction.ts:264` builds the extraction prompt from `chunk.content` verbatim. A flattened DOCX body is literally what the extractor reads.

**L7 — converter measurement (S4/S5).** Measured on a fixture carrying a Heading 1, a paragraph, a three-item bulleted list and a 2x2 table: `extractRawText` loses heading and list; `mammoth.convertToMarkdown` recovers both but escapes punctuation (`quarter\.`); `convertToHtml` + Turndown recovers both AND reproduces the paragraph byte-identically. Chosen: `convertToHtml` + Turndown. A Word table becomes consecutive paragraphs with its cell text intact in ALL THREE candidates, so that flattening is a property of the ecosystem, not of this choice.

**L8 — T5/T6 landed.** The converter lives in `@repo/foundation` (`packages/foundation/src/docx-to-markdown.ts`, subpath `./docx-to-markdown`); `packages/wiki/src/ingest/docx.ts` delegates to it and no longer imports `mammoth`, and `fallow` reported the leftover `mammoth` declaration as a new unused dependency before it was removed. The KG decode seam (`routes/ingest/request.ts`) keeps the UTF-8 fatal decode unchanged and adds a DOCX branch only on the decode-failure path, so `.md`/`.txt` ingest is unaffected; `core/files/text-signal.ts` is the single place that answers whether the surface can read a file, so upload and ingest cannot disagree.

**L9 — T8: the gate run's reds are cleared, and the KG audit is green because three PRE-EXISTING findings were re-recorded, not because that debt was fixed.** An independent gate run on this branch found three reds, all corrected here. (1) `ingest-ontology.test.ts` pinned the ingest envelope at nine keys and was missed when the authorized additive `extraction_pending` landed, so the suite was genuinely red (1 failed / 8496 passed); the oracle now pins the ten ordered keys (`RESPONSE_KEYS`, `extraction_pending` last, `true`). (2) Two tests added on this branch exceeded the 39-effective-line function limit and were split without losing an assertion. (3) `fallow:kg` reported introduced dead code AND duplication that the repo-wide `fallow:ci` does not see, because the KG gate scans `packages/llmwiki-kg/ts` under its own baselines — a green root gate is not evidence the KG audit is clean.

Also corrected in the same pass: two stale documents that repeated false claims (`docs/ingest-api-contract.md` printed the removed "planned for a later release" 415 body as current and had no row for the corrupt-DOCX 415; `packages/llmwiki-kg/README.md` still listed DOCX as a format to plug in), four comments that still described the ingest envelope as nine keys, and the text-signal seam's spelling (`hasZipSignature` now goes through the `core/files.ts` barrel beside `hasExtractableText`, and the upload comment says the signal is a re-probe rather than a reuse).

**The eight genuinely-new clone groups were FIXED by extraction**, not silenced. `documents-harness.ts` gained `expectStoredUpload` (201 + the ordered `UPLOAD_RESPONSE_KEYS` set + `text_extractable` + the truncation pair + one stored row), consumed by four upload cases, and `refusedBoundsUploads` (the empty/oversized pair at their measured bodies), consumed by `documents-upload.test.ts` and `documents-limits.test.ts`. `ingest-harness.ts` gained `ingestThenCompile` (ingest 200 → model answer → compile 200), consumed by two `ingest-contract.test.ts` cases and by `ingest-ontology.test.ts` (its local copy deleted), and `useIngestSuite` (the per-test setup), consumed by `ingest-docx.test.ts` and `ingest-failures.test.ts`; `ingest-contract.test.ts` gained a local `ingestPinnedEnvelope` for the two phase-one counter cases. No assertion was deleted or weakened.

**Three findings were re-recorded, not fixed, and the history must be read that way.** All three exist at `a64161dc` and only their positional baseline keys moved: the `vi.hoisted` tool double (`aks-harness.ts:72-96|ingest-harness.ts`, re-keyed because `COMPILE_RESPONSE_KEYS` shifted the ingest side), the `unconfiguredClassification`/`documentAudit` block that `ingest-ontology.test.ts` and `ingest-audit-merge.test.ts` have both carried since base (fallow regrouped it into one 51-line family), and the `TEST_SERVER_URL` duplicate export between `documents-harness.ts` and `ingest-harness.ts` (present at base, and already listed 8 times under the baseline's `unused_exports`). Those three baseline entries are the entire baseline change. Final gate state: `fallow:kg` verdict **pass** (`duplication_introduced 0`, `dead_code_introduced 0`, one inherited finding), `gates:static` **all 6 passed**, `fallow:ci` pass, `lint` pass, `build` pass.
