/**
 * @file packages/llmwiki-kg/ts/src/core/extraction-provider-env.ts
 * @description Points the provider layer at a fake gateway for the suites that drive a route with the
 * network stubbed: import this module FIRST and the seven provider variables (plus the two doors that
 * must start CLOSED) are already in `process.env`.
 *
 * ## Why a side-effect module works where a helper function would not
 *
 * The variables have to be installed BEFORE any module that reads them is evaluated, and a function
 * exported from here cannot do that: a caller would have to call it, which means the caller's own
 * imports have already been evaluated. A side-effect import does, because ESM evaluates the requested
 * module's body before the importing module continues — so `import "./extraction-provider-env.js"`
 * placed above the other imports installs the environment before `config.js` and the provider layer
 * are loaded. This is the mechanism `test/dimensions/kg-runtime-provider-env.ts` already uses, and
 * every suite that needs the environment now imports ONE of the two: the 45 files that adopted this
 * module are listed in `extraction-provider-env.test.ts`, which also asserts that the import is the
 * first one that can read the environment.
 *
 * `config` is the reason the ORDER is load-bearing rather than cosmetic: it resolves `process.env`
 * exactly ONCE (`config.ts`, `lazyConfig`), and the vendored provider layer decides the request body
 * and endpoint from that one resolution — so a variable installed late is a variable the layer never
 * sees, silently, and the suite reaches a real provider instead of the stub.
 *
 * ## What the forty-odd per-file copies claimed, and what was measured instead
 *
 * Each copy carried the annotation that it had to live in its own file "because a helper module is
 * imported too late". That claim is false for a side-effect import: the forty-two suites consolidated
 * here install the same seven values through this module with no change in what any of them observes.
 * `core/extraction-harness.ts` used to carry one more copy of the same seven values; it imports this
 * module now, so no test-side module installs them itself except the `??=` fallbacks listed in the
 * guard.
 *
 * ## Why the values are fake but the provider names are real
 *
 * `gateway` is a real provider name, so the code takes its normal OpenAI-compatible path instead of a
 * test-only branch. The URL is `.invalid`, so a suite that forgot to install the fetch stub fails on a
 * name that cannot resolve rather than by reaching somebody's gateway. No credential here is real.
 *
 * ## Why the two doors are DELETED here
 *
 * `TYPESAFE_API_KEY` and `LLMWIKI_CONTRADICTION_ENGINE` are the contradiction engine's ability and
 * intent to bill. A suite that turns them on does so inside the case that needs them
 * (`enableEngine`/`disableEngine`); inheriting either from the ambient environment would open a billed
 * door in the cases whose whole claim is that a closed door spends nothing.
 */

process.env["EXTRACTION_PROVIDER"] = "gateway";
process.env["EMBEDDING_PROVIDER"] = "gateway";
process.env["GATEWAY_URL"] = "https://gateway.invalid/v1";
process.env["GATEWAY_API_KEY"] = "test-key-not-a-credential";
process.env["EMBEDDING_MODEL"] = "hf:nomic-ai/nomic-embed-text-v1.5";
process.env["EMBEDDING_DIM"] = "768";
process.env["EXTRACTION_MODEL"] = "hf:deepseek-ai/DeepSeek-V4.1-Flash-1017";
delete process.env["TYPESAFE_API_KEY"];
delete process.env["LLMWIKI_CONTRADICTION_ENGINE"];

// No exports on purpose: this module is imported ONLY for that side effect, so anything exported here
// would be dead code the analyzer is right to flag.
export {};
