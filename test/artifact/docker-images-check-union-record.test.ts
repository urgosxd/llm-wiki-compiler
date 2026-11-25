/**
 * @file test/artifact/docker-images-check-union-record.test.ts
 * @description Guards the third copy of the served-tool union record, without Docker.
 *
 * ## Why a third copy needs a guard of its own
 *
 * The union the one published image must advertise is recorded in three places: the served
 * surface itself, `EXPECTED_UNION_TOOLS` in `test/mcp/union-inventory.ts`, and
 * `UNION_TOOL_NAMES` inside `.github/scripts/docker-images-check.sh`. Two of those were
 * guarded — `union-inventory-matches-registries` compares the recorded inventory against the
 * live registries — and the third was not, so nothing in the normal suite could see it drift.
 *
 * It did drift: the script carried 21 names while the image served 25, and its presence-only
 * loop passed anyway, because `image ⊇ list` is satisfied by a list that has fallen behind.
 * The script now compares both directions, but that assertion only runs in the container job,
 * which is currently unreachable (the root `Dockerfile` build fails before the script runs).
 * This suite closes the hole where it can actually run: no Docker, no network, no child
 * process, no git history — just two literals on disk, compared.
 *
 * The scope is deliberately narrow. Only `EXPECTED_UNION_TOOLS` is compared here; whether that
 * inventory matches the registries is `union-inventory-matches-registries`'s claim, and
 * restating it would give this file a second reason to fail. The shell's comparison mechanics
 * are not asserted either: runtime falsifiability is the script's job to prove, and coupling a
 * test to `comm -23` would break on a rewrite that keeps the behaviour.
 */

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ARTIFACT_REPO_ROOT } from "./artifact-text.js";
import { EXPECTED_UNION_TOOLS } from "../mcp/union-inventory.js";

/** The CI script that owns the second copy, repository-relative as `.github/workflows/ci.yml` calls it. */
const SCRIPT_SOURCE = ".github/scripts/docker-images-check.sh";

/** The array's declaration line; everything between it and the closing `)` is the record. */
const RECORD_OPEN = "UNION_TOOL_NAMES=(";

/** The array closes on its own line, so the first newline-paren after the declaration ends it. */
const RECORD_CLOSE = "\n)";

/** Read the CI script as text, from this repository rather than the worker's cwd. */
async function readCiScript(): Promise<string> {
  return readFile(resolve(ARTIFACT_REPO_ROOT, SCRIPT_SOURCE), "utf8");
}

/**
 * The names the CI script records, in file order.
 *
 * The bounds are asserted rather than defaulted: a parse that found no array, or an unclosed one,
 * must fail loudly instead of returning an empty list that compares equal to nothing.
 *
 * @param script - The whole CI script.
 * @returns The recorded tool names, unsorted and not de-duplicated.
 */
function recordedUnion(script: string): string[] {
  const open = script.indexOf(RECORD_OPEN);
  expect(open, `${SCRIPT_SOURCE} declares ${RECORD_OPEN}`).toBeGreaterThanOrEqual(0);
  const close = script.indexOf(RECORD_CLOSE, open);
  expect(close, `${SCRIPT_SOURCE} closes ${RECORD_OPEN}`).toBeGreaterThan(open);
  return script
    .slice(open + RECORD_OPEN.length, close)
    .split(/\s+/)
    .filter((name) => name !== "" && !name.startsWith("#"));
}

describe("the CI image gate records the union the suite records", () => {
  it("parses a record that is non-empty and holds one entry per expected tool", async () => {
    const recorded = recordedUnion(await readCiScript());

    expect(recorded.length, `${SCRIPT_SOURCE} records names, not an empty array`).toBeGreaterThan(0);
    expect(recorded, `${SCRIPT_SOURCE} records one name per expected tool, not fewer`).toHaveLength(
      EXPECTED_UNION_TOOLS.length,
    );
  });

  it("names exactly EXPECTED_UNION_TOOLS: nothing behind, nothing invented", async () => {
    const recorded = recordedUnion(await readCiScript()).sort();
    const expected = [...EXPECTED_UNION_TOOLS].sort();

    expect(expected.filter((name) => !recorded.includes(name)), "served but unrecorded").toEqual([]);
    expect(recorded.filter((name) => !expected.includes(name)), "recorded but served nowhere").toEqual(
      [],
    );
    expect(recorded).toEqual(expected);
  });
});
