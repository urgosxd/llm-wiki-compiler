/**
 * @file src/compiler/compile-mode.ts
 * @description Runtime helpers for the wiki compile mode: resolve the default
 * and promote unchanged sources when a forced-full (`all`) run asks for them.
 */

import { DEFAULT_COMPILE_MODE } from "../utils/types.js";
import type { CompileMode, SourceChange } from "../utils/types.js";

/** Resolve an absent mode to the default `changed`. */
export function resolveCompileMode(mode: CompileMode | undefined): CompileMode {
  return mode ?? DEFAULT_COMPILE_MODE;
}

/**
 * Promote every `unchanged` entry to `changed`, preserving the rest.
 *
 * Only `unchanged` entries are promoted: `new`, `changed` and `deleted`
 * already carry the right verdict, and re-labelling them would lose the
 * distinction the buckets need.
 */
export function promoteUnchangedSources(changes: SourceChange[]): SourceChange[] {
  return changes.map((change) =>
    change.status === "unchanged" ? { ...change, status: "changed" as const } : change,
  );
}

/**
 * Apply the forced-full promotion for `mode`: `all` treats every unchanged
 * source as changed; `changed` leaves the list untouched so the default path
 * allocates no new verdicts.
 */
export function promoteUnchangedForMode(
  changes: SourceChange[],
  mode: CompileMode,
): SourceChange[] {
  return mode === "all" ? promoteUnchangedSources(changes) : changes;
}
