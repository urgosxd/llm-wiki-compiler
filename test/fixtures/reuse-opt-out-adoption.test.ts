/**
 * @file test/fixtures/reuse-opt-out-adoption.test.ts
 * @description Pins, against a real Docker daemon, which server a run actually uses when
 * `TESTCONTAINERS_REUSE_ENABLE` is `false` and a reusable container is already running, and the
 * same question for a run whose switch is ABSENT entirely — nobody asked, so nothing is adopted.
 * Adoption when the switch DOES ask is pinned by the reuse-on case below, not claimed here.
 *
 * ## The measured defect
 *
 * `containerBuilder()` armed `.withReuse()` unconditionally, and the library decides reuse itself
 * from `process.env` (`testcontainers/build/generic-container/generic-container.js:91`), so the
 * harness's own `env` parameter never reached the decision. A run started with the variable set to
 * `false` therefore printed `[test-database] adopted running pgvector container`, validated its
 * schema against a server it did not create, and then — because reuse was off — teardown called
 * `stop()` on that container, which REMOVES it. Two defects, one variable, two disagreeing readers.
 *
 * ## The one state that is the defect, and why the process environment is stubbed
 *
 * There are two independent readers of the switch, so only ONE combination is the defect: the run
 * is told reuse is off while the library would otherwise reuse. That is the state the harness must
 * win, and it is what {@link harnessEnv} plus `vi.stubEnv` construct: the object handed to the
 * harness says `"false"`, the real `process.env` says `"true"`. A case that set only the harness
 * object, or only the process environment, would be vacuous against the previous code — with both
 * channels saying `"false"` the library vetoes reuse for itself and a fresh container appears for
 * a reason nobody asked about.
 *
 * The reverse ambient accident matters just as much: this repository's own gate exports
 * `TESTCONTAINERS_REUSE_ENABLE=false` to every test task (`.github/workflows/ci.yml`, forwarded by
 * `turbo.json`), so a case that needed an adoption and left `process.env` alone would never see one
 * in CI and its verdict would depend on where it ran. Every case that needs the library to CONSIDER
 * reuse therefore stubs `process.env` for its own duration and restores it afterwards, and every
 * case here passes whether that variable is exported or unset when the file starts.
 *
 * ## Why these cases need a container, and what they refuse to do
 *
 * The difference between "adopted" and "started" is only observable on a running server, so every
 * case below talks to Docker. Each case SEEDS ITSELF — publish with reuse on, release keeping it
 * running, then publish again — so no case depends on a container some earlier run left behind.
 * Nothing is manufactured by force either: the divergence is proved BEHAVIOURALLY with a marker
 * database created on the candidate, and a server that was adopted would carry it while the server
 * this run uses must not. Cleanup releases every publication with the SAME environment that
 * published it — a reuse-ON publication is kept, a reuse-OFF one is stopped — and removes containers
 * only by the ids this file itself recorded, never by name and never by label, because an adopted
 * container belongs to somebody else and `stop()` on it removes it.
 *
 * ## Why the harness environment is rebuilt instead of passed through
 *
 * `test/setup/test-database-url.ts` publishes the outer run's URL into `LLMWIKI_TEST_DATABASE_URL`
 * for every worker, so `process.env` inside this file already carries a caller override; handing it
 * to the harness unchanged would publish an `override` record and start nothing, and the case would
 * pass without exercising anything. {@link harnessEnv} removes the caller decisions and relocates
 * the published record into a scratch directory, so the only thing that varies is the reuse switch.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import postgres from "postgres";
import type { Sql } from "postgres";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TestDatabaseHandoff } from "./test-database-handoff.js";
import { TEST_DATABASE_HANDOFF_FILE_ENV_VAR } from "./test-database-handoff.js";
import { TEST_DATABASE_URL_ENV_VAR } from "./test-database.js";
import {
  DATABASE_OPT_OUT_ENV_VAR,
  publishSharedTestDatabase,
  releaseSharedTestDatabase,
  SHARED_POSTGRES_IMAGE,
} from "./testcontainers-postgres.js";

const run = promisify(execFile);

/** Testcontainers' own switch: the name the harness reads and the name the library reads. */
const REUSE_ENV_VAR = "TESTCONTAINERS_REUSE_ENABLE";

/** The line a run prints when it created the server it publishes, as opposed to adopting one. */
const STARTED_ANNOUNCEMENT = `[test-database] started ${SHARED_POSTGRES_IMAGE} `;

/** Scratch directory outside the worktree: no record these calls publish reaches `.llmwiki/`. */
const scratch = mkdtempSync(path.join(tmpdir(), "llmwiki-reuse-opt-out-"));

/** Ids of containers THIS file created, so cleanup removes those and no other container. */
const createdIds: string[] = [];

/** Marker databases this file created, each kept with a URL that can still drop it. */
const markers: { url: string; name: string }[] = [];

/** Environments that published a database this file has not released yet, newest last. */
const pendingReleases: NodeJS.ProcessEnv[] = [];

/**
 * The environment for one harness call: this worker's own, minus the caller decisions the outer
 * run already carries, plus this file's own record location.
 *
 * @param reuse - What the run says about reuse, as the harness's only input for that question.
 */
function harnessEnv(reuse: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    [REUSE_ENV_VAR]: reuse ? "true" : "false",
    [TEST_DATABASE_HANDOFF_FILE_ENV_VAR]: path.join(scratch, "test-database.json"),
  };
  delete env[TEST_DATABASE_URL_ENV_VAR];
  delete env[DATABASE_OPT_OUT_ENV_VAR];
  return env;
}

/**
 * The environment for a run that says NOTHING about reuse: the key is absent, not `"false"`.
 *
 * Derived from {@link harnessEnv} so the only difference from a reuse-ON run is the silence itself.
 */
function silentReuseEnv(): NodeJS.ProcessEnv {
  const env = harnessEnv(true);
  delete env[REUSE_ENV_VAR];
  return env;
}

/** Run `work` with `console.log` captured, because which announcement a run prints is observed. */
async function capturing<T>(work: () => Promise<T>): Promise<{ value: T; printed: string }> {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(arg => String(arg)).join(" "));
  });
  try {
    return { value: await work(), printed: lines.join("\n") };
  } finally {
    spy.mockRestore();
  }
}

/** The container identity a record names, failing loudly when it names none. */
function containerOf(handoff: TestDatabaseHandoff): { id: string; name: string } {
  const container = handoff.container;
  expect(container, `a ${handoff.source} record must name its container`).not.toBeNull();
  if (container === null) throw new Error("the record named no container");
  return container;
}

/** The URL a record publishes, failing loudly when it published none. */
function urlOf(handoff: TestDatabaseHandoff): string {
  const url = handoff.url;
  expect(url, `a ${handoff.source} record must publish its URL`).not.toBeNull();
  if (url === null) throw new Error("the record published no URL");
  return url;
}

/**
 * Publish this run's database with `env`, recording what this file now owns and holds.
 *
 * `reused === false` is the only case in which THIS process started the container, so only then is
 * its id recorded; an adopted container is never this file's to remove.
 */
async function publish(
  env: NodeJS.ProcessEnv,
): Promise<{ handoff: TestDatabaseHandoff; printed: string }> {
  const { value: handoff, printed } = await capturing(() => publishSharedTestDatabase(env));
  if (handoff.container !== null && !handoff.reused) createdIds.push(handoff.container.id);
  pendingReleases.push(env);
  return { handoff, printed };
}

/**
 * Give back the most recently published database with the SAME environment that published it.
 *
 * The environment decides what "give back" means: reuse on leaves the container running for the
 * next run, reuse off stops and removes it. Releasing with the wrong switch would remove a server
 * another run is still using.
 */
async function releaseLastPublished(): Promise<void> {
  const env = pendingReleases.pop();
  if (env === undefined) return;
  await releaseSharedTestDatabase(env);
}

/** Run `work` against `url` on one connection, always closing the client. */
async function withClient<T>(url: string, work: (client: Sql) => Promise<T>): Promise<T> {
  const client = postgres(url, { max: 1, connect_timeout: 5, onnotice: () => undefined });
  try {
    return await work(client);
  } finally {
    await client.end({ timeout: 10 });
  }
}

/** Create a marker database on the candidate: a server this run adopts would carry it. */
async function createMarker(url: string): Promise<string> {
  const name = `reuse_guard_${randomBytes(4).toString("hex")}`;
  await withClient(url, client => client.unsafe(`create database "${name}"`));
  markers.push({ url, name });
  return name;
}

/** Every database name the server behind `url` reports. */
async function databaseNames(url: string): Promise<string[]> {
  const rows = await withClient(url, client =>
    client<{ datname: string }[]>`select datname from pg_database`,
  );
  return rows.map(row => row.datname);
}

/** Every container id Docker knows, running or not, untruncated. */
async function allContainerIds(): Promise<string[]> {
  const { stdout } = await run("docker", ["ps", "-a", "--no-trunc", "--format", "{{.ID}}"]);
  return stdout.split("\n").map(line => line.trim()).filter(line => line !== "");
}

/** Names of the containers running right now. */
async function runningNames(): Promise<string[]> {
  const { stdout } = await run("docker", ["ps", "--format", "{{.Names}}"]);
  return stdout.split("\n").map(line => line.trim()).filter(line => line !== "");
}

afterAll(async () => {
  // Anything a failed case left held is released with the environment that published it, newest
  // first, so an adopted container is kept rather than removed by a switch it never ran under.
  while (pendingReleases.length > 0) await releaseLastPublished();
  for (const marker of markers) {
    await withClient(marker.url, client =>
      client.unsafe(`drop database if exists "${marker.name}"`),
    ).catch(() => undefined);
  }
  // Only the ids this file recorded. Never a name, never a label: an adopted container is not ours.
  for (const id of createdIds) await run("docker", ["rm", "-f", id]).catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
}, 120_000);

describe("with reuse off while the library itself would reuse", () => {
  // The divergence, for the duration of each case: the harness is told reuse is off, while the
  // library's own `process.env` check says it may reuse. That is exactly the state the harness has
  // to win, and it is also the state a CI run reaches on its own once `process.env` is ignored.
  beforeEach(() => {
    vi.stubEnv(REUSE_ENV_VAR, "true");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses a server of its own, not the candidate, and leaves the candidate untouched", async () => {
    // Seed the candidate: this file creates it, keeps it running, and makes it identifiable.
    const { handoff: first } = await publish(harnessEnv(true));
    const marker = await createMarker(urlOf(first));
    await releaseLastPublished();
    const { handoff: second, printed } = await publish(harnessEnv(false));
    const databases = await databaseNames(urlOf(second));
    await releaseLastPublished();
    expect(containerOf(second).id, "reuse off must not use the candidate's server").not.toBe(
      containerOf(first).id,
    );
    expect(second.reused, "a container this run started is not a reuse").toBe(false);
    expect(second.source, "reuse off must publish the container this run created").toBe("container");
    expect(databases, "the candidate's marker database cannot exist on this run's server").not.toContain(
      marker,
    );
    expect(printed, "the run must announce the container it started").toContain(
      STARTED_ANNOUNCEMENT,
    );
    expect(printed, "the adoption announcement must not appear with reuse off").not.toContain(
      "adopted running",
    );
    expect(await runningNames(), "the candidate must be left running, untouched").toContain(
      containerOf(first).name,
    );
  }, 120_000);
});

describe("with neither channel saying anything about reuse", () => {
  // The state the default is about: this run's `env` has no reuse key, and the library's own
  // `process.env` check has nothing to read either. Nobody asked, so nothing may be adopted.
  beforeEach(() => {
    vi.stubEnv(REUSE_ENV_VAR, undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("starts a server of its own instead of adopting the running candidate", async () => {
    expect(process.env[REUSE_ENV_VAR], "the stubbed channel must be silent").toBeUndefined();
    // Seed the candidate with reuse ON so it stays running, and make an adopted one identifiable.
    const { handoff: first } = await publish(harnessEnv(true));
    await createMarker(urlOf(first));
    await releaseLastPublished();
    const { handoff: second, printed } = await publish(silentReuseEnv());
    await releaseLastPublished();
    expect(second.reused, "nobody asked for reuse, so nothing may be adopted").toBe(false);
    expect(second.source, "an unasked run must publish the container it created").toBe("container");
    expect(containerOf(second).id, "the candidate must not become this run's server").not.toBe(
      containerOf(first).id,
    );
    expect(printed, "the run must announce the container it started").toContain(
      STARTED_ANNOUNCEMENT,
    );
    expect(printed, "a fresh database must have the schema replayed").toContain("schema replayed");
    expect(printed, "the adoption announcement must not appear when nobody asked").not.toContain(
      "adopted running",
    );
    expect(await runningNames(), "the candidate must be left running, untouched").toContain(
      containerOf(first).name,
    );
  }, 120_000);
});

describe("with reuse on", () => {
  // An adoption is only possible while the library's own check allows reuse, and this repository's
  // gate exports the variable as `"false"` to every test task, so the enabled value is stubbed here
  // instead of inherited from wherever the file happens to run.
  beforeEach(() => {
    vi.stubEnv(REUSE_ENV_VAR, "true");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("still adopts the running candidate and says so", async () => {
    const { handoff: first } = await publish(harnessEnv(true));
    await releaseLastPublished();
    const { handoff: second, printed } = await publish(harnessEnv(true));
    await releaseLastPublished();
    expect(second.reused, "reuse on must adopt the container a later run can reuse").toBe(true);
    expect(containerOf(second).id, "adoption must reach the identical container").toBe(
      containerOf(first).id,
    );
    expect(printed, "an adoption must announce itself").toContain("adopted running");
  }, 120_000);
});

describe("with reuse off and nothing for the library to consider", () => {
  // Stubbed to the DISABLED value so the library vetoes reuse for itself: this case is about a run
  // that creates its own database and removes it again, and a container an earlier run left behind
  // must not turn it into the adoption case above.
  beforeEach(() => {
    vi.stubEnv(REUSE_ENV_VAR, "false");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("creates a database of its own and removes it again at the end of the run", async () => {
    const { handoff, printed } = await publish(harnessEnv(false));
    const { id } = containerOf(handoff);
    expect(handoff.source, "reuse off must publish the container this run created").toBe(
      "container",
    );
    expect(handoff.reused, "nothing may be adopted while reuse is off").toBe(false);
    expect(printed, "the run must announce the container it started").toContain(
      STARTED_ANNOUNCEMENT,
    );
    expect(printed, "the adoption announcement must not appear with reuse off").not.toContain(
      "adopted running",
    );
    expect(await allContainerIds(), "the run must own the container it started").toContain(id);
    await releaseLastPublished();
    expect(
      await allContainerIds(),
      "a run that cannot reuse must not leave its own container behind",
    ).not.toContain(id);
  }, 120_000);
});
