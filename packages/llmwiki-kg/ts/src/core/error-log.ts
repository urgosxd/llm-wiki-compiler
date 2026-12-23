/**
 * @file packages/llmwiki-kg/ts/src/core/error-log.ts
 * @description The ONE sanitised line the KG terminal error middleware writes to
 * stderr for every response it answers with `status >= 500` (S3).
 *
 * ## Why a line at all
 *
 * The client is answered an opaque `500 text/plain Internal Server Error`, which is
 * the measured oracle shape and must stay that way. The cost of answering nothing is
 * that the operator is told nothing either: a provider misconfiguration, a missing
 * table or a storage fault all looked identical from outside until a full extraction
 * pass produced nothing. One bounded JSON line per server-error response is the
 * smallest record that names WHAT failed without changing a byte of the response.
 *
 * ## Why the line is a disclosure surface
 *
 * It is composed from an error another layer threw, and that message can quote the
 * gateway's refusal, the key it refused, or a credential-bearing URL. Every free-text
 * field therefore passes the repository's single scrubber ({@link redactEnvSecrets})
 * and is bounded, the route path loses its query string before anything else reads
 * it, and the thrown value is read only through `name`, `message` and `stack` — never
 * its own properties. No request body, header, authorization value or token is an
 * input here at all, so none can be logged.
 *
 * ## Why the write never throws
 *
 * A logger that throws while reporting a 500 would turn that 500 into a crashed
 * request. The whole write is wrapped, including a sink the caller injected.
 */
import { redactEnvSecrets } from "./jev/redact.js";

/** The fixed event literal every line carries, so a consumer can filter the stream. */
export const ERROR_LOG_EVENT = "http_error";

/** How much of the error's message one line may carry. */
export const MAX_LOG_MESSAGE_LENGTH = 200;

/** How much of the error's stack one line may carry. */
export const MAX_LOG_STACK_LENGTH = 400;

/** An environment a secret can be planted in; defaults to `process.env`. */
type LogEnv = Readonly<Record<string, string | undefined>>;

/** What the middleware knows about the failed request, and nothing it does not. */
export interface ErrorLogInput {
  /** HTTP method of the failed request. */
  readonly method: string;
  /** Request path; a query string is stripped before it reaches the line. */
  readonly path: string;
  /** The response status the middleware is answering. */
  readonly status: number;
  /** The thrown value, read only through `name`, `message` and `stack`. */
  readonly error: unknown;
  /** The environment secrets are compared against; injectable for tests. */
  readonly env?: LogEnv;
}

/** Where a composed line is written; the default is `process.stderr.write`. */
export type LogSink = (text: string) => void;

/** The default sink: stderr, matching `core/eval/main.ts`'s injectable-write precedent. */
function defaultSink(text: string): void {
  process.stderr.write(text);
}

/** The error's constructor name, or `NonError:<typeof>` for a value that is not an Error. */
function errorName(error: unknown): string {
  if (error instanceof Error) return error.constructor.name || "Error";
  return `NonError:${typeof error}`;
}

/** The error's own message, or the string form of a thrown non-Error value. */
function rawMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : String(error);
}

/** The error's stack, or `null` when the thrown value carries none. */
function rawStack(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  return typeof error.stack === "string" ? error.stack : null;
}

/** A free-text field scrubbed against `env` and bounded, marked with `…` when cut. */
function sanitisedField(text: string, env: LogEnv, bound: number): string {
  const scrubbed = redactEnvSecrets(text, env);
  return scrubbed.length <= bound ? scrubbed : `${scrubbed.slice(0, bound)}…`;
}

/** A route path with its query string removed, then scrubbed against `env`. */
function sanitisedPath(path: string, env: LogEnv): string {
  const withoutQuery = path.split("?")[0] ?? path;
  return redactEnvSecrets(withoutQuery, env);
}

/**
 * Composes the ONE JSON line for a server-error response, without its newline.
 *
 * The keys are emitted in a fixed order — `event`, `method`, `path`, `status`,
 * `errorName`, `message`, `stack` — so a log consumer can key on them and a reader
 * meets the identifying fields first. `JSON.stringify` escapes any newline a message
 * carries, so one call always yields exactly one line.
 *
 * @param input - The request facts and the thrown value.
 * @returns One JSON object as a string, with no embedded newline.
 */
export function formatErrorLogLine(input: ErrorLogInput): string {
  const env = input.env ?? process.env;
  const stack = rawStack(input.error);
  return JSON.stringify({
    event: ERROR_LOG_EVENT,
    method: redactEnvSecrets(input.method, env),
    path: sanitisedPath(input.path, env),
    status: input.status,
    errorName: errorName(input.error),
    message: sanitisedField(rawMessage(input.error), env, MAX_LOG_MESSAGE_LENGTH),
    stack: stack === null ? null : sanitisedField(stack, env, MAX_LOG_STACK_LENGTH),
  });
}

/**
 * Composes one line and writes it, newline-terminated, through `sink`.
 *
 * Never throws: a logger that fails must not turn the 500 it reports into a crashed
 * request, so the sink call is wrapped and a failure is swallowed deliberately.
 *
 * @param input - The request facts and the thrown value.
 * @param sink - Where the line goes; defaults to `process.stderr.write`.
 */
export function writeErrorLogLine(input: ErrorLogInput, sink: LogSink = defaultSink): void {
  try {
    sink(`${formatErrorLogLine(input)}\n`);
  } catch {
    // A logger that throws must not turn a 500 into a crashed request.
  }
}
