/**
 * @file packages/api/src/database-url-resolver.test.ts
 * @description S1 at its own boundary: the ONE resolution, its order, and the three
 * properties every caller inherits from it — trimming, blank-falls-through, and an
 * environment it never mutates.
 *
 * ## Why the resolver is tested alone as well as through the pools
 *
 * `graph-dsn-parity.test.ts` proves the surfaces AGREE. This file proves the rule they
 * agree on, at the point where it is written, so a future caller that gets the wrong
 * answer can be told apart from a resolver that got it wrong. It also pins the two
 * properties no pool can show: the exported list IS the order (so a fixture or a test
 * that needs "every name" cannot drift from the resolver), and `resolveDatabaseUrl`
 * leaves the environment exactly as it found it — a caller passing `process.env` must
 * not have a value written back into it, which is how a "resolved once" rule turns into
 * a second resolution later.
 *
 * ## Why it lives in the joiner zone
 *
 * `@repo/kg` is importable from `packages/api/` alone: `API_ZONE` carries no boundary
 * prohibition (`eslint.config.mjs:304-312`, `API_ZONE` at `:75`). Placed under `test/`
 * every reach into the kg tree is a reported violation, which is why the parity suite
 * sits here too.
 */

import { describe, expect, it } from "vitest";
import { DATABASE_URL_ENV_VARS, DEFAULT_DATABASE_URL, resolveDatabaseUrl } from "@repo/kg";

/** A private-range DSN, so nothing here is a real database or a real credential. */
const PRIMARY_DSN = "postgresql://u:p@10.0.0.11:5437/primary";

/** A DIFFERENT database, so a wrong precedence shows up as a different answer. */
const FALLBACK_DSN = "postgresql://u:p@10.0.0.12:5438/fallback";

describe("S1 — the exported list is the precedence", () => {
  it("names DATABASE_URL first and AKS_DATABASE_URL second, and nothing else", () => {
    expect(DATABASE_URL_ENV_VARS).toEqual(["DATABASE_URL", "AKS_DATABASE_URL"]);
  });

  it("resolves the FIRST name in that list, so list order and behaviour cannot drift", () => {
    const [first, second] = DATABASE_URL_ENV_VARS;
    const env = { [first]: PRIMARY_DSN, [second]: FALLBACK_DSN };

    expect(resolveDatabaseUrl(env)).toBe(PRIMARY_DSN);
  });
});

describe("S1 — first non-blank after trimming wins", () => {
  it("takes each name alone, trimmed, whichever one is set", () => {
    expect(resolveDatabaseUrl({ DATABASE_URL: `  ${PRIMARY_DSN}  ` })).toBe(PRIMARY_DSN);
    expect(resolveDatabaseUrl({ AKS_DATABASE_URL: `\t${FALLBACK_DSN} ` })).toBe(FALLBACK_DSN);
  });

  it("falls through a blank or whitespace-only DATABASE_URL to the fallback name", () => {
    expect(resolveDatabaseUrl({ DATABASE_URL: "", AKS_DATABASE_URL: FALLBACK_DSN })).toBe(
      FALLBACK_DSN,
    );
    expect(resolveDatabaseUrl({ DATABASE_URL: "   ", AKS_DATABASE_URL: FALLBACK_DSN })).toBe(
      FALLBACK_DSN,
    );
  });

  it("answers the vendored default when neither names a database", () => {
    expect(resolveDatabaseUrl({})).toBe(DEFAULT_DATABASE_URL);
    expect(resolveDatabaseUrl({ DATABASE_URL: "", AKS_DATABASE_URL: "  " })).toBe(
      DEFAULT_DATABASE_URL,
    );
  });

  it("reads the environment it was handed and never the process", () => {
    const env = { AKS_DATABASE_URL: FALLBACK_DSN };

    expect(resolveDatabaseUrl(env)).toBe(FALLBACK_DSN);
    expect(env).toEqual({ AKS_DATABASE_URL: FALLBACK_DSN });
  });
});
