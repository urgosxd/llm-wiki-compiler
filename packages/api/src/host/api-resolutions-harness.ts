/**
 * @file packages/api/src/host/api-resolutions-harness.ts
 * @description The scaffolding the two `api-resolutions` suites share: the held-record fixtures, the
 * bound host over a scratch project, and the readers every case asserts from.
 *
 * ## Why this is a module and not a copy in each suite
 *
 * The suite outgrew the project's 400-line house rule and split along the seam it already had — a
 * decision commits, a preview must not — into `api-resolutions.test.ts` and
 * `api-resolutions-preview.test.ts`. The fixtures, the host bootstrap and the body readers are the
 * same for both, and spelled twice they would be two answers to one question: the record one file
 * asserts about would no longer be the record the other file previews. The cases themselves moved
 * unchanged, and their assertions stayed with them.
 *
 * ## What it deliberately does NOT contain
 *
 * No expected values, no assertions, and no mocking. Each suite states what it expects, because a
 * shared assertion would make two different measurements look like one; the `vi.mock` of the ingest
 * service stays in `api-resolutions.test.ts`, where the cases that inject a refusal live. It is a
 * property of those cases, not of the scaffolding.
 *
 * ## Why the root teardown is registered here
 *
 * `withHost` creates a scratch project per case, and a suite that forgot the `rm` would leave one
 * behind per run. `useResolutionsEnv` installs the Stack and that teardown together, which is what
 * keeps a new suite over these fixtures from having to remember either.
 */

import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import { afterEach } from "vitest";
import { buildViewerSnapshot } from "@repo/wiki/viewer-snapshot";
import { startHost } from "./server.js";
import type { StoredWikiWrite } from "../../../wiki/src/dimensions/wiki/store-dimension.js";
import type { FindingRemediation } from "../../../wiki/src/linter/remediation.js";
import { createPendingResolution } from "../../../wiki/src/services/resolution/pending-store.js";
import type { PendingResolution } from "../../../wiki/src/services/resolution/types.js";
import { useStackEnv } from "../../../../test/fixtures/stack-env.js";
import { scratchProjectRoot } from "../../../../test/fixtures/host-scratch.js";

/** What the wire decision states as its reason; a blank motive is refused before the store. */
export const WIRE_MOTIVE = "release 4.2 supersedes the claim the blocked document restates";
/** The held document, deliberately unlike anything a compile would regenerate (S11). */
export const WIRE_DOCUMENT = "---\ntitle: Superseded Claim\n---\n\nrelease 4.2 supersedes the contested claim\n";
/** The prepared write the record holds, replayed verbatim by the commit (S8). */
export const WIRE_ARTIFACT: StoredWikiWrite = {
  input: {
    source: "https://example.test/superseded",
    title: "Superseded Claim",
    document: WIRE_DOCUMENT,
    body: "release 4.2 supersedes the contested claim",
  },
  slug: "superseded-claim",
  writeStatus: "created",
};
/** The per-finding text the record carries to the decision surface (S9). */
export const WIRE_REMEDIATION: readonly FindingRemediation[] = [
  {
    findingId: "wf:0000000000000f01",
    whatIsWrong:
      "the blocked document restates a claim that release 4.2 has superseded " +
      "Reported at sources/superseded-claim.md:4: the document restates a superseded claim",
    whatMustChange: "replace the restated claim with the current one, then re-ingest the document",
  },
];
/** A token that is a valid filename, so only a record's CONTENT can be what refuses it. */
export const UNKNOWN_TOKEN = "res_00000000000000000000000000";

/** Every project root these helpers created, removed in teardown. */
const roots: string[] = [];

/** A bound host's fetcher. */
export type Fetcher = (route: string, init?: RequestInit) => Promise<Response>;

/** What one case is handed: a scratch project, the Stack, and the host's fetchers. */
export interface HostContext {
  /** The project root the host serves. */
  readonly root: string;
  /** The Stack the harness installed for this case. */
  readonly stackId: string;
  /** Plain GET. */
  readonly get: Fetcher;
  /** JSON POST; a string body is sent verbatim, which is how a malformed body is produced. */
  readonly send: (route: string, body: unknown) => Promise<Response>;
}

/** Remove every root the helpers created. */
async function removeCreatedRoots(): Promise<void> {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
}

/**
 * Give the importing suite a Stack per case and the scratch-root teardown, in one call.
 *
 * @param label - Short suite name, used only to make a Stack provision failure readable.
 */
export function useResolutionsEnv(label: string): void {
  useStackEnv(label);
  afterEach(removeCreatedRoots);
}

/**
 * Run one case against a bound host over a fresh project root, closing it afterwards.
 *
 * The root is registered for teardown before the host is built, so a host that fails to bind still
 * leaves nothing behind.
 *
 * @param run - Receives the scratch context; the host is closed even when the case throws.
 */
export async function withHost(run: (context: HostContext) => Promise<void>): Promise<void> {
  const root = await scratchProjectRoot("host-resolutions-");
  roots.push(root);
  const handle = await startHost({
    viewerSnapshot: await buildViewerSnapshot(root), port: 0, projectRoot: root,
  });
  const origin = `http://${handle.host}:${handle.port}`;
  const get: Fetcher = (route, init) => fetch(`${origin}${route}`, init);
  const send = (route: string, body: unknown) =>
    get(route, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  try {
    await run({ root, stackId: process.env.AKS_STACK_ID ?? "", get, send });
  } finally {
    await handle.close();
  }
}

/** One blocked ingest, created through the store's own creation path. */
export async function heldFor(
  root: string,
  stackId: string,
  held?: { readonly env: NodeJS.ProcessEnv; readonly now: Date },
): Promise<PendingResolution> {
  return createPendingResolution({
    root,
    stackId,
    resolutionKeys: ["wf:0000000000000f01"],
    evidenceFingerprints: [""],
    findingIds: ["wf:0000000000000f01"],
    remediation: WIRE_REMEDIATION,
    artifact: WIRE_ARTIFACT,
    ...(held === undefined ? {} : { env: held.env, now: held.now }),
  });
}

/** The sorted entries of one directory under the project, or none when it does not exist. */
export async function entriesIn(root: string, relative: string): Promise<readonly string[]> {
  return [...(await readdir(path.join(root, relative)).catch(() => [] as string[]))].sort();
}

/** One JSON body, read once so a case can assert several fields of it. */
export async function bodyOf(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

/** The nested error envelope every `writeJsonError` refusal carries. */
export function errorEnvelopeOf(body: Record<string, unknown>): { code?: string; message?: string } {
  return (body["error"] ?? {}) as { code?: string; message?: string };
}
