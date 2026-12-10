/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/replay-writer.ts
 * @description The criterion every earlier measurement could not reach: rebuild the graph from the
 * LOG ALONE into an empty schema and diff it against the live tables, column by column.
 *
 * ## Why this is a different measurement from the shadow diff
 *
 * The shadow diff compares the fold against the tables **where the command paths wrote both**, in
 * `pg_temp`, inside the transaction that wrote them. It therefore tests AGREEMENT on the facts both
 * sides happened to state, and it is structurally blind to a column nobody stated: the column simply
 * reads NULL on both sides, or is excluded from the surface (L28 item 4's finding, twice).
 *
 * This one folds the committed log into a schema that starts EMPTY and compares it with the live
 * tables. Nothing is inherited from the tables, so a fact the log cannot state shows up as a
 * remaining count instead of as an agreement, and the diff says WHICH COLUMN is short. On this tree,
 * before the birth-only model column was minted, the number it reported was `extracted_by_model` — the
 * evidence that the log was insufficient rather than merely unverified.
 *
 * ## Why the scratch schema, and why the writer cannot touch a live row
 *
 * `pg_temp` is not an option here: the point is to build a projection the tables did not help build,
 * and the diff must run against the LIVE tables from a relation that is not them. So the writer
 * creates a schema named `kg_replay_` plus twelve generated hex characters, materializes into it
 * through {@link projectionTarget} — whose only accepted names are `pg_temp` and that pattern — and
 * drops it in a `finally`. There is no branch that can write `public`: the insert targets come from
 * {@link ComparedSurface.table} resolved under the target, and every other statement this module runs
 * is a `select`.
 *
 * ## Why per column and not per surface
 *
 * A surface-level count answers "is the log sufficient" with one number and hides which column is the
 * hole. The report prints, for each surface, how many rows the log is missing, how many the tables
 * hold that the log never stated, and then ONE COUNT PER COMPARED COLUMN — so a column that reaches
 * zero because it stopped being counted is visible as a column that disappeared from the report
 * ({@link COMPARED_SURFACES} is the only source of that list).
 */
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

import type { DatabaseHandle } from "@repo/foundation";
import type { StoredEvent } from "@repo/foundation/graph-events";

import { createDatabase } from "../../db.js";
import { withClient } from "../../testing/per-run-database.js";
import { bindCallerStack } from "../stack_resolver.js";
import { COMPARED_SURFACES, columnNames } from "./compared-columns.js";
import type { ComparedSurface, SurfaceName } from "./compared-columns.js";
import { assertEndpointsDeclared, readStackLog } from "./declared-ids.js";
import { kgGraphProjector } from "./projector.js";
import {
  createProjectionTables,
  dropProjectionTables,
  materializeProjection,
  projectionTarget,
} from "./projection-materialization.js";
import type { ProjectionTarget } from "./projection-materialization.js";
import { liveRelation } from "./shadow-surfaces.js";
import { initialKgState } from "./state.js";
import type { KgGraphState, ProjectionStep } from "./state.js";
import type { KgEventPayload } from "./vocabulary.js";

/** How many differing rows a non-zero surface quotes. The counts are exact; this bounds the sample. */
const SAMPLE_ROWS = 5;

/** The identity step: the measurement compares the fold as it is. */
function unchanged(state: KgGraphState): KgGraphState {
  return state;
}

/**
 * The projection step that corrupts ONE column of one record, for the non-vacuity pin.
 *
 * Named here rather than in the suite for the reason `oneTamperedSubject` gives: a suite
 * re-implementing it would be free to inject a difference the comparator cannot see, and the whole
 * point of the pin is that the report NAMES the column the corruption moved.
 *
 * @param state - The folded projection.
 * @returns The same projection with one node's model replaced.
 */
export function oneForgedModel(state: KgGraphState): KgGraphState {
  const node = [...state.nodes.values()][0];
  if (node === undefined) return state;
  const nodes = new Map(state.nodes);
  nodes.set(node.identityKey, { ...node, extractedByModel: "forged-model" });
  return { ...state, nodes };
}

/**
 * A sentinel no key component can hold, used only to make a NULL-able key component HASHABLE.
 *
 * `polarity` and `modality` are the two key components that may be NULL, and PostgreSQL refuses a
 * `FULL JOIN` whose condition is not merge- or hash-joinable, which `is not distinct from` is not. The
 * two columns are CHECK-constrained to closed sets (`positive`/`negative` and the four modalities), so
 * `∅` can never be a stored value and nothing real is collapsed by it. Only the JOIN uses it: the
 * compared values stay the NULLs they are, which is what keeps a `null` against a value a difference.
 */
const NULL_KEY = "∅";

/** The key components that may be NULL on either side (see {@link NULL_KEY}). */
const NULLABLE_KEY: ReadonlySet<string> = new Set(["polarity", "modality"]);

/**
 * One key component's match, in a form a `FULL JOIN` accepts.
 *
 * @param name - The column.
 * @returns The join predicate for that component.
 */
function keyMatch(name: string): string {
  return NULLABLE_KEY.has(name)
    ? `coalesce(s.${name}, '${NULL_KEY}') = coalesce(l.${name}, '${NULL_KEY}')`
    : `s.${name} = l.${name}`;
}

/** The first key column of a surface, which is the one that decides a row exists on a side. */
function firstKeyOf(surface: ComparedSurface): string {
  const [first] = surface.key;
  if (first === undefined) throw new Error(`the ${surface.name} surface states no key`);
  return first;
}

/** One compared column and how many joined rows disagree about it. */
export interface ColumnCount {
  readonly column: string;
  readonly differs: number;
}

/** One surface: the two key directions, every column's count, and a readable sample. */
export interface SurfaceCounts {
  readonly surface: SurfaceName;
  /** Rows the log states and the live tables do not hold. */
  readonly logNotInTable: number;
  /** Rows the live tables hold and the log never states. */
  readonly tableNotInLog: number;
  readonly columns: readonly ColumnCount[];
  /** The first {@link SAMPLE_ROWS} differing rows, one `column=value` line each. */
  readonly sample: readonly string[];
}

/** The whole measurement: what was replayed, and what every compared cell of it found. */
export interface ReplayReport {
  /** How many Stacks were replayed, one schema each. */
  readonly stacks: number;
  /** How many events were folded. */
  readonly events: number;
  /** How many nodes and edges the fold produced, summed over the Stacks. */
  readonly nodes: number;
  readonly edges: number;
  readonly surfaces: readonly SurfaceCounts[];
  /** Every count above, added: zero is the criterion, and any non-zero names its column. */
  readonly total: number;
}

/**
 * The per-column counts of one surface, as ONE statement over a full join of the two relations.
 *
 * Column counts are restricted to rows BOTH sides hold, so a missing row is reported once — in the
 * two directions — instead of once per column it lacks. `is distinct from` is the comparison and not
 * `<>`: a NULL on one side and a value on the other is exactly the defect this looks for, and `=`
 * would answer "unknown" for it.
 *
 * @param tx - The caller's transaction.
 * @param schema - The scratch schema the projection was materialized into.
 * @param live - The live relation for this surface, already scoped to its Stack.
 * @param surface - The surface being compared.
 * @returns The two directions and one count per compared column.
 */
async function countSurface(
  tx: DatabaseHandle,
  schema: string,
  live: SQL,
  surface: ComparedSurface,
): Promise<SurfaceCounts> {
  const first = firstKeyOf(surface);
  const matched = `s.${first} is not null and l.${first} is not null`;
  const perColumn = columnNames(surface)
    .map((name) => `count(*) filter (where ${matched} and s.${name} is distinct from l.${name})::int as "${name}"`)
    .join(",\n      ");
  const join = surface.key.map(keyMatch).join(" and ");
  const rows = await tx.execute(sql`
    select
      count(*) filter (where l.${sql.raw(first)} is null)::int as "logNotInTable",
      count(*) filter (where s.${sql.raw(first)} is null)::int as "tableNotInLog",
      ${sql.raw(perColumn)}
    from ${sql.raw(`${schema}.${surface.table}`)} s
    full join (${live}) l on ${sql.raw(join)}`);
  const row = rows[0] ?? {};
  return {
    surface: surface.name,
    logNotInTable: Number(row["logNotInTable"] ?? 0),
    tableNotInLog: Number(row["tableNotInLog"] ?? 0),
    columns: columnNames(surface).map((column) => ({
      column,
      differs: Number(row[column] ?? 0),
    })),
    sample: [],
  };
}

/**
 * One row of the comparison, as a readable line, for a surface whose counts are not zero.
 *
 * @param row - The joined row.
 * @returns `identity_key="x", …, confidence=0.8` with the side that differs marked.
 */
function describeRow(row: Record<string, unknown>): string {
  return Object.entries(row)
    .filter(([column]) => column !== "side")
    .map(([column, value]) => `${column}=${JSON.stringify(value)}`)
    .join(", ");
}

/**
 * The first differing rows of one surface, for a report that must say WHICH rows and not only how many.
 *
 * @param tx - The caller's transaction.
 * @param schema - The scratch schema.
 * @param live - The live relation.
 * @param surface - The surface.
 * @returns Up to {@link SAMPLE_ROWS} lines.
 */
async function sampleSurface(
  tx: DatabaseHandle,
  schema: string,
  live: SQL,
  surface: ComparedSurface,
): Promise<readonly string[]> {
  const first = firstKeyOf(surface);
  const join = surface.key.map(keyMatch).join(" and ");
  const differs = columnNames(surface)
    .map((name) => `s.${name} is distinct from l.${name}`)
    .join(" or ");
  const columns = [...surface.key, ...columnNames(surface)];
  const pick = columns.map((name) => `coalesce(s.${name}, l.${name}) as "${name}"`).join(", ");
  const rows = await tx.execute(sql`
    select ${sql.raw(pick)}
    from ${sql.raw(`${schema}.${surface.table}`)} s
    full join (${live}) l on ${sql.raw(join)}
    where s.${sql.raw(first)} is null or l.${sql.raw(first)} is null or ${sql.raw(differs)}
    limit ${SAMPLE_ROWS}`);
  return rows.map(describeRow);
}

/** `true` when a surface's counts are all zero, which is what the criterion asks of it. */
function agreed(counts: SurfaceCounts): boolean {
  return (
    counts.logNotInTable === 0 &&
    counts.tableNotInLog === 0 &&
    counts.columns.every((column) => column.differs === 0)
  );
}

/** One Stack's replay: a scratch schema, the fold of its log, and the comparison. */
interface StackReplay {
  readonly events: number;
  readonly nodes: number;
  readonly edges: number;
  readonly surfaces: readonly SurfaceCounts[];
}

/**
 * Which of a Stack's committed events the replay folds.
 *
 * A SUBSET is what prices the refusal: a log that begins after a subject's declaration still folds the
 * edge that names it, and the edge's endpoint ids have nothing to resolve to. The default folds all of
 * them, which is the criterion's own population.
 */
export type EventSubset = (event: StoredEvent<KgEventPayload>) => boolean;

/**
 * A fresh schema name this package generates, so no caller can aim the writer at a live schema.
 *
 * @returns `kg_replay_` plus twelve hex characters, which is the only shape
 *   {@link projectionTarget} accepts besides `pg_temp`.
 */
function scratchSchemaName(): string {
  return `kg_replay_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

/**
 * Replay one Stack's committed log into an empty schema and diff it against the live tables.
 *
 * One transaction, one schema, one snapshot: the log, the scratch projection and the live rows are
 * read under the same visibility, which is what stops a committed ingest from being counted as a
 * difference between two moments. The schema is dropped in a `finally`, so a throwing measurement
 * leaves nothing behind.
 *
 * @param url - This process's suite database.
 * @param stackId - The Stack whose log is replayed.
 * @param project - A step applied to the fold; the measurement's own use is `unchanged`, and a test
 *   passes a tampered fold to prove the comparison can fail.
 * @param only - Which of the Stack's committed events to fold; the whole log by default.
 * @returns What the fold produced and what every compared cell of it found.
 * @throws {Error} Naming the endpoint a deficient subset cannot state (S26b).
 */
async function replayStack(
  url: string,
  stackId: string,
  project: ProjectionStep,
  only: EventSubset = () => true,
): Promise<StackReplay> {
  return withClient(url, (client) =>
    createDatabase(client).transaction(async (tx) => {
      await bindCallerStack(tx, stackId, null);
      const schema = scratchSchemaName();
      const target: ProjectionTarget = projectionTarget(schema);
      await tx.execute(sql.raw(`create schema ${schema}`));
      await createProjectionTables(tx, target);
      const log = await readStackLog(tx, stackId);
      const events = log.filter(only);
      const state = project(
        events.reduce((folded, event) => kgGraphProjector.apply(folded, event), initialKgState()),
      );
      // An edge whose endpoint the folded log never declared cannot state `from_entity_id` /
      // `to_entity_id`, so the replay REFUSES it by name before materializing anything (S26b). A
      // complete log passes here, which is what makes the refusal a property of the SUBSET.
      assertEndpointsDeclared(state);
      await materializeProjection(tx, state, target);
      const surfaces: SurfaceCounts[] = [];
      for (const surface of COMPARED_SURFACES) {
        const counts = await countSurface(tx, schema, liveRelation(surface, stackId), surface);
        const sample = agreed(counts)
          ? []
          : await sampleSurface(tx, schema, liveRelation(surface, stackId), surface);
        surfaces.push({ ...counts, sample });
      }
      // Dropped on the SUCCESS path, before the transaction commits. There is deliberately no
      // `finally`: a measurement that throws aborts the transaction, and a schema created inside an
      // aborted transaction was never created — so the two shapes together leave nothing behind, and
      // a stuck cleanup cannot replace the real error with a "transaction is aborted".
      await dropProjectionTables(tx, target);
      await tx.execute(sql.raw(`drop schema if exists ${schema} cascade`));
      return { events: events.length, nodes: state.nodes.size, edges: state.edges.size, surfaces };
    }),
  );
}

/**
 * One surface, summed over the Stacks a replay measured.
 *
 * @param surface - The surface to total.
 * @param stacks - What each Stack's replay found.
 * @returns The surface's counts, added across the Stacks.
 */
function surfaceTotal(
  surface: ComparedSurface,
  stacks: readonly StackReplay[],
): SurfaceCounts {
  const parts = stacks.map((stack) => stack.surfaces.find((one) => one.surface === surface.name));
  return {
    surface: surface.name,
    logNotInTable: parts.reduce((sum, part) => sum + (part?.logNotInTable ?? 0), 0),
    tableNotInLog: parts.reduce((sum, part) => sum + (part?.tableNotInLog ?? 0), 0),
    columns: columnNames(surface).map((column) => ({
      column,
      differs: parts.reduce(
        (sum, part) => sum + (part?.columns.find((one) => one.column === column)?.differs ?? 0),
        0,
      ),
    })),
    sample: parts.flatMap((part) => part?.sample ?? []),
  };
}

/**
 * The report one or more replays add up to, so a subset and a whole log are read the same way.
 *
 * @param stacks - What each Stack's replay found.
 * @returns The report the criterion is read off; `total` is zero when the log is sufficient.
 */
function reportOf(stacks: readonly StackReplay[]): ReplayReport {
  const sum = (value: number, next: number): number => value + next;
  const surfaces = COMPARED_SURFACES.map((surface) => surfaceTotal(surface, stacks));
  const directions = surfaces.reduce(
    (accumulated, surface) => accumulated + surface.logNotInTable + surface.tableNotInLog,
    0,
  );
  const cells = surfaces.reduce(
    (accumulated, surface) =>
      accumulated + surface.columns.map((column) => column.differs).reduce(sum, 0),
    0,
  );
  return {
    stacks: stacks.length,
    events: stacks.map((stack) => stack.events).reduce(sum, 0),
    nodes: stacks.map((stack) => stack.nodes).reduce(sum, 0),
    edges: stacks.map((stack) => stack.edges).reduce(sum, 0),
    surfaces,
    total: directions + cells,
  };
}

/**
 * Replay the given Stacks and report every compared cell, summed over them.
 *
 * @param url - This process's suite database.
 * @param stackIds - The Stacks to replay, each in its own empty schema.
 * @returns The report the criterion is read off; `total` is zero when the log is sufficient.
 */
export async function replayAgainstLive(
  url: string,
  stackIds: readonly string[],
  project: ProjectionStep = unchanged,
  only: EventSubset = () => true,
): Promise<ReplayReport> {
  const stacks: StackReplay[] = [];
  for (const stackId of stackIds) stacks.push(await replayStack(url, stackId, project, only));
  return reportOf(stacks);
}

/**
 * Replay a SUBSET of one Stack's log and measure it against the live tables.
 *
 * The subset is the instrument S26b needs: it makes a log that begins after a declaration reachable,
 * so the refusal a deficient log provokes is OBSERVED rather than argued. A subset whose edges name
 * endpoints it never declared throws, naming the endpoint, before anything is materialized.
 *
 * @param url - This process's suite database.
 * @param stackId - The Stack whose log is replayed.
 * @param only - Which of its committed events to fold.
 * @returns The report, when the subset is sufficient.
 * @throws {Error} Naming the endpoint the subset cannot state, when it cannot.
 */
export async function replaySubset(
  url: string,
  stackId: string,
  only: EventSubset,
): Promise<ReplayReport> {
  return reportOf([await replayStack(url, stackId, unchanged, only)]);
}

/**
 * The report as the evidence it is: a header, then one line per surface with a count per column.
 *
 * @param report - What {@link replayAgainstLive} observed.
 * @returns A readable, multi-line report.
 */
export function describeReplay(report: ReplayReport): string {
  const header = `replay: stacks=${report.stacks} events=${report.events} nodes=${report.nodes} edges=${report.edges}`;
  const surfaces = report.surfaces.map((surface) => {
    const key = `log-not-in-table=${surface.logNotInTable} table-not-in-log=${surface.tableNotInLog}`;
    const columns = surface.columns.map((column) => `  ${column.column}: ${column.differs}`).join("\n");
    const sample = surface.sample.length === 0 ? "" : `\n  ${surface.sample.join("\n  ")}`;
    return `${surface.surface}: ${key}\n${columns}${sample}`;
  });
  return [header, ...surfaces, `replay: total=${report.total}`].join("\n");
}
