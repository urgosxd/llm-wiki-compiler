/**
 * @file packages/api/src/host/compile-jobs/compile-job-kg-lint.ts
 * @description The KG dimension's contribution to a compile job's lint snapshot (S4/S5).
 *
 * `lintKg` answers the KG findings in the graph finding shape; this module maps them onto the
 * wiki `LintResult` shape through the same projection the KG dimension port uses (`class:subject`
 * as `file`, declared `threat` passed through and never defaulted), then builds the capped lint
 * snapshot with the shared compile-job reducers. Merging keeps one page and one state per
 * dimension, so `findings.length + omittedCount === findingCount` stays structural for both.
 */
import { lintVerdict, type LintDecision, type Threat } from "@repo/foundation";
import type { LintResult } from "../../../../wiki/src/linter/types.js";
import type { ReportedFinding } from "../../../../wiki/src/services/ingest/jobs/corpus-report.js";
import {
  compileDimensionLintOf,
  compileJobLintOf,
} from "../../../../wiki/src/services/compile-jobs/lint.js";
import type { CompileJobLint } from "../../../../wiki/src/services/compile-jobs/types.js";

/** One mapped KG payload: the findings in wiki shape and the lint snapshot they produce. */
export interface KgLintMapping {
  readonly findings: readonly ReportedFinding[];
  readonly lint: CompileJobLint;
}

/** True when `value` is a non-null, non-array object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** True when `value` is one of the three severities a wiki finding carries. */
function isSeverity(value: unknown): value is LintResult["severity"] {
  return value === "error" || value === "warning" || value === "info";
}

/** True when `value` is one of the three declared threat tiers. */
function isThreat(value: unknown): value is Threat {
  return value === "HIGH" || value === "MEDIUM" || value === "LOW";
}

/** Map one raw KG finding onto the wiki shape, or `undefined` for a malformed entry. */
function findingOf(value: unknown): ReportedFinding | undefined {
  if (!isRecord(value)) return undefined;
  const rule = value["rule"];
  const severity = value["severity"];
  const message = value["message"];
  if (typeof rule !== "string" || !isSeverity(severity) || typeof message !== "string") {
    return undefined;
  }
  const klass = typeof value["class"] === "string" ? value["class"] : "";
  const subject = typeof value["subject"] === "string" ? value["subject"] : "";
  const threat = value["threat"];
  return {
    rule,
    severity,
    file: `${klass}:${subject}`,
    message,
    ...(isThreat(threat) ? { threat } : {}),
  };
}

/**
 * Map the raw `findings` array of a `lint_kg` payload onto findings and its lint snapshot.
 *
 * @param raw - The payload's `findings` field; anything but an array maps to an empty list.
 * @returns The mapped findings and the capped KG lint snapshot.
 */
export function mapKgLintPayload(raw: unknown): KgLintMapping {
  const list = Array.isArray(raw) ? raw : [];
  const findings = list.flatMap((entry) => {
    const finding = findingOf(entry);
    return finding === undefined ? [] : [finding];
  });
  const verdict = lintVerdict(findings).decision;
  const lint = compileJobLintOf({
    verdict,
    byDimension: { kg: compileDimensionLintOf(findings, verdict === "review") },
    findingsByDimension: new Map([["kg", findings]]),
  });
  return { findings, lint };
}

/** Combine two decisions, keeping the gravest one. */
function mergedVerdict(left: LintDecision, right: LintDecision): LintDecision {
  if (left === "dismiss" || right === "dismiss") return "dismiss";
  return left === "review" || right === "review" ? "review" : "proceed";
}

/**
 * Merge one step's lint contribution into the job's accumulated lint snapshot.
 *
 * The compile dialog contributes one dimension per step (`lintKg` → `kg`, `lintCorpus` → `wiki`),
 * so a later contribution adds its dimension beside the existing ones and the verdict keeps the
 * gravest decision either observed.
 *
 * @param current - The lint snapshot already committed on the job.
 * @param next - The contribution the step just settled with.
 * @returns The merged snapshot.
 */
export function mergeCompileJobLint(current: CompileJobLint, next: CompileJobLint): CompileJobLint {
  return {
    verdict: mergedVerdict(current.verdict, next.verdict),
    byDimension: { ...current.byDimension, ...next.byDimension },
    findingsByDimension: { ...current.findingsByDimension, ...next.findingsByDimension },
  };
}
