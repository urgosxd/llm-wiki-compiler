# Ingest refuses a `.md`/`.markdown` path served `text/html`

Branch `fix/markdown-path-html-refusal`. A `.md` URL is a request for a markdown
document; a server answering `text/html` answers a different question, and the
pipeline currently converts that page to prose and stores it as the document.

## Specs

S1. The rule is exactly one pair: request path extension `.md` or `.markdown`,
    and the response's `Content-Type` media type is `text/html`. On that pair the
    ingest throws and stores nothing. The pair is NOT extended to `text/plain`,
    `application/octet-stream`, `application/xhtml+xml`, or to any path that is
    not `.md`/`.markdown`. A `.html` URL served as `text/html` still converts to
    markdown prose and still stores.
S2. A named error class, constructed at exactly one site. Its message declares:
    (i) the extension the request asked for, (ii) the media type the server
    served, (iii) the final URL passed through `redactUrl` from
    `packages/wiki/src/ingest/redact-url.ts` — never the raw URL.
S3. The error carries NO `cause`, and no reachable field of the serialised error
    (message, cause chain, structured payload) carries a raw URL. If a low-level
    error must survive for diagnosis it is re-constructed with a redacted message,
    not passed through.
S4. `packages/wiki/src/ingest/redact-url.ts` is not modified: its rule and its two
    documented residuals are frozen for other units. It is read and reused only.
    `packages/api/src/host/api-resolutions.ts` is not modified; the redaction
    belongs at the throwing site.
S5. Pins. Every pin declares IN ITS OWN NAME whether it is expected RED-then-GREEN
    or negative by construction (passes on both sides, guards against widening):
    a. (RED-then-GREEN) `.md` + `text/html` + real HTML body: rejects with the
       named error, `err.cause === undefined`, `probe-secret-do-not-use` absent
       from the message and from `JSON.stringify` of the error's enumerable
       fields, and ZERO rows in `wiki.source_documents` for that
       `(stack_id, source_identity)` shown by real SQL, not an in-memory value.
    b. (negative by construction) `.md` + `text/markdown`: stored byte-identically.
    c. (negative by construction) non-`.md` path + `text/html`: still converts to
       prose and the row EXISTS.
    d. (negative by construction) `text/plain` and `application/octet-stream` at a
       `.md` path keep whatever behaviour they have today, pinned as it is.
S6. Before finishing, `main` is merged into the branch and both guards coexist: the
    one this unit adds (extension + media type pair) and the sibling unit's
    (a `text/markdown` response whose body opens as an HTML document). A real
    conflict is REPORTED, never resolved by choosing a side.
S7. One vitest process at a time: `pgrep -af '[v]itest'` prints nothing immediately
    before EVERY run. Targeted files plus `vitest related` on the touched file.
    NO full suite.
S8. `pnpm run lint` and `pnpm exec tsc --noEmit` clean, `git status --short` empty
    at the end. Commits in English, Conventional Commit, behaviour and pins
    together. Close with `Risk: item N (reason)` or `Risk: none`.
S9. Empty-body boundary. The refusal keys on the extension/media-type pair and has
    NO body condition, so an EMPTY `text/html` body at a `.md` path is refused like
    any other `text/html` body there. The empty UNLABELLED `.md` body (no
    `Content-Type` at all) is a different shape and keeps its extraction failure
    (`81623f6e` on main, pinned by `test/ingest/markdown-unlabelled-md-path.test.ts`).
S10. The exclusion list is pinned, not left to absence, and S1's own example is one of
    the pins. `application/xhtml+xml` at a `.md` path is NOT the refused pair and keeps
    the route it has: the body is EXTRACTED to prose (not stored raw), because the type
    is not in `UNLABELLED_MEDIA_TYPES` (`packages/wiki/src/ingest/web.ts:63`, which holds
    only `""` and `application/octet-stream`), so `web.ts:141`
    (`if (!atMarkdownPath || !UNLABELLED_MEDIA_TYPES.has(mediaType)) return false;`)
    answers false and `servedAsMarkdown` declines. This was OBSERVED before it was
    pinned. Separately, a literal `.html` path served `text/html` is pinned to convert
    to prose and keep its row — the example S1 gives, which a rule keyed on "not `.md`"
    alone could still break. Both pins are negative by construction.

## Tasks

T1 (S5a-d, S1-S4) — RED, then the guard, then GREEN, then the commit.
T2 (S6, S8) — merge `main`, confirm coexistence, gates, final commit.

## Log

L1. Manager assignment, verbatim: "When a request is made for a path whose
    extension is `.md` or `.markdown`, and the response's `Content-Type` is
    `text/html`, the ingest must throw and store nothing." Message declares the
    extension the request asked for, the media type the server served, and the
    final URL passed through `redactUrl`, never the raw URL. Attach no `cause`
    that could carry the raw response or the raw URL.
L2. Manager addition, verbatim: "the raw URL must not escape through `cause`
    either — not as a string, not as a structured field, not as an attached error
    whose message carries it. Redaction in the message with the raw value sitting
    in `cause` is the identical leak with a different door." Pin it; do not touch
    `redact-url.ts`. Every pin declares whether it is expected RED or negative by
    construction.
L3. Reconnaissance, tree over brief: the brief says HTML fixtures are served from
    a local loopback server "as the existing ingest tests do"; the tree disagrees —
    `packages/wiki/src/ingest/web-error-redaction.test.ts` spies on global `fetch`
    via a `serveOnce` helper. The tree wins: pins reuse that helper.
    `servedAsMarkdown` already receives both the media type and the URL, so the
    pair needs no new plumbing. Recon line numbers were internally inconsistent
    and are NOT trusted: report the real coordinates.
L4. Manager decision, verbatim: "APPROVE, not NARROW, not HAND OFF", with three
    expanded surfaces (`packages/wiki/src/ingest/web-error-redaction.test.ts`,
    `packages/api/src/host/api-resolutions.test.ts`,
    `test/ingest/markdown-url-faithful.test.ts`) and one fixture treatment each:
    two incidental (T3a, T3b — the fixture input moves, the assertions stay) and one
    that asserts the replaced route itself (T3c, `test/ingest/markdown-url-faithful.test.ts`
    `converts text/html at a .md path to markdown`), whose PRINCIPLE — the content
    type, not the extension, decides that extraction runs — survives at a
    non-markdown path. NARROW was refused because body-gating would restore the
    defect: a server answering `text/html` for a `.md` is exactly the silent store
    this unit removes, and an unparseable body is the normal case, not the exception.
    T3a's second fixture also moves away from an empty `text/html` body at a `.md`
    path; that shape is re-pinned here as S9 rather than dropped.
L5. S6 is unproven by ABSENCE, not satisfied by proof. `git fetch origin --prune` is
    clean, `origin/main` is `6593b1dc` and `git merge-base HEAD origin/main` is
    `6593b1dc`, so main is merged into this branch. The sibling throwing guard
    `fe611861 fix(ingest): refuse an HTML document served as text/markdown` is
    reachable from no remote branch; what main carries is `2d7a0b39` (the
    `looksLikeHtml` sniff inside `servedAsMarkdown`) and `81623f6e` (empty
    unlabelled `.md` body keeps the extraction failure). No conflict exists: the
    two guards key on disjoint media types (this one `text/html`, before the body is
    read; the sibling's `text/markdown` with an HTML-looking body), so they cannot
    both fire. The sibling is NOT cherry-picked. Coexistence remains an open item
    for whoever lands it.
L6. Acceptance verification (`accept-md-html-guard`) closed two gaps AFTER the first
    GREEN, and the ratified rule did not move for either. (i) S1 names
    `application/xhtml+xml` in its exclusion list and no pin existed anywhere in the
    repository, so a later widening would have failed nowhere; the proposed probe
    asserted the xhtml body is extracted, which had never been run and was suspected
    wrong on the theory that a `.md` path with a non-markdown type stores RAW. Observed
    on today's tree instead: the stored body is the extracted prose, so the suspicion
    was wrong and the probe's shape was right for a reason it did not state —
    `application/xhtml+xml` is not one of `UNLABELLED_MEDIA_TYPES`, so the extension
    branch never claims it (`web.ts:141`). The pin now asserts the observation, with the
    deciding line quoted in it. (ii) S5c's non-`.md` path is `/article`, which carries no
    extension at all, so S1's own `.html` example was unpinned; a `.html` path served
    `text/html` now has its own pin (prose stored, no `<h1>`, row exists). Both pins are
    negative by construction and neither changes the rule, the error or the guard.
S11. The two refusals coexist, and their reach order is pinned in both directions. Mine
    decides on the response HEADER before the body is read (`packages/wiki/src/ingest/
    web.ts:296` calls `refuseMarkdownPathServedAsHtml`, `:297` is `response.text()`); the
    sibling's inspects the BODY afterwards, inside `servedAsMarkdown` (`web.ts:190` branch
    -> `web.ts:192` `if (opensAsHtmlDocument(body)) throw new MarkdownHtmlMismatchError(
    mediaType);`, predicate defined at `web.ts:144`, error name `MarkdownHtmlMismatchError`
    from `web.ts:96`). Pin A holds mine's direction: a `.md` path served `text/html` whose
    body opens `<!doctype html` -- the sibling's predicate is satisfiable for that body --
    throws MY error and stores zero rows. Pin B holds the sibling's: a `.md` path served
    `text/markdown` with a doctype body throws `MarkdownHtmlMismatchError` and explicitly
    NOT mine. Both pins assert behaviour that exists only after the merge; neither is a
    RED-then-GREEN pin of this unit's rule.
L7. `main` moved to `bb9acab3` (the doctype guard `fe611861`, through
    `b5da6695 Merge branch 'main' into fix/doctype-under-markdown-header`); `origin/main`
    was still `6593b1dc` and did NOT contain `fe611861` (`git merge-base --is-ancestor
    fe611861 origin/main` -> 1, local `main` -> 0), so local `main` was merged: it is the
    ref that contains `bb9acab3`. Pre-merge HEAD `fabb966d`; clean merge by 'ort', no
    conflicts, merge commit `61f99dd8`. Measured after the merge: my call site is still
    `web.ts:296` with `response.text()` at `:297`, so the header race is unchanged, and the
    sibling's throw is `web.ts:192` inside the markdown-declaration branch. Both coexistence
    pins pass: Pin A (`text/html` + doctype body) throws `MarkdownPathServedAsHtmlError` with
    zero rows; Pin B (`text/markdown` + doctype body) throws `MarkdownHtmlMismatchError` and
    not mine. `redact-url.ts` and `api-resolutions.ts` are unchanged since `aed5e361` (empty
    `git diff --stat`). The sibling's own suite
    `test/ingest/markdown-html-doctype-mismatch.test.ts` is still green (12 passed) with my
    predicate in the tree.
