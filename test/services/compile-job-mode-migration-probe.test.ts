import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createCompileJob, readCompileJob } from "../../packages/wiki/src/services/compile-jobs/store.js";
import { stackHarnessRunner } from "../fixtures/stack-harness.js";
const withCompileStack = stackHarnessRunner("compile-job-mode-migration-probe");
const MIGRATION = "packages/wiki/src/dimensions/wiki/migration_wiki_jobs.sql";
it("backfills a pre-mode wiki.compile_job row as changed and replays idempotently", async () => {
  await withCompileStack(async (harness) => {
    expect(harness.reachable).toBe(true);
    const before = await createCompileJob(harness.db, harness.stackId, { now: new Date("2024-06-01T00:00:00.000Z"), mode: "all" });
    await harness.db.execute("alter table wiki.compile_job drop column mode");
    const statements = readFileSync(new URL(`../../${MIGRATION}`, import.meta.url), "utf8")
      .replace(/--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);
    for (const s of statements) await harness.db.execute(s);
    const stored = await readCompileJob(harness.db, harness.stackId, before.id);
    expect(stored?.mode).toBe("changed");
    expect(stored?.steps).toEqual(before.steps);
    for (const s of statements) await harness.db.execute(s);
    expect((await readCompileJob(harness.db, harness.stackId, before.id))?.mode).toBe("changed");
  });
}, 60_000);
