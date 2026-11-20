/**
 * Type definitions for the wiki linter.
 * Defines the shape of lint results, summaries, and rule functions
 * used across all lint rules and the orchestrator.
 */

export interface LintResult {
  rule: string;
  severity: "error" | "warning" | "info";
  file: string;
  message: string;
  line?: number;
  /**
   * Declared entity type a finding belongs to, set only by profile-aware
   * checks over non-default entity pages. Default-profile findings omit it,
   * so the field is absent (not `undefined`) on the default lint output and
   * the frozen parity golden stays byte-identical.
   */
  entityType?: string;
}

export interface LintSummary {
  errors: number;
  warnings: number;
  info: number;
  results: LintResult[];
  /**
   * The health axes this run could and could not measure, each carrying the
   * population it was measured against or the reason it was not.
   *
   * OPTIONAL on the TYPE only, so consumers that build a summary by hand keep
   * compiling unchanged: `lint` always populates it, and the frozen parity goldens
   * record it, so a run that stopped reporting it would redden rather than pass.
   */
  readonly health?: import("./health.js").HealthReportV1;
}

export type LintRule = (root: string) => Promise<LintResult[]>;

/**
 * Schema-aware lint rule signature. Some rules need the resolved schema
 * (e.g., per-kind cross-link minimums) and would require redundant disk
 * reads to load it themselves on every call.
 */
export type SchemaAwareLintRule = (
  root: string,
  schema: import("../schema/index.js").SchemaConfig,
) => Promise<LintResult[]>;
