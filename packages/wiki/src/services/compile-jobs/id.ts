/**
 * @file src/services/compile-jobs/id.ts
 * @description Compile-job identity minting: `cmp_<ULID>`, the sibling of `ing_<ULID>`.
 */
import { ulid } from "../../utils/ulid.js";

/** Prefix every compile-job id carries. */
const COMPILE_JOB_ID_PREFIX = "cmp_";

/**
 * Mint one compile-job id.
 *
 * @returns `cmp_` followed by a 26-character Crockford base32 ULID.
 */
export function mintCompileJobId(): string {
  return `${COMPILE_JOB_ID_PREFIX}${ulid()}`;
}
