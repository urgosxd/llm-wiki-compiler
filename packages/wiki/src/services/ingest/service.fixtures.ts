/**
 * @file packages/wiki/src/services/ingest/service.fixtures.ts
 * @description The scaffolding the ingest-SERVICE probes share: one scratch project with a readable
 * source in it, one `wiki` dimension that commits without touching a row, and one port that answers
 * with the dimensions a case composed.
 *
 * ## Why this is a module and not a copy in each probe
 *
 * `classify-wiring.test.ts` and `authority-lint-parity.test.ts` drive the same entry
 * (`ingestSourceWithDimensions`) through the same seam (an injected port), so they need the same
 * three things. Spelled twice they are 27 identical lines, which is what `fallow:ci` reported as a
 * new clone group rather than as two probes: a copy of a harness is a second definition of how a
 * service ingest is run, and the second one drifts first.
 *
 * ## What it deliberately does NOT contain
 *
 * No assertions, no fixtures for a specific rule, and no Stack. A probe states its own findings —
 * the classifier's `HIGH` in one, the real linter's malformed marker in the other — because a shared
 * fixture would make two different measurements look like one.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DimensionsPort } from "../../sdk/core-types.js";
import type { CommittedWrite, Dimension, DimensionInput, DimensionName, PreparedWrite } from "../../dimensions/types.js";
import { classifyDocumentThreats } from "./classify-document.js";

/** One project root and the source file to ingest, both inside one scratch parent. */
export interface IngestProject {
  /** The scratch parent both other paths live under; removed by {@link removeScratch}. */
  readonly parent: string;
  /** The project root the ingest writes into. */
  readonly root: string;
  /** The document to ingest, OUTSIDE the project root on purpose. */
  readonly source: string;
}

/** Every scratch parent this module created, removed on the caller's teardown. */
const scratch: string[] = [];

/**
 * Remove every scratch directory a suite created.
 *
 * Called from the importing suite's `afterEach`, so no probe leaves state in the temp directory and
 * no probe has to know which paths its own helper picked.
 */
export async function removeScratch(): Promise<void> {
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
}

/**
 * Create a scratch project and a source file to ingest.
 *
 * @param body - The document's content, so a probe supplies the text its case is about.
 * @param name - The source's basename, which becomes the reported artifact's own name.
 * @returns The project root and the source path.
 */
export async function makeProject(body: string, name = "wired-doc.md"): Promise<IngestProject> {
  const parent = await mkdtemp(path.join(os.tmpdir(), "ingest-service-"));
  scratch.push(parent);
  const [root, inbox] = [path.join(parent, "project"), path.join(parent, "inbox")];
  await Promise.all([mkdir(root), mkdir(inbox)]);
  const source = path.join(inbox, name);
  await writeFile(source, body, "utf-8");
  return { parent, root, source };
}

/**
 * A `wiki` dimension that prepares a real handle and commits without touching a row.
 *
 * Real enough to let the coordinator run its transaction, empty enough to keep a probe in the unit
 * tier: the facts under test are what the SERVICE reports, not what a page store stores.
 *
 * It reports the document-scoped lint the SHIPPED dimension reports from the same place, because a
 * double that reported nothing would make the one-document/two-authorities parity pin compare the
 * file authority against silence, and "the row path linted" is not a fact a double may answer `[]`
 * to. The producer is the same function the shipped dimension calls, so the two cannot disagree
 * about which rule this document earns.
 *
 * @param root - The project root the projection is reported under.
 * @param slug - The artifact's slug, so a probe can read the path it was given.
 * @param commits - Recorder for the commits, when a case asserts the write happened exactly once.
 * @returns A dimension satisfying the port.
 */
export function okWikiDimension(root: string, slug: string, commits: DimensionName[] = []): Dimension {
  return {
    name: "wiki",
    prepare: async (input: DimensionInput): Promise<PreparedWrite> => ({
      unchanged: false,
      handle: { input, slug, writeStatus: "created" },
    }),
    commit: async (prepared: PreparedWrite): Promise<CommittedWrite> => {
      commits.push("wiki");
      const { input } = prepared.handle as { readonly input: DimensionInput };
      return {
        idempotencyKey: `${slug}-wiki`,
        summary: "wiki:created",
        writeStatus: "created",
        findings: classifyDocumentThreats(input),
        afterCommit: async () => ({ artifactPath: path.join(root, "sources", `${slug}.md`) }),
      };
    },
    discard: async (): Promise<void> => undefined,
    forget: async (): Promise<void> => undefined,
  };
}

/**
 * The dimensions a case's own port answers with.
 *
 * @param dimensions - The dimensions this run may write, in the order the case composed them.
 * @returns A port the service accepts.
 */
export function portOf(...dimensions: readonly Dimension[]): DimensionsPort<Dimension> {
  return { resolve: () => [...dimensions] };
}
