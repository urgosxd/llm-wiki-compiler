/**
 * @file src/sdk/core.ts
 * @description In-process SDK facade for llmwiki.
 *
 * `createWikiCore(options)` returns a `WikiCore` object that delegates every
 * method to the SDK-safe core functions built across Tasks 1–9. All
 * methods run silently (no console output) by scoping quiet mode to the
 * async call tree via AsyncLocalStorage, so concurrent calls are fully
 * isolated — no global flag is mutated, eliminating the concurrency caveat
 * described in earlier design drafts.
 *
 * Provider-gating rules:
 *   - `compile` — guard chat plus embeddings unless refreshes are disabled
 *   - `search`, `query` — always guard (throw ProviderUnavailableError if no creds)
 *   - `runEval({ mode: "full" })` — guards only when mode is "full"
 *   - All other methods — no credential check; safe to call without an LLM provider
 *
 * Root-path validation: `createWikiCore` normalizes the root once via `path.resolve`.
 * A non-existent root is accepted — `ingest`/`ingestText` create `sources/` via
 * recursive `mkdir` on first write. If the path already exists but is NOT a
 * directory (e.g. a regular file was passed by mistake), construction throws
 * immediately with a clear error message.
 */

import path from "node:path";
import { existsSync, statSync } from "node:fs";
import { withQuiet } from "../utils/output.js";
import { ingestSource, ingestTextSource } from "../commands/ingest.js";
import { compileAndReport } from "../compiler/index.js";
import { generateAnswer } from "../commands/query.js";
import { lint, lintByTier } from "../linter/index.js";
import { buildContextPack } from "../context/build.js";
import { exportJson } from "../commands/export.js";
import { runEval, DEFAULT_SAMPLE_SIZE } from "../eval/index.js";
import {
  ensureCompileProviderAvailable,
  ensureProviderAvailable,
} from "../utils/provider-guard.js";
import { collectStatus } from "../status/collect.js";
import { pickSearchRefs, loadSelectedRefs } from "../search/retrieval.js";
import { getPage, listPages } from "../pages/list.js";
import { withBlockSearchSource } from "../dimensions/wiki/block-search-source.js";
import {
  withEmbeddingStoreSource,
  withPageScan,
  withPageSource,
  withRegistrySource,
  withSourceDocuments,
} from "../dimensions/wiki/page-source-seam.js";
import { listSources, getSource } from "../sources/store.js";
import { runOkfExport } from "../export/okf/run.js";
import { runOkfImport } from "../import/run.js";
import { loadNonDefaultProfile } from "../profile/block.js";
import type { CreateWikiOptions, WikiCore, SdkCompileOptions } from "./core-types.js";

/**
 * Run `fn` with output scoped quiet via AsyncLocalStorage.
 * Concurrent calls are fully isolated — no global flag is mutated.
 * Declared async so synchronous throws inside `fn` become rejected promises.
 */
async function runQuiet<T>(fn: () => Promise<T>): Promise<T> {
  return withQuiet(fn);
}

/**
 * Create an in-process wiki facade bound to the given project root.
 *
 * @param options - `{ root }` — path to the wiki project directory.
 * @returns A `WikiCore` facade without local workflow execution methods.
 */
export function createWikiCore(options: CreateWikiOptions): WikiCore {
  return createWikiCoreAtRoot(path.resolve(options.root), options);
}

/** Assemble core at a root already normalized by the standard facade. */
export function createWikiCoreAtRoot(root: string, options: CreateWikiOptions): WikiCore {
  // A missing root is valid — ingest/ingestText create sources/ via recursive mkdir.
  // But if the path already exists and is NOT a directory, it is always a caller mistake.
  if (existsSync(root) && !statSync(root).isDirectory()) {
    throw new Error(`createWiki: root exists but is not a directory: ${root}`);
  }

  // THE BOUNDARY for the SDK. `CreateWikiOptions.env` is the optional request
  // environment; omitting it targets the AMBIENT Stack, which is the documented
  // contract. Resolved ONCE here so no method below can disagree about the tenant it
  // is addressing — the defect this replaces read `process.env` inside each method.
  const env = options.env ?? process.env;

  return {
    // `env` is forwarded, not merely computed: an environment this boundary captured
    // but did not pass on silently retargets the write to the AMBIENT Stack, which is
    // a wrong-tenant write under the contract the resolution above promises.
    //
    // `options.dimensionsPort` is forwarded for the same class of reason: it is the
    // injected resolution seam, and a port captured from the caller but not passed on
    // silently reverts to the ambient `LLMWIKI_DIMENSIONS` read the caller replaced.
    ingest: ({ source }) =>
      runQuiet(() => ingestSource(root, source, undefined, env, {}, options.dimensionsPort)),

    ingestText: (input) =>
      runQuiet(() => ingestTextSource(root, input, env, options.dimensionsPort)),

    // `env` is forwarded here for the same reason it is forwarded by `ingest`: every
    // storage seam inside the run takes an environment, and `compileAndReport`
    // resolves an omitted one to `process.env`. A compile that named Stack B while
    // the process served Stack A therefore recorded B's compile state under A — or
    // under the process' own state file when it served no Stack at all.
    //
    // `options.dimensionsPort` is forwarded for the reason `ingest` states: it is the
    // caller's own dimension resolution, and a compile that dropped it would retire
    // deleted sources from whatever the ambient `LLMWIKI_DIMENSIONS` switch names
    // instead. Absent stays valid — the compiler composes its default port at the
    // point of use, so omission is a real resolution rather than a refusal.
    compile: (opts: SdkCompileOptions = {}) =>
      runQuiet(() => {
        ensureCompileProviderAvailable(opts.embeddings !== false);
        return compileAndReport(root, { ...opts, env, dimensionsPort: options.dimensionsPort });
      }),

    search: (question, opts = {}) =>
      runQuiet(async () => {
        ensureProviderAvailable();
        // TWO sources, composed the way `query_wiki` composes them, because they
        // answer different questions: the embedding store says which VECTORS exist
        // (a Stack keeps them in rows and has no `embeddings.json` to find), and the
        // registry says which of their pages are still live.
        //
        // With only the registry source -- what this facade passed -- retrieval took
        // its on-disk branch and ranked nothing on a Stack-backed corpus, answering
        // with index refs and an `embedding-index-outdated` warning while the
        // vectors sat in `wiki.page_chunk_embeddings`. With only the store, every
        // hit would then be dropped as absent against files a Stack does not have.
        const selected = await withBlockSearchSource(env, (blockSource) =>
          withEmbeddingStoreSource(env, (embeddingStoreSource) =>
            withRegistrySource(env, async (registrySource) => {
              const { refs, warnings, discards, population, blocks } = await pickSearchRefs(root, question, {
                ...opts,
                registrySource,
                embeddingStoreSource,
                blockSource,
              });
              // `discards` is forwarded, not swallowed: this facade is the SDK's own answer
              // surface, and a field the selection carries but the facade drops is invisible
              // to every SDK consumer (S2). `blocks` rides the same rule: the selection ranks
              // them, so a facade that omitted them would leave the block index unpublishable
              // on the one surface an embedder reads. `population` rides it for the same reason:
              // a discard record without its denominator is the defect this change fixes, and a
              // facade that dropped the denominator would ship it on a second surface.
              return {
                refs,
                warnings,
                discards,
                population,
                blocks,
                pages: await loadSelectedRefs(root, refs, registrySource),
              };
            }),
          ),
        );
        return selected;
      }),

    query: (question, opts = {}) =>
      runQuiet(() => {
        ensureProviderAvailable();
        // The registry source is an internal handle, never part of the public SDK
        // options, so the facade resolves it here for every embedder.
        //
        // `env` is forwarded for the reason `lint` states, and the answer has a seam
        // for it to reach: `generateAnswer` resolves the answer-citation index through
        // `withRawPageSource(root, options.env ?? process.env, …)` (`commands/query.ts`).
        // Dropping it let one answer describe two tenants -- retrieval and hydration read
        // the Stack the handle names while the citation verdicts came from the AMBIENT
        // one, so a page only the ambient Stack holds was reported `resolved` under ITS
        // `pageId` and the page the answer was grounded in was reported `broken`.
        return withRegistrySource(env, (registrySource) =>
          generateAnswer(root, question, { ...opts, registrySource, env }),
        );
      }),

    // Pages come from rows when a Stack is configured. Both go through the same
    // seam so a listing and a single-page read can never disagree about which
    // backend they are looking at.
    getPage: (ref) =>
      runQuiet(() => withPageSource(env, (source) => getPage(root, ref, source))),

    listPages: (opts) =>
      runQuiet(() => withPageSource(env, (source) => listPages(root, { ...opts, pageSource: source }))),

    listSources: (opts) => runQuiet(() => listSources(root, opts)),

    // `env` is deliberately NOT threaded here: this operation has no row-aware path
    // for it to reach. `getSource` (`sources/store.ts`) reads the text through
    // `resolveSourcesDir` → `confinedRegularFile` → `readFile` and takes no
    // environment at all, so passing one would change no answer while implying a
    // Stack it never consults. Source text DOES live in rows
    // (`wiki.source_documents`, reachable only through the compiler's
    // `SourceContentSource`), so a row-backed single-source read is a capability this
    // facade lacks — the same recorded gap as `listSources`, not a dropped argument.
    getSource: (id) => runQuiet(() => getSource(root, id)),

    // Status is built from TWO answer sources, and both are resolved here: the row
    // seams supply the page and source corpora, and `env` supplies the compile state.
    // Omitting either made one object describe two deployments — a handle bound to
    // Stack B reported B's corpus beside the ambient Stack's `lastCompiledAt` and
    // `pendingChanges`. With no Stack configured both seams answer `undefined` and
    // the on-disk reads this call has always done are unchanged.
    status: () =>
      runQuiet(() =>
        withPageScan(env, (pageScan) =>
          withSourceDocuments(env, (sourceDocuments) =>
            collectStatus(root, { pageScan, sourceDocuments, env }),
          ),
        ),
      ),

    // `env` is forwarded for the reason `compile` states, and lint has a row-aware
    // path for it to reach: `resolveLintCorpus` resolves the run's pages through
    // `withRawPageSource(root, env, …)`. Dropping it made a handle bound to Stack B
    // read the AMBIENT Stack's pages when the process served one (a wrong-tenant
    // verdict), and fall back to walking `wiki/` on disk when it served none — a tree
    // a Stack does not have, so a clean report for a corpus nobody read.
    lint: () => runQuiet(() => lint(root, env)),

    lintByTier: () => runQuiet(() => lintByTier(root, env)),

    // buildContextPack uses `prompt`/`budget` field names (NOT question/tokenBudget).
    // Semantic retrieval is opportunistic: falls back to lexical when no embeddings
    // are available, so no credential guard is needed here.
    //
    // `env` is forwarded for the reason `status` states, and the pack has two seams for
    // it to reach: `buildContextPack` resolves its viewer snapshot
    // (`context/build.ts` → `buildViewerSnapshot(root, options.env)`) and its project
    // state (`collectProjectState(root, options.env)`), and BOTH default to
    // `process.env`. Dropping it made a handle bound to Stack B rank Stack A's rows —
    // other tenants' page ids, titles and chunk text in a well-formed pack.
    getContextPack: (opts) =>
      runQuiet(() =>
        buildContextPack({
          root,
          prompt: opts.prompt,
          env,
          ...(opts.budget !== undefined && { budget: opts.budget }),
          ...(opts.depth !== undefined && { depth: opts.depth }),
          ...(opts.topPages !== undefined && { topPages: opts.topPages }),
          ...(opts.topChunks !== undefined && { topChunks: opts.topChunks }),
        }),
      ),

    // `env` is forwarded for the reason `lint` states. This door is the one that also
    // needed a FIELD: `exportJson` (`commands/export.ts`) hardcoded
    // `withRawPageSource(root, process.env, …)`, so no argument from here could reach
    // it. `ExportJsonOptions.env` is optional and defaults to the ambient environment,
    // which leaves every existing caller of the type unchanged. Dropping the forward
    // made a handle bound to Stack B export the AMBIENT Stack's pages as JSON --
    // another tenant's corpus in a well-formed document.
    exportJson: (opts = {}) => runQuiet(() => exportJson(root, { ...opts, env })),

    // "full" mode calls the LLM judge; "fast" mode is credential-free.
    runEval: ({ mode, record = false }) =>
      runQuiet(() => {
        if (mode === "full") ensureProviderAvailable();
        return runEval(root, mode, DEFAULT_SAMPLE_SIZE, record);
      }),

    // `env` is forwarded for the reason `lint` states, and the export has a seam for it
    // to reach: `runOkfExport` resolves `opts.env ?? process.env` and reads its pages
    // through `withRawPageSource(root, env, …)`. Dropping it made a handle bound to
    // Stack B export the AMBIENT Stack's pages -- a valid OKF bundle describing another
    // tenant, with nothing inside it to say so.
    exportOkf: (opts = {}) => runQuiet(() => runOkfExport(root, { ...opts, env })),

    // `env` is forwarded for the reason `query` states, and this door WRITES: `runOkfImport`
    // resolves `opts.env ?? process.env` and lands the pages through `writeAll` →
    // `withPageSeams(env, …)`. Dropping it made a handle bound to Stack B import into the
    // AMBIENT Stack, growing another tenant's corpus while the report read `written`. Only
    // the write is a Stack seam: an import reads its bundle from `dir`, not from a Stack.
    importOkf: (dir, opts = {}) => runQuiet(() => runOkfImport(root, dir, { ...opts, env })),

    // @experimental preparation slice — factored into preparation-facade.ts.
    // The embedder's preparation identity and grants are read HERE, at
    // construction, and never from a method argument: an `sdk` principal holds
    // exactly the grants it was given, so an embedder that names none can read
    // preparations and not mutate them.
    //
  };
}
