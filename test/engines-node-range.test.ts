/**
 * @file test/engines-node-range.test.ts
 * @description Pins `engines.node` to the Node major the hook chain actually enforces.
 *
 * Spec: odd/tasks/fix-husky-gate-fails-open.md — S4.
 *
 * ## Tier: unit — no process is spawned
 *
 * Both sides of the disagreement are committed files, so this reads them directly: the
 * required major from `.husky/lib/node-runtime.sh` and the promise from `package.json`.
 * The major is parsed, never hard-coded, so either side can move — but only together.
 *
 * ## Why this pin exists
 *
 * `engines` is the PROMISE; the hook chain is the ENFORCEMENT. The gate of record is CI on
 * a single `node-version: [24]` (`.github/workflows/ci.yml:28`), and
 * `.husky/lib/node-runtime.sh` runs every hook under major 24 or refuses. A promise wider
 * than the enforcement is exactly how "re-exec into 25, then refuse" reached a real host:
 * `engines` said `>=24`, so `pnpm install` accepted a host whose only Node was 25, and
 * every commit from that host then died in the hook. The two values are therefore
 * asserted EQUAL, not merely ordered — a promise narrower than the enforcement would be
 * the milder mistake, but still a lie about what this repository supports.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/** Where the promise lives, and where the enforcement keeps its one constant. */
const PACKAGE_JSON = fileURLToPath(new URL("../package.json", import.meta.url));
const RUNTIME_HELPER = fileURLToPath(new URL("../.husky/lib/node-runtime.sh", import.meta.url));

/** The only field of `package.json` these assertions read. */
interface PackageJson {
  engines?: Record<string, string>;
}

/** The major the hook chain requires, parsed from the helper's single constant. */
function enforcedMajor(): number {
  const match = /^LLMWIKI_HOOK_NODE_MAJOR=(\d+)$/m.exec(readFileSync(RUNTIME_HELPER, "utf8"));
  if (match === null) {
    throw new Error(".husky/lib/node-runtime.sh no longer defines a bare LLMWIKI_HOOK_NODE_MAJOR=<major>");
  }
  return Number(match[1]);
}

/** `engines.node` as declared, with a missing entry reported as the empty string. */
function declaredNodeRange(): string {
  const parsed = JSON.parse(readFileSync(PACKAGE_JSON, "utf8")) as PackageJson;
  return parsed.engines?.node ?? "";
}

/**
 * Does a caret-on-a-bare-major range admit `candidateMajor`?
 *
 * `"^24"` means ">=24.0.0 <25.0.0", so it admits 24 and excludes 25. `null` means the
 * range is not of that shape at all (`">=24"`, `"*"`, `"24.x"`), which is a disagreement
 * this file refuses to guess about.
 */
function caretAdmits(range: string, candidateMajor: number): boolean | null {
  const match = /^\^(\d+)$/.exec(range);
  if (match === null) return null;
  const lowest = Number(match[1]);
  return candidateMajor >= lowest && candidateMajor < lowest + 1;
}

it("declares the same Node major that the hook chain enforces", () => {
  const major = enforcedMajor();
  const declared = declaredNodeRange();
  expect(
    declared,
    `engines.node is "${declared}" but .husky/lib/node-runtime.sh requires major ${major}: the promise and the enforcement disagree`,
  ).toBe(`^${major}`);
});

it("keeps the next major outside the declared range", () => {
  const major = enforcedMajor();
  const declared = declaredNodeRange();
  expect(
    caretAdmits(declared, major),
    `engines.node is "${declared}", which does not admit major ${major}; a caret range on a bare major ("^${major}") means ">=${major} <${major + 1}"`,
  ).toBe(true);
  expect(
    caretAdmits(declared, major + 1),
    `engines.node is "${declared}", which still admits major ${major + 1}; "^${major}" means ">=${major} <${major + 1}" and the hook chain refuses anything but ${major}`,
  ).toBe(false);
});
