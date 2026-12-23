/**
 * @file packages/llmwiki-kg/ts/src/core/jev/redact.ts
 * @description The one place a credential is stripped out of text this package is
 * about to report, store or return.
 *
 * ## Why a helper, and not care at each call site
 *
 * `TYPESAFE_API_KEY` is billable, and three of the four things this adapter puts in
 * an error are values it does not author: the vendor's own error body, the text of a
 * transport exception, and the configured base URL. Any of them can contain the
 * credential — a vendor that quotes the refused `Authorization` header back, a proxy
 * that echoes the request it could not forward, an operator who pasted the key into
 * `LLMWIKI_JEV_BASE_URL`. Each of those reaches {@link JevFailed.reason}, and `reason`
 * is not a log line: the pipeline PERSISTS it in `kg_classification_log.reason` and on
 * the row's classification reason, and the document endpoint returns the audit blob.
 * One forgetting call site is therefore a stored and published secret.
 *
 * So redaction is a function here and every message goes through it, including the
 * messages that already look safe. Defence in depth is cheaper than an audit.
 *
 * ## Five layers, because no single one is sufficient
 *
 * - **By value**: every configured secret is replaced wherever it appears, in its raw
 *   form and its URL-encoded form.
 * - **By shape**: any `Bearer <token>` or `authorization: <value>` sequence is
 *   replaced even when the caller has no secret to compare against. A header value
 *   that leaked out of a transport error is still a credential.
 * - **By vendor token shape**: a value carrying a vendor's own token prefix (`sk-`,
 *   `ghp_`, `xox?-`, `AIza`) is replaced even when the value is in NO configured
 *   secret and sits outside any header or URL. A gateway echoes the key it refused,
 *   and that key can be one this process never configured — a rotated one, or one an
 *   operator pasted into a proxy — so the by-value layer has nothing to compare
 *   against. The prefix is matched case-insensitively and behind a
 *   `(?<![A-Za-z])` lookbehind, so `SK-proj-…` and `prefix_sk-…` are caught while
 *   `task-management-system` is not.
 * - **By credential assignment**: a `name=value` or `"name":"value"` assignment
 *   (`token`, `api_key`, `key`, `secret`, `password`) is replaced wherever neither a
 *   header rule nor a URL query rule reached, keeping the name so a reader sees
 *   WHICH credential was quoted.
 * - **By URL position**: the userinfo (`user:pass@`) and the value of a
 *   credential-shaped query parameter (`?token=`, `?api_key=`, `?key=`, ...) are
 *   replaced in any URL, whatever its scheme, so a `postgres://user:pw@host/db` a
 *   provider quotes back is covered too. This is the layer that closes the base-URL
 *   leak: an operator who configures `https://user:secret@host/v1?token=secret`
 *   puts a credential in a place that is neither a header nor a value the caller
 *   holds, and the URL travels into `JevFailed.reason`, into the persisted
 *   `kg_classification_log.reason`, into the audit blob and into the evaluation
 *   report. The host and path survive on purpose: the point is to redact the
 *   secret, not to hide which endpoint ran.
 *
 * The merged result is deliberately lossy: an over-redacted message is readable, an
 * under-redacted one is a disclosure. **Stated limitation**: the shape rules are
 * best-effort. A secret that is neither a configured environment value nor in one of
 * the shapes above is NOT redacted, and no pattern scrubber can promise otherwise.
 */

/** What every redacted span is replaced with. */
export const REDACTED = "[REDACTED]";

/** A `Bearer <token>` sequence, which is a credential whatever its value. */
const BEARER_TOKEN = /(bearer\s+)[^\s"',;}]+/gi;

/** An authorization or api-key header rendered as `name: value` or `"name": "value"`. */
const CREDENTIAL_HEADER =
  /((?:authorization|api[-_]?key|x-api[-_]?key)["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi;

/** An environment name that holds a credential. Matched on the trailing segment. */
const CREDENTIAL_NAME = /(?:^|_)(?:API_KEY|KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL)$/i;

/** A header name whose value is a credential. */
const CREDENTIAL_HEADER_NAME = /^(?:authorization|api[-_]?key|x-api[-_]?key)$/i;

/** The `Bearer ` prefix, so the token itself can be extracted. */
const BEARER_PREFIX = /^bearer\s+/i;

/** A URL's userinfo, the `user:pass@` segment that precedes the host. */
const URL_USERINFO = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#@"']*@/gi;

/** A query parameter whose value is a credential, matched by name. */
const CREDENTIAL_QUERY_PARAM =
  /([?&](?:token|access_token|api[-_]?key|key|secret)=)[^&\s"'#]*/gi;

/**
 * A value carrying a vendor's own token prefix, quoted outside any header or URL.
 *
 * Case-insensitive (`SK-proj-…` is the same credential a gateway refuses) and predicated
 * on `(?<![A-Za-z])`, not `\b`: `prefix_sk-…` is caught because `_` is not a letter,
 * while a word that merely CONTAINS those letters — `task-management-system` holds
 * `sk-management-system` after an `a` — is still left alone.
 */
const VENDOR_TOKEN =
  /(?<![A-Za-z])(?:sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|AIza[0-9A-Za-z_-]{8,})/gi;

/**
 * A credential assigned with `=` where neither a URL query nor a header rule reaches:
 * `token=...`, `api_key=...`, `password=...`. The name is kept so a reader sees WHICH
 * credential was quoted, and only its value is replaced.
 */
const BARE_CREDENTIAL_ASSIGNMENT = /\b(token|api[_-]?key|key|secret|password)=([^\s"',;}]+)/gi;

/**
 * A credential assigned in JSON, where the separator is `:` rather than `=`:
 * `"token":"opaque123secret"`. The name and its quoting survive; only the string value
 * between the quotes is replaced, so a reader still sees which field carried it.
 */
const JSON_CREDENTIAL_ASSIGNMENT = /("(?:token|api[_-]?key|key|secret|password)"\s*:\s*")(?:[^"]*)/gi;

/**
 * Replaces credential-shaped sequences and every supplied secret value.
 *
 * Blank secrets are ignored rather than matched: an empty needle would replace
 * between every character of the message.
 *
 * @param text - The message, descriptor or body to sanitize.
 * @param secrets - Configured values that must never survive.
 * @returns The sanitized text.
 */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let sanitized = text.replace(URL_USERINFO, `$1${REDACTED}@`);
  sanitized = sanitized.replace(CREDENTIAL_QUERY_PARAM, `$1${REDACTED}`);
  sanitized = sanitized.replace(BEARER_TOKEN, `$1${REDACTED}`);
  sanitized = sanitized.replace(CREDENTIAL_HEADER, `$1${REDACTED}`);
  sanitized = sanitized.replace(JSON_CREDENTIAL_ASSIGNMENT, `$1${REDACTED}`);
  sanitized = sanitized.replace(VENDOR_TOKEN, REDACTED);
  sanitized = sanitized.replace(BARE_CREDENTIAL_ASSIGNMENT, `$1=${REDACTED}`);
  for (const secret of secrets) {
    const trimmed = secret.trim();
    if (trimmed === "") continue;
    sanitized = sanitized.split(trimmed).join(REDACTED);
    const encoded = encodeURIComponent(trimmed);
    if (encoded !== trimmed) {
      sanitized = sanitized.split(encoded).join(REDACTED);
    }
  }
  return sanitized;
}

/**
 * Every credential-shaped value an environment holds.
 *
 * The vendor credential is the one that matters today, but the same leak applies to
 * any provider key an operator configures beside it, and enumerating them by name
 * would let a newly added variable through.
 *
 * @param env - The environment to read.
 * @returns The non-blank values whose variable name ends in a credential segment.
 */
export function envSecrets(env: Readonly<Record<string, string | undefined>>): string[] {
  const found: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (trimmed === "" || !CREDENTIAL_NAME.test(name)) continue;
    found.push(trimmed);
  }
  return found;
}

/**
 * Sanitizes a message against every credential the environment holds.
 *
 * Used by the configuration parser, which is the first code that runs for a bad
 * deployment and the last that a caller reads before anything is stored.
 *
 * @param text - The message to sanitize.
 * @param env - The environment those values came from.
 * @returns The sanitized text.
 */
export function redactEnvSecrets(
  text: string,
  env: Readonly<Record<string, string | undefined>>,
): string {
  return redactSecrets(text, envSecrets(env));
}

/** One outbound request as it may be surfaced in a message or a diagnostic. */
export interface RequestDescriptor {
  /** HTTP method. */
  readonly method: string;
  /** Request URL, credential redacted. */
  readonly url: string;
  /** Request headers, credential headers redacted. */
  readonly headers: Readonly<Record<string, string>>;
}

/**
 * The reportable form of a configured endpoint.
 *
 * An audit blob and an evaluation report both name the endpoint they used, and both
 * are returned to a caller. A runtime that already redacted the URL passes that value
 * in; one that only carries the configuration goes through this helper, so the
 * fallback is not the one path that publishes a credential living inside the URL.
 *
 * @param redacted - The already-redacted form, when the caller has one.
 * @param configured - The configured base URL.
 * @returns The endpoint as it may be published.
 */
export function reportedBaseUrl(redacted: string | undefined, configured: string): string {
  return redacted ?? redactSecrets(configured, []);
}

/** True when this header carries a credential rather than ordinary metadata. */
function isCredentialHeader(name: string): boolean {
  return CREDENTIAL_HEADER_NAME.test(name);
}

/** The token inside a `Bearer <token>` value, or the value itself when bare. */
function credentialValue(value: string): string {
  const trimmed = value.trim();
  return BEARER_PREFIX.test(trimmed) ? trimmed.replace(BEARER_PREFIX, "") : trimmed;
}

/**
 * Sanitizes a whole request descriptor so it can be stringified anywhere.
 *
 * A descriptor is the most useful thing to report when a request fails, and the most
 * dangerous: it carries the `authorization` header verbatim. Credential headers are
 * replaced outright, their values are stripped from the URL as well, and the URL
 * itself is redacted positionally — userinfo and credential query values — so a
 * credential that arrived inside the configured base URL does not survive either. The
 * result is a plain object, so `JSON.stringify` on it cannot disclose anything.
 *
 * @param descriptor - The request as it would be sent.
 * @returns The same descriptor with every credential replaced.
 */
export function redactRequestDescriptor(descriptor: RequestDescriptor): RequestDescriptor {
  const leaked: string[] = [];
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(descriptor.headers)) {
    if (!isCredentialHeader(name)) {
      headers[name] = redactSecrets(value, []);
      continue;
    }
    leaked.push(credentialValue(value));
    headers[name] = REDACTED;
  }
  return {
    method: descriptor.method,
    url: redactSecrets(descriptor.url, leaked),
    headers,
  };
}
