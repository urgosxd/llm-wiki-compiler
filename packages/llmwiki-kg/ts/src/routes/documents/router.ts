/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/router.ts
 * @description The documents router construction.
 *
 * Split out of `routes/documents.ts` as its own unit because the mount point and
 * route paths are the part callers observe.
 */

import { Router } from "express";
import type { RequestHandler } from "express";

import { requireApiKey, type ApiKeyMiddleware } from "../../auth.js";
import { contradictionRuntime } from "../../core/lint/contradiction-runtime.js";
import type { ContradictionRuntime } from "../../core/lint/contradiction-runtime.js";
import { withRequestTransaction, withTransaction } from "../../db.js";
import type { TransactionRunner, TransactionalHandler } from "../../db.js";
import { classificationRuntime } from "../ingest/classify-stage.js";
import type { ClassificationRuntime } from "../ingest/classify-stage.js";
import { deleteDocument } from "./delete.js";
import { getDocument } from "./get.js";
import { listDocuments } from "./list.js";
import { createReplaceHandler } from "./replace.js";
import { noWikiCorpus, noWikiCorpusRow } from "./replace-wiki-source.js";
import type { WikiSourceProbe, WikiSourceUpdate } from "./replace-wiki-source.js";
import { uploadDocument } from "./upload.js";

/** Injectable collaborators, so integration tests can bind their own pool. */
export interface DocumentsRouterDependencies {
  /** Request-scoped transaction wrapper; defaults to the process-wide pool. */
  readonly wrap: (handler: TransactionalHandler) => RequestHandler;
  /** Router-level auth; defaults to the process-wide `requireApiKey`. */
  readonly apiKey: ApiKeyMiddleware;
  /**
   * How the replacement route opens its bounded transactions; defaults to the process-wide runner.
   *
   * Only `PUT /stacks/:stackId/documents/:documentId` consults it. The other four routes hold their
   * single request transaction through `wrap` and call no provider, so they need no second shape.
   */
  readonly run?: TransactionRunner;
  /**
   * How the replacement route reaches the wiki dimension's own corpus, when this deployment has one.
   *
   * The default is {@link noWikiCorpus}: the standalone KG container is provisioned from the
   * KG-only schema (`packages/llmwiki-kg/db/schema.sql`, replayed by `scripts/apply-schemas.sh`),
   * which has no wiki schema, so there is no corpus row to link. The API host composition root
   * (`packages/api/src/host/server.ts`) injects the real updater, which is the only place allowed
   * to join both dimensions.
   */
  readonly wikiSourceUpdate?: WikiSourceUpdate;
  /**
   * How the replacement route checks that a Class II source document has a live wiki corpus row.
   *
   * The default is {@link noWikiCorpusRow}, which answers `false`: a deployment with no wiki corpus
   * has nowhere to persist a Class II source replacement, so the route refuses it with the honest
   * `409 source_not_updatable` instead of accepting bytes it would drop. The API host composition
   * root injects the real read-only probe beside the updater.
   */
  readonly wikiSourceProbe?: WikiSourceProbe;
  /**
   * How the replacement route resolves the classification runtime of its post-commit assessment.
   *
   * Defaults to the environment's own answer ({@link classificationRuntime}), read per request — the
   * same shape the compile router's `decisions` takes. A suite that turns the contradiction engine
   * ON opens both JEV doors at once (one credential feeds both runtimes) and says which of the two it
   * is exercising here, instead of stubbing an internal.
   */
  readonly classification?: () => ClassificationRuntime | undefined;
  /**
   * How the replacement route resolves the contradiction engine's runtime.
   *
   * Defaults to the environment's own answer ({@link contradictionRuntime}); post-commit assessment
   * of an accepted Class II replacement is the only consumer.
   */
  readonly contradictions?: () => ContradictionRuntime | undefined;
}

const DEFAULT_DEPENDENCIES: DocumentsRouterDependencies = {
  wrap: withRequestTransaction,
  apiKey: requireApiKey,
  run: withTransaction,
};

/**
 * Builds the documents router.
 *
 * Paths are absolute — the router must be mounted at the application root
 * (`app.use(createDocumentsRouter())`), not under `/stacks`. Auth is mounted here,
 * mirroring `dependencies=[Depends(require_api_key)]` on the Python router.
 *
 * ## Every route names its Stack, including the by-id ones
 *
 * The by-id routes used to be `/documents/:doc_id`, which was enough while a
 * document id was globally unique and RLS was inert. It stopped being enough when
 * tenancy became real: a document id alone cannot tell a policy which Stack the
 * reader belongs to, so the query returns zero rows under the application role and
 * stays correct only while the connection bypasses RLS as a superuser. Naming the
 * Stack in the path is what lets the route bind tenant context and filter.
 *
 * The old `/documents/:doc_id` paths are deliberately NOT kept as aliases. An alias
 * would be an unfiltered read reachable by anyone, which is the exact hole this
 * closes; a caller that has not been updated fails loudly with a 404 instead of
 * quietly reading across tenants.
 */
export function createDocumentsRouter(
  deps: DocumentsRouterDependencies = DEFAULT_DEPENDENCIES,
): Router {
  const router = Router();
  // Resolved EXPLICITLY rather than by merging `deps` over the defaults: a caller that passes only
  // `wrap` and `apiKey` (every suite built on `documents-harness.deps()`) is the ordinary shape,
  // and reading `deps.wikiSourceUpdate` directly would hand the replacement route `undefined`
  // instead of the KG-only default.
  const wikiSourceUpdate = deps.wikiSourceUpdate ?? noWikiCorpus;
  const wikiSourceProbe = deps.wikiSourceProbe ?? noWikiCorpusRow;

  router.use(deps.apiKey);

  router.post("/stacks/:stackId/documents", deps.wrap(uploadDocument));
  router.get("/stacks/:stackId/documents", deps.wrap(listDocuments));
  router.get("/stacks/:stackId/documents/:doc_id", deps.wrap(getDocument));
  router.delete("/stacks/:stackId/documents/:doc_id", deps.wrap(deleteDocument));
  // AFTER the item's GET/DELETE pair, on purpose: `resolvePathMatch` remembers the FIRST route whose
  // path matches and whose method does not, so a sibling method on this path must keep answering
  // `405 Allow: GET, DELETE` — the method set of those two routes — instead of one widened by this.
  router.put(
    "/stacks/:stackId/documents/:documentId",
    createReplaceHandler({
      run: deps.run ?? withTransaction,
      wikiSourceUpdate,
      wikiSourceProbe,
      ...(deps.classification === undefined ? {} : { classification: deps.classification }),
      ...(deps.contradictions === undefined ? {} : { contradictions: deps.contradictions }),
    }),
  );

  return router;
}
