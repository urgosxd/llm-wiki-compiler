/**
 * @file packages/llmwiki-kg/ts/src/core/kg-events/shadow-emission-harness.ts
 * @description The fixtures T5's two suites share: a fixture Stack, a document written through the
 * PUBLIC consolidation path, the log read back for that Stack, and the two stream-version conflicts.
 *
 * ## Why a document is written through the write path and never through the emitter
 *
 * T5's claim is that the log PARALLELS the tables: every write the consolidation path performs is
 * also stated as the event that fact is. A test that called the emitter directly would prove the
 * emitter works and say nothing about whether the write path uses it. So a document here is written
 * exactly as production writes one — `registerDocumentRow` → `consolidateEntityRows` →
 * `consolidateRelationshipRowsDetailed` — and the only things read afterwards are
 * `public.graph_events` and the projected rows.
 *
 * ## Why the document identity is derived from its LABEL
 *
 * `registerDocumentRow` is idempotent on `(source, body)` through `unique_hash_per_stack`, so two
 * writes carrying one label resolve to ONE `stack_documents` row. That is how a REPLAY is staged: a
 * repeated label is the same document stating itself again, and a different label is another source
 * corroborating.
 *
 * ## Why the conflicts live here and not in `emitter.ts`
 *
 * Both are staged with two sessions or two statements and neither is a claim about the emitter's
 * behaviour in normal use: one is the store's own chain refusal inside a single transaction, the
 * other is the unique constraint's verdict on two racing transactions. Keeping them beside the
 * suites that assert them leaves the emitter a module about appending, not about failure staging.
 */
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";

import { createEventStore, nodeStreamKey } from "@repo/foundation/graph-events";
import { createClient, createDatabase } from "../../db.js";
import type { Database } from "../../db.js";
import type { AKSEntityDto } from "../../dto.js";
import { FixtureStacks } from "../../routes/fixture-tenant.js";
import { withClient } from "../../testing/per-run-database.js";
import { suiteDatabase } from "../../testing/suite-database.js";
import { bindCallerStack } from "../stack_resolver.js";
import { readEntities } from "../graph_read.js";
import {
  consolidateEntityRows,
  consolidateRelationshipRowsDetailed,
  forgetDocumentRows,
  registerDocumentRow,
} from "../document-consolidation.js";
import type {
  ConsolidationEntity,
  ConsolidationRelationship,
  RelationCollision,
} from "../document-consolidation.js";
import { createKgEmitter } from "./emitter.js";
import { kgEnvelope } from "./envelope.js";
import { initialKgState, kgGraphProjector } from "./index.js";
import type { KgGraphState } from "./index.js";
import { readKgLog } from "./shadow-diff.js";
import type { NodeDeclaredPayload } from "./vocabulary.js";

/** One document's assertions, in the shape the write path takes them. */
export interface DocumentWrite {
  /** Document identity inside its Stack. The same label is the same document re-stating itself. */
  readonly label: string;
  readonly nodes?: readonly ConsolidationEntity[];
  readonly edges?: readonly ConsolidationRelationship[];
}

/** What one document write reported, and the document row it resolved to. */
export interface WriteOutcome {
  readonly documentId: string;
  readonly collisions: readonly RelationCollision[];
}

/**
 * One event as the log stores it, on the columns a parity assertion is made of.
 *
 * A type alias rather than an interface because the row reader binds it as `execute`'s row type,
 * which only an object type satisfies: an interface has no implicit index signature.
 */
export type StoredKgEvent = {
  readonly streamKind: "node" | "edge";
  readonly streamKey: string;
  readonly streamVersion: number;
  readonly eventType: string;
  readonly payload: Record<string, unknown>;
};

/** How many of each row a Stack holds, the log included; a type alias for the reason above. */
export type RowCounts = {
  readonly entities: number;
  readonly edges: number;
  readonly events: number;
};

/** The observer a suite builds against its own database, and the fixtures it owns. */
export interface ShadowDriver {
  /** A fresh Stack, so no two cases can read each other's rows. */
  newStack(): Promise<string>;
  /** Write one document through the public consolidation path, in one transaction. */
  writeDocument(stackId: string, write: DocumentWrite): Promise<WriteOutcome>;
  /** Every event the Stack's log holds, in registration order. */
  eventsOf(stackId: string): Promise<readonly StoredKgEvent[]>;
  /** How many entities, edges and events the Stack holds. */
  countsOf(stackId: string): Promise<RowCounts>;
  /** The Stack's entities as the LIVE read path serves them. */
  entitiesOf(stackId: string): Promise<readonly AKSEntityDto[]>;
  /** Drop every fixture Stack this driver created. */
  dropFixtureStacks(): Promise<void>;
}

/** One accepted node, with the column defaults a mention that says nothing about them produces. */
export function node(
  name: string,
  overrides: Partial<ConsolidationEntity> = {},
): ConsolidationEntity {
  return {
    name,
    type: "concept",
    description: "",
    confidence: 0.7,
    sourceChunkIndices: [],
    ...overrides,
  };
}

/** One accepted edge; `predicate` defaults to the folded label, as a document that states one does. */
export function edge(
  from: string,
  to: string,
  type: string,
  overrides: Partial<ConsolidationRelationship> = {},
): ConsolidationRelationship {
  return {
    fromEntityName: from,
    toEntityName: to,
    type,
    predicate: type,
    description: "",
    confidence: 0.7,
    sourceChunkIndices: [],
    ...overrides,
  };
}

/** The event types, streams and versions of a log: the sequence a parity assertion compares. */
export function traceOf(
  events: readonly StoredKgEvent[],
): readonly (readonly [string, string, string, number])[] {
  return events.map((event) => [
    event.eventType,
    event.streamKind,
    event.streamKey,
    event.streamVersion,
  ]);
}

/** Runs `work` inside one transaction on the suite's database. */
export function inTransaction<T>(url: string, work: (tx: Database) => Promise<T>): Promise<T> {
  return withClient(url, (client) => createDatabase(client).transaction(work));
}

/** This process's suite database, its observer, and the skip gate a database-backed suite shares. */
export interface ShadowFixtureContext {
  readonly url: string;
  readonly driver: ShadowDriver;
  readonly skipped: boolean;
  /** Drop every fixture Stack this suite created; a no-op when the gate is skipping. */
  dropFixtures(): Promise<void>;
}

/**
 * The preamble every database-backed KG suite needs, in one place.
 *
 * Four declarations — the per-process database, the observer, the skip flag and the `afterAll` that
 * drops the fixtures — were copied into every suite, and a suite that got one of them wrong would
 * measure a Stack it never dropped or report a skip as a pass. One factory keeps the four together.
 *
 * @param headline - The first line of the refusal when no database can be obtained.
 * @returns The context the suite's cases use.
 */
export async function shadowFixtureContext(headline: string): Promise<ShadowFixtureContext> {
  const probe = await suiteDatabase(headline);
  const driver = shadowDriver(probe.url);
  const skipped = probe.skipReason !== false;
  return {
    url: probe.url,
    driver,
    skipped,
    dropFixtures: async () => {
      if (!skipped) await driver.dropFixtureStacks();
    },
  };
}

/**
 * One document row and its own validity mark, as the table holds them.
 *
 * A type alias rather than an interface for the reason {@link StoredKgEvent} gives: the row reader
 * binds it as `execute`'s row type, which only an object type satisfies.
 */
export type DocumentMark = {
  readonly id: string;
  readonly forgotten: boolean;
};

/**
 * Fold one Stack's COMMITTED log, the way a rebuild does.
 *
 * Every suite that compares a projection with the tables needs this step, and a second copy of it is
 * a second definition of "rebuild" — the fold is the one shipped projector, not a local reduce.
 *
 * @param url - This process's suite database.
 * @param stackId - The Stack whose log is folded.
 * @returns The projection the log states.
 */
export async function foldedLog(url: string, stackId: string): Promise<KgGraphState> {
  const events = await readKgLog(url, stackId);
  return events.reduce((state, event) => kgGraphProjector.apply(state, event), initialKgState());
}

/**
 * The document rows a Stack holds, with their own validity mark, read off the table.
 *
 * @param url - This process's suite database.
 * @param stackId - The Stack the rows belong to.
 * @returns One record per row, ordered by id.
 */
export async function documentMarks(url: string, stackId: string): Promise<readonly DocumentMark[]> {
  return inTransaction(url, async (tx) =>
    (
      await tx.execute<DocumentMark>(sql`
        select id, (forgotten_at is not null) as forgotten
        from stack_documents
        where stack_id = ${stackId}
        order by id
      `)
    ).map((row) => ({ id: row.id, forgotten: row.forgotten })),
  );
}

/**
 * One document written through the shipped path and then FORGOTTEN source-wide, in its own Stack.
 *
 * The prologue of every case that measures a departure, in one call: a case that wrote its own three
 * statements could forget the wrong source and still measure a green.
 *
 * @param url - This process's suite database.
 * @param driver - The observer whose Stack is written.
 * @param write - The document to write.
 * @returns The Stack and the document row the write resolved to.
 */
export async function writeForgottenDocument(
  url: string,
  driver: ShadowDriver,
  write: DocumentWrite,
): Promise<{ readonly stackId: string; readonly documentId: string }> {
  const stackId = await driver.newStack();
  const written = await driver.writeDocument(stackId, write);
  await inTransaction(url, (tx) => forgetDocumentRows(tx, stackId, documentSourceOf(stackId, write.label)));
  return { stackId, documentId: written.documentId };
}

/**
 * The `storage_path` one document of a Stack is registered under.
 *
 * Derived from the LABEL, so a suite that has to name a document again — the forget path matches a
 * source by this exact string — states the same path the write used instead of rebuilding the
 * formula beside it.
 *
 * @param stackId - The Stack the document belongs to.
 * @param label - The document's label inside that Stack.
 * @returns The source path.
 */
export function documentSourceOf(stackId: string, label: string): string {
  return `kg-shadow/${stackId}/${label}.md`;
}

/** One Stack, created directly: it has no document and no graph, so only this case writes into it. */
async function createFixtureStack(url: string, stacks: FixtureStacks): Promise<string> {
  const stackId = randomUUID();
  const name = `kg-shadow-${stackId.slice(0, 8)}`;
  await inTransaction(url, (tx) =>
    tx.execute(sql`insert into stacks (id, name, domain) values (${stackId}, ${name}, ${name})`),
  );
  stacks.add(stackId);
  return stackId;
}

/**
 * Write one document through the shipped write path, in one transaction.
 *
 * @param url - This process's suite database.
 * @param stackId - Stack the writes belong to.
 * @param write - The document's label and its assertions.
 * @returns The document row's id and the collisions the edge pass reported.
 */
async function writeDocument(
  url: string,
  stackId: string,
  write: DocumentWrite,
): Promise<WriteOutcome> {
  return inTransaction(url, async (tx) => {
    const documentId = await registerDocumentRow(tx, {
      stackId,
      source: documentSourceOf(stackId, write.label),
      body: `the body ${write.label} carries`,
      title: `${write.label}.md`,
    });
    const names = await consolidateEntityRows(tx, stackId, documentId, write.nodes ?? []);
    const outcome = await consolidateRelationshipRowsDetailed(
      tx,
      stackId,
      write.edges ?? [],
      names,
    );
    return { documentId, collisions: outcome.collisions };
  });
}

/** Every event the Stack's log holds, in registration order. */
function readEvents(url: string, stackId: string): Promise<readonly StoredKgEvent[]> {
  return inTransaction(url, (tx) =>
    tx.execute<StoredKgEvent>(sql`
      select stream_kind as "streamKind", stream_key as "streamKey",
             stream_version as "streamVersion", event_type as "eventType", payload
      from public.graph_events
      where stack_id = ${stackId}
      order by seq
    `),
  );
}

/** How many entities, edges and events the Stack holds. */
function readCounts(url: string, stackId: string): Promise<RowCounts> {
  return inTransaction(url, async (tx) => {
    const rows = await tx.execute<RowCounts>(sql`
      select
        (select count(*)::int from ontology_entities where stack_id = ${stackId}) as entities,
        (select count(*)::int from ontology_relationships where stack_id = ${stackId}) as edges,
        (select count(*)::int from public.graph_events where stack_id = ${stackId}) as events
    `);
    return rows[0] ?? { entities: -1, edges: -1, events: -1 };
  });
}

/** The Stack's entities as the live read path serves them. */
async function readEntityRows(url: string, stackId: string): Promise<readonly AKSEntityDto[]> {
  return inTransaction(url, async (tx) => {
    const answer = await readEntities(tx, {
      stackId,
      domain: null,
      type: null,
      minConfidence: 0,
      limit: 50,
    });
    if (!answer.ok) throw new Error(answer.error.message);
    return answer.value;
  });
}

/** The driver for one suite's database; a factory, so importing this module provisions nothing. */
export function shadowDriver(url: string): ShadowDriver {
  const stacks = new FixtureStacks();
  return {
    newStack: () => createFixtureStack(url, stacks),
    writeDocument: (stackId, write) => writeDocument(url, stackId, write),
    eventsOf: (stackId) => readEvents(url, stackId),
    countsOf: (stackId) => readCounts(url, stackId),
    entitiesOf: (stackId) => readEntityRows(url, stackId),
    dropFixtureStacks: () => withClient(url, (client) => stacks.deleteAll(createDatabase(client))),
  };
}

/**
 * Write one document whose ATTRIBUTION cannot be recorded, and hand back what stopped it.
 *
 * The entity pass is written with the document it registered, so its rows and its events are real.
 * The edge pass is then handed a map carrying a document id that does not exist, which the
 * `relationship_source_documents_document_id_fkey` foreign key refuses — after the edge row was
 * upserted and the edge events were appended. Nothing catches the refusal (S8's fail-closed rule),
 * so the caller's transaction aborts with everything it had written.
 *
 * @param url - This process's suite database.
 * @param stackId - Stack the writes belong to.
 * @returns The thrown refusal, or `null` when the support insert was somehow accepted.
 */
export async function writeWithRefusedSupport(
  url: string,
  stackId: string,
): Promise<unknown> {
  const outcome = await inTransaction(url, async (tx) => {
    const documentId = await registerDocumentRow(tx, {
      stackId,
      source: `kg-shadow/${stackId}/refused.md`,
      body: "the body the refused support carries",
      title: "refused.md",
    });
    const names = await consolidateEntityRows(tx, stackId, documentId, [node("Alpha"), node("Beta")]);
    const orphaned = Object.assign(new Map(names), { documentId: randomUUID() });
    return await consolidateRelationshipRowsDetailed(
      tx,
      stackId,
      [edge("Alpha", "Beta", "RELATES_TO")],
      orphaned,
    );
  }).then(
    () => null,
    (error: unknown) => error,
  );
  return outcome;
}

/** The declaration both conflict cases race on: one node stream, stated twice at version 1. */
function racingDeclaration(): NodeDeclaredPayload {
  return {
    eventType: "NodeDeclared",
    identityKey: "racing subject",
    name: "Racing Subject",
    type: "concept",
    description: "",
    confidence: 0.7,
    properties: {},
    documentId: randomUUID(),
    class: { verdict: "accepted", reason: null, offending: null },
  };
}

/**
 * Append one stream version twice INSIDE one transaction, and hand back what the second did.
 *
 * The emitter is used for the first append so the stream exists exactly as a real write opens it;
 * the second states version 1 again by hand, which is the mistake an emitter without a version map
 * would make. Nothing is caught by the store, so the answer is whatever refusal it raised.
 *
 * @param url - This process's suite database.
 * @param stackId - Stack the events belong to.
 * @returns The thrown refusal, or `null` when the repeat was accepted.
 */
export function repeatVersionOne(url: string, stackId: string): Promise<unknown> {
  return inTransaction(url, async (tx) => {
    await bindCallerStack(tx, stackId, null);
    const payload = racingDeclaration();
    await createKgEmitter(tx, stackId).emit(payload);
    const store = createEventStore(tx);
    return await store.append(tx, [kgEnvelope(payload, 1, new Date())]).then(
      () => null,
      (error: unknown) => error,
    );
  });
}

/** One step of a staged interleaving: a promise another step resolves when it has done its part. */
interface Gate {
  readonly promise: Promise<void>;
  open(): void;
}

/** Build a {@link Gate}. */
function gate(): Gate {
  let open = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    open = () => resolve();
  });
  return { promise, open: () => open() };
}

/**
 * Two transactions append the SAME stream version, and the loser loses to the database.
 *
 * The interleaving is staged, not guessed: the winner appends version 1 and then HOLDS its
 * transaction open, the loser starts only after that append returned, and the winner is released
 * only once the server reports the loser waiting on the insert. A sleep would be a guess about how
 * long that takes; `pg_stat_activity` knows.
 *
 * @param url - This process's suite database.
 * @param stackId - Stack both transactions are bound to.
 * @returns What the losing transaction threw, or `null` when it was accepted.
 */
export async function raceOneStream(url: string, stackId: string): Promise<unknown> {
  const client = createClient(url);
  const db = createDatabase(client);
  const inserted = gate();
  const release = gate();
  try {
    const winner = db.transaction(async (tx) => {
      await bindCallerStack(tx, stackId, null);
      await createKgEmitter(tx, stackId).emit(racingDeclaration());
      inserted.open();
      await release.promise;
    });
    await inserted.promise;
    const loser = db.transaction(async (tx) => {
      await bindCallerStack(tx, stackId, null);
      await createKgEmitter(tx, stackId).emit(racingDeclaration());
    });
    const blocked = await waitForBlockedInsert(db);
    release.open();
    const refusal = await loser.then(() => null, (error: unknown) => error);
    await winner;
    if (!blocked) throw new Error("the losing append never blocked on the stream-version index");
    return refusal;
  } finally {
    await client.end({ timeout: 5 });
  }
}

/**
 * Wait until a session is blocked INSIDE the event insert, so the race is staged rather than hoped for.
 *
 * @param db - The handle the winner and the loser both came from.
 * @param timeoutMs - How long the block may take to appear.
 * @returns `true` when the wait was observed, `false` when the budget ran out.
 */
async function waitForBlockedInsert(db: Database, timeoutMs = 15_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await db.execute<{ total: number }>(sql`
      select count(*)::int as total from pg_stat_activity
      where datname = current_database()
        and wait_event_type = 'Lock'
        and query ilike 'insert into public.graph_events%'
    `);
    if ((rows[0]?.total ?? 0) > 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

/**
 * The SQLSTATE a thrown value carries, wherever in its cause chain it lives.
 *
 * Drizzle wraps a driver error, so a suite asserting on a refusal has to look one level down; the
 * walk is bounded because an error chain this suite did not produce is not one it should unwrap.
 *
 * @param error - Whatever was thrown.
 * @returns The SQLSTATE, or `undefined` when the chain carries none.
 */
export function sqlStateOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null && typeof current === "object"; depth += 1) {
    const candidate = current as { code?: unknown; cause?: unknown };
    if (typeof candidate.code === "string") return candidate.code;
    current = candidate.cause;
  }
  return undefined;
}

/** The one identity the parity suites declare, so a stream key is stated once. */
export const RACING_STREAM_KEY = nodeStreamKey("racing subject");
