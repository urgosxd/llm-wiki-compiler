/**
 * @file test/artifact/quiet-scope-detector.ts
 * @description One detector for the quiet scope's `AsyncLocalStorage` construction, keyed on the
 * CONSTRUCTION and never on a declarator keyword, shared by every artifact suite that counts owners.
 *
 * ## Why the key is `new AsyncLocalStorage`, and never `var|let|const quietScope =`
 *
 * A declarator-keyed pattern is a pattern esbuild never emits, and a pattern that matches nothing
 * reports zero — which is exactly the number the ownership assertions want to see. The pre-repair
 * probe in `bundle-engine.test.ts` was `(?:var|let|const)\s+quietScope\d*\s*=`, and the emitted shape
 * is two statements instead of one:
 *
 * ```js
 * // dist/index.js:60 — a hoisted declarator list, `quietScope` with no initializer in it
 * var RESET, BOLD, DIM, GREEN, YELLOW, BLUE, RED, quietMode, quietScope, verboseMode, verboseScope;
 * // dist/index.js:72 — the construction, at a second site
 * quietScope = new AsyncLocalStorage();
 * ```
 *
 * Because the initializer is not in the declarator, `var quietScope =` does not occur anywhere in a
 * built bundle, so the old probe returned 0 for every bundle: `toBe(0)` and `toBeLessThanOrEqual(1)`
 * both held for a reason unrelated to the property they claim to protect, and `owners` came back
 * `[]` instead of `["dist"]`. A zero from a dead probe is indistinguishable from a true zero, so the
 * count is only evidence once a bundle that is KNOWN to construct the scope has been counted first
 * (`dist/index.js`, the positive control in `bundle-engine.test.ts`).
 *
 * Do not re-introduce a declarator-keyed pattern: if a future bundled shape changes, re-derive the
 * emitted text from a real `dist/index.js` and keep the key on the construction itself.
 *
 * ## What is a construction of THIS scope
 *
 * The expression `quietScope = new AsyncLocalStorage(...)` where `quietScope` is a module-scope
 * binding, i.e. not a member of another object. `obj.quietScope = new AsyncLocalStorage()` is a
 * different scope stored on a property, so it must not count as the quiet scope's owner; the
 * negative lookbehind rejects it. Names that merely end in `quietScope` (for example `myquietScope`)
 * are a different binding and are rejected too. `verboseScope` is a sibling scope with its own
 * `AsyncLocalStorage`, and it is deliberately not counted: the invariant is the QUIET scope's owner.
 *
 * Metering is textual on purpose: these assertions are about what a bundle CONTAINS, and a built
 * artefact is absent on the `test-typecheck` job that never builds, so importing it is not an option.
 */

/**
 * The source of the construction-keyed pattern, compiled per call so no `lastIndex` leaks between
 * callers.
 *
 * Three parts, each load-bearing:
 * - `(?<![\w$.])` — the binding must not be a member (`obj.quietScope`) and must not have a longer
 *   identifier ending in the name (`myquietScope`).
 * - `quietScope\s*=\s*` — the assignment, which is where esbuild puts the initializer.
 * - `new\s+AsyncLocalStorage\b` — the construction itself. An equality such as `quietScope ==` cannot
 *   reach it, because the expression after the `=` must be a `new` of that class.
 */
export const QUIET_SCOPE_CONSTRUCTION_PATTERN = "(?<![\\w$.])quietScope\\s*=\\s*new\\s+AsyncLocalStorage\\b";

/**
 * Every offset at which a bundle constructs the quiet scope.
 *
 * Positions are returned rather than only counted so a caller can prove two constructions live at
 * two DISTINCT sites, instead of trusting a total that one site could have produced twice.
 *
 * @param bundleText - The bundled ESM output, read as text.
 * @returns The match offsets, ascending, one per construction.
 */
export function quietScopeConstructionPositions(bundleText: string): number[] {
  const pattern = new RegExp(QUIET_SCOPE_CONSTRUCTION_PATTERN, "g");
  return [...bundleText.matchAll(pattern)].map(match => match.index);
}

/**
 * How many times a bundle constructs the quiet scope; more than one is a second copy.
 *
 * @param bundleText - The bundled ESM output, read as text.
 * @returns The number of constructions, `0` when the bundle carries none.
 */
export function countQuietScopeConstructions(bundleText: string): number {
  return quietScopeConstructionPositions(bundleText).length;
}
