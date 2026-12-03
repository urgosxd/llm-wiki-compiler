#!/usr/bin/env bash
# scripts/fallow-ci.sh
#
# Run the same gate GitHub Actions uses for the `codebase-health` job, so
# issues that would block PR merge surface locally before pushing.
#
# What this mirrors: `fallow audit --gate new-only`, the form the KG gate
# (`npm run fallow:kg`) already uses and the form CI's pull_request runs get
# from the action wrapper's `auto-changed-since` input. `audit` only analyzes
# files in the changeset and fails on the findings it attributes to that
# changeset, so pre-existing debt — 20 clone groups below fallow's own
# duplication threshold on a clean tree — no longer fails the local gate the
# way the old combined-report total did. See docs/fallow-gates.md.
#
# Base ref: `FALLOW_BASE` names the comparison base explicitly and is forwarded to
# the tool as `--changed-since <resolved sha>`; when it is unset the script falls back
# to the merge-base of the configured main ref below, which is what CI manufactures at
# the event's own base. A fallback is acceptable ONLY because a zero-file comparison
# can no longer pass: `scripts/check-fallow-report.mjs` fails (exit 2) on any report
# that says `changed_files_count: 0`.
#
# The two ways of having no base are named apart, never pooled into one silent path:
#   * `FALLOW_BASE` naming a ref this checkout cannot resolve to a commit (a typo, a
#     stale SHA, a branch that was never fetched) is FATAL — exit 2 on stderr, naming
#     that ref, before the analyzer runs. Measuring the whole tree when the caller asked
#     for a changeset is a wrong answer, not a degraded one.
#   * The ref resolves but shares no common ancestor with HEAD (shallow or grafted
#     history is the shape), or the default ref does not resolve at all: the gate still
#     runs, but WITHOUT `--changed-since`, and says so unconditionally on stderr — the
#     whole tree, not a changeset — with the report gate's zero-file refusal as the
#     backstop.
#
# The script still refreshes and reports the configured remote base below, because a
# fork workflow points `origin` at the fork.
#
# That base is also checked before the gate runs: when it IS HEAD the audit compares
# HEAD against HEAD and reports a pass, which reads exactly like a clean changeset.
# See `refuse_vacuous_base` below.
#
# IMPORTANT — known parity gap:
#   fallow's clone-detection has empirical platform variation. The same
#   command, fallow version, commit, and base SHA can return 0 dupes on
#   macOS arm64 and 1+ dupes on the CI Linux x64 runner. This is a
#   tooling-level limitation, not a config bug. This script catches
#   most issues most of the time. CI declares this gate — the
#   `codebase-health` job runs `fallow:ci` — but CI has created no
#   run since 2026-11-29T21:44:01Z, so the authoritative comparison
#   is the one run by hand, recorded with the sha it ran against.
#   When CI flags a clone you can't reproduce locally, just dedupe by
#   intent and re-push.

set -euo pipefail

# Resolve the upstream base branch ref. Forks should configure an
# `upstream` remote pointing at atomicmemory/llm-wiki-compiler so the
# script compares against the canonical main, not the fork's main.
if git remote get-url upstream >/dev/null 2>&1; then
  BASE_REMOTE="upstream"
else
  BASE_REMOTE="origin"
fi
BASE_REF="${FALLOW_BASE:-${BASE_REMOTE}/main}"

# Refresh the base ref so the merge-base reflects what CI's PR base SHA
# would point at right now. A fetch failure (offline, auth issue) is
# non-fatal — we'll fall back to whatever's already cached locally.
git fetch --quiet "$BASE_REMOTE" main || \
  echo "warning: could not fetch ${BASE_REF}; using last-known cached state."

# An explicit base this checkout cannot resolve to a COMMIT is a configuration error —
# a typo, a stale SHA, a branch that was never fetched — and the one shape that must not
# degrade: the run would silently measure the whole tree while the caller believes a
# changeset was measured. Fail before the analyzer can run, naming the ref.
#
# The test is `git cat-file -e "<ref>^{commit}"`, NOT `git rev-parse --verify`: rev-parse
# accepts a 40-hex SHA whose object is absent, which is exactly the stale-SHA case.
# Only an explicit base is fatal; an unresolvable DEFAULT ref keeps the loud degraded path
# below, because a scratch checkout with no remote has no `${BASE_REMOTE}/main` to resolve.
if [ -n "${FALLOW_BASE:-}" ] && ! git cat-file -e "${BASE_REF}^{commit}" 2>/dev/null; then
  echo "Fallow CI: refusing to run — FALLOW_BASE names \"${BASE_REF}\", which this checkout cannot resolve to a commit, so there is no base to compare against. A typo, a stale SHA, and a branch that was never fetched all look like this. Point FALLOW_BASE at a ref this checkout can resolve (or fetch that branch) and re-run; nothing was analyzed here." >&2
  exit 2
fi

# `git merge-base` returns non-zero when the ref is missing or there's no
# common ancestor. Suppress the failure with `|| true` so the empty-result
# fallback below is reachable under `set -e`.
BASE_SHA=$(git merge-base "$BASE_REF" HEAD 2>/dev/null || true)

# One invocation for both paths: the base this script resolved is forwarded as
# `--changed-since`, so the comparison the report describes is the one named here and
# cannot be re-derived behind the checker's back. The checker additionally fails
# closed (exit 2) when the report proves no new-only attribution, and fails (exit 2)
# when the report says `changed_files_count: 0` — a pass over zero compared files.
#
# Handle the one base the checker CANNOT catch, in two modes. `audit` attributes
# against its own merge-base with the local default branch; when local `main`
# already contains everything this checkout has, that merge-base IS HEAD, so the
# run compares HEAD against itself and the report reads `changed_files_count: 0`,
# `verdict: pass`, every introduced counter 0 — indistinguishable from "compared
# and found nothing". The condition is that COMPARISON, not SHA equality: `main`
# merely being ahead of HEAD produces it too. The document cannot prove it,
# because `base_ref` names a REF ("main") and `head_sha` is abbreviated, never the
# resolved base commit. So the comparison happens here, where git is, before the
# analyzer runs rather than after.
#
#   FALLOW_CI_REQUIRE_DISTINCT_BASE=1  -> fatal (exit 2). CI sets this, so a CI run
#                                        can never be green having compared nothing.
#   unset / anything else             -> a warning on stderr, then the analyzer
#                                        decides. This is the local default, and it
#                                        is deliberate: `.husky/pre-commit` and
#                                        `gates:static` both run this script, and a
#                                        branch whose first commit has not landed yet
#                                        has HEAD == main, so a fatal check here would
#                                        make every branch's first commit impossible —
#                                        and `AGENTS.md` forbids `--no-verify`. The
#                                        verdict is still never a silent green: the
#                                        checker refuses a report that compared zero
#                                        files, and a dirty tree at HEAD is a real
#                                        comparison of a nonzero number of files.
#
# Neither mode is silent: the warning is emitted by this script, on stderr, so
# fallow's `-q` cannot suppress it.
refuse_vacuous_base() {
  local head ref base remedy
  head=$(git rev-parse HEAD 2>/dev/null || true)
  # Judge the ref this run is actually measured against. An explicit `FALLOW_BASE` is the
  # comparison the analyzer receives as `--changed-since`, so it is also the ref that can be
  # HEAD; asking about `refs/heads/main` instead announced "compared nothing" over a real
  # comparison of a nonzero number of files. Unset keeps the historical subject
  # `refs/heads/main`, deliberately NOT `${BASE_REMOTE}/main`: that ref is the analyzer's
  # default, a different one, and widening this guard to it would change the unset path.
  ref="${FALLOW_BASE:-refs/heads/main}"
  base=$(git merge-base "$ref" HEAD 2>/dev/null || true)
  [ -n "$head" ] && [ "$base" = "$head" ] || return 0
  # Honouring the variable is not trusting it: an explicit base that resolves to HEAD is
  # still vacuous, so every ref goes through the same comparison above and the same refusal.
  remedy="Move local main to the real comparison base, or check out the branch you meant to gate."
  [ -z "${FALLOW_BASE:-}" ] || remedy="Point FALLOW_BASE at a base that is not HEAD, or check out the branch you meant to gate."
  if [ "${FALLOW_CI_REQUIRE_DISTINCT_BASE:-}" = "1" ]; then
    echo "Fallow CI: refusing to run — ${ref} already contains everything this checkout has (merge-base(${ref}, HEAD) is HEAD, ${head}), so the gate compared nothing and a pass would be a statement about nothing. ${remedy}" >&2
    exit 2
  fi
  echo "Fallow CI: WARNING — ${ref} already contains everything this checkout has (merge-base(${ref}, HEAD) is HEAD, ${head}), so the gate compared nothing. Committing your work is what makes it comparable; CI sets FALLOW_CI_REQUIRE_DISTINCT_BASE=1 and refuses this shape instead." >&2
}

run_gate() {
  refuse_vacuous_base
  ./node_modules/.bin/fallow --root . audit --format json --gate new-only -q "$@" \
    | node scripts/check-fallow-report.mjs
}

if [ -z "$BASE_SHA" ]; then
  # No merge-base, for reasons that must never read alike. An explicit base that does not
  # resolve already exited above, so what remains is the default ref, which either does not
  # resolve (no remote, or a missing branch) or resolves but shares no ancestor with HEAD
  # (shallow or grafted history). Either way the changeset is gone, so the omission of
  # --changed-since is stated unconditionally on stderr, where fallow's `-q` cannot hide it.
  if git cat-file -e "${BASE_REF}^{commit}" 2>/dev/null; then
    echo "Fallow CI: WARNING — ${BASE_REF} exists but shares no common ancestor with HEAD (shallow or grafted history is the shape), so this run has NO base to name and therefore runs WITHOUT --changed-since: it compares the whole tree, not a changeset, and its verdict is not a statement about your changes alone. Set FALLOW_BASE=<ref> to name the comparison explicitly. The report gate still refuses a report that compared zero files, so this path cannot pass over nothing." >&2
  else
    echo "Fallow CI: WARNING — ${BASE_REF} does not resolve to a commit in this checkout, so this run has NO base to name and therefore runs WITHOUT --changed-since: it compares the whole tree, not a changeset, and its verdict is not a statement about your changes alone. Set FALLOW_BASE=<ref> to name the comparison explicitly. The report gate still refuses a report that compared zero files, so this path cannot pass over nothing." >&2
  fi
  run_gate
else
  echo "Running fallow audit --gate new-only --changed-since ${BASE_SHA} (the merge-base with ${BASE_REF})."
  run_gate --changed-since "$BASE_SHA"
fi
