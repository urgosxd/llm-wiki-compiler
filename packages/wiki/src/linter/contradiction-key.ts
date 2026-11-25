/**
 * @file packages/wiki/src/linter/contradiction-key.ts
 * @description The wiki-side face of the ONE contradiction-key derivation: the `cck:` prefix the
 * wiki recognises a contradiction key by. The derivation itself — the sorted-identity hash and the
 * `ev1:` evidence fingerprint that decides whether a decision about it is still true — lives in
 * `@repo/foundation`, the one package both dimensions may import and that imports neither.
 *
 * Re-exported rather than redeclared for a reason that is not stylistic: suppression is an equality
 * on a string, so a second spelling of the prefix does not fail loudly. It announces a suppression
 * that does not exist, or re-reports a disagreement the human already ruled on, and reports success
 * either way.
 *
 * ## What this module no longer carries, and why
 *
 * `contradictionKey()`, `resolutionKey()` and `evidenceFingerprint()` used to live here, over a
 * `Contradiction` shape carried on `LintResult.contradiction`. That field had READERS AND NO
 * PRODUCER: the semantic engine assesses a PAIR of claims, nothing in production supplies one (the
 * KG package's `core-index.ts`: "pairs come from the caller"), and `portFindings`
 * (`../dimensions/kg/index.ts`) copies no contradiction across. Every reachable value was
 * therefore `undefined`, and every wiki finding already resolved on its own `wf:` id.
 *
 * Removing them changed no stored byte, which is why it was allowed: the key a finding resolves by
 * is its content tuple (`./finding-id.js`), the empty evidence set still fingerprints to
 * `ev1:4f53cda18c2baa0c`, and a hand-edited pending record keyed `cck:` still validates against the
 * prefix below. What is NOT removable is that prefix: `resolution-actions.ts` distinguishes a key
 * that must carry a block-time fingerprint from a `wf:` fallback by it, and a record a human
 * hand-wrote is judged by the same two families.
 */
export { CONTRADICTION_KEY_PREFIX } from "@repo/foundation";
