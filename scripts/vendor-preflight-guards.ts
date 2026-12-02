/**
 * @file scripts/vendor-preflight-guards.ts
 * @description The ONE copy of the vendored-lane import guard and the presence test both opt-in
 * preflights run: `scripts/vendor-preflight.ts` (the JEV contract suite and the graph e2e) and
 * `scripts/vendor-e2e-preflight.ts` (the real-vendor ingest lane).
 *
 * ## Why this module exists
 *
 * The two scripts ask different questions about the environment — one needs two variables, the other
 * needs the provider configuration and the dimension switch — but they must ask the SAME question
 * about a file's imports. That question is not a style preference: it is the check that stops a lane
 * from importing `core/extraction-provider-env`, which DELETES `TYPESAFE_API_KEY` and
 * `LLMWIKI_CONTRADICTION_ENGINE` inside the worker. A second copy of the patterns drifts the moment
 * one of them learns a new import form, and the copy that drifts silently is the one that stops
 * guarding.
 *
 * ## The union of forms, and why it is a union
 *
 * The list is `no-restricted-imports` (static `import … from` and `export … from`) PLUS
 * `local/dimension-boundary` (a dynamic `import()`, a type-level `typeof import()`, and the four
 * Vitest factories) PLUS `require()`, which neither rule visits. This guard covers the union
 * deliberately: what it prevents is a DELETED CREDENTIAL, so every channel that can name the module
 * has to be read. Adding a form costs nothing — a form found is a refusal — while leaving one unread
 * is the drift that lets the key die after this check has said OK.
 *
 * Anchored to FORM plus a single-line specifier, never to "a quote somewhere before the module
 * name": prose in a suite's header once sat between two apostrophes and matched the looser shape, so a
 * correctly configured run refused itself. `[^"'\n]*` keeps a match inside one line. The source is
 * folded first (see {@link foldLiterals}), because `"…provider-" + "env"` names the module while
 * reading to a one-literal pattern as two unrelated strings.
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/** One refused suite file, with the reason it was refused. */
export interface GuardFinding {
  /** Repository-relative path. */
  readonly file: string;
  /** Which guard fired, in words an operator can act on. */
  readonly reason: string;
}

/**
 * The import forms that could delete the key inside a worker.
 *
 * @see the file header for why this is the union of two lint rules plus two forms neither visits.
 */
const PROVIDER_ENV_MODULE = new RegExp(
  String.raw`(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\b(?:require|doMock|importActual|importMock|mock)\s*\(\s*)` +
    String.raw`["'][^"'\n]*extraction-provider-env[^"'\n]*["']`,
);

/**
 * The same loader forms carrying a first argument that is NOT a string literal.
 *
 * A gate cannot verify what it cannot read, and this one can only refuse, so it refuses: a specifier
 * chosen at runtime is a file whose import graph this check did not see. A template literal is in
 * this category too — a template is not a string literal, even without substitutions.
 */
const COMPUTED_SPECIFIER_FORM = /\b(?:import|require|doMock|importActual|importMock|mock)\s*\(\s*[^"')\s]/;

/** A specifier that STARTS as a literal and continues with a `+`, i.e. still assembled. */
const CONCATENATED_SPECIFIER_FORM = /\b(?:import|require|doMock|importActual|importMock|mock)\s*\(\s*["'][^"'\n]*["']\s*\+/;

/** One string literal immediately joined to the next with `+`. */
const LITERAL_PLUS_LITERAL = /(["'])([^"'\n]*)\1\s*\+\s*(["'])([^"'\n]*)\3/g;

/**
 * Resolves adjacent quoted runs joined by `+` into the single literal they spell.
 *
 * `vi.mock("../../src/core/extraction-provider-" + "env")` names the provider environment module,
 * but as written it is two literals, so a pattern expecting one quoted run sees neither — the hole
 * `test/vendor-preflight-forms.test.ts` measures. Folding is the shallowest resolution that closes it
 * without evaluating code: only literal-plus-literal is folded, repeatedly, and nothing else is
 * rewritten. What is still joined by a `+` after the fold is refused by
 * {@link CONCATENATED_SPECIFIER_FORM} instead, so a partially assembled specifier cannot pass.
 *
 * @param source - The file's text.
 * @returns The text with each adjacent literal run folded into one double-quoted literal.
 */
function foldLiterals(source: string): string {
  let folded = source;
  let previous: string;
  do {
    previous = folded;
    folded = folded.replace(
      LITERAL_PLUS_LITERAL,
      (_match: string, _open: string, head: string, _quote: string, tail: string) => `"${head}${tail}"`,
    );
  } while (folded !== previous);
  return folded;
}

/** Why a file is refused when its import graph names the provider environment module. */
const PROVIDER_ENV_REASON =
  "imports the provider environment module, which DELETES TYPESAFE_API_KEY inside the worker " +
  "(extraction-provider-env.ts:54)";

/** Why a file is refused when the module it loads cannot be read from its source. */
const COMPUTED_SPECIFIER_REASON =
  "loads a module through a non-literal specifier, so this check cannot verify which module " +
  "it is; use a string literal specifier the guard can read";

/** One collectable suite file, repository-relative. */
function suiteFiles(root: string, directory: string, suffix: string): string[] {
  return readdirSync(path.join(root, directory), { recursive: true, encoding: "utf8" })
    .map((entry) => entry.split(path.sep).join("/"))
    .filter((entry) => entry.endsWith(suffix))
    .map((entry) => `${directory}/${entry}`);
}

/**
 * Every collectable suite file under one directory that this preflight refuses, with the reason.
 *
 * Two categories over three patterns. A literal specifier naming the provider environment module is
 * the channel that would delete the key; a non-literal one — an identifier, a template, or a literal
 * still joined to something with `+` — is a channel this module cannot read at all, and is reported as
 * its own category rather than assumed safe. Folding runs first, so the first category sees the
 * literal a `+` assembled.
 *
 * @param root - Repository root.
 * @param directory - Repository-relative directory holding the collectable suite.
 * @param suffix - The file-name suffix that directory's run collects.
 * @returns Offending files with their reasons, empty when the suite passes.
 */
export function guardFindings(root: string, directory: string, suffix: string): GuardFinding[] {
  return suiteFiles(root, directory, suffix).flatMap((file) => {
    const source = foldLiterals(readFileSync(path.join(root, file), "utf8"));
    if (PROVIDER_ENV_MODULE.test(source)) return [{ file, reason: PROVIDER_ENV_REASON }];
    if (COMPUTED_SPECIFIER_FORM.test(source) || CONCATENATED_SPECIFIER_FORM.test(source)) {
      return [{ file, reason: COMPUTED_SPECIFIER_REASON }];
    }
    return [];
  });
}

/**
 * The refusal written when a suite file's imports cannot be cleared.
 *
 * @param label - The preflight's own name, so two commands cannot be confused for one another.
 * @param findings - The refused files and their reasons.
 * @returns The multi-line refusal for stderr.
 */
export function guardMessage(label: string, findings: readonly GuardFinding[]): string {
  return [
    `${label}: REFUSING to start — a vendor suite file's imports cannot be cleared:`,
    ...findings.map((finding) => `  ${finding.file} ${finding.reason}`),
  ].join("\n");
}

/**
 * True when the variable holds a non-blank value.
 *
 * Never returns or logs the value: a credential is present or it is not, and that boolean is the only
 * thing any caller here needs.
 *
 * @param env - The environment to read.
 * @param name - The variable name, which is not a secret.
 * @returns Whether it carries anything but whitespace.
 */
export function isSet(env: NodeJS.ProcessEnv, name: string): boolean {
  const value = env[name];
  return typeof value === "string" && value.trim() !== "";
}
