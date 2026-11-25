# A blocked ingest: the `HIGH` resolution flow

Maintainer reference. Repo-facing (plain `.md`, not on the Mintlify site), like
`ingest-dimension-observability.md` beside it. Every route, status code, field and
`path:line` or `path#anchor` below was read from the source in this tree; nothing here is
inferred from a plan.

**Status, stated first because it changes how you read the rest.** The mechanism is live, and NO
shipped lint rule declares the blocking tier today: `kg.relationship-cycle`, the one rule that did,
now writes `threat: "MEDIUM"` (`packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts:129`) because
nothing in this tree consumes the acyclicity it reports — so a cycle on its own no longer produces a
pending-review verdict and no longer blocks an ingest with `409`. Derivation cannot
produce `HIGH` either: `threatForSeverity` (`packages/foundation/src/lint-threat.ts#threat-for-severity`) maps
`info -> LOW` (`:94-95`) and both `warning` and `error -> MEDIUM` (`:96-98`), and deliberately says
so — "`error` deliberately does NOT map to `HIGH`" (that function's own doc comment) — while
`threatOf` (`:124-125`) is the one place a declared value wins over that default. So a `HIGH`
reaches the gate only from a finding that declares it, and no shipped rule supplies one today: a
fixture does, or a caller-supplied
`classifyThreats` (`packages/wiki/src/dimensions/coordinator.ts#classify-threats-option`, used at `packages/wiki/src/dimensions/coordinator.ts#classify-threats-hook`). The ingest service
does supply one — it defaults to the wiki dimension's own classifier
(`packages/wiki/src/services/ingest/service.ts#coordinator-options`) — and a `HIGH` arriving from THAT seam
could not block even if the classifier declared one: a classifier's findings are wiki-origin
(`packages/wiki/src/dimensions/coordinator.ts#classifier-dimension`), and only a `kg`-origin finding forms a blocking verdict
(`packages/wiki/src/dimensions/coordinator.ts#blocking-dimensions`, whose list is `["kg"]` at `:157`).
The cycle rule's finding IS `kg`-origin and travels this path with its `threat` passed through
(`packages/wiki/src/dimensions/kg/index.ts:862-877`), but at `MEDIUM` it proceeds; a reader CANNOT
meet the block in a normal run today. The gate side is unchanged and still proven: `lintKgStack`
composes the verdict by calling `lintVerdict`
(`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:158` is the call site, not the read site),
which reads `threatOf(finding) === "HIGH"` (`packages/foundation/src/lint-verdict.ts:117`) and
returns `review` with that finding as its cause. What stays proven only against a fixture, then, is
the tier itself rather than the contrast case: `lint-verdict.test.ts` supplies the declaring
finding, and `packages/api/src/host/wiki-hold-path-proof.test.ts` drives that refusal over real rows
with a tier-lifted finding.

## The gate

`lintVerdict` turns the BLOCKABLE part of a report into a decision, and the decision `review`
throws out of the ingest transaction (`packages/wiki/src/dimensions/coordinator.ts#judge-compiled-state`):

```ts
const folded = [...fold.classifierFindings, ...runs.flatMap((run) => run.reported)];
const reviewed = await reviewedFindings(stackId, folded, fold.suppressResolved, runs);
const verdict = lintVerdict(reviewed.eligible);
if (verdict.decision === "review") throw new IngestReviewRefusal(reviewed, verdict);
return fold.lintRan ? { decision: verdict.decision, findings: reviewed.findings } : undefined;
```

Two things in that block ARE the rule. `reviewed.eligible` is the `kg`-origin part of the
report (`mayFormBlockingVerdict`, `packages/wiki/src/dimensions/coordinator.ts#may-form-blocking-verdict`), so a `HIGH` the wiki side
declares is reported in `reviewed.findings` and never decides a run — that is why a passing
run can carry a `proceed` decision beside a non-empty findings list. And the throw happens
INSIDE the transaction body: `judgeCompiledState` is what `commitOrReport` runs through
`attemptWithRetry` (`packages/wiki/src/dimensions/coordinator.ts#commit-or-report`), so the rollback is the transaction's own, not
an exit taken before it opened.

`blockOnVerdict` (`packages/wiki/src/dimensions/coordinator.ts#block-on-verdict`) is the whole refusal, and its ORDER is the
contract:

1. The findings that refused the run are stamped (`wf:` identities) and turned into a
   hold — the keys the block resolves by, the per-finding remediation text, the evidence
   fingerprints captured right now, and the prepared writes of every dimension that
   prepared one (`buildReviewHold` / `buildReviewHoldFromStamped`,
   `packages/wiki/src/dimensions/review-hold.ts#build-review-hold`, `packages/wiki/src/dimensions/review-hold.ts#build-review-hold-from-stamped`).
2. `holdForReview` is awaited, so the pending record is durable on disk BEFORE anything
   else happens. Its answer is the token.
3. `discardPreparedWrites(runs)` releases every in-process prepared handle.
4. Only then the `IngestBlockedByThreat` is thrown (`packages/wiki/src/dimensions/coordinator.ts#block-on-verdict`).

That ordering is what makes an out-of-band decision safe: nothing stays open, no lock
survives the response, and a process restart between the block and the decision loses
nothing because the record is already written. The refusal is not a 500 — it is a
question, and it carries the token that answers it.

The gate is not reached on every ingest path; see [named gaps](#named-gaps-do-not-read-this-as-full-coverage).

## What a blocked ingest answers

`POST /api/ingest` answers **409** with the code, the message and what is pending
(`packages/api/src/host/api-resolutions.ts#write-blocked-by-threat`):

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
  (`packages/wiki/src/dimensions/coordinator.ts#blocked-by-threat-message`). It says an ingest stopped and a human has to look; it is not
  per finding and never was.
- `resolutionKeys` is the list of keys the decision will be recorded under, deduped, in
  report order with the primary finding's key first. A `cck:` key resolves a
  contradiction; a `wf:` key is the fallback for a `HIGH` that names none.
- `remediation` is per finding: `whatIsWrong` (the defect) and `whatMustChange` (the edit
  that clears it) are two different fields by construction
  (`packages/wiki/src/linter/remediation.ts`, `FindingRemediation`).
- `pending` is `null`, never omitted, when the block was raised with no hold
  (`packages/wiki/src/dimensions/coordinator.ts#block-on-verdict`). The shipped ingest service always supplies the hold hook
  (`packages/wiki/src/services/ingest/service.ts#coordinator-options`), so a real blocked ingest carries a
  token — but the field stays `null`-able because a client that read a missing field as
  "approved" would believe an unpublished document had been published.

A job (`POST /api/ingest` with `"async": true`) is the exception: it records the block as
a failed ingest with that message only (`packages/wiki/src/services/ingest/jobs/run.ts#failed-report-of`),
so the token is NOT in the job payload. The pending record is durable regardless — read the
token from the listing route below.

## The three routes

They live in their own module (`packages/api/src/host/api-resolutions.ts`) and are
dispatched from the mutation mount (`packages/api/src/host/api.ts#resolution-dispatch`) behind the same
origin policy as `POST /api/ingest`.

| Route | Body | Effect |
| --- | --- | --- |
| `GET /api/ingest/resolutions?stackId=<stack>` | — | the Stack's decisions still waiting, oldest first — **never** the held artifact |
| `POST /api/ingest/resolutions/<token>/justify` | `{"motive": "<why>"}` | publishes the held artifact exactly as it was held, records the acceptance, closes the record as `resolved` |
| `POST /api/ingest/resolutions/<token>/reject` | `{"motive": "<why>"}` | publishes nothing, records nothing, returns per finding `whatMustChange` plus `nextStep`, closes the record as `rejected` |

`stackId` is required on the listing and its SHAPE is checked before the store is read, so
a malformed id answers `400` instead of an empty list (`packages/api/src/host/api-resolutions.ts#handle-list`). The
token is checked against the store's own filename grammar before the body is read and
before any record is touched (`packages/api/src/host/api-resolutions.ts#token-pattern`, `packages/api/src/host/api-resolutions.ts#handle-decision`).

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
(`packages/wiki/src/services/resolution/resolution-actions.ts#list-pending-resolutions-for-stack`). The view has no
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
own commit (`commitHeldWikiArtifact`, `packages/wiki/src/services/ingest/service.ts#commit-held-wiki-artifact`). The human approved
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
(`packages/wiki/src/services/resolution/resolution-actions.ts#reject-pending-resolution`). `nextStep` is a constant, quoted verbatim above
(`REJECT_NEXT_STEP`, same file).

## Refusals

A decision may be refused. The wire body is flat and the reason is a closed set
(`packages/api/src/host/api-resolutions.ts#write-refusal`):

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

The status table is `REFUSAL_HTTP` (`packages/api/src/host/api-resolutions.ts#refusal-http`); the reasons are
`ResolutionRefusalReason` (`packages/wiki/src/services/resolution/resolution-actions.ts#resolution-refusal-reason`).

Two request mistakes answer a DIFFERENT envelope, `{"error": {"code", "message"}}`
(`packages/wiki/src/viewer/respond.ts#write-json-error`): a missing or malformed `stackId`, a body
that is not valid JSON, a body over 64 KiB (`413`), and — over HTTP — a blank or
non-string `motive`, which is refused before the action runs with code `invalid_request`.
So over HTTP you will not see `reason: "missing-motive"`; over MCP you will, because the
tool schema accepts any string and the domain action is what refuses a blank one.

A refused request writes nothing: the store and the wiki are exactly as they were found,
which the route tests compare entry by entry.

## The MCP surface

Two tools, registered on the wiki server (`packages/wiki/src/mcp/resolution-tools.ts#register-list-tool`,
`packages/wiki/src/mcp/resolution-tools.ts#register-decision-tool`) and therefore present on both the standalone and the union `tools/list`:

| Tool | Arguments | Returns |
| --- | --- | --- |
| `list_pending_resolutions` | `stackId` | the same view as the `GET` route, held artifact excluded |
| `resolve_pending_resolution` | `stackId`, `token`, `action` (`"justify"` \| `"reject"`), `motive` | `{ "outcome": "justified" \| "rejected", … }`, the same outcomes as the routes |

There is no `token` argument anywhere else: the decision is addressed by the token the
block returned, and the token names ONE held artifact while the decisions are recorded
under the resolution keys.

A refusal over MCP is a RESULT, not a thrown error: `isError: true` with
`structuredContent.result` carrying `{"code": "resolution_refused", "reason", "message"}`
(`packages/wiki/src/mcp/resolution-tools.ts#resolution-refused`). A thrown error would reach the client as
`IngestBlockedByThreat: …` prose with the token buried inside it.

`ingest_source` answers a blocked ingest the same way (`packages/wiki/src/mcp/tools.ts#ingest-source-handler`):
`{"code": "ingest_blocked_by_threat", "message", "pending"}` in
`structuredContent.result`, plus text naming the tool to call next. With `pending: null` the
text says instead that nothing was held and the document must be corrected and ingested
again (`packages/wiki/src/mcp/resolution-tools.ts#ingest-blocked-refusal`).

## The lifecycle, in the order a reader needs it

1. **A `kg`-origin `HIGH` blocks.** `lintVerdict(reviewed.eligible).decision === "review"`
   (`packages/wiki/src/dimensions/coordinator.ts#judge-compiled-state`), and `eligible` is the `kg`-origin part of the report alone
   (`packages/wiki/src/dimensions/coordinator.ts#blocking-dimensions`, `packages/wiki/src/dimensions/coordinator.ts#may-form-blocking-verdict`): a `HIGH` the wiki side declares is reported and
   proceeds. A blockable `HIGH` is blocked whether or not it is a contradiction — the user
   is always asked.
2. **Already-decided findings are removed first.** The suppression filter runs BEFORE the
   verdict, on the stamped report (`packages/wiki/src/dimensions/coordinator.ts#reviewed-findings-stamping`, `packages/wiki/src/dimensions/coordinator.ts#judge-compiled-state`), so an accepted
   contradiction never even reaches the gate.
3. **The prepared artifact is held and every connection is closed.** The record is written
   before the throw; the prepared handles are discarded after it is durable
   (`packages/wiki/src/dimensions/coordinator.ts#block-on-verdict`). No transaction, no lock and no open handle survives the
   response.
4. **The human is asked out of band.** The record is
   `.llmwiki/pending-resolutions/<token>.json` (`packages/wiki/src/utils/constants.ts#pending-resolutions-dir`),
   the token is `res_` plus the shared ULID (`resolution-actions` counterpart
   `packages/wiki/src/services/resolution/pending-store.ts#mint-token`). The client is free to show the remediation, ask a person and
   come back in another request or another process.
5. **Justify commits the exact artifact they were shown** — no re-run, because the model is
   non-deterministic — or **reject names what must change** and publishes nothing.
6. **An acceptance is recorded per contradiction key**, with the evidence fingerprint it
   covered (`recordAcceptance`, `packages/wiki/src/services/resolution/acceptance-store.ts#record-acceptance`). Acceptances are durable and
   live in ONE document, `.llmwiki/acceptances.json`
   (`packages/wiki/src/utils/constants.ts#acceptances-file`): a decision outlives every token and every artifact.
7. **Later compilations of OTHER sources stay silent while that fingerprint holds**, and
   re-report the moment the evidence grows. The comparison is stored-versus-current: the
   record holds the fingerprint the human approved, the finding in hand carries the
   population as it stands NOW, and only equality keeps it quiet
   (`packages/wiki/src/services/resolution/suppression.ts#unresolved-only`, `acceptanceState` at `packages/wiki/src/services/resolution/acceptance-store.ts#acceptance-state`,
   `findingEvidenceFingerprint` at `packages/wiki/src/dimensions/review-hold.ts#finding-evidence-fingerprint`).
8. **An acceptance in another Stack never applies.** The lookup is scoped to one Stack
   (`listAcceptances(root, stackId)`, `packages/wiki/src/services/resolution/suppression.ts#unresolved-only`), because the same `cck:` key
   legitimately exists in more than one Stack and a decision taken in one says nothing
   about the other.
9. **An unresolved record expires.** Default TTL 24 hours
   (`DEFAULT_PENDING_RESOLUTION_TTL_MS`, `packages/wiki/src/utils/constants.ts#default-pending-resolution-ttl`), overridable with
   `LLMWIKI_PENDING_RESOLUTION_TTL_MS` (`packages/wiki/src/utils/constants.ts#pending-resolution-ttl-env-var`; a missing, non-numeric, zero or negative
   value falls back to the default, `packages/wiki/src/services/resolution/pending-store.ts#resolve-pending-resolution-ttl`). Expired records are swept
   when an ingest starts (`packages/wiki/src/services/ingest/service.ts#sweep-expired-resolutions`, `packages/wiki/src/services/ingest/service.ts#write-to-dimensions`), a
   decision past `expiresAt` is refused with `expired`, and the document must be ingested
   again — the held artifact is no longer something a human is looking at.

(The four `constants.ts` citations in this section are anchors now, and they are why the
anchor mechanism exists: as line numbers all four had drifted PAST their construct rather than one
line short, because `4871bf3b` REMOVED `QUERIES_DIR` above all four, so the 470 that pointed at
`PENDING_RESOLUTIONS_DIR` was a blank line and the constant sits at 469. A marker travels
with the constant, so that drift has nowhere to happen.)

## Why the contradiction key is order-free

The key a contradiction resolves by is `cck:` plus the first 16 hex characters of the
sha256 over the two sides' identities **sorted** (`contradictionKeyOfIdentities`,
`packages/foundation/src/contradiction-key.ts#contradiction-key-of-identities`). This sentence used to cite the wiki
linter's own `contradiction-key.ts` at the lines it then held, and that was accurate for the
code it then described: the derivation moved to `@repo/foundation` so the KG registry could
mint the same key, and the wiki file is now the face of it (`packages/wiki/src/linter/contradiction-key.ts#wiki-contradiction-key`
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
means, so it gets its own derivation: `evidenceFingerprint` (`packages/wiki/src/linter/contradiction-key.ts#wiki-evidence-fingerprint`)
hashes the sorted, deduped union of both sides' evidence identities.

A `HIGH` with no contradiction resolves on its `wf:` finding id instead
(`resolutionKey`, `packages/wiki/src/linter/contradiction-key.ts#wiki-resolution-key`): the user is always asked, and a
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

`packages/wiki/src/services/ingest/service.ts#write-to-dimensions` holds
`if (authority.kind === "file") return await ingestAsFiles(root, input);`, and
`ingestAsFiles` (`packages/wiki/src/services/ingest/service.ts#ingest-as-files`) projects straight through `projectSourceMarkdown` with
no classification. On that path there is no `lintVerdict`, no hold and no suppression
filter: the source lands on disk. Covering it means building a classification stage where
none exists — that is the future contradiction engine's work, not this store's.

(The feature document cites this branch at `service.ts` lines 302 and 228–232, in the bare
shorthand form. The code moved, so those numbers name neither the branch nor the construct above
today, and they are left as they stand.)

### 2. The KG enforces its verdict now, and no shipped rule supplies its `HIGH` producer

TRUE UNTIL THIS UNIT, THEN SUPERSEDED. This heading read "KG enforces nothing today, and that
is deliberate", and the paragraph under it quoted the verdict field's own comment
(`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts#kg-lint-result-verdict`) saying the decision was
"COMPUTED AND NOT ENFORCED". Neither string survives in that file: `packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts#kg-lint-result-verdict` is what the
comment says now (ENFORCED on the graph the compile produced, only a `HIGH` refusing), and neither
was wrong about the code it described. One clause of that comment is stale and is corrected here
rather than trusted: it still names `kg.relationship-cycle` as a rule that declares `HIGH`, and
that rule is `MEDIUM` now (the status paragraph above states the current tier). The ingest committed
entities and relationships through `prepareIngest`
(`packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts#prepare-ingest`) BEFORE it classified them,
so a refusal after that commit would have written graph rows while telling the caller the
ingest did not complete. Enforcement was absent on purpose, and that absence was the right
answer for that order. This unit moved the commit, not the honesty, and a later one moved the
judgement onto the graph that commit writes
(`odd/tasks/cross-dimension-lint-order.md` S1.2): the verdict is read by
`routes/ingest/verdict-gate.ts` (`evaluateVerdictOnTransaction`, `packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts#evaluate-verdict-on-transaction`; `refuseUnlessClear`,
`packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts#refuse-unless-clear`) at `packages/llmwiki-kg/ts/src/routes/ingest/compile-chunks.ts#compile-chunks`, INSIDE the transaction that holds the graph write, so the
gate judges the rows that transaction wrote and a `review` verdict throws out of it and rolls them
back. Nothing survives the refusal, and the extraction that produced those rows has already run, so
the refusal is not free — it says so in its own sentence rather than leaving the caller to guess.
The gate drops the findings this Stack has accepted and folds the verdict again over what
survives (`packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts#evaluate-verdict-on-transaction`), which is what makes a refusal escapable: accept the
finding by id, compile again, and the document is ingested.

What replaced the absence enforces ONE tier. Only a `HIGH` threat refuses
(`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts#kg-lint-result-verdict`); a `MEDIUM` is consumed over MCP and never blocks an ingest.
The enforcement is LIVE, and NO shipped rule supplies the `HIGH` it reads: the producer used to be
exactly one rule that DECLARED the tier instead of deriving it, and that rule now writes
`threat: "MEDIUM"` literally (`packages/llmwiki-kg/ts/src/core/lint/graph-cycles.ts:129`), so a
cycle is reported and does not refuse. Derivation cannot reach `HIGH` either —
`threatOf` (`packages/foundation/src/lint-threat.ts:124-125`) defers to `threatForSeverity`
(`packages/foundation/src/lint-threat.ts:94-98`), whose table is `info -> LOW` and both
`warning` and `error -> MEDIUM` — so every finding shipped today is `MEDIUM` and blocks
nothing. `lintKgStack` composes the verdict by calling `lintVerdict`
(`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts#kg-lint-result-verdict`; the call site is
`packages/llmwiki-kg/ts/src/core/lint/lint-stack.ts:158`), and `lintVerdict` is where the tier is
read — it filters on `threatOf(finding) === "HIGH"`
(`packages/foundation/src/lint-verdict.ts:117`) — so a `HIGH`, from whichever producer declares one
next, is `review`, and the gate answers it as this route's 409 (`packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts#refuse-unless-clear`; status at
`packages/llmwiki-kg/ts/src/routes/ingest/compile.ts:191`). The fixture still proves the mechanism
without inventing a rule to reach it: `lint-verdict.test.ts` supplies the declaring finding, and
`packages/api/src/host/wiki-hold-path-proof.test.ts` drives the refusal over real rows with a
tier-lifted finding. One exemption is stated rather than hidden: a Stack whose
stored declaration cannot be parsed yields no verdict, and the gate admits the compile unevaluated
(`packages/llmwiki-kg/ts/src/routes/ingest/verdict-gate.ts#unreadable-declaration-exemption`).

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
