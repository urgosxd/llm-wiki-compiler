/**
 * @file packages/llmwiki-kg/ts/src/core/stack-authority.ts
 * @description The KG's ONE entry point from "which Stack did the caller name" to "the resolved
 * Stack, or the refusal", implemented by delegating to `core/stack_resolver.ts`.
 *
 * ## The gap this closes
 *
 * Fourteen non-test call sites in this package call `resolveStack` directly, and each of them first
 * reconstructs the same request from a different parameter shape: a query object, a tool-argument
 * record, a path parameter plus a filter, a payload field. That reconstruction is where the three
 * shapes drift apart — one site treats an empty string as absent, the next passes `undefined`
 * through, a third has an `||` that turns `0` into a fallback — and every drift shows up as a
 * different answer to the same question. The authority value is that question, asked once.
 *
 * ## Why it DELEGATES instead of resolving
 *
 * `resolveStack` owns three things that must not be re-derived: the refusal sentences, the
 * caller-first RLS binding, and the tenant binding that follows a successful read. A second
 * resolution path — even one that "just" re-queries `stacks` — would be a second place where the
 * row projection, the binding order and the error text can disagree with the first. So this module
 * adds no query, no catch, and no vocabulary: it converts ONE request shape into the arguments
 * `resolveStack` already takes and returns whatever that call answers. See S2/S3 of
 * `odd/tasks/kg-stack-authority.md`.
 *
 * ## No default Stack, and nothing to fall back to (S1)
 *
 * There is no `env` parameter here and no `process` access: a caller that names no Stack is refused
 * by the delegate, and an environment variable naming a real Stack changes nothing. That is not an
 * omission to be helpfully repaired later — no environment variable is read anywhere in this
 * package's resolution path, and `mcp/tools.ts` already tells clients the argument is mandatory
 * because nothing behind it can supply one. A default here would silently answer about a tenant the
 * caller never named.
 *
 * ## Why there is no `file` variant (S4)
 *
 * Wiki's `dimensions/stack-authority.ts` carries a `{kind:"file", reason:"no-database-configured"}`
 * arm because a file-backed wiki can exist without a database. The graph cannot: every read and
 * every write in this package goes through Postgres, and RLS scoping is keyed on the Stack. A
 * file-shaped authority value here would typecheck and describe a state that cannot occur, so it is
 * deliberately absent rather than mirrored.
 *
 * ## What is NOT here
 *
 * `bindTenant` and `bindCallerStack` stay in `stack_resolver.ts` and stay called by the resolver
 * alone. RLS binding is a transaction-lifetime concern the resolution already performs in the right
 * order; exposing a second handle on it would let a caller bind a tenant it never resolved.
 */

import type { Database } from "../db.js";
import { resolveStack } from "./stack_resolver.js";
import type { StackResolution } from "./stack_resolver.js";

/**
 * The KG's resolved stack identity: the resolver's own answer, aliased and not extended.
 *
 * Aliased rather than restructured because {@link StackResolution} already IS the authority value —
 * either the resolved `StackRow` or the {@link ApiError} to answer with — and a wrapper would
 * invent a second vocabulary for the same two outcomes. Nothing can be "the authority" that the
 * resolver cannot produce, and nothing it produces may be dropped on the way to a caller: S2 is a
 * byte-identical refusal, and a re-typed envelope is the most common way that stops being true.
 */
export type KgStackAuthority = StackResolution;

/**
 * Which Stack the caller named.
 *
 * Both fields are optional and independently nullable because callers legitimately say three
 * things: "this id", "this domain", and "neither". Collapsing `undefined` and `null` belongs to
 * the resolver's guard, which treats them alike on purpose; making the entry point's shape stricter
 * would force every call site to normalize first, which is the duplication this module exists to
 * remove.
 */
export interface StackAuthorityRequest {
  /** Canonical UUID text the caller supplied, or absent. */
  readonly stackId?: string | null;
  /** Domain slug the caller supplied, or absent. */
  readonly domain?: string | null;
}

/**
 * Resolves the Stack a request names, through the package's single resolution path.
 *
 * A request naming neither reference is refused with the existing 422 sentence, an id nothing
 * answers to with the existing 404 naming that id; both travel here as the resolver produced them,
 * untouched. Nothing is caught, re-wrapped or re-worded, so a caller compares against exactly the
 * contract it compared against before this module existed.
 *
 * Values are forwarded as given: `undefined` becomes `null` (the resolver's "absent"), and an empty
 * string stays an empty string because the truthiness rule for each reference is the resolver's to
 * apply — normalizing here would put a second, quieter copy of that rule in front of it.
 *
 * @param tx - Transaction that will carry the lookup and the tenant binding it establishes.
 * @param request - The references the caller supplied. Defaults to naming no Stack, which is a
 *   refusal and never a fallback.
 * @returns The resolved Stack, or the refusal to answer with.
 */
export function resolveStackAuthority(
  tx: Database,
  request: StackAuthorityRequest = {},
): Promise<KgStackAuthority> {
  return resolveStack(tx, request.stackId ?? null, request.domain ?? null);
}
