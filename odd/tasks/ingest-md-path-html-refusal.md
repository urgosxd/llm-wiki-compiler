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
