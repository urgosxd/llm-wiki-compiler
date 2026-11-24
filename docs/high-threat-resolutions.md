# A blocked ingest: the `HIGH` resolution flow

Maintainer reference. Repo-facing (plain `.md`, not on the Mintlify site), like
`ingest-dimension-observability.md` beside it. Every route, status code, field and
`path:line` or `path#anchor` below was read from the source in this tree; nothing here is
inferred from a plan.

**Status, stated first because it changes how you read the rest.** The mechanism is live
and nothing in the shipped rules exercises it. No production lint rule emits `HIGH`
today: `threatForSeverity` (`packages/foundation/src/lint-threat.ts:89-96`) maps
`info -> LOW` and both `warning` and `error -> MEDIUM`, and deliberately says so — "`error`
deliberately does NOT map to `HIGH`" (`:79-80`). So a `HIGH` reaches the gate only from a
finding that declares it: an explicit `threat` override (no shipped rule declares one) or a
caller-supplied `classifyThreats` (`coordinator.ts:261`, used at `:938`). The ingest service
does supply one — it defaults to the wiki dimension's own classifier
(`packages/wiki/src/services/ingest/service.ts:610`) — and a `HIGH` arriving from THAT seam
could not block even if the classifier declared one: a classifier's findings are wiki-origin
(`coordinator.ts:167`), and only a `kg`-origin finding forms a blocking verdict
(`coordinator.ts:156`). Today only tests reach the block at all. So a reader should not
expect a `HIGH` block in a normal run: what follows is the path a future KG contradiction
engine will take, proven by fixtures and integration tests rather than by a rule.

## The gate

`lintVerdict` turns the BLOCKABLE part of a report into a decision, and the decision `review`
throws out of the ingest transaction (`packages/wiki/src/dimensions/coordinator.ts:908-912`):

```ts
const folded = [...fold.classifierFindings, ...runs.flatMap((run) => run.reported)];
const reviewed = await reviewedFindings(stackId, folded, fold.suppressResolved, runs);
const verdict = lintVerdict(reviewed.eligible);
if (verdict.decision === "review") throw new IngestReviewRefusal(reviewed, verdict);
return fold.lintRan ? { decision: verdict.decision, findings: reviewed.findings } : undefined;
```

Two things in that block ARE the rule. `reviewed.eligible` is the `kg`-origin part of the
report (`mayFormBlockingVerdict`, `coordinator.ts:180-182`), so a `HIGH` the wiki side
declares is reported in `reviewed.findings` and never decides a run — that is why a passing
run can carry a `proceed` decision beside a non-empty findings list. And the throw happens
INSIDE the transaction body: `judgeCompiledState` is what `commitOrReport` runs through
`attemptWithRetry` (`coordinator.ts:729-730`), so the rollback is the transaction's own, not
an exit taken before it opened.

`blockOnVerdict` (`coordinator.ts:971-999`) is the whole refusal, and its ORDER is the
contract:

1. The findings that refused the run are stamped (`wf:` identities) and turned into a
   hold — the keys the block resolves by, the per-finding remediation text, the evidence
   fingerprints captured right now, and the prepared writes of every dimension that
   prepared one (`buildReviewHold` / `buildReviewHoldFromStamped`,
   `packages/wiki/src/dimensions/review-hold.ts:325`, `:347`).
2. `holdForReview` is awaited, so the pending record is durable on disk BEFORE anything
   else happens. Its answer is the token.
3. `discardPreparedWrites(runs)` releases every in-process prepared handle.
4. Only then the `IngestBlockedByThreat` is thrown (`coordinator.ts:998`).

That ordering is what makes an out-of-band decision safe: nothing stays open, no lock
survives the response, and a process restart between the block and the decision loses
nothing because the record is already written. The refusal is not a 500 — it is a
question, and it carries the token that answers it.

The gate is not reached on every ingest path; see [named gaps](#named-gaps-do-not-read-this-as-full-coverage).

## What a blocked ingest answers

`POST /api/ingest` answers **409** with the code, the message and what is pending
(`packages/api/src/host/api-resolutions.ts:125-133`):

```json
{
  "code": "ingest_blocked_by_threat",
  "message": "ingest blocked: a high threat requires human review",
  "pending": {
    "token": "res_01J8Z4Q7X3KQ9V6M2R8T5W1Y4B",
    "resolutionKeys": ["cck:1f0a9c3b7d24e586", "wf:6b31d0c8f4a97e25"],
    "remediation": [
      {
        "findingId": "wf:6b31d0c8f4a97e25",
        "whatIsWrong": "…",
        "whatMustChange": "…"
      }
    ]
  }
}
```

- `message` is the error's own constant, `INGEST_BLOCKED_BY_THREAT_MESSAGE`
  (`coordinator.ts:394-395`). It says an ingest stopped and a human has to look; it is not
  per finding and never was.
- `resolutionKeys` is the list of keys the decision will be recorded under, deduped, in
  report order with the primary finding's key first. A `cck:` key resolves a
  contradiction; a `wf:` key is the fallback for a `HIGH` that names none.
- `remediation` is per finding: `whatIsWrong` (the defect) and `whatMustChange` (the edit
  that clears it) are two different fields by construction
  (`packages/wiki/src/linter/remediation.ts`, `FindingRemediation`).
- `pending` is `null`, never omitted, when the block was raised with no hold
  (`coordinator.ts:978-980`). The shipped ingest service always supplies the hold hook
  (`packages/wiki/src/services/ingest/service.ts:599`), so a real blocked ingest carries a
  token — but the field stays `null`-able because a client that read a missing field as
  "approved" would believe an unpublished document had been published.

A job (`POST /api/ingest` with `"async": true`) is the exception: it records the block as
a failed ingest with that message only (`packages/wiki/src/services/ingest/jobs/run.ts:280-291`),
so the token is NOT in the job payload. The pending record is durable regardless — read the
token from the listing route below.

## The three routes

They live in their own module (`packages/api/src/host/api-resolutions.ts`) and are
dispatched from the mutation mount (`packages/api/src/host/api.ts:894-900`) behind the same
origin policy as `POST /api/ingest`.

| Route | Body | Effect |
| --- | --- | --- |
| `GET /api/ingest/resolutions?stackId=<stack>` | — | the Stack's decisions still waiting, oldest first — **never** the held artifact |
| `POST /api/ingest/resolutions/<token>/justify` | `{"motive": "<why>"}` | publishes the held artifact exactly as it was held, records the acceptance, closes the record as `resolved` |
| `POST /api/ingest/resolutions/<token>/reject` | `{"motive": "<why>"}` | publishes nothing, records nothing, returns per finding `whatMustChange` plus `nextStep`, closes the record as `rejected` |

`stackId` is required on the listing and its SHAPE is checked before the store is read, so
a malformed id answers `400` instead of an empty list (`api-resolutions.ts:206-218`). The
token is checked against the store's own filename grammar before the body is read and
before any record is touched (`:69`, `:285-288`).

### `GET` — what is waiting

```json
{
  "pending": [
    {
      "token": "res_01J8Z4Q7X3KQ9V6M2R8T5W1Y4B",
      "stackId": "01J8Z4Q7X3KQ9V6M2R8T5W1Y4B",
      "createdAt": "2026-01-01T10:00:00.000Z",
      "expiresAt": "2026-01-02T10:00:00.000Z",
      "resolutionKeys": ["cck:1f0a9c3b7d24e586"],
      "findingIds": ["wf:6b31d0c8f4a97e25"],
      "remediation": [{ "findingId": "wf:…", "whatIsWrong": "…", "whatMustChange": "…" }]
    }
  ]
}
```

Only records that are still `pending` and still inside their TTL are listed: a record that
already carries a decision is not a question, and an expired one cannot be answered
(`packages/wiki/src/services/resolution/resolution-actions.ts:484-494`). The view has no
`artifact` field on purpose — a listing is not a place to ship a source document, and the
held artifact is reached only by the justify that publishes it (`viewOf`, same file).

### `POST …/justify` — it commits

```json
{
  "outcome": "justified",
  "token": "res_01J8Z4Q7X3KQ9V6M2R8T5W1Y4B",
  "stackId": "01J8Z4Q7X3KQ9V6M2R8T5W1Y4B",
  "artifactPath": "/work/sources/superseded-claim.md",
  "writeStatus": "created",
  "accepted": [{ "resolutionKey": "cck:1f0a9c3b7d24e586", "evidenceFingerprint": "ev1:94c2ab7f0d1835e6" }],
  "findingIds": ["wf:6b31d0c8f4a97e25"]
}
```

**No compile runs.** The held artifact is replayed verbatim through the wiki dimension's
own commit (`commitHeldWikiArtifact`, `resolution-actions.ts:410-415`). The human approved
THAT document; re-running would publish another one, because the compile is a model call
and a model is non-deterministic.

The order inside a justify is: refuse anything that is not a resolvable decision → commit
→ record one acceptance per resolution key with the fingerprint captured at block time →
close the record as `resolved` (file header, `resolution-actions.ts`). The commit is inside
the project mutation lock, so two concurrent justifies of one token cannot both commit; the
second finds a record that is no longer `pending` and is refused. That is how "exactly
once" is enforced — the token is not consumed, its status moves on.

### `POST …/reject` — it does not commit, and names the change

```json
{
  "outcome": "rejected",
  "token": "res_01J8Z4Q7X3KQ9V6M2R8T5W1Y4B",
  "stackId": "01J8Z4Q7X3KQ9V6M2R8T5W1Y4B",
  "resolutionKeys": ["cck:1f0a9c3b7d24e586"],
  "findingIds": ["wf:6b31d0c8f4a97e25"],
  "remediation": [{ "findingId": "wf:…", "whatIsWrong": "…", "whatMustChange": "…" }],
  "nextStep": "A rejection publishes nothing and discards the held artifact: edit the document so each `whatMustChange` holds, then re-ingest that document."
}
```

No commit, no page, no source file, no acceptance — the absence IS the requirement, and a
rejection records no acceptance because S5 is about contradictions that were RESOLVED
(`resolution-actions.ts:442-458`). `nextStep` is a constant, quoted verbatim above
(`REJECT_NEXT_STEP`, same file).

## Refusals

A decision may be refused. The wire body is flat and the reason is a closed set
(`api-resolutions.ts:226-232`):

```json
{ "code": "resolution_refused", "reason": "not-pending", "message": "that pending resolution was already resolved, and a token is resolved exactly once" }
```

| `reason` | HTTP status | When |
| --- | --- | --- |
| `malformed-token` | `400` | the token cannot name a record |
| `missing-motive` | `400` | the decision states no motive |
| `unresolvable-record` | `404` | the token names nothing, or the record holds no artifact |
| `expired` | `409` | the record is past its TTL |
| `not-pending` | `409` | the token was already answered, or rejected |
| `missing-fingerprint` | `409` | a `cck:` key whose evidence the record cannot name |

The status table is `REFUSAL_HTTP` (`api-resolutions.ts:78-85`); the reasons are
`ResolutionRefusalReason` (`resolution-actions.ts:117-123`).

Two request mistakes answer a DIFFERENT envelope, `{"error": {"code", "message"}}`
(`packages/wiki/src/viewer/respond.ts:28-35`): a missing or malformed `stackId`, a body
that is not valid JSON, a body over 64 KiB (`413`), and — over HTTP — a blank or
non-string `motive`, which is refused before the action runs with code `invalid_request`.
So over HTTP you will not see `reason: "missing-motive"`; over MCP you will, because the
tool schema accepts any string and the domain action is what refuses a blank one.

A refused request writes nothing: the store and the wiki are exactly as they were found,
which the route tests compare entry by entry.

## The MCP surface

Two tools, registered on the wiki server (`packages/wiki/src/mcp/resolution-tools.ts:157`,
`:182`) and therefore present on both the standalone and the union `tools/list`:

| Tool | Arguments | Returns |
| --- | --- | --- |
| `list_pending_resolutions` | `stackId` | the same view as the `GET` route, held artifact excluded |
| `resolve_pending_resolution` | `stackId`, `token`, `action` (`"justify"` \| `"reject"`), `motive` | `{ "outcome": "justified" \| "rejected", … }`, the same outcomes as the routes |

There is no `token` argument anywhere else: the decision is addressed by the token the
block returned, and the token names ONE held artifact while the decisions are recorded
under the resolution keys.

A refusal over MCP is a RESULT, not a thrown error: `isError: true` with
`structuredContent.result` carrying `{"code": "resolution_refused", "reason", "message"}`
(`resolution-tools.ts:92-99`). A thrown error would reach the client as
`IngestBlockedByThreat: …` prose with the token buried inside it.

`ingest_source` answers a blocked ingest the same way (`packages/wiki/src/mcp/tools.ts:101-105`):
`{"code": "ingest_blocked_by_threat", "message", "pending"}` in
`structuredContent.result`, plus text naming the tool to call next. With `pending: null` the
text says instead that nothing was held and the document must be corrected and ingested
again (`resolution-tools.ts:72-94`).

## The lifecycle, in the order a reader needs it

1. **A `kg`-origin `HIGH` blocks.** `lintVerdict(reviewed.eligible).decision === "review"`
   (`coordinator.ts:910-911`), and `eligible` is the `kg`-origin part of the report alone
   (`coordinator.ts:156`, `:180-182`): a `HIGH` the wiki side declares is reported and
   proceeds. A blockable `HIGH` is blocked whether or not it is a contradiction — the user
   is always asked.
2. **Already-decided findings are removed first.** The suppression filter runs BEFORE the
   verdict, on the stamped report (`coordinator.ts:804-829`, `:909`), so an accepted
   contradiction never even reaches the gate.
3. **The prepared artifact is held and every connection is closed.** The record is written
   before the throw; the prepared handles are discarded after it is durable
   (`coordinator.ts:982-998`). No transaction, no lock and no open handle survives the
   response.
4. **The human is asked out of band.** The record is
   `.llmwiki/pending-resolutions/<token>.json` (`packages/wiki/src/utils/constants.ts:469`),
   the token is `res_` plus the shared ULID (`resolution-actions` counterpart
   `pending-store.ts:253`). The client is free to show the remediation, ask a person and
   come back in another request or another process.
5. **Justify commits the exact artifact they were shown** — no re-run, because the model is
   non-deterministic — or **reject names what must change** and publishes nothing.
6. **An acceptance is recorded per contradiction key**, with the evidence fingerprint it
   covered (`recordAcceptance`, `acceptance-store.ts:124`). Acceptances are durable and
   live in ONE document, `.llmwiki/acceptances.json`
   (`constants.ts:506`): a decision outlives every token and every artifact.
7. **Later compilations of OTHER sources stay silent while that fingerprint holds**, and
   re-report the moment the evidence grows. The comparison is stored-versus-current: the
   record holds the fingerprint the human approved, the finding in hand carries the
   population as it stands NOW, and only equality keeps it quiet
   (`suppression.ts:69-88`, `acceptanceState` at `acceptance-store.ts:209`,
   `findingEvidenceFingerprint` at `review-hold.ts:243`).
8. **An acceptance in another Stack never applies.** The lookup is scoped to one Stack
   (`listAcceptances(root, stackId)`, `suppression.ts:74`), because the same `cck:` key
   legitimately exists in more than one Stack and a decision taken in one says nothing
   about the other.
9. **An unresolved record expires.** Default TTL 24 hours
   (`DEFAULT_PENDING_RESOLUTION_TTL_MS`, `constants.ts:491`), overridable with
   `LLMWIKI_PENDING_RESOLUTION_TTL_MS` (`:479`; a missing, non-numeric, zero or negative
   value falls back to the default, `pending-store.ts:191-195`). Expired records are swept
   when an ingest starts (`packages/wiki/src/services/ingest/service.ts:389`, `:496`), a
   decision past `expiresAt` is refused with `expired`, and the document must be ingested
   again — the held artifact is no longer something a human is looking at.

(The four `constants.ts` citations in this section are line numbers here, and they are why the
anchor mechanism exists: as line numbers all four had drifted PAST their construct rather than one
line short, because `4871bf3b` REMOVED `QUERIES_DIR` above all four, so the 470 that pointed at
`PENDING_RESOLUTIONS_DIR` is a blank line today and the constant is at 469. A marker would travel
with the constant, so that drift would have nowhere to happen.)

## Why the contradiction key is order-free

The key a contradiction resolves by is `cck:` plus the first 16 hex characters of the
sha256 over the two sides' identities **sorted** (`contradictionKeyOfIdentities`,
`packages/foundation/src/contradiction-key.ts:95`). This sentence used to cite the wiki
linter's own `contradiction-key.ts` at the lines it then held, and that was accurate for the
code it then described: the derivation moved to `@repo/foundation` so the KG registry could
mint the same key, and the wiki file is now the face of it (`contradiction-key.ts:96-98`
delegates). A contradiction is reported by whichever source arrived second, and "second" is
not a property of the disagreement: ingesting A-then-B and B-then-A yield the same key.

An order-dependent key fails in two directions, and both are silent:

- **a duplicate re-report.** The human justifies the disagreement seen as A-then-B; a later
  B-then-A mints a different key, no acceptance matches it, and the ingest is blocked again
  for a decision that was already taken;
- **a false "already resolved".** The same defect with the sides swapped the other way: a
  key computed over the wrong arrangement matches nothing it should, and the suppression is
  announced as stale or as resolved when it is neither.

Sorting happens over the IDENTITIES, never over the sides: a side carries evidence that
grows, and sorting on a growing field would reorder the pair mid-life. The comparator is a
plain code-unit comparison, not `localeCompare`, so two hosts cannot disagree about a key.

The key deliberately does NOT cover evidence. Evidence is the population that grows as
sources accumulate, and a key that moved with it would make every new source a new
disagreement — the opposite of what suppression is for. Its CHANGE is what staleness
means, so it gets its own derivation: `evidenceFingerprint` (`contradiction-key.ts:135-141`)
hashes the sorted, deduped union of both sides' evidence identities.

A `HIGH` with no contradiction resolves on its `wf:` finding id instead
(`resolutionKey`, `contradiction-key.ts:115-118`): the user is always asked, and a
non-contradiction must not become an unresolvable dead end. The two families are told apart
by prefix — `cck:` never equals a `wf:` id.

## Where the state lives

| Path | Lifetime | Written by |
| --- | --- | --- |
| `.llmwiki/pending-resolutions/<token>.json` | transient, TTL-bound | the hold hook on a blocked ingest |
| `.llmwiki/acceptances.json` | durable, one document, upsert per key | a justify, one record per resolution key |

Both are project-local and never emitted into `wiki/`; both are resolved through the
existing trust-boundary helpers and written with the shared hardened atomic write.

## Named gaps (do not read this as full coverage)

Three gaps are named rather than closed. Each is a deliberate boundary of this mechanism,
not an oversight.

### 1. The file-authority ingest path has no gate and no suppression

`packages/wiki/src/services/ingest/service.ts:521` is
`if (authority.kind === "file") return await ingestAsFiles(root, input);`, and
`ingestAsFiles` (`service.ts:417`) projects straight through `projectSourceMarkdown` with
no classification. On that path there is no `lintVerdict`, no hold and no suppression
filter: the source lands on disk. Covering it means building a classification stage where
none exists — that is the future contradiction engine's work, not this store's.

(The feature document cites this branch at `service.ts` lines 302 and 228–232, in the bare
shorthand form. The code moved, so those numbers name neither the branch nor the construct above
today, and they are left as they stand.)

### 2. The KG enforces its verdict now, and the gate stays inert without a `HIGH` producer

TRUE UNTIL THIS UNIT, THEN SUPERSEDED. This heading read "KG enforces nothing today, and that
is deliberate", and the paragraph under it quoted the verdict field's own comment
(`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:86-114`) saying the decision was
"COMPUTED AND NOT ENFORCED". Neither string survives in that file: `:94-107` is what the
comment says now (ENFORCED on the graph the compile produced, only a `HIGH` refusing, inert until
a real producer exists), and neither was wrong about the code it described. The ingest committed
entities and relationships through `prepareIngest`
(`packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts:306`) BEFORE it classified them,
so a refusal after that commit would have written graph rows while telling the caller the
ingest did not complete. Enforcement was absent on purpose, and that absence was the right
answer for that order. This unit moved the commit, not the honesty, and a later one moved the
judgement onto the graph that commit writes
(`odd/tasks/cross-dimension-lint-order.md` S1.2): the verdict is read by
`routes/ingest/verdict-gate.ts` (`evaluateVerdictOnTransaction`, `:184`; `refuseUnlessClear`,
`:344`) at `compile-chunks.ts:305-310`, INSIDE the transaction that holds the graph write, so the
gate judges the rows that transaction wrote and a `review` verdict throws out of it and rolls them
back. Nothing survives the refusal, and the extraction that produced those rows has already run, so
the refusal is not free — it says so in its own sentence rather than leaving the caller to guess.
The gate drops the findings this Stack has accepted and folds the verdict again over what
survives (`verdict-gate.ts:190-192`), which is what makes a refusal escapable: accept the
finding by id, compile again, and the document is ingested.

What replaced the absence enforces ONE tier. Only a `HIGH` threat refuses
(`lint-stack.ts:100-101`); a `MEDIUM` is consumed over MCP and never blocks an ingest. And
the enforcement is INERT until a real `HIGH` producer exists (`lint-stack.ts:103-107`): no
production KG rule declares a `HIGH` threat, so every finding shipped today is `MEDIUM`,
nothing blocks, and the tier is proven against a fixture rather than by a rule invented to
reach it. One exemption is stated rather than hidden: a Stack whose stored declaration cannot
be parsed yields no verdict, and the gate admits the compile unevaluated
(`verdict-gate.ts:27-43`).

Do not read the wiki flow above as graph enforcement. KG has no hold and no held artifact to
commit later, and the wiki-side resolution store is not wired to it: a refused KG ingest is
escaped through the KG's own acceptance store, not through `.llmwiki/acceptances.json`.

### 3. `accept_finding` records an acceptance now, and it is not this store

That surface used to be a stub whose own header was titled "No store, no write". It is not
any more: `accept_finding` records one durable row per accepted finding in
`kg_finding_acceptances`, keyed `(stack_id, finding_id)`
(`packages/llmwiki-kg/ts/src/core/lint/finding-acceptances.ts`), and `lint_kg` drops those ids
from the report it serves. It is still KG-scoped, still takes only `stackId` + `findingId`,
and still RECOMPUTES the report — the opposite of hold-and-commit: one row in one table, and
nothing about the graph itself changes.

The wiki-side acceptance store (`.llmwiki/acceptances.json`) is still NOT wired to it, and
the two record different things: one holds which finding a human accepted, the other holds a
resolution key against its evidence. Unifying them is follow-up work.

## Related

- `docs/guides/http-ingest-jobs.mdx` — the HTTP ingest routes and their status codes.
- `docs/guides/mcp-agent-integration.mdx` — the MCP tool surface.
- `docs/ingest-dimension-observability.md` — what each dimension reports during an ingest.
- `odd/tasks/lint-resolution-store.md` — the feature document: specs, tasks, and the
  verified delivery evidence.
