/**
 * @file packages/api/src/parity/openapi-ingest/host-routes.ts
 * @description The LIVE route table of the host `/api` surface, extracted from the dispatch
 * source as text — the extraction half of S1's "confirm the path exists in the live route
 * table", with the runtime half in `probe.ts`.
 *
 * WHY THE LIST IS EXTRACTED AND NOT WRITTEN HERE. A hand-copied route list in a test is a
 * third declaration of the surface, which is the thing S1 says is worse than none: it drifts
 * from the dispatcher exactly as silently as the document would. So every operation below is
 * READ — `pathname === "…"` comparisons, the prefix and suffix constants the recovery routes
 * are built from, the `DECISIONS` array the resolution paths are built from — and a renamed
 * constant throws instead of quietly shrinking the population.
 *
 * THE PROPERTY THIS BUYS. `handleApiRequest` is an ordered list of `if` branches, so adding
 * an operation means adding text this module reads. A new branch therefore grows the
 * extracted set, and the coverage test fails until the document accounts for it or a scope
 * exclusion says why it does not. That is the "26 routes no report had listed" failure mode,
 * closed at the level of the source rather than at the level of a review.
 *
 * THE SCOPE EXCLUSIONS ARE THE ONE WRITTEN-DOWN PART, deliberately. An exclusion is a
 * judgement ("this path is not the frontend contract"), not a derivation, so it must be
 * legible to a reviewer — but the PATHS it names are still read from the source, so an
 * exclusion cannot survive a rename or describe a route that no longer exists.
 *
 * Unit tier: `node:fs` reads of four files. No child process, no git, no network.
 */
import { readSource } from "./source-text.js";
import { quotedOnLine } from "./literals.js";

/** The placeholder every `:param`/`{param}` segment normalises to on both sides. */
export const PARAM = "{param}";

/** The mutation mount's dispatcher — one ordered list of `if` branches. */
const API_SOURCE = "packages/api/src/host/api.ts";

/** The module that declares and claims the three compile-job operations. */
const COMPILE_ROUTES_SOURCE = "packages/api/src/host/compile-jobs/compile-job-routes.ts";

/** The module `api.ts` delegates the pending-resolution surface to. */
const RESOLUTIONS_SOURCE = "packages/api/src/host/api-resolutions.ts";

/** The viewer module that claims the two ingest-job READS. */
const JOBS_SOURCE = "packages/wiki/src/viewer/api-ingest-jobs.ts";

/** The listener that mounts all three surfaces, and the `/mcp` transport beside them. */
const SERVER_SOURCE = "packages/api/src/host/server.ts";

/** The VIEWER's listener: the mount that claims the two ingest-job reads. */
const VIEWER_SOURCE = "packages/wiki/src/viewer/server.ts";

/** The MCP-over-HTTP transport's path constant. */
const MCP_SOURCE = "packages/api/src/host/mcp-http.ts";

/** One route the host listener can claim, as method and normalised template. */
export interface HostOperation {
  /** Upper-case HTTP method. */
  readonly method: string;
  /** Path template with every parameter normalised to {@link PARAM}. */
  readonly template: string;
}

/** Why a claimed path is outside this contract, said once so a reader can falsify it. */
export interface ScopeExclusion {
  /** Path, or mount prefix, that is out of scope. */
  readonly path: string;
  /**
   * `forbidden` must never appear in the document (a transport, not REST);
   * `mount` is a whole surface documented elsewhere, so the coverage equality skips it.
   */
  readonly kind: "forbidden" | "mount";
  /** Why this path is not part of the frontend contract. */
  readonly reason: string;
}

/**
 * Normalise the parameter spelling so the two sides are comparable.
 *
 * @param template - A path with `:name` or `{name}` segments.
 * @returns The same path with every parameter segment spelled {@link PARAM}.
 */
export function normaliseTemplate(template: string): string {
  return template.replace(/:[A-Za-z_$][\w$]*/g, PARAM).replace(/\{[^}]*\}/g, PARAM);
}

/**
 * The value of a `const NAME = "…"` declaration, or a failure naming what went missing.
 *
 * @param text - The file's text.
 * @param name - The constant's identifier.
 * @returns Its string value.
 */
function constantOf(text: string, name: string): string {
  const match = new RegExp(`const\\s+${name}\\s*=\\s*"([^"]+)"`).exec(text);
  if (match?.[1] === undefined) throw new Error(`the dispatch source no longer declares \`${name}\``);
  return match[1];
}

/**
 * The quoted members of an array constant such as `const DECISIONS = ["justify", "reject"]`.
 *
 * @param text - The file's text.
 * @param name - The array constant's identifier.
 * @returns Its members, in order.
 */
function membersOfArray(text: string, name: string): readonly string[] {
  const match = new RegExp(`const\\s+${name}\\s*=\\s*\\[([^\\]]*)\\]`).exec(text);
  if (match?.[1] === undefined) throw new Error(`the dispatch source no longer declares \`${name}\` as an array`);
  return quotedOnLine(match[1]);
}

/**
 * The operations claimed by a `req.method === "X" && pathname === "/y"` branch.
 *
 * @param text - `api.ts`'s text.
 * @returns One operation per exact comparison the dispatcher makes.
 */
function exactBranchOperations(text: string): readonly HostOperation[] {
  return text.split("\n").flatMap((line) => {
    const match = /req\.method === "([A-Z]+)" && pathname === "([^"]+)"/.exec(line);
    return match === null ? [] : [{ method: match[1] ?? "", template: match[2] ?? "" }];
  });
}

/**
 * The operation a claim function declares by REFUSING other methods and paths.
 *
 * `claimLintRoute` opens with `if (req.method !== "POST" || pathname !== "/api/lint") return false;`,
 * which is a claim stated backwards and is read as such here.
 *
 * @param text - `api.ts`'s text.
 * @returns The operations such a guard claims.
 */
function negatedGuardOperations(text: string): readonly HostOperation[] {
  return text.split("\n").flatMap((line) => {
    const match = /req\.method !== "([A-Z]+)" \|\| pathname !== "([^"]+)"/.exec(line);
    return match === null ? [] : [{ method: match[1] ?? "", template: match[2] ?? "" }];
  });
}

/**
 * The two job-recovery operations, built from the prefix and suffix constants they slice.
 *
 * @param text - `api.ts`'s text.
 * @returns `DELETE` on the job and `POST` on its retry sub-path.
 */
function recoveryOperations(text: string): readonly HostOperation[] {
  const prefix = constantOf(text, "JOB_PATH_PREFIX");
  const suffix = constantOf(text, "RETRY_PATH_SUFFIX");
  const router = text.split("\n").find((line) => line.includes('req.method === "DELETE"') && line.includes("jobIdFromPath"));
  if (router === undefined) throw new Error("api.ts no longer routes job recovery through jobIdFromPath");
  return [
    { method: "DELETE", template: `${prefix}${PARAM}` },
    { method: "POST", template: `${prefix}${PARAM}${suffix}` },
  ];
}

/**
 * The pending-resolution operations, built from the collection path and the decision list, plus
 * the one read-only preview the same module serves.
 *
 * @param text - `api-resolutions.ts`'s text.
 * @returns The listing, one `POST` per decision the source declares, and the preview.
 */
function resolutionOperations(text: string): readonly HostOperation[] {
  const collection = constantOf(text, "RESOLUTIONS_PATH");
  const decisions = membersOfArray(text, "DECISIONS");
  const decisionsOnTokens = decisions.map((decision) => ({ method: "POST", template: `${collection}/${PARAM}/${decision}` }));
  return [
    { method: "GET", template: collection },
    ...decisionsOnTokens,
    ...previewOperations(text, collection),
  ];
}

/**
 * The read-only preview, built from the collection path and its own suffix constant.
 *
 * Its suffix is NOT in `DECISIONS`, deliberately: a preview is not a decision, and the dispatch
 * that reads `DECISIONS` would treat it as one and write. So the suffix has its own constant,
 * and this extraction reads that constant rather than spelling `/preview` a second time here.
 *
 * @param text - `api-resolutions.ts`'s text.
 * @param collection - The collection path the preview sits under.
 * @returns One `POST` on a single token.
 */
function previewOperations(text: string, collection: string): readonly HostOperation[] {
  const suffix = constantOf(text, "PREVIEW_PATH_SUFFIX");
  return [{ method: "POST", template: `${collection}/${PARAM}${suffix}` }];
}

/**
 * The single compile-job read, built from the prefix constant its path parser slices.
 *
 * The collection POST and GET are exact branches the shared extractor already reads; this is
 * the one parameterised compile-job operation, matched exactly as the recovery routes are.
 *
 * @param text - `compile-job-routes.ts`'s text.
 * @returns The `GET /api/compile/jobs/{param}` operation.
 */
function compileJobReadOperations(text: string): readonly HostOperation[] {
  const prefix = constantOf(text, "COMPILE_JOB_PATH_PREFIX");
  const router = text.split("\n").find((line) => line.includes('req.method === "GET"') && line.includes("compileJobIdFromPath"));
  if (router === undefined) throw new Error("compile-job-routes.ts no longer routes a compile-job read through compileJobIdFromPath");
  return [{ method: "GET", template: `${prefix}${PARAM}` }];
}

/**
 * The two ingest-job reads, which the VIEWER claims rather than the mutation mount.
 *
 * @param text - `api-ingest-jobs.ts`'s text.
 * @returns The collection read and the single-job read.
 */
function viewerJobsOperations(text: string): readonly HostOperation[] {
  const collection = constantOf(text, "INGEST_JOBS_PATH");
  const prefix = constantOf(text, "INGEST_JOBS_PREFIX");
  return [
    { method: "GET", template: collection },
    { method: "GET", template: `${prefix}${PARAM}` },
  ];
}

/**
 * Every operation the host `/api` surface really claims, read from the source that claims it.
 *
 * @returns The extracted operations, normalised and sorted.
 */
export function extractHostOperations(): readonly HostOperation[] {
  const api = readSource(API_SOURCE);
  const compileRoutes = readSource(COMPILE_ROUTES_SOURCE);
  const operations: readonly HostOperation[] = [
    ...exactBranchOperations(api),
    ...exactBranchOperations(compileRoutes),
    ...compileJobReadOperations(compileRoutes),
    ...negatedGuardOperations(api),
    ...recoveryOperations(api),
    ...resolutionOperations(readSource(RESOLUTIONS_SOURCE)),
    ...viewerJobsOperations(readSource(JOBS_SOURCE)),
  ];
  return operations
    .map((operation) => ({ method: operation.method, template: normaliseTemplate(operation.template) }))
    .sort((left, right) => `${left.method} ${left.template}`.localeCompare(`${right.method} ${right.template}`));
}

/**
 * The paths this contract deliberately does not model, each read from the source and paired
 * with the one-line reason a reviewer is meant to falsify.
 *
 * @returns The exclusions, with `/mcp` and the graph sub-app's seven mounts.
 */
export function scopeExclusions(): readonly ScopeExclusion[] {
  const mcp = constantOf(readSource(MCP_SOURCE), "MCP_HTTP_PATH");
  const graphPaths = membersOfArray(readSource(SERVER_SOURCE), "GRAPH_PATH_PREFIXES");
  return [
    {
      path: mcp,
      kind: "forbidden",
      reason: "JSON-RPC/MCP transport on the same port, not REST: its bodies are protocol frames, so a frontend must not target it",
    },
    ...graphPaths.map((path) => ({
      path,
      kind: "mount" as const,
      reason: "KG Express sub-app mount re-served by the host; an INTERNAL service surface, not the frontend /api contract",
    })),
  ];
}

/**
 * True when a path is the mount of a surface this contract documents separately (the KG app).
 *
 * @param template - A normalised path template.
 * @returns True when a `mount` exclusion covers it.
 */
export function isMountedElsewhere(template: string): boolean {
  return scopeExclusions().some(
    (exclusion) => exclusion.kind === "mount" && (template === exclusion.path || template.startsWith(`${exclusion.path}/`)),
  );
}

/**
 * True when a path must never appear in the document at all.
 *
 * @param template - A normalised path template.
 * @returns True when a `forbidden` exclusion names it.
 */
export function isForbidden(template: string): boolean {
  return scopeExclusions().some((exclusion) => exclusion.kind === "forbidden" && template === exclusion.path);
}

/**
 * The viewer's own rule that makes its two ingest-job reads GET-only.
 *
 * The runtime half of the probe asks `isIngestJobsPath`, which answers by PATH and would
 * claim `GET` and `DELETE` alike. The viewer's dispatch adds the method test before it routes
 * anything, so the pin cites that test here rather than re-deriving it in an assertion: an
 * `if` that changes to accept another verb reddens this constant's anchor check.
 */
export const VIEWER_METHOD_RULE = {
  /** File the rule lives in. */
  source: VIEWER_SOURCE,
  /** Line the rule opens on. */
  line: 366,
  /** The comparison the line must still carry. */
  anchor: 'if (method !== "GET") return false;',
} as const;
