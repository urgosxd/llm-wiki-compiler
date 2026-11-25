/**
 * @file Prove the reduction contract of `pnpm run lint:update` through the command
 * itself, and prove the check mode it must leave alone.
 *
 * ## Why every case spawns the command against a scratch repository
 *
 * The baseline is `<cwd>/eslint-baseline.json` and the scanned trees are relative
 * to that same root, so the command can be pointed at another repository without a
 * new flag: a temp directory holding its own `eslint.config.mjs`, its own baseline
 * and one fixture file is a complete repository to it. Every assertion therefore
 * sits where the operator sees the behaviour — exit code, stdout, stderr and the
 * bytes on disk — instead of re-implementing the decision inside the test, and the
 * real `eslint-baseline.json` is never read by an update run.
 *
 * ## Why the fixture is a `.js` file with two long functions
 *
 * `max-lines-per-function` is a core rule, so the scratch config needs no plugin
 * and no `node_modules`, and it reports once PER FUNCTION: two long functions give
 * one key with a live count of 2, which is what lets an increase be expressed as a
 * seeded count instead of as a second fixture file.
 *
 * ## What the three directions mean
 *
 * A dead allowance (live count 0) is dropped. An addition or an increase is never
 * recorded, and the run exits non-zero while it remains. Both halves happen in the
 * same run when both drifts exist, which is the case a real tree actually meets:
 * the drop is written, the excess is refused, and the exit code stays red.
 */
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { violationKey, type HouseViolation } from "./lint-ratchet.js";

/** Repository root, resolved from this file so the run is cwd-independent. */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The command under test, spawned as `pnpm run lint` spawns it. */
const SCRIPT = path.join(REPO_ROOT, "scripts", "lint-ratchet.ts");

/** The baseline file the command reads from, and writes to, its own root. */
const BASELINE_FILE = "eslint-baseline.json";

/** The live key: two overlong functions in one fixture file. */
const LIVE_KEY = "packages/demo/big.js max-lines-per-function";

/** The dead key: no file behind it, so its live count is 0. */
const DEAD_KEY = "packages/demo/gone.js max-lines-per-function";

/** The two violations this repository deliberately keeps red. */
const PREVIEW_KEY = "test/services/preview-readonly.test.ts no-restricted-imports";

/** A flat config using one core rule, so the scratch root needs no plugins. */
const CONFIG = 'export default [{ rules: { "max-lines-per-function": ["error", { max: 1 }] } }];\n';

/** Two functions of three lines each, i.e. two violations of one key. */
const FIXTURE = ["function first() {", "  return 1;", "}", "", "function second() {", "  return 2;", "}", ""].join("\n");

/**
 * Three functions of three lines each, i.e. one key with a live count of 3.
 *
 * The same fixture file, longer: an excess of several violations is the case where
 * a careless writer swaps the count it is refusing for the count it measured, and
 * that swap only shows up when the two numbers differ.
 */
const THREE_FUNCTION_FIXTURE = [
  "function first() {",
  "  return 1;",
  "}",
  "",
  "function second() {",
  "  return 2;",
  "}",
  "",
  "function third() {",
  "  return 3;",
  "}",
  "",
].join("\n");

/** One stored allowance map. */
type Counts = Record<string, number>;

/** The stored document, as the test seeds and reads it. */
interface StoredDocument {
  version: number;
  typescript: string;
  configuration: string;
  counts: Counts;
}

/** One spawned run of the command. */
interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Scratch root for one case; never inside the worktree. */
let scratch: string;

/** The scratch root's baseline file. */
let baseline: string;

/** Run the command in the scratch root, exactly as the package script would. */
function runRatchet(args: readonly string[]): Run {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: scratch, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Read the stored document without trusting anything the command wrote. */
async function storedDocument(): Promise<StoredDocument> {
  return JSON.parse(await readFile(baseline, "utf8")) as StoredDocument;
}

/** Replace the frozen allowances with exactly the ones a case needs; returns the seeded bytes. */
async function seedCounts(counts: Counts): Promise<string> {
  const seeded = `${JSON.stringify({ ...(await storedDocument()), counts }, null, 2)}\n`;
  await writeFile(baseline, seeded, "utf8");
  return seeded;
}

/** Build a miniature repository and freeze its current violations, as a first run would. */
async function createScratch(): Promise<void> {
  scratch = await mkdtemp(path.join(tmpdir(), "lint-ratchet-"));
  const fixture = path.join(scratch, "packages", "demo", "big.js");
  await mkdir(path.dirname(fixture), { recursive: true });
  await writeFile(path.join(scratch, "eslint.config.mjs"), CONFIG, "utf8");
  await writeFile(fixture, FIXTURE, "utf8");
  baseline = path.join(scratch, BASELINE_FILE);
  const freeze = runRatchet(["--update"]);
  expect(freeze.status, `the freeze run must succeed: ${freeze.stderr}`).toBe(0);
  expect((await storedDocument()).counts, "the freeze must record the live count").toEqual({ [LIVE_KEY]: 2 });
}

describe("lint-ratchet --update: the reduction it applies", () => {
  beforeEach(createScratch);

  afterEach(async () => {
    await rm(scratch, { recursive: true, force: true });
  });

  it("drops an allowance whose live count is 0 and rewrites no other entry", async () => {
    const seeded = await seedCounts({ [DEAD_KEY]: 1, [LIVE_KEY]: 3 });
    const run = runRatchet(["--update"]);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("no regression.");
    const written = await storedDocument();
    expect(written.counts, "the dead entry goes and the surviving entry keeps its stored count").toEqual({
      [LIVE_KEY]: 3,
    });
    const serialised = `${JSON.stringify(written, null, 2)}\n`;
    expect(serialised, "every other byte is the seeded byte").toBe(seeded.replace(`    "${DEAD_KEY}": 1,\n`, ""));
  });
});

describe("lint-ratchet --update: the excess it refuses to record", () => {
  beforeEach(createScratch);

  afterEach(async () => {
    await rm(scratch, { recursive: true, force: true });
  });

  it("refuses to add a key: non-zero exit and a byte-identical baseline", async () => {
    const seeded = await seedCounts({});
    const run = runRatchet(["--update"]);
    expect(run.status, "an addition is never recorded").toBe(1);
    expect(run.stderr).toContain(`${LIVE_KEY}: 2 exceeds baseline 0`);
    await expect(readFile(baseline, "utf8"), "with nothing to drop, the file must not be rewritten").resolves.toBe(seeded);
  });

  it("refuses to raise a count: non-zero exit and a byte-identical baseline", async () => {
    const seeded = await seedCounts({ [LIVE_KEY]: 1 });
    const run = runRatchet(["--update"]);
    expect(run.status, "an increase is never recorded").toBe(1);
    expect(run.stderr).toContain(`${LIVE_KEY}: 2 exceeds baseline 1`);
    await expect(readFile(baseline, "utf8")).resolves.toBe(seeded);
  });

  it("never absorbs an excess of 3: three failure lines and a byte-identical baseline", async () => {
    const seeded = await seedCounts({});
    await writeFile(path.join(scratch, "packages", "demo", "big.js"), THREE_FUNCTION_FIXTURE, "utf8");
    const run = runRatchet(["--update"]);
    expect(run.status, "an excess of 3 is never recorded").toBe(1);
    const reported = run.stderr.split("\n").filter((line) => line.includes(": 3 exceeds baseline 0"));
    expect(reported, "one line per unspent violation, never a single absorbing line").toHaveLength(3);
    await expect(readFile(baseline, "utf8"), "the refusal writes nothing at all").resolves.toBe(seeded);
  });
});

describe("lint-ratchet --update: a tree that carries both drifts at once", () => {
  beforeEach(createScratch);

  afterEach(async () => {
    await rm(scratch, { recursive: true, force: true });
  });

  it("drops the dead key, refuses the excess and still exits non-zero in one run", async () => {
    const seeded = await seedCounts({ [DEAD_KEY]: 1, [LIVE_KEY]: 1 });
    const run = runRatchet(["--update"]);
    expect(run.status, "the unrecorded excess keeps the run red").toBe(1);
    expect(run.stderr).toContain(`${LIVE_KEY}: 2 exceeds baseline 1`);
    const written = await readFile(baseline, "utf8");
    expect(written, "the dead allowance is dropped").not.toContain(DEAD_KEY);
    expect((await storedDocument()).counts, "the excess is not recorded").toEqual({ [LIVE_KEY]: 1 });
    expect(written, "every remaining byte is the seeded byte").toBe(seeded.replace(`    "${DEAD_KEY}": 1,\n`, ""));
  });
});

/**
 * The key-identity contract, asserted directly instead of through a spawned run.
 *
 * The spawn cases above prove the CLI's drop and refuse semantics, but a key that
 * absorbed location would look identical there whenever the fixture reports one
 * violation per key. Key identity is what lets one stored entry count N violations
 * of a rule in a file; isolate it where it is decided.
 */
describe("violationKey: the identity one baseline entry counts on", () => {
  it("keys on the file and the rule, never on the line or the message", () => {
    const first: HouseViolation = { file: "packages/demo/big.js", line: 1, ruleId: "max-lines-per-function", message: "first" };
    const sameKey: HouseViolation = { ...first, line: 9, message: "second" };
    expect(violationKey(sameKey), "a second location of one rule is not a second entry").toBe(violationKey(first));
    expect(violationKey(first), "the stored key is the file plus the rule id").toBe(
      "packages/demo/big.js max-lines-per-function",
    );
    expect(violationKey({ ...first, file: "packages/demo/small.js" }), "a different file is a different entry").not.toBe(
      violationKey(first),
    );
    expect(violationKey({ ...first, ruleId: "no-restricted-imports" }), "a different rule is a different entry").not.toBe(
      violationKey(first),
    );
  });
});

describe("lint-ratchet without --update", () => {
  beforeEach(createScratch);

  afterEach(async () => {
    await rm(scratch, { recursive: true, force: true });
  });

  it("passes on a matching baseline and writes nothing", async () => {
    const seeded = await readFile(baseline, "utf8");
    const run = runRatchet([]);
    expect(run.status).toBe(0);
    expect(run.stdout).toBe(
      "ESLint ratchet: 1 files scanned; 2 baseline violations in 1 files across 1 rule/file entries; no regression.\n",
    );
    expect(run.stderr).toBe("");
    await expect(readFile(baseline, "utf8")).resolves.toBe(seeded);
  });

  it("reports a dropped allowance in the shape the reader already knows", async () => {
    await seedCounts({ [DEAD_KEY]: 1, [LIVE_KEY]: 2 });
    const run = runRatchet([]);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(`${DEAD_KEY}: violations decreased from 1 to 0; drop the allowance with pnpm run lint:update\n`);
  });

  it("fails on a live excess without writing the baseline or leaving an artefact", async () => {
    const seeded = await seedCounts({});
    const before = await readdir(scratch, { recursive: true, encoding: "utf8" });
    const run = runRatchet([]);
    expect(run.status, "check mode is red while the excess stands").toBe(1);
    expect(run.stderr).toContain(`${LIVE_KEY}: 2 exceeds baseline 0`);
    await expect(readFile(baseline, "utf8"), "a check run never records what it refuses").resolves.toBe(seeded);
    expect(
      (await readdir(scratch, { recursive: true, encoding: "utf8" })).sort(),
      "no temp, backup or partial file is left behind in the scanned repository",
    ).toEqual([...before].sort());
  });
});

describe("the real baseline", () => {
  it("grants no allowance for the two preview-readonly boundary reaches", async () => {
    const file = path.join(REPO_ROOT, BASELINE_FILE);
    const counts = (JSON.parse(await readFile(file, "utf8")) as StoredDocument).counts;
    expect(
      counts[PREVIEW_KEY],
      "an allowance here would absorb the two violations this change keeps red; `pnpm run lint` reports both",
    ).toBeUndefined();
  });
});
