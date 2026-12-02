#!/usr/bin/env bash
# scripts/vendor-e2e-run.sh
#
# The ONE entry to the real-vendor ingest lane (`pnpm test:vendor-e2e`), and the only thing on this
# path that touches an environment FILE. It follows the technique
# `docs/vendor-integration-tests.md` documents under "How the variables reach the process": a
# subshell, `set -a` around the source, `set +a` after it, and nothing printed at any step.
#
#   ( ... )   the exports end with the command instead of surviving in the caller's shell
#   set -a    marks sourced assignments for export; WITHOUT it `pnpm`/`node` inherit nothing and the
#             preflight reports every required name missing — indistinguishable from a wrong path
#   || exit 1 stop before the suite when the file is absent or unreadable, instead of reaching the
#             preflight and paying for its advice
#   set +a    stops auto-exporting for anything else inside the subshell
#
# THE UNSET IS THE POINT. Sourcing brings the WHOLE file, and an operator's `.env` almost certainly
# names `DATABASE_URL` — which outranks the per-run `AKS_DATABASE_URL` the test chain publishes
# (`packages/llmwiki-kg/ts/src/database-url.ts`). The lane's database must be the ephemeral pgvector
# container, so the wrapper takes the credentials and DROPS the database: a pinned database would make
# this BILLED run write where it does not own.
#
# `VENDOR_E2E_ENV_FILE` overrides which file is sourced; the default is the project `.env`.
# NOTHING HERE ECHOES ANYTHING: no `set -x`, no printing of a sourced value, ever.
set -u

(
  set -a
  . "${VENDOR_E2E_ENV_FILE:-./.env}" || exit 1
  set +a
  unset DATABASE_URL AKS_DATABASE_URL AKS_TEST_DATABASE_URL LLMWIKI_TEST_DATABASE_URL \
        POSTGRES_URL POSTGRES_HOST PGHOST PGPORT PGDATABASE PGUSER PGPASSWORD
  node scripts/vendor-e2e-preflight.ts &&
    exec node_modules/.bin/vitest run --config vitest.vendor-e2e.config.ts
)
