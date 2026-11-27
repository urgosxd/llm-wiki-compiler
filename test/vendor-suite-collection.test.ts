/**
 * @file Pin the structural guarantee that the opt-in vendor suite cannot join a default run.
 *
 * S1 says `pnpm test:vendor` is a separate execution and that no default selector may
 * collect `packages/llmwiki-kg/ts/vendor/*.vendor.ts`. Until this file existed that was a
 * one-time observation written into a session log: nothing failed if somebody renamed the
 * suite to `*.test.ts`, duplicated it, or moved it under a collected root, and the first
 * symptom would have been a billed call inside CI's default run.
 *
 * THE GUARANTEE IS EXTENSION-INDEPENDENT. Filtering for the `.vendor.ts` suffix only pins
 * the spelling of the name: a copy dropped in as `duplicate.test.ts` matches `*.test.ts`,
 * joins the default run and spends money while every suffix assertion stays green. So the
 * directory itself is asserted to be absent from both default tiers, whatever is in it —
 * a name no selector matches is a property of the file, and this is the property that
 * survives somebody else's copy-paste.
 *
 * THE CLASSIFIER IS REUSED, NOT RE-DERIVED. `classifyTests` and `partition` from
 * `scripts/test-partition.ts` are what build `test:unit` and `test:integration`, so the
 * tiers asserted here are the tiers people actually run; a second enumeration in this file
 * would be two validators for one rule and could happily agree with itself while the real
 * tiers drifted. The default include is likewise read from vitest's own `configDefaults`
 * and matched with Node's own glob matcher, never restated.
 *
 * No network, no child process, no credentials: this is a default-tier structural pin.
 */

import { describe, expect, it } from "vitest";
import path from "node:path";
import { readdirSync } from "node:fs";
import { configDefaults } from "vitest/config";
import { classifyTests, partition } from "../scripts/test-partition.js";

const ROOT = path.resolve(".");
const VENDOR_DIR = "packages/llmwiki-kg/ts/vendor";
const VENDOR_SUFFIX = ".vendor.ts";
const VENDOR_FILE = `${VENDOR_DIR}/jev-engine-contract${VENDOR_SUFFIX}`;

describe("vendor suite collection", () => {
  it("classifies no vendor suite file into either default tier", () => {
    const { unit, integration } = partition(classifyTests(ROOT));
    const collected = [...unit, ...integration].filter((file) => file.endsWith(VENDOR_SUFFIX));
    expect(collected, `leaked into a default tier: ${collected.join(", ")}`).toEqual([]);
    // Non-vacuous on purpose: an empty classification would also "contain no vendor
    // file", so the tiers must be shown to hold something before their silence counts.
    expect(unit.length, "unit tier size").toBeGreaterThan(0);
    expect(integration.length, "integration tier size").toBeGreaterThan(0);
  });

  it("collects no file under the vendor directory, whatever its extension", () => {
    const { unit, integration } = partition(classifyTests(ROOT));
    const collected = [...unit, ...integration].filter((file) => file.startsWith(`${VENDOR_DIR}/`));
    // Extension-independent on purpose: the two assertions above filter for `.vendor.ts`,
    // so a duplicate named `duplicate.test.ts` would join the default run unnoticed.
    expect(collected, `leaked into a default tier: ${collected.join(", ")}`).toEqual([]);
    expect(unit.length + integration.length, "default tier size").toBeGreaterThan(0);
  });

  it("matches no vendor suite file with vitest's own default include", () => {
    const patterns = configDefaults.include;
    const matched = patterns.filter((pattern) => path.matchesGlob(VENDOR_FILE, pattern));
    expect(matched, `patterns matching ${VENDOR_FILE}: ${matched.join(", ")}`).toEqual([]);
    // The same matcher over an ordinary suite proves the check above cannot pass by
    // being broken: an empty or unreadable pattern list matches nothing at all.
    const ordinary = patterns.filter((pattern) => path.matchesGlob("test/example.test.ts", pattern));
    expect(ordinary.length, "patterns matching an ordinary *.test.ts").toBeGreaterThan(0);
  });

  it("finds exactly one vendor suite file in the vendor directory", () => {
    const files = readdirSync(path.join(ROOT, VENDOR_DIR), { recursive: true, encoding: "utf8" })
      .map((entry) => entry.split(path.sep).join("/"))
      .filter((entry) => entry.endsWith(VENDOR_SUFFIX));
    // Not `toContain`: a duplicated or renamed suite must fail here by name, because
    // the two assertions above would stay green over a suite nobody collects.
    expect(files).toEqual(["jev-engine-contract.vendor.ts"]);
  });
});
