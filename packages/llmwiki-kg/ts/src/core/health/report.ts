/**
 * @file packages/llmwiki-kg/ts/src/core/health/report.ts
 * @description The graph health report: every axis, in one fixed order, over one Stack.
 *
 * ## Why the axis list lives here and not in each caller
 *
 * A report whose axis order depends on the caller is a report two clients cannot compare,
 * and a caller that assembles its own list can silently omit an axis — which is the same
 * defect as an axis that never reports. So the order is declared once, in one statement of
 * intent, and both the mutation pin (S10) and the HTTP route run exactly this function.
 *
 * The order is the order the axes are argued in: attribution first (the structural zero, then
 * the coverage ratio it works around), then the refusal, then endpoint integrity, then the two
 * class-composition records. It is fixed by this module, never by the order rows arrived in.
 *
 * Read-only, deterministic, no model call (S2): the axes issue `select` statements and this
 * module issues none of its own.
 */
import type { HealthAxisRecord } from "@repo/foundation/health-report";

import type { Database } from "../../db.js";
import { measureAttribution } from "./attribution.js";
import { measureClassComposition } from "./class-composition.js";
import { measureEndpointIntegrity } from "./endpoint-integrity.js";
import { measureStaleness } from "./staleness.js";

/**
 * Every axis of the graph health report, over one Stack, in the report's fixed order.
 *
 * Run sequentially rather than concurrently: the axes share one request transaction, and a
 * report is easier to reason about when each measurement finished before the next began than
 * when four statements were interleaved on one connection.
 *
 * @param tx - Transaction or handle carrying the reads. Nothing is written through it.
 * @param stackId - The Stack every axis measures. An unknown id measures empty populations
 *   and one refusal, which is a real answer about a Stack with no graph rather than an error.
 * @returns Six records: `A1a`, `A1b`, `A2`, `A3`, `A4/entities`, `A4/relationships`.
 */
export async function graphHealthAxes(
  tx: Database,
  stackId: string,
): Promise<readonly HealthAxisRecord[]> {
  const attribution = await measureAttribution(tx, stackId);
  const staleness = measureStaleness(tx, stackId);
  const endpoints = await measureEndpointIntegrity(tx, stackId);
  const composition = await measureClassComposition(tx, stackId);
  return [...attribution, staleness, endpoints, ...composition];
}
