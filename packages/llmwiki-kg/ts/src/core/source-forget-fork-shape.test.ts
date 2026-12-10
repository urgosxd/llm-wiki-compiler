/**
 * @file packages/llmwiki-kg/ts/src/core/source-forget-fork-shape.test.ts
 * @description The differential that says WHICH stored-key shape a retirement filter on a
 * write-decision lookup forks: a key that is not the derivation of its own name (a rename under
 * S4) forks, a `#ctx:`-disambiguated mention does not, because it re-derives its own key and lands
 * on the stored row either way. Verifier-authored, adopted as a permanent case.
 *
 * ## Why a file of its own, and not two more cases in the revival suite
 *
 * `source-forget-revival.test.ts` pins the OUTCOME of one shape — the discriminating one, asserted
 * as the row that must survive. This file pins the DIFFERENTIAL: both shapes, each measured with the
 * resolved key and the resulting rows printed, so "shape B cannot discriminate" is a measurement
 * rather than an argument in a header. Folding the second shape into the revival suite would put a
 * claim about a non-discriminator beside a claim about a discriminator, where a reader cannot tell
 * which assertion is load-bearing; as a separate file the pair reads as one experiment.
 */
import { afterAll, describe, expect, it } from "vitest";

import { sql } from "drizzle-orm";

import { createDatabase } from "../db.js";
import type { Database } from "../db.js";
import { suiteDatabase } from "../testing/suite-database.js";
import { withClient } from "../testing/per-run-database.js";
import { bindCallerStack } from "./stack_resolver.js";
import { consolidateEntityRows, forgetDocumentRows, registerDocumentRow } from "./document-consolidation.js";
import { resolveIdentities } from "./identity/resolve.js";
import { loadKnownIdentities } from "../routes/ingest/request.js";
import { node, shadowDriver } from "./kg-events/shadow-emission-harness.js";

const probe = await suiteDatabase("T11 fork probes need a Postgres database.");
const driver = shadowDriver(probe.url);
const skipped = probe.skipReason !== false;
afterAll(async () => {
  if (!skipped) await driver.dropFixtureStacks();
});

const source = (stackId: string, label: string): string => `kg-shadow/${stackId}/${label}.md`;

function onStack<T>(stackId: string, work: (tx: Database) => Promise<T>): Promise<T> {
  return withClient(probe.url, (client) =>
    createDatabase(client).transaction(async (tx) => {
      await bindCallerStack(tx, stackId, null);
      return await work(tx);
    }),
  );
}

const forget = (stackId: string, src: string): Promise<void> =>
  withClient(probe.url, (client) =>
    createDatabase(client).transaction((tx: Database) => forgetDocumentRows(tx, stackId, src)),
  );

async function rows(stackId: string) {
  return await onStack(stackId, (tx) => tx.execute<{ subject: string; retired: boolean }>(sql`
    select identity_key as subject, retired_at is not null as retired
    from ontology_entities where stack_id = ${stackId} order by subject`));
}

/** One shape: a stored row, a forget, then the mention resolved as `compile-chunks` does. */
async function forkShape(
  seed: { storedKey: string; name: string },
  mention: { ref: string; name: string; disambiguator?: { kind: "mentionContext"; context: string } },
) {
  const stackId = await driver.newStack();
  await driver.writeDocument(stackId, {
    label: "origin",
    nodes: [node(seed.name, { identityKey: seed.storedKey })],
  });
  await forget(stackId, source(stackId, "origin"));

  const resolution = await onStack(stackId, async (tx) => {
    const known = await loadKnownIdentities(tx, stackId);
    return resolveIdentities([mention], { known })[0];
  });

  const written = resolution?.status === "undecided" || resolution === undefined
    ? undefined
    : resolution.identityKey;

  await onStack(stackId, async (tx) => {
    const documentId = await registerDocumentRow(tx, {
      stackId,
      source: source(stackId, "second"),
      body: "the second source's body",
      title: "second.md",
    });
    if (written !== undefined) await consolidateEntityRows(tx, stackId, documentId, [node(seed.name, { identityKey: written })]);
  });

  const observed = { resolution: resolution?.status ?? "none", written, rows: await rows(stackId) };
  console.log(`FORK ${seed.storedKey} : ${JSON.stringify(observed)}`);
  return observed;
}

describe.skipIf(skipped)("which key shape discriminates", () => {
  it("shape A — stored key that is not the derivation of its name (a rename)", async () => {
    const observed = await forkShape(
      { storedKey: "acme corp", name: "Acme Corporation" },
      { ref: "m1", name: "Acme Corporation" },
    );
    expect(observed.resolution).toBe("matched");
    expect(observed.written).toBe("acme corp");
    expect(observed.rows).toEqual([{ subject: "acme corp", retired: false }]);
  });

  it("shape B — a disambiguated #ctx: key", async () => {
    const observed = await forkShape(
      { storedKey: "jordan#ctx:legal", name: "Jordan" },
      { ref: "m1", name: "Jordan", disambiguator: { kind: "mentionContext", context: "legal" } },
    );
    // MEASURED, and the point of the case: a #ctx: mention re-derives its own key, so the write
    // lands on the stored key whether or not the resolver still saw the row.
    expect(observed.written).toBe("jordan#ctx:legal");
    expect(observed.rows).toEqual([{ subject: "jordan#ctx:legal", retired: false }]);
  });
});
