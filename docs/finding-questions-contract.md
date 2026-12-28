# Finding questions and the run token: the contract

Consumer-facing. A plain `.md`, repo-facing like `high-threat-resolutions.md` beside it and not on
the docs site. This page is the whole contract: it names no internal function, module or line, and a
consumer who reads only this page can implement against it without opening this repository.

**Scope.** A *finding* is one object in the findings list — an array of finding objects — as served
by `list_findings`, inside the `findings` member of the `lint_kg` report, and as served over HTTP by
the report's twin, `POST /stacks/:stackId/lint`, which returns that payload byte for byte. The bare
list is an MCP answer and has no HTTP twin of its own, so every statement below holds over MCP and,
for the report's `findings` member, over HTTP.

**Out of scope, said because a reader will look for it there.** The findings page of a wiki ingest
job's payload does not carry either field of this contract. A consumer that reads findings from a job
record has no questions and no token, and this document does not claim otherwise.

## 1. The two fields

### `questions`

**Where.** On the finding object itself. Never at the top level of the report.

**Type.** Optional array of question entries. Optional is load-bearing: the key may be missing
entirely. `null` is never published — the value, when the key is there, is always an array.

**Each entry has exactly two members, and no others:**

| member | type | meaning |
| --- | --- | --- |
| `findingId` | string | which finding this question is about. On the same object it equals that finding's own `id`, character for character. Attach by this value; never match on `text`. |
| `text` | non-empty string | what the human must answer, in the producer's own words. |

There is no `kind`, no entry-level `id`, no option list, no blocking flag, and no severity. A
consumer that requires a third member is requiring something the producer does not publish.

**The three states are three different answers:**

- **key absent** — the producer published no decision about questions for this finding. That is not
  "no questions"; it is "no answer to that question". Whether such a finding needs a human is carried
  by its `threat`, not by this key.
- **`[]`** — the producer decided, and the decision is that this finding asks nothing.
- **one or more entries** — the finding asks exactly these questions. The list is uncapped, so the
  number of entries is the number of questions; nothing was withheld and there is no count to read
  beside it.

**Test presence, never truthiness:** `"questions" in finding`. `[]` and a missing key are the two
readings this field exists to keep apart, and `finding.questions?.length`, `findings.questions || []`
or a destructuring default all collapse them into one.

**Which findings publish it.** Only a finding the report composed from a stored, already-judged
contradiction carries a decision at all: exactly one entry when that finding's `threat` is `HIGH`,
and `[]` for any other threat on such a finding. A finding a rule derived from the stored rows
publishes no such key, and some of those declare `HIGH`, so **a `HIGH` with no `questions` key is a
legitimate payload and not a producer defect** — see section 4.

**Where the text comes from.** One source, not two. An entry's `text` is that finding's own
`message`, verbatim — the judged sentence quoting both stored assertions, which is the same sentence
the contradictions block of an ingest record publishes for that finding. No second generator exists
to disagree with the first, so a consumer never reconciles two wordings of one question.

### `token`

**Where.** On the finding object itself, beside `questions` — not only in the block queue that
publishes handles.

**Type.** Optional string. A block is opened only for the blocking class, so a token appears only on
such a finding, and only while its block is still open. Absent means no open block holds this finding:
a human already answered it, or no block was ever opened for it. Absent is never an empty string,
and presence is tested the same way: `"token" in finding`.

**Format, and this part is guaranteed.** `res_` followed by exactly 32 lowercase hexadecimal
characters. One place in the producer mints a token and that is the only shape it can produce, so a
consumer may rely on the prefix and the length to recognise one in a log or a message.

**Opaque, and this part is the point.** Beyond that prefix and length the value means nothing a
reader may derive: not the Stack, not the finding, not a kind, not a rank, not a time. Compare it,
echo it, submit it. Never parse it, never construct one, never infer an answer from its digits.

## 2. The closed list of question kinds

**There is exactly one kind.**

The payload carries no kind discriminator at all: an entry is `findingId` and `text`, so nothing in
a payload states which kind of question it is. The closed set is therefore defined by the emitting
construct, and it has one member:

| the closed list | emitted for | its `text` |
| --- | --- | --- |
| the judged-contradiction question | a finding the report composed from a stored judgement whose `threat` is `HIGH` | that finding's own `message`, verbatim |

That is the whole list, and it is closed. There is no second entry shape and no other member of it:
every question any finding publishes is the sentence of a judged contradiction, attached to the very
finding it judges. A consumer needs no taxonomy and no table of kinds — it needs the two members of
the entry and the list above.

**The consumer's half, in the panel's own words:**

> A KIND THE PANEL DOES NOT RECOGNISE IS RENDERED AS ITS LITERAL TEXT WITH NO CONTROL, and it
> says it cannot offer an answer for it. Not a guessed button, not silence. That is the same
> shape as the unknown-code fallback we already agreed on for the 503 map, and for the same
> reason -- a consumer that improvises a control is writing a promise the producer never made.

The producer's half of that same rule: a question a consumer cannot place is not a bug to work
around, and any kind that is not in the closed list above is rendered as its literal text with no
control until it is published in this document first — which is where a kind enters, and what makes
this page the single closing of the set.

## 3. The answer shape, for the one kind

**One of an enumerated set.** Not free text, not yes-or-no.

Two handles are published, and each is answered through its own closed vocabulary:

- **by `findingId`** — the value every question entry carries. Submit one verdict from this closed
  seven: `keep_both`, `mark_disputed`, `supersede`, `reject_claim`, `request_more_evidence`,
  `human_review`, `refuted`. Six record a verdict and change nothing else; `refuted` is the one that
  applies through the event log — it requires a non-blank `reason` and `actor` and retires the named
  relationship side(s), named by `refutedBy` when the finding affects more than one. Surface:
  `resolve_contradiction` (`POST /stacks/:stackId/contradictions/:findingId/resolve`). **The prose
  exception:** on a prose finding (`class: "prose"`, `rule: "prose-contradiction"`) `refuted` retires
  NO relationship side and appends NO `ResolutionRecorded` event — it records only that finding's own
  `status` and `resolvedAt`, because a prose finding names no relationship row (`refutedBy` does not
  apply to it; a non-empty one is refused).
- **by `token`** — the finding's own handle, when it publishes one. Submit one resolution from this
  closed two: `justified`, `rejected`, with a required non-blank `reason` and a required non-blank
  `actor` (the actor is caller-supplied: provided, not verified). Surface:
  `resolve_contradiction_block` (`POST
  /stacks/:stackId/contradiction-blocks/:token/resolve`).

Four facts a consumer must not work around:

- **The question's `text` is never consumed as an answer.** Nothing parses prose into a verdict: an
  answer is a chosen value from one of those two closed sets. A text box whose contents are sent as
  the answer is not a submission the producer reads.
- **The two handles are separate submissions.** Each records its own verdict on its own record;
  neither is a superset of the other, and answering through one does not answer through the other.
- **The answer is appended as ONE `ResolutionRecorded` event, and the block is derived from it.**
  The event carries the pair the finding named, the decision, the `reason`, the instant it was
  recorded and the `actor`; the block's `status` and `resolvedAt` are derived from the fold of that
  event. Nothing reads `reason` or `actor` back as an answer or as a value: both live in the log
  only, and the legacy `note` column is never written by this answer (it stays `null`).
- **A finding publishing `[]` asks nothing, so no answer exists for it** — and a finding publishing
  no key has published no question to answer.

## 4. Blocking versus informing

**The distinction exists, and it is decided by `threat` — never by the presence of `questions`.**

- The report's `verdict` is `review` when at least one finding in the list carries `threat: "HIGH"`,
  and `proceed` otherwise. No third decision is produced by this producer.
- The one kind in the closed list accompanies the blocking class: it is published only on a `HIGH`
  finding composed from a stored judgement.
- A **prose finding** is always `MEDIUM` (`threat: "MEDIUM"`), so it publishes `[]`: no question
  entries and no `token`.
- Everything else informs. A composed finding at any other threat carries `[]` and moves no decision.
- **Key presence is not the blocking signal.** Blocking is a property of the threat value and of the
  report's verdict, and a `HIGH` finding can publish no `questions` key at all — a rule-derived
  `HIGH` does. A consumer that gates its own UI on "has questions" instead of on `threat` and the
  verdict is inventing a signal the producer never sent.

So, stated as the producer serves it: **the kind that blocks** is the single member of the closed
list, when it is published; **no kind only informs**; and what only informs is a `[]` on a
non-blocking row — a decided "nothing to ask", which is not a question kind and takes no control.
