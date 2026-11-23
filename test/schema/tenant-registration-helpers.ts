/**
 * @file test/schema/tenant-registration-helpers.ts
 * @description The plumbing a suite needs to run `scripts/apply-schemas.sh` in check mode: a
 * minimal environment, the invocation itself, and the connection form THIS host can hand it — a
 * `psql` on `PATH` taking a DSN, or the compose container's own client.
 *
 * ## Why this module exists
 *
 * `test/schema-parity-check.test.ts` predates the tenant-registration suites and carried its own
 * copy of these helpers; `test/schema/unregistered-tenant-table-check.test.ts` needs exactly the
 * same ones, and a second copy is one behaviour expressed twice — the duplication half of the
 * fallow gate said so, naming both files. The extraction is the whole fix: nothing here decides
 * what any suite asserts, only how it reaches the runner.
 *
 * ## Why the connection form is resolved from the host instead of assumed
 *
 * The runner shells out to `psql`, honoring its own `PSQL` wrapper first and `DATABASE_URL`
 * second — so a host with a `psql` on `PATH` takes the DSN, and a host whose only client lives in
 * the compose container supplies the `docker exec` wrapper
 * `docs/guides/wiki-db-parity-migration.mdx` documents, with the container resolved from the
 * DSN's published port by asking `docker ps` instead of guessing it.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import type { Sql } from "postgres";

/** Repository root, from this file, so the caller's cwd cannot matter. */
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The single entry point every developer and CI already has. */
const RUNNER = "scripts/apply-schemas.sh";

/**
 * A minimal environment: nothing of the developer's own may decide these outcomes.
 *
 * @param extra - Variables a suite needs on top of `PATH` and `HOME`.
 * @returns The environment to hand `spawnSync`.
 */
export function baseEnv(extra: Record<string, string> = {}): Record<string, string> {
  return { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...extra };
}

/**
 * Run the wired entry point, or a copy of it, in check mode.
 *
 * @param extra - Variables for the run, `CHECK_ONLY` aside.
 * @param runner - The runner to invoke; a scratch copy for the declared-exemption cases.
 * @returns The finished process, streams included.
 */
export function runCheckMode(extra: Record<string, string> = {}, runner = RUNNER) {
  return spawnSync("bash", [runner], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: baseEnv({ CHECK_ONLY: "true", ...extra }),
  });
}

/**
 * Whether this host has its own `psql`, which is what decides the connection form.
 *
 * @returns True when `psql --version` succeeds.
 */
function psqlOnPath(): boolean {
  return spawnSync("psql", ["--version"], { encoding: "utf8" }).status === 0;
}

/**
 * The container Docker publishes `port` from, read from `docker ps`, never guessed.
 *
 * @param port - The published host port from a DSN.
 * @returns The container's name.
 */
function containerForPort(port: string): string {
  const listed = spawnSync("docker", ["ps", "--format", "{{.Names}}\t{{.Ports}}"], {
    encoding: "utf8",
  });
  const match = listed.stdout.split("\n").find((line) => line.includes(`:${port}->`));
  const name = match?.split("\t")[0]?.trim() ?? "";
  if (name === "") {
    throw new Error(
      `no container publishes port ${port}, and this host has no psql on PATH: ${listed.stderr}`,
    );
  }
  return name;
}

/**
 * Point the runner at `url` the way this host can.
 *
 * `psql` on `PATH` takes the DSN; otherwise the same `docker exec` wrapper the migration guide
 * documents, with the container resolved from the DSN's published port.
 *
 * @param url - The suite database's DSN.
 * @returns Variables to merge into the runner's environment.
 */
export function connectionEnv(url: string): Record<string, string> {
  if (psqlOnPath()) return { DATABASE_URL: url };
  const parsed = new URL(url);
  const container = containerForPort(parsed.port);
  const database = parsed.pathname.replace(/^\//, "");
  const user = decodeURIComponent(parsed.username);
  return { PSQL: `docker exec -i ${container} psql -U ${user} -d ${database}` };
}

/**
 * Open one single-connection client with server NOTICEs silenced.
 *
 * @param url - The suite database's DSN.
 * @returns A client the caller must `end`.
 */
function openClient(url: string): Sql {
  return postgres(url, { max: 1, onnotice: () => undefined });
}

/**
 * Run one statement against the per-run database at `url`.
 *
 * @param url - The suite database's DSN.
 * @param statement - The one statement to run.
 */
export async function runSql(url: string, statement: string): Promise<void> {
  const client = openClient(url);
  try {
    await client.unsafe(statement);
  } finally {
    await client.end({ timeout: 10 });
  }
}
