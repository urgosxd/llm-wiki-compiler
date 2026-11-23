/**
 * @file test/schema/unregistered-tenant-table-check.test.ts
 * @description Pin the second question `scripts/apply-schemas.sh --check` answers — is every
 * tenant table in the database actually DECLARED — in the ways it can be answered wrongly: a
 * tenant table it cannot see, a drift it cannot clear, a count reported as an exit status, and a
 * failure that hides the one honest way out.
 *
 * ## The defects this file exists for
 *
 * 1. The catalog query filtered on `relrowsecurity`, so a table carrying `stack_id` with row-level
 *    security switched OFF was invisible to BOTH checks: it is not on the list, so
 *    `check_tenant_isolation` never asks about it, and it failed the unregistered-table query's
 *    own `where` clause. A tenant table with no policy at all — the worst case there is —
 *    therefore passed the check that exists to find exactly that.
 * 2. The two controls contradict each other on a drifted database: this one demands every
 *    `stack_id` table be registered, while `test/schema/tenant-registration-coverage.test.ts`
 *    demands every registered table be created by a registered file. A legacy table created by
 *    neither had no non-destructive remedy, and a control that cannot be satisfied honestly is
 *    one an operator disables — `--no-verify` is how. `LEGACY_TENANT_TABLES_EXEMPT` is the
 *    declared, visible way out, and the FAILURE output has to show it, with its reasons, or the
 *    escape hatch is only findable by reading this repository's source.
 * 3. `return "$missing"` used the offender COUNT as the exit status, so 256 offenders exited `0`
 *    and the caller's `||` guard let the runner print its ok line over a broken database.
 *
 * ## Why the declared-exemption cases run a COPY of the runner
 *
 * The exemption array is a source-level declaration whose default is empty, so the only way to
 * exercise it without exempting a table for the whole repository is to hand `bash` a copy of the
 * runner whose array carries the entry. That copy lives in a scratch directory outside the
 * worktree and differs from `scripts/apply-schemas.sh` in that array ALONE; the schema-parity
 * checker is symlinked in from the real repository, so the column half still runs against the
 * real files and a genuine column drift would still fail these cases.
 *
 * ## The databases are created by this suite and by nothing else
 *
 * `createSuiteDatabase` mints `llmwiki_suite_*` databases on the test server, builds each from the
 * file list the runner registers, and drops them in `afterAll`. No shared or developer database is
 * named here; every offender below is a table this suite created on purpose.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createSuiteDatabase, type SuiteDatabase } from "../fixtures/per-run-database.js";
import { connectionEnv, runCheckMode, runSql } from "./tenant-registration-helpers.js";

/** Repository root, from this file, so the caller's cwd cannot matter. */
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The runner whose check mode owns both tenant-table arrays. */
const RUNNER = "scripts/apply-schemas.sh";

/** The green line the check must never print while an offender is present. */
const OK_LINE = "ok: every tenant table enforces row-level security.";

/** Header of the block that must appear on the failure path, never on a green one. */
const EXEMPTIONS_IN_FORCE = "declared tenant-table exemptions in force";

/** The one-line remedy that must accompany a failure: two honest options, no bypass. */
const REMEDY =
  "remedy: register the table in REQUIRED_TENANT_TABLES if a registered schema file creates it, " +
  "or add a reviewed entry to LEGACY_TENANT_TABLES_EXEMPT with a reason if it is a legacy " +
  "object. Do not disable this check.";

/** Offender wording for a table that does have row-level security. */
const RLS_OFFENDER = "has stack_id and row-level security but is not in REQUIRED_TENANT_TABLES";

/** Offender wording for the case no filter may ever hide: a tenant table with NO policy. */
const NO_RLS_OFFENDER = "has stack_id and NO row-level security, and is not in REQUIRED_TENANT_TABLES";

/** A tenant table with row-level security that no list names. */
const RLS_PROBE = "public.probe_unregistered_tenant";

/** A tenant table with `stack_id` and NO row-level security. */
const NO_RLS_PROBE = "public.probe_unsecured_tenant";

/** A tenant table declared exempt: not an offender, and named in the output. */
const EXEMPT_PROBE = "public.probe_exempt_tenant";

/** The reason that must travel with {@link EXEMPT_PROBE} into the failure output. */
const EXEMPT_REASON = "legacy table from the 2023 importer, scheduled for retirement";

/** An exemption that matches nothing in the catalog: a stale entry must be visible too. */
const STALE_PROBE = "public.probe_absent_tenant";

/**
 * The runner's own text with `LEGACY_TENANT_TABLES_EXEMPT` carrying `entries`.
 *
 * Only that one array body is replaced, and the array must close at column zero — the runner
 * declares every array that way, so a silent no-op rewrite cannot pass as an injected exemption.
 *
 * @param entries - `"schema.table|reason"` entries the copy declares exempt.
 * @returns The runner's source, otherwise unchanged.
 */
function runnerWithExemptions(entries: readonly string[]): string {
  const text = readFileSync(path.join(REPO_ROOT, RUNNER), "utf8");
  const marker = "LEGACY_TENANT_TABLES_EXEMPT=(";
  const start = text.indexOf(marker);
  if (start === -1) throw new Error(`${RUNNER} declares no ${marker} array`);
  const end = text.indexOf("\n)", start);
  if (end === -1) throw new Error(`${RUNNER}'s ${marker} array does not close at column zero`);
  const body = entries.map((entry) => `  "${entry}"`).join("\n");
  return `${text.slice(0, start + marker.length)}\n${body}${text.slice(end)}`;
}

/**
 * Write a runnable copy of the runner into the scratch tree, with the checker symlinked in.
 *
 * The copy's `REPO_ROOT` is the scratch directory, so `scripts/schema-parity-check.ts` must exist
 * there. A symlink keeps it the REAL checker, which anchors its own root at the repository and
 * therefore still compares real declared columns against the real database.
 *
 * @param scratch - Scratch directory outside the worktree.
 * @param name - File name for this variant, so two variants never overwrite each other.
 * @param entries - `"schema.table|reason"` entries this variant declares exempt.
 * @returns The absolute path to hand `bash`.
 */
function writeRunnerVariant(scratch: string, name: string, entries: readonly string[]): string {
  const scripts = path.join(scratch, "scripts");
  mkdirSync(scripts, { recursive: true });
  const copy = path.join(scripts, name);
  writeFileSync(copy, runnerWithExemptions(entries), "utf8");
  const checker = path.join(scripts, "schema-parity-check.ts");
  if (!existsSync(checker)) {
    symlinkSync(path.join(REPO_ROOT, "scripts/schema-parity-check.ts"), checker);
  }
  return copy;
}

/**
 * A `psql` wrapper that fails on the table-catalog query and forwards everything else.
 *
 * The forwarded command is the host's own connection form, so only the one query fails. The
 * catalog query is the only one that names `stack_id`; the row-level-security probe, the policy
 * count and the column read never mention it, which is what makes the failure selective.
 *
 * @param scratch - Scratch directory outside the worktree.
 * @param connection - The connection form to forward to.
 * @returns The absolute path to set as `PSQL`.
 */
function catalogFailingWrapper(scratch: string, connection: Record<string, string>): string {
  const forward = connection.PSQL ?? `psql ${connection.DATABASE_URL ?? ""}`;
  const wrapper = path.join(scratch, "psql-catalog-fails.sh");
  const script = [
    "#!/bin/sh",
    'for argument in "$@"; do',
    '  case "$argument" in',
    "    *stack_id*) echo 'psql: simulated catalog failure' >&2; exit 1 ;;",
    "  esac",
    "done",
    `exec ${forward} "$@"`,
    "",
  ].join("\n");
  writeFileSync(wrapper, script, { mode: 0o755 });
  return wrapper;
}

/** Create a per-run table with `stack_id`, and optionally a policy-less-enabled tenancy. */
async function createProbe(url: string, table: string, withRls: boolean): Promise<void> {
  await runSql(url, `create table ${table} (stack_id uuid not null, note text)`);
  if (withRls) await runSql(url, `alter table ${table} enable row level security`);
}

let offenderRls: SuiteDatabase;
let offenderNoRls: SuiteDatabase;
let declaredExempt: SuiteDatabase;
let mixed: SuiteDatabase;
let scratch = "";

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "unregistered-tenant-"));
  offenderRls = await createSuiteDatabase("unregistered-tenant-rls");
  await createProbe(offenderRls.url, RLS_PROBE, true);
  offenderNoRls = await createSuiteDatabase("unregistered-tenant-no-rls");
  await createProbe(offenderNoRls.url, NO_RLS_PROBE, false);
  declaredExempt = await createSuiteDatabase("unregistered-tenant-exempt");
  await createProbe(declaredExempt.url, EXEMPT_PROBE, true);
  mixed = await createSuiteDatabase("unregistered-tenant-mixed");
  await createProbe(mixed.url, RLS_PROBE, true);
  await createProbe(mixed.url, EXEMPT_PROBE, true);
}, 300_000);

afterAll(async () => {
  await offenderRls?.drop();
  await offenderNoRls?.drop();
  await declaredExempt?.drop();
  await mixed?.drop();
  if (scratch !== "") rmSync(scratch, { recursive: true, force: true });
}, 120_000);

describe("a tenant table the registration list does not name", () => {
  it("fails the check, names the table with its row-level-security state, and shows the way out", () => {
    const result = runCheckMode(connectionEnv(offenderRls.url));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`  UNREGISTERED TENANT TABLE: ${RLS_PROBE} ${RLS_OFFENDER}`);
    expect(result.stderr).toContain("drift detected.");
    expect(result.stdout).not.toContain(OK_LINE);
    expect(result.stderr).toContain(`${EXEMPTIONS_IN_FORCE}: none`);
    expect(result.stderr).toContain(REMEDY);
  });

  it("fails the check on a stack_id table whose row-level security is OFF, and says so", () => {
    const result = runCheckMode(connectionEnv(offenderNoRls.url));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`  UNREGISTERED TENANT TABLE: ${NO_RLS_PROBE} ${NO_RLS_OFFENDER}`);
    expect(result.stderr).not.toContain(RLS_OFFENDER);
    expect(result.stdout).not.toContain(OK_LINE);
  });
});

describe("a tenant table the runner declares exempt", () => {
  it("is not an offender, is named in the output, and leaves the check green", () => {
    const runner = writeRunnerVariant(scratch, "exempt.sh", [`${EXEMPT_PROBE}|${EXEMPT_REASON}`]);
    const result = runCheckMode(connectionEnv(declaredExempt.url), runner);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`exempt tenant table (declared): ${EXEMPT_PROBE}`);
    expect(result.stdout).toContain(OK_LINE);
    expect(`${result.stdout}${result.stderr}`).not.toContain("UNREGISTERED TENANT TABLE");
    expect(`${result.stdout}${result.stderr}`).not.toContain(EXEMPTIONS_IN_FORCE);
    expect(`${result.stdout}${result.stderr}`).not.toContain("remedy:");
  });

  it("reports an exemption that matches nothing, so a stale entry cannot pass unseen", () => {
    const runner = writeRunnerVariant(scratch, "stale.sh", [
      `${EXEMPT_PROBE}|${EXEMPT_REASON}`,
      `${STALE_PROBE}|table dropped in 2024`,
    ]);
    const result = runCheckMode(connectionEnv(declaredExempt.url), runner);
    expect(result.stderr).toContain(`stale exemption, no such table: ${STALE_PROBE}`);
    expect(result.stdout).toContain(`exempt tenant table (declared): ${EXEMPT_PROBE}`);
    expect(result.stdout).toContain(OK_LINE);
  });

  it("prints every exemption in force, with its reason, when an offender makes the check fail", () => {
    const runner = writeRunnerVariant(scratch, "mixed.sh", [`${EXEMPT_PROBE}|${EXEMPT_REASON}`]);
    const result = runCheckMode(connectionEnv(mixed.url), runner);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`  UNREGISTERED TENANT TABLE: ${RLS_PROBE} ${RLS_OFFENDER}`);
    expect(result.stderr).not.toContain(`${EXEMPT_PROBE} has stack_id`);
    expect(result.stderr).toContain(`${EXEMPTIONS_IN_FORCE}:`);
    expect(result.stderr).toContain(`  ${EXEMPT_PROBE}  -> ${EXEMPT_REASON}`);
    expect(result.stderr).toContain(REMEDY);
    expect(result.stdout).not.toContain(OK_LINE);
  });
});

describe("the table catalog itself", () => {
  it("fails closed with exit 2 when the catalog cannot be read", () => {
    const wrapper = catalogFailingWrapper(scratch, connectionEnv(declaredExempt.url));
    const result = runCheckMode({ PSQL: wrapper });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("error: cannot read the table catalog.");
    expect(result.stdout).not.toContain(OK_LINE);
  });
});
