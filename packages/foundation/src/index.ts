/**
 * @file packages/foundation/src/index.ts
 * @description The bottom layer of the package split: the one workspace package
 * `@repo/wiki`, `@repo/kg` and `@repo/api` are all allowed to import, and the
 * only one that may not import any of them.
 *
 * ## What this package exports
 *
 * Three things, each in its own module and each re-exported here so a consumer
 * writes one specifier — `@repo/foundation` — wherever it stands in the topology:
 *
 * - {@link DatabaseHandle}, the seam below, declared in this file because it is the
 *   one the wiki side holds everywhere;
 * - the Stack-id rule in `stack-id.ts`, which is pure and imports nothing at all;
 * - the missing-`stacks.active` refusal in `stack-migration.ts`, for the same reason and
 *   in the same shape: two dimensions answer that gap and both must name one file;
 * - the two injection seams in `providers.ts` — an advisory lock and one Stack's
 *   config — implemented by `@repo/api` and received by the owning dimension;
 * - the third injection seam in `dimensions-port.ts` — the configured dimensions
 *   themselves, resolved by `@repo/api` where the join is legal and handed to the
 *   engine, which may not name the package that owns it;
 * - the threat axis in `lint-threat.ts` — the three values both linters classify an
 *   ingest on, the stored field that carries them, and the one table that fills it when
 *   a rule declares nothing;
 * - the verdict in `lint-verdict.ts` — the decision a run returns beside its findings,
 *   with the causes a refusal names, parameterised so no dimension type is named here;
 * - the contradiction key and evidence fingerprint in `contradiction-key.ts` — the one
 *   `cck:`/`ev1:` derivation, here because the wiki linter and the KG registry must mint
 *   the same bytes and may not import each other.
 *
 * None of them names a wiki, KG or api type, which is what keeps this file the
 * bottom layer rather than the first step back up it.
 *
 * ## The edge this package replaces
 *
 * The target topology permits `api → wiki`, `api → kg` and `{wiki,kg,api} →
 * foundation`, and forbids `wiki ↔ kg` in both directions. Before this package
 * existed the wiki side held its database handle by naming `@repo/kg`'s
 * `Database` type: 37 `Database` bindings across `src/` and `test/` — the wiki
 * stores, the coordinator, the stack services, the embeddings utilities and every
 * fixture that builds a handle. Each of those is a `wiki → kg` reach that the
 * dimension boundary gate counts and the topology forbids. Type-only does not make
 * it not-an-edge: a type import still means the wiki side cannot be compiled
 * without the KG package, which is precisely the coupling the split exists to end.
 *
 * The fix is not "relax the boundary for types"; it is a bottom layer. Anything may
 * depend on this package, it depends on none of the three, so it can never become
 * the edge it exists to remove and no cycle can route through it.
 *
 * ## Why the value re-exports below name a `#` specifier, and not `./stack-id.js`
 *
 * The manifest publishes this file as raw TypeScript — `"exports"."."` is
 * `"./src/index.ts"`, and no `dist/` is built for this package — so the specifiers in
 * this file are resolved by NODE, at runtime, not by tsup. A relative `./stack-id.js`
 * asks for a file that does not exist: the `.js`→`.ts` remap that makes that legal is a
 * TypeScript and esbuild rule, and Node's ESM resolver does not apply it. Measured on
 * the root entry alone: `ERR_MODULE_NOT_FOUND: Cannot find module
 * '.../foundation/src/stack-id.js'`, while `@repo/foundation/stack-id` and
 * `@repo/foundation/stack-migration` loaded fine.
 *
 * So every LOAD-BEARING (value) re-export resolves through this manifest's `imports`
 * map — `#stack-id`, `#stack-migration`, `#dimensions-port` — whose targets name the
 * real `./src/*.ts` files. Node resolves that map natively and strips the types on the
 * way in, so no remap is ever needed; TypeScript resolves it under
 * `moduleResolution: "bundler"`. A `#` specifier is internal by construction: Node and
 * TypeScript apply `imports` only to files inside this package's own directory scope, so
 * the public `exports` map is untouched and no consumer can reach these names.
 *
 * The two forms therefore coexist for different reasons. A type-only re-export is ERASED
 * by Node's type stripping, so no resolution ever happens and either form works;
 * `DimensionsPort` and `DimensionsRequest` follow `#dimensions-port` because that is the
 * specifier the value bindings taken from that same module — `MissingDimensionsPortError`,
 * `requireDimensionsPort` — already use below, while `AdvisoryLock`, `AdvisoryLockProvider`
 * and `ProjectConfigProvider` keep `./providers.js` because `providers.ts` publishes no
 * subpath and holds nothing value-bearing, so there is no reason to mint an interior name
 * for it. `test/artifact/foundation-root-entry.test.ts` loads this entry in a plain Node
 * child process, so the day one of those type-only re-exports stops being type-only and
 * starts being load-bearing, that test fails instead of a consumer's process.
 *
 * ## What the seam is, and what it is not
 *
 * {@link DatabaseHandle} is a structural description of the handle the wiki side
 * actually operates: run a statement, run a transaction. A real
 * `createDatabase(createClient(url))` value satisfies it with no cast, so a holder
 * of a `DatabaseHandle` holds a working handle — the type is narrow, not a facade
 * over something weaker.
 *
 * It is deliberately a SUBSET. A caller that needs a drizzle capability the seam
 * does not describe (the query builder, the relational `query` map, the typed
 * `schema`) has not been decoupled yet, and must keep naming the concrete type at
 * its own layer rather than widening this interface to launder it.
 *
 * ## Why the member set is what it is
 *
 * Every property access on a `Database`-typed value in `src/`, `test/`,
 * `scripts/` and `packages/llmwiki-kg/ts/src` was resolved through the TypeScript
 * checker and counted, and `execute` and `transaction` are the only two members
 * that appear at all. `insert`, `select`, `update` and `delete` were expected to be
 * part of this seam and were measured to be called nowhere — every statement in the
 * tree is a `sql` template handed to `execute`, because the drizzle `schema` object
 * describes `public` only and the wiki's own tables are raw SQL by design. So they
 * are not here: four methods every layer must satisfy and nobody calls are the same
 * dead-configuration class as an unused setting.
 *
 * The reach counts are deliberately not written down. They move with every new
 * store that touches a handle, and a number in a comment rots the first time the
 * tree does — which is what happened to the pair this paragraph used to carry.
 *
 * ## Why this package names `drizzle-orm` instead of describing it structurally
 *
 * The tested alternative — `execute<TRow>(statement): Promise<readonly TRow[]>` —
 * does not work, and the failure is not cosmetic. The concrete driver returns
 * `PgRaw<RowList<Assume<TRow, Row>[]>>`, and `Assume<TRow, Row>` stays a deferred
 * conditional while `TRow` is a type parameter, so no hand-written row container is
 * assignable to it: `TS2322 … Types of property 'concat' are incompatible … Type
 * 'Record<string, unknown>' is not assignable to type 'Assume<TRow, Row>'`. The row
 * type can only be described by writing the same type expression the driver writes,
 * which means naming `PgQueryResultKind` and the driver's result kind.
 *
 * That is a type-only dependency: `import type` is erased, this package emits
 * nothing, and the two symbols it borrows describe the driver the seam is a subset
 * of. Writing them out by hand would not remove the coupling — it would replace one
 * named import with a copy that drifts.
 */
import type { SQLWrapper } from "drizzle-orm";
import type { PgQueryResultKind } from "drizzle-orm/pg-core";
import type { PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";

/**
 * The rows one statement returned, as the postgres-js driver shapes them.
 *
 * `RowList<…>` rather than a plain array: it keeps the driver's `count` and
 * `command` alongside the rows, and it is the exact type the concrete handle
 * returns, which is what lets a real handle satisfy {@link DatabaseHandle} without
 * a cast.
 *
 * @typeParam TRow - The shape the caller asserts for one row.
 */
type DatabaseRows<TRow extends Record<string, unknown>> = PgQueryResultKind<
  PostgresJsQueryResultHKT,
  TRow
>;

/**
 * A database handle, as this repository uses one.
 *
 * Satisfied by `createDatabase(createClient(url))` with no cast; see
 * `packages/llmwiki-kg/ts/src/foundation-database-handle.test.ts`, which is where
 * that claim is held to. The test lives beside the concrete handle it exercises
 * rather than here: reaching `createDatabase` from this package would make the
 * bottom layer import the dimension it exists to decouple.
 */
export interface DatabaseHandle {
  /**
   * Run one statement and read its rows.
   *
   * The row type is the caller's assertion about the columns, exactly as with the
   * concrete handle: `execute` forwards the statement to the driver, which does not
   * know the shape.
   *
   * @param statement - A drizzle `sql` fragment, or a plain SQL string.
   * @returns The rows the driver returned, in driver order.
   */
  execute<TRow extends Record<string, unknown> = Record<string, unknown>>(
    statement: SQLWrapper | string,
  ): Promise<DatabaseRows<TRow>>;

  /**
   * Run `run` inside one transaction and commit it when it resolves.
   *
   * The callback receives the transaction's own handle rather than the outer one,
   * which is the property that makes joining safe: statements issued on `tx` commit
   * or roll back together, while statements issued on the outer handle do not. A
   * rejection rolls the whole unit back.
   *
   * No isolation-level argument is described because no caller in this tree passes
   * one: a second parameter nobody uses would be a capability the seam advertises
   * and no layer can rely on.
   *
   * @param run - The unit of work, given the transaction's handle.
   * @returns Whatever `run` returned, after the commit.
   */
  transaction<T>(run: (tx: DatabaseHandle) => Promise<T>): Promise<T>;
}

/**
 * The Stack-id rule both dimensions validate against.
 *
 * Re-exported rather than restated: the implementation lives in `stack-id.ts` with
 * the documentation that says why the canonical 8-4-4-4-12 form is the contract and
 * why the three permissive UUID shapes are refused.
 */
export { STACK_ID_PATTERN, isStackId, stackIdProblem } from "#stack-id";

/**
 * The one refusal for a database that predates the `stacks.active` migration, and the
 * matcher that recognises the driver error it replaces. Re-exported rather than restated,
 * for the reason in `stack-migration.ts`: `@repo/wiki` and `@repo/kg` both answer this
 * gap, may not import each other, and must not word it twice.
 */
export {
  STACKS_ACTIVE_MIGRATION,
  MissingStackColumnError,
  missingActiveColumnCause,
  missingActiveColumnRefusal,
} from "#stack-migration";

/**
 * The two provider seams. Interfaces only — the implementation is `@repo/api`'s, and
 * the receiving dimension takes it by injection; see `providers.ts`.
 *
 * Type-only, so the relative specifier is never resolved at runtime — see the header
 * section on specifier shape, which is also why no `#providers` interior name exists.
 */
export type { AdvisoryLock, AdvisoryLockProvider, ProjectConfigProvider } from "./providers.js";

/**
 * The threat axis both linters classify on, declared in `lint-threat.ts` with the reasoning that
 * says why the class is STORED beside the severity, why the default for `error` is the yellow one
 * rather than the blocking one, and why the three values are the AKS oracle's rather than a fourth
 * vocabulary beside it.
 *
 * Both halves are published through the interior `#lint-threat` name, for the reason in the header
 * section on specifier shape: `threatOf` is a VALUE, so a relative `./lint-threat.js` would ask
 * Node for a file that does not exist, and `lint-threat.ts` publishes no subpath of its own. The
 * value is here rather than only behind that path because it is the ONE place the default threat is
 * filled: a consumer that had to reach into this package's internals for it would be writing its
 * own route to the same declaration, which is how a second copy of a table starts. The table it
 * consults stays inside that module, so the only way to read a threat is the constructor that
 * fills it — a second published door would be a second way to skip the default.
 */
export type { Severity, Threat, ThreatBearing } from "#lint-threat";
export { threatOf } from "#lint-threat";

/**
 * The verdict a lint run returns beside its findings, declared in `lint-verdict.ts` with the
 * reasoning that says why the decision vocabulary is the AKS oracle's, why a blocked verdict's
 * causes are a non-empty TUPLE so a refusal with no reason cannot be constructed at all, and why
 * `dismiss` is declared and produced by nothing until the review store exists.
 *
 * Parameterised over `ThreatBearing`, so this package still names no dimension's finding type — the
 * reason `health-report.ts` gives for declaring no `verdict` of its own stays true.
 *
 * Both halves are published through the interior `#lint-verdict` name for the reason in the header
 * section on specifier shape: `lintVerdict` is a VALUE, so a relative `./lint-verdict.js` would ask
 * Node for a file that does not exist, and `lint-verdict.ts` publishes no subpath of its own. The
 * value is here rather than only behind that path because it is the ONE producer of a verdict: a
 * consumer that had to reach into this package's internals for it would be writing a second route
 * to the same decision, and a second route is how two spellings of one decision start.
 *
 * `isHoldable` travels beside it because it qualifies the same verdict: a door that can record a
 * block has to tell a refusal it can answer from one it cannot, and that question is asked about the
 * very `causes` this verdict carries.
 */
export type { LintDecision, LintVerdict } from "#lint-verdict";
export { isHoldable, lintVerdict } from "#lint-verdict";

/**
 * The dimensions seam. Declared in `dimensions-port.ts` with the reasoning that says
 * why the join is injected rather than imported, and why its absence is an error
 * instead of an empty dimension set.
 */
export type { DimensionsPort, DimensionsRequest } from "#dimensions-port";
export { MissingDimensionsPortError, requireDimensionsPort } from "#dimensions-port";

/**
 * The one contradiction-key derivation, declared in `contradiction-key.ts` with the reasoning that
 * says why the key is order-free, why the comparison is by code unit rather than by the host's
 * collation, and why evidence gets a second derivation instead of being folded into the key.
 *
 * Published through the interior `#contradiction-key` name for the reason in the header section on
 * specifier shape: all six names are VALUES, so a relative `./contradiction-key.js` would ask Node
 * for a file that does not exist, and this package publishes raw TypeScript. The manifest carries
 * a `./contradiction-key` subpath as well, so a consumer may also write
 * `@repo/foundation/contradiction-key`; this entry stays the single door precisely because it must
 * not matter which one a caller reaches — it is the same module either way, and a re-export here
 * adds no second hash.
 *
 * The derivation is here rather than in the wiki linter because the KG-side conflict registry must
 * mint the same key and may not import a wiki module, while a copy would be a second hash that
 * disagrees silently the first time either side is edited.
 */
export {
  CONTRADICTION_KEY_HEX_LENGTH,
  CONTRADICTION_KEY_PREFIX,
  EVIDENCE_FINGERPRINT_HEX_LENGTH,
  EVIDENCE_FINGERPRINT_PREFIX,
  contradictionKeyOfIdentities,
  evidenceFingerprintOfIdentities,
} from "#contradiction-key";
