#!/bin/sh
# .husky/lib/node-runtime.sh — the ONE definition of the Node major this hook chain accepts.
#
# SOURCED, never executed. Every hook that runs Node starts with these lines and nothing else
# about runtimes. A hook that runs no Node is exempt: `.husky/post-checkout` never sources
# this file, because it must always exit 0 and this helper exits non-zero when no accepted
# Node major can be proven:
#
#     hook_dir=.
#     case $0 in */*) hook_dir=${0%/*} ;; esac
#     . "$hook_dir/lib/node-runtime.sh"
#     llmwiki_hook_use_node <hook-name> "$@"
#
# No hook carries a version literal, a version-manager path or a candidate list of its own.
# This repository has already paid for private copies of `verdictClause`; the runtime
# decision is the same class of shared fact, so it lives in exactly one file.
#
# WHY the major is fixed at 24, and why it is not `engines`' `>=24`
# ----------------------------------------------------------------
# `.github/workflows/ci.yml` DECLARES a single `node-version: [24]` for `build-and-test`,
# and that declaration is what fixes the major here: the gate has to decide the runtime the
# declared job would, so it looks for major 24 and nothing else. CI is NOT the gate of
# record — it has created no run since `2026-11-29T21:44:01Z`. The gate of record is the
# full suite run BY HAND, and it has to run on the major this hook insists on.
# `>=24` is not interchangeable: a host whose only Node is 25 would be re-executed into 25
# and then refused, which is a measured defect of this chain — a hook that runs the gate
# under a runtime CI never uses has measured nothing. When no major-24 binary can be
# proven, the gate refuses and names the requirement instead of proceeding.
#
# ENVIRONMENT
# -----------
# LLMWIKI_HOOK_NODE         Explicit path to the Node 24 binary to use. It is only a first
#                           CANDIDATE: it is probed like every other candidate, so a path
#                           that is not major 24 is skipped rather than trusted.
# LLMWIKI_HOOK_NODE_REEXEC  Loop guard, exported before this file re-executes a hook. If it
#                           is already set and the Node in effect is still not major 24,
#                           the hook refuses instead of re-executing a second time.
#
# CANDIDATE ORDER
# ---------------
# 1. `$LLMWIKI_HOOK_NODE`                    the explicit override.
# 2. `$NVM_BIN/node`                         the nvm install already active in this shell.
# 3. every directory on the inherited `PATH`, in `PATH` order.
# 4. `$HOME/.nvm/versions/node/v24*/bin`     nvm installs of the required major.
# 5. the well-known system locations, and ONLY when `PATH` carried no `node` at all.
#    A `node` on `PATH` means a developer chose that runtime; an unversioned distro binary
#    must never silently replace it, because `/usr/bin/node` is major 24 on one host and
#    major 22 on the next, and a gate whose verdict depends on the host rather than on the
#    environment is the defect this helper exists to remove. The refusal names the
#    override for that case.
#
# Every candidate is probed by RUNNING it: it is selected only when it answers `--version`
# with major 24. Existence is never trusted, and a probe that fails is expected rather
# than fatal, so it is guarded for the `set -e` every hook runs under.

# The one definition of the required major. Nothing else in this repository repeats it.
LLMWIKI_HOOK_NODE_MAJOR=24

# Version reported by a candidate binary, or failure when it cannot answer `--version`.
_llmwiki_node_version() {
  [ -n "${1-}" ] || return 1
  _llmwiki_answered=$("$1" --version 2>/dev/null) || return 1
  case $_llmwiki_answered in
    v[0-9]*) printf '%s\n' "$_llmwiki_answered" ;;
    *) return 1 ;;
  esac
}

# Major number of a version string: "v24.21.0" -> "24".
_llmwiki_major_of() {
  _llmwiki_digits=${1#v}
  printf '%s\n' "${_llmwiki_digits%%.*}"
}

# The `node` binary under each directory of a PATH-style string, in that order.
# Builtins and parameter expansion only: this runs while `PATH` may itself be the problem.
_llmwiki_nodes_on_path() {
  _llmwiki_rest=${1-}
  while [ -n "$_llmwiki_rest" ]; do
    _llmwiki_dir=${_llmwiki_rest%%:*}
    case $_llmwiki_rest in
      *:*) _llmwiki_rest=${_llmwiki_rest#*:} ;;
      *) _llmwiki_rest= ;;
    esac
    if [ -n "$_llmwiki_dir" ] && [ -x "$_llmwiki_dir/node" ]; then
      printf '%s\n' "$_llmwiki_dir/node"
    fi
  done
}

# Every candidate binary, in the documented order, one per line.
_llmwiki_candidates() {
  _llmwiki_on_path=$(_llmwiki_nodes_on_path "${PATH-}")
  if [ -n "${LLMWIKI_HOOK_NODE-}" ]; then printf '%s\n' "$LLMWIKI_HOOK_NODE"; fi
  if [ -n "${NVM_BIN-}" ]; then printf '%s\n' "$NVM_BIN/node"; fi
  if [ -n "$_llmwiki_on_path" ]; then printf '%s\n' "$_llmwiki_on_path"; fi
  for _llmwiki_dir in "${HOME:-/nonexistent}"/.nvm/versions/node/v"$LLMWIKI_HOOK_NODE_MAJOR"*/bin; do
    if [ -x "$_llmwiki_dir/node" ]; then printf '%s\n' "$_llmwiki_dir/node"; fi
  done
  if [ -z "$_llmwiki_on_path" ]; then
    for _llmwiki_dir in /usr/local/bin /opt/homebrew/bin /usr/bin; do
      if [ -x "$_llmwiki_dir/node" ]; then printf '%s\n' "$_llmwiki_dir/node"; fi
    done
  fi
}

# Put the hook on the required Node major, or refuse with one line naming the requirement.
#
# Returns 0 without printing anything when the Node already in effect is the required
# major. Otherwise it re-executes the hook under the first proven candidate, and exits 1
# when no candidate proves itself.
llmwiki_hook_use_node() {
  _llmwiki_hook=${1:-hook}
  shift || true

  _llmwiki_active=$(command -v node 2>/dev/null) || _llmwiki_active=""
  if [ -n "$_llmwiki_active" ]; then
    _llmwiki_active_version=$(_llmwiki_node_version "$_llmwiki_active") || _llmwiki_active_version=""
    if [ -n "$_llmwiki_active_version" ] && [ "$(_llmwiki_major_of "$_llmwiki_active_version")" = "$LLMWIKI_HOOK_NODE_MAJOR" ]; then
      return 0
    fi
  fi

  # The candidate list is read from a here-document on fd 3 so the hook's own stdin (git
  # passes pre-push its refs there) survives the re-exec intact.
  _llmwiki_tried=0
  while IFS= read -r _llmwiki_candidate <&3; do
    [ -n "$_llmwiki_candidate" ] || continue
    _llmwiki_tried=$((_llmwiki_tried + 1))
    _llmwiki_version=$(_llmwiki_node_version "$_llmwiki_candidate") || _llmwiki_version=""
    [ -n "$_llmwiki_version" ] || continue
    [ "$(_llmwiki_major_of "$_llmwiki_version")" = "$LLMWIKI_HOOK_NODE_MAJOR" ] || continue
    # Re-executing once is the fix; re-executing after that is a loop.
    if [ -n "${LLMWIKI_HOOK_NODE_REEXEC-}" ]; then break; fi
    case $_llmwiki_candidate in
      */*) _llmwiki_bin=${_llmwiki_candidate%/*} ;;
      *) _llmwiki_bin=. ;;
    esac
    printf '%s: re-executing under %s (%s), the gate accepts only Node %s and this shell is not running it.\n' \
      "$_llmwiki_hook" "$_llmwiki_candidate" "$_llmwiki_version" "$LLMWIKI_HOOK_NODE_MAJOR" >&2
    LLMWIKI_HOOK_NODE_REEXEC=1
    export LLMWIKI_HOOK_NODE_REEXEC
    PATH=$_llmwiki_bin${PATH:+:$PATH}
    export PATH
    # The shell is named by absolute path on purpose: this file exists because `PATH` may
    # be the broken thing, so the re-exec must not need a `PATH` lookup to find `sh`.
    exec /bin/sh -e "$0" "$@" 3<&-
  done 3<<EOF
$(_llmwiki_candidates)
EOF

  printf '%s: no Node %s found; this gate runs only on Node %s (tried %s candidates). Install Node %s or set LLMWIKI_HOOK_NODE=<path to a Node %s binary>.\n' \
    "$_llmwiki_hook" "$LLMWIKI_HOOK_NODE_MAJOR" "$LLMWIKI_HOOK_NODE_MAJOR" "$_llmwiki_tried" \
    "$LLMWIKI_HOOK_NODE_MAJOR" "$LLMWIKI_HOOK_NODE_MAJOR" >&2
  exit 1
}
