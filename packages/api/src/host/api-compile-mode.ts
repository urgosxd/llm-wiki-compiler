/**
 * @file packages/api/src/host/api-compile-mode.ts
 * @description The `mode` query parameter of `POST /api/compile`: read it the way this mount
 * reads `?stackId=`, validate it against the wiki compile modes, and leave an absent value
 * absent so the compiler resolves its own `changed` default.
 *
 * ## Why this lives in its own module
 *
 * `packages/api/src/host/api.ts` sits near the 400-code-line house limit, so a new concern
 * earns its own file rather than more lines there — the same reason `api-retraction.ts`,
 * `api-resolutions.ts` and `api-ontology-contract.ts` exist beside it. This module owns ONE
 * question: what compile mode did this request select?
 *
 * ## Query string only, and the LAST occurrence wins
 *
 * `POST /api/compile` carries no body (`docs/ingest-api-contract.md` §5.2), so `mode`
 * travels as `?mode=` beside `?stackId=`. A repeated parameter takes its last occurrence,
 * matching the mount's other query reader (`api-ontology-contract.ts`) and the measured
 * FastAPI behaviour; `URLSearchParams.get` would take the FIRST, so this reads `getAll` and
 * takes the tail.
 *
 * ## Absent stays absent
 *
 * An absent parameter settles `{}` — no `mode` key — rather than an explicit `changed`. That
 * keeps the options object byte-identical to the pre-mode shape (`{}`, or `{ env }` with a
 * named Stack) and lets the compiler's own default (`DEFAULT_COMPILE_MODE`, T2) be the one
 * place that resolves absence. The resolved mode still comes back on every `CompileResult`
 * as the additive `mode` key the route already spreads.
 *
 * ## Invalid input answers `400 invalid_request`, never 422
 *
 * Every refusal this mount writes uses `writeJsonError`'s `{ error: { code, message } }`
 * envelope, and this operation has no 422. The message is the wiki's own, naming the two
 * modes in `COMPILE_MODES` order; KG's route wording is not reused because the wiki owns its
 * enum order and its own action verb.
 *
 * ## Nothing is accepted and ignored, and nothing runs before validation
 *
 * The settlement happens while the request is read, BEFORE any Stack lookup, lock or
 * compile: an invalid value therefore answers 400 deterministically even when the request
 * also names no Stack (which would otherwise answer 409), and leaves the project untouched.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { writeJsonError } from "@repo/wiki/viewer-respond";
import { COMPILE_MODES } from "@repo/wiki/utils-types";
import type { CompileMode } from "@repo/wiki/utils-types";

/** The query parameter's spelling, shared by the reader and the refusal it may write. */
const COMPILE_MODE_QUERY = "mode";

/** The refusal a `mode` query value outside {@link COMPILE_MODES} earns on this route. */
const COMPILE_MODE_REFUSAL =
  `\`mode\` must be one of ${COMPILE_MODES.join(", ")}; any other value names no compile ` +
  "mode, so nothing was compiled.";

/** True when a raw query value names one of the wiki compile modes. */
function isCompileMode(value: string): value is CompileMode {
  return (COMPILE_MODES as readonly string[]).includes(value);
}

/**
 * The raw value a request carries for `mode`, or `undefined` when it names none.
 *
 * @param req - Incoming request, for its query string.
 * @returns The LAST occurrence as written (an empty string when present but blank), or
 *   `undefined` when the parameter is absent.
 */
function rawCompileMode(req: IncomingMessage): string | undefined {
  const values = new URL(req.url ?? "/", "http://localhost").searchParams.getAll(COMPILE_MODE_QUERY);
  return values.at(-1);
}

/**
 * The compile mode one request settled: an explicit valid `mode`, or no `mode` key at all
 * when the parameter was absent.
 */
interface SettledCompileMode {
  /** The explicit mode to forward; absent when the request named none. */
  readonly mode?: CompileMode;
}

/**
 * Settle the compile mode for one request, answering `400 invalid_request` when invalid.
 *
 * @param req - Incoming request, for its query string.
 * @param res - Response the validation refusal is written to.
 * @returns The settled mode to forward (an empty object when the request named none), or
 *   `undefined` when a response was already sent (in which case the caller must stop: nothing
 *   may be compiled for a request this refused).
 */
export function settleCompileMode(
  req: IncomingMessage,
  res: ServerResponse,
): SettledCompileMode | undefined {
  const raw = rawCompileMode(req);
  if (raw === undefined) return {};
  if (isCompileMode(raw)) return { mode: raw };
  writeJsonError(res, 400, "invalid_request", COMPILE_MODE_REFUSAL);
  return undefined;
}
