#!/usr/bin/env bash
# scripts/fallow-kg.sh
#
# The KG gate: `fallow audit --gate new-only` scoped to `packages/llmwiki-kg/ts`
# with its three per-analysis baselines, piped through the shared report gate
# (`scripts/check-fallow-report.mjs`) so this gate and `scripts/fallow-ci.sh`
# enforce one rule instead of two opinions.
#
# WHY A WRAPPER, and not the one-line `fallow` invocation this replaced. That
# invocation passed no base at all, so `audit` derived one from the current
# branch — which on a feature branch is the branch itself. The report then said
# `base_ref: "<its own branch>"`, `changed_files_count: 0`, every counter 0, and
# exited 0: a pass over nothing, indistinguishable from a clean changeset. It had
# never measured anything. A guard cannot live in a package.json string, so the
# invocation moved here, unchanged, and gained exactly two things: the base, and
# the checker.
#
# BASE (environment): `FALLOW_BASE`
#   Names the comparison base explicitly and is forwarded to the tool as
#   `--changed-since <resolved sha>`, the same variable `scripts/fallow-ci.sh`
#   reads. Set it to the commit the changeset is measured against, e.g.
#   `FALLOW_BASE=a64161dc pnpm run fallow:kg`.
#
#   When it is unset the script mirrors `scripts/fallow-ci.sh` exactly: it selects
#   `BASE_REMOTE` (`upstream` when a fork configured one, otherwise `origin`),
#   refreshes it, and takes `--changed-since` from the merge-base of that
#   remote-tracking ref `${BASE_REMOTE}/main` with HEAD. The default used to be the
#   LOCAL `main`, and that is the defect this shape repairs: standing ON `main`,
#   `git merge-base main HEAD` IS HEAD, so the audit compared zero files against the
#   commit it was measuring and `scripts/check-fallow-report.mjs` failed closed. A
#   remote-tracking ref cannot take that shape while local commits are unpushed.
#
#   A fallback is acceptable ONLY because a zero-file comparison can no longer pass:
#   the checker fails (exit 2) on any report that says `changed_files_count: 0`,
#   naming the base it used. Only one shape has no base to name at all — no
#   `FALLOW_BASE` and no merge-base with `${BASE_REMOTE}/main` — and there the flag
#   is omitted so the analyzer resolves its own base, with that same guard as the
#   backstop.
#
# The analyzer flags are byte-identical to the invocation this wrapper replaced;
# nothing here changes what fallow counts, its thresholds, or its baselines.
# Baseline paths resolve relative to `--root`, which is why they are written as
# `baselines/<name>-baseline.json` (see `docs/fallow-gates.md`). Run it from the
# repository root — `pnpm run fallow:kg` always does.

set -euo pipefail

# Resolve the upstream base branch ref, exactly as `scripts/fallow-ci.sh` does: a fork
# points `origin` at the fork, so `upstream` names the canonical main when configured.
if git remote get-url upstream >/dev/null 2>&1; then
  BASE_REMOTE="upstream"
else
  BASE_REMOTE="origin"
fi
BASE_REF="${FALLOW_BASE:-${BASE_REMOTE}/main}"

# Refresh the base ref so the merge-base reflects what CI's PR base SHA would point at
# right now. A fetch failure (offline, auth issue) is non-fatal — the last-known
# cached state is used instead, and the checker still refuses a vacuous comparison.
git fetch --quiet "$BASE_REMOTE" main || \
  echo "warning: could not fetch ${BASE_REF}; using last-known cached state."

# `git merge-base` returns non-zero when the ref is missing or there is no common
# ancestor. `|| true` keeps the empty-result fallback reachable under `set -e`.
BASE_SHA=$(git merge-base "$BASE_REF" HEAD 2>/dev/null || true)

run_gate() {
  ./node_modules/.bin/fallow --root packages/llmwiki-kg/ts -c packages/llmwiki-kg/ts/.fallowrc.json \
    audit --format json --gate new-only \
    --dead-code-baseline baselines/dead-code-baseline.json \
    --health-baseline baselines/health-baseline.json \
    --dupes-baseline baselines/dupes-baseline.json \
    -q "$@" | node scripts/check-fallow-report.mjs
}

if [ -z "$BASE_SHA" ]; then
  echo "No merge-base with ${BASE_REF}, so there is no base to name; running the KG audit gate without --changed-since. Set FALLOW_BASE=<ref> to name the comparison explicitly. The report gate still refuses zero compared files, so this path cannot pass over nothing."
  run_gate
else
  echo "Running fallow audit --gate new-only --changed-since ${BASE_SHA} (the merge-base with ${BASE_REF}) over packages/llmwiki-kg/ts."
  run_gate --changed-since "$BASE_SHA"
fi
