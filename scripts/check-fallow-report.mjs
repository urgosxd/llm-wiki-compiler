/**
 * Apply `fallow audit --gate new-only`'s failure decision to its JSON report.
 *
 * Fallow's own exit code is not enough: the audit document separates findings it
 * attributes to the changeset (`*_introduced`) from pre-existing debt
 * (`*_inherited`), and only the introduced figures may block. Reading the old
 * combined report's raw totals made the local gate fail on a clean tree, because
 * fallow counts clone groups it does not itself treat as above threshold.
 *
 * The document is read from stdin so the local command and CI enforce the same
 * findings, and anything that cannot prove new-only attribution fails closed
 * (exit 2) rather than passing unverifiably.
 *
 * The report is also the only place the tool states HOW MUCH it compared, so this
 * boundary owns the vacuity rule for every gate that pipes through it: a document
 * with `changed_files_count: 0` proved nothing, and a pass over zero compared files
 * is not a pass. That case exits 2 with a message naming the base the run used,
 * because the alternative — `verdict: pass`, every counter 0 — reads exactly like a
 * clean changeset. Which base each gate compares against is decided by the caller
 * (`FALLOW_BASE`, documented in `scripts/fallow-ci.sh` and `scripts/fallow-kg.sh`).
 */
import { readFileSync } from "node:fs";

/** The only attribution gate this script can verify a verdict against. */
const GATE = "new-only";
/** Verdicts `fallow audit` emits; anything else means the document is not one. */
const VERDICTS = new Set(["pass", "warn", "fail"]);

/** Reject malformed counters rather than accepting an unverifiable report. */
function count(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid Fallow ${name}`);
  return value;
}

/** Abort the run when a precondition of a verifiable report does not hold. */
function require_(condition, message) {
  if (!condition) throw new Error(message);
}

/** Read one side of the three attribution counters: introduced or inherited. */
function sideCounters(block, side) {
  return {
    deadCode: count(block[`dead_code_${side}`], `${side} dead-code count`),
    complexity: count(block[`complexity_${side}`], `${side} complexity count`),
    duplication: count(block[`duplication_${side}`], `${side} duplication count`),
  };
}

/**
 * The one statement a report over zero compared files must produce.
 * @param baseRef - The base the run attributed against, quoted from the document.
 * @returns The loud failure text, naming the base and refusing the green.
 */
function vacuityMessage(baseRef) {
  return `Fallow gate FAILED: the audit compared 0 files against base "${baseRef}", so it measured nothing; `
    + "a green over zero compared files is not a pass. Set FALLOW_BASE to the commit this changeset must be "
    + "measured against — a SHA or ref that is NOT HEAD, e.g. `FALLOW_BASE=<the base branch tip>` in the same "
    + "command — and re-run; unset, it resolves to the merge-base with main, which is the vacuous shape named here.";
}

/** Reject a document that cannot prove which findings the changeset introduced. */
function readAttribution(report) {
  const block = report.attribution;
  require_(report.command === "audit", 'expected a "fallow audit" report');
  require_(VERDICTS.has(report.verdict), `Invalid Fallow verdict: ${report.verdict}`);
  require_(Boolean(report.base_ref), "missing base ref; cannot attribute findings");
  require_(block?.gate === GATE, `expected the "${GATE}" gate, found ${block?.gate}`);
  return {
    introduced: sideCounters(block, "introduced"),
    inherited: sideCounters(block, "inherited"),
  };
}

try {
  const report = JSON.parse(readFileSync(0, "utf8"));
  const { introduced, inherited } = readAttribution(report);
  const compared = count(report.changed_files_count, "changed_files_count");
  if (compared === 0) {
    console.error(vacuityMessage(report.base_ref));
    process.exitCode = 2;
  } else {
    const introducedTotal = introduced.deadCode + introduced.complexity + introduced.duplication;
    console.log(`Fallow CI: ${introduced.deadCode} dead-code, ${introduced.complexity} complexity, `
      + `${introduced.duplication} duplication introduced since ${report.base_ref} `
      + `(verdict ${report.verdict}; ${inherited.deadCode} dead-code, ${inherited.complexity} complexity, `
      + `${inherited.duplication} duplication inherited, not counted)`);
    const failed = introducedTotal > 0 || report.verdict === "fail";
    if (failed) console.error("Run ./node_modules/.bin/fallow --root . audit --gate new-only for finding locations; these findings also block public CI.");
    process.exitCode = failed ? 1 : 0;
  }
} catch (error) {
  console.error(`Cannot verify Fallow report: ${error.message}`);
  process.exitCode = 2;
}
