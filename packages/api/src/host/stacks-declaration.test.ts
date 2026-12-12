/**
 * @file packages/api/src/host/stacks-declaration.test.ts
 * @description Proves the `--stacks-declaration` boot flag seeds Stacks, and that seeding is the
 * ONLY thing it does.
 *
 * ## Why these cases spawn the bundle instead of importing the loader
 *
 * The claim is about a boot: which rows exist once the process has started, what the process exits
 * with when it refuses, and whether a listener answered. All three are observable at the process
 * boundary and none of them is observable from a unit call — a mocked database would let the
 * transaction and the row-level-security binding be wrong while every assertion passed. So each case
 * spawns `dist/api.js` exactly as `main.test.ts` does, through the shared launcher harness.
 *
 * ## Why the row assertions use SQL rather than the product
 *
 * The question is what the BOOT WROTE. Asking the product — `GET /stacks`, a repository helper —
 * would let the code under test answer for itself, and a bug that wrote the wrong row would be read
 * back through the same bug.
 *
 * ## Why these cases live here and not in `main.test.ts`
 *
 * They cover ONE flag's contract, they need the same throwaway database three times, and
 * `main.test.ts` is already at the length the lint ratchet allows. The flag's own
 * cross-subcommand rejection stays with the other flags, in `main-subcommand-flags.test.ts`.
 *
 * ## The seed-only case is the point of the file
 *
 * S2 of `odd/tasks/stack-authority-per-request.md` — "1 solo semilla no se modificara" — says a
 * declared domain that already exists is a NO-OP, so an operator's later edits through
 * `PATCH /stacks/:id` survive a restart. That guarantee had no test at all: the assertion that used
 * to pin it lived in the `default-stack` suite, which the deletion of the default Stack removed.
 * The case named "SEEDS ONLY" is that pin, restored against the surface an operator actually uses.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  AKS_DATABASE_URL_ENV_VAR,
  AKS_STACK_ID_ENV_VAR,
  createDimensionsDatabase,
  type DimensionsDatabase,
} from "../../../../packages/wiki/src/dimensions/activation.js";
import {
  healthStatus,
  launch,
  runToExit,
  waitForReady,
  type Running,
} from "../../../../test/fixtures/launcher-harness.js";
import { createSuiteDatabase, type SuiteDatabase } from "../../../../test/fixtures/per-run-database.js";

/**
 * The environment of a boot pointed at `databaseUrl` that names NO Stack of its own.
 *
 * The shape an unattended deployment has when its Stacks arrive in a declaration instead of from a
 * `POST /stacks`: a database is configured, and nothing in the environment claims a Stack.
 *
 * @param databaseUrl - The throwaway database the boot is pointed at.
 * @returns The child's environment.
 */
function declaredEnv(databaseUrl: string): NodeJS.ProcessEnv {
  return { ...process.env, [AKS_DATABASE_URL_ENV_VAR]: databaseUrl, [AKS_STACK_ID_ENV_VAR]: "" };
}

/** The columns of `public.stacks` these cases read; every other column is the table's own default. */
type DeclaredStackRow = {
  /** The Stack's display name. */
  readonly name: string;
  /** The Stack's unique slug. */
  readonly domain: string;
  /** The Stack's description, or `null` when the declaration named none. */
  readonly description: string | null;
};

/**
 * Every row `public.stacks` holds, ordered by domain so two runs compare equal.
 *
 * @param dimensions - Handle on the database the boots were pointed at.
 * @returns The rows, in domain order.
 */
async function stackRows(dimensions: DimensionsDatabase): Promise<readonly DeclaredStackRow[]> {
  return await dimensions.db.execute<DeclaredStackRow>(
    "select name, domain, description from public.stacks order by domain",
  );
}

/**
 * How many rows `public.stacks` holds right now, counted through SQL.
 *
 * @param dimensions - Handle on the database the boots were pointed at.
 * @returns The row count.
 */
async function countStacks(dimensions: DimensionsDatabase): Promise<number> {
  const [row] = await dimensions.db.execute<{ n: number }>("select count(*)::int as n from public.stacks");
  return Number(row?.n);
}

/**
 * Write one declaration file into the case's own checkout and return its path.
 *
 * A real file in a real directory, because the flag names a PATH: the refusal cases are about what
 * the boot does with a file it cannot accept, and a stubbed reader would let the case pass without
 * ever proving the file was opened.
 *
 * @param checkout - The case's throwaway working directory.
 * @param declaration - The JSON document to write, verbatim.
 * @returns The absolute path the boot is handed.
 */
async function writeDeclaration(checkout: string, declaration: unknown): Promise<string> {
  const declarationPath = path.join(checkout, "stacks.json");
  await writeFile(declarationPath, JSON.stringify(declaration));
  return declarationPath;
}

/**
 * Require that `running` announced a listener and that the listener answers `/health`.
 *
 * An announcement proves the process decided to serve; a 200 proves the socket behind it is bound.
 * The two are inseparable in every case that needs one. `waitForReady` is the harness's own wait, so
 * a boot that never binds is reported with the measured wait, the budget it exceeded and the child's
 * stderr — instead of as the runner's generic timeout.
 *
 * @param running - The spawned child.
 * @param label - Which boot this is, so a failure names the right one.
 */
async function expectListener(running: Running, label: string): Promise<void> {
  const announced = await waitForReady(running, remainingListenerBudget(label));
  expect(await healthStatus(announced), `${label} must answer /health; child stderr: ${running.stderr()}`).toBe(200);
}

/**
 * Resolve `true` when `running` is STILL running after `budgetMs`, and `false` when it exited first.
 *
 * Raced rather than awaited so a child that never leaves cannot hold the case open: an unbounded
 * `await running.exited` reports nothing at all, which is the same disease as a budget that outlasts
 * the test timeout.
 *
 * @param running - The spawned child, already signalled.
 * @param budgetMs - How long to give it.
 * @returns Whether the budget expired with the child still alive.
 */
async function stillRunningAfter(running: Running, budgetMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const expiry = new Promise<true>((resolve) => {
    timer = setTimeout(() => resolve(true), budgetMs);
  });
  try {
    return await Promise.race([running.exited.then(() => false), expiry]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Require that the terminated child is gone, naming the measured wait when it is not.
 *
 * @param running - The spawned child, already signalled.
 * @param label - Which boot this is, so a failure names the right one.
 */
async function requireStopped(running: Running, label: string): Promise<void> {
  const startedAt = Date.now();
  if (!(await stillRunningAfter(running, STOP_BUDGET_MS))) return;
  const measuredMs = Date.now() - startedAt;
  throw new Error(
    [
      `${label} was still running ${measuredMs}ms after SIGTERM, against a ${STOP_BUDGET_MS}ms stop budget`,
      `child stdout: ${running.stdout()}`,
      `child stderr: ${running.stderr()}`,
    ].join("\n"),
  );
}

/**
 * Boot the launcher with `args`, require a live listener, then stop it.
 *
 * @param args - argv after `host --port 0`, so each case supplies only its own flag.
 * @param checkout - The working directory the child runs in.
 * @param env - The child's environment.
 * @param label - Which boot this is, for the failure messages.
 */
async function boot(
  args: readonly string[],
  checkout: string,
  env: NodeJS.ProcessEnv,
  label: string,
): Promise<void> {
  const running = launch(["host", "--port", "0", ...args], checkout, env);
  try {
    await expectListener(running, label);
  } catch (err) {
    // The listener's diagnosis must survive the cleanup: a stop that also hangs is given its own
    // budget and then left alone, rather than thrown over the error that says what went wrong.
    running.terminate();
    await stillRunningAfter(running, STOP_BUDGET_MS);
    throw err;
  }
  running.terminate();
  await requireStopped(running, label);
}

/**
 * Run one case against a throwaway database, dropped whatever the case did.
 *
 * @param label - The per-run database's name, for the case's own identity.
 * @param run - The case body, given the suite database and a handle on it.
 */
async function withSuiteDatabase(
  label: string,
  run: (suite: SuiteDatabase, dimensions: DimensionsDatabase) => Promise<void>,
): Promise<void> {
  const suite = await createSuiteDatabase(label);
  const dimensions = createDimensionsDatabase({ [AKS_DATABASE_URL_ENV_VAR]: suite.url });
  try {
    await run(suite, dimensions);
  } finally {
    await dimensions.close();
    await suite.drop();
  }
}

let checkout: string;

/**
 * What ONE case may spend WAITING for the launcher to announce its listener, in milliseconds.
 *
 * STRICTLY BELOW THE TIMEOUT THAT GOVERNS THE CASE, WITH A STATED MARGIN — and the reason is that
 * the two deadlines were EQUAL, not that one outlasted the other. This file sets no per-case
 * `it(...)` timeout of its own, so `testTimeout` governs every case in it: `vitest.config.ts:4`
 * defines `TEST_TIMEOUT_MS = 30_000` and `:45` assigns it to `testTimeout`. The readiness wait used
 * to carry a budget of exactly that 30 000 — equal deadlines, expiring at the same instant — so
 * which one fired was a race rather than a designed distinction, and the losing branch is what this
 * file observed: the case named "SEEDS ONLY" (`:310`) reported `Test timed out in 30000ms` and
 * nothing in the failure said what had been waited for.
 *
 * THE MULTIPLIER IS THE OTHER HALF OF THE DEFECT: that case makes TWO readiness waits, one per boot
 * (`:315` and `:325`), after provisioning a throwaway database. Each wait allowed to run to the
 * governing deadline cannot both fit inside one case, which is why the budget here is spent PER
 * CASE — {@link remainingListenerBudget} hands each wait only what is left — instead of once per
 * wait.
 *
 * The 10 000 ms margin is what the case needs around that waiting — the provisioning before it, the
 * SQL assertions and the stop after it — plus the harness's own reporting (SIGTERM, format,
 * surface). It is measured rather than guessed: on this host the first case took 2,117 ms and the
 * "SEEDS ONLY" case 3,343 ms with both boots and the provisioning included, so the margin is
 * nearly three times the heaviest measured case.
 */
const LISTENER_BUDGET_MS = 20_000;

/**
 * Bound on the wait for a SIGTERMed child to be gone. Same reasoning as {@link LISTENER_BUDGET_MS}:
 * an unbounded wait here reports nothing at all, and the measured cost of the stop is a few
 * milliseconds.
 */
const STOP_BUDGET_MS = 5_000;

/** When the current case started, so {@link LISTENER_BUDGET_MS} is spent per CASE, not per wait. */
let caseStartedAt = 0;

/**
 * What is left of this case's listener budget, so a case that makes several waits cannot outlast
 * the timeout that governs it by multiplying one budget by the number of boots.
 *
 * @param label - Which boot is about to wait, so the refusal names it.
 * @returns The milliseconds this wait may spend.
 */
function remainingListenerBudget(label: string): number {
  const spentMs = Date.now() - caseStartedAt;
  const remainingMs = LISTENER_BUDGET_MS - spentMs;
  if (remainingMs > 0) return remainingMs;
  throw new Error(
    `no listener budget left for ${label}: the case has already spent ${spentMs}ms of its ${LISTENER_BUDGET_MS}ms listener budget, so another wait could only race the runner's own 30 000ms deadline with nothing left to measure with`,
  );
}

beforeEach(async () => {
  caseStartedAt = Date.now();
  checkout = await mkdtemp(path.join(tmpdir(), "api-stacks-declaration-"));
});

afterEach(async () => {
  await rm(checkout, { recursive: true, force: true });
});

it("creates exactly the Stacks the declaration names, and nothing else", async () => {
  await withSuiteDatabase("stack-declaration-two", async (suite, dimensions) => {
    // Measured, never assumed: a case that began from a populated database would prove nothing
    // about the two rows the declaration is supposed to produce.
    expect(await countStacks(dimensions), "the throwaway database must start with ZERO Stacks").toBe(0);
    const declaration = await writeDeclaration(checkout, {
      stacks: [
        { name: "First", domain: "first", description: "The first tenant" },
        { name: "Second", domain: "second" },
      ],
    });
    await boot(["--stacks-declaration", declaration], checkout, declaredEnv(suite.url), "a two-Stack boot");
    // Field by field, in domain order: a seeding path that dropped `description`, or defaulted a
    // column differently from `POST /stacks`, would show up here and nowhere else.
    expect(
      await stackRows(dimensions),
      "the declaration's two Stacks must exist, carrying exactly the fields it declared",
    ).toEqual([
      { name: "First", domain: "first", description: "The first tenant" },
      { name: "Second", domain: "second", description: null },
    ]);
  });
});

it("SEEDS ONLY: an existing domain keeps the row it already has, and gains no second one", async () => {
  await withSuiteDatabase("stack-declaration-seed-only", async (suite, dimensions) => {
    const first = await writeDeclaration(checkout, {
      stacks: [{ name: "First", domain: "tenant-x", description: "declared once" }],
    });
    await boot(["--stacks-declaration", first], checkout, declaredEnv(suite.url), "the first boot");
    expect(await stackRows(dimensions), "the first boot must have created the ONE declared Stack").toEqual([
      { name: "First", domain: "tenant-x", description: "declared once" },
    ]);
    // The SAME domain declared under a different name and description — exactly what an operator's
    // later edits look like from a declaration's point of view. S2 says the row must not move: a
    // seeding path is a seed, never an upsert, so a restart cannot revert what the operator wrote.
    const second = await writeDeclaration(checkout, {
      stacks: [{ name: "Second", domain: "tenant-x", description: "declared twice" }],
    });
    await boot(["--stacks-declaration", second], checkout, declaredEnv(suite.url), "the second boot");
    expect(
      await stackRows(dimensions),
      "a declared domain that already exists must be a NO-OP: the existing row survives untouched and no second row appears",
    ).toEqual([{ name: "First", domain: "tenant-x", description: "declared once" }]);
  });
});

it("refuses the boot on an invalid declaration, and seeds NOTHING", async () => {
  await withSuiteDatabase("stack-declaration-invalid", async (suite, dimensions) => {
    const declaration = await writeDeclaration(checkout, {
      stacks: [
        { name: "Valid", domain: "valid" },
        { name: "Bad Domain", domain: "Not A Slug" },
      ],
    });
    const settled = await runToExit(
      ["host", "--port", "0", "--stacks-declaration", declaration],
      checkout,
      declaredEnv(suite.url),
    );
    expect(settled.code, "an invalid element must refuse the boot instead of starting partially seeded").toBe(1);
    expect(settled.stdout, "a refused boot must never announce a listener").not.toContain("Host ready at");
    expect(settled.stderr, "the refusal must name the element it could not accept").toContain("stacks[1].domain");
    expect(
      await countStacks(dimensions),
      "the whole declaration is ONE transaction: the valid element before the bad one must not have been written",
    ).toBe(0);
  });
});

it("accepts an EMPTY declaration as the statement it is: zero Stacks, and a bound listener", async () => {
  await withSuiteDatabase("stack-declaration-empty", async (suite, dimensions) => {
    const declaration = await writeDeclaration(checkout, { stacks: [] });
    await boot(["--stacks-declaration", declaration], checkout, declaredEnv(suite.url), "an empty-declaration boot");
    expect(await countStacks(dimensions), "an empty declaration seeds nothing, and is not an error").toBe(0);
  });
});

it("refuses a declaration when no database is configured, because there is nowhere to seed it", async () => {
  // Stated the way production reads it — PRESENT and blank — so no loader can refill the variable
  // (see `test/fixtures/file-mode.ts`). A declaration that cannot be applied is refused rather than
  // silently dropped, which is the same rule a declaration that cannot be PARSED meets.
  const declaration = await writeDeclaration(checkout, { stacks: [{ name: "First", domain: "first" }] });
  const settled = await runToExit(["host", "--port", "0", "--stacks-declaration", declaration], checkout, {
    ...process.env,
    [AKS_DATABASE_URL_ENV_VAR]: "",
    [AKS_STACK_ID_ENV_VAR]: "",
  });
  expect(settled.code, "a declaration with no database to seed has to refuse the boot").toBe(1);
  expect(settled.stdout, "a refused boot must never announce a listener").not.toContain("Host ready at");
  expect(settled.stderr, "the refusal must name the variable that would have pointed at a database").toContain(
    AKS_DATABASE_URL_ENV_VAR,
  );
});
